import { buildContext, type LinkResolver } from "../core/context";
import { checklistProgress } from "../core/markdown";
import { parseQuickAdd, resolveAssignee } from "../core/quickadd";
import { TasklineError, type IssuePatch, type Workspace } from "../core/store";
import { PRIORITY_LABELS, type Issue, type Priority } from "../core/types";

/**
 * One tool registry, two front-ends: the `taskline` CLI and the
 * `taskline-mcp` MCP server both dispatch into these handlers, so agents get
 * identical behaviour whichever interface they prefer.
 */
export interface ToolCtx {
  ws: Workspace;
  actor: string;
  /** Default project from `.taskline.json`, applied to list/next/create. */
  project?: string;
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
  id: { type: "string", description: "Issue id, e.g. TL-12 (a bare number also works)" },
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
  const flags: string[] = [];
  if (ws.isLeaseActive(i)) flags.push(`⚡${i.claimedBy}`);
  else if (i.assignee) flags.push(`@${i.assignee}`);
  if (ws.isBlocked(i)) flags.push("⛔blocked");
  const p = ws.progress(i);
  if (p.total) flags.push(`${p.done}/${p.total}`);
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
    project: i.project ?? null,
    parent: i.parent ?? null,
    blockedBy: i.blockedBy,
    blocked: ws.isBlocked(i),
    claimedBy: ws.isLeaseActive(i) ? i.claimedBy : null,
    leaseUntil: ws.isLeaseActive(i) ? i.leaseUntil : null,
    branch: i.branch ?? null,
    pr: i.pr ?? null,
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
  if (i.branch) lines.push(`branch: ${i.branch}`);
  if (i.pr) lines.push(`pr: ${i.pr}`);
  lines.push(`file: ${i.path}`);
  return lines.join("\n");
}

const ok = (ws: Workspace, i: Issue, verb: string): ToolResult => ({
  text: `${verb} ${issueLine(ws, i)}`,
  data: issueJson(ws, i),
});

// ───────────────────────────── tools ─────────────────────────────

export const TOOLS: ToolDef[] = [
  {
    name: "taskline_status",
    description:
      "Overview of the workspace: counts per status, which agents hold live claims, and your own active issues. Call this first to orient yourself.",
    inputSchema: obj({}),
    async run({ ws, actor, project }) {
      const stats = ws.stats(project ? { project } : {});
      const live = ws.all().filter((i) => ws.isLeaseActive(i));
      const mine = ws.query({ assignee: [actor], statusType: ["started", "review", "unstarted"], project });
      const inbox = ws.inbox(actor);
      const text = [
        `Workspace ${ws.config.key}${project ? ` · project ${project}` : ""} · you are ${actor}`,
        `Backlog ${stats.backlog} · Todo ${stats.unstarted} · In progress ${stats.started} · In review ${stats.review} · Done ${stats.completed}`,
        "",
        `Live claims (${live.length}):`,
        ...(live.length ? live.map((i) => "  " + issueLine(ws, i)) : ["  none"]),
        "",
        `Assigned to you (${mine.length}):`,
        ...(mine.length ? mine.map((i) => "  " + issueLine(ws, i)) : ["  none"]),
        ...(inbox.length ? ["", `Inbox — unanswered comments (${inbox.length}):`, ...inbox.map((i) => "  " + issueLine(ws, i))] : []),
      ].join("\n");
      return {
        text,
        data: {
          actor,
          project: project ?? null,
          stats,
          liveClaims: live.map((i) => issueJson(ws, i)),
          assigned: mine.map((i) => issueJson(ws, i)),
          inbox: inbox.map((i) => issueJson(ws, i)),
        },
      };
    },
  },
  {
    name: "taskline_list",
    description:
      "List issues, sorted by status then priority. By default shows open issues (not Done/Canceled). Filter by status, assignee ('me' = you, 'none' = unassigned), label, project, or text.",
    inputSchema: obj({
      status: S.strs("Status names or types, e.g. ['todo','in progress']"),
      assignee: S.str("Assignee handle, 'me', or 'none'"),
      label: S.strs("Must have all of these labels"),
      project: S.str("Project slug"),
      parent: S.str("Only sub-issues of this issue"),
      text: S.str("Full-text search over id, title, description"),
      all: S.bool("Include Done and Canceled"),
      limit: S.num("Max results (default 50)"),
    }),
    async run({ ws, actor, project }, a) {
      const res = ws.query({
        status: a.status?.length ? a.status : undefined,
        statusType: a.status?.length || a.all ? undefined : ["backlog", "unstarted", "started", "review"],
        assignee: a.assignee ? [a.assignee === "me" ? actor : resolveAssignee(a.assignee, ws.config)] : undefined,
        label: a.label?.length ? a.label : undefined,
        project: a.project ?? project,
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
    name: "taskline_show",
    description: "Show one issue: fields, description, sub-issues, recent comments.",
    inputSchema: obj({ id: S.id }, ["id"]),
    async run({ ws }, a) {
      const i = ws.require(a.id);
      return { text: showText(ws, i), data: issueJson(ws, i, true) };
    },
  },
  {
    name: "taskline_context",
    description:
      "Full agent briefing for an issue, as markdown: description, acceptance criteria, parent, sub-issues, dependencies, the contents of linked [[notes]] from the vault, all comments, recent activity, and the working agreement. Read this before starting work.",
    inputSchema: obj({ id: S.id }, ["id"]),
    async run({ ws, resolve }, a) {
      const md = await buildContext(ws, a.id, { resolve });
      return { text: md, data: { id: ws.normaliseId(a.id), markdown: md } };
    },
  },
  {
    name: "taskline_next",
    description:
      "Pick the next issue to work on: highest-priority, unblocked, unclaimed Todo issue that is assigned to you or unassigned. Pass claim=true to atomically claim it.",
    inputSchema: obj({
      claim: S.bool("Claim it immediately (moves to In Progress)"),
      project: S.str("Restrict to a project"),
      label: S.strs("Restrict to issues with these labels"),
      include_backlog: S.bool("Also consider Backlog issues"),
    }),
    async run(ctx, a) {
      const { ws, actor } = ctx;
      const i = ws.next(actor, { project: a.project ?? ctx.project, includeBacklog: a.include_backlog, label: a.label });
      if (!i) return { text: "Nothing to pick up. 🎉", data: null };
      if (a.claim) {
        const c = await ws.claim(i.id, actor);
        return { text: `Claimed ${issueLine(ws, c)}\nNext: taskline context ${c.id}`, data: issueJson(ws, c) };
      }
      return { text: issueLine(ws, i), data: issueJson(ws, i) };
    },
  },
  {
    name: "taskline_create",
    description:
      "Create an issue. Use for new work or follow-ups you discover (set parent to link it to the current issue rather than expanding scope). Description is markdown; use '- [ ] …' lines for acceptance criteria.",
    inputSchema: obj(
      {
        title: S.str("Short imperative title. Quick-add tokens are parsed: p1 #bug @claude +project ^TL-3 !TL-9 ~3"),
        description: S.str("Markdown body"),
        status: S.str("Defaults to Todo"),
        priority: S.priority,
        assignee: S.str("Handle, 'me', or agent id (e.g. claude → agent:claude)"),
        labels: S.strs("Labels"),
        project: S.str("Project slug"),
        parent: S.str("Parent issue id"),
        blocked_by: S.strs("Issue ids that must finish first"),
        estimate: S.num("Points"),
      },
      ["title"],
    ),
    async run(ctx, a) {
      const { ws, actor } = ctx;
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
          project: a.project ?? quick.project ?? ctx.project,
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
    name: "taskline_update",
    description:
      "Update fields of an issue. Only the fields you pass change. Use add_labels/remove_labels for incremental label edits and append_description to add notes without rewriting.",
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
        project: S.str("Project slug ('' to clear)"),
        parent: S.str("Parent id ('' to clear)"),
        blocked_by: S.strs("Replace blockers"),
        estimate: S.num("Points"),
        branch: S.str("Git branch"),
        pr: S.str("Pull request URL"),
        description: S.str("Replace description"),
        append_description: S.str("Append markdown to the description"),
      },
      ["id"],
    ),
    async run({ ws, actor }, a) {
      const cur = ws.require(a.id);
      const patch: IssuePatch = {};
      for (const k of ["title", "status", "priority", "project", "parent", "estimate", "branch", "pr", "description"] as const)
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
      if (a.append_description) patch.description = `${patch.description ?? cur.description}\n\n${a.append_description}`.trim();
      const i = await ws.update(a.id, patch, actor);
      return ok(ws, i, "Updated");
    },
  },
  {
    name: "taskline_comment",
    description:
      "Comment on an issue. Use this to ask the human a question (then stop and wait), to answer feedback, or to explain a decision. Markdown supported.",
    inputSchema: obj({ id: S.id, body: S.str("Markdown comment") }, ["id", "body"]),
    async run({ ws, actor }, a) {
      const i = await ws.comment(a.id, a.body, actor);
      return ok(ws, i, "Commented on");
    },
  },
  {
    name: "taskline_note",
    description:
      "Append a one-line progress note to the issue's activity log (e.g. 'tests passing, starting on UI'). Cheap way to keep humans informed; also renews nothing — use heartbeat for that.",
    inputSchema: obj({ id: S.id, text: S.str("One-line progress note") }, ["id", "text"]),
    async run({ ws, actor }, a) {
      const i = await ws.note(a.id, a.text, actor);
      return ok(ws, i, "Noted on");
    },
  },
  {
    name: "taskline_claim",
    description:
      "Claim an issue before working on it. Sets an exclusive lease (default 30 min) so other agents skip it, assigns it to you if unassigned, moves it to In Progress and sets the branch name. Fails if another agent holds a live lease or the issue is blocked.",
    inputSchema: obj({ id: S.id, minutes: S.num("Lease length"), force: S.bool("Override another live claim / blockers") }, ["id"]),
    async run({ ws, actor }, a) {
      const i = await ws.claim(a.id, actor, { minutes: a.minutes, force: a.force });
      return { text: `Claimed ${issueLine(ws, i)}\nbranch: ${i.branch}  lease until ${i.leaseUntil}`, data: issueJson(ws, i) };
    },
  },
  {
    name: "taskline_heartbeat",
    description: "Extend your claim lease on an issue you are still working on.",
    inputSchema: obj({ id: S.id, minutes: S.num("New lease length from now") }, ["id"]),
    async run({ ws, actor }, a) {
      const i = await ws.heartbeat(a.id, actor, a.minutes);
      return { text: `Lease on ${i.id} extended until ${i.leaseUntil}`, data: issueJson(ws, i) };
    },
  },
  {
    name: "taskline_release",
    description: "Release your claim without finishing (e.g. you're stuck). Optionally move it to another status like Todo.",
    inputSchema: obj({ id: S.id, status: S.str("Status to move to") }, ["id"]),
    async run({ ws, actor }, a) {
      const i = await ws.release(a.id, actor, { status: a.status });
      return ok(ws, i, "Released");
    },
  },
  {
    name: "taskline_check",
    description: "Tick an acceptance-criteria checkbox in the description, by 1-based index or by matching text.",
    inputSchema: obj({ id: S.id, item: S.str("1-based index or text to match"), unchecked: S.bool("Untick instead") }, ["id", "item"]),
    async run({ ws, actor }, a) {
      const i = await ws.check(a.id, a.item, actor, !a.unchecked);
      const p = checklistProgress(i.description);
      return { text: `${i.id} checklist ${p.done}/${p.total}`, data: issueJson(ws, i) };
    },
  },
  {
    name: "taskline_done",
    description:
      "Finish your work on an issue: posts your summary as a comment, records the PR, releases your claim and moves it to In Review for a human. Pass complete=true only if the human told you to close it directly.",
    inputSchema: obj(
      {
        id: S.id,
        summary: S.str("What changed, how it was verified, anything the reviewer should know"),
        pr: S.str("Pull request URL"),
        complete: S.bool("Move straight to Done instead of In Review"),
      },
      ["id", "summary"],
    ),
    async run({ ws, actor }, a) {
      await ws.comment(a.id, `**Work summary**\n\n${a.summary}`, actor);
      const hasReview = ws.config.statuses.some((s) => s.type === "review");
      const status = a.complete || !hasReview ? ws.firstStatusOfType("completed") : ws.firstStatusOfType("review");
      await ws.release(a.id, actor);
      const i = await ws.update(a.id, { status, ...(a.pr ? { pr: a.pr } : {}) }, actor);
      return ok(ws, i, ws.statusType(status) === "completed" ? "Completed" : "Sent for review");
    },
  },
  {
    name: "taskline_inbox",
    description:
      "Issues you're involved in where someone else has commented since you last acted — review feedback and answers to your questions. Check this when resuming work.",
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
    name: "taskline_projects",
    description: "List projects (with their linked code repo paths) and open-issue counts.",
    inputSchema: obj({}),
    async run({ ws }) {
      const ps = ws.allProjects();
      const rows = ps.map((p) => {
        const s = ws.stats({ project: p.slug });
        return { ...p, open: s.backlog + s.unstarted + s.started + s.review, done: s.completed };
      });
      return {
        text: rows.length
          ? rows.map((r) => `${r.slug.padEnd(20)} ${r.name} [${r.status}] open ${r.open} done ${r.done}${r.repo ? `  ${r.repo}` : ""}`).join("\n")
          : "No projects yet.",
        data: rows,
      };
    },
  },
];

export const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));

export async function runTool(ctx: ToolCtx, name: string, args: Record<string, any>): Promise<ToolResult> {
  const tool = TOOL_MAP.get(name);
  if (!tool) throw new TasklineError(`Unknown tool ${name}`, "not_found");
  return tool.run(ctx, args ?? {});
}
