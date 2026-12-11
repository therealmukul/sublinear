import { Component, MarkdownRenderer, setIcon } from "obsidian";
import { activityFeed, reviewCount, reviewQueue, type FeedEvent, type Who } from "../../core/activity";
import { ymd } from "../../core/dates";
import type { Issue } from "../../core/types";
import type SublinearPlugin from "../main";
import { avatar, displayName, statusIcon, whoTag } from "./icons";

export type ActivityMode = "review" | "all";

export interface ActivityHost {
  plugin: SublinearPlugin;
  mode: ActivityMode;
  who: Who;
  /** How many events "Everything" shows; grows with "Show more". */
  limit: number;
  filter: string;
  selected?: string;
  setMode(m: ActivityMode): void;
  setWho(w: Who): void;
  showMore(): void;
  selectIssue(id: string): void;
  openProject(slug: string): void;
  mutate(fn: () => Promise<unknown>): void;
  /** Issues in display order, for j/k. */
  rows: Issue[];
  /** A project's colour when "Color by project" is on. */
  colorFor?(slug?: string): string | undefined;
}

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function dayTitle(day: string, now: Date): string {
  const today = ymd(now);
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  if (day === today) return "Today";
  if (day === ymd(y)) return "Yesterday";
  const [yy, mm, dd] = day.split("-").map(Number);
  return new Date(yy, mm - 1, dd).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

/**
 * The Activity view: one feed of everything people and agents did, across
 * every issue and project. "Needs review" lists agent work the user hasn't
 * looked at yet, item by item, until they mark it reviewed.
 */
export function renderActivity(host: ActivityHost, content: HTMLElement, comp: Component) {
  const { plugin } = host;
  const ws = plugin.ws;
  const me = plugin.me;
  const pending = reviewCount(ws);

  // ── toolbar ──
  const bar = content.createDiv({ cls: "tl-activity-bar" });
  const seg = (opts: [string, string][], current: string, pick: (v: string) => void) => {
    const g = bar.createDiv({ cls: "tl-seg" });
    for (const [v, label] of opts) {
      const b = g.createEl("button", { text: label, cls: v === current ? "is-active" : "" });
      b.onclick = () => pick(v);
    }
  };
  seg(
    [
      ["review", pending.events ? `Needs review · ${pending.events}` : "Needs review"],
      ["all", "Everything"],
    ],
    host.mode,
    (v) => host.setMode(v as ActivityMode),
  );
  if (host.mode === "all")
    seg(
      [
        ["all", "Everyone"],
        ["agents", "Agents"],
        ["people", "People"],
      ],
      host.who,
      (v) => host.setWho(v as Who),
    );
  bar.createDiv({ cls: "tl-spacer" });
  if (pending.events) {
    const all = bar.createEl("button", { cls: host.mode === "review" ? "mod-cta" : "", text: `Mark all reviewed (${pending.items})` });
    all.setAttr("aria-label", "Record that you've looked at all agent work so far");
    all.onclick = () => host.mutate(() => ws.markReviewed(reviewQueue(ws).map((i) => i.key), me));
  }

  const words = host.filter.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (e: FeedEvent) => {
    if (!words.length) return true;
    const hay = `${e.actor} ${e.text} ${e.issue ? `${e.issue.id} ${e.issue.title} ${e.issue.project ?? ""}` : ""} ${e.project ? `${e.project.slug} ${e.project.name}` : ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  };

  const list = content.createDiv({ cls: "tl-feed" });

  if (host.mode === "review") {
    const queue = reviewQueue(ws)
      .map((i) => ({ ...i, events: i.events.filter(matches) }))
      .filter((i) => i.events.length);
    if (!queue.length) return empty(list, pending.events ? "Nothing matches the filter." : "You're all caught up.", pending.events ? "" : "Everything agents did has been reviewed. New agent work shows up here.");
    list.createDiv({
      cls: "tl-muted tl-feed-intro",
      text: "Agent work you haven't looked at yet, newest first. Read it, open the issue for more, then mark it reviewed.",
    });
    for (const item of queue) card(host, list, item.events, comp, true);
    return;
  }

  const events = activityFeed(ws, { who: host.who }).filter(matches);
  if (!events.length) return empty(list, words.length ? "Nothing matches the filter." : "No activity yet.", "");
  const shown = events.slice(0, host.limit);
  let day = "";
  let dayEl: HTMLElement | null = null;
  // Within a day, one card per issue/project, ordered by its latest event.
  const byDay = new Map<string, Map<string, FeedEvent[]>>();
  for (const e of shown) {
    const d = ymd(new Date(e.at));
    let items = byDay.get(d);
    if (!items) byDay.set(d, (items = new Map()));
    let evs = items.get(e.key);
    if (!evs) items.set(e.key, (evs = []));
    evs.push(e);
  }
  for (const [d, items] of byDay) {
    if (d !== day) {
      day = d;
      dayEl = list.createDiv({ cls: "tl-feed-day" });
      dayEl.createSpan({ text: dayTitle(d, ws.now()) });
      const n = [...items.values()].reduce((s, x) => s + x.length, 0);
      const agents = [...items.values()].flat().filter((e) => e.agent).length;
      dayEl.createSpan({ cls: "tl-muted", text: `${n} event${n === 1 ? "" : "s"} · ${agents} by agents` });
    }
    for (const evs of items.values()) card(host, list, evs, comp, false);
  }
  if (events.length > shown.length) {
    const more = list.createEl("button", { cls: "tl-ghost tl-feed-more", text: `Show older activity (${events.length - shown.length} more)` });
    more.onclick = () => host.showMore();
  }
}

function empty(list: HTMLElement, title: string, sub: string) {
  const e = list.createDiv({ cls: "tl-empty" });
  setIcon(e.createDiv({ cls: "tl-empty-icon" }), "shield-check");
  e.createDiv({ text: title });
  if (sub) e.createDiv({ cls: "tl-muted", text: sub });
}

/** One issue or project and what happened to it. */
function card(host: ActivityHost, list: HTMLElement, events: FeedEvent[], comp: Component, reviewMode: boolean) {
  const { plugin } = host;
  const ws = plugin.ws;
  const first = events[0];
  const unseen = events.filter((e) => e.agent && !e.reviewed).length;
  const c = list.createDiv({ cls: "tl-feed-card" + (unseen ? " has-unreviewed" : "") + (first.issue && first.issue.id === host.selected ? " is-selected" : "") });
  const head = c.createDiv({ cls: "tl-feed-head" });
  const color = host.colorFor?.(first.issue ? (ws.get(first.issue.id) ?? first.issue).project : first.project?.slug);
  if (color) (c.addClass("has-proj-color"), c.style.setProperty("--tl-proj", color));
  if (first.issue) {
    const issue = ws.get(first.issue.id) ?? first.issue;
    host.rows.push(issue);
    c.dataset.id = issue.id;
    statusIcon(head.createSpan({ cls: "tl-row-status" }), ws.status(issue.status));
    head.createSpan({ cls: "tl-row-id tl-mono", text: issue.id });
    head.createSpan({ cls: "tl-feed-title", text: issue.title });
    if (issue.project) {
      const pill = head.createSpan({ cls: "tl-proj-pill", text: ws.project(issue.project)?.name ?? issue.project });
      pill.onclick = (e) => (e.stopPropagation(), host.openProject(issue.project!));
    }
    head.onclick = () => host.selectIssue(issue.id);
  } else if (first.project) {
    const p = first.project;
    setIcon(head.createSpan({ cls: "tl-nav-icon" }), "folder");
    head.createSpan({ cls: "tl-feed-title", text: p.name });
    head.createSpan({ cls: "tl-muted", text: "project" });
    head.onclick = () => host.openProject(p.slug);
  }
  head.createDiv({ cls: "tl-spacer" });
  if (unseen) {
    head.createSpan({ cls: "tl-unreviewed-pill", text: reviewMode ? `${unseen} to review` : `${unseen} not reviewed` });
    const ok = head.createEl("button", { cls: "tl-ghost tl-review-btn", text: "Mark reviewed" });
    ok.onclick = (e) => (e.stopPropagation(), host.mutate(() => ws.markReviewed([first.key], plugin.me)));
  }

  const body = c.createDiv({ cls: "tl-feed-events" });
  for (const e of events) {
    const r = body.createDiv({ cls: "tl-feed-event" + (e.agent ? " is-agent" : " is-person") + (e.agent && !e.reviewed ? " is-unreviewed" : "") });
    const t = r.createSpan({ cls: "tl-feed-time tl-muted" + (reviewMode ? " is-dated" : ""), text: reviewMode ? `${dayTitle(ymd(new Date(e.at)), ws.now())} ${time(e.at)}` : time(e.at) });
    t.setAttr("aria-label", new Date(e.at).toLocaleString());
    avatar(r, e.actor, { size: 18 });
    const main = r.createDiv({ cls: "tl-feed-main" });
    const line = main.createDiv({ cls: "tl-feed-line" });
    line.createSpan({ cls: "tl-feed-actor", text: displayName(e.actor) });
    whoTag(line, e.actor);
    if (e.type === "comment") {
      line.createSpan({ cls: "tl-muted", text: e.text.startsWith("**Work summary**") ? "handed back a summary" : "commented" });
      const md = main.createDiv({ cls: "tl-feed-comment markdown-rendered" });
      const src = e.issue ? plugin.fullPath(e.issue.path) : "";
      MarkdownRenderer.render(plugin.app, e.text, md, src, comp);
    } else line.createSpan({ cls: "tl-feed-text", text: e.text });
    if (e.agent && !e.reviewed) r.createSpan({ cls: "tl-new-dot", attr: { "aria-label": "Not reviewed yet" } });
  }
}
