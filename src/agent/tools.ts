import { buildContext, buildProjectContext, buildWorkstreamContext, scopeIssues, type LinkResolver } from "../core/context";
import { cycleEnd, cycleLabel, dueLabel, parseDue, resolveCycle, ymd } from "../core/dates";
import { checklistProgress } from "../core/markdown";
import { parseQuickAdd, resolveAssignee } from "../core/quickadd";
import { buildReport } from "../core/report";
import { slugify, SublinearError, type IssuePatch, type Workspace } from "../core/store";
import { PRIORITY_LABELS, type Issue, type Priority } from "../core/types";

/**
 * One tool registry, two front-ends: the `sublinear` CLI and the
 * `sublinear-mcp` MCP server both dispatch into these handlers, so agents get
 * identical behaviour whichever interface they prefer.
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
  priority: {
    type: "integer",
    minimum: 0,
    maximum: 4,
    description: "0 none, 1 urgent, 2 high, 3 medium, 4 low",
  },
  due: { type: "string", description: "Due date: YYYY-MM-DD or loose (today, tomorrow, fri, +3d, eow, 12/15). '' clears." },
  cycle: { type: "string", description: "Week to plan it into: this, next, +2, or 2026-W50. '' clears." },
};

const obj = (properties: Record<string, unknown>, required: string[] = []): JsonSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

// ───────────────────────────── formatting ─────────────────────────────

const PRI_GLYPH: Record<Priority, string> = { 0: "  ", 1: "!!", 2: "▲▲", 3: "▲ ", 4: "▽ " };

export function issueLine(ws: Workspace, i: Issue): string {
  const now = ws.now();
  const flags: string[] = [];
  if (ws.isLeaseActive(i)) flags.push(`⚡${i.claimedBy}`);
  else if (i.assignee) flags.push(`@${i.assignee}`);
  if (ws.isBlocked(i)) flags.push("⛔blocked");
  if (i.due && !ws.isClosed(i)) flags.push(`📅${dueLabel(i.due, now)}`);
  const p = ws.progress(i);
  if (p.total) flags.push(`${p.done}/${p.total}`);
  const scope = i.project ?? ws.workstreamOf(i);
  if (scope) flags.push(`+${scope}`);
  if (i.labels.length) flags.push(i.labels.map((l) => `#${l}`).join(" "));
  return `${i.id.padEnd(7)} ${PRI_GLYPH[i.priority]} ${`[${i.status}]`.padEnd(14)} ${i.title}${flags.length ? "  " + flags.join("  ") : ""}`;
}

/** Compact JSON shape for agents (no huge activity logs unless asked). */
export function issueJson(ws: Workspace, i: Issue, full = false) {
  const base = {
    id: i.id,
    title: i.title,
    status: i.status,
    statusType: ws.statusType(i.status),
    priority: i.priority,
    priorityLabel: PRIORITY_LABELS[i.priority],
    assignee: i.assignee ?? null,
    labels: i.labels,
    workstream: ws.workstreamOf(i) ?? null,
    project: i.project ?? null,
    cycle: i.cycle ?? null,
    due: i.due ?? null,
    parent: i.parent ?? null,
    blockedBy: i.blockedBy,
    blocked: ws.isBlocked(i),
    claimedBy: ws.isLeaseActive(i) ? i.claimedBy : null,
    leaseUntil: ws.isLeaseActive(i) ? i.leaseUntil : null,
    links: i.links,
    estimate: i.estimate ?? null,
    progress: ws.progress(i),
    updated: i.updated,
  };
  if (!full) return base;
  return {
    ...base,
    description: i.description,
    checklist: checklistProgress(i.description),
    children: ws.children(i).map((c) => ({ id: c.id, title: c.title, status: c.status })),
    comments: i.comments,
    activity: i.activity,
    created: i.created,
    createdBy: i.createdBy ?? null,
    completedAt: i.completedAt ?? null,
    path: i.path,
  };
}

function showText(ws: Workspace, i: Issue): string {
  const lines = [issueLine(ws, i), ""];
  if (i.description) lines.push(i.description, "");
  const kids = ws.children(i);
  if (kids.length) lines.push("Sub-issues:", ...kids.map((k) => "  " + issueLine(ws, k)), "");
  if (i.comments.length) {
    lines.push(`Comments (${i.comments.length}):`);
    for (const c of i.comments.slice(-5)) lines.push(`  ${c.author} · ${c.at}`, ...c.body.split("\n").map((l) => "    " + l));
    lines.push("");
  }
  if (i.cycle) lines.push(`cycle: ${i.cycle} (${cycleLabel(i.cycle)})`);
  for (const l of i.links) lines.push(`link: ${l}`);
  lines.push(`file: ${i.path}`);
  return lines.join("\n");
}

const ok = (ws: Workspace, i: Issue, verb: string): ToolResult => ({
  text: `${verb} ${issueLine(ws, i)}`,
  data: issueJson(ws, i),
});

const OPEN = ["backlog", "unstarted", "started", "review"] as const;

/** Patch fields shared by create/update/plan: '' clears, loose dates are parsed. */
function planFields(ws: Workspace, a: Record<string, any>): Pick<IssuePatch, "cycle" | "due"> {
  const out: Pick<IssuePatch, "cycle" | "due"> = {};
  if (a.cycle !== undefined) out.cycle = a.cycle === "" ? undefined : resolveCycle(a.cycle, ws.now());
  if (a.due !== undefined) out.due = a.due === "" ? undefined : parseDue(a.due, ws.now());
  return out;
}

const FULL = S.bool("Include every issue (closed too) with description, checklist, dependencies and recent comments");
const LIMIT = S.num("Full mode: max issues to include (default 50). Open issues come first.");

/** Issues covered by a project/workstream briefing, as JSON (full detail in full mode). */
function scopeJson(ws: Workspace, filter: { project?: string; workstream?: string }, a: Record<string, any>) {
  return scopeIssues(ws, filter, { full: a.full, limit: a.limit }).issues.map((i) => issueJson(ws, i, !!a.full));
}

// ───────────────────────────── tools ─────────────────────────────

export const TOOLS: ToolDef[] = [
  {
    name: "sublinear_status",
    description:
      "Overview of the user's work: counts per status, this week's plan, what's due or overdue, live agent claims, and unanswered comments. Call this first to orient yourself.",
    inputSchema: obj({}),
    async run({ ws, actor }) {
      const stats = ws.stats();
      const now = ws.now();
      const cur = ws.currentCycle();
      const week = ws.query({ cycle: cur, statusType: [...OPEN] });
      const soon = parseDue("+3d", now);
      const due = ws.query({ statusType: [...OPEN], dueBefore: soon }).sort((a, b) => a.due!.localeCompare(b.due!));
      const live = ws.all().filter((i) => ws.isLeaseActive(i));
      const inbox = ws.inbox(actor);
      const section = (title: string, items: Issue[]) => [
        "",
        `${title} (${items.length}):`,
        ...(items.length ? items.map((i) => "  " + issueLine(ws, i)) : ["  none"]),
      ];
      const text = [
        `Sublinear ${ws.config.key} · you are ${actor} · week ${cur} (${cycleLabel(cur)})`,
        `Backlog ${stats.backlog} · Todo ${stats.unstarted} · In progress ${stats.started} · In review ${stats.review} · Done ${stats.completed}`,
        ...section("This week", week),
        ...section("Due within 3 days / overdue", due),
        ...section("Live agent claims", live),
        ...(inbox.length ? section("Inbox — comments awaiting you", inbox) : []),
      ].join("\n");
      return {
        text,
        data: {
          actor,
          cycle: cur,
          stats,
          thisWeek: week.map((i) => issueJson(ws, i)),
          dueSoon: due.map((i) => issueJson(ws, i)),
          liveClaims: live.map((i) => issueJson(ws, i)),
          inbox: inbox.map((i) => issueJson(ws, i)),
        },
      };
    },
  },
  {
    name: "sublinear_list",
    description:
      "List issues, sorted by status then priority. Defaults to open issues. Filter by status, assignee ('me' = you, 'none' = unassigned), label, workstream, project, cycle (this/next/2026-W50), due date, or text.",
    inputSchema: obj({
      status: S.strs("Status names or types, e.g. ['todo','in progress']"),
      assignee: S.str("Assignee handle, 'me', or 'none'"),
      label: S.strs("Must have all of these labels"),
      workstream: S.str("Workstream slug"),
      project: S.str("Project slug"),
      cycle: S.str("this, next, last, or 2026-W50"),
      due_before: S.str("Only issues due on/before this date (loose dates ok)"),
      parent: S.str("Only sub-issues of this issue"),
      text: S.str("Full-text search over id, title, description"),
      all: S.bool("Include Done and Canceled"),
      limit: S.num("Max results (default 50)"),
    }),
    async run({ ws, actor }, a) {
      const res = ws.query({
        status: a.status?.length ? a.status : undefined,
        statusType: a.status?.length || a.all ? undefined : [...OPEN],
        assignee: a.assignee ? [a.assignee === "me" ? actor : resolveAssignee(a.assignee, ws.config)] : undefined,
        label: a.label?.length ? a.label : undefined,
        workstream: a.workstream ? ws.resolveWorkstream(a.workstream) : undefined,
        project: a.project ? ws.resolveProject(a.project) : undefined,
        cycle: a.cycle,
        dueBefore: a.due_before ? parseDue(a.due_before, ws.now()) : undefined,
        parent: a.parent,
        text: a.text,
      });
      const lim = res.slice(0, a.limit ?? 50);
      return {
        text: lim.length
          ? lim.map((i) => issueLine(ws, i)).join("\n") + (res.length > lim.length ? `\n… ${res.length - lim.length} more` : "")
          : "No issues match.",
        data: lim.map((i) => issueJson(ws, i)),
      };
    },
  },
  {
    name: "sublinear_show",
    description: "Show one issue: fields, description, sub-issues, recent comments, links.",
    inputSchema: obj({ id: S.id }, ["id"]),
    async run({ ws }, a) {
      const i = ws.require(a.id);
      return { text: showText(ws, i), data: issueJson(ws, i, true) };
    },
  },
  {
    name: "sublinear_context",
    description:
      "Full briefing for an issue, as markdown: description, acceptance criteria, workstream/project background, parent, sub-issues, dependencies, the contents of linked [[notes]] from the vault, all comments, recent activity, and the working agreement. Read this before working on an issue.",
    inputSchema: obj({ id: S.id }, ["id"]),
    async run({ ws, resolve }, a) {
      const md = await buildContext(ws, a.id, { resolve });
      return { text: md, data: { id: ws.normaliseId(a.id), markdown: md } };
    },
  },
  {
    name: "sublinear_week",
    description:
      "The weekly plan: issues planned for a cycle (default this week), what carried over from earlier weeks unfinished, what's due this week without being planned, and what got done. Use it to plan or review a week.",
    inputSchema: obj({ cycle: S.cycle }),
    async run({ ws }, a) {
      const now = ws.now();
      const cycle = resolveCycle(a.cycle || "this", now);
      const all = ws.all();
      const planned = ws.sort(all.filter((i) => i.cycle === cycle && !ws.isClosed(i)));
      const carried = ws.sort(all.filter((i) => i.cycle && i.cycle < cycle && !ws.isClosed(i)));
      const weekEnd = ymd(cycleEnd(cycle));
      const dueUnplanned = ws.sort(all.filter((i) => !ws.isClosed(i) && i.due && i.due <= weekEnd && i.cycle !== cycle && !carried.includes(i)));
      const done = ws.sort(all.filter((i) => i.cycle === cycle && ws.statusType(i.status) === "completed"));
      const block = (title: string, items: Issue[]) => ["", `${title} (${items.length}):`, ...(items.length ? items.map((i) => "  " + issueLine(ws, i)) : ["  none"])];
      return {
        text: [
          `Week ${cycle} · ${cycleLabel(cycle)}${cycle === ws.currentCycle() ? " (this week)" : ""}`,
          ...block("Planned", planned),
          ...block("Carried over from earlier weeks", carried),
          ...block("Due by end of week but not planned", dueUnplanned),
          ...block("Done", done),
        ].join("\n"),
        data: {
          cycle,
          planned: planned.map((i) => issueJson(ws, i)),
          carriedOver: carried.map((i) => issueJson(ws, i)),
          dueUnplanned: dueUnplanned.map((i) => issueJson(ws, i)),
          done: done.map((i) => issueJson(ws, i)),
        },
      };
    },
  },
  {
    name: "sublinear_plan",
    description:
      "Plan issues: put them into a week (cycle) and/or set due dates, in one call. Use when the user asks to plan their week, push something to next week, or set deadlines.",
    inputSchema: obj(
      {
        ids: S.strs("Issue ids"),
        cycle: S.cycle,
        due: S.due,
      },
      ["ids"],
    ),
    async run({ ws, actor }, a) {
      if (a.cycle === undefined && a.due === undefined) throw new SublinearError("Pass cycle and/or due");
      const patch = planFields(ws, a);
      const out: Issue[] = [];
      for (const id of a.ids as string[]) out.push(await ws.update(id, { ...patch }, actor));
      return { text: out.map((i) => `Planned ${issueLine(ws, i)}`).join("\n"), data: out.map((i) => issueJson(ws, i)) };
    },
  },
  {
    name: "sublinear_report",
    description:
      "Write a status update from the tracker: style 'standup' (done / doing / next / blocked, default since yesterday) or 'weekly' (grouped by workstream and project, default since 7 days ago). Returns markdown ready to paste into Slack or save as a note.",
    inputSchema: obj({
      style: { type: "string", enum: ["standup", "weekly"], description: "Default weekly" },
      since: S.str("yesterday, 7d, 2w, monday, last-week, or 2026-12-01"),
      workstream: S.str("Limit to one workstream"),
    }),
    async run({ ws }, a) {
      const style = a.style === "standup" ? "standup" : "weekly";
      const { markdown, data } = buildReport(ws, {
        style,
        since: a.since ?? (style === "standup" ? "yesterday" : "7d"),
        workstream: a.workstream ? ws.resolveWorkstream(a.workstream) : undefined,
      });
      return {
        text: markdown,
        data: {
          markdown,
          completed: data.completed.map((i) => i.id),
          inProgress: data.inProgress.map((i) => i.id),
          next: data.next.map((i) => i.id),
          blocked: data.blocked.map((i) => i.id),
          overdue: data.overdue.map((i) => i.id),
        },
      };
    },
  },
  {
    name: "sublinear_next",
    description:
      "Pick the next issue for an agent to work on: highest-priority, unblocked, unclaimed Todo issue that is assigned to you or unassigned (issues planned for this week first). Pass claim=true to atomically claim it.",
    inputSchema: obj({
      claim: S.bool("Claim it immediately (moves to In Progress)"),
      workstream: S.str("Restrict to a workstream"),
      project: S.str("Restrict to a project"),
      label: S.strs("Restrict to issues with these labels"),
      include_backlog: S.bool("Also consider Backlog issues"),
    }),
    async run({ ws, actor }, a) {
      const i = ws.next(actor, {
        project: a.project ? ws.resolveProject(a.project) : undefined,
        workstream: a.workstream ? ws.resolveWorkstream(a.workstream) : undefined,
        includeBacklog: a.include_backlog,
        label: a.label,
      });
      if (!i) return { text: "Nothing to pick up. 🎉", data: null };
      if (a.claim) {
        const c = await ws.claim(i.id, actor);
        return { text: `Claimed ${issueLine(ws, c)}\nNext: sublinear context ${c.id}`, data: issueJson(ws, c) };
      }
      return { text: issueLine(ws, i), data: issueJson(ws, i) };
    },
  },
  {
    name: "sublinear_create",
    description:
      "Create an issue. Put it in the right workstream/project (see sublinear_projects). Description is markdown; use '- [ ] …' lines for acceptance criteria and [[Note]] links for context. Use parent to make it a sub-issue.",
    inputSchema: obj(
      {
        title: S.str("Short imperative title. Quick-add tokens are parsed: p1 #label @claude +project due:fri cycle:this ^SL-3 !SL-9 ~3"),
        description: S.str("Markdown body"),
        status: S.str("Defaults to Todo"),
        priority: S.priority,
        assignee: S.str("Handle, 'me', or agent id (e.g. claude → agent:claude)"),
        labels: S.strs("Labels"),
        workstream: S.str("Workstream slug"),
        project: S.str("Project slug (a workstream slug also works)"),
        cycle: S.cycle,
        due: S.due,
        links: S.strs("Related URLs (ticket, PR, doc, thread)"),
        parent: S.str("Parent issue id"),
        blocked_by: S.strs("Issue ids that must finish first"),
        estimate: S.num("Points"),
      },
      ["title"],
    ),
    async run({ ws, actor }, a) {
      const quick = parseQuickAdd(a.title, ws.config);
      const assignee = a.assignee === "me" ? actor : a.assignee ? resolveAssignee(a.assignee, ws.config) : quick.assignee;
      const i = await ws.create(
        {
          ...quick,
          description: a.description,
          status: a.status ?? quick.status,
          priority: a.priority ?? quick.priority,
          assignee,
          labels: [...(quick.labels ?? []), ...(a.labels ?? [])],
          workstream: a.workstream,
          project: a.project ?? quick.project,
          cycle: a.cycle ?? quick.cycle,
          due: a.due ?? quick.due,
          links: a.links,
          parent: a.parent ?? quick.parent,
          blockedBy: [...(quick.blockedBy ?? []), ...(a.blocked_by ?? [])],
          estimate: a.estimate ?? quick.estimate,
        },
        actor,
      );
      return ok(ws, i, "Created");
    },
  },
  {
    name: "sublinear_update",
    description:
      "Update fields of an issue. Only the fields you pass change; '' clears a field. Use add_labels/remove_labels and add_links for incremental edits, append_description to add notes without rewriting.",
    inputSchema: obj(
      {
        id: S.id,
        title: S.str("New title"),
        status: S.str("Status name or type (todo, in progress, review, done, canceled, backlog)"),
        priority: S.priority,
        assignee: S.str("Handle, 'me', or '' to unassign"),
        labels: S.strs("Replace all labels"),
        add_labels: S.strs("Labels to add"),
        remove_labels: S.strs("Labels to remove"),
        workstream: S.str("Workstream slug ('' to clear)"),
        project: S.str("Project slug ('' to clear)"),
        cycle: S.cycle,
        due: S.due,
        links: S.strs("Replace links"),
        add_links: S.strs("URLs to add"),
        parent: S.str("Parent id ('' to clear)"),
        blocked_by: S.strs("Replace blockers"),
        estimate: S.num("Points"),
        description: S.str("Replace description"),
        append_description: S.str("Append markdown to the description"),
      },
      ["id"],
    ),
    async run({ ws, actor }, a) {
      const cur = ws.require(a.id);
      const patch: IssuePatch = { ...planFields(ws, a) };
      for (const k of ["title", "status", "priority", "project", "workstream", "parent", "estimate", "description"] as const)
        if (a[k] !== undefined) (patch as Record<string, unknown>)[k] = a[k] === "" ? undefined : a[k];
      if (a.assignee !== undefined)
        patch.assignee = a.assignee === "me" ? actor : a.assignee ? resolveAssignee(a.assignee, ws.config) : "";
      if (a.blocked_by) patch.blockedBy = a.blocked_by;
      if (a.labels || a.add_labels || a.remove_labels) {
        let labels: string[] = a.labels ?? [...cur.labels];
        for (const l of a.add_labels ?? []) if (!labels.includes(l)) labels.push(l);
        labels = labels.filter((l) => !(a.remove_labels ?? []).includes(l));
        patch.labels = labels;
      }
      if (a.links || a.add_links) patch.links = [...new Set([...(a.links ?? cur.links), ...(a.add_links ?? [])])];
      if (a.append_description) patch.description = `${patch.description ?? cur.description}\n\n${a.append_description}`.trim();
      const i = await ws.update(a.id, patch, actor);
      return ok(ws, i, "Updated");
    },
  },
  {
    name: "sublinear_comment",
    description:
      "Comment on an issue. Use this to ask the user a question (then stop and wait), to answer feedback, or to record a decision. Markdown supported.",
    inputSchema: obj({ id: S.id, body: S.str("Markdown comment") }, ["id", "body"]),
    async run({ ws, actor }, a) {
      const i = await ws.comment(a.id, a.body, actor);
      return ok(ws, i, "Commented on");
    },
  },
  {
    name: "sublinear_note",
    description: "Append a one-line progress note to the issue's activity log (e.g. 'drafted section 2 in [[Stripe RFC]]'). Shows live in Obsidian.",
    inputSchema: obj({ id: S.id, text: S.str("One-line progress note") }, ["id", "text"]),
    async run({ ws, actor }, a) {
      const i = await ws.note(a.id, a.text, actor);
      return ok(ws, i, "Noted on");
    },
  },
  {
    name: "sublinear_claim",
    description:
      "Claim an issue before an agent works on it. Sets an exclusive lease (default 30 min) so other agents skip it, assigns it to you if unassigned and moves it to In Progress. Fails if another agent holds a live lease or the issue is blocked.",
    inputSchema: obj({ id: S.id, minutes: S.num("Lease length"), force: S.bool("Override another live claim / blockers") }, ["id"]),
    async run({ ws, actor }, a) {
      const i = await ws.claim(a.id, actor, { minutes: a.minutes, force: a.force });
      return { text: `Claimed ${issueLine(ws, i)}\nlease until ${i.leaseUntil}`, data: issueJson(ws, i) };
    },
  },
  {
    name: "sublinear_heartbeat",
    description: "Extend your claim lease on an issue you are still working on.",
    inputSchema: obj({ id: S.id, minutes: S.num("New lease length from now") }, ["id"]),
    async run({ ws, actor }, a) {
      const i = await ws.heartbeat(a.id, actor, a.minutes);
      return { text: `Lease on ${i.id} extended until ${i.leaseUntil}`, data: issueJson(ws, i) };
    },
  },
  {
    name: "sublinear_release",
    description: "Release your claim without finishing (e.g. you're stuck). Optionally move it to another status like Todo.",
    inputSchema: obj({ id: S.id, status: S.str("Status to move to") }, ["id"]),
    async run({ ws, actor }, a) {
      const i = await ws.release(a.id, actor, { status: a.status });
      return ok(ws, i, "Released");
    },
  },
  {
    name: "sublinear_check",
    description: "Tick an acceptance-criteria checkbox in the description, by 1-based index or by matching text.",
    inputSchema: obj({ id: S.id, item: S.str("1-based index or text to match"), unchecked: S.bool("Untick instead") }, ["id", "item"]),
    async run({ ws, actor }, a) {
      const i = await ws.check(a.id, a.item, actor, !a.unchecked);
      const p = checklistProgress(i.description);
      return { text: `${i.id} checklist ${p.done}/${p.total}`, data: issueJson(ws, i) };
    },
  },
  {
    name: "sublinear_done",
    description:
      "Finish agent work on an issue: posts your summary as a comment, adds any links, releases your claim and moves it to In Review for the user. Pass complete=true when the user told you to close it directly (or it's the user themself finishing a task).",
    inputSchema: obj(
      {
        id: S.id,
        summary: S.str("What you did, where the output is ([[note]] or URL), anything to check"),
        links: S.strs("URLs to attach (doc, PR, ticket)"),
        complete: S.bool("Move straight to Done instead of In Review"),
      },
      ["id", "summary"],
    ),
    async run({ ws, actor }, a) {
      await ws.comment(a.id, `**Work summary**\n\n${a.summary}`, actor);
      const hasReview = ws.config.statuses.some((s) => s.type === "review");
      const status = a.complete || !hasReview ? ws.firstStatusOfType("completed") : ws.firstStatusOfType("review");
      await ws.release(a.id, actor);
      const cur = ws.require(a.id);
      const i = await ws.update(a.id, { status, ...(a.links?.length ? { links: [...new Set([...cur.links, ...a.links])] } : {}) }, actor);
      return ok(ws, i, ws.statusType(status) === "completed" ? "Completed" : "Sent for review");
    },
  },
  {
    name: "sublinear_inbox",
    description:
      "Issues you're involved in where someone else has commented since you last acted — feedback and answers to your questions. Check this when resuming work.",
    inputSchema: obj({}),
    async run({ ws, actor }) {
      const res = ws.inbox(actor);
      return {
        text: res.length
          ? res
              .map((i) => {
                const last = [...i.comments].reverse().find((c) => c.author !== actor)!;
                return `${issueLine(ws, i)}\n    ↳ ${last.author}: ${last.body.split("\n")[0].slice(0, 160)}`;
              })
              .join("\n")
          : "Inbox zero.",
        data: res.map((i) => issueJson(ws, i, true)),
      };
    },
  },
  {
    name: "sublinear_projects",
    description:
      "The structure of the user's work: workstreams (ongoing areas) with their projects (finite efforts with target dates), each with open/done counts. Use the slugs when creating or filing issues.",
    inputSchema: obj({ all: S.bool("Include paused/archived/completed") }),
    async run({ ws }, a) {
      const counts = (f: { workstream?: string; project?: string }) => {
        const s = ws.stats(f);
        return { open: s.backlog + s.unstarted + s.started + s.review, done: s.completed };
      };
      const show = (status: string) => a.all || ["active", "planned"].includes(status);
      const tree = ws.allWorkstreams().filter((w) => show(w.status)).map((w) => ({
        ...w,
        ...counts({ workstream: w.slug }),
        projects: ws.projectsIn(w.slug).filter((p) => show(p.status)).map((p) => ({ ...p, ...counts({ project: p.slug }) })),
      }));
      const loose = ws.allProjects().filter((p) => (!p.workstream || !ws.workstream(p.workstream)) && show(p.status)).map((p) => ({ ...p, ...counts({ project: p.slug }) }));
      const lines: string[] = [];
      for (const w of tree) {
        lines.push(`${w.slug.padEnd(18)} ${w.name}  [workstream${w.status !== "active" ? `, ${w.status}` : ""}]  open ${w.open} · done ${w.done}`);
        for (const p of w.projects)
          lines.push(`  ${p.slug.padEnd(16)} ${p.name}  [${p.status}${p.target ? `, target ${p.target}` : ""}]  open ${p.open} · done ${p.done}`);
      }
      for (const p of loose) lines.push(`${p.slug.padEnd(18)} ${p.name}  [project, ${p.status}${p.target ? `, target ${p.target}` : ""}]  open ${p.open} · done ${p.done}`);
      return { text: lines.length ? lines.join("\n") : "No workstreams or projects yet.", data: { workstreams: tree, projects: loose } };
    },
  },
  {
    name: "sublinear_add_project",
    description:
      "Create (or update) a workstream or a project. Workstreams are ongoing areas of responsibility (e.g. 'On-call', 'Payments platform'); projects are finite efforts with a target date, optionally inside a workstream.",
    inputSchema: obj(
      {
        kind: { type: "string", enum: ["workstream", "project"] },
        name: S.str("Display name"),
        slug: S.str("Short id; derived from name if omitted"),
        workstream: S.str("For projects: parent workstream slug"),
        target: S.str("For projects: target date (loose dates ok)"),
        status: S.str("workstream: active|paused|archived · project: planned|active|paused|completed|canceled"),
        description: S.str("Markdown description: goals, context, links to notes"),
      },
      ["kind", "name"],
    ),
    async run({ ws }, a) {
      const slug = a.slug || slugify(a.name, 40);
      if (a.kind === "workstream") {
        const prev = ws.workstream(slug);
        const w = await ws.saveWorkstream({
          slug,
          name: a.name,
          status: a.status ?? prev?.status ?? "active",
          links: prev?.links ?? [],
          description: a.description ?? prev?.description ?? "",
          context: prev?.context ?? "",
          path: prev?.path,
        });
        return { text: `Saved workstream ${w.slug} → ${w.path}`, data: w };
      }
      const prev = ws.project(slug);
      const p = await ws.saveProject({
        slug,
        name: a.name,
        status: a.status ?? prev?.status ?? "active",
        workstream: a.workstream ? ws.resolveWorkstream(a.workstream) : prev?.workstream,
        lead: prev?.lead,
        target: a.target ? parseDue(a.target, ws.now()) : prev?.target,
        links: prev?.links ?? [],
        description: a.description ?? prev?.description ?? "",
        context: prev?.context ?? "",
        path: prev?.path,
      });
      return { text: `Saved project ${p.slug} → ${p.path}`, data: p };
    },
  },
  {
    name: "sublinear_project",
    description:
      "Everything known about one project: description, its links (Google Docs, Sheets, tickets, threads), the free-form context notes the user keeps for it, linked [[notes]] from the vault, and its open issues (one line each). With full: true, every issue including closed ones, each with its description, checklist, dependencies and recent comments — the whole project in one call. Read this before planning or doing work in a project.",
    inputSchema: obj({ project: S.str("Project slug or name"), full: FULL, limit: LIMIT }, ["project"]),
    async run({ ws, resolve }, a) {
      const slug = ws.resolveProject(a.project);
      const md = await buildProjectContext(ws, slug, { resolve, full: a.full, limit: a.limit });
      return { text: md, data: { ...ws.project(slug)!, issues: scopeJson(ws, { project: slug }, a), markdown: md } };
    },
  },
  {
    name: "sublinear_workstream",
    description:
      "Everything known about one workstream: description, its links (runbooks, dashboards, docs, channels), the free-form context notes the user keeps for it, linked [[notes]] from the vault, its projects and open issues (one line each). With full: true, every issue in the workstream and its projects, closed ones included, with descriptions, checklists, dependencies and recent comments. Read this before planning or doing work in a workstream.",
    inputSchema: obj({ workstream: S.str("Workstream slug or name"), full: FULL, limit: LIMIT }, ["workstream"]),
    async run({ ws, resolve }, a) {
      const slug = ws.resolveWorkstream(a.workstream);
      const md = await buildWorkstreamContext(ws, slug, { resolve, full: a.full, limit: a.limit });
      return { text: md, data: { ...ws.workstream(slug)!, issues: scopeJson(ws, { workstream: slug }, a), markdown: md } };
    },
  },
  {
    name: "sublinear_add_context",
    description:
      "Add to the context space of a project or a workstream, where the user keeps anything related to it. Pass exactly one of project or workstream. Save a note (decisions, meeting takeaways, pasted snippets; markdown, [[Note]] links welcome) and/or attach a link (Google Doc, Sheet, Figma, ticket, runbook, Slack thread) with an optional title. Re-adding a link with a title renames it; remove_link drops one.",
    inputSchema: obj({
      project: S.str("Project slug or name"),
      workstream: S.str("Workstream slug or name"),
      note: S.str("Markdown to append, stamped with today's date and your name"),
      link: S.str("URL to attach"),
      title: S.str("Title for the link, e.g. 'Cutover plan'"),
      remove_link: S.str("URL of a link to remove"),
    }),
    async run({ ws, actor }, a) {
      if (!!a.project === !!a.workstream) throw new SublinearError("Pass exactly one of project or workstream");
      if (!a.note?.trim() && !a.link?.trim() && !a.remove_link?.trim())
        throw new SublinearError("Nothing to add: pass note, link or remove_link");
      const add = { note: a.note, link: a.link, title: a.title, removeLink: a.remove_link };
      const saved = a.project ? await ws.addProjectContext(a.project, add, actor) : await ws.addWorkstreamContext(a.workstream, add, actor);
      const did = [a.note?.trim() && "note", a.link?.trim() && "link", a.remove_link?.trim() && "removed link"].filter(Boolean).join(" + ");
      return { text: `Saved ${did} to ${a.project ? "project" : "workstream"} ${saved.slug} → ${saved.path}`, data: saved };
    },
  },
];

export const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));

export async function runTool(ctx: ToolCtx, name: string, args: Record<string, any>): Promise<ToolResult> {
  const tool = TOOL_MAP.get(name);
  if (!tool) throw new SublinearError(`Unknown tool ${name}`, "not_found");
  try {
    return await tool.run(ctx, args ?? {});
  } catch (e) {
    // Date/cycle parsing errors from core helpers surface as plain Errors.
    if (e instanceof SublinearError) throw e;
    throw new SublinearError((e as Error).message);
  }
}
