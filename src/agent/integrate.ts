import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { GLOBAL_CONFIG, LINK_FILE } from "./locate";

/**
 * Wiring a code repository to the tracker so agents working in it find
 * Taskline with zero configuration. Shared by the Obsidian plugin and CLI.
 */

export const AGENTS_MD_MARKER = "<!-- taskline -->";

export function agentsMdSection(project?: string): string {
  return `${AGENTS_MD_MARKER}
## Issue tracking (Taskline)

Work for this repo is tracked in Taskline${project ? ` (project \`${project}\`)` : ""}, a Linear-style tracker that the
humans on this project watch live in Obsidian. Use the \`taskline\` CLI (or the \`taskline_*\` MCP tools):

- Start of session: \`taskline status\` then \`taskline inbox\` (handle review feedback first).
- Pick work: \`taskline next --claim\`, or \`taskline claim <ID>\` for a specific issue.
- Before coding: \`taskline context <ID>\` — full brief incl. acceptance criteria and linked notes.
- While working: \`taskline note <ID> "…"\`, \`taskline check <ID> <n>\`, \`taskline heartbeat <ID>\`.
- Questions: \`taskline comment <ID> "…"\` and stop. Follow-ups: \`taskline create "…" --parent <ID>\`.
- Finish: \`taskline done <ID> --summary "what changed + how verified" --pr <url>\` (moves to In Review).
${AGENTS_MD_MARKER}
`;
}

export interface LinkOptions {
  repo: string;
  workspaceDir: string;
  project?: string;
  actor?: string;
  skill?: string; // SKILL.md content to install, if any
  agentsMd?: boolean;
}

export function linkRepo(o: LinkOptions): string[] {
  const done: string[] = [];
  const repo = path.resolve(expandHome(o.repo));
  if (!fs.existsSync(repo) || !fs.statSync(repo).isDirectory()) throw new Error(`${repo} is not a directory`);

  const link: Record<string, string> = { dir: o.workspaceDir };
  if (o.project) link.project = o.project;
  if (o.actor) link.actor = o.actor;
  fs.writeFileSync(path.join(repo, LINK_FILE), JSON.stringify(link, null, 2) + "\n");
  done.push(`wrote ${LINK_FILE}`);

  if (o.skill) {
    const target = path.join(repo, ".claude", "skills", "taskline", "SKILL.md");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, o.skill);
    done.push("installed .claude/skills/taskline/SKILL.md");
  }

  if (o.agentsMd) {
    const file = path.join(repo, "AGENTS.md");
    const prev = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    const section = agentsMdSection(o.project);
    let next: string;
    if (prev.includes(AGENTS_MD_MARKER)) {
      const re = new RegExp(`${AGENTS_MD_MARKER}[\\s\\S]*?${AGENTS_MD_MARKER}\\n?`);
      next = prev.replace(re, section);
    } else next = (prev ? prev.trimEnd() + "\n\n" : "# Agent instructions\n\n") + section;
    fs.writeFileSync(file, next);
    done.push(prev ? "updated AGENTS.md" : "created AGENTS.md");
  }
  return done;
}

export const CLI_HOME = path.join(os.homedir(), ".taskline");
export const CLI_PATH = path.join(CLI_HOME, "taskline.cjs");
export const SHIM_PATH = path.join(os.homedir(), ".local", "bin", "taskline");

/** Install the bundled CLI to ~/.taskline and a `taskline` shim in ~/.local/bin. */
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

function expandHome(p: string) {
  return p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p;
}
