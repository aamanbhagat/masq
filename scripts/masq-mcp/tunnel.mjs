#!/usr/bin/env node
// Standalone CLI helper to expose Masq's Streamable HTTP MCP server over the internet via Cloudflare Tunnel:
//
//   Temporary Quick Tunnel (NO login, free random *.trycloudflare.com URL):
//     MASQ_API_TOKEN=... node scripts/masq-mcp/tunnel.mjs quick
//
//   Permanent Named Tunnel (free Cloudflare login via `cloudflared tunnel login`, or --token from Zero Trust):
//     MASQ_API_TOKEN=... node scripts/masq-mcp/tunnel.mjs named --name masq-mcp --hostname mcp.example.com
//     MASQ_API_TOKEN=... node scripts/masq-mcp/tunnel.mjs named --token <ZERO_TRUST_TOKEN> --hostname mcp.example.com
//
// Optional flags: --port 35101  --api-url http://127.0.0.1:35100  --auth-token <16+ chars>  --read-only

import crypto from "node:crypto";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.join(__dirname, "server.mjs");

const argv = process.argv.slice(2);
const mode = (argv[0] || "quick").toLowerCase();

function flag(name, fallback = "") {
  const i = argv.indexOf(name);
  if (i >= 0 && i + 1 < argv.length) return argv[i + 1];
  const p = argv.find((a) => a.startsWith(`${name}=`));
  return p ? p.slice(name.length + 1) : fallback;
}

if (!["quick", "named", "login"].includes(mode)) {
  console.error("Usage: node scripts/masq-mcp/tunnel.mjs <quick|named|login> [options]");
  process.exit(1);
}

if (mode === "login") {
  const child = spawn("cloudflared", ["tunnel", "login"], { stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 0));
} else {
  const apiUrl = flag("--api-url", process.env.MASQ_API_URL || "http://127.0.0.1:35100");
  const apiToken = flag("--api-token", process.env.MASQ_API_TOKEN || "");
  const port = flag("--port", process.env.MCP_PORT || "35101");
  const readOnly = argv.includes("--read-only") || process.env.MCP_READ_ONLY === "1";
  const authToken = flag("--auth-token", process.env.MCP_AUTH_TOKEN || "") || crypto.randomBytes(24).toString("hex");
  const name = flag("--name", process.env.MCP_TUNNEL_NAME || "");
  const token = flag("--token", process.env.CLOUDFLARE_TUNNEL_TOKEN || "");
  const hostname = flag("--hostname", process.env.MCP_TUNNEL_HOSTNAME || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "");

  if (!apiToken) {
    console.error("Missing MASQ_API_TOKEN (turn on Masq Settings → Automation API and copy its token).");
    process.exit(1);
  }
  if (mode === "named" && !name && !token) {
    console.error("For permanent mode, pass --name <tunnel-name> (after `tunnel.mjs login`) or --token <Zero Trust token>.");
    process.exit(1);
  }

  console.error(`[masq-mcp-tunnel] Mode: ${mode} | Local: http://127.0.0.1:${port}/mcp | Read-only: ${readOnly}`);
  console.error(`[masq-mcp-tunnel] Authorization: Bearer ${authToken}`);

  const mcp = spawn(process.execPath, [SERVER_PATH, "--http"], {
    env: {
      ...process.env,
      MASQ_API_URL: apiUrl,
      MASQ_API_TOKEN: apiToken,
      MCP_HOST: "127.0.0.1",
      MCP_PORT: String(port),
      MCP_AUTH_TOKEN: authToken,
      MCP_READ_ONLY: readOnly ? "1" : "0",
      MCP_TRUST_PROXY: "1",
      ...(mode === "named" && hostname ? { MCP_PUBLIC_URL: `https://${hostname}/mcp` } : {}),
    },
    stdio: ["ignore", "inherit", "inherit"],
  });

  const cfArgs = ["tunnel", "--no-autoupdate"];
  const cfEnv = { ...process.env };
  if (mode === "quick") {
    cfArgs.push("--url", `http://127.0.0.1:${port}`);
  } else if (token) {
    // Pass Zero Trust token via env var instead of CLI argv so it isn't exposed in process listings.
    cfArgs.push("run");
    cfEnv.TUNNEL_TOKEN = token;
  } else {
    cfArgs.push("run", "--url", `http://127.0.0.1:${port}`, name);
  }

  const cf = spawn("cloudflared", cfArgs, { env: cfEnv, stdio: ["ignore", "pipe", "pipe"] });
  let printedUrl = false;
  if (mode === "named" && hostname) {
    console.error(`[masq-mcp-tunnel] Permanent MCP URL: https://${hostname}/mcp`);
  }

  const onLine = (chunk) => {
    const text = chunk.toString("utf8");
    process.stderr.write(text);
    if (mode === "quick" && !printedUrl) {
      const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (m) {
        printedUrl = true;
        console.error(`\n[masq-mcp-tunnel] TEMPORARY MCP URL: ${m[0]}/mcp`);
        console.error(`[masq-mcp-tunnel] Send header: Authorization: Bearer ${authToken}\n`);
      }
    }
  };
  cf.stdout.on("data", onLine);
  cf.stderr.on("data", onLine);

  const stop = () => {
    cf.kill("SIGTERM");
    mcp.kill("SIGTERM");
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  mcp.on("exit", (c) => {
    cf.kill("SIGTERM");
    process.exit(c ?? 0);
  });
  cf.on("exit", (c) => {
    mcp.kill("SIGTERM");
    process.exit(c ?? 0);
  });
}
