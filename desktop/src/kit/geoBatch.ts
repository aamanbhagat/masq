// Many sticky sessions from one location choice: make them, judge what each test found, and hand them out.
import type { ProxyCheck } from "./models";

/** The most sessions one go makes. */
export const MAX_SESSIONS = 200;

/** `n` addresses that differ only in their session ID. */
export function sessionUrls(build: (sessionId: string) => string, newId: () => string, n: number): string[] {
  const out = new Set<string>();
  const count = Math.max(0, Math.min(MAX_SESSIONS, Math.trunc(n) || 0));
  // The tries are bounded: an address that ignores the session ID would never give a second one.
  for (let tries = 0; out.size < count && tries < count * 3; tries++) {
    const url = build(newId());
    if (url !== "") out.add(url);
  }
  return [...out];
}

export interface Session {
  address: string;
  check?: ProxyCheck;
  /** Why it is left out; unset on one that can be used. */
  dropped?: string;
}

/** Why a tested session can't be used, or undefined. `taken` holds the exit IPs already spoken for. */
export function dropReason(check: ProxyCheck, country: string, taken: ReadonlySet<string>): string | undefined {
  if (!check.ok) return check.error ?? "No answer";
  if (!check.ip) return "No exit IP";
  if (country && check.country?.toLowerCase() !== country.toLowerCase()) return `Exits in ${check.country?.toUpperCase() ?? "an unknown country"}`;
  if (taken.has(check.ip)) return `Same IP as another (${check.ip})`;
  return undefined;
}

/**
 * Tests `got` from `from` on, a few at a time, writing each result into its place. `check` answers, never throws;
 * `taken` gains the exit IP of each one kept. Stops as soon as `live` says no.
 */
export async function testSessions(
  got: Session[],
  from: number,
  o: {
    check: (address: string) => Promise<ProxyCheck>;
    judge: (check: ProxyCheck) => string | undefined;
    taken: Set<string>;
    live: () => boolean;
    tested: () => void;
    atOnce?: number;
  },
): Promise<void> {
  let next = from;
  const worker = async () => {
    while (o.live() && next < got.length) {
      const i = next++;
      const address = got[i].address;
      const check = await o.check(address);
      if (!o.live()) return;
      const dropped = o.judge(check);
      if (!dropped && check.ip) o.taken.add(check.ip);
      got[i] = { address, check, dropped };
      o.tested();
    }
  };
  await Promise.all(Array.from({ length: o.atOnce ?? 4 }, worker));
}

/**
 * One working session each, in order; the rest stay spare. A profile with none left keeps what it has, so a session
 * that exits from the same IP as such a profile (or any other that isn't changing) is left out altogether.
 * `usedBy` names the profiles that browse from each exit IP today.
 */
export function handOut(
  sessions: Session[],
  profileIds: string[],
  usedBy: ReadonlyMap<string, readonly string[]> = new Map(),
): { address: string; check: ProxyCheck; profile_id?: string }[] {
  let working = sessions.filter((s) => s.check !== undefined && s.dropped === undefined);
  // Leaving one out can leave another profile on its old proxy, so this repeats until nothing more goes.
  for (;;) {
    const changing = new Set(profileIds.slice(0, working.length));
    const free = working.filter((s) => (usedBy.get(s.check!.ip ?? "") ?? []).every((id) => changing.has(id)));
    if (free.length === working.length) break;
    working = free;
  }
  return working.map((s, i) => ({ address: s.address, check: s.check!, profile_id: profileIds[i] }));
}
