# Working on Taskline

> **Asked to install Taskline for a user?** Follow the "Agent setup" section of README.md. Everything below is for
> developing Taskline itself.

Taskline is an Obsidian plugin plus a CLI and MCP server that share one core.

- `src/core/` must stay free of `obsidian` and `node:` imports. Both the plugin and the CLI use it.
- Agent-facing behaviour belongs in `src/agent/tools.ts`. The CLI and the MCP server are thin front-ends over it.
  New agent abilities go there first. Then add a CLI subcommand in `src/cli/index.ts`, and document it in
  `skills/taskline/SKILL.md` and the README.
- Changes to the markdown format must round-trip. Add a case to `test/core.test.ts`.
- Build before you test: `npm run build && npm test`. The agent tests run the built `dist/taskline.cjs`.
- The plugin embeds `dist/taskline.cjs` as text (see `src/plugin/cliSource.ts`), so build order matters.
  `esbuild.config.mjs` handles it.
