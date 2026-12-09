import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { LinkResolver } from "../core/context";

/**
 * How a coding agent finds the Taskline workspace from inside a code repo.
 *
 * Resolution order:
 *   1. `--dir <path>` flag or `TASKLINE_DIR` env var
 *   2. A `.taskline.json` link file in the cwd or any parent:
 *        { "dir": "~/vault/Taskline", "project": "web-app", "actor": "agent:claude" }
 *      (the Obsidian plugin writes this via "Link a code repository")
 *   3. cwd (or a parent) *is* a workspace — contains `taskline.json`
 *      — or contains `Taskline/taskline.json`
 *   4. `~/.config/taskline/config.json` → { "dir": "…" }
 */
export interface Located {
  dir: string;
  project?: string;
  actor?: string;
  source: string;
}

export const LINK_FILE = ".taskline.json";
export const GLOBAL_CONFIG = path.join(os.homedir(), ".config", "taskline", "config.json");

const expand = (p: string, base: string) => {
  const home = p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p;
  return path.resolve(base, home);
};

function readJson(file: string): Record<string, string> | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

export function locateWorkspace(opts: { dir?: string; cwd?: string; env?: NodeJS.ProcessEnv } = {}): Located | undefined {
  const env = opts.env ?? process.env;
  const cwd = opts.cwd ?? process.cwd();
  if (opts.dir) return { dir: expand(opts.dir, cwd), source: "--dir" };
  if (env.TASKLINE_DIR) return { dir: expand(env.TASKLINE_DIR, cwd), project: env.TASKLINE_PROJECT, source: "TASKLINE_DIR" };

  let cur = cwd;
  for (;;) {
    const link = path.join(cur, LINK_FILE);
    if (fs.existsSync(link)) {
      const j = readJson(link);
      if (j?.dir) return { dir: expand(j.dir, cur), project: j.project, actor: j.actor, source: link };
    }
    if (fs.existsSync(path.join(cur, "taskline.json"))) return { dir: cur, source: "cwd" };
    if (fs.existsSync(path.join(cur, "Taskline", "taskline.json")))
      return { dir: path.join(cur, "Taskline"), source: "cwd" };
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }

  const g = readJson(GLOBAL_CONFIG);
  if (g?.dir) return { dir: expand(g.dir, os.homedir()), project: g.project, actor: g.actor, source: GLOBAL_CONFIG };
  return undefined;
}

/** Best-effort guess of who is calling, so activity logs say "agent:claude", not "unknown". */
export function detectActor(env: NodeJS.ProcessEnv = process.env, fallback?: string): string {
  if (env.TASKLINE_ACTOR) return env.TASKLINE_ACTOR;
  if (fallback) return fallback;
  if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT) return "agent:claude";
  if (Object.keys(env).some((k) => k.startsWith("CODEX_"))) return "agent:codex";
  if (env.CURSOR_TRACE_ID || env.CURSOR_AGENT) return "agent:cursor";
  if (env.GEMINI_CLI) return "agent:gemini";
  return env.USER || env.USERNAME || "human";
}

/** Vault root = nearest ancestor with `.obsidian/`, else the workspace's parent. */
export function vaultRoot(workspaceDir: string): string {
  let cur = workspaceDir;
  for (;;) {
    if (fs.existsSync(path.join(cur, ".obsidian"))) return cur;
    const up = path.dirname(cur);
    if (up === cur) return path.dirname(workspaceDir);
    cur = up;
  }
}

const SKIP = new Set([".obsidian", ".git", "node_modules", ".trash"]);

/** Resolve `[[wikilinks]]` against markdown files on disk, Obsidian-style (shortest path wins). */
export function diskLinkResolver(workspaceDir: string): LinkResolver {
  const root = vaultRoot(workspaceDir);
  let index: Map<string, string> | undefined;
  const build = () => {
    index = new Map();
    const walk = (dir: string, depth: number) => {
      if (depth > 12) return;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (SKIP.has(e.name)) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, depth + 1);
        else if (e.name.endsWith(".md")) {
          const rel = path.relative(root, full).replace(/\\/g, "/");
          const noExt = rel.slice(0, -3);
          const base = e.name.slice(0, -3).toLowerCase();
          const prev = index!.get(base);
          if (!prev || prev.length > rel.length) index!.set(base, rel);
          index!.set(noExt.toLowerCase(), rel);
        }
      }
    };
    walk(root, 0);
  };
  return async (link) => {
    if (!index) build();
    const rel = index!.get(link.toLowerCase().replace(/\.md$/, ""));
    if (!rel) return undefined;
    try {
      return { link, path: rel, content: fs.readFileSync(path.join(root, rel), "utf8") };
    } catch {
      return undefined;
    }
  };
}
