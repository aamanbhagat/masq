// A profile's Google sign-in: whether its cookies hold one (known at once, for every profile) and what the last live
// check found when a hidden browser opened Gmail in it (core/src/google.rs, runner/googlecheck.py).
import { timeAgo } from "./format.ts";

export type GoogleState = "working" | "verify" | "disabled" | "signed_out" | "none";

export interface GoogleLive {
  state: GoogleState;
  title: string;
  detail: string;
  email: string;
  checked_at: string;
}

export interface GoogleInfo {
  id: string;
  /** The profile's cookie file holds a Google sign-in that hasn't run out. */
  signed_in: boolean;
  /** When that sign-in was made. */
  since: string | null;
  live: GoogleLive | null;
}

export type GoogleTone = "good" | "warn" | "bad" | "plain" | "off";

export interface GoogleView {
  label: string;
  tone: GoogleTone;
  /** The whole answer, for the pointer's tip and the notice after a check. */
  help: string;
  email: string;
}

const labels: Record<GoogleState, string> = {
  working: "Working",
  verify: "Verify",
  disabled: "Disabled",
  signed_out: "Signed out",
  none: "No sign-in",
};

const tones: Record<GoogleState, GoogleTone> = { working: "good", verify: "warn", disabled: "bad", signed_out: "bad", none: "off" };

/** What a profile's row shows. A sign-in made after the last check makes that check out of date: the row then says
 *  "Signed in", not checked. With no sign-in left in the cookies, a disabled account still shows as disabled. */
export function googleView(info: GoogleInfo | undefined, now: Date = new Date()): GoogleView {
  if (!info) return { label: "–", tone: "off", help: "Not known yet.", email: "" };
  const live = info.live;
  const stale = !live || live.state === "none" || (info.since !== null && Date.parse(info.since) > Date.parse(live.checked_at));
  if (!info.signed_in) {
    if (live?.state === "disabled") return described(live, now);
    return { label: labels.none, tone: "off", help: "Nobody has signed in to Google in this profile.", email: "" };
  }
  if (stale) {
    const when = timeAgo(info.since, now);
    return {
      label: "Signed in",
      tone: "plain",
      help: `A Google sign-in is in this profile${when ? ` (made ${when})` : ""}. Not checked yet: check it to see whether the account works.`,
      email: "",
    };
  }
  return described(live, now);
}

function described(live: GoogleLive, now: Date): GoogleView {
  const who = live.email ? ` as ${live.email}` : "";
  const detail = live.detail ? ` ${live.detail.replace(/\.?$/, ".")}` : "";
  const when = timeAgo(live.checked_at, now);
  return {
    label: labels[live.state] ?? live.title,
    tone: tones[live.state] ?? "plain",
    help: `${live.title || labels[live.state]}${who}.${detail}${when ? ` Checked ${when}.` : ""}`,
    email: live.email,
  };
}

/** The notice after checking several profiles: how many came out each way. `open`: profiles left out because their
 *  browser is open (a check needs it closed). */
export function googleSummary(states: GoogleState[], failed: number, open = 0): string {
  const order: GoogleState[] = ["working", "verify", "disabled", "signed_out", "none"];
  const words: Record<GoogleState, string> = {
    working: "working",
    verify: "want verification",
    disabled: "disabled",
    signed_out: "signed out",
    none: "not signed in",
  };
  const parts = order.map((s) => [s, states.filter((x) => x === s).length] as const).filter(([, n]) => n > 0).map(([s, n]) => `${n} ${s === "verify" && n === 1 ? "wants verification" : words[s]}`);
  if (failed > 0) parts.push(`${failed} couldn't be checked`);
  if (open > 0) parts.push(`${open} ${open === 1 ? "is" : "are"} open (close ${open === 1 ? "it" : "them"} to check)`);
  return parts.length === 0 ? "Nothing to check." : `Google: ${parts.join(", ")}.`;
}

/** The sign-ins a `google_status` read answered (`got`), put into what is shown (`shown`): all of them (`full`), or
 *  only those asked for. A read is numbered `asked` when it is sent; `stamps` says when each profile's entry was last
 *  set by something newer than a read (a live check's answer), and a read sent before that doesn't overwrite it. */
export function mergeGoogle(shown: Record<string, GoogleInfo>, got: GoogleInfo[], full: boolean, asked: number, stamps: Record<string, number>): Record<string, GoogleInfo> {
  const next: Record<string, GoogleInfo> = full ? {} : { ...shown };
  const listed = new Set(got.map((g) => g.id));
  for (const g of got) next[g.id] = (stamps[g.id] ?? 0) > asked && shown[g.id] !== undefined ? shown[g.id] : g;
  // A full read drops profiles it didn't list (deleted), but not one set after it was sent (made meanwhile).
  if (full) for (const [id, g] of Object.entries(shown)) if (!listed.has(id) && (stamps[id] ?? 0) > asked) next[id] = g;
  return next;
}
