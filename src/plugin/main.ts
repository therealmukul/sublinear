import * as os from "os";
import * as nodePath from "path";
import { FileSystemAdapter, Notice, Plugin, TFile, type TAbstractFile } from "obsidian";
import { reviewCount } from "../core/activity";
import { agentPrompt, buildIssueContext, type LinkResolver } from "../core/context";
import { parseDue, ymd } from "../core/dates";
import { parseQuickAdd } from "../core/quickadd";
import { buildReport } from "../core/report";
import { CONFIG_FILE, ISSUES_DIR, LEGACY_WORKSTREAMS_DIR, PROJECTS_DIR, REVIEWS_FILE, slugify, Workspace, type CreateIssueInput } from "../core/store";
import type { Issue, Project } from "../core/types";
import { ObsidianFs } from "./obsidianFs";
import { DEFAULT_SETTINGS, SublinearSettingTab, type SublinearSettings } from "./settings";
import { CreateIssueModal } from "./ui/createModal";
import { SublinearEmbed } from "./ui/embed";
import { IssueSuggestModal, ProjectSuggestModal, PromptModal, statusMenu } from "./ui/pickers";
import { AgentSetupModal } from "./ui/setup";
import { SublinearView, VIEW_TYPE, type Scope } from "./ui/view";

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
    this.statusBar.onclick = () => this.activateView("week");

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
      // Agent claims expire on their own; keep the status bar honest.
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

  /** Start empty: no sample data to delete. The empty states teach the rest. */
  async initWorkspace() {
    await this.ws.init();
    await this.ws.load();
    this.ready = true;
    this.changed();
    new Notice(`Sublinear workspace ready in ${this.settings.folder}/`);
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
    } else if (rel === REVIEWS_FILE) {
      this.ws.reloadReviews().then(() => this.changed());
    } else if (rel === CONFIG_FILE || rel.startsWith(PROJECTS_DIR + "/") || rel.startsWith(LEGACY_WORKSTREAMS_DIR + "/")) {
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
    if (!this.ready) return sb.hide();
    sb.show();
    const ws = this.ws;
    const today = ymd(ws.now());
    const open = ["todo", "doing", "review"] as const;
    const due = ws.query({ statusType: [...open], dueBefore: today });
    const overdue = due.filter((i) => i.due! < today).length;
    const week = ws.query({ week: "this", statusType: [...open] }).length;
    const { review, questions } = ws.needsYou(this.me);
    const live = ws.all().filter((i) => ws.isLeaseActive(i)).length;
    sb.createSpan({ text: `☰ ${week} this week`, attr: { "aria-label": "Open issues planned for this week" } });
    if (due.length) sb.createSpan({ cls: overdue ? "tl-statusbar-overdue" : "", text: ` · ${overdue ? `${overdue} overdue` : `${due.length} due today`}` });
    if (review.length + questions.length) sb.createSpan({ text: ` · ${review.length + questions.length} need you`, attr: { "aria-label": "Inbox" } });
    const toReview = reviewCount(ws);
    if (toReview.events) {
      const r = sb.createSpan({ cls: "tl-statusbar-review", text: ` · 👁 ${toReview.events} agent update${toReview.events > 1 ? "s" : ""} to review` });
      r.setAttr("aria-label", "Open Activity");
      r.onclick = (e) => (e.stopPropagation(), this.activateView("activity"));
    }
    if (live) sb.createSpan({ cls: "tl-statusbar-live", text: ` · ⚡ ${live} agent${live > 1 ? "s" : ""}` });
  }

  // ───────────────────────────── navigation ─────────────────────────────

  async activateView(scope?: Scope, selected?: string): Promise<SublinearView> {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await this.app.workspace.revealLeaf(leaf);
    const view = leaf.view as SublinearView;
    if (scope || selected !== undefined) await view.goTo(scope, selected ?? (scope ? undefined : view.state.selected));
    else view.render();
    return view;
  }

  /** Show an issue in the place it lives: its project, the week, or the backlog. */
  async revealIssue(id: string) {
    const issue = this.ws.get(id);
    if (!issue) return;
    const scope: Scope = issue.project ? `project:${issue.project}` : issue.week ? "week" : this.ws.isBacklog(issue) ? "backlog" : "all";
    await this.activateView(scope, id);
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
    const q = parseQuickAdd(text);
    const set = Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length)));
    const issue = await this.ws.create({ ...defaults, ...set, title: q.title } as CreateIssueInput, this.me);
    this.changed();
    return issue;
  }

  /** New project (or sub-project): name, then an optional target date. */
  newProject(parent?: string) {
    if (!this.ready) return void new Notice("Create the Sublinear workspace first");
    const title = parent ? `New sub-project of ${this.ws.project(parent)?.name ?? parent}` : "New project";
    new PromptModal(this.app, title, "", (name) => {
      const n = name.trim();
      if (!n) return;
      new PromptModal(
        this.app,
        `Target date for “${n}” (optional)`,
        "",
        async (target) => {
          let t: string | undefined;
          try {
            t = target.trim() ? parseDue(target, this.ws.now()) : undefined;
          } catch (e) {
            new Notice((e as Error).message);
          }
          let slug = slugify(n, 40);
          for (let k = 2; this.ws.project(slug); k++) slug = `${slugify(n, 37)}-${k}`;
          await this.ws.upsertProject(slug, { name: n, parent, target: t }, this.me);
          this.changed();
          (await this.activateView()).setScope(`project:${slug}`);
        },
        { placeholder: "Leave empty for an ongoing area. Or: eom, +6w, 2026-03-31", cta: "Create project" },
      ).open();
    }, { placeholder: "e.g. Payments platform, Migrate billing to Stripe v3, Hiring" }).open();
  }

  /** Nest a project under another one (or move it to the top level). */
  pickParent(p: Project) {
    const exclude = new Set([p.slug, ...this.ws.descendants(p.slug)]);
    new ProjectSuggestModal(this.app, this.ws, `Move ${p.name} into…`, async (slug) => {
      try {
        await this.ws.upsertProject(p.slug, { parent: slug ?? "" }, this.me);
      } catch (e) {
        new Notice((e as Error).message);
      }
      this.changed();
    }, { allowNone: true, exclude }).open();
  }

  /** Move an issue to a project via a fuzzy picker. */
  pickProject(issue: Issue) {
    new ProjectSuggestModal(this.app, this.ws, `Move ${issue.id} to…`, async (slug) => {
      await this.ws.update(issue.id, { project: slug }, this.me);
      this.changed();
    }, { allowNone: true }).open();
  }

  /** Write a standup / weekly report to a note under Sublinear/reports and open it. */
  async openReport(style: "standup" | "weekly") {
    const ws = this.ws;
    const { markdown } = buildReport(ws, { style, since: style === "standup" ? "yesterday" : "7d" });
    const name = style === "standup" ? `${ymd(ws.now())} standup` : `${ws.currentWeek()} weekly report`;
    await this.fs.mkdir("reports");
    await this.fs.write(`reports/${name}.md`, markdown);
    await this.openPath(`reports/${name}.md`);
  }

  /**
   * Hand an issue to an agent (or take it back). Delegated work stays Todo
   * until the agent starts it; the launch command goes on the clipboard.
   */
  async delegate(issue: Issue, agent: string | undefined) {
    const reopen = agent && this.ws.isClosed(issue) ? { status: "Todo" } : {};
    await this.ws.update(issue.id, { agent: agent ?? "", ...reopen }, this.me);
    this.changed();
    if (!agent) return void new Notice(`${issue.id} is yours again`);
    const updated = this.ws.require(issue.id);
    navigator.clipboard.writeText(this.launchCommand(updated));
    new Notice(`${issue.id} delegated to ${agent}. Launch command copied: paste it in a terminal, or a running agent picks it up with "sublinear start".`, 8000);
  }

  launchCommand(issue: Issue): string {
    const agent = this.ws.config.agents.find((a) => a.id === issue.agent) ?? this.ws.config.agents[0];
    const tmpl = agent?.command || `${agent?.id ?? "claude"} {prompt}`;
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
    const md = await buildIssueContext(this.ws, id, { resolve: this.linkResolver(this.fullPath(issue.path)) });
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
    const whenReady = (fn: () => void) => (checking: boolean) => {
      if (!this.ready) return false;
      if (!checking) fn();
      return true;
    };
    const update = (i: Issue, patch: Parameters<Workspace["update"]>[1]) => this.ws.update(i.id, patch, this.me).then(() => this.changed());

    this.addCommand({ id: "open", name: "Open Sublinear", callback: () => this.activateView() });
    this.addCommand({ id: "open-inbox", name: "Open inbox", callback: () => this.activateView("inbox") });
    this.addCommand({ id: "open-activity", name: "Open activity (review agent work)", callback: () => this.activateView("activity") });
    this.addCommand({ id: "open-week", name: "Open this week", callback: () => this.activateView("week") });
    this.addCommand({ id: "open-backlog", name: "Open backlog", callback: () => this.activateView("backlog") });
    this.addCommand({ id: "open-everything", name: "Open everything (all issues)", callback: () => this.activateView("all") });
    this.addCommand({
      id: "toggle-board",
      name: "Toggle list / board",
      callback: async () => {
        const v = await this.activateView();
        v.setLayout(v.state.layout === "board" ? "list" : "board");
      },
    });
    this.addCommand({
      id: "open-project",
      name: "Open project…",
      checkCallback: whenReady(() =>
        new ProjectSuggestModal(this.app, this.ws, "Open project", (slug) => slug && this.activateView(`project:${slug}`), { includeDone: true }).open(),
      ),
    });
    this.addCommand({ id: "standup", name: "Write standup note", checkCallback: whenReady(() => this.openReport("standup")) });
    this.addCommand({ id: "weekly-report", name: "Write weekly report note", checkCallback: whenReady(() => this.openReport("weekly")) });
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
      checkCallback: whenReady(() => new IssueSuggestModal(this.app, this.ws.sort(this.ws.all()), (i) => this.revealIssue(i.id)).open()),
    });
    this.addCommand({
      id: "set-status",
      name: "Set status of current issue",
      checkCallback: withIssue((i) => statusMenu(document.body, i.status, (s) => update(i, { status: s }))),
    });
    this.addCommand({ id: "plan-this-week", name: "Plan current issue for this week", checkCallback: withIssue((i) => update(i, { week: this.ws.currentWeek() })) });
    this.addCommand({ id: "toggle-important", name: "Toggle important on current issue", checkCallback: withIssue((i) => update(i, { important: !i.important })) });
    this.addCommand({ id: "move-to-project", name: "Move current issue to project…", checkCallback: withIssue((i) => this.pickProject(i)) });
    this.addCommand({
      id: "delegate",
      name: "Delegate current issue to default agent",
      checkCallback: withIssue((i) => {
        const a = this.ws.config.agents[0];
        if (a) this.delegate(i, a.id);
      }),
    });
    this.addCommand({ id: "copy-agent-prompt", name: "Copy agent prompt for current issue", checkCallback: withIssue((i) => this.copyPrompt(i)) });
    this.addCommand({ id: "copy-agent-context", name: "Copy full agent context for current issue", checkCallback: withIssue((i) => this.copyContext(i.id)) });
    this.addCommand({ id: "reveal-current", name: "Reveal current issue in Sublinear", checkCallback: withIssue((i) => this.revealIssue(i.id)) });
    this.addCommand({ id: "connect-agents", name: "Connect AI agents (CLI, skill, MCP)", callback: () => this.openAgentSetup() });
    this.addCommand({ id: "new-project", name: "Create project", checkCallback: whenReady(() => this.newProject()) });
    this.addCommand({ id: "init", name: "Initialize workspace", checkCallback: (c) => (!this.ready ? (c || this.initWorkspace(), true) : false) });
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
