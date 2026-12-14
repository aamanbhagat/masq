// Turns the batch's answers into the library Masq ships: each pack tidied the way the app tidies Claude's answer,
// sites that don't resolve taken out (as Save does), packs with a problem or a word the warm-up rules forbid left
// out. Writes desktop/src/kit/personaLibrary.json, one pack per line. Searches and sites go through the warm-up's
// own filter (runner/region.py), the one every pack meets while it runs: a line it blocks is taken out here.
import { execFileSync } from "node:child_process";
import { promises as dns } from "node:dns";
import fs from "node:fs";
import path from "node:path";
import { personaCounts, personaFromClaude, personaProblem } from "../../desktop/src/kit/persona";
import type { Persona } from "../../desktop/src/kit/models";

const here = process.env.LIBRARY_HERE!;
const out = path.join(here, "../../desktop/src/kit/personaLibrary.json");
const people: { label: string; brief: string; country: string; lang: string }[] = JSON.parse(fs.readFileSync(path.join(here, "work/briefs.json"), "utf8"));
const rows: { custom_id: string; type: string; stop?: string; text?: string }[] = fs.readFileSync(path.join(here, "work/results.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
/** The searches, videos and sites the warm-up's own filter would refuse (runner/region.py blocked / blocked_url). */
function blockedByWarmup(lines: { text: string; site: boolean }[]): Set<string> {
  const code = "import json, sys; import region; xs = json.load(sys.stdin); print(json.dumps([x['text'] for x in xs if (region.blocked_url(x['text']) if x['site'] else region.blocked(x['text']))]))";
  const out = execFileSync("/usr/bin/python3", ["-c", code], { cwd: path.join(here, "../../runner"), input: JSON.stringify(lines) });
  return new Set(JSON.parse(out.toString()));
}

async function resolves(host: string): Promise<boolean> {
  for (const name of [host, `www.${host}`]) {
    try {
      await dns.lookup(name);
      return true;
    } catch { /* tried next */ }
  }
  return false;
}

// Every site of every pack looked up once, 50 at a time; the answers are kept in work/dns.json for the next build.
const cacheFile = path.join(here, "work/dns.json");
const dnsCache: Record<string, boolean> = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, "utf8")) : {};
const answers = rows.filter((r) => r.type === "succeeded" && r.text).flatMap((r) => { try { return JSON.parse(r.text!).interests as { sites: string[] }[]; } catch { return []; } });
const hosts = [...new Set(answers.flatMap((it) => it.sites.map((s) => String(s).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, ""))))].filter((h) => !(h in dnsCache));
for (let i = 0; i < hosts.length; i += 50) {
  const part = hosts.slice(i, i + 50);
  const ok = await Promise.all(part.map(resolves));
  part.forEach((h, j) => (dnsCache[h] = ok[j]));
}
fs.writeFileSync(cacheFile, JSON.stringify(dnsCache));
const known = async (h: string) => dnsCache[h] ?? (dnsCache[h] = await resolves(h));

const packs: (Persona & { country: string; label: string })[] = [];
const dropped: string[] = [];
const filtered: string[] = [];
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
    const ok = await Promise.all(it.sites.map(known));
    allSites += it.sites.length;
    deadSites += ok.filter((x) => !x).length;
    it.sites = it.sites.filter((_, i) => ok[i]);
  }
  const blocked = blockedByWarmup(p.interests.flatMap((it) => [...it.searches, ...it.videos].map((text) => ({ text, site: false })).concat(it.sites.map((text) => ({ text, site: true })))));
  for (const it of p.interests) {
    for (const k of ["searches", "videos", "sites"] as const) {
      const gone = it[k].filter((x) => blocked.has(x));
      if (gone.length > 0) filtered.push(`${who.label}: ${gone.join(" | ")}`);
      it[k] = it[k].filter((x) => !blocked.has(x));
    }
  }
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
for (const f of filtered) console.log(`warm-up filter took out: ${f}`);
for (const p of packs.slice(0, 3)) console.log(`e.g. ${p.country}: ${p.name} | ${personaCounts(p)}`);
