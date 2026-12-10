import { cycleOf, parseDue, resolveCycle, ymd } from "./dates";
import { formatLink, linkUrl } from "./links";
import {
  checklistProgress,
  parseIssue,
  parseProject,
  parseWorkstream,
  serializeIssue,
  serializeProject,
  serializeWorkstream,
} from "./markdown";
import {
  DEFAULT_CONFIG,
  PRIORITY_LABELS,
  type Issue,
  type IssueFilter,
  type Priority,
  type Project,
  type StatusDef,
  type StatusType,
  type Workstream,
  type WorkspaceConfig,
} from "./types";

/**
 * Minimal filesystem the store needs. Paths are relative to the workspace
 * root (the `Sublinear/` folder). Implemented over Node `fs` for the CLI/MCP
 * server and over the Obsidian vault adapter inside the plugin.
 */
export interface SublinearFs {
  read(path: string): Promise<string>;
  write(path: string, data: string): Promise<void>;
  /** Create only if absent. Resolves false when the file already exists. */
  createExclusive(path: string, data: string): Promise<boolean>;
  exists(path: string): Promise<boolean>;
  /** File names (not paths) directly inside `dir`. Empty if dir is missing. */
  list(dir: string): Promise<string[]>;
  mkdir(dir: string): Promise<void>;
}

export class SublinearError extends Error {
  constructor(message: string, public code: "not_found" | "conflict" | "invalid" = "invalid") {
    super(message);
  }
}

export interface CreateIssueInput {
  title: string;
  description?: string;
  status?: string;
  priority?: Priority;
  assignee?: string;
  labels?: string[];
  project?: string;
  workstream?: string;
  /** Cycle id or `this` / `next` / `+2`. */
  cycle?: string;
  parent?: string;
  blockedBy?: string[];
  estimate?: number;
  /** YYYY-MM-DD or loose (`fri`, `+3d`, `eow`). */
  due?: string;
  links?: string[];
}

export type IssuePatch = Partial<
  Pick<
    Issue,
    | "title" | "description" | "status" | "priority" | "assignee" | "labels" | "project" | "workstream"
    | "cycle" | "parent" | "blockedBy" | "estimate" | "due" | "links"
  >
>;

export const ISSUES_DIR = "issues";
export const PROJECTS_DIR = "projects";
export const WORKSTREAMS_DIR = "workstreams";
export const CONFIG_FILE = "sublinear.json";

const PRIORITY_SORT = (p: Priority) => (p === 0 ? 5 : p);

export class Workspace {
  config: WorkspaceConfig = structuredClone(DEFAULT_CONFIG);
  private issues = new Map<string, Issue>();
  private projects = new Map<string, Project>();
  private workstreams = new Map<string, Workstream>();

  constructor(public fs: SublinearFs, public now: () => Date = () => new Date()) {}

  // ───────────────────────────── loading ─────────────────────────────

  /** Create the folder structure + config if this is a fresh workspace. */
  async init(overrides: Partial<WorkspaceConfig> = {}): Promise<boolean> {
    await this.fs.mkdir(ISSUES_DIR);
    await this.fs.mkdir(PROJECTS_DIR);
    await this.fs.mkdir(WORKSTREAMS_DIR);
    if (await this.fs.exists(CONFIG_FILE)) return false;
    const cfg = { ...structuredClone(DEFAULT_CONFIG), ...overrides };
    await this.fs.write(CONFIG_FILE, JSON.stringify(cfg, null, 2) + "\n");
    return true;
  }

  async load(): Promise<this> {
    if (await this.fs.exists(CONFIG_FILE)) {
      try {
        const raw = JSON.parse(await this.fs.read(CONFIG_FILE));
        this.config = { ...structuredClone(DEFAULT_CONFIG), ...raw };
      } catch {
        this.config = structuredClone(DEFAULT_CONFIG);
      }
    }
    this.issues.clear();
    this.projects.clear();
    this.workstreams.clear();
    const files = await this.fs.list(ISSUES_DIR);
    await Promise.all(
      files.filter((f) => f.endsWith(".md")).map((f) => this.reloadIssueFile(`${ISSUES_DIR}/${f}`)),
    );
    const pfiles = await this.fs.list(PROJECTS_DIR);
    await Promise.all(
      pfiles.filter((f) => f.endsWith(".md")).map(async (f) => {
        const path = `${PROJECTS_DIR}/${f}`;
        const p = parseProject(await this.fs.read(path), path);
        this.projects.set(p.slug, p);
      }),
    );
    const wfiles = await this.fs.list(WORKSTREAMS_DIR);
    await Promise.all(
      wfiles.filter((f) => f.endsWith(".md")).map(async (f) => {
        const path = `${WORKSTREAMS_DIR}/${f}`;
        const w = parseWorkstream(await this.fs.read(path), path);
        this.workstreams.set(w.slug, w);
      }),
    );
    return this;
  }

  /** Re-read a single issue file (used by the plugin's file watcher). */
  async reloadIssueFile(path: string): Promise<Issue | undefined> {
    try {
      const issue = parseIssue(await this.fs.read(path), path);
      for (const [k, v] of this.issues) if (v.path === path && k !== issue.id) this.issues.delete(k);
      this.issues.set(issue.id, issue);
      return issue;
    } catch {
      return undefined;
    }
  }

  forgetPath(path: string): void {
    for (const [k, v] of this.issues) if (v.path === path) this.issues.delete(k);
  }

  async saveConfig(): Promise<void> {
    await this.fs.write(CONFIG_FILE, JSON.stringify(this.config, null, 2) + "\n");
  }

  // ───────────────────────────── statuses ─────────────────────────────

  status(name: string): StatusDef {
    const s = this.config.statuses.find((s) => s.name.toLowerCase() === name.toLowerCase());
    return s ?? { name, type: "backlog", color: "#95a2b3" };
  }

  statusType(name: string): StatusType {
    return this.status(name).type;
  }

  firstStatusOfType(type: StatusType): string {
    return this.config.statuses.find((s) => s.type === type)?.name ?? this.config.statuses[0].name;
  }

  /** Accept loose input like `progress`, `done`, `review`, `todo`. */
  resolveStatus(input: string): string {
    const q = input.toLowerCase().replace(/[-_]/g, " ").trim();
    const exact = this.config.statuses.find((s) => s.name.toLowerCase() === q);
    if (exact) return exact.name;
    const byType = this.config.statuses.find((s) => s.type === q);
    if (byType) return byType.name;
    const aliases: Record<string, StatusType> = {
      started: "started", doing: "started", wip: "started", active: "started",
      complete: "completed", done: "completed", closed: "completed", finished: "completed",
      cancelled: "canceled", wontfix: "canceled", todo: "unstarted", ready: "unstarted",
      pr: "review", reviewing: "review",
    };
    if (aliases[q]) return this.firstStatusOfType(aliases[q]);
    const partial = this.config.statuses.find((s) => s.name.toLowerCase().includes(q));
    if (partial) return partial.name;
    throw new SublinearError(
      `Unknown status "${input}". Valid: ${this.config.statuses.map((s) => s.name).join(", ")}`,
    );
  }

  resolveStatusSafe(input: string): string {
    try {
      return this.resolveStatus(input);
    } catch {
      return this.firstStatusOfType("unstarted");
    }
  }

  isClosed(issue: Issue): boolean {
    const t = this.statusType(issue.status);
    return t === "completed" || t === "canceled";
  }

  // ───────────────────────────── queries ─────────────────────────────

  get(id: string): Issue | undefined {
    return this.issues.get(this.normaliseId(id));
  }

  require(id: string): Issue {
    const issue = this.get(id);
    if (!issue) throw new SublinearError(`Issue ${id} not found`, "not_found");
    return issue;
  }

  normaliseId(id: string): string {
    const t = id.trim().toUpperCase();
    if (/^\d+$/.test(t)) return `${this.config.key}-${t}`;
    return t;
  }

  all(): Issue[] {
    return [...this.issues.values()];
  }

  allProjects(): Project[] {
    return [...this.projects.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  project(slug: string): Project | undefined {
    return this.projects.get(slug);
  }

  allWorkstreams(): Workstream[] {
    return [...this.workstreams.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  workstream(slug: string): Workstream | undefined {
    return this.workstreams.get(slug);
  }

  projectsIn(workstream: string | undefined): Project[] {
    return this.allProjects().filter((p) => (p.workstream ?? undefined) === workstream);
  }

  /** The issue's own workstream, else its project's. */
  workstreamOf(issue: Issue): string | undefined {
    return issue.workstream ?? (issue.project ? this.project(issue.project)?.workstream : undefined);
  }

  currentCycle(): string {
    return cycleOf(this.now());
  }

  /** Accept a project or workstream slug, case-insensitively, or by name. */
  resolveProject(input: string): string {
    const q = input.toLowerCase();
    const p = this.allProjects().find((x) => x.slug.toLowerCase() === q || x.name.toLowerCase() === q);
    if (p) return p.slug;
    throw new SublinearError(
      `Unknown project "${input}". Known: ${this.allProjects().map((x) => x.slug).join(", ") || "none"} (create one with \`sublinear project add\`).`,
      "not_found",
    );
  }

  resolveWorkstream(input: string): string {
    const q = input.toLowerCase();
    const w = this.allWorkstreams().find((x) => x.slug.toLowerCase() === q || x.name.toLowerCase() === q);
    if (w) return w.slug;
    throw new SublinearError(
      `Unknown workstream "${input}". Known: ${this.allWorkstreams().map((x) => x.slug).join(", ") || "none"} (create one with \`sublinear workstream add\`).`,
      "not_found",
    );
  }

  blockers(issue: Issue): Issue[] {
    return issue.blockedBy.map((id) => this.get(id)).filter((x): x is Issue => !!x);
  }

  /** Issues that list `issue` in their blocked_by. */
  blocking(issue: Issue): Issue[] {
    return this.all().filter((i) => i.blockedBy.includes(issue.id));
  }

  children(issue: Issue): Issue[] {
    return this.sort(this.all().filter((i) => i.parent === issue.id));
  }

  isBlocked(issue: Issue): boolean {
    return issue.blockedBy.some((id) => {
      const b = this.get(id);
      return b ? !this.isClosed(b) : false;
    });
  }

  isLeaseActive(issue: Issue): boolean {
    return !!issue.claimedBy && !!issue.leaseUntil && Date.parse(issue.leaseUntil) > this.now().getTime();
  }

  progress(issue: Issue): { done: number; total: number } {
    const kids = this.children(issue);
    const cl = checklistProgress(issue.description);
    return {
      done: cl.done + kids.filter((k) => this.isClosed(k)).length,
      total: cl.total + kids.length,
    };
  }

  sort(issues: Issue[]): Issue[] {
    const order = new Map(this.config.statuses.map((s, i) => [s.name, i]));
    return [...issues].sort(
      (a, b) =>
        (order.get(a.status) ?? 99) - (order.get(b.status) ?? 99) ||
        PRIORITY_SORT(a.priority) - PRIORITY_SORT(b.priority) ||
        b.updated.localeCompare(a.updated) ||
        b.number - a.number,
    );
  }

  query(f: IssueFilter = {}): Issue[] {
    const text = f.text?.toLowerCase().trim();
    const statusSet = f.status?.map((s) => this.resolveStatus(s));
    const cycle = f.cycle ? resolveCycle(f.cycle, this.now()) : undefined;
    const dueBefore = f.dueBefore ? parseDue(f.dueBefore, this.now()) : undefined;
    return this.sort(
      this.all().filter((i) => {
        if (statusSet && !statusSet.includes(i.status)) return false;
        if (f.statusType && !f.statusType.includes(this.statusType(i.status))) return false;
        if (f.assignee) {
          const want = f.assignee.map((a) => (a === "none" ? "" : a.toLowerCase()));
          if (!want.includes((i.assignee ?? "").toLowerCase())) return false;
        }
        if (f.label && !f.label.every((l) => i.labels.map((x) => x.toLowerCase()).includes(l.toLowerCase())))
          return false;
        if (f.project && i.project !== f.project) return false;
        if (f.workstream && this.workstreamOf(i) !== f.workstream) return false;
        if (cycle && i.cycle !== cycle) return false;
        if (dueBefore && (!i.due || i.due > dueBefore)) return false;
        if (f.parent && i.parent !== this.normaliseId(f.parent)) return false;
        if (f.priority && !f.priority.includes(i.priority)) return false;
        if (f.unblocked && this.isBlocked(i)) return false;
        if (text) {
          const hay = `${i.id} ${i.title} ${i.description} ${i.labels.join(" ")}`.toLowerCase();
          if (!text.split(/\s+/).every((w) => hay.includes(w))) return false;
        }
        return true;
      }),
    );
  }

  /**
   * The best next issue for an agent: unclaimed (or stale lease), unblocked,
   * in an unstarted status, assigned to this agent or nobody; highest priority
   * first, then oldest. Issues explicitly assigned to the agent win ties.
   */
  next(
    agent: string,
    opts: { project?: string; workstream?: string; includeBacklog?: boolean; label?: string[] } = {},
  ): Issue | undefined {
    const cur = this.currentCycle();
    const types: StatusType[] = opts.includeBacklog ? ["unstarted", "backlog"] : ["unstarted"];
    const candidates = this.all().filter(
      (i) =>
        types.includes(this.statusType(i.status)) &&
        (!i.assignee || i.assignee === agent) &&
        !this.isBlocked(i) &&
        !(this.isLeaseActive(i) && i.claimedBy !== agent) &&
        (!opts.project || i.project === opts.project) &&
        (!opts.workstream || this.workstreamOf(i) === opts.workstream) &&
        (!opts.label || opts.label.every((l) => i.labels.includes(l))) &&
        // Parents with open sub-issues are containers; work the children first.
        !this.children(i).some((c) => !this.isClosed(c)),
    );
    candidates.sort(
      (a, b) =>
        Number(b.assignee === agent) - Number(a.assignee === agent) ||
        // Planned for this week (or carried over) beats unplanned.
        Number(!!b.cycle && b.cycle <= cur) - Number(!!a.cycle && a.cycle <= cur) ||
        PRIORITY_SORT(a.priority) - PRIORITY_SORT(b.priority) ||
        (a.due ?? "9999").localeCompare(b.due ?? "9999") ||
        a.created.localeCompare(b.created),
    );
    return candidates[0];
  }

  /**
   * Issues where someone other than `actor` has said something since `actor`
   * last acted — i.e. feedback the agent (or human) hasn't responded to yet.
   */
  inbox(actor: string): Issue[] {
    return this.sort(
      this.all().filter((i) => {
        if (this.isClosed(i)) return false;
        const involved = i.assignee === actor || i.claimedBy === actor || i.createdBy === actor;
        if (!involved) return false;
        const lastOwn = [...i.activity, ...i.comments.map((c) => ({ at: c.at, actor: c.author }))]
          .filter((a) => a.actor === actor)
          .reduce((m, a) => (a.at > m ? a.at : m), "");
        return i.comments.some((c) => c.author !== actor && c.at > lastOwn);
      }),
    );
  }

  // ───────────────────────────── mutations ─────────────────────────────

  /**
   * `project` may name a workstream instead (quick-add `+payments` works for
   * both); an explicit `workstream` always wins.
   */
  resolveScope(project?: string, workstream?: string): { project?: string; workstream?: string } {
    let p: string | undefined;
    let w = workstream ? this.resolveWorkstream(workstream) : undefined;
    if (project) {
      const q = project.toLowerCase();
      const asProject = this.allProjects().find((x) => x.slug.toLowerCase() === q || x.name.toLowerCase() === q);
      const asWs = this.allWorkstreams().find((x) => x.slug.toLowerCase() === q || x.name.toLowerCase() === q);
      if (asProject) p = asProject.slug;
      else if (asWs && !w) w = asWs.slug;
      else p = this.resolveProject(project); // throws a helpful error
    }
    return { project: p, workstream: w };
  }

  private cycleInput(v: string): string {
    try {
      return resolveCycle(v, this.now());
    } catch (e) {
      throw new SublinearError((e as Error).message);
    }
  }

  private dueInput(v: string): string {
    try {
      return parseDue(v, this.now());
    } catch (e) {
      throw new SublinearError((e as Error).message);
    }
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  private log(issue: Issue, actor: string, text: string): void {
    issue.activity.push({ at: this.stamp(), actor, text });
  }

  private async persist(issue: Issue): Promise<Issue> {
    await this.fs.write(issue.path, serializeIssue(issue));
    this.issues.set(issue.id, issue);
    return issue;
  }

  /** Always mutate the on-disk version so concurrent writers don't clobber each other. */
  private async fresh(id: string): Promise<Issue> {
    const cached = this.require(id);
    return (await this.reloadIssueFile(cached.path)) ?? cached;
  }

  private validateRefs(input: { parent?: string; blockedBy?: string[] }, self?: string): void {
    if (input.parent) {
      const p = this.normaliseId(input.parent);
      if (p === self) throw new SublinearError("An issue cannot be its own parent");
      this.require(p);
    }
    for (const b of input.blockedBy ?? []) {
      const id = this.normaliseId(b);
      if (id === self) throw new SublinearError("An issue cannot block itself");
      this.require(id);
    }
  }

  async create(input: CreateIssueInput, actor: string): Promise<Issue> {
    if (!input.title?.trim()) throw new SublinearError("Title is required");
    this.validateRefs(input);
    const scope = this.resolveScope(input.project, input.workstream);
    const project = scope.project;
    const workstream = scope.workstream;
    const cycle = input.cycle ? this.cycleInput(input.cycle) : undefined;
    const due = input.due ? this.dueInput(input.due) : undefined;
    const status = input.status ? this.resolveStatus(input.status) : this.firstStatusOfType("unstarted");
    const ts = this.stamp();
    await this.fs.mkdir(ISSUES_DIR);

    let n = Math.max(0, ...this.all().map((i) => i.number)) + 1;
    for (let attempt = 0; attempt < 50; attempt++, n++) {
      const id = `${this.config.key}-${n}`;
      const path = `${ISSUES_DIR}/${id}.md`;
      const issue: Issue = {
        id,
        number: n,
        title: input.title.trim(),
        status,
        priority: input.priority ?? 0,
        assignee: input.assignee || undefined,
        labels: input.labels ?? [],
        project,
        // Only store a workstream when it differs from the project's.
        workstream: workstream && workstream !== (project && this.project(project)?.workstream) ? workstream : undefined,
        cycle,
        parent: input.parent ? this.normaliseId(input.parent) : undefined,
        blockedBy: (input.blockedBy ?? []).map((b) => this.normaliseId(b)),
        estimate: input.estimate,
        due,
        links: input.links ?? [],
        created: ts,
        updated: ts,
        createdBy: actor,
        description: input.description?.trim() ?? "",
        comments: [],
        activity: [{ at: ts, actor, text: "Created issue" }],
        extra: {},
        path,
      };
      if (this.statusType(status) === "completed") issue.completedAt = ts;
      // Exclusive create: two agents racing for the same number can't collide.
      if (await this.fs.createExclusive(path, serializeIssue(issue))) {
        this.issues.set(id, issue);
        return issue;
      }
      await this.reloadIssueFile(path);
    }
    throw new SublinearError("Could not allocate an issue number", "conflict");
  }

  async update(id: string, patch: IssuePatch, actor: string): Promise<Issue> {
    const issue = await this.fresh(id);
    const changes: string[] = [];
    const set = <K extends keyof IssuePatch>(key: K, label: string, fmt: (v: Issue[K]) => string = (v) => String(v ?? "none")) => {
      if (!(key in patch)) return;
      const next = patch[key] as Issue[K];
      const prev = issue[key];
      if (JSON.stringify(prev ?? null) === JSON.stringify(next ?? null)) return;
      (issue as unknown as Record<string, unknown>)[key] = next;
      if (key !== "description") changes.push(`${label} ${fmt(prev)} → ${fmt(next)}`);
      else changes.push("Edited description");
    };

    if (patch.status !== undefined) patch.status = this.resolveStatus(patch.status);
    if (patch.parent) patch.parent = this.normaliseId(patch.parent);
    if (patch.blockedBy) patch.blockedBy = patch.blockedBy.map((b) => this.normaliseId(b));
    if (patch.assignee === "") patch.assignee = undefined;
    if (patch.project) patch.project = this.resolveProject(patch.project);
    if (patch.workstream) patch.workstream = this.resolveWorkstream(patch.workstream);
    if (patch.cycle) patch.cycle = this.cycleInput(patch.cycle);
    if (patch.due) patch.due = this.dueInput(patch.due);
    this.validateRefs({ parent: patch.parent, blockedBy: patch.blockedBy }, issue.id);

    const prevType = this.statusType(issue.status);
    set("title", "Title", (v) => `"${v}"`);
    set("description", "Description");
    set("status", "Status");
    set("priority", "Priority", (v) => PRIORITY_LABELS[(v ?? 0) as Priority]);
    set("assignee", "Assignee");
    set("labels", "Labels", (v) => ((v as string[]) ?? []).join(", ") || "none");
    set("project", "Project");
    set("workstream", "Workstream");
    set("cycle", "Cycle");
    set("parent", "Parent");
    set("blockedBy", "Blocked by", (v) => ((v as string[]) ?? []).join(", ") || "none");
    set("estimate", "Estimate");
    set("due", "Due");
    set("links", "Links", (v) => ((v as string[]) ?? []).join(", ") || "none");

    if (!changes.length) return issue;

    const nextType = this.statusType(issue.status);
    if (nextType !== prevType) {
      if (nextType === "completed") issue.completedAt = this.stamp();
      else if (prevType === "completed") issue.completedAt = undefined;
      // Finishing or shelving work releases any agent claim.
      if (nextType === "completed" || nextType === "canceled" || nextType === "backlog") {
        issue.claimedBy = undefined;
        issue.leaseUntil = undefined;
      }
    }
    issue.updated = this.stamp();
    for (const c of changes) this.log(issue, actor, c);
    return this.persist(issue);
  }

  async comment(id: string, body: string, actor: string): Promise<Issue> {
    if (!body.trim()) throw new SublinearError("Comment body is required");
    const issue = await this.fresh(id);
    issue.comments.push({ author: actor, at: this.stamp(), body: body.trim() });
    issue.updated = this.stamp();
    return this.persist(issue);
  }

  /** Append a free-text line to the activity log (progress notes from agents). */
  async note(id: string, text: string, actor: string): Promise<Issue> {
    const issue = await this.fresh(id);
    this.log(issue, actor, text);
    issue.updated = this.stamp();
    return this.persist(issue);
  }

  /**
   * Take an exclusive, time-limited claim on an issue. Moves it to the first
   * "started" status and assigns it to the claimant if unassigned. Fails if a
   * different actor holds a live lease unless `force`.
   */
  async claim(id: string, actor: string, opts: { minutes?: number; force?: boolean } = {}): Promise<Issue> {
    const issue = await this.fresh(id);
    if (this.isLeaseActive(issue) && issue.claimedBy !== actor && !opts.force) {
      throw new SublinearError(
        `${issue.id} is claimed by ${issue.claimedBy} until ${issue.leaseUntil}. Pick another issue or pass force.`,
        "conflict",
      );
    }
    if (this.isBlocked(issue) && !opts.force) {
      const open = this.blockers(issue).filter((b) => !this.isClosed(b)).map((b) => b.id);
      throw new SublinearError(`${issue.id} is blocked by ${open.join(", ")}`, "conflict");
    }
    const minutes = opts.minutes ?? this.config.leaseMinutes;
    const wasClaimedBy = issue.claimedBy;
    issue.claimedBy = actor;
    issue.leaseUntil = new Date(this.now().getTime() + minutes * 60_000).toISOString();
    if (!issue.assignee) {
      issue.assignee = actor;
      this.log(issue, actor, `Assignee none → ${actor}`);
    }
    const t = this.statusType(issue.status);
    if (t === "backlog" || t === "unstarted") {
      const next = this.firstStatusOfType("started");
      this.log(issue, actor, `Status ${issue.status} → ${next}`);
      issue.status = next;
    }
    if (wasClaimedBy !== actor) this.log(issue, actor, `Claimed (lease ${minutes}m)`);
    issue.updated = this.stamp();
    return this.persist(issue);
  }

  /** Extend an existing claim; agents should call this periodically on long tasks. */
  async heartbeat(id: string, actor: string, minutes?: number): Promise<Issue> {
    const issue = await this.fresh(id);
    if (issue.claimedBy !== actor) throw new SublinearError(`${issue.id} is not claimed by ${actor}`, "conflict");
    issue.leaseUntil = new Date(this.now().getTime() + (minutes ?? this.config.leaseMinutes) * 60_000).toISOString();
    return this.persist(issue);
  }

  async release(id: string, actor: string, opts: { status?: string } = {}): Promise<Issue> {
    const issue = await this.fresh(id);
    if (issue.claimedBy) this.log(issue, actor, `Released claim held by ${issue.claimedBy}`);
    issue.claimedBy = undefined;
    issue.leaseUntil = undefined;
    issue.updated = this.stamp();
    await this.persist(issue);
    if (opts.status) return this.update(issue.id, { status: opts.status }, actor);
    return issue;
  }

  /**
   * Tick (or untick) an acceptance-criteria checkbox in the description.
   * `item` is a 1-based index or a case-insensitive substring of the item text.
   */
  async check(id: string, item: string | number, actor: string, checked = true): Promise<Issue> {
    const issue = await this.fresh(id);
    const lines = issue.description.split("\n");
    const boxes = lines
      .map((l, idx) => ({ l, idx, m: l.match(/^(\s*[-*] \[)( |x|X)(\] )(.*)$/) }))
      .filter((b) => b.m);
    if (!boxes.length) throw new SublinearError(`${issue.id} has no checklist items`);
    const target =
      typeof item === "number" || /^\d+$/.test(String(item))
        ? boxes[Number(item) - 1]
        : boxes.find((b) => b.m![4].toLowerCase().includes(String(item).toLowerCase()));
    if (!target) throw new SublinearError(`No checklist item matching "${item}" in ${issue.id}`, "not_found");
    const m = target.m!;
    lines[target.idx] = `${m[1]}${checked ? "x" : " "}${m[3]}${m[4]}`;
    issue.description = lines.join("\n");
    this.log(issue, actor, `${checked ? "Checked" : "Unchecked"} "${m[4].trim()}"`);
    issue.updated = this.stamp();
    return this.persist(issue);
  }

  async saveProject(p: Omit<Project, "path" | "context"> & { path?: string; context?: string }): Promise<Project> {
    await this.fs.mkdir(PROJECTS_DIR);
    const full: Project = { ...p, context: p.context ?? "", path: p.path ?? `${PROJECTS_DIR}/${p.slug}.md` };
    await this.fs.write(full.path, serializeProject(full));
    this.projects.set(full.slug, full);
    return full;
  }

  /**
   * Add to a project's context space: a dated note, a link (optionally
   * titled), or remove a link. Re-reads the file first so edits made by hand
   * in Obsidian a moment ago are never lost.
   */
  async addProjectContext(slug: string, add: ContextAddition, actor: string): Promise<Project> {
    const key = this.resolveProject(slug);
    const prev = this.projects.get(key)!;
    const p = await this.reread(prev, parseProject);
    return this.saveProject({ ...p, ...this.applyContext(key, p, add, actor) });
  }

  /** The same context space for a workstream. */
  async addWorkstreamContext(slug: string, add: ContextAddition, actor: string): Promise<Workstream> {
    const key = this.resolveWorkstream(slug);
    const prev = this.workstreams.get(key)!;
    const w = await this.reread(prev, parseWorkstream);
    return this.saveWorkstream({ ...w, ...this.applyContext(key, w, add, actor) });
  }

  private async reread<T extends { path: string }>(prev: T, parse: (text: string, path: string) => T): Promise<T> {
    try {
      return parse(await this.fs.read(prev.path), prev.path);
    } catch {
      // File vanished or unreadable: fall back to what we have in memory.
      return prev;
    }
  }

  private applyContext(
    key: string,
    p: { links: string[]; context: string },
    add: ContextAddition,
    actor: string,
  ): { links: string[]; context: string } {
    const links = [...p.links];
    if (add.removeLink) {
      const url = linkUrl(add.removeLink);
      const i = links.findIndex((l) => linkUrl(l) === url);
      if (i === -1) throw new SublinearError(`${key} has no link ${url}`, "not_found");
      links.splice(i, 1);
    }
    if (add.link?.trim()) {
      const url = add.link.trim();
      const i = links.findIndex((l) => linkUrl(l) === url);
      const entry = formatLink(url, add.title);
      if (i === -1) links.push(entry);
      else if (add.title) links[i] = entry; // re-adding with a title renames it
    }
    let context = p.context;
    if (add.note?.trim()) {
      const entry = `### ${ymd(this.now())} · ${actor}\n${add.note.trim()}`;
      context = context.trim() ? `${context.trim()}\n\n${entry}` : entry;
    }
    return { links, context };
  }

  async saveWorkstream(
    w: Omit<Workstream, "path" | "context" | "links"> & { path?: string; context?: string; links?: string[] },
  ): Promise<Workstream> {
    await this.fs.mkdir(WORKSTREAMS_DIR);
    const full: Workstream = { ...w, links: w.links ?? [], context: w.context ?? "", path: w.path ?? `${WORKSTREAMS_DIR}/${w.slug}.md` };
    await this.fs.write(full.path, serializeWorkstream(full));
    this.workstreams.set(full.slug, full);
    return full;
  }

  /** Summary counts per status type — used by dashboards and `sublinear status`. */
  stats(filter: IssueFilter = {}): Record<StatusType, number> & { total: number; agentsActive: number } {
    const out = { backlog: 0, unstarted: 0, started: 0, review: 0, completed: 0, canceled: 0, total: 0, agentsActive: 0 };
    for (const i of this.query(filter)) {
      out[this.statusType(i.status)]++;
      out.total++;
      if (this.isLeaseActive(i) && i.claimedBy?.startsWith("agent:")) out.agentsActive++;
    }
    return out;
  }
}

/** What can be added to a project's or workstream's context space. */
export interface ContextAddition {
  note?: string;
  link?: string;
  title?: string;
  removeLink?: string;
}

export function slugify(s: string, max = 48): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, max)
    .replace(/-$/, "");
}
