import { ItemView, Menu, Notice, setIcon, type WorkspaceLeaf } from "obsidian";
import { PRIORITY_LABELS, type Issue, type Priority } from "../../core/types";
import type TasklinePlugin from "../main";
import { IssueDetail } from "./detail";
import { avatar, displayName, isAgent, labelChip, priorityIcon, relTime, statusIcon } from "./icons";
import { assigneeMenu, labelMenu, priorityMenu, PromptModal, statusMenu } from "./pickers";

export const VIEW_TYPE = "taskline-view";

type Scope = "inbox" | "my" | "active" | "backlog" | "all" | "agents" | "review" | `project:${string}`;
type Layout = "list" | "board";
type GroupBy = "status" | "priority" | "assignee" | "project" | "none";

interface ViewState {
  scope: Scope;
  layout: Layout;
  groupBy: GroupBy;
  showClosed: boolean;
  navCollapsed: boolean;
  selected?: string;
}

export class TasklineView extends ItemView {
  state: ViewState = { scope: "active", layout: "list", groupBy: "status", showClosed: false, navCollapsed: false };
  private filter = "";
  private collapsed = new Set<string>();
  private rows: Issue[] = [];
  private detail!: IssueDetail;
  private navEl!: HTMLElement;
  private mainEl!: HTMLElement;
  private detailEl!: HTMLElement;
  private detailStale = false;
  private renderTimer: number | null = null;

  constructor(leaf: WorkspaceLeaf, private plugin: TasklinePlugin) {
    super(leaf);
  }

  getViewType() {
    return VIEW_TYPE;
  }
  getDisplayText() {
    return "Taskline";
  }
  getIcon() {
    return "list-todo";
  }

  getState(): Record<string, unknown> {
    return { ...this.state };
  }

  async setState(state: Partial<ViewState>, result: { history: boolean }) {
    this.state = { ...this.state, ...state };
    if (this.detail) this.render();
    return super.setState(state, result);
  }

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass("tl-root");
    this.navEl = root.createDiv({ cls: "tl-nav" });
    this.mainEl = root.createDiv({ cls: "tl-main" });
    this.detailEl = root.createDiv({ cls: "tl-detail" });
    this.detail = new IssueDetail(this.plugin, this.detailEl, () => this.select(undefined), (id) => this.select(id));

    this.registerDomEvent(root, "keydown", (e) => this.onKey(e));
    this.registerDomEvent(this.detailEl, "focusout", () => {
      setTimeout(() => {
        if (this.detailStale && !this.detail.isBusy()) this.render();
      }, 50);
    });
    root.tabIndex = -1;
    // Relative times + lease expiry tick.
    this.registerInterval(window.setInterval(() => this.scheduleRender(), 30_000));
    this.render();
  }

  async onClose() {
    this.detail?.destroy();
  }

  /** Called by the plugin whenever the workspace changes on disk. */
  scheduleRender() {
    if (this.renderTimer) window.clearTimeout(this.renderTimer);
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      this.render();
    }, 60);
  }

  select(id: string | undefined) {
    this.state.selected = id;
    this.render();
    if (!id) this.contentEl.focus();
  }

  setScope(scope: Scope) {
    this.state.scope = scope;
    this.state.selected = undefined;
    this.render();
  }

  render() {
    this.contentEl.toggleClass("tl-onboarding-mode", !this.plugin.ready);
    if (!this.plugin.ready) {
      this.renderOnboarding();
      return;
    }
    this.contentEl.toggleClass("tl-nav-collapsed", this.state.navCollapsed);
    this.renderNav();
    this.renderMain();
    const has = !!this.state.selected && !!this.plugin.ws.get(this.state.selected);
    this.contentEl.toggleClass("tl-has-detail", has);
    if (has) {
      if (this.detail.isBusy() && this.detail.issueId === this.state.selected) this.detailStale = true;
      else {
        this.detailStale = false;
        this.detail.open(this.state.selected!);
      }
    } else {
      this.detail.issueId = null;
      this.detailEl.empty();
    }
  }

  // ───────────────────────────── onboarding ─────────────────────────────

  private renderOnboarding() {
    const root = this.contentEl;
    this.navEl.empty();
    this.detailEl.empty();
    this.mainEl.empty();
    const box = this.mainEl.createDiv({ cls: "tl-onboarding" });
    setIcon(box.createDiv({ cls: "tl-onboarding-icon" }), "list-todo");
    box.createEl("h2", { text: "Welcome to Taskline" });
    box.createEl("p", {
      text: `Linear-style issue tracking for you and your coding agents. Issues are markdown files in "${this.plugin.settings.folder}/" — agents work on them through the taskline CLI or MCP server.`,
    });
    const b = box.createEl("button", { cls: "mod-cta", text: "Create workspace" });
    b.onclick = async () => {
      await this.plugin.initWorkspace(true);
      this.render();
    };
    root.removeClass("tl-has-detail");
  }

  // ───────────────────────────── nav ─────────────────────────────

  private renderNav() {
    const ws = this.plugin.ws;
    const nav = this.navEl;
    nav.empty();
    const head = nav.createDiv({ cls: "tl-nav-head" });
    head.createSpan({ cls: "tl-key-badge", text: ws.config.key });
    head.createSpan({ cls: "tl-nav-title", text: "Taskline" });
    head.createDiv({ cls: "tl-spacer" });
    const newBtn = head.createEl("button", { cls: "tl-icon-btn clickable-icon", attr: { "aria-label": "New issue (C)" } });
    setIcon(newBtn, "square-pen");
    newBtn.onclick = () => this.plugin.openCreate(this.defaultsForScope());

    const item = (scope: Scope, icon: string, label: string, count?: number, accent = false) => {
      const el = nav.createDiv({ cls: "tl-nav-item" + (this.state.scope === scope ? " is-active" : "") });
      setIcon(el.createSpan({ cls: "tl-nav-icon" }), icon);
      el.createSpan({ cls: "tl-nav-label", text: label });
      if (count) el.createSpan({ cls: "tl-nav-count" + (accent ? " is-accent" : ""), text: String(count) });
      el.onclick = () => this.setScope(scope);
    };
    const stats = ws.stats();
    item("inbox", "inbox", "Inbox", this.humanInbox().length, true);
    item("my", "circle-user", "My issues", ws.query({ assignee: [this.plugin.me], statusType: ["unstarted", "started", "review"] }).length);
    item("agents", "bot", "Agents", stats.agentsActive, stats.agentsActive > 0);
    item("review", "git-pull-request", "Review", stats.review, stats.review > 0);
    nav.createDiv({ cls: "tl-nav-section", text: "Issues" });
    item("active", "zap", "Active", stats.unstarted + stats.started + stats.review);
    item("backlog", "archive", "Backlog", stats.backlog);
    item("all", "layers", "All issues");

    const ph = nav.createDiv({ cls: "tl-nav-section tl-nav-section-row" });
    ph.createSpan({ text: "Projects" });
    const addP = ph.createSpan({ cls: "tl-nav-add", attr: { "aria-label": "New project" } });
    setIcon(addP, "plus");
    addP.onclick = () => this.plugin.newProject();
    for (const p of ws.allProjects()) {
      const s = ws.stats({ project: p.slug });
      item(`project:${p.slug}`, "folder-kanban", p.name, s.unstarted + s.started + s.review);
    }

    nav.createDiv({ cls: "tl-spacer-v" });
    const foot = nav.createDiv({ cls: "tl-nav-item tl-nav-foot" });
    setIcon(foot.createSpan({ cls: "tl-nav-icon" }), "plug");
    foot.createSpan({ cls: "tl-nav-label", text: "Connect agents" });
    foot.onclick = () => this.plugin.openAgentSetup();
  }

  private humanInbox(): Issue[] {
    const ws = this.plugin.ws;
    return ws.sort(
      ws.all().filter((i) => {
        if (ws.isClosed(i)) return false;
        if (ws.statusType(i.status) === "review") return true;
        const last = i.comments[i.comments.length - 1];
        if (!last || !isAgent(last.author)) return false;
        const humanAfter = i.activity.some((a) => !isAgent(a.actor) && a.at > last.at);
        return !humanAfter;
      }),
    );
  }

  private defaultsForScope() {
    const s = this.state.scope;
    if (s.startsWith("project:")) return { project: s.slice(8) };
    if (s === "backlog") return { status: this.plugin.ws.firstStatusOfType("backlog") };
    if (s === "my") return { assignee: this.plugin.me };
    return {};
  }

  // ───────────────────────────── main ─────────────────────────────

  private scopeTitle(): string {
    const s = this.state.scope;
    if (s.startsWith("project:")) return this.plugin.ws.project(s.slice(8))?.name ?? s.slice(8);
    return { inbox: "Inbox", my: "My issues", active: "Active", backlog: "Backlog", all: "All issues", agents: "Agents", review: "Review" }[s as string] ?? s;
  }

  private scopedIssues(): Issue[] {
    const ws = this.plugin.ws;
    const s = this.state.scope;
    const open = ["backlog", "unstarted", "started", "review"] as const;
    let list: Issue[];
    if (s === "inbox") list = this.humanInbox();
    else if (s === "my") list = ws.query({ assignee: [this.plugin.me], statusType: this.state.showClosed ? undefined : [...open] });
    else if (s === "active") list = ws.query({ statusType: ["unstarted", "started", "review", ...(this.state.showClosed ? (["completed"] as const) : [])] });
    else if (s === "backlog") list = ws.query({ statusType: ["backlog"] });
    else if (s === "review") list = ws.query({ statusType: ["review"] });
    else if (s.startsWith("project:")) list = ws.query({ project: s.slice(8), statusType: this.state.showClosed ? undefined : [...open] });
    else list = ws.query({ statusType: this.state.showClosed ? undefined : [...open] });
    if (this.filter.trim()) {
      const words = this.filter.toLowerCase().split(/\s+/).filter(Boolean);
      list = list.filter((i) => {
        const hay = `${i.id} ${i.title} ${i.labels.map((l) => "#" + l).join(" ")} @${i.assignee ?? ""} ${i.description}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      });
    }
    return list;
  }

  private renderMain() {
    const main = this.mainEl;
    const prevScroll = main.querySelector(".tl-content")?.scrollTop ?? 0;
    const hadFocus = document.activeElement?.classList.contains("tl-filter");
    main.empty();

    const head = main.createDiv({ cls: "tl-header" });
    const tog = head.createEl("button", { cls: "tl-icon-btn clickable-icon", attr: { "aria-label": "Toggle sidebar" } });
    setIcon(tog, "panel-left");
    tog.onclick = () => ((this.state.navCollapsed = !this.state.navCollapsed), this.render());
    head.createEl("h3", { cls: "tl-header-title", text: this.scopeTitle() });

    const isIssueScope = this.state.scope !== "agents";
    if (isIssueScope) {
      const seg = head.createDiv({ cls: "tl-seg" });
      for (const [l, icon] of [["list", "list"], ["board", "kanban"]] as const) {
        const b = seg.createEl("button", { cls: this.state.layout === l ? "is-active" : "", attr: { "aria-label": l === "list" ? "List" : "Board" } });
        setIcon(b, icon);
        b.onclick = () => ((this.state.layout = l), this.render());
      }
    }
    head.createDiv({ cls: "tl-spacer" });
    if (isIssueScope) {
      const f = head.createEl("input", { cls: "tl-filter", type: "search", attr: { placeholder: "Filter…  ( / )" } });
      f.value = this.filter;
      f.addEventListener("input", () => {
        this.filter = f.value;
        this.renderContentOnly();
      });
      f.addEventListener("keydown", (e) => {
        if (e.key === "Escape") (f.blur(), this.contentEl.focus());
        if (e.key === "ArrowDown") (e.preventDefault(), this.contentEl.focus(), this.move(1));
      });
      if (hadFocus) setTimeout(() => (f.focus(), f.setSelectionRange(f.value.length, f.value.length)), 0);
      const disp = head.createEl("button", { cls: "tl-icon-btn clickable-icon", attr: { "aria-label": "Display options" } });
      setIcon(disp, "sliders-horizontal");
      disp.onclick = (e) => this.displayMenu(e);
    }
    const nb = head.createEl("button", { cls: "mod-cta tl-new-btn", text: "New issue" });
    nb.onclick = () => this.plugin.openCreate(this.defaultsForScope());

    const content = main.createDiv({ cls: "tl-content" });
    this.fillContent(content);
    content.scrollTop = prevScroll;
  }

  private renderContentOnly() {
    const content = this.mainEl.querySelector<HTMLElement>(".tl-content");
    if (!content) return this.render();
    content.empty();
    this.fillContent(content);
  }

  private fillContent(content: HTMLElement) {
    if (this.state.scope === "agents") return this.renderAgents(content);
    if (this.state.scope.startsWith("project:")) this.renderProjectHeader(content, this.state.scope.slice(8));
    const issues = this.scopedIssues();
    this.rows = [];
    if (!issues.length) {
      const e = content.createDiv({ cls: "tl-empty" });
      e.createDiv({ text: this.state.scope === "inbox" ? "Inbox zero. Nothing needs you right now." : "No issues here." });
      if (this.state.scope !== "inbox") e.createDiv({ cls: "tl-muted", text: "Press C to create one." });
      return;
    }
    if (this.state.layout === "board") this.renderBoard(content, issues);
    else this.renderList(content, issues);
  }

  private displayMenu(e: MouseEvent) {
    const m = new Menu();
    for (const g of ["status", "priority", "assignee", "project", "none"] as GroupBy[])
      m.addItem((i) =>
        i.setTitle(`Group by ${g}`).setChecked(this.state.groupBy === g).setSection("group").onClick(() => ((this.state.groupBy = g), this.render())),
      );
    m.addItem((i) =>
      i.setTitle("Show completed").setChecked(this.state.showClosed).setSection("closed").onClick(() => ((this.state.showClosed = !this.state.showClosed), this.render())),
    );
    m.showAtMouseEvent(e);
  }

  // ───────────────────────────── list ─────────────────────────────

  private groups(issues: Issue[]): { key: string; label: string; render?: (el: HTMLElement) => void; items: Issue[] }[] {
    const ws = this.plugin.ws;
    const by = this.state.groupBy;
    if (by === "none") return [{ key: "all", label: "All", items: issues }];
    if (by === "status")
      return ws.config.statuses
        .map((s) => ({ key: s.name, label: s.name, render: (el: HTMLElement) => void statusIcon(el, s), items: issues.filter((i) => i.status === s.name) }))
        .concat([{ key: "?", label: "Other", render: undefined as never, items: issues.filter((i) => !ws.config.statuses.some((s) => s.name === i.status)) }])
        .filter((g) => g.items.length);
    if (by === "priority")
      return ([1, 2, 3, 4, 0] as Priority[])
        .map((p) => ({ key: `p${p}`, label: PRIORITY_LABELS[p], render: (el: HTMLElement) => void priorityIcon(el, p), items: issues.filter((i) => i.priority === p) }))
        .filter((g) => g.items.length);
    const keyOf = (i: Issue) => (by === "assignee" ? i.assignee ?? "" : i.project ?? "");
    const keys = [...new Set(issues.map(keyOf))].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));
    return keys.map((k) => ({
      key: k,
      label: by === "assignee" ? displayName(k || undefined) : k ? ws.project(k)?.name ?? k : "No project",
      render: by === "assignee" ? (el: HTMLElement) => void avatar(el, k || undefined, { size: 16 }) : undefined,
      items: issues.filter((i) => keyOf(i) === k),
    }));
  }

  private renderList(content: HTMLElement, issues: Issue[]) {
    const ws = this.plugin.ws;
    const list = content.createDiv({ cls: "tl-list" });
    for (const g of this.groups(issues)) {
      const closedGroup = this.state.groupBy === "status" && ["completed", "canceled"].includes(ws.statusType(g.key));
      const gk = `${this.state.groupBy}:${g.key}`;
      // Done/Canceled groups start collapsed; `collapsed` records toggles away from the default.
      const isCollapsed = this.collapsed.has(gk) !== closedGroup;
      const gh = list.createDiv({ cls: "tl-group-head" });
      const chev = gh.createSpan({ cls: "tl-chev" + (isCollapsed ? " is-collapsed" : "") });
      setIcon(chev, "chevron-down");
      g.render?.(gh);
      gh.createSpan({ cls: "tl-group-label", text: g.label });
      gh.createSpan({ cls: "tl-group-count", text: String(g.items.length) });
      gh.createDiv({ cls: "tl-spacer" });
      if (this.state.groupBy === "status") {
        const add = gh.createSpan({ cls: "tl-group-add", attr: { "aria-label": `New ${g.label} issue` } });
        setIcon(add, "plus");
        add.onclick = (e) => (e.stopPropagation(), this.plugin.openCreate({ ...this.defaultsForScope(), status: g.key }));
      }
      gh.onclick = () => {
        if (this.collapsed.has(gk)) this.collapsed.delete(gk);
        else this.collapsed.add(gk);
        this.renderContentOnly();
      };
      if (isCollapsed) continue;
      for (const issue of g.items) this.renderRow(list, issue);
    }
  }

  private renderRow(parent: HTMLElement, issue: Issue) {
    const ws = this.plugin.ws;
    this.rows.push(issue);
    const live = ws.isLeaseActive(issue);
    const r = parent.createDiv({ cls: "tl-row" + (issue.id === this.state.selected ? " is-selected" : "") + (live ? " is-live" : "") });
    r.dataset.id = issue.id;
    const pr = r.createSpan({ cls: "tl-row-pri" });
    priorityIcon(pr, issue.priority);
    pr.onclick = (e) => (e.stopPropagation(), priorityMenu(e, issue.priority, (p) => this.mutate(() => ws.update(issue.id, { priority: p }, this.plugin.me))));
    r.createSpan({ cls: "tl-row-id tl-mono", text: issue.id });
    const st = r.createSpan({ cls: "tl-row-status" });
    statusIcon(st, ws.status(issue.status));
    st.onclick = (e) => (e.stopPropagation(), statusMenu(ws, e, issue.status, (s) => this.mutate(() => ws.update(issue.id, { status: s }, this.plugin.me))));
    const t = r.createSpan({ cls: "tl-row-title" });
    if (issue.parent) {
      const p = ws.get(issue.parent);
      if (p) t.createSpan({ cls: "tl-row-parent", text: `${p.title} › ` });
    }
    t.createSpan({ text: issue.title });
    const meta = r.createSpan({ cls: "tl-row-meta" });
    if (ws.isBlocked(issue)) {
      const b = meta.createSpan({ cls: "tl-blocked", attr: { "aria-label": "Blocked" } });
      setIcon(b, "octagon-x");
    }
    const prog = ws.progress(issue);
    if (prog.total) meta.createSpan({ cls: "tl-mini-progress", text: `${prog.done}/${prog.total}` });
    if (issue.comments.length) {
      const c = meta.createSpan({ cls: "tl-meta-comments" });
      setIcon(c, "message-square");
      c.createSpan({ text: String(issue.comments.length) });
    }
    if (issue.pr) {
      const c = meta.createSpan({ cls: "tl-meta-pr", attr: { "aria-label": issue.pr } });
      setIcon(c, "git-pull-request");
    }
    for (const l of issue.labels.slice(0, 3)) labelChip(meta, l, ws.config.labels.find((x) => x.name === l)?.color);
    if (live) meta.createSpan({ cls: "tl-live-pill", text: `${displayName(issue.claimedBy)} working` });
    if (issue.project && !this.state.scope.startsWith("project:")) meta.createSpan({ cls: "tl-proj-pill", text: ws.project(issue.project)?.name ?? issue.project });
    meta.createSpan({ cls: "tl-row-date tl-muted", text: relTime(issue.updated) });
    const av = r.createSpan({ cls: "tl-row-avatar" });
    avatar(av, issue.assignee, { live });
    av.onclick = (e) => (e.stopPropagation(), assigneeMenu(ws, this.plugin.me, e, issue.assignee, (a) => this.mutate(() => ws.update(issue.id, { assignee: a }, this.plugin.me))));

    r.onclick = (e) => {
      if (e.metaKey || e.ctrlKey) this.plugin.openIssueNote(issue);
      else this.select(issue.id === this.state.selected ? undefined : issue.id);
    };
    r.oncontextmenu = (e) => (e.preventDefault(), this.rowMenu(issue, e));
  }

  private rowMenu(issue: Issue, e: MouseEvent) {
    const ws = this.plugin.ws;
    const me = this.plugin.me;
    const m = new Menu();
    m.addItem((i) => i.setTitle("Open").setIcon("panel-right").onClick(() => this.select(issue.id)));
    m.addItem((i) => i.setTitle("Open as note").setIcon("file-text").onClick(() => this.plugin.openIssueNote(issue)));
    m.addSeparator();
    m.addItem((i) => i.setTitle("Status…").setIcon("circle-dot").onClick(() => statusMenu(ws, e, issue.status, (s) => this.mutate(() => ws.update(issue.id, { status: s }, me)))));
    m.addItem((i) => i.setTitle("Priority…").setIcon("signal").onClick(() => priorityMenu(e, issue.priority, (p) => this.mutate(() => ws.update(issue.id, { priority: p }, me)))));
    m.addItem((i) => i.setTitle("Assignee…").setIcon("user").onClick(() => assigneeMenu(ws, me, e, issue.assignee, (a) => this.mutate(() => ws.update(issue.id, { assignee: a }, me)))));
    m.addItem((i) => i.setTitle("Labels…").setIcon("tag").onClick(() => labelMenu(this.app, ws, e, issue.labels, (ls) => this.mutate(() => ws.update(issue.id, { labels: ls }, me)))));
    m.addSeparator();
    for (const a of ws.config.agents)
      m.addItem((i) => i.setTitle(`Delegate to ${a.name}`).setIcon("bot").setSection("agent").onClick(() => this.mutate(() => this.plugin.delegate(issue, `agent:${a.id}`))));
    m.addItem((i) => i.setTitle("Copy agent prompt").setIcon("sparkles").setSection("agent").onClick(() => this.plugin.copyPrompt(issue)));
    m.addItem((i) => i.setTitle("Copy full agent context").setIcon("clipboard-list").setSection("agent").onClick(() => this.plugin.copyContext(issue.id)));
    m.addItem((i) => i.setTitle("Copy branch name").setIcon("git-branch").setSection("copy").onClick(() => this.plugin.copyBranch(issue)));
    m.showAtMouseEvent(e);
  }

  private async mutate(fn: () => Promise<unknown>) {
    try {
      await fn();
      this.scheduleRender();
    } catch (e) {
      new Notice(`Taskline: ${(e as Error).message}`);
    }
  }

  // ───────────────────────────── board ─────────────────────────────

  private renderBoard(content: HTMLElement, issues: Issue[]) {
    const ws = this.plugin.ws;
    const board = content.createDiv({ cls: "tl-board" });
    const statuses = ws.config.statuses.filter((s) => this.state.showClosed || s.type !== "canceled");
    for (const s of statuses) {
      const items = issues.filter((i) => i.status === s.name);
      const col = board.createDiv({ cls: "tl-col" });
      const h = col.createDiv({ cls: "tl-col-head" });
      statusIcon(h, s);
      h.createSpan({ cls: "tl-group-label", text: s.name });
      h.createSpan({ cls: "tl-group-count", text: String(items.length) });
      h.createDiv({ cls: "tl-spacer" });
      const add = h.createSpan({ cls: "tl-group-add" });
      setIcon(add, "plus");
      add.onclick = () => this.plugin.openCreate({ ...this.defaultsForScope(), status: s.name });
      const body = col.createDiv({ cls: "tl-col-body" });
      body.addEventListener("dragover", (e) => (e.preventDefault(), col.addClass("is-drop")));
      body.addEventListener("dragleave", () => col.removeClass("is-drop"));
      body.addEventListener("drop", (e) => {
        e.preventDefault();
        col.removeClass("is-drop");
        const id = e.dataTransfer?.getData("text/taskline-id");
        if (id && ws.get(id)?.status !== s.name) this.mutate(() => ws.update(id, { status: s.name }, this.plugin.me));
      });
      for (const issue of items) {
        this.rows.push(issue);
        const live = ws.isLeaseActive(issue);
        const card = body.createDiv({ cls: "tl-card" + (issue.id === this.state.selected ? " is-selected" : "") + (live ? " is-live" : "") });
        card.dataset.id = issue.id;
        card.draggable = true;
        card.addEventListener("dragstart", (e) => {
          e.dataTransfer?.setData("text/taskline-id", issue.id);
          card.addClass("is-dragging");
        });
        card.addEventListener("dragend", () => card.removeClass("is-dragging"));
        const top = card.createDiv({ cls: "tl-card-top" });
        top.createSpan({ cls: "tl-mono tl-muted", text: issue.id });
        top.createDiv({ cls: "tl-spacer" });
        avatar(top, issue.assignee, { live, size: 18 });
        card.createDiv({ cls: "tl-card-title", text: issue.title });
        const foot = card.createDiv({ cls: "tl-card-foot" });
        priorityIcon(foot, issue.priority);
        if (ws.isBlocked(issue)) setIcon(foot.createSpan({ cls: "tl-blocked" }), "octagon-x");
        const prog = ws.progress(issue);
        if (prog.total) foot.createSpan({ cls: "tl-mini-progress", text: `${prog.done}/${prog.total}` });
        for (const l of issue.labels.slice(0, 2)) labelChip(foot, l, ws.config.labels.find((x) => x.name === l)?.color);
        if (live) foot.createSpan({ cls: "tl-live-pill", text: "working" });
        card.onclick = (e) => (e.metaKey || e.ctrlKey ? this.plugin.openIssueNote(issue) : this.select(issue.id));
        card.oncontextmenu = (e) => (e.preventDefault(), this.rowMenu(issue, e));
      }
    }
  }

  // ───────────────────────────── projects ─────────────────────────────

  private renderProjectHeader(content: HTMLElement, slug: string) {
    const ws = this.plugin.ws;
    const p = ws.project(slug);
    if (!p) return;
    const s = ws.stats({ project: slug });
    const done = s.completed;
    const total = s.total - s.canceled;
    const h = content.createDiv({ cls: "tl-project-head" });
    const info = h.createDiv();
    info.createDiv({ cls: "tl-muted", text: `${p.status}${p.lead ? ` · lead ${p.lead}` : ""}${p.target ? ` · target ${p.target.slice(0, 10)}` : ""}` });
    if (p.repo) info.createDiv({ cls: "tl-mono tl-muted", text: p.repo });
    const bar = h.createDiv({ cls: "tl-project-bar" });
    bar.createDiv({ cls: "tl-project-bar-fill" }).style.width = total ? `${(done / total) * 100}%` : "0";
    h.createSpan({ cls: "tl-muted", text: `${done}/${total} done` });
    const open = h.createEl("button", { cls: "tl-ghost", text: "Open note" });
    open.onclick = () => this.plugin.openPath(p.path);
  }

  // ───────────────────────────── agents ─────────────────────────────

  private renderAgents(content: HTMLElement) {
    const ws = this.plugin.ws;
    this.rows = [];
    const all = ws.all();
    const live = ws.sort(all.filter((i) => ws.isLeaseActive(i)));
    const review = ws.query({ statusType: ["review"] });
    const queued = ws.sort(all.filter((i) => isAgent(i.assignee) && ["unstarted", "backlog"].includes(ws.statusType(i.status)) && !ws.isLeaseActive(i)));
    const asked = this.humanInbox().filter((i) => ws.statusType(i.status) !== "review");

    const cards = content.createDiv({ cls: "tl-stat-cards" });
    const stat = (label: string, n: number, icon: string, accent = false) => {
      const c = cards.createDiv({ cls: "tl-stat" + (accent && n ? " is-accent" : "") });
      setIcon(c.createDiv({ cls: "tl-stat-icon" }), icon);
      c.createDiv({ cls: "tl-stat-n", text: String(n) });
      c.createDiv({ cls: "tl-muted", text: label });
    };
    stat("working now", live.length, "activity", true);
    stat("awaiting review", review.length, "git-pull-request", true);
    stat("questions for you", asked.length, "message-circle-question", true);
    stat("queued for agents", queued.length, "bot");

    const section = (title: string, items: Issue[], empty: string) => {
      content.createDiv({ cls: "tl-section-head", text: `${title} · ${items.length}` });
      const list = content.createDiv({ cls: "tl-list" });
      if (!items.length) list.createDiv({ cls: "tl-muted tl-pad", text: empty });
      for (const i of items) this.renderRow(list, i);
    };
    section("Working now", live, "No agent holds a claim right now.");
    section("Awaiting your review", review, "Nothing to review.");
    if (asked.length) section("Agents asked a question", asked, "");
    section("Delegated, waiting to be picked up", queued, "Assign issues to an agent (or right-click → Delegate) to queue them.");

    content.createDiv({ cls: "tl-section-head", text: "Agent activity" });
    const feed = content.createDiv({ cls: "tl-feed" });
    const events = all
      .flatMap((i) => [
        ...i.activity.filter((a) => isAgent(a.actor)).map((a) => ({ ...a, issue: i })),
        ...i.comments.filter((c) => isAgent(c.author)).map((c) => ({ at: c.at, actor: c.author, text: `commented: ${c.body.split("\n").find((l) => l.trim() && !l.startsWith("**Work summary")) ?? ""}`, issue: i })),
      ])
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 50);
    if (!events.length) feed.createDiv({ cls: "tl-muted tl-pad", text: "No agent activity yet. Click “Connect agents” in the sidebar to set one up." });
    for (const ev of events) {
      const r = feed.createDiv({ cls: "tl-feed-row" });
      avatar(r, ev.actor, { size: 16 });
      r.createSpan({ cls: "tl-activity-actor", text: displayName(ev.actor) });
      const a = r.createEl("a", { cls: "tl-link tl-mono", text: ev.issue.id });
      a.onclick = () => this.select(ev.issue.id);
      r.createSpan({ cls: "tl-activity-text", text: ev.text });
      r.createSpan({ cls: "tl-muted", text: relTime(ev.at) });
    }
  }

  // ───────────────────────────── keyboard ─────────────────────────────

  private move(delta: number) {
    if (!this.rows.length) return;
    const idx = this.rows.findIndex((r) => r.id === this.state.selected);
    const next = this.rows[Math.max(0, Math.min(this.rows.length - 1, idx === -1 ? 0 : idx + delta))];
    this.state.selected = next.id;
    this.render();
    this.contentEl.querySelector(`[data-id="${next.id}"]`)?.scrollIntoView({ block: "nearest" });
  }

  private onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement;
    if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const ws = this.plugin.ws;
    const me = this.plugin.me;
    const sel = this.state.selected ? ws.get(this.state.selected) : undefined;
    const anchor = sel ? this.contentEl.querySelector<HTMLElement>(`[data-id="${sel.id}"]`) ?? this.contentEl : this.contentEl;
    const handled = () => (e.preventDefault(), e.stopPropagation());
    switch (e.key) {
      case "j":
      case "ArrowDown":
        handled();
        return this.move(1);
      case "k":
      case "ArrowUp":
        handled();
        return this.move(-1);
      case "Escape":
        if (this.state.selected) (handled(), this.select(undefined));
        return;
      case "c":
        handled();
        return this.plugin.openCreate(this.defaultsForScope());
      case "/": {
        handled();
        this.mainEl.querySelector<HTMLInputElement>(".tl-filter")?.focus();
        return;
      }
      case "v":
        handled();
        this.state.layout = this.state.layout === "list" ? "board" : "list";
        return this.render();
      case "Enter":
        if (sel) (handled(), this.plugin.openIssueNote(sel));
        return;
    }
    if (!sel) return;
    switch (e.key) {
      case "s":
        handled();
        return statusMenu(ws, anchor, sel.status, (s) => this.mutate(() => ws.update(sel.id, { status: s }, me)));
      case "p":
        handled();
        return priorityMenu(anchor, sel.priority, (p) => this.mutate(() => ws.update(sel.id, { priority: p }, me)));
      case "a":
        handled();
        return assigneeMenu(ws, me, anchor, sel.assignee, (a) => this.mutate(() => ws.update(sel.id, { assignee: a }, me)));
      case "l":
        handled();
        return labelMenu(this.app, ws, anchor, sel.labels, (ls) => this.mutate(() => ws.update(sel.id, { labels: ls }, me)));
      case "i":
        handled();
        return this.mutate(() => ws.update(sel.id, { assignee: me }, me));
      case "d": {
        handled();
        const agent = ws.config.agents[0];
        if (agent) this.mutate(() => this.plugin.delegate(sel, `agent:${agent.id}`));
        return;
      }
      case "r":
        handled();
        return new PromptModal(this.app, `Rename ${sel.id}`, sel.title, (v) => v.trim() && this.mutate(() => ws.update(sel.id, { title: v.trim() }, me))).open();
      case "0":
      case "1":
      case "2":
      case "3":
      case "4":
        handled();
        return this.mutate(() => ws.update(sel.id, { priority: Number(e.key) as Priority }, me));
    }
  }
}
