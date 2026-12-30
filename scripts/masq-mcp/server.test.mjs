import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.join(__dirname, "server.mjs");
const TOKEN = "test-mcp-token-0123456789abcdef";

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on("error", reject);
  });
}

async function startReadOnlyServer(extraEnv = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, [SERVER_PATH, "--http", "--read-only"], {
    env: {
      ...process.env,
      MCP_HOST: "127.0.0.1",
      MCP_PORT: String(port),
      MCP_AUTH_TOKEN: TOKEN,
      MASQ_API_URL: "http://127.0.0.1:9",
      MASQ_API_TOKEN: "unused-api-token-0123456789",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${base}/health`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      // wait for listener
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(ready, "MCP HTTP server failed to start");

  const stop = () =>
    new Promise((resolve) => {
      child.once("exit", () => resolve());
      child.kill("SIGTERM");
    });

  return { base, stop };
}

test("read-only HTTP MCP enforces auth, excludes side-effectful tools, and manages sessions", async () => {
  const { base, stop } = await startReadOnlyServer({ MCP_ALLOWED_ORIGINS: "https://allowed.example" });
  try {
    const health = await (await fetch(`${base}/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.read_only, true);

    const noAuth = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(noAuth.status, 401);

    const badOrigin = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${TOKEN}`,
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(badOrigin.status, 403);

    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${TOKEN}`,
      Origin: "https://allowed.example",
    };

    const initRes = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    assert.equal(initRes.status, 200);
    const sid = initRes.headers.get("mcp-session-id");
    assert.ok(sid && sid.length > 8, "expected Mcp-Session-Id header");

    const listRes = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { ...authHeaders, "Mcp-Session-Id": sid },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    const listBody = await listRes.json();
    const names = new Set(listBody.result.tools.map((t) => t.name));
    assert.equal(names.size, health.tools);

    for (const allowed of ["masq_list_profiles", "masq_get_flow", "masq_validate_flow", "masq_preflight_flow"]) {
      assert.ok(names.has(allowed), `expected ${allowed} in read-only tools`);
    }
    for (const blocked of [
      "masq_check_pool_proxies",
      "masq_check_profile",
      "masq_get_captcha_balance",
      "masq_rpc",
      "masq_delete_profiles",
      "masq_empty_flow_trash",
    ]) {
      assert.ok(!names.has(blocked), `expected ${blocked} to be excluded in read-only mode`);
      const callRes = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { ...authHeaders, "Mcp-Session-Id": sid },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: blocked, arguments: {} },
        }),
      });
      const callBody = await callRes.json();
      assert.equal(callBody.result.isError, true, `expected ${blocked} call to be blocked`);
      assert.match(callBody.result.content[0].text, /read-only/i);
    }

    const delRes = await fetch(`${base}/mcp`, {
      method: "DELETE",
      headers: { ...authHeaders, "Mcp-Session-Id": sid },
    });
    assert.equal(delRes.status, 204);
  } finally {
    await stop();
  }
});
