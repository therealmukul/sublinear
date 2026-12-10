/**
 * Sublinear core model — a personal work manager for a developer juggling
 * several workstreams and projects at once.
 *
 *   Workstream  an ongoing area of responsibility ("Payments platform",
 *               "On-call", "Hiring"). No end date.
 *   Project     a finite effort with a target date, usually inside a
 *               workstream ("Migrate to Stripe v3").
 *   Issue       a unit of work. Belongs to a project and/or a workstream,
 *               can be planned into a weekly cycle and given a due date.
 *
 * Everything is plain Markdown with YAML frontmatter inside a vault folder
 * (default `Sublinear/`), so it stays greppable, diffable and readable by any
 * agent working in the vault — with or without Obsidian running.
 *
 *   Sublinear/
 *     sublinear.json             config (key prefix, statuses, labels, agents…)
 *     issues/SL-12.md           one file per issue
 *     projects/stripe-v3.md     one file per project (description, links, ## Context)
 *     workstreams/payments.md   one file per workstream (description, links, ## Context)
 */

export type StatusType = "backlog" | "unstarted" | "started" | "review" | "completed" | "canceled";

export interface StatusDef {
  name: string;
  type: StatusType;
  color: string;
}

/** Linear's priority scale: 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
export type Priority = 0 | 1 | 2 | 3 | 4;

export const PRIORITY_LABELS: Record<Priority, string> = {
  0: "No priority",
  1: "Urgent",
  2: "High",
  3: "Medium",
  4: "Low",
};

export interface LabelDef {
  name: string;
  color: string;
}

export interface AgentDef {
  /** Stable handle, e.g. `claude`. Referenced as `agent:claude` in assignee. */
  id: string;
  name: string;
  /** Shell command template used by "Copy launch command"; `{prompt}` is replaced. */
  command?: string;
}

export interface WorkspaceConfig {
  version: 1;
  /** Issue key prefix, e.g. `SL` → SL-1, SL-2. */
  key: string;
  statuses: StatusDef[];
  labels: LabelDef[];
  agents: AgentDef[];
  /** Human members, e.g. `mukul`. Referenced as plain names in assignee. */
  members: string[];
  /** Minutes an agent claim stays valid without a heartbeat. */
  leaseMinutes: number;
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
  priority: Priority;
  /** `mukul`, `agent:claude`, or empty */
  assignee?: string;
  labels: string[];
  project?: string;
  /** Weekly cycle, e.g. `2026-W50` (ISO week). */
  cycle?: string;
  parent?: string;
  blockedBy: string[];
  estimate?: number;
  /** YYYY-MM-DD */
  due?: string;
  created: string;
  updated: string;
  createdBy?: string;
  completedAt?: string;
  /** Workstream slug. If empty, the project's workstream applies. */
  workstream?: string;
  /** Related URLs: tickets in the company tracker, PRs, docs, Slack threads. */
  links: string[];
  /** Agent claim (a lease) — who is actively working right now. */
  claimedBy?: string;
  leaseUntil?: string;
  /** Free-form markdown description (everything before `## Comments`). */
  description: string;
  comments: Comment[];
  activity: ActivityEntry[];
  /** Any frontmatter keys we don't know about, preserved round-trip. */
  extra: Record<string, unknown>;
  /** Workspace-relative path, e.g. `issues/SL-12.md`. */
  path: string;
}

export type ProjectStatus = "planned" | "active" | "paused" | "completed" | "canceled";

export interface Project {
  slug: string;
  name: string;
  status: ProjectStatus;
  workstream?: string;
  lead?: string;
  /** Target date, YYYY-MM-DD. */
  target?: string;
  /** Docs, sheets, tickets, threads: bare URLs or `[Title](url)`. */
  links: string[];
  description: string;
  /**
   * Free-form context space: notes, pasted snippets, decisions, anything
   * related to the project. Everything under `## Context` in the project file.
   */
  context: string;
  path: string;
}

export interface Workstream {
  slug: string;
  name: string;
  status: "active" | "paused" | "archived";
  /** Docs, dashboards, runbooks, channels: bare URLs or `[Title](url)`. */
  links: string[];
  description: string;
  /** Free-form context space: everything under `## Context` in the file. */
  context: string;
  path: string;
}

export interface IssueFilter {
  status?: string[];
  statusType?: StatusType[];
  assignee?: string[];
  label?: string[];
  project?: string;
  /** Matches the issue's own workstream or its project's. */
  workstream?: string;
  /** A cycle id, or `current` / `next`. */
  cycle?: string;
  /** Only issues due on or before this date (YYYY-MM-DD, or loose: today, fri, +7d). */
  dueBefore?: string;
  parent?: string;
  priority?: Priority[];
  text?: string;
  /** Only issues whose blockers are all completed/canceled. */
  unblocked?: boolean;
  includeArchived?: boolean;
}

export const DEFAULT_CONFIG: WorkspaceConfig = {
  version: 1,
  key: "SL",
  statuses: [
    { name: "Backlog", type: "backlog", color: "#95a2b3" },
    { name: "Todo", type: "unstarted", color: "#e2e2e2" },
    { name: "In Progress", type: "started", color: "#f2c94c" },
    { name: "In Review", type: "review", color: "#5e6ad2" },
    { name: "Done", type: "completed", color: "#4cb782" },
    { name: "Canceled", type: "canceled", color: "#95a2b3" },
  ],
  labels: [
    { name: "bug", color: "#e5484d" },
    { name: "feature", color: "#bb87fc" },
    { name: "improvement", color: "#4ea7fc" },
    { name: "chore", color: "#95a2b3" },
    { name: "docs", color: "#26b5ce" },
    { name: "review", color: "#5e6ad2" },
    { name: "meeting", color: "#f2994a" },
    { name: "oncall", color: "#eb5757" },
  ],
  agents: [
    { id: "claude", name: "Claude Code", command: "claude {prompt}" },
    { id: "codex", name: "Codex", command: "codex {prompt}" },
  ],
  members: [],
  leaseMinutes: 30,
};
