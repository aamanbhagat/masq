// Port of MasqUI/Sheets.swift: the sheets over the main window (clear data, proxies, create several, groups, sync)
// and the bar shown while a sync runs.
//
// Each sheet renders its own kit `Sheet` (open, with Escape closing it when no button takes Escape), so the main
// window only mounts the one `app.sheet` names. Swift's `dismiss()` is `app.sheet = undefined`.
import { useRef, useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { commitEditing } from "../app/AppModel";
import { errorText, plural } from "../kit/format";
import { countryFlag, engineCases, engineFamily, engineName, freePoolProxies, tagColors, type BulkSpec, type Engine, type ClearCategory, type Profile, type ProfileGroup, type SyncState } from "../kit/models";
import {
  Check,
  Button,
  ControlSize,
  Disabled,
  Dropdown,
  Explained,
  Icon,
  InlineNotice,
  Input,
  Panel,
  Paint,
  RadioRow,
  Row,
  Sheet,
  SheetLayout,
  Spacer,
  StackedField,
  Segmented,
  Swatches,
  Switch,
  TextArea,
  Alert,
  Chip,
  Menu,
} from "../ui";
import "./Sheets.css";

const clearChoices: { key: ClearCategory; label: string; hint: string }[] = [
  { key: "history", label: "Browsing history", hint: "Visited pages, typed addresses, shortcuts and site icons." },
  { key: "cookies", label: "Cookies and site data", hint: "Signs you out of sites. Includes local storage, IndexedDB and service workers." },
  { key: "cache", label: "Cached images and files", hint: "Frees disk space. Sites load a little slower the first time." },
  { key: "passwords", label: "Passwords and autofill", hint: "Passwords, addresses and form entries saved in the browser." },
  { key: "session", label: "Saved tabs and preview", hint: "The tabs that would reopen and the last screenshot." },
];

/** Lines of text with something on them, trimmed (Swift's split on newlines, trimmed, empties dropped). */
function lines(text: string): string[] {
  return text
    .split(/\r\n|\r|\n|\u2028|\u2029|\u0085/)
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

const proxyPlaceholder = "socks5://user:pass@host:1080\nhttp://user:pass@host:8080";

/** Swift's `dismiss()`: closes the sheet it is called in, and no other. An answer that arrives late, after the
 *  sheet was cancelled, must not close whichever sheet has been opened since. */
export function useDismiss(): () => void {
  const app = useApp();
  const mine = useRef(app.sheet);
  return () => {
    if (app.sheet === mine.current) app.sheet = undefined;
  };
}

/** Chooses what browsing data to remove from some profiles, then asks once more before removing it. */
export function ClearDataSheet({ profiles }: { profiles: Profile[] }) {
  useStore();
  const app = useApp();
  const [chosen, setChosen] = useState<Set<ClearCategory>>(() => new Set<ClearCategory>(["history", "cache"]));
  const [everything, setEverything] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const dismiss = useDismiss();

  const who = profiles.length === 1 ? `“${profiles[0].name}”` : `${profiles.length} profiles`;
  const anyRunning = profiles.some((p) => app.isActive(p.id));

  const clear = () => {
    setBusy(true);
    const categories: ClearCategory[] = everything ? ["everything"] : clearChoices.map((c) => c.key).filter((k) => chosen.has(k));
    void (async () => {
      try {
        const n = await app.api.clearData(
          profiles.map((p) => p.id),
          categories,
        );
        app.notify(`Cleared ${who}: ${plural(n, "item")} removed`);
        dismiss();
      } catch (e) {
        app.notify(errorText(e), true);
        setBusy(false);
      }
    })();
  };

  const removal = (text: string, key: string) => (
    <div key={key} className="sheets-removal">
      <span style={{ color: Paint.bad }}>
        <Icon name="minus.circle.fill" />
      </span>
      <span>{text}</span>
    </div>
  );

  return (
    <Sheet open={true} onCancel={confirming ? undefined : dismiss}>
      <SheetLayout
        title="Clear history and data"
        message={`From ${who}`}
        width={480}
        actions={
          <>
            <Spacer />
            {confirming ? (
              <>
                <Button key="back" autoFocus onClick={() => setConfirming(false)} disabled={busy}>
                  Back
                </Button>
                <Button key="clear" kind="primary" destructive onClick={clear} disabled={busy}>
                  {busy ? "Clearing…" : anyRunning ? "Close and Clear" : "Clear Data"}
                </Button>
              </>
            ) : (
              <>
                <Button key="cancel" keyboardShortcut="cancelAction" onClick={dismiss}>
                  Cancel
                </Button>
                <Button key="review" kind="primary" keyboardShortcut="defaultAction" onClick={() => setConfirming(true)} disabled={!everything && chosen.size === 0}>
                  Review…
                </Button>
              </>
            )}
          </>
        }
      >
        {confirming ? (
          <>
            <div>This permanently removes:</div>
            <div className="sheets-removals">
              {everything
                ? removal("All browser data. The fingerprint seed, proxy and settings stay.", "everything")
                : clearChoices.filter((c) => chosen.has(c.key)).map((c) => removal(c.label, c.key))}
            </div>
            {anyRunning && <InlineNotice tone="caution" text="Open profiles close first." />}
            {!everything && chosen.has("history") && profiles.some((p) => p.engine === "aliasmode-firefox") && (
              <InlineNotice tone="caution" text="Firefox keeps bookmarks with its history, so Firefox profiles lose their bookmarks too." />
            )}
            <div className="sheets-callout">This can't be undone. To keep your logins, export cookies from the Data tab first.</div>
          </>
        ) : (
          <>
            {clearChoices.map((c) => (
              <Switch
                key={c.key}
                checked={everything || chosen.has(c.key)}
                onChange={(on) => {
                  const next = new Set(chosen);
                  if (on) next.add(c.key);
                  else next.delete(c.key);
                  setChosen(next);
                }}
                disabled={everything}
              >
                {c.label}
                {c.hint}
              </Switch>
            ))}
            <div className="sheets-line" />
            <Switch checked={everything} onChange={setEverything}>
              {"Reset everything"}
              {"Deletes all browser data, as if the profile were new. The seed, proxy and settings stay."}
            </Switch>
          </>
        )}
      </SheetLayout>
    </Sheet>
  );
}

/** Changes the proxy of the ticked profiles without opening each one. */
export function ProxySheet({ profiles }: { profiles: Profile[] }) {
  useStore();
  const app = useApp();
  const one = profiles.length === 1;
  // Swift's onAppear: one profile starts with its own address in the field.
  const [text, setText] = useState(() => (one ? profiles[0].proxy : ""));
  const [short, setShort] = useState<string | undefined>(undefined);
  const [started] = useState(() => (one ? profiles[0].proxy.trim() : ""));
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const dismiss = useDismiss();

  const [filled, setFilled] = useState(false);
  const [checkChoice, setCheckChoice] = useState<boolean | undefined>(undefined);
  const list = lines(text);
  const ids = profiles.map((p) => p.id);
  const checkAfter = !one && list.length > 0 && (checkChoice ?? filled);
  const free = freePoolProxies(app.proxyPool, ids);
  const countries = [...new Set(free.map((p) => p.check?.country).filter((c): c is string => !!c))].sort();

  /** Puts working pool proxies nobody else uses in the field, one per profile (the fastest first). */
  const fillFromPool = (country?: string) => {
    const got = freePoolProxies(app.proxyPool, ids, country).slice(0, profiles.length).map((p) => p.address);
    setText(got.join("\n"));
    setFilled(true);
    setShort(
      got.length < profiles.length
        ? `The pool has only ${plural(got.length, "free working proxy", "free working proxies")}${country ? ` in ${country}` : ""}, so some profiles would share one.`
        : undefined,
    );
  };

  const save = () => {
    setBusy(true);
    setError(undefined);
    // One address each, in the order the profiles are listed, going round again when there are fewer addresses.
    const proxies = profiles.map((p, i) => ({ id: p.id, proxy: list.length === 0 ? "" : list[i % list.length] }));
    const done =
      list.length === 0 ? `Proxy removed from “${profiles[0].name}”` : one ? `Proxy changed for “${profiles[0].name}”` : `Proxy changed for ${profiles.length} profiles`;
    void (async () => {
      try {
        await app.setProxies(proxies, done);
        dismiss();
        if (checkAfter) app.checkProfiles(ids);
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
    })();
  };

  // Emptying the field is only a choice for one profile, whose address was there to delete. For several, an
  // empty field is where the sheet starts, and Return must not send them all out without a proxy.
  const changed = text.trim() !== started && (one || list.length > 0);
  const names = profiles.map((p) => p.name).join(", ");
  const footer =
    list.length === 0
      ? "One address per line: the first goes to the first profile, and so on. With fewer addresses than profiles they are shared in turn."
      : list.length >= profiles.length
        ? `Each profile gets its own address, in the order they are listed${list.length > profiles.length ? `; the last ${list.length - profiles.length === 1 ? "one isn't" : `${list.length - profiles.length} aren't`} used` : ""}.`
        : list.length === 1
          ? `All ${profiles.length} profiles get this address.`
          : `${list.length} addresses shared in turn by ${profiles.length} profiles.`;

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title={one ? `Proxy for “${profiles[0].name}”` : `Proxy for ${profiles.length} profiles`}
        message={one ? "All of this profile's traffic goes through it. Leave empty to connect directly." : "All of each profile's traffic goes through its proxy."}
        width={540}
        actions={
          <>
            {app.proxyPool.length > 0 && (
              <Menu
                icon="network"
                disabled={busy || free.length === 0}
                title={free.length === 0 ? "The pool has no working proxy that another profile isn't using. Check them on the Proxies page." : "Working proxies from the pool that no other profile uses"}
                items={[
                  { label: `Any country (${free.length})`, action: () => fillFromPool() },
                  countries.length > 0 && { divider: true },
                  ...countries.map((c) => ({
                    label: `${countryFlag(c)} ${c} (${free.filter((p) => p.check?.country === c).length})`,
                    action: () => fillFromPool(c),
                  })),
                ]}
              >
                Fill From Pool
              </Menu>
            )}
            <Button icon="globe" disabled={busy} title="Make sticky sessions for a country and city, test them, and give each profile its own" onClick={() => (app.sheet = { kind: "geoProxy", ids })}>
              By Location…
            </Button>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={save} disabled={busy || !changed}>
              {busy ? "Saving…" : list.length === 0 && one && started !== "" ? "Remove Proxy" : one ? "Change Proxy" : `Change ${profiles.length} Proxies`}
            </Button>
          </>
        }
      >
        {one ? (
          // One line, so Return saves it.
          <StackedField title="Proxy address" hint="socks5://user:pass@host:port or http://user:pass@host:port">
            <Input value={text} onChange={setText} mono prompt="socks5://user:pass@host:port" aria-label="Proxy address" data-autofocus />
          </StackedField>
        ) : (
          <>
            {list.length > 0 && (
              <Check checked={checkAfter} onChange={setCheckChoice}>
                Check these profiles afterwards (IP, time zone, WebRTC, DNS)
              </Check>
            )}
            <Panel footer={footer}>
              <TextArea value={text} onChange={setText} mono height={110} placeholder={proxyPlaceholder} aria-label="Proxy addresses" data-autofocus />
            </Panel>
            <div className="sheets-callout sheets-clamp2" aria-label={`Profiles, in order: ${names}`}>
              {names}
            </div>
          </>
        )}
        {short !== undefined && <InlineNotice tone="caution" text={short} />}
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
  );
}

/** A whole number from 0 to `max` in a small field. What is typed shows as it is until the field lets go of the
 *  keyboard; the number is what it means, so the field can be emptied on the way to a new one. */
function CountField({ value, onChange, max = 500, label }: { value: number; onChange: (n: number) => void; max?: number; label: string }) {
  const [text, setText] = useState(String(value));
  // A count set from outside (a pasted proxy list, a change of browser) shows at once.
  const shown = Number.parseInt(text, 10);
  const display = (Number.isNaN(shown) ? 0 : Math.min(max, Math.max(0, shown))) === value ? text : String(value);
  return (
    <Input
      value={display}
      type="number"
      width={80}
      aria-label={label}
      onChange={(v) => {
        const n = Number.parseInt(v, 10);
        const c = Math.min(max, Math.max(0, Number.isNaN(n) ? 0 : n));
        setText(!Number.isNaN(n) && c !== n ? String(c) : v);
        onChange(c);
      }}
      onBlur={() => setText(String(value))}
    />
  );
}

type BulkBrowser = Engine | "mix";
type BulkProxies = "each" | "same";

/** Makes many profiles in one go: on one browser or a mix, with a proxy each, one proxy for all, or none. */
export function BulkCreateSheet() {
  useStore();
  const app = useApp();
  const [prefix, setPrefix] = useState("Profile");
  const [count, setCount] = useState(5);
  const [browser, setBrowser] = useState<BulkBrowser>("cloak");
  const [mix, setMix] = useState<Partial<Record<Engine, number>>>({});
  const [proxyMode, setProxyMode] = useState<BulkProxies>("each");
  const [proxies, setProxies] = useState("");
  const [oneProxy, setOneProxy] = useState("");
  const [groupId, setGroupId] = useState<string | undefined>(undefined);
  const [useTemplate, setUseTemplate] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const dismiss = useDismiss();

  const template = app.template;
  // Engines this computer can't run (Settings, Browsers) are not offered.
  const engines = engineCases.filter((e) => app.engines[e]?.supported !== false);
  const split = engines.map((e) => ({ engine: e, count: mix[e] ?? 0 }));
  const total = browser === "mix" ? split.reduce((n, e) => n + e.count, 0) : count;
  const proxyList = proxyMode === "same" ? (oneProxy.trim() === "" ? [] : [oneProxy.trim()]) : lines(proxies);
  const [checkChoice, setCheckChoice] = useState<boolean | undefined>(undefined);
  const checkAfter = checkChoice ?? proxyList.length > 0;

  const chooseBrowser = (b: BulkBrowser) => {
    if (b === browser) return;
    if (b === "mix") setMix(browser === "mix" ? mix : { [browser]: count });
    else if (browser === "mix" && total > 0) setCount(Math.min(500, total));
    setBrowser(b);
  };

  const create = () => {
    commitEditing(); // a count field takes what was typed only once it lets go of the keyboard
    setBusy(true);
    const spec: BulkSpec = {
      count: total,
      name_prefix: prefix,
      proxies: proxyList,
      engines: browser === "mix" ? split.filter((e) => e.count > 0) : [{ engine: browser, count: total }],
    };
    if (groupId !== undefined) spec.group_id = groupId;
    if (useTemplate && template) spec.template_id = template.id;
    void (async () => {
      try {
        const made = await app.api.bulkCreate(spec);
        app.keepProfiles(made);
        void app.attempt(() => app.loadProxyPool()); // which profiles use each proxy
        app.notify(`Created ${plural(made.length, "profile")}`);
        dismiss();
        if (checkAfter) app.checkProfiles(made.map((p) => p.id));
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
    })();
  };

  const name = prefix.trim() === "" ? "Profile" : prefix.trim();

  // "Profile 1–6 on CloakBrowser, 7–10 on Clearcote": which numbers each engine gets, in the order they are made.
  let next = 1;
  const ranges = split
    .filter((e) => e.count > 0)
    .map((e) => {
      const first = next;
      next += e.count;
      return `${e.count === 1 ? first : `${first}–${next - 1}`} on ${engineName(e.engine)}`;
    });
  const mixFooter = total === 0 ? "Set how many profiles each browser gets." : `${name} ${ranges.join(", ")}. ${plural(total, "profile")} in all.`;

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title="Create several profiles"
        message="Each one gets its own fingerprint seed."
        width={540}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={create} disabled={busy || total < 1}>
              {busy ? "Creating…" : `Create ${plural(total, "Profile")}`}
            </Button>
          </>
        }
      >
        <Panel>
          <Row label={<Explained title="Name" hint={`Named ${name} 1, ${name} 2 and so on.`} />}>
            <Input value={prefix} onChange={setPrefix} width={220} aria-label="Name" />
          </Row>
          {browser === "mix" ? (
            <Row label={<Explained title="How many" hint="The browser counts below add up to this." />}>
              <Input value={total} type="number" width={80} aria-label="How many" disabled />
            </Row>
          ) : (
            <Row label="How many">
              <CountField value={count} onChange={setCount} label="How many" />
            </Row>
          )}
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
          {template && (
            <Switch
              checked={useTemplate}
              onChange={(on) => {
                setUseTemplate(on);
                if (on && browser !== "mix" && engines.includes(template.engine)) setBrowser(template.engine);
              }}
            >
              <Explained title={`Copy settings from “${template.name}”`} hint="Hardware, behavior, compatibility, extensions and start pages. Seeds are always new." />
            </Switch>
          )}
        </Panel>
        <Check checked={checkAfter} onChange={setCheckChoice}>
          Check the new profiles afterwards (IP, time zone, WebRTC, DNS)
        </Check>
        <Panel title="Browser" footer={browser === "mix" ? mixFooter : undefined}>
          <Row label={<Explained title="Engine" hint={browser === "mix" ? "Profiles are numbered in this order." : "Every profile runs on this browser."} />}>
            <Dropdown<BulkBrowser>
              title="Browser"
              value={browser}
              onChange={chooseBrowser}
              current={browser === "mix" ? "Mix of browsers" : engineName(browser)}
              width={220}
              options={[...engines.map((e) => ({ value: e as BulkBrowser, label: engineName(e) })), { divider: true }, { value: "mix", label: "Mix of browsers" }]}
            />
          </Row>
          {browser === "mix" &&
            engines.map((e) => (
              <Row key={e} label={<Explained title={engineName(e)} hint={engineFamily(e)} />}>
                <CountField value={mix[e] ?? 0} onChange={(n) => setMix({ ...mix, [e]: n })} label={`${engineName(e)} profiles`} />
              </Row>
            ))}
        </Panel>
        <Panel
          title="Proxies (optional)"
          note={
            <Segmented<BulkProxies>
              value={proxyMode}
              onChange={setProxyMode}
              aria-label="Proxies"
              options={[
                { value: "each", label: "One per profile" },
                { value: "same", label: "Same for all" },
              ]}
            />
          }
          footer={
            proxyMode === "same"
              ? oneProxy.trim() === "" || total < 2
                ? "Every profile uses this one proxy."
                : `All ${total} profiles use this proxy.`
              : proxyList.length === 0
                ? `One per line.${browser === "mix" ? "" : " Paste a list and the count follows it."}`
                : `${proxyList.length} prox${proxyList.length === 1 ? "y" : "ies"}. One per profile, in order, repeating if there are more profiles than proxies.`
          }
        >
          {proxyMode === "same" ? (
            <Input value={oneProxy} onChange={setOneProxy} mono placeholder="socks5://user:pass@host:1080" aria-label="Proxy for every profile" />
          ) : (
            <TextArea
              value={proxies}
              onChange={(v) => {
                setProxies(v);
                const l = lines(v);
                // With a mix, the counts per browser say how many; a list only hands out its proxies.
                if (l.length > 0 && browser !== "mix") setCount(Math.min(500, l.length));
              }}
              mono
              height={96}
              placeholder={proxyPlaceholder}
              aria-label="Proxies"
            />
          )}
        </Panel>
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
  );
}

/** Makes a group, or renames, recolours or deletes one. */
export function GroupSheet({ group }: { group?: ProfileGroup }) {
  useStore();
  const app = useApp();
  const [name, setName] = useState(() => group?.name ?? "");
  const [color, setColor] = useState(() => group?.color ?? tagColors[0]);
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // Saving or deleting: a second Return while the first is on its way made a second group of the same name.
  const [busy, setBusy] = useState(false);
  const dismiss = useDismiss();

  const save = () => {
    if (busy) return;
    if (name.trim() === "") {
      setError("Give the group a name.");
      return;
    }
    setBusy(true);
    void (async () => {
      try {
        await app.api.saveGroup(group?.id, name, color);
        await app.reload();
        dismiss();
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
    })();
  };

  const remove = () => {
    if (!group || busy) return;
    setBusy(true);
    void (async () => {
      try {
        await app.api.deleteGroup(group.id);
        if (app.sidebar.kind === "group" && app.sidebar.id === group.id) app.sidebar = { kind: "all" };
        await app.reload();
        dismiss();
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
    })();
  };

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title={group === undefined ? "New group" : "Edit group"}
        width={400}
        actions={
          <>
            {group !== undefined && (
              <Button destructive onClick={() => setConfirmingDelete(true)} disabled={busy}>
                Delete Group…
              </Button>
            )}
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={save} disabled={busy}>
              {group === undefined ? "Create Group" : "Save Group"}
            </Button>
          </>
        }
      >
        <Input
          value={name}
          onChange={(v) => {
            setName(v);
            setError(undefined);
          }}
          onCommit={save}
          prompt="Client, project or platform"
          aria-label="Name"
        />
        <Row label="Color">
          <Swatches color={color} onChange={setColor} size={20} />
        </Row>
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
      <Alert
        open={confirmingDelete}
        title={`Delete “${group?.name ?? ""}”?`}
        message="Its profiles become ungrouped."
        buttons={[
          { label: "Delete Group", role: "destructive", action: remove },
          { label: "Keep Group", role: "cancel" },
        ]}
        onClose={() => setConfirmingDelete(false)}
      />
    </Sheet>
  );
}

// MARK: Sync

/** Chooses the main window for a new sync. */
export function SyncSheet({ selected }: { selected: Profile[] }) {
  useStore();
  const app = useApp();
  /** Every engine takes part, AliasMode Firefox too. */
  const profiles = selected;
  const [leader, setLeader] = useState(() => profiles[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const dismiss = useDismiss();

  const start = () => {
    setBusy(true);
    void (async () => {
      try {
        const errors = await app.api.syncStart(
          leader,
          profiles.map((p) => p.id).filter((id) => id !== leader),
        );
        const joined = profiles.length - 1 - errors.length;
        const lines = [`Synchronizing ${plural(joined, "profile")} with ${app.name(leader)}.`, ...errors.map((e) => `${app.name(e.id)}: ${e.error}`)];
        app.notify(lines.join("\n"), errors.length > 0);
        dismiss();
      } catch (e) {
        app.notify(errorText(e), true);
        setBusy(false);
      }
    })();
  };

  /** Masq can't resize a Firefox window: a follower on it keeps its own size and the main window's points are scaled to it. */
  const firefoxFollowing = profiles.some((p) => p.id !== leader && p.engine === "aliasmode-firefox");
  const closed = profiles.filter((p) => !app.isActive(p.id));
  const cloakToOpen = closed.filter((p) => p.engine === "cloak").length;
  const clearcoteToOpen = closed.filter((p) => p.engine === "clearcote").length;
  const cc = app.clearcoteKeys;
  const keys = app.keys;

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title={`Synchronize ${plural(profiles.length, "profile")}`}
        message="Everything you do in the main window is repeated in the others: clicks, typing, scrolling, tabs and addresses."
        width={500}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={start} disabled={busy || profiles.length < 2}>
              {busy ? "Opening Profiles…" : "Start Sync"}
            </Button>
          </>
        }
      >
        <div className="sheets-leaders" role="radiogroup" aria-label="Main window">
          <div className="sheets-leaders-title">Main window</div>
          {profiles.map((p) => (
            <RadioRow
              key={p.id}
              on={leader === p.id}
              title={p.name}
              detail={leader === p.id ? "You act here" : app.isActive(p.id) ? "Open, follows" : "Opens, follows"}
              onClick={() => setLeader(p.id)}
            />
          ))}
        </div>
        {cc !== undefined && clearcoteToOpen > cc.free && (
          <InlineNotice
            tone="caution"
            text={`${plural(clearcoteToOpen, "Clearcote profile")} ${clearcoteToOpen === 1 ? "needs" : "need"} to open, but only ${cc.free} Clearcote seat${cc.free === 1 ? " is" : "s are"} free. The ones without one won't join.`}
          />
        )}
        {keys !== undefined && cloakToOpen > keys.free && (
          <InlineNotice
            tone="caution"
            text={`${plural(cloakToOpen, "CloakBrowser profile")} ${cloakToOpen === 1 ? "needs" : "need"} to open, but only ${keys.free} license key${keys.free === 1 ? " is" : "s are"} free. The ones without a key won't join.`}
          />
        )}
        <div className="sheets-callout">
          {firefoxFollowing
            ? "The other windows are resized to match the main one, except AliasMode Firefox windows, which keep their own size: clicks there still find the same button or link, and other points are scaled to the window. "
            : "The other windows are resized to match the main one. "}
          Identical actions at the same moment on the same site can link these profiles to each other, so use sync for tasks where that doesn't matter.
        </div>
      </SheetLayout>
    </Sheet>
  );
}

/** Shown while a sync runs: who leads, who follows, and the controls. */
export function SyncBar({ state }: { state: SyncState }) {
  useStore();
  const app = useApp();
  const [busy, setBusy] = useState(false);

  const act = (done: string | undefined, work: () => Promise<{ id: string; error: string }[]>) => {
    setBusy(true);
    void (async () => {
      try {
        const errors = await work();
        if (errors.length > 0) app.notify(errors.map((e) => `${app.name(e.id)}: ${e.error}`).join("\n"), true);
        else if (done !== undefined) app.notify(done);
      } catch (e) {
        app.notify(errorText(e), true);
      }
      setBusy(false);
    })();
  };

  const active = state.followers.filter((f) => f.active).length;

  return (
    <ControlSize small>
      <div className="sheets-syncbar" role="group" aria-label="Synchronization">
        <Disabled when={busy} className="sheets-syncbar-group">
          <span className="sheets-syncbar-wave" style={{ color: Paint.accentText }}>
            <Icon name="dot.radiowaves.left.and.right" />
          </span>
          <span className="sheets-syncbar-text">
            Mirroring <b>{app.profile(state.leader)?.name ?? "the main window"}</b> into {active} of {state.followers.length}
          </span>
          <div className="sheets-syncbar-chips">
            {state.followers.map((f) => (
              <Chip
                key={f.id}
                checked={f.active}
                onChange={(on) =>
                  act(undefined, async () => {
                    await app.api.syncSetFollower(f.id, on);
                    return [];
                  })
                }
                title={f.active ? `Pause mirroring into ${app.name(f.id)}` : `Resume mirroring into ${app.name(f.id)}`}
              >
                <span className="sheets-chip-label">
                  <Icon name={f.active ? "link" : "pause"} />
                  {f.active ? app.name(f.id) : `${app.name(f.id)}, paused`}
                </span>
              </Chip>
            ))}
          </div>
          <Button icon="arrow.triangle.2.circlepath" title="Open the same tabs and pages as the main window" onClick={() => act("Followers now match the main window", () => app.api.syncAlign())}>
            Match Main Window
          </Button>
          <Button
            icon="stop.fill"
            onClick={() =>
              act("Sync stopped. All profiles stay open.", async () => {
                await app.api.syncStop();
                return [];
              })
            }
          >
            Stop Sync
          </Button>
        </Disabled>
      </div>
    </ControlSize>
  );
}
