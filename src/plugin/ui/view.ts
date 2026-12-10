import { Component, ItemView, MarkdownRenderer, Menu, Notice, setIcon, type WorkspaceLeaf } from "obsidian";
import { cycleLabel, daysUntil, dueLabel, parseDue, shiftCycle, ymd } from "../../core/dates";
import { linkLabel, parseLink } from "../../core/links";
import { PRIORITY_LABELS, type Issue, type Priority, type Project, type Workstream } from "../../core/types";
import type { ContextAddition } from "../../core/store";
import type SublinearPlugin from "../main";
import { IssueDetail } from "./detail";
import { avatar, displayName, isAgent, labelChip, priorityIcon, relTime, statusIcon } from "./icons";
import { assigneeMenu, labelMenu, priorityMenu, PromptModal, statusMenu } from "./pickers";

export const VIEW_TYPE = "sublinear-view";

type ContextTarget = { kind: "project"; item: Project } | { kind: "workstream"; item: Workstream };

/** Lucide icon per link kind (see core/links.ts). */
const LINK_ICONS: Record<string, string> = {
  "Google Doc": "file-text",
  "Google Sheet": "sheet",
  "Google Slides": "presentation",
  "Google Form": "clipboard-list",
  "Google Drive": "hard-drive",
  "GitHub PR": "git-pull-request",
  "GitHub issue": "circle-dot",
  GitHub: "github",
  "GitLab MR": "git-merge",
  Figma: "figma",
  Slack: "message-square",
  Notion: "book-open",
  Confluence: "book-open",
  Jira: "ticket",
  Linear: "ticket",
  Miro: "layout-dashboard",
  Loom: "video",
  Office: "file-text",
  Dropbox: "folder",
};

type Scope =
  | "inbox" | "today" | "week" | "upcoming" | "active" | "backlog" | "all" | "agents" | "review"
  | `project:${string}` | `ws:${string}`;
type Layout = "list" | "board";
type GroupBy = "status" | "priority" | "assignee" | "workstream" | "project" | "due" | "none";

interface ViewState {
  scope: Scope;
  layout: Layout;
  groupBy: GroupBy;
  showClosed: boolean;
  navCollapsed: boolean;
  /** Week shown in the "This week" scope, relative to the current one. */
  weekOffset: number;
  selected?: string;
}

export class SublinearView extends ItemView {
  state: ViewState = { scope: "week", layout: "list", groupBy: "status", showClosed: false, navCollapsed: false, weekOffset: 0 };
  private filter = "";
  private collapsed = new Set<string>();
  private rows: Issue[] = [];
  private detail!: IssueDetail;
  private navEl!: HTMLElement;
  private mainEl!: HTMLElement;
  private detailEl!: HTMLElement;
  private detailStale = false;
  private renderTimer: number | null = null;
  /** Owns markdown rendered in the context panel; replaced each render. */
  private ctxComp = new Component();
  /** Projects/workstreams (by scope key) whose context panel the user collapsed. */
  private ctxCollapsed = new Set<string>();

  constructor(leaf: WorkspaceLeaf, private plugin: SublinearPlugin) {
    super(leaf);
  }

  getViewType() {
    return VIEW_TYPE;
  }
  getDisplayText() {
    return "Sublinear";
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
    this.ctxComp.unload();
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
    if (scope === "week" && this.state.scope !== "week") this.state.weekOffset = 0;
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
    box.createEl("h2", { text: "Welcome to Sublinear" });
    box.createEl("p", {
      text: `Track all your work across workstreams and projects — planned by week, with due dates, standups and status reports. Everything is markdown in "${this.plugin.settings.folder}/", and your AI agents (Claude, Codex) can read, plan and update it with you.`,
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
    head.createSpan({ cls: "tl-nav-title", text: "Sublinear" });
    head.createDiv({ cls: "tl-spacer" });
    const newBtn = head.createEl("button", { cls: "tl-icon-btn clickable-icon", attr: { "aria-label": "New issue (C)" } });
    setIcon(newBtn, "square-pen");
    newBtn.onclick = () => this.plugin.openCreate(this.defaultsForScope());

    const item = (scope: Scope, icon: string, label: string, count?: number, accent = false, nested = false) => {
      const el = nav.createDiv({ cls: "tl-nav-item" + (this.state.scope === scope ? " is-active" : "") + (nested ? " is-nested" : "") });
      setIcon(el.createSpan({ cls: "tl-nav-icon" }), icon);
      el.createSpan({ cls: "tl-nav-label", text: label });
      if (count) el.createSpan({ cls: "tl-nav-count" + (accent ? " is-accent" : ""), text: String(count) });
      el.onclick = () => this.setScope(scope);
    };
    const stats = ws.stats();
    const today = ymd(ws.now());
    const open = ["backlog", "unstarted", "started", "review"] as const;
    item("inbox", "inbox", "Inbox", this.humanInbox().length, true);
    const dueToday = this.todayIssues().length;
    item("today", "sun", "Today", dueToday, ws.query({ statusType: [...open], dueBefore: today }).some((i) => i.due! < today));
    item("week", "calendar-range", "This week", ws.query({ cycle: "this", statusType: [...open] }).length);
    item("upcoming", "calendar-clock", "Upcoming", this.upcomingIssues().length);

    nav.createDiv({ cls: "tl-nav-section", text: "Work" });
    item("active", "zap", "Active", stats.unstarted + stats.started + stats.review);
    item("backlog", "archive", "Backlog", stats.backlog);
    item("all", "layers", "All issues");

    nav.createDiv({ cls: "tl-nav-section", text: "Agents" });
    item("agents", "bot", "Agent activity", stats.agentsActive, stats.agentsActive > 0);
    item("review", "eye", "Review", stats.review, stats.review > 0);

    const ph = nav.createDiv({ cls: "tl-nav-section tl-nav-section-row" });
    ph.createSpan({ text: "Workstreams" });
    const addW = ph.createSpan({ cls: "tl-nav-add", attr: { "aria-label": "New workstream or project" } });
    setIcon(addW, "plus");
    addW.onclick = (e) => {
      const m = new Menu();
      m.addItem((i) => i.setTitle("New workstream").setIcon("waypoints").onClick(() => this.plugin.newWorkstream()));
      m.addItem((i) => i.setTitle("New project").setIcon("folder-kanban").onClick(() => this.plugin.newProject()));
      m.showAtMouseEvent(e);
    };
    const openCount = (f: { project?: string; workstream?: string }) => {
      const c = ws.stats(f);
      return c.unstarted + c.started + c.review;
    };
    const live = (st: string) => ["active", "planned"].includes(st);
    for (const w of ws.allWorkstreams().filter((x) => x.status === "active")) {
      item(`ws:${w.slug}`, "waypoints", w.name, openCount({ workstream: w.slug }));
      for (const p of ws.projectsIn(w.slug).filter((x) => live(x.status)))
        item(`project:${p.slug}`, "folder-kanban", p.name, openCount({ project: p.slug }), false, true);
    }
    const loose = ws.allProjects().filter((p) => live(p.status) && (!p.workstream || !ws.workstream(p.workstream)));
    if (loose.length) {
      nav.createDiv({ cls: "tl-nav-section", text: "Projects" });
      for (const p of loose) item(`project:${p.slug}`, "folder-kanban", p.name, openCount({ project: p.slug }));
    }

    nav.createDiv({ cls: "tl-spacer-v" });
    const foot = nav.createDiv({ cls: "tl-nav-item tl-nav-foot" });
    setIcon(foot.createSpan({ cls: "tl-nav-icon" }), "plug");
    foot.createSpan({ cls: "tl-nav-label", text: "Connect AI agents" });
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

  /** In progress, due today or overdue. */
  private todayIssues(): Issue[] {
    const ws = this.plugin.ws;
    const today = ymd(ws.now());
    return ws.sort(
      ws.all().filter((i) => !ws.isClosed(i) && ((i.due && i.due <= today) || ws.statusType(i.status) === "started")),
    );
  }

  /** Everything open with a due date in the next 14 days (incl. overdue). */
  private upcomingIssues(): Issue[] {
    const ws = this.plugin.ws;
    const horizon = parseDue("+14d", ws.now());
    return ws.all().filter((i) => !ws.isClosed(i) && i.due && i.due <= horizon).sort((a, b) => a.due!.localeCompare(b.due!));
  }

  private shownCycle(): string {
    return shiftCycle(this.plugin.ws.currentCycle(), this.state.weekOffset);
  }

  private defaultsForScope(): Record<string, string> {
    const s = this.state.scope;
    if (s.startsWith("project:")) return { project: s.slice(8) };
    if (s.startsWith("ws:")) return { workstream: s.slice(3) };
    if (s === "backlog") return { status: this.plugin.ws.firstStatusOfType("backlog") };
    if (s === "week") return { cycle: this.shownCycle() };
    if (s === "today") return { due: ymd(this.plugin.ws.now()) };
    return {};
  }

  // ───────────────────────────── main ─────────────────────────────

  private scopeTitle(): string {
    const s = this.state.scope;
    if (s.startsWith("project:")) return this.plugin.ws.project(s.slice(8))?.name ?? s.slice(8);
    if (s.startsWith("ws:")) return this.plugin.ws.workstream(s.slice(3))?.name ?? s.slice(3);
    if (s === "week") {
      const o = this.state.weekOffset;
      return o === 0 ? "This week" : o === 1 ? "Next week" : o === -1 ? "Last week" : cycleLabel(this.shownCycle());
    }
    return (
      { inbox: "Inbox", today: "Today", upcoming: "Upcoming", active: "Active", backlog: "Backlog", all: "All issues", agents: "Agent activity", review: "Review" } as Record<string, string>
    )[s] ?? s;
  }

  private scopedIssues(): Issue[] {
    const ws = this.plugin.ws;
    const s = this.state.scope;
    const open = ["backlog", "unstarted", "started", "review"] as const;
    let list: Issue[];
    if (s === "inbox") list = this.humanInbox();
    else if (s === "today") list = this.todayIssues();
    else if (s === "upcoming") list = this.upcomingIssues();
    else if (s === "week")
      list = ws.query({ cycle: this.shownCycle(), statusType: this.state.showClosed ? undefined : [...open] });
    else if (s === "active") list = ws.query({ statusType: ["unstarted", "started", "review", ...(this.state.showClosed ? (["completed"] as const) : [])] });
    else if (s === "backlog") list = ws.query({ statusType: ["backlog"] });
    else if (s === "review") list = ws.query({ statusType: ["review"] });
    else if (s.startsWith("project:")) list = ws.query({ project: s.slice(8), statusType: this.state.showClosed ? undefined : [...open] });
    else if (s.startsWith("ws:")) list = ws.query({ workstream: s.slice(3), statusType: this.state.showClosed ? undefined : [...open] });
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
    if (this.state.scope === "week") {
      const wk = head.createDiv({ cls: "tl-week-nav" });
      const btn = (icon: string, label: string, d: number) => {
        const b = wk.createEl("button", { cls: "tl-icon-btn clickable-icon", attr: { "aria-label": label } });
        setIcon(b, icon);
        b.onclick = () => ((this.state.weekOffset = d === 0 ? 0 : this.state.weekOffset + d), this.render());
      };
      btn("chevron-left", "Previous week", -1);
      wk.createSpan({ cls: "tl-muted tl-week-label", text: `${cycleLabel(this.shownCycle())} · ${this.shownCycle()}` });
      btn("chevron-right", "Next week", 1);
      if (this.state.weekOffset !== 0) btn("calendar-check", "Back to this week", 0);
    }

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
    if (this.state.scope.startsWith("project:")) {
      this.renderProjectHeader(content, this.state.scope.slice(8));
      const p = this.plugin.ws.project(this.state.scope.slice(8));
      if (p) this.renderContextPanel(content, { kind: "project", item: p });
    }
    if (this.state.scope.startsWith("ws:")) {
      this.renderWorkstreamHeader(content, this.state.scope.slice(3));
      const w = this.plugin.ws.workstream(this.state.scope.slice(3));
      if (w) this.renderContextPanel(content, { kind: "workstream", item: w });
    }
    if (this.state.scope === "week") this.renderWeekHeader(content);
    const issues = this.scopedIssues();
    this.rows = [];
    if (!issues.length) {
      const e = content.createDiv({ cls: "tl-empty" });
      const empty: Record<string, [string, string]> = {
        inbox: ["Inbox zero. Nothing needs you right now.", ""],
        today: ["Nothing due today and nothing in progress.", "Plan your week, or press C to add a task."],
        week: ["Nothing planned for this week yet.", "Right-click issues → Plan for this week, press W on a selected issue, or ask your agent to plan the week."],
        upcoming: ["No due dates in the next two weeks.", "Add one with due:fri when creating, or press U on an issue."],
      };
      const [a, b] = empty[this.state.scope] ?? ["No issues here.", "Press C to create one."];
      e.createDiv({ text: a });
      if (b) e.createDiv({ cls: "tl-muted", text: b });
      return;
    }
    if (this.state.scope === "upcoming" && this.state.layout === "list") return this.renderUpcoming(content, issues);
    if (this.state.layout === "board") this.renderBoard(content, issues);
    else this.renderList(content, issues);
  }

  private displayMenu(e: MouseEvent) {
    const m = new Menu();
    for (const g of ["status", "priority", "workstream", "project", "due", "assignee", "none"] as GroupBy[])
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
    if (by === "due") {
      const now = ws.now();
      const bucket = (i: Issue) => {
        if (!i.due) return 5;
        const n = daysUntil(i.due, now);
        return n < 0 ? 0 : n === 0 ? 1 : n <= 7 ? 2 : n <= 31 ? 3 : 4;
      };
      return ["Overdue", "Today", "Next 7 days", "Later this month", "Later", "No due date"]
        .map((label, b) => ({ key: `due${b}`, label, items: issues.filter((i) => bucket(i) === b) }))
        .filter((g) => g.items.length);
    }
    const keyOf = (i: Issue) => (by === "assignee" ? i.assignee ?? "" : by === "workstream" ? ws.workstreamOf(i) ?? "" : i.project ?? "");
    const keys = [...new Set(issues.map(keyOf))].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));
    return keys.map((k) => ({
      key: k,
      label:
        by === "assignee"
          ? displayName(k || undefined)
          : by === "workstream"
            ? k ? ws.workstream(k)?.name ?? k : "No workstream"
            : k ? ws.project(k)?.name ?? k : "No project",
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
    if (issue.links.length) {
      const c = meta.createSpan({ cls: "tl-meta-links", attr: { "aria-label": issue.links.join("\n") } });
      setIcon(c, "link");
      if (issue.links.length > 1) c.createSpan({ text: String(issue.links.length) });
    }
    for (const l of issue.labels.slice(0, 3)) labelChip(meta, l, ws.config.labels.find((x) => x.name === l)?.color);
    if (live) meta.createSpan({ cls: "tl-live-pill", text: `${displayName(issue.claimedBy)} working` });
    this.scopePill(meta, issue);
    if (issue.due && !ws.isClosed(issue)) this.duePill(meta, issue.due);
    else meta.createSpan({ cls: "tl-row-date tl-muted", text: relTime(issue.updated) });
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
    m.addItem((i) => i.setTitle("Project / workstream…").setIcon("folder-kanban").onClick(() => this.plugin.pickScope(issue)));
    m.addSeparator();
    const cur = ws.currentCycle();
    const next = shiftCycle(cur, 1);
    m.addItem((i) => i.setTitle(issue.cycle === cur ? "Remove from this week" : "Plan for this week").setIcon("calendar-range").setSection("plan").onClick(() => this.mutate(() => ws.update(issue.id, { cycle: issue.cycle === cur ? undefined : cur }, me))));
    if (issue.cycle !== next)
      m.addItem((i) => i.setTitle("Move to next week").setIcon("calendar-arrow-up").setSection("plan").onClick(() => this.mutate(() => ws.update(issue.id, { cycle: next }, me))));
    m.addItem((i) => i.setTitle("Set due date…").setIcon("calendar-clock").setSection("plan").onClick(() => this.promptDue(issue)));
    m.addSeparator();
    for (const a of ws.config.agents)
      m.addItem((i) => i.setTitle(`Delegate to ${a.name}`).setIcon("bot").setSection("agent").onClick(() => this.mutate(() => this.plugin.delegate(issue, `agent:${a.id}`))));
    m.addItem((i) => i.setTitle("Copy agent prompt").setIcon("sparkles").setSection("agent").onClick(() => this.plugin.copyPrompt(issue)));
    m.addItem((i) => i.setTitle("Copy full agent context").setIcon("clipboard-list").setSection("agent").onClick(() => this.plugin.copyContext(issue.id)));
    m.showAtMouseEvent(e);
  }

  private async mutate(fn: () => Promise<unknown>) {
    try {
      await fn();
      this.scheduleRender();
    } catch (e) {
      new Notice(`Sublinear: ${(e as Error).message}`);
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
        const id = e.dataTransfer?.getData("text/sublinear-id");
        if (id && ws.get(id)?.status !== s.name) this.mutate(() => ws.update(id, { status: s.name }, this.plugin.me));
      });
      for (const issue of items) {
        this.rows.push(issue);
        const live = ws.isLeaseActive(issue);
        const card = body.createDiv({ cls: "tl-card" + (issue.id === this.state.selected ? " is-selected" : "") + (live ? " is-live" : "") });
        card.dataset.id = issue.id;
        card.draggable = true;
        card.addEventListener("dragstart", (e) => {
          e.dataTransfer?.setData("text/sublinear-id", issue.id);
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
        if (issue.due && !ws.isClosed(issue)) this.duePill(foot, issue.due);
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
    const w = p.workstream ? ws.workstream(p.workstream) : undefined;
    const meta = info.createDiv({ cls: "tl-muted" });
    if (w) {
      const a = meta.createEl("a", { cls: "tl-link", text: w.name });
      a.onclick = () => this.setScope(`ws:${w.slug}`);
      meta.appendText(" · ");
    }
    meta.appendText(`${p.status}${p.lead ? ` · lead ${p.lead}` : ""}`);
    if (p.target) {
      meta.appendText(" · target ");
      this.duePill(meta, p.target, true);
    }
    if (p.description) info.createDiv({ cls: "tl-scope-desc", text: p.description.split("\n").find((l) => l.trim()) ?? "" });
    const bar = h.createDiv({ cls: "tl-project-bar" });
    bar.createDiv({ cls: "tl-project-bar-fill" }).style.width = total ? `${(done / total) * 100}%` : "0";
    h.createSpan({ cls: "tl-muted", text: `${done}/${total} done` });
    const open = h.createEl("button", { cls: "tl-ghost", text: "Open note" });
    open.onclick = () => this.plugin.openPath(p.path);
  }

  /**
   * A project's or workstream's context space: links (docs, sheets, tickets)
   * and free-form notes, stored in its file under `## Context`. Paste or drop
   * a URL onto the panel to attach it; paste text to save it as a note.
   */
  private renderContextPanel(content: HTMLElement, target: ContextTarget) {
    const p = target.item;
    const slug = `${target.kind}:${p.slug}`;
    this.ctxComp.unload();
    this.ctxComp = new Component();
    this.ctxComp.load();

    const collapsed = this.ctxCollapsed.has(slug);
    const box = content.createDiv({ cls: "tl-ctx" + (collapsed ? " is-collapsed" : "") });
    box.tabIndex = 0;
    const head = box.createDiv({ cls: "tl-ctx-head" });
    const toggle = head.createSpan({ cls: "tl-ctx-title" });
    setIcon(toggle.createSpan({ cls: "tl-ctx-chevron" }), collapsed ? "chevron-right" : "chevron-down");
    setIcon(toggle.createSpan({ cls: "tl-nav-icon" }), "library");
    toggle.createSpan({ text: "Context" });
    const n = p.links.length;
    toggle.createSpan({ cls: "tl-muted", text: n || p.context ? ` · ${n} link${n === 1 ? "" : "s"}${p.context ? " · notes" : ""}` : "" });
    toggle.onclick = () => {
      if (collapsed) this.ctxCollapsed.delete(slug);
      else this.ctxCollapsed.add(slug);
      this.renderContentOnly();
    };
    const actions = head.createDiv({ cls: "tl-ctx-actions" });
    const btn = (icon: string, text: string, fn: () => void) => {
      const b = actions.createEl("button", { cls: "tl-ghost tl-ctx-btn" });
      setIcon(b.createSpan(), icon);
      b.createSpan({ text });
      b.onclick = fn;
    };
    btn("link", "Link", () => this.addContextLink(target));
    btn("sticky-note", "Note", () => this.addContextNote(target));
    btn("pencil", "Edit", () => this.plugin.openPath(p.path));
    if (collapsed) return;

    const links = box.createDiv({ cls: "tl-ctx-links" });
    for (const entry of p.links) {
      const l = parseLink(entry);
      const chip = links.createDiv({ cls: "tl-ctx-link" });
      chip.setAttr("aria-label", `${l.kind}\n${l.url}`);
      setIcon(chip.createSpan({ cls: "tl-ctx-link-icon" }), LINK_ICONS[l.kind] ?? "link");
      const a = chip.createEl("a", { text: linkLabel(l), href: l.url, cls: "tl-link" });
      a.target = "_blank";
      if (l.title || l.kind !== "Link") chip.createSpan({ cls: "tl-muted tl-ctx-kind", text: l.kind });
      const x = chip.createSpan({ cls: "tl-dep-x", text: "×", attr: { "aria-label": "Remove link" } });
      x.onclick = () => this.mutate(() => this.saveContext(target, { removeLink: l.url }));
    }

    const notes = box.createDiv({ cls: "tl-ctx-notes markdown-rendered" });
    if (p.context) MarkdownRenderer.render(this.plugin.app, p.context, notes, this.plugin.fullPath(p.path), this.ctxComp);
    else if (!p.links.length)
      notes.createDiv({
        cls: "tl-muted",
        text: `A free space for this ${target.kind}: ${target.kind === "project" ? "Google Docs and Sheets, tickets, threads" : "runbooks, dashboards, docs, channels"}, meeting notes, decisions, snippets. Paste or drop a link or some text here, or use the buttons above. Agents read it as background for every issue in this ${target.kind}.`,
      });

    const urlOf = (t: string) => {
      const v = t.trim();
      return /^https?:\/\/\S+$/.test(v) ? v : undefined;
    };
    const take = (text: string) => {
      if (!text.trim()) return;
      const url = urlOf(text);
      this.mutate(() => this.saveContext(target, url ? { link: url } : { note: text }));
      new Notice(`${url ? "Link" : "Note"} added to ${target.kind} context`);
    };
    box.addEventListener("paste", (e) => {
      if ((e.target as HTMLElement).closest("input, textarea")) return;
      const text = e.clipboardData?.getData("text/plain") ?? "";
      if (!text.trim()) return;
      e.preventDefault();
      take(text);
    });
    box.addEventListener("dragover", (e) => {
      e.preventDefault();
      box.addClass("is-drop");
    });
    box.addEventListener("dragleave", () => box.removeClass("is-drop"));
    box.addEventListener("drop", (e) => {
      e.preventDefault();
      box.removeClass("is-drop");
      const uri = e.dataTransfer?.getData("text/uri-list")?.split("\n").find((l) => l && !l.startsWith("#"));
      take(uri ?? e.dataTransfer?.getData("text/plain") ?? "");
    });
  }

  private saveContext(t: ContextTarget, add: ContextAddition) {
    const ws = this.plugin.ws;
    return t.kind === "project"
      ? ws.addProjectContext(t.item.slug, add, this.plugin.me)
      : ws.addWorkstreamContext(t.item.slug, add, this.plugin.me);
  }

  private addContextLink(t: ContextTarget) {
    new PromptModal(this.app, `Add link to ${t.item.name}`, "", (url) => {
      const u = url.trim();
      if (!u) return;
      new PromptModal(this.app, "Title (optional)", "", (title) =>
        this.mutate(() => this.saveContext(t, { link: u, title: title.trim() || undefined })),
        { placeholder: "e.g. Cutover plan, Capacity sheet", cta: "Add link" },
      ).open();
    }, { placeholder: "https://docs.google.com/…", cta: "Next" }).open();
  }

  private addContextNote(t: ContextTarget) {
    new PromptModal(this.app, `Add note to ${t.item.name}`, "", (note) =>
      note.trim() && this.mutate(() => this.saveContext(t, { note })),
      { multiline: true, placeholder: "Anything: decisions, meeting takeaways, pasted snippets, [[links]] to notes… (⌘↵ to save)", cta: "Add note" },
    ).open();
  }

  private renderWorkstreamHeader(content: HTMLElement, slug: string) {
    const ws = this.plugin.ws;
    const w = ws.workstream(slug);
    if (!w) return;
    const h = content.createDiv({ cls: "tl-project-head tl-ws-head" });
    const info = h.createDiv({ cls: "tl-ws-info" });
    if (w.description) info.createDiv({ cls: "tl-scope-desc", text: w.description.split("\n").find((l) => l.trim()) ?? "" });
    const projects = ws.projectsIn(slug).filter((p) => !["completed", "canceled"].includes(p.status) || this.state.showClosed);
    if (projects.length) {
      const grid = info.createDiv({ cls: "tl-proj-cards" });
      for (const p of projects) {
        const s = ws.stats({ project: p.slug });
        const total = s.total - s.canceled;
        const card = grid.createDiv({ cls: "tl-proj-card" });
        const t = card.createDiv({ cls: "tl-proj-card-title" });
        setIcon(t.createSpan({ cls: "tl-nav-icon" }), "folder-kanban");
        t.createSpan({ text: p.name });
        const bar = card.createDiv({ cls: "tl-project-bar" });
        bar.createDiv({ cls: "tl-project-bar-fill" }).style.width = total ? `${(s.completed / total) * 100}%` : "0";
        const m = card.createDiv({ cls: "tl-muted tl-proj-card-meta" });
        m.createSpan({ text: `${s.completed}/${total} done · ${p.status}` });
        if (p.target) this.duePill(m, p.target, true);
        card.onclick = () => this.setScope(`project:${p.slug}`);
      }
    }
    const open = h.createEl("button", { cls: "tl-ghost", text: "Open note" });
    open.onclick = () => this.plugin.openPath(w.path);
  }

  private renderWeekHeader(content: HTMLElement) {
    const ws = this.plugin.ws;
    const cycle = this.shownCycle();
    const all = ws.all().filter((i) => i.cycle === cycle);
    const done = all.filter((i) => ws.statusType(i.status) === "completed").length;
    const total = all.filter((i) => ws.statusType(i.status) !== "canceled").length;
    const h = content.createDiv({ cls: "tl-project-head" });
    const bar = h.createDiv({ cls: "tl-project-bar" });
    bar.createDiv({ cls: "tl-project-bar-fill" }).style.width = total ? `${(done / total) * 100}%` : "0";
    h.createSpan({ cls: "tl-muted", text: `${done}/${total} done` });
    // Carried over: earlier weeks, still open. Offer to pull them in.
    if (this.state.weekOffset === 0) {
      const carried = ws.all().filter((i) => i.cycle && i.cycle < cycle && !ws.isClosed(i));
      if (carried.length) {
        const b = h.createEl("button", { cls: "tl-ghost", text: `Carry over ${carried.length} unfinished` });
        b.setAttr("aria-label", carried.map((i) => `${i.id} ${i.title}`).join("\n"));
        b.onclick = () => this.mutate(async () => {
          for (const i of carried) await ws.update(i.id, { cycle }, this.plugin.me);
        });
      }
    }
    const rep = h.createEl("button", { cls: "tl-ghost", text: "Weekly report" });
    rep.onclick = () => this.plugin.openReport("weekly");
  }

  private renderUpcoming(content: HTMLElement, issues: Issue[]) {
    const ws = this.plugin.ws;
    const now = ws.now();
    const list = content.createDiv({ cls: "tl-list" });
    const days = [...new Set(issues.map((i) => (daysUntil(i.due!, now) < 0 ? "overdue" : i.due!)))];
    for (const d of days) {
      const gh = list.createDiv({ cls: "tl-group-head" });
      const label =
        d === "overdue"
          ? "Overdue"
          : `${dueLabel(d, now)}${daysUntil(d, now) >= 2 ? ` · ${new Date(d + "T00:00").toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" })}` : ""}`;
      gh.createSpan({ cls: "tl-group-label" + (d === "overdue" ? " tl-overdue" : ""), text: label });
      const items = issues.filter((i) => (d === "overdue" ? daysUntil(i.due!, now) < 0 : i.due === d));
      gh.createSpan({ cls: "tl-group-count", text: String(items.length) });
      for (const i of items) this.renderRow(list, i);
    }
  }

  private scopePill(el: HTMLElement, issue: Issue) {
    const ws = this.plugin.ws;
    const s = this.state.scope;
    if (issue.project && s !== `project:${issue.project}`) {
      const pill = el.createSpan({ cls: "tl-proj-pill", text: ws.project(issue.project)?.name ?? issue.project });
      pill.onclick = (e) => (e.stopPropagation(), this.setScope(`project:${issue.project}`));
    } else if (!issue.project) {
      const w = ws.workstreamOf(issue);
      if (w && s !== `ws:${w}`) {
        const pill = el.createSpan({ cls: "tl-proj-pill tl-ws-pill", text: ws.workstream(w)?.name ?? w });
        pill.onclick = (e) => (e.stopPropagation(), this.setScope(`ws:${w}`));
      }
    }
  }

  private duePill(el: HTMLElement, due: string, plain = false) {
    const n = daysUntil(due, this.plugin.ws.now());
    const cls = n < 0 ? " is-overdue" : n === 0 ? " is-today" : n <= 2 ? " is-soon" : "";
    const pill = el.createSpan({ cls: "tl-due" + (plain ? " is-plain" : cls), attr: { "aria-label": `Due ${due}` } });
    setIcon(pill.createSpan({ cls: "tl-due-icon" }), plain ? "flag" : "calendar");
    pill.createSpan({ text: dueLabel(due, this.plugin.ws.now()) });
  }

  private promptDue(issue: Issue) {
    const ws = this.plugin.ws;
    new PromptModal(this.app, `Due date for ${issue.id} (fri, tomorrow, +3d, 12/15 — empty clears)`, issue.due ?? "", (v) =>
      this.mutate(() => ws.update(issue.id, { due: v.trim() ? v.trim() : undefined }, this.plugin.me)),
    ).open();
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
      case "w": {
        handled();
        const cur = ws.currentCycle();
        return this.mutate(() => ws.update(sel.id, { cycle: sel.cycle === cur ? undefined : cur }, me));
      }
      case "n":
        handled();
        return this.mutate(() => ws.update(sel.id, { cycle: shiftCycle(ws.currentCycle(), 1) }, me));
      case "u":
        handled();
        return this.promptDue(sel);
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
