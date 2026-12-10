import * as os from "os";
import * as nodePath from "path";
import { FileSystemAdapter, Notice, Plugin, TFile, type TAbstractFile } from "obsidian";
import { agentPrompt, buildContext, type LinkResolver } from "../core/context";
import { parseDue, shiftCycle, ymd } from "../core/dates";
import { parseQuickAdd } from "../core/quickadd";
import { buildReport } from "../core/report";
import { CONFIG_FILE, ISSUES_DIR, slugify, Workspace, type CreateIssueInput } from "../core/store";
import type { Issue } from "../core/types";
import { ObsidianFs } from "./obsidianFs";
import { DEFAULT_SETTINGS, SublinearSettingTab, type SublinearSettings } from "./settings";
import { CreateIssueModal } from "./ui/createModal";
import { SublinearEmbed } from "./ui/embed";
import { IssueSuggestModal, PromptModal, ScopeSuggestModal, statusMenu } from "./ui/pickers";
import { AgentSetupModal } from "./ui/setup";
import { SublinearView, VIEW_TYPE } from "./ui/view";

export default class SublinearPlugin extends Plugin {
  declare settings: SublinearSettings;
  fs!: ObsidianFs;
  ws!: Workspace;
  ready = false;
  embeds = new Set<SublinearEmbed>();
  private statusBar?: HTMLElement;
  private changeTimer: number | null = null;
  private reloadTimer: number | null = null;

  get me(): string {
    return this.settings.me || os.userInfo().username || "me";
  }

  async onload() {
    await this.loadSettings();
    this.fs = new ObsidianFs(this.app, this.settings.folder);
    this.ws = new Workspace(this.fs);

    this.registerView(VIEW_TYPE, (leaf) => new SublinearView(leaf, this));
    this.addRibbonIcon("list-todo", "Open Sublinear", () => this.activateView());
    this.addSettingTab(new SublinearSettingTab(this.app, this));
    this.statusBar = this.addStatusBarItem();
    this.statusBar.addClass("tl-statusbar", "mod-clickable");
    this.statusBar.onclick = () => this.activateView("today");

    this.registerMarkdownCodeBlockProcessor("sublinear", (src, el, ctx) => {
      ctx.addChild(new SublinearEmbed(el, this, src));
    });

    this.registerCommands();

    this.app.workspace.onLayoutReady(async () => {
      await this.reload();
      // Registered after layout-ready so we don't get a create event per existing file.
      this.registerEvent(this.app.vault.on("modify", (f) => this.onFileEvent(f)));
      this.registerEvent(this.app.vault.on("create", (f) => this.onFileEvent(f)));
      this.registerEvent(this.app.vault.on("delete", (f) => this.onFileEvent(f, true)));
      this.registerEvent(this.app.vault.on("rename", (f, old) => (this.onFileEvent({ path: old } as TAbstractFile, true), this.onFileEvent(f))));
      // Leases expire on their own; keep the status bar honest.
      this.registerInterval(window.setInterval(() => this.updateStatusBar(), 30_000));
    });
  }

  onunload() {
    this.embeds.clear();
  }

  // ───────────────────────────── data lifecycle ─────────────────────────────

  async reload() {
    this.ready = await this.fs.exists(CONFIG_FILE);
    if (this.ready) await this.ws.load();
    this.changed();
  }

  /** Called when the folder setting changes. */
  async rebind() {
    this.fs.folder = this.settings.folder;
    await this.reload();
  }

  async initWorkspace(sample: boolean) {
    const fresh = await this.ws.init();
    await this.ws.load();
    this.ready = true;
    if (fresh && sample) await this.seedSample();
    this.changed();
    new Notice(`Sublinear workspace ready in ${this.settings.folder}/`);
  }

  /** A small, realistic starting point: two workstreams, a project, a planned week. */
  private async seedSample() {
    const ws = this.ws;
    const me = this.me;
    const now = ws.now();
    const cur = ws.currentCycle();
    await ws.saveWorkstream({
      slug: "platform",
      name: "Platform",
      status: "active",
      description: "My main area: the services I own and the roadmap work for them.",
    });
    await ws.saveWorkstream({
      slug: "team",
      name: "Team & process",
      status: "active",
      description: "Reviews, hiring, 1:1s, planning — the work around the work.",
    });
    await ws.saveProject({
      slug: "example-migration",
      name: "Example migration",
      status: "active",
      workstream: "platform",
      lead: me,
      target: parseDue("+4w", now),
      links: ["[Sublinear README](https://github.com/therealmukul/sublinear#readme)"],
      description: "A finite project with a target date. Replace it with something real.",
      context: "This is the project's context space. Dump anything related here: Google Docs and Sheets (use **Link**), meeting notes, decisions, snippets. Agents read it as background for every issue in the project.",
    });
    const welcome = await ws.create(
      {
        title: "Get to know Sublinear 👋",
        priority: 2,
        assignee: me,
        cycle: cur,
        due: parseDue("+2d", now),
        workstream: "team",
        description: [
          "Sublinear keeps all your work — across workstreams and projects — in one place, planned week by week.",
          "",
          "- [ ] Press **C** to capture a task (try `Review RFC p2 +platform due:fri cycle:this`)",
          "- [ ] Look at **Today**, **This week** and **Upcoming** in the sidebar",
          "- [ ] Select a task and press **W** (plan this week), **N** (next week) or **U** (due date)",
          "- [ ] Click **Connect AI agents** and ask Claude or Codex: *What's on my plate this week?*",
          "- [ ] Embed a live list in your daily note with a ```sublinear code block",
        ].join("\n"),
      },
      me,
    );
    await ws.create(
      {
        title: "Write the migration plan",
        project: "example-migration",
        priority: 2,
        assignee: me,
        cycle: cur,
        description: "Link the plan note here, e.g. [[Migration plan]], so agents can read it.\n\n- [ ] Current state\n- [ ] Rollout steps\n- [ ] Risks",
      },
      me,
    );
    await ws.create(
      { title: "Draft rollout announcement", project: "example-migration", priority: 3, assignee: "agent:claude", cycle: shiftCycle(cur, 1), labels: ["docs"], description: "Delegated to an agent: it drafts into a vault note and sends it back for review." },
      me,
    );
    await ws.create({ title: "Prepare 1:1 notes", workstream: "team", priority: 3, assignee: me, due: parseDue("fri", now), blockedBy: [welcome.id] }, me);
    await ws.create({ title: "Someday: clean up old dashboards", workstream: "platform", status: "Backlog", priority: 4 }, me);
  }

  private onFileEvent(f: Pick<TAbstractFile, "path">, removed = false) {
    const prefix = this.settings.folder + "/";
    if (!f.path.startsWith(prefix)) return;
    const rel = f.path.slice(prefix.length);
    if (rel.startsWith(ISSUES_DIR + "/") && rel.endsWith(".md") && !rel.slice(ISSUES_DIR.length + 1).includes("/")) {
      if (removed) {
        this.ws.forgetPath(rel);
        this.changed();
      } else this.ws.reloadIssueFile(rel).then(() => this.changed());
    } else if (rel === CONFIG_FILE || rel.startsWith("projects/") || rel.startsWith("workstreams/")) {
      if (this.reloadTimer) window.clearTimeout(this.reloadTimer);
      this.reloadTimer = window.setTimeout(() => this.reload(), 150);
    }
  }

  /** Debounced fan-out of "data changed" to views, embeds and the status bar. */
  changed() {
    if (this.changeTimer) window.clearTimeout(this.changeTimer);
    this.changeTimer = window.setTimeout(() => {
      this.changeTimer = null;
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) (leaf.view as SublinearView).scheduleRender();
      for (const e of this.embeds) e.render();
      this.updateStatusBar();
    }, 40);
  }

  private updateStatusBar() {
    const sb = this.statusBar;
    if (!sb) return;
    sb.empty();
    if (!this.settings.showStatusBar || !this.ready) return sb.hide();
    sb.show();
    const ws = this.ws;
    const s = ws.stats();
    const today = ymd(ws.now());
    const open = ["backlog", "unstarted", "started", "review"] as const;
    const due = ws.query({ statusType: [...open], dueBefore: today });
    const overdue = due.filter((i) => i.due! < today).length;
    const week = ws.query({ cycle: "this", statusType: [...open] }).length;
    sb.createSpan({ text: `☰ ${week} this week`, attr: { "aria-label": "Open tasks planned for this week" } });
    if (due.length) sb.createSpan({ cls: overdue ? "tl-statusbar-overdue" : "", text: ` · ${overdue ? `${overdue} overdue` : `${due.length} due today`}` });
    if (s.review) sb.createSpan({ text: ` · ${s.review} to review`, attr: { "aria-label": "In review" } });
    if (s.agentsActive) sb.createSpan({ cls: "tl-statusbar-live", text: ` · ⚡ ${s.agentsActive} agent${s.agentsActive > 1 ? "s" : ""}` });
  }

  // ───────────────────────────── navigation ─────────────────────────────

  async activateView(scope?: SublinearView["state"]["scope"], selected?: string): Promise<SublinearView> {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await this.app.workspace.revealLeaf(leaf);
    const view = leaf.view as SublinearView;
    if (scope) view.state.scope = scope;
    if (selected !== undefined) view.state.selected = selected;
    view.render();
    return view;
  }

  async revealIssue(id: string) {
    const view = await this.activateView();
    const issue = this.ws.get(id);
    // Make sure the issue is visible in the current scope.
    if (issue && view.state.scope !== "all") view.state.scope = "all";
    view.select(id);
  }

  fullPath(rel: string): string {
    return this.fs.full(rel);
  }

  workspaceAbsPath(): string {
    const a = this.app.vault.adapter;
    if (a instanceof FileSystemAdapter) return nodePath.join(a.getBasePath(), this.settings.folder);
    return this.settings.folder;
  }

  expandHome(p: string): string {
    return nodePath.resolve(p.startsWith("~") ? nodePath.join(os.homedir(), p.slice(1)) : p);
  }

  async openPath(rel: string) {
    const f = this.app.vault.getAbstractFileByPath(this.fullPath(rel));
    if (f instanceof TFile) await this.app.workspace.getLeaf("tab").openFile(f);
    else new Notice(`Not found: ${rel}`);
  }

  openIssueNote(issue: Issue) {
    return this.openPath(issue.path);
  }

  /** The issue the user is "on": selected in the Sublinear view, or the open issue note. */
  currentIssue(): Issue | undefined {
    const view = this.app.workspace.getActiveViewOfType(SublinearView);
    if (view?.state.selected) return this.ws.get(view.state.selected);
    const file = this.app.workspace.getActiveFile();
    const prefix = this.fullPath(ISSUES_DIR) + "/";
    if (file && file.path.startsWith(prefix)) return this.ws.all().find((i) => this.fullPath(i.path) === file.path);
    return undefined;
  }

  // ───────────────────────────── actions ─────────────────────────────

  openCreate(defaults: Partial<CreateIssueInput> = {}) {
    if (!this.ready) return void this.activateView();
    new CreateIssueModal(this, defaults).open();
  }

  onIssueCreated(issue: Issue) {
    const view = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view as SublinearView | undefined;
    if (view) view.state.selected = issue.id;
    this.changed();
  }

  async quickCreate(text: string, defaults: Partial<CreateIssueInput> = {}) {
    const q = parseQuickAdd(text, this.ws.config);
    const issue = await this.ws.create({ ...defaults, ...Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length))), title: q.title } as CreateIssueInput, this.me);
    this.changed();
    return issue;
  }

  newWorkstream() {
    new PromptModal(this.app, "New workstream", "", async (name) => {
      const n = name.trim();
      if (!n) return;
      const slug = slugify(n, 40);
      await this.ws.saveWorkstream({ slug, name: n, status: "active", description: "" });
      this.changed();
      (await this.activateView()).setScope(`ws:${slug}`);
    }, { placeholder: "An ongoing area, e.g. Payments platform, On-call, Hiring", cta: "Create workstream" }).open();
  }

  newProject(workstream?: string) {
    new PromptModal(this.app, "New project", "", (name) => {
      const n = name.trim();
      if (!n) return;
      const create = (ws?: string) =>
        new PromptModal(
          this.app,
          `Target date for “${n}” (optional)`,
          "",
          async (target) => {
            const slug = slugify(n, 40);
            let t: string | undefined;
            try {
              t = target.trim() ? parseDue(target, this.ws.now()) : undefined;
            } catch (e) {
              new Notice((e as Error).message);
            }
            await this.ws.saveProject({ slug, name: n, status: "active", workstream: ws, lead: this.me, target: t, links: [], description: "" });
            this.changed();
            (await this.activateView()).setScope(`project:${slug}`);
          },
          { placeholder: "eom, +6w, 2026-03-31", cta: "Create project" },
        ).open();
      if (workstream || !this.ws.allWorkstreams().length) return create(workstream);
      new ScopeSuggestModal(this.app, this.ws, "Which workstream is it part of?", (sc) => create(sc.workstream), { workstreamsOnly: true }).open();
    }, { placeholder: "A finite effort, e.g. Migrate billing to Stripe v3" }).open();
  }

  /** Move an issue to a project or workstream via a fuzzy picker. */
  pickScope(issue: Issue) {
    new ScopeSuggestModal(this.app, this.ws, `Move ${issue.id} to…`, async (sc) => {
      await this.ws.update(issue.id, { project: sc.project, workstream: sc.workstream }, this.me);
      this.changed();
    }).open();
  }

  /** Write a standup / weekly report to a note under Sublinear/reports and open it. */
  async openReport(style: "standup" | "weekly") {
    const ws = this.ws;
    const { markdown } = buildReport(ws, { style, since: style === "standup" ? "yesterday" : "7d" });
    const name = style === "standup" ? `${ymd(ws.now())} standup` : `${ws.currentCycle()} weekly report`;
    await this.fs.mkdir("reports");
    await this.fs.write(`reports/${name}.md`, markdown);
    await this.openPath(`reports/${name}.md`);
  }

  /** Hand an issue to an agent: assign, make sure it's pickable, copy the launch command. */
  async delegate(issue: Issue, agent: string) {
    const t = this.ws.statusType(issue.status);
    await this.ws.update(
      issue.id,
      { assignee: agent, ...(t === "backlog" ? { status: this.ws.firstStatusOfType("unstarted") } : {}) },
      this.me,
    );
    const updated = this.ws.require(issue.id);
    navigator.clipboard.writeText(this.launchCommand(updated));
    new Notice(`${issue.id} delegated to ${agent.replace("agent:", "")}. Launch command copied — paste it in a terminal, or let a running agent pick it up with sublinear next.`, 8000);
    this.changed();
  }

  launchCommand(issue: Issue): string {
    const agentId = issue.assignee?.startsWith("agent:") ? issue.assignee.slice(6) : this.ws.config.agents[0]?.id;
    const agent = this.ws.config.agents.find((a) => a.id === agentId) ?? this.ws.config.agents[0];
    const tmpl = agent?.command || "claude {prompt}";
    const cmd = tmpl.replace("{prompt}", shellQuote(agentPrompt(issue)));
    // Agents work in the vault, where they can read and write notes.
    const a = this.app.vault.adapter;
    return a instanceof FileSystemAdapter ? `cd ${shellQuote(a.getBasePath())} && ${cmd}` : cmd;
  }

  copyPrompt(issue: Issue) {
    navigator.clipboard.writeText(agentPrompt(issue));
    new Notice("Agent prompt copied");
  }

  linkResolver(sourcePath: string): LinkResolver {
    return async (link) => {
      const f = this.app.metadataCache.getFirstLinkpathDest(link, sourcePath);
      if (!f) return undefined;
      return { link, path: f.path, content: await this.app.vault.cachedRead(f) };
    };
  }

  async copyContext(id: string) {
    const issue = this.ws.require(id);
    const md = await buildContext(this.ws, id, { resolve: this.linkResolver(this.fullPath(issue.path)) });
    navigator.clipboard.writeText(md);
    new Notice(`Full context for ${id} copied (${md.length.toLocaleString()} chars)`);
  }

  openAgentSetup() {
    if (!this.ready) return void new Notice("Create the Sublinear workspace first");
    new AgentSetupModal(this).open();
  }

  // ───────────────────────────── commands ─────────────────────────────

  private registerCommands() {
    const withIssue = (fn: (i: Issue) => void) => (checking: boolean) => {
      const i = this.ready ? this.currentIssue() : undefined;
      if (!i) return false;
      if (!checking) fn(i);
      return true;
    };
    this.addCommand({ id: "open", name: "Open Sublinear", callback: () => this.activateView() });
    this.addCommand({ id: "open-inbox", name: "Open inbox", callback: () => this.activateView("inbox") });
    this.addCommand({ id: "open-today", name: "Open today", callback: () => this.activateView("today") });
    this.addCommand({ id: "open-week", name: "Open this week", callback: () => this.activateView("week") });
    this.addCommand({ id: "open-upcoming", name: "Open upcoming", callback: () => this.activateView("upcoming") });
    this.addCommand({ id: "standup", name: "Write standup note", checkCallback: (c) => (this.ready ? (c || this.openReport("standup"), true) : false) });
    this.addCommand({ id: "weekly-report", name: "Write weekly report note", checkCallback: (c) => (this.ready ? (c || this.openReport("weekly"), true) : false) });
    this.addCommand({ id: "open-agents", name: "Open agents dashboard", callback: () => this.activateView("agents") });
    this.addCommand({ id: "create-issue", name: "Create issue", callback: () => this.openCreate() });
    this.addCommand({
      id: "create-issue-from-selection",
      name: "Create issue from selection",
      editorCheckCallback: (checking, editor, ctx) => {
        if (!this.ready) return false;
        const sel = editor.getSelection().trim();
        if (!sel) return false;
        if (!checking) {
          const [first, ...rest] = sel.split("\n");
          const src = ctx.file ? `\n\nFrom [[${ctx.file.basename}]]` : "";
          new CreateIssueModal(this, { title: first.replace(/^[-*]\s+(\[.\]\s+)?/, ""), description: rest.join("\n").trim() + src }).open();
        }
        return true;
      },
    });
    this.addCommand({
      id: "search-issues",
      name: "Search issues",
      checkCallback: (checking) => {
        if (!this.ready) return false;
        if (!checking) new IssueSuggestModal(this.app, this.ws.sort(this.ws.all()), (i) => this.revealIssue(i.id)).open();
        return true;
      },
    });
    this.addCommand({
      id: "set-status",
      name: "Set status of current issue",
      checkCallback: withIssue((i) =>
        statusMenu(this.ws, document.body, i.status, (s) => this.ws.update(i.id, { status: s }, this.me).then(() => this.changed())),
      ),
    });
    this.addCommand({ id: "copy-agent-prompt", name: "Copy agent prompt for current issue", checkCallback: withIssue((i) => this.copyPrompt(i)) });
    this.addCommand({ id: "copy-agent-context", name: "Copy full agent context for current issue", checkCallback: withIssue((i) => this.copyContext(i.id)) });
    this.addCommand({
      id: "plan-this-week",
      name: "Plan current issue for this week",
      checkCallback: withIssue((i) => this.ws.update(i.id, { cycle: this.ws.currentCycle() }, this.me).then(() => this.changed())),
    });
    this.addCommand({ id: "move-to-project", name: "Move current issue to project…", checkCallback: withIssue((i) => this.pickScope(i)) });
    this.addCommand({
      id: "delegate",
      name: "Delegate current issue to default agent",
      checkCallback: withIssue((i) => {
        const a = this.ws.config.agents[0];
        if (a) this.delegate(i, `agent:${a.id}`);
      }),
    });
    this.addCommand({ id: "reveal-current", name: "Reveal current issue in Sublinear", checkCallback: withIssue((i) => this.revealIssue(i.id)) });
    this.addCommand({ id: "connect-agents", name: "Connect AI agents (CLI, skill, MCP)", callback: () => this.openAgentSetup() });
    this.addCommand({ id: "new-project", name: "Create project", checkCallback: (c) => (this.ready ? (c || this.newProject(), true) : false) });
    this.addCommand({ id: "new-workstream", name: "Create workstream", checkCallback: (c) => (this.ready ? (c || this.newWorkstream(), true) : false) });
    this.addCommand({ id: "init", name: "Initialize workspace", checkCallback: (c) => (!this.ready ? (c || this.initWorkspace(true), true) : false) });
    this.addCommand({ id: "reload", name: "Reload issues from disk", callback: () => this.reload() });

    // Turn bare issue ids in reading view into links that open the issue.
    this.registerMarkdownPostProcessor((el) => {
      if (!this.ready) return;
      const re = new RegExp(`\\b${this.ws.config.key}-\\d+\\b`, "g");
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const hits: Text[] = [];
      while (walker.nextNode()) {
        const n = walker.currentNode as Text;
        if (re.test(n.data) && !n.parentElement?.closest("a, code, pre, .tl-embed")) hits.push(n);
        re.lastIndex = 0;
      }
      for (const n of hits) {
        const frag = document.createDocumentFragment();
        let last = 0;
        for (const m of n.data.matchAll(re)) {
          const issue = this.ws.get(m[0]);
          if (!issue) continue;
          frag.append(n.data.slice(last, m.index));
          const a = createEl("a", { cls: "tl-issue-ref", text: m[0], attr: { "aria-label": `${issue.title} · ${issue.status}` } });
          a.onclick = (e) => (e.preventDefault(), this.revealIssue(issue.id));
          frag.append(a);
          last = m.index! + m[0].length;
        }
        if (last === 0) continue;
        frag.append(n.data.slice(last));
        n.replaceWith(frag);
      }
    });
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async onExternalSettingsChange() {
    await this.loadSettings();
    await this.rebind();
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

