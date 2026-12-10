import type { CreateIssueInput } from "./store";

/**
 * Quick-add syntax, for titles typed in a hurry:
 *
 *   "Review Stripe RFC +payments due:fri week:this #review ! @claude"
 *
 *   +slug        project
 *   due:fri      due date (fri, tomorrow, +3d, eow, 12/15, 2026-12-15)
 *   week:this    plan into a week (this, next, +2, 2026-W50); `cycle:` also works
 *   #label       label
 *   !            important
 *   @claude      delegate to an agent
 */
export const QUICK_ADD_TOKEN = /^(\+[\w-]+|due:\S+|(?:week|cycle):\S+|#[\w/-]+|!|@[\w:.-]+)$/i;

export function parseQuickAdd(raw: string): CreateIssueInput {
  const out: CreateIssueInput = { title: "", labels: [] };
  const words: string[] = [];
  for (const tok of raw.trim().split(/\s+/)) {
    let m: RegExpMatchArray | null;
    if ((m = tok.match(/^\+([\w-]+)$/))) out.project = m[1];
    else if ((m = tok.match(/^due:(\S+)$/i))) out.due = m[1];
    else if ((m = tok.match(/^(?:week|cycle):(\S+)$/i))) out.week = m[1];
    else if ((m = tok.match(/^#([\w/-]+)$/))) out.labels!.push(m[1]);
    else if (tok === "!") out.important = true;
    else if ((m = tok.match(/^@([\w:.-]+)$/))) out.agent = m[1].replace(/^agent:/, "");
    else words.push(tok);
  }
  out.title = words.join(" ");
  return out;
}
