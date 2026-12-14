// Persona packs: who a warmed-up profile is beyond where it lives (see core/src/personas.rs). The parts here are
// pure: what Claude is asked, the shape its answer must have, and turning that answer (or the person's edits) into a
// pack Masq keeps. The call itself is in app/personaAI.ts.
import type { Persona, PersonaInterest } from "./models";

export const MAX_INTERESTS = 8;
export const MAX_WORDS = 40;
export const MAX_SITES = 15;

/** A pack with nothing in it yet, for making one by hand. */
export function emptyPersona(): Persona {
  return { id: "", name: "", brief: "", about: "", lang: "en", focus: 0.55, interests: [emptyInterest()] };
}

export function emptyInterest(): PersonaInterest {
  return { name: "", weight: 2, searches: [], videos: [], sites: [] };
}

/** What Claude is told: who it makes, what each list is for, and the rules warm-up keeps whatever is in a pack. */
export const PERSONA_SYSTEM = `You write persona packs for Masq's profile warm-up. A warm-up browses in a browser profile for a few weeks, at a person's pace, so the profile has an ordinary browsing history. A persona pack says what that person is into: Masq spends part of each session on these interests and the rest on ordinary local browsing (news, weather, shopping) it plans itself.

From the description you are given, write a pack with 3 to 6 interests (at most ${MAX_INTERESTS}). For each interest:
- name: a short name ("Bass fishing").
- weight: 1 to 3, how much of their time it takes (3 = what they're most into).
- searches: 15 to 25 things this person would type into a search engine about it, as people really type them: short, lowercase, varied (questions, product names, places, "near me", comparisons, news, how-tos). Mix the evergreen with what changes. No two alike.
- videos: 8 to 15 things they would search for on YouTube about it.
- sites: 5 to 10 real, well-known sites about it that they would read regularly, as host names only ("bassmaster.com"). Only sites you are sure exist and that open without signing in: specialist sites, magazines, clubs, forums, shops of that hobby. Not search engines, not social networks (Masq handles those separately), not Wikipedia.

Write the searches and videos in the language the person would search in (from the description; if it doesn't say, English), and set lang to its code ("en", "de", "es"…). Fit the place: a Texan searches Texan lakes and shops, a Berliner German ones.

Hard rules: nothing adult or sexual, no gambling or betting, no drugs, weapons, piracy, hacking, scams or anything illegal, and no real private person's name or details. If the description asks for any of that, leave that part out and write the rest. The warm-up never signs in, posts, buys or clicks ads, so don't write anything that needs that ("my account", "checkout").

Also give the pack a short name (3 to 5 words, "Texan bass angler and F1 fan") and one sentence, about, describing who it is.`;

const words = { type: "array", items: { type: "string" } } as const;

/** The shape Claude's answer must have (structured outputs). */
export const PERSONA_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name", "about", "lang", "interests"],
  properties: {
    name: { type: "string" },
    about: { type: "string" },
    lang: { type: "string" },
    interests: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "weight", "searches", "videos", "sites"],
        properties: { name: { type: "string" }, weight: { type: "integer", enum: [1, 2, 3] }, searches: words, videos: words, sites: words },
      },
    },
  },
} as const;

/** The person's description as Claude reads it, with today's date: without it, searches about seasons, events and
 *  new products come out dated to the year the model last read about (a pack made in 2026 searched "ipl 2025"). */
export function personaRequest(brief: string, today = new Date()): string {
  const date = today.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  const year = today.getFullYear();
  return `Today is ${date}. Searches that name a year, a season or an event should fit now (${year}, or ${year + 1} for what's coming), never an earlier year.\n\nMake a persona pack for this person:\n\n${brief.trim()}`;
}

function oneLine(s: unknown): string {
  return typeof s === "string" ? s.split(/\s+/).filter(Boolean).join(" ") : "";
}

/** The first `n` characters, counted as the core counts them (an emoji is one, and is never cut in half: half of
 *  one is text the core can't read). */
function cut(s: string, n: number): string {
  const chars = [...s];
  return chars.length <= n ? s : chars.slice(0, n).join("");
}

/** Words tidied: one line each, none empty or twice (case aside), at most `most`. */
export function tidyWords(list: unknown, most = MAX_WORDS): string[] {
  const out: string[] = [];
  for (const w of Array.isArray(list) ? list : []) {
    const t = oneLine(w);
    if (t === "" || [...t].length > 120 || out.some((x) => x.toLowerCase() === t.toLowerCase())) continue;
    out.push(t);
    if (out.length >= most) break;
  }
  return out;
}

/** "https://www.Example.com/a" → "example.com"; "" for what isn't a site. As the core's `host_of`. */
export function siteHost(text: string): string {
  let t = text.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(t);
  if (scheme) {
    if (!/^https?$/i.test(scheme[1])) return "";
    t = t.slice(scheme[0].length);
  }
  let host = (t.split(/[/?#]/)[0] ?? "").split("@").pop()!.toLowerCase();
  if (host.startsWith("www.")) host = host.slice(4);
  const [name, port] = host.split(":");
  const ok = name.includes(".") && !name.startsWith(".") && !name.endsWith(".") && /^[a-z0-9.-]+$/.test(name) && (port === undefined || /^\d+$/.test(port));
  return ok ? host : "";
}

export function tidySites(list: unknown): string[] {
  const out: string[] = [];
  for (const s of Array.isArray(list) ? list : []) {
    const h = typeof s === "string" ? siteHost(s) : "";
    if (h !== "" && !out.includes(h) && out.length < MAX_SITES) out.push(h);
  }
  return out;
}

/** Claude's answer as a pack not saved yet: tidied, and with the description it was made from. Throws when the
 *  answer has nothing a warm-up could use. */
export function personaFromClaude(answer: unknown, brief: string, focus: number): Persona {
  const a = (answer ?? {}) as Record<string, unknown>;
  const interests: PersonaInterest[] = (Array.isArray(a.interests) ? a.interests : [])
    .map((x: Record<string, unknown>) => ({
      name: cut(oneLine(x?.name), 60),
      weight: Math.min(3, Math.max(1, Math.round(Number(x?.weight) || 2))),
      searches: tidyWords(x?.searches),
      videos: tidyWords(x?.videos),
      sites: tidySites(x?.sites),
    }))
    .filter((it) => it.name !== "" && (it.searches.length > 0 || it.videos.length > 0 || it.sites.length > 0))
    .slice(0, MAX_INTERESTS);
  if (interests.length === 0) throw new Error("Claude's answer had no interests in it. Try again, or describe the person in more detail.");
  return {
    id: "",
    name: cut(oneLine(a.name), 80) || "New persona",
    brief: brief.trim(),
    about: cut(oneLine(a.about), 400),
    lang: cut(oneLine(a.lang).toLowerCase(), 12) || "en",
    focus,
    interests,
  };
}

/** What is wrong with a pack before it can be saved, in words; undefined when nothing is. As the core checks. */
export function personaProblem(p: Persona): string | undefined {
  if (p.name.trim() === "") return "Give the persona a name.";
  const used = p.interests.filter((it) => it.searches.length > 0 || it.videos.length > 0 || it.sites.length > 0);
  if (used.length === 0) return "Add at least one interest with something to search for, watch or visit.";
  if (used.some((it) => it.name.trim() === "")) return "Each interest needs a name.";
  if (used.length > MAX_INTERESTS) return `A persona has at most ${MAX_INTERESTS} interests.`;
  return undefined;
}

/** "12 searches, 8 videos and 6 sites". */
export function personaCounts(p: Persona): string {
  const n = (k: "searches" | "videos" | "sites") => p.interests.reduce((sum, it) => sum + it[k].length, 0);
  const part = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  return `${part(n("searches"), "search", "searches")}, ${part(n("videos"), "video", "videos")} and ${part(n("sites"), "site", "sites")}`;
}

/** The template a warm-up's copy of a pack was taken from: the one with its id (renamed since or not), else one with
 *  its name; undefined when it was deleted, or there is no pack. */
export function packTemplate(personas: Persona[], pack: Persona | null | undefined): Persona | undefined {
  if (!pack) return undefined;
  return personas.find((p) => pack.id !== "" && p.id === pack.id) ?? personas.find((p) => p.name === pack.name);
}

/** Room for the persona maker's answer, its thinking included: the more careful the effort (Settings → AI), the
 *  longer it may think before it writes the pack. */
export function personaMaxTokens(effort: string): number {
  return effort === "xhigh" || effort === "max" ? 64000 : effort === "high" ? 32000 : 16000;
}

/** The picker's chosen pack is gone (deleted, here or elsewhere), so the choice goes back to none. `loaded`: the
 *  list was read now, so an empty one really is empty. */
export function choiceGone(value: string | null, personas: Persona[], loaded: boolean): boolean {
  if (value === null || (!loaded && personas.length === 0)) return false;
  return !personas.some((p) => p.id === value);
}

/** A pack Masq ships (personaLibrary.json): made once with Claude for an ordinary person in a country, so a persona
 *  needs no API key. Choosing one fills a new pack the person can change before saving. */
export interface ReadyPersona extends Persona {
  country: string;
  /** Who it is, in a few words ("Leeds bus driver, allotment grower"). */
  label: string;
}

/** The ready-made packs by country, countries and packs in alphabetical order. */
export function readyByCountry(list: ReadyPersona[]): { country: string; packs: ReadyPersona[] }[] {
  const by = new Map<string, ReadyPersona[]>();
  for (const p of list) by.set(p.country, [...(by.get(p.country) ?? []), p]);
  return [...by.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([country, packs]) => ({ country, packs: [...packs].sort((a, b) => a.label.localeCompare(b.label)) }));
}

/** A new, unsaved pack from a ready-made one: its own copy of every list, at the focus chosen in the sheet. */
export function fromReady(r: ReadyPersona, focus: number): Persona {
  return {
    id: "",
    name: r.name,
    brief: r.brief,
    about: r.about,
    lang: r.lang,
    focus,
    interests: r.interests.map((it) => ({ ...it, searches: [...it.searches], videos: [...it.videos], sites: [...it.sites] })),
  };
}
