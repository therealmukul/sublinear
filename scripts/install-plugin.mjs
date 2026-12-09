#!/usr/bin/env node
// Copy the built plugin into a vault: npm run install-plugin -- ~/path/to/vault [--enable]
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const args = process.argv.slice(2);
const vaultArg = args.find((a) => !a.startsWith("--"));
if (!vaultArg) {
  console.error("Usage: npm run install-plugin -- <vault path> [--enable]");
  process.exit(1);
}
const vault = path.resolve(vaultArg.replace(/^~/, os.homedir()));
if (!fs.existsSync(path.join(vault, ".obsidian"))) {
  console.error(`${vault} doesn't look like an Obsidian vault (no .obsidian folder). Open it in Obsidian once first.`);
  process.exit(1);
}
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const dest = path.join(vault, ".obsidian", "plugins", "taskline");
fs.mkdirSync(dest, { recursive: true });
for (const f of ["main.js", "manifest.json", "styles.css"]) {
  const src = path.join(root, f);
  if (!fs.existsSync(src)) {
    console.error(`Missing ${f} — run npm run build first.`);
    process.exit(1);
  }
  fs.copyFileSync(src, path.join(dest, f));
}
console.log(`Installed Taskline → ${dest}`);

if (args.includes("--enable")) {
  const file = path.join(vault, ".obsidian", "community-plugins.json");
  let list = [];
  try { list = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  if (!list.includes("taskline")) list.push("taskline");
  fs.writeFileSync(file, JSON.stringify(list, null, 2));
  console.log("Enabled in community-plugins.json (restart Obsidian or reload plugins).");
} else {
  console.log("Enable it in Obsidian → Settings → Community plugins (or rerun with --enable).");
}
