// Port of MasqKit/Format.swift: words and numbers for the screens (plurals, proxies, dates, license keys, update
// notices, pasted tables, schedules), plus what Swift gave for free: `deepEqual` (Swift `==` on structs) and
// `errorText` (Swift `error.localizedDescription`).
import { bytesText } from "./cloud.ts";
import { asArray, asNumber, asString, member, textOf, type JSONValue } from "./json.ts";
import { browserStateIsActive, engineCases, engineName, type Profile, type Rule, type RuntimeInfo, type StatusInfo } from "./models.ts";

/** Swift `==` on the app's structs: the same values all the way down. Objects compare without regard to key order
 *  (as Swift's JSONObject did), a key whose value is undefined counts as no key, and Sets compare by membership. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size) return false;
    for (const x of a) if (!b.has(x)) return false;
    return true;
  }
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  const ao = a as Record<string, unknown>, bo = b as Record<string, unknown>;
  const ak = Object.keys(ao).filter((k) => ao[k] !== undefined);
  const bk = Object.keys(bo).filter((k) => bo[k] !== undefined);
  if (ak.length !== bk.length) return false;
  for (const k of ak) {
    if (bo[k] === undefined || !deepEqual(ao[k], bo[k])) return false;
  }
  return true;
}

/** Swift `error.localizedDescription`: what went wrong, as a sentence to show. */
export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  return String(e);
}

/** `3 profiles`, `1 profile`. */
export function plural(n: number, one: string, many?: string): string {
  return `${n} ${n === 1 ? one : (many ?? one + "s")}`;
}

// MARK: Proxies

/** A proxy address without its login: the kind of proxy and where it is. */
export function proxyLabel(proxy: string): { scheme: string; host: string } | undefined {
  const p = proxy.trim();
  if (p === "") return undefined;
  const full = p.includes("://") ? p : "http://" + p;
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)/.exec(full);
  if (m && !/\s/.test(full)) {
    const authority = m[2];
    const hostPort = authority.slice(authority.lastIndexOf("@") + 1);
    const hp = /^(\[[^\]]*\]|[^:]*)(?::(\d*))?$/.exec(hostPort);
    if (hp && hp[1] !== "") {
      // An IPv6 address keeps its brackets beside a port, which would otherwise read as its last group.
      const host = hp[1].startsWith("[") && !hp[2] ? hp[1].slice(1, -1) : hp[1];
      return { scheme: m[1].toUpperCase(), host: hp[2] ? `${host}:${Number(hp[2])}` : host };
    }
  }
  const parts = p.split("@").filter((s) => s !== "");
  return { scheme: "Proxy", host: parts[parts.length - 1] ?? p };
}

/** Where a sticky-session proxy login names its session (Oxylabs `sessid-…`, others `session-…`): the start and end
 *  of the session ID within `proxy`. Only the user name is searched. */
function sessionRange(proxy: string): [number, number] | undefined {
  const scheme = proxy.indexOf("://");
  const from = scheme >= 0 ? scheme + 3 : 0;
  const at = proxy.lastIndexOf("@");
  if (at < 0 || at <= from) return undefined;
  const login = proxy.slice(from, at);
  const colon = login.indexOf(":");
  const user = colon >= 0 ? login.slice(0, colon) : login;
  const m = new RegExp("(?:^|[-_])(?:sessid|session|sid)[-_]([A-Za-z0-9]+)", "id").exec(user);
  const span = m?.indices?.[1];
  if (!span) return undefined;
  return [from + span[0], from + span[1]];
}

export function hasProxySession(proxy: string): boolean {
  return sessionRange(proxy.trim()) !== undefined;
}

/** The same proxy with a fresh session ID of the same length and kind, so the provider gives it a new exit. */
export function withNewProxySession(proxy: string): string {
  const p = proxy.trim();
  const range = sessionRange(p);
  if (!range) return proxy;
  const old = p.slice(range[0], range[1]);
  const digits = /^[0-9]+$/.test(old);
  const chars = digits ? "0123456789" : "abcdefghijklmnopqrstuvwxyz0123456789";
  const id = Array.from({ length: old.length }, () => chars[Math.floor(Math.random() * chars.length)]);
  if (digits && id[0] === "0") id[0] = "1";
  return p.slice(0, range[0]) + id.join("") + p.slice(range[1]);
}

// MARK: Dates

/** A date the core sent (RFC 3339, with or without fractions of a second). */
export function parseDate(iso: string | null | undefined): Date | undefined {
  if (!iso) return undefined;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/i.exec(iso);
  if (!m) return undefined;
  const ms = Date.parse(m[1] + (m[2] ? m[2].slice(0, 4).padEnd(4, "0") : "") + m[3].toUpperCase());
  return Number.isNaN(ms) ? undefined : new Date(ms);
}

/** RFC 3339 without fractions, in UTC (`2026-12-01T09:00:00Z`). */
export function isoString(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** `just now`, `5 minutes ago`, `2 days ago`. */
export function timeAgo(iso: string | null | undefined, now: Date = new Date()): string | undefined {
  const then = parseDate(iso);
  if (!then) return undefined;
  const s = (now.getTime() - then.getTime()) / 1000;
  if (s < 60) return "just now";
  const units: [number, string][] = [[60, "minute"], [3600, "hour"], [86400, "day"], [604800, "week"], [2629800, "month"], [31557600, "year"]];
  const [div, name] = [...units].reverse().find(([d]) => s >= d) ?? units[0];
  return `${plural(Math.trunc(s / div), name)} ago`;
}

// MARK: License keys

/** `cb_1097…8ebb`, the same masking the core uses. */
export function maskKey(key: string): string {
  const chars = Array.from(key);
  return chars.length <= 12 ? "•".repeat(Math.max(4, chars.length)) : `${chars.slice(0, 7).join("")}…${chars.slice(-4).join("")}`;
}

export interface KeyUsage {
  total: number;
  valid: number;
  /** How many browsers the valid keys admit at once (Clearcote plans admit several per key). */
  capacity: number;
  used: number;
  /** Swift's computed `free`: capacity less used, never below 0. */
  free: number;
}

function usage(total: number, valid: number, capacity: number, used: number): KeyUsage {
  return { total, valid, capacity, used, free: Math.max(0, capacity - used) };
}

/** CloakBrowser keys: how many are usable and how many browsers hold one right now. */
export function keyUsage(info: RuntimeInfo | null | undefined, statuses: Record<string, StatusInfo>): KeyUsage | undefined {
  const licenses = info?.licenses;
  if (!licenses) return undefined;
  const valid = licenses.filter((k) => k.valid !== false).length; // a key that couldn't be checked stays usable, as in the core
  // Clearcote browsers hold Clearcote keys, which have their own pool.
  const used = Object.values(statuses).filter((s) => browserStateIsActive(s.status) && s.license_key != null && !s.license_key.startsWith("cc_lic")).length;
  return usage(licenses.length, valid, valid, used);
}

/** Clearcote seats: what the valid keys admit, less the Clearcote profiles open here. */
export function clearcoteUsage(info: RuntimeInfo | null | undefined, statuses: Record<string, StatusInfo>, profiles: Profile[]): KeyUsage | undefined {
  const licenses = info?.clearcote_licenses;
  if (!licenses) return undefined;
  const valid = licenses.filter((k) => k.valid !== false);
  const capacity = valid.reduce((sum, k) => sum + (k.limit ?? (k.valid === true ? 1000 : 1)), 0);
  const ids = new Set(profiles.filter((p) => p.engine === "clearcote").map((p) => p.id));
  const used = Object.values(statuses).filter((s) => ids.has(s.id) && browserStateIsActive(s.status)).length;
  return usage(licenses.length, valid.length, capacity, used);
}

// MARK: Browser updates

/** What the update check at start did, as lines for a notice: updates installed, and checks that failed. */
export function updateNotice(updates: JSONValue): { text: string; isError: boolean } | undefined {
  const error = asString(member(updates, "error"));
  if (error !== undefined) return { text: `Couldn't check for browser updates: ${error}`, isError: true };
  const items: [string, string][] = [["CloakBrowser wrapper", "cloak_wrapper"], ["Clearcote SDK", "clearcote_sdk"], ...engineCases.map((e): [string, string] => [engineName(e), e])];
  const done: string[] = [], failed: string[] = [];
  for (const [name, key] of items) {
    const u = member(updates, key);
    if (u === undefined) continue;
    if (asString(member(u, "status")) === "updated") done.push(`${name} updated to ${textOf(member(u, "version"))}.`);
    if (asString(member(u, "status")) === "failed") failed.push(`${name}: ${textOf(member(u, "message"))}`);
  }
  // Builds an update replaced are deleted unless a profile was still running from them (those go at the next start).
  const removed = asArray(member(member(updates, "old_builds"), "removed"))?.length ?? 0;
  if (removed > 0) {
    const freed = asNumber(member(member(updates, "old_builds"), "freed")) ?? 0;
    done.push(`Deleted ${removed === 1 ? "an old browser version" : `${removed} old browser versions`}${freed > 0 ? ` (${bytesText(freed)} freed)` : ""}.`);
  }
  if (done.length === 0 && failed.length === 0) return undefined;
  return { text: [...done, ...failed].join("\n"), isError: failed.length > 0 };
}

// MARK: Tables and schedules

/** Splits pasted spreadsheet or CSV text into rows of cells. */
export function parseTable(text: string): string[][] {
  const sep = text.includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  // As Swift reads text: "\r\n" is one character.
  const chars = text.match(/\r\n|[\s\S]/gu) ?? [];
  const endRow = () => {
    row.push(cell);
    cell = "";
    if (row.some((c) => c.trim() !== "")) rows.push(row);
    row = [];
  };
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (quoted) {
      if (c === '"' && i + 1 < chars.length && chars[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r" || c === "\r\n") endRow();
    else cell += c;
  }
  endRow();
  return rows;
}

export const weekdayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** A day and time the way this computer shows them: `Tue, Dec 1, 9:00 AM`. */
export function whenText(iso: string | null | undefined): string | undefined {
  const d = parseDate(iso);
  return d?.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function ruleText(rule: Rule): string {
  switch (rule.kind) {
    case "once":
      return `Once, ${whenText(rule.at) ?? rule.at}`;
    case "every":
      return `Every ${rule.minutes >= 120 && rule.minutes % 60 === 0 ? `${rule.minutes / 60} hours` : plural(rule.minutes, "minute")}`;
    case "daily":
      return `${rule.days.length === 0 || rule.days.length === 7 ? "Every day" : rule.days.map((d) => weekdayNames[((d % 7) + 7) % 7]).join(", ")} at ${rule.time}`;
  }
}

/** Human-readable network transfer size: `0 B`, `420 KB`, `12.4 MB`, `1.23 GB`. */
export function formatBytes(bytes: number): string {
  const n = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(n < 100 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
