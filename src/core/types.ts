/**
 * Taskline core model.
 *
 * Everything is stored as plain Markdown with YAML frontmatter inside a folder
 * of the vault (default `Taskline/`). That keeps the data greppable, diffable,
 * git-friendly and readable by any coding agent, with or without Obsidian.
 *
 *   Taskline/
 *     taskline.json          workspace config (key prefix, statuses, labels…)
 *     issues/TL-12.md        one file per issue
 *     projects/web-app.md    one file per project (optional)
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
  /** Issue key prefix, e.g. `TL` → TL-1, TL-2. */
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
  /** e.g. `TL-12` */
  id: string;
  number: number;
  title: string;
  status: string;
  priority: Priority;
  /** `mukul`, `agent:claude`, or empty */
  assignee?: string;
  labels: string[];
  project?: string;
  cycle?: string;
  parent?: string;
  blockedBy: string[];
  estimate?: number;
  due?: string;
  branch?: string;
  pr?: string;
  created: string;
  updated: string;
  createdBy?: string;
  completedAt?: string;
  /** Agent claim (a lease) — who is actively working right now. */
  claimedBy?: string;
  leaseUntil?: string;
  /** Free-form markdown description (everything before `## Comments`). */
  description: string;
  comments: Comment[];
  activity: ActivityEntry[];
  /** Any frontmatter keys we don't know about, preserved round-trip. */
  extra: Record<string, unknown>;
  /** Workspace-relative path, e.g. `issues/TL-12.md`. */
  path: string;
}

export interface Project {
  slug: string;
  name: string;
  status: "planned" | "active" | "paused" | "completed" | "canceled";
  lead?: string;
  /** Absolute path of the code repo this project tracks. */
  repo?: string;
  target?: string;
  description: string;
  path: string;
}

export interface IssueFilter {
  status?: string[];
  statusType?: StatusType[];
  assignee?: string[];
  label?: string[];
  project?: string;
  parent?: string;
  priority?: Priority[];
  text?: string;
  /** Only issues whose blockers are all completed/canceled. */
  unblocked?: boolean;
  includeArchived?: boolean;
}

export const DEFAULT_CONFIG: WorkspaceConfig = {
  version: 1,
  key: "TL",
  statuses: [
    { name: "Backlog", type: "backlog", color: "#95a2b3" },
    { name: "Todo", type: "unstarted", color: "#e2e2e2" },
    { name: "In Progress", type: "started", color: "#f2c94c" },
    { name: "In Review", type: "review", color: "#5e6ad2" },
    { name: "Done", type: "completed", color: "#4cb782" },
    { name: "Canceled", type: "canceled", color: "#95a2b3" },
  ],
  labels: [
    { name: "bug", color: "#eb5757" },
    { name: "feature", color: "#bb87fc" },
    { name: "improvement", color: "#4ea7fc" },
    { name: "chore", color: "#95a2b3" },
    { name: "docs", color: "#26b5ce" },
  ],
  agents: [
    { id: "claude", name: "Claude Code", command: "claude {prompt}" },
    { id: "codex", name: "Codex", command: "codex {prompt}" },
  ],
  members: [],
  leaseMinutes: 30,
};
