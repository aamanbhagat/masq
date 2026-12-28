// The quick filters above the profiles list. Pure: the model gathers each profile's facts, this judges them.

export type ProfileFilter = "proxyFailing" | "notWarmed" | "gmailHeld" | "runFailed" | "unused";

export const UNUSED_DAYS = 30;

export const profileFilters: { id: ProfileFilter; label: string; help: string }[] = [
  { id: "proxyFailing", label: "Proxy failing", help: "Its pool proxy didn't answer the last check" },
  { id: "notWarmed", label: "Not warmed", help: "No “Warmed” tag yet" },
  { id: "gmailHeld", label: "Gmail held", help: "Google wants a check, or shows the account disabled" },
  { id: "runFailed", label: "Last run failed", help: "Its latest flow run or warm-up session failed" },
  { id: "unused", label: `Unused ${UNUSED_DAYS} days`, help: `Not launched or run for ${UNUSED_DAYS} days` },
];

export interface FilterFacts {
  proxyFailing: boolean;
  warmed: boolean;
  gmailHeld: boolean;
  runFailed: boolean;
  /** When it was last launched or run; a profile never used counts from when it was made. */
  lastUsed: string;
}

export function matchesFilter(filter: ProfileFilter, f: FilterFacts, now: number = Date.now()): boolean {
  switch (filter) {
    case "proxyFailing": return f.proxyFailing;
    case "notWarmed": return !f.warmed;
    case "gmailHeld": return f.gmailHeld;
    case "runFailed": return f.runFailed;
    case "unused": return now - Date.parse(f.lastUsed) > UNUSED_DAYS * 86_400_000;
  }
}
