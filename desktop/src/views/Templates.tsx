// Profile templates: save an engine, extensions, start pages, location and warm-up once, then make many profiles
// from it. The core keeps them (core/src/templates.rs); the location's sessions are made and tested here, as in the
// proxy location builder.
import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { useDismiss } from "./Sheets";
import { errorText, plural } from "../kit/format";
import { dropReason, sessionUrls, testSessions, type Session } from "../kit/geoBatch";
import {
  buildGeoProxyUrl, carriersFor, citiesFor, geoSummaryLabel, GEO_COUNTRIES, makeSessionId, providerPort, providerSpec, PROXY_PROVIDERS,
  SESSION_LIFETIMES, statesFor, type GeoProxyConfig, type ProxyProviderId, type ProxyScheme,
} from "../kit/proxyGeo";
import { engineCases, engineName, profileFields, type Engine, type ProfileTemplate, type ProxyCheck } from "../kit/models";
import { Button, Check, Dropdown, InlineNotice, Input, Panel, Row, Sheet, SheetLayout, Spacer, Switch, TextArea } from "../ui";

const NEW_LOCATION: GeoProxyConfig = {
  provider: "iproyal",
  scheme: "socks5",
  host: providerSpec("iproyal").defaultHost,
  port: providerPort("iproyal", "socks5"),
  username: "",
  password: "",
  zone: "residential",
  country: "us",
  state: "",
  city: "",
  carrier: "",
  sessionMode: "sticky",
  sessionId: "",
  sessionMinutes: 1440,
};

type View = { at: "list" } | { at: "edit"; template: ProfileTemplate } | { at: "create"; template: ProfileTemplate };

export function TemplatesSheet() {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const [templates, setTemplates] = useState<ProfileTemplate[] | undefined>(undefined);
  const [view, setView] = useState<View>({ at: "list" });
  const [error, setError] = useState<string | undefined>(undefined);
  const [deleting, setDeleting] = useState<string | undefined>(undefined);

  const load = () => app.api.listTemplates().then(setTemplates, (e) => setError(errorText(e)));
  useEffect(() => {
    void load();
    void app.attempt(() => app.loadPersonas());
    void app.attempt(() => app.loadExtensions());
    void app.attempt(() => app.loadProxyPool());
  }, []);

  const back = () => {
    setView({ at: "list" });
    void load();
  };

  const startNew = () => {
    setError(undefined);
    void app.api.defaultProfile().then(
      (fields) => setView({ at: "edit", template: { id: "", name: "", fields: { ...fields, engine: "aliasmode-chromium" }, location: null, warmup: null } }),
      (e) => setError(errorText(e)),
    );
  };

  if (view.at === "edit") return <Editor template={view.template} onDone={back} />;
  if (view.at === "create") return <CreateFrom template={view.template} onBack={back} />;

  const remove = (id: string) => {
    if (deleting !== id) return setDeleting(id);
    void app.api.deleteTemplate(id).then(load, (e) => setError(errorText(e)));
  };

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title="Profile templates"
        message="Save a setup once, then make as many profiles from it as you need."
        width={560}
        actions={
          <>
            <Button icon="plus" onClick={startNew}>
              New Template…
            </Button>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss}>
              Done
            </Button>
          </>
        }
      >
        {error !== undefined && <InlineNotice tone="error" text={error} />}
        {templates?.length === 0 && <div className="sheets-callout">No templates yet. Make one for each kind of profile you set up more than once.</div>}
        {templates?.map((t) => (
          <Panel key={t.id}>
            <Row
              label={
                <div>
                  <div>{t.name}</div>
                  <div className="sheets-callout">{describe(t, app.personas.find((p) => p.id === t.warmup?.pack)?.name)}</div>
                </div>
              }
            >
              <div className="px-geo-row">
                <Button kind="primary" onClick={() => setView({ at: "create", template: t })}>
                  Create Several…
                </Button>
                <Button onClick={() => setView({ at: "edit", template: t })}>Edit…</Button>
                <Button destructive onClick={() => remove(t.id)}>
                  {deleting === t.id ? "Really Delete?" : "Delete"}
                </Button>
              </div>
            </Row>
          </Panel>
        ))}
      </SheetLayout>
    </Sheet>
  );
}

function describe(t: ProfileTemplate, persona: string | undefined): string {
  const bits = [engineName(t.fields.engine), t.location ? geoSummaryLabel(t.location) : "No proxy"];
  if (t.fields.extension_paths.length > 0) bits.push(plural(t.fields.extension_paths.length, "extension"));
  if (t.fields.start_urls.length > 0) bits.push(plural(t.fields.start_urls.length, "start page"));
  if (t.warmup) bits.push(`${t.warmup.days}-day warm-up${persona ? ` as ${persona}` : ""}`);
  return bits.join(" · ");
}

function Editor({ template, onDone }: { template: ProfileTemplate; onDone: () => void }) {
  useStore();
  const app = useApp();
  const [name, setName] = useState(template.name);
  const [fields, setFields] = useState(() => profileFields(template.fields));
  const [copied, setCopied] = useState<string | undefined>(undefined);
  const [pages, setPages] = useState(template.fields.start_urls.join("\n"));
  const [useLocation, setUseLocation] = useState(template.location != null);
  const [loc, setLoc] = useState<GeoProxyConfig>(template.location ?? NEW_LOCATION);
  const [port, setPort] = useState(String((template.location ?? NEW_LOCATION).port));
  const [useWarmup, setUseWarmup] = useState(template.warmup != null);
  const [pack, setPack] = useState<string | null>(template.warmup?.pack ?? null);
  const [days, setDays] = useState(String(template.warmup?.days ?? 14));
  const [upkeep, setUpkeep] = useState(template.warmup?.upkeep ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const set = (change: Partial<GeoProxyConfig>) => setLoc((l) => ({ ...l, ...change }));
  const spec = providerSpec(loc.provider);
  const countries = GEO_COUNTRIES.slice().sort((a, b) => a.name.localeCompare(b.name));
  const states = statesFor(loc.country);
  const cities = citiesFor(loc.country, loc.state);
  const carriers = carriersFor(loc.country);
  const engines = engineCases.filter((e) => app.engines[e]?.supported !== false);

  /** Takes every other setting from a profile (hardware, behavior, extensions, start pages…). */
  const copyFrom = (id: string | undefined) => {
    setCopied(id);
    const p = id === undefined ? undefined : app.profile(id);
    if (!p) return;
    setFields(profileFields(p));
    setPages(p.start_urls.join("\n"));
  };

  const changeProvider = (provider: ProxyProviderId) => {
    const next = providerSpec(provider);
    set({ provider, host: next.defaultHost || loc.host });
    setPort(String(providerPort(provider, loc.scheme)));
  };
  const changeScheme = (scheme: ProxyScheme) => {
    if (port.trim() === String(providerPort(loc.provider, loc.scheme))) setPort(String(providerPort(loc.provider, scheme)));
    set({ scheme });
  };

  const save = () => {
    setBusy(true);
    setError(undefined);
    void app.api
      .saveTemplate({
        id: template.id,
        name,
        fields: { ...fields, start_urls: pages.split("\n").map((s) => s.trim()).filter((s) => s !== "") },
        location: useLocation ? { ...loc, port: Number(port.trim()) || 0, sessionMode: "sticky", sessionId: "" } : null,
        warmup: useWarmup ? { pack, days: Number(days) || 0, upkeep } : null,
      })
      .then(onDone, (e) => {
        setError(errorText(e));
        setBusy(false);
      });
  };

  const pick = <V,>(label: string, value: V, onChange: (v: V) => void, options: { value: V; label: string }[]) => (
    <Row label={label}>
      <Dropdown<V> title={label} value={value} onChange={onChange} current={options.find((o) => o.value === value)?.label ?? String(value)} width={300} options={options} />
    </Row>
  );
  const type = (label: string, value: string, onChange: (v: string) => void, hint?: string) => (
    <Row label={label}>
      <Input value={value} onChange={onChange} mono prompt={hint} aria-label={label} width={300} />
    </Row>
  );

  return (
    <Sheet open={true} onCancel={onDone}>
      <SheetLayout
        title={template.id === "" ? "New template" : "Edit template"}
        width={580}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={onDone} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={save} disabled={busy || name.trim() === ""}>
              {busy ? "Saving…" : "Save Template"}
            </Button>
          </>
        }
      >
        {error !== undefined && <InlineNotice tone="error" text={error} />}
        <Panel title="Browser">
          {type("Name", name, setName, "US shoppers")}
          {app.profiles.length > 0 &&
            pick<string | undefined>("Copy settings from", copied, copyFrom, [
              { value: undefined, label: template.id === "" ? "Defaults" : "Keep as saved" },
              ...app.profiles.map((p) => ({ value: p.id as string | undefined, label: p.name })),
            ])}
          {pick<Engine>("Engine", fields.engine, (engine) => setFields({ ...fields, engine }), engines.map((e) => ({ value: e, label: engineName(e) })))}
        </Panel>
        <Panel title="Extensions">
          {app.extensions.length === 0 && <div className="sheets-callout">None in the library. Add them from a profile's Extensions tab.</div>}
          {app.extensions.map((x) => (
            <Check
              key={x.id}
              checked={fields.extension_paths.includes(x.path)}
              onChange={(on) => setFields({ ...fields, extension_paths: on ? [...fields.extension_paths, x.path] : fields.extension_paths.filter((p) => p !== x.path) })}
            >
              {x.name}
            </Check>
          ))}
        </Panel>
        <Panel title="Start pages" footer="One address per line.">
          <TextArea value={pages} onChange={setPages} mono height={64} placeholder="https://example.com" aria-label="Start pages" />
        </Panel>
        <Switch checked={useLocation} onChange={setUseLocation}>
          Give each profile its own location proxy
        </Switch>
        {useLocation && (
          <Panel title="Location" footer="The provider password is saved on this computer with the template.">
            {pick<ProxyProviderId>("Provider", loc.provider, changeProvider, PROXY_PROVIDERS.map((p) => ({ value: p.id, label: p.name })))}
            {pick<ProxyScheme>("Protocol", loc.scheme, changeScheme, [{ value: "socks5", label: "SOCKS5" }, { value: "http", label: "HTTP" }])}
            {type("Host", loc.host, (host) => set({ host }))}
            {type("Port", port, setPort)}
            {type("Username", loc.username, (username) => set({ username }), spec.userHint)}
            {type("Password", loc.password, (password) => set({ password }), spec.passHint)}
            {loc.provider === "brightdata" && type("Zone", loc.zone ?? "", (zone) => set({ zone }))}
            {pick<string>("Country", loc.country, (country) => set({ country, state: "", city: "", carrier: "" }), countries.map((c) => ({ value: c.code, label: c.name })))}
            {pick<string>("State", loc.state, (state) => set({ state, city: "" }), [{ value: "", label: "Any state / region" }, ...states.map((s) => ({ value: s.code, label: s.name }))])}
            {pick<string>("City", loc.city, (city) => set({ city }), [{ value: "", label: "Any city" }, ...cities.map((c) => ({ value: c, label: c }))])}
            {pick<string>("Carrier / ISP", loc.carrier, (carrier) => set({ carrier }), [{ value: "", label: "Any carrier" }, ...carriers.map((c) => ({ value: c.slug, label: c.name }))])}
            {pick<number>("Keep each IP for", loc.sessionMinutes, (sessionMinutes) => set({ sessionMinutes }), SESSION_LIFETIMES.map((l) => ({ value: l.minutes, label: l.label })))}
          </Panel>
        )}
        <Switch checked={useWarmup} onChange={setUseWarmup}>
          Start a warm-up on each new profile
        </Switch>
        {useWarmup && (
          <Panel title="Warm-up">
            {pick<string | null>("Persona", pack, setPack, [{ value: null, label: "Automatic, from where it lives" }, ...app.personas.map((p) => ({ value: p.id as string | null, label: p.name }))])}
            <Row label="Build days (1 to 21)">
              <Input value={days} onChange={setDays} type="number" width={80} aria-label="Build days" />
            </Row>
            <Switch checked={upkeep} onChange={setUpkeep}>
              Keep it up afterwards
            </Switch>
          </Panel>
        )}
      </SheetLayout>
    </Sheet>
  );
}

function CreateFrom({ template, onBack }: { template: ProfileTemplate; onBack: () => void }) {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const location = template.location;
  const most = location ? 200 : 500;
  const [countText, setCountText] = useState("5");
  const [prefix, setPrefix] = useState(template.name);
  const [groupId, setGroupId] = useState<string | undefined>(undefined);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [testing, setTesting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const round = useRef(0);
  // Closing or leaving stops the tests.
  useEffect(() => () => void (round.current += 1), []);

  const count = Math.max(0, Math.min(most, Math.trunc(Number(countText)) || 0));
  const working = sessions.filter((s) => s.check && !s.dropped);
  const failed = sessions.filter((s) => s.dropped);
  const make = location ? Math.min(count, working.length) : count;
  const short = count - make;

  const check = async (address: string): Promise<ProxyCheck> => {
    try {
      const r = await app.api.testProxy(address);
      return { at: new Date().toISOString(), ok: true, ip: r.ip, country: r.country, timezone: r.timezone, latency_ms: r.latency_ms };
    } catch (e) {
      return { at: new Date().toISOString(), ok: false, error: errorText(e) };
    }
  };

  /** Tests `howMany` new sessions, adding to what was tested (`keep`) or starting over. */
  const test = (howMany: number, keep = false) => {
    if (!location) return;
    const mine = ++round.current;
    const urls = sessionUrls((sessionId) => buildGeoProxyUrl({ ...location, sessionId }), () => makeSessionId(8), howMany);
    const got: Session[] = keep ? [...sessions] : [];
    const taken = new Set<string>();
    for (const x of app.proxyPool) if (x.check?.ip && x.used_by.length > 0) taken.add(x.check.ip);
    for (const s of got) if (!s.dropped && s.check?.ip) taken.add(s.check.ip);
    const from = got.length;
    got.push(...urls.map((address) => ({ address })));
    setSessions([...got]);
    setTesting(true);
    setError(undefined);
    void testSessions(got, from, {
      check,
      judge: (c) => dropReason(c, location.country, taken),
      taken,
      live: () => round.current === mine,
      tested: () => setSessions([...got]),
    }).then(() => round.current === mine && setTesting(false));
  };

  const create = () => {
    setBusy(true);
    setError(undefined);
    void (async () => {
      try {
        const made = await app.api.createFromTemplate({
          template_id: template.id,
          count: make,
          name_prefix: prefix,
          group_id: groupId,
          sessions: working.map((s) => ({ address: s.address, check: s.check! })),
        });
        app.keepProfiles(made);
        void app.attempt(() => app.loadProxyPool());
        const lines = [`Created ${plural(made.length, "profile")} from ${template.name}.`];
        let failedWarmups = false;
        const w = template.warmup;
        if (w) {
          // The profiles exist by now: a warm-up that can't start is said, not undone.
          try {
            const errors = await app.api.warmupStart(made.map((p) => p.id), w.days, w.upkeep, [], [], w.pack ?? null);
            failedWarmups = errors.length > 0;
            if (made.length > errors.length) lines.push(`Planned warm-ups for ${plural(made.length - errors.length, "profile")}.`);
            lines.push(...errors.map((e) => `${app.name(e.id)}: ${e.error}`));
          } catch (e) {
            failedWarmups = true;
            lines.push(`Couldn't start the warm-ups: ${errorText(e)}`);
          }
        }
        app.notify(lines.join("\n"), failedWarmups);
        dismiss();
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
    })();
  };

  return (
    <Sheet open={true} onCancel={() => !busy && onBack()}>
      <SheetLayout
        title={`Create from “${template.name}”`}
        message={describe(template, app.personas.find((p) => p.id === template.warmup?.pack)?.name)}
        width={540}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={onBack} disabled={busy}>
              Back
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={create} disabled={busy || testing || make < 1}>
              {busy ? "Creating…" : `Create ${plural(make, "Profile")}`}
            </Button>
          </>
        }
      >
        <Panel>
          <Row label="How many">
            <Input value={countText} onChange={setCountText} type="number" width={80} aria-label="How many" disabled={busy} />
          </Row>
          <Row label="Name">
            <Input value={prefix} onChange={setPrefix} width={220} aria-label="Name" disabled={busy} />
          </Row>
          <Row label="Group">
            <Dropdown<string | undefined>
              title="Group"
              value={groupId}
              onChange={setGroupId}
              current={app.group(groupId)?.name ?? "Ungrouped"}
              width={220}
              options={[{ value: undefined, label: "Ungrouped" }, ...app.groups.map((g) => ({ value: g.id as string | undefined, label: g.name }))]}
            />
          </Row>
        </Panel>
        {location && (
          <>
            <div className="px-geo-row">
              <Button kind="secondary" disabled={testing || busy || count < 1} onClick={() => test(Math.min(most, count + 2))}>
                {testing ? "Testing…" : sessions.length > 0 ? "Start Over" : `Test ${Math.min(most, count + 2)} Sessions`}
              </Button>
              {!testing && sessions.length > 0 && short > 0 && (
                <Button disabled={busy} onClick={() => test(short + 2, true)}>
                  Test {short + 2} More
                </Button>
              )}
            </div>
            {sessions.length > 0 && (
              <InlineNotice
                tone={testing ? "info" : working.length === 0 ? "error" : short > 0 ? "caution" : "success"}
                text={`${sessions.filter((s) => s.check).length} of ${sessions.length} tested: ${working.length} working, ${failed.length} dropped${!testing && short > 0 ? `. ${short} short` : ""}.`}
              />
            )}
            {[...new Set(failed.map((s) => s.dropped))].slice(0, 5).map((why) => (
              <div key={why} className="sheets-callout selectable">
                {failed.filter((s) => s.dropped === why).length} × {why}
              </div>
            ))}
          </>
        )}
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
  );
}
