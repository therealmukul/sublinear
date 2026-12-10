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
  tl(["workstream", "add", "Payments platform", "--slug", "payments", "-d", "Billing and invoicing."], "mukul");
  tl(["project", "add", "Stripe v3", "--slug", "api", "--ws", "payments", "--target", "2027-03-31"], "mukul");
});

describe("sublinear CLI", () => {
  it("shows the workstream → project structure", () => {
    const out = tl(["projects"]);
    expect(out).toMatch(/payments\s+Payments platform/);
    expect(out).toMatch(/\n  api\s+Stripe v3 {2}\[active, target 2027-03-31\]/);
  });

  it("keeps a context space per project", () => {
    tl(["project", "link", "api", "https://docs.google.com/spreadsheets/d/abc", "--title", "Rollout tracker"], "mukul");
    tl(["project", "note", "api", "Decided: dual-write for two weeks. See [[Design]]."], "mukul");
    const out = tl(["project", "show", "api"]);
    expect(out).toContain("- Google Sheet: [Rollout tracker](https://docs.google.com/spreadsheets/d/abc)");
    expect(out).toMatch(/### \d{4}-\d{2}-\d{2} · mukul\nDecided: dual-write/);
    expect(out).toContain("### [[Design]] (Design.md)");
    const file = fs.readFileSync(path.join(wsDir, "projects", "api.md"), "utf8");
    expect(file).toContain("## Context");
    tl(["project", "unlink", "api", "https://docs.google.com/spreadsheets/d/abc"], "mukul");
    expect(JSON.parse(tl(["project", "show", "api", "--json"])).links).toEqual([]);

    tl(["workstream", "link", "payments", "https://grafana.example.com/d/pay", "--title", "Payments dashboard"], "mukul");
    tl(["workstream", "note", "payments", "On-call handoff is Mondays."], "mukul");
    const wsOut = tl(["workstream", "show", "payments"]);
    expect(wsOut).toContain("- Link: [Payments dashboard](https://grafana.example.com/d/pay)");
    expect(wsOut).toContain("On-call handoff is Mondays.");
    expect(wsOut).toContain("- **Projects:** Stripe v3 (api)");
    const full = JSON.parse(tl(["project", "show", "api", "--full", "--json"]));
    expect(full.markdown).toContain("## Issues (");
    expect(full.issues.every((i: any) => "description" in i)).toBe(true);
    expect(JSON.parse(tl(["project", "show", "api", "--json"])).issues.every((i: any) => !("description" in i))).toBe(true);
    expect(() => tl(["call", "add_context", '{"project":"api","workstream":"payments","note":"x"}'])).toThrow(/exactly one/);
  });

  it("plans a week and writes reports", () => {
    const a = JSON.parse(tl(["create", "Review RFC p2 +payments due:fri", "--json"], "mukul"));
    expect(a).toMatchObject({ workstream: "payments", project: null, cycle: null });
    expect(a.due).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const planned = JSON.parse(tl(["plan", a.id, "--cycle", "this", "--json"], "mukul"));
    expect(planned[0].cycle).toMatch(/^\d{4}-W\d{2}$/);
    expect(tl(["week"])).toContain(`Planned (1):\n  ${a.id}`);
    expect(tl(["ls", "--ws", "payments", "--cycle", "this"])).toContain("Review RFC");
    expect(tl(["status"])).toContain("This week (1)");
    expect(() => tl(["plan", a.id, "--due", "whenever"])).toThrow(/Can't read due date/);
    tl(["update", a.id, "--status", "done"], "mukul");
    expect(tl(["report", "--standup"])).toContain(`**Done**\n- ${a.id} Review RFC`);
    expect(tl(["report", "--since", "7d"])).toContain("## Payments platform");
  });

  it("runs the full agent loop", () => {
    const created = JSON.parse(tl(["create", "Add locking p1 #feature +api", "-d", "Per [[Design]]\n\n- [ ] impl\n- [ ] tests", "--json"], "mukul"));
    expect(created).toMatchObject({ priority: 1, labels: ["feature"], project: "api", workstream: "payments" });

    const next = JSON.parse(tl(["next", "--claim", "--json"]));
    const id = created.id;
    expect(next).toMatchObject({ id, status: "In Progress", claimedBy: "agent:claude" });

    expect(() => tl(["claim", id], "agent:codex")).toThrow();

    const ctx = tl(["context", id]);
    expect(ctx).toContain("Use optimistic locking.");
    expect(ctx).toContain("**Workstream — Payments platform:** Billing and invoicing.");

    tl(["check", id, "1"]);
    tl(["note", id, "impl done"]);
    const done = JSON.parse(tl(["done", id, "--summary", "Drafted [[Locking plan]]", "--link", "https://x/doc/1", "--json"]));
    expect(done).toMatchObject({ status: "In Review", claimedBy: null, links: ["https://x/doc/1"], progress: { done: 1, total: 2 } });

    tl(["comment", id, "Rename the helper please"], "mukul");
    expect(JSON.parse(tl(["inbox", "--json"]))[0].id).toBe(id);

    const file = fs.readFileSync(path.join(wsDir, "issues", `${id}.md`), "utf8");
    expect(file).toContain("### agent:claude");
    expect(file).toContain("· agent:claude · impl done");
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
    send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "sublinear_show", arguments: { id: "SL-404" } } });
    send({ jsonrpc: "2.0", id: 5, method: "bogus" });
    await new Promise((r) => setTimeout(r, 800));
    child.stdin.end();
    await new Promise((r) => child.on("close", r));

    const byId = Object.fromEntries(lines.map((l) => [l.id, l]));
    expect(byId[1].result.serverInfo.name).toBe("sublinear");
    expect(byId[2].result.tools.map((t: any) => t.name)).toEqual(expect.arrayContaining(["sublinear_week", "sublinear_plan", "sublinear_report", "sublinear_add_project"]));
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
