// The proxy pool: the proxies kept apart from any profile, each checked for whether it answers, its exit IP and
// country and how fast it is; how a mobile proxy gets a new IP (its provider's link, or the Android phone it runs on);
// and the sheets that add proxies and set that. Profiles take proxies from here in the Change Proxy sheet ("Fill From
// Pool"). Proxies on the person's Mobilerun account come in through Add from Mobilerun, or are made for one profile
// from its Network tab.
import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { useDismiss } from "./Sheets";
import { errorText, plural, proxyLabel, timeAgo } from "../kit/format";
import {
  canChangeIp,
  countryFlag,
  freePoolProxies,
  mobilerunKeyOptions,
  mobilerunKindLabel,
  mobilerunProxyUsable,
  mobilerunStatusLabel,
  type MobilerunProxy,
  type MobilerunProxyKind,
  type AdbPhone,
  type PhoneWay,
  type PoolProxy,
} from "../kit/models";
import {
  buildGeoProxyUrl,
  carriersFor,
  citiesFor,
  GEO_COUNTRIES,
  geoSummaryLabel,
  makeSessionId,
  providerPort,
  providerSpec,
  stateIsSent,
  PROXY_PROVIDERS,
  SESSION_LIFETIMES,
  statesFor,
  type ProxyProviderId,
  type ProxyScheme,
  type SessionMode,
} from "../kit/proxyGeo";
import { copyText, openUrl } from "../native";
import { openSettingsAt } from "./SettingsView";
import {
  Alert,
  Button,
  Dropdown,
  EmptyState,
  Icon,
  InlineNotice,
  Input,
  Menu,
  Paint,
  Panel,
  Pill,
  ProgressView,
  RadioRow,
  Row,
  Segmented,
  Sheet,
  SheetLayout,
  Spacer,
  StackedField,
  TextArea,
  Tick,
  TopBar,
} from "../ui";
import "./ProfileList.css";
import "./Proxies.css";
import { GeoBatch } from "./GeoBatch";
import "./Sheets.css";

export function ProxiesPage() {
  useStore();
  const app = useApp();
  const pool = app.proxyPool;
  const working = pool.filter((p) => p.check?.ok === true).length;
  const failing = pool.filter((p) => p.check && !p.check.ok).length;
  const free = freePoolProxies(pool, []).length;
  const unchecked = pool.filter((p) => !p.check).map((p) => p.id);
  const idle = pool.filter((p) => !app.proxiesBusy.has(p.id)).map((p) => p.id);

  return (
    <div className="pl-page">
      <TopBar
        leading={
          <>
            <span className="pl-title">Proxies</span>
            <span className="pl-count" aria-label={plural(pool.length, "proxy", "proxies")}>
              {pool.length}
            </span>
          </>
        }
        trailing={
          <>
            {pool.length > 0 && (
              <Button icon="checkmark.shield" onClick={() => app.checkPoolProxies(idle)} disabled={idle.length === 0} title="Checks whether each proxy answers, and where and how fast">
                {app.proxiesBusy.size > 0 ? "Checking…" : "Check All"}
              </Button>
            )}
            {app.proxyWatch && <WatchMenu />}
            <Button icon="globe" onClick={() => (app.sheet = { kind: "geoProxy" })} title="Build a SOCKS5/HTTP proxy URL with Country, State, City, Carrier, and Sticky/Static dropdowns">
              Location Builder
            </Button>
            <Button icon="network" onClick={() => (app.sheet = { kind: "mobilerunProxies" })} title="Adds the proxies on your Mobilerun account, or makes a new one">
              Add from Mobilerun
            </Button>
            <Button kind="primary" icon="plus" onClick={() => (app.sheet = { kind: "addProxies" })}>
              Add Proxies
            </Button>
          </>
        }
      />
      {pool.length === 0 ? (
        <div className="pl-fill">
          <EmptyState
            symbol="network"
            title="No proxies in the pool"
            text="Paste the proxies your provider gave you. Masq checks each one, and hands the working ones nobody uses to your profiles from the Change Proxy sheet."
          >
            <Button kind="primary" icon="plus" onClick={() => (app.sheet = { kind: "addProxies" })}>
              Add Proxies
            </Button>
            <Button onClick={() => (app.sheet = { kind: "geoProxy" })}>Location Builder</Button>
            <Button onClick={() => (app.sheet = { kind: "mobilerunProxies" })}>Add from Mobilerun</Button>
          </EmptyState>
        </div>
      ) : (
        <div className="pl-scroll">
          <div className="px-summary" aria-live="polite">
            <span>
              <b style={{ color: Paint.good }}>{working}</b> working
            </span>
            <span>
              <b style={{ color: failing > 0 ? Paint.bad : undefined }}>{failing}</b> not answering
            </span>
            {unchecked.length > 0 && (
              <span>
                <b>{unchecked.length}</b> not checked yet
              </span>
            )}
            <span>
              <b>{free}</b> free to give out
            </span>
          </div>
          <div className="pl-table" role="table" aria-label="Proxy pool">
            <div className="pl-header px-header" role="row">
              <div className="px-col-proxy" role="columnheader">Proxy</div>
              <div className="px-col-where" role="columnheader">Country</div>
              <div className="px-col-ip" role="columnheader">Exit IP</div>
              <div className="px-col-speed" role="columnheader">Speed</div>
              <div className="px-col-state" role="columnheader">Status</div>
              <div className="px-col-more" />
            </div>
            {pool.map((p, i) => (
              <ProxyRow key={p.id} proxy={p} last={i === pool.length - 1} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ProxyRow({ proxy, last }: { proxy: PoolProxy; last: boolean }) {
  useStore();
  const app = useApp();
  const label = proxyLabel(proxy.address);
  const check = proxy.check ?? undefined;
  const busy = app.proxiesBusy.has(proxy.id);
  const users = proxy.used_by.map((id) => app.name(id));
  const [removing, setRemoving] = useState(false);
  const checked = check ? timeAgo(check.at) : undefined;
  // Where it came from: what Mobilerun calls it, for one taken from the person's Mobilerun account.
  const source = proxy.mobilerun_id !== "" ? `Mobilerun ${proxy.name}` : proxy.name;

  return (
    <div className={`pl-row px-row${last ? " pl-row-last" : ""}`} role="row">
      <div className="px-col-proxy" role="cell">
        <div className="px-lines">
          <span className="px-address mono" title={label ? `${label.scheme} ${label.host}` : undefined}>
            <span className="px-scheme">{label?.scheme}</span> {label?.host}
            {proxy.phone ? (
              <span className="px-mobile" title={`Runs on ${proxy.phone.model || proxy.phone.serial}: Change IP switches its ${proxy.phone.way === "airplane" ? "airplane mode" : "mobile data"}`}>
                <Icon name="iphone" size={10} />
              </span>
            ) : (
              proxy.change_url !== "" && (
                <span className="px-mobile" title="Has a change-IP link">
                  <Icon name="arrow.triangle.2.circlepath" size={10} />
                </span>
              )
            )}
          </span>
          <span className="px-users" title={[source, ...users].filter(Boolean).join("\n")}>
            {source && <span className="px-name">{source} · </span>}
            {users.length === 0 ? "Not used by a profile" : users.length === 1 ? `Used by ${users[0]}` : `Used by ${users[0]} and ${plural(users.length - 1, "other")}`}
          </span>
        </div>
      </div>
      <div className="px-col-where" role="cell">
        {check?.country ? (
          <span title={check.timezone ?? undefined}>
            <span className="px-flag" aria-hidden="true">
              {countryFlag(check.country)}
            </span>{" "}
            {check.country}
          </span>
        ) : (
          <span className="px-none">—</span>
        )}
      </div>
      <div className="px-col-ip mono selectable" role="cell">
        {check?.ip ?? <span className="px-none">—</span>}
      </div>
      <div className="px-col-speed" role="cell">
        {check?.ok && check.latency_ms != null ? <span style={{ color: check.latency_ms > 3000 ? Paint.warn : undefined }}>{(check.latency_ms / 1000).toFixed(1)} s</span> : <span className="px-none">—</span>}
      </div>
      <div className="px-col-state" role="cell">
        {busy ? (
          <span className="px-busy">
            <ProgressView size={11} label="Checking" /> Checking…
          </span>
        ) : !check ? (
          <Pill text="Not checked" />
        ) : check.ok ? (
          <Pill text="Working" color={Paint.good} fill={Paint.goodSoft} dot title={checked ? `Checked ${checked}` : undefined} />
        ) : (
          <Pill text="Not answering" color={Paint.bad} fill={Paint.badSoft} dot title={(check.error ?? "") + (checked ? `\nChecked ${checked}` : "")} />
        )}
      </div>
      <div className="px-col-more" role="cell">
        <Menu
          kind="icon"
          icon="ellipsis"
          small
          aria-label={`More for ${label?.host ?? "this proxy"}`}
          title="More"
          align="end"
          items={[
            { label: "Check", icon: "checkmark.shield", action: () => app.checkPoolProxies([proxy.id]), disabled: busy },
            canChangeIp(proxy) && { label: "Change IP", icon: "arrow.triangle.2.circlepath", action: () => app.changeProxyIp(proxy.id), disabled: busy },
            { label: canChangeIp(proxy) ? "How It Changes IP…" : "Set Up Change IP…", icon: proxy.phone ? "iphone" : "link", action: () => (app.sheet = { kind: "changeIp", id: proxy.id }) },
            { label: "Copy Address", icon: "doc.on.doc", action: () => void copyText(proxy.address).then(() => app.notify("Proxy address copied"), () => app.notify("Couldn't copy the proxy address.", true)) },
            { divider: true },
            { label: "Remove from Pool", icon: "trash", destructive: true, action: () => setRemoving(true) },
          ]}
        />
      </div>
      <Alert
        open={removing}
        title={`Remove ${label?.host ?? "this proxy"} from the pool?`}
        message={users.length === 0 ? "Its address and login are deleted from Masq." : "Profiles that use it keep it; the pool no longer offers it."}
        buttons={[
          { label: "Cancel", role: "cancel" },
          { label: "Remove", role: "destructive", action: () => app.deletePoolProxies([proxy.id]) },
        ]}
        onClose={() => setRemoving(false)}
      />
    </div>
  );
}

/** Pastes proxies into the pool, one per line; each is checked once it is in. */
export function AddProxiesSheet() {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const lines = text.split(/\r\n|\r|\n/);
  const count = lines.filter((l) => l.trim() !== "").length;

  const add = () => {
    setBusy(true);
    setError(undefined);
    void (async () => {
      try {
        const { added, duplicates } = await app.api.addPoolProxies(lines);
        await app.loadProxyPool();
        dismiss();
        app.notify(
          (added.length === 0 ? "Nothing new to add" : `${plural(added.length, "proxy", "proxies")} added and being checked`) +
            (duplicates > 0 ? `; ${duplicates} ${duplicates === 1 ? "was" : "were"} in the pool already` : ""),
        );
        if (added.length > 0) app.checkPoolProxies(added);
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
    })();
  };

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title="Add proxies to the pool"
        message="One per line, as your provider gives them. Each is checked once it is in: whether it answers, its exit IP and country, and how fast it is."
        width={560}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" onClick={add} disabled={busy || count === 0}>
              {busy ? "Adding…" : count <= 1 ? "Add Proxy" : `Add ${count} Proxies`}
            </Button>
          </>
        }
      >
        <Panel footer="socks5://user:pass@host:port, http://user:pass@host:port, or host:port for an HTTP proxy without a login.">
          <TextArea value={text} onChange={setText} mono height={150} placeholder={"socks5://user:pass@host:1080\nhttp://user:pass@host:8080"} aria-label="Proxy addresses" data-autofocus />
        </Panel>
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
  );
}

type ChangeBy = "link" | "phone";

/** How a mobile proxy gets a new IP: the provider's change-IP link, or the Android phone it runs on. */
export function ChangeIpSheet({ proxy }: { proxy: PoolProxy | undefined }) {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const [by, setBy] = useState<ChangeBy>(proxy?.phone ? "phone" : "link");
  const [url, setUrl] = useState(proxy?.change_url ?? "");
  const [serial, setSerial] = useState(proxy?.phone?.serial ?? "");
  const [way, setWay] = useState<PhoneWay>(proxy?.phone?.way ?? "airplane");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const phones = useAdbPhones(by === "phone");
  // Taken out of the pool meanwhile: the sheet goes, rather than staying open unseen.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void (proxy === undefined && dismiss()), [proxy === undefined]);
  if (!proxy) return null;
  const label = proxyLabel(proxy.address);
  const had = canChangeIp(proxy);
  // The saved phone stays choosable while it is unplugged.
  const saved = proxy.phone;
  const list: AdbPhone[] = [...(phones.list ?? [])];
  if (saved && !list.some((p) => p.serial === saved.serial)) list.unshift({ serial: saved.serial, model: saved.model, state: "missing", wifi: false });
  const chosen = list.find((p) => p.serial === serial);
  const airplaneBlocked = chosen?.wifi === true;
  const wayNow: PhoneWay = airplaneBlocked ? "data" : way;
  const unchanged = saved !== undefined && saved !== null && saved.serial === chosen?.serial && saved.way === wayNow;
  const ready = by === "link" ? url.trim() !== "" && url.trim() !== proxy.change_url : chosen !== undefined && !unchanged;

  const act = (job: () => Promise<void>, done: string) => {
    setBusy(true);
    setError(undefined);
    void (async () => {
      try {
        await job();
        await app.loadProxyPool();
        dismiss();
        app.notify(done);
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
    })();
  };
  const save = () =>
    by === "link"
      ? act(() => app.api.setProxyChangeUrl(proxy.id, url), "Change-IP link saved")
      : act(() => app.api.setProxyPhone(proxy.id, { serial: chosen!.serial, model: chosen!.model || saved?.model || "", way: wayNow }), `Change IP will switch ${chosen!.model || "the phone"}'s ${wayNow === "airplane" ? "airplane mode" : "mobile data"}`);
  const remove = () =>
    act(async () => {
      if (proxy.change_url !== "") await app.api.setProxyChangeUrl(proxy.id, "");
      if (proxy.phone) await app.api.setProxyPhone(proxy.id, null);
    }, proxy.phone ? "Phone removed" : "Change-IP link removed");

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title={`Change IP for ${label?.host ?? "this proxy"}`}
        message="A mobile proxy gets a new IP when its provider's link is opened, or when the phone it runs on goes off the network for a moment. Masq does that, waits for the proxy to come back, and checks it again."
        width={560}
        actions={
          <>
            {had && (
              <Button kind="secondary" onClick={remove} disabled={busy}>
                {proxy.phone ? "Remove Phone" : "Remove Link"}
              </Button>
            )}
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={save} disabled={busy || !ready}>
              {busy ? "Saving…" : by === "link" ? "Save Link" : "Use This Phone"}
            </Button>
          </>
        }
      >
        <Segmented
          value={by}
          onChange={setBy}
          aria-label="How it changes IP"
          options={[
            { value: "link", label: "Provider's link" },
            { value: "phone", label: "My Android phone" },
          ]}
        />
        {by === "link" ? (
          <StackedField title="Link" hint="It usually carries your provider's key: keep it to yourself.">
            <Input value={url} onChange={setUrl} mono prompt="https://…" aria-label="Change-IP link" data-autofocus />
          </StackedField>
        ) : (
          <>
            <Panel
              title="Phone"
              note={
                <Button kind="textLink" onClick={phones.reload} disabled={phones.loading}>
                  Look Again
                </Button>
              }
              footer="The phone the proxy app runs on, connected to this computer with adb."
            >
              {phones.loading && list.length === 0 ? (
                <div className="px-phones-wait">
                  <ProgressView size={12} label="Looking for phones" /> Looking for phones… The first time, Masq downloads Android's adb tool (about 15 MB).
                </div>
              ) : list.length === 0 ? (
                <div className="px-phones-wait">{phones.error ? "Masq can't look for phones." : "No phone found."} {phones.steps}</div>
              ) : (
                <div className="px-choices" role="radiogroup" aria-label="Phone">
                  {list.map((p) => (
                    <RadioRow key={p.serial} on={p.serial === serial} title={p.model || p.serial} detail={phoneDetail(p)} onClick={() => setSerial(p.serial)} />
                  ))}
                </div>
              )}
            </Panel>
            {phones.error !== undefined && <InlineNotice tone="error" text={phones.error} />}
            {chosen?.state === "unauthorized" && <InlineNotice tone="caution" text="Tap Allow on the phone's “Allow USB debugging?” question, then Look Again." />}
            <Panel title="Way">
              <div className="px-choices" role="radiogroup" aria-label="Way">
                <RadioRow
                  on={wayNow === "airplane"}
                  title="Airplane mode off and on"
                  detail={airplaneBlocked ? "Not over Wi-Fi: airplane mode would cut adb's connection. Connect the phone with a cable." : "The surest new IP. Its hotspot and Wi-Fi also go off; connect it with a cable."}
                  onClick={() => setWay("airplane")}
                  disabled={airplaneBlocked}
                />
                <RadioRow on={wayNow === "data"} title="Mobile data off and on" detail="Keeps its hotspot on, for when this computer reaches the proxy through it. Some carriers give the same IP back." onClick={() => setWay("data")} />
              </div>
            </Panel>
          </>
        )}
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
  );
}

/** Where a Mobilerun proxy comes out, as a person reads it. */
function mobilerunPlace(p: MobilerunProxy): string {
  return `${countryFlag(p.country)} ${p.country.toUpperCase()} · ${mobilerunKindLabel(p.kind)}`;
}

/** Puts proxies from the person's Mobilerun account into the pool. Each is checked once it is in. */
export function MobilerunProxiesSheet() {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const [all, setAll] = useState<MobilerunProxy[] | undefined>(undefined);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [keyFilter, setKeyFilter] = useState<string>("all");
  const noKey = error?.includes("Mobilerun API key") === true && all === undefined;
  const keyOptions = mobilerunKeyOptions(app.settingsSaved ?? app.settingsDraft);

  useEffect(() => {
    let live = true;
    if (!app.settingsSaved) void app.loadSettings();
    void (async () => {
      try {
        const got = await app.api.mobilerunProxies();
        if (!live) return;
        setAll(got);
        setTicked(new Set(got.filter((p) => mobilerunProxyUsable(p) && !p.pool_id).map((p) => p.id)));
      } catch (e) {
        if (live) setError(errorText(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [app]);

  const toggle = (id: string) => {
    const next = new Set(ticked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setTicked(next);
  };

  const add = () => {
    setBusy(true);
    setError(undefined);
    void (async () => {
      const added: string[] = [];
      try {
        for (const id of ticked) added.push((await app.api.takeMobilerunProxy(id)).id);
        dismiss();
        app.notify(`${plural(added.length, "proxy", "proxies")} from Mobilerun added and being checked`);
      } catch (e) {
        setError((added.length > 0 ? `${plural(added.length, "proxy", "proxies")} added, then: ` : "") + errorText(e));
        setBusy(false);
      } finally {
        await app.attempt(() => app.loadProxyPool());
        if (added.length > 0) app.checkPoolProxies(added);
      }
    })();
  };

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title="Add proxies from Mobilerun"
        message="The proxies on your Mobilerun account, as SOCKS5 proxies any profile can use. Their traffic is billed by Mobilerun: residential from your plan's allowance, then per GB."
        width={560}
        actions={
          <>
            <Button
              disabled={busy || noKey}
              onClick={() => (app.sheet = { kind: "newMobilerunProxy" })}
              title="Asks Mobilerun for a new proxy in the country you choose"
            >
              New Proxy…
            </Button>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={add} disabled={busy || ticked.size === 0}>
              {busy ? "Adding…" : ticked.size <= 1 ? "Add Proxy" : `Add ${ticked.size} Proxies`}
            </Button>
          </>
        }
      >
        {noKey ? (
          <InlineNotice tone="info" text="Add your Mobilerun API key in Settings → Licenses first. Make one at cloud.mobilerun.ai (API Keys).">
            <Button
              small
              onClick={() => {
                dismiss();
                openSettingsAt("licenses");
                app.show({ kind: "settings" });
              }}
            >
              Open Settings
            </Button>
          </InlineNotice>
        ) : all === undefined && error === undefined ? (
          <div className="px-mr-loading">
            <ProgressView size={14} label="Loading" /> Reading your Mobilerun proxies…
          </div>
        ) : all !== undefined && all.length === 0 ? (
          <div className="px-mr-loading">Your Mobilerun account has no proxies yet. Make one with New Proxy.</div>
        ) : (
          all !== undefined && (
            <>
              {keyOptions.length > 0 && (
                <Row label="Filter by key">
                  <Dropdown<string>
                    title="Filter by Mobilerun key"
                    value={keyFilter}
                    onChange={setKeyFilter}
                    current={keyFilter === "all" ? "All keys" : keyFilter}
                    width={260}
                    options={[
                      { value: "all", label: "All keys" },
                      ...keyOptions.map((o) => ({ value: o.label, label: o.label })),
                    ]}
                  />
                </Row>
              )}
              <div className="px-mr-list" role="group" aria-label="Mobilerun proxies">
                {(keyFilter === "all" ? all : all.filter((p) => p.key_label === keyFilter)).map((p) => {
                  const inPool = !!p.pool_id;
                  const can = mobilerunProxyUsable(p) && !inPool;
                  return (
                    <button key={p.id} type="button" role="checkbox" className="px-mr-row" disabled={!can || busy} aria-checked={ticked.has(p.id) || inPool} onClick={() => toggle(p.id)}>
                      <Tick on={ticked.has(p.id) || inPool} />
                      <span className="px-mr-lines">
                        <span>{mobilerunPlace(p)}</span>
                        <span className="px-mr-sub mono">
                          {p.username} · {p.host}:{p.port}
                          {p.key_label ? ` · ${p.key_label}` : ""}
                        </span>
                      </span>
                      <span className="px-mr-state">{inPool ? "In the pool" : mobilerunStatusLabel(p.status)}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )
        )}
        {error !== undefined && !noKey && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
  );
}

/** How long a new proxy is waited for: a residential one is set up in seconds, a dedicated one waits for the person to
 *  pay in their browser. */
const WAIT_SECONDS: Record<MobilerunProxyKind, number> = { residential: 120, dedicated_residential: 1800 };

/** Asks Mobilerun for a new proxy and puts it into the pool. Opened from a profile's Network tab, it also becomes that
 *  profile's proxy (in the editor, to be saved). */
export function NewMobilerunProxySheet({ profileId }: { profileId?: string }) {
  useStore();
  const app = useApp();
  const phones = app.phones;
  const dismiss = useDismiss();
  const [country, setCountry] = useState("");
  const [kind, setKind] = useState<MobilerunProxyKind>("residential");
  const [accountIndex, setAccountIndex] = useState<number | null>(null);
  const keyOptions = mobilerunKeyOptions(app.settingsSaved ?? app.settingsDraft);
  const [phase, setPhase] = useState<"idle" | "making" | "setting up" | "paying">("idle");
  const [error, setError] = useState<string | undefined>(undefined);
  // Made at Mobilerun but not taken into the pool yet (it wasn't ready in time): trying again takes this one rather
  // than making, and paying for, another.
  const [made, setMade] = useState<string | undefined>(undefined);
  const profileName = profileId ? app.name(profileId) : undefined;
  // Closed while Mobilerun sets it up: it still goes into the pool, but no profile is changed behind the person's back.
  const shown = useRef(false);

  useEffect(() => {
    shown.current = true;
    void phones.loadCountries();
    if (!app.settingsSaved) void app.loadSettings();
    return () => {
      shown.current = false;
    };
  }, [app, phones]);

  const countries = phones.countries ?? [];
  const countryName = (code: string) => countries.find((c) => c.code === code)?.name ?? code.toUpperCase();
  const busy = phase !== "idle";
  const fixed = busy || made !== undefined;

  const make = () => {
    setPhase(made === undefined ? "making" : "setting up");
    setError(undefined);
    void (async () => {
      try {
        let id = made;
        if (id === undefined) {
          const created = await app.api.createMobilerunProxy(country, kind, accountIndex);
          id = created.id;
          setMade(id);
          if (created.payment_url) {
            setPhase("paying");
            await openUrl(created.payment_url);
          } else {
            setPhase("setting up");
          }
        }
        const pooled = await app.api.takeMobilerunProxy(id, WAIT_SECONDS[kind]);
        await app.attempt(() => app.loadProxyPool());
        app.checkPoolProxies([pooled.id]);
        if (shown.current && profileId !== undefined && app.open === profileId && app.draft) {
          app.setField("proxy", pooled.address);
          app.notify(`New ${countryName(country)} proxy set for ${profileName}. Save the profile to keep it.`);
        } else {
          app.notify(`New ${countryName(country)} proxy from Mobilerun added to the pool`);
        }
        dismiss();
      } catch (e) {
        if (!shown.current) app.notify(errorText(e), true);
        setError(errorText(e));
        setPhase("idle");
      }
    })();
  };

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title="New Mobilerun proxy"
        message={
          profileName
            ? `A proxy on your Mobilerun account, made for ${profileName}. It also goes into the proxy pool.`
            : "A proxy on your Mobilerun account. It goes into the proxy pool, for any profile to use."
        }
        width={520}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss}>
              {busy ? "Close" : "Cancel"}
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={make} disabled={busy || country === ""}>
              {phase === "making" ? "Asking Mobilerun…" : phase === "setting up" ? "Setting Up…" : phase === "paying" ? "Waiting for Payment…" : made !== undefined ? "Add It Now" : kind === "residential" ? "Make Proxy" : "Buy Proxy"}
            </Button>
          </>
        }
      >
        {keyOptions.length > 0 && (
          <Row label="Mobilerun key">
            <Dropdown<number | null>
              title="Mobilerun key"
              value={accountIndex}
              onChange={setAccountIndex}
              disabled={fixed}
              current={accountIndex === null ? "Auto (next available key)" : (keyOptions.find((o) => o.index === accountIndex)?.label ?? `Key ${accountIndex + 1}`)}
              width={280}
              options={[
                { value: null, label: "Auto (next available key)" },
                ...keyOptions.map((o) => ({ value: o.index, label: o.label })),
              ]}
            />
          </Row>
        )}
        <Row label="Country">
          <Dropdown<string>
            title="Country"
            value={country}
            onChange={setCountry}
            disabled={fixed}
            current={country === "" ? (phones.countries === undefined ? "Loading…" : countries.length === 0 ? "Couldn't read the countries" : "Choose a country") : `${countryFlag(country)} ${countryName(country)}`}
            width={280}
            options={countries.map((c) => ({ value: c.code, label: `${countryFlag(c.code)} ${c.name}` }))}
          />
        </Row>
        <Row label="Kind">
          <Dropdown<MobilerunProxyKind>
            title="Kind"
            value={kind}
            onChange={setKind}
            disabled={fixed}
            current={kind === "residential" ? "Residential" : "Dedicated home IP"}
            width={280}
            options={[
              { value: "residential", label: "Residential" },
              { value: "dedicated_residential", label: "Dedicated home IP" },
            ]}
          />
        </Row>
        <div className="sheets-callout">
          {kind === "residential"
            ? "A home IP, billed by traffic: your Mobilerun plan's allowance first (1 GB on Free), then $10 per GB."
            : "One fixed home IP only you use, with unlimited traffic, for $20 per 4 weeks. You pay on Mobilerun's page, which opens."}
        </div>
        <div className="sheets-callout">
          {phase === "paying"
            ? "Finish paying in the page that opened. Masq adds the proxy as soon as Mobilerun has it ready. If you close this, Masq still adds it to the Proxies page when it's paid within 30 minutes; after that, use Add from Mobilerun."
            : "Masq uses it as a SOCKS5 proxy. Taking it out of the pool later doesn't cancel it at Mobilerun: do that at cloud.mobilerun.ai (Proxies)."}
        </div>
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
  );
}

/** How often the pool is checked on its own, and whether dead proxies are replaced without asking. */
function WatchMenu() {
  useStore();
  const app = useApp();
  const watch = app.proxyWatch!;
  const said = (m: number) => (m === 0 ? "Off" : m < 60 ? `${m} min` : `${m / 60} h`);
  return (
    <Menu
      icon="arrow.clockwise"
      align="end"
      title="Check the pool again on a timer, so a dead proxy is found before the next launch"
      items={[
        ...[0, 15, 30, 60, 180].map((m) => ({
          label: m === 0 ? "Don't watch" : `Check every ${said(m)}`,
          checked: watch.minutes === m,
          action: () => app.setProxyWatch({ ...watch, minutes: m }),
        })),
        { divider: true as const },
        {
          label: "Replace dead proxies automatically",
          checked: watch.auto_replace,
          disabled: watch.minutes === 0,
          action: () => app.setProxyWatch({ ...watch, auto_replace: !watch.auto_replace }),
        },
      ]}
    >
      Watch: {said(watch.minutes)}
    </Menu>
  );
}

/** Builds a geo-targeted SOCKS5/HTTP proxy URL using Country → State → City → Carrier → Sticky/Static dropdowns,
 *  and adds it to the pool (where profiles and Mobilerun phones with smartIp: true can both use it). */
export function GeoProxySheet({ ids }: { ids?: string[] }) {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const [provider, setProvider] = useState<ProxyProviderId>("iproyal");
  const [scheme, setScheme] = useState<ProxyScheme>("socks5");
  const [host, setHost] = useState(providerSpec("iproyal").defaultHost);
  const [port, setPort] = useState(String(providerPort("iproyal", "socks5")));
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [zone, setZone] = useState("residential");
  const [country, setCountry] = useState("in");
  const [stateCode, setStateCode] = useState("");
  const [city, setCity] = useState("");
  const [carrier, setCarrier] = useState("");
  const [sessionMode, setSessionMode] = useState<SessionMode>("sticky");
  const [sessionId, setSessionId] = useState(() => makeSessionId(8));
  const [sessionMinutes, setSessionMinutes] = useState(1440);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const spec = providerSpec(provider);
  const countryList = GEO_COUNTRIES.slice().sort((a, b) => a.name.localeCompare(b.name));
  const stateList = statesFor(country);
  const cityList = citiesFor(country, stateCode);
  const carrierList = carriersFor(country);

  const portNum = Number(port.trim());
  const cfg = {
    provider,
    scheme,
    host,
    port: Number.isFinite(portNum) ? portNum : 0,
    username,
    password,
    zone,
    country,
    state: stateCode,
    city,
    carrier,
    sessionMode,
    sessionId,
    sessionMinutes,
  };
  const builtUrl = buildGeoProxyUrl(cfg);
  const summary = geoSummaryLabel(cfg);
  const canAdd = builtUrl !== "" && username.trim() !== "" && !busy;

  const countryName = countryList.find((c) => c.code === country)?.name ?? "Any country";
  const stateName = stateList.find((s) => s.code === stateCode)?.name ?? "Any state / region";
  const carrierObj = carrierList.find((c) => c.slug === carrier);
  const lifetimeLabel = SESSION_LIFETIMES.find((l) => l.minutes === sessionMinutes)?.label ?? `${sessionMinutes} min`;

  const changeProvider = (next: ProxyProviderId) => {
    setProvider(next);
    const s = providerSpec(next);
    if (s.defaultHost) setHost(s.defaultHost);
    setPort(String(providerPort(next, scheme)));
  };

  // A port typed by hand stays; the provider's own one follows the protocol.
  const changeScheme = (next: ProxyScheme) => {
    if (port.trim() === String(providerPort(provider, scheme))) setPort(String(providerPort(provider, next)));
    setScheme(next);
  };

  const changeCountry = (next: string) => {
    setCountry(next);
    setStateCode("");
    setCity("");
    setCarrier("");
  };

  const changeState = (next: string) => {
    setStateCode(next);
    setCity("");
  };

  const addToPool = () => {
    if (!canAdd) return;
    setBusy(true);
    setError(undefined);
    void (async () => {
      try {
        const { added, duplicates } = await app.api.addPoolProxies([builtUrl]);
        await app.loadProxyPool();
        dismiss();
        if (added.length > 0) {
          app.notify(`${summary || "Geo proxy"} added to the pool and being checked`);
          app.checkPoolProxies(added);
        } else if (duplicates > 0) {
          app.notify("That exact proxy address is already in the pool");
        }
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
    })();
  };

  return (
    <Sheet open={true} onCancel={() => !busy && dismiss()}>
      <SheetLayout
        title="Proxy location builder"
        message="Pick the country, state, city, carrier/ISP, and sticky or static session from the menus below. Masq formats the SOCKS5/HTTP proxy URL and adds it to your pool — ready for profiles and Mobilerun phones (with Smart IP enabled)."
        width={580}
        actions={
          <>
            <Button
              disabled={builtUrl === "" || busy}
              onClick={() => void copyText(builtUrl).then(() => app.notify("Proxy address copied"), () => app.notify("Couldn't copy the proxy address.", true))}
            >
              Copy URL
            </Button>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind={sessionMode === "sticky" ? "secondary" : "primary"} keyboardShortcut={sessionMode === "sticky" ? undefined : "defaultAction"} onClick={addToPool} disabled={!canAdd}>
              {busy ? "Adding…" : "Add to Pool"}
            </Button>
          </>
        }
      >
        <Row label="Provider">
          <Dropdown<ProxyProviderId>
            title="Provider"
            value={provider}
            onChange={changeProvider}
            current={spec.name}
            width={300}
            options={PROXY_PROVIDERS.map((p) => ({ value: p.id, label: p.name }))}
          />
        </Row>
        <Row label="Protocol">
          <Dropdown<ProxyScheme>
            title="Protocol"
            value={scheme}
            onChange={changeScheme}
            current={scheme === "socks5" ? "SOCKS5 (recommended for Mobilerun)" : "HTTP"}
            width={300}
            options={[
              { value: "socks5", label: "SOCKS5 (recommended for Mobilerun)" },
              { value: "http", label: "HTTP" },
            ]}
          />
        </Row>
        <Row label="Country">
          <Dropdown<string>
            title="Country"
            value={country}
            onChange={changeCountry}
            current={country === "" ? "Any country" : `${countryFlag(country)} ${countryName}`}
            width={300}
            options={[
              { value: "", label: "Any country" },
              ...countryList.map((c) => ({ value: c.code, label: `${countryFlag(c.code)} ${c.name}` })),
            ]}
          />
        </Row>
        <Row label="State / Region">
          <Dropdown<string>
            title="State / Region"
            value={stateCode}
            onChange={changeState}
            disabled={country === "" || stateList.length === 0}
            current={stateCode === "" ? "Any state / region" : stateName}
            width={300}
            options={[
              { value: "", label: "Any state / region" },
              ...stateList.map((s) => ({ value: s.code, label: s.name })),
            ]}
          />
        </Row>
        {stateCode !== "" && !stateIsSent(provider, country) && (
          <div className="sheets-callout">{spec.name} targets states in the US only. Here the state just narrows the city list; pick a city to target it.</div>
        )}
        <Row label="City">
          <Dropdown<string>
            title="City"
            value={city}
            onChange={setCity}
            disabled={country === "" || cityList.length === 0}
            current={city === "" ? "Any city" : city}
            width={300}
            options={[
              { value: "", label: "Any city" },
              ...cityList.map((c) => ({ value: c, label: c })),
            ]}
          />
        </Row>
        <Row label="Carrier / ISP">
          <Dropdown<string>
            title="Carrier / ISP"
            value={carrier}
            onChange={setCarrier}
            disabled={country === "" || carrierList.length === 0}
            current={carrierObj ? (carrierObj.asn ? `${carrierObj.name} (AS${carrierObj.asn})` : carrierObj.name) : "Any carrier / ISP"}
            width={300}
            options={[
              { value: "", label: "Any carrier / ISP" },
              ...carrierList.map((c) => ({ value: c.slug, label: c.asn ? `${c.name} (AS${c.asn})` : c.name })),
            ]}
          />
        </Row>
        {carrier !== "" && provider === "iproyal" && (
          <div className="sheets-callout">IPRoyal offers carrier targeting only to verified accounts that have spent $1,000 or more.</div>
        )}
        <Row label="Session">
          <Dropdown<SessionMode>
            title="Session"
            value={sessionMode}
            onChange={setSessionMode}
            current={sessionMode === "sticky" ? "Sticky (keep same IP)" : sessionMode === "static" ? "Static / Dedicated (no session param)" : "Rotating (new IP per request)"}
            width={300}
            options={[
              { value: "sticky", label: "Sticky (keep same IP)" },
              { value: "static", label: "Static / Dedicated (no session param)" },
              { value: "rotating", label: "Rotating (new IP per request)" },
            ]}
          />
        </Row>
        {sessionMode === "sticky" && (
          <>
            <Row label="Sticky lifetime">
              <Dropdown<number>
                title="Sticky lifetime"
                value={sessionMinutes}
                onChange={setSessionMinutes}
                current={lifetimeLabel}
                width={300}
                options={SESSION_LIFETIMES.map((l) => ({ value: l.minutes, label: l.label }))}
              />
            </Row>
            <Row label="Session ID">
              <div className="px-geo-row">
                <Input value={sessionId} onChange={setSessionId} mono prompt="abc12345" aria-label="Session ID" width={205} />
                <Button small onClick={() => setSessionId(makeSessionId(8))}>
                  New ID
                </Button>
              </div>
            </Row>
          </>
        )}
        <Row label="Host & port">
          <div className="px-geo-row">
            <Input value={host} onChange={setHost} mono prompt="geo.iproyal.com" aria-label="Proxy host" width={215} />
            <Input value={port} onChange={setPort} mono inputMode="numeric" prompt="12321" aria-label="Proxy port" width={77} />
          </div>
        </Row>
        {provider === "brightdata" && (
          <Row label="Zone">
            <Input value={zone} onChange={setZone} mono prompt="residential" aria-label="Bright Data zone" width={300} />
          </Row>
        )}
        <Row label="Username">
          <Input value={username} onChange={setUsername} mono prompt={spec.userHint} aria-label="Proxy username" width={300} />
        </Row>
        <Row label="Password">
          <Input value={password} onChange={setPassword} mono prompt={spec.passHint} aria-label="Proxy password" width={300} />
        </Row>
        <div className="sheets-callout">{spec.note}</div>
        {builtUrl !== "" && (
          <div className="px-geo-preview mono" title={builtUrl}>
            <span className="px-geo-preview-url selectable">{builtUrl}</span>
          </div>
        )}
        {error !== undefined && <InlineNotice tone="error" text={error} />}
        {sessionMode === "sticky" ? (
          <GeoBatch cfg={cfg} name={summary} ready={canAdd} ids={ids} />
        ) : (
          <div className="sheets-callout">Choose a sticky session to make one tested proxy for each of several profiles.</div>
        )}
      </SheetLayout>
    </Sheet>
  );
}

function phoneDetail(p: AdbPhone): string {
  const how = p.wifi ? "over Wi-Fi" : "by cable";
  if (p.state === "device") return `${p.serial} · ${how}`;
  if (p.state === "unauthorized") return `${p.serial} · waiting for Allow on the phone`;
  if (p.state === "missing") return `${p.serial} · not connected now`;
  return `${p.serial} · ${p.state}`;
}

/** The phones adb sees, looked for when `on` and again on `reload`. */
function useAdbPhones(on: boolean) {
  const app = useApp();
  const [list, setList] = useState<AdbPhone[] | undefined>(undefined);
  const [steps, setSteps] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [round, setRound] = useState(0);
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => void (live.current = false);
  }, []);
  useEffect(() => {
    if (!on) return;
    setLoading(true);
    setError(undefined);
    void app.api
      .listAndroidPhones()
      .then((got) => {
        if (!live.current) return;
        setList(got.phones);
        setSteps(got.steps);
      })
      .catch((e) => live.current && setError(errorText(e)))
      .finally(() => live.current && setLoading(false));
  }, [on, round, app]);
  return { list, steps, error, loading, reload: () => setRound((r) => r + 1) };
}
