import { Workspace } from "../core/store";
import { detectActor, diskLinkResolver, locateWorkspace, type Located } from "./locate";
import { NodeFs } from "./nodeFs";
import type { ToolCtx } from "./tools";

export interface SessionOpts {
  dir?: string;
  actor?: string;
  project?: string;
  cwd?: string;
}

export class NoWorkspaceError extends Error {
  constructor() {
    super(
      "No Taskline workspace found.\n" +
        "  • In Obsidian: run \"Taskline: Link a code repository\" to write a .taskline.json here, or\n" +
        "  • run `taskline link --dir <vault>/Taskline` in this repo, or\n" +
        "  • set TASKLINE_DIR=<vault>/Taskline, or\n" +
        "  • run `taskline init --dir <folder>` to start a new workspace.",
    );
  }
}

export function locate(opts: SessionOpts): Located {
  const loc = locateWorkspace({ dir: opts.dir, cwd: opts.cwd });
  if (!loc) throw new NoWorkspaceError();
  return loc;
}

export async function openSession(opts: SessionOpts): Promise<ToolCtx & { located: Located }> {
  const located = locate(opts);
  const ws = await new Workspace(new NodeFs(located.dir)).load();
  return {
    ws,
    actor: opts.actor || detectActor(process.env, located.actor),
    project: opts.project ?? located.project,
    resolve: diskLinkResolver(located.dir),
    located,
  };
}
