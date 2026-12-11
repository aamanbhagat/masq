// The proxy pool: the proxies kept apart from any profile, each checked for whether it answers, its exit IP and
// country and how fast it is; a mobile proxy's change-IP link; and the sheets that add proxies and set that link.
// Profiles take proxies from here in the Change Proxy sheet ("Fill From Pool"). Proxies on the person's Mobilerun
// account come in through Add from Mobilerun, or are made for one profile from its Network tab.
import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { useDismiss } from "./Sheets";
import { errorText, plural, proxyLabel, timeAgo } from "../kit/format";
import {
  countryFlag,
  freePoolProxies,
  mobilerunKindLabel,
  mobilerunProxyUsable,
  mobilerunStatusLabel,
  type MobilerunProxy,
  type MobilerunProxyKind,
  type PoolProxy,
} from "../kit/models";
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
  Row,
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
            <Button icon="globe" onClick={() => (app.sheet = { kind: "mobilerunProxies" })} title="Adds the proxies on your Mobilerun account, or makes a new one">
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
            {proxy.change_url !== "" && (
              <span className="px-mobile" title="Has a change-IP link">
                <Icon name="arrow.triangle.2.circlepath" size={10} />
              </span>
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
            proxy.change_url !== "" && { label: "Change IP", icon: "arrow.triangle.2.circlepath", action: () => app.changeProxyIp(proxy.id), disabled: busy },
            { label: proxy.change_url === "" ? "Add Change-IP Link…" : "Edit Change-IP Link…", icon: "link", action: () => (app.sheet = { kind: "proxyLink", id: proxy.id }) },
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

/** Sets or clears a mobile proxy's change-IP link. */
export function ProxyLinkSheet({ proxy }: { proxy: PoolProxy | undefined }) {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const [url, setUrl] = useState(proxy?.change_url ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  if (!proxy) return null;
  const label = proxyLabel(proxy.address);
  const changed = url.trim() !== proxy.change_url;

  const save = () => {
    setBusy(true);
    setError(undefined);
    void (async () => {
      try {
        await app.api.setProxyChangeUrl(proxy.id, url);
        await app.loadProxyPool();
        dismiss();
        app.notify(url.trim() === "" ? "Change-IP link removed" : "Change-IP link saved");
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
    })();
  };

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title={`Change-IP link for ${label?.host ?? "this proxy"}`}
        message="Mobile proxy providers give a link that moves the proxy to a new IP when it is opened. Masq opens it from this computer, waits for the proxy to come back, and checks it again."
        width={540}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={save} disabled={busy || !changed}>
              {busy ? "Saving…" : url.trim() === "" && proxy.change_url !== "" ? "Remove Link" : "Save Link"}
            </Button>
          </>
        }
      >
        <StackedField title="Link" hint="It usually carries your provider's key: keep it to yourself.">
          <Input value={url} onChange={setUrl} mono prompt="https://…" aria-label="Change-IP link" data-autofocus />
        </StackedField>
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
  const noKey = error?.includes("Add your Mobilerun API key") === true && all === undefined;

  useEffect(() => {
    let live = true;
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
            <div className="px-mr-list" role="list" aria-label="Mobilerun proxies">
              {all.map((p) => {
                const inPool = !!p.pool_id;
                const can = mobilerunProxyUsable(p) && !inPool;
                return (
                  <button key={p.id} type="button" role="listitem" className="px-mr-row" disabled={!can || busy} aria-pressed={ticked.has(p.id)} onClick={() => toggle(p.id)}>
                    <Tick on={ticked.has(p.id) || inPool} />
                    <span className="px-mr-lines">
                      <span>{mobilerunPlace(p)}</span>
                      <span className="px-mr-sub mono">
                        {p.username} · {p.host}:{p.port}
                      </span>
                    </span>
                    <span className="px-mr-state">{inPool ? "In the pool" : mobilerunStatusLabel(p.status)}</span>
                  </button>
                );
              })}
            </div>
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
    return () => {
      shown.current = false;
    };
  }, [phones]);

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
          const created = await app.api.createMobilerunProxy(country, kind);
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
        <Row label="Country">
          <Dropdown<string>
            title="Country"
            value={country}
            onChange={setCountry}
            disabled={fixed}
            current={country === "" ? (phones.countries === undefined ? "Loading…" : "Choose a country") : `${countryFlag(country)} ${countryName(country)}`}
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
