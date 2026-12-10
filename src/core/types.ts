/**
 * Sublinear core model: a personal work manager for one developer juggling
 * several projects at once, with AI agents as helpers.
 *
 *   Project   anything you work on: an ongoing area ("Payments", "On-call")
 *             or a finite effort with a target date ("Stripe v3 migration").
 *             Projects can nest one level or more via `parent`.
 *   Issue     a unit of work in a project. Planned into a week and/or given a
 *             due date. An issue with no week is in the backlog.
 *
 * Everything is plain Markdown with YAML frontmatter inside a vault folder
 * (default `Sublinear/`), readable by any agent, with or without Obsidian:
 *
 *   Sublinear/
 *     sublinear.json            config (issue key, labels, agents)
 *     issues/SL-12.md           one file per issue
 *     projects/stripe-v3.md     one file per project; its body is free-form notes
 *     workstreams/*.md          (legacy, read as projects)
 */

export type StatusType = "todo" | "doing" | "review" | "done" | "canceled";

export interface StatusDef {
  name: string;
  type: StatusType;
  color: string;
}

/** The workflow is fixed. Backlog isn't a status: it's a Todo with no week. */
export const STATUSES: StatusDef[] = [
  { name: "Todo", type: "todo", color: "#a0a8b5" },
  { name: "In Progress", type: "doing", color: "#f2c94c" },
  { name: "In Review", type: "review", color: "#5e6ad2" },
  { name: "Done", type: "done", color: "#4cb782" },
  { name: "Canceled", type: "canceled", color: "#95a2b3" },
];

export const OPEN_TYPES: StatusType[] = ["todo", "doing", "review"];

export interface LabelDef {
  name: string;
  color: string;
}

export interface AgentDef {
  /** Stable handle, e.g. `claude`. Shows up as `agent:claude` in logs. */
  id: string;
  name: string;
  /** Optional launch command; `{prompt}` is replaced. Default: `<id> {prompt}`. */
  command?: string;
}

export interface WorkspaceConfig {
  version: 2;
  /** Issue key prefix, e.g. `SL` → SL-1, SL-2. */
  key: string;
  labels: LabelDef[];
  agents: AgentDef[];
}

export interface Comment {
  author: string;
  at: string;
  body: string;
}

export interface ActivityEntry {
  at: string;
  actor: string;
  text: string;
}

export interface Issue {
  /** e.g. `SL-12` */
  id: string;
  number: number;
  title: string;
  status: string;
  important: boolean;
  project?: string;
  /** ISO week the issue is planned into, e.g. `2026-W50`. None = backlog. */
  week?: string;
  /** YYYY-MM-DD */
  due?: string;
  labels: string[];
  /** Delegated to this agent (bare id, e.g. `claude`). */
  agent?: string;
  /** Tickets, PRs, docs, threads: bare URLs or `[Title](url)`. */
  links: string[];
  /** Live agent claim: who is working on it right now, and until when. */
  claimedBy?: string;
  leaseUntil?: string;
  created: string;
  updated: string;
  createdBy?: string;
  completedAt?: string;
  /** Markdown description (everything before `## Comments`). */
  description: string;
  comments: Comment[];
  activity: ActivityEntry[];
  /** Frontmatter keys we don't use, preserved round-trip. */
  extra: Record<string, unknown>;
  /** Workspace-relative path, e.g. `issues/SL-12.md`. */
  path: string;
}

export type ProjectStatus = "active" | "paused" | "done";

export interface Project {
  slug: string;
  name: string;
  status: ProjectStatus;
  /** Parent project slug: e.g. a "Payments" area containing "Stripe v3". */
  parent?: string;
  /** Target date, YYYY-MM-DD. Projects without one are ongoing areas. */
  target?: string;
  /** Docs, sheets, dashboards, channels: bare URLs or `[Title](url)`. */
  links: string[];
  /**
   * The project's free-form space: goals, notes, decisions, pasted snippets.
   * Everything in the file below its `# Title`. Agents read it as background.
   */
  notes: string;
  /** Who changed what: settings, links, notes. Kept in a trailing `## Activity` list. */
  activity: ActivityEntry[];
  /** Frontmatter keys we don't use, preserved round-trip. */
  extra: Record<string, unknown>;
  path: string;
}

export interface IssueFilter {
  status?: string[];
  statusType?: StatusType[];
  /** Project slug; includes its sub-projects. */
  project?: string;
  /** A week id, or `this` / `next` / `+2`. */
  week?: string;
  /** Only issues with no week (and still Todo). */
  backlog?: boolean;
  /** Only issues due on or before this date (YYYY-MM-DD, or loose: today, fri, +7d). */
  dueBefore?: string;
  label?: string[];
  /** Delegated agent id, or `none`. */
  agent?: string;
  important?: boolean;
  text?: string;
}

export const DEFAULT_CONFIG: WorkspaceConfig = {
  version: 2,
  key: "SL",
  labels: [
    { name: "bug", color: "#e5484d" },
    { name: "docs", color: "#26b5ce" },
    { name: "review", color: "#5e6ad2" },
    { name: "meeting", color: "#f2994a" },
    { name: "oncall", color: "#eb5757" },
  ],
  agents: [
    { id: "claude", name: "Claude Code", command: "claude {prompt}" },
    { id: "codex", name: "Codex", command: "codex {prompt}" },
  ],
};

/** How long an agent's claim lasts; any change the agent makes renews it. */
export const LEASE_MINUTES = 30;
