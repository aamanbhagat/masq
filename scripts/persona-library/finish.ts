// Turns the batch's answers into the library Masq ships: each pack tidied the way the app tidies Claude's answer,
// sites that don't resolve taken out (as Save does), packs with a problem or a word the warm-up rules forbid left
// out. Writes desktop/src/kit/personaLibrary.json, one pack per line.
import { promises as dns } from "node:dns";
import fs from "node:fs";
import path from "node:path";
import { personaCounts, personaFromClaude, personaProblem } from "../../desktop/src/kit/persona";
import type { Persona } from "../../desktop/src/kit/models";

const here = process.env.LIBRARY_HERE!;
const out = path.join(here, "../../desktop/src/kit/personaLibrary.json");
const people: { label: string; brief: string; country: string; lang: string }[] = JSON.parse(fs.readFileSync(path.join(here, "work/briefs.json"), "utf8"));
const rows: { custom_id: string; type: string; stop?: string; text?: string }[] = fs.readFileSync(path.join(here, "work/results.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
// Whole words only, so "bet" doesn't catch "alphabet" or "better".
const FORBIDDEN = /\b(casino|casinos|betting|bets?|poker|slots?|lottery|porn\w*|sex\w*|nsfw|escort\w*|onlyfans|weed|cannabis|marijuana|cbd|vape|vaping|guns?|rifles?|firearms?|ammo|torrent\w*|crack(ed)?|hack(ing|er)?|warez)\b/i;

async function resolves(host: string): Promise<boolean> {
  for (const name of [host, `www.${host}`]) {
    try {
      await dns.lookup(name);
      return true;
    } catch { /* tried next */ }
  }
  return false;
}

const packs: (Persona & { country: string; label: string })[] = [];
const dropped: string[] = [];
let deadSites = 0, allSites = 0;
for (const r of rows.sort((a, b) => a.custom_id.localeCompare(b.custom_id))) {
  const who = people[Number(r.custom_id.slice(1))];
  if (r.type !== "succeeded" || r.stop !== "end_turn" || !r.text) { dropped.push(`${who.label}: ${r.type} ${r.stop ?? ""}`); continue; }
  let p: Persona;
  try {
    p = personaFromClaude(JSON.parse(r.text), who.brief, 0.55);
  } catch (e) {
    dropped.push(`${who.label}: ${(e as Error).message}`);
    continue;
  }
  for (const it of p.interests) {
    const ok = await Promise.all(it.sites.map(resolves));
    allSites += it.sites.length;
    deadSites += ok.filter((x) => !x).length;
    it.sites = it.sites.filter((_, i) => ok[i]);
  }
  const words = JSON.stringify(p.interests);
  const bad = FORBIDDEN.exec(words);
  if (bad) { dropped.push(`${who.label}: has "${bad[0]}"`); continue; }
  const problem = personaProblem(p);
  if (problem) { dropped.push(`${who.label}: ${problem}`); continue; }
  packs.push({ ...p, id: `ready-${r.custom_id}`, country: who.country, label: who.label });
}
packs.sort((a, b) => a.country.localeCompare(b.country) || a.name.localeCompare(b.name));
fs.writeFileSync(out, "[\n" + packs.map((p) => JSON.stringify(p)).join(",\n") + "\n]\n");
console.log(`${packs.length} packs from ${new Set(packs.map((p) => p.country)).size} countries → ${path.relative(process.cwd(), out)} (${(fs.statSync(out).size / 1024).toFixed(0)} KB)`);
console.log(`sites: ${deadSites} of ${allSites} didn't resolve and were taken out`);
console.log(`langs: ${JSON.stringify(Object.fromEntries([...new Set(packs.map((p) => p.lang))].map((l) => [l, packs.filter((p) => p.lang === l).length])))}`);
for (const d of dropped) console.log(`left out: ${d}`);
for (const p of packs.slice(0, 3)) console.log(`e.g. ${p.country}: ${p.name} | ${personaCounts(p)}`);
