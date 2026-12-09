import type { CreateIssueInput } from "./store";
import type { Priority, WorkspaceConfig } from "./types";

/**
 * Parse Linear-ish quick-add syntax:
 *
 *   "Review Stripe RFC p2 #review +payments due:fri cycle:this @claude ^TL-3"
 *
 *   p0-p4 / !!!   priority        #label        labels
 *   @name         assignee (`@claude` resolves to `agent:claude` if configured)
 *   +slug         project or workstream (whichever exists)
 *   due:fri       due date (fri, tomorrow, +3d, eow, 12/15, 2026-12-15)
 *   cycle:this    plan into a week (this, next, +2, 2026-W50)
 *   ^TL-3         parent          !TL-9         blocked by
 *   ~3            estimate        >status       status
 */
export function parseQuickAdd(raw: string, cfg?: WorkspaceConfig): CreateIssueInput {
  const out: CreateIssueInput = { title: "", labels: [], blockedBy: [] };
  const words: string[] = [];
  for (const tok of raw.trim().split(/\s+/)) {
    let m: RegExpMatchArray | null;
    if ((m = tok.match(/^[pP]([0-4])$/))) out.priority = Number(m[1]) as Priority;
    else if (/^!{1,3}$/.test(tok)) out.priority = (4 - tok.length) as Priority; // ! = 3(med), !! = 2, !!! = 1
    else if ((m = tok.match(/^#([\w/-]+)$/))) out.labels!.push(m[1]);
    else if ((m = tok.match(/^@([\w:.-]+)$/))) out.assignee = resolveAssignee(m[1], cfg);
    else if ((m = tok.match(/^\+([\w-]+)$/))) out.project = m[1];
    else if ((m = tok.match(/^\^([A-Za-z]+-\d+)$/))) out.parent = m[1].toUpperCase();
    else if ((m = tok.match(/^!([A-Za-z]+-\d+)$/))) out.blockedBy!.push(m[1].toUpperCase());
    else if ((m = tok.match(/^~(\d+(?:\.\d+)?)$/))) out.estimate = Number(m[1]);
    else if ((m = tok.match(/^>([\w-]+)$/))) out.status = m[1].replace(/-/g, " ");
    else if ((m = tok.match(/^due:(\S+)$/i))) out.due = m[1];
    else if ((m = tok.match(/^(?:cycle|week):(\S+)$/i))) out.cycle = m[1];
    else words.push(tok);
  }
  out.title = words.join(" ");
  return out;
}

export function resolveAssignee(name: string, cfg?: WorkspaceConfig): string {
  if (name.startsWith("agent:")) return name;
  if (cfg?.agents.some((a) => a.id === name)) return `agent:${name}`;
  return name;
}
