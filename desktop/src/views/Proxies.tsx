// The proxy pool: the proxies kept apart from any profile, each checked for whether it answers, its exit IP and
// country and how fast it is; a mobile proxy's change-IP link; and the sheets that add proxies and set that link.
// Profiles take proxies from here in the Change Proxy sheet ("Fill From Pool").
import { useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { useDismiss } from "./Sheets";
import { errorText, plural, proxyLabel, timeAgo } from "../kit/format";
import { countryFlag, freePoolProxies, type PoolProxy } from "../kit/models";
import { copyText } from "../native";
import {
  Button,
  EmptyState,
  Icon,
  InlineNotice,
  Input,
  Menu,
  Paint,
  Panel,
  Pill,
  ProgressView,
  Sheet,
  SheetLayout,
  Spacer,
  StackedField,
  TextArea,
  TopBar,
} from "../ui";
import "./ProfileList.css";
import "./Proxies.css";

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
  const checked = check ? timeAgo(check.at) : undefined;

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
          <span className="px-users" title={users.join(", ")}>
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
            { label: "Copy Address", icon: "doc.on.doc", action: () => void copyText(proxy.address).then(() => app.notify("Proxy address copied")) },
            { divider: true },
            { label: "Remove from Pool", icon: "trash", destructive: true, action: () => app.deletePoolProxies([proxy.id]) },
          ]}
        />
      </div>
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
