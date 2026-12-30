import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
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

function makePkcePair() {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
  return { verifier, challenge };
}

function extractCookie(setCookie) {
  return String(setCookie || "").split(";")[0].trim();
}

function extractCsrf(html) {
  const m = String(html).match(/name="csrf"\s+value="([^"]+)"/);
  return m ? m[1] : "";
}

test("OAuth 2.1 public client flow works end-to-end with PKCE, rotation, revocation, and CSRF checks", async () => {
  const { base, stop } = await startReadOnlyServer();
  try {
    const noAuth = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(noAuth.status, 401);
    assert.match(noAuth.headers.get("www-authenticate") || "", new RegExp(`resource_metadata="${base}/\\.well-known/oauth-protected-resource"`));

    const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource`)).json();
    assert.equal(prm.resource, `${base}/mcp`);
    assert.deepEqual(prm.authorization_servers, [base]);

    const prmSub = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    assert.equal(prmSub.resource, `${base}/mcp`);

    const asm = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    assert.equal(asm.issuer, base);
    assert.equal(asm.registration_endpoint, `${base}/oauth/register`);
    assert.equal(asm.authorization_endpoint, `${base}/oauth/authorize`);
    assert.equal(asm.token_endpoint, `${base}/oauth/token`);
    assert.deepEqual(asm.code_challenge_methods_supported, ["S256"]);

    // Reject invalid redirect URIs (non-loopback HTTP and fragments).
    const badReg = await fetch(`${base}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["http://evil.example/cb"] }),
    });
    assert.equal(badReg.status, 400);

    const fragReg = await fetch(`${base}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["https://claude.ai/api/mcp/auth_callback#bad"] }),
    });
    assert.equal(fragReg.status, 400);

    // Register a public client like claude.ai / chatgpt.com.
    const redirectUri = "https://claude.ai/api/mcp/auth_callback";
    const regRes = await fetch(`${base}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Claude <script>alert(1)</script>",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
      }),
    });
    assert.equal(regRes.status, 201);
    const client = await regRes.json();
    assert.ok(client.client_id);
    assert.equal(client.client_secret, undefined);

    // Reject unknown client / unregistered redirect without redirecting.
    const badAuthz = await fetch(`${base}/oauth/authorize?client_id=${encodeURIComponent(client.client_id)}&redirect_uri=${encodeURIComponent("https://evil.example/cb")}&response_type=code`, {
      redirect: "manual",
    });
    assert.equal(badAuthz.status, 400);

    // Start valid PKCE S256 authorization request.
    const { verifier, challenge } = makePkcePair();
    const state = "state-abc-123";
    const authzUrl = `${base}/oauth/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
      scope: "mcp offline_access",
      resource: `${base}/mcp`,
    })}`;
    const pageRes = await fetch(authzUrl, { redirect: "manual" });
    assert.equal(pageRes.status, 200);
    assert.equal(pageRes.headers.get("referrer-policy"), "same-origin");
    assert.match(pageRes.headers.get("content-security-policy") || "", /form-action 'self' https:\/\/claude\.ai\b/);
    const html = await pageRes.text();
    assert.ok(!html.includes("<script>alert(1)</script>"), "client_name must be HTML-escaped");
    assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
    const cookie1 = extractCookie(pageRes.headers.get("set-cookie"));
    const csrf1 = extractCsrf(html);
    assert.ok(cookie1 && csrf1);

    // Cross-origin POST must be blocked.
    const xOrigin = await fetch(`${base}/oauth/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie1, Origin: "https://evil.example" },
      body: new URLSearchParams({ csrf: csrf1, decision: "approve", mcp_token: TOKEN }),
      redirect: "manual",
    });
    assert.equal(xOrigin.status, 403);

    // Cross-site sandboxed Origin: null POST must be blocked.
    const xSiteNull = await fetch(`${base}/oauth/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie1, Origin: "null", "Sec-Fetch-Site": "cross-site" },
      body: new URLSearchParams({ csrf: csrf1, decision: "approve", mcp_token: TOKEN }),
      redirect: "manual",
    });
    assert.equal(xSiteNull.status, 403);

    // Missing CSRF cookie must fail.
    const noCsrf = await fetch(`${base}/oauth/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: base },
      body: new URLSearchParams({ csrf: csrf1, decision: "approve", mcp_token: TOKEN }),
      redirect: "manual",
    });
    assert.equal(noCsrf.status, 400);

    // Wrong MCP Bearer token returns 403 with rotated CSRF cookie.
    const wrongTok = await fetch(`${base}/oauth/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie1, Origin: base },
      body: new URLSearchParams({ csrf: csrf1, decision: "approve", mcp_token: "wrong-token-value" }),
      redirect: "manual",
    });
    assert.equal(wrongTok.status, 403);
    assert.match(wrongTok.headers.get("content-security-policy") || "", /form-action 'self' https:\/\/claude\.ai\b/);
    const wrongHtml = await wrongTok.text();
    const cookie2 = extractCookie(wrongTok.headers.get("set-cookie"));
    const csrf2 = extractCsrf(wrongHtml);
    assert.ok(cookie2 && csrf2 && csrf2 !== csrf1);

    // Correct token with Brave/Chromium Origin: null + Sec-Fetch-Site: same-origin succeeds.
    const approveRes = await fetch(`${base}/oauth/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie2, Origin: "null", "Sec-Fetch-Site": "same-origin" },
      body: new URLSearchParams({ csrf: csrf2, decision: "approve", mcp_token: TOKEN }),
      redirect: "manual",
    });
    assert.equal(approveRes.status, 303);
    const loc = new URL(approveRes.headers.get("location"));
    assert.equal(`${loc.origin}${loc.pathname}`, redirectUri);
    assert.equal(loc.searchParams.get("state"), state);
    const code = loc.searchParams.get("code");
    assert.ok(code);

    // Wrong PKCE verifier must fail and burn the code.
    const badVerifier = await fetch(`${base}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.client_id,
        redirect_uri: redirectUri,
        code,
        code_verifier: "x".repeat(64),
      }),
    });
    assert.equal(badVerifier.status, 400);

    const replay = await fetch(`${base}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.client_id,
        redirect_uri: redirectUri,
        code,
        code_verifier: verifier,
      }),
    });
    assert.equal(replay.status, 400);

    // Approve a fresh code and exchange with valid PKCE verifier.
    const p2 = await fetch(authzUrl, { redirect: "manual" });
    const a2 = await fetch(`${base}/oauth/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: extractCookie(p2.headers.get("set-cookie")), Origin: base },
      body: new URLSearchParams({ csrf: extractCsrf(await p2.text()), decision: "approve", mcp_token: TOKEN }),
      redirect: "manual",
    });
    const code2 = new URL(a2.headers.get("location")).searchParams.get("code");
    const tokRes = await fetch(`${base}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.client_id,
        redirect_uri: redirectUri,
        code: code2,
        code_verifier: verifier,
        resource: `${base}/mcp`,
      }),
    });
    assert.equal(tokRes.status, 200);
    const tok = await tokRes.json();
    assert.equal(tok.token_type, "Bearer");
    assert.ok(tok.access_token.startsWith("masq_at_"));
    assert.ok(tok.refresh_token.startsWith("masq_rt_"));

    // OAuth access token authenticates /mcp and GET /mcp returns spec-compliant 405.
    const initRes = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok.access_token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    assert.equal(initRes.status, 200);
    const getRes = await fetch(`${base}/mcp`, { headers: { Authorization: `Bearer ${tok.access_token}` } });
    assert.equal(getRes.status, 405);

    // Refresh rotates refresh_token.
    const refRes = await fetch(`${base}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: client.client_id,
        refresh_token: tok.refresh_token,
      }),
    });
    assert.equal(refRes.status, 200);
    const refTok = await refRes.json();
    assert.notEqual(refTok.refresh_token, tok.refresh_token);

    const oldRefRes = await fetch(`${base}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: client.client_id,
        refresh_token: tok.refresh_token,
      }),
    });
    assert.equal(oldRefRes.status, 400);

    // Revoke new access token -> /mcp rejects it.
    const revRes = await fetch(`${base}/oauth/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refTok.access_token, client_id: client.client_id }),
    });
    assert.equal(revRes.status, 200);
    const afterRev = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${refTok.access_token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
    });
    assert.equal(afterRev.status, 401);
  } finally {
    await stop();
  }
});

test("OAuth 2.1 handles Quick Tunnel hosts, confidential Basic auth, MCP_PUBLIC_URL, and opt-out", async () => {
  const { base, stop } = await startReadOnlyServer({ MCP_TRUST_PROXY: "1" });
  try {
    const cfHost = "quiet-river-42.trycloudflare.com";
    const cfOrigin = `https://${cfHost}`;
    const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource`, { headers: { "X-Forwarded-Host": cfHost } })).json();
    assert.equal(prm.resource, `${cfOrigin}/mcp`);

    const badHostPrm = await fetch(`${base}/.well-known/oauth-protected-resource`, { headers: { "X-Forwarded-Host": "evil.example" } });
    assert.equal(badHostPrm.status, 400);
    const badHost401 = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-Host": "evil.example" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(badHost401.status, 401);
    assert.ok(!(badHost401.headers.get("www-authenticate") || "").includes("evil.example"));

    // Confidential client using client_secret_basic (ChatGPT default if auth method omitted).
    const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
    const reg = await (
      await fetch(`${base}/oauth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-Host": cfHost },
        body: JSON.stringify({ client_name: "ChatGPT", redirect_uris: [redirectUri] }),
      })
    ).json();
    assert.equal(reg.token_endpoint_auth_method, "client_secret_basic");
    assert.ok(reg.client_secret);

    const { verifier, challenge } = makePkcePair();
    const authz = await fetch(
      `${base}/oauth/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: reg.client_id,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: "S256",
      })}`,
      { headers: { "X-Forwarded-Host": cfHost }, redirect: "manual" },
    );
    assert.equal(authz.status, 200);
    const approve = await fetch(`${base}/oauth/authorize`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Forwarded-Host": cfHost,
        Origin: cfOrigin,
        Cookie: extractCookie(authz.headers.get("set-cookie")),
      },
      body: new URLSearchParams({ csrf: extractCsrf(await authz.text()), decision: "approve", mcp_token: TOKEN }),
      redirect: "manual",
    });
    assert.equal(approve.status, 303);
    const code = new URL(approve.headers.get("location")).searchParams.get("code");

    const basic = Buffer.from(`${encodeURIComponent(reg.client_id)}:${encodeURIComponent(reg.client_secret)}`).toString("base64");
    const tokRes = await fetch(`${base}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${basic}` },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
        code,
        code_verifier: verifier,
      }),
    });
    assert.equal(tokRes.status, 200);
    const tok = await tokRes.json();
    assert.ok(tok.access_token.startsWith("masq_at_"));
  } finally {
    await stop();
  }

  const named = await startReadOnlyServer({ MCP_TRUST_PROXY: "1", MCP_PUBLIC_URL: "https://mcp.example.com/mcp" });
  try {
    const prm = await (await fetch(`${named.base}/.well-known/oauth-protected-resource`, { headers: { "X-Forwarded-Host": "spoof.example" } })).json();
    assert.equal(prm.resource, "https://mcp.example.com/mcp");
    assert.deepEqual(prm.authorization_servers, ["https://mcp.example.com"]);
  } finally {
    await named.stop();
  }

  const disabled = await startReadOnlyServer({ MCP_OAUTH_ENABLED: "0" });
  try {
    const r = await fetch(`${disabled.base}/.well-known/oauth-protected-resource`);
    assert.equal(r.status, 404);
  } finally {
    await disabled.stop();
  }
});
