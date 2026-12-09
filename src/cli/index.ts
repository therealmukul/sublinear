import * as fs from "node:fs";
import * as path from "node:path";
import SKILL from "../../skills/taskline/SKILL.md";
import { NodeFs } from "../agent/nodeFs";
import { spawnSync } from "node:child_process";
import { installCli, installGlobalAgentFiles, linkRepo, registerMcp } from "../agent/integrate";
import { LINK_FILE, locateWorkspace } from "../agent/locate";
import { NoWorkspaceError, openSession, type SessionOpts } from "../agent/session";
import { runTool, TOOLS } from "../agent/tools";
import { TasklineError, Workspace } from "../core/store";
import { serveMcp } from "../mcp/server";

const HELP = `taskline — Linear-style issues in your Obsidian vault, for humans and coding agents

Usage: taskline <command> [args] [--json] [--dir <workspace>] [--as <actor>] [--project <slug>]

Orient
  status                          counts, live agent claims, your issues, inbox
  inbox                           comments awaiting your response
  ls [text] [--mine] [--status s] [--assignee a] [--label l] [--parent id] [--all]
  show <id>                       issue details
  context <id>                    full agent brief (incl. linked vault notes)
  projects                        projects + repo paths

Work
  next [--claim] [--backlog] [--label l]   best next issue for you
  claim <id> [--minutes n] [--force]       take an exclusive lease, move to In Progress
  heartbeat <id>                  extend your lease
  note <id> <text>                progress note in the activity log
  check <id> <n|text> [--uncheck] tick an acceptance criterion
  comment <id> <body|->           comment ('-' reads stdin)
  done <id> --summary <s> [--pr url] [--complete]   hand off for review
  release <id> [--status s]       give up a claim

Plan
  create <title…> [-d desc|-] [--status s] [--priority 0-4] [--assignee a]
         [--label a,b] [--project p] [--parent id] [--blocked-by id,id] [--estimate n]
  update <id> [--title t] [--status s] [--priority n] [--assignee a] [--label a,b]
         [--add-label l] [--remove-label l] [--parent id] [--blocked-by ids]
         [--branch b] [--pr url] [-d desc] [--append text]
  project add <slug> --name <name> [--repo <path>] [--lead <who>]

Setup
  setup --vault <vault> [--no-mcp] [--no-global]
                                      one-shot machine setup: create the workspace, install this CLI
                                      to ~/.taskline + ~/.local/bin, add the Claude skill and Codex
                                      instructions globally, register the MCP server with claude/codex
  init [--dir <folder>] [--key TL]    create a workspace (normally the Obsidian plugin does this)
  link --dir <workspace> [--project p] [--actor a] [--skill] [--agents-md]
                                      write ${LINK_FILE} here (+ Claude skill, AGENTS.md section)
  where                               show which workspace/actor/project is in use
  skill [--print]                     install the Claude Code skill into ./.claude/skills/taskline
  mcp                                 run as an MCP server over stdio
  tools                               dump tool JSON schemas

Quick-add tokens in titles: p1 #bug @claude +project ^TL-3 !TL-9 ~3 >todo
`;

interface Parsed {
  pos: string[];
  flags: Record<string, string | true>;
  multi: Record<string, string[]>;
}

const BOOL_FLAGS = new Set(["no-mcp", "no-global", "skill", "agents-md", "json", "mine", "all", "claim", "backlog", "force", "complete", "uncheck", "print", "help", "h"]);
const ALIASES: Record<string, string> = { d: "description", desc: "description", p: "priority", s: "status", a: "assignee", l: "label", m: "mine" };

function parseArgs(argv: string[]): Parsed {
  const out: Parsed = { pos: [], flags: {}, multi: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      out.pos.push(...argv.slice(i + 1));
      break;
    }
    const m = a.match(/^--?([a-zA-Z][\w-]*)(?:=(.*))?$/);
    if (m && !(a.startsWith("-") && /^-\d/.test(a))) {
      const key = ALIASES[m[1]] ?? m[1];
      let val: string | true;
      if (m[2] !== undefined) val = m[2];
      else if (BOOL_FLAGS.has(key)) val = true;
      else val = argv[++i] ?? "";
      out.flags[key] = val;
      if (typeof val === "string") (out.multi[key] ??= []).push(val);
    } else out.pos.push(a);
  }
  return out;
}

const csv = (vals?: string[]) =>
  vals?.flatMap((v) => v.split(",")).map((s) => s.trim()).filter(Boolean);

const readStdin = () => fs.readFileSync(0, "utf8");

const str = (v: string | true | undefined) => (typeof v === "string" ? v : undefined);
const num = (v: string | true | undefined) => (typeof v === "string" && v !== "" ? Number(v) : undefined);

function textArg(v: string | undefined): string | undefined {
  if (v === "-") return readStdin();
  return v;
}

async function main() {
  const { pos, flags, multi } = parseArgs(process.argv.slice(2));
  const cmd = pos.shift();
  const json = !!flags.json;
  const sess: SessionOpts = { dir: str(flags.dir), actor: str(flags.as), project: str(flags.project) };

  if (!cmd || cmd === "help" || flags.help || flags.h) {
    process.stdout.write(HELP);
    return;
  }

  // ── commands that don't need an existing workspace ──
  if (cmd === "mcp") return serveMcp(sess);
  if (cmd === "tools") {
    console.log(JSON.stringify(TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })), null, 2));
    return;
  }
  if (cmd === "skill") {
    if (flags.print) return void process.stdout.write(SKILL);
    const target = path.join(process.cwd(), ".claude", "skills", "taskline", "SKILL.md");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, SKILL);
    console.log(`Installed Claude Code skill → ${path.relative(process.cwd(), target)}`);
    return;
  }
  if (cmd === "init") {
    const dir = path.resolve(str(flags.dir) ?? "Taskline");
    const ws = new Workspace(new NodeFs(dir));
    const created = await ws.init(str(flags.key) ? { key: str(flags.key)!.toUpperCase() } : {});
    console.log(created ? `Initialised Taskline workspace at ${dir}` : `Workspace already exists at ${dir}`);
    return;
  }
  if (cmd === "setup") {
    const vault = str(flags.vault);
    const dir = str(flags.dir) ? path.resolve(str(flags.dir)!) : vault ? path.join(path.resolve(vault), "Taskline") : locateWorkspace()?.dir;
    if (!dir) throw new TasklineError("Pass --vault <path to your Obsidian vault>");
    const report: Record<string, unknown> = { workspace: dir };
    const ws = new Workspace(new NodeFs(dir));
    report.workspaceCreated = await ws.init();
    const cli = installCli(fs.readFileSync(__filename, "utf8"), dir);
    report.cli = cli;
    if (!flags["no-global"]) report.globalAgentFiles = installGlobalAgentFiles(SKILL);
    if (!flags["no-mcp"]) {
      report.mcp = registerMcp((c, a) => {
        const r = spawnSync(c, a, { encoding: "utf8" });
        return { status: r.error ? 127 : r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
      });
    }
    if (json) return void console.log(JSON.stringify(report, null, 2));
    const lines = [
      `✓ Workspace ${report.workspaceCreated ? "created" : "found"}: ${dir}`,
      `✓ CLI installed: ${cli.shim}${cli.onPath ? "" : "  (add ~/.local/bin to PATH)"}`,
      ...((report.globalAgentFiles as string[] | undefined) ?? []).map((l) => `✓ ${l}`),
      ...((report.mcp as { client: string; status: string; detail?: string }[] | undefined) ?? []).map(
        (m) => `${m.status === "failed" ? "✗" : m.status === "not installed" ? "–" : "✓"} MCP ${m.client}: ${m.status}${m.detail ? ` (${m.detail})` : ""}`,
      ),
    ];
    console.log(lines.join("\n"));
    return;
  }
  if (cmd === "link") {
    const dir = str(flags.dir) ?? locateWorkspace()?.dir;
    if (!dir) throw new TasklineError("Pass --dir <vault>/Taskline");
    const abs = path.resolve(dir);
    if (!fs.existsSync(path.join(abs, "taskline.json"))) throw new TasklineError(`${abs} is not a Taskline workspace (no taskline.json)`);
    const done = linkRepo({
      repo: process.cwd(),
      workspaceDir: abs,
      project: str(flags.project),
      actor: str(flags.actor),
      skill: flags.skill ? SKILL : undefined,
      agentsMd: !!flags["agents-md"],
    });
    console.log(`Linked ${process.cwd()} → ${abs}${str(flags.project) ? ` (project ${str(flags.project)})` : ""}\n  ${done.join("\n  ")}`);
    return;
  }

  const ctx = await openSession(sess);
  const call = async (tool: string, args: Record<string, unknown>) => {
    const res = await runTool(ctx, tool, args);
    console.log(json ? JSON.stringify(res.data, null, 2) : res.text);
  };
  const id = () => {
    const v = pos.shift();
    if (!v) throw new TasklineError(`Usage: taskline ${cmd} <id>`);
    return v;
  };

  switch (cmd) {
    case "where":
      console.log(
        json
          ? JSON.stringify({ dir: ctx.located.dir, source: ctx.located.source, actor: ctx.actor, project: ctx.project ?? null })
          : `workspace: ${ctx.located.dir}\nfound via: ${ctx.located.source}\nactor:     ${ctx.actor}\nproject:   ${ctx.project ?? "(all)"}`,
      );
      return;
    case "status":
      return call("taskline_status", {});
    case "inbox":
      return call("taskline_inbox", {});
    case "projects":
      return call("taskline_projects", {});
    case "ls":
    case "list":
      return call("taskline_list", {
        text: pos.join(" ") || undefined,
        status: csv(multi.status),
        assignee: flags.mine ? "me" : str(flags.assignee),
        label: csv(multi.label),
        parent: str(flags.parent),
        all: !!flags.all,
        limit: num(flags.limit),
      });
    case "show":
      return call("taskline_show", { id: id() });
    case "context":
    case "ctx":
      return call("taskline_context", { id: id() });
    case "next":
      return call("taskline_next", { claim: !!flags.claim, include_backlog: !!flags.backlog, label: csv(multi.label) });
    case "claim":
    case "start":
      return call("taskline_claim", { id: id(), minutes: num(flags.minutes), force: !!flags.force });
    case "heartbeat":
    case "hb":
      return call("taskline_heartbeat", { id: id(), minutes: num(flags.minutes) });
    case "release":
      return call("taskline_release", { id: id(), status: str(flags.status) });
    case "note":
    case "log": {
      const i = id();
      return call("taskline_note", { id: i, text: textArg(pos.join(" ")) });
    }
    case "check": {
      const i = id();
      return call("taskline_check", { id: i, item: pos.join(" "), unchecked: !!flags.uncheck });
    }
    case "comment": {
      const i = id();
      return call("taskline_comment", { id: i, body: textArg(pos.join(" ") || "-") });
    }
    case "done": {
      const i = id();
      const summary = textArg(str(flags.summary) ?? (pos.join(" ") || undefined));
      if (!summary) throw new TasklineError('done needs --summary "what changed and how you verified it"');
      return call("taskline_done", { id: i, summary, pr: str(flags.pr), complete: !!flags.complete });
    }
    case "create":
    case "add":
    case "new":
      return call("taskline_create", {
        title: pos.join(" "),
        description: textArg(str(flags.description)),
        status: str(flags.status),
        priority: num(flags.priority),
        assignee: str(flags.assignee),
        labels: csv(multi.label),
        project: str(flags.project),
        parent: str(flags.parent),
        blocked_by: csv(multi["blocked-by"]),
        estimate: num(flags.estimate),
      });
    case "update":
    case "set":
    case "edit": {
      const i = id();
      return call("taskline_update", {
        id: i,
        title: str(flags.title),
        status: str(flags.status),
        priority: num(flags.priority),
        assignee: str(flags.assignee),
        labels: multi.label ? csv(multi.label) : undefined,
        add_labels: csv(multi["add-label"]),
        remove_labels: csv(multi["remove-label"]),
        parent: str(flags.parent),
        blocked_by: multi["blocked-by"] ? csv(multi["blocked-by"]) : undefined,
        estimate: num(flags.estimate),
        branch: str(flags.branch),
        pr: str(flags.pr),
        description: textArg(str(flags.description)),
        append_description: textArg(str(flags.append)),
      });
    }
    case "project": {
      const sub = pos.shift();
      if (sub !== "add") throw new TasklineError("Usage: taskline project add <slug> --name <name> [--repo path]");
      const slug = pos.shift();
      if (!slug) throw new TasklineError("Project slug required");
      const repo = str(flags.repo);
      const p = await ctx.ws.saveProject({
        slug,
        name: str(flags.name) ?? slug,
        status: "active",
        lead: str(flags.lead),
        repo: repo ? path.resolve(repo) : undefined,
        description: str(flags.description) ?? "",
      });
      console.log(json ? JSON.stringify(p) : `Saved project ${p.slug} → ${p.path}`);
      return;
    }
    case "call": {
      const tool = pos.shift()!;
      return call(tool.startsWith("taskline_") ? tool : `taskline_${tool}`, JSON.parse(pos.join(" ") || "{}"));
    }
    default:
      throw new TasklineError(`Unknown command "${cmd}". Run taskline help.`);
  }
}

main().catch((e) => {
  if (e instanceof TasklineError || e instanceof NoWorkspaceError) {
    console.error(`taskline: ${e.message}`);
    process.exit(e instanceof TasklineError && e.code === "conflict" ? 3 : 2);
  }
  console.error(e);
  process.exit(1);
});
