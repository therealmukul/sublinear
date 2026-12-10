import esbuild from "esbuild";
import builtins from "builtin-modules";

const watch = process.argv.includes("--watch");
const prod = !watch;

const plugin = {
  entryPoints: ["src/plugin/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", "@codemirror/*", "@lezer/*", ...builtins, ...builtins.map((m) => `node:${m}`)],
  format: "cjs",
  target: "es2022",
  logLevel: "info",
  sourcemap: prod ? false : "inline",
  treeShaking: true,
  loader: { ".md": "text", ".cjs": "text" },
  outfile: "main.js",
};

const node = (entry, out) => ({
  entryPoints: [entry],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node18",
  logLevel: "info",
  banner: { js: "#!/usr/bin/env node" },
  loader: { ".md": "text" },
  outfile: out,
});

// Agent binaries first: the plugin embeds dist/sublinear.cjs as text.
const agentBuilds = [
  node("src/cli/index.ts", "dist/sublinear.cjs"),
  node("src/mcp/main.ts", "dist/sublinear-mcp.cjs"),
];

if (watch) {
  for (const b of agentBuilds) await esbuild.build(b);
  for (const b of [...agentBuilds, plugin]) (await esbuild.context(b)).watch();
} else {
  await Promise.all(agentBuilds.map((b) => esbuild.build(b)));
  const fs = await import("node:fs");
  for (const f of ["dist/sublinear.cjs", "dist/sublinear-mcp.cjs"]) fs.chmodSync(f, 0o755);
  await esbuild.build(plugin);
}
