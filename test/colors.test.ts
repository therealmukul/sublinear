import { describe, expect, it } from "vitest";
import { PROJECT_COLORS, projectColors } from "../src/plugin/ui/colors";

describe("projectColors", () => {
  it("gives every project its own colour, past the first ten", () => {
    const slugs = Array.from({ length: 30 }, (_, i) => `project-${i}`);
    const colors = projectColors(slugs);
    expect(colors.size).toBe(30);
    expect(new Set(colors.values()).size).toBe(30);
    // The hand-picked colours are all used before any generated one.
    for (const c of PROJECT_COLORS) expect([...colors.values()]).toContain(c);
  });

  it("keeps colours steady when another project is added", () => {
    const before = projectColors(["hiring", "payments", "stripe"]);
    const after = projectColors(["hiring", "payments", "stripe", "zeta"]);
    for (const [slug, c] of before) expect(after.get(slug)).toBe(c);
  });
});
