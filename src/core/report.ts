import { cycleLabel, cycleOf, dueLabel, parseDue, parseSince, ymd } from "./dates";
import type { Workspace } from "./store";
import type { Issue } from "./types";

/**
 * Turn the tracker into status updates: a standup (since yesterday) or a
 * weekly/period report grouped by workstream → project. Output is plain
 * markdown an agent can polish, paste into Slack, or save as a note.
 */
export interface ReportOptions {
  /** Lower bound: `yesterday`, `7d`, `monday`, `2026-12-01`… */
  since: string;
  workstream?: string;
  /** Standups are terse: done / doing / next / blocked, no grouping. */
  style?: "standup" | "weekly";
}

export interface ReportData {
  since: string;
  until: string;
  completed: Issue[];
  inProgress: Issue[];
  next: Issue[];
  blocked: Issue[];
  overdue: Issue[];
  created: Issue[];
}

/** Credit agents: whoever last changed the status if that was an agent, else an agent assignee. */
/** "due tomorrow", "due Fri", "due 2d overdue" → read naturally mid-sentence. */
const due = (d: string, now: Date) => {
  const l = dueLabel(d, now);
  return l.endsWith("overdue") ? l : `due ${l === "Today" || l === "Tomorrow" ? l.toLowerCase() : l}`;
};

const byAgent = (i: Issue) => {
  const mover = [...i.activity].reverse().find((a) => a.text.startsWith("Status"))?.actor;
  const who = mover?.startsWith("agent:") ? mover : i.assignee?.startsWith("agent:") ? i.assignee : undefined;
  return who ? ` _(by ${who.slice(6)})_` : "";
};

export function reportData(ws: Workspace, opts: ReportOptions): ReportData {
  const now = ws.now();
  const since = parseSince(opts.since, now);
  const scope = (i: Issue) => !opts.workstream || ws.workstreamOf(i) === opts.workstream;
  const all = ws.all().filter(scope);
  const open = all.filter((i) => !ws.isClosed(i));
  const cur = cycleOf(now);
  const today = ymd(now);
  const weekOut = parseDue("+7d", now);
  return {
    since,
    until: now.toISOString(),
    completed: ws
      .sort(all.filter((i) => ws.statusType(i.status) === "completed" && (i.completedAt ?? "") >= since))
      .sort((a, b) => (a.completedAt ?? "").localeCompare(b.completedAt ?? "")),
    inProgress: ws.sort(open.filter((i) => ["started", "review"].includes(ws.statusType(i.status)))),
    next: ws
      .sort(open.filter((i) => ws.statusType(i.status) === "unstarted" && (i.cycle === cur || (!!i.due && i.due <= weekOut))))
      .slice(0, 8),
    blocked: ws.sort(open.filter((i) => ws.isBlocked(i))),
    overdue: ws.sort(open.filter((i) => i.due && i.due < today)),
    created: all.filter((i) => i.created >= since),
  };
}

export function buildReport(ws: Workspace, opts: ReportOptions): { markdown: string; data: ReportData } {
  const data = reportData(ws, opts);
  const now = ws.now();
  const line = (i: Issue, extra = "") => `- ${i.id} ${i.title}${extra}${byAgent(i)}`;
  const progress = (i: Issue) => {
    const p = ws.progress(i);
    return p.total ? ` (${p.done}/${p.total})` : "";
  };
  const out: string[] = [];
  const scopeName = opts.workstream ? ws.workstream(opts.workstream)?.name ?? opts.workstream : undefined;

  if (opts.style === "standup") {
    out.push(`# Standup${scopeName ? ` · ${scopeName}` : ""} · ${now.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" })}`, "");
    out.push("**Done**", ...(data.completed.length ? data.completed.map((i) => line(i)) : ["- (nothing closed)"]), "");
    out.push("**Doing**", ...(data.inProgress.length ? data.inProgress.map((i) => line(i, `${progress(i)}${ws.statusType(i.status) === "review" ? " — in review" : ""}`)) : ["- (nothing in progress)"]), "");
    out.push("**Next**", ...(data.next.length ? data.next.slice(0, 5).map((i) => line(i, i.due ? ` — ${due(i.due, now)}` : "")) : ["- (nothing planned)"]), "");
    const blockers = [...new Set([...data.blocked, ...data.overdue])];
    if (blockers.length)
      out.push("**Blocked / at risk**", ...blockers.map((i) => line(i, ws.isBlocked(i) ? ` — blocked by ${ws.blockers(i).filter((b) => !ws.isClosed(b)).map((b) => b.id).join(", ")}` : ` — ${dueLabel(i.due!, now)}`)), "");
    return { markdown: out.join("\n").trim() + "\n", data };
  }

  const from = new Date(data.since);
  out.push(
    `# Work report${scopeName ? ` · ${scopeName}` : ""}`,
    "",
    `_${from.toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ${now.toLocaleDateString("en-US", { month: "short", day: "numeric" })} · ` +
      `${data.completed.length} completed · ${data.inProgress.length} in progress · ${data.created.length} new_`,
    "",
  );

  // Group everything touched in the period by workstream → project.
  const touched = [...new Set([...data.completed, ...data.inProgress])];
  const wsKey = (i: Issue) => ws.workstreamOf(i) ?? "";
  const workstreams = [...new Set(touched.map(wsKey))].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));
  for (const w of workstreams) {
    out.push(`## ${w ? ws.workstream(w)?.name ?? w : "Other work"}`, "");
    const items = touched.filter((i) => wsKey(i) === w);
    const projects = [...new Set(items.map((i) => i.project ?? ""))].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));
    for (const p of projects) {
      const group = items.filter((i) => (i.project ?? "") === p);
      if (p) {
        const proj = ws.project(p);
        out.push(`### ${proj?.name ?? p}${proj?.target ? ` _(target ${proj.target})_` : ""}`, "");
      } else if (projects.length > 1) out.push("### Other work", "");
      for (const i of group.filter((x) => data.completed.includes(x))) out.push(line(i, " ✓"));
      for (const i of group.filter((x) => !data.completed.includes(x)))
        out.push(line(i, ` — ${i.status}${progress(i)}`));
      out.push("");
    }
  }
  if (!touched.length) out.push("_No completed or in-progress work in this period._", "");

  if (data.next.length) out.push(`## Next (${cycleLabel(cycleOf(now))})`, "", ...data.next.map((i) => line(i, i.due ? ` — ${due(i.due, now)}` : "")), "");
  const risks = [...new Set([...data.blocked, ...data.overdue])];
  if (risks.length)
    out.push("## Blocked / at risk", "", ...risks.map((i) => line(i, ws.isBlocked(i) ? " — blocked" : ` — ${dueLabel(i.due!, now)}`)), "");
  return { markdown: out.join("\n").trim() + "\n", data };
}
