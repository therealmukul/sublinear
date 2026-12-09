import { describe, expect, it } from "vitest";
import { buildContext } from "../src/core/context";
import { checklistProgress, extractWikilinks, parseIssue, serializeIssue } from "../src/core/markdown";
import { parseQuickAdd } from "../src/core/quickadd";
import { branchName, Workspace, type TasklineFs } from "../src/core/store";
import { DEFAULT_CONFIG } from "../src/core/types";

class MemFs implements TasklineFs {
  files = new Map<string, string>();
  async read(p: string) {
    const v = this.files.get(p);
    if (v === undefined) throw new Error(`ENOENT ${p}`);
    return v;
  }
  async write(p: string, d: string) {
    this.files.set(p, d);
  }
  async createExclusive(p: string, d: string) {
    if (this.files.has(p)) return false;
    this.files.set(p, d);
    return true;
  }
  async exists(p: string) {
    return this.files.has(p) || [...this.files.keys()].some((k) => k.startsWith(p + "/"));
  }
  async list(dir: string) {
    return [...this.files.keys()].filter((k) => k.startsWith(dir + "/") && !k.slice(dir.length + 1).includes("/")).map((k) => k.slice(dir.length + 1));
  }
  async mkdir() {}
}

function clock(start = "2026-12-08T10:00:00.000Z") {
  let t = Date.parse(start);
  const now = () => new Date(t);
  const advance = (ms: number) => (t += ms);
  return { now, advance };
}

async function fresh() {
  const fs = new MemFs();
  const c = clock();
  const ws = new Workspace(fs, c.now);
  await ws.init();
  await ws.load();
  return { fs, ws, c };
}

describe("markdown format", () => {
  it("round-trips an issue with comments, activity and unknown keys", () => {
    const src = `---
id: TL-7
status: In Progress
priority: high
labels: [bug, auth]
blocked_by: TL-3, TL-4
custom_field: keep me
created: 2026-12-01T00:00:00.000Z
---
# Fix the thing

Body with [[Spec Note]] and [[Other|alias]].

- [x] one
- [ ] two

## Comments

### mukul · 2026-12-02T00:00:00.000Z
First

### Not a heading inside body?

### agent:claude · 2026-12-03T00:00:00.000Z
Second

## Activity

- 2026-12-01T00:00:00.000Z · mukul · Created issue
`;
    const i = parseIssue(src, "issues/TL-7.md");
    expect(i.title).toBe("Fix the thing");
    expect(i.priority).toBe(2);
    expect(i.labels).toEqual(["bug", "auth"]);
    expect(i.blockedBy).toEqual(["TL-3", "TL-4"]);
    expect(i.extra.custom_field).toBe("keep me");
    expect(i.comments.map((c) => c.author)).toEqual(["mukul", "agent:claude"]);
    expect(i.comments[0].body).toContain("Not a heading");
    expect(i.activity).toHaveLength(1);
    expect(checklistProgress(i.description)).toEqual({ done: 1, total: 2 });
    expect(extractWikilinks(i.description)).toEqual(["Spec Note", "Other"]);

    const again = parseIssue(serializeIssue(i), i.path);
    expect({ ...again, path: "" }).toEqual({ ...i, path: "" });
  });

  it("survives files without frontmatter or with broken YAML", () => {
    expect(parseIssue("just text", "issues/TL-9.md").id).toBe("TL-9");
    expect(parseIssue("---\n: : :\n  - [\n---\nbody", "issues/TL-2.md").description).toBe("body");
  });

  it("escapes comment bodies that look like comment headings", () => {
    const { ...base } = parseIssue("---\nid: TL-1\n---\n# T\n", "issues/TL-1.md");
    base.comments = [{ author: "a", at: "2026-01-01T00:00:00.000Z", body: "### b · 2026-01-01T00:00:00.000Z\nhi" }];
    const back = parseIssue(serializeIssue(base), base.path);
    expect(back.comments).toHaveLength(1);
  });
});

describe("quick add", () => {
  it("parses tokens", () => {
    const q = parseQuickAdd("Fix login redirect p1 #bug #auth @claude +web ^TL-3 !TL-9 ~3 >in-progress", DEFAULT_CONFIG);
    expect(q).toMatchObject({
      title: "Fix login redirect",
      priority: 1,
      labels: ["bug", "auth"],
      assignee: "agent:claude",
      project: "web",
      parent: "TL-3",
      blockedBy: ["TL-9"],
      estimate: 3,
      status: "in progress",
    });
    expect(parseQuickAdd("Talk to @sam", DEFAULT_CONFIG).assignee).toBe("sam");
  });
});

describe("workspace", () => {
  it("creates sequential ids and skips numbers taken on disk", async () => {
    const { ws, fs } = await fresh();
    const a = await ws.create({ title: "A" }, "mukul");
    // Simulate another process creating TL-2 behind our back.
    fs.files.set("issues/TL-2.md", serializeIssue({ ...a, id: "TL-2", number: 2, title: "B", path: "issues/TL-2.md" }));
    const c = await ws.create({ title: "C" }, "mukul");
    expect(a.id).toBe("TL-1");
    expect(c.id).toBe("TL-3");
    expect(ws.get("2")?.title).toBe("B");
  });

  it("logs field changes and manages completedAt", async () => {
    const { ws } = await fresh();
    const i = await ws.create({ title: "A" }, "mukul");
    const u = await ws.update(i.id, { status: "done", priority: 2, labels: ["bug"] }, "mukul");
    expect(u.status).toBe("Done");
    expect(u.completedAt).toBeDefined();
    expect(u.activity.map((a) => a.text)).toEqual([
      "Created issue",
      "Status Todo → Done",
      "Priority No priority → High",
      "Labels none → bug",
    ]);
    const r = await ws.update(i.id, { status: "todo" }, "mukul");
    expect(r.completedAt).toBeUndefined();
  });

  it("resolves loose status names", async () => {
    const { ws } = await fresh();
    expect(ws.resolveStatus("wip")).toBe("In Progress");
    expect(ws.resolveStatus("review")).toBe("In Review");
    expect(ws.resolveStatus("cancelled")).toBe("Canceled");
    expect(() => ws.resolveStatus("nope")).toThrow(/Unknown status/);
  });

  it("enforces exclusive leases between agents", async () => {
    const { ws, c } = await fresh();
    const i = await ws.create({ title: "A" }, "mukul");
    const claimed = await ws.claim(i.id, "agent:claude");
    expect(claimed.status).toBe("In Progress");
    expect(claimed.assignee).toBe("agent:claude");
    expect(claimed.branch).toBe("tl-1-a");
    await expect(ws.claim(i.id, "agent:codex")).rejects.toThrow(/claimed by agent:claude/);
    c.advance(31 * 60_000); // lease expires
    const stolen = await ws.claim(i.id, "agent:codex");
    expect(stolen.claimedBy).toBe("agent:codex");
    await expect(ws.heartbeat(i.id, "agent:claude")).rejects.toThrow(/not claimed/);
  });

  it("refuses to claim blocked issues and next() skips them", async () => {
    const { ws } = await fresh();
    const blocker = await ws.create({ title: "Blocker", priority: 4 }, "m");
    const blocked = await ws.create({ title: "Blocked", priority: 1, blockedBy: [blocker.id] }, "m");
    await expect(ws.claim(blocked.id, "agent:x")).rejects.toThrow(/blocked by TL-1/);
    expect(ws.next("agent:x")?.id).toBe(blocker.id);
    await ws.update(blocker.id, { status: "done" }, "m");
    expect(ws.next("agent:x")?.id).toBe(blocked.id);
  });

  it("next() prefers explicit assignment, then priority, and skips parents with open children", async () => {
    const { ws, c } = await fresh();
    const parent = await ws.create({ title: "Epic", priority: 1 }, "m");
    c.advance(1000);
    const child = await ws.create({ title: "Child", priority: 3, parent: parent.id }, "m");
    c.advance(1000);
    await ws.create({ title: "Someone else's", priority: 1, assignee: "agent:codex" }, "m");
    expect(ws.next("agent:claude")?.id).toBe(child.id);
    const mine = await ws.create({ title: "Mine", priority: 4, assignee: "agent:claude" }, "m");
    expect(ws.next("agent:claude")?.id).toBe(mine.id);
  });

  it("finishing releases the claim; inbox surfaces new human feedback", async () => {
    const { ws, c } = await fresh();
    const i = await ws.create({ title: "A" }, "mukul");
    await ws.claim(i.id, "agent:claude");
    c.advance(1000);
    const done = await ws.update(i.id, { status: "done" }, "agent:claude");
    expect(done.claimedBy).toBeUndefined();
    expect(ws.inbox("agent:claude")).toHaveLength(0);
    c.advance(1000);
    await ws.update(i.id, { status: "todo" }, "mukul");
    await ws.comment(i.id, "Please handle logout too", "mukul");
    expect(ws.inbox("agent:claude").map((x) => x.id)).toEqual([i.id]);
    c.advance(1000);
    await ws.comment(i.id, "On it", "agent:claude");
    expect(ws.inbox("agent:claude")).toHaveLength(0);
  });

  it("ticks checklist items by index or text", async () => {
    const { ws } = await fresh();
    const i = await ws.create({ title: "A", description: "- [ ] write tests\n- [ ] ship it" }, "m");
    await ws.check(i.id, 2, "m");
    const u = await ws.check(i.id, "TESTS", "m");
    expect(u.description).toBe("- [x] write tests\n- [x] ship it");
    expect(ws.progress(u)).toEqual({ done: 2, total: 2 });
    await expect(ws.check(i.id, 9, "m")).rejects.toThrow();
  });

  it("rejects self references and unknown blockers", async () => {
    const { ws } = await fresh();
    const i = await ws.create({ title: "A" }, "m");
    await expect(ws.update(i.id, { parent: i.id }, "m")).rejects.toThrow(/own parent/);
    await expect(ws.create({ title: "B", blockedBy: ["TL-99"] }, "m")).rejects.toThrow(/not found/);
  });

  it("builds an agent context with linked notes and dependencies", async () => {
    const { ws } = await fresh();
    const p = await ws.create({ title: "Epic", description: "Big picture" }, "m");
    const i = await ws.create({ title: "Do it", parent: p.id, description: "See [[Spec]].\n\n- [ ] a" }, "m");
    await ws.comment(i.id, "Use the v2 API", "mukul");
    const md = await buildContext(ws, i.id, {
      resolve: async (link) => (link === "Spec" ? { link, path: "Spec.md", content: "SPEC BODY" } : undefined),
    });
    expect(md).toContain("# TL-2: Do it");
    expect(md).toContain("## Parent");
    expect(md).toContain("SPEC BODY");
    expect(md).toContain("Use the v2 API");
    expect(md).toContain("taskline claim TL-2");
  });

  it("makes Linear-style branch names", () => {
    expect(branchName({ id: "TL-12", title: "Fix: Login redirect (Safari) loops!" })).toBe("tl-12-fix-login-redirect-safari-loops");
  });
});
