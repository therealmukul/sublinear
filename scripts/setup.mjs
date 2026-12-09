#!/usr/bin/env node
/**
 * One-shot setup: build, install the plugin into a vault, create the
 * workspace, install the `taskline` CLI, teach Claude Code + Codex about it
 * globally, and register the MCP server.
 *
 *   npm run setup -- --vault ~/path/to/vault
 *   npm run setup -- --list          # show the vaults Obsidian knows about
 *
 * Flags: --no-mcp  --no-global  --skip-build
 */
import { execFileSync, execSync } from "node:child_process";
import path from "node:path";
import { expandHome, findVaults, installPlugin, isVault, obsidianRunning, ROOT } from "./lib.mjs";

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const value = (f) => {
  const i = args.indexOf(f);
  return i >= 0 ? args[i + 1] : undefined;
};

const vaults = findVaults();

if (flag("--list")) {
  if (!vaults.length) console.log("No Obsidian vaults found. Open your vault in Obsidian once, or pass --vault <path>.");
  for (const v of vaults) console.log(v.path);
  process.exit(0);
}

let vault = value("--vault");
if (!vault) {
  if (vaults.length === 1) {
    vault = vaults[0].path;
    console.log(`Using your only Obsidian vault: ${vault}`);
  } else {
    console.error(
      vaults.length
        ? `Found ${vaults.length} Obsidian vaults — choose one and rerun with --vault:\n\n${vaults.map((v) => `  ${v.path}`).join("\n")}\n\n  npm run setup -- --vault "<path>"`
        : "No Obsidian vaults found. Rerun with: npm run setup -- --vault <path to your vault>",
    );
    process.exit(2);
  }
}
vault = expandHome(vault);
if (!isVault(vault)) {
  console.error(`${vault} is not an Obsidian vault (no .obsidian folder). Open it in Obsidian once, then rerun.`);
  process.exit(1);
}

const step = (msg) => console.log(`\n▸ ${msg}`);

if (!flag("--skip-build")) {
  step("Building plugin, CLI and MCP server");
  execSync("npm run build", { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });
  console.log("✓ Built");
}

step(`Installing the Obsidian plugin into ${vault}`);
console.log(`✓ Plugin → ${installPlugin(vault, { enable: true })} (enabled)`);

step("Setting up the workspace and coding agents");
const cliArgs = ["setup", "--vault", vault];
if (flag("--no-mcp")) cliArgs.push("--no-mcp");
if (flag("--no-global")) cliArgs.push("--no-global");
execFileSync(process.execPath, [path.join(ROOT, "dist", "taskline.cjs"), ...cliArgs], { stdio: "inherit" });

console.log(`
Done. Next:
  1. ${obsidianRunning() ? "Restart Obsidian (it is running and won't load the plugin until it restarts)." : "Open the vault in Obsidian."}
     If Taskline doesn't appear: Settings → Community plugins → Turn on community plugins, then enable Taskline.
  2. Click the ✓ "Open Taskline" ribbon icon (or Cmd/Ctrl+P → "Taskline: Open").
  3. Restart any running Claude Code / Codex sessions so they load the MCP server and instructions,
     then try: "Create a Taskline issue to test the setup, then pick up the next issue and work on it."`);
