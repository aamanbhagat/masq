// The Accounts page's plain logic: what each status and health is called, the filters, the Sign up sheet's checks,
// and reading a run that waits on the person to answer the AI's idea (docs/dev/signup-engine.md §4.3). No screens
// and no requests in here.
import type { AccountHealth, AccountItem, AccountStatus, SignupDetails, SignupOptions } from "./models.ts";

export type Tone = "good" | "warn" | "bad" | "info" | "plain";

export function accountStatusLabel(s: AccountStatus): string {
  switch (s) {
    case "working": return "Signing up";
    case "created": return "Created";
    case "verified": return "Verified";
    case "needs_you": return "Needs you";
    case "failed": return "Failed";
    case "existing": return "Was there already";
    case "already": return "Made before";
  }
  return s;
}

export function accountStatusTone(s: AccountStatus): Tone {
  switch (s) {
    case "verified": return "good";
    case "created": case "existing": case "already": return "info";
    case "working": return "plain";
    case "needs_you": return "warn";
    case "failed": return "bad";
  }
  return "plain";
}

export function accountHealthLabel(h: AccountHealth): string {
  switch (h) {
    case "logged_in": return "Logged in";
    case "logged_out": return "Logged out";
    case "needs_verification": return "Wants verifying";
    case "locked": return "Locked";
    default: return "Not checked";
  }
}

export function accountHealthTone(h: AccountHealth): Tone {
  switch (h) {
    case "logged_in": return "good";
    case "logged_out": return "info";
    case "needs_verification": return "warn";
    case "locked": return "bad";
    default: return "plain";
  }
}

/** What the screen kinds the engine names are called, for "Stopped on …". */
export function screenLabel(kind: string): string {
  const known: Record<string, string> = {
    email: "the email screen", password: "the password screen", details: "the details screen", code: "the code screen", link: "waiting for the mail's link",
    terms: "the terms screen", onboarding: "the welcome screens", phone: "a phone number check", card: "a card or payment screen", id: "an ID or selfie check",
    captcha: "a bot check", unknown: "a screen it didn't know", username: "the username screen", birthday: "the birthday screen", magic: "a sign-in link",
  };
  return known[kind] ?? (kind === "" ? "" : `the “${kind.replace(/_/g, " ")}” screen`);
}

export type StatusFilter = "all" | "done" | "needs_you" | "failed" | "working";

export const statusFilters: { value: StatusFilter; label: string }[] = [
  { value: "all", label: "Any status" },
  { value: "done", label: "Created or verified" },
  { value: "needs_you", label: "Needs you" },
  { value: "working", label: "Signing up" },
  { value: "failed", label: "Failed" },
];

export interface AccountFilter {
  /** A profile id, or "" for every profile. */
  profile: string;
  status: StatusFilter;
  search: string;
}

function statusMatches(s: AccountStatus, f: StatusFilter): boolean {
  switch (f) {
    case "all": return true;
    case "done": return s === "created" || s === "verified" || s === "existing" || s === "already";
    default: return s === f;
  }
}

/** The accounts the filters let through, newest first; "Needs you" first of all. */
export function filterAccounts(list: AccountItem[], f: AccountFilter): AccountItem[] {
  const q = f.search.trim().toLowerCase();
  const kept = list.filter((a) => {
    if (f.profile !== "" && a.profile_id !== f.profile) return false;
    if (!statusMatches(a.status, f.status)) return false;
    if (q === "") return true;
    return [a.site, a.email, a.username, a.profile_name, a.country, a.note].some((x) => (x ?? "").toLowerCase().includes(q));
  });
  const rank = (a: AccountItem) => (a.status === "needs_you" ? 0 : 1);
  return kept.sort((a, b) => rank(a) - rank(b) || (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
}

/** How many accounts are in each status, for the line above the table. */
export function accountCounts(list: AccountItem[]): { done: number; verified: number; needs: number; failed: number; working: number } {
  return {
    done: list.filter((a) => statusMatches(a.status, "done")).length,
    verified: list.filter((a) => a.status === "verified").length,
    needs: list.filter((a) => a.status === "needs_you").length,
    failed: list.filter((a) => a.status === "failed").length,
    working: list.filter((a) => a.status === "working").length,
  };
}

/** The site a typed address names, as https://… (a bare "example.com" gets https://), or undefined when it can't be one. */
export function siteUrl(typed: string): string | undefined {
  const t = typed.trim();
  if (t === "" || /\s/.test(t)) return undefined;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
  if (!u.hostname.includes(".") && u.hostname !== "localhost") return undefined;
  return u.toString();
}

/** The site part of an address, as the Accounts page and saved logins name it ("shop.example.com" → "shop.example.com"; no www.). */
export function siteHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Whether a site is on the block list (one site per line; a listed site blocks its subdomains too). */
export function siteBlocked(host: string, blockList: string[]): boolean {
  const h = host.toLowerCase().replace(/^www\./, "");
  return blockList.some((raw) => {
    const b = raw.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/^www\./, "");
    return b !== "" && (h === b || h.endsWith(`.${b}`));
  });
}

/** The Sign up sheet's choices as it opens: the catalog's own defaults for the step. */
export function defaultSignupOptions(): SignupOptions {
  return { mail: "profile", exists: "resume", google: true, browse: true, tutorials: true, wait: "", ai: "" };
}

/** What is missing from a profile's sign-up details for a sign-up with this mail choice, in plain words: what stops
 *  the sign-up first. An IMAP mailbox is read when the step or the profile asks for one (runner/signup.py). */
export function detailsMissing(d: SignupDetails | null | undefined, mail: SignupOptions["mail"]): string | undefined {
  if ((mail === "imap" || d?.mail === "imap") && (!d || d.imap_host.trim() === "" || d.imap_user.trim() === "")) return "has no IMAP mailbox set up in its Sign-up details.";
  if (!d || (d.first_name.trim() === "" && d.last_name.trim() === "")) return "has no name in its Sign-up details yet. Masq may read it from the Google account; if it can't, the sign-up stops at the details screen.";
  if (d.birthday === "") return "has no birthday in its Sign-up details. A site that asks for one stops the sign-up for you.";
  return undefined;
}

/** A run waiting on the person to answer the AI (paused with reason "rescue"): what it is stuck on, why, and the idea. */
export interface Rescue {
  screen: string;
  why: string;
  suggestion: string;
  action: string;
}

/** The rescue a paused run's message holds, or undefined when it isn't one. The runner sends JSON; the core keeps it
 *  in the item's note as "<words>: <JSON>", so the JSON is looked for after any words in front. */
export function parseRescue(src: unknown): Rescue | undefined {
  // The core keeps the question on the run item as `rescue` (an object, or JSON text); a live "paused" event
  // carries it as the message, sometimes after a label ("Paused: {…}").
  let v: unknown = src;
  if (typeof src === "string") {
    const at = src.indexOf("{");
    if (at < 0) return undefined;
    try {
      v = JSON.parse(src.slice(at));
    } catch {
      return undefined;
    }
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const str = (x: unknown) => (typeof x === "string" ? x : "");
  if (typeof o.suggestion !== "string" && typeof o.why !== "string") return undefined;
  return { screen: str(o.screen), why: str(o.why), suggestion: str(o.suggestion), action: str(o.action) };
}

/** A day as "YYYY-MM-DD" where this computer is (`toISOString` gives the day in London). */
export function localDay(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** The file name Export CSV offers. */
export function exportFileName(now: Date = new Date()): string {
  return `Masq accounts ${localDay(now)}.csv`;
}

/** Whole years from a "YYYY-MM-DD" birthday to today, or undefined when it isn't one. */
export function ageOn(birthday: string, today: Date = new Date()): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthday);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < mo || (today.getMonth() + 1 === mo && today.getDate() < d)) age -= 1;
  return age;
}
