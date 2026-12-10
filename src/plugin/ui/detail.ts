import { Component, MarkdownRenderer, Menu, Notice, setIcon } from "obsidian";
import { agentPrompt } from "../../core/context";
import { cycleLabel, daysUntil, dueLabel } from "../../core/dates";
import { PRIORITY_LABELS, type Issue } from "../../core/types";
import type SublinearPlugin from "../main";
import { avatar, displayName, isAgent, labelChip, priorityIcon, relTime, statusIcon } from "./icons";
import { assigneeMenu, cycleMenu, dueMenu, IssueSuggestModal, labelMenu, priorityMenu, PromptModal, scopeMenu, statusMenu } from "./pickers";

/**
 * Linear-style issue detail: title, property sidebar, rendered description
 * with live checkboxes, sub-issues, comments, activity, and agent controls
 * (delegate, copy prompt/launch command, live lease, review approve/reject).
 */
export class IssueDetail {
  private comp = new Component();
  private drafts = new Map<string, string>();
  private editingDesc = false;
  issueId: string | null = null;

  constructor(
    private plugin: SublinearPlugin,
    private el: HTMLElement,
    private onClose: () => void,
    private onNavigate: (id: string) => void,
  ) {}

  get ws() {
    return this.plugin.ws;
  }
  get me() {
    return this.plugin.me;
  }

  /** True while the user is typing inside the panel — don't clobber their input. */
  isBusy(): boolean {
    const a = document.activeElement;
    return !!a && this.el.contains(a) && (a.tagName === "TEXTAREA" || a.tagName === "INPUT");
  }

  open(id: string) {
    if (this.issueId !== id) this.editingDesc = false;
    this.issueId = id;
    this.render();
  }

  destroy() {
    this.comp.unload();
  }

  private async act(fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (e) {
      new Notice(`Sublinear: ${(e as Error).message}`);
    }
  }

  render() {
    this.comp.unload();
    this.comp = new Component();
    this.comp.load();
    const el = this.el;
    el.empty();
    const issue = this.issueId ? this.ws.get(this.issueId) : undefined;
    if (!issue) {
      el.createDiv({ cls: "tl-empty", text: "Issue not found." });
      return;
    }
    const ws = this.ws;
    const live = ws.isLeaseActive(issue);

    // ── toolbar ──
    const bar = el.createDiv({ cls: "tl-detail-bar" });
    const idBtn = bar.createEl("button", { cls: "tl-ghost tl-mono", text: issue.id, attr: { "aria-label": "Copy issue id" } });
    idBtn.onclick = () => this.copy(issue.id, "Issue id");
    bar.createDiv({ cls: "tl-spacer" });
    this.iconBtn(bar, "sparkles", "Copy agent prompt", () => this.copy(agentPrompt(issue), "Agent prompt"));
    this.iconBtn(bar, "file-text", "Open as note", () => this.plugin.openIssueNote(issue));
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
      if (e.key === "Enter") {
        e.preventDefault();
        title.blur();
      }
    });
    title.addEventListener("blur", () => {
      const v = title.value.trim();
      if (v && v !== issue.title) this.act(() => ws.update(issue.id, { title: v }, this.me));
    });

    // ── agent banners ──
    if (live) {
      const b = scroll.createDiv({ cls: "tl-banner tl-banner-live" });
      avatar(b, issue.claimedBy, { live: true, size: 20 });
      const t = b.createDiv({ cls: "tl-banner-text" });
      t.createDiv({ text: `${displayName(issue.claimedBy)} is working on this` });
      const lastNote = [...issue.activity].reverse().find((a) => a.actor === issue.claimedBy);
      t.createDiv({
        cls: "tl-muted",
        text: `Lease ends ${relTime(issue.leaseUntil!)}${lastNote ? ` · ${relTime(lastNote.at)}: ${lastNote.text}` : ""}`,
      });
      const r = b.createEl("button", { text: "Revoke claim" });
      r.onclick = () => this.act(() => ws.release(issue.id, this.me));
    } else if (isAgent(issue.assignee) && ["unstarted", "backlog"].includes(ws.statusType(issue.status))) {
      const b = scroll.createDiv({ cls: "tl-banner" });
      avatar(b, issue.assignee, { size: 20 });
      const t = b.createDiv({ cls: "tl-banner-text" });
      t.createDiv({ text: `Delegated to ${displayName(issue.assignee)}` });
      t.createDiv({ cls: "tl-muted", text: "Waiting for the agent to pick it up (sublinear next)." });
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
      approve.onclick = () => this.act(() => ws.update(issue.id, { status: ws.firstStatusOfType("completed") }, this.me));
      const reject = b.createEl("button", { text: "Request changes" });
      reject.onclick = () =>
        new PromptModal(
          this.plugin.app,
          `Request changes on ${issue.id}`,
          "",
          (body) =>
            body.trim() &&
            this.act(async () => {
              await ws.comment(issue.id, body, this.me);
              await ws.update(issue.id, { status: ws.firstStatusOfType("unstarted") }, this.me);
            }),
          { multiline: true, placeholder: "What should change? The agent sees this in `sublinear inbox`.", cta: "Send back" },
        ).open();
    }

    // ── properties ──
    const props = scroll.createDiv({ cls: "tl-props" });
    const row = (label: string, render: (v: HTMLElement) => void, onClick?: (e: MouseEvent) => void) => {
      const r = props.createDiv({ cls: "tl-prop" });
      r.createDiv({ cls: "tl-prop-label", text: label });
      const v = r.createDiv({ cls: "tl-prop-value" + (onClick ? " is-clickable" : "") });
      render(v);
      if (onClick) v.addEventListener("click", onClick);
    };
    const st = ws.status(issue.status);
    row("Status", (v) => (statusIcon(v, st), v.createSpan({ text: st.name })), (e) =>
      statusMenu(ws, e, issue.status, (s) => this.act(() => ws.update(issue.id, { status: s }, this.me))),
    );
    row("Priority", (v) => (priorityIcon(v, issue.priority), v.createSpan({ text: PRIORITY_LABELS[issue.priority] })), (e) =>
      priorityMenu(e, issue.priority, (p) => this.act(() => ws.update(issue.id, { priority: p }, this.me))),
    );
    row("Assignee", (v) => (avatar(v, issue.assignee, { live }), v.createSpan({ text: displayName(issue.assignee) })), (e) =>
      assigneeMenu(ws, this.me, e, issue.assignee, (a) => this.act(() => ws.update(issue.id, { assignee: a }, this.me))),
    );
    row(
      "Labels",
      (v) => {
        if (!issue.labels.length) v.createSpan({ cls: "tl-muted", text: "Add label" });
        for (const l of issue.labels) labelChip(v, l, ws.config.labels.find((x) => x.name === l)?.color);
      },
      (e) => labelMenu(this.plugin.app, ws, e, issue.labels, (ls) => this.act(() => ws.update(issue.id, { labels: ls }, this.me))),
    );
    const wsSlug = ws.workstreamOf(issue);
    row(
      "Project",
      (v) => {
        if (issue.project) {
          setIcon(v.createSpan({ cls: "tl-prop-icon" }), "folder-kanban");
          v.createSpan({ text: ws.project(issue.project)?.name ?? issue.project });
        } else if (wsSlug) {
          setIcon(v.createSpan({ cls: "tl-prop-icon" }), "waypoints");
          v.createSpan({ text: ws.workstream(wsSlug)?.name ?? wsSlug });
        } else v.createSpan({ cls: "tl-muted", text: "Add to project" });
        if (issue.project && wsSlug) v.createSpan({ cls: "tl-muted", text: ` · ${ws.workstream(wsSlug)?.name ?? wsSlug}` });
      },
      (e) =>
        scopeMenu(ws, e, { project: issue.project, workstream: issue.project ? undefined : wsSlug }, (sc) =>
          this.act(() => ws.update(issue.id, { project: sc.project, workstream: sc.workstream }, this.me)),
        ),
    );
    row(
      "Week",
      (v) => {
        if (!issue.cycle) return void v.createSpan({ cls: "tl-muted", text: "Plan into a week" });
        const cur = ws.currentCycle();
        v.createSpan({
          text: issue.cycle === cur ? "This week" : issue.cycle < cur ? `${cycleLabel(issue.cycle)} (past)` : cycleLabel(issue.cycle),
          cls: issue.cycle < cur && !ws.isClosed(issue) ? "tl-overdue" : "",
        });
      },
      (e) => cycleMenu(ws, e, issue.cycle, (c) => this.act(() => ws.update(issue.id, { cycle: c }, this.me))),
    );
    row(
      "Due",
      (v) => {
        if (!issue.due) return void v.createSpan({ cls: "tl-muted", text: "Set due date" });
        const n = daysUntil(issue.due, ws.now());
        v.createSpan({ text: `${dueLabel(issue.due, ws.now())} · ${issue.due}`, cls: n < 0 && !ws.isClosed(issue) ? "tl-overdue" : "" });
      },
      (e) => dueMenu(this.plugin.app, ws, e, issue.due, (d) => this.act(() => ws.update(issue.id, { due: d }, this.me))),
    );
    row(
      "Parent",
      (v) => {
        const p = issue.parent ? ws.get(issue.parent) : undefined;
        if (p) {
          const a = v.createEl("a", { text: `${p.id} ${p.title}`, cls: "tl-link" });
          a.onclick = (e) => (e.stopPropagation(), this.onNavigate(p.id));
        } else v.createSpan({ cls: "tl-muted", text: "Set parent" });
      },
      () =>
        new IssueSuggestModal(this.plugin.app, ws.all().filter((i) => i.id !== issue.id), (p) =>
          this.act(() => ws.update(issue.id, { parent: p.id }, this.me)),
        ).open(),
    );
    row(
      "Blocked by",
      (v) => {
        if (!issue.blockedBy.length) v.createSpan({ cls: "tl-muted", text: "None" });
        for (const b of ws.blockers(issue)) {
          const chip = v.createSpan({ cls: "tl-dep" + (ws.isClosed(b) ? " is-done" : "") });
          statusIcon(chip, ws.status(b.status), 12);
          const a = chip.createEl("a", { text: b.id, cls: "tl-link" });
          a.onclick = (e) => (e.stopPropagation(), this.onNavigate(b.id));
          const x = chip.createSpan({ cls: "tl-dep-x", text: "×" });
          x.onclick = (e) => {
            e.stopPropagation();
            this.act(() => ws.update(issue.id, { blockedBy: issue.blockedBy.filter((id) => id !== b.id) }, this.me));
          };
        }
      },
      () =>
        new IssueSuggestModal(this.plugin.app, ws.all().filter((i) => i.id !== issue.id && !issue.blockedBy.includes(i.id)), (b) =>
          this.act(() => ws.update(issue.id, { blockedBy: [...issue.blockedBy, b.id] }, this.me)),
        ).open(),
    );
    const blocking = ws.blocking(issue);
    if (blocking.length)
      row("Blocking", (v) => {
        for (const b of blocking) {
          const a = v.createEl("a", { text: b.id, cls: "tl-link tl-dep" });
          a.onclick = () => this.onNavigate(b.id);
        }
      });
    row("Estimate", (v) => v.createSpan({ text: issue.estimate != null ? `${issue.estimate} pts` : "—", cls: issue.estimate != null ? "" : "tl-muted" }), () =>
      new PromptModal(this.plugin.app, "Estimate (points)", issue.estimate?.toString() ?? "", (v) =>
        this.act(() => ws.update(issue.id, { estimate: v.trim() ? Number(v) : undefined }, this.me)),
      ).open(),
    );
    row(
      "Links",
      (v) => {
        if (!issue.links.length) v.createSpan({ cls: "tl-muted", text: "Add link" });
        for (const l of issue.links) {
          const chip = v.createSpan({ cls: "tl-dep tl-link-chip" });
          const a = chip.createEl("a", { text: l.replace(/^https?:\/\/(www\.)?/, "").slice(0, 48), href: l, cls: "tl-link" });
          a.target = "_blank";
          a.onclick = (e) => e.stopPropagation();
          const x = chip.createSpan({ cls: "tl-dep-x", text: "×" });
          x.onclick = (e) => {
            e.stopPropagation();
            this.act(() => ws.update(issue.id, { links: issue.links.filter((y) => y !== l) }, this.me));
          };
        }
      },
      () =>
        new PromptModal(this.plugin.app, "Add link (ticket, PR, doc, thread)", "", (v) =>
          v.trim() && this.act(() => ws.update(issue.id, { links: [...new Set([...issue.links, v.trim()])] }, this.me)),
          { placeholder: "https://…", cta: "Add link" },
        ).open(),
    );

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
        if (ta.value !== issue.description) this.act(() => ws.update(issue.id, { description: ta.value }, this.me));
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
        MarkdownRenderer.render(this.plugin.app, issue.description, descEl, issue.path ? this.plugin.fullPath(issue.path) : "", this.comp).then(() => {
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
        const empty = descEl.createDiv({ cls: "tl-muted tl-click", text: "Add a description…" });
        empty.onclick = () => ((this.editingDesc = true), this.render());
      }
    }

    // ── sub-issues ──
    const kids = ws.children(issue);
    const subHead = scroll.createDiv({ cls: "tl-section-head" });
    subHead.createSpan({ text: "Sub-issues" });
    if (kids.length) this.progressPill(subHead, kids.filter((k) => ws.isClosed(k)).length, kids.length);
    const subs = scroll.createDiv({ cls: "tl-subissues" });
    for (const k of kids) {
      const r = subs.createDiv({ cls: "tl-subissue" });
      statusIcon(r, ws.status(k.status));
      r.createSpan({ cls: "tl-mono tl-muted", text: k.id });
      r.createSpan({ cls: "tl-subissue-title", text: k.title });
      avatar(r, k.assignee, { live: ws.isLeaseActive(k), size: 16 });
      r.onclick = () => this.onNavigate(k.id);
    }
    const add = subs.createEl("input", { cls: "tl-subissue-add", type: "text", attr: { placeholder: "+ Add sub-issue (Enter)  — quick-add tokens work" } });
    add.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && add.value.trim()) {
        const v = add.value;
        add.value = "";
        this.act(() => this.plugin.quickCreate(v, { parent: issue.id, project: issue.project }));
      }
    });

    // ── comments ──
    scroll.createDiv({ cls: "tl-section-head", text: `Comments${issue.comments.length ? ` · ${issue.comments.length}` : ""}` });
    const thread = scroll.createDiv({ cls: "tl-comments" });
    for (const c of issue.comments) {
      const ce = thread.createDiv({ cls: "tl-comment" + (isAgent(c.author) ? " is-agent" : "") });
      const h = ce.createDiv({ cls: "tl-comment-head" });
      avatar(h, c.author, { size: 18 });
      h.createSpan({ cls: "tl-comment-author", text: displayName(c.author) });
      h.createSpan({ cls: "tl-muted", text: relTime(c.at) });
      const body = ce.createDiv({ cls: "tl-comment-body" });
      MarkdownRenderer.render(this.plugin.app, c.body, body, this.plugin.fullPath(issue.path), this.comp);
    }
    const composer = thread.createDiv({ cls: "tl-composer" });
    const ta = composer.createEl("textarea", { attr: { rows: "3", placeholder: "Leave a comment… (⌘↵ to send). Agents read these via sublinear inbox." } });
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

    // ── activity ──
    scroll.createDiv({ cls: "tl-section-head", text: "Activity" });
    const act = scroll.createDiv({ cls: "tl-activity" });
    for (const a of [...issue.activity].reverse().slice(0, 30)) {
      const r = act.createDiv({ cls: "tl-activity-row" + (isAgent(a.actor) ? " is-agent" : "") });
      avatar(r, a.actor, { size: 14 });
      r.createSpan({ cls: "tl-activity-actor", text: displayName(a.actor) });
      r.createSpan({ cls: "tl-activity-text", text: a.text });
      r.createSpan({ cls: "tl-muted", text: relTime(a.at) });
    }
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
    const ws = this.ws;
    const m = new Menu();
    m.addItem((i) =>
      i.setTitle("Delegate to agent…").setIcon("bot").onClick(() => {
        const sub = new Menu();
        for (const a of ws.config.agents)
          sub.addItem((it) =>
            it.setTitle(a.name).setIcon("bot").onClick(() => this.act(() => this.plugin.delegate(issue, `agent:${a.id}`))),
          );
        sub.showAtMouseEvent(e);
      }),
    );
    m.addItem((i) => i.setTitle("Copy launch command").setIcon("terminal").onClick(() => this.copy(this.plugin.launchCommand(issue), "Launch command")));
    m.addItem((i) => i.setTitle("Copy full agent context").setIcon("clipboard-list").onClick(() => this.plugin.copyContext(issue.id)));
    m.addSeparator();
    m.addItem((i) => i.setTitle("Assign to me").setIcon("user").onClick(() => this.act(() => ws.update(issue.id, { assignee: this.me }, this.me))));
    m.addItem((i) =>
      i.setTitle("Add sub-issue…").setIcon("list-plus").onClick(() => this.plugin.openCreate({ parent: issue.id, project: issue.project, workstream: issue.workstream, cycle: issue.cycle })),
    );
    m.addSeparator();
    m.addItem((i) =>
      i.setTitle("Cancel issue").setIcon("circle-slash").setWarning(true).onClick(() =>
        this.act(() => ws.update(issue.id, { status: ws.firstStatusOfType("canceled") }, this.me)),
      ),
    );
    m.showAtMouseEvent(e);
  }

  private copy(text: string, what: string) {
    navigator.clipboard.writeText(text);
    new Notice(`${what} copied`);
  }
}
