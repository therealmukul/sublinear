import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

/** End-to-end tests against the built binaries (run `npm run build` first). */
const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "dist", "taskline.cjs");

let tmp: string;
let repo: string;
let wsDir: string;

function tl(args: string[], actor = "agent:claude"): string {
  return execFileSync("node", [CLI, ...args], {
    cwd: repo,
    env: { ...process.env, TASKLINE_ACTOR: actor, CLAUDECODE: "" },
    encoding: "utf8",
  });
}

beforeAll(() => {
  if (!fs.existsSync(CLI)) throw new Error("Run `npm run build` before the agent tests");
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "taskline-"));
  fs.mkdirSync(path.join(tmp, "vault", ".obsidian"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "vault", "Design.md"), "# Design\nUse optimistic locking.");
  repo = path.join(tmp, "repo");
  fs.mkdirSync(repo);
  wsDir = path.join(tmp, "vault", "Taskline");
  execFileSync("node", [CLI, "init", "--dir", wsDir]);
  tl(["link", "--dir", wsDir, "--project", "api", "--skill", "--agents-md"]);
});

describe("taskline CLI", () => {
  it("links a repo with skill + AGENTS.md", () => {
    expect(JSON.parse(fs.readFileSync(path.join(repo, ".taskline.json"), "utf8"))).toMatchObject({ dir: wsDir, project: "api" });
    expect(fs.existsSync(path.join(repo, ".claude/skills/taskline/SKILL.md"))).toBe(true);
    expect(fs.readFileSync(path.join(repo, "AGENTS.md"), "utf8")).toContain("taskline next --claim");
    // Re-linking replaces the section instead of duplicating it.
    tl(["link", "--dir", wsDir, "--project", "api", "--agents-md"]);
    expect(fs.readFileSync(path.join(repo, "AGENTS.md"), "utf8").match(/Issue tracking \(Taskline\)/g)).toHaveLength(1);
  });

  it("runs the full agent loop", () => {
    const created = JSON.parse(tl(["create", "Add locking p1 #feature", "-d", "Per [[Design]]\n\n- [ ] impl\n- [ ] tests", "--json"], "mukul"));
    expect(created).toMatchObject({ id: "TL-1", priority: 1, labels: ["feature"], project: "api" });

    const next = JSON.parse(tl(["next", "--claim", "--json"]));
    expect(next).toMatchObject({ id: "TL-1", status: "In Progress", claimedBy: "agent:claude" });

    expect(() => tl(["claim", "TL-1"], "agent:codex")).toThrow();

    const ctx = tl(["context", "TL-1"]);
    expect(ctx).toContain("Use optimistic locking.");

    tl(["check", "TL-1", "1"]);
    tl(["note", "TL-1", "impl done"]);
    const done = JSON.parse(tl(["done", "TL-1", "--summary", "Implemented + tested", "--pr", "https://x/pr/1", "--json"]));
    expect(done).toMatchObject({ status: "In Review", claimedBy: null, pr: "https://x/pr/1", progress: { done: 1, total: 2 } });

    tl(["comment", "TL-1", "Rename the helper please"], "mukul");
    expect(JSON.parse(tl(["inbox", "--json"]))[0].id).toBe("TL-1");

    const file = fs.readFileSync(path.join(wsDir, "issues", "TL-1.md"), "utf8");
    expect(file).toContain("### agent:claude");
    expect(file).toContain("· agent:claude · impl done");
  });

  it("reports where the workspace came from", () => {
    const w = JSON.parse(tl(["where", "--json"]));
    expect(w).toMatchObject({ dir: wsDir, actor: "agent:claude", project: "api" });
  });
});

describe("taskline MCP server", () => {
  it("speaks JSON-RPC over stdio", async () => {
    const child = spawn("node", [CLI, "mcp"], { cwd: repo, env: { ...process.env, TASKLINE_ACTOR: "" } });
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
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "taskline_create", arguments: { title: "From MCP #chore" } } });
    send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "taskline_show", arguments: { id: "TL-404" } } });
    send({ jsonrpc: "2.0", id: 5, method: "bogus" });
    await new Promise((r) => setTimeout(r, 800));
    child.stdin.end();
    await new Promise((r) => child.on("close", r));

    const byId = Object.fromEntries(lines.map((l) => [l.id, l]));
    expect(byId[1].result.serverInfo.name).toBe("taskline");
    expect(byId[2].result.tools.map((t: any) => t.name)).toContain("taskline_next");
    expect(byId[3].result.content[0].text).toMatch(/Created TL-\d+/);
    expect(byId[4].result.isError).toBe(true);
    expect(byId[5].error.code).toBe(-32601);

    // Actor was derived from the MCP client name.
    const created = fs.readdirSync(path.join(wsDir, "issues")).map((f) => fs.readFileSync(path.join(wsDir, "issues", f), "utf8")).find((s) => s.includes("From MCP"))!;
    expect(created).toContain("created_by: agent:claude");
  });
});
