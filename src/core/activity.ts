import { parseSince } from "./dates";
import type { Workspace } from "./store";
import type { Issue, Project } from "./types";

/**
 * One feed across every issue and project: who did what, when. Agent work
 * stays "unreviewed" until the user marks it reviewed, so nothing an agent
 * did slips by unseen.
 */

export type Who = "all" | "agents" | "people";

export interface FeedEvent {
  at: string;
  actor: string;
  /** Done by an agent (`agent:<id>`). */
  agent: boolean;
  /** A comment (body in `text`), or a change to the issue or project. */
  type: "comment" | "change";
  text: string;
  /** Review key: an issue id, or `project:<slug>`. */
  key: string;
  issue?: Issue;
  project?: Project;
  /** People's actions are always reviewed; agent actions once the user has looked. */
  reviewed: boolean;
}

export interface FeedOptions {
  /** ISO time, or loose: `yesterday`, `7d`, `2026-12-01`. */
  since?: string;
  /** Project slug; includes sub-projects and their issues. */
  project?: string;
  who?: Who;
  /** Only agent work the user hasn't reviewed yet. */
  unreviewed?: boolean;
  /** One issue id or `project:<slug>`. */
  key?: string;
  limit?: number;
}

export const projectKey = (slug: string) => `project:${slug}`;
export const isAgentActor = (actor: string) => actor.startsWith("agent:");

/** Newest first. */
export function activityFeed(ws: Workspace, opts: FeedOptions = {}): FeedEvent[] {
  const since = opts.since ? (/^\d{4}-\d{2}-\d{2}T/.test(opts.since) ? opts.since : parseSince(opts.since, ws.now())) : undefined;
  const scope = opts.project ? ws.descendants(ws.resolveProject(opts.project)) : undefined;
  const out: FeedEvent[] = [];
  const add = (key: string, base: Pick<FeedEvent, "issue" | "project">, at: string, actor: string, type: FeedEvent["type"], text: string) => {
    if (since && at < since) return;
    const agent = isAgentActor(actor);
    if (opts.who === "agents" && !agent) return;
    if (opts.who === "people" && agent) return;
    const seen = ws.reviewedAt(key);
    const reviewed = !agent || (!!seen && at <= seen);
    if (opts.unreviewed && reviewed) return;
    out.push({ at, actor, agent, type, text, key, reviewed, ...base });
  };
  for (const issue of ws.all()) {
    if (opts.key && opts.key !== issue.id) continue;
    if (scope && !(issue.project && scope.has(issue.project))) continue;
    for (const a of issue.activity) add(issue.id, { issue }, a.at, a.actor, "change", a.text);
    for (const c of issue.comments) add(issue.id, { issue }, c.at, c.author, "comment", c.body);
  }
  for (const project of ws.allProjects()) {
    const key = projectKey(project.slug);
    if (opts.key && opts.key !== key) continue;
    if (scope && !scope.has(project.slug)) continue;
    for (const a of project.activity) add(key, { project }, a.at, a.actor, "change", a.text);
  }
  out.sort((a, b) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key));
  return opts.limit ? out.slice(0, opts.limit) : out;
}

export interface ReviewItem {
  key: string;
  issue?: Issue;
  project?: Project;
  /** Unreviewed agent events, newest first. */
  events: FeedEvent[];
}

/** Agent work waiting for the user, grouped by issue or project, most recent first. */
export function reviewQueue(ws: Workspace, opts: Pick<FeedOptions, "project"> = {}): ReviewItem[] {
  const items = new Map<string, ReviewItem>();
  for (const e of activityFeed(ws, { ...opts, unreviewed: true })) {
    let item = items.get(e.key);
    if (!item) items.set(e.key, (item = { key: e.key, issue: e.issue, project: e.project, events: [] }));
    item.events.push(e);
  }
  return [...items.values()];
}

/** How much agent work is waiting for review. */
export function reviewCount(ws: Workspace): { events: number; items: number } {
  const q = reviewQueue(ws);
  return { events: q.reduce((n, i) => n + i.events.length, 0), items: q.length };
}

/** "SL-12 Title" or "project Stripe v3": how to name a feed item. */
export function itemLabel(e: Pick<FeedEvent, "issue" | "project" | "key">): string {
  if (e.issue) return `${e.issue.id} ${e.issue.title}`;
  if (e.project) return `project ${e.project.name} (${e.project.slug})`;
  return e.key;
}
