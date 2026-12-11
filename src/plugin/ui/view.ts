import { Component, ItemView, MarkdownRenderer, Menu, Notice, setIcon, type WorkspaceLeaf } from "obsidian";
import { projectColors } from "./colors";
import { daysUntil, dueLabel, shiftWeek, weekEnd, weekLabel, weekOf, weekStart, ymd } from "../../core/dates";
import { linkLabel, parseLink } from "../../core/links";
import { summaryOf } from "../../core/markdown";
import type { IssuePatch } from "../../core/store";
import type { Issue, Project } from "../../core/types";
import type SublinearPlugin from "../main";
import { activityFeed, projectKey, reviewCount, type Who } from "../../core/activity";
import { renderActivity, type ActivityMode } from "./activity";
import { IssueDetail } from "./detail";
import { avatar, displayName, labelChip, relTime, starIcon, statusIcon } from "./icons";
import { agentMenu, dueMenu, labelMenu, projectMenu, PromptModal, statusMenu } from "./pickers";

export const VIEW_TYPE = "sublinear-view";

/** The parts of the state that count as "where you are" for back and forward. */
const navKey = (s: { scope: string; weekOffset: number; selected?: string }) => `${s.scope}|${s.weekOffset}|${s.selected ?? ""}`;

/** Where you are: a few fixed places, plus one page per project. */
export type Scope = "inbox" | "activity" | "week" | "all" | `project:${string}`;

/** How issue views lay out: rows grouped into sections, or a board with a column per status. */
export type Layout = "list" | "board";

/** Board columns, in workflow order. Canceled issues stay off the board. */
const BOARD_COLUMNS = ["Todo", "In Progress", "In Review", "Done"] as const;
/** Done fills up fast; the board shows the most recent ones. */
const BOARD_DONE_LIMIT = 30;
const NAV_WIDTH = 210;
const NAV_MIN = 160;
const NAV_MAX = 480;


interface ViewState {
  scope: Scope;
  /** Week shown in the Week view, relative to the current one. */
  weekOffset: number;
  navCollapsed: boolean;
  /** Sidebar width in px; drag its edge to change, double-click to reset. */
  navWidth: number;
  /** The Projects list is folded away. */
  projectsCollapsed: boolean;
  /** Projects whose sub-projects are folded away. */
  collapsedProjects: string[];
  selected?: string;
  activityMode: ActivityMode;
  activityWho: Who;
  layout: Layout;
  /** Tint cards and rows with their project's colour (every view but a project's own). */
  colorByProject: boolean;
}

interface Section {
  key: string;
  title: string;
  items: Issue[];
  /** Starts collapsed (done work). */
  collapsed?: boolean;
  hint?: string;
  action?: { label: string; run: () => Promise<unknown> };
}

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

export class SublinearView extends ItemView {
  state: ViewState = { scope: "week", weekOffset: 0, navCollapsed: false, navWidth: NAV_WIDTH, projectsCollapsed: false, collapsedProjects: [], activityMode: "review", activityWho: "all", layout: "list", colorByProject: false };
  private activityLimit = 200;
  /** Set after the first setState, so restoring a saved layout isn't recorded as navigation. */
  private hydrated = false;
  private feedComp = new Component();
  private filter = "";
  /** Section keys toggled away from their default open/closed state. */
  private toggled = new Set<string>();
  private notesOpen = new Set<string>();
  private rows: Issue[] = [];
  private colors?: Map<string, string>;
  private detail!: IssueDetail;
  private navEl!: HTMLElement;
  private mainEl!: HTMLElement;
  private detailEl!: HTMLElement;
  private detailStale = false;
  private renderTimer: number | null = null;
  /** Owns markdown rendered in project notes; replaced each render. */
  private notesComp = new Component();

  constructor(leaf: WorkspaceLeaf, private plugin: SublinearPlugin) {
    super(leaf);
    // Obsidian only keeps back/forward history for views marked as navigable.
    // In a sidebar we turn it off, like the built-in views, so notes don't open there.
    this.navigation = true;
  }

  private syncNavigation() {
    const ws = this.app?.workspace;
    if (ws?.rootSplit && this.leaf?.getRoot) this.navigation = this.leaf.getRoot() === ws.rootSplit;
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

  /**
   * Obsidian calls this when the view opens, when a saved layout is restored,
   * when we navigate (see `navigate`), and when the user goes back or forward
   * (mouse buttons, ⌘[ / ⌘], the arrows in the tab header). Moving to another
   * place or opening an issue is recorded in the pane's history, so back and
   * forward step through Sublinear like they do through notes.
   */
  async setState(state: Partial<ViewState>, result: { history: boolean }) {
    const before = navKey(this.state);
    const scopeBefore = this.state.scope;
    // Once open, history only moves where you are. Going back shouldn't undo
    // display choices made since (list or board, sidebar, activity filters).
    const incoming = this.hydrated && state ? { scope: state.scope ?? this.state.scope, weekOffset: state.weekOffset ?? this.state.weekOffset, selected: state.selected } : state;
    this.state = { ...this.state, ...incoming };
    if (this.hydrated && navKey(this.state) !== before) result.history = true;
    this.hydrated = true;
    if (this.state.scope !== scopeBefore) this.filter = "";
    // Saved layouts from older versions may name views that no longer exist.
    // The Backlog view is gone: unplanned work is in Everything.
    if ((this.state.scope as string) === "backlog") this.state.scope = "all";
    if (!["inbox", "activity", "week", "all"].includes(this.state.scope) && !this.state.scope?.startsWith("project:")) this.state.scope = "week";
    const w = Number(this.state.navWidth);
    this.state.navWidth = Number.isFinite(w) ? Math.min(NAV_MAX, Math.max(NAV_MIN, w)) : NAV_WIDTH;
    this.state.projectsCollapsed = this.state.projectsCollapsed === true;
    if (!Array.isArray(this.state.collapsedProjects)) this.state.collapsedProjects = [];
    if (this.state.layout !== "board") this.state.layout = "list";
    this.state.colorByProject = this.state.colorByProject === true;
    if (this.detail) this.render();
    return super.setState(state, result);
  }

  async onOpen() {
    this.syncNavigation();
    this.registerEvent(this.app.workspace.on("layout-change", () => this.syncNavigation()));
    const root = this.contentEl;
    root.empty();
    root.addClass("tl-root");
    this.navEl = root.createDiv({ cls: "tl-nav" });
    this.makeResizer(root.createDiv({ cls: "tl-nav-resizer", attr: { "aria-label": "Drag to resize, double-click to reset" } }));
    this.mainEl = root.createDiv({ cls: "tl-main" });
    // The issue opens as a card centred over the view; click outside or Esc to close.
    const overlay = root.createDiv({ cls: "tl-detail-overlay" });
    this.detailEl = overlay.createDiv({ cls: "tl-detail", attr: { role: "dialog", "aria-modal": "true" } });
    this.detail = new IssueDetail(this.plugin, this.detailEl, () => this.select(undefined));
    this.registerDomEvent(overlay, "mousedown", (e) => {
      if (e.target === overlay) this.select(undefined);
    });

    this.registerDomEvent(root, "keydown", (e) => this.onKey(e));
    this.registerDomEvent(this.detailEl, "focusout", () => {
      setTimeout(() => {
        if (this.detailStale && !this.detail.isBusy()) this.render();
      }, 50);
    });
    root.tabIndex = -1;
    // Relative times and agent claims expire on their own.
    this.registerInterval(window.setInterval(() => this.scheduleRender(), 30_000));
    this.render();
  }

  async onClose() {
    this.notesComp.unload();
    this.feedComp.unload();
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

  /** Open (or close) an issue. Recorded in history, so Back closes it again. */
  select(id: string | undefined) {
    void this.navigate({ selected: id });
    if (!id) this.contentEl.focus();
  }

  /** Go to another place. Recorded in history. */
  setScope(scope: Scope) {
    void this.navigate({
      scope,
      selected: undefined,
      weekOffset: scope === "week" && this.state.scope !== "week" ? 0 : this.state.weekOffset,
    });
  }

  /** Go to a place and optionally open an issue there, as one history step. */
  goTo(scope: Scope | undefined, selected?: string) {
    const to = scope ?? this.state.scope;
    return this.navigate({
      scope: to,
      selected,
      weekOffset: to === "week" && this.state.scope !== "week" ? 0 : this.state.weekOffset,
    });
  }

  /**
   * Change where we are through Obsidian, which calls `setState` and records
   * the previous place in the pane's back/forward history.
   */
  private async navigate(patch: Partial<ViewState>) {
    const next = { ...this.state, ...patch };
    if (navKey(next) === navKey(this.state)) return this.render();
    if (this.leaf?.setViewState) {
      await this.leaf.setViewState({ type: VIEW_TYPE, state: next as unknown as Record<string, unknown>, active: true });
    } else {
      // Not attached to a pane (tests): just apply it.
      this.state = next;
      this.render();
    }
  }

  render() {
    this.contentEl.toggleClass("tl-onboarding-mode", !this.plugin.ready);
    if (!this.plugin.ready) return this.renderOnboarding();
    this.contentEl.toggleClass("tl-nav-collapsed", this.state.navCollapsed);
    this.navEl.style.width = `${this.state.navWidth}px`;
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

  private get ws() {
    return this.plugin.ws;
  }

  private mutate(fn: () => Promise<unknown>) {
    return fn()
      .then(() => this.plugin.changed())
      .catch((e) => new Notice(`Sublinear: ${(e as Error).message}`));
  }

  private set(issue: Issue, patch: IssuePatch) {
    return this.mutate(() => this.ws.update(issue.id, patch, this.plugin.me));
  }

  // ───────────────────────────── onboarding ─────────────────────────────

  private renderOnboarding() {
    this.navEl.empty();
    this.detailEl.empty();
    this.mainEl.empty();
    const box = this.mainEl.createDiv({ cls: "tl-onboarding" });
    setIcon(box.createDiv({ cls: "tl-onboarding-icon" }), "list-todo");
    box.createEl("h2", { text: "Welcome to Sublinear" });
    box.createEl("p", {
      text: `Your work across projects, planned week by week. Everything is markdown in "${this.plugin.settings.folder}/", and your AI agents can read, plan and update it with you.`,
    });
    const b = box.createEl("button", { cls: "mod-cta", text: "Create workspace" });
    b.onclick = async () => {
      await this.plugin.initWorkspace();
      this.render();
    };
    this.contentEl.removeClass("tl-has-detail");
  }

  // ───────────────────────────── nav ─────────────────────────────

  private renderNav() {
    const ws = this.ws;
    const nav = this.navEl;
    nav.empty();
    const head = nav.createDiv({ cls: "tl-nav-head" });
    head.createSpan({ cls: "tl-nav-title", text: "Sublinear" });
    head.createDiv({ cls: "tl-spacer" });
    const newBtn = head.createEl("button", { cls: "tl-icon-btn clickable-icon", attr: { "aria-label": "New issue (C)" } });
    setIcon(newBtn, "square-pen");
    newBtn.onclick = () => this.plugin.openCreate(this.defaults());

    const item = (scope: Scope, icon: string, label: string, count?: number, opts: { accent?: boolean; depth?: number; muted?: boolean; fold?: { open: boolean; toggle: () => void } | false } = {}) => {
      const el = nav.createDiv({ cls: "tl-nav-item" + (this.state.scope === scope ? " is-active" : "") + (opts.muted ? " is-muted" : "") });
      if (opts.depth) el.style.paddingLeft = `${8 + opts.depth * 14}px`;
      // Projects get a fold arrow (or a blank of the same width, to keep names aligned).
      if (opts.fold !== undefined) {
        const chev = el.createSpan({ cls: "tl-nav-fold" });
        if (opts.fold) {
          const { open, toggle } = opts.fold;
          setIcon(chev, open ? "chevron-down" : "chevron-right");
          chev.addClass("clickable-icon");
          chev.setAttr("aria-label", open ? "Collapse" : "Expand");
          chev.onclick = (e) => (e.stopPropagation(), toggle());
        }
      }
      setIcon(el.createSpan({ cls: "tl-nav-icon" }), icon);
      el.createSpan({ cls: "tl-nav-label", text: label });
      if (count) el.createSpan({ cls: "tl-nav-count" + (opts.accent ? " is-accent" : ""), text: String(count) });
      el.onclick = () => this.setScope(scope);
      return el;
    };
    const needs = ws.needsYou(this.plugin.me);
    item("inbox", "inbox", "Inbox", needs.review.length + needs.questions.length, { accent: true });
    const el = item("activity", "activity", "Activity", reviewCount(ws).events, { accent: true });
    el.setAttr("aria-label", "Everything people and agents did. The count is agent work you haven't reviewed.");
    const today = ymd(ws.now());
    const overdue = ws.all().some((i) => !ws.isClosed(i) && i.due && i.due < today);
    item("week", "calendar-range", "Week", ws.query({ week: "this", statusType: ["todo", "doing", "review"] }).length, { accent: overdue });
    item("all", "layers", "Everything", ws.query({ statusType: ["todo", "doing", "review"] }).length);

    const ph = nav.createDiv({ cls: "tl-nav-section tl-nav-section-row tl-nav-fold-head", attr: { "aria-label": this.state.projectsCollapsed ? "Show projects" : "Hide projects" } });
    const phl = ph.createSpan({ cls: "tl-nav-section-label" });
    phl.createSpan({ text: "Projects" });
    setIcon(phl.createSpan({ cls: "tl-nav-section-chev" }), this.state.projectsCollapsed ? "chevron-right" : "chevron-down");
    ph.onclick = () => this.setNav({ projectsCollapsed: !this.state.projectsCollapsed });
    const add = ph.createSpan({ cls: "tl-nav-add", attr: { "aria-label": "New project" } });
    setIcon(add, "plus");
    add.onclick = (e) => (e.stopPropagation(), this.plugin.newProject());
    const folded = new Set(this.state.collapsedProjects);
    const live = (slug?: string) => ws.children(slug).filter((c) => c.status !== "done");
    const walk = (parent: string | undefined, depth: number) => {
      for (const p of live(parent)) {
        const kids = live(p.slug).length > 0;
        const open = !folded.has(p.slug);
        const toggle = () => this.setNav({ collapsedProjects: open ? [...folded, p.slug] : [...folded].filter((s) => s !== p.slug) });
        const el = item(`project:${p.slug}`, depth ? "corner-down-right" : "folder", p.name, ws.counts(p.slug).open, { depth, muted: p.status === "paused", fold: kids && { open, toggle } });
        // A folded project still shows that you're somewhere inside it.
        if (kids && !open && this.projectSlug() && ws.ancestors(this.projectSlug()!).some((a) => a.slug === p.slug)) el.addClass("has-active-child");
        if (open) walk(p.slug, depth + 1);
      }
    };
    if (!this.state.projectsCollapsed) walk(undefined, 0);
    if (!ws.allProjects().length && !this.state.projectsCollapsed) {
      const e = nav.createDiv({ cls: "tl-nav-item is-muted" });
      setIcon(e.createSpan({ cls: "tl-nav-icon" }), "plus");
      e.createSpan({ cls: "tl-nav-label", text: "Add your first project" });
      e.onclick = () => this.plugin.newProject();
    }

    nav.createDiv({ cls: "tl-spacer-v" });
    const foot = nav.createDiv({ cls: "tl-nav-item tl-nav-foot" });
    setIcon(foot.createSpan({ cls: "tl-nav-icon" }), "plug");
    foot.createSpan({ cls: "tl-nav-label", text: "Connect AI agents" });
    foot.onclick = () => this.plugin.openAgentSetup();
  }

  /** Change a sidebar preference: saved with the pane, not a history step. */
  private setNav(patch: Partial<Pick<ViewState, "projectsCollapsed" | "collapsedProjects" | "navWidth">>) {
    Object.assign(this.state, patch);
    this.app.workspace.requestSaveLayout();
    this.renderNav();
  }

  /** Drag the sidebar's right edge to resize it; double-click to reset. */
  private makeResizer(handle: HTMLElement) {
    this.registerDomEvent(handle, "pointerdown", (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const startW = this.state.navWidth;
      handle.setPointerCapture(e.pointerId);
      this.contentEl.addClass("is-resizing-nav");
      const move = (ev: PointerEvent) => {
        this.state.navWidth = Math.round(Math.min(NAV_MAX, Math.max(NAV_MIN, startW + ev.clientX - startX)));
        this.navEl.style.width = `${this.state.navWidth}px`;
      };
      const up = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
        this.contentEl.removeClass("is-resizing-nav");
        this.app.workspace.requestSaveLayout();
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
    });
    this.registerDomEvent(handle, "dblclick", () => {
      this.state.navWidth = NAV_WIDTH;
      this.navEl.style.width = `${NAV_WIDTH}px`;
      this.app.workspace.requestSaveLayout();
    });
  }

  // ───────────────────────────── main ─────────────────────────────

  private shownWeek(): string {
    return shiftWeek(this.ws.currentWeek(), this.state.weekOffset);
  }

  private projectSlug(): string | undefined {
    return this.state.scope.startsWith("project:") ? this.state.scope.slice(8) : undefined;
  }

  /** Defaults for a new issue created from here. */
  defaults(): { project?: string; week?: string } {
    const slug = this.projectSlug();
    if (slug) return { project: slug };
    if (this.state.scope === "week") return { week: this.shownWeek() };
    return {};
  }

  private title(): string {
    const s = this.state.scope;
    const slug = this.projectSlug();
    if (slug) return this.ws.project(slug)?.name ?? slug;
    if (s === "week") {
      const o = this.state.weekOffset;
      return o === 0 ? "This week" : o === 1 ? "Next week" : o === -1 ? "Last week" : weekLabel(this.shownWeek());
    }
    return s === "inbox" ? "Inbox" : s === "activity" ? "Activity" : "Everything";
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
    head.createEl("h3", { cls: "tl-header-title", text: this.title() });
    if (this.state.scope === "week") {
      const wk = head.createDiv({ cls: "tl-week-nav" });
      const btn = (icon: string, label: string, d: number) => {
        const b = wk.createEl("button", { cls: "tl-icon-btn clickable-icon", attr: { "aria-label": label } });
        setIcon(b, icon);
        b.onclick = () => void this.navigate({ weekOffset: d === 0 ? 0 : this.state.weekOffset + d, selected: undefined });
      };
      btn("chevron-left", "Previous week", -1);
      wk.createSpan({ cls: "tl-muted tl-week-label", text: weekLabel(this.shownWeek()) });
      btn("chevron-right", "Next week", 1);
      if (this.state.weekOffset !== 0) btn("calendar-check", "Back to this week", 0);
    }
    head.createDiv({ cls: "tl-spacer" });
    if (this.colorable()) {
      const on = this.state.colorByProject;
      const cb = head.createEl("button", { cls: "tl-ghost tl-color-toggle" + (on ? " is-active" : ""), attr: { "aria-label": "Color by project", "aria-pressed": String(on) } });
      setIcon(cb.createSpan(), "palette");
      cb.createSpan({ text: "Color by project" });
      cb.onclick = () => this.toggleProjectColors();
    }
    if (this.state.scope !== "activity") {
      const seg = head.createDiv({ cls: "tl-seg tl-layout-toggle" });
      for (const [layout, icon, label] of [
        ["list", "list", "List"],
        ["board", "columns-3", "Board"],
      ] as const) {
        const b = seg.createEl("button", { cls: this.state.layout === layout ? "is-active" : "", attr: { "aria-label": `${label} (V)` } });
        setIcon(b, icon);
        b.createSpan({ text: label });
        b.onclick = () => this.setLayout(layout);
      }
    }
    const f = head.createEl("input", { cls: "tl-filter", type: "search", attr: { placeholder: "Filter…  ( / )" } });
    f.value = this.filter;
    f.addEventListener("input", () => {
      this.filter = f.value;
      this.renderContent();
    });
    f.addEventListener("keydown", (e) => {
      if (e.key === "Escape") (f.blur(), this.contentEl.focus());
      if (e.key === "ArrowDown") (e.preventDefault(), this.contentEl.focus(), this.move(1));
    });
    if (hadFocus) setTimeout(() => (f.focus(), f.setSelectionRange(f.value.length, f.value.length)), 0);
    const nb = head.createEl("button", { cls: "mod-cta tl-new-btn", text: "New issue" });
    nb.onclick = () => this.plugin.openCreate(this.defaults());

    main.createDiv({ cls: "tl-content" });
    this.renderContent();
    main.querySelector(".tl-content")!.scrollTop = prevScroll;
  }

  private renderContent() {
    const content = this.mainEl.querySelector<HTMLElement>(".tl-content");
    if (!content) return this.render();
    content.empty();
    content.removeClass("is-board");
    this.rows = [];
    this.colors = undefined;
    const slug = this.projectSlug();
    let sections: Section[];
    if (slug) {
      const p = this.ws.project(slug);
      if (!p) return void content.createDiv({ cls: "tl-empty", text: "This project no longer exists." });
      this.renderProjectHead(content, p);
      sections = this.projectSections(p);
    } else if (this.state.scope === "activity") return this.renderActivityFeed(content);
    else if (this.state.scope === "inbox") sections = this.inboxSections();
    else if (this.state.scope === "all") sections = this.allSections();
    else {
      this.renderWeekHead(content);
      sections = this.weekSections();
    }
    if (this.state.layout === "board") this.renderBoard(content, sections);
    else this.renderSections(content, sections);
  }

  toggleProjectColors() {
    this.state.colorByProject = !this.state.colorByProject;
    this.app.workspace.requestSaveLayout();
    this.render();
  }

  /** Project colours make sense wherever issues from several projects mix: everywhere but a project's page. */
  private colorable(): boolean {
    return !this.projectSlug();
  }

  /** The colour to tint a project's issues with, when "Color by project" is on here. */
  private colorFor(project?: string): string | undefined {
    if (!project || !this.state.colorByProject || !this.colorable()) return;
    // Done projects don't use up a colour; their issues stay plain.
    this.colors ??= projectColors(this.ws.allProjects().filter((p) => p.status !== "done").map((p) => p.slug));
    return this.colors.get(project);
  }

  setLayout(layout: Layout) {
    this.state.layout = layout;
    this.app.workspace.requestSaveLayout();
    this.render();
  }

  /**
   * Board: one column per status, cards ordered as in the list. Drag a card
   * to another column to change its status.
   */
  private renderBoard(content: HTMLElement, sections: Section[]) {
    const ws = this.ws;
    content.addClass("is-board");
    const seen = new Set<string>();
    const issues: Issue[] = [];
    for (const s of sections) for (const i of s.items) if (!seen.has(i.id) && this.matches(i)) (seen.add(i.id), issues.push(i));
    if (!issues.length) return this.renderEmpty(content);
    const board = content.createDiv({ cls: "tl-board" });
    for (const status of BOARD_COLUMNS) {
      let items = issues.filter((i) => i.status === status);
      if (status === "Done") items = items.sort((a, b) => (b.completedAt ?? b.updated).localeCompare(a.completedAt ?? a.updated));
      else items = ws.sort(items);
      const col = board.createDiv({ cls: "tl-col" });
      const head = col.createDiv({ cls: "tl-col-head" });
      statusIcon(head.createSpan({ cls: "tl-row-status" }), ws.status(status));
      head.createSpan({ cls: "tl-group-label", text: status });
      head.createSpan({ cls: "tl-group-count", text: String(items.length) });
      head.createDiv({ cls: "tl-spacer" });
      if (status === "Todo") {
        const add = head.createSpan({ cls: "tl-col-add clickable-icon", attr: { "aria-label": "New issue" } });
        setIcon(add, "plus");
        add.onclick = () => this.plugin.openCreate(this.defaults());
      }
      const body = col.createDiv({ cls: "tl-col-body" });
      const shown = status === "Done" ? items.slice(0, BOARD_DONE_LIMIT) : items;
      for (const i of shown) this.renderCard(body, i);
      if (items.length > shown.length) body.createDiv({ cls: "tl-muted tl-col-more", text: `+${items.length - shown.length} older` });
      if (!items.length) body.createDiv({ cls: "tl-col-empty", text: "Drop here" });

      col.addEventListener("dragover", (e) => {
        e.preventDefault();
        col.addClass("is-drop");
      });
      col.addEventListener("dragleave", (e) => {
        if (!col.contains(e.relatedTarget as Node)) col.removeClass("is-drop");
      });
      col.addEventListener("drop", (e) => {
        e.preventDefault();
        col.removeClass("is-drop");
        const id = e.dataTransfer?.getData("text/x-sublinear-id");
        const issue = id ? ws.get(id) : undefined;
        if (issue && issue.status !== status) this.set(issue, { status });
      });
    }
  }

  private renderCard(parent: HTMLElement, issue: Issue) {
    const ws = this.ws;
    this.rows.push(issue);
    const live = ws.isLeaseActive(issue);
    const c = parent.createDiv({ cls: "tl-card" + (issue.id === this.state.selected ? " is-selected" : "") + (live ? " is-live" : "") });
    c.dataset.id = issue.id;
    this.tint(c, issue);
    c.draggable = true;
    c.addEventListener("dragstart", (e) => {
      e.dataTransfer?.setData("text/x-sublinear-id", issue.id);
      e.dataTransfer?.setData("text/plain", issue.id);
      c.addClass("is-dragging");
    });
    c.addEventListener("dragend", () => c.removeClass("is-dragging"));
    const top = c.createDiv({ cls: "tl-card-top" });
    top.createSpan({ cls: "tl-row-id tl-mono", text: issue.id });
    top.createDiv({ cls: "tl-spacer" });
    const star = starIcon(top, issue.important);
    star.onclick = (e) => (e.stopPropagation(), this.set(issue, { important: !issue.important }));
    if (live) avatar(top, issue.claimedBy, { live: true, size: 18 });
    else if (issue.agent) avatar(top, `agent:${issue.agent}`, { size: 18 });
    c.createDiv({ cls: "tl-card-title", text: issue.title });
    const foot = c.createDiv({ cls: "tl-card-foot" });
    this.projectPill(foot, issue);
    this.weekPill(foot, issue);
    if (issue.due && !ws.isClosed(issue)) this.duePill(foot, issue.due);
    const prog = ws.progress(issue);
    if (prog.total) foot.createSpan({ cls: "tl-mini-progress", text: `${prog.done}/${prog.total}` });
    if (issue.comments.length) {
      const m = foot.createSpan({ cls: "tl-meta-icon" });
      setIcon(m, "message-square");
      m.createSpan({ text: String(issue.comments.length) });
    }
    for (const l of issue.labels.slice(0, 2)) labelChip(foot, l, ws.config.labels.find((x) => x.name === l)?.color);
    if (!foot.childElementCount) foot.remove();
    c.onclick = (e) => {
      if (e.metaKey || e.ctrlKey) this.plugin.openPath(issue.path);
      else this.select(issue.id);
    };
    c.oncontextmenu = (e) => (e.preventDefault(), this.rowMenu(issue, e));
  }

  private renderActivityFeed(content: HTMLElement) {
    this.feedComp.unload();
    this.feedComp = new Component();
    this.feedComp.load();
    const view = this;
    renderActivity(
      {
        plugin: this.plugin,
        mode: this.state.activityMode,
        who: this.state.activityWho,
        limit: this.activityLimit,
        filter: this.filter,
        selected: this.state.selected,
        rows: this.rows,
        setMode: (m) => ((view.state.activityMode = m), view.renderContent()),
        setWho: (w) => ((view.state.activityWho = w), view.renderContent()),
        showMore: () => ((view.activityLimit += 200), view.renderContent()),
        selectIssue: (id) => view.select(id === view.state.selected ? undefined : id),
        openProject: (slug) => view.setScope(`project:${slug}`),
        mutate: (fn) => void view.mutate(fn),
        colorFor: (slug) => view.colorFor(slug),
      },
      content,
      this.feedComp,
    );
  }

  private matches(i: Issue): boolean {
    const words = this.filter.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const hay = `${i.id} ${i.title} ${i.labels.map((l) => "#" + l).join(" ")} ${i.project ?? ""} ${i.agent ?? ""} ${i.description}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  }

  private renderSections(content: HTMLElement, sections: Section[]) {
    const visible = sections.map((s) => ({ ...s, items: s.items.filter((i) => this.matches(i)) })).filter((s) => s.items.length);
    if (!visible.length) return this.renderEmpty(content);
    const list = content.createDiv({ cls: "tl-list" });
    for (const s of visible) {
      const key = `${this.state.scope}:${s.key}`;
      const collapsed = !!s.collapsed !== this.toggled.has(key);
      const gh = list.createDiv({ cls: "tl-group-head" });
      setIcon(gh.createSpan({ cls: "tl-chev" + (collapsed ? " is-collapsed" : "") }), "chevron-down");
      gh.createSpan({ cls: "tl-group-label", text: s.title });
      gh.createSpan({ cls: "tl-group-count", text: String(s.items.length) });
      if (s.hint) gh.createSpan({ cls: "tl-muted tl-group-hint", text: s.hint });
      gh.createDiv({ cls: "tl-spacer" });
      if (s.action) {
        const b = gh.createEl("button", { cls: "tl-ghost", text: s.action.label });
        b.onclick = (e) => (e.stopPropagation(), this.mutate(s.action!.run));
      }
      gh.onclick = () => {
        if (this.toggled.has(key)) this.toggled.delete(key);
        else this.toggled.add(key);
        this.renderContent();
      };
      if (!collapsed) for (const i of s.items) this.renderRow(list, i);
    }
  }

  private renderEmpty(content: HTMLElement) {
    const e = content.createDiv({ cls: "tl-empty" });
    if (this.filter.trim()) return void e.createDiv({ text: "Nothing matches the filter." });
    const msg: Record<string, [string, string]> = {
      inbox: ["Nothing needs you right now.", "Work your agents finish, and questions they ask, show up here."],
      week: ["Nothing planned for this week.", "Press C to add a task, plan from Everything with W, or ask your agent to plan your week."],
      all: ["No issues yet.", "Press C to add one, or ask your agent to set up your projects."],
    };
    const [a, b] = msg[this.state.scope] ?? ["No open issues in this project.", "Press C to add one."];
    e.createDiv({ text: a });
    e.createDiv({ cls: "tl-muted", text: b });
    if (this.state.scope === "week" && !this.ws.all().length) {
      const tip = e.createDiv({ cls: "tl-empty-tip" });
      tip.createDiv({ text: "New here? Ask Claude or Codex:" });
      const q = "Set up my projects in Sublinear. I work on … Then add what I'm doing this week.";
      tip.createEl("code", { text: q });
      const b = tip.createEl("button", { cls: "tl-ghost", text: "Copy" });
      b.onclick = () => (navigator.clipboard.writeText(q), new Notice("Copied"));
    }
  }

  // ───────────────────────────── sections per view ─────────────────────────────

  private weekSections(): Section[] {
    const ws = this.ws;
    const me = this.plugin.me;
    const week = this.shownWeek();
    const isCurrent = week === ws.currentWeek();
    const today = ymd(ws.now());
    const end = ymd(weekEnd(week));
    const open = ws.all().filter((i) => !ws.isClosed(i));
    const taken = new Set<string>();
    const take = (xs: Issue[]) => {
      const out = ws.sort(xs.filter((i) => !taken.has(i.id)));
      for (const i of out) taken.add(i.id);
      return out;
    };
    const todayItems = isCurrent ? take(open.filter((i) => ws.statusType(i.status) === "doing" || (i.due && i.due <= today))) : [];
    const planned = take(open.filter((i) => i.week === week));
    const start = ymd(weekStart(week));
    const due = take(open.filter((i) => i.due && i.due <= end && (isCurrent ? i.due > today : i.due >= start)));
    const carried = isCurrent ? take(open.filter((i) => i.week && i.week < week)) : [];
    const done = ws.sort(ws.all().filter((i) => ws.statusType(i.status) === "done" && (i.week === week || (!!i.completedAt && weekOf(new Date(i.completedAt)) === week))));
    return [
      { key: "today", title: "Today", hint: "in progress, due or overdue", items: todayItems },
      { key: "planned", title: isCurrent ? "This week" : "Planned", items: planned },
      {
        key: "due",
        title: "Due this week, not planned",
        items: due,
        action: { label: "Plan all", run: async () => { for (const i of due) await ws.update(i.id, { week }, me); } },
      },
      {
        key: "carried",
        title: "Carried over",
        hint: "planned for an earlier week",
        items: carried,
        action: { label: "Move all to this week", run: async () => { for (const i of carried) await ws.update(i.id, { week }, me); } },
      },
      { key: "done", title: "Done", items: done, collapsed: true },
    ];
  }

  private inboxSections(): Section[] {
    const ws = this.ws;
    const { review, questions } = ws.needsYou(this.plugin.me);
    const live = ws.sort(ws.all().filter((i) => ws.isLeaseActive(i)));
    return [
      { key: "review", title: "Ready for your review", items: review },
      { key: "questions", title: "Agents asked you something", items: questions },
      { key: "live", title: "Agents working now", items: live },
    ];
  }

  private projectSections(p: Project): Section[] {
    const ws = this.ws;
    const all = ws.query({ project: p.slug });
    const by = (t: string) => all.filter((i) => ws.statusType(i.status) === t);
    const closed = all.filter((i) => ws.isClosed(i)).sort((a, b) => (b.completedAt ?? b.updated).localeCompare(a.completedAt ?? a.updated));
    return [
      { key: "doing", title: "In Progress", items: by("doing") },
      { key: "review", title: "In Review", items: by("review") },
      { key: "todo", title: "Todo", items: by("todo") },
      { key: "closed", title: "Done", items: closed, collapsed: true },
    ];
  }

  /** Every issue in every project (and none), by status. */
  private allSections(): Section[] {
    const ws = this.ws;
    const all = ws.all();
    const by = (t: string) => ws.sort(all.filter((i) => ws.statusType(i.status) === t));
    const closed = all.filter((i) => ws.isClosed(i)).sort((a, b) => (b.completedAt ?? b.updated).localeCompare(a.completedAt ?? a.updated));
    return [
      { key: "doing", title: "In Progress", items: by("doing") },
      { key: "review", title: "In Review", items: by("review") },
      { key: "todo", title: "Todo", items: by("todo").filter((i) => !!i.week), hint: "planned for a week" },
      { key: "backlog", title: "Backlog", items: by("todo").filter((i) => !i.week), hint: "no week yet" },
      { key: "closed", title: "Done and canceled", items: closed, collapsed: true },
    ];
  }

  // ───────────────────────────── headers ─────────────────────────────

  private renderWeekHead(content: HTMLElement) {
    const ws = this.ws;
    const week = this.shownWeek();
    const all = ws.all().filter((i) => i.week === week && ws.statusType(i.status) !== "canceled");
    const done = all.filter((i) => ws.statusType(i.status) === "done").length;
    const h = content.createDiv({ cls: "tl-page-head" });
    this.bar(h, done, all.length);
    h.createSpan({ cls: "tl-muted", text: all.length ? `${done}/${all.length} planned done` : "" });
    h.createDiv({ cls: "tl-spacer" });
    const st = h.createEl("button", { cls: "tl-ghost", text: "Standup" });
    st.onclick = () => this.plugin.openReport("standup");
    const rep = h.createEl("button", { cls: "tl-ghost", text: "Weekly report" });
    rep.onclick = () => this.plugin.openReport("weekly");
  }

  /** Project page: breadcrumb, progress, links, notes, sub-projects. */
  private renderProjectHead(content: HTMLElement, p: Project) {
    const ws = this.ws;
    this.notesComp.unload();
    this.notesComp = new Component();
    this.notesComp.load();

    const h = content.createDiv({ cls: "tl-page-head tl-project-head" });
    const info = h.createDiv({ cls: "tl-project-info" });
    const meta = info.createDiv({ cls: "tl-muted tl-project-meta" });
    for (const a of [...ws.ancestors(p.slug)].reverse()) {
      const link = meta.createEl("a", { cls: "tl-link", text: a.name });
      link.onclick = () => this.setScope(`project:${a.slug}`);
      meta.appendText(" › ");
    }
    if (p.status !== "active") meta.createSpan({ cls: "tl-pill", text: p.status });
    if (p.target) {
      meta.appendText(" target ");
      this.duePill(meta, p.target, true);
    }
    const c = ws.counts(p.slug);
    const prog = h.createDiv({ cls: "tl-project-progress" });
    this.bar(prog, c.done, c.total);
    prog.createSpan({ cls: "tl-muted", text: `${c.done}/${c.total} done` });
    const more = h.createEl("button", { cls: "tl-icon-btn clickable-icon", attr: { "aria-label": "Project settings" } });
    setIcon(more, "more-horizontal");
    more.onclick = (e) => this.projectMenu(p, e);

    // Agent changes to this project (links, notes, settings) the user hasn't seen.
    const unseen = activityFeed(ws, { key: projectKey(p.slug), unreviewed: true });
    if (unseen.length) {
      const b = content.createDiv({ cls: "tl-banner tl-banner-unreviewed tl-page-banner" });
      setIcon(b.createSpan({ cls: "tl-banner-icon" }), "eye");
      const t = b.createDiv({ cls: "tl-banner-text" });
      t.createDiv({ text: `${unseen.length} agent change${unseen.length === 1 ? "" : "s"} to this project you haven't reviewed` });
      t.createDiv({ cls: "tl-muted", text: unseen.slice(0, 3).map((e) => `${displayName(e.actor)}: ${e.text}`).join(" · ").slice(0, 220) });
      const show = b.createEl("button", { text: "Review" });
      show.onclick = () => {
        this.state.activityMode = "review";
        this.setScope("activity");
      };
      const ok = b.createEl("button", { cls: "mod-cta", text: "Mark reviewed" });
      ok.onclick = () => this.mutate(() => ws.markReviewed([projectKey(p.slug)], this.plugin.me));
    }

    // Links: everything related, one click away.
    const links = content.createDiv({ cls: "tl-links" });
    for (const entry of p.links) {
      const l = parseLink(entry);
      const chip = links.createDiv({ cls: "tl-link-chip" });
      chip.setAttr("aria-label", `${l.kind}\n${l.url}`);
      setIcon(chip.createSpan({ cls: "tl-link-icon" }), LINK_ICONS[l.kind] ?? "link");
      const a = chip.createEl("a", { text: linkLabel(l), href: l.url, cls: "tl-link" });
      a.target = "_blank";
      if (l.title && l.kind !== "Link") chip.createSpan({ cls: "tl-muted tl-link-kind", text: l.kind });
      const x = chip.createSpan({ cls: "tl-chip-x", text: "×", attr: { "aria-label": "Remove link" } });
      x.onclick = () => this.mutate(() => ws.upsertProject(p.slug, { removeLink: l.url }, this.plugin.me));
    }
    const addLink = links.createEl("button", { cls: "tl-ghost tl-link-add" });
    setIcon(addLink.createSpan(), "plus");
    addLink.createSpan({ text: p.links.length ? "Link" : "Add a link: doc, sheet, ticket, channel" });
    addLink.onclick = () => this.addLink(p);

    // Notes: the project's free space. Paste or drop anything onto it.
    const open = this.notesOpen.has(p.slug) || !!this.filter;
    const box = content.createDiv({ cls: "tl-notes" + (open ? " is-open" : "") });
    box.tabIndex = 0;
    const nh = box.createDiv({ cls: "tl-notes-head" });
    const t = nh.createSpan({ cls: "tl-notes-title" });
    setIcon(t.createSpan({ cls: "tl-chev" + (open ? "" : " is-collapsed") }), "chevron-down");
    t.createSpan({ text: "Notes" });
    if (!open && p.notes) t.createSpan({ cls: "tl-muted tl-notes-summary", text: summaryOf(p.notes) });
    t.onclick = () => {
      if (open) this.notesOpen.delete(p.slug);
      else this.notesOpen.add(p.slug);
      this.renderContent();
    };
    nh.createDiv({ cls: "tl-spacer" });
    const add = nh.createEl("button", { cls: "tl-ghost", text: "Add note" });
    add.onclick = () =>
      new PromptModal(this.app, `Add a note to ${p.name}`, "", (note) => note.trim() && this.mutate(() => ws.upsertProject(p.slug, { note }, this.plugin.me)), {
        multiline: true,
        placeholder: "Decisions, meeting takeaways, snippets, [[links]] to notes… (⌘↵ to save)",
        cta: "Add note",
      }).open();
    const edit = nh.createEl("button", { cls: "tl-ghost", text: "Edit" });
    edit.onclick = () => this.plugin.openPath(p.path);
    if (open) {
      const body = box.createDiv({ cls: "tl-notes-body markdown-rendered" });
      if (p.notes) MarkdownRenderer.render(this.app, p.notes, body, this.plugin.fullPath(p.path), this.notesComp);
      else body.createDiv({ cls: "tl-muted", text: "A free space for this project: goals, decisions, meeting notes, snippets. Paste or drop text or a link here. Agents read it as background for every issue in the project." });
    }
    const take = (text: string) => {
      const v = text.trim();
      if (!v) return;
      const url = /^https?:\/\/\S+$/.test(v) ? v : undefined;
      this.mutate(() => ws.upsertProject(p.slug, url ? { link: url } : { note: v }, this.plugin.me));
      new Notice(url ? "Link added" : "Note added");
    };
    box.addEventListener("paste", (e) => {
      const text = e.clipboardData?.getData("text/plain") ?? "";
      if (!text.trim()) return;
      e.preventDefault();
      take(text);
    });
    box.addEventListener("dragover", (e) => (e.preventDefault(), box.addClass("is-drop")));
    box.addEventListener("dragleave", () => box.removeClass("is-drop"));
    box.addEventListener("drop", (e) => {
      e.preventDefault();
      box.removeClass("is-drop");
      const uri = e.dataTransfer?.getData("text/uri-list")?.split("\n").find((l) => l && !l.startsWith("#"));
      take(uri ?? e.dataTransfer?.getData("text/plain") ?? "");
    });

    // Sub-projects.
    const subs = ws.children(p.slug).filter((s) => s.status !== "done");
    if (subs.length) {
      const grid = content.createDiv({ cls: "tl-proj-cards" });
      for (const s of subs) {
        const sc = ws.counts(s.slug);
        const card = grid.createDiv({ cls: "tl-proj-card" + (s.status === "paused" ? " is-muted" : "") });
        const ct = card.createDiv({ cls: "tl-proj-card-title" });
        setIcon(ct.createSpan({ cls: "tl-nav-icon" }), "folder");
        ct.createSpan({ text: s.name });
        this.bar(card, sc.done, sc.total);
        const m = card.createDiv({ cls: "tl-muted tl-proj-card-meta" });
        m.createSpan({ text: `${sc.open} open` });
        if (s.target) this.duePill(m, s.target, true);
        card.onclick = () => this.setScope(`project:${s.slug}`);
      }
    }
  }

  private projectMenu(p: Project, e: MouseEvent) {
    const ws = this.ws;
    const me = this.plugin.me;
    const save = (input: Parameters<typeof ws.upsertProject>[1]) => this.mutate(() => ws.upsertProject(p.slug, input, me));
    const m = new Menu();
    m.addItem((i) => i.setTitle("Open note").setIcon("file-text").onClick(() => this.plugin.openPath(p.path)));
    m.addItem((i) => i.setTitle("Rename…").setIcon("pencil").onClick(() => new PromptModal(this.app, "Rename project", p.name, (v) => v.trim() && save({ name: v.trim() })).open()));
    m.addItem((i) =>
      i.setTitle("Target date…").setIcon("flag").onClick(() =>
        new PromptModal(this.app, "Target date (empty for none)", p.target ?? "", (v) => save({ target: v.trim() }), { placeholder: "eom, +6w, 2026-03-31" }).open(),
      ),
    );
    m.addItem((i) => i.setTitle("Move into…").setIcon("folder-input").onClick(() => this.plugin.pickParent(p)));
    m.addItem((i) => i.setTitle("New sub-project…").setIcon("folder-plus").onClick(() => this.plugin.newProject(p.slug)));
    m.addSeparator();
    if (p.status !== "paused") m.addItem((i) => i.setTitle("Pause").setIcon("pause").onClick(() => save({ status: "paused" })));
    if (p.status !== "active") m.addItem((i) => i.setTitle("Make active").setIcon("play").onClick(() => save({ status: "active" })));
    if (p.status !== "done") m.addItem((i) => i.setTitle("Mark done").setIcon("check").onClick(() => save({ status: "done" })));
    m.showAtMouseEvent(e);
  }

  private addLink(p: Project) {
    new PromptModal(this.app, `Add a link to ${p.name}`, "", (url) => {
      const u = url.trim();
      if (!u) return;
      new PromptModal(this.app, "Title (optional)", "", (title) => this.mutate(() => this.ws.upsertProject(p.slug, { link: u, title: title.trim() || undefined }, this.plugin.me)), {
        placeholder: "e.g. Cutover plan, Capacity sheet",
        cta: "Add link",
      }).open();
    }, { placeholder: "https://docs.google.com/…", cta: "Next" }).open();
  }

  private bar(parent: HTMLElement, done: number, total: number) {
    const bar = parent.createDiv({ cls: "tl-project-bar" });
    bar.createDiv({ cls: "tl-project-bar-fill" }).style.width = total ? `${(done / total) * 100}%` : "0";
  }

  // ───────────────────────────── rows ─────────────────────────────

  private renderRow(parent: HTMLElement, issue: Issue) {
    const ws = this.ws;
    this.rows.push(issue);
    const live = ws.isLeaseActive(issue);
    const r = parent.createDiv({ cls: "tl-row" + (issue.id === this.state.selected ? " is-selected" : "") + (live ? " is-live" : "") });
    r.dataset.id = issue.id;
    this.tint(r, issue);
    const st = r.createSpan({ cls: "tl-row-status" });
    statusIcon(st, ws.status(issue.status));
    st.onclick = (e) => (e.stopPropagation(), statusMenu(e, issue.status, (s) => this.set(issue, { status: s })));
    const star = starIcon(r, issue.important);
    star.onclick = (e) => (e.stopPropagation(), this.set(issue, { important: !issue.important }));
    r.createSpan({ cls: "tl-row-title", text: issue.title });
    const meta = r.createSpan({ cls: "tl-row-meta" });
    const prog = ws.progress(issue);
    if (prog.total) meta.createSpan({ cls: "tl-mini-progress", text: `${prog.done}/${prog.total}` });
    if (issue.comments.length) {
      const c = meta.createSpan({ cls: "tl-meta-icon" });
      setIcon(c, "message-square");
      c.createSpan({ text: String(issue.comments.length) });
    }
    if (issue.links.length) setIcon(meta.createSpan({ cls: "tl-meta-icon", attr: { "aria-label": issue.links.map((l) => parseLink(l).url).join("\n") } }), "link");
    for (const l of issue.labels.slice(0, 3)) labelChip(meta, l, ws.config.labels.find((x) => x.name === l)?.color);
    if (live) meta.createSpan({ cls: "tl-live-pill", text: `${displayName(issue.claimedBy)} working` });
    else if (issue.agent) avatar(meta, `agent:${issue.agent}`, { size: 16 });
    this.projectPill(meta, issue);
    this.weekPill(meta, issue);
    if (issue.due && !ws.isClosed(issue)) this.duePill(meta, issue.due);
    else if (ws.isClosed(issue)) meta.createSpan({ cls: "tl-row-date tl-muted", text: relTime(issue.completedAt ?? issue.updated) });

    r.onclick = (e) => {
      if (e.metaKey || e.ctrlKey) this.plugin.openPath(issue.path);
      else this.select(issue.id === this.state.selected ? undefined : issue.id);
    };
    r.oncontextmenu = (e) => (e.preventDefault(), this.rowMenu(issue, e));
  }

  private tint(el: HTMLElement, issue: Issue) {
    const color = this.colorFor(issue.project);
    if (!color) return;
    el.addClass("has-proj-color");
    el.style.setProperty("--tl-proj", color);
  }

  private projectPill(el: HTMLElement, issue: Issue) {
    if (!issue.project || issue.project === this.projectSlug()) return;
    const pill = el.createSpan({ cls: "tl-proj-pill", text: this.ws.project(issue.project)?.name ?? issue.project });
    pill.onclick = (e) => (e.stopPropagation(), this.setScope(`project:${issue.project}`));
  }

  /** Outside the Week view, show when an issue is planned (if not this week). */
  private weekPill(el: HTMLElement, issue: Issue) {
    if (this.state.scope === "week" || !issue.week || this.ws.isClosed(issue)) return;
    const cur = this.ws.currentWeek();
    const text = issue.week === cur ? "This week" : issue.week === shiftWeek(cur, 1) ? "Next week" : issue.week < cur ? "Carried over" : weekLabel(issue.week);
    el.createSpan({ cls: "tl-pill" + (issue.week < cur ? " is-overdue" : ""), text });
  }

  private duePill(el: HTMLElement, due: string, plain = false) {
    const n = daysUntil(due, this.ws.now());
    const cls = n < 0 ? " is-overdue" : n === 0 ? " is-today" : n <= 2 ? " is-soon" : "";
    const pill = el.createSpan({ cls: "tl-due" + (plain ? " is-plain" : cls), attr: { "aria-label": `Due ${due}` } });
    setIcon(pill.createSpan({ cls: "tl-due-icon" }), plain ? "flag" : "calendar");
    pill.createSpan({ text: dueLabel(due, this.ws.now()) });
  }

  private rowMenu(issue: Issue, e: MouseEvent) {
    const ws = this.ws;
    const cur = ws.currentWeek();
    const next = shiftWeek(cur, 1);
    const m = new Menu();
    m.addItem((i) => i.setTitle("Open as note").setIcon("file-text").onClick(() => this.plugin.openPath(issue.path)));
    m.addSeparator();
    m.addItem((i) => i.setTitle(issue.week === cur ? "Back to backlog" : "Plan for this week").setIcon("calendar-range").onClick(() => this.set(issue, { week: issue.week === cur ? undefined : cur })));
    if (issue.week !== next) m.addItem((i) => i.setTitle("Plan for next week").setIcon("calendar-arrow-up").onClick(() => this.set(issue, { week: next })));
    m.addItem((i) => i.setTitle("Due date…").setIcon("calendar").onClick(() => dueMenu(this.app, ws, e, issue.due, (d) => this.set(issue, { due: d }))));
    m.addSeparator();
    m.addItem((i) => i.setTitle(issue.important ? "Not important" : "Important").setIcon("star").onClick(() => this.set(issue, { important: !issue.important })));
    m.addItem((i) => i.setTitle("Project…").setIcon("folder").onClick(() => projectMenu(ws, e, issue.project, (p) => this.set(issue, { project: p }))));
    m.addItem((i) => i.setTitle("Labels…").setIcon("tag").onClick(() => labelMenu(this.app, ws, e, issue.labels, (ls) => this.set(issue, { labels: ls }))));
    m.addItem((i) => i.setTitle("Status…").setIcon("circle-dot").onClick(() => statusMenu(e, issue.status, (s) => this.set(issue, { status: s }))));
    m.addSeparator();
    m.addItem((i) => i.setTitle(issue.agent ? "Delegated to…" : "Delegate to agent…").setIcon("bot").onClick(() => agentMenu(ws, e, issue.agent, (a) => this.mutate(() => this.plugin.delegate(issue, a)))));
    m.addItem((i) => i.setTitle("Copy full agent context").setIcon("clipboard-list").onClick(() => this.plugin.copyContext(issue.id)));
    m.showAtMouseEvent(e);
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
    const ws = this.ws;
    const sel = this.state.selected ? ws.get(this.state.selected) : undefined;
    const anchor = sel ? this.contentEl.querySelector<HTMLElement>(`[data-id="${sel.id}"]`) ?? this.contentEl : this.contentEl;
    const handled = () => (e.preventDefault(), e.stopPropagation());
    switch (e.key) {
      case "j":
      case "ArrowDown":
        return (handled(), this.move(1));
      case "k":
      case "ArrowUp":
        return (handled(), this.move(-1));
      case "Escape":
        if (this.state.selected) (handled(), this.select(undefined));
        return;
      case "c":
        return (handled(), this.plugin.openCreate(this.defaults()));
      case "v":
        if (this.state.scope === "activity") return;
        return (handled(), this.setLayout(this.state.layout === "list" ? "board" : "list"));
      case "/":
        handled();
        this.mainEl.querySelector<HTMLInputElement>(".tl-filter")?.focus();
        return;
      case "Enter":
        if (sel) (handled(), this.plugin.openPath(sel.path));
        return;
    }
    if (!sel) return;
    const cur = ws.currentWeek();
    switch (e.key) {
      case "s":
        return (handled(), statusMenu(anchor, sel.status, (s) => this.set(sel, { status: s })));
      case "i":
        return (handled(), this.set(sel, { important: !sel.important }));
      case "p":
        return (handled(), projectMenu(ws, anchor, sel.project, (p) => this.set(sel, { project: p })));
      case "l":
        return (handled(), labelMenu(this.app, ws, anchor, sel.labels, (ls) => this.set(sel, { labels: ls })));
      case "w":
        return (handled(), this.set(sel, { week: sel.week === cur ? undefined : cur }));
      case "n":
        return (handled(), this.set(sel, { week: shiftWeek(cur, 1) }));
      case "b":
        return (handled(), this.set(sel, { week: undefined }));
      case "u":
        return (handled(), dueMenu(this.app, ws, anchor, sel.due, (d) => this.set(sel, { due: d })));
      case "d":
        return (handled(), agentMenu(ws, anchor, sel.agent, (a) => this.mutate(() => this.plugin.delegate(sel, a))));
      case "r":
        handled();
        return new PromptModal(this.app, `Rename ${sel.id}`, sel.title, (v) => v.trim() && this.set(sel, { title: v.trim() })).open();
    }
  }
}

