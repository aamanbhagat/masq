// Port of MasqUI/SettingsView.swift. Settings is a page of the main window here (the sidebar's Settings row opens
// it), not a window of its own: a top bar, the three parts, and the Save bar. Nothing is kept until Save is pressed.
// The edits live in the app's model, so the Save shortcut and Revert reach them, and leaving the page, closing the
// window or quitting asks (MainWindow shows that question).
import { useEffect, useState } from "react";
import { aiEfforts, aiModels, browserStateIsActive, captchaServices, engineName, type AppSettings, type Engine, type KeyStatus, type McpTunnelStatus, type McpUpdateInfo, type TelegramUser } from "../kit/models";
import { maskKey, plural, errorText } from "../kit/format";
import { checkAppUpdate, openUrl, platform, type AppUpdateInfo } from "../native";
import { useStore } from "../store";
import {
  Alert, Button, CopyButton, Disabled, Dropdown, Explained, FormPage, InlineNotice, Input, InputBox, Panel, PanelRow, Paint, Pill, Row, SaveBar,
  Segmented, Spacer, StackedField, Switch, TopBar,
} from "../ui";
import { useApp } from "./context";
import "./SettingsView.css";
import { ProgressView } from "../ui";
import { OtherAISettings, SignupSettingsTab } from "./SettingsAI";

export type SettingsTab = "licenses" | "browsers" | "ai" | "signup" | "captcha" | "telegram" | "api" | "backup" | "updates";

/** Where CloakBrowser's own tools keep a license key, as this system writes the path. */
const keyFile = platform === "windows" ? "%USERPROFILE%\\.cloakbrowser\\license.key" : "~/.cloakbrowser/license.key";

/** The part Settings opens on next: an Open Settings button chooses its own, once. */
let firstTab: SettingsTab = "licenses";
export function openSettingsAt(tab: SettingsTab): void {
  firstTab = tab;
}

/** Swift's `.capitalized`: each word with a capital first letter and the rest small. */
function capitalized(s: string): string {
  return s.replace(/\p{L}[\p{L}\p{N}']*/gu, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
}

export function SettingsView() {
  useStore();
  const model = useApp();
  const [tab, setTab] = useState<SettingsTab>(firstTab);
  useEffect(() => {
    firstTab = "licenses";
    void model.loadSettings();
  }, [model]);
  const s = model.settingsDraft;

  return (
    <div className="m-settings">
      <TopBar leading={<span className="m-settings-title">Settings</span>} />
      {s ? (
        <>
          <div className="m-settings-tabs">
            <Segmented
              value={tab}
              onChange={setTab}
              width={860}
              aria-label="Settings"
              options={[
                { value: "licenses", label: "Licenses" },
                { value: "browsers", label: "Browsers" },
                { value: "ai", label: "AI" },
                { value: "signup", label: "Sign up" },
                { value: "captcha", label: "Captcha" },
                { value: "telegram", label: "Telegram" },
                { value: "api", label: "Automation API" },
                { value: "backup", label: "Backup" },
                { value: "updates", label: "Updates" },
              ]}
            />
          </div>
          <div className="m-settings-page">
            <FormPage>
              {tab === "browsers" ? (
                <BrowserSettings settings={s} />
              ) : tab === "ai" ? (
                <AISettings settings={s} />
              ) : tab === "signup" ? (
                <SignupSettingsTab settings={s} />
              ) : tab === "captcha" ? (
                <CaptchaSettings settings={s} saved={model.settingsSaved} />
              ) : tab === "telegram" ? (
                <TelegramSettings settings={s} saved={model.settingsSaved} />
              ) : tab === "api" ? (
                <APISettings settings={s} saved={model.settingsSaved} />
              ) : tab === "backup" ? (
                <BackupSettings />
              ) : tab === "updates" ? (
                <UpdatesSettings />
              ) : (
                <LicenseSettings settings={s} saved={model.settingsSaved} />
              )}
            </FormPage>
          </div>
          <SaveBar
            text={model.settingsDirty ? "Unsaved changes" : "No unsaved changes"}
            error={model.settingsError}
            saving={model.savingSettings}
            canSave={model.settingsDirty}
            onRevert={() => model.revertSettings()}
            onSave={() => void model.saveSettings()}
          />
        </>
      ) : model.settingsError !== undefined ? (
        <div className="m-settings-failed">
          <InlineNotice tone="error" text={model.settingsError} />
        </div>
      ) : (
        <div className="m-settings-loading">
          <ProgressView size={16} label="Loading" />
        </div>
      )}
    </div>
  );
}

function LicenseSettings({ settings, saved }: { settings: AppSettings; saved?: AppSettings }) {
  const model = useApp();
  const n = settings.license_keys.length, cc = settings.clearcote_keys.length, mr = settings.mobilerun_keys.length;
  return (
    <>
      <Panel
        title="CloakBrowser keys"
        note={
          n > 0
            ? `${plural(n, "key")}. Each open CloakBrowser profile uses one, so up to ${n} can run at the same time. AliasMode profiles need none.`
            : "Add a CloakBrowser key to launch CloakBrowser profiles. Each open one uses one key. AliasMode profiles need none. Without a key here, Masq uses " + keyFile + " or the CLOAKBROWSER_LICENSE_KEY variable."
        }
      >
        <KeyList
          keys={settings.license_keys}
          onChange={(keys) => (settings.license_keys = keys)}
          savedKeys={saved?.license_keys ?? []}
          licenses={model.info?.licenses ?? undefined}
          prompt="Paste a key, or several at once"
        />
      </Panel>
      <Panel
        title="Clearcote keys"
        note={
          cc > 0
            ? `${plural(cc, "key")}. Each open Clearcote profile takes a seat: one per free key, the plan's number on Pro. When a key is busy on another computer, the next one is used.`
            : "Clearcote profiles need a key from clearcotelabs.com. A free key (sign in with GitHub) opens one Clearcote profile at a time; Pro opens up to 250."
        }
      >
        <KeyList
          keys={settings.clearcote_keys}
          onChange={(keys) => (settings.clearcote_keys = keys)}
          savedKeys={saved?.clearcote_keys ?? []}
          licenses={model.info?.clearcote_licenses ?? undefined}
          prompt="Paste a cc_lic_ key, or several at once"
        />
      </Panel>
      <Panel
        title="Mobilerun keys"
        note={
          mr > 0
            ? `${plural(mr, "key")}. Phones and Connect proxies are combined across all configured Mobilerun accounts; each action routes to the owning account, and new creations fail over automatically when Auto is selected.`
            : "Add one or more Mobilerun API keys (dr_sk_…) for Android cloud phones and Connect proxies. Make keys at cloud.mobilerun.ai under API Keys. Masq keeps them on this computer."
        }
      >
        <KeyList
          keys={settings.mobilerun_keys}
          onChange={(keys) => {
            settings.mobilerun_keys = keys;
            settings.mobilerun_key = keys[0] ?? "";
          }}
          savedKeys={saved?.mobilerun_keys ?? []}
          prompt="Paste a dr_sk_ key, or several at once"
        />
      </Panel>
      <Panel
        title="Clearcote API key"
        note="For Cloud Browsers: browsers on Clearcote's servers, billed to your own Clearcote account (€1 per GB they use). Make a key at clearcotelabs.com under Dashboard → API keys; it starts with cc_live_ and isn't one of the Clearcote license keys above."
      >
        <ApiKey value={settings.clearcote_api_key} onChange={(v) => (settings.clearcote_api_key = v)} prompt="Paste a cc_live_ key" name="Clearcote API key" />
      </Panel>
      <BrightDataPanel settings={settings} />
      <RustProxyPanel settings={settings} />
    </>
  );
}

/** RustProxy Mobile on-demand control via the user's free Cloudflare Worker broker. */
function RustProxyPanel({ settings }: { settings: AppSettings }) {
  const model = useApp();
  const [testing, setTesting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ tone: "ok" | "error"; text: string } | undefined>(undefined);
  const test = () => {
    setTesting(true);
    setStatusMsg(undefined);
    void (async () => {
      try {
        const s = await model.api.rustproxyStatus();
        const bat = s.battery_pct >= 0 ? ` • Battery ${s.battery_pct}%` : "";
        const net = s.network ? ` • ${s.network}` : "";
        setStatusMsg({
          tone: "ok",
          text: s.online
            ? `Phone online (${s.status}${net}${bat})`
            : "Worker reachable, phone currently offline (open RustProxy Mobile & enable Masq Demand Link).",
        });
      } catch (e) {
        setStatusMsg({ tone: "error", text: errorText(e) });
      }
      setTesting(false);
    })();
  };
  return (
    <Panel
      title="RustProxy Mobile (Cloudflare Worker)"
      note="On-demand control for your Android phone running RustProxy Mobile (Vivo V21e 5G). Uses your own free Cloudflare Worker so Masq can request SIM/Wi-Fi proxy URLs, rotate IP via Airplane Mode, and put the phone back in standby."
    >
      <PanelRow className="m-key">
        <Input
          value={settings.rustproxy_worker_url}
          onChange={(v) => (settings.rustproxy_worker_url = v.trim())}
          mono
          plain
          prompt="https://rustproxy-broker.<your-subdomain>.workers.dev"
          aria-label="RustProxy Worker URL"
          autoComplete="off"
          spellCheck={false}
          style={{ flex: "1 1 auto", minWidth: 0 }}
        />
      </PanelRow>
      <ApiKey value={settings.rustproxy_api_key} onChange={(v) => (settings.rustproxy_api_key = v)} prompt="Worker API key (wrangler secret API_KEY)" name="RustProxy Worker API key" />
      <PanelRow>
        <Button small onClick={test} disabled={testing}>
          {testing ? "Checking…" : "Check Phone Status"}
        </Button>
        {statusMsg && <span style={{ fontSize: 12, color: statusMsg.tone === "ok" ? "var(--m-green, #34d399)" : "var(--m-red, #f87171)" }}>{statusMsg.text}</span>}
      </PanelRow>
    </Panel>
  );
}

/** Bright Data Browser API credentials (`brd-customer-...-zone-...`, password, optional host), with URL paste auto-fill. */
function BrightDataPanel({ settings }: { settings: AppSettings }) {
  const [pasteErr, setPasteErr] = useState<string | undefined>(undefined);
  const applyUrl = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setPasteErr(undefined);
      return;
    }
    try {
      const u = new URL(trimmed.includes("://") ? trimmed : `wss://${trimmed}`);
      if (!u.username || !u.password || !u.hostname) {
        setPasteErr("Expected wss://username:password@brd.superproxy.io:9222");
        return;
      }
      settings.brightdata_username = decodeURIComponent(u.username);
      settings.brightdata_password = decodeURIComponent(u.password);
      settings.brightdata_host = u.port ? `${u.hostname}:${u.port}` : u.hostname;
      setPasteErr(undefined);
    } catch {
      setPasteErr("Expected wss://username:password@brd.superproxy.io:9222");
    }
  };
  return (
    <Panel
      title="Bright Data Browser API"
      note="For Cloud Browsers: hosted Scraping Browser sessions on your own Bright Data account (billed per GB, ~$8/GB pay-as-you-go). Sessions support manual live control, DevTools inspect links, and flows; max 60 minutes per session, single-domain, and password entry requires Bright Data KYC."
    >
      <PanelRow className="m-key">
        <Input
          value={settings.brightdata_username}
          onChange={(v) => (settings.brightdata_username = v.trim())}
          mono
          plain
          prompt="brd-customer-xxx-zone-yyy"
          aria-label="Bright Data username"
          autoComplete="off"
          spellCheck={false}
          style={{ flex: "1 1 auto", minWidth: 0 }}
        />
      </PanelRow>
      <ApiKey value={settings.brightdata_password} onChange={(v) => (settings.brightdata_password = v)} prompt="Bright Data zone password" name="Bright Data password" />
      <PanelRow className="m-key">
        <Input
          value={settings.brightdata_host}
          onChange={(v) => (settings.brightdata_host = v.trim())}
          mono
          plain
          prompt="brd.superproxy.io:9222 (default)"
          aria-label="Bright Data host"
          autoComplete="off"
          spellCheck={false}
          style={{ flex: "1 1 auto", minWidth: 0 }}
        />
      </PanelRow>
      <PanelRow className="m-key">
        <Input
          value=""
          onChange={applyUrl}
          mono
          plain
          prompt="Paste full wss://username:password@host:port to fill above"
          aria-label="Paste Bright Data connection URL"
          autoComplete="off"
          spellCheck={false}
          style={{ flex: "1 1 auto", minWidth: 0 }}
        />
      </PanelRow>
      {pasteErr && <InlineNotice tone="error" text={pasteErr} />}
    </Panel>
  );
}

/** One account's API key (Mobilerun, Clearcote cloud), hidden unless asked to show. */
function ApiKey({ value, onChange, prompt, name }: { value: string; onChange: (v: string) => void; prompt: string; name: string }) {
  const [show, setShow] = useState(false);
  return (
    <PanelRow className="m-key">
      <Input
        value={value}
        onChange={(v) => onChange(v.trim())}
        mono
        plain
        type={show || value === "" ? "text" : "password"}
        prompt={prompt}
        aria-label={name}
        autoComplete="off"
        spellCheck={false}
        style={{ flex: "1 1 auto", minWidth: 0 }}
      />
      {value !== "" && (
        <>
          <Button kind="textLink" onClick={() => setShow(!show)}>
            {show ? "Hide" : "Show"}
          </Button>
          <Button kind="icon" icon="minus.circle" aria-label={`Remove the ${name}`} title={`Remove the ${name}`} onClick={() => onChange("")} />
        </>
      )}
    </PanelRow>
  );
}
ApiKey.panelRows = true;

/** A pool of license keys: each admits one browser at a time (or its plan's seats, for Clearcote). Each key is a row
 *  of the panel it is in, and the field to add more is the last. */
function KeyList({ keys, onChange, savedKeys, licenses, prompt }: { keys: string[]; onChange: (keys: string[]) => void; savedKeys: string[]; licenses?: KeyStatus[]; prompt: string }) {
  const model = useApp();
  const [adding, setAdding] = useState("");
  const [show, setShow] = useState(false);

  // The profiles holding each key right now, by the key as the core masks it.
  const holders: Record<string, string[]> = {};
  for (const st of Object.values(model.statuses)) {
    if (!browserStateIsActive(st.status) || !st.license_key) continue;
    (holders[st.license_key] ??= []).push(model.profile(st.id)?.name ?? "a profile");
  }

  // Several keys pasted at once, separated by new lines, spaces or commas, are all added.
  const add = () => {
    const next = [...keys];
    for (const key of adding.split(/[\s,;]+/).filter((k) => k !== "")) if (!next.includes(key)) next.push(key);
    onChange(next);
    setAdding("");
  };

  return (
    <>
      {keys.map((key, i) => {
        const at = savedKeys.indexOf(key);
        const lic = at >= 0 && licenses && at < licenses.length ? licenses[at] : undefined;
        const holder = holders[maskKey(key)]?.join(", ");
        const valid = lic?.valid ?? undefined;
        const limit = lic?.limit ?? undefined;
        const used = lic?.used ?? 0;
        const status = holder !== undefined
          ? `In use by ${holder}`
          : valid === false
            ? "Skipped"
            : limit !== undefined && used >= limit
              ? "In use elsewhere"
              : "Available";
        return (
          <PanelRow key={key} className="m-key">
            <span className="m-key-index">{i + 1}</span>
            <span className="m-key-text mono selectable">{show ? key : maskKey(key)}</span>
            <Spacer min={4} />
            {valid !== undefined ? (
              <Pill
                text={valid ? capitalized(lic?.plan ?? "Valid") : "Invalid"}
                color={valid ? Paint.good : Paint.bad}
                fill={valid ? Paint.goodSoft : Paint.badSoft}
              />
            ) : (
              <span className="m-key-note" title={lic?.reason ?? undefined}>
                {at >= 0 ? "Not checked" : "Checked when saved"}
              </span>
            )}
            {limit !== undefined && limit > 1 && (
              <span className="m-key-note">
                {used} of {limit} seats
              </span>
            )}
            <span className="m-key-status" style={{ color: holder === undefined ? Paint.text2 : Paint.text }} title={holder}>
              {status}
            </span>
            <Button
              kind="icon"
              icon="minus.circle"
              aria-label={`Remove key ${i + 1}`}
              title={`Remove key ${i + 1}`}
              onClick={() => onChange(keys.filter((k) => k !== key))}
            />
          </PanelRow>
        );
      })}
      <PanelRow className="m-key-add">
        <Input
          plain
          mono
          type={show ? "text" : "password"}
          aria-label="Add license keys"
          value={adding}
          onChange={setAdding}
          onCommit={add}
          prompt={keys.length === 0 ? prompt : "Paste another key"}
          style={{ flex: "1 1 auto", minWidth: 0 }}
        />
        <Button kind="icon" icon={show ? "eye.slash" : "eye"} title={show ? "Hide keys" : "Show keys"} aria-label={show ? "Hide keys" : "Show keys"} onClick={() => setShow(!show)} />
        <Button small icon="plus" disabled={adding.trim() === ""} onClick={add}>
          Add
        </Button>
      </PanelRow>
    </>
  );
}
KeyList.panelRows = true;

const aliasEngines: Engine[] = ["aliasmode-chromium", "aliasmode-firefox"];

function BrowserSettings({ settings }: { settings: AppSettings }) {
  const model = useApp();
  const info = model.info;
  return (
    <>
      <Panel
        title="Browser engines"
        note="AliasMode engines are free and open source (github.com/aliasmode). Every browser, the CloakBrowser wrapper and the Clearcote SDK update themselves when Masq starts, and every download is checked against its published SHA-256."
      >
        {model.enginesError !== undefined && (
          <InlineNotice tone="error" text={`Couldn't check which browsers are here: ${model.enginesError}`}>
            <Button onClick={() => void model.loadEngines()}>Try Again</Button>
          </InlineNotice>
        )}
        {aliasEngines.map((engine) => {
          const e = model.engines[engine];
          return (
            <Row
              key={engine}
              label={
                <>
                  <span>
                    {engineName(engine)}
                    {"  "}
                    <span style={{ color: Paint.text2 }}>{e?.version ?? ""}</span>
                  </span>
                  <span>
                    {e === undefined
                      ? model.enginesError !== undefined
                        ? "Couldn't check"
                        : "Checking…"
                      : !e.supported
                        ? "Not available for this computer"
                        : e.installed
                          ? "Installed"
                          : `Not downloaded yet, ${Math.round(e.size / 1e6)} MB`}
                  </span>
                </>
              }
            >
              {e?.installed === true ? (
                <Pill text="Ready" color={Paint.good} fill={Paint.goodSoft} symbol="checkmark" />
              ) : (
                <Button icon="arrow.down.circle" disabled={e?.supported !== true || model.installing !== undefined} onClick={() => model.install(engine)}>
                  {model.installing === engine ? "Downloading…" : "Download"}
                </Button>
              )}
            </Row>
          );
        })}
      </Panel>
      <Panel
        title="CloakBrowser"
        footer={info?.binary_version ? `CloakBrowser ${info.binary_version}, wrapper ${info.wrapper_version ?? "unknown"}` : undefined}
      >
        <Row label={<Explained title="Release channel" hint="Preview gets new browser builds first." />}>
          <Dropdown
            title="Release channel"
            value={settings.release_channel}
            onChange={(v) => (settings.release_channel = v)}
            current={settings.release_channel === "preview" ? "Preview" : "Stable"}
            width={160}
            options={[
              { value: "stable", label: "Stable" },
              { value: "preview", label: "Preview" },
            ]}
          />
        </Row>
        <StackedField title="Python interpreter" hint="Only used by development builds that run without the bundled runner.">
          <Input aria-label="Python interpreter" mono value={settings.python_path} onChange={(v) => (settings.python_path = v)} />
        </StackedField>
      </Panel>
      <Panel
        title="Cache"
        note="A browser's cache keeps copies of pictures, scripts and other files from sites, so pages it has seen open faster. It can grow to hundreds of MB per profile."
      >
        <Switch checked={settings.clear_cache_on_close} onChange={(on) => (settings.clear_cache_on_close = on)}>
          <Explained
            title="Delete the cache when a profile closes"
            hint="Each time a profile's browser closes, whether you close it, a flow or a warm-up does, or it stops by itself, its cache is deleted, the same as Clear history & data → Cache. Cookies, sign-ins, history, passwords, open tabs and extensions stay. Sites load a little slower the next time, as on a first visit. A cache left behind when Masq quit with profiles open is deleted the next time Masq starts. A profile opened while its cache is being deleted waits a moment for that."
          />
        </Switch>
      </Panel>
    </>
  );
}

/** A whole-number field (Swift's `TextField(value:format: .number.grouping(.never))`): what is typed counts once it
 *  is a number; leaving the field with something else puts the number back. */
export function NumberField({ value, onChange, width, label, min, max }: { value: number; onChange: (n: number) => void; width: number; label: string; min: number; max: number }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const take = (t: string) => {
    setText(t);
    // Only a number that can be used: anything else is put back when the field is left.
    const n = /^\s*\d+\s*$/.test(t) ? Number(t.trim()) : NaN;
    if (n >= min && n <= max) onChange(n);
  };
  return <Input aria-label={label} value={text} onChange={take} width={width} onBlur={() => setText(String(value))} onCommit={() => setText(String(value))} />;
}

/** The AI flow maker: the person's own Claude API key, the model, how careful it is, what a chat may spend. */
function AISettings({ settings }: { settings: AppSettings }) {
  const model = aiModels.find((m) => m.id === settings.ai_model) ?? aiModels[0];
  const shown = (n: number) => (n === 0 ? "" : String(n));
  const read = (t: string) => (t.trim() === "" ? 0 : Number(t.trim().replace(/^\$/, "")));
  const [budget, setBudget] = useState(shown(settings.ai_budget));
  // Follows a change from elsewhere (Revert, a load), but not one this field made: "0." or "0.5" being typed over $5
  // isn't put back to "" under the cursor when it passes through 0.
  useEffect(() => setBudget((t) => (Math.round(read(t) * 100) / 100 === settings.ai_budget ? t : shown(settings.ai_budget))), [settings.ai_budget]);
  const takeBudget = (t: string) => {
    setBudget(t);
    const n = read(t);
    if (Number.isFinite(n) && n >= 0) settings.ai_budget = Math.round(n * 100) / 100;
  };
  return (
    <>
      <Panel
        title="Claude API key"
        note="The AI flow maker builds and fixes flows for you with Claude. Make a key at platform.claude.com under API Keys. Masq keeps it on this computer and sends it only to Anthropic, for your own requests; Anthropic bills your account for what you use. Save checks that Claude takes the key."
      >
        <ApiKey value={settings.claude_api_key} onChange={(v) => (settings.claude_api_key = v)} prompt="Paste an sk-ant- key" name="Claude API key" />
      </Panel>
      <Panel footer="A chat stops when it reaches the limit and asks before spending more. Leave it empty for no limit.">
        <Row label={<Explained title="Model" hint={model.note} />}>
          <Dropdown
            title="Model"
            value={settings.ai_model}
            current={model.name}
            width={220}
            onChange={(v) => (settings.ai_model = v)}
            options={aiModels.map((m) => ({ value: m.id, label: `${m.name}: ${m.note}` }))}
          />
        </Row>
        <Row label={<Explained title="How careful" hint="More careful thinks longer before each step of its work: slower and costs more, but better on hard sites." />}>
          <Dropdown
            title="How careful"
            value={settings.ai_effort}
            current={aiEfforts.find((e) => e.value === settings.ai_effort)?.label ?? settings.ai_effort}
            width={220}
            onChange={(v) => (settings.ai_effort = v)}
            options={aiEfforts}
          />
        </Row>
        <Row label={<Explained title="Spend limit per chat" hint="In US dollars, at Anthropic's prices." />}>
          <InputBox width={100}>
            <span className="m-field-unit" aria-hidden="true">
              $
            </span>
            <Input plain aria-label="Spend limit per chat, in US dollars" value={budget} onChange={takeBudget} prompt="No limit" onBlur={() => setBudget(shown(settings.ai_budget))} />
          </InputBox>
        </Row>
      </Panel>
      <Panel>
        <Switch checked={settings.ai_ask_first} onChange={(on) => (settings.ai_ask_first = on)}>
          <Explained title="Ask before using a browser" hint="The AI asks you before it opens a profile's browser or tries steps in it. It never saves a flow by itself: its changes wait for you to press Save." />
        </Switch>
      </Panel>
      <OtherAISettings settings={settings} />
    </>
  );
}

/** The person's own captcha service, the fallback for flows' Solve captcha steps (runner/captcha.py). */
function CaptchaSettings({ settings, saved }: { settings: AppSettings; saved?: AppSettings }) {
  const model = useApp();
  const service = captchaServices.find((c) => c.id === settings.captcha_provider);
  const savedService = saved?.captcha_provider ?? "";
  const savedKey = saved?.captcha_key ?? "";
  const [balance, setBalance] = useState<{ text: string; good: boolean } | undefined>(undefined);
  // The balance of what is saved, asked once per saved service and key (the call is free, but a page left open
  // shouldn't keep asking).
  useEffect(() => {
    setBalance(undefined);
    if (savedService === "" || savedKey === "") return;
    let live = true;
    model.api.captchaBalance().then(
      (b) => live && setBalance({ text: `Balance: $${b.toFixed(2)}`, good: true }),
      (e: unknown) => live && setBalance({ text: e instanceof Error ? e.message : String(e), good: false }),
    );
    return () => {
      live = false;
    };
  }, [model, savedService, savedKey]);
  const edited = settings.captcha_provider !== savedService || settings.captcha_key !== savedKey;
  return (
    <>
      <Panel
        title="How Masq solves captchas"
        note="In flows, with a Solve captcha step or the flow setting “When a bot check shows: Try to solve it”, and in profiles you open yourself when the switch below is on. Warm-up, Browse and scrapers never solve captchas. reCAPTCHA v2 and Cloudflare Turnstile are first solved in the profile's own browser, for free: the box is pressed like a person, and a reCAPTCHA audio challenge is heard with speech-to-text on this computer (a 145 MB model, downloaded once, the first time it is needed). The service below is the fallback."
      >
        <Switch checked={settings.captcha_auto} onChange={(on) => (settings.captcha_auto = on)}>
          <Explained
            title="Solve captchas while I browse"
            hint="In profiles you open yourself, a reCAPTCHA box or Cloudflare Turnstile is solved as soon as it shows, in any tab, whether you are using the window or not. If a click closes the challenge, or a solved box runs out, Masq presses the box again and solves it again. It waits while a flow, warm-up, recording or Sync is going on in that browser, and never acts in a warm-up. Paid solves count from when the profile opened. Open profiles take the change when you save."
          />
        </Switch>
      </Panel>
      <Panel
        title="Captcha service"
        note="Paid per solve, on your own account with the service. It is sent the page's address and the captcha's site key, never your cookies or logins. Save checks the key."
      >
        <Row label="Service">
          <Dropdown
            title="Service"
            value={settings.captcha_provider}
            current={service?.name ?? "None: only in the browser"}
            width={240}
            onChange={(v) => {
              settings.captcha_provider = v;
              if (v !== "2captcha") settings.captcha_share_proxy = false;
            }}
            options={[{ value: "", label: "None: only in the browser" }, ...captchaServices.map((c) => ({ value: c.id, label: c.name }))]}
          />
          {service && (
            <Button kind="textLink" onClick={() => void openUrl(service.site)}>
              Open {service.name}
            </Button>
          )}
        </Row>
        {service && (
          <ApiKey value={settings.captcha_key} onChange={(v) => (settings.captcha_key = v)} prompt={`Paste your ${service.name} API key`} name={`${service.name} API key`} />
        )}
        {service && !edited && balance && <InlineNotice tone={balance.good ? "info" : "error"} text={balance.text} />}
      </Panel>
      {service && (
        <Panel>
          <Row label={<Explained title="Paid solves per run" hint="The most service solves one profile's run may ask for, and one open profile while you browse. 0: never use the service, only the browser." />}>
            <NumberField label="Paid solves per run" value={settings.captcha_max_paid} onChange={(n) => (settings.captcha_max_paid = n)} width={80} min={0} max={1000} />
          </Row>
          {settings.captcha_provider === "2captcha" && (
            <Switch checked={settings.captcha_share_proxy} onChange={(on) => (settings.captcha_share_proxy = on)}>
              <Explained
                title="Solve on the profile's proxy"
                hint="2Captcha's workers solve through the profile's own proxy, so the captcha sees the same IP as the profile. 2Captcha is then given the proxy's address and login."
              />
            </Switch>
          )}
        </Panel>
      )}
    </>
  );
}

/** The person's own Telegram bot: its token and switches wait for Save; linking and removing accounts happen at once. */
function TelegramSettings({ settings, saved }: { settings: AppSettings; saved?: AppSettings }) {
  useStore();
  const model = useApp();
  const state = model.telegram;
  /** The linked account being asked about removing. */
  const [removing, setRemoving] = useState<TelegramUser | undefined>(undefined);
  useEffect(() => {
    void model.attempt(() => model.loadTelegram());
    return () => {
      model.telegram = undefined;
    };
  }, [model]);
  // While a code waits, its time left is counted down from what the core says.
  const [left, setLeft] = useState(0);
  useEffect(() => {
    setLeft(state?.link?.seconds_left ?? 0);
    if (!state?.link) return;
    const timer = window.setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [state?.link]);
  const unsaved = saved !== undefined && (saved.telegram_enabled !== settings.telegram_enabled || saved.telegram_token !== settings.telegram_token);
  const bot = state?.bot ? `@${state.bot}` : "your bot";
  const code = state?.link && left > 0 ? state.link.code : undefined;
  const deepLink = code && state?.bot ? `https://t.me/${state.bot}?start=${code}` : undefined;
  return (
    <>
      <Panel
        title="Telegram bot"
        note="Run Masq from Telegram: open and close profiles, get a screenshot of what a browser shows, change or delete profiles, and run, change or delete flows, schedules and warm-ups. In Telegram, send /newbot to @BotFather, then paste the token it gives you here."
      >
        <ApiKey value={settings.telegram_token} onChange={(v) => (settings.telegram_token = v)} prompt="Paste the bot token" name="Telegram bot token" />
      </Panel>
      <Panel>
        <Switch checked={settings.telegram_enabled} onChange={(on) => (settings.telegram_enabled = on)}>
          <Explained title="Turn on the bot" hint="Masq reads the bot's messages itself while it is open. Nothing has to reach this computer from the internet." />
        </Switch>
        <Switch checked={settings.telegram_notify} onChange={(on) => (settings.telegram_notify = on)}>
          <Explained title="Tell me how every run ends" hint="Runs started from Telegram always say how they ended. With this on, scheduled runs and runs started here do too, and a run waiting on a bot check says so." />
        </Switch>
        {unsaved ? (
          <InlineNotice tone="info" text="Save to start the bot with these settings." />
        ) : state?.enabled ? (
          state.error ? (
            <InlineNotice tone="caution" title="The bot isn't working." text={state.error} />
          ) : (
            <Row label="Bot">
              {state.connected ? <Pill text={`Connected as ${bot}`} color={Paint.good} fill={Paint.goodSoft} dot /> : <Pill text="Connecting…" color={Paint.warn} fill={Paint.warnSoft} dot />}
            </Row>
          )
        ) : null}
      </Panel>
      <Panel
        title="Linked accounts"
        footer="Only these Telegram accounts can use the bot; anyone else is told how to link and nothing more. What you send and the screenshots go through Telegram's servers."
      >
        {(state?.users ?? []).map((u) => (
          <PanelRow key={u.id} className="m-tg-user">
            <span className="m-tg-name">{u.name || `Account ${u.id}`}</span>
            {u.username && <span className="m-tg-handle">@{u.username}</span>}
            <Spacer />
            <Button kind="textLink" onClick={() => setRemoving(u)}>
              Remove…
            </Button>
          </PanelRow>
        ))}
        {code ? (
          <PanelRow className="m-tg-link">
            <span className="m-tg-code mono selectable" aria-label="Link code">{code}</span>
            <span className="m-tg-link-note">
              Send this code to {bot} from your Telegram account. It works once, for {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} more.
            </span>
            <Spacer />
            {deepLink && <Button onClick={() => void openUrl(deepLink)}>Open in Telegram</Button>}
          </PanelRow>
        ) : (
          <Row label={<Explained title={state?.users.length ? "Link another account" : "Link your Telegram account"} hint={state?.connected ? undefined : "Turn on the bot and save first."} />}>
            <Disabled when={!state?.connected || unsaved}>
              <Button onClick={() => model.run(async () => {
                model.telegram = await model.api.telegramLinkCode();
              })}>
                Link a Telegram Account
              </Button>
            </Disabled>
          </Row>
        )}
      </Panel>
      <Alert
        open={removing !== undefined}
        title={`Remove ${removing?.username ? `@${removing.username}` : removing?.name || "this account"}?`}
        message="It can't use the bot any more until it is linked again with a new code."
        buttons={[
          { label: "Cancel", role: "cancel" },
          {
            label: "Remove",
            role: "destructive",
            action: () => {
              const u = removing;
              if (!u) return;
              model.run(async () => {
                await model.api.telegramUnlink(u.id);
                await model.loadTelegram();
              });
            },
          },
        ]}
        onClose={() => setRemoving(undefined)}
      />
    </>
  );
}

/** Moving this whole Masq to another computer. The buttons open sheets: nothing here waits for Save. */
function BackupSettings() {
  const model = useApp();
  return (
    <Panel
      title="Move to another computer"
      footer="Restore it with Masq on the new computer before adding anything there. Downloaded browsers aren't in the file: Masq downloads them on the new computer."
    >
      <Row label={<Explained title="Back up everything" hint="Profiles with their cookies and history, groups, flows, schedules, run history, proxies, warm-ups, saved logins, extensions and settings, in one password-locked file." />}>
        <Button onClick={() => (model.sheet = { kind: "backupAll" })}>Back Up Everything…</Button>
      </Row>
      <Row label={<Explained title="Restore from a backup" hint="A backup of some profiles adds them here. A backup of a whole Masq needs a Masq with nothing in it yet." />}>
        <Button onClick={() => (model.sheet = { kind: "restore" })}>Restore from Backup…</Button>
      </Row>
    </Panel>
  );
}

function APISettings({ settings, saved }: { settings: AppSettings; saved?: AppSettings }) {
  const model = useApp();
  const base = `http://127.0.0.1:${settings.api_port}`;
  return (
    <>
      <Panel footer="Start and stop profiles and run flows from your own scripts, then drive the browsers with Playwright or Puppeteer.">
        <Switch checked={settings.api_enabled} onChange={(on) => (settings.api_enabled = on)}>
          <Explained title="Turn on the local API" hint="Listens on 127.0.0.1 only. Profiles started while it's on expose a CDP endpoint. Enabling it also downloads cloudflared and Node.js 22 automatically (no Homebrew needed on macOS)." />
        </Switch>
        <Disabled when={!settings.api_enabled}>
          <Row label="Port">
            <NumberField label="Port" value={settings.api_port} onChange={(n) => (settings.api_port = n)} width={100} min={1} max={65535} />
          </Row>
        </Disabled>
        <Disabled when={!settings.api_enabled}>
          <Row label="Access token">
            <span className="m-api-token mono selectable" style={{ opacity: settings.api_enabled ? 1 : 0.5 }}>
              {settings.api_token}
            </span>
            <CopyButton text={settings.api_token} what="token" />
            <Button
              kind="icon"
              icon="arrow.clockwise"
              title="Make a new token"
              aria-label="Make a new token"
              onClick={() =>
                model.run(async () => {
                  const token = await model.api.regenerateToken();
                  if (model.settingsDraft) model.settingsDraft.api_token = token;
                })
              }
            />
          </Row>
        </Disabled>
        {settings.api_enabled && model.info?.api_error && (
          <InlineNotice tone="caution" title="The API isn't running." text={`${model.info.api_error}. Choose another port and save.`} />
        )}
      </Panel>
      {settings.api_enabled && (
        <Panel title="Example">
          <pre className="m-api-example mono selectable">
            {`curl -H "Authorization: Bearer $TOKEN" ${base}/v1/profiles
curl -X POST -H "Authorization: Bearer $TOKEN" -d '{"name": "Shop 4", "proxy": "socks5://user:pass@host:1080"}' ${base}/v1/profiles
curl -X PATCH -H "Authorization: Bearer $TOKEN" -d '{"proxy": "http://user:pass@host:8080"}' ${base}/v1/profiles/<id>
curl -X DELETE -H "Authorization: Bearer $TOKEN" ${base}/v1/profiles/<id>
curl -X POST -H "Authorization: Bearer $TOKEN" ${base}/v1/profiles/<id>/start
# returns {"cdp_ws": "ws://127.0.0.1:…", ...}
# Playwright: p.chromium.connect_over_cdp(cdp_ws)
curl -X POST -H "Authorization: Bearer $TOKEN" ${base}/v1/profiles/<id>/stop
curl -X POST -H "Authorization: Bearer $TOKEN" ${base}/v1/profiles/<id>/check
curl -H "Authorization: Bearer $TOKEN" ${base}/v1/proxies
curl -H "Authorization: Bearer $TOKEN" ${base}/v1/schedules
curl -H "Authorization: Bearer $TOKEN" ${base}/v1/warmups`}
          </pre>
        </Panel>
      )}
      <RemoteMcpSettings settings={settings} saved={saved} />
    </>
  );
}

function RemoteMcpSettings({ settings, saved }: { settings: AppSettings; saved?: AppSettings }) {
  const model = useApp();
  const [st, setSt] = useState<McpTunnelStatus | undefined>();
  const [busy, setBusy] = useState(false);
  const [upd, setUpd] = useState<McpUpdateInfo | undefined>();
  const [updBusy, setUpdBusy] = useState(false);
  const [updErr, setUpdErr] = useState("");

  const refresh = () =>
    model.api.mcpTunnelStatus().then(setSt).catch(() => undefined);

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!saved?.api_enabled) return;
    void refresh();
    const t = setTimeout(() => void refresh(), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved?.api_enabled]);

  useEffect(() => {
    if (!st || (st.state !== "starting" && !st.login_running && !st.installing_deps)) return;
    const t = setInterval(() => void refresh(), 1500);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st?.state, st?.login_running, st?.installing_deps]);

  const running = st?.state === "live" || st?.state === "starting";
  const dirty = model.settingsDirty;
  const missingDeps = st !== undefined && (!st.cloudflared_installed || !st.node_installed);
  const missingNames = [
    ...(st && !st.cloudflared_installed ? ["cloudflared"] : []),
    ...(st && !st.node_installed ? ["Node.js 22"] : []),
  ];

  const start = () => {
    setBusy(true);
    model.run(async () => {
      try {
        setSt(await model.api.mcpTunnelStart(settings.mcp_tunnel_mode));
      } finally {
        setBusy(false);
      }
    });
  };
  const stop = () => {
    setBusy(true);
    model.run(async () => {
      try {
        setSt(await model.api.mcpTunnelStop());
      } finally {
        setBusy(false);
      }
    });
  };
  const login = () => {
    model.run(async () => {
      setSt(await model.api.mcpTunnelLogin());
    });
  };
  const installDeps = () => {
    setBusy(true);
    const t = setInterval(() => void refresh(), 1200);
    model.run(async () => {
      try {
        setSt(await model.api.mcpTunnelInstallDeps());
      } finally {
        clearInterval(t);
        setBusy(false);
        void refresh();
      }
    });
  };
  const checkMcpUpdate = () => {
    setUpdBusy(true);
    setUpdErr("");
    model.run(async () => {
      try {
        setUpd(await model.api.mcpUpdateCheck());
      } catch (e) {
        setUpdErr(errorText(e));
      } finally {
        setUpdBusy(false);
      }
    });
  };
  const installMcpUpdate = () => {
    setUpdBusy(true);
    setUpdErr("");
    model.run(async () => {
      try {
        const next = await model.api.mcpUpdateInstall();
        setSt(next);
        setUpd(undefined);
      } catch (e) {
        setUpdErr(errorText(e));
        void refresh();
      } finally {
        setUpdBusy(false);
      }
    });
  };
  const resetMcpUpdate = () => {
    setUpdBusy(true);
    setUpdErr("");
    model.run(async () => {
      try {
        const next = await model.api.mcpUpdateReset();
        setSt(next);
        setUpd(undefined);
      } catch (e) {
        setUpdErr(errorText(e));
      } finally {
        setUpdBusy(false);
      }
    });
  };

  const shownUrl =
    st?.public_url ||
    (settings.mcp_tunnel_mode === "named" && settings.mcp_tunnel_hostname.trim()
      ? `https://${settings.mcp_tunnel_hostname.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "")}/mcp`
      : "");

  const statusPill =
    st?.state === "live" ? (
      <Pill text="Live" color={Paint.good} fill={Paint.goodSoft} />
    ) : st?.state === "starting" ? (
      <Pill text="Starting…" color={Paint.accentText} fill={Paint.accentSoft} />
    ) : st?.installing_deps ? (
      <Pill text="Installing…" color={Paint.accentText} fill={Paint.accentSoft} />
    ) : st?.state === "error" ? (
      <Pill text="Error" color={Paint.bad} fill={Paint.badSoft} />
    ) : (
      <Pill text="Off" color={Paint.text2} fill={Paint.hover} />
    );

  return (
    <>
      <Panel
        title="Remote MCP (Cloudflare Tunnel)"
        note="Use Masq's MCP tools over HTTPS from anywhere without router port forwarding. Your MCP Bearer token (or built-in OAuth 2.1 for claude.ai & chatgpt.com) protects /mcp."
        footer={
          settings.mcp_tunnel_mode === "quick"
            ? "Temporary Quick Tunnel needs NO Cloudflare account or login. The trycloudflare.com URL changes every time you restart it."
            : "Permanent Tunnel requires a free Cloudflare account (`cloudflared tunnel login`) or a Zero Trust dashboard token. Optionally add Cloudflare Access on top for extra protection."
        }
      >
        <Row label="Status">
          {statusPill}
          <Spacer min={8} />
          {st && (
            <span className="m-caption">
              cloudflared: {st.cloudflared_installed ? "installed" : st.installing_deps ? "installing…" : "not found"} · Node:{" "}
              {st.node_installed ? (st.node_version || "ready") : st.installing_deps ? "installing…" : (st.node_version || "not found")} · Cloudflare:{" "}
              {st.cloudflare_logged_in ? "logged in" : "not logged in"}
            </span>
          )}
        </Row>
        <Row label="Tunnel mode">
          <Segmented<"quick" | "named">
            value={settings.mcp_tunnel_mode}
            onChange={(m) => (settings.mcp_tunnel_mode = m)}
            options={[
              { value: "quick", label: "Quick Tunnel (No login)" },
              { value: "named", label: "Permanent Tunnel (Login)" },
            ]}
          />
        </Row>
        <Row label="Local MCP port">
          <NumberField label="Local MCP port" value={settings.mcp_port} onChange={(n) => (settings.mcp_port = n)} width={100} min={1} max={65535} />
        </Row>
        <Row label="MCP Bearer token">
          <span className="m-api-token mono selectable">{settings.mcp_token}</span>
          <CopyButton text={settings.mcp_token} what="MCP token" />
          <Button
            kind="icon"
            icon="arrow.clockwise"
            title="Make a new MCP token"
            aria-label="Make a new MCP token"
            onClick={() =>
              model.run(async () => {
                const token = await model.api.mcpRegenerateToken();
                if (model.settingsDraft) model.settingsDraft.mcp_token = token;
              })
            }
          />
        </Row>
        <Switch checked={settings.mcp_read_only} onChange={(on) => (settings.mcp_read_only = on)}>
          <Explained title="Read-only mode" hint="Exposes only get/list/validate/check/wait tools over the internet. Blocks deletes, profile edits, and runs." />
        </Switch>

        {settings.mcp_tunnel_mode === "named" && (
          <>
            <Row label="Cloudflare account">
              <Button small onClick={login} disabled={!st?.cloudflared_installed || st?.login_running || st?.installing_deps}>
                {st?.login_running ? "Waiting for browser…" : st?.cloudflare_logged_in ? "Re-login to Cloudflare" : "Login to Cloudflare"}
              </Button>
              {st?.login_url && (
                <Button kind="textLink" onClick={() => openUrl(st.login_url)}>
                  Open login URL
                </Button>
              )}
            </Row>
            <Row label="Fixed hostname">
              <Input
                mono
                value={settings.mcp_tunnel_hostname}
                onChange={(v) => (settings.mcp_tunnel_hostname = v)}
                prompt="mcp.yourdomain.com"
                style={{ width: 260 }}
              />
            </Row>
            <Row label="Tunnel name">
              <Input
                mono
                value={settings.mcp_tunnel_name}
                onChange={(v) => (settings.mcp_tunnel_name = v)}
                prompt="masq-mcp (CLI tunnel)"
                style={{ width: 260 }}
              />
            </Row>
            <ApiKey
              name="Zero Trust tunnel token"
              value={settings.mcp_tunnel_token}
              onChange={(v) => (settings.mcp_tunnel_token = v)}
              prompt="Optional: paste token from Cloudflare Zero Trust (instead of tunnel name)"
            />
          </>
        )}

        <Row label="Control">
          {running ? (
            <Button kind="secondary" destructive disabled={busy} onClick={stop}>
              Stop Tunnel
            </Button>
          ) : (
            <Button
              kind="primary"
              disabled={busy || !settings.api_enabled || dirty || st?.installing_deps || (st !== undefined && !st.server_script_found)}
              onClick={start}
            >
              {settings.mcp_tunnel_mode === "quick" ? "Start Quick Tunnel" : "Start Permanent Tunnel"}
            </Button>
          )}
          {missingDeps && !st?.installing_deps && (
            <Button kind="secondary" small disabled={busy} onClick={installDeps}>
              {st.install_error ? "Retry Install" : "Install Requirements"}
            </Button>
          )}
          <Button kind="ghost" small onClick={() => void refresh()}>
            Refresh
          </Button>
        </Row>

        {!settings.api_enabled && (
          <InlineNotice tone="info" text="Turn on the local Automation API above and save settings first." />
        )}
        {dirty && settings.api_enabled && (
          <InlineNotice tone="caution" text="Save your Settings changes first so the tunnel uses the latest port, mode, and token." />
        )}
        {st && !st.server_script_found && (
          <InlineNotice
            tone="error"
            title="Bundled MCP server missing."
            text="Could not locate `masq-mcp/server.mjs` in this build. Reinstall Masq or run from the source repo."
          />
        )}
        {st?.installing_deps && (
          <InlineNotice tone="info" text={st.install_note || "Installing cloudflared and Node.js 22…"} />
        )}
        {st?.install_error && (
          <InlineNotice tone="error" title="Automatic install failed." text={st.install_error} />
        )}
        {missingDeps && !st?.installing_deps && !st?.install_error && (
          <InlineNotice
            tone="info"
            title={`Missing: ${missingNames.join(", ")}.`}
            text="Masq downloads official cloudflared and Node.js 22 binaries directly into its app data folder when you enable the Automation API (no Homebrew needed on macOS), or click Install Requirements."
          />
        )}
        {!missingDeps && !st?.installing_deps && !st?.install_error && st?.install_note && (
          <InlineNotice tone="success" text={st.install_note} />
        )}
        {st?.note && <InlineNotice tone={st.state === "live" ? "success" : "info"} text={st.note} />}
        {st?.error && <InlineNotice tone="error" text={st.error} />}
        {st?.server_script_found && (
          <Row label="MCP server">
            <span className="m-caption">
              v{st.mcp_version || "—"} ({st.mcp_source === "live" ? "live update" : "bundled"})
            </span>
            <Spacer min={8} />
            <Button small disabled={updBusy || st.mcp_updating} onClick={checkMcpUpdate}>
              {updBusy ? "Checking…" : "Check MCP Update"}
            </Button>
            {upd?.available && (
              <Button kind="primary" small disabled={updBusy || st.mcp_updating} onClick={installMcpUpdate}>
                Install v{upd.latest_version}
              </Button>
            )}
            {st.mcp_source === "live" && (
              <Button kind="ghost" small disabled={updBusy || st.mcp_updating} onClick={resetMcpUpdate}>
                Reset to bundled
              </Button>
            )}
          </Row>
        )}
        {upd?.note && !updErr && <InlineNotice tone={upd.available ? "info" : upd.configured ? "success" : "info"} text={upd.note} />}
        {st?.mcp_update_note && <InlineNotice tone="success" text={st.mcp_update_note} />}
        {(updErr || st?.mcp_update_error) && <InlineNotice tone="error" text={updErr || st?.mcp_update_error || ""} />}
        {st?.public_url && (
          <Row label="Remote MCP URL">
            <span className="m-api-token mono selectable">{st.public_url}</span>
            <CopyButton text={st.public_url} what="Remote MCP URL" />
          </Row>
        )}
      </Panel>

      {shownUrl && (
        <Panel title="Remote MCP Client Example">
          <pre className="m-api-example mono selectable">
            {`# claude.ai & chatgpt.com (built-in OAuth 2.1 — works with Quick Tunnel too):
#   1. Paste this URL as a custom remote MCP connector: ${shownUrl}
#   2. Choose OAuth. On claude.ai, set OAuth client to "Automatic registration (DCR)"
#      (not CIMD and not "Your own OAuth client"). On chatgpt.com, leave Client ID/Secret blank.
#   3. On Masq's approval page, paste your MCP Bearer token and click Approve.
#   Note: Quick Tunnel URLs change on restart, so update the connector after restarting.

# Test live endpoint (Streamable HTTP JSON-RPC):
curl -X POST "${shownUrl}" \\
  -H "Authorization: Bearer ${settings.mcp_token}" \\
  -H "Content-Type: application/json" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

# Generic HTTP MCP client config (Claude Code, Codex CLI, etc.):
{
  "url": "${shownUrl}",
  "headers": {
    "Authorization": "Bearer ${settings.mcp_token}"
  }
}`}
          </pre>
        </Panel>
      )}
    </>
  );
}

function UpdatesSettings() {
  const model = useApp();
  const [appInfo, setAppInfo] = useState<AppUpdateInfo | undefined>();
  const [appBusy, setAppBusy] = useState(false);
  const [progress, setProgress] = useState<string>("");
  const [mcpSt, setMcpSt] = useState<McpTunnelStatus | undefined>();
  const [mcpInfo, setMcpInfo] = useState<McpUpdateInfo | undefined>();
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpErr, setMcpErr] = useState("");

  useEffect(() => {
    void model.api.mcpTunnelStatus().then(setMcpSt).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const checkApp = () => {
    setAppBusy(true);
    setProgress("");
    void (async () => {
      try {
        setAppInfo(await checkAppUpdate());
      } finally {
        setAppBusy(false);
      }
    })();
  };

  const installApp = () => {
    if (!appInfo?.install) return;
    setAppBusy(true);
    setProgress("Starting download…");
    void (async () => {
      try {
        await appInfo.install!((got, total) => {
          const mb = (n: number) => `${(n / (1024 * 1024)).toFixed(1)} MB`;
          setProgress(total ? `Downloading ${mb(got)} / ${mb(total)}…` : `Downloading ${mb(got)}…`);
        });
        setProgress("Installed. Restarting…");
      } catch (e) {
        setAppInfo({ ...appInfo, error: errorText(e) });
        setProgress("");
      } finally {
        setAppBusy(false);
      }
    })();
  };

  const checkMcp = () => {
    setMcpBusy(true);
    setMcpErr("");
    model.run(async () => {
      try {
        setMcpInfo(await model.api.mcpUpdateCheck());
      } catch (e) {
        setMcpErr(errorText(e));
      } finally {
        setMcpBusy(false);
      }
    });
  };

  const installMcp = () => {
    setMcpBusy(true);
    setMcpErr("");
    model.run(async () => {
      try {
        setMcpSt(await model.api.mcpUpdateInstall());
        setMcpInfo(undefined);
      } catch (e) {
        setMcpErr(errorText(e));
      } finally {
        setMcpBusy(false);
      }
    });
  };

  const resetMcp = () => {
    setMcpBusy(true);
    setMcpErr("");
    model.run(async () => {
      try {
        setMcpSt(await model.api.mcpUpdateReset());
        setMcpInfo(undefined);
      } catch (e) {
        setMcpErr(errorText(e));
      } finally {
        setMcpBusy(false);
      }
    });
  };

  return (
    <>
      <Panel
        title="App updates"
        note="Install signed full-app updates (UI, Rust core, Python runner, and bundled MCP server) from GitHub Releases and relaunch in one click."
      >
        <Row label="Current version">
          <span className="m-caption">{appInfo?.currentVersion || "—"}</span>
          <Spacer min={8} />
          <Button small disabled={appBusy} onClick={checkApp}>
            {appBusy ? "Working…" : "Check for App Updates"}
          </Button>
          {appInfo?.available && appInfo.install && (
            <Button kind="primary" small disabled={appBusy} onClick={installApp}>
              Update to v{appInfo.version} &amp; Restart
            </Button>
          )}
        </Row>
        {progress && <InlineNotice tone="info" text={progress} />}
        {appInfo && !appInfo.error && !appInfo.available && (
          <InlineNotice tone="success" text="You're running the latest published version." />
        )}
        {appInfo?.available && (
          <InlineNotice
            tone="info"
            title={`Version ${appInfo.version} is available.`}
            text={appInfo.body || "Signed installer ready to download and install."}
          />
        )}
        {appInfo?.error && <InlineNotice tone="info" text={appInfo.error} />}
      </Panel>

      <Panel
        title="Live Remote MCP updates"
        note="Hot-update just the signed Remote MCP bundle (server.mjs, helpers.mjs, catalog.json) without rebuilding or reinstalling the whole app. If a tunnel is running, Masq restarts it automatically."
      >
        <Row label="Active MCP bundle">
          <span className="m-caption">
            {mcpSt?.server_script_found
              ? `v${mcpSt.mcp_version || "—"} (${mcpSt.mcp_source === "live" ? "live update" : "bundled"})`
              : "Not found"}
          </span>
          <Spacer min={8} />
          <Button small disabled={mcpBusy} onClick={checkMcp}>
            {mcpBusy ? "Checking…" : "Check MCP Update"}
          </Button>
          {mcpInfo?.available && (
            <Button kind="primary" small disabled={mcpBusy} onClick={installMcp}>
              Install v{mcpInfo.latest_version}
            </Button>
          )}
          {mcpSt?.mcp_source === "live" && (
            <Button kind="ghost" small disabled={mcpBusy} onClick={resetMcp}>
              Reset to bundled
            </Button>
          )}
        </Row>
        {mcpInfo?.note && !mcpErr && (
          <InlineNotice tone={mcpInfo.available ? "info" : mcpInfo.configured ? "success" : "info"} text={mcpInfo.note} />
        )}
        {mcpSt?.mcp_update_note && <InlineNotice tone="success" text={mcpSt.mcp_update_note} />}
        {(mcpErr || mcpSt?.mcp_update_error) && <InlineNotice tone="error" text={mcpErr || mcpSt?.mcp_update_error || ""} />}
      </Panel>
    </>
  );
}
