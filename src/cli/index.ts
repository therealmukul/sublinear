import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import SKILL from "../../skills/sublinear/SKILL.md";
import { NodeFs } from "../agent/nodeFs";
import { spawnSync } from "node:child_process";
import { installCli, installGlobalAgentFiles, registerClaudeDesktop, registerMcp, type McpResult } from "../agent/integrate";
import { locateWorkspace } from "../agent/locate";
import { NoWorkspaceError, openSession, type SessionOpts } from "../agent/session";
import { runTool, TOOLS } from "../agent/tools";
import { SublinearError, Workspace } from "../core/store";
import { serveMcp } from "../mcp/server";

const HELP = `sublinear — your work across workstreams and projects, in your Obsidian vault

Usage: sublinear <command> [args] [--json] [--dir <workspace>] [--as <actor>]

Orient
  status                          this week, due soon, live agent claims, inbox
  projects [--all]                workstreams → projects, with open/done counts
  ls [text] [--mine] [--ws w] [--project p] [--cycle this|next] [--due-before fri]
     [--status s] [--assignee a] [--label l] [--parent id] [--all]
  show <id>                       issue details
  context <id>                    full brief (incl. project background + linked notes)
  inbox                           comments awaiting your response

Capture & plan
  create <title…> [-d desc|-] [--project p] [--ws w] [--due fri] [--cycle this]
         [--priority 0-4] [--label a,b] [--assignee a] [--link url] [--parent id]
         [--blocked-by id,id] [--estimate n] [--status s]
  update <id> [--title t] [--status s] [--priority n] [--project p] [--ws w]
         [--due d|''] [--cycle c|''] [--assignee a] [--label a,b] [--add-label l]
         [--remove-label l] [--link url] [--parent id] [--blocked-by ids] [-d desc] [--append text]
  week [this|next|2026-W50]       the week's plan, carry-over, unplanned due items, done
  plan <id…> [--cycle next] [--due fri]   plan issues into a week / set due dates
  report [--standup] [--since 7d] [--ws w]   status update as markdown
  workstream add <name> [--slug s] [-d desc]
  project add <name> [--slug s] [--ws w] [--target date] [-d desc]
  project|workstream show <slug> [--full] [--limit n]
                                  description, links, context notes, open issues;
                                  --full adds every issue with description + comments
  project|workstream note <slug> "text"|-   append a dated note to its context space
  project|workstream link <slug> <url> [--title t]   attach a doc/sheet/ticket (unlink removes)

Doing the work (agents)
  next [--claim] [--ws w] [--project p] [--backlog] [--label l]
  claim <id> [--minutes n] [--force]   exclusive lease, moves to In Progress
  heartbeat <id> · release <id> [--status s]
  note <id> <text>                progress note in the activity log
  check <id> <n|text> [--uncheck] tick an acceptance criterion
  comment <id> <body|->           comment ('-' reads stdin)
  done <id> --summary <s> [--link url] [--complete]   hand off for review

Setup
  setup --vault <vault> [--no-mcp] [--no-global]
                                  one-shot machine setup: workspace, this CLI on PATH, Claude skill +
                                  Codex instructions, MCP server registered with claude/codex
  init [--dir <folder>] [--key SL]
  where                           which workspace and actor are in use
  skill [--print]                 print or install the Claude Code skill
  mcp                             run as an MCP server over stdio
  tools                           dump tool JSON schemas

Quick-add tokens in titles: p1 #label @claude +project due:fri cycle:this ^SL-3 !SL-9 ~3 >todo
Dates: today tomorrow fri "next mon" +3d +2w eow eom 12/15 2026-12-15 · Cycles: this next last +2 2026-W50
`;

interface Parsed {
  pos: string[];
  flags: Record<string, string | true>;
  multi: Record<string, string[]>;
}

const BOOL_FLAGS = new Set(["full", "no-mcp", "no-global", "standup", "json", "mine", "all", "claim", "backlog", "force", "complete", "uncheck", "print", "help", "h"]);
const ALIASES: Record<string, string> = { d: "description", desc: "description", p: "priority", s: "status", a: "assignee", l: "label", m: "mine", ws: "workstream" };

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
  const sess: SessionOpts = { dir: str(flags.dir), actor: str(flags.as) };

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
    const target = path.join(os.homedir(), ".claude", "skills", "sublinear", "SKILL.md");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, SKILL);
    console.log(`Installed Claude Code skill → ${target}`);
    return;
  }
  if (cmd === "init") {
    const dir = path.resolve(str(flags.dir) ?? "Sublinear");
    const ws = new Workspace(new NodeFs(dir));
    const created = await ws.init(str(flags.key) ? { key: str(flags.key)!.toUpperCase() } : {});
    console.log(created ? `Initialised Sublinear workspace at ${dir}` : `Workspace already exists at ${dir}`);
    return;
  }
  if (cmd === "setup") {
    const vault = str(flags.vault);
    const dir = str(flags.dir) ? path.resolve(str(flags.dir)!) : vault ? path.join(path.resolve(vault), "Sublinear") : locateWorkspace()?.dir;
    if (!dir) throw new SublinearError("Pass --vault <path to your Obsidian vault>");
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
      (report.mcp as McpResult[]).push(registerClaudeDesktop(process.execPath));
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
  const ctx = await openSession(sess);
  const call = async (tool: string, args: Record<string, unknown>) => {
    const res = await runTool(ctx, tool, args);
    console.log(json ? JSON.stringify(res.data, null, 2) : res.text);
  };
  const id = () => {
    const v = pos.shift();
    if (!v) throw new SublinearError(`Usage: sublinear ${cmd} <id>`);
    return v;
  };

  switch (cmd) {
    case "where":
      console.log(
        json
          ? JSON.stringify({ dir: ctx.located.dir, source: ctx.located.source, actor: ctx.actor })
          : `workspace: ${ctx.located.dir}\nfound via: ${ctx.located.source}\nactor:     ${ctx.actor}`,
      );
      return;
    case "status":
      return call("sublinear_status", {});
    case "inbox":
      return call("sublinear_inbox", {});
    case "projects":
      return call("sublinear_projects", { all: !!flags.all });
    case "week":
      return call("sublinear_week", { cycle: pos[0] ?? str(flags.cycle) });
    case "plan":
      if (!pos.length) throw new SublinearError("Usage: sublinear plan <id…> [--cycle next] [--due fri]");
      return call("sublinear_plan", { ids: pos, cycle: str(flags.cycle), due: str(flags.due) });
    case "report":
    case "standup":
      return call("sublinear_report", {
        style: flags.standup || cmd === "standup" ? "standup" : "weekly",
        since: str(flags.since),
        workstream: str(flags.workstream),
      });
    case "ls":
    case "list":
      return call("sublinear_list", {
        text: pos.join(" ") || undefined,
        status: csv(multi.status),
        assignee: flags.mine ? "me" : str(flags.assignee),
        label: csv(multi.label),
        workstream: str(flags.workstream),
        project: str(flags.project),
        cycle: str(flags.cycle),
        due_before: str(flags["due-before"]),
        parent: str(flags.parent),
        all: !!flags.all,
        limit: num(flags.limit),
      });
    case "show":
      return call("sublinear_show", { id: id() });
    case "context":
    case "ctx":
      return call("sublinear_context", { id: id() });
    case "next":
      return call("sublinear_next", {
        claim: !!flags.claim,
        include_backlog: !!flags.backlog,
        label: csv(multi.label),
        workstream: str(flags.workstream),
        project: str(flags.project),
      });
    case "claim":
    case "start":
      return call("sublinear_claim", { id: id(), minutes: num(flags.minutes), force: !!flags.force });
    case "heartbeat":
    case "hb":
      return call("sublinear_heartbeat", { id: id(), minutes: num(flags.minutes) });
    case "release":
      return call("sublinear_release", { id: id(), status: str(flags.status) });
    case "note":
    case "log": {
      const i = id();
      return call("sublinear_note", { id: i, text: textArg(pos.join(" ")) });
    }
    case "check": {
      const i = id();
      return call("sublinear_check", { id: i, item: pos.join(" "), unchecked: !!flags.uncheck });
    }
    case "comment": {
      const i = id();
      return call("sublinear_comment", { id: i, body: textArg(pos.join(" ") || "-") });
    }
    case "done": {
      const i = id();
      const summary = textArg(str(flags.summary) ?? (pos.join(" ") || undefined));
      if (!summary) throw new SublinearError('done needs --summary "what you did and where the output is"');
      return call("sublinear_done", { id: i, summary, links: multi.link, complete: !!flags.complete });
    }
    case "create":
    case "add":
    case "new":
      return call("sublinear_create", {
        title: pos.join(" "),
        description: textArg(str(flags.description)),
        status: str(flags.status),
        priority: num(flags.priority),
        assignee: str(flags.assignee),
        labels: csv(multi.label),
        project: str(flags.project),
        workstream: str(flags.workstream),
        due: str(flags.due),
        cycle: str(flags.cycle),
        links: multi.link,
        parent: str(flags.parent),
        blocked_by: csv(multi["blocked-by"]),
        estimate: num(flags.estimate),
      });
    case "update":
    case "set":
    case "edit": {
      const i = id();
      return call("sublinear_update", {
        id: i,
        title: str(flags.title),
        status: str(flags.status),
        priority: num(flags.priority),
        assignee: str(flags.assignee),
        labels: multi.label ? csv(multi.label) : undefined,
        add_labels: csv(multi["add-label"]),
        remove_labels: csv(multi["remove-label"]),
        project: str(flags.project),
        workstream: str(flags.workstream),
        due: str(flags.due),
        cycle: str(flags.cycle),
        add_links: multi.link,
        parent: str(flags.parent),
        blocked_by: multi["blocked-by"] ? csv(multi["blocked-by"]) : undefined,
        estimate: num(flags.estimate),
        description: textArg(str(flags.description)),
        append_description: textArg(str(flags.append)),
      });
    }
    case "project":
    case "workstream": {
      const sub = pos.shift();
      if (sub && ["show", "note", "link", "unlink"].includes(sub)) {
        const target = pos.shift();
        if (!target) throw new SublinearError(`Usage: sublinear ${cmd} ${sub} <slug>${sub === "note" ? ' "text"|-' : sub === "show" ? "" : " <url>"}${sub === "link" ? " [--title t]" : ""}`);
        if (sub === "show") return call(`sublinear_${cmd}`, { [cmd]: target, full: !!flags.full, limit: num(flags.limit) });
        if (sub === "note") return call("sublinear_add_context", { [cmd]: target, note: textArg(pos.join(" ") || "-") });
        const url = pos.shift();
        if (!url) throw new SublinearError(`Usage: sublinear ${cmd} ${sub} <slug> <url>`);
        if (sub === "unlink") return call("sublinear_add_context", { [cmd]: target, remove_link: url });
        return call("sublinear_add_context", { [cmd]: target, link: url, title: str(flags.title) ?? (pos.join(" ") || undefined) });
      }
      if (sub !== "add") throw new SublinearError(`Usage: sublinear ${cmd} add <name> [--slug s]${cmd === "project" ? " [--ws w] [--target date]" : ""} [-d desc]`);
      const name = pos.join(" ") || str(flags.name);
      if (!name) throw new SublinearError(`${cmd} name required`);
      return call("sublinear_add_project", {
        kind: cmd,
        name,
        slug: str(flags.slug),
        workstream: str(flags.workstream),
        target: str(flags.target),
        status: str(flags.status),
        description: textArg(str(flags.description)),
      });
    }
    case "call": {
      const tool = pos.shift()!;
      return call(tool.startsWith("sublinear_") ? tool : `sublinear_${tool}`, JSON.parse(pos.join(" ") || "{}"));
    }
    default:
      throw new SublinearError(`Unknown command "${cmd}". Run sublinear help.`);
  }
}

main().catch((e) => {
  if (e instanceof SublinearError || e instanceof NoWorkspaceError) {
    console.error(`sublinear: ${e.message}`);
    process.exit(e instanceof SublinearError && e.code === "conflict" ? 3 : 2);
  }
  console.error(e);
  process.exit(1);
});
