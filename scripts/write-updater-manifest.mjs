#!/usr/bin/env node
// Generates Tauri updater `latest.json` and live Remote MCP `mcp-latest.json`
// from the signed assets uploaded to a GitHub release tag.
//
// Env:
//   GITHUB_REPOSITORY  e.g. "aamanbhagat/masq"
//   GITHUB_TOKEN       token with contents:write
//   RELEASE_TAG        e.g. "v0.4.50"
//   RELEASE_DIR        optional local directory containing built/downloaded assets (default: "release-assets")
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const repo = process.env.GITHUB_REPOSITORY || "aamanbhagat/masq";
const tag = (process.env.RELEASE_TAG || "").trim();
const version = tag.replace(/^v/i, "");
const dir = path.resolve(process.env.RELEASE_DIR || "release-assets");

if (!tag || !version) {
  console.error("RELEASE_TAG is required (e.g. v0.4.50).");
  process.exit(1);
}

const baseUrl = `https://github.com/${repo}/releases/download/${tag}`;
const now = new Date().toISOString();

function findOne(re) {
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir);
  const hit = files.find((f) => re.test(f));
  return hit ? path.join(dir, hit) : null;
}

function readSig(assetPath) {
  const sigPath = `${assetPath}.sig`;
  if (!fs.existsSync(sigPath)) return "";
  return fs.readFileSync(sigPath, "utf8").trim();
}

const platforms = {};
const map = [
  ["darwin-aarch64", /_aarch64\.app\.tar\.gz$/],
  ["darwin-x86_64", /_x64\.app\.tar\.gz$/],
  ["windows-x86_64", /_x64-setup\.exe$/],
  ["linux-x86_64", /_amd64\.AppImage$/],
];

for (const [key, re] of map) {
  const assetPath = findOne(re);
  if (!assetPath) continue;
  const signature = readSig(assetPath);
  if (!signature) continue;
  platforms[key] = {
    url: `${baseUrl}/${path.basename(assetPath)}`,
    signature,
  };
}

if (Object.keys(platforms).length > 0) {
  const latestPath = path.join(dir, "latest.json");
  fs.writeFileSync(
    latestPath,
    JSON.stringify(
      {
        version,
        notes: `Masq ${tag}`,
        pub_date: now,
        platforms,
      },
      null,
      2,
    ),
  );
  console.log(`wrote ${latestPath} (${Object.keys(platforms).join(", ")})`);
} else {
  console.log("no signed app updater artifacts found; skipping latest.json");
}

const mcpArchive = path.join(dir, "masq-mcp.tar.gz");
if (fs.existsSync(mcpArchive)) {
  const signature = readSig(mcpArchive);
  if (signature) {
    const sha256 = crypto.createHash("sha256").update(fs.readFileSync(mcpArchive)).digest("hex");
    const mcpLatestPath = path.join(dir, "mcp-latest.json");
    fs.writeFileSync(
      mcpLatestPath,
      JSON.stringify(
        {
          version,
          url: `${baseUrl}/masq-mcp.tar.gz`,
          signature,
          sha256,
          notes: `Masq Remote MCP ${tag}`,
          published_at: now,
        },
        null,
        2,
      ),
    );
    console.log(`wrote ${mcpLatestPath}`);
  } else {
    console.log("masq-mcp.tar.gz.sig not found; skipping mcp-latest.json");
  }
}
