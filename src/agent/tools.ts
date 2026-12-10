import { activityFeed, itemLabel, projectKey, reviewCount, reviewQueue, type FeedEvent, type Who } from "../core/activity";
import { buildIssueContext, buildProjectContext, projectIssues, type LinkResolver } from "../core/context";
import { dueLabel, resolveWeek, weekEnd, weekLabel, ymd } from "../core/dates";
import { parseLink } from "../core/links";
import { summaryOf } from "../core/markdown";
import { parseQuickAdd } from "../core/quickadd";
import { buildReport } from "../core/report";
import { SublinearError, type IssuePatch, type Workspace } from "../core/store";
import { OPEN_TYPES, type Issue, type Project } from "../core/types";

/**
 * One tool registry, two front-ends: the `sublinear` CLI and the MCP server
 * both dispatch into these handlers, so agents get identical behaviour
 * whichever interface they use. Eleven tools, each doing one obvious thing.
 */
export interface ToolCtx {
  ws: Workspace;
  actor: string;
  resolve?: LinkResolver;
}

export interface ToolResult {
  text: string;
  data: unknown;
}

type JsonSchema = Record<string, unknown>;

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  run(ctx: ToolCtx, args: Record<string, any>): Promise<ToolResult>;
}

const S = {
  id: { type: "string", description: "Issue id, e.g. SL-12 (a bare number also works)" },
  str: (description: string) => ({ type: "string", description }),
  strs: (description: string) => ({ type: "array", items: { type: "string" }, description }),
  num: (description: string) => ({ type: "number", description }),
  bool: (description: string) => ({ type: "boolean", description }),
  week: { type: "string", description: "Week: this, next, +2, or 2026-W50. '' takes it out of any week (back to the backlog)." },
  due: { type: "string", description: "Due date: YYYY-MM-DD or loose (today, tomorrow, fri, +3d, eow, 12/15). '' clears." },
  project: { type: "string", description: "Project slug or name" },
};

const obj = (properties: Record<string, unknown>, required: string[] = []): JsonSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

// ───────────────────────────── formatting ─────────────────────────────

const hhmm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const dayName = (iso: string) => new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

/** Group a newest-first feed by day, then by issue/project (most recently active first). */
export function groupFeed(events: FeedEvent[]): { day: string; items: { key: string; events: FeedEvent[] }[] }[] {
  const days: { day: string; items: { key: string; events: FeedEvent[] }[] }[] = [];
  for (const e of events) {
    const d = ymd(new Date(e.at));
    let day = days[days.length - 1];
    if (!day || day.day !== d) days.push((day = { day: d, items: [] }));
    let item = day.items.find((i) => i.key === e.key);
    if (!item) day.items.push((item = { key: e.key, events: [] }));
    item.events.push(e);
  }
  return days;
}

/** The feed as text: by day, then by issue/project. Unreviewed agent work is marked. */
export function feedText(events: FeedEvent[]): string {
  const out: string[] = [];
  for (const day of groupFeed(events)) {
    out.push("", dayName(day.items[0].events[0].at));
    for (const item of day.items) {
      const first = item.events[0];
      out.push(`  ${itemLabel(first)}${first.issue ? `  [${first.issue.status}]` : ""}${first.issue?.project ? `  +${first.issue.project}` : ""}`);
      for (const e of item.events) {
        const who = e.agent ? `🤖 ${e.actor}` : `👤 ${e.actor}`;
        const what = e.type === "comment" ? `commented: ${e.text.replace(/\s+/g, " ").slice(0, 200)}${e.text.length > 200 ? "…" : ""}` : e.text;
        out.push(`    ${hhmm(e.at)}  ${who}  ${what}${e.agent && !e.reviewed ? "   ← not reviewed" : ""}`);
      }
    }
  }
  return out.join("\n");
}

const eventJson = (e: FeedEvent) => ({
  at: e.at,
  actor: e.actor,
  agent: e.agent,
  type: e.type,
  text: e.text,
  issue: e.issue ? e.issue.id : null,
  project: e.project ? e.project.slug : e.issue?.project ?? null,
  reviewed: e.reviewed,
});

export function issueLine(ws: Workspace, i: Issue): string {
  const flags: string[] = [];
  if (ws.isLeaseActive(i)) flags.push(`⚡${i.claimedBy}`);
  else if (i.agent) flags.push(`@${i.agent}`);
  if (i.due && !ws.isClosed(i)) flags.push(`📅${dueLabel(i.due, ws.now())}`);
  if (i.week && !ws.isClosed(i) && i.week !== ws.currentWeek()) flags.push(`week ${i.week}`);
  const p = ws.progress(i);
  if (p.total) flags.push(`${p.done}/${p.total}`);
  if (i.project) flags.push(`+${i.project}`);
  if (i.labels.length) flags.push(i.labels.map((l) => `#${l}`).join(" "));
  return `${i.id.padEnd(7)} ${i.important ? "★" : " "} ${`[${i.status}]`.padEnd(13)} ${i.title}${flags.length ? "  " + flags.join("  ") : ""}`;
}

/** Compact JSON shape for agents (full adds description, comments and activity). */
export function issueJson(ws: Workspace, i: Issue, full = false) {
  const base = {
    id: i.id,
    title: i.title,
    status: i.status,
    important: i.important,
    project: i.project ?? null,
    week: i.week ?? null,
    backlog: ws.isBacklog(i),
    due: i.due ?? null,
    labels: i.labels,
    agent: i.agent ?? null,
    workingNow: ws.isLeaseActive(i) ? i.claimedBy : null,
    links: i.links,
    progress: ws.progress(i),
    updated: i.updated,
  };
  if (!full) return base;
  return {
    ...base,
    description: i.description,
    comments: i.comments,
    activity: i.activity,
    created: i.created,
    createdBy: i.createdBy ?? null,
    completedAt: i.completedAt ?? null,
    path: i.path,
  };
}

/** Projects as an indented tree with open/done counts. */
export function projectTree(ws: Workspace, opts: { all?: boolean } = {}): { text: string; data: unknown[] } {
  const lines: string[] = [];
  const data: unknown[] = [];
  const walk = (parent: string | undefined, depth: number) => {
    for (const p of ws.children(parent)) {
      if (!opts.all && p.status === "done") continue;
      const c = ws.counts(p.slug);
      const meta = [p.status !== "active" ? p.status : "", p.target ? `target ${p.target}` : ""].filter(Boolean).join(", ");
      lines.push(`${"  ".repeat(depth)}${p.slug.padEnd(Math.max(4, 20 - depth * 2))} ${p.name}${meta ? `  [${meta}]` : ""}  open ${c.open} · done ${c.done}`);
      data.push({ slug: p.slug, name: p.name, status: p.status, parent: p.parent ?? null, target: p.target ?? null, summary: summaryOf(p.notes), links: p.links, ...c });
      walk(p.slug, depth + 1);
    }
  };
  walk(undefined, 0);
  return { text: lines.join("\n") || "No projects yet.", data };
}

const ok = (ws: Workspace, i: Issue, verb: string): ToolResult => ({ text: `${verb} ${issueLine(ws, i)}`, data: issueJson(ws, i) });

const lines = (ws: Workspace, title: string, items: Issue[]) => [
  "",
  `${title} (${items.length}):`,
  ...(items.length ? items.map((i) => "  " + issueLine(ws, i)) : ["  none"]),
];

/** The week view: planned, carried over, due but unplanned, done. */
export function weekPlan(ws: Workspace, input = "this") {
  const week = resolveWeek(input, ws.now());
  const all = ws.all();
  const open = (i: Issue) => !ws.isClosed(i);
  const planned = ws.sort(all.filter((i) => i.week === week && open(i)));
  const carried = week === ws.currentWeek() ? ws.sort(all.filter((i) => i.week && i.week < week && open(i))) : [];
  const end = ymd(weekEnd(week));
  const dueUnplanned = ws.sort(all.filter((i) => open(i) && i.due && i.due <= end && i.week !== week && !carried.includes(i)));
  const done = all.filter((i) => i.week === week && ws.statusType(i.status) === "done");
  return { week, planned, carried, dueUnplanned, done };
}

// ───────────────────────────── tools ─────────────────────────────

export const TOOLS: ToolDef[] = [
  {
    name: "sublinear_status",
    description:
      "Start here. The user's week (planned, carried over, due but not planned, done), what's overdue, what's waiting for them to review, comments waiting for you, which agents are working right now, and the list of projects with their slugs. Pass week to look at another week.",
    inputSchema: obj({ week: S.str("this (default), next, last, +2, or 2026-W50") }),
    async run({ ws, actor }, a) {
      const w = weekPlan(ws, a.week || "this");
      const today = ymd(ws.now());
      const overdue = ws.sort(ws.all().filter((i) => !ws.isClosed(i) && i.due && i.due < today && !w.planned.includes(i)));
      const review = ws.query({ statusType: ["review"] });
      const inbox = ws.inbox(actor);
      const live = ws.all().filter((i) => ws.isLeaseActive(i));
      const tree = projectTree(ws);
      const backlog = ws.query({ backlog: true }).length;
      const toReview = reviewCount(ws);
      const text = [
        `Sublinear · you are ${actor} · week ${w.week} (${weekLabel(w.week)})${w.week === ws.currentWeek() ? "" : " — not the current week"}`,
        ...lines(ws, "Planned", w.planned),
        ...(w.carried.length ? lines(ws, "Carried over from earlier weeks", w.carried) : []),
        ...(w.dueUnplanned.length ? lines(ws, "Due by end of week, not planned", w.dueUnplanned) : []),
        ...(overdue.length ? lines(ws, "Overdue", overdue) : []),
        `\nDone this week: ${w.done.length} · Backlog: ${backlog}`,
        ...(review.length ? lines(ws, "Waiting for the user's review", review) : []),
        ...(inbox.length ? lines(ws, "Comments waiting for you", inbox) : []),
        ...(live.length ? lines(ws, "Agents working now", live) : []),
        ...(toReview.events
          ? [`\nAgent work the user hasn't reviewed yet: ${toReview.events} update${toReview.events === 1 ? "" : "s"} on ${toReview.items} item${toReview.items === 1 ? "" : "s"} (sublinear activity --unreviewed)`]
          : []),
        "",
        "Projects:",
        tree.text.replace(/^/gm, "  "),
      ].join("\n");
      const j = (xs: Issue[]) => xs.map((i) => issueJson(ws, i));
      return {
        text,
        data: {
          actor,
          week: w.week,
          planned: j(w.planned),
          carriedOver: j(w.carried),
          dueUnplanned: j(w.dueUnplanned),
          overdue: j(overdue),
          doneThisWeek: j(w.done),
          backlog,
          review: j(review),
          inbox: j(inbox),
          workingNow: j(live),
          unreviewedAgentWork: toReview,
          projects: tree.data,
        },
      };
    },
  },
  {
    name: "sublinear_list",
    description:
      "Find issues. Open issues by default, sorted by status, importance and due date. Filter by project (includes sub-projects), week, backlog (no week yet), due date, status, label, delegated agent, importance, or text.",
    inputSchema: obj({
      project: S.project,
      week: S.str("this, next, last, or 2026-W50"),
      backlog: S.bool("Only issues not planned into any week"),
      due_before: S.str("Only issues due on/before this date (loose dates ok)"),
      status: S.strs("todo, in progress, in review, done, canceled"),
      label: S.strs("Must have all of these labels"),
      agent: S.str("Delegated to this agent (e.g. claude), or 'none'"),
      important: S.bool("Only important issues"),
      text: S.str("Search id, title and description"),
      all: S.bool("Include Done and Canceled"),
      limit: S.num("Max results (default 50)"),
    }),
    async run({ ws }, a) {
      const res = ws.query({
        status: a.status?.length ? a.status : undefined,
        statusType: a.status?.length || a.all ? undefined : [...OPEN_TYPES],
        project: a.project,
        week: a.week || undefined,
        backlog: a.backlog || undefined,
        dueBefore: a.due_before || undefined,
        label: a.label?.length ? a.label : undefined,
        agent: a.agent || undefined,
        important: a.important || undefined,
        text: a.text || undefined,
      });
      const lim = res.slice(0, a.limit ?? 50);
      return {
        text: lim.length ? lim.map((i) => issueLine(ws, i)).join("\n") + (res.length > lim.length ? `\n… ${res.length - lim.length} more` : "") : "No issues match.",
        data: lim.map((i) => issueJson(ws, i)),
      };
    },
  },
  {
    name: "sublinear_get",
    description:
      "Read one issue or one project in full, as markdown. For an issue (id): description, checklist, its project's notes and links, linked [[notes]] from the vault, comments, activity, and how to report back. Read it before working on an issue. For a project: its notes, links (Google Docs, Sheets, tickets), sub-projects and open issues; full: true adds every issue (closed too) with descriptions and recent comments.",
    inputSchema: obj({
      id: S.id,
      project: S.project,
      full: S.bool("Project only: include every issue with description, checklist and recent comments"),
      limit: S.num("Project full mode: max issues (default 50, open first)"),
    }),
    async run({ ws, resolve }, a) {
      if (!!a.id === !!a.project) throw new SublinearError("Pass an issue id or a project, not both");
      if (a.id) {
        const i = ws.require(a.id);
        const md = await buildIssueContext(ws, i.id, { resolve });
        return { text: md, data: { ...issueJson(ws, i, true), markdown: md } };
      }
      const slug = ws.resolveProject(a.project);
      const md = await buildProjectContext(ws, slug, { resolve, full: a.full, limit: a.limit });
      const issues = projectIssues(ws, slug, { full: a.full, limit: a.limit }).issues.map((i) => issueJson(ws, i, !!a.full));
      return { text: md, data: { ...projectJson(ws, ws.project(slug)!), issues, markdown: md } };
    },
  },
  {
    name: "sublinear_create",
    description:
      "Capture an issue. File it under the right project (see sublinear_status for slugs), with a due date or week when one is mentioned. Description is markdown: '- [ ] …' lines become a checklist, [[Note]] links give agents context. Quick-add tokens in the title also work: +project due:fri week:this #label ! (important) @claude (delegate).",
    inputSchema: obj(
      {
        title: S.str("Short imperative title, optionally with quick-add tokens"),
        description: S.str("Markdown body"),
        project: S.project,
        week: S.week,
        due: S.due,
        important: S.bool("Mark as important"),
        labels: S.strs("Labels"),
        links: S.strs("URLs: ticket, PR, doc, thread"),
        agent: S.str("Delegate to an agent, e.g. claude"),
        status: S.str("Defaults to Todo"),
      },
      ["title"],
    ),
    async run({ ws, actor }, a) {
      const q = parseQuickAdd(a.title);
      const i = await ws.create(
        {
          title: q.title,
          description: a.description,
          project: a.project ?? q.project,
          week: a.week ?? q.week,
          due: a.due ?? q.due,
          important: a.important ?? q.important,
          labels: [...(q.labels ?? []), ...(a.labels ?? [])],
          links: a.links,
          agent: a.agent ?? q.agent,
          status: a.status,
        },
        actor,
      );
      return ok(ws, i, "Created");
    },
  },
  {
    name: "sublinear_update",
    description:
      "Change one or more issues in one call. Only fields you pass change; '' clears. Plan with week/due (e.g. push several to next week), move with project, finish or reopen with status, tick checklist items with check, add notes to the description with append. To ask or answer something, use sublinear_comment instead.",
    inputSchema: obj(
      {
        ids: S.strs("Issue ids"),
        title: S.str("New title (single issue)"),
        status: S.str("todo, in progress, in review, done, canceled"),
        important: S.bool("Mark or unmark important"),
        project: S.str("Project slug ('' to clear)"),
        week: S.week,
        due: S.due,
        labels: S.strs("Replace all labels"),
        add_labels: S.strs("Labels to add"),
        remove_labels: S.strs("Labels to remove"),
        add_links: S.strs("URLs to attach"),
        remove_links: S.strs("URLs to remove"),
        agent: S.str("Delegate to an agent, or '' to take it back"),
        description: S.str("Replace the description"),
        append: S.str("Append markdown to the description"),
        check: S.str("Tick a checklist item: 1-based index or text to match"),
        uncheck: S.str("Untick a checklist item"),
      },
      ["ids"],
    ),
    async run({ ws, actor }, a) {
      const ids: string[] = Array.isArray(a.ids) ? a.ids : [a.ids];
      if (!ids.length) throw new SublinearError("Pass at least one issue id");
      if (a.title !== undefined && ids.length > 1) throw new SublinearError("Rename one issue at a time");
      const out: Issue[] = [];
      for (const id of ids) {
        const cur = ws.require(id);
        const patch: IssuePatch = {};
        for (const k of ["title", "status", "project", "week", "due", "agent", "description"] as const)
          if (a[k] !== undefined) (patch as Record<string, unknown>)[k] = a[k] === "" ? undefined : a[k];
        if (a.important !== undefined) patch.important = !!a.important;
        if (a.labels || a.add_labels || a.remove_labels) {
          const remove = new Set(a.remove_labels ?? []);
          patch.labels = [...new Set([...(a.labels ?? cur.labels), ...(a.add_labels ?? [])])].filter((l) => !remove.has(l));
        }
        if (a.add_links || a.remove_links) {
          const remove = new Set((a.remove_links ?? []).map((l: string) => parseLink(l).url));
          patch.links = [...new Set([...cur.links, ...(a.add_links ?? [])])].filter((l) => !remove.has(parseLink(l).url));
        }
        if (a.append) patch.description = `${patch.description ?? cur.description}\n\n${a.append}`.trim();
        let i = await ws.update(id, patch, actor);
        if (a.check) i = await ws.check(id, a.check, actor, true);
        if (a.uncheck) i = await ws.check(id, a.uncheck, actor, false);
        out.push(i);
      }
      return { text: out.map((i) => `Updated ${issueLine(ws, i)}`).join("\n"), data: out.length === 1 ? issueJson(ws, out[0]) : out.map((i) => issueJson(ws, i)) };
    },
  },
  {
    name: "sublinear_comment",
    description:
      "Comment on an issue: progress notes, a question for the user (then stop and wait), an answer to feedback, or a decision. Markdown supported. The user sees it live in Obsidian.",
    inputSchema: obj({ id: S.id, body: S.str("Markdown comment") }, ["id", "body"]),
    async run({ ws, actor }, a) {
      return ok(ws, await ws.comment(a.id, a.body, actor), "Commented on");
    },
  },
  {
    name: "sublinear_start",
    description:
      "Start working on an issue yourself: moves it to In Progress and marks it as yours so other agents leave it alone (your claim lasts 30 minutes and renews every time you change the issue). Without an id, picks the next issue the user delegated to you. Then read it with sublinear_get.",
    inputSchema: obj({ id: S.id, project: S.str("Without id: only pick from this project"), force: S.bool("Take over even if another agent is on it") }),
    async run({ ws, actor }, a) {
      let id = a.id as string | undefined;
      if (!id) {
        const next = ws.next(actor, { project: a.project });
        if (!next) return { text: `Nothing delegated to ${actor} right now.`, data: null };
        id = next.id;
      }
      const i = await ws.start(id, actor, { force: a.force });
      return { text: `Started ${issueLine(ws, i)}\nRead it: sublinear show ${i.id}`, data: issueJson(ws, i) };
    },
  },
  {
    name: "sublinear_done",
    description:
      "Hand finished work back: posts your summary as a comment, attaches links, and moves the issue to In Review for the user. Pass complete: true only when the user told you to close it (or the user is closing their own task).",
    inputSchema: obj(
      {
        id: S.id,
        summary: S.str("What you did, where the output is ([[note]] or URL), anything to check. Required unless complete"),
        links: S.strs("URLs to attach (doc, PR, ticket)"),
        complete: S.bool("Move straight to Done instead of In Review"),
      },
      ["id"],
    ),
    async run({ ws, actor }, a) {
      const i = await ws.finish(a.id, actor, { summary: a.summary, links: a.links, complete: a.complete });
      return ok(ws, i, ws.statusType(i.status) === "done" ? "Completed" : "Sent for review");
    },
  },
  {
    name: "sublinear_report",
    description:
      "Write a status update from the tracker: 'standup' (done / doing / next / at risk, since yesterday by default) or 'weekly' (grouped by project, last 7 days by default). Returns markdown to polish and paste into Slack or save as a note.",
    inputSchema: obj({
      style: { type: "string", enum: ["standup", "weekly"], description: "Default weekly" },
      since: S.str("yesterday, 7d, 2w, monday, last-week, or 2026-12-01"),
      project: S.str("Limit to a project and its sub-projects"),
    }),
    async run({ ws }, a) {
      const style = a.style === "standup" ? "standup" : "weekly";
      const { markdown, data } = buildReport(ws, { style, since: a.since ?? (style === "standup" ? "yesterday" : "7d"), project: a.project });
      const ids = (xs: Issue[]) => xs.map((i) => i.id);
      return {
        text: markdown,
        data: { markdown, completed: ids(data.completed), inProgress: ids(data.inProgress), next: ids(data.next), overdue: ids(data.overdue) },
      };
    },
  },
  {
    name: "sublinear_activity",
    description:
      "Everything that happened across issues and projects: who did what and when, people (👤) and agents (🤖) side by side, newest first. Agent work stays marked 'not reviewed' until the user reviews it, so the user keeps control and knows what agents did. Use it for 'what did the agents do today?', 'catch me up', or to walk the user through agent work they haven't reviewed. Only the user can mark work reviewed (reviewed), never an agent.",
    inputSchema: obj({
      since: S.str("Default 7d, or everything when unreviewed is set: yesterday, 24h, 7d, monday, 2026-12-01"),
      project: S.str("Only this project, its sub-projects and their issues"),
      id: S.str("Only this issue id (or project:<slug>)"),
      who: { type: "string", enum: ["all", "agents", "people"], description: "Default all" },
      unreviewed: S.bool("Only agent work the user hasn't reviewed yet"),
      limit: S.num("Max events (default 100)"),
      reviewed: S.strs("User only: mark agent work so far as reviewed on these issue ids / project slugs, or ['all']"),
    }),
    async run({ ws, actor }, a) {
      if (a.reviewed?.length) {
        const all = a.reviewed.some((r: string) => r.toLowerCase() === "all");
        const keys: string[] = all
          ? reviewQueue(ws, { project: a.project }).map((i) => i.key)
          : a.reviewed.map((r: string) => {
              const v = r.trim().replace(/^project:/, "");
              if (ws.looksLikeId(v)) return ws.require(v).id;
              return projectKey(ws.resolveProject(v));
            });
        if (!keys.length) return { text: "Nothing to review.", data: { reviewed: [] } };
        await ws.markReviewed(keys, actor);
        const left = reviewCount(ws);
        return {
          text: `Marked reviewed: ${keys.join(", ")}.${left.events ? ` Still to review: ${left.events} update(s) on ${left.items} item(s).` : " All agent work is reviewed."}`,
          data: { reviewed: keys, remaining: left },
        };
      }
      const id = a.id ? (a.id.startsWith("project:") ? projectKey(ws.resolveProject(a.id.slice(8))) : ws.require(a.id).id) : undefined;
      const events = activityFeed(ws, {
        since: a.since ?? (a.unreviewed || id ? undefined : "7d"),
        project: a.project,
        who: (a.who as Who) ?? "all",
        unreviewed: !!a.unreviewed,
        key: id,
      });
      const limit = a.limit ?? 100;
      const shown = events.slice(0, limit);
      const left = reviewCount(ws);
      const head = a.unreviewed
        ? left.events
          ? `Agent work not yet reviewed by the user: ${left.events} update(s) on ${left.items} item(s).`
          : "All agent work has been reviewed."
        : `Activity${a.since ?? (id ? "" : " · last 7 days")} · ${events.length} event(s) · ${events.filter((e) => e.agent).length} by agents · ${left.events} agent update(s) not yet reviewed overall.`;
      const more = events.length > shown.length ? `\n\n…${events.length - shown.length} older event(s) not shown (raise limit).` : "";
      const hint = left.events && !a.unreviewed ? "\n\nThe user reviews agent work in Obsidian (Activity) or with `sublinear activity --unreviewed`." : "";
      return {
        text: (shown.length ? head + "\n" + feedText(shown) : a.unreviewed ? head : head + "\n\nNothing here.") + more + hint,
        data: { events: shown.map(eventJson), total: events.length, unreviewed: left },
      };
    },
  },
  {
    name: "sublinear_project",
    description:
      "Create a project, or change one. A project is anything the user works on: an ongoing area (On-call, Hiring) or a finite effort with a target date (Stripe v3 migration), optionally inside a parent project. Each project has free-form notes and links where the user keeps related context: save a decision or meeting takeaway with note, attach a Google Doc/Sheet/ticket with link (+ title). If project doesn't match an existing one, it's created with that name.",
    inputSchema: obj(
      {
        project: S.str("Existing slug or name, or the name of a new project"),
        name: S.str("Rename"),
        parent: S.str("Parent project slug ('' for top level)"),
        target: S.str("Target date (loose dates ok, '' clears)"),
        status: S.str("active, paused or done"),
        note: S.str("Markdown to append to the notes, stamped with today's date and your name"),
        notes: S.str("Replace all the notes"),
        link: S.str("URL to attach"),
        title: S.str("Title for the link, e.g. 'Cutover plan'"),
        remove_link: S.str("URL of a link to remove"),
        slug: S.str("Slug for a new project (derived from the name if omitted)"),
      },
      ["project"],
    ),
    async run({ ws, actor }, a) {
      const { project: p, created } = await ws.upsertProject(
        a.project,
        { name: a.name, slug: a.slug, parent: a.parent, target: a.target, status: a.status, note: a.note, notes: a.notes, link: a.link, title: a.title, removeLink: a.remove_link },
        actor,
      );
      return { text: `${created ? "Created" : "Saved"} project ${p.slug} → ${p.path}`, data: projectJson(ws, p) };
    },
  },
];

function projectJson(ws: Workspace, p: Project) {
  return {
    slug: p.slug,
    name: p.name,
    status: p.status,
    parent: p.parent ?? null,
    target: p.target ?? null,
    links: p.links,
    notes: p.notes,
    subProjects: ws.children(p.slug).map((c) => c.slug),
    ...ws.counts(p.slug),
    path: p.path,
  };
}

export const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));

export async function runTool(ctx: ToolCtx, name: string, args: Record<string, any>): Promise<ToolResult> {
  const tool = TOOL_MAP.get(name);
  if (!tool) throw new SublinearError(`Unknown tool ${name}`, "not_found");
  try {
    return await tool.run(ctx, args ?? {});
  } catch (e) {
    // Date/week parsing errors from core helpers surface as plain Errors.
    if (e instanceof SublinearError) throw e;
    throw new SublinearError((e as Error).message);
  }
}

