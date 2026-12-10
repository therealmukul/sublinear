import { Workspace } from "../core/store";
import { detectActor, diskLinkResolver, locateWorkspace, type Located } from "./locate";
import { NodeFs } from "./nodeFs";
import type { ToolCtx } from "./tools";

export interface SessionOpts {
  dir?: string;
  actor?: string;
  cwd?: string;
}

export class NoWorkspaceError extends Error {
  constructor() {
    super(
      "No Sublinear workspace found.\n" +
        "  • In Obsidian: run \"Sublinear: Link a code repository\" to write a .sublinear.json here, or\n" +
        "  • run `sublinear link --dir <vault>/Sublinear` in this repo, or\n" +
        "  • set SUBLINEAR_DIR=<vault>/Sublinear, or\n" +
        "  • run `sublinear init --dir <folder>` to start a new workspace.",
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
    resolve: diskLinkResolver(located.dir),
    located,
  };
}
