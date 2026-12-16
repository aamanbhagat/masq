// Clean Up: what the core found unused (core/src/cleanup.rs), grouped for the page, and the words around deleting it.
import { bytesText } from "./cloud.ts";
import { plural } from "./format.ts";

export type CleanupKind = "browser" | "cache" | "profile" | "flow" | "schedule" | "proxy" | "extension" | "group" | "leftover";

export interface CleanupItem {
  kind: CleanupKind;
  id: string;
  name: string;
  /** Why it counts as unused. */
  why: string;
  bytes?: number;
}

export interface CleanupScan {
  items: CleanupItem[];
  /** The downloaded browsers couldn't be looked at; the rest was. */
  browsers_error?: string;
}

export interface Cleaned {
  deleted: number;
  /** Bytes deleted for good. */
  freed: number;
  /** Bytes moved to the Trash. */
  trashed: number;
  failed: string[];
}

export interface CleanupSection {
  kind: CleanupKind;
  title: string;
  note: string;
  /** One of it, and several, as a count says them. */
  one: string;
  many: string;
}

/** In the order the page shows them: the most room first. */
export const cleanupSections: CleanupSection[] = [
  { kind: "browser", title: "Browsers", one: "browser", many: "browsers",
    note: "Downloaded browsers no profile uses. Masq downloads one again when a profile needs it." },
  { kind: "cache", title: "Browser caches", one: "cache", many: "caches",
    note: "Copies of pages and pictures a profile's browser keeps to open sites faster. Sign-ins, cookies and history stay, and the browser fills its cache again as it goes." },
  { kind: "profile", title: "Profiles", one: "profile", many: "profiles",
    note: "Not opened or run in for the time chosen, and in no schedule, run plan or warm-up. They go to the Trash, and their saved accounts and logins go with them." },
  { kind: "flow", title: "Flows", one: "flow", many: "flows",
    note: "Not run or changed for the time chosen, and no schedule, run plan or other flow starts them. Their past runs stay in the history." },
  { kind: "schedule", title: "Schedules", one: "schedule", many: "schedules",
    note: "Schedules that won't run again." },
  { kind: "proxy", title: "Proxies", one: "proxy", many: "proxies",
    note: "In your proxy list but on no profile, and no phone or flow step uses them. While a flow's Change proxy step picks a spare one at random, only those that failed their check are here." },
  { kind: "extension", title: "Extensions", one: "extension", many: "extensions",
    note: "In the library, but no profile loads them." },
  { kind: "group", title: "Groups", one: "group", many: "groups",
    note: "Groups with no profiles in them. Deleting a group deletes no profile." },
  { kind: "leftover", title: "Leftover files", one: "leftover", many: "leftovers",
    note: "Files no profile in Masq uses. Folders of deleted profiles go to the Trash." },
];

/** How long something must go unused, as the page offers it. */
export const unusedPeriods: { value: number; label: string }[] = [
  { value: 7, label: "a week" },
  { value: 30, label: "a month" },
  { value: 90, label: "3 months" },
  { value: 180, label: "6 months" },
  { value: 365, label: "a year" },
];

/** An item's key in the page's set of ticked ones: ids are only unique within a kind. */
export function itemKey(i: Pick<CleanupItem, "kind" | "id">): string {
  return `${i.kind}:${i.id}`;
}

/** The sections that have something in them, each with its items, in the page's order. */
export function cleanupGroups(items: CleanupItem[]): (CleanupSection & { items: CleanupItem[] })[] {
  return cleanupSections.map((s) => ({ ...s, items: items.filter((i) => i.kind === s.kind) })).filter((s) => s.items.length > 0);
}

export function totalBytes(items: CleanupItem[]): number {
  return items.reduce((n, i) => n + (i.bytes ?? 0), 0);
}

/** "12 things, 2.40 GB" for what was found or chosen; the size only when there is one to say. */
export function countText(items: CleanupItem[]): string {
  const bytes = totalBytes(items);
  return `${plural(items.length, "thing")}${bytes > 0 ? `, ${bytesText(bytes)}` : ""}`;
}

/** "2 browsers, 1 cache and 3 flows", in the page's order. */
export function kindsText(items: CleanupItem[]): string {
  const parts = cleanupSections
    .map((s) => ({ s, n: items.filter((i) => i.kind === s.kind).length }))
    .filter((x) => x.n > 0)
    .map(({ s, n }) => plural(n, s.one, s.many));
  return parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** The question before deleting: what goes, and where to. */
export function confirmText(items: CleanupItem[]): { title: string; message: string } {
  const toTrash = items.some((i) => i.kind === "profile" || (i.kind === "leftover" && i.id.startsWith("profile:")));
  const forGood = items.some((i) => !(i.kind === "profile" || (i.kind === "leftover" && i.id.startsWith("profile:"))));
  const where = toTrash && forGood
    ? "Profiles and deleted profiles' folders go to the Trash. The rest is deleted for good."
    : toTrash
      ? "They go to the Trash."
      : "This can't be undone.";
  return { title: `Delete ${plural(items.length, "thing")}?`, message: `${kindsText(items)}. ${where}` };
}

/** What deleting did, for the notice at the bottom of the window. */
export function cleanedText(c: Cleaned): { text: string; isError: boolean } {
  if (c.deleted === 0) return { text: c.failed.length > 0 ? "Nothing was deleted." : "Nothing to delete.", isError: c.failed.length > 0 };
  let text = `Deleted ${plural(c.deleted, "thing")}`;
  text += c.freed > 0 ? ` and freed ${bytesText(c.freed)}.` : ".";
  if (c.trashed > 0) text += ` ${bytesText(c.trashed)} went to the Trash: empty it to free that room too.`;
  if (c.failed.length > 0) text += ` ${plural(c.failed.length, "thing")} couldn't be deleted.`;
  return { text, isError: c.failed.length > 0 };
}
