#!/usr/bin/env node
// Bundles Masq's Remote MCP server and its TypeScript helpers into build/masq-mcp/
// so installed desktop builds do not need raw .ts files or the source checkout.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const outDir = path.join(root, "build", "masq-mcp");
const esbuildBin = path.join(
  root,
  "desktop",
  "node_modules",
  ".bin",
  process.platform === "win32" ? "esbuild.cmd" : "esbuild",
);

if (!fs.existsSync(esbuildBin)) {
  throw new Error(`esbuild not found at ${esbuildBin}. Run \`cd desktop && npm ci\` first.`);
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
  execFileSync(
    esbuildBin,
    [
      entryPath,
      "--bundle",
      "--platform=node",
      "--format=esm",
      "--target=node20",
      `--outfile=${path.join(outDir, "helpers.mjs")}`,
    ],
    { stdio: "inherit", cwd: root },
  );
} finally {
  fs.rmSync(entryPath, { force: true });
}

fs.copyFileSync(path.join(root, "scripts", "masq-mcp", "server.mjs"), path.join(outDir, "server.mjs"));
fs.copyFileSync(path.join(root, "runner", "catalog.json"), path.join(outDir, "catalog.json"));
fs.copyFileSync(path.join(root, "docs", "claude-ai", "PROJECT_INSTRUCTIONS.md"), path.join(outDir, "PROJECT_INSTRUCTIONS.md"));
fs.copyFileSync(path.join(root, "docs", "claude-ai", "MASQ_FLOW_REFERENCE.md"), path.join(outDir, "MASQ_FLOW_REFERENCE.md"));

console.log(`bundled Masq MCP server into ${outDir}`);
