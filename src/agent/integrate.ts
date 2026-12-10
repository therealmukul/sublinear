import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { GLOBAL_CONFIG } from "./locate";

/**
 * Machine-wide wiring so Claude Code / Codex sessions anywhere know about
 * Sublinear. Shared by the CLI's `setup` command and the Obsidian plugin.
 */

export const AGENTS_MD_MARKER = "<!-- sublinear -->";

export function agentsMdSection(): string {
  return `${AGENTS_MD_MARKER}
## My work tracker (Sublinear)

I track all my work in Sublinear, inside my Obsidian vault: projects (ongoing areas or efforts with a target date, each
with its own notes and links) and the issues in them, planned week by week. When I ask about my tasks, my week, what's
on my plate, a standup or status update, or to track/plan something, use the \`sublinear_*\` MCP tools (or the
\`sublinear\` CLI):

- Orient: \`sublinear status\` (my week, overdue, to review, projects). Read a project: \`sublinear show <project>\`.
- Capture: \`sublinear add "Title +project due:fri week:this"\`, always under the right project.
- Plan: \`sublinear set <ID…> --week next --due fri\`.
- Save project context (docs, decisions): \`sublinear project <slug> --note "…"\` or \`--link <url> --title "…"\`.
- Report: \`sublinear report --standup\` or \`sublinear report --since 7d\`.
- Doing a task yourself: \`sublinear show <ID>\`, \`sublinear start <ID>\`, \`sublinear comment\` for progress, then
  \`sublinear done <ID> --summary "…"\` (moves it to In Review for me).
- Activity: \`sublinear activity\` shows who did what (people and agents). I review all agent work; never mark it reviewed yourself.
${AGENTS_MD_MARKER}
`;
}

export const CLI_HOME = path.join(os.homedir(), ".sublinear");
export const CLI_PATH = path.join(CLI_HOME, "sublinear.cjs");
export const SHIM_PATH = path.join(os.homedir(), ".local", "bin", "sublinear");

/** Install the bundled CLI to ~/.sublinear and a `sublinear` shim in ~/.local/bin. */
export function installCli(cliSource: string, workspaceDir: string): { shim: string; onPath: boolean } {
  fs.mkdirSync(CLI_HOME, { recursive: true });
  fs.writeFileSync(CLI_PATH, cliSource, { mode: 0o755 });
  fs.mkdirSync(path.dirname(SHIM_PATH), { recursive: true });
  fs.writeFileSync(SHIM_PATH, `#!/bin/sh\nexec node "${CLI_PATH}" "$@"\n`, { mode: 0o755 });
  // Default workspace for agents running anywhere on this machine.
  fs.mkdirSync(path.dirname(GLOBAL_CONFIG), { recursive: true });
  let prev: Record<string, string> = {};
  try {
    prev = JSON.parse(fs.readFileSync(GLOBAL_CONFIG, "utf8"));
  } catch {
    /* fresh */
  }
  fs.writeFileSync(GLOBAL_CONFIG, JSON.stringify({ ...prev, dir: workspaceDir }, null, 2) + "\n");
  const onPath = (process.env.PATH ?? "").split(path.delimiter).includes(path.dirname(SHIM_PATH));
  return { shim: SHIM_PATH, onPath };
}

export function cliInstalled(): boolean {
  return fs.existsSync(CLI_PATH) && fs.existsSync(SHIM_PATH);
}

// ───────────────────────────── machine-wide agent setup ─────────────────────────────

export const CLAUDE_SKILL_PATH = path.join(os.homedir(), ".claude", "skills", "sublinear", "SKILL.md");
export const CODEX_AGENTS_PATH = path.join(os.homedir(), ".codex", "AGENTS.md");

function upsertSection(file: string, section: string, header: string): "created" | "updated" {
  const prev = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  let next: string;
  if (prev.includes(AGENTS_MD_MARKER)) {
    next = prev.replace(new RegExp(`${AGENTS_MD_MARKER}[\\s\\S]*?${AGENTS_MD_MARKER}\\n?`), section);
  } else next = (prev ? prev.trimEnd() + "\n\n" : header) + section;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next);
  return prev ? "updated" : "created";
}

/**
 * Teach every Claude Code and Codex session on this machine about Sublinear,
 * whatever folder it runs in: a user-level Claude skill and a section in
 * Codex's global AGENTS.md.
 */
export function installGlobalAgentFiles(skill: string): string[] {
  fs.mkdirSync(path.dirname(CLAUDE_SKILL_PATH), { recursive: true });
  fs.writeFileSync(CLAUDE_SKILL_PATH, skill);
  const how = upsertSection(CODEX_AGENTS_PATH, agentsMdSection(), "# Global agent instructions\n\n");
  return [`Claude Code skill → ${CLAUDE_SKILL_PATH}`, `Codex instructions ${how} → ${CODEX_AGENTS_PATH}`];
}

export interface McpResult {
  client: "claude" | "codex" | "claude-desktop";
  status: "added" | "updated" | "already registered" | "not installed" | "failed";
  detail?: string;
}

/** Register the MCP server with the Claude Code and Codex CLIs (their desktop apps share this config). */
export function registerMcp(run: (cmd: string, args: string[]) => { status: number | null; output: string }): McpResult[] {
  const server = ["node", CLI_PATH, "mcp"];
  const clients: { client: McpResult["client"]; add: string[] }[] = [
    { client: "claude", add: ["mcp", "add", "sublinear", "-s", "user", "--", ...server] },
    { client: "codex", add: ["mcp", "add", "sublinear", "--", ...server] },
  ];
  return clients.map(({ client, add }) => {
    const probe = run(client, ["--version"]);
    if (probe.status === null || probe.status === 127) return { client, status: "not installed" };
    if (run(client, ["mcp", "get", "sublinear"]).status === 0) return { client, status: "already registered" };
    const r = run(client, add);
    return r.status === 0 ? { client, status: "added" } : { client, status: "failed", detail: r.output.trim().split("\n").pop() };
  });
}

/** Where the Claude desktop app (the regular chat) reads its MCP servers. */
export function claudeDesktopConfigPath(): string {
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "Claude", "claude_desktop_config.json");
  if (process.platform === "win32") return path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Claude", "claude_desktop_config.json");
  return path.join(os.homedir(), ".config", "Claude", "claude_desktop_config.json");
}

/**
 * Add the MCP server to the Claude desktop app's chat. Unlike the CLIs it has
 * no `mcp add` command, so merge into its JSON config — keeping every other
 * key, with a one-time backup. The app launches servers with a minimal PATH
 * and an arbitrary cwd, so use absolute paths for node and the CLI.
 */
export function registerClaudeDesktop(nodePath: string, file = claudeDesktopConfigPath()): McpResult {
  const client = "claude-desktop" as const;
  if (!fs.existsSync(path.dirname(file))) return { client, status: "not installed" };
  let cfg: Record<string, any> = {};
  if (fs.existsSync(file)) {
    try {
      cfg = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      return { client, status: "failed", detail: `can't parse ${file}: ${(e as Error).message}` };
    }
  }
  const entry = { command: nodePath, args: [CLI_PATH, "mcp"] };
  const prev = cfg.mcpServers?.sublinear;
  if (prev && JSON.stringify(prev) === JSON.stringify(entry)) return { client, status: "already registered" };
  if (fs.existsSync(file) && !fs.existsSync(file + ".sublinear-backup")) fs.copyFileSync(file, file + ".sublinear-backup");
  cfg.mcpServers = { ...(cfg.mcpServers ?? {}), sublinear: entry };
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  return { client, status: prev ? "updated" as McpResult["status"] : "added" };
}
