#!/usr/bin/env node
// Copy the built plugin into a vault: npm run install-plugin -- ~/path/to/vault [--no-enable]
import { expandHome, installPlugin, isVault } from "./lib.mjs";

const args = process.argv.slice(2);
const vaultArg = args.find((a) => !a.startsWith("--"));
if (!vaultArg) {
  console.error("Usage: npm run install-plugin -- <vault path> [--no-enable]");
  process.exit(1);
}
const vault = expandHome(vaultArg);
if (!isVault(vault)) {
  console.error(`${vault} doesn't look like an Obsidian vault (no .obsidian folder). Open it in Obsidian once first.`);
  process.exit(1);
}
const dest = installPlugin(vault, { enable: !args.includes("--no-enable") });
console.log(`Installed Sublinear → ${dest}`);
