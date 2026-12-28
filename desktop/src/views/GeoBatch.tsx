// The builder's full path: sticky sessions made and tested, the failures dropped, one for each chosen profile.
import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { useDismiss } from "./Sheets";
import { errorText, plural } from "../kit/format";
import { dropReason, handOut, sessionUrls, testSessions, MAX_SESSIONS, type Session } from "../kit/geoBatch";
import { buildGeoProxyUrl, makeSessionId, type GeoProxyConfig } from "../kit/proxyGeo";
import { engineName } from "../kit/models";
import { Button, Check, InlineNotice, Input, ProfilePicker, Row } from "../ui";

/** How long each provider holds a session, whatever was picked. */
function lifetimeNote(cfg: GeoProxyConfig): string {
  if (cfg.provider === "brightdata") return "Bright Data can drop a session that sits idle, so an IP may change between launches.";
  if (cfg.provider === "custom") return "How long a session keeps its IP is up to your provider.";
  const most = cfg.provider === "iproyal" ? 7 * 24 * 60 : 24 * 60;
  const hours = Math.min(cfg.sessionMinutes, most) / 60;
  const said = hours < 1 ? `${hours * 60} minutes` : hours >= 48 ? `${hours / 24} days` : `${hours} hour${hours === 1 ? "" : "s"}`;
  return `Each session keeps its IP for up to ${said}; after that the provider gives it a new one.`;
}

export function GeoBatch({ cfg, name, ready, ids }: { cfg: GeoProxyConfig; name: string; ready: boolean; ids?: string[] }) {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const [chosen, setChosen] = useState<string[]>(() => (ids ?? [...app.selection]).filter((id) => app.profiles.some((p) => p.id === id)));
  const [count, setCount] = useState<string | undefined>(undefined);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checkAfter, setCheckAfter] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const round = useRef(0);

  // Two spares by default: some sessions usually fail, and a working one left over can replace a dead proxy later.
  const n = Math.min(MAX_SESSIONS, Number(count ?? chosen.length + 2) || 0);
  const usedBy = new Map<string, string[]>();
  for (const x of app.proxyPool) if (x.check?.ip) usedBy.set(x.check.ip, [...(usedBy.get(x.check.ip) ?? []), ...x.used_by]);
  const targets = chosen.filter((id) => app.profiles.some((p) => p.id === id));
  const items = handOut(sessions, targets, usedBy);
  const working = items.length;
  const shared = sessions.filter((s) => s.check && !s.dropped).length - working;
  const failed = sessions.filter((s) => s.dropped);
  const short = Math.max(0, chosen.length - working);

  // Another location or account makes what was tested stale; closing the sheet stops the tests too.
  const template = buildGeoProxyUrl({ ...cfg, sessionId: "x" });
  useEffect(() => {
    setSessions([]);
    setTesting(false);
    return () => void (round.current += 1);
  }, [template]);

  /** Tests `howMany` new sessions, adding to what was tested (`keep`) or starting over. */
  const test = (howMany: number, keep = false) => {
    const mine = ++round.current;
    const urls = sessionUrls((sessionId) => buildGeoProxyUrl({ ...cfg, sessionId }), () => makeSessionId(8), howMany);
    const got: Session[] = keep ? [...sessions] : [];
    // IPs other profiles already browse from, and those of earlier sessions of this go, aren't handed out again.
    const taken = new Set<string>();
    for (const x of app.proxyPool) if (x.check?.ip && x.used_by.some((id) => !chosen.includes(id))) taken.add(x.check.ip);
    for (const s of got) if (!s.dropped && s.check?.ip) taken.add(s.check.ip);
    const from = got.length;
    got.push(...urls.map((address) => ({ address })));
    setSessions([...got]);
    setTesting(true);
    setError(undefined);
    void testSessions(got, from, {
      check: async (address) => {
        try {
          const r = await app.api.testProxy(address);
          return { at: new Date().toISOString(), ok: true, ip: r.ip, country: r.country, timezone: r.timezone, latency_ms: r.latency_ms };
        } catch (e) {
          return { at: new Date().toISOString(), ok: false, error: errorText(e) };
        }
      },
      judge: (check) => dropReason(check, cfg.country, taken),
      taken,
      live: () => round.current === mine,
      tested: () => setSessions([...got]),
    }).then(() => round.current === mine && setTesting(false));
  };

  const assign = () => {
    const assigned = items.flatMap((x) => (x.profile_id ? [x.profile_id] : []));
    const spares = items.length - assigned.length;
    setSaving(true);
    setError(undefined);
    void (async () => {
      try {
        await app.api.adoptProxies(name, items);
        await app.reload();
        const lines = [`${plural(assigned.length, "profile")} got a proxy of their own, with Match the exit IP on.`];
        if (spares > 0) lines.push(`${plural(spares, "spare")} kept in the pool.`);
        if (assigned.length < targets.length) lines.push(`${plural(targets.length - assigned.length, "profile")} left unchanged.`);
        if (assigned.some((id) => app.isActive(id))) lines.push("Open browsers use it from their next launch.");
        app.notify(lines.join(" "));
        dismiss();
        if (checkAfter && assigned.length > 0) app.checkProfiles(assigned);
      } catch (e) {
        setError(errorText(e));
        setSaving(false);
      }
    })();
  };

  const had = chosen.filter((id) => app.profiles.some((p) => p.id === id && p.proxy.trim() !== "")).length;
  const warming = chosen.filter((id) => app.warmingIds.has(id)).length;

  return (
    <>
      <ProfilePicker profiles={app.profiles} chosen={chosen} onChange={setChosen} engineShort={(p) => engineName(p.engine)} isRunning={(id) => app.isActive(id)} />
      {had > 0 && <InlineNotice tone="caution" text={`${plural(had, "chosen profile")} already ${had === 1 ? "has a proxy, which" : "have proxies, which"} will be replaced.`} />}
      {warming > 0 && <InlineNotice tone="caution" text={`${plural(warming, "chosen profile")} ${warming === 1 ? "is" : "are"} warming up. A new exit IP or country can pause a warm-up.`} />}
      <Row label="Sessions to test">
        <div className="px-geo-row">
          <Input value={count ?? String(n)} onChange={setCount} type="number" width={90} aria-label="Sessions to test" disabled={testing} />
          <Button kind="primary" disabled={!ready || testing || saving || chosen.length === 0 || n < 1} onClick={() => test(n)}>
            {testing ? "Testing…" : sessions.length > 0 ? "Start Over" : `Test ${n} Sessions`}
          </Button>
          {testing && (
            <Button
              onClick={() => {
                round.current += 1;
                setSessions((s) => s.filter((x) => x.check));
                setTesting(false);
              }}
            >
              Stop
            </Button>
          )}
        </div>
      </Row>
      <div className="sheets-callout">{lifetimeNote(cfg)}</div>
      {sessions.length > 0 && (
        <InlineNotice
          tone={testing ? "info" : working === 0 ? "error" : short > 0 ? "caution" : "success"}
          text={`${sessions.filter((s) => s.check).length} of ${sessions.length} tested: ${working} working, ${failed.length} dropped${shared > 0 ? `, ${shared} left out for sharing an exit IP with a profile that isn't changing` : ""}${!testing && short > 0 ? `. ${short} short for ${plural(chosen.length, "profile")}` : ""}.`}
        />
      )}
      {failed.length > 0 && (
        <div className="px-geo-failed selectable">
          {[...new Set(failed.map((s) => s.dropped))].slice(0, 5).map((why) => (
            <div key={why}>
              {failed.filter((s) => s.dropped === why).length} × {why}
            </div>
          ))}
        </div>
      )}
      {error !== undefined && <InlineNotice tone="error" text={error} />}
      {working > 0 && !testing && (
        <>
          <Check checked={checkAfter} onChange={setCheckAfter}>
            Run Check Profile afterwards
          </Check>
          <div className="px-geo-row">
            <Button kind="primary" disabled={saving || chosen.length === 0} onClick={assign}>
              {saving ? "Assigning…" : `Assign to ${plural(Math.min(working, chosen.length), "Profile")}`}
            </Button>
            {short > 0 && (
              <Button disabled={saving} onClick={() => test(short + 2, true)}>
                Test {short + 2} More
              </Button>
            )}
          </div>
        </>
      )}
    </>
  );
}
