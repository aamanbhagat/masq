import { ReactNode, useEffect, useId, useState } from "react";
import { Check as CheckIcon, Copy, Eye, EyeOff, KeyRound, Plus, RefreshCw, X } from "lucide-react";
import { api, ClearCategory, Group, KeyStatus, maskKey, Profile, RuntimeInfo, Settings, StatusInfo, TAG_COLORS, warmupApi } from "../api";
import { RulesNote, WarmupOptions } from "./Warmup";
import { EngineSettings } from "./Engines";
import { Button, Group as Block, IconButton, inputCls, selectCls, monoCls, Modal, Notice, Row, SwitchRow } from "./ui";

function CheckRow({ label, hint, checked, onChange, disabled }: {
  label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean;
}) {
  const id = useId();
  return (
    <label htmlFor={id} className={`flex items-start gap-3 px-4 py-2.5 ${disabled ? "opacity-50" : ""}`}>
      <input id={id} type="checkbox" className="check mt-[2px] shrink-0" checked={checked} disabled={disabled}
        onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="block text-md text-text">{label}</span>
        {hint && <span className="block text-sm text-muted">{hint}</span>}
      </span>
    </label>
  );
}

const ErrorLine = ({ children }: { children: ReactNode }) => <Notice tone="error">{children}</Notice>;

/* ---------- clear data ---------- */

const CATEGORIES: { key: ClearCategory; label: string; hint: string }[] = [
  { key: "history", label: "Browsing history", hint: "Visited pages, typed addresses, shortcuts and site icons." },
  { key: "cookies", label: "Cookies and site data", hint: "Signs you out of sites. Includes local storage, IndexedDB and service workers." },
  { key: "cache", label: "Cached images and files", hint: "Frees disk space. Sites load a little slower the first time." },
  { key: "passwords", label: "Passwords and autofill", hint: "Passwords, addresses and form entries saved in the browser." },
  { key: "session", label: "Saved tabs and preview", hint: "The tabs that would reopen and the last screenshot." },
];

export function ClearDataDialog({ profiles, anyRunning, onClose, onDone }: {
  profiles: Profile[]; anyRunning: boolean; onClose: () => void; onDone: (msg: string, error?: boolean) => void;
}) {
  const [cats, setCats] = useState<ClearCategory[]>(["history", "cache"]);
  const [everything, setEverything] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const chosen: ClearCategory[] = everything ? ["everything"] : cats;
  const who = profiles.length === 1 ? `“${profiles[0].name}”` : `${profiles.length} profiles`;
  const labels = everything ? ["All browser data. The fingerprint seed, proxy and settings stay."]
    : CATEGORIES.filter((c) => cats.includes(c.key)).map((c) => c.label);

  const run = async () => {
    setBusy(true);
    try {
      const n = await api.clearData(profiles.map((p) => p.id), chosen);
      onDone(`Cleared ${who}: ${n} item${n === 1 ? "" : "s"} removed`);
      onClose();
    } catch (e) {
      onDone(String(e), true);
      setBusy(false);
    }
  };

  return (
    <Modal title="Clear history and data" description={`From ${who}`} onClose={onClose} width={500} footer={confirming ? (
      <>
        <Button kind="ghost" onClick={() => setConfirming(false)} disabled={busy}>Back</Button>
        <Button kind="danger" onClick={run} disabled={busy}>{busy ? "Clearing…" : anyRunning ? "Close and clear" : "Clear data"}</Button>
      </>
    ) : (
      <>
        <Button kind="ghost" onClick={onClose}>Cancel</Button>
        <Button kind="primary" disabled={chosen.length === 0} onClick={() => setConfirming(true)}>Review</Button>
      </>
    )}>
      {confirming ? (
        <div className="space-y-3 text-md">
          <p className="text-soft">This permanently removes:</p>
          <ul className="space-y-1.5 rounded-[10px] border border-rule bg-ink/40 px-4 py-3">
            {labels.map((l) => <li key={l} className="flex gap-2"><span className="text-stop">–</span>{l}</li>)}
          </ul>
          {anyRunning && <Notice tone="caution">Open profiles close first.</Notice>}
          {!everything && cats.includes("history") && profiles.some((p) => p.engine === "aliasmode-firefox") && (
            <Notice tone="caution">Firefox keeps bookmarks with its history, so Firefox profiles lose their bookmarks too.</Notice>
          )}
          <p className="text-base text-muted">This can't be undone. To keep your logins, export cookies from the Data tab first.</p>
        </div>
      ) : (
        <>
          <div className="divide-y divide-rule/70 rounded-[10px] border border-rule bg-ink/30">
            {CATEGORIES.map((c) => (
              <CheckRow key={c.key} disabled={everything} label={c.label} hint={c.hint} checked={everything || cats.includes(c.key)}
                onChange={(v) => setCats((s) => (v ? [...s, c.key] : s.filter((x) => x !== c.key)))} />
            ))}
          </div>
          <div className="rounded-[10px] border border-stop/30 bg-stop/[0.06]">
            <CheckRow checked={everything} onChange={setEverything} label="Reset everything"
              hint="Deletes all browser data, as if the profile were new. The fingerprint seed, proxy and settings stay." />
          </div>
        </>
      )}
    </Modal>
  );
}

/* ---------- bulk create ---------- */

export function BulkCreateDialog({ groups, template, onClose, onCreated }: {
  groups: Group[]; template: Profile | null; onClose: () => void; onCreated: (ps: Profile[]) => void;
}) {
  const [prefix, setPrefix] = useState("Profile");
  const [count, setCount] = useState(5);
  const [proxies, setProxies] = useState("");
  const [groupId, setGroupId] = useState<string>("");
  const [useTemplate, setUseTemplate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const proxyList = proxies.split("\n").map((l) => l.trim()).filter(Boolean);
  const name = prefix.trim() || "Profile";

  const create = async () => {
    setBusy(true);
    try {
      const ps = await api.bulkCreate({
        count, name_prefix: prefix, proxies: proxyList, group_id: groupId || null,
        template_id: useTemplate && template ? template.id : null,
      });
      onCreated(ps);
      onClose();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <Modal width={560} title="Create several profiles" description="Each one gets its own fingerprint seed." onClose={onClose} footer={
      <>
        <Button kind="ghost" onClick={onClose}>Cancel</Button>
        <Button kind="primary" onClick={create} disabled={busy || count < 1}>{busy ? "Creating…" : `Create ${count} profile${count === 1 ? "" : "s"}`}</Button>
      </>
    }>
      <div className="grid grid-cols-[1fr_110px] gap-3">
        <label className="block space-y-1.5">
          <span className="block text-md">Name</span>
          <input className={inputCls} value={prefix} onChange={(e) => setPrefix(e.target.value)} />
          <span className="block text-sm text-muted">Named {name} 1, {name} 2 and so on.</span>
        </label>
        <label className="block space-y-1.5">
          <span className="block text-md">How many</span>
          <input className={inputCls} type="number" min={1} max={500} value={count}
            onChange={(e) => setCount(Math.max(0, Math.min(500, Number(e.target.value) || 0)))} />
        </label>
      </div>
      <label className="block space-y-1.5">
        <span className="block text-md">Proxies <span className="text-muted">(optional)</span></span>
        <textarea className={`${inputCls} min-h-28 ${monoCls}`} spellCheck={false} value={proxies}
          placeholder={"socks5://user:pass@host:1080\nhttp://user:pass@host:8080"}
          onChange={(e) => {
            setProxies(e.target.value);
            const n = e.target.value.split("\n").filter((l) => l.trim()).length;
            if (n > 0) setCount(Math.min(500, n));
          }} />
        <span className="block text-sm text-muted">
          {proxyList.length
            ? `${proxyList.length} prox${proxyList.length === 1 ? "y" : "ies"}. One per profile, in order, repeating if there are more profiles than proxies.`
            : "One per line. Paste a list and the count follows it."}
        </span>
      </label>
      <label className="block space-y-1.5">
        <span className="block text-md">Group</span>
        <select className={inputCls} value={groupId} onChange={(e) => setGroupId(e.target.value)}>
          <option value="">Ungrouped</option>
          {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
      </label>
      {template && (
        <div className="rounded-[10px] border border-rule bg-ink/30">
          <CheckRow checked={useTemplate} onChange={setUseTemplate} label={`Copy settings from “${template.name}”`}
            hint="Hardware, behavior, compatibility, extensions and start pages. Seeds are always new." />
        </div>
      )}
      {error && <ErrorLine>{error}</ErrorLine>}
    </Modal>
  );
}

/* ---------- settings ---------- */

const ACTIVE = ["starting", "running", "stopping"];

/** A license key pool: each key admits one browser at a time (or its plan's seats, for Clearcote). */
function KeyList({ keys, savedKeys, licenses, statuses, profiles, onChange, placeholder = "Paste a key, or several at once" }: {
  keys: string[]; savedKeys: string[]; licenses: KeyStatus[] | undefined; statuses: Record<string, StatusInfo>; profiles: Profile[];
  onChange: (keys: string[]) => void; placeholder?: string;
}) {
  const [draft, setDraft] = useState("");
  const [show, setShow] = useState(false);
  const holders = new Map<string, string[]>();
  for (const st of Object.values(statuses)) {
    if (!st.license_key || !ACTIVE.includes(st.status)) continue;
    holders.set(st.license_key, [...(holders.get(st.license_key) ?? []), profiles.find((p) => p.id === st.id)?.name ?? "a profile"]);
  }
  const add = () => {
    // Accept several keys pasted at once, separated by new lines, spaces or commas.
    const fresh = draft.split(/[\s,;]+/).map((k) => k.trim()).filter((k) => k && !keys.includes(k));
    if (fresh.length) onChange([...keys, ...new Set(fresh)]);
    setDraft("");
  };
  return (
    <div className="space-y-2 px-4 py-3">
      {keys.length > 0 && (
        <ul className="divide-y divide-rule/60 overflow-hidden rounded-[8px] border border-rule bg-ink/40">
          {keys.map((k, i) => {
            const saved = savedKeys.indexOf(k);
            const lic = saved >= 0 ? licenses?.[saved] : undefined;
            const holder = holders.get(maskKey(k))?.join(", ");
            const seats = lic?.limit != null && lic.limit > 1 ? `${lic.used ?? 0} of ${lic.limit} seats` : null;
            return (
              <li key={k} className="flex items-center gap-3 py-2 pr-1.5 pl-3">
                <span className="w-5 text-sm text-faint">{i + 1}</span>
                <span className={`min-w-0 flex-1 truncate ${monoCls}`}>{show ? k : maskKey(k)}</span>
                {lic && lic.valid !== null ? (
                  lic.valid
                    ? <span className="rounded-full bg-go/15 px-2 py-px text-sm text-go capitalize">{lic.plan}</span>
                    : <span className="rounded-full bg-stop/15 px-2 py-px text-sm text-stop">Invalid</span>
                ) : <span className="text-sm text-muted" title={lic?.reason ?? undefined}>{saved >= 0 ? "Not checked" : "Checked when saved"}</span>}
                {seats && <span className="text-sm text-muted">{seats}</span>}
                <span className={`w-[150px] truncate text-right text-sm ${holder ? "text-soft" : "text-muted"}`} title={holder}>
                  {holder ? `In use by ${holder}` : lic && lic.valid === false ? "Skipped"
                    : lic?.limit != null && (lic.used ?? 0) >= lic.limit ? "In use elsewhere" : "Available"}
                </span>
                <IconButton label={`Remove key ${i + 1}`} className="size-7" onClick={() => onChange(keys.filter((x) => x !== k))}><X size={13} /></IconButton>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex gap-2">
        <input aria-label="Add license keys" className={`${inputCls} ${monoCls}`} type={show ? "text" : "password"} autoComplete="off" spellCheck={false}
          value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), add())}
          onPaste={(e) => { if (/[\s,;]/.test(e.clipboardData.getData("text").trim())) { e.preventDefault(); setDraft(e.clipboardData.getData("text")); } }}
          placeholder={keys.length ? "Paste another key" : placeholder} />
        <IconButton label={show ? "Hide keys" : "Show keys"} onClick={() => setShow((v) => !v)} className="border border-rule bg-raised">
          {show ? <EyeOff size={14} /> : <Eye size={14} />}
        </IconButton>
        <Button onClick={add} disabled={!draft.trim()}><Plus size={13} /> Add</Button>
      </div>
    </div>
  );
}

export function SettingsDialog({ info, statuses, profiles, onClose, onSaved, notify }: {
  info: RuntimeInfo | null; statuses: Record<string, StatusInfo>; profiles: Profile[]; onClose: () => void; onSaved: () => void;
  notify: (m: string, e?: boolean) => void;
}) {
  const [s, setS] = useState<Settings | null>(null);
  const [initial, setInitial] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [savedKeys, setSavedKeys] = useState<string[]>([]);
  const [savedCcKeys, setSavedCcKeys] = useState<string[]>([]);
  useEffect(() => {
    api.getSettings().then((v) => { setS(v); setInitial(JSON.stringify(v)); setSavedKeys(v.license_keys); setSavedCcKeys(v.clearcote_keys); })
      .catch((e) => setError(String(e)));
  }, []);
  if (!s) return error ? <Modal title="Settings" onClose={onClose}><ErrorLine>{error}</ErrorLine></Modal> : null;
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => { setS({ ...s, [k]: v }); setError(null); };
  const dirty = JSON.stringify(s) !== initial;
  const base = `http://127.0.0.1:${s.api_port}`;

  const save = async () => {
    setBusy(true);
    try {
      await api.saveSettings(s);
      onSaved();
      onClose();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };
  const copyToken = async () => {
    await navigator.clipboard.writeText(s.api_token);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <Modal width={620} title="Settings" onClose={onClose} footer={
      <>
        {dirty && <span className="mr-auto text-base text-soft">Unsaved changes</span>}
        <Button kind="ghost" onClick={onClose}>Cancel</Button>
        <Button kind="primary" onClick={save} disabled={busy || !dirty}>{busy ? "Saving…" : "Save settings"}</Button>
      </>
    }>
      <Block title="License keys" description={s.license_keys.length
        ? `${s.license_keys.length} key${s.license_keys.length === 1 ? "" : "s"}. Each open CloakBrowser profile uses one, so up to ${s.license_keys.length} can run at the same time. AliasMode profiles need none.`
        : "Add a CloakBrowser key to launch CloakBrowser profiles. Each open one uses one key. AliasMode profiles need none."}
        aside={<KeyRound size={15} className="mb-0.5 text-muted" />}>
        <KeyList keys={s.license_keys} savedKeys={savedKeys} licenses={info?.licenses} statuses={statuses} profiles={profiles}
          onChange={(k) => set("license_keys", k)} />
        {s.license_keys.length === 0 && (
          <div className="px-4 pb-3 text-sm text-muted">Without a key here, Masq uses ~/.cloakbrowser/license.key or the CLOAKBROWSER_LICENSE_KEY variable.</div>
        )}
      </Block>

      <EngineSettings notify={notify} />

      <Block title="Clearcote keys" description={s.clearcote_keys.length
        ? `${s.clearcote_keys.length} key${s.clearcote_keys.length === 1 ? "" : "s"}. Each open Clearcote profile takes a seat: one per free key, the plan's number on Pro. When a key is busy on another computer, the next one is used.`
        : "Clearcote profiles need a key from clearcotelabs.com. A free key (sign in with GitHub) opens one Clearcote profile at a time; Pro opens up to 250."}
        aside={<KeyRound size={15} className="mb-0.5 text-muted" />}>
        <KeyList keys={s.clearcote_keys} savedKeys={savedCcKeys} licenses={info?.clearcote_licenses} statuses={statuses} profiles={profiles}
          onChange={(k) => set("clearcote_keys", k)} placeholder="Paste a cc_lic_ key, or several at once" />
      </Block>

      <Block title="CloakBrowser" description={info?.binary_version ? `CloakBrowser ${info.binary_version}, wrapper ${info.wrapper_version}` : undefined}>
        <Row label="Release channel" htmlFor="s-channel" hint="Preview gets new browser builds first.">
          <select id="s-channel" className={selectCls} value={s.release_channel} onChange={(e) => set("release_channel", e.target.value as Settings["release_channel"])}>
            <option value="stable">Stable</option>
            <option value="preview">Preview</option>
          </select>
        </Row>
        <Row label="Python interpreter" layout="stack" htmlFor="s-py" hint="Only used by development builds that run without the bundled runner.">
          <input id="s-py" className={`${inputCls} ${monoCls}`} value={s.python_path} spellCheck={false} onChange={(e) => set("python_path", e.target.value)} />
        </Row>
      </Block>

      <Block title="Automation API" description="Start and stop profiles from your own scripts, then drive them with Playwright or Puppeteer.">
        <SwitchRow label="Turn on the local API" checked={s.api_enabled} onChange={(v) => set("api_enabled", v)}
          hint="Listens on 127.0.0.1 only. Profiles started while it's on expose a CDP endpoint." />
        <div className={`grid grid-cols-[110px_1fr] gap-3 px-4 py-3 ${s.api_enabled ? "" : "opacity-50"}`}>
          <label className="block space-y-1.5">
            <span className="block text-md">Port</span>
            <input className={inputCls} type="number" min={1024} max={65535} value={s.api_port} disabled={!s.api_enabled}
              onChange={(e) => set("api_port", Number(e.target.value) || 0)} />
          </label>
          <div className="space-y-1.5">
            <span className="block text-md">Access token</span>
            <div className="flex gap-2">
              <input aria-label="Access token" className={`${inputCls} ${monoCls}`} readOnly value={s.api_token} onFocus={(e) => e.target.select()} disabled={!s.api_enabled} />
              <IconButton label={copied ? "Copied" : "Copy token"} onClick={copyToken} disabled={!s.api_enabled} className="border border-rule bg-raised">
                {copied ? <CheckIcon size={14} /> : <Copy size={14} />}
              </IconButton>
              <IconButton label="Make a new token" onClick={async () => set("api_token", await api.regenerateToken())} disabled={!s.api_enabled} className="border border-rule bg-raised">
                <RefreshCw size={14} />
              </IconButton>
            </div>
          </div>
        </div>
        {s.api_enabled && (
          <div className="px-4 py-3">
            <pre className={`selectable overflow-x-auto rounded-[8px] bg-ink/70 p-3 leading-relaxed text-soft ${monoCls} text-[11.5px]`}>{`curl -H "Authorization: Bearer $TOKEN" ${base}/v1/profiles
curl -X POST -H "Authorization: Bearer $TOKEN" ${base}/v1/profiles/<id>/start
# returns {"cdp_ws": "ws://127.0.0.1:…", ...}
# Playwright: p.chromium.connect_over_cdp(cdp_ws)
curl -X POST -H "Authorization: Bearer $TOKEN" ${base}/v1/profiles/<id>/stop`}</pre>
          </div>
        )}
      </Block>
      {error && <ErrorLine>{error}</ErrorLine>}
    </Modal>
  );
}

/* ---------- small dialogs ---------- */

export function ConfirmDialog({ title, message, confirm, onConfirm, onClose }: {
  title: string; message: string; confirm: string; onConfirm: () => Promise<void> | void; onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose} width={440} footer={
      <>
        <Button kind="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button kind="danger" disabled={busy} onClick={async () => { setBusy(true); try { await onConfirm(); } finally { onClose(); } }}>
          {busy ? "Deleting…" : confirm}
        </Button>
      </>
    }>
      <p className="text-md text-soft">{message}</p>
    </Modal>
  );
}

export function UnsavedDialog({ name, saving, onSave, onDiscard, onCancel }: {
  name: string; saving: boolean; onSave: () => void; onDiscard: () => void; onCancel: () => void;
}) {
  return (
    <Modal title={`Save changes to “${name}”?`} onClose={onCancel} width={440} footer={
      <>
        <Button kind="ghost" className="mr-auto" onClick={onDiscard} disabled={saving}>Don't save</Button>
        <Button onClick={onCancel} disabled={saving}>Cancel</Button>
        <Button kind="primary" onClick={onSave} disabled={saving} autoFocus>{saving ? "Saving…" : "Save changes"}</Button>
      </>
    }>
      <p className="text-md text-soft">Your edits to this profile haven't been saved. If you don't save, they're lost.</p>
    </Modal>
  );
}

export function GroupDialog({ group, onClose, onSaved, onDeleted }: {
  group: Group | null; onClose: () => void; onSaved: () => void; onDeleted: () => void;
}) {
  const [name, setName] = useState(group?.name ?? "");
  const [color, setColor] = useState(group?.color ?? TAG_COLORS[0]);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const save = async () => {
    if (!name.trim()) { setError("Give the group a name."); return; }
    try { await api.saveGroup(group?.id ?? null, name, color); onSaved(); onClose(); } catch (e) { setError(String(e)); }
  };
  const remove = async () => {
    try { await api.deleteGroup(group!.id); onDeleted(); onClose(); } catch (e) { setError(String(e)); }
  };
  return (
    <Modal title={group ? "Edit group" : "New group"} onClose={onClose} width={420} footer={
      confirmDelete ? (
        <>
          <span className="mr-auto text-base text-soft">Its profiles become ungrouped.</span>
          <Button kind="ghost" onClick={() => setConfirmDelete(false)}>Keep group</Button>
          <Button kind="danger" onClick={remove}>Delete group</Button>
        </>
      ) : (
        <>
          {group && <Button kind="ghost" className="mr-auto text-stop hover:text-stop" onClick={() => setConfirmDelete(true)}>Delete group</Button>}
          <Button kind="ghost" onClick={onClose}>Cancel</Button>
          <Button kind="primary" onClick={save}>{group ? "Save group" : "Create group"}</Button>
        </>
      )
    }>
      <label className="block space-y-1.5">
        <span className="block text-md">Name</span>
        <input autoFocus className={inputCls} value={name} placeholder="Client, project or platform" onChange={(e) => { setName(e.target.value); setError(null); }}
          onKeyDown={(e) => e.key === "Enter" && save()} />
      </label>
      <div className="space-y-1.5">
        <span className="block text-md">Color</span>
        <div className="flex gap-2" role="radiogroup" aria-label="Group color">
          {TAG_COLORS.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={`Color ${c}`} onClick={() => setColor(c)}
              className={`size-6 rounded-full transition-transform ${color === c ? "scale-110 ring-2 ring-text ring-offset-2 ring-offset-slate" : "hover:scale-110"}`} style={{ background: c }} />
          ))}
        </div>
      </div>
      {error && <ErrorLine>{error}</ErrorLine>}
    </Modal>
  );
}

export function BulkWarmupDialog({ profiles, onClose, onDone }: {
  profiles: Profile[]; onClose: () => void; onDone: (msg: string, error?: boolean) => void;
}) {
  const [days, setDays] = useState(5);
  const [targets, setTargets] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      const errors = await warmupApi.start(profiles.map((p) => p.id), days, targets);
      const ok = profiles.length - errors.length;
      const name = (id: string) => profiles.find((p) => p.id === id)?.name ?? id;
      onDone([ok ? `Planned warm-ups for ${ok} profile${ok === 1 ? "" : "s"}.` : "", ...errors.map(([id, e]) => `${name(id)}: ${e}`)].filter(Boolean).join("\n"), errors.length > 0);
      onClose();
    } catch (e) {
      onDone(String(e), true);
      setBusy(false);
    }
  };
  return (
    <Modal width={560} title={`Warm up ${profiles.length} profile${profiles.length === 1 ? "" : "s"}`}
      description="Each gets its own schedule in its own local time, and uses a license key only while a session runs."
      onClose={onClose} footer={
        <>
          <Button kind="ghost" onClick={onClose}>Cancel</Button>
          <Button kind="primary" onClick={start} disabled={busy}>{busy ? "Planning…" : "Start warm-ups"}</Button>
        </>
      }>
      <div className="divide-y divide-rule/70 rounded-[10px] border border-rule bg-ink/30">
        <WarmupOptions days={days} setDays={setDays} targets={targets} setTargets={setTargets} />
      </div>
      <RulesNote />
    </Modal>
  );
}
