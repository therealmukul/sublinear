import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type { ActivityEntry, Comment, Issue, Priority, Project, Workstream } from "./types";

/**
 * Issue file format:
 *
 *   ---
 *   id: SL-12
 *   status: In Progress
 *   priority: 2
 *   assignee: agent:claude
 *   labels: [bug]
 *   ...
 *   ---
 *   # Fix login redirect loop
 *
 *   Description in plain markdown. [[Wikilinks]] to other notes are
 *   resolved and handed to agents as context.
 *
 *   - [ ] Acceptance criteria checkboxes are tracked as progress
 *
 *   ## Comments
 *
 *   ### mukul · 2026-12-08T10:00:00.000Z
 *   Can you also handle the expired-token case?
 *
 *   ## Activity
 *
 *   - 2026-12-08T10:00:00.000Z · agent:claude · Status Todo → In Progress
 */

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export function splitFrontmatter(text: string): { data: Record<string, unknown>; body: string } {
  const m = text.match(FM_RE);
  if (!m) return { data: {}, body: text };
  let data: Record<string, unknown> = {};
  try {
    const parsed = parseYaml(m[1]);
    if (parsed && typeof parsed === "object") data = parsed as Record<string, unknown>;
  } catch {
    // Malformed YAML — treat as empty so a single bad file never breaks the board.
  }
  return { data, body: text.slice(m[0].length) };
}

export function joinFrontmatter(data: Record<string, unknown>, body: string): string {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v) && v.length === 0 && !ALWAYS_LIST.has(k)) continue;
    clean[k] = v;
  }
  const yaml = stringifyYaml(clean, { lineWidth: 0, flowCollectionPadding: false }).trimEnd();
  return `---\n${yaml}\n---\n${body.startsWith("\n") ? body : "\n" + body}`;
}

const ALWAYS_LIST = new Set(["labels"]);

const KNOWN_KEYS = new Set([
  "id", "title", "status", "priority", "assignee", "labels", "project", "workstream", "cycle", "parent",
  "blocked_by", "estimate", "due", "links", "pr", "created", "updated", "created_by",
  "completed_at", "claimed_by", "lease_until", "tags",
]);

const str = (v: unknown): string | undefined =>
  v === undefined || v === null || v === "" ? undefined : String(v);

const list = (v: unknown): string[] => {
  if (v === undefined || v === null || v === "") return [];
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  return String(v).split(",").map((s) => s.trim()).filter(Boolean);
};

function toPriority(v: unknown): Priority {
  if (typeof v === "string") {
    const s = v.toLowerCase().trim();
    const named: Record<string, Priority> = { urgent: 1, high: 2, medium: 3, low: 4, none: 0 };
    if (s in named) return named[s];
  }
  const n = Number(v);
  return (n >= 0 && n <= 4 ? Math.round(n) : 0) as Priority;
}

/** Normalise a date-ish frontmatter value (YAML may hand us a Date). */
const isoish = (v: unknown): string | undefined =>
  v instanceof Date ? v.toISOString() : str(v);

/** A calendar day (YYYY-MM-DD), however YAML or a human wrote it. */
const day = (v: unknown): string | undefined => {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = str(v);
  return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : s;
};

const COMMENTS_HEADING = "## Comments";
const ACTIVITY_HEADING = "## Activity";

function findHeadingLine(lines: string[], heading: string, before = lines.length): number {
  for (let i = before - 1; i >= 0; i--) if (lines[i].trim() === heading) return i;
  return -1;
}

export function parseIssue(text: string, path: string): Issue {
  const { data, body } = splitFrontmatter(text);
  const lines = body.split(/\r?\n/);

  const actIdx = findHeadingLine(lines, ACTIVITY_HEADING);
  const comIdx = findHeadingLine(lines, COMMENTS_HEADING, actIdx === -1 ? lines.length : actIdx);
  const descEnd = comIdx !== -1 ? comIdx : actIdx !== -1 ? actIdx : lines.length;

  let descLines = lines.slice(0, descEnd);
  // Drop leading blanks + an H1 title line.
  while (descLines.length && descLines[0].trim() === "") descLines.shift();
  let h1: string | undefined;
  if (descLines.length && /^# (?!#)/.test(descLines[0])) {
    h1 = descLines[0].slice(2).trim();
    descLines.shift();
  }
  const description = descLines.join("\n").trim();

  const comments: Comment[] = [];
  if (comIdx !== -1) {
    const end = actIdx !== -1 && actIdx > comIdx ? actIdx : lines.length;
    let cur: Comment | null = null;
    const buf: string[] = [];
    const flush = () => {
      if (cur) {
        cur.body = buf.join("\n").trim();
        comments.push(cur);
      }
      buf.length = 0;
    };
    for (const line of lines.slice(comIdx + 1, end)) {
      const m = line.match(/^### (.+?) · (\S+)\s*$/);
      if (m) {
        flush();
        cur = { author: m[1].trim(), at: m[2], body: "" };
      } else if (cur) buf.push(line);
    }
    flush();
  }

  const activity: ActivityEntry[] = [];
  if (actIdx !== -1) {
    for (const line of lines.slice(actIdx + 1)) {
      const m = line.match(/^- (\S+) · (.+?) · (.*)$/);
      if (m) activity.push({ at: m[1], actor: m[2], text: m[3] });
    }
  }

  const fileId = path.split("/").pop()!.replace(/\.md$/, "");
  const id = str(data.id) ?? fileId;
  const number = Number(id.split("-").pop()) || 0;

  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) if (!KNOWN_KEYS.has(k)) extra[k] = v;

  const estimate = data.estimate === undefined || data.estimate === null || data.estimate === ""
    ? undefined : Number(data.estimate);

  return {
    id,
    number,
    title: h1 ?? str(data.title) ?? id,
    status: str(data.status) ?? "Backlog",
    priority: toPriority(data.priority),
    assignee: str(data.assignee),
    labels: [...list(data.labels), ...list(data.tags)].filter((v, i, a) => a.indexOf(v) === i),
    project: str(data.project),
    workstream: str(data.workstream),
    cycle: str(data.cycle),
    parent: str(data.parent),
    blockedBy: list(data.blocked_by),
    estimate: Number.isFinite(estimate) ? estimate : undefined,
    due: day(data.due),
    // `pr` is the pre-0.2 single-link field; fold it into links.
    links: [...list(data.links), ...list(data.pr)].filter((v, i, a) => a.indexOf(v) === i),
    created: isoish(data.created) ?? new Date(0).toISOString(),
    updated: isoish(data.updated) ?? isoish(data.created) ?? new Date(0).toISOString(),
    createdBy: str(data.created_by),
    completedAt: isoish(data.completed_at),
    claimedBy: str(data.claimed_by),
    leaseUntil: isoish(data.lease_until),
    description,
    comments,
    activity,
    extra,
    path,
  };
}

/** Keep comment bodies from being mistaken for new comment headings. */
const escapeCommentBody = (b: string) => b.replace(/^### (?=.+? · \S+\s*$)/gm, "#### ");

export function serializeIssue(issue: Issue): string {
  const data: Record<string, unknown> = {
    id: issue.id,
    title: issue.title,
    status: issue.status,
    priority: issue.priority,
    assignee: issue.assignee,
    labels: issue.labels,
    project: issue.project,
    workstream: issue.workstream,
    cycle: issue.cycle,
    due: issue.due,
    parent: issue.parent,
    blocked_by: issue.blockedBy,
    estimate: issue.estimate,
    links: issue.links,
    claimed_by: issue.claimedBy,
    lease_until: issue.leaseUntil,
    created: issue.created,
    updated: issue.updated,
    created_by: issue.createdBy,
    completed_at: issue.completedAt,
    ...issue.extra,
  };

  let body = `# ${issue.title}\n\n`;
  if (issue.description.trim()) body += issue.description.trim() + "\n";

  if (issue.comments.length) {
    body += `\n${COMMENTS_HEADING}\n`;
    for (const c of issue.comments) {
      body += `\n### ${c.author} · ${c.at}\n${escapeCommentBody(c.body.trim())}\n`;
    }
  }
  if (issue.activity.length) {
    body += `\n${ACTIVITY_HEADING}\n\n`;
    for (const a of issue.activity) body += `- ${a.at} · ${a.actor} · ${a.text.replace(/\n/g, " ")}\n`;
  }
  return joinFrontmatter(data, body);
}

function bodyWithTitle(body: string): { h1?: string; description: string } {
  let description = body.trim();
  const m = description.match(/^# (.+)\n?/);
  if (!m) return { description };
  return { h1: m[1].trim(), description: description.slice(m[0].length).trim() };
}

export const CONTEXT_HEADING = "## Context";

/** Split a project or workstream body at its `## Context` heading. */
function splitContext(body: string): { main: string; context: string } {
  const lines = body.split(/\r?\n/);
  const idx = lines.findIndex((l) => l.trim() === CONTEXT_HEADING);
  if (idx === -1) return { main: body, context: "" };
  return { main: lines.slice(0, idx).join("\n"), context: lines.slice(idx + 1).join("\n").trim() };
}

export function parseProject(text: string, path: string): Project {
  const { data, body } = splitFrontmatter(text);
  const slug = path.split("/").pop()!.replace(/\.md$/, "");
  const { main, context } = splitContext(body);
  const { h1, description } = bodyWithTitle(main);
  return {
    slug,
    name: str(data.name) ?? h1 ?? slug,
    status: (str(data.status) as Project["status"] | undefined) ?? "active",
    workstream: str(data.workstream),
    lead: str(data.lead),
    target: day(data.target),
    links: list(data.links),
    description,
    context,
    path,
  };
}

export function serializeProject(p: Project): string {
  return joinFrontmatter(
    { name: p.name, status: p.status, workstream: p.workstream, lead: p.lead, target: p.target, links: p.links },
    bodyWithContext(p.name, p.description, p.context),
  );
}

/**
 * Title, description, then `## Context`. The heading is always written so
 * there's an obvious place to dump notes when the file is opened in Obsidian.
 */
function bodyWithContext(name: string, description?: string, context?: string): string {
  const desc = description?.trim() ? description.trim() + "\n\n" : "";
  const ctx = context?.trim() ? `\n${context.trim()}\n` : "";
  return `# ${name}\n\n${desc}${CONTEXT_HEADING}\n${ctx}`;
}

export function parseWorkstream(text: string, path: string): Workstream {
  const { data, body } = splitFrontmatter(text);
  const slug = path.split("/").pop()!.replace(/\.md$/, "");
  const { main, context } = splitContext(body);
  const { h1, description } = bodyWithTitle(main);
  return {
    slug,
    name: str(data.name) ?? h1 ?? slug,
    status: (str(data.status) as Workstream["status"] | undefined) ?? "active",
    links: list(data.links),
    description,
    context,
    path,
  };
}

export function serializeWorkstream(w: Workstream): string {
  return joinFrontmatter({ name: w.name, status: w.status, links: w.links }, bodyWithContext(w.name, w.description, w.context));
}

/** Count `- [ ]` / `- [x]` checkboxes in the description (acceptance criteria). */
export function checklistProgress(markdown: string): { done: number; total: number } {
  let done = 0;
  let total = 0;
  for (const m of markdown.matchAll(/^\s*[-*] \[( |x|X)\] /gm)) {
    total++;
    if (m[1] !== " ") done++;
  }
  return { done, total };
}

/** Extract `[[wikilinks]]` (without alias / heading parts). */
export function extractWikilinks(markdown: string): string[] {
  const out = new Set<string>();
  for (const m of markdown.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)) out.add(m[1].trim());
  return [...out];
}
