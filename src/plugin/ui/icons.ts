import { setIcon } from "obsidian";
import type { Priority, StatusDef } from "../../core/types";

const NS = "http://www.w3.org/2000/svg";

function svg(size: number, inner: string): SVGSVGElement {
  const el = document.createElementNS(NS, "svg");
  el.setAttribute("width", String(size));
  el.setAttribute("height", String(size));
  el.setAttribute("viewBox", "0 0 14 14");
  el.setAttribute("aria-hidden", "true");
  // Inner markup is generated from constants below, never from user data.
  el.innerHTML = inner;
  return el;
}

/** Linear-style status glyph: dashed ring, ring, partial pie, check, cross. */
export function statusIcon(parent: HTMLElement, status: StatusDef, size = 14): HTMLElement {
  const wrap = parent.createSpan({ cls: "tl-status-icon" });
  wrap.style.setProperty("--tl-status", status.color);
  const c = "var(--tl-status)";
  let inner: string;
  switch (status.type) {
    case "backlog":
      inner = `<circle cx="7" cy="7" r="5.5" fill="none" stroke="${c}" stroke-width="1.5" stroke-dasharray="1.4 1.6"/>`;
      break;
    case "unstarted":
      inner = `<circle cx="7" cy="7" r="5.5" fill="none" stroke="${c}" stroke-width="1.5"/>`;
      break;
    case "started":
      inner = `<circle cx="7" cy="7" r="5.5" fill="none" stroke="${c}" stroke-width="1.5"/><path d="M7 3.5 A3.5 3.5 0 0 1 7 10.5 Z" fill="${c}"/>`;
      break;
    case "review":
      inner = `<circle cx="7" cy="7" r="5.5" fill="none" stroke="${c}" stroke-width="1.5"/><path d="M7 3.5 A3.5 3.5 0 1 1 3.5 7 L7 7 Z" fill="${c}"/>`;
      break;
    case "completed":
      inner = `<circle cx="7" cy="7" r="6.25" fill="${c}"/><path d="M4.4 7.2 6.2 9 9.7 5.2" fill="none" stroke="var(--background-primary)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`;
      break;
    case "canceled":
      inner = `<circle cx="7" cy="7" r="6.25" fill="${c}"/><path d="M5 5 9 9M9 5 5 9" stroke="var(--background-primary)" stroke-width="1.5" stroke-linecap="round"/>`;
      break;
  }
  wrap.appendChild(svg(size, inner));
  wrap.setAttribute("aria-label", status.name);
  return wrap;
}

/** Linear-style priority glyph: urgent badge, signal bars, or dashes. */
export function priorityIcon(parent: HTMLElement, p: Priority, size = 14): HTMLElement {
  const wrap = parent.createSpan({ cls: `tl-priority-icon tl-p${p}` });
  let inner: string;
  if (p === 1) {
    inner = `<rect x="1" y="1" width="12" height="12" rx="3" fill="var(--tl-urgent)"/><path d="M7 3.8v3.8" stroke="white" stroke-width="1.6" stroke-linecap="round"/><circle cx="7" cy="10" r="0.95" fill="white"/>`;
  } else if (p === 0) {
    inner = `<path d="M2 7h2M6 7h2M10 7h2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" opacity=".6"/>`;
  } else {
    const on = 5 - p; // high 3, medium 2, low 1
    inner = [0, 1, 2]
      .map((i) => {
        const h = 4 + i * 3;
        return `<rect x="${1.5 + i * 4}" y="${12 - h}" width="3" height="${h}" rx="1" fill="currentColor" opacity="${i < on ? 1 : 0.25}"/>`;
      })
      .join("");
  }
  wrap.appendChild(svg(size, inner));
  return wrap;
}

const AVATAR_COLORS = ["#5e6ad2", "#26b5ce", "#4cb782", "#f2994a", "#eb5757", "#bb87fc", "#e5a50a", "#2f80ed"];

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export const isAgent = (who?: string) => !!who && who.startsWith("agent:");
export const displayName = (who?: string) => (who ? who.replace(/^agent:/, "") : "Unassigned");

/** Avatar: initials for humans, a bot glyph for agents, dashed ring for unassigned. */
export function avatar(parent: HTMLElement, who: string | undefined, opts: { live?: boolean; size?: number } = {}): HTMLElement {
  const size = opts.size ?? 18;
  const el = parent.createSpan({ cls: "tl-avatar" });
  el.style.width = el.style.height = `${size}px`;
  el.style.fontSize = `${Math.round(size * 0.5)}px`;
  if (!who) {
    el.addClass("tl-avatar-empty");
    el.setAttribute("aria-label", "Unassigned");
    return el;
  }
  el.setAttribute("aria-label", who);
  el.style.setProperty("--tl-avatar", AVATAR_COLORS[hash(who) % AVATAR_COLORS.length]);
  if (isAgent(who)) {
    el.addClass("tl-avatar-agent");
    setIcon(el, "bot");
  } else {
    el.setText(displayName(who).slice(0, 2).toUpperCase());
  }
  if (opts.live) el.addClass("tl-live");
  return el;
}

export function labelChip(parent: HTMLElement, name: string, color?: string): HTMLElement {
  const chip = parent.createSpan({ cls: "tl-label" });
  const dot = chip.createSpan({ cls: "tl-label-dot" });
  dot.style.background = color ?? "var(--text-faint)";
  chip.createSpan({ text: name });
  return chip;
}

export function relTime(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.round((now - t) / 1000);
  const abs = Math.abs(s);
  const fmt = (n: number, u: string) => `${n}${u}`;
  let out: string;
  if (abs < 45) out = "now";
  else if (abs < 3600) out = fmt(Math.round(abs / 60), "m");
  else if (abs < 86400) out = fmt(Math.round(abs / 3600), "h");
  else if (abs < 86400 * 30) out = fmt(Math.round(abs / 86400), "d");
  else return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  if (out === "now") return out;
  return s < 0 ? `in ${out}` : `${out} ago`;
}
