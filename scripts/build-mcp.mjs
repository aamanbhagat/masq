#!/usr/bin/env node
// Bundles Masq's Remote MCP server and its TypeScript helpers into build/masq-mcp/
// so installed desktop builds do not need raw .ts files or the source checkout.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const outDir = path.join(root, "build", "masq-mcp");
const desktopPkg = path.join(root, "desktop", "package.json");
const requireFromDesktop = createRequire(desktopPkg);

let esbuild;
try {
  // Use esbuild's JS API instead of spawning node_modules/.bin/esbuild.cmd
  // (Node 20.12+/22+ throws EINVAL when execFileSync runs .cmd files on Windows without a shell).
  esbuild = requireFromDesktop("esbuild");
} catch (err) {
  throw new Error(`esbuild not found from ${desktopPkg}. Run \`cd desktop && npm ci\` first. (${err.message})`);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

// Bundle the TS helpers (checkFlow + searchBoost + searchBoostAI) into a single pure-ESM file.
const entryPath = path.join(outDir, ".helpers-entry.ts");
fs.writeFileSync(
  entryPath,
  [
    'export { checkText } from "../../scripts/claude-ai/checkFlow.ts";',
    'export * as sb from "../../desktop/src/kit/searchBoost.ts";',
    'export * as ai from "../../desktop/src/kit/searchBoostAI.ts";',
    "",
  ].join("\n"),
);

try {
  await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    outfile: path.join(outDir, "helpers.mjs"),
    absWorkingDir: root,
    logLevel: "info",
  });
} finally {
  fs.rmSync(entryPath, { force: true });
}

fs.copyFileSync(path.join(root, "scripts", "masq-mcp", "server.mjs"), path.join(outDir, "server.mjs"));
fs.copyFileSync(path.join(root, "runner", "catalog.json"), path.join(outDir, "catalog.json"));
fs.copyFileSync(path.join(root, "docs", "claude-ai", "PROJECT_INSTRUCTIONS.md"), path.join(outDir, "PROJECT_INSTRUCTIONS.md"));
fs.copyFileSync(path.join(root, "docs", "claude-ai", "MASQ_FLOW_REFERENCE.md"), path.join(outDir, "MASQ_FLOW_REFERENCE.md"));

console.log(`bundled Masq MCP server into ${outDir}`);
