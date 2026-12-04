/** Short human description of a proxy URL, without credentials. */
export function proxyLabel(proxy: string): { scheme: string; host: string } | null {
  const p = proxy.trim();
  if (!p) return null;
  try {
    const u = new URL(p.includes("://") ? p : `http://${p}`);
    return { scheme: u.protocol.replace(":", "").toUpperCase(), host: u.port ? `${u.hostname}:${u.port}` : u.hostname };
  } catch {
    return { scheme: "Proxy", host: p.replace(/^.*@/, "") };
  }
}

/** Where a sticky-session proxy login names its session (Oxylabs `sessid-…`, others `session-…`):
 * the [start, end) of the session ID within `proxy`, or null. Only the login part is searched. */
function sessionSpan(proxy: string): [number, number] | null {
  const scheme = proxy.indexOf("://");
  const from = scheme < 0 ? 0 : scheme + 3;
  const at = proxy.lastIndexOf("@");
  if (at <= from) return null;
  const login = proxy.slice(from, at);
  const user = login.split(":")[0];
  const m = /(?:^|[-_])(?:sessid|session|sid)[-_]([A-Za-z0-9]+)/i.exec(user);
  if (!m) return null;
  const start = from + m.index + m[0].length - m[1].length;
  return [start, start + m[1].length];
}

export const hasProxySession = (proxy: string) => sessionSpan(proxy.trim()) != null;

/** The same proxy with a fresh session ID of the same length and kind: the provider gives it a new exit. */
export function withNewProxySession(proxy: string): string {
  const p = proxy.trim();
  const span = sessionSpan(p);
  if (!span) return proxy;
  const old = p.slice(...span);
  const chars = /^\d+$/.test(old) ? "0123456789" : "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(old.length));
  let id = Array.from(bytes, (b) => chars[b % chars.length]).join("");
  if (chars.length === 10 && id[0] === "0") id = "1" + id.slice(1);
  return p.slice(0, span[0]) + id + p.slice(span[1]);
}

export function timeAgo(iso: string | null): string | null {
  if (!iso) return null;
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (!Number.isFinite(s)) return null;
  if (s < 60) return "just now";
  const units: [number, string][] = [[60, "minute"], [3600, "hour"], [86400, "day"], [604800, "week"], [2629800, "month"], [31557600, "year"]];
  let [div, name] = units[0];
  for (const u of units) if (s >= u[0]) [div, name] = u;
  const n = Math.floor(s / div);
  return `${n} ${name}${n === 1 ? "" : "s"} ago`;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
