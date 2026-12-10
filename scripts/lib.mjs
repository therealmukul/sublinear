// Shared helpers for the setup scripts (plain Node, no dependencies).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

export const expandHome = (p) => path.resolve(p.replace(/^~(?=$|\/|\\)/, os.homedir()));

/** Obsidian's own registry of vaults, per platform. */
function registryFiles() {
  const h = os.homedir();
  if (process.platform === "darwin") return [path.join(h, "Library", "Application Support", "obsidian", "obsidian.json")];
  if (process.platform === "win32") return [path.join(process.env.APPDATA ?? path.join(h, "AppData", "Roaming"), "obsidian", "obsidian.json")];
  return [
    path.join(process.env.XDG_CONFIG_HOME ?? path.join(h, ".config"), "obsidian", "obsidian.json"),
    path.join(h, ".var", "app", "md.obsidian.Obsidian", "config", "obsidian", "obsidian.json"),
    path.join(h, "snap", "obsidian", "current", ".config", "obsidian", "obsidian.json"),
  ];
}

/** Vaults Obsidian knows about on this machine, most recently opened first. */
export function findVaults() {
  const out = [];
  for (const file of registryFiles()) {
    try {
      const reg = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const v of Object.values(reg.vaults ?? {})) {
        if (v?.path && fs.existsSync(path.join(v.path, ".obsidian"))) out.push({ path: v.path, ts: v.ts ?? 0, open: !!v.open });
      }
    } catch {
      /* no registry here */
    }
  }
  return out.sort((a, b) => b.ts - a.ts);
}

export function isVault(dir) {
  return fs.existsSync(path.join(dir, ".obsidian"));
}

/** Copy the built plugin into <vault>/.obsidian/plugins/sublinear and optionally enable it. */
export function installPlugin(vault, { enable = true } = {}) {
  const dest = path.join(vault, ".obsidian", "plugins", "sublinear");
  fs.mkdirSync(dest, { recursive: true });
  for (const f of ["main.js", "manifest.json", "styles.css"]) {
    const src = path.join(ROOT, f);
    if (!fs.existsSync(src)) throw new Error(`Missing ${f} — run npm run build first.`);
    fs.copyFileSync(src, path.join(dest, f));
  }
  if (enable) {
    const file = path.join(vault, ".obsidian", "community-plugins.json");
    let list = [];
    try {
      list = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      /* first community plugin */
    }
    if (!list.includes("sublinear")) list.push("sublinear");
    fs.writeFileSync(file, JSON.stringify(list, null, 2));
  }
  return dest;
}

export function obsidianRunning() {
  const r =
    process.platform === "win32"
      ? spawnSync("tasklist", ["/FI", "IMAGENAME eq Obsidian.exe"], { encoding: "utf8" })
      : spawnSync("pgrep", ["-xi", "obsidian"], { encoding: "utf8" });
  return r.status === 0 && (process.platform !== "win32" || /Obsidian\.exe/i.test(r.stdout));
}
