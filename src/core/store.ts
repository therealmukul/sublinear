import { parseDue, resolveWeek, weekOf, ymd } from "./dates";
import { formatLink, linkUrl, parseLink } from "./links";
import { checklistProgress, normaliseStatus, parseIssue, parseProject, serializeIssue, serializeProject } from "./markdown";
import {
  DEFAULT_CONFIG,
  LEASE_MINUTES,
  STATUSES,
  type Issue,
  type IssueFilter,
  type Project,
  type StatusDef,
  type StatusType,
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
  important?: boolean;
  project?: string;
  /** Week id or `this` / `next` / `+2`. */
  week?: string;
  /** YYYY-MM-DD or loose (`fri`, `+3d`, `eow`). */
  due?: string;
  labels?: string[];
  /** Agent id to delegate to, e.g. `claude`. */
  agent?: string;
  links?: string[];
}

export type IssuePatch = Partial<
  Pick<Issue, "title" | "description" | "status" | "important" | "project" | "week" | "due" | "labels" | "agent" | "links">
>;

/** What can be added to or removed from a project in one call. */
export interface ProjectInput {
  name?: string;
  slug?: string;
  status?: string;
  parent?: string;
  target?: string;
  /** Replace the notes. */
  notes?: string;
  /** Append a dated note. */
  note?: string;
  link?: string;
  title?: string;
  removeLink?: string;
}

export const ISSUES_DIR = "issues";
export const PROJECTS_DIR = "projects";
/** Pre-0.3 workspaces kept areas here; they load as projects. */
export const LEGACY_WORKSTREAMS_DIR = "workstreams";
export const CONFIG_FILE = "sublinear.json";
/** When the user last reviewed agent work, per issue id and per `project:<slug>`. */
export const REVIEWS_FILE = "reviewed.json";

export class Workspace {
  config: WorkspaceConfig = structuredClone(DEFAULT_CONFIG);
  private issues = new Map<string, Issue>();
  private projects = new Map<string, Project>();
  private reviews: Record<string, string> = {};

  constructor(public fs: SublinearFs, public now: () => Date = () => new Date()) {}

  // ───────────────────────────── loading ─────────────────────────────

  /** Create the folder structure + config if this is a fresh workspace. */
  async init(overrides: Partial<WorkspaceConfig> = {}): Promise<boolean> {
    await this.fs.mkdir(ISSUES_DIR);
    await this.fs.mkdir(PROJECTS_DIR);
    if (await this.fs.exists(CONFIG_FILE)) return false;
    const cfg = { ...structuredClone(DEFAULT_CONFIG), ...overrides };
    await this.fs.write(CONFIG_FILE, JSON.stringify(cfg, null, 2) + "\n");
    return true;
  }

  async load(): Promise<this> {
    this.config = structuredClone(DEFAULT_CONFIG);
    if (await this.fs.exists(CONFIG_FILE)) {
      try {
        const raw = JSON.parse(await this.fs.read(CONFIG_FILE));
        // Older configs carry statuses, members and lease settings; they're ignored.
        this.config = {
          version: 2,
          key: typeof raw.key === "string" && raw.key ? raw.key : DEFAULT_CONFIG.key,
          labels: Array.isArray(raw.labels) ? raw.labels : this.config.labels,
          agents: Array.isArray(raw.agents) ? raw.agents : this.config.agents,
        };
      } catch {
        // Unreadable config: defaults.
      }
    }
    this.issues.clear();
    this.projects.clear();
    await this.reloadReviews();
    const files = await this.fs.list(ISSUES_DIR);
    await Promise.all(files.filter((f) => f.endsWith(".md")).map((f) => this.reloadIssueFile(`${ISSUES_DIR}/${f}`)));
    for (const dir of [PROJECTS_DIR, LEGACY_WORKSTREAMS_DIR]) {
      const pfiles = (await this.fs.list(dir)).filter((f) => f.endsWith(".md"));
      const parsed = await Promise.all(pfiles.map(async (f) => parseProject(await this.fs.read(`${dir}/${f}`), `${dir}/${f}`)));
      // projects/ wins over a legacy workstream with the same slug.
      for (const p of parsed) if (!this.projects.has(p.slug)) this.projects.set(p.slug, p);
    }
    return this;
  }

  /** Re-read review state (used by the plugin's file watcher). */
  async reloadReviews(): Promise<void> {
    this.reviews = {};
    if (!(await this.fs.exists(REVIEWS_FILE))) return;
    try {
      const raw = JSON.parse(await this.fs.read(REVIEWS_FILE));
      for (const [k, v] of Object.entries(raw?.reviewed ?? {})) if (typeof v === "string") this.reviews[k] = v;
    } catch {
      // Unreadable: treat everything as not yet reviewed.
    }
  }

  /** When the user last reviewed agent work on an issue id or `project:<slug>`. */
  reviewedAt(key: string): string | undefined {
    return this.reviews[key];
  }

  /**
   * Record that the user has reviewed all agent work so far on these issues
   * (ids) and projects (`project:<slug>`). Only a person can do this: the
   * point is that a human has looked.
   */
  async markReviewed(keys: string[], actor: string): Promise<string> {
    if (actor.startsWith("agent:"))
      throw new SublinearError("Only the user can mark agent work as reviewed (in Obsidian, or `sublinear reviewed …` in their own terminal)");
    await this.reloadReviews();
    const at = this.stamp();
    for (const k of keys) this.reviews[k] = at;
    await this.fs.write(REVIEWS_FILE, JSON.stringify({ reviewed: this.reviews }, null, 2) + "\n");
    return at;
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

  /** Rewrite every file in the current format. Safe to run repeatedly. */
  async migrate(): Promise<{ issues: number; projects: number }> {
    await this.saveConfig();
    for (const i of this.all()) await this.fs.write(i.path, serializeIssue(i));
    for (const p of this.allProjects()) await this.fs.write(p.path, serializeProject(p));
    return { issues: this.issues.size, projects: this.projects.size };
  }

  // ───────────────────────────── statuses ─────────────────────────────

  status(name: string): StatusDef {
    return STATUSES.find((s) => s.name === name) ?? STATUSES[0];
  }

  statusType(name: string): StatusType {
    return this.status(name).type;
  }

  /** Accept loose input like `doing`, `done`, `review`, `todo`, `backlog`. */
  resolveStatus(input: string): string {
    const q = input.toLowerCase().trim();
    const byType = STATUSES.find((s) => s.type === q);
    if (byType) return byType.name;
    const name = normaliseStatus(input);
    if (name !== "Todo" || /^(todo|to do|backlog|ready|unstarted)$/.test(q)) return name;
    throw new SublinearError(`Unknown status "${input}". Valid: ${STATUSES.map((s) => s.name).join(", ")}`);
  }

  isClosed(issue: Issue): boolean {
    const t = this.statusType(issue.status);
    return t === "done" || t === "canceled";
  }

  /** In the backlog: still to do, and not planned into any week. */
  isBacklog(issue: Issue): boolean {
    return this.statusType(issue.status) === "todo" && !issue.week;
  }

  // ───────────────────────────── issues ─────────────────────────────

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

  looksLikeId(s: string): boolean {
    return /^\d+$/.test(s.trim()) || /^[A-Za-z]+-\d+$/.test(s.trim());
  }

  all(): Issue[] {
    return [...this.issues.values()];
  }

  currentWeek(): string {
    return weekOf(this.now());
  }

  isLeaseActive(issue: Issue): boolean {
    return !!issue.claimedBy && !!issue.leaseUntil && Date.parse(issue.leaseUntil) > this.now().getTime();
  }

  progress(issue: Issue): { done: number; total: number } {
    return checklistProgress(issue.description);
  }

  /** Status order, then important first, then soonest due, then most recently touched. */
  sort(issues: Issue[]): Issue[] {
    const order = new Map(STATUSES.map((s, i) => [s.name, i]));
    return [...issues].sort(
      (a, b) =>
        (order.get(a.status) ?? 9) - (order.get(b.status) ?? 9) ||
        Number(b.important) - Number(a.important) ||
        (a.due ?? "9999").localeCompare(b.due ?? "9999") ||
        b.updated.localeCompare(a.updated) ||
        b.number - a.number,
    );
  }

  query(f: IssueFilter = {}): Issue[] {
    const text = f.text?.toLowerCase().trim();
    const statusSet = f.status?.map((s) => this.resolveStatus(s));
    const week = f.week ? this.weekInput(f.week) : undefined;
    const dueBefore = f.dueBefore ? this.dueInput(f.dueBefore) : undefined;
    const projects = f.project ? this.descendants(f.project) : undefined;
    const agent = f.agent?.replace(/^agent:/, "").toLowerCase();
    return this.sort(
      this.all().filter((i) => {
        if (statusSet && !statusSet.includes(i.status)) return false;
        if (f.statusType && !f.statusType.includes(this.statusType(i.status))) return false;
        if (projects && !(i.project && projects.has(i.project))) return false;
        if (week && i.week !== week) return false;
        if (f.backlog && !this.isBacklog(i)) return false;
        if (dueBefore && (!i.due || i.due > dueBefore)) return false;
        if (f.label && !f.label.every((l) => i.labels.map((x) => x.toLowerCase()).includes(l.toLowerCase()))) return false;
        if (agent && (agent === "none" ? !!i.agent : i.agent?.toLowerCase() !== agent)) return false;
        if (f.important !== undefined && i.important !== f.important) return false;
        if (text) {
          const hay = `${i.id} ${i.title} ${i.description} ${i.labels.join(" ")}`.toLowerCase();
          if (!text.split(/\s+/).every((w) => hay.includes(w))) return false;
        }
        return true;
      }),
    );
  }

  /**
   * The next issue for an agent: delegated to it, still Todo, not claimed by
   * someone else. Planned for this week (or earlier) first, then important,
   * then soonest due, then oldest.
   */
  next(agent: string, opts: { project?: string } = {}): Issue | undefined {
    const id = agent.replace(/^agent:/, "");
    const cur = this.currentWeek();
    const scope = opts.project ? this.descendants(opts.project) : undefined;
    const candidates = this.all().filter(
      (i) =>
        this.statusType(i.status) === "todo" &&
        i.agent === id &&
        !(this.isLeaseActive(i) && i.claimedBy !== agent) &&
        (!scope || (!!i.project && scope.has(i.project))),
    );
    candidates.sort(
      (a, b) =>
        Number(!!b.week && b.week <= cur) - Number(!!a.week && a.week <= cur) ||
        Number(b.important) - Number(a.important) ||
        (a.due ?? "9999").localeCompare(b.due ?? "9999") ||
        a.created.localeCompare(b.created),
    );
    return candidates[0];
  }

  /**
   * Issues where someone other than `actor` has commented since `actor` last
   * acted: feedback an agent hasn't responded to yet.
   */
  inbox(actor: string): Issue[] {
    const id = actor.replace(/^agent:/, "");
    return this.sort(
      this.all().filter((i) => {
        if (this.isClosed(i)) return false;
        const involved = i.agent === id || i.claimedBy === actor || i.createdBy === actor;
        if (!involved) return false;
        return this.unansweredFor(i, actor);
      }),
    );
  }

  /**
   * What needs the human: work agents handed back (In Review), and open
   * issues where an agent spoke last (usually a question).
   */
  needsYou(me: string): { review: Issue[]; questions: Issue[] } {
    const open = this.all().filter((i) => !this.isClosed(i));
    const review = this.sort(open.filter((i) => this.statusType(i.status) === "review"));
    const questions = this.sort(
      open.filter((i) => {
        if (this.statusType(i.status) === "review") return false;
        const last = i.comments[i.comments.length - 1];
        return !!last && last.author.startsWith("agent:") && this.unansweredFor(i, me);
      }),
    );
    return { review, questions };
  }

  private unansweredFor(i: Issue, actor: string): boolean {
    const lastOwn = [...i.activity, ...i.comments.map((c) => ({ at: c.at, actor: c.author }))]
      .filter((a) => a.actor === actor)
      .reduce((m, a) => (a.at > m ? a.at : m), "");
    return i.comments.some((c) => c.author !== actor && c.at > lastOwn);
  }

  // ───────────────────────────── projects ─────────────────────────────

  /** All projects, ordered by name. */
  allProjects(): Project[] {
    return [...this.projects.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  project(slug: string): Project | undefined {
    return this.projects.get(slug);
  }

  /** Accept a project slug or name, case-insensitively. */
  resolveProject(input: string): string {
    const q = input.toLowerCase().trim().replace(/^\+/, "");
    const p = this.allProjects().find((x) => x.slug.toLowerCase() === q || x.name.toLowerCase() === q);
    if (p) return p.slug;
    throw new SublinearError(
      `Unknown project "${input}". Known: ${this.allProjects().map((x) => x.slug).join(", ") || "none"} (create one with \`sublinear project "<name>"\`).`,
      "not_found",
    );
  }

  /** Direct sub-projects, ordered by name. */
  children(slug: string | undefined): Project[] {
    return this.allProjects().filter((p) => (p.parent && this.projects.has(p.parent) ? p.parent : undefined) === slug);
  }

  /** The project and every project below it. */
  descendants(slug: string): Set<string> {
    const key = this.projects.has(slug) ? slug : this.resolveProject(slug);
    const out = new Set([key]);
    const walk = (s: string) => {
      for (const c of this.children(s)) if (!out.has(c.slug)) (out.add(c.slug), walk(c.slug));
    };
    walk(key);
    return out;
  }

  /** Parent, grandparent… (nearest first). */
  ancestors(slug: string): Project[] {
    const out: Project[] = [];
    let p = this.project(slug)?.parent;
    while (p && this.projects.has(p) && !out.some((x) => x.slug === p)) {
      out.push(this.projects.get(p)!);
      p = this.projects.get(p)!.parent;
    }
    return out;
  }

  /** Top-level project an issue rolls up to (for reports). */
  rootOf(slug: string | undefined): string | undefined {
    if (!slug) return undefined;
    const anc = this.ancestors(slug);
    return anc.length ? anc[anc.length - 1].slug : slug;
  }

  /** Counts of open and done issues in a project, sub-projects included. */
  counts(slug?: string): { open: number; done: number; total: number } {
    const items = slug ? this.query({ project: slug }) : this.all();
    const done = items.filter((i) => this.statusType(i.status) === "done").length;
    const canceled = items.filter((i) => this.statusType(i.status) === "canceled").length;
    return { open: items.length - done - canceled, done, total: items.length - canceled };
  }

  async saveProject(
    p: Omit<Project, "path" | "extra" | "links" | "notes" | "activity"> & Partial<Pick<Project, "path" | "extra" | "links" | "notes" | "activity">>,
  ): Promise<Project> {
    if (p.parent) {
      if (!this.projects.has(p.parent)) p.parent = this.resolveProject(p.parent);
      if (p.parent === p.slug || this.ancestors(p.parent).some((a) => a.slug === p.slug))
        throw new SublinearError(`${p.slug} can't be inside ${p.parent}: that would make a loop`);
    }
    await this.fs.mkdir(PROJECTS_DIR);
    const full: Project = { links: [], notes: "", activity: [], extra: {}, ...p, path: p.path ?? `${PROJECTS_DIR}/${p.slug}.md` };
    await this.fs.write(full.path, serializeProject(full));
    this.projects.set(full.slug, full);
    return full;
  }

  /**
   * Create a project, or change one: rename, re-parent, set a target, add a
   * dated note, attach or remove a link. Re-reads the file first so edits made
   * by hand in Obsidian a moment ago are never lost.
   */
  async upsertProject(ref: string, input: ProjectInput, actor: string): Promise<{ project: Project; created: boolean }> {
    let slug: string | undefined;
    try {
      slug = this.resolveProject(ref);
    } catch {
      slug = undefined;
    }
    const created = !slug;
    let p: Project;
    if (slug) {
      const prev = this.projects.get(slug)!;
      try {
        p = parseProject(await this.fs.read(prev.path), prev.path);
      } catch {
        p = prev;
      }
    } else {
      const name = (input.name ?? ref).trim();
      if (!name) throw new SublinearError("Project name required");
      // `upsertProject("api", { name: "Stripe v3" })` creates slug `api`.
      const fromRef = input.name && input.name.trim() !== ref.trim();
      const s = input.slug ?? (slugify(fromRef ? ref : name, 40) || "project");
      if (this.projects.has(s)) throw new SublinearError(`A project with slug ${s} already exists`, "conflict");
      p = { slug: s, name, status: "active", links: [], notes: "", activity: [], extra: {}, path: `${PROJECTS_DIR}/${s}.md` };
    }
    const at = this.stamp();
    // A new project's starting settings are part of "Created project".
    const log = (text: string) => void (created || p.activity.push({ at, actor, text }));
    if (created) p.activity.push({ at, actor, text: "Created project" });

    if (input.name?.trim() && !created && input.name.trim() !== p.name) {
      log(`Renamed ${p.name} → ${input.name.trim()}`);
      p.name = input.name.trim();
    }
    if (input.status) {
      const st = input.status.toLowerCase();
      if (!["active", "paused", "done"].includes(st)) throw new SublinearError(`Project status is active, paused or done (got "${input.status}")`);
      if (st !== p.status) log(`Status ${p.status} → ${st}`);
      p.status = st as Project["status"];
    }
    if (input.parent !== undefined) {
      const parent = input.parent ? this.resolveProject(input.parent) : undefined;
      if (parent !== p.parent) log(`Parent ${p.parent ?? "none"} → ${parent ?? "none"}`);
      p.parent = parent;
    }
    if (input.target !== undefined) {
      const target = input.target ? this.dueInput(input.target) : undefined;
      if (target !== p.target) log(`Target ${p.target ?? "none"} → ${target ?? "none"}`);
      p.target = target;
    }
    if (input.notes !== undefined && input.notes.trim() !== p.notes) {
      log(input.notes.trim() ? "Rewrote the notes" : "Cleared the notes");
      p.notes = input.notes.trim();
    }
    if (input.removeLink) {
      const url = linkUrl(input.removeLink);
      const i = p.links.findIndex((l) => linkUrl(l) === url);
      if (i === -1) throw new SublinearError(`${p.slug} has no link ${url}`, "not_found");
      log(`Removed link ${linkText(p.links[i])}`);
      p.links = p.links.filter((_, j) => j !== i);
    }
    if (input.link?.trim()) {
      const url = input.link.trim();
      const i = p.links.findIndex((l) => linkUrl(l) === url);
      const entry = formatLink(url, input.title);
      if (i === -1) {
        p.links = [...p.links, entry];
        log(`Added link ${linkText(entry)}`);
      } else if (input.title && p.links[i] !== entry) {
        // Re-adding with a title renames.
        p.links = p.links.map((l, j) => (j === i ? entry : l));
        log(`Renamed link ${linkText(entry)}`);
      }
    }
    if (input.note?.trim()) {
      const note = input.note.trim();
      const entry = `### ${ymd(this.now())} · ${actor}\n${note}`;
      p.notes = p.notes.trim() ? `${p.notes.trim()}\n\n${entry}` : entry;
      log(`Added a note: ${note.replace(/\s+/g, " ").slice(0, 120)}${note.length > 120 ? "…" : ""}`);
    }
    return { project: await this.saveProject(p), created };
  }

  // ───────────────────────────── mutations ─────────────────────────────

  private weekInput(v: string): string {
    try {
      return resolveWeek(v, this.now());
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

  private leaseEnd(): string {
    return new Date(this.now().getTime() + LEASE_MINUTES * 60_000).toISOString();
  }

  /** Stamp, renew the claim if the claimant is the one acting, and write. */
  private async persist(issue: Issue, actor: string): Promise<Issue> {
    issue.updated = this.stamp();
    if (issue.claimedBy === actor && this.isLeaseActive(issue)) issue.leaseUntil = this.leaseEnd();
    await this.fs.write(issue.path, serializeIssue(issue));
    this.issues.set(issue.id, issue);
    return issue;
  }

  /** Always mutate the on-disk version so concurrent writers don't clobber each other. */
  private async fresh(id: string): Promise<Issue> {
    const cached = this.require(id);
    return (await this.reloadIssueFile(cached.path)) ?? cached;
  }

  private agentInput(v: string | undefined): string | undefined {
    if (!v) return undefined;
    const id = v.replace(/^agent:/, "").toLowerCase().trim();
    return id || undefined;
  }

  async create(input: CreateIssueInput, actor: string): Promise<Issue> {
    if (!input.title?.trim()) throw new SublinearError("Title is required");
    const project = input.project ? this.resolveProject(input.project) : undefined;
    const week = input.week ? this.weekInput(input.week) : undefined;
    const due = input.due ? this.dueInput(input.due) : undefined;
    const status = input.status ? this.resolveStatus(input.status) : "Todo";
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
        important: !!input.important,
        project,
        week,
        due,
        labels: [...new Set(input.labels ?? [])],
        agent: this.agentInput(input.agent),
        links: [...new Set(input.links ?? [])],
        created: ts,
        updated: ts,
        createdBy: actor,
        description: input.description?.trim() ?? "",
        comments: [],
        activity: [{ at: ts, actor, text: "Created issue" }],
        extra: {},
        path,
      };
      if (this.statusType(status) === "done") issue.completedAt = ts;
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
    const p: IssuePatch = { ...patch };
    if (p.status !== undefined) p.status = this.resolveStatus(p.status);
    if ("project" in p) p.project = p.project ? this.resolveProject(p.project) : undefined;
    if ("week" in p) p.week = p.week ? this.weekInput(p.week) : undefined;
    if ("due" in p) p.due = p.due ? this.dueInput(p.due) : undefined;
    if ("agent" in p) p.agent = this.agentInput(p.agent);
    if ("title" in p && !p.title?.trim()) throw new SublinearError("Title can't be empty");

    const changes: string[] = [];
    const fmtList = (v: unknown) => ((v as string[] | undefined) ?? []).join(", ") || "none";
    const fields: [keyof IssuePatch, string, (v: unknown) => string][] = [
      ["title", "Title", (v) => `"${v}"`],
      ["status", "Status", String],
      ["important", "Important", (v) => (v ? "yes" : "no")],
      ["project", "Project", (v) => String(v ?? "none")],
      ["week", "Week", (v) => String(v ?? "none")],
      ["due", "Due", (v) => String(v ?? "none")],
      ["labels", "Labels", fmtList],
      ["agent", "Agent", (v) => String(v ?? "none")],
      ["links", "Links", fmtList],
      ["description", "", String],
    ];
    const prevType = this.statusType(issue.status);
    for (const [key, label, fmt] of fields) {
      if (!(key in p)) continue;
      const next = p[key];
      const prev = issue[key];
      if (JSON.stringify(prev ?? null) === JSON.stringify(next ?? null)) continue;
      (issue as unknown as Record<string, unknown>)[key] = next;
      changes.push(key === "description" ? "Edited description" : `${label} ${fmt(prev)} → ${fmt(next)}`);
    }
    if (!changes.length) return issue;

    const nextType = this.statusType(issue.status);
    if (nextType !== prevType) {
      if (nextType === "done") issue.completedAt = this.stamp();
      else if (prevType === "done") issue.completedAt = undefined;
      // Anything but active work releases an agent's claim.
      if (nextType !== "doing") {
        issue.claimedBy = undefined;
        issue.leaseUntil = undefined;
      }
    }
    for (const c of changes) this.log(issue, actor, c);
    return this.persist(issue, actor);
  }

  async comment(id: string, body: string, actor: string): Promise<Issue> {
    if (!body.trim()) throw new SublinearError("Comment body is required");
    const issue = await this.fresh(id);
    issue.comments.push({ author: actor, at: this.stamp(), body: body.trim() });
    return this.persist(issue, actor);
  }

  /**
   * An agent starts work: takes a 30-minute claim (renewed by every change it
   * makes) so other agents leave the issue alone, delegates the issue to
   * itself if it wasn't, and moves it to In Progress.
   */
  async start(id: string, actor: string, opts: { force?: boolean } = {}): Promise<Issue> {
    const issue = await this.fresh(id);
    if (this.isLeaseActive(issue) && issue.claimedBy !== actor && !opts.force)
      throw new SublinearError(
        `${issue.id} is being worked on by ${issue.claimedBy} (until ${issue.leaseUntil}). Pick another issue or pass force.`,
        "conflict",
      );
    if (this.isClosed(issue) && !opts.force) throw new SublinearError(`${issue.id} is already ${issue.status}`, "conflict");
    const was = issue.claimedBy;
    issue.claimedBy = actor;
    issue.leaseUntil = this.leaseEnd();
    if (actor.startsWith("agent:") && !issue.agent) {
      issue.agent = actor.slice(6);
      this.log(issue, actor, `Agent none → ${issue.agent}`);
    }
    if (issue.status !== "In Progress") {
      this.log(issue, actor, `Status ${issue.status} → In Progress`);
      issue.status = "In Progress";
      issue.completedAt = undefined;
    }
    if (was !== actor) this.log(issue, actor, "Started work");
    return this.persist(issue, actor);
  }

  /**
   * Finish agent work: post the summary as a comment, attach links, release
   * the claim and hand the issue back In Review (or Done with `complete`).
   */
  /**
   * Finish work. Agents hand it back for review with a summary; people (or an
   * agent told to close it) mark it Done, and the summary is optional.
   */
  async finish(id: string, actor: string, opts: { summary?: string; links?: string[]; complete?: boolean }): Promise<Issue> {
    const complete = opts.complete ?? !actor.startsWith("agent:");
    if (!complete && !opts.summary?.trim()) throw new SublinearError("A summary is required: what you did and where the output is");
    const issue = await this.fresh(id);
    if (opts.summary?.trim()) {
      issue.comments.push({ author: actor, at: this.stamp(), body: `**Work summary**\n\n${opts.summary.trim()}` });
      await this.persist(issue, actor);
    }
    const links = opts.links?.length ? [...new Set([...issue.links, ...opts.links])] : issue.links;
    const done = await this.update(id, { status: complete ? "Done" : "In Review", links }, actor);
    if (done.claimedBy) {
      done.claimedBy = undefined;
      done.leaseUntil = undefined;
      return this.persist(done, actor);
    }
    return done;
  }

  /**
   * Tick (or untick) a checklist item in the description.
   * `item` is a 1-based index or a case-insensitive substring of the item text.
   */
  async check(id: string, item: string | number, actor: string, checked = true): Promise<Issue> {
    const issue = await this.fresh(id);
    const lines = issue.description.split("\n");
    const boxes = lines.map((l, idx) => ({ idx, m: l.match(/^(\s*[-*] \[)( |x|X)(\] )(.*)$/) })).filter((b) => b.m);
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
    return this.persist(issue, actor);
  }
}

/** "Cutover plan (https://…)" or a bare URL, for activity lines. */
function linkText(entry: string): string {
  const l = parseLink(entry);
  return l.title ? `${l.title} (${l.url})` : l.url;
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
