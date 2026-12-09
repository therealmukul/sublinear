import * as readline from "node:readline";
import { NoWorkspaceError, openSession, type SessionOpts } from "../agent/session";
import { runTool, TOOLS } from "../agent/tools";

/**
 * A dependency-free MCP server (JSON-RPC 2.0 over newline-delimited stdio).
 *
 *   claude mcp add taskline -- taskline mcp
 *
 * The workspace is re-read on every tool call, so edits made in Obsidian (or
 * by another agent) are always visible.
 */

const VERSION = "0.1.0";

const INSTRUCTIONS = `Taskline is the team's issue tracker (Linear-style), stored as markdown in an Obsidian vault and shared by humans and coding agents.
Workflow: taskline_status to orient → taskline_inbox for feedback → taskline_next (claim=true) or taskline_claim a specific issue → taskline_context to read the full brief → work, posting taskline_note progress and taskline_heartbeat on long tasks → taskline_done with a summary (moves to In Review).
Ask questions with taskline_comment and stop. File discovered follow-ups with taskline_create (parent = current issue) instead of expanding scope.`;

type Json = Record<string, any>;

function actorFromClient(name?: string): string | undefined {
  if (!name) return undefined;
  const n = name.toLowerCase();
  for (const k of ["claude", "codex", "cursor", "gemini", "copilot", "windsurf", "cline", "goose", "amp"]) if (n.includes(k)) return `agent:${k}`;
  return `agent:${n.replace(/[^a-z0-9-]+/g, "-")}`;
}

export async function serveMcp(opts: SessionOpts = {}): Promise<void> {
  let clientActor: string | undefined;
  const out = (msg: Json) => process.stdout.write(JSON.stringify(msg) + "\n");
  const reply = (id: unknown, result: unknown) => out({ jsonrpc: "2.0", id, result });
  const fail = (id: unknown, code: number, message: string) => out({ jsonrpc: "2.0", id, error: { code, message } });

  const handle = async (msg: Json) => {
    const { id, method, params } = msg;
    const isRequest = id !== undefined && id !== null;
    switch (method) {
      case "initialize":
        clientActor = actorFromClient(params?.clientInfo?.name);
        return reply(id, {
          protocolVersion: params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "taskline", version: VERSION },
          instructions: INSTRUCTIONS,
        });
      case "ping":
        return reply(id, {});
      case "tools/list":
        return reply(id, {
          tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
        });
      case "tools/call": {
        try {
          const ctx = await openSession({
            ...opts,
            actor: opts.actor || process.env.TASKLINE_ACTOR || clientActor,
          });
          const res = await runTool(ctx, params?.name, params?.arguments ?? {});
          return reply(id, { content: [{ type: "text", text: res.text }] });
        } catch (e) {
          const message = e instanceof NoWorkspaceError ? e.message : `Error: ${(e as Error).message}`;
          return reply(id, { content: [{ type: "text", text: message }], isError: true });
        }
      }
      case "resources/list":
        return reply(id, { resources: [] });
      case "prompts/list":
        return reply(id, { prompts: [] });
      default:
        if (isRequest) fail(id, -32601, `Method not found: ${method}`);
    }
  };

  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  const pending = new Set<Promise<unknown>>();
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg: Json;
    try {
      msg = JSON.parse(line);
    } catch {
      return fail(null, -32700, "Parse error");
    }
    const batch = Array.isArray(msg) ? msg : [msg];
    for (const m of batch) {
      const p = handle(m).catch((e) => fail(m.id ?? null, -32603, String(e?.message ?? e)));
      pending.add(p);
      p.finally(() => pending.delete(p));
    }
  });
  await new Promise<void>((resolve) => rl.on("close", resolve));
  await Promise.all(pending);
}
