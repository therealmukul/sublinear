import { describe, expect, it } from "vitest";
import { activityFeed, reviewCount, reviewQueue } from "../src/core/activity";
import { buildIssueContext, buildProjectContext } from "../src/core/context";
import { formatLink, linkKind, parseLink } from "../src/core/links";
import { parseDue, parseSince, resolveWeek, weekOf, weekStart, ymd } from "../src/core/dates";
import { checklistProgress, extractWikilinks, parseIssue, parseProject, serializeIssue, serializeProject } from "../src/core/markdown";
import { buildReport } from "../src/core/report";
import { parseQuickAdd } from "../src/core/quickadd";
import { Workspace, type SublinearFs } from "../src/core/store";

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
title: Fix the thing
status: In Progress
important: true
project: web
week: 2026-W50
due: 2026-12-11
labels: [bug, auth]
agent: claude
links: ["[Spec](https://docs.google.com/document/d/1)"]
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
    expect(i).toMatchObject({ title: "Fix the thing", important: true, project: "web", week: "2026-W50", due: "2026-12-11", agent: "claude", labels: ["bug", "auth"] });
    expect(i.extra.custom_field).toBe("keep me");
    expect(i.comments.map((c) => c.author)).toEqual(["mukul", "agent:claude"]);
    expect(i.comments[0].body).toContain("Not a heading");
    expect(i.activity).toHaveLength(1);
    expect(checklistProgress(i.description)).toEqual({ done: 1, total: 2 });
    expect(extractWikilinks(i.description)).toEqual(["Spec Note", "Other"]);

    const again = parseIssue(serializeIssue(i), i.path);
    expect({ ...again, path: "" }).toEqual({ ...i, path: "" });
  });

  it("writes only the properties that are set", () => {
    const i = parseIssue("---\nid: SL-1\ntitle: Plain\nstatus: Todo\ncreated: 2026-12-01T00:00:00.000Z\n---\n# Plain\n", "issues/SL-1.md");
    const out = serializeIssue(i);
    expect(out).not.toMatch(/important|labels|links|agent|week|project/);
  });

  it("reads v1 files and rewrites them in the new shape", () => {
    const legacy = parseIssue(
      "---\nid: SL-3\ntitle: Old\nstatus: Backlog\npriority: high\ncycle: 2026-W49\nworkstream: payments\nassignee: agent:codex\nestimate: 3\npr: https://x/pr/1\nlinks: [https://doc]\n---\n# Old\n",
      "issues/SL-3.md",
    );
    expect(legacy).toMatchObject({ status: "Todo", important: true, week: "2026-W49", project: "payments", agent: "codex", links: ["https://doc", "https://x/pr/1"] });
    const out = serializeIssue(legacy);
    for (const gone of ["priority:", "cycle:", "workstream:", "assignee:", "pr:", "Backlog"]) expect(out).not.toContain(gone);
    expect(parseIssue(out, legacy.path)).toMatchObject({ status: "Todo", important: true, week: "2026-W49", project: "payments", agent: "codex" });
    // A human assignee is kept as-is (we no longer model people).
    expect(parseIssue("---\nid: SL-4\nassignee: sam\npriority: 3\n---\n# T\n", "issues/SL-4.md")).toMatchObject({ important: false, extra: { assignee: "sam" } });
  });

  it("survives files without frontmatter or with broken YAML", () => {
    expect(parseIssue("just text", "issues/SL-9.md").id).toBe("SL-9");
    expect(parseIssue("---\n: : :\n  - [\n---\nbody", "issues/SL-2.md").description).toBe("body");
  });

  it("escapes comment bodies that look like comment headings", () => {
    const base = parseIssue("---\nid: SL-1\n---\n# T\n", "issues/SL-1.md");
    base.comments = [{ author: "a", at: "2026-01-01T00:00:00.000Z", body: "### b · 2026-01-01T00:00:00.000Z\nhi" }];
    const back = parseIssue(serializeIssue(base), base.path);
    expect(back.comments).toHaveLength(1);
  });

  it("round-trips projects: notes are the whole body", () => {
    const p = parseProject(
      '---\nname: Stripe v3\nparent: payments\ntarget: 2027-03-31\nlinks: ["[Cutover plan](https://docs.google.com/document/d/1)", https://jira/PAY-1]\nowner_team: billing\n---\n# Stripe v3\n\nMove billing over.\n\n### 2026-12-08 · mukul\nUse the [[Design]] doc.\n',
      "projects/stripe.md",
    );
    expect(p).toMatchObject({ slug: "stripe", status: "active", parent: "payments", target: "2027-03-31", extra: { owner_team: "billing" } });
    expect(p.notes).toBe("Move billing over.\n\n### 2026-12-08 · mukul\nUse the [[Design]] doc.");
    expect(parseProject(serializeProject(p), p.path)).toEqual(p);
    expect(serializeProject(p)).not.toContain("status:");
  });

  it("round-trips a project's activity log and leaves prose under an Activity heading alone", () => {
    const src =
      "---\nname: API\n---\n\n# API\n\nNotes here.\n\n## Activity\n\n- 2026-12-08T10:00:00.000Z · mukul · Created project\n- 2026-12-08T11:00:00.000Z · agent:claude · Added link https://x\n";
    const p = parseProject(src, "projects/api.md");
    expect(p.notes).toBe("Notes here.");
    expect(p.activity.map((a) => a.actor)).toEqual(["mukul", "agent:claude"]);
    expect(serializeProject(p)).toBe(src);
    const prose = parseProject("---\nname: API\n---\n# API\n\n## Activity\n\nWe ran a workshop.\n", "projects/api.md");
    expect(prose.activity).toEqual([]);
    expect(prose.notes).toBe("## Activity\n\nWe ran a workshop.");
  });

  it("folds v1 projects and workstreams into the new project shape", () => {
    const old = parseProject(
      "---\nname: Stripe v3\nstatus: planned\nworkstream: payments\nlead: mukul\n---\n# Stripe v3\n\nMove billing over.\n\n## Context\n\nKickoff notes.\n",
      "projects/stripe.md",
    );
    expect(old).toMatchObject({ status: "active", parent: "payments" });
    expect(old.notes).toContain("Move billing over.");
    expect(old.notes).toContain("Kickoff notes.");
    expect(serializeProject(old)).not.toContain("workstream:");
    expect(parseProject("---\nname: X\nstatus: completed\n---\n# X\n", "projects/x.md").status).toBe("done");
  });
});

describe("quick add", () => {
  it("parses tokens", () => {
    expect(parseQuickAdd("Fix login redirect #bug #auth @claude +web due:fri week:next !")).toEqual({
      title: "Fix login redirect",
      labels: ["bug", "auth"],
      agent: "claude",
      project: "web",
      due: "fri",
      week: "next",
      important: true,
    });
    expect(parseQuickAdd("Plan cycle:this").week).toBe("this");
    expect(parseQuickAdd("Talk to @agent:codex").agent).toBe("codex");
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
    const u = await ws.update(i.id, { status: "done", important: true, labels: ["bug"] }, "mukul");
    expect(u.status).toBe("Done");
    expect(u.completedAt).toBeDefined();
    expect(u.activity.map((a) => a.text)).toEqual(["Created issue", "Status Todo → Done", "Important no → yes", "Labels none → bug"]);
    const r = await ws.update(i.id, { status: "todo" }, "mukul");
    expect(r.completedAt).toBeUndefined();
  });

  it("has five fixed statuses and derives the backlog from having no week", async () => {
    const { ws } = await fresh();
    expect(ws.resolveStatus("wip")).toBe("In Progress");
    expect(ws.resolveStatus("review")).toBe("In Review");
    expect(ws.resolveStatus("cancelled")).toBe("Canceled");
    expect(ws.resolveStatus("backlog")).toBe("Todo");
    expect(() => ws.resolveStatus("nope")).toThrow(/Unknown status/);
    const a = await ws.create({ title: "Someday" }, "m");
    const b = await ws.create({ title: "Now", week: "this" }, "m");
    expect(ws.query({ backlog: true }).map((i) => i.id)).toEqual([a.id]);
    await ws.update(b.id, { week: undefined }, "m");
    expect(ws.query({ backlog: true })).toHaveLength(2);
  });

  it("start claims; any change by the claimant renews; finishing releases", async () => {
    const { ws, c } = await fresh();
    const i = await ws.create({ title: "A", agent: "claude" }, "mukul");
    const started = await ws.start(i.id, "agent:claude");
    expect(started).toMatchObject({ status: "In Progress", claimedBy: "agent:claude" });
    await expect(ws.start(i.id, "agent:codex")).rejects.toThrow(/being worked on by agent:claude/);
    c.advance(25 * 60_000);
    await ws.comment(i.id, "halfway", "agent:claude"); // renews the claim
    c.advance(25 * 60_000);
    expect(ws.isLeaseActive(ws.require(i.id))).toBe(true);
    c.advance(31 * 60_000); // silent for too long: claim lapses
    expect(ws.isLeaseActive(ws.require(i.id))).toBe(false);
    const taken = await ws.start(i.id, "agent:codex");
    expect(taken.claimedBy).toBe("agent:codex");
    const done = await ws.finish(i.id, "agent:codex", { summary: "Drafted [[Plan]]", links: ["https://x/doc"] });
    expect(done).toMatchObject({ status: "In Review", claimedBy: undefined, links: ["https://x/doc"] });
    await expect(ws.finish(i.id, "agent:codex", {})).rejects.toThrow(/summary is required/);
    expect((await ws.finish(i.id, "mukul", {})).status).toBe("Done");
  });

  it("next() only hands out work delegated to that agent, this week first", async () => {
    const { ws, c } = await fresh();
    await ws.create({ title: "Not delegated", important: true }, "m");
    await ws.create({ title: "Codex's", agent: "codex" }, "m");
    c.advance(1000);
    const later = await ws.create({ title: "Later", agent: "claude", important: true }, "m");
    c.advance(1000);
    const now = await ws.create({ title: "This week", agent: "claude", week: "this" }, "m");
    expect(ws.next("agent:claude")?.id).toBe(now.id);
    await ws.update(now.id, { status: "done" }, "m");
    expect(ws.next("agent:claude")?.id).toBe(later.id);
  });

  it("inbox surfaces new human feedback; needsYou surfaces reviews and questions", async () => {
    const { ws, c } = await fresh();
    const i = await ws.create({ title: "A", agent: "claude" }, "mukul");
    await ws.start(i.id, "agent:claude");
    c.advance(1000);
    await ws.comment(i.id, "Which region first?", "agent:claude");
    expect(ws.needsYou("mukul").questions.map((x) => x.id)).toEqual([i.id]);
    c.advance(1000);
    await ws.comment(i.id, "EU first", "mukul");
    expect(ws.needsYou("mukul").questions).toHaveLength(0);
    expect(ws.inbox("agent:claude").map((x) => x.id)).toEqual([i.id]);
    c.advance(1000);
    await ws.finish(i.id, "agent:claude", { summary: "Done for EU" });
    expect(ws.inbox("agent:claude")).toHaveLength(0);
    expect(ws.needsYou("mukul").review.map((x) => x.id)).toEqual([i.id]);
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

  it("migrates a v1 workspace in place", async () => {
    const fs = new MemFs();
    const c = clock();
    fs.files.set("sublinear.json", JSON.stringify({ version: 1, key: "SL", statuses: [], members: ["sam"], leaseMinutes: 30, labels: [], agents: [] }));
    fs.files.set("workstreams/payments.md", "---\nname: Payments\nstatus: active\n---\n# Payments\n\nBilling.\n");
    fs.files.set("projects/stripe.md", "---\nname: Stripe v3\nworkstream: payments\n---\n# Stripe v3\n\nMove billing.\n");
    fs.files.set("issues/SL-1.md", "---\nid: SL-1\ntitle: Old\nstatus: Backlog\npriority: 1\ncycle: 2026-W50\nproject: stripe\n---\n# Old\n");
    const ws = new Workspace(fs, c.now);
    await ws.load();
    expect(ws.children(undefined).map((p) => p.slug)).toEqual(["payments"]);
    expect(ws.query({ project: "payments" }).map((i) => i.id)).toEqual(["SL-1"]);
    expect(await ws.migrate()).toEqual({ issues: 1, projects: 2 });
    expect(fs.files.get("issues/SL-1.md")).toContain("important: true");
    expect(fs.files.get("issues/SL-1.md")).toContain("week: 2026-W50");
  });
});

describe("dates", () => {
  // Tuesday 8 Dec 2026, local time.
  const now = new Date(2026, 11, 8, 10, 0);

  it("computes ISO weeks, including across year boundaries", () => {
    expect(weekOf(now)).toBe("2026-W50");
    expect(weekOf(new Date(2027, 0, 1))).toBe("2026-W53");
    expect(weekOf(new Date(2025, 11, 29))).toBe("2026-W01");
    expect(ymd(weekStart("2026-W50"))).toBe("2026-12-07");
    expect(resolveWeek("next", now)).toBe("2026-W51");
    expect(resolveWeek("last", now)).toBe("2026-W49");
    expect(resolveWeek("+3", now)).toBe("2026-W53");
    expect(resolveWeek("2026w5", now)).toBe("2026-W05");
    expect(() => resolveWeek("soon", now)).toThrow(/Unknown week/);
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

describe("projects and planning", () => {
  async function planned() {
    const f = await fresh();
    const { ws } = f;
    await ws.upsertProject("payments", { name: "Payments", notes: "Billing systems." }, "mukul");
    await ws.upsertProject("team", { name: "Team" }, "mukul");
    await ws.upsertProject("stripe", { name: "Stripe v3", parent: "payments", target: "2027-03-31", notes: "Migrate billing." }, "mukul");
    return f;
  }

  it("nests projects and queries include sub-projects", async () => {
    const { ws } = await planned();
    const a = await ws.create(parseQuickAdd("Cutover plan +stripe due:fri week:this !"), "mukul");
    expect(a).toMatchObject({ project: "stripe", week: ws.currentWeek(), important: true });
    expect(a.due).toBe(parseDue("fri", ws.now()));
    const b = await ws.create(parseQuickAdd("Hiring loop +Team"), "mukul");
    expect(b.project).toBe("team");
    await expect(ws.create({ title: "x", project: "nope" }, "mukul")).rejects.toThrow(/Unknown project "nope"/);
    expect(ws.query({ project: "payments" }).map((i) => i.id)).toEqual([a.id]);
    expect(ws.query({ week: "this" }).map((i) => i.id)).toEqual([a.id]);
    expect(ws.query({ dueBefore: "+7d" }).map((i) => i.id)).toEqual([a.id]);
    expect(ws.rootOf("stripe")).toBe("payments");
    expect(ws.counts("payments")).toEqual({ open: 1, done: 0, total: 1 });
    await expect(ws.upsertProject("payments", { parent: "stripe" }, "mukul")).rejects.toThrow(/loop|inside/i);
    const moved = await ws.update(a.id, { week: "next", due: undefined }, "mukul");
    expect(moved.week).toBe(resolveWeek("next", ws.now()));
    expect(moved.due).toBeUndefined();
    expect(moved.activity.at(-1)!.text).toMatch(/^Due 2026-12-1\d → none$/);
  });

  it("keeps notes and links per project, surviving hand edits", async () => {
    const { ws, fs, c } = await planned();
    await ws.upsertProject("stripe", { link: "https://docs.google.com/document/d/1" }, "mukul");
    await ws.upsertProject("Stripe v3", { link: "https://docs.google.com/document/d/1", title: "Cutover plan" }, "mukul");
    await ws.upsertProject("stripe", { link: "https://docs.google.com/spreadsheets/d/2", title: "Capacity" }, "mukul");
    await ws.upsertProject("stripe", { note: "Kickoff: ship behind a flag." }, "mukul");
    const path = ws.project("stripe")!.path;
    await fs.write(path, (await fs.read(path)).replace("Kickoff:", "Kickoff (edited):"));
    c.advance(86_400_000);
    await ws.upsertProject("stripe", { note: "Finance wants weekly updates.", removeLink: "https://docs.google.com/spreadsheets/d/2" }, "agent:claude");
    await expect(ws.upsertProject("stripe", { removeLink: "https://nope" }, "mukul")).rejects.toThrow(/no link/);

    const p = ws.project("stripe")!;
    expect(p.links).toEqual(["[Cutover plan](https://docs.google.com/document/d/1)"]);
    expect(p.notes).toBe("Migrate billing.\n\n### 2026-12-08 · mukul\nKickoff (edited): ship behind a flag.\n\n### 2026-12-09 · agent:claude\nFinance wants weekly updates.");
    expect(parseProject(await fs.read(path), path)).toEqual(p);
  });

  it("puts project and parent-project notes in the agent context", async () => {
    const { ws } = await planned();
    await ws.upsertProject("stripe", { link: "https://docs.google.com/document/d/1", title: "Cutover plan" }, "mukul");
    const i = await ws.create({ title: "Write plan", project: "stripe", week: "this", due: "fri", description: "See [[Spec]].", links: ["https://jira/PAY-1"] }, "mukul");
    await ws.comment(i.id, "Use the v2 API", "mukul");
    const md = await buildIssueContext(ws, i.id, {
      resolve: async (link) => (link === "Spec" ? { link, path: "Spec.md", content: "SPEC BODY" } : undefined),
    });
    expect(md).toContain(`# ${i.id}: Write plan`);
    expect(md).toContain("## Project: Stripe v3");
    expect(md).toContain("- Google Doc: [Cutover plan](https://docs.google.com/document/d/1)");
    expect(md).toContain("Migrate billing.");
    expect(md).toContain("## Part of: Payments\n\nBilling systems.");
    expect(md).toContain("this week");
    expect(md).toContain("https://jira/PAY-1");
    expect(md).toContain("SPEC BODY");
    expect(md).toContain("Use the v2 API");
    expect(md).toContain(`sublinear start ${i.id}`);
  });

  it("writes out every issue in full mode, open first, with a limit", async () => {
    const { ws, c } = await planned();
    const a = await ws.create({ title: "Write plan", project: "stripe", important: true, description: "Draft it.\n\n- [x] outline\n- [ ] rollout" }, "mukul");
    await ws.comment(a.id, "Include rollback", "mukul");
    const b = await ws.create({ title: "Spike webhooks", project: "stripe" }, "mukul");
    c.advance(60_000);
    await ws.update(b.id, { status: "Done" }, "mukul");
    const d = await ws.create({ title: "Old idea", project: "stripe" }, "mukul");

    const short = await buildProjectContext(ws, "stripe");
    expect(short).toContain("## Open issues (2 open · 1 done)");
    expect(short).not.toContain("Spike webhooks");

    const full = await buildProjectContext(ws, "stripe", { full: true });
    expect(full).toContain("## Issues (2 open · 1 done)");
    expect(full).toMatch(new RegExp(`### ${a.id} · Write plan\\n\\nTodo · ★ important\\nchecklist 1/2\\n\\nDraft it\\.`));
    expect(full).toContain("- **mukul** · ");
    expect(full.indexOf(d.id)).toBeLessThan(full.indexOf("## Closed issues"));
    expect(full).toMatch(new RegExp(`## Closed issues\\n\\n### ${b.id} · Spike webhooks\\n\\nDone · closed 2026-12-08`));
    // A parent project's briefing includes its sub-projects' issues.
    expect(await buildProjectContext(ws, "payments")).toContain("Write plan · Stripe v3");

    const capped = await buildProjectContext(ws, "stripe", { full: true, limit: 1 });
    expect(capped).toContain(`### ${a.id}`);
    expect(capped).not.toContain(`### ${d.id}`);
    expect(capped).toContain("…and 2 more issues not shown");
  });

  it("builds standup and weekly reports grouped by top-level project", async () => {
    const { ws, c } = await planned();
    const a = await ws.create({ title: "Ship cutover", project: "stripe", week: "this" }, "mukul");
    const b = await ws.create({ title: "Interview prep", project: "team", due: "today" }, "mukul");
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
    expect(buildReport(ws, { since: "7d", project: "team" }).markdown).not.toContain("Ship cutover");
  });

  it("parses titled links and recognises what they point at", () => {
    expect(parseLink("[Capacity](https://docs.google.com/spreadsheets/d/x)")).toEqual({ url: "https://docs.google.com/spreadsheets/d/x", title: "Capacity", kind: "Google Sheet" });
    expect(parseLink("https://github.com/a/b/pull/3")).toEqual({ url: "https://github.com/a/b/pull/3", title: undefined, kind: "GitHub PR" });
    expect(linkKind("https://example.com")).toBe("Link");
    expect(formatLink("https://x", "A [b]")).toBe("[A  b](https://x)");
  });
});

describe("activity and review", () => {
  async function busy() {
    const f = await fresh();
    const { ws, c } = f;
    await ws.upsertProject("stripe", { name: "Stripe v3", notes: "Migrate billing." }, "mukul");
    const a = await ws.create({ title: "Write plan", project: "stripe", agent: "claude" }, "mukul");
    c.advance(60_000);
    await ws.start(a.id, "agent:claude");
    await ws.comment(a.id, "Drafted the outline", "agent:claude");
    c.advance(60_000);
    await ws.upsertProject("stripe", { link: "https://docs.google.com/document/d/1", title: "Plan" }, "agent:claude");
    c.advance(60_000);
    const b = await ws.create({ title: "Unrelated", agent: "codex" }, "mukul");
    await ws.start(b.id, "agent:codex");
    return { ...f, a, b };
  }

  it("merges issue and project activity, newest first, and tells people from agents", async () => {
    const { ws, a, b } = await busy();
    const feed = activityFeed(ws);
    expect(feed[0].key).toBe(b.id);
    expect(feed.filter((e) => e.key === b.id).map((e) => [e.actor, e.agent])).toContainEqual(["agent:codex", true]);
    expect(feed.map((e) => e.at)).toEqual([...feed.map((e) => e.at)].sort().reverse());
    expect(feed.find((e) => e.type === "comment")).toMatchObject({ key: a.id, text: "Drafted the outline", agent: true, reviewed: false });
    expect(feed.find((e) => e.key === "project:stripe" && e.agent)).toMatchObject({ text: "Added link Plan (https://docs.google.com/document/d/1)" });
    expect(activityFeed(ws, { who: "people" }).every((e) => !e.agent && e.reviewed)).toBe(true);
    expect(activityFeed(ws, { project: "stripe" }).some((e) => e.key === b.id)).toBe(false);
    expect(activityFeed(ws, { since: "2026-12-08T10:02:30.000Z" }).map((e) => e.key)).toEqual([b.id, b.id, b.id]);
  });

  it("keeps agent work unreviewed until a person marks it reviewed", async () => {
    const { ws, fs, c, a, b } = await busy();
    expect(reviewQueue(ws).map((i) => i.key)).toEqual([b.id, "project:stripe", a.id]);
    await expect(ws.markReviewed([a.id], "agent:claude")).rejects.toThrow(/Only the user/);
    await ws.markReviewed([a.id, "project:stripe"], "mukul");
    expect(reviewQueue(ws).map((i) => i.key)).toEqual([b.id]);
    expect(JSON.parse(fs.files.get("reviewed.json")!).reviewed[a.id]).toBe(ws.now().toISOString());
    // New agent work after the review shows up again; the user's own doesn't.
    c.advance(1000);
    await ws.comment(a.id, "LGTM", "mukul");
    expect(reviewQueue(ws).map((i) => i.key)).toEqual([b.id]);
    await ws.comment(a.id, "Added rollback steps", "agent:claude");
    expect(reviewQueue(ws).find((i) => i.key === a.id)!.events.map((e) => e.text)).toEqual(["Added rollback steps"]);
    expect(reviewCount(ws)).toEqual({ events: 3, items: 2 }); // codex: status + started; claude: the comment
    // Review state survives a reload.
    await ws.load();
    expect(reviewCount(ws).items).toBe(2);
  });
});
