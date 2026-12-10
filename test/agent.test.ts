import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { registerClaudeDesktop } from "../src/agent/integrate";

/** End-to-end tests against the built binaries (run `npm run build` first). */
const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "dist", "sublinear.cjs");

let tmp: string;
let vault: string;
let wsDir: string;

function tl(args: string[], actor = "agent:claude"): string {
  return execFileSync("node", [CLI, ...args], {
    cwd: vault,
    env: { ...process.env, SUBLINEAR_ACTOR: actor, CLAUDECODE: "", SUBLINEAR_DIR: "" },
    encoding: "utf8",
  });
}

beforeAll(() => {
  if (!fs.existsSync(CLI)) throw new Error("Run `npm run build` before the agent tests");
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sublinear-")));
  fs.mkdirSync(path.join(tmp, "vault", ".obsidian"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "vault", "Design.md"), "# Design\nUse optimistic locking.");
  vault = path.join(tmp, "vault");
  wsDir = path.join(vault, "Sublinear");
  execFileSync("node", [CLI, "init", "--dir", wsDir]);
  tl(["project", "Payments platform", "--slug", "payments", "--notes", "Billing and invoicing."], "mukul");
  tl(["project", "api", "--name", "Stripe v3", "--parent", "payments", "--target", "2027-03-31"], "mukul");
});

describe("sublinear CLI", () => {
  it("shows the project tree", () => {
    const out = tl(["projects"]);
    expect(out).toMatch(/payments\s+Payments platform/);
    expect(out).toMatch(/\n  api\s+Stripe v3 {2}\[target 2027-03-31\]/);
  });

  it("keeps notes and links per project", () => {
    tl(["project", "api", "--link", "https://docs.google.com/spreadsheets/d/abc", "--title", "Rollout tracker"], "mukul");
    tl(["project", "api", "--note", "Decided: dual-write for two weeks. See [[Design]]."], "mukul");
    const out = tl(["show", "api"]);
    expect(out).toContain("- Google Sheet: [Rollout tracker](https://docs.google.com/spreadsheets/d/abc)");
    expect(out).toMatch(/### \d{4}-\d{2}-\d{2} · mukul\nDecided: dual-write/);
    expect(out).toContain("### [[Design]] (Design.md)");
    expect(out).toContain("- **Part of:** Payments platform (payments)");
    tl(["project", "api", "--unlink", "https://docs.google.com/spreadsheets/d/abc"], "mukul");
    expect(JSON.parse(tl(["show", "api", "--json"])).links).toEqual([]);
    const file = fs.readFileSync(path.join(wsDir, "projects", "api.md"), "utf8");
    expect(file).toContain("parent: payments");
    expect(file).not.toContain("## Context");
  });

  it("plans a week and writes reports", () => {
    const a = JSON.parse(tl(["add", "Review RFC +payments due:fri !", "--json"], "mukul"));
    expect(a).toMatchObject({ project: "payments", week: null, backlog: true, important: true });
    expect(a.due).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(tl(["ls", "--backlog"])).toContain("Review RFC");
    const planned = JSON.parse(tl(["plan", a.id, "--week", "this", "--json"], "mukul"));
    expect(planned.week).toMatch(/^\d{4}-W\d{2}$/);
    expect(tl(["status"])).toMatch(new RegExp(`Planned \\(1\\):\\n  ${a.id}`));
    expect(tl(["ls", "-p", "payments", "--cycle", "this"])).toContain("Review RFC");
    expect(() => tl(["set", a.id, "--due", "whenever"])).toThrow(/Can't read due date/);
    tl(["done", a.id], "mukul");
    expect(tl(["report", "--standup"])).toContain(`**Done**\n- ${a.id} Review RFC`);
    expect(tl(["report", "--since", "7d"])).toContain("## Payments platform");
  });

  it("runs the full agent loop", () => {
    const created = JSON.parse(tl(["add", "Add locking #feature +api @claude", "-d", "Per [[Design]]\n\n- [ ] impl\n- [ ] tests", "--json"], "mukul"));
    expect(created).toMatchObject({ labels: ["feature"], project: "api", agent: "claude", status: "Todo" });
    const id = created.id;

    // Codex has nothing delegated to it; Claude's start picks the issue up.
    expect(tl(["start"], "agent:codex")).toContain("Nothing delegated to agent:codex");
    const started = JSON.parse(tl(["start", "--json"]));
    expect(started).toMatchObject({ id, status: "In Progress", workingNow: "agent:claude" });
    expect(() => tl(["start", id], "agent:codex")).toThrow(/being worked on by agent:claude/);

    const ctx = tl(["show", id]);
    expect(ctx).toContain("Use optimistic locking.");
    expect(ctx).toContain("## Part of: Payments platform\n\nBilling and invoicing.");

    tl(["set", id, "--check", "1"]);
    tl(["comment", id, "impl done"]);
    expect(() => tl(["done", id])).toThrow(/summary is required/);
    const done = JSON.parse(tl(["done", id, "--summary", "Drafted [[Locking plan]]", "--link", "https://x/doc/1", "--json"]));
    expect(done).toMatchObject({ status: "In Review", workingNow: null, links: ["https://x/doc/1"], progress: { done: 1, total: 2 } });

    tl(["comment", id, "Rename the helper please"], "mukul");
    expect(JSON.parse(tl(["status", "--json"])).inbox.map((i: any) => i.id)).toContain(id);

    const file = fs.readFileSync(path.join(wsDir, "issues", `${id}.md`), "utf8");
    expect(file).toContain("### agent:claude");
    expect(file).toContain("agent: claude");
    expect(file).not.toMatch(/claimed_by|lease_until/);
  });

  it("shows who did what and keeps agent work unreviewed until the user reviews it", () => {
    const out = tl(["activity"], "mukul");
    expect(out).toMatch(/🤖 agent:claude {2}Started work {3}← not reviewed/);
    expect(out).toMatch(/👤 mukul {2}Created issue/);
    expect(tl(["status"], "mukul")).toMatch(/Agent work the user hasn't reviewed yet: \d+ updates? on \d+ items?/);
    const queue = JSON.parse(tl(["activity", "--unreviewed", "--json"], "mukul"));
    expect(queue.events.length).toBeGreaterThan(0);
    expect(queue.events.every((e: any) => e.agent && !e.reviewed)).toBe(true);
    expect(() => tl(["reviewed", "all"])).toThrow(/Only the user/);
    expect(tl(["reviewed", "all"], "mukul")).toContain("All agent work is reviewed.");
    expect(tl(["review"], "mukul")).toContain("All agent work has been reviewed.");
    tl(["project", "api", "--link", "https://figma.com/file/x", "--title", "Mocks"]);
    expect(tl(["activity", "api", "--unreviewed"], "mukul")).toContain("🤖 agent:claude  Added link Mocks (https://figma.com/file/x)");
    expect(fs.readFileSync(path.join(wsDir, "projects", "api.md"), "utf8")).toMatch(/## Activity\n\n- .* · mukul · Created project/);
  });

  it("migrates a v1 workspace", () => {
    fs.mkdirSync(path.join(wsDir, "workstreams"), { recursive: true });
    fs.writeFileSync(path.join(wsDir, "workstreams", "hiring.md"), "---\nname: Hiring\nstatus: active\n---\n# Hiring\n\nLoops.\n");
    fs.writeFileSync(path.join(wsDir, "issues", "SL-90.md"), "---\nid: SL-90\ntitle: Old one\nstatus: Backlog\npriority: 2\nworkstream: hiring\n---\n# Old one\n");
    expect(tl(["ls", "-p", "hiring"])).toContain("Old one");
    tl(["migrate"], "mukul");
    const f = fs.readFileSync(path.join(wsDir, "issues", "SL-90.md"), "utf8");
    expect(f).toContain("project: hiring");
    expect(f).toContain("important: true");
    expect(f).not.toContain("priority");
  });

  it("reports where the workspace came from", () => {
    const w = JSON.parse(tl(["where", "--json"]));
    expect(w).toMatchObject({ dir: wsDir, actor: "agent:claude", source: "cwd" });
  });
});

describe("sublinear MCP server", () => {
  it("speaks JSON-RPC over stdio", async () => {
    const child = spawn("node", [CLI, "mcp"], { cwd: vault, env: { ...process.env, SUBLINEAR_ACTOR: "", SUBLINEAR_DIR: "" } });
    const lines: any[] = [];
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        lines.push(JSON.parse(buf.slice(0, i)));
        buf = buf.slice(i + 1);
      }
    });
    const send = (m: object) => child.stdin.write(JSON.stringify(m) + "\n");
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" }, capabilities: {} } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "sublinear_create", arguments: { title: "From MCP #chore" } } });
    send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "sublinear_get", arguments: { id: "SL-404" } } });
    send({ jsonrpc: "2.0", id: 5, method: "bogus" });
    await new Promise((r) => setTimeout(r, 800));
    child.stdin.end();
    await new Promise((r) => child.on("close", r));

    const byId = Object.fromEntries(lines.map((l) => [l.id, l]));
    expect(byId[1].result.serverInfo.name).toBe("sublinear");
    expect(byId[2].result.tools.map((t: any) => t.name).sort()).toEqual(
      ["sublinear_activity", "sublinear_comment", "sublinear_create", "sublinear_done", "sublinear_get", "sublinear_list", "sublinear_project", "sublinear_report", "sublinear_start", "sublinear_status", "sublinear_update"].sort(),
    );
    expect(byId[3].result.content[0].text).toMatch(/Created SL-\d+/);
    expect(byId[4].result.isError).toBe(true);
    expect(byId[5].error.code).toBe(-32601);

    // Actor was derived from the MCP client name.
    const created = fs.readdirSync(path.join(wsDir, "issues")).map((f) => fs.readFileSync(path.join(wsDir, "issues", f), "utf8")).find((s) => s.includes("From MCP"))!;
    expect(created).toContain("created_by: agent:claude");
  });
});

describe("Claude desktop registration", () => {
  it("merges into the existing config, backs it up once, and is idempotent", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tl-desktop-"));
    const file = path.join(dir, "claude_desktop_config.json");
    fs.writeFileSync(file, JSON.stringify({ preferences: { theme: "dark" }, mcpServers: { other: { command: "x" } } }));
    expect(registerClaudeDesktop("/abs/node", file).status).toBe("added");
    const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(cfg.preferences).toEqual({ theme: "dark" });
    expect(cfg.mcpServers.other).toEqual({ command: "x" });
    expect(cfg.mcpServers.sublinear.command).toBe("/abs/node");
    expect(cfg.mcpServers.sublinear.args.at(-1)).toBe("mcp");
    expect(JSON.parse(fs.readFileSync(file + ".sublinear-backup", "utf8")).mcpServers.sublinear).toBeUndefined();
    expect(registerClaudeDesktop("/abs/node", file).status).toBe("already registered");
    expect(registerClaudeDesktop("/new/node", file).status).toBe("updated");
    expect(registerClaudeDesktop("/abs/node", path.join(dir, "missing", "c.json")).status).toBe("not installed");
  });
});
