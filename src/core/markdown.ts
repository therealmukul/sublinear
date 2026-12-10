import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { STATUSES, type ActivityEntry, type Comment, type Issue, type Project, type ProjectStatus } from "./types";

/**
 * Issue file format:
 *
 *   ---
 *   id: SL-12
 *   status: In Progress
 *   important: true
 *   project: stripe-v3
 *   week: 2026-W50
 *   due: 2026-12-11
 *   agent: claude
 *   ...
 *   ---
 *   # Write the cutover plan
 *
 *   Description in plain markdown. [[Wikilinks]] to other notes are
 *   resolved and handed to agents as context.
 *
 *   - [ ] Checklist items are tracked as progress
 *
 *   ## Comments
 *
 *   ### mukul · 2026-12-08T10:00:00.000Z
 *   Can you also handle the expired-token case?
 *
 *   ## Activity
 *
 *   - 2026-12-08T10:00:00.000Z · agent:claude · Status Todo → In Progress
 *
 * Older files (`cycle`, numeric `priority`, `workstream`, `Backlog` status,
 * `assignee: agent:x`) are read transparently and written back in this form.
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
    // Malformed YAML: treat as empty so a single bad file never breaks the list.
  }
  return { data, body: text.slice(m[0].length) };
}

export function joinFrontmatter(data: Record<string, unknown>, body: string): string {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v) && v.length === 0) continue;
    clean[k] = v;
  }
  const yaml = stringifyYaml(clean, { lineWidth: 0, flowCollectionPadding: false }).trimEnd();
  return `---\n${yaml}\n---\n${body.startsWith("\n") ? body : "\n" + body}`;
}

/** Keys the issue model owns (current and legacy). Everything else goes to `extra`. */
const ISSUE_KEYS = new Set([
  "id", "title", "status", "important", "project", "week", "due", "labels", "agent", "links",
  "claimed_by", "lease_until", "created", "updated", "created_by", "completed_at",
  // legacy, folded into the fields above
  "cycle", "priority", "workstream", "tags", "pr",
]);

const PROJECT_KEYS = new Set(["name", "status", "parent", "target", "links", "workstream"]);

const str = (v: unknown): string | undefined =>
  v === undefined || v === null || v === "" ? undefined : String(v);

const list = (v: unknown): string[] => {
  if (v === undefined || v === null || v === "") return [];
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  return String(v).split(",").map((s) => s.trim()).filter(Boolean);
};

const uniq = (xs: string[]) => xs.filter((v, i, a) => a.indexOf(v) === i);

/** Normalise a date-ish frontmatter value (YAML may hand us a Date). */
const isoish = (v: unknown): string | undefined => (v instanceof Date ? v.toISOString() : str(v));

/** A calendar day (YYYY-MM-DD), however YAML or a human wrote it. */
const day = (v: unknown): string | undefined => {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = str(v);
  return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : s;
};

/** Map any status name (including old configurable ones) onto the fixed workflow. */
export function normaliseStatus(v: unknown): string {
  const s = (str(v) ?? "Todo").toLowerCase().replace(/[-_]/g, " ").trim();
  const exact = STATUSES.find((x) => x.name.toLowerCase() === s);
  if (exact) return exact.name;
  if (["backlog", "todo", "to do", "ready", "unstarted", "triage"].includes(s)) return "Todo";
  if (["started", "doing", "wip", "active", "in progress", "progress"].includes(s)) return "In Progress";
  if (["review", "in review", "reviewing", "pr"].includes(s)) return "In Review";
  if (["done", "complete", "completed", "closed", "finished"].includes(s)) return "Done";
  if (["canceled", "cancelled", "wontfix", "won't do", "dropped"].includes(s)) return "Canceled";
  return "Todo";
}

/** Legacy numeric/word priorities: urgent and high become "important". */
function legacyImportant(v: unknown): boolean {
  if (v === undefined || v === null || v === "") return false;
  const s = String(v).toLowerCase().trim();
  return s === "1" || s === "2" || s === "urgent" || s === "high";
}

const bool = (v: unknown) => v === true || String(v).toLowerCase() === "true" || v === 1;

const COMMENTS_HEADING = "## Comments";
const ACTIVITY_HEADING = "## Activity";

const ACTIVITY_LINE = /^- (\S+) · (.+?) · (.*)$/;

function parseActivityLines(lines: string[]): ActivityEntry[] {
  const out: ActivityEntry[] = [];
  for (const line of lines) {
    const m = line.match(ACTIVITY_LINE);
    if (m) out.push({ at: m[1], actor: m[2], text: m[3] });
  }
  return out;
}

function activitySection(activity: ActivityEntry[]): string {
  if (!activity.length) return "";
  return `\n${ACTIVITY_HEADING}\n\n` + activity.map((a) => `- ${a.at} · ${a.actor} · ${a.text.replace(/\n/g, " ")}\n`).join("");
}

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

  const descLines = lines.slice(0, descEnd);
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

  const activity = actIdx === -1 ? [] : parseActivityLines(lines.slice(actIdx + 1));

  const fileId = path.split("/").pop()!.replace(/\.md$/, "");
  const id = str(data.id) ?? fileId;
  const number = Number(id.split("-").pop()) || 0;

  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) if (!ISSUE_KEYS.has(k)) extra[k] = v;

  // Legacy `assignee: agent:claude` means delegated; a human assignee is just kept.
  let agent = str(data.agent)?.replace(/^agent:/, "");
  const assignee = str(extra.assignee);
  if (!agent && assignee?.startsWith("agent:")) {
    agent = assignee.slice(6);
    delete extra.assignee;
  }

  return {
    id,
    number,
    title: h1 ?? str(data.title) ?? id,
    status: normaliseStatus(data.status),
    important: data.important !== undefined ? bool(data.important) : legacyImportant(data.priority),
    // Legacy issues filed directly under a workstream: workstreams are projects now.
    project: str(data.project) ?? str(data.workstream),
    week: str(data.week) ?? str(data.cycle),
    due: day(data.due),
    labels: uniq([...list(data.labels), ...list(data.tags)]),
    agent,
    // `pr` is the pre-0.2 single-link field; fold it into links.
    links: uniq([...list(data.links), ...list(data.pr)]),
    claimedBy: str(data.claimed_by),
    leaseUntil: isoish(data.lease_until),
    created: isoish(data.created) ?? new Date(0).toISOString(),
    updated: isoish(data.updated) ?? isoish(data.created) ?? new Date(0).toISOString(),
    createdBy: str(data.created_by),
    completedAt: isoish(data.completed_at),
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
    important: issue.important || undefined,
    project: issue.project,
    week: issue.week,
    due: issue.due,
    labels: issue.labels,
    agent: issue.agent,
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
    for (const c of issue.comments) body += `\n### ${c.author} · ${c.at}\n${escapeCommentBody(c.body.trim())}\n`;
  }
  body += activitySection(issue.activity);
  return joinFrontmatter(data, body);
}

function projectStatus(v: unknown): ProjectStatus {
  const s = (str(v) ?? "active").toLowerCase();
  if (s === "paused") return "paused";
  if (["done", "completed", "canceled", "cancelled", "archived"].includes(s)) return "done";
  return "active";
}

/**
 * Project file: frontmatter (`name`, `status`, `parent`, `target`, `links`)
 * and a free-form body. Everything below the `# Title` is the project's notes,
 * except a trailing `## Activity` list of changes. Legacy `workstream:` is
 * read as `parent:`.
 */
export function parseProject(text: string, path: string): Project {
  const { data, body } = splitFrontmatter(text);
  const slug = path.split("/").pop()!.replace(/\.md$/, "");
  // A trailing "## Activity" section holding only activity lines is the log;
  // anything else under that heading is someone's notes and stays notes.
  const lines = body.split(/\r?\n/);
  const actIdx = findHeadingLine(lines, ACTIVITY_HEADING);
  let activity: ActivityEntry[] = [];
  let rest = body;
  if (actIdx !== -1) {
    const tail = lines.slice(actIdx + 1).filter((l) => l.trim());
    if (tail.length && tail.every((l) => ACTIVITY_LINE.test(l))) {
      activity = parseActivityLines(tail);
      rest = lines.slice(0, actIdx).join("\n");
    }
  }
  let notes = rest.trim();
  let h1: string | undefined;
  const m = notes.match(/^# (.+)(\r?\n|$)/);
  if (m) {
    h1 = m[1].trim();
    notes = notes.slice(m[0].length).trim();
  }
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) if (!PROJECT_KEYS.has(k)) extra[k] = v;
  return {
    slug,
    name: str(data.name) ?? h1 ?? slug,
    status: projectStatus(data.status),
    parent: str(data.parent) ?? str(data.workstream),
    target: day(data.target),
    links: list(data.links),
    notes,
    activity,
    extra,
    path,
  };
}

export function serializeProject(p: Project): string {
  return joinFrontmatter(
    { name: p.name, status: p.status === "active" ? undefined : p.status, parent: p.parent, target: p.target, links: p.links, ...p.extra },
    `# ${p.name}\n\n${p.notes.trim() ? p.notes.trim() + "\n" : ""}${activitySection(p.activity)}`,
  );
}

/** The first line of prose in a project's notes, for one-line summaries. */
export function summaryOf(notes: string): string {
  for (const line of notes.split("\n")) {
    const t = line.trim();
    if (t && !t.startsWith("#") && !t.startsWith("---")) return t.replace(/^[-*]\s+/, "");
  }
  return "";
}

/** Count `- [ ]` / `- [x]` checkboxes in the description. */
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
