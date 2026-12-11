/** The first ten colours: chosen by hand to read well in light and dark themes. */
export const PROJECT_COLORS = ["#5e6ad2", "#26b5ce", "#4cb782", "#f2994a", "#e5484d", "#d55fc9", "#e0b100", "#8b6cef", "#0f9d8f", "#b8865b"];

/** The n-th colour past the first ten: hues spread by the golden angle so neighbours differ. */
export function extraColor(n: number): string {
  const hue = Math.round((n * 137.508 + 20) % 360);
  const light = n % 2 ? 48 : 60;
  return `hsl(${hue}, 60%, ${light}%)`;
}

/**
 * A distinct colour for every project ("Color by project").
 *
 * Each project starts at one of the first ten colours, picked from its slug,
 * and moves to the next free one if that's taken. That keeps most projects'
 * colours steady as others come and go (one that collides may move). Once
 * all ten are used, further projects get generated colours, so no two
 * projects share one.
 */
export function projectColors(slugs: string[]): Map<string, string> {
  const hash = (s: string) => [...s].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const out = new Map<string, string>();
  const used = new Set<number>();
  let extra = 0;
  for (const slug of [...new Set(slugs)].sort()) {
    if (used.size >= PROJECT_COLORS.length) {
      out.set(slug, extraColor(extra++));
      continue;
    }
    let i = hash(slug) % PROJECT_COLORS.length;
    while (used.has(i)) i = (i + 1) % PROJECT_COLORS.length;
    used.add(i);
    out.set(slug, PROJECT_COLORS[i]);
  }
  return out;
}
