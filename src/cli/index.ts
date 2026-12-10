import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import SKILL from "../../skills/sublinear/SKILL.md";
import { installCli, installGlobalAgentFiles, registerClaudeDesktop, registerMcp, type McpResult } from "../agent/integrate";
import { locateWorkspace } from "../agent/locate";
import { NodeFs } from "../agent/nodeFs";
import { NoWorkspaceError, openSession, type SessionOpts } from "../agent/session";
import { projectTree, runTool, TOOLS } from "../agent/tools";
import { SublinearError, Workspace } from "../core/store";
import { serveMcp } from "../mcp/server";

const HELP = `sublinear — your work across projects, in your Obsidian vault

  status [week]                   your week, overdue, to review, agents at work, projects
  ls [text] [--project p] [--week this|next] [--backlog] [--due fri] [--status s]
     [--label l] [--agent claude] [--important] [--all] [--limit n]
  show <id|project> [--full]      an issue's full brief, or a project's notes, links and issues
  projects [--all]                the project tree with open/done counts

  add <title…> [-d desc|-] [--project p] [--week this] [--due fri] [--important]
     [--label l] [--link url] [--agent claude]
  set <id…> [--status s] [--week w|''] [--due d|''] [--project p] [--title t]
     [--important | --unimportant] [--label l] [--add-label l] [--remove-label l]
     [--link url] [--unlink url] [--agent a|''] [-d desc|-] [--append text|-]
     [--check n|text] [--uncheck n|text]
  comment <id> <text…|->          progress, a question, an answer
  project <name|slug> [--parent p] [--target date] [--status active|paused|done]
     [--note text|-] [--notes text|-] [--link url [--title t]] [--unlink url] [--name n]
                                  create a project, or change it and add to its notes and links

  start [id] [--project p]        start work (no id: next issue delegated to you)
  done <id> [--summary "…"] [--link url] [--complete]
  report [--standup] [--since 7d] [--project p]

  activity [id|project] [--since 7d] [--unreviewed] [--agents | --people] [--limit n]
                                  who did what across issues and projects; agent work you haven't reviewed is marked
  reviewed <id|project…|all>      mark agent work as reviewed (people only, not agents)

  where · init [--dir d] · setup --vault <path> · migrate · skill [--print] · mcp · tools
  call <tool> '<json>'            call any tool directly

Quick-add in titles: +project due:fri week:this #label ! (important) @claude (delegate)
Dates: today tomorrow fri "next mon" +3d +2w eow eom 12/15 2026-12-15 · Weeks: this next last +2 2026-W50
Add --json to any command for structured output.
`;

interface Parsed {
  pos: string[];
  flags: Record<string, string | true>;
  multi: Record<string, string[]>;
}

const BOOL_FLAGS = new Set([
  "unreviewed", "agents", "people", "full", "json", "all", "backlog", "important", "unimportant", "standup", "complete", "force", "print", "help", "h", "no-mcp", "no-global",
]);
const ALIASES: Record<string, string> = {
  d: "description", desc: "description", s: "status", l: "label", p: "project",
  // older flag names
  cycle: "week", ws: "project", workstream: "project", "due-before": "due", "not-important": "unimportant",
};

function parseArgs(argv: string[]): Parsed {
  const out: Parsed = { pos: [], flags: {}, multi: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      out.pos.push(...argv.slice(i + 1));
      break;
    }
    const m = a.match(/^--?([a-zA-Z][\w-]*)(?:=(.*))?$/);
    if (m && !/^-\d/.test(a)) {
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

const csv = (vals?: string[]) => vals?.flatMap((v) => v.split(",")).map((s) => s.trim()).filter(Boolean);
const str = (v: string | true | undefined) => (typeof v === "string" ? v : undefined);
const num = (v: string | true | undefined) => (typeof v === "string" && v !== "" ? Number(v) : undefined);
/** `-` reads the value from stdin, for long markdown. */
const textArg = (v: string | undefined) => (v === "-" ? fs.readFileSync(0, "utf8") : v);

async function main() {
  const { pos, flags, multi } = parseArgs(process.argv.slice(2));
  let cmd = pos.shift();
  const json = !!flags.json;
  const sess: SessionOpts = { dir: str(flags.dir), actor: str(flags.as) };

  if (cmd === "help" || flags.help || flags.h) return void process.stdout.write(HELP);
  if (!cmd) {
    if (!locateWorkspace({ dir: sess.dir })) return void process.stdout.write(HELP);
    cmd = "status";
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
  if (cmd === "setup") return setup(flags, json);

  const ctx = await openSession(sess);
  const { ws } = ctx;
  const call = async (tool: string, args: Record<string, unknown>) => {
    const res = await runTool(ctx, tool, args);
    console.log(json ? JSON.stringify(res.data, null, 2) : res.text);
  };
  const need = (v: string | undefined, usage: string) => {
    if (!v) throw new SublinearError(`Usage: sublinear ${usage}`);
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
    case "migrate": {
      const r = await ws.migrate();
      console.log(json ? JSON.stringify(r) : `Rewrote ${r.issues} issues and ${r.projects} projects in the current format.`);
      return;
    }
    case "status":
    case "week":
      return call("sublinear_status", { week: pos[0] ?? str(flags.week) });
    case "projects": {
      const t = projectTree(ws, { all: !!flags.all });
      console.log(json ? JSON.stringify(t.data, null, 2) : t.text);
      return;
    }
    case "ls":
    case "list":
      return call("sublinear_list", {
        text: pos.join(" ") || undefined,
        project: str(flags.project),
        week: str(flags.week),
        backlog: !!flags.backlog,
        due_before: str(flags.due),
        status: csv(multi.status),
        label: csv(multi.label),
        agent: str(flags.agent),
        important: !!flags.important,
        all: !!flags.all,
        limit: num(flags.limit),
      });
    case "show":
    case "get":
    case "context":
    case "ctx": {
      const ref = need(pos.join(" ") || undefined, "show <id|project> [--full]");
      return call("sublinear_get", ws.looksLikeId(ref) ? { id: ref } : { project: ref, full: !!flags.full, limit: num(flags.limit) });
    }
    case "add":
    case "create":
    case "new":
      return call("sublinear_create", {
        title: need(pos.join(" ") || undefined, "add <title…>"),
        description: textArg(str(flags.description)),
        project: str(flags.project),
        week: str(flags.week),
        due: str(flags.due),
        important: flags.important ? true : undefined,
        labels: csv(multi.label),
        links: multi.link,
        agent: str(flags.agent),
        status: str(flags.status),
      });
    case "set":
    case "update":
    case "edit":
    case "plan": {
      if (!pos.length) throw new SublinearError("Usage: sublinear set <id…> [--week next] [--due fri] [--status done] …");
      return call("sublinear_update", {
        ids: pos,
        title: str(flags.title),
        status: str(flags.status),
        important: flags.important ? true : flags.unimportant ? false : undefined,
        project: str(flags.project),
        week: str(flags.week),
        due: str(flags.due),
        labels: multi.label ? csv(multi.label) : undefined,
        add_labels: csv(multi["add-label"]),
        remove_labels: csv(multi["remove-label"]),
        add_links: multi.link,
        remove_links: multi.unlink,
        agent: str(flags.agent),
        description: textArg(str(flags.description)),
        append: textArg(str(flags.append)),
        check: str(flags.check),
        uncheck: str(flags.uncheck),
      });
    }
    case "comment":
    case "note": {
      const id = need(pos.shift(), "comment <id> <text…|->");
      return call("sublinear_comment", { id, body: textArg(pos.join(" ") || "-") });
    }
    case "start":
    case "claim":
    case "next":
      return call("sublinear_start", { id: pos[0], project: str(flags.project), force: !!flags.force });
    case "done": {
      const id = need(pos.shift(), 'done <id> --summary "…"');
      const summary = textArg(str(flags.summary) ?? (pos.join(" ") || undefined));
      return call("sublinear_done", { id, summary, links: multi.link, ...(flags.complete ? { complete: true } : {}) });
    }
    case "report":
    case "standup":
      return call("sublinear_report", {
        style: flags.standup || cmd === "standup" ? "standup" : "weekly",
        since: str(flags.since),
        project: str(flags.project),
      });
    case "activity":
    case "log": {
      const target = pos.join(" ").trim() || undefined;
      const isId = !!target && (ws.looksLikeId(target) || target.startsWith("project:"));
      return call("sublinear_activity", {
        since: str(flags.since),
        project: str(flags.project) ?? (target && !isId ? target : undefined),
        id: isId ? target : undefined,
        who: flags.agents ? "agents" : flags.people ? "people" : "all",
        unreviewed: !!flags.unreviewed,
        limit: num(flags.limit),
      });
    }
    case "reviewed":
    case "review": {
      if (!pos.length) return call("sublinear_activity", { unreviewed: true });
      return call("sublinear_activity", { reviewed: pos, project: str(flags.project) });
    }
    case "project": {
      const ref = need(pos.join(" ") || undefined, "project <name|slug> [--note …] [--link url --title t] [--parent p] [--target date]");
      return call("sublinear_project", {
        project: ref,
        name: str(flags.name),
        slug: str(flags.slug),
        parent: str(flags.parent),
        target: str(flags.target),
        status: str(flags.status),
        note: textArg(str(flags.note)),
        notes: textArg(str(flags.notes ?? flags.description)),
        link: str(flags.link),
        title: str(flags.title),
        remove_link: str(flags.unlink),
      });
    }
    case "call": {
      const tool = need(pos.shift(), "call <tool> '<json>'");
      return call(tool.startsWith("sublinear_") ? tool : `sublinear_${tool}`, JSON.parse(pos.join(" ") || "{}"));
    }
    default:
      throw new SublinearError(`Unknown command "${cmd}". Run sublinear help.`);
  }
}

async function setup(flags: Parsed["flags"], json: boolean) {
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
  console.log(
    [
      `✓ Workspace ${report.workspaceCreated ? "created" : "found"}: ${dir}`,
      `✓ CLI installed: ${cli.shim}${cli.onPath ? "" : "  (add ~/.local/bin to PATH)"}`,
      ...((report.globalAgentFiles as string[] | undefined) ?? []).map((l) => `✓ ${l}`),
      ...((report.mcp as { client: string; status: string; detail?: string }[] | undefined) ?? []).map(
        (m) => `${m.status === "failed" ? "✗" : m.status === "not installed" ? "–" : "✓"} MCP ${m.client}: ${m.status}${m.detail ? ` (${m.detail})` : ""}`,
      ),
    ].join("\n"),
  );
}

main().catch((e) => {
  if (e instanceof SublinearError || e instanceof NoWorkspaceError) {
    console.error(`sublinear: ${e.message}`);
    process.exit(e instanceof SublinearError && e.code === "conflict" ? 3 : 2);
  }
  console.error(e);
  process.exit(1);
});
