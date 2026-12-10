import { dueLabel, parseDue, parseSince, weekLabel, weekOf, ymd } from "./dates";
import type { Workspace } from "./store";
import type { Issue } from "./types";

/**
 * Turn the tracker into status updates: a standup (since yesterday) or a
 * weekly/period report grouped by top-level project. Output is plain
 * markdown an agent can polish, paste into Slack, or save as a note.
 */
export interface ReportOptions {
  /** Lower bound: `yesterday`, `7d`, `monday`, `2026-12-01`… */
  since: string;
  /** Limit to a project (and its sub-projects). */
  project?: string;
  /** Standups are terse: done / doing / next / at risk, no grouping. */
  style?: "standup" | "weekly";
}

export interface ReportData {
  since: string;
  until: string;
  completed: Issue[];
  inProgress: Issue[];
  next: Issue[];
  overdue: Issue[];
  created: Issue[];
}

/** "due tomorrow", "due Fri", "2d overdue": reads naturally mid-sentence. */
const due = (d: string, now: Date) => {
  const l = dueLabel(d, now);
  return l.endsWith("overdue") ? l : `due ${l === "Today" || l === "Tomorrow" ? l.toLowerCase() : l}`;
};

/** Credit the agent that moved it, or the agent it was delegated to. */
const byAgent = (i: Issue) => {
  const mover = [...i.activity].reverse().find((a) => a.text.startsWith("Status"))?.actor;
  const who = mover?.startsWith("agent:") ? mover.slice(6) : i.agent;
  return who ? ` _(by ${who})_` : "";
};

export function reportData(ws: Workspace, opts: ReportOptions): ReportData {
  const now = ws.now();
  const since = parseSince(opts.since, now);
  const scope = opts.project ? ws.descendants(opts.project) : undefined;
  const all = ws.all().filter((i) => !scope || (!!i.project && scope.has(i.project)));
  const open = all.filter((i) => !ws.isClosed(i));
  const cur = weekOf(now);
  const today = ymd(now);
  const weekOut = parseDue("+7d", now);
  return {
    since,
    until: now.toISOString(),
    completed: all
      .filter((i) => ws.statusType(i.status) === "done" && (i.completedAt ?? "") >= since)
      .sort((a, b) => (a.completedAt ?? "").localeCompare(b.completedAt ?? "")),
    inProgress: ws.sort(open.filter((i) => ["doing", "review"].includes(ws.statusType(i.status)))),
    next: ws.sort(open.filter((i) => ws.statusType(i.status) === "todo" && (i.week === cur || (!!i.due && i.due <= weekOut)))).slice(0, 8),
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
  const scopeName = opts.project ? ws.project(ws.resolveProject(opts.project))?.name : undefined;

  if (opts.style === "standup") {
    out.push(`# Standup${scopeName ? ` · ${scopeName}` : ""} · ${now.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" })}`, "");
    out.push("**Done**", ...(data.completed.length ? data.completed.map((i) => line(i)) : ["- (nothing closed)"]), "");
    out.push("**Doing**", ...(data.inProgress.length ? data.inProgress.map((i) => line(i, `${progress(i)}${ws.statusType(i.status) === "review" ? " — in review" : ""}`)) : ["- (nothing in progress)"]), "");
    out.push("**Next**", ...(data.next.length ? data.next.slice(0, 5).map((i) => line(i, i.due ? ` — ${due(i.due, now)}` : "")) : ["- (nothing planned)"]), "");
    if (data.overdue.length) out.push("**At risk**", ...data.overdue.map((i) => line(i, ` — ${dueLabel(i.due!, now)}`)), "");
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

  // Group everything touched in the period: top-level project → project.
  const touched = [...new Set([...data.completed, ...data.inProgress])];
  const rootKey = (i: Issue) => ws.rootOf(i.project) ?? "";
  const byName = (a: string, b: string) => (a === "" ? 1 : b === "" ? -1 : (ws.project(a)?.name ?? a).localeCompare(ws.project(b)?.name ?? b));
  for (const root of [...new Set(touched.map(rootKey))].sort(byName)) {
    out.push(`## ${root ? ws.project(root)?.name ?? root : "Other work"}`, "");
    const items = touched.filter((i) => rootKey(i) === root);
    const subs = [...new Set(items.map((i) => (i.project && i.project !== root ? i.project : "")))].sort(byName);
    for (const s of subs) {
      const group = items.filter((i) => (i.project && i.project !== root ? i.project : "") === s);
      if (s) {
        const proj = ws.project(s);
        out.push(`### ${proj?.name ?? s}${proj?.target ? ` _(target ${proj.target})_` : ""}`, "");
      }
      for (const i of group.filter((x) => data.completed.includes(x))) out.push(line(i, " ✓"));
      for (const i of group.filter((x) => !data.completed.includes(x))) out.push(line(i, ` — ${i.status}${progress(i)}`));
      out.push("");
    }
  }
  if (!touched.length) out.push("_No completed or in-progress work in this period._", "");

  if (data.next.length) out.push(`## Next (${weekLabel(weekOf(now))})`, "", ...data.next.map((i) => line(i, i.due ? ` — ${due(i.due, now)}` : "")), "");
  if (data.overdue.length) out.push("## At risk", "", ...data.overdue.map((i) => line(i, ` — ${dueLabel(i.due!, now)}`)), "");
  return { markdown: out.join("\n").trim() + "\n", data };
}
