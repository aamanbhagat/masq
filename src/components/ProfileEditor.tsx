import { ReactNode, useEffect, useState } from "react";
import { Check, Copy, CopyPlus, Dices, Download, Eraser, FolderOpen, Play, Plus, RotateCcw, Square, Trash2, Upload, X } from "lucide-react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { api, engineName, Group, isWarming, Profile, ProfileFields, ProxyResult, StatusInfo, TAG_COLORS, Warmup } from "../api";
import WarmupTab from "./Warmup";
import { EnginePicker } from "./Engines";
import { hasProxySession, proxyLabel, timeAgo, withNewProxySession } from "../format";
import { Seal } from "./Seal";
import { Button, Group as Block, IconButton, inputCls, selectCls, Kbd, monoCls, Notice, Row, StatusDot, STATUS_LABEL, StringList, SwitchRow, Tabs } from "./ui";

const SCREENS: [number, number, string][] = [
  // Sizes as a Mac browser reports them (scaled points, not physical Retina pixels).
  [1366, 768, "HD"], [1440, 900, "WXGA+"], [1512, 982, "MacBook Pro 14″"], [1536, 864, ""], [1680, 1050, "WSXGA+"],
  [1728, 1117, "MacBook Pro 16″"], [1920, 1080, "Full HD"], [1920, 1200, "WUXGA"], [2560, 1440, "QHD"], [2560, 1600, "WQXGA"],
];
const ENGINES = [["google", "Google"], ["bing", "Bing"], ["duckduckgo", "DuckDuckGo"], ["yahoo", "Yahoo"]];

export type EditorTab = "identity" | "network" | "hardware" | "behavior" | "compatibility" | "extensions" | "warmup" | "data";
export const TABS: { id: EditorTab; label: string }[] = [
  { id: "identity", label: "Identity" }, { id: "network", label: "Network" }, { id: "hardware", label: "Hardware" },
  { id: "behavior", label: "Behavior" }, { id: "compatibility", label: "Compatibility" }, { id: "extensions", label: "Extensions" },
  { id: "warmup", label: "Warm-up" }, { id: "data", label: "Data" },
];
export const TAB_OF: Record<keyof ProfileFields, EditorTab> = {
  name: "identity", engine: "identity", group_id: "identity", fingerprint_seed: "identity", tags: "identity", notes: "identity",
  proxy: "network", timezone: "network", locale: "network", geoip: "network",
  screen_w: "hardware", screen_h: "hardware", gpu_mode: "hardware", gpu_vendor: "hardware", gpu_renderer: "hardware",
  humanize: "behavior", human_preset: "behavior", auto_launch: "behavior", capture_preview: "behavior", restore_tabs: "behavior", start_urls: "behavior",
  allow_3p_cookies: "compatibility", transparent_proxy: "compatibility", portable_cookies: "compatibility", search_engine: "compatibility",
  extension_paths: "extensions", launch_args: "extensions",
};

export const seedValid = (n: number) => n >= 10000 && n <= 99999;
export const transparentProxyValid = (f: ProfileFields) => f.engine !== "cloak" || !f.transparent_proxy || (/^http:\/\//i.test(f.proxy.trim()) && f.proxy.includes("@"));

interface Props {
  profile: Profile;
  /** A Clearcote key is saved in Settings. */
  clearcoteKey: boolean;
  draft: ProfileFields;
  set: <K extends keyof ProfileFields>(k: K, v: ProfileFields[K]) => void;
  changed: (keyof ProfileFields)[];
  status?: StatusInfo;
  groups: Group[];
  warmup: Warmup | null;
  tab: EditorTab;
  setTab: (t: EditorTab) => void;
  saving: boolean;
  saveError: string | null;
  onSave: () => void;
  onDiscard: () => void;
  onLaunch: () => void;
  /** Why a launch can't happen right now (no free license key), if so. */
  launchBlocked?: string | null;
  onStop: () => void;
  onClone: () => void;
  onDelete: () => void;
  onClear: () => void;
  notify: (msg: string, error?: boolean) => void;
}

export default function ProfileEditor(p: Props) {
  const { draft, set, status } = p;
  const dirty = p.changed.length > 0;
  const st = status?.status ?? "stopped";
  const active = st === "running" || st === "starting" || st === "stopping";
  const marks = Object.fromEntries(p.changed.map((k) => [TAB_OF[k], true])) as Partial<Record<EditorTab, boolean>>;

  return (
    <div className="flex min-h-full flex-col">
      <IdentityCard {...p} st={st} active={active} dirty={dirty} />

      <div className="sticky top-0 z-10 bg-ink/95 px-8 backdrop-blur">
        <Tabs tabs={TABS} value={p.tab} onChange={p.setTab} marks={marks} />
      </div>

      <div className="flex-1 px-8 pt-6 pb-10">
        <div className="max-w-[680px]">
          {active && (
            <div className="mb-6"><Notice tone="caution">This profile is open. Saved changes apply the next time it launches.</Notice></div>
          )}
          {p.tab === "identity" && <IdentityTab {...p} />}
          {p.tab === "network" && <NetworkTab draft={draft} set={set} />}
          {p.tab === "hardware" && <HardwareTab draft={draft} set={set} profileId={p.profile.id} />}
          {p.tab === "behavior" && <BehaviorTab draft={draft} set={set} />}
          {p.tab === "compatibility" && <CompatibilityTab draft={draft} set={set} />}
          {p.tab === "extensions" && <ExtensionsTab draft={draft} set={set} />}
          {p.tab === "warmup" && <WarmupTab profile={p.profile} warmup={p.warmup} notify={p.notify} />}
          {p.tab === "data" && <DataTab {...p} active={active} />}
        </div>
      </div>

      {(dirty || p.saveError) && (
        <div className="rise sticky bottom-0 z-20 border-t border-rule bg-slate/95 px-8 py-3 backdrop-blur">
          <div className="flex max-w-[680px] items-center gap-3">
            <div className="min-w-0 flex-1 text-base">
              {p.saveError
                ? <span role="alert" className="text-stop">Couldn't save: {p.saveError}</span>
                : <span className="text-soft">{p.changed.length === 1 ? "1 unsaved change" : `${p.changed.length} unsaved changes`}</span>}
            </div>
            <Button kind="ghost" onClick={p.onDiscard} disabled={p.saving || !dirty}><RotateCcw size={13} /> Discard</Button>
            <Button kind="primary" onClick={p.onSave} disabled={p.saving || !dirty}>
              {p.saving ? "Saving…" : "Save changes"} {!p.saving && <Kbd onFoil>⌘S</Kbd>}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- identity card ---------- */

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="mt-0.5 truncate text-md text-text">{children}</dd>
    </div>
  );
}

function IdentityCard(p: Props & { st: string; active: boolean; dirty: boolean }) {
  const { draft, status } = p;
  const proxy = proxyLabel(draft.proxy);
  const group = p.groups.find((g) => g.id === draft.group_id);
  const last = timeAgo(p.profile.last_launched_at);
  const [copied, setCopied] = useState(false);
  const screenName = SCREENS.find(([w, h]) => w === draft.screen_w && h === draft.screen_h)?.[2];

  const copyCdp = async () => {
    if (!status?.cdp_ws) return;
    await navigator.clipboard.writeText(status.cdp_ws);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="relative overflow-hidden border-b border-rule px-8 pt-2 pb-6">
      {/* Watermark: the same seal, large and faint, like the print on a passport page. */}
      <Seal key={`wm-${draft.fingerprint_seed}`} seed={draft.fingerprint_seed} size={420}
        className="seal-in pointer-events-none absolute -top-36 -right-20 opacity-[0.09]" />

      <div className="relative flex items-start gap-6">
        <Seal key={draft.fingerprint_seed} seed={draft.fingerprint_seed} size={96} className="seal-in shrink-0 drop-shadow-[0_6px_18px_rgb(0_0_0/0.35)]" />
        <div className="min-w-0 flex-1 pt-1">
          <h1 className="truncate text-2xl leading-tight font-semibold tracking-[-0.01em]">{draft.name || "Untitled profile"}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-base text-muted">
            <span className="inline-flex items-center gap-1.5">
              <StatusDot status={status?.status} /> {STATUS_LABEL[status?.status ?? "stopped"]}
            </span>
            <span>{group ? <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: group.color }} />{group.name}</span> : "Ungrouped"}</span>
            <span>{last ? `Last launched ${last}` : "Never launched"}</span>
            {isWarming(p.warmup) && (
              <button type="button" onClick={() => p.setTab("warmup")} className="text-foil hover:underline">
                {p.warmup!.state === "paused" ? "Warm-up paused" : `Warming up, day ${p.warmup!.sessions.find((x) => x.state === "pending" || x.state === "running")?.day ?? p.warmup!.days} of ${p.warmup!.days}`}
              </button>
            )}
            {p.active && status?.license_key && <span title="License key this browser is using">Key {status.license_key}</span>}
            {p.st === "starting" && status?.progress && <span className="text-foil" aria-live="polite">{status.progress}</span>}
            {draft.tags.map((t) => (
              <span key={t.tag} className="rounded-full px-2 py-px text-sm text-white/95" style={{ background: `${t.color}cc` }}>{t.tag}</span>
            ))}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2 pt-1">
          {p.active ? (
            <Button size="lg" onClick={p.onStop} disabled={p.st !== "running"}>
              <Square size={13} fill="currentColor" /> {p.st === "starting" ? "Starting…" : p.st === "stopping" ? "Stopping…" : "Stop"}
            </Button>
          ) : (
            <Button kind="primary" size="lg" onClick={p.onLaunch} disabled={p.saving || !!p.launchBlocked} title={p.launchBlocked ?? undefined}>
              <Play size={14} fill="currentColor" /> {p.launchBlocked ? (draft.engine === "clearcote" ? "Needs a key" : "No free key") : p.dirty ? "Save and launch" : "Launch"}
            </Button>
          )}
        </div>
      </div>

      <dl className="relative mt-6 grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-x-6 gap-y-3 rounded-[10px] border border-white/[0.06] bg-ink/45 px-4 py-3">
        <Fact label="Browser">{engineName(draft.engine)}</Fact>
        <Fact label="Network">{proxy ? <span title={proxy.host}><span className="text-soft">{proxy.scheme}</span> {proxy.host}</span> : "Direct connection"}</Fact>
        <Fact label="Time zone and language">{draft.geoip ? "Match exit IP" : `${draft.timezone || "System"}, ${draft.locale || "system"}`}</Fact>
        <Fact label="Screen">{draft.engine === "clearcote" ? "Matched to seed"
          : <>{draft.screen_w} × {draft.screen_h}{screenName && <span className="text-muted"> {screenName}</span>}</>}</Fact>
        <Fact label="Graphics">{draft.gpu_mode === "auto" ? "Matched to seed" : draft.gpu_renderer || "Custom"}</Fact>
        <Fact label="Fingerprint seed"><span className={seedValid(draft.fingerprint_seed) ? "" : "text-stop"}>{draft.fingerprint_seed}</span></Fact>
      </dl>

      {status?.cdp_ws && (
        <div className="relative mt-3 flex items-center gap-2 text-sm text-muted">
          <span className="shrink-0">Automation endpoint</span>
          <code className={`selectable truncate rounded bg-ink/60 px-1.5 py-0.5 text-soft ${monoCls}`}>{status.cdp_ws}</code>
          <IconButton label={copied ? "Copied" : "Copy endpoint"} className="size-6" onClick={copyCdp}>{copied ? <Check size={13} /> : <Copy size={13} />}</IconButton>
        </div>
      )}
      {p.launchBlocked && !p.active && (
        <div className="relative mt-4"><Notice tone="caution">{p.launchBlocked}</Notice></div>
      )}
      {status?.status === "error" && status.error && (
        <div className="relative mt-4">
          <Notice tone="error" action={
            <div className="flex gap-2">
              {status.error.startsWith("The proxy didn't connect") && hasProxySession(draft.proxy) && !p.changed.includes("proxy") && (
                <Button size="sm" onClick={() => p.set("proxy", withNewProxySession(draft.proxy))}>New proxy session</Button>
              )}
              <Button size="sm" onClick={p.onLaunch}>{p.dirty ? "Save and try again" : "Try again"}</Button>
            </div>}>
            <b className="font-semibold">The browser didn't start.</b> <span className="selectable">{status.error}</span>
          </Notice>
        </div>
      )}
    </div>
  );
}

/* ---------- tabs ---------- */

type TabProps = { draft: ProfileFields; set: Props["set"] };

function IdentityTab({ draft, set, groups, profile, clearcoteKey }: Props) {
  const [tagDraft, setTagDraft] = useState("");
  const [tagColor, setTagColor] = useState(TAG_COLORS[0]);
  const addTag = () => {
    const t = tagDraft.trim();
    if (t && !draft.tags.some((x) => x.tag === t)) set("tags", [...draft.tags, { tag: t, color: tagColor }]);
    setTagDraft("");
  };
  return (
    <>
      <EnginePicker value={draft.engine} onChange={(v) => set("engine", v)} saved={profile.engine} launched={!!profile.last_launched_at} clearcoteKey={clearcoteKey} />
      <Block>
        <Row label="Profile name" layout="stack" htmlFor="f-name">
          <input id="f-name" className={inputCls} value={draft.name} onChange={(e) => set("name", e.target.value)} />
        </Row>
        <Row label="Fingerprint seed" layout="stack" htmlFor="f-seed"
          hint="Each seed produces one consistent fingerprint. A new seed makes this a different browser to every site."
          error={seedValid(draft.fingerprint_seed) ? null : "Use a number from 10000 to 99999."}>
          <div className="flex gap-2">
            <input id="f-seed" className={`${inputCls} max-w-[160px]`} inputMode="numeric" value={draft.fingerprint_seed}
              onChange={(e) => set("fingerprint_seed", Number(e.target.value.replace(/\D/g, "").slice(0, 5)) || 0)} />
            <Button onClick={async () => set("fingerprint_seed", await api.newSeed())}><Dices size={14} /> New seed</Button>
          </div>
        </Row>
        <Row label="Group" htmlFor="f-group">
          <select id="f-group" className={selectCls} value={draft.group_id ?? ""} onChange={(e) => set("group_id", e.target.value || null)}>
            <option value="">Ungrouped</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </Row>
      </Block>

      <Block title="Tags" description="Short labels for finding profiles. Search matches them.">
        <div className="space-y-3 px-4 py-3">
          {draft.tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {draft.tags.map((t) => (
                <span key={t.tag} className="inline-flex items-center gap-1 rounded-full py-0.5 pr-1 pl-2.5 text-sm text-white" style={{ background: t.color }}>
                  {t.tag}
                  <button type="button" aria-label={`Remove tag ${t.tag}`} onClick={() => set("tags", draft.tags.filter((x) => x.tag !== t.tag))}
                    className="rounded-full p-0.5 hover:bg-black/20"><X size={11} /></button>
                </span>
              ))}
            </div>
          )}
          <div className="flex items-center gap-3">
            <div className="flex gap-1" role="radiogroup" aria-label="Tag color">
              {TAG_COLORS.map((c) => (
                <button key={c} type="button" role="radio" aria-checked={tagColor === c} aria-label={`Color ${c}`} onClick={() => setTagColor(c)}
                  className={`size-[18px] rounded-full transition-transform ${tagColor === c ? "scale-110 ring-2 ring-text ring-offset-2 ring-offset-slate" : "hover:scale-110"}`} style={{ background: c }} />
              ))}
            </div>
            <input className={inputCls} placeholder="New tag" value={tagDraft} onChange={(e) => setTagDraft(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && addTag()} aria-label="New tag" />
            <Button onClick={addTag} disabled={!tagDraft.trim()}><Plus size={13} /> Add</Button>
          </div>
        </div>
      </Block>

      <Block title="Notes">
        <div className="p-1">
          <textarea className={`${inputCls} min-h-28 border-transparent bg-transparent hover:border-transparent focus:bg-ink/40`} value={draft.notes}
            aria-label="Notes" placeholder="Accounts, purpose, anything worth remembering about this profile"
            onChange={(e) => set("notes", e.target.value)} />
        </div>
      </Block>
    </>
  );
}

function NetworkTab({ draft, set }: TabProps) {
  const [result, setResult] = useState<ProxyResult | string | null>(null);
  const [testing, setTesting] = useState(false);
  useEffect(() => setResult(null), [draft.proxy]);

  const test = async () => {
    setTesting(true);
    setResult(null);
    try { setResult(await api.testProxy(draft.proxy)); } catch (e) { setResult(String(e)); } finally { setTesting(false); }
  };

  return (
    <>
      <Block title="Proxy" description="All of this profile's traffic goes through it. Leave empty to connect directly.">
        <Row label="Proxy address" layout="stack" htmlFor="f-proxy" hint="socks5://user:pass@host:port or http://user:pass@host:port">
          <div className="flex gap-2">
            <input id="f-proxy" className={`${inputCls} ${monoCls}`} placeholder="socks5://user:pass@host:port" value={draft.proxy}
              spellCheck={false} autoComplete="off" onChange={(e) => set("proxy", e.target.value)} />
            {hasProxySession(draft.proxy) && (
              <Button onClick={() => set("proxy", withNewProxySession(draft.proxy))}
                title="Your provider keeps one exit IP per session ID. A new ID gets a new exit, for when the old one goes offline.">New session</Button>
            )}
            <Button onClick={test} disabled={testing}>{testing ? "Testing…" : draft.proxy.trim() ? "Test proxy" : "Test connection"}</Button>
          </div>
        </Row>
        {result && (
          <div className="px-4 py-3">
            {typeof result === "string" ? (
              <Notice tone="error"><b className="font-semibold">Connection failed.</b> <span className="selectable">{result}</span></Notice>
            ) : (
              <Notice tone="success">
                <dl className="grid grid-cols-4 gap-4">
                  <div><dt className="text-sm opacity-75">Exit IP</dt><dd className={`selectable ${monoCls}`}>{result.ip}</dd></div>
                  <div><dt className="text-sm opacity-75">Time zone</dt><dd>{result.timezone ?? "Unknown"}</dd></div>
                  <div><dt className="text-sm opacity-75">Language</dt><dd>{result.locale ?? "Unknown"}</dd></div>
                  <div><dt className="text-sm opacity-75">Response</dt><dd>{result.latency_ms} ms</dd></div>
                </dl>
              </Notice>
            )}
          </div>
        )}
      </Block>

      <Block title="Time zone and language">
        <SwitchRow label="Match the exit IP" checked={draft.geoip} onChange={(v) => set("geoip", v)}
          hint="Sets the time zone and language from where the proxy exits, or from your own IP without a proxy. Sites compare these with your IP." />
        <div className={`grid grid-cols-2 gap-4 px-4 py-3 ${draft.geoip ? "opacity-50" : ""}`}>
          <label className="block space-y-1.5">
            <span className="block text-md">Time zone</span>
            <input className={inputCls} placeholder="America/New_York" disabled={draft.geoip} value={draft.timezone} onChange={(e) => set("timezone", e.target.value)} />
          </label>
          <label className="block space-y-1.5">
            <span className="block text-md">Language</span>
            <input className={inputCls} placeholder="en-US" disabled={draft.geoip} value={draft.locale} onChange={(e) => set("locale", e.target.value)} />
          </label>
        </div>
      </Block>
    </>
  );
}

function HardwareTab({ draft, set, profileId }: TabProps & { profileId: string }) {
  const [custom, setCustom] = useState(false);
  useEffect(() => setCustom(false), [profileId]);
  const key = `${draft.screen_w}x${draft.screen_h}`;
  const showCustom = custom || !SCREENS.some(([w, h]) => `${w}x${h}` === key);
  const num = (v: string) => Number(v.replace(/\D/g, "").slice(0, 5)) || 0;
  return (
    <>
      <Block title="Screen" description={draft.engine === "clearcote" ? "Clearcote takes the screen from the seed, so this setting doesn't apply to it." : undefined}>
        <Row label="Screen resolution" htmlFor="f-screen" hint="What sites see as the monitor size. The window itself can be any size.">
          <select id="f-screen" className={selectCls} value={showCustom ? "custom" : key} onChange={(e) => {
            const c = e.target.value === "custom";
            setCustom(c);
            if (c) return;
            const [w, h] = e.target.value.split("x").map(Number);
            set("screen_w", w); set("screen_h", h);
          }}>
            {SCREENS.map(([w, h, n]) => <option key={`${w}x${h}`} value={`${w}x${h}`}>{w} × {h}{n && `  ${n}`}</option>)}
            <option value="custom">Custom size</option>
          </select>
        </Row>
        {showCustom && (
          <div className="flex items-end gap-3 px-4 py-3">
            <label className="block w-[120px] space-y-1.5"><span className="block text-md">Width</span>
              <input className={inputCls} inputMode="numeric" value={draft.screen_w} onChange={(e) => set("screen_w", num(e.target.value))} /></label>
            <span className="pb-2 text-muted">×</span>
            <label className="block w-[120px] space-y-1.5"><span className="block text-md">Height</span>
              <input className={inputCls} inputMode="numeric" value={draft.screen_h} onChange={(e) => set("screen_h", num(e.target.value))} /></label>
          </div>
        )}
      </Block>

      <Block title="Graphics card">
        <Row label="GPU" htmlFor="f-gpu" hint={draft.gpu_mode === "auto"
          ? "The seed picks a graphics card that fits this Mac, so the rest of the hardware stays consistent."
          : "A graphics card that doesn't match this Mac can be detected. Use only if you know you need it."}>
          <select id="f-gpu" className={selectCls} value={draft.gpu_mode} onChange={(e) => set("gpu_mode", e.target.value as "auto" | "custom")}>
            <option value="auto">Match the seed</option>
            <option value="custom">Custom</option>
          </select>
        </Row>
        {draft.gpu_mode === "custom" && (
          <>
            <Row label="WebGL vendor" layout="stack">
              <input className={inputCls} placeholder={draft.engine === "aliasmode-firefox" ? "Apple" : "Google Inc. (Apple)"} value={draft.gpu_vendor} onChange={(e) => set("gpu_vendor", e.target.value)} aria-label="WebGL vendor" />
            </Row>
            <Row label="WebGL renderer" layout="stack">
              <input className={inputCls} placeholder={draft.engine === "aliasmode-firefox" ? "Apple M1, or similar" : "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)"} value={draft.gpu_renderer}
                onChange={(e) => set("gpu_renderer", e.target.value)} aria-label="WebGL renderer" />
            </Row>
          </>
        )}
      </Block>
    </>
  );
}

function BehaviorTab({ draft, set }: TabProps) {
  return (
    <>
      <Block title="Input">
        <SwitchRow label="Human-like input" checked={draft.humanize} onChange={(v) => set("humanize", v)}
          hint="Automated mouse movement, typing and scrolling get natural timing and curves." />
        <Row label="Pace" htmlFor="f-preset">
          <select id="f-preset" className={selectCls} disabled={!draft.humanize} value={draft.human_preset}
            onChange={(e) => set("human_preset", e.target.value as "default" | "careful")}>
            <option value="default">Normal</option>
            <option value="careful">Careful, slower</option>
          </select>
        </Row>
      </Block>

      <Block title="Launch">
        <SwitchRow label="Open when Masq starts" checked={draft.auto_launch} onChange={(v) => set("auto_launch", v)} />
        <SwitchRow label="Restore tabs from last time" checked={draft.restore_tabs} onChange={(v) => set("restore_tabs", v)}
          hint="Reopens the tabs that were open when this profile last closed." />
        <SwitchRow label="Keep a preview screenshot" checked={draft.capture_preview} onChange={(v) => set("capture_preview", v)}
          hint="Captures the page every 30 seconds while open. The latest one shows on the Data tab." />
      </Block>

      <Block title="Start pages" description="Opened at launch when there are no tabs to restore.">
        <div className="px-4 py-3">
          <StringList values={draft.start_urls} onChange={(v) => set("start_urls", v)} placeholder="https://example.com" addLabel="Add page" />
        </div>
      </Block>
    </>
  );
}

function CompatibilityTab({ draft, set }: TabProps) {
  if (draft.engine !== "cloak") {
    return (
      <Block title="Compatibility" description={`Third-party cookies, the transparent proxy connection and portable cookies are CloakBrowser features. ${engineName(draft.engine)} uses its own defaults.`}>
        <Row label="Search engine for warm-ups" htmlFor="f-search" hint="Warm-up sessions search here first.">
          <select id="f-search" className={selectCls} value={draft.search_engine} onChange={(e) => set("search_engine", e.target.value)}>
            {ENGINES.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
          </select>
        </Row>
      </Block>
    );
  }
  return (
    <Block>
      <SwitchRow label="Allow third-party cookies" checked={draft.allow_3p_cookies} onChange={(v) => set("allow_3p_cookies", v)}
        hint="Needed by many sign-in, single sign-on and verification flows." />
      <SwitchRow label="Transparent proxy connection" checked={draft.transparent_proxy} onChange={(v) => set("transparent_proxy", v)}
        hint="A stronger connection mode that hides proxy traces. Needs an http:// proxy with a username and password.">
        {!transparentProxyValid(draft) && (
          <p role="alert" className="mt-2 text-sm text-stop">Set an http://user:pass@host:port proxy on the Network tab, or turn this off.</p>
        )}
      </SwitchRow>
      <SwitchRow label="Portable cookies" checked={draft.portable_cookies} onChange={(v) => set("portable_cookies", v)}
        hint="Lets logins move with this profile to another Mac. Only cookies saved while this is on are portable, so turn it on before signing in." />
      <Row label="Default search engine" htmlFor="f-search" hint="A choice made inside the browser's own settings takes priority.">
        <select id="f-search" className={selectCls} value={draft.search_engine} onChange={(e) => set("search_engine", e.target.value)}>
          {ENGINES.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
        </select>
      </Row>
    </Block>
  );
}

function ExtensionsTab({ draft, set }: TabProps) {
  const pick = async () => {
    const dir = await openDialog({ directory: true, multiple: false });
    if (dir && !Array.isArray(dir) && !draft.extension_paths.includes(dir)) set("extension_paths", [...draft.extension_paths, dir]);
  };
  const firefox = draft.engine === "aliasmode-firefox";
  return (
    <>
      {firefox ? (
        <Block title="Extensions">
          <div className="px-4 py-3 text-base text-soft">Chrome extensions don't run in Firefox. Use a Chromium engine to load them.</div>
        </Block>
      ) : (
        <Block title="Extensions" description="Unpacked Chrome extension folders, loaded every launch."
          aside={<Button size="sm" onClick={pick}><FolderOpen size={13} /> Choose folder</Button>}>
          <div className="px-4 py-3">
            <StringList values={draft.extension_paths} onChange={(v) => set("extension_paths", v)} placeholder="/path/to/extension" mono addLabel="Add path" />
          </div>
        </Block>
      )}
      <Block title="Launch arguments" description={`Extra ${firefox ? "Firefox" : "Chromium"} switches. For advanced use; a wrong switch can stop the browser from starting.`}>
        <div className="px-4 py-3">
          <StringList values={draft.launch_args} onChange={(v) => set("launch_args", v)} placeholder="--disable-features=Translate" mono addLabel="Add argument" />
        </div>
      </Block>
    </>
  );
}

function DataTab(p: Props & { active: boolean }) {
  const { profile, draft, notify } = p;
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!p.active) api.preview(profile.id).then(setPreview).catch(() => setPreview(null));
  }, [profile.id, p.active]);

  const exportCookies = async () => {
    const path = await saveDialog({
      defaultPath: `${draft.name.replace(/[^\w.-]+/g, "_")}-cookies.json`,
      filters: [{ name: "JSON", extensions: ["json"] }, { name: "Netscape cookies.txt", extensions: ["txt"] }],
    });
    if (!path) return;
    setBusy(true);
    try { await api.exportCookies(profile.id, path.endsWith(".txt") ? "netscape" : "json", path); notify("Cookies exported"); }
    catch (e) { notify(String(e), true); } finally { setBusy(false); }
  };
  const importCookies = async () => {
    const path = await openDialog({ multiple: false, filters: [{ name: "Cookies", extensions: ["json", "txt"] }] });
    if (!path || Array.isArray(path)) return;
    setBusy(true);
    try { const r = await api.importCookies(profile.id, path); notify(`Imported ${r.imported} cookies`); }
    catch (e) { notify(String(e), true); } finally { setBusy(false); }
  };

  return (
    <>
      <Block title="Browsing data">
        <Row label="Clear history and data" hint="Choose what to remove: history, cookies, cache, passwords or saved tabs.">
          <Button onClick={p.onClear}><Eraser size={13} /> Clear…</Button>
        </Row>
        <Row label="Cookies" hint="JSON (Playwright or EditThisCookie) or Netscape cookies.txt.">
          <div className="flex gap-2">
            <Button onClick={importCookies} disabled={busy}><Upload size={13} /> Import</Button>
            <Button onClick={exportCookies} disabled={busy}><Download size={13} /> Export</Button>
          </div>
        </Row>
        <Row label="Data folder" layout="stack">
          <code className={`selectable block truncate text-muted ${monoCls}`} title={profile.user_data_dir}>{profile.user_data_dir}</code>
        </Row>
      </Block>

      {preview && !p.active && (
        <Block title="Last preview">
          <img src={preview} alt={`Last screenshot of ${draft.name}`} className="w-full rounded-[10px]" />
        </Block>
      )}

      <Block title="Profile">
        <Row label="Clone profile" hint="Copies the saved settings into a new profile with a new seed and empty browser data.">
          <Button onClick={p.onClone}><CopyPlus size={13} /> Clone</Button>
        </Row>
        <Row label="Delete profile" hint="Its browser data goes to the Trash, so you can still recover it.">
          <Button kind="ghost" className="text-stop hover:text-stop" onClick={p.onDelete}><Trash2 size={13} /> Delete</Button>
        </Row>
      </Block>
    </>
  );
}
