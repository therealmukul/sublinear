import { describe, expect, it } from "vitest";
import { buildContext, buildProjectContext, buildWorkstreamContext } from "../src/core/context";
import { formatLink, linkKind, parseLink } from "../src/core/links";
import { cycleOf, cycleStart, parseDue, parseSince, resolveCycle, ymd } from "../src/core/dates";
import { checklistProgress, extractWikilinks, parseIssue, parseProject, parseWorkstream, serializeIssue, serializeProject, serializeWorkstream } from "../src/core/markdown";
import { buildReport } from "../src/core/report";
import { parseQuickAdd } from "../src/core/quickadd";
import { Workspace, type SublinearFs } from "../src/core/store";
import { DEFAULT_CONFIG } from "../src/core/types";

class MemFs implements SublinearFs {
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
id: SL-7
status: In Progress
priority: high
labels: [bug, auth]
blocked_by: SL-3, SL-4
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
    const i = parseIssue(src, "issues/SL-7.md");
    expect(i.title).toBe("Fix the thing");
    expect(i.priority).toBe(2);
    expect(i.labels).toEqual(["bug", "auth"]);
    expect(i.blockedBy).toEqual(["SL-3", "SL-4"]);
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
    expect(parseIssue("just text", "issues/SL-9.md").id).toBe("SL-9");
    expect(parseIssue("---\n: : :\n  - [\n---\nbody", "issues/SL-2.md").description).toBe("body");
  });

  it("escapes comment bodies that look like comment headings", () => {
    const { ...base } = parseIssue("---\nid: SL-1\n---\n# T\n", "issues/SL-1.md");
    base.comments = [{ author: "a", at: "2026-01-01T00:00:00.000Z", body: "### b · 2026-01-01T00:00:00.000Z\nhi" }];
    const back = parseIssue(serializeIssue(base), base.path);
    expect(back.comments).toHaveLength(1);
  });
});

describe("quick add", () => {
  it("parses tokens", () => {
    const q = parseQuickAdd("Fix login redirect p1 #bug #auth @claude +web ^SL-3 !SL-9 ~3 >in-progress", DEFAULT_CONFIG);
    expect(q).toMatchObject({
      title: "Fix login redirect",
      priority: 1,
      labels: ["bug", "auth"],
      assignee: "agent:claude",
      project: "web",
      parent: "SL-3",
      blockedBy: ["SL-9"],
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
    // Simulate another process creating SL-2 behind our back.
    fs.files.set("issues/SL-2.md", serializeIssue({ ...a, id: "SL-2", number: 2, title: "B", path: "issues/SL-2.md" }));
    const c = await ws.create({ title: "C" }, "mukul");
    expect(a.id).toBe("SL-1");
    expect(c.id).toBe("SL-3");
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
    await expect(ws.claim(blocked.id, "agent:x")).rejects.toThrow(/blocked by SL-1/);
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
    await expect(ws.create({ title: "B", blockedBy: ["SL-99"] }, "m")).rejects.toThrow(/not found/);
  });

  it("builds an agent context with linked notes and dependencies", async () => {
    const { ws } = await fresh();
    const p = await ws.create({ title: "Epic", description: "Big picture" }, "m");
    const i = await ws.create({ title: "Do it", parent: p.id, description: "See [[Spec]].\n\n- [ ] a" }, "m");
    await ws.comment(i.id, "Use the v2 API", "mukul");
    const md = await buildContext(ws, i.id, {
      resolve: async (link) => (link === "Spec" ? { link, path: "Spec.md", content: "SPEC BODY" } : undefined),
    });
    expect(md).toContain("# SL-2: Do it");
    expect(md).toContain("## Parent");
    expect(md).toContain("SPEC BODY");
    expect(md).toContain("Use the v2 API");
    expect(md).toContain("sublinear claim SL-2");
  });

});

describe("dates", () => {
  // Tuesday 8 Dec 2026, local time.
  const now = new Date(2026, 11, 8, 10, 0);

  it("computes ISO weeks, including across year boundaries", () => {
    expect(cycleOf(now)).toBe("2026-W50");
    expect(cycleOf(new Date(2027, 0, 1))).toBe("2026-W53");
    expect(cycleOf(new Date(2025, 11, 29))).toBe("2026-W01");
    expect(ymd(cycleStart("2026-W50"))).toBe("2026-12-07");
    expect(resolveCycle("next", now)).toBe("2026-W51");
    expect(resolveCycle("last", now)).toBe("2026-W49");
    expect(resolveCycle("+3", now)).toBe("2026-W53");
    expect(resolveCycle("2026w5", now)).toBe("2026-W05");
    expect(() => resolveCycle("soon", now)).toThrow(/Unknown cycle/);
  });

  it("parses loose due dates", () => {
    expect(parseDue("today", now)).toBe("2026-12-08");
    expect(parseDue("tomorrow", now)).toBe("2026-12-09");
    expect(parseDue("fri", now)).toBe("2026-12-11");
    expect(parseDue("tue", now)).toBe("2026-12-15"); // same weekday → next week
    expect(parseDue("next mon", now)).toBe("2026-12-14");
    expect(parseDue("next fri", now)).toBe("2026-12-18");
    expect(parseDue("+3d", now)).toBe("2026-12-11");
    expect(parseDue("+2w", now)).toBe("2026-12-22");
    expect(parseDue("eow", now)).toBe("2026-12-11");
    expect(parseDue("eom", now)).toBe("2026-12-31");
    expect(parseDue("1/15", now)).toBe("2027-01-15");
    expect(parseDue("2026-12-24", now)).toBe("2026-12-24");
    expect(() => parseDue("whenever", now)).toThrow(/Can't read due date/);
    expect(parseSince("yesterday", now)).toBe(new Date(2026, 11, 7).toISOString());
  });
});

describe("workstreams, projects and planning", () => {
  it("round-trips projects and workstreams, and folds legacy pr into links", () => {
    const p = parseProject("---\nname: Stripe v3\nstatus: active\nworkstream: payments\ntarget: 2027-03-31\n---\n# Stripe v3\n\nMove billing over.\n", "projects/stripe.md");
    expect(p).toMatchObject({ slug: "stripe", workstream: "payments", target: "2027-03-31", description: "Move billing over." });
    expect(parseProject(serializeProject(p), p.path)).toEqual(p);
    const w = parseWorkstream("---\nname: Payments\n---\n# Payments\n\nI own this.\n", "workstreams/payments.md");
    expect(parseWorkstream(serializeWorkstream(w), w.path)).toEqual(w);
    expect(p.context).toBe("");
    expect(serializeProject(p)).toContain("## Context");
    const withCtx = parseProject(
      '---\nname: Stripe v3\nlinks: ["[Cutover plan](https://docs.google.com/document/d/1)", https://jira/PAY-1]\n---\n# Stripe v3\n\nMove billing over.\n\n## Context\n\nKickoff notes.\n\n### 2026-12-08 · mukul\nUse the [[Design]] doc.\n',
      "projects/stripe.md",
    );
    expect(withCtx).toMatchObject({ description: "Move billing over.", context: "Kickoff notes.\n\n### 2026-12-08 · mukul\nUse the [[Design]] doc." });
    expect(parseProject(serializeProject(withCtx), withCtx.path)).toEqual(withCtx);
    const wCtx = parseWorkstream("---\nname: On-call\nlinks: [https://grafana/d/1]\n---\n# On-call\n\nPager duty.\n\n## Context\n\nEscalate to #sre.\n", "workstreams/oncall.md");
    expect(wCtx).toMatchObject({ links: ["https://grafana/d/1"], description: "Pager duty.", context: "Escalate to #sre." });
    expect(parseWorkstream(serializeWorkstream(wCtx), wCtx.path)).toEqual(wCtx);
    const legacy = parseIssue("---\nid: SL-1\ntitle: Old\npr: https://x/pr/1\nlinks: [https://doc]\n---\n# Old\n", "issues/SL-1.md");
    expect(legacy.links).toEqual(["https://doc", "https://x/pr/1"]);
    expect(serializeIssue(legacy)).not.toContain("pr:");
  });

  async function planned() {
    const f = await fresh();
    const { ws } = f;
    await ws.saveWorkstream({ slug: "payments", name: "Payments", status: "active", description: "Billing systems." });
    await ws.saveWorkstream({ slug: "team", name: "Team", status: "active", description: "" });
    await ws.saveProject({ slug: "stripe", name: "Stripe v3", status: "active", workstream: "payments", target: "2027-03-31", links: [], description: "Migrate billing." });
    return f;
  }

  it("resolves +slug to a project or a workstream and inherits the project's workstream", async () => {
    const { ws } = await planned();
    const a = await ws.create(parseQuickAdd("Cutover plan +stripe due:fri cycle:this p1"), "mukul");
    expect(a).toMatchObject({ project: "stripe", workstream: undefined, cycle: ws.currentCycle(), priority: 1 });
    expect(a.due).toBe(parseDue("fri", ws.now()));
    expect(ws.workstreamOf(a)).toBe("payments");
    const b = await ws.create(parseQuickAdd("Hiring loop +team"), "mukul");
    expect(b).toMatchObject({ project: undefined, workstream: "team" });
    await expect(ws.create({ title: "x", project: "nope" }, "mukul")).rejects.toThrow(/Unknown project "nope"/);
    expect(ws.query({ workstream: "payments" }).map((i) => i.id)).toEqual([a.id]);
    expect(ws.query({ cycle: "this" }).map((i) => i.id)).toEqual([a.id]);
    expect(ws.query({ dueBefore: "+7d" }).map((i) => i.id)).toEqual([a.id]);
    const moved = await ws.update(a.id, { cycle: "next", due: undefined }, "mukul");
    expect(moved.cycle).toBe(resolveCycle("next", ws.now()));
    expect(moved.due).toBeUndefined();
    expect(moved.activity.at(-1)!.text).toMatch(/^Due 2026-12-1\d → none$/);
  });

  it("next() prefers work planned for this week", async () => {
    const { ws } = await planned();
    await ws.create({ title: "Unplanned urgent", priority: 1 }, "mukul");
    const p = await ws.create({ title: "Planned", priority: 3, cycle: "this" }, "mukul");
    expect(ws.next("agent:claude")?.id).toBe(p.id);
  });

  it("builds standup and weekly reports from activity", async () => {
    const { ws, c } = await planned();
    const a = await ws.create({ title: "Ship cutover", project: "stripe", cycle: "this" }, "mukul");
    const b = await ws.create({ title: "Interview prep", workstream: "team", due: "today" }, "mukul");
    await ws.update(b.id, { status: "In Progress" }, "mukul");
    c.advance(60_000);
    await ws.update(a.id, { status: "Done" }, "agent:claude");
    const standup = buildReport(ws, { style: "standup", since: "yesterday" }).markdown;
    expect(standup).toMatch(/\*\*Done\*\*\n- SL-1 Ship cutover _\(by claude\)_/);
    expect(standup).toContain("**Doing**\n- SL-2 Interview prep");
    const weekly = buildReport(ws, { style: "weekly", since: "7d" }).markdown;
    expect(weekly).toContain("## Payments");
    expect(weekly).toContain("### Stripe v3 _(target 2027-03-31)_");
    expect(weekly).toContain("## Team");
    await ws.create({ title: "Pager follow-up", workstream: "payments", status: "In Progress" }, "mukul");
    expect(buildReport(ws, { since: "7d" }).markdown).toMatch(/### Stripe v3[\s\S]*### Other work\n\n- SL-3 Pager follow-up/);
    expect(buildReport(ws, { since: "7d", workstream: "team" }).markdown).not.toContain("Ship cutover");
  });

  it("parses titled links and recognises what they point at", () => {
    expect(parseLink("[Capacity](https://docs.google.com/spreadsheets/d/x)")).toEqual({ url: "https://docs.google.com/spreadsheets/d/x", title: "Capacity", kind: "Google Sheet" });
    expect(parseLink("https://github.com/a/b/pull/3")).toEqual({ url: "https://github.com/a/b/pull/3", title: undefined, kind: "GitHub PR" });
    expect(linkKind("https://example.com")).toBe("Link");
    expect(formatLink("https://x", "A [b]")).toBe("[A  b](https://x)");
  });

  it("keeps a context space per project that agents see", async () => {
    const { ws, fs, c } = await planned();
    await ws.addProjectContext("stripe", { link: "https://docs.google.com/document/d/1" }, "mukul");
    await ws.addProjectContext("Stripe v3", { link: "https://docs.google.com/document/d/1", title: "Cutover plan" }, "mukul");
    await ws.addProjectContext("stripe", { link: "https://docs.google.com/spreadsheets/d/2", title: "Capacity" }, "mukul");
    await ws.addProjectContext("stripe", { note: "Kickoff: ship behind a flag." }, "mukul");
    // A hand edit in Obsidian between agent calls survives the next append.
    const path = ws.project("stripe")!.path;
    await fs.write(path, (await fs.read(path)).replace("Kickoff:", "Kickoff (edited):"));
    c.advance(86_400_000);
    await ws.addProjectContext("stripe", { note: "Finance wants weekly updates.", removeLink: "https://docs.google.com/spreadsheets/d/2" }, "agent:claude");
    await expect(ws.addProjectContext("stripe", { removeLink: "https://nope" }, "mukul")).rejects.toThrow(/no link/);

    const p = ws.project("stripe")!;
    expect(p.links).toEqual(["[Cutover plan](https://docs.google.com/document/d/1)"]);
    expect(p.context).toMatch(/^### 2026-12-08 · mukul\nKickoff \(edited\): ship behind a flag\.\n\n### 2026-12-09 · agent:claude\nFinance wants weekly updates\.$/);
    expect(parseProject(await fs.read(path), path)).toEqual(p);

    const i = await ws.create({ title: "Write plan", project: "stripe" }, "mukul");
    const md = await buildContext(ws, i.id);
    expect(md).toContain("## Project context — Stripe v3");
    expect(md).toContain("- Google Doc: Cutover plan — https://docs.google.com/document/d/1");
    expect(md).toContain("Finance wants weekly updates.");
    const full = await buildProjectContext(ws, "stripe");
    expect(full).toContain("- Google Doc: [Cutover plan](https://docs.google.com/document/d/1)");
    expect(full).toContain(`- ${i.id} [`);
  });

  it("keeps a context space per workstream that agents see", async () => {
    const { ws, fs } = await planned();
    await ws.addWorkstreamContext("Payments", { link: "https://docs.google.com/document/d/run", title: "Runbook" }, "mukul");
    await ws.addWorkstreamContext("payments", { note: "Finance freeze starts Dec 15." }, "mukul");
    const w = ws.workstream("payments")!;
    expect(w.links).toEqual(["[Runbook](https://docs.google.com/document/d/run)"]);
    expect(parseWorkstream(await fs.read(w.path), w.path)).toEqual(w);
    // Re-saving the workstream (e.g. renaming it) keeps its context.
    expect((await ws.saveWorkstream({ ...w, name: "Payments platform" })).context).toBe(w.context);

    const i = await ws.create({ title: "Prep freeze", project: "stripe" }, "mukul");
    const md = await buildContext(ws, i.id);
    expect(md).toContain("## Workstream context — Payments platform");
    expect(md).toContain("- Google Doc: Runbook — https://docs.google.com/document/d/run");
    expect(md).toContain("Finance freeze starts Dec 15.");
    const full = await buildWorkstreamContext(ws, "payments");
    expect(full).toContain("sublinear workstream show payments --full");
    expect(full).toContain("- **Projects:** Stripe v3 (stripe)");
    expect(full).toContain(`- ${i.id} [`);
  });

  it("writes out every issue in full mode, open first, with a limit", async () => {
    const { ws, c } = await planned();
    const a = await ws.create({ title: "Write plan", project: "stripe", priority: 1, description: "Draft it.\n\n- [x] outline\n- [ ] rollout" }, "mukul");
    await ws.comment(a.id, "Include rollback", "mukul");
    const b = await ws.create({ title: "Spike webhooks", project: "stripe" }, "mukul");
    c.advance(60_000);
    await ws.update(b.id, { status: "Done" }, "mukul");
    const d = await ws.create({ title: "Old idea", project: "stripe", blockedBy: [a.id] }, "mukul");

    const short = await buildProjectContext(ws, "stripe");
    expect(short).toContain("## Open issues (2 open · 1 done)");
    expect(short).not.toContain("Spike webhooks");

    const full = await buildProjectContext(ws, "stripe", { full: true });
    expect(full).toContain("## Issues (2 open · 1 done · 0 canceled)");
    expect(full).toMatch(new RegExp(`### ${a.id} · Write plan\\n\\nTodo · Urgent[^\\n]*\\nchecklist 1/2\\n\\nDraft it\\.`));
    expect(full).toContain("- **mukul** · ");
    expect(full).toContain(`blocked by ${a.id} ⛔`);
    expect(full.indexOf(d.id)).toBeLessThan(full.indexOf("## Closed issues"));
    expect(full).toMatch(new RegExp(`## Closed issues\\n\\n### ${b.id} · Spike webhooks\\n\\nDone · No priority · closed 2026-12-08`));

    const capped = await buildProjectContext(ws, "stripe", { full: true, limit: 1 });
    expect(capped).toContain(`### ${a.id}`);
    expect(capped).not.toContain(`### ${d.id}`);
    expect(capped).toContain("…and 2 more issues not shown");
  });

  it("puts workstream and project background in the agent context", async () => {
    const { ws } = await planned();
    const i = await ws.create({ title: "Write plan", project: "stripe", cycle: "this", due: "fri", links: ["https://jira/PAY-1"] }, "mukul");
    const md = await buildContext(ws, i.id);
    expect(md).toContain("**Workstream:** Payments");
    expect(md).toContain("**Project — Stripe v3:** Migrate billing.");
    expect(md).toContain("this week");
    expect(md).toContain("https://jira/PAY-1");
  });
});
