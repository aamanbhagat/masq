// Port of MasqUI/ProfileEditor.swift: one profile's page, with its settings in tabs, a summary beside them, and the
// Save bar. The settings are the draft's (`app.fields`); every change goes through `app.setField` / `app.editFields`.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useStore } from "../store";
import { platform, trashName } from "../native";
import { editorTabCases, editorTabLabel, editorTabOf } from "../app/AppModel";
import {
  browserStateIsActive,
  engineCases,
  engineFamily,
  engineName,
  engineScreenFromSeed,
  seedValid,
  tagColors,
  transparentProxyValid,
  warmupIsOpen,
  warmupStanding,
  countryFlag,
  canChangeIp,
  sameProxyAddress,
  type BrowserState,
  type Engine,
  type GPUMode,
  type HumanPreset,
  type Profile,
  type ExtensionInfo,
  type ProfileFields,
  type ProxyResult,
  type StatusInfo,
} from "../kit/models";
import { errorText, formatBytes, hasProxySession, plural, proxyLabel, timeAgo, withNewProxySession } from "../kit/format";
import {
  Alert,
  Avatar,
  BackButton,
  Button,
  CopyButton,
  Disabled,
  Dropdown,
  Explained,
  FormPage,
  Icon,
  InlineNotice,
  Input,
  Menu,
  Panel,
  Paint,
  Row,
  SaveBar,
  Spacer,
  StackedField,
  StatePill,
  StringListEditor,
  Swatches,
  Switch,
  TabStrip,
  TagChip,
  Tick,
  TopBar,
  askOpenPaths,
  askSavePath,
  type DropdownOption,
} from "../ui";
import { useApp } from "./context";
import { LaunchButton, MiddleText } from "./ProfileList";
import { WarmupTab } from "./Warmup";
import { LoginsTab } from "./Logins";
import { SignupDetailsPanel } from "./SignupDetails";
import "./ProfileEditor.css";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/** One size in the screen menu. Two sizes can share a width, so a row is known by both numbers. */
export class ScreenChoice {
  constructor(
    public w: number,
    public h: number,
    public name: string,
  ) {}
  get key(): string {
    return `${this.w}x${this.h}`;
  }
}

/** What a browser that takes any size is offered: sizes as a browser reports them (on a Mac scaled points, not
 *  physical Retina pixels). The engines show sites this computer's own system, so the sizes only a Mac has are
 *  offered only on a Mac: a Windows browser on a MacBook's screen is a pair no real computer makes. */
const screens: ScreenChoice[] = [
  new ScreenChoice(1366, 768, "HD"), new ScreenChoice(1440, 900, "WXGA+"), new ScreenChoice(1512, 982, "MacBook Pro 14″"), new ScreenChoice(1536, 864, ""),
  new ScreenChoice(1680, 1050, "WSXGA+"), new ScreenChoice(1728, 1117, "MacBook Pro 16″"), new ScreenChoice(1920, 1080, "Full HD"), new ScreenChoice(1920, 1200, "WUXGA"),
  new ScreenChoice(2560, 1440, "QHD"), new ScreenChoice(2560, 1600, "WQXGA"),
].filter((s) => platform === "mac" || !s.name.startsWith("MacBook"));

/** Examples of what a graphics card on this computer's system reports, for the fields' prompts: [vendor, renderer]. */
const gpuExamples: Record<typeof platform, { chromium: [string, string]; firefox: [string, string] }> = {
  mac: { chromium: ["Google Inc. (Apple)", "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)"], firefox: ["Apple", "Apple M1, or similar"] },
  windows: {
    chromium: ["Google Inc. (NVIDIA)", "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002503) Direct3D11 vs_5_0 ps_5_0, D3D11)"],
    firefox: ["Google Inc. (NVIDIA)", "ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar"],
  },
  linux: { chromium: ["Google Inc. (Intel)", "ANGLE (Intel, Mesa Intel(R) UHD Graphics 630 (CFL GT2), OpenGL 4.6)"], firefox: ["Intel", "Mesa Intel(R) UHD Graphics 630 (CFL GT2), or similar"] },
};
/** Names for the other sizes a browser may report it can show. */
const moreScreenNames: Record<string, string> = {
  "1280x720": "HD", "1280x800": "WXGA", "1470x956": "MacBook Air 13″", "1710x1107": "MacBook Air 15″", "1710x1112": "MacBook Air 15″",
  "2240x1260": "iMac 24″", "3440x1440": "Ultrawide QHD", "3840x1600": "Ultrawide", "3840x2160": "4K",
};
const searchEngines: [string, string][] = [["google", "Google"], ["bing", "Bing"], ["duckduckgo", "DuckDuckGo"], ["yahoo", "Yahoo"]];

export function screenText(w: number, h: number): string {
  const name = screens.find((s) => s.w === w && s.h === h)?.name ?? moreScreenNames[`${w}x${h}`] ?? "";
  return `${w} × ${h}${name === "" ? "" : `  ${name}`}`;
}

/** Lays views out in a line, wrapping to the next when they don't fit. */
export function FlowLayout({ spacing = 6, lineSpacing = 6, children, className, style }: { spacing?: number; lineSpacing?: number; children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <div className={cx("pe-flow", className)} style={{ columnGap: spacing, rowGap: lineSpacing, ...style }}>
      {children}
    </div>
  );
}

/** A whole-number field (`TextField(value:format: .number.grouping(.never))`). What is typed counts once it is a
 *  number; leaving the field puts back the number it holds. */
function NumberField({ value, onChange, width, label }: { value: number; onChange: (n: number) => void; width: number; label: string }) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    if (Number.parseInt(text, 10) !== value) setText(String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <Input
      value={text}
      width={width}
      aria-label={label}
      inputMode="numeric"
      onChange={(v) => {
        setText(v);
        const t = v.trim();
        if (/^-?\d+$/.test(t)) onChange(Number.parseInt(t, 10));
      }}
      onBlur={() => setText(String(value))}
    />
  );
}

/** One profile's page: what it is along the top, its settings in tabs, a summary beside them, and Save when something changed. */
export function ProfileEditor({ profile, fields: given }: { profile: Profile; fields?: ProfileFields }) {
  useStore();
  const app = useApp();
  const fields = given ?? app.fields;
  if (!fields) return null;
  const changed = app.draft?.changed ?? [];
  const marked = new Set(changed.map(editorTabOf));
  const status = app.statuses[profile.id];
  const state: BrowserState = status?.status ?? "stopped";
  return (
    <div className="pe-page">
      <TopBar
        leading={
          <>
            <BackButton title="Profiles" onClick={() => app.closeProfile()} />
            <Avatar name={fields.name} seed={fields.fingerprint_seed} size={28} />
            <span className="pe-title">{fields.name === "" ? "Untitled profile" : fields.name}</span>
            <StatePill state={state} />
            {state === "starting" && status?.progress && <span className="pe-progress">{status.progress}</span>}
            {state === "starting" && status?.progress && geoDownloadPercent(status.progress) !== null && (
              <span className="pe-download-track" role="progressbar" aria-label="GeoIP database download"
                aria-valuemin={0} aria-valuemax={100} aria-valuenow={geoDownloadPercent(status.progress) ?? 0}>
                <span className="pe-download-fill" style={{ width: `${geoDownloadPercent(status.progress)}%` }} />
              </span>
            )}
          </>
        }
        trailing={
          <>
            <Menu
              className="pe-more"
              align="end"
              title="More"
              aria-label="More"
              items={[
                { label: "Clone", icon: "plus.square.on.square", action: () => app.clone(profile.id) },
                { label: "Clear Data…", icon: "eraser", action: () => (app.sheet = { kind: "clear", ids: [profile.id] }) },
                { label: "Back Up…", icon: "square.and.arrow.up", action: () => (app.sheet = { kind: "backup", ids: [profile.id] }) },
                { divider: true },
                { label: "Delete…", icon: "trash", destructive: true, action: () => (app.deleting = [profile.id]) },
              ]}
            >
              <Icon name="ellipsis" size={13} weight="semibold" />
            </Menu>
            {app.draft && <LaunchButton profile={profile} draft={app.draft} />}
          </>
        }
      />
      <div className="pe-tabs">
        <TabStrip value={app.tab} onChange={(t) => (app.tab = t)} items={editorTabCases.map((t) => ({ value: t, label: editorTabLabel(t), changed: marked.has(t) }))} />
      </div>
      <div className="pe-body">
        <FormPage>
          <Notices fields={fields} status={status} state={state} />
          {app.tab === "identity" && <IdentityTab profile={profile} fields={fields} />}
          {app.tab === "network" && <NetworkTab fields={fields} />}
          {app.tab === "hardware" && <HardwareTab fields={fields} />}
          {app.tab === "behavior" && <BehaviorTab fields={fields} />}
          {app.tab === "compatibility" && <CompatibilityTab fields={fields} />}
          {app.tab === "extensions" && <ExtensionsTab fields={fields} />}
          {app.tab === "warmup" && <WarmupTab profile={profile} warmup={app.warmups[profile.id]} />}
          {app.tab === "logins" && (
            <>
              <SignupDetailsPanel profileId={profile.id} fields={fields} />
              <LoginsTab profileId={profile.id} name={fields.name || "this profile"} fields={fields} active={browserStateIsActive(state)} />
            </>
          )}
          {app.tab === "data" && <DataTab profile={profile} fields={fields} active={browserStateIsActive(state)} />}
        </FormPage>
        <div className="pe-side">
          <ProfileSummary profile={profile} fields={fields} status={status} />
        </div>
      </div>
      {(changed.length > 0 || app.saveError !== undefined) && (
        <SaveBar
          text={changed.length === 1 ? "1 unsaved change" : `${changed.length} unsaved changes`}
          error={app.saveError}
          saving={app.saving}
          canSave={changed.length > 0}
          onRevert={() => app.discard()}
          onSave={() => void app.save()}
        />
      )}
    </div>
  );
}

function geoDownloadPercent(message: string): number | null {
  const match = /^Downloading GeoIP database, (\d+)%$/.exec(message);
  return match ? Math.min(100, Number(match[1])) : null;
}

/** What needs saying about this profile right now, above whichever tab is showing. */
function Notices({ fields, status, state }: { fields: ProfileFields; status: StatusInfo | undefined; state: BrowserState }) {
  useStore();
  const app = useApp();
  const blocked = app.launchBlocked(fields.engine);
  return (
    <>
      {state === "error" && status?.error && (
        <InlineNotice tone="error" text={status.error} title="The browser didn't start.">
          {status.error.startsWith("The proxy didn't connect") && hasProxySession(fields.proxy) && app.draft?.changed.includes("proxy") !== true && (
            <Button onClick={() => app.setField("proxy", withNewProxySession(fields.proxy))}>New Proxy Session</Button>
          )}
          <Button onClick={() => void app.launchSelected()}>{app.draft?.isDirty === true ? "Save and Try Again" : "Try Again"}</Button>
        </InlineNotice>
      )}
      {blocked !== undefined && !browserStateIsActive(state) && <InlineNotice tone="caution" text={blocked} />}
      {browserStateIsActive(state) && <InlineNotice tone="caution" text="This profile is open. Saved changes apply the next time it launches." />}
    </>
  );
}

// MARK: Summary

/** The profile at a glance, beside its settings: what sites will see, and where it stands. */
export function ProfileSummary({ profile, fields, status }: { profile: Profile; fields: ProfileFields; status: StatusInfo | undefined }) {
  useStore();
  const app = useApp();
  const state: BrowserState = status?.status ?? "stopped";
  const warmup = app.warmups[profile.id];
  const proxy = proxyLabel(fields.proxy);
  const cdp = status?.cdp_ws;
  return (
    <div className="pe-summary">
      <Block title="What sites see">
        <Fact label="Browser" value={engineName(fields.engine)} />
        <Fact label="Network" value={proxy ? `${proxy.scheme} ${proxy.host}` : "Direct connection"} />
        <Fact label="Time zone" value={fields.geoip ? "Matches the exit IP" : fields.timezone === "" ? "System" : fields.timezone} />
        <Fact label="Language" value={fields.geoip ? "Matches the exit IP" : fields.locale === "" ? "System" : fields.locale} />
        <Fact label="Screen" value={engineScreenFromSeed(fields.engine) ? "Matched to seed" : screenText(fields.screen_w, fields.screen_h)} bad={!app.screenFits(fields)} />
        <Fact label="Graphics" value={fields.gpu_mode === "auto" ? "Matched to seed" : fields.gpu_renderer === "" ? "Custom" : fields.gpu_renderer} />
        <Fact label="Seed" value={String(fields.fingerprint_seed)} bad={!seedValid(fields)} />
      </Block>
      <Block title="Profile">
        <Fact label="Group" value={app.group(fields.group_id)?.name ?? "Ungrouped"} />
        <Fact label="Last launched" value={timeAgo(profile.last_launched_at) ?? "Never"} />
        <Fact label="Last run" value={lastRunText(profile)} />
        {browserStateIsActive(state) && status?.license_key && <Fact label="License key" value={status.license_key} />}
        {warmup && warmupIsOpen(warmup) && (
          <div className="pe-fact">
            <span className="pe-fact-label">Warm-up</span>
            <Spacer />
            <Button kind="textLink" onClick={() => (app.tab = "warmup")}>
              {warmupStanding(warmup)}
            </Button>
          </div>
        )}
      </Block>
      {fields.tags.length > 0 && (
        <div className="pe-block pe-block-tags">
          <div className="pe-block-title">Tags</div>
          <FlowLayout spacing={5} lineSpacing={5}>
            {fields.tags.map((t) => (
              <TagChip key={t.tag} tag={t} />
            ))}
          </FlowLayout>
        </div>
      )}
      {cdp && (
        <div className="pe-block pe-block-tags">
          <div className="pe-cdp-head">
            <span className="pe-block-title">Automation endpoint</span>
            <Spacer />
            <CopyButton text={cdp} what="endpoint" />
          </div>
          <div className="pe-cdp mono selectable">{cdp}</div>
        </div>
      )}
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="pe-block">
      <div className="pe-block-title">{title}</div>
      <div className="pe-block-rows">{children}</div>
    </div>
  );
}

/** "Check orders, 2 h ago": the flow or warm-up that last started in the profile, and when. */
function lastRunText(p: Profile): string {
  const when = timeAgo(p.last_run_at);
  if (!when) return "Never";
  return p.last_run_name ? `${p.last_run_name}, ${when}` : when;
}

function Fact({ label, value, bad = false }: { label: string; value: string; bad?: boolean }) {
  return (
    <div className="pe-fact">
      <span className="pe-fact-label">{label}</span>
      <MiddleText text={value} title={value} className="pe-fact-value" style={{ color: bad ? Paint.bad : Paint.text }} />
    </div>
  );
}

// MARK: Tabs

/** The system the engines show sites: this computer's own. */
const systemName = platform === "mac" ? "a Mac" : platform === "windows" ? "Windows" : "Linux";

const engineSummary: Record<Engine, string> = {
  cloak: "Chromium. Each open profile uses one of your license keys.",
  "aliasmode-chromium": "Open-source Chromium. Needs no license key, so any number can run at once. Works with sync and the automation API.",
  "aliasmode-firefox":
    `Open-source Firefox built on Camoufox. Needs no license key. Shows sites Firefox on ${systemName}. Chrome extensions and the CDP endpoint aren't available.`,
  clearcote:
    `Clearcote's licensed Chromium 155, with its private stealth patches. Needs your Clearcote key: a free key opens one Clearcote profile at a time, Pro up to 250. Shows sites ${systemName}; the seed also sets the screen.`,
};

export function IdentityTab({ profile, fields }: { profile: Profile; fields: ProfileFields }) {
  useStore();
  const app = useApp();
  const [tagText, setTagText] = useState("");
  const [tagColor, setTagColor] = useState(tagColors[0]);
  const nameField = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (app.focusName) {
      app.focusName = false;
      nameField.current?.focus();
    }
  }, [app, app.focusName]);

  const note = (engine: Engine): string | undefined => {
    switch (engine) {
      case "cloak":
        return "License key";
      case "clearcote":
        return app.clearcoteKeyCount > 0 ? "Key added" : "Needs a key";
      default: {
        const info = app.engines[engine];
        if (!info) return undefined;
        return !info.supported ? "Not for this computer" : info.installed ? "Installed" : `${Math.round(info.size / 1e6)} MB download`;
      }
    }
  };

  const addTag = () => {
    const t = tagText.trim();
    if (t !== "" && !fields.tags.some((x) => x.tag === t)) app.setField("tags", [...fields.tags, { tag: t, color: tagColor }]);
    setTagText("");
  };

  const seedOK = seedValid(fields);
  return (
    <>
      <div className="pe-engines">
        <div className="pe-engines-head">
          <div className="pe-engines-title">Browser</div>
          <div className="pe-callout">The engine this profile runs on. Each one is a different browser to sites.</div>
        </div>
        <div className="pe-engine-grid">
          {engineCases.map((e) => (
            <EngineTile
              key={e}
              engine={e}
              note={note(e)}
              on={fields.engine === e}
              disabled={app.engines[e]?.supported === false}
              action={() => app.setField("engine", e)}
            />
          ))}
        </div>
        <div className="pe-callout pe-pad2">{engineSummary[fields.engine] ?? ""}</div>
        {profile.last_launched_at != null && fields.engine !== profile.engine && (
          <InlineNotice
            tone="caution"
            text={`This profile was used with ${engineName(profile.engine)}. With ${engineName(fields.engine)} sites see a different browser, and its logins and history may not carry over. A new profile is the cleaner choice for a new identity.`}
          />
        )}
      </div>

      <Panel title="Identity">
        <Row label="Profile name">
          <Input ref={nameField} value={fields.name} onChange={(v) => app.setField("name", v)} prompt="Profile name" aria-label="Profile name" width={280} />
        </Row>
        <Row
          label={
            <>
              {"Fingerprint seed"}
              {seedOK ? (
                <span>Each seed produces one consistent fingerprint. A new seed makes this a different browser to every site.</span>
              ) : (
                <span style={{ color: Paint.bad }}>Use a number from 10000 to 99999.</span>
              )}
            </>
          }
        >
          <NumberField value={fields.fingerprint_seed} onChange={(n) => app.setField("fingerprint_seed", n)} width={90} label="Fingerprint seed" />
          <Button
            icon="dice"
            onClick={() =>
              app.run(async () => {
                const seed = await app.api.newSeed();
                if (app.open === profile.id) app.setField("fingerprint_seed", seed); // not into a profile opened meanwhile
              })
            }
          >
            New Seed
          </Button>
        </Row>
        <Row label="Group">
          <Dropdown<string | undefined>
            title="Group"
            value={fields.group_id ?? undefined}
            onChange={(v) => app.setField("group_id", v)}
            current={app.group(fields.group_id)?.name ?? "Ungrouped"}
            width={200}
            options={[{ value: undefined, label: "Ungrouped" }, ...app.groups.map((g) => ({ value: g.id as string | undefined, label: g.name }))]}
          />
        </Row>
      </Panel>

      <Panel title="Tags" footer="Short labels for finding profiles. Search matches them.">
        {fields.tags.length > 0 && (
          <FlowLayout spacing={6} lineSpacing={6}>
            {fields.tags.map((t) => (
              <TagChip key={t.tag} tag={t} onRemove={() => app.setField("tags", fields.tags.filter((x) => x.tag !== t.tag))} />
            ))}
          </FlowLayout>
        )}
        <div className="m-hstack pe-tagadd">
          <Swatches color={tagColor} onChange={setTagColor} />
          <Input value={tagText} onChange={setTagText} onCommit={addTag} prompt="New tag" aria-label="New tag" boxStyle={{ flex: "1 1 auto" }} />
          <Button onClick={addTag} disabled={tagText.trim() === ""}>
            Add
          </Button>
        </div>
      </Panel>

      <Panel title="Notes">
        <NotesField value={fields.notes} onChange={(v) => app.setField("notes", v)} />
      </Panel>
    </>
  );
}

/** The notes, as plain text that grows from 4 lines to 12 (`axis: .vertical`, `.lineLimit(4...12)`). */
function NotesField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const lines = Math.min(12, Math.max(4, value.split("\n").length));
  return (
    <textarea
      className="pe-notes"
      aria-label="Notes"
      placeholder="Accounts, purpose, anything worth remembering about this profile"
      value={value}
      rows={lines}
      spellCheck={false}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** One browser engine to choose, as a tile. */
export function EngineTile({ engine, note, on, action, disabled = false }: { engine: Engine; note?: string; on: boolean; action: () => void; disabled?: boolean }) {
  return (
    <button type="button" className={cx("pe-tile", on && "pe-tile-on")} aria-pressed={on} disabled={disabled} onClick={action}>
      <span className="pe-tile-words">
        <span className="pe-tile-name">{engineName(engine)}</span>
        <span className="pe-tile-detail">
          <span>{engineFamily(engine)}</span>
          {note !== undefined && <span>{note}</span>}
        </span>
      </span>
      <Spacer />
      <Tick on={on} round />
    </button>
  );
}

type TestResult = { ok: ProxyResult } | { error: string };

export function NetworkTab({ fields }: { fields: ProfileFields }) {
  useStore();
  const app = useApp();
  const [result, setResult] = useState<TestResult | undefined>(undefined);
  const [testing, setTesting] = useState(false);
  const [rpBusy, setRpBusy] = useState<string | undefined>(undefined);
  const [rpMsg, setRpMsg] = useState<{ tone: "ok" | "error"; text: string } | undefined>(undefined);
  const current = useRef(fields.proxy);
  current.current = fields.proxy;

  const demandRustProxy = (action: "sim" | "wifi" | "rotate_sim" | "release") => {
    setRpBusy(action);
    setRpMsg(undefined);
    setResult(undefined);
    void (async () => {
      try {
        const s =
          action === "release"
            ? await app.api.rustproxyRelease()
            : await app.api.rustproxyRequest(
                action === "wifi" ? "wifi" : "sim",
                action === "rotate_sim",
              );
        const bat = s.battery_pct >= 0 ? ` • ${s.battery_pct}%` : "";
        const net = s.network ? ` • ${s.network}` : "";
        if (action === "release") {
          setRpMsg({ tone: "ok", text: `Phone released to standby (normal phone)${bat}.` });
        } else {
          app.setField("proxy", s.socks5h_url);
          setRpMsg({
            tone: "ok",
            text: `Live from phone: ${s.exit_ip || "connected"}${net}${bat}`,
          });
        }
      } catch (e) {
        setRpMsg({ tone: "error", text: errorText(e) });
      }
      setRpBusy(undefined);
    })();
  };

  useEffect(() => setResult(undefined), [fields.proxy]);
  // A pool proxy with a change-IP link or a phone: its IP can be changed from here.
  const pooled = app.proxyPool.find((p) => canChangeIp(p) && sameProxyAddress(p.address, fields.proxy));
  // Change IP gives the proxy another exit IP: what Test found before it is about the old one.
  const changingIp = pooled !== undefined && app.proxiesBusy.has(pooled.id);
  useEffect(() => {
    if (changingIp) setResult(undefined);
  }, [changingIp]);

  const test = () => {
    setTesting(true);
    setResult(undefined);
    const proxy = fields.proxy;
    void (async () => {
      let got: TestResult;
      try {
        got = { ok: await app.api.testProxy(proxy) };
      } catch (e) {
        got = { error: errorText(e) };
      }
      if (current.current === proxy) setResult(got); // the address was changed meanwhile: this answer is about the old one
      setTesting(false);
    })();
  };

  return (
    <>
      <Panel title="Proxy" footer="All of this profile's traffic goes through it. Leave empty to connect directly.">
        <div className="pe-stack10">
          <StackedField title="Proxy address" hint="socks5://user:pass@host:port or http://user:pass@host:port">
            <div className="m-hstack">
              <Input mono value={fields.proxy} onChange={(v) => app.setField("proxy", v)} prompt="socks5://user:pass@host:port" aria-label="Proxy address" boxStyle={{ flex: "1 1 auto" }} />
              {hasProxySession(fields.proxy) && (
                <Button
                  title="Your provider keeps one exit IP per session ID. A new ID gets a new exit, for when the old one goes offline."
                  onClick={() => app.setField("proxy", withNewProxySession(fields.proxy))}
                >
                  New Session
                </Button>
              )}
              {pooled && (
                <Button
                  title={`${pooled.phone ? "Turns airplane mode (or mobile data) off and on on the phone this proxy runs on" : "Opens this proxy's change-IP link"} (set on the Proxies page), then checks it again. A browser that is open keeps its connections until they close.`}
                  onClick={() => app.changeProxyIp(pooled.id)}
                  disabled={app.proxiesBusy.has(pooled.id)}
                >
                  {app.proxiesBusy.has(pooled.id) ? "Changing IP…" : "Change IP"}
                </Button>
              )}
              <Button onClick={test} disabled={testing}>
                {testing ? "Testing…" : fields.proxy.trim() === "" ? "Test Connection" : "Test Proxy"}
              </Button>
            </div>
          </StackedField>
          <div className="m-hstack" style={{ flexWrap: "wrap", gap: 6 }}>
            <Button
              small
              icon="globe"
              title="Asks your Mobilerun account for a new proxy in the country you choose, and sets it here"
              onClick={() => (app.sheet = { kind: "newMobilerunProxy", profileId: app.open })}
            >
              New Mobilerun Proxy…
            </Button>
            <Button
              small
              title="Asks your RustProxy Mobile phone (via Cloudflare Worker) to switch to SIM data and return its live SOCKS5H URL"
              disabled={rpBusy !== undefined}
              onClick={() => demandRustProxy("sim")}
            >
              {rpBusy === "sim" ? "Starting SIM…" : "RustProxy SIM"}
            </Button>
            <Button
              small
              title="Toggles Airplane Mode on your RustProxy Mobile phone, switches to SIM data, and updates this profile with the new IP & URL"
              disabled={rpBusy !== undefined}
              onClick={() => demandRustProxy("rotate_sim")}
            >
              {rpBusy === "rotate_sim" ? "Rotating IP…" : "Rotate SIM IP"}
            </Button>
            <Button
              small
              title="Asks your RustProxy Mobile phone to switch to Wi-Fi and return its live SOCKS5H URL"
              disabled={rpBusy !== undefined}
              onClick={() => demandRustProxy("wifi")}
            >
              {rpBusy === "wifi" ? "Starting Wi-Fi…" : "RustProxy Wi-Fi"}
            </Button>
            <Button
              small
              title="Turns off the proxy on your phone so it runs as a normal user phone to save battery"
              disabled={rpBusy !== undefined}
              onClick={() => demandRustProxy("release")}
            >
              {rpBusy === "release" ? "Releasing…" : "Release Phone"}
            </Button>
          </div>
          {rpMsg && <InlineNotice tone={rpMsg.tone === "ok" ? "info" : "error"} text={rpMsg.text} title={rpMsg.tone === "ok" ? "RustProxy Mobile." : "RustProxy failed."} />}
          {result && "error" in result && <InlineNotice tone="error" text={result.error} title="Connection failed." />}
          {result && "ok" in result && (
            <div className="pe-proxyresult">
              <span className="pe-callout">Exit IP</span>
              <span className="pe-callout">Time zone</span>
              <span className="pe-callout">Language</span>
              <span className="pe-callout">Response</span>
              <span className="mono selectable">
                {result.ok.ip}
                {result.ok.country && <span title={result.ok.country}> {countryFlag(result.ok.country)} {result.ok.country}</span>}
              </span>
              <span>{result.ok.timezone ?? "Unknown"}</span>
              <span>{result.ok.locale ?? "Unknown"}</span>
              <span>{Math.round(result.ok.latency_ms)} ms</span>
            </div>
          )}
        </div>
      </Panel>

      <Panel title="Time zone and language">
        <Switch checked={fields.geoip} onChange={(v) => app.setField("geoip", v)}>
          <Explained
            title="Match the exit IP"
            hint="Sets the time zone and language from where the proxy exits, or from your own IP without a proxy. Sites compare these with your IP."
          />
        </Switch>
        <Disabled when={fields.geoip}>
          <Row label="Time zone">
            <Input value={fields.timezone} onChange={(v) => app.setField("timezone", v)} prompt="America/New_York" aria-label="Time zone" width={240} disabled={fields.geoip} />
          </Row>
        </Disabled>
        <Disabled when={fields.geoip}>
          <Row label="Language">
            <Input value={fields.locale} onChange={(v) => app.setField("locale", v)} prompt="en-US" aria-label="Language" width={240} disabled={fields.geoip} />
          </Row>
        </Disabled>
      </Panel>
      <Panel title="Data meter and saver" footer="Counts network traffic transferred by this profile (including through its proxy).">
        <Row label={<Explained title="Data used" hint="Total bytes transferred across browsing, warm-ups, and flow runs." />}>
          <div className="m-hstack" style={{ gap: 8 }}>
            <span className="mono" style={{ fontWeight: 500 }}>
              {formatBytes(app.open ? (app.traffic[app.open]?.bytes ?? 0) : 0)}
            </span>
            {app.open && (app.traffic[app.open]?.blocked ?? 0) > 0 && (
              <span className="pe-callout" style={{ color: Paint.text2 }}>
                {plural(app.traffic[app.open]?.blocked ?? 0, "media request")} blocked
              </span>
            )}
            <Button
              small
              disabled={!app.open || ((app.traffic[app.open]?.bytes ?? 0) === 0 && (app.traffic[app.open]?.blocked ?? 0) === 0)}
              onClick={() => app.open && app.resetTraffic(app.open)}
            >
              Reset
            </Button>
          </div>
        </Row>
        <Switch checked={fields.data_saver === true} onChange={(v) => app.setField("data_saver", v)}>
          <Explained
            title="Data saver (block images and video)"
            hint="Aborts image and video requests to save residential proxy bandwidth. Off by default because it can break picture steps, some captchas, and sites that require images."
          />
        </Switch>
      </Panel>
      <Panel title="Check">
        <Row
          label={
            <Explained
              title="Check this profile"
              hint="Opens a hidden copy with this fingerprint and proxy and looks at what sites see: IP, time zone, language, WebRTC and DNS."
            />
          }
        >
          <Button
            icon="checkmark.shield"
            disabled={app.dirty}
            title={app.dirty ? "Save your changes first: the check uses the saved settings." : undefined}
            onClick={() => app.open && (app.sheet = { kind: "check", id: app.open })}
          >
            Check Profile…
          </Button>
        </Row>
      </Panel>
    </>
  );
}

export function HardwareTab({ fields }: { fields: ProfileFields }) {
  useStore();
  const app = useApp();
  const [custom, setCustom] = useState(false);
  // Each browser is offered only what it can show: Clearcote nothing (its seed decides), AliasMode Firefox the
  // sizes the real computers it copies have (its runner says which), the Chromium engines any size, a typed one included.
  const engine = fields.engine;
  const fromSeed = engineScreenFromSeed(engine);
  const only = app.screenSizes(engine);
  const offered = only ? only.map((s) => new ScreenChoice(s[0], s[1], "")) : screens;
  const anySize = only === undefined && !fromSeed;
  const key = `${fields.screen_w}x${fields.screen_h}`;
  const showCustom = anySize && (custom || !offered.some((s) => s.key === key));
  const options: DropdownOption<string>[] = offered.map((s) => ({ value: s.key, label: screenText(s.w, s.h) }));
  if (anySize) options.push({ divider: true }, { value: "custom", label: "Custom size" });
  const firefox = engine === "aliasmode-firefox";

  return (
    <>
      <Panel
        title="Screen"
        footer={
          fromSeed
            ? "Clearcote takes the screen from the seed, so this setting doesn't apply to it."
            : only !== undefined
              ? `${engineName(engine)} copies real computers, so it offers only the screen sizes they have.`
              : undefined
        }
      >
        <Row label={<Explained title="Screen resolution" hint="What sites see as the monitor size. The window itself can be any size." />}>
          {fromSeed ? (
            // Words, not a greyed-out dropdown: there is nothing to choose, and a dropdown that won't open reads as broken.
            <span style={{ color: Paint.text2 }}>Matched to seed</span>
          ) : (
            <Dropdown
              title="Screen resolution"
              value={showCustom ? "custom" : key}
              onChange={(v) => {
                setCustom(v === "custom");
                const s = offered.find((o) => o.key === v);
                if (s) app.editFields((f) => {
                  f.screen_w = s.w;
                  f.screen_h = s.h;
                });
              }}
              current={showCustom ? "Custom size" : screenText(fields.screen_w, fields.screen_h)}
              width={250}
              options={options}
            />
          )}
        </Row>
        {showCustom && (
          <Row label="Width">
            <NumberField value={fields.screen_w} onChange={(n) => app.setField("screen_w", n)} width={100} label="Width" />
          </Row>
        )}
        {showCustom && (
          <Row label="Height">
            <NumberField value={fields.screen_h} onChange={(n) => app.setField("screen_h", n)} width={100} label="Height" />
          </Row>
        )}
      </Panel>
      {!app.screenFits(fields) && (
        <InlineNotice
          tone="caution"
          text={`${engineName(engine)} can't show a ${fields.screen_w} × ${fields.screen_h} screen, because none of the computers it copies has one. Sites see a screen it picks itself until you choose a size from the list.`}
        />
      )}

      <Panel title="Graphics card">
        <Row
          label={
            <Explained
              title="GPU"
              hint={
                fields.gpu_mode === "auto"
                  ? "The seed picks a graphics card that fits this computer, so the rest of the hardware stays consistent."
                  : "A graphics card that doesn't match this computer can be detected. Use only if you know you need it."
              }
            />
          }
        >
          <Dropdown<GPUMode>
            title="GPU"
            value={fields.gpu_mode}
            onChange={(v) => app.setField("gpu_mode", v)}
            current={fields.gpu_mode === "auto" ? "Match the seed" : "Custom"}
            width={180}
            options={[
              { value: "auto", label: "Match the seed" },
              { value: "custom", label: "Custom" },
            ]}
          />
        </Row>
        {fields.gpu_mode === "custom" && (
          <StackedField title="WebGL vendor">
            <Input value={fields.gpu_vendor} onChange={(v) => app.setField("gpu_vendor", v)} prompt={gpuExamples[platform][firefox ? "firefox" : "chromium"][0]} aria-label="WebGL vendor" />
          </StackedField>
        )}
        {fields.gpu_mode === "custom" && (
          <StackedField title="WebGL renderer">
            <Input
              value={fields.gpu_renderer}
              onChange={(v) => app.setField("gpu_renderer", v)}
              prompt={gpuExamples[platform][firefox ? "firefox" : "chromium"][1]}
              aria-label="WebGL renderer"
            />
          </StackedField>
        )}
      </Panel>
    </>
  );
}

export function BehaviorTab({ fields }: { fields: ProfileFields }) {
  useStore();
  const app = useApp();
  return (
    <>
      <Panel title="Input">
        <Switch checked={fields.humanize} onChange={(v) => app.setField("humanize", v)}>
          <Explained title="Human-like input" hint="Automated mouse movement, typing and scrolling get natural timing and curves." />
        </Switch>
        <Disabled when={!fields.humanize}>
          <Row label="Pace">
            <Dropdown<HumanPreset>
              title="Pace"
              value={fields.human_preset}
              onChange={(v) => app.setField("human_preset", v)}
              current={fields.human_preset === "careful" ? "Careful, slower" : "Normal"}
              width={180}
              disabled={!fields.humanize}
              options={[
                { value: "default", label: "Normal" },
                { value: "careful", label: "Careful, slower" },
              ]}
            />
          </Row>
        </Disabled>
      </Panel>
      <Panel title="Launch">
        <Switch checked={fields.auto_launch} onChange={(v) => app.setField("auto_launch", v)}>
          Open when Masq starts
        </Switch>
        <Switch checked={fields.restore_tabs} onChange={(v) => app.setField("restore_tabs", v)}>
          <Explained title="Restore tabs from last time" hint="Reopens the tabs that were open when this profile last closed." />
        </Switch>
        <Switch checked={fields.capture_preview} onChange={(v) => app.setField("capture_preview", v)}>
          <Explained title="Keep a preview screenshot" hint="Captures the page every 30 seconds while open. The latest one shows on the Data tab." />
        </Switch>
      </Panel>
      <Panel title="Start pages" note="Opened at launch when there are no tabs to restore.">
        <StringListEditor values={fields.start_urls} onChange={(v) => app.setField("start_urls", v)} placeholder="https://example.com" addLabel="Add Page" />
      </Panel>
    </>
  );
}

export function CompatibilityTab({ fields }: { fields: ProfileFields }) {
  useStore();
  const app = useApp();
  const searchPicker = (title: string, hint: string) => (
    <Row label={<Explained title={title} hint={hint} />}>
      <Dropdown
        title={title}
        value={fields.search_engine}
        onChange={(v) => app.setField("search_engine", v)}
        current={searchEngines.find((s) => s[0] === fields.search_engine)?.[1] ?? fields.search_engine}
        width={180}
        options={searchEngines.map(([value, label]) => ({ value, label }))}
      />
    </Row>
  );

  if (fields.engine === "cloak") {
    const proxyOK = transparentProxyValid(fields);
    return (
      <Panel title="Sites and sign-ins">
        <Switch checked={fields.allow_3p_cookies} onChange={(v) => app.setField("allow_3p_cookies", v)}>
          <Explained title="Allow third-party cookies" hint="Needed by many sign-in, single sign-on and verification flows." />
        </Switch>
        <Switch checked={fields.transparent_proxy} onChange={(v) => app.setField("transparent_proxy", v)}>
          {"Transparent proxy connection"}
          {proxyOK ? (
            <span>A stronger connection mode that hides proxy traces. Needs an http:// proxy with a username and password.</span>
          ) : (
            <span style={{ color: Paint.bad }}>Set an http://user:pass@host:port proxy on the Network tab, or turn this off.</span>
          )}
        </Switch>
        <Switch checked={fields.portable_cookies} onChange={(v) => app.setField("portable_cookies", v)}>
          <Explained
            title="Portable cookies"
            hint="Lets logins move with this profile to another computer. Only cookies saved while this is on are portable, so turn it on before signing in."
          />
        </Switch>
        {searchPicker("Default search engine", "A choice made inside the browser's own settings takes priority.")}
      </Panel>
    );
  }
  return (
    <Panel
      title="Search"
      footer={`Third-party cookies, the transparent proxy connection and portable cookies are CloakBrowser features. ${engineName(fields.engine)} uses its own defaults.`}
    >
      {searchPicker("Search engine for warm-ups", "Warm-up sessions search here first.")}
    </Panel>
  );
}

export function ExtensionsTab({ fields }: { fields: ProfileFields }) {
  useStore();
  const app = useApp();
  const firefox = fields.engine === "aliasmode-firefox";
  const [link, setLink] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<{ title: string; text: string } | undefined>(undefined);
  const failed = (title: string, e: unknown) => setError({ title, text: errorText(e) });
  /** The library extension being updated or removed: one at a time. */
  const [working, setWorking] = useState<{ id: string; what: string } | undefined>(undefined);
  const [removing, setRemoving] = useState<ExtensionInfo | undefined>(undefined);
  const [checking, setChecking] = useState(false);
  const [updatingAll, setUpdatingAll] = useState(false);
  useEffect(() => {
    app.loadExtensions().catch((e) => failed("Couldn't read the extension library.", e));
  }, [app]);

  // The draft as it is now: an add finishes after other edits may have been made.
  const current = () => app.fields?.extension_paths ?? fields.extension_paths;
  const library = new Set(app.extensions.map((e) => e.path));
  const setUsed = (path: string, on: boolean) => {
    const now = current();
    if (on && !now.includes(path)) app.setField("extension_paths", [...now, path]);
    if (!on) app.setField("extension_paths", now.filter((p) => p !== path));
  };
  const add = () => {
    const wanted = link.trim();
    if (wanted === "" || adding) return;
    const profile = app.open;
    const known = new Set(app.extensions.map((e) => e.id));
    setAdding(true);
    setError(undefined);
    void (async () => {
      try {
        const ext = await app.api.addExtension(wanted);
        await app.loadExtensions();
        if (app.open === profile) setUsed(ext.path, true); // not into another profile opened meanwhile
        setLink("");
        app.notify(known.has(ext.id) ? `${ext.name} was already in your library, so nothing was downloaded` : `${ext.name} added to your library`);
      } catch (e) {
        failed("Couldn't add the extension.", e);
      }
      setAdding(false);
    })();
  };
  const inLibrary = (e: ExtensionInfo, what: string, title: string, work: () => Promise<void>) => {
    setWorking({ id: e.id, what });
    setError(undefined);
    void (async () => {
      try {
        await work();
      } catch (err) {
        failed(title, err);
      }
      await app.loadExtensions().catch(() => {});
      setWorking(undefined);
    })();
  };
  const update = (e: ExtensionInfo) =>
    inLibrary(e, "Updating…", `Couldn't update ${e.name}.`, async () => {
      const now = await app.api.updateExtension(e.id);
      app.notify(now.version === e.version ? `${e.name} is up to date` : `${e.name} updated to version ${now.version}`);
    });
  const remove = (e: ExtensionInfo) =>
    inLibrary(e, "Removing…", `Couldn't remove ${e.name}.`, async () => {
      await app.api.removeExtension(e.id);
      // The core took it out of every saved profile; this one's unsaved changes lose it too.
      if (current().includes(e.path)) app.setField("extension_paths", current().filter((p) => p !== e.path));
      await app.reload();
      app.notify(`${e.name} removed from your library`);
    });
  const users = (e: ExtensionInfo) => app.profiles.filter((p) => p.extension_paths.includes(e.path)).length;
  const pending = app.extensions.filter((e) => e.newer !== undefined);
  const busy = adding || checking || updatingAll || working !== undefined;
  const check = () => {
    setChecking(true);
    setError(undefined);
    void (async () => {
      try {
        app.extensions = await app.api.checkExtensions();
        const found = app.extensions.filter((e) => e.newer !== undefined).length;
        app.notify(found === 0 ? "Every extension in your library is up to date" : `${plural(found, "update")} available`);
      } catch (e) {
        failed("Couldn't check for updates.", e);
      }
      setChecking(false);
    })();
  };
  /** Updates each extension the check found a newer build of, one after another. One a browser is using is passed
   *  over (its files are in use) and said so; the others still update. */
  const updateAll = () => {
    const list = pending;
    setUpdatingAll(true);
    setError(undefined);
    void (async () => {
      const done: string[] = [], problems: string[] = [];
      for (const e of list) {
        setWorking({ id: e.id, what: "Updating…" });
        try {
          await app.api.updateExtension(e.id);
          done.push(e.name);
        } catch (err) {
          problems.push(errorText(err));
        }
      }
      setWorking(undefined);
      await app.loadExtensions().catch(() => {});
      if (done.length > 0) app.notify(done.length === 1 ? `${done[0]} updated` : `${plural(done.length, "extension")} updated`);
      if (problems.length > 0) setError({ title: problems.length === 1 ? "One extension wasn't updated." : `${problems.length} extensions weren't updated.`, text: problems.join("\n") });
      setUpdatingAll(false);
    })();
  };

  const chooseFolder = () =>
    app.run(async () => {
      const paths = await askOpenPaths({ folders: true });
      const now = current();
      const add = paths.filter((p) => !now.includes(p));
      if (add.length > 0) app.setField("extension_paths", [...now, ...add]);
    });

  if (firefox) {
    return (
      <>
        <Panel title="Extensions">
          <span style={{ color: Paint.text2 }}>Chrome extensions don't run in Firefox. Use a Chromium engine to load them.</span>
        </Panel>
        <LaunchArgsPanel fields={fields} firefox />
      </>
    );
  }
  return (
    <>
      <Panel title="Chrome Web Store" note="Each extension is downloaded once into Masq's library. Switch it on here for every profile that should load it.">
        <div className="m-hstack">
          <Input
            value={link}
            onChange={setLink}
            onCommit={add}
            disabled={adding}
            prompt="https://chromewebstore.google.com/detail/…"
            aria-label="Chrome Web Store link"
            boxStyle={{ flex: "1 1 auto" }}
          />
          <Button icon="plus" onClick={add} disabled={adding || link.trim() === ""}>
            {adding ? "Adding…" : "Add"}
          </Button>
        </div>
        {error !== undefined && <InlineNotice tone="error" text={error.text} title={error.title} />}
        {app.extensions.length === 0 ? (
          <span style={{ color: Paint.text2 }}>Your library is empty. Paste an extension's store link above to add it.</span>
        ) : (
          app.extensions.map((e) => (
            <div key={e.id} className="m-hstack">
              <Switch className="pe-extension" checked={fields.extension_paths.includes(e.path)} onChange={(on) => setUsed(e.path, on)} disabled={working?.id === e.id}>
                {e.name}
                {working?.id === e.id
                  ? working.what
                  : e.newer !== undefined
                    ? `${e.version !== "" ? `Version ${e.version} · ` : ""}${e.newer} available`
                    : e.version !== "" && `Version ${e.version}`}
              </Switch>
              <Menu
                kind="plain"
                className="pe-extmore"
                icon="ellipsis"
                align="end"
                title="More"
                aria-label={`More for ${e.name}`}
                disabled={busy}
                items={[
                  e.newer !== undefined
                    ? { label: `Update to ${e.newer}`, icon: "arrow.clockwise", action: () => update(e), help: "Downloads the store's newest version" }
                    : { label: "Update", icon: "arrow.clockwise", action: () => update(e), help: "Downloads the store's newest version, if there is one" },
                  { label: "Remove from Library…", icon: "trash", destructive: true, action: () => setRemoving(e) },
                ]}
              />
            </div>
          ))
        )}
        {app.extensions.length > 0 && (
          <div className="m-hstack">
            <span style={{ color: Paint.text2 }}>
              {pending.length > 0 ? `${plural(pending.length, "update")} available.` : "Masq looks for updates when it starts and every six hours."}
            </span>
            <Spacer />
            <Button small icon="arrow.clockwise" onClick={check} disabled={busy}>
              {checking ? "Checking…" : "Check for Updates"}
            </Button>
            {pending.length > 0 && (
              <Button small kind="primary" icon="arrow.down.circle" onClick={updateAll} disabled={busy}>
                {updatingAll ? "Updating…" : pending.length === 1 ? "Update" : "Update All"}
              </Button>
            )}
          </div>
        )}
      </Panel>
      <Alert
        open={removing !== undefined}
        title={`Remove ${removing?.name ?? "the extension"} from your library?`}
        message={removing && (users(removing) > 0
          ? `It's switched on in ${plural(users(removing), "profile")}. It will be taken out of ${users(removing) === 1 ? "it" : "them"}. You can add it again from the store later.`
          : "It isn't switched on in any profile. You can add it again from the store later.")}
        buttons={[
          { label: "Cancel", role: "cancel" },
          { label: "Remove", role: "destructive", action: () => removing && remove(removing) },
        ]}
        onClose={() => setRemoving(undefined)}
      />
      <Panel title="Unpacked folders" note="Your own unpacked Chrome extension folders, loaded every launch.">
        <StringListEditor
          values={fields.extension_paths.filter((p) => !library.has(p))}
          onChange={(v) => app.setField("extension_paths", [...current().filter((p) => library.has(p)), ...v])}
          placeholder={platform === "windows" ? "C:\\path\\to\\extension" : "/path/to/extension"}
          addLabel="Add Path"
          mono
        />
        <div className="m-hstack">
          <span style={{ color: Paint.text2 }}>Or pick the extension's folder</span>
          <Spacer />
          <Button small icon="folder" onClick={chooseFolder}>
            Choose Folder…
          </Button>
        </div>
      </Panel>
      <LaunchArgsPanel fields={fields} firefox={false} />
    </>
  );
}

function LaunchArgsPanel({ fields, firefox }: { fields: ProfileFields; firefox: boolean }) {
  const app = useApp();
  return (
    <Panel title="Launch arguments" note={`Extra ${firefox ? "Firefox" : "Chromium"} switches. For advanced use; a wrong switch can stop the browser from starting.`}>
      <StringListEditor values={fields.launch_args} onChange={(v) => app.setField("launch_args", v)} placeholder="--disable-features=Translate" addLabel="Add Argument" mono />
    </Panel>
  );
}

export function DataTab({ profile, fields, active }: { profile: Profile; fields: ProfileFields; active: boolean }) {
  useStore();
  const app = useApp();
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<string | undefined>(undefined);
  const noSheet = app.sheet === undefined;

  const exportCookies = () => {
    const safe = fields.name.replace(/[^\p{L}\p{N}_.-]+/gu, "_");
    void (async () => {
      let path: string | null;
      try {
        path = await askSavePath(`${safe}-cookies.json`, ["json", "txt"]);
      } catch (e) {
        app.notify(errorText(e), true);
        return;
      }
      if (!path) return;
      setBusy(true);
      if (await app.attempt(() => app.api.exportCookies(profile.id, path.endsWith(".txt") ? "netscape" : "json", path))) app.notify("Cookies exported");
      setBusy(false);
    })();
  };

  const importCookies = () => {
    void (async () => {
      let path: string | undefined;
      try {
        path = (await askOpenPaths({ types: ["json", "txt"] }))[0];
      } catch (e) {
        app.notify(errorText(e), true);
        return;
      }
      if (!path) return;
      setBusy(true);
      await app.attempt(async () => {
        const { imported: n, session } = await app.api.importCookies(profile.id, path);
        app.notify(
          `Imported ${plural(n, "cookie")}.` +
            (session > 0
              ? ` ${session === n ? "They are" : `${session} of them are`} session cookies, which last only while the browser is open: open the profile and import them there to keep them.`
              : ""),
        );
      });
      setBusy(false);
    })();
  };

  // Again after Clear, which may have removed it.
  useEffect(() => {
    let gone = false;
    setPreview(undefined);
    if (active) return;
    app.api
      .preview(profile.id)
      .then((url) => {
        if (gone || !url) return;
        const comma = url.indexOf(",");
        if (comma < 0) return;
        setPreview(url.startsWith("data:") ? url : `data:image/png;base64,${url.slice(comma + 1)}`);
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [app, profile.id, active, noSheet]);

  return (
    <>
      <Panel title="Browsing data">
        <Row label={<Explained title="Clear history and data" hint="Choose what to remove: history, cookies, cache, passwords or saved tabs." />}>
          <Button icon="eraser" onClick={() => (app.sheet = { kind: "clear", ids: [profile.id] })}>
            Clear…
          </Button>
        </Row>
        <Row label={<Explained title="Cookies" hint="JSON (Playwright or EditThisCookie) or Netscape cookies.txt." />}>
          <Button icon="square.and.arrow.down" onClick={importCookies} disabled={busy}>
            Import…
          </Button>
          <Button icon="square.and.arrow.up" onClick={exportCookies} disabled={busy}>
            Export…
          </Button>
        </Row>
        <div className="m-hstack">
          <div className="pe-datafolder">
            <StackedField title="Data folder">
              <MiddleText text={profile.user_data_dir} title={profile.user_data_dir} className="mono selectable pe-path" />
            </StackedField>
          </div>
          <CopyButton text={profile.user_data_dir} what="folder path" />
        </div>
      </Panel>
      {preview && !active && (
        <Panel title="Last preview">
          <img className="pe-preview" src={preview} alt={`Last screenshot of ${fields.name}`} />
        </Panel>
      )}
      <Panel title="Profile">
        <Row label={<Explained title="Clone profile" hint="Copies the saved settings into a new profile with a new seed and empty browser data." />}>
          <Button icon="plus.square.on.square" onClick={() => app.clone(profile.id)}>
            Clone
          </Button>
        </Row>
        <Row label={<Explained title="Delete profile" hint={`Its browser data goes to the ${trashName}, so you can still recover it.`} />}>
          <Button icon="trash" destructive onClick={() => (app.deleting = [profile.id])}>
            Delete…
          </Button>
        </Row>
      </Panel>
    </>
  );
}

