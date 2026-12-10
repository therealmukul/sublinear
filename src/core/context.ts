import { cycleLabel, dueLabel } from "./dates";
import { linkLabel, parseLink } from "./links";
import { checklistProgress, extractWikilinks } from "./markdown";
import type { Workspace } from "./store";
import { PRIORITY_LABELS, type Issue } from "./types";

export interface LinkedNote {
  link: string;
  path: string;
  content: string;
}

/** Resolve a `[[wikilink]]` to note content. CLI resolves on disk; plugin via metadataCache. */
export type LinkResolver = (link: string) => Promise<LinkedNote | undefined>;

const MAX_NOTE_CHARS = 6000;
const MAX_SCOPE_CONTEXT_CHARS = 4000;

/**
 * Build a self-contained, agent-ready briefing for an issue: everything an
 * agent needs to start work without asking follow-up questions — including
 * the workstream/project it belongs to and the notes it links to.
 */
export async function buildContext(
  ws: Workspace,
  id: string,
  opts: { resolve?: LinkResolver; activity?: number } = {},
): Promise<string> {
  const issue = ws.require(id);
  const out: string[] = [];
  const project = issue.project ? ws.project(issue.project) : undefined;
  const wsSlug = ws.workstreamOf(issue);
  const workstream = wsSlug ? ws.workstream(wsSlug) : undefined;
  const now = ws.now();

  out.push(`# ${issue.id}: ${issue.title}`);
  out.push("");
  const meta: [string, string | undefined][] = [
    ["Status", issue.status],
    ["Priority", PRIORITY_LABELS[issue.priority]],
    ["Assignee", issue.assignee],
    ["Labels", issue.labels.join(", ") || undefined],
    ["Workstream", workstream?.name ?? wsSlug],
    ["Project", project ? `${project.name}${project.target ? ` (target ${project.target})` : ""}` : issue.project],
    ["Cycle", issue.cycle ? `${issue.cycle} (${cycleLabel(issue.cycle)})${issue.cycle === ws.currentCycle() ? " — this week" : ""}` : undefined],
    ["Due", issue.due ? `${issue.due} (${dueLabel(issue.due, now)})` : undefined],
    ["Estimate", issue.estimate?.toString()],
    ["Links", issue.links.join(" · ") || undefined],
    ["Claimed by", ws.isLeaseActive(issue) ? `${issue.claimedBy} (until ${issue.leaseUntil})` : undefined],
  ];
  for (const [k, v] of meta) if (v) out.push(`- **${k}:** ${v}`);

  const cl = checklistProgress(issue.description);
  out.push("", "## Description", "", issue.description || "_No description._");
  if (cl.total) out.push("", `_Acceptance criteria: ${cl.done}/${cl.total} checked. Tick them off with \`sublinear check ${issue.id} <n>\` as you go._`);

  const background = [
    project?.description ? `**Project — ${project.name}:** ${truncate(project.description, 1200)}` : "",
    workstream?.description ? `**Workstream — ${workstream.name}:** ${truncate(workstream.description, 800)}` : "",
  ].filter(Boolean);
  if (background.length) out.push("", "## Background", "", ...background.flatMap((b) => [b, ""]));

  for (const [label, scope, cmd] of [
    ["Project", project, "project"],
    ["Workstream", workstream, "workstream"],
  ] as const) {
    if (!scope || (!scope.links.length && !scope.context)) continue;
    out.push("", `## ${label} context — ${scope.name}`, "");
    for (const l of scope.links.map(parseLink)) out.push(`- ${l.kind}: ${l.title ? `${l.title} — ` : ""}${l.url}`);
    if (scope.links.length && scope.context) out.push("");
    if (scope.context) out.push(truncate(scope.context, MAX_SCOPE_CONTEXT_CHARS));
    out.push("", `_Full ${cmd} context: \`sublinear ${cmd} show ${scope.slug}\`._`);
  }

  if (issue.parent) {
    const p = ws.get(issue.parent);
    out.push("", "## Parent", "", p ? `- ${p.id} [${p.status}] ${p.title}${p.description ? `\n\n${indent(truncate(p.description, 1500))}` : ""}` : `- ${issue.parent} (missing)`);
  }

  const kids = ws.children(issue);
  if (kids.length) {
    out.push("", "## Sub-issues", "");
    for (const k of kids) out.push(`- ${k.id} [${k.status}] ${k.title}${k.assignee ? ` — ${k.assignee}` : ""}`);
  }

  const blockers = ws.blockers(issue);
  const blocking = ws.blocking(issue);
  if (blockers.length || blocking.length) {
    out.push("", "## Dependencies", "");
    for (const b of blockers) out.push(`- Blocked by ${b.id} [${b.status}] ${b.title}${ws.isClosed(b) ? " ✓" : " ⛔"}`);
    for (const b of blocking) out.push(`- Blocks ${b.id} [${b.status}] ${b.title}`);
  }

  if (opts.resolve) {
    const links = extractWikilinks(
      [issue.description, ...issue.comments.map((c) => c.body), project?.context ?? "", workstream?.context ?? ""].join("\n"),
    ).filter((l) => !ws.get(l));
    const notes = (await Promise.all(links.map((l) => opts.resolve!(l)))).filter(
      (n): n is LinkedNote => !!n,
    );
    if (notes.length) {
      out.push("", "## Linked notes", "");
      for (const n of notes) {
        out.push(`### [[${n.link}]] (${n.path})`, "", truncate(n.content, MAX_NOTE_CHARS), "");
      }
    }
  }

  if (issue.comments.length) {
    out.push("", "## Comments", "");
    for (const c of issue.comments) out.push(`**${c.author}** · ${c.at}`, "", c.body, "");
  }

  const n = opts.activity ?? 15;
  if (issue.activity.length && n > 0) {
    out.push("", `## Recent activity (last ${Math.min(n, issue.activity.length)})`, "");
    for (const a of issue.activity.slice(-n)) out.push(`- ${a.at} · ${a.actor} · ${a.text}`);
  }

  out.push(
    "",
    "## Working agreement",
    "",
    `1. If you're doing the work, claim it first: \`sublinear claim ${issue.id}\` (moves it to In Progress).`,
    `2. Post short progress notes as you go: \`sublinear note ${issue.id} "…"\`; tick criteria with \`sublinear check\`.`,
    `3. If blocked or unsure, ask: \`sublinear comment ${issue.id} "question…"\` and stop.`,
    `4. Put drafts and write-ups in vault notes and [[link]] them; attach URLs with \`sublinear update ${issue.id} --link <url>\`.`,
    `5. When finished: \`sublinear done ${issue.id} --summary "what you did + where the output is"\`.`,
    `   This moves it to In Review for the human. Don't mark Done yourself unless told to.`,
    `6. Found follow-up work? \`sublinear create "title" --parent ${issue.id}\` instead of expanding scope.`,
  );
  return out.join("\n");
}

export interface ScopeContextOpts {
  resolve?: LinkResolver;
  /**
   * Include every issue (closed ones too) with its description, checklist,
   * dependencies and recent comments, instead of one line per open issue.
   */
  full?: boolean;
  /** Max issues written out in full mode (default 50). */
  limit?: number;
}

const OPEN_TYPES = ["backlog", "unstarted", "started", "review"] as const;
const FULL_DESC_CHARS = 1500;
const FULL_CLOSED_DESC_CHARS = 400;
const FULL_COMMENT_CHARS = 500;
const FULL_COMMENTS = 3;

/** Everything in a project's context space, as markdown for an agent or a human. */
export async function buildProjectContext(ws: Workspace, slug: string, opts: ScopeContextOpts = {}): Promise<string> {
  const p = ws.project(ws.resolveProject(slug))!;
  const w = p.workstream ? ws.workstream(p.workstream) : undefined;
  return scopeContext(ws, "project", p, [
    ["Status", p.status],
    ["Workstream", w?.name ?? p.workstream],
    ["Target", p.target ? `${p.target} (${dueLabel(p.target, ws.now())})` : undefined],
    ["Lead", p.lead],
  ], { project: p.slug }, opts);
}

/** Everything in a workstream's context space, plus its projects and open issues. */
export async function buildWorkstreamContext(ws: Workspace, slug: string, opts: ScopeContextOpts = {}): Promise<string> {
  const w = ws.workstream(ws.resolveWorkstream(slug))!;
  const projects = ws.projectsIn(w.slug).filter((p) => !["completed", "canceled"].includes(p.status));
  return scopeContext(ws, "workstream", w, [
    ["Status", w.status],
    ["Projects", projects.map((p) => `${p.name} (${p.slug})`).join(", ") || undefined],
  ], { workstream: w.slug }, opts);
}

/** The issues a project/workstream briefing covers, honouring full and limit. */
export function scopeIssues(
  ws: Workspace,
  filter: { project?: string; workstream?: string },
  opts: Pick<ScopeContextOpts, "full" | "limit"> = {},
): { issues: Issue[]; total: number } {
  const all = opts.full ? ws.query(filter) : ws.query({ ...filter, statusType: [...OPEN_TYPES] });
  if (!opts.full) return { issues: all, total: all.length };
  // Open work first, then closed work, most recently finished first.
  const open = all.filter((i) => !ws.isClosed(i));
  const closed = all.filter((i) => ws.isClosed(i)).sort((a, b) => (b.completedAt ?? b.updated).localeCompare(a.completedAt ?? a.updated));
  return { issues: [...open, ...closed].slice(0, Math.max(0, opts.limit ?? 50)), total: all.length };
}

async function scopeContext(
  ws: Workspace,
  kind: "project" | "workstream",
  s: { slug: string; name: string; description: string; links: string[]; context: string; path: string },
  meta: [string, string | undefined][],
  filter: { project?: string; workstream?: string },
  opts: ScopeContextOpts,
): Promise<string> {
  const out: string[] = [`# ${s.name}`, ""];
  for (const [k, v] of [["Slug", s.slug], ...meta, ["File", s.path]] as [string, string | undefined][]) if (v) out.push(`- **${k}:** ${v}`);
  out.push("", "## Description", "", s.description || "_No description._");
  out.push("", "## Links", "");
  if (s.links.length) for (const l of s.links.map(parseLink)) out.push(`- ${l.kind}: ${l.title ? `[${linkLabel(l)}](${l.url})` : l.url}`);
  else out.push(`_None yet. Add one with \`sublinear ${kind} link ${s.slug} <url> --title "…"\`._`);
  out.push("", "## Context", "", s.context || `_Empty. Add notes with \`sublinear ${kind} note ${s.slug} "…"\`._`);

  if (opts.resolve && s.context) {
    const links = extractWikilinks(s.context).filter((l) => !ws.get(l));
    const notes = (await Promise.all(links.map((l) => opts.resolve!(l)))).filter((n): n is LinkedNote => !!n);
    if (notes.length) {
      out.push("", "## Linked notes", "");
      for (const n of notes) out.push(`### [[${n.link}]] (${n.path})`, "", truncate(n.content, MAX_NOTE_CHARS), "");
    }
  }

  const stats = ws.stats(filter);
  const openCount = stats.backlog + stats.unstarted + stats.started + stats.review;
  const { issues, total } = scopeIssues(ws, filter, opts);

  if (!opts.full) {
    out.push("", `## Open issues (${openCount} open · ${stats.completed} done)`, "");
    for (const i of issues) out.push(`- ${i.id} [${i.status}] ${i.title}${i.due ? ` — due ${i.due}` : ""}`);
    if (!issues.length) out.push("_None._");
    out.push("", `_Every issue with descriptions and comments: \`sublinear ${kind} show ${s.slug} --full\`._`);
    return out.join("\n");
  }

  out.push("", `## Issues (${openCount} open · ${stats.completed} done · ${stats.canceled} canceled)`, "");
  if (!issues.length) out.push("_None._");
  let closedHeading = false;
  for (const i of issues) {
    const closed = ws.isClosed(i);
    if (closed && !closedHeading) {
      out.push("## Closed issues", "");
      closedHeading = true;
    }
    out.push(...fullIssue(ws, i, kind, closed), "");
  }
  if (total > issues.length)
    out.push(`_…and ${total - issues.length} more issue${total - issues.length === 1 ? "" : "s"} not shown. Raise the limit with \`--limit ${total}\` (MCP: \`limit: ${total}\`)._`);
  return out.join("\n").trimEnd();
}

/** One issue, written out for a full project/workstream briefing. */
function fullIssue(ws: Workspace, i: Issue, kind: "project" | "workstream", closed: boolean): string[] {
  const now = ws.now();
  const facts = [
    i.status,
    PRIORITY_LABELS[i.priority],
    i.assignee ? `@${i.assignee}` : undefined,
    kind === "workstream" && i.project ? `project ${ws.project(i.project)?.name ?? i.project}` : undefined,
    i.cycle ? `week ${i.cycle}${i.cycle === ws.currentCycle() ? " (this week)" : ""}` : undefined,
    i.due && !closed ? `due ${i.due} (${dueLabel(i.due, now)})` : undefined,
    closed && i.completedAt ? `closed ${i.completedAt.slice(0, 10)}` : undefined,
    i.labels.length ? i.labels.map((l) => `#${l}`).join(" ") : undefined,
    ws.isLeaseActive(i) ? `claimed by ${i.claimedBy}` : undefined,
  ].filter(Boolean);
  const out = [`### ${i.id} · ${i.title}`, "", facts.join(" · ")];
  const cl = checklistProgress(i.description);
  const rel = [
    cl.total ? `checklist ${cl.done}/${cl.total}` : "",
    i.parent ? `sub-issue of ${i.parent}` : "",
    i.blockedBy.length ? `blocked by ${i.blockedBy.join(", ")}${ws.isBlocked(i) ? " ⛔" : ""}` : "",
    i.links.length ? `links: ${i.links.map((l) => parseLink(l).url).join(" · ")}` : "",
  ].filter(Boolean);
  if (rel.length) out.push(rel.join(" · "));
  if (i.description) out.push("", truncate(i.description, closed ? FULL_CLOSED_DESC_CHARS : FULL_DESC_CHARS));
  if (!closed && i.comments.length) {
    const recent = i.comments.slice(-FULL_COMMENTS);
    out.push("", `Comments${i.comments.length > recent.length ? ` (last ${recent.length} of ${i.comments.length})` : ""}:`);
    for (const c of recent) out.push(`- **${c.author}** · ${c.at}: ${truncate(c.body, FULL_COMMENT_CHARS).replace(/\n+/g, " ")}`);
  }
  return out;
}

/** A short prompt a human can paste into (or launch) a coding agent. */
export function agentPrompt(issue: Issue): string {
  return (
    `Work on Sublinear issue ${issue.id}: "${issue.title}". ` +
    `Start by running \`sublinear context ${issue.id}\` (or the sublinear_context MCP tool) to read the full brief, ` +
    `then \`sublinear claim ${issue.id}\`. Follow the working agreement at the end of the brief, ` +
    `and finish with \`sublinear done ${issue.id} --summary "…"\`.`
  );
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n) + `\n\n…(truncated ${s.length - n} chars)`;
}

function indent(s: string): string {
  return s.split("\n").map((l) => "  > " + l).join("\n");
}
