/**
 * Dates for personal planning. Cycles are ISO weeks (`2026-W50`, Monday to
 * Sunday). Due dates are local calendar days (`YYYY-MM-DD`).
 */

const pad = (n: number) => String(n).padStart(2, "0");

/** Local calendar day as YYYY-MM-DD. */
export function ymd(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function fromYmd(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function addDays(d: Date, n: number): Date {
  const out = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  out.setDate(out.getDate() + n);
  return out;
}

/** ISO week id for a date, e.g. `2026-W50`. */
export function cycleOf(d: Date): string {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day); // Thursday decides the ISO year
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${pad(week)}`;
}

/** Monday of an ISO week. */
export function cycleStart(cycle: string): Date {
  const m = cycle.match(/^(\d{4})-W(\d{2})$/);
  if (!m) throw new Error(`Bad cycle "${cycle}" (expected e.g. 2026-W50)`);
  const year = Number(m[1]);
  const week = Number(m[2]);
  const jan4 = new Date(year, 0, 4);
  const mondayW1 = addDays(jan4, -((jan4.getDay() || 7) - 1));
  return addDays(mondayW1, (week - 1) * 7);
}

export function cycleEnd(cycle: string): Date {
  return addDays(cycleStart(cycle), 6);
}

export function shiftCycle(cycle: string, weeks: number): string {
  return cycleOf(addDays(cycleStart(cycle), weeks * 7));
}

/** Resolve `current`, `this`, `next`, `last`, `+2`, or an explicit `2026-W50`. */
export function resolveCycle(input: string, now: Date): string {
  const q = input.trim().toLowerCase();
  const cur = cycleOf(now);
  if (["current", "this", "this-week", "now", "week"].includes(q)) return cur;
  if (["next", "next-week"].includes(q)) return shiftCycle(cur, 1);
  if (["last", "previous", "last-week"].includes(q)) return shiftCycle(cur, -1);
  const rel = q.match(/^([+-]\d+)w?$/);
  if (rel) return shiftCycle(cur, Number(rel[1]));
  const m = input.trim().toUpperCase().match(/^(\d{4})-?W(\d{1,2})$/);
  if (m) return `${m[1]}-W${pad(Number(m[2]))}`;
  throw new Error(`Unknown cycle "${input}". Use this, next, +2, or 2026-W50.`);
}

/** "Dec 7 – 13" style label for a cycle. */
export function cycleLabel(cycle: string): string {
  const a = cycleStart(cycle);
  const b = cycleEnd(cycle);
  const mo = (d: Date) => d.toLocaleDateString("en-US", { month: "short" });
  return a.getMonth() === b.getMonth()
    ? `${mo(a)} ${a.getDate()} – ${b.getDate()}`
    : `${mo(a)} ${a.getDate()} – ${mo(b)} ${b.getDate()}`;
}

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/**
 * Parse a loose due date: `today`, `tomorrow`, `fri`, `next mon`, `+3d`,
 * `+2w`, `eow` (Friday this week), `eom`, `12/15`, or `2026-12-15`.
 */
export function parseDue(input: string, now: Date): string {
  const q = input.trim().toLowerCase().replace(/_/g, " ");
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (/^\d{4}-\d{2}-\d{2}$/.test(q)) return q;
  if (q === "today" || q === "tod") return ymd(today);
  if (q === "tomorrow" || q === "tom") return ymd(addDays(today, 1));
  if (q === "eow") return ymd(addDays(today, (5 - today.getDay() + 7) % 7));
  if (q === "eom") return ymd(new Date(today.getFullYear(), today.getMonth() + 1, 0));
  const rel = q.match(/^\+?(\d+)\s*([dw])$/);
  if (rel) return ymd(addDays(today, Number(rel[1]) * (rel[2] === "w" ? 7 : 1)));
  const wd = q.match(/^(next\s+)?([a-z]{3})[a-z]*$/);
  if (wd && WEEKDAYS.includes(wd[2])) {
    const target = WEEKDAYS.indexOf(wd[2]);
    // "next fri" = Friday of next week; plain "fri" = the coming Friday.
    if (wd[1]) return ymd(addDays(cycleStart(shiftCycle(cycleOf(today), 1)), (target + 6) % 7));
    return ymd(addDays(today, (target - today.getDay() + 7) % 7 || 7));
  }
  const md = q.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (md) {
    let d = new Date(today.getFullYear(), Number(md[1]) - 1, Number(md[2]));
    if (d < today) d = new Date(today.getFullYear() + 1, Number(md[1]) - 1, Number(md[2]));
    return ymd(d);
  }
  throw new Error(`Can't read due date "${input}". Try fri, tomorrow, +3d, 12/15 or 2026-12-15.`);
}

/** Whole days from today until `due` (negative = overdue). */
export function daysUntil(due: string, now: Date): number {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((fromYmd(due).getTime() - today.getTime()) / 86_400_000);
}

/** "Today", "Tomorrow", "Fri", "Dec 15", "2d overdue". */
export function dueLabel(due: string, now: Date): string {
  const n = daysUntil(due, now);
  if (n < 0) return `${-n}d overdue`;
  if (n === 0) return "Today";
  if (n === 1) return "Tomorrow";
  const d = fromYmd(due);
  if (n < 7) return d.toLocaleDateString("en-US", { weekday: "short" });
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Parse `7d`, `2w`, `yesterday`, `monday`, or a date into an ISO timestamp lower bound. */
export function parseSince(input: string, now: Date): string {
  const q = input.trim().toLowerCase();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const rel = q.match(/^(\d+)\s*([dhw])$/);
  if (rel) {
    const ms = Number(rel[1]) * (rel[2] === "h" ? 3_600_000 : rel[2] === "w" ? 7 * 86_400_000 : 86_400_000);
    return new Date(now.getTime() - ms).toISOString();
  }
  if (q === "yesterday") return addDays(today, -1).toISOString();
  if (q === "today") return today.toISOString();
  if (q === "week" || q === "this-week") return cycleStart(cycleOf(now)).toISOString();
  if (q === "last-week") return cycleStart(shiftCycle(cycleOf(now), -1)).toISOString();
  const wd = WEEKDAYS.indexOf(q.slice(0, 3));
  if (wd >= 0) return addDays(today, -(((today.getDay() - wd + 7) % 7) || 7)).toISOString();
  if (/^\d{4}-\d{2}-\d{2}$/.test(q)) return fromYmd(q).toISOString();
  throw new Error(`Can't read "${input}". Try 7d, 2w, yesterday, monday or 2026-12-01.`);
}
