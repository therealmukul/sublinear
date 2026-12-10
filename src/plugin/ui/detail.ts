import { Component, MarkdownRenderer, Menu, Notice, setIcon } from "obsidian";
import { activityFeed } from "../../core/activity";
import { agentPrompt } from "../../core/context";
import { daysUntil, dueLabel, weekLabel } from "../../core/dates";
import { linkLabel, parseLink } from "../../core/links";
import type { IssuePatch } from "../../core/store";
import type { Issue } from "../../core/types";
import type SublinearPlugin from "../main";
import { avatar, displayName, isAgent, labelChip, relTime, statusIcon, whoTag } from "./icons";
import { agentMenu, dueMenu, labelMenu, projectMenu, PromptModal, statusMenu, weekMenu } from "./pickers";

/**
 * The issue panel: title, a row of property chips (only the ones that are
 * set, plus "Add"), the description with live checkboxes, comments, and the
 * activity log on demand. Agent work shows as a banner with what to do next.
 */
export class IssueDetail {
  private comp = new Component();
  private drafts = new Map<string, string>();
  private editingDesc = false;
  private showActivity = false;
  issueId: string | null = null;

  constructor(
    private plugin: SublinearPlugin,
    private el: HTMLElement,
    private onClose: () => void,
  ) {}

  get ws() {
    return this.plugin.ws;
  }
  get me() {
    return this.plugin.me;
  }

  /** True while the user is typing inside the panel: don't clobber their input. */
  isBusy(): boolean {
    const a = document.activeElement;
    return !!a && this.el.contains(a) && (a.tagName === "TEXTAREA" || a.tagName === "INPUT");
  }

  open(id: string) {
    if (this.issueId !== id) {
      this.editingDesc = false;
      this.showActivity = false;
    }
    this.issueId = id;
    this.render();
  }

  destroy() {
    this.comp.unload();
  }

  private async act(fn: () => Promise<unknown>) {
    try {
      await fn();
      this.plugin.changed();
    } catch (e) {
      new Notice(`Sublinear: ${(e as Error).message}`);
    }
  }

  private set(issue: Issue, patch: IssuePatch) {
    return this.act(() => this.ws.update(issue.id, patch, this.me));
  }

  render() {
    this.comp.unload();
    this.comp = new Component();
    this.comp.load();
    const el = this.el;
    el.empty();
    const issue = this.issueId ? this.ws.get(this.issueId) : undefined;
    if (!issue) return void el.createDiv({ cls: "tl-empty", text: "Issue not found." });
    const ws = this.ws;

    // ── toolbar ──
    const bar = el.createDiv({ cls: "tl-detail-bar" });
    const idBtn = bar.createEl("button", { cls: "tl-ghost tl-mono", text: issue.id, attr: { "aria-label": "Copy issue id" } });
    idBtn.onclick = () => this.copy(issue.id, "Issue id");
    bar.createDiv({ cls: "tl-spacer" });
    this.iconBtn(bar, "file-text", "Open as note", () => this.plugin.openPath(issue.path));
    this.iconBtn(bar, "more-horizontal", "More", (e) => this.moreMenu(issue, e));
    this.iconBtn(bar, "x", "Close (Esc)", () => this.onClose());

    const scroll = el.createDiv({ cls: "tl-detail-scroll" });

    // ── title ──
    const title = scroll.createEl("textarea", { cls: "tl-detail-title", attr: { rows: "1" } });
    title.value = issue.title;
    const fit = () => {
      title.style.height = "auto";
      title.style.height = title.scrollHeight + "px";
    };
    setTimeout(fit, 0);
    title.addEventListener("input", fit);
    title.addEventListener("keydown", (e) => {
      if (e.key === "Enter") (e.preventDefault(), title.blur());
    });
    title.addEventListener("blur", () => {
      const v = title.value.trim();
      if (v && v !== issue.title) this.set(issue, { title: v });
    });

    this.banners(scroll, issue);
    this.properties(scroll, issue);

    // ── description ──
    const descHead = scroll.createDiv({ cls: "tl-section-head" });
    descHead.createSpan({ text: "Description" });
    const prog = ws.progress(issue);
    if (prog.total) this.progressPill(descHead, prog.done, prog.total);
    descHead.createDiv({ cls: "tl-spacer" });
    const editBtn = descHead.createEl("button", { cls: "tl-ghost", text: this.editingDesc ? "Done" : "Edit" });
    const descEl = scroll.createDiv({ cls: "tl-desc" });
    if (this.editingDesc) {
      const ta = descEl.createEl("textarea", { cls: "tl-desc-editor" });
      ta.value = this.drafts.get(`desc:${issue.id}`) ?? issue.description;
      ta.rows = Math.max(8, ta.value.split("\n").length + 2);
      ta.addEventListener("input", () => this.drafts.set(`desc:${issue.id}`, ta.value));
      const save = () => {
        this.editingDesc = false;
        this.drafts.delete(`desc:${issue.id}`);
        if (ta.value !== issue.description) this.set(issue, { description: ta.value });
        else this.render();
      };
      ta.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.preventDefault(), save());
        if (e.key === "Escape") (e.stopPropagation(), (this.editingDesc = false), this.render());
      });
      editBtn.onclick = save;
      setTimeout(() => ta.focus(), 0);
    } else {
      editBtn.onclick = () => ((this.editingDesc = true), this.render());
      if (issue.description) {
        MarkdownRenderer.render(this.plugin.app, issue.description, descEl, this.plugin.fullPath(issue.path), this.comp).then(() => {
          descEl.querySelectorAll<HTMLInputElement>("input.task-list-item-checkbox").forEach((cb, i) => {
            cb.addEventListener("click", (e) => {
              e.preventDefault();
              // During click, `checked` already holds the toggled value (preventDefault reverts it after).
              const next = cb.checked;
              this.act(() => ws.check(issue.id, i + 1, this.me, next));
            });
          });
        });
      } else {
        const empty = descEl.createDiv({ cls: "tl-muted tl-click", text: "Add a description, a checklist (- [ ] …) or [[links]] to notes…" });
        empty.onclick = () => ((this.editingDesc = true), this.render());
      }
    }

    // ── comments ──
    scroll.createDiv({ cls: "tl-section-head", text: `Comments${issue.comments.length ? ` · ${issue.comments.length}` : ""}` });
    const thread = scroll.createDiv({ cls: "tl-comments" });
    const reviewed = this.ws.reviewedAt(issue.id);
    for (const c of issue.comments) {
      const unreviewed = isAgent(c.author) && (!reviewed || c.at > reviewed);
      const ce = thread.createDiv({ cls: "tl-comment" + (isAgent(c.author) ? " is-agent" : "") + (unreviewed ? " is-unreviewed" : "") });
      const h = ce.createDiv({ cls: "tl-comment-head" });
      avatar(h, c.author, { size: 18 });
      h.createSpan({ cls: "tl-comment-author", text: displayName(c.author) });
      whoTag(h, c.author);
      if (unreviewed) h.createSpan({ cls: "tl-new-dot", attr: { "aria-label": "Not reviewed yet" } });
      h.createSpan({ cls: "tl-muted", text: relTime(c.at) });
      MarkdownRenderer.render(this.plugin.app, c.body, ce.createDiv({ cls: "tl-comment-body" }), this.plugin.fullPath(issue.path), this.comp);
    }
    const composer = thread.createDiv({ cls: "tl-composer" });
    const ta = composer.createEl("textarea", { attr: { rows: "3", placeholder: "Comment… (⌘↵ to send). Agents read these." } });
    ta.value = this.drafts.get(`comment:${issue.id}`) ?? "";
    ta.addEventListener("input", () => this.drafts.set(`comment:${issue.id}`, ta.value));
    const send = composer.createEl("button", { cls: "mod-cta", text: "Comment" });
    const post = () => {
      const v = ta.value.trim();
      if (!v) return;
      this.drafts.delete(`comment:${issue.id}`);
      ta.value = "";
      this.act(() => ws.comment(issue.id, v, this.me));
    };
    send.onclick = post;
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.preventDefault(), post());
    });

    // ── activity, on demand ──
    if (issue.activity.length) {
      const toggle = scroll.createDiv({ cls: "tl-section-head tl-click" });
      setIcon(toggle.createSpan({ cls: "tl-chev" + (this.showActivity ? "" : " is-collapsed") }), "chevron-down");
      toggle.createSpan({ text: `Activity · ${issue.activity.length}` });
      toggle.onclick = () => ((this.showActivity = !this.showActivity), this.render());
      if (this.showActivity) {
        const act = scroll.createDiv({ cls: "tl-activity" });
        const seen = this.ws.reviewedAt(issue.id);
        for (const a of [...issue.activity].reverse().slice(0, 50)) {
          const unreviewed = isAgent(a.actor) && (!seen || a.at > seen);
          const r = act.createDiv({ cls: "tl-activity-row" + (isAgent(a.actor) ? " is-agent" : "") + (unreviewed ? " is-unreviewed" : "") });
          avatar(r, a.actor, { size: 14 });
          r.createSpan({ cls: "tl-activity-actor", text: displayName(a.actor) });
          if (isAgent(a.actor)) whoTag(r, a.actor);
          r.createSpan({ cls: "tl-activity-text", text: a.text });
          r.createSpan({ cls: "tl-muted", text: relTime(a.at) });
        }
      }
    }
  }

  /** What an agent is doing with this issue, and what you can do about it. */
  private banners(scroll: HTMLElement, issue: Issue) {
    const ws = this.ws;
    const unseen = activityFeed(ws, { key: issue.id, unreviewed: true });
    if (unseen.length) {
      const b = scroll.createDiv({ cls: "tl-banner tl-banner-unreviewed" });
      setIcon(b.createSpan({ cls: "tl-banner-icon" }), "eye");
      const t = b.createDiv({ cls: "tl-banner-text" });
      const who = [...new Set(unseen.map((e) => displayName(e.actor)))].join(", ");
      t.createDiv({ text: `${unseen.length} agent update${unseen.length === 1 ? "" : "s"} you haven't reviewed (${who})` });
      t.createDiv({ cls: "tl-muted", text: unseen.slice(0, 3).map((e) => (e.type === "comment" ? `commented: ${e.text.split("\n")[0]}` : e.text)).join(" · ").slice(0, 200) });
      if (!this.showActivity) {
        const show = b.createEl("button", { text: "Show" });
        show.onclick = () => ((this.showActivity = true), this.render());
      }
      const ok = b.createEl("button", { cls: "mod-cta", text: "Mark reviewed" });
      ok.onclick = () => this.act(() => ws.markReviewed([issue.id], this.me));
    }
    if (ws.isLeaseActive(issue)) {
      const b = scroll.createDiv({ cls: "tl-banner tl-banner-live" });
      avatar(b, issue.claimedBy, { live: true, size: 20 });
      const t = b.createDiv({ cls: "tl-banner-text" });
      t.createDiv({ text: `${displayName(issue.claimedBy)} is working on this` });
      const last = [...issue.comments].reverse().find((c) => c.author === issue.claimedBy);
      if (last) t.createDiv({ cls: "tl-muted", text: `${relTime(last.at)}: ${last.body.split("\n")[0].slice(0, 140)}` });
      const stop = b.createEl("button", { text: "Stop" });
      stop.setAttr("aria-label", "Move it back to Todo; the agent's claim ends");
      stop.onclick = () => this.set(issue, { status: "Todo" });
    } else if (issue.agent && ws.statusType(issue.status) === "todo") {
      const b = scroll.createDiv({ cls: "tl-banner" });
      avatar(b, `agent:${issue.agent}`, { size: 20 });
      const t = b.createDiv({ cls: "tl-banner-text" });
      t.createDiv({ text: `Delegated to ${issue.agent}` });
      t.createDiv({ cls: "tl-muted", text: "Waiting to be picked up. Paste the launch command in a terminal, or tell a running agent: sublinear start." });
      const c = b.createEl("button", { text: "Copy launch command" });
      c.onclick = () => this.copy(this.plugin.launchCommand(issue), "Launch command");
    }
    if (ws.statusType(issue.status) === "review") {
      const b = scroll.createDiv({ cls: "tl-banner tl-banner-review" });
      setIcon(b.createSpan({ cls: "tl-banner-icon" }), "eye");
      const t = b.createDiv({ cls: "tl-banner-text" });
      t.createDiv({ text: "Ready for your review" });
      const summary = [...issue.comments].reverse().find((c) => c.body.startsWith("**Work summary**"));
      if (summary) t.createDiv({ cls: "tl-muted", text: summary.body.replace("**Work summary**", "").trim().split("\n")[0].slice(0, 160) });
      const approve = b.createEl("button", { cls: "mod-cta", text: "Approve" });
      approve.onclick = () =>
        this.act(async () => {
          await this.ws.update(issue.id, { status: "Done" }, this.me);
          await this.ws.markReviewed([issue.id], this.me);
        });
      const reject = b.createEl("button", { text: "Request changes" });
      reject.onclick = () =>
        new PromptModal(
          this.plugin.app,
          `Request changes on ${issue.id}`,
          "",
          (body) =>
            body.trim() &&
            this.act(async () => {
              await this.ws.comment(issue.id, body, this.me);
              await this.ws.update(issue.id, { status: "Todo" }, this.me);
              await this.ws.markReviewed([issue.id], this.me);
            }),
          { multiline: true, placeholder: "What should change? The agent picks this up next time it runs.", cta: "Send back" },
        ).open();
    }
  }

  /** Chips for the properties that are set, then "Add" for the rest. */
  private properties(scroll: HTMLElement, issue: Issue) {
    const ws = this.ws;
    const now = ws.now();
    const row = scroll.createDiv({ cls: "tl-chips" });
    const chip = (icon: string | ((el: HTMLElement) => void), text: string, onClick: (e: MouseEvent) => void, cls = "") => {
      const c = row.createEl("button", { cls: `tl-chip ${cls}` });
      if (typeof icon === "string") setIcon(c.createSpan({ cls: "tl-chip-icon" }), icon);
      else icon(c);
      c.createSpan({ text });
      c.onclick = onClick;
      return c;
    };

    chip((c) => statusIcon(c, ws.status(issue.status)), issue.status, (e) => statusMenu(e, issue.status, (s) => this.set(issue, { status: s })));
    if (issue.important) chip("star", "Important", () => this.set(issue, { important: false }), "is-important");
    if (issue.project) {
      const p = ws.project(issue.project);
      chip("folder", p?.name ?? `${issue.project}?`, (e) => projectMenu(ws, e, issue.project, (v) => this.set(issue, { project: v })));
    }
    if (issue.week) {
      const cur = ws.currentWeek();
      const text = issue.week === cur ? "This week" : `${issue.week < cur ? "Was " : ""}${weekLabel(issue.week)}`;
      chip("calendar-range", text, (e) => weekMenu(ws, e, issue.week, (w) => this.set(issue, { week: w })), issue.week < cur && !ws.isClosed(issue) ? "is-overdue" : "");
    } else if (!ws.isClosed(issue)) chip("inbox", "Backlog", (e) => weekMenu(ws, e, undefined, (w) => this.set(issue, { week: w })), "is-muted");
    if (issue.due) {
      const late = daysUntil(issue.due, now) < 0 && !ws.isClosed(issue);
      chip("calendar", `Due ${dueLabel(issue.due, now)}`, (e) => dueMenu(this.plugin.app, ws, e, issue.due, (d) => this.set(issue, { due: d })), late ? "is-overdue" : "");
    }
    for (const l of issue.labels)
      chip((c) => labelChip(c, l, ws.config.labels.find((x) => x.name === l)?.color), "", (e) => labelMenu(this.plugin.app, ws, e, issue.labels, (ls) => this.set(issue, { labels: ls })), "tl-chip-label");
    if (issue.agent) chip((c) => avatar(c, `agent:${issue.agent}`, { size: 14, live: ws.isLeaseActive(issue) }), issue.agent, (e) => agentMenu(ws, e, issue.agent, (a) => this.set(issue, { agent: a })));
    for (const entry of issue.links) {
      const l = parseLink(entry);
      const c = chip("link", linkLabel(l, 32), () => window.open(l.url), "tl-chip-link");
      c.setAttr("aria-label", `${l.kind}\n${l.url}`);
      const x = c.createSpan({ cls: "tl-chip-x", text: "×", attr: { "aria-label": "Remove link" } });
      x.onclick = (e) => (e.stopPropagation(), this.set(issue, { links: issue.links.filter((y) => y !== entry) }));
    }

    const add = chip("plus", "Add", (e) => {
      const m = new Menu();
      if (!issue.project) m.addItem((i) => i.setTitle("Project").setIcon("folder").onClick(() => projectMenu(ws, e, undefined, (v) => this.set(issue, { project: v }))));
      if (!issue.due) m.addItem((i) => i.setTitle("Due date").setIcon("calendar").onClick(() => dueMenu(this.plugin.app, ws, e, undefined, (d) => this.set(issue, { due: d }))));
      if (!issue.important) m.addItem((i) => i.setTitle("Mark important").setIcon("star").onClick(() => this.set(issue, { important: true })));
      m.addItem((i) => i.setTitle("Label").setIcon("tag").onClick(() => labelMenu(this.plugin.app, ws, e, issue.labels, (ls) => this.set(issue, { labels: ls }))));
      m.addItem((i) =>
        i.setTitle("Link").setIcon("link").onClick(() =>
          new PromptModal(this.plugin.app, "Add link (ticket, PR, doc, thread)", "", (v) => v.trim() && this.set(issue, { links: [...new Set([...issue.links, v.trim()])] }), {
            placeholder: "https://…",
            cta: "Add link",
          }).open(),
        ),
      );
      if (!issue.agent) m.addItem((i) => i.setTitle("Delegate to agent").setIcon("bot").onClick(() => agentMenu(ws, e, undefined, (a) => this.act(() => this.plugin.delegate(issue, a)))));
      m.showAtMouseEvent(e);
    }, "is-muted");
    add.setAttr("aria-label", "Add a property");
  }

  private progressPill(parent: HTMLElement, done: number, total: number) {
    const pill = parent.createSpan({ cls: "tl-progress" });
    const ring = pill.createSpan({ cls: "tl-progress-ring" });
    ring.style.setProperty("--tl-pct", `${Math.round((done / total) * 100)}%`);
    pill.createSpan({ text: `${done}/${total}` });
  }

  private iconBtn(parent: HTMLElement, icon: string, label: string, onClick: (e: MouseEvent) => void) {
    const b = parent.createEl("button", { cls: "tl-icon-btn clickable-icon", attr: { "aria-label": label } });
    setIcon(b, icon);
    b.onclick = onClick;
    return b;
  }

  private moreMenu(issue: Issue, e: MouseEvent) {
    const m = new Menu();
    m.addItem((i) => i.setTitle("Copy agent prompt").setIcon("sparkles").onClick(() => this.copy(agentPrompt(issue), "Agent prompt")));
    m.addItem((i) => i.setTitle("Copy full agent context").setIcon("clipboard-list").onClick(() => this.plugin.copyContext(issue.id)));
    if (issue.agent) m.addItem((i) => i.setTitle("Copy launch command").setIcon("terminal").onClick(() => this.copy(this.plugin.launchCommand(issue), "Launch command")));
    m.addSeparator();
    if (!this.ws.isClosed(issue))
      m.addItem((i) => i.setTitle("Cancel issue").setIcon("circle-slash").setWarning(true).onClick(() => this.set(issue, { status: "Canceled" })));
    m.showAtMouseEvent(e);
  }

  private copy(text: string, what: string) {
    navigator.clipboard.writeText(text);
    new Notice(`${what} copied`);
  }
}
