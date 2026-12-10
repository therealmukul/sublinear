import { dueLabel, weekLabel } from "./dates";
import { linkLabel, parseLink } from "./links";
import { checklistProgress, extractWikilinks } from "./markdown";
import type { Workspace } from "./store";
import type { Issue } from "./types";

export interface LinkedNote {
  link: string;
  path: string;
  content: string;
}

/** Resolve a `[[wikilink]]` to note content. CLI resolves on disk; plugin via metadataCache. */
export type LinkResolver = (link: string) => Promise<LinkedNote | undefined>;

const MAX_NOTE_CHARS = 6000;
const MAX_PROJECT_NOTES_CHARS = 4000;
const MAX_ANCESTOR_NOTES_CHARS = 1500;

function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n) + `\n\n…(truncated ${s.length - n} chars)`;
}

async function linkedNotes(ws: Workspace, markdown: string, resolve?: LinkResolver): Promise<string[]> {
  if (!resolve) return [];
  const links = extractWikilinks(markdown).filter((l) => !ws.get(l));
  const notes = (await Promise.all(links.map((l) => resolve(l)))).filter((n): n is LinkedNote => !!n);
  if (!notes.length) return [];
  return ["", "## Linked notes", "", ...notes.flatMap((n) => [`### [[${n.link}]] (${n.path})`, "", truncate(n.content.trim(), MAX_NOTE_CHARS), ""])];
}

const linkLine = (entry: string) => {
  const l = parseLink(entry);
  return `- ${l.kind}: ${l.title ? `[${linkLabel(l)}](${l.url})` : l.url}`;
};

const weekText = (ws: Workspace, week: string) =>
  `${week} (${weekLabel(week)})${week === ws.currentWeek() ? " — this week" : week < ws.currentWeek() ? " — past" : ""}`;

/**
 * Everything an agent needs to start on an issue without asking follow-up
 * questions: the issue, its project's notes and links (and its parent
 * projects'), the notes it links to, comments, recent activity, and how to
 * report back.
 */
export async function buildIssueContext(
  ws: Workspace,
  id: string,
  opts: { resolve?: LinkResolver; activity?: number } = {},
): Promise<string> {
  const issue = ws.require(id);
  const project = issue.project ? ws.project(issue.project) : undefined;
  const now = ws.now();
  const out: string[] = [`# ${issue.id}: ${issue.title}`, ""];
  const meta: [string, string | undefined][] = [
    ["Status", issue.status],
    ["Important", issue.important ? "yes" : undefined],
    ["Project", project ? `${project.name} (${project.slug})${project.target ? `, target ${project.target}` : ""}` : issue.project],
    ["Week", issue.week ? weekText(ws, issue.week) : ws.isBacklog(issue) ? "not planned (backlog)" : undefined],
    ["Due", issue.due ? `${issue.due} (${dueLabel(issue.due, now)})` : undefined],
    ["Labels", issue.labels.join(", ") || undefined],
    ["Delegated to", issue.agent ? `agent:${issue.agent}` : undefined],
    ["Being worked on by", ws.isLeaseActive(issue) ? `${issue.claimedBy} (until ${issue.leaseUntil})` : undefined],
    ["Links", issue.links.map((l) => parseLink(l).url).join(" · ") || undefined],
  ];
  for (const [k, v] of meta) if (v) out.push(`- **${k}:** ${v}`);

  const cl = checklistProgress(issue.description);
  out.push("", "## Description", "", issue.description || "_No description._");
  if (cl.total) out.push("", `_Checklist: ${cl.done}/${cl.total} done. Tick items with \`sublinear set ${issue.id} --check <n>\` as you go._`);

  if (project) {
    out.push("", `## Project: ${project.name}`, "");
    for (const l of project.links) out.push(linkLine(l));
    if (project.links.length && project.notes) out.push("");
    out.push(project.notes ? truncate(project.notes, MAX_PROJECT_NOTES_CHARS) : "_No project notes._");
    for (const a of ws.ancestors(project.slug)) {
      if (!a.notes && !a.links.length) continue;
      out.push("", `## Part of: ${a.name}`, "");
      for (const l of a.links) out.push(linkLine(l));
      if (a.links.length && a.notes) out.push("");
      if (a.notes) out.push(truncate(a.notes, MAX_ANCESTOR_NOTES_CHARS));
    }
    out.push("", `_Everything about the project: \`sublinear show ${project.slug} --full\`._`);
  }

  out.push(
    ...(await linkedNotes(ws, [issue.description, ...issue.comments.map((c) => c.body), project?.notes ?? ""].join("\n"), opts.resolve)),
  );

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
    "## How to work on it",
    "",
    `1. \`sublinear start ${issue.id}\` before you begin (marks it In Progress; other agents leave it alone).`,
    `2. Post progress or questions with \`sublinear comment ${issue.id} "…"\`. If you need a decision, ask and stop.`,
    `3. Put drafts and write-ups in vault notes and [[link]] them; tick checklist items with \`sublinear set ${issue.id} --check <n>\`.`,
    `4. Finish with \`sublinear done ${issue.id} --summary "what you did + where the output is"\`.`,
    `   That hands it back In Review. Don't mark it Done yourself unless told to.`,
    `5. Found more work? \`sublinear add "title" +${issue.project ?? "project"}\` instead of expanding scope.`,
  );
  return out.join("\n");
}

export interface ProjectContextOpts {
  resolve?: LinkResolver;
  /** Every issue (closed too) with descriptions and recent comments. */
  full?: boolean;
  /** Max issues written out in full mode (default 50). */
  limit?: number;
}

const FULL_DESC_CHARS = 1500;
const FULL_CLOSED_DESC_CHARS = 400;
const FULL_COMMENT_CHARS = 500;
const FULL_COMMENTS = 3;

/** The issues a project briefing covers: open ones, or everything in full mode (open first). */
export function projectIssues(ws: Workspace, slug: string, opts: Pick<ProjectContextOpts, "full" | "limit"> = {}): { issues: Issue[]; total: number } {
  const all = ws.query({ project: slug });
  const open = all.filter((i) => !ws.isClosed(i));
  if (!opts.full) return { issues: open, total: open.length };
  const closed = all.filter((i) => ws.isClosed(i)).sort((a, b) => (b.completedAt ?? b.updated).localeCompare(a.completedAt ?? a.updated));
  return { issues: [...open, ...closed].slice(0, Math.max(0, opts.limit ?? 50)), total: all.length };
}

/** Everything about a project, as markdown for an agent or a human. */
export async function buildProjectContext(ws: Workspace, ref: string, opts: ProjectContextOpts = {}): Promise<string> {
  const p = ws.project(ws.resolveProject(ref))!;
  const now = ws.now();
  const parents = ws.ancestors(p.slug);
  const subs = ws.children(p.slug);
  const out: string[] = [`# ${p.name}`, ""];
  const meta: [string, string | undefined][] = [
    ["Slug", p.slug],
    ["Status", p.status],
    ["Part of", parents.map((a) => `${a.name} (${a.slug})`).join(" › ") || undefined],
    ["Target", p.target ? `${p.target} (${dueLabel(p.target, now)})` : undefined],
    ["Sub-projects", subs.map((s) => `${s.name} (${s.slug})`).join(", ") || undefined],
    ["File", p.path],
  ];
  for (const [k, v] of meta) if (v) out.push(`- **${k}:** ${v}`);
  out.push("", "## Links", "");
  if (p.links.length) for (const l of p.links) out.push(linkLine(l));
  else out.push(`_None yet. Add one with \`sublinear project ${p.slug} --link <url> --title "…"\`._`);
  out.push("", "## Notes", "", p.notes || `_Empty. Add one with \`sublinear project ${p.slug} --note "…"\`._`);
  out.push(...(await linkedNotes(ws, p.notes, opts.resolve)));

  const c = ws.counts(p.slug);
  const { issues, total } = projectIssues(ws, p.slug, opts);
  const showProject = (i: Issue) => (i.project && i.project !== p.slug ? ` · ${ws.project(i.project)?.name ?? i.project}` : "");

  if (!opts.full) {
    out.push("", `## Open issues (${c.open} open · ${c.done} done)`, "");
    for (const i of issues) out.push(`- ${i.id} [${i.status}] ${i.important ? "★ " : ""}${i.title}${i.due ? ` — due ${i.due}` : ""}${showProject(i)}`);
    if (!issues.length) out.push("_None._");
    out.push("", `_Every issue with descriptions and comments: \`sublinear show ${p.slug} --full\`._`);
    return out.join("\n");
  }

  out.push("", `## Issues (${c.open} open · ${c.done} done)`, "");
  if (!issues.length) out.push("_None._");
  let closedHeading = false;
  for (const i of issues) {
    const closed = ws.isClosed(i);
    if (closed && !closedHeading) {
      out.push("## Closed issues", "");
      closedHeading = true;
    }
    out.push(...fullIssue(ws, i, p.slug, closed), "");
  }
  if (total > issues.length) {
    const more = total - issues.length;
    out.push(`_…and ${more} more issue${more === 1 ? "" : "s"} not shown. Raise the limit with \`--limit ${total}\` (MCP: \`limit: ${total}\`)._`);
  }
  return out.join("\n").trimEnd();
}

function fullIssue(ws: Workspace, i: Issue, scope: string, closed: boolean): string[] {
  const now = ws.now();
  const facts = [
    i.status,
    i.important ? "★ important" : undefined,
    i.project && i.project !== scope ? `in ${ws.project(i.project)?.name ?? i.project}` : undefined,
    i.week ? `week ${i.week}${i.week === ws.currentWeek() ? " (this week)" : ""}` : undefined,
    i.due && !closed ? `due ${i.due} (${dueLabel(i.due, now)})` : undefined,
    closed && i.completedAt ? `closed ${i.completedAt.slice(0, 10)}` : undefined,
    i.labels.length ? i.labels.map((l) => `#${l}`).join(" ") : undefined,
    i.agent ? `delegated to ${i.agent}` : undefined,
    ws.isLeaseActive(i) ? `being worked on by ${i.claimedBy}` : undefined,
  ].filter(Boolean);
  const out = [`### ${i.id} · ${i.title}`, "", facts.join(" · ")];
  const cl = checklistProgress(i.description);
  const rel = [
    cl.total ? `checklist ${cl.done}/${cl.total}` : "",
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
    `Start by running \`sublinear show ${issue.id}\` (or the sublinear_get MCP tool) to read the full brief, ` +
    `then \`sublinear start ${issue.id}\`. Follow the steps at the end of the brief, ` +
    `and finish with \`sublinear done ${issue.id} --summary "…"\`.`
  );
}

