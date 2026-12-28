// Port of MasqUI/FlowRun.swift: starting a run or a recording, the strip and log while it runs, and the flow's
// Variables, Data, Schedule and Runs tabs.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import {
  Button, Check, Chip, ControlSize, Dropdown, EmptyState, Explained, FormPage, Icon, InlineNotice, Input, Knob, Panel, Paint, Pill,
  ProfilePicker, Row, Segmented, Sheet, SheetLayout, Spacer, Switch, TextArea, numbered,
} from "../ui";
import { errorText, formatBytes, isoString, parseDate, parseTable, plural, ruleText, timeAgo, weekdayNames, whenText } from "../kit/format";
import { textOf, type JSONValue } from "../kit/json";
import {
  engineShort, itemStatusIsOver, itemStatusLabel, newSchedule, phoneCanStop, phoneCantRun, phoneStateLabel, runRequest, runTargets, scheduleTargets,
  scheduleWhen, type ItemStatus, type OnBusy, type Phone, type PreflightItem, type PreflightReport, type Profile, type Run, type RunSummary, type Schedule,
} from "../kit/models";
import { flowIsScraper, scrapeSummary } from "../kit/scraper";
import { flowIsSearchBoost } from "../kit/searchBoost";
import { cloudCantRun, providerLabel, sessionLive, sessionName, sessionPlace, sessionProvider } from "../kit/cloud";
import type { Flow, FlowVar } from "../kit/flowTree";
import type { FlowModel } from "../app/FlowModel";
import type { AppModel } from "../app/AppModel";
import { ScrapeFiles } from "./ScraperEditor";
import { parseRescue, screenLabel, type Rescue } from "../kit/accounts";
import { PHONE_RECORD_ABOUT } from "./PhoneLive";
import { FlowLayout } from "./ProfileEditor";
import { AiChooser } from "./AiChooser";
import "./FlowRun.css";
import { ProgressView } from "../ui";

// MARK: ItemStatus (Swift's extension)

/** Swift `ItemStatus.symbol`. */
export function itemStatusSymbol(s: ItemStatus): string {
  switch (s) {
    case "ok": return "checkmark.circle.fill";
    case "failed": return "xmark.circle.fill";
    case "paused": return "pause.circle.fill";
    case "running":
    case "starting": return "circle.dotted";
    case "queued": return "clock";
    case "stopped": return "stop.circle";
  }
}

/** Swift `ItemStatus.color`. */
export function itemStatusColor(s: ItemStatus): string {
  switch (s) {
    case "ok": return Paint.good;
    case "failed": return Paint.bad;
    case "paused":
    case "starting": return Paint.warn;
    case "running": return Paint.accentText;
    case "queued":
    case "stopped": return Paint.text2;
  }
}

export function logColor(level: string): string {
  return level === "error" ? Paint.bad : level === "warn" ? Paint.warn : Paint.text;
}

/** Hours, minutes and seconds, two digits each, without AM or PM (Swift's `.hour(.twoDigits(amPM: .omitted))`). */
export function clock(date: Date): string {
  const parts = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(date);
  return parts
    .filter((p) => p.type !== "dayPeriod")
    .map((p) => p.value)
    .join("")
    .trim();
}

// MARK: Small pieces SwiftUI had built in

/** A whole-number field (`TextField(value:, format: .number)`): what is typed counts once it reads as a number,
 *  kept between `min` and `max`; leaving the field shows the number it took. */
export function NumberField({ value, onChange, min, max, width, label, prompt }: { value: number; onChange: (n: number) => void; min?: number; max?: number; width?: number; label: string; prompt?: string }) {
  const [text, setText] = useState<string | undefined>(undefined);
  const clamp = (n: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));
  return (
    <Input
      value={text ?? String(value)}
      width={width}
      prompt={prompt}
      aria-label={label}
      inputMode="numeric"
      onChange={(t) => {
        setText(t);
        const n = Number(t.trim().replace(/[,\s]/g, ""));
        if (t.trim() !== "" && Number.isFinite(n)) onChange(clamp(Math.trunc(n)));
      }}
      // Return shows the number it took and is left to the sheet, whose default button it presses (as from any
      // other field).
      onKeyDown={(e) => {
        if (e.key === "Enter") setText(undefined);
      }}
      onBlur={() => setText(undefined)}
    />
  );
}

/** What `.labelsHidden()` fields of a row share: a line of controls. */
function HStack({ gap = 8, children, style, className }: { gap?: number; children: ReactNode; style?: CSSProperties; className?: string }) {
  return (
    <div className={className ? `m-hstack ${className}` : "m-hstack"} style={{ gap, ...style }}>
      {children}
    </div>
  );
}

const isRunningIn = (app: AppModel) => (id: string) => app.statuses[id]?.status === "running";
const shortOf = (p: Profile) => engineShort(p.engine);

function storedIds(key: string): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

// MARK: Starting a run or a recording

/** What the phone list shows on the right of a phone: its kind, and its state when it isn't simply on. */
const phoneDetail = (p: Phone) => {
  const kind = phoneCanStop(p) ? "Android" : "iPhone";
  return p.state === "ready" ? kind : `${kind}, ${phoneStateLabel(p.state).toLowerCase()}`;
};

/** The Run button: "Run", "Run in 3 Profiles", "Run on 2 Cloud Browsers", "Run in 2 Profiles and 1 Phone". */
function runLabel(profiles: number, phones: number, clouds: number): string {
  if (profiles + phones + clouds <= 1) return "Run";
  const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const parts = [
    profiles > 0 ? counted(profiles, "Profile", "Profiles") : "",
    phones > 0 ? counted(phones, "Phone", "Phones") : "",
    clouds > 0 ? counted(clouds, "Cloud Browser", "Cloud Browsers") : "",
  ].filter((p) => p !== "");
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `${profiles > 0 || parts.length > 1 ? "Run in" : "Run on"} ${list}`;
}

/** Chooses the profiles a flow runs in, and the Mobilerun phones and Clearcote cloud browsers, when there are any. */
export function RunSheet({ flow, from, stepMode }: { flow: Flow; from?: string; stepMode: boolean }) {
  useStore();
  const app = useApp();
  const phones = app.phones;
  const memory = `masq.flow.profiles.${flow.id}`;
  const phoneMemory = `masq.flow.phones.${flow.id}`;
  const [ids, setIds] = useState<string[]>(() => {
    const known = new Set(app.profiles.map((p) => p.id));
    const got = storedIds(memory).filter((id) => known.has(id));
    return stepMode && got.length > 1 ? [got[0]] : got;
  });
  // Phones chosen last time, kept until the list is read (then only those still there count).
  const [phoneIds, setPhoneIds] = useState<string[]>(() => (stepMode && ids.length > 0 ? [] : storedIds(phoneMemory).slice(0, stepMode ? 1 : undefined)));
  // Cloud browsers chosen last time, likewise (only those still running count).
  const cloud = app.cloud;
  const cloudMemory = `masq.flow.clouds.${flow.id}`;
  const [cloudIds, setCloudIds] = useState<string[]>(() =>
    stepMode && ids.length + phoneIds.length > 0 ? [] : storedIds(cloudMemory).slice(0, stepMode ? 1 : undefined),
  );
  const [limit, setLimit] = useState(3);
  const [keepOpen, setKeepOpen] = useState(true);
  const [onBusy, setOnBusy] = useState<OnBusy>(flow.settings.on_busy ?? "wait");
  const [proxyRecovery, setProxyRecovery] = useState(flow.settings.proxy_recovery === true);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [preflight, setPreflight] = useState<{ key: string; report: PreflightReport } | undefined>(undefined);
  const [preflightErr, setPreflightErr] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const checkSeq = useRef(0);
  useEffect(() => {
    if (!phones.loaded) void phones.load();
  }, [phones]);
  // Read again each time: cloud browsers come and go. Without a Clearcote API key the list stays empty.
  useEffect(() => {
    void cloud.load();
  }, [cloud]);
  const phoneList = phones.phones;
  const usablePhones = phoneIds.filter((id) => {
    const p = phoneList.find((x) => x.id === id);
    return p !== undefined && phoneCantRun(p) === null;
  });
  const cloudList = cloud.sessions.filter(sessionLive).map((s) => ({ id: s.id, name: sessionName(s), tags: [], session: s }));
  const usableClouds = cloudIds.filter((id) => {
    const c = cloudList.find((x) => x.id === id);
    return c !== undefined && cloudCantRun(c.session) === null;
  });
  const total = ids.length + usablePhones.length + usableClouds.length;
  const checkKey = JSON.stringify({ id: flow.id, ids, phones: usablePhones, clouds: usableClouds, onBusy, proxyRecovery });
  const dismiss = () => {
    app.flows.sheet = undefined;
  };

  const runPreflightCheck = async (keyOverride?: string): Promise<PreflightReport | undefined> => {
    if (total === 0) return undefined;
    const seq = ++checkSeq.current;
    const key = keyOverride ?? checkKey;
    setChecking(true);
    setPreflightErr(undefined);
    try {
      const req = runRequest(flow, ids, limit, from, stepMode, total <= 1 && keepOpen, usablePhones, usableClouds, { onBusy, proxyRecovery });
      const report = await app.api.preflightRun(req);
      if (seq === checkSeq.current) setPreflight({ key, report });
      return report;
    } catch (e) {
      if (seq === checkSeq.current) setPreflightErr(errorText(e));
      return undefined;
    } finally {
      if (seq === checkSeq.current) setChecking(false);
    }
  };

  useEffect(() => {
    if (total === 0) {
      setPreflight(undefined);
      setPreflightErr(undefined);
      return;
    }
    const timer = window.setTimeout(() => {
      void runPreflightCheck(checkKey);
    }, 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkKey, total]);

  // Stepping goes through one browser or phone: choosing one in any list clears the others.
  const chooseIn = (set: (ids: string[]) => void) => (next: string[]) => {
    if (stepMode && next.length > 0) {
      for (const clear of [setIds, setPhoneIds, setCloudIds]) clear([]);
    }
    set(next);
  };
  const chooseProfiles = chooseIn(setIds);
  const choosePhones = chooseIn(setPhoneIds);
  const chooseClouds = chooseIn(setCloudIds);

  const currentReport = preflight?.key === checkKey ? preflight.report : undefined;
  const allChecks: PreflightItem[] = currentReport
    ? [...currentReport.profiles, ...currentReport.proxies, ...currentReport.ai, ...currentReport.urls]
    : [];
  const hasBlocking = allChecks.some((item) => item.status === "fail" && item.blocking);
  const preflightFailed = currentReport !== undefined && !currentReport.ok;

  const launchNow = () => {
    setBusy(true);
    setError(undefined);
    localStorage.setItem(memory, JSON.stringify(ids));
    if (phones.loaded && phones.error === undefined) localStorage.setItem(phoneMemory, JSON.stringify(usablePhones));
    if (cloud.loaded && cloud.error === undefined) localStorage.setItem(cloudMemory, JSON.stringify(usableClouds));
    void (async () => {
      try {
        await app.flows.startRun(flow, ids, {
          concurrency: limit,
          keepOpen: total <= 1 && keepOpen,
          from,
          stepMode,
          phones: usablePhones,
          clouds: usableClouds,
          onBusy,
          proxyRecovery,
        });
        dismiss();
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
    })();
  };

  const start = () => {
    if (currentReport) {
      if (!currentReport.ok) return;
      launchNow();
      return;
    }
    void (async () => {
      const report = await runPreflightCheck(checkKey);
      if (report?.ok) launchNow();
    })();
  };

  const statusIcon = (s: PreflightItem["status"]) =>
    s === "ok" ? "checkmark.circle.fill" : s === "warn" ? "exclamationmark.triangle.fill" : s === "fail" ? "xmark.circle.fill" : "clock";
  const statusColor = (s: PreflightItem["status"]) =>
    s === "ok" ? Paint.good : s === "warn" ? Paint.warn : s === "fail" ? Paint.bad : Paint.text3;

  const name = flow.name;
  const onlyPhones = ids.length === 0 && usableClouds.length === 0 && usablePhones.length > 0;
  const onlyClouds = ids.length === 0 && usablePhones.length === 0 && usableClouds.length > 0;
  const iPhones = usablePhones.filter((id) => phoneList.some((p) => p.id === id && !phoneCanStop(p))).length;
  return (
    <SheetLayout
      title={stepMode ? `Step through “${name}”` : from !== undefined ? `Run “${name}” from the chosen step` : `Run “${name}”`}
      message={
        stepMode
          ? "Runs one step, then waits for you. Use it to see where a flow goes wrong."
          : flowIsScraper(flow) || flowIsSearchBoost(flow)
            ? "Each profile runs it in its own browser."
            : "Each profile runs it in its own browser, with its own row from the Data tab."
      }
      width={540}
      actions={
        <>
          <Spacer />
          <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
            Cancel
          </Button>
          {preflightFailed && !hasBlocking && (
            <Button onClick={launchNow} disabled={busy || checking || total === 0}>
              Run Anyway
            </Button>
          )}
          <Button
            kind="primary"
            keyboardShortcut="defaultAction"
            onClick={start}
            disabled={busy || checking || total === 0 || preflightFailed}
          >
            {busy ? "Starting…" : checking ? "Checking…" : runLabel(ids.length, usablePhones.length, usableClouds.length)}
          </Button>
        </>
      }
    >
      <ProfilePicker profiles={app.profiles} chosen={ids} onChange={chooseProfiles} single={stepMode} isRunning={isRunningIn(app)} engineShort={shortOf} />
      {phoneList.length > 0 && (
        <>
          <ProfilePicker
            profiles={phoneList.map((p) => ({ ...p, name: p.name || "Unnamed phone", tags: [] }))}
            chosen={phoneIds}
            onChange={choosePhones}
            single={stepMode}
            noun={["Phone", "Phones"]}
            fit
            unavailable={(p) => phoneCantRun(p)}
            engineShort={phoneDetail}
          />
          {usablePhones.length > 0 && (
            <InlineNotice
              tone="info"
              text={
                "Phone steps tap and type on the phone. Browser steps use the phone's Chrome, on Android phones only." +
                (iPhones > 0 ? " An iPhone runs only phone steps." : "") +
                " A stopped phone is started for the run."
              }
            />
          )}
        </>
      )}
      {cloudList.length > 0 && (
        <>
          <ProfilePicker
            profiles={cloudList}
            chosen={cloudIds}
            onChange={chooseClouds}
            single={stepMode}
            noun={["Cloud Browser", "Cloud Browsers"]}
            fit
            unavailable={(c) => cloudCantRun(c.session)}
            engineShort={(c) => `${providerLabel(sessionProvider(c.session))}${sessionPlace(c.session) ? ` · ${sessionPlace(c.session)}` : ""}`}
          />
          {usableClouds.length > 0 && (
            <InlineNotice
              tone="info"
              text={
                "Runs in the cloud browser's front tab, through Masq's connection: watch it on the browser's live screen in Cloud Browsers. " +
                "The browser keeps running afterwards, unless the flow closes it."
              }
            />
          )}
        </>
      )}
      {total > 1 ? (
        <Row label={<Explained title="At the same time" hint="The rest wait their turn. Fewer at once is gentler on this computer and looks less alike." />}>
          <NumberField label="At the same time" value={limit} onChange={setLimit} min={1} max={20} width={64} />
        </Row>
      ) : onlyClouds ? null : onlyPhones ? (
        <Switch checked={keepOpen} onChange={setKeepOpen}>
          <Explained title="Leave the phone on afterwards" hint="So you can look at where it ended up. A phone that was already on stays on. An iPhone is never stopped: Mobilerun can't." />
        </Switch>
      ) : (
        <Switch checked={keepOpen} onChange={setKeepOpen}>
          <Explained title="Leave the browser open afterwards" hint="So you can look at where it ended up. A browser that was already open always stays open." />
        </Switch>
      )}
      <Row label={<Explained title="If profile is busy" hint="When a profile is in a warm-up, sync, or another run: queue until free, pause its warm-up and resume afterwards, or fail right away." />}>
        <Dropdown
          title="If profile is busy"
          value={onBusy}
          onChange={(v) => setOnBusy(v as OnBusy)}
          current={onBusy === "pause_warmup" ? "Pause warm-up & resume" : onBusy === "fail" ? "Fail immediately" : "Wait in queue"}
          options={[
            { value: "wait", label: "Wait in queue" },
            { value: "pause_warmup", label: "Pause warm-up & resume" },
            { value: "fail", label: "Fail immediately" },
          ]}
          width={210}
        />
      </Row>
      <Switch checked={proxyRecovery} onChange={setProxyRecovery}>
        <Explained
          title="Proxy recovery (opt-in)"
          hint="If a proxy session is dead at launch, start a new sticky session or take a same-country spare from the pool, retry once, and log the IP change."
        />
      </Switch>
      {total > 0 && (
        <div className="pf-box">
          <div className="pf-head">
            <span className="pf-title">Pre-run check</span>
            {checking ? (
              <span className="fr-callout" style={{ color: Paint.text2 }}>Checking…</span>
            ) : currentReport ? (
              <Pill
                text={currentReport.ok ? (currentReport.has_warnings ? "Ready with warnings" : "Ready") : "Issues found"}
                color={currentReport.ok ? (currentReport.has_warnings ? Paint.warn : Paint.good) : Paint.bad}
                fill={Paint.hover}
              />
            ) : null}
            <Spacer />
            <Button small icon="arrow.clockwise" disabled={checking} onClick={() => void runPreflightCheck(checkKey)}>
              Check Again
            </Button>
          </div>
          {preflightErr !== undefined && <InlineNotice tone="error" text={preflightErr} />}
          {currentReport && (
            <>
              {allChecks.map((item, idx) => (
                <div key={`${item.kind}-${item.target_id ?? idx}-${item.step ?? ""}`} className="pf-row">
                  <span className="pf-row-icon" style={{ color: statusColor(item.status) }}>
                    <Icon name={statusIcon(item.status)} size={13} />
                  </span>
                  <div className="pf-row-body">
                    <span style={{ color: item.status === "skip" ? Paint.text2 : Paint.text }}>{item.summary}</span>
                    {item.detail && <span className="pf-row-detail">{item.detail}</span>}
                  </div>
                  {item.step && (
                    <Button
                      small
                      onClick={() => {
                        dismiss();
                        app.flows.jump(item.step!);
                      }}
                    >
                      Show Step
                    </Button>
                  )}
                </div>
              ))}
            </>
          )}
        </div>
      )}
      {error !== undefined && <InlineNotice tone="error" text={error} />}
    </SheetLayout>
  );
}

/** Why phone `p` can't be recorded on now, or null (a stopped Android phone is started first). */
const phoneCantRecord = (p: Phone) =>
  p.state === "ready" || (p.state === "stopped" && phoneCanStop(p)) ? null : phoneStateLabel(p.state);

/** Chooses the open browser to record in, and which recorder; or a phone to record on. */
export function RecordSheet() {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const phones = app.phones;
  const [recorder, setRecorderState] = useState(() => localStorage.getItem("masq.recorder") ?? "adaptive");
  const setRecorder = (v: string) => {
    localStorage.setItem("masq.recorder", v);
    setRecorderState(v);
  };
  const [ids, setIds] = useState<string[]>(() => (flows.pickers[0] ? [flows.pickers[0].id] : []));
  const [on, setOnState] = useState<"browser" | "phone">(() => (localStorage.getItem("masq.recorder.on") === "phone" ? "phone" : "browser"));
  const setOn = (v: "browser" | "phone") => {
    localStorage.setItem("masq.recorder.on", v);
    setOnState(v);
  };
  const [phoneIds, setPhoneIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const dismiss = () => {
    flows.sheet = undefined;
  };
  useEffect(() => {
    if (!phones.loaded) void phones.load();
  }, [phones]);
  const phoneList = phones.phones;
  const onPhone = on === "phone" && phoneList.length > 0;
  const chosenPhone = phoneList.find((p) => p.id === phoneIds[0] && phoneCantRecord(p) === null);
  const startOnPhone = () => {
    if (!chosenPhone) return;
    setBusy(true);
    setError(undefined);
    void (async () => {
      try {
        await flows.startPhoneRecording(chosenPhone.id);
        dismiss();
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
    })();
  };
  if (onPhone) {
    return (
      <SheetLayout
        title="Record on a phone"
        message="Use the phone in its live screen beside the steps. Each thing you do becomes a step, added after the selected step."
        width={500}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={startOnPhone} disabled={busy || !chosenPhone}>
              {busy ? (chosenPhone?.state === "stopped" ? "Starting Phone…" : "Starting…") : "Start Recording"}
            </Button>
          </>
        }
      >
        <Segmented aria-label="Record on" value={on} onChange={setOn} options={[{ value: "browser", label: "A Browser" }, { value: "phone", label: "A Phone" }]} width={220} />
        <ProfilePicker
          profiles={phoneList.map((p) => ({ ...p, name: p.name || "Unnamed phone", tags: [] }))}
          chosen={phoneIds}
          onChange={setPhoneIds}
          single
          noun={["Phone", "Phones"]}
          unavailable={phoneCantRecord}
          engineShort={phoneDetail}
        />
        <div className="fr-callout" style={{ color: Paint.text2 }}>
          {PHONE_RECORD_ABOUT} A stopped phone is started first, and uses minutes from your Mobilerun plan while it runs.
        </div>
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    );
  }

  const about =
    recorder === "adaptive"
      ? "Keeps what you meant, not what the site made up for this visit: addresses without bot-check tokens or session ids, buttons found by the row they're in, a one-time code left for you to type."
      : "Keeps everything exactly as it happened, including the full address of every page the browser lands on.";

  const start = () => {
    const id = ids[0];
    if (id === undefined) return;
    setBusy(true);
    setError(undefined);
    void (async () => {
      try {
        await flows.startRecording(id, recorder === "adaptive");
        dismiss();
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
    })();
  };

  return (
    <SheetLayout
      title="Record in a browser"
      message="Do the task once. Each thing you do becomes a step, added after the selected step."
      width={500}
      actions={
        <>
          <Spacer />
          <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
            Cancel
          </Button>
          <Button kind="primary" keyboardShortcut="defaultAction" onClick={start} disabled={busy || ids.length === 0}>
            {busy ? "Opening…" : "Start Recording"}
          </Button>
        </>
      }
    >
      {phoneList.length > 0 && (
        <Segmented aria-label="Record on" value={on} onChange={setOn} options={[{ value: "browser", label: "A Browser" }, { value: "phone", label: "A Phone" }]} width={220} />
      )}
      <ProfilePicker
        profiles={app.profiles}
        chosen={ids}
        onChange={setIds}
        single
        isRunning={isRunningIn(app)}
        engineShort={shortOf}
      />
      <Panel>
        <Row label={<Explained title="Recorder" hint={about} />}>
          <Segmented
            aria-label="Recorder"
            value={recorder}
            onChange={setRecorder}
            options={[
              { value: "adaptive", label: "Adaptive" },
              { value: "standard", label: "Standard" },
            ]}
            width={200}
          />
        </Row>
      </Panel>
      <div className="fr-callout" style={{ color: Paint.text2 }}>
        Passwords you type are kept as secret variables, never shown in the steps. Scrolling you do becomes a Scroll step. Pointing at something to open a menu, then clicking in that menu, adds a Hover step before the click.
      </div>
      {error !== undefined && <InlineNotice tone="error" text={error} />}
    </SheetLayout>
  );
}

// MARK: While it runs

/** The strip under the toolbar while this flow runs: one chip per profile, and the controls. */
export function RunStrip({ run }: { run: RunSummary }) {
  useStore();
  const flows = useApp().flows;
  const done = run.items.filter((i) => itemStatusIsOver(i.status)).length;
  const failedCount = run.items.filter((i) => i.status === "failed").length;
  const watched = run.items.find((i) => flows.watching?.run === run.id && i.profile_id === flows.watching?.profile) ?? run.items[0];
  // A pause takes hold between steps: until the step going on ends, the button says it was heard.
  const [pausing, setPausing] = useState<string | undefined>(undefined);
  const watchedKey = watched ? `${run.id}/${watched.profile_id}` : undefined;
  const watchedStatus = watched?.status;
  useEffect(() => {
    if (watchedStatus !== "running") setPausing(undefined);
  }, [watchedStatus, watchedKey]);
  // A sign-up waiting on the person's answer to the AI's idea (docs/dev/signup-engine.md §4.3).
  const rescue = watched && run.status === "running" && watched.status === "paused" ? parseRescue(watched.rescue ?? watched.note) : undefined;
  return (
    <ControlSize small>
      <div className="fr-strip" role="group" aria-label="Run in progress">
        {run.status === "running" && <ProgressView size={11} label="Running" />}
        <span className="fr-strip-title">
          {run.status === "running"
            ? `Running, ${done} of ${run.items.length} done`
            : run.status === "done"
              ? "Last run finished"
              : run.status === "stopped"
                ? "Last run was stopped"
                : "Last run was cut off"}
        </span>
        <div className="fr-strip-chips">
          {run.items.map((item) => (
            <Chip
              key={item.profile_id}
              checked={watched?.profile_id === item.profile_id}
              onChange={() => flows.watch(run.id, item.profile_id)}
              title={item.note ?? item.error ?? itemStatusLabel(item.status)}
            >
              <span className="fr-label">
                <Icon name={itemStatusSymbol(item.status)} />
                {item.profile_name}
              </span>
            </Chip>
          ))}
        </div>
        {watched && run.status === "running" && (
          <>
            {rescue ? (
              <span className="fr-strip-note" style={{ color: Paint.warn }}>
                Waiting for your answer
              </span>
            ) : watched.status === "paused" ? (
              <>
                {watched.note != null && (
                  <span className="fr-strip-note" style={{ color: Paint.warn }}>
                    {watched.note}
                  </span>
                )}
                <Button kind="primary" icon="play.fill" onClick={() => flows.control("resume", run.id, watched.profile_id)}>
                  Resume
                </Button>
                <Button icon="forward.frame" title="Run one step, then pause again" onClick={() => flows.control("step", run.id, watched.profile_id)}>
                  Step
                </Button>
              </>
            ) : (
              watched.status === "running" &&
              (pausing === watchedKey ? (
                <Button icon="pause.fill" disabled title="The run pauses when the step going on now ends">
                  Pausing after this step…
                </Button>
              ) : (
                <Button
                  icon="pause.fill"
                  title="Pause the run after the step going on now"
                  onClick={() => {
                    setPausing(watchedKey);
                    void flows.control("pause", run.id, watched.profile_id).then((ok) => {
                      if (!ok) setPausing(undefined);
                    });
                  }}
                >
                  Pause
                </Button>
              ))
            )}
            <Button icon="stop.fill" destructive onClick={() => flows.stopRun(run.id)}>
              Stop
            </Button>
          </>
        )}
        {run.status !== "running" && failedCount > 0 && (
          <Button icon="arrow.clockwise" onClick={() => void flows.retryFailed(run.id)} title="Re-run only the failed profiles with the same inputs and per-profile data">
            {`Run Failed Again (${failedCount})`}
          </Button>
        )}
        {run.status !== "running" && <Button kind="icon" icon="xmark" title="Hide this" aria-label="Hide this" onClick={() => flows.hideRun()} />}
      </div>
      {rescue && watched && <RescueBar run={run.id} profile={watched.profile_id} name={watched.profile_name} rescue={rescue} />}
    </ControlSize>
  );
}

/** A sign-up stuck on a screen, with the AI's idea: Do It carries it out, I'll Do It leaves the screen to the person
 *  (who then presses Resume), Stop ends the sign-up with the account left as needing them. */
function RescueBar({ run, profile, name, rescue }: { run: string; profile: string; name: string; rescue: Rescue }) {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const key = `${run}/${profile}`;
  const sending = app.accounts.answering.has(key);
  // After I'll Do It the run waits for Resume.
  const [mine, setMine] = useState<string | undefined>(undefined);
  return (
    <div className="fr-rescue" role="group" aria-label={`${name} is waiting for your answer`}>
      <span className="fr-rescue-icon" aria-hidden="true">
        <Icon name="wand.and.stars" />
      </span>
      <div className="fr-rescue-text">
        <span className="fr-semibold">
          {name} is stuck{rescue.screen !== "" ? ` on ${screenLabel(rescue.screen)}` : ""}.
          {rescue.why !== "" && <span className="fr-rescue-why"> {rescue.why}</span>}
        </span>
        {mine === key ? (
          <span>Finish the screen in the browser, then press Resume.</span>
        ) : rescue.suggestion !== "" ? (
          <span className="selectable">
            <b>The AI suggests:</b> {rescue.suggestion}
          </span>
        ) : (
          <span>The AI has no idea for this screen.</span>
        )}
      </div>
      <div className="fr-rescue-actions">
        {mine === key ? (
          <Button kind="primary" icon="play.fill" onClick={() => flows.control("resume", run, profile)}>
            Resume
          </Button>
        ) : (
          <>
            <Button kind="primary" disabled={sending || rescue.suggestion === ""} onClick={() => void app.accounts.answer({ run, profile }, "do")} title="Masq carries out the AI's idea and goes on">
              Do It
            </Button>
            <Button
              disabled={sending}
              onClick={() => void app.accounts.answer({ run, profile }, "self").then((took) => took && setMine(key))}
              title="Finish this screen yourself in the profile's browser, then press Resume"
            >
              I'll Do It
            </Button>
            <Button destructive disabled={sending} onClick={() => void app.accounts.answer({ run, profile }, "stop")} title="Stops the sign-up; the account is left as needing you">
              Stop Sign-up
            </Button>
          </>
        )}
      </div>
    </div>
  );
}


/** What the watched profile's run is saying, and its variables right now. */
export function RunLog() {
  useStore();
  const flows = useApp().flows;
  const lines = flows.live.lines;
  const lastId = lines.length > 0 ? lines[lines.length - 1].id : undefined;
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (lastId === undefined) return;
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lastId]);
  return (
    <div className="fr-log" aria-label="Run log">
      <div className="fr-log-lines" ref={scroller}>
        <div className="fr-log-column">
          {lines.length === 0 && <span style={{ color: Paint.text2 }}>The run's log appears here.</span>}
          {lines.map((line) => (
            <div key={line.id} className="fr-logline">
              <span className="fr-time">{clock(line.at)}</span>
              <span className="fr-logline-text selectable" style={{ color: logColor(line.level) }}>
                {line.message}
              </span>
              {line.step !== undefined && (
                <Button kind="icon" icon="arrow.up.forward.circle" title="Show the step" aria-label="Show the step" onClick={() => flows.jump(line.step!)} />
              )}
            </div>
          ))}
        </div>
      </div>
      <div className="fr-vline" />
      <div className="fr-log-vars">
        <div className="m-hstack">
          <span className="fr-callout fr-semibold" style={{ color: Paint.text2 }}>
            Variables
          </span>
          <Spacer />
          <Button
            kind="icon"
            icon="xmark"
            title="Hide the log"
            aria-label="Hide the log"
            onClick={() => {
              flows.showLog = false;
            }}
          />
        </div>
        <div className="fr-log-varlist">
          {flows.live.vars.length === 0 && <span style={{ color: Paint.text3 }}>None set yet.</span>}
          {flows.live.vars.map((v) => (
            <div key={v.name} className="fr-logvar">
              <span className="mono" style={{ color: Paint.text2 }}>
                {v.name}
              </span>
              <span className="fr-oneline selectable" title={v.value}>
                {v.value}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// MARK: Variables

/** The flow setting "When a bot check shows" (runner/captcha.py BOT_CHECKS); missing is pause. */
const botChecks = [
  { value: "pause", label: "Pause for me" },
  { value: "solve", label: "Try to solve it, then pause" },
  { value: "solve_go", label: "Try to solve it, never pause" },
  { value: "ignore", label: "Ignore it" },
];
const varTypes: [string, string][] = [["text", "Text"], ["number", "Number"], ["bool", "True or false"], ["list", "List"], ["object", "Object"], ["secret", "Secret"]];

function clean(name: string): string {
  return name.replace(/[^A-Za-z0-9_]/g, "_");
}

/** The flow's variables, how it runs, and the values every flow shares. */
export function VariablesTab({ flow }: { flow: Flow }) {
  useStore();
  const flows = useApp().flows;

  useEffect(() => {
    void flows.loadGlobals();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const flag = (list: "inputs" | "outputs", name: string) => ({
    checked: flow[list].includes(name),
    onChange: (on: boolean) =>
      flows.edit((f) => {
        f[list] = f[list].filter((x) => x !== name);
        if (on) f[list].push(name);
      }),
  });

  const paces: [string, string][] = [["careful", "Careful (slower)"], ["normal", "Normal"], ["quick", "Quick"], ["distracted", "Distracted"]];
  const pace = flow.settings.pace ?? "normal";

  return (
    <FormPage width={860}>
      <Panel title="Variables" note="Values the steps read as {{ name }} and change as they go. A step can also make a variable just by saving into a new name.">
        {flow.vars.length === 0 && <span style={{ color: Paint.text2 }}>No variables yet.</span>}
        {numbered(flow.vars).map(({ id, index: i, value: v }) => {
          const value = textOf(v.default);
          const setValue = (text: string) =>
            flows.edit((f) => {
              f.vars[i].default = text;
            }, `var${i}.default`);
          return (
            <div key={id} className="fr-var">
              <HStack gap={6}>
                <Input
                  mono
                  width={150}
                  value={v.name}
                  aria-label="Name"
                  prompt="Name"
                  onChange={(name) => {
                    const next = clean(name);
                    flows.edit((f) => {
                      // The name its Data values are saved under, noted the first time a saved per-profile variable
                      // is renamed, and dropped when the name is put back.
                      const savedAs = v.was ?? (f.vars.filter((x) => x.name === v.name).length === 1 && flows.base?.vars.some((b) => b.name === v.name && b.per_profile === true) ? v.name : undefined);
                      if (savedAs === undefined || savedAs === next) delete f.vars[i].was;
                      else f.vars[i].was = savedAs;
                      f.vars[i].name = next;
                      f.inputs = f.inputs.map((x) => (x === v.name ? next : x));
                      f.outputs = f.outputs.map((x) => (x === v.name ? next : x));
                    }, `var${i}.name`);
                  }}
                />
                <Dropdown
                  title="Kind"
                  value={v.type}
                  onChange={(t) =>
                    flows.edit((f) => {
                      f.vars[i].type = t;
                    })
                  }
                  current={varTypes.find((t) => t[0] === v.type)?.[1] ?? v.type}
                  options={varTypes.map(([value, label]) => ({ value, label }))}
                  width={140}
                />
                {v.type === "secret" ? (
                  <Input className="fr-grow" type="password" value={value} onChange={setValue} aria-label="Starting value" prompt="Starting value" />
                ) : (
                  <Input className="fr-grow" value={value} onChange={setValue} aria-label="Starting value" prompt={v.type === "list" ? '["a", "b"] or {{ expression }}' : "Starting value"} />
                )}
                <Button
                  kind="icon"
                  icon="minus.circle"
                  aria-label={`Remove ${v.name}`}
                  title={`Remove ${v.name}`}
                  onClick={() =>
                    flows.edit((f) => {
                      f.vars.splice(i, 1);
                      f.inputs = f.inputs.filter((x) => x !== v.name);
                      f.outputs = f.outputs.filter((x) => x !== v.name);
                    })
                  }
                />
              </HStack>
              <HStack gap={16} className="fr-callout">
                <Check
                  checked={v.per_profile === true}
                  onChange={(on) =>
                    flows.edit((f) => {
                      if (on) f.vars[i].per_profile = true;
                      else delete f.vars[i].per_profile;
                    })
                  }
                  title="Each profile can have its own value, on the Data tab."
                >
                  Per profile
                </Check>
                <Check {...flag("inputs", v.name)} title="Another flow that runs this one must give it a value.">
                  Input
                </Check>
                <Check {...flag("outputs", v.name)} title="Handed back when the flow ends, to a flow that ran it and to the API.">
                  Output
                </Check>
              </HStack>
            </div>
          );
        })}
        <Button
          small
          icon="plus"
          onClick={() =>
            flows.edit((f) => {
              let n = f.vars.length + 1; // a name no variable has (after a delete, a count repeats one)
              while (f.vars.some((x) => x.name === `var${n}`)) n += 1;
              const added: FlowVar = { name: `var${n}`, type: "text", default: "" };
              f.vars.push(added);
            })
          }
        >
          Add Variable
        </Button>
      </Panel>

      <Panel title="How it runs">
        <Row label={<Explained title="Pace" hint="How long it pauses between steps, as a person does. Mouse, typing and scrolling stay human-like at every pace. Distracted: a little slower than Normal, with more stops mid-typing, more slips, and now and then scrolling past what it looks for." />}>
          <Dropdown
            title="Pace"
            value={pace}
            onChange={(p) =>
              flows.edit((f) => {
                f.settings.pace = p;
              })
            }
            current={paces.find((x) => x[0] === pace)?.[1] ?? "Normal"}
            options={paces.map(([value, label]) => ({ value, label }))}
            width={180}
          />
        </Row>
        <Row label={<Explained title="Wait for the page up to" hint="How long a step waits for its element before it fails. A step can set its own." />}>
          <NumberField
            label="Seconds"
            value={flow.settings.step_timeout ?? 30}
            onChange={(t) =>
              flows.edit((f) => {
                f.settings.step_timeout = Math.min(600, Math.max(1, t));
              }, "timeout")
            }
            width={80}
          />
          <span style={{ color: Paint.text2 }}>seconds</span>
        </Row>
        <Row label={<Explained title="When a step fails" hint="A step can set its own, and Try and Retry blocks handle failures inside them." />}>
          <Dropdown
            title="When a step fails"
            value={flow.settings.on_error ?? "stop"}
            onChange={(e) =>
              flows.edit((f) => {
                f.settings.on_error = e;
              })
            }
            current={flow.settings.on_error === "continue" ? "Carry on" : "Stop the flow"}
            options={[
              { value: "stop", label: "Stop the flow" },
              { value: "continue", label: "Carry on" },
            ]}
            width={180}
          />
        </Row>
        <Row
          label={
            <Explained
              title="When a bot check shows"
              hint="Try to solve it: a reCAPTCHA or Cloudflare Turnstile is solved in the browser first, then with your captcha service (Settings → Captcha); then pause: other checks, or one that can't be solved, still pause for you; never pause: the run carries on. Ignore it: the run never solves or pauses for one by itself, for flows that deal with captchas in their own steps (an If, a Solve captcha step). A Bot checks from here step changes it partway."
            />
          }
        >
          <Dropdown
            title="When a bot check shows"
            value={botChecks.some((o) => o.value === flow.settings.bot_checks) ? flow.settings.bot_checks! : "pause"}
            onChange={(e) =>
              flows.edit((f) => {
                if (e === "pause") delete f.settings.bot_checks;
                else f.settings.bot_checks = e;
              })
            }
            current={(botChecks.find((o) => o.value === flow.settings.bot_checks) ?? botChecks[0]).label}
            options={botChecks}
            width={240}
          />
        </Row>
        <Row
          label={
            <Explained
              title="Which AI"
              hint="For its Ask AI and Accounts steps (the stuck-screen helper). On this computer: Ollama or LM Studio only, never an online AI. Online: Claude and the other AIs with a key. A step can choose its own."
            />
          }
        >
          <AiChooser
            label="Which AI"
            value={flow.settings.ai ?? ""}
            onChange={(v) =>
              flows.edit((f) => {
                if (v === "") delete f.settings.ai;
                else f.settings.ai = v;
              })
            }
            where="flow"
            width={180}
          />
        </Row>
        <Switch
          checked={flow.settings.keep_open === true}
          onChange={(on) =>
            flows.edit((f) => {
              f.settings.keep_open = on;
            })
          }
        >
          <Explained title="Leave browsers open when it ends" hint="Only browsers the run opened itself are ever closed." />
        </Switch>
        <Switch
          checked={flow.settings.look_first !== false}
          onChange={(on) =>
            flows.edit((f) => {
              if (on) delete f.settings.look_first;
              else f.settings.look_first = false;
            })
          }
        >
          <Explained
            title="Look at each new page first"
            hint="After a page loads, the first click waits as a person reading it would: about 1 to 4 seconds, longer on a page with more text. Time the flow already spent waiting for the page counts."
          />
        </Switch>
        <Switch
          checked={flow.settings.data_saver === true}
          onChange={(on) =>
            flows.edit((f) => {
              if (on) f.settings.data_saver = true;
              else delete f.settings.data_saver;
            })
          }
        >
          <Explained
            title="Data saver (block images and video)"
            hint="Aborts image and video requests during runs of this flow to save proxy bandwidth. Off by default because it can break picture steps and some sites."
          />
        </Switch>
        <Row
          label={
            <Explained
              title="If a profile is busy"
              hint="Default behavior for manual and scheduled runs when a profile is in a warm-up session, sync, or another run."
            />
          }
        >
          <Dropdown
            title="If a profile is busy"
            value={flow.settings.on_busy ?? "wait"}
            onChange={(v) =>
              flows.edit((f) => {
                if (v === "wait") delete f.settings.on_busy;
                else f.settings.on_busy = v as OnBusy;
              })
            }
            current={
              flow.settings.on_busy === "pause_warmup"
                ? "Pause warm-up & resume"
                : flow.settings.on_busy === "fail"
                  ? "Fail immediately"
                  : "Wait in queue"
            }
            options={[
              { value: "wait", label: "Wait in queue" },
              { value: "pause_warmup", label: "Pause warm-up & resume" },
              { value: "fail", label: "Fail immediately" },
            ]}
            width={220}
          />
        </Row>
        <Switch
          checked={flow.settings.proxy_recovery === true}
          onChange={(on) =>
            flows.edit((f) => {
              if (on) f.settings.proxy_recovery = true;
              else delete f.settings.proxy_recovery;
            })
          }
        >
          <Explained
            title="Proxy recovery (opt-in)"
            hint="If a dead proxy session fails at launch, try a new sticky session or same-country pool spare, retry once, and log the IP change."
          />
        </Switch>
      </Panel>

      <Panel title="Shared with every flow" note="Read as {{ globals.name }} in any flow. Saved separately from this flow.">
        {flows.globalRows.map((row) => {
          const id = row.id;
          const at = () => flows.globalRows.findIndex((r) => r.id === id);
          return (
            <HStack key={id} gap={6}>
              <Input
                mono
                width={180}
                value={row.name}
                aria-label="Name"
                prompt="name"
                onChange={(v) => {
                  const i = at();
                  if (i >= 0) flows.globalRows[i].name = clean(v);
                }}
              />
              <Input
                className="fr-grow"
                value={row.value}
                aria-label="Value"
                prompt="Value"
                onChange={(v) => {
                  const i = at();
                  if (i >= 0) flows.globalRows[i].value = v;
                }}
              />
              <Button
                kind="icon"
                icon="minus.circle"
                aria-label={`Remove ${row.name}`}
                title="Remove this shared value"
                onClick={() => {
                  flows.globalRows = flows.globalRows.filter((r) => r.id !== id);
                }}
              />
            </HStack>
          );
        })}
        <ControlSize small>
          <HStack>
            <Button icon="plus" onClick={() => flows.globalRows.push({ id: crypto.randomUUID(), name: "", value: "" })}>
              Add a Shared Value
            </Button>
            <Spacer />
            <Button onClick={() => void flows.saveGlobals()} disabled={flows.globalsSaved === undefined || !flows.globalsDirty}>
              Save Shared Values
            </Button>
          </HStack>
        </ControlSize>
      </Panel>
    </FormPage>
  );
}

// MARK: Data

/** One row per profile: the values that replace the flow's "per profile" variables when it runs there. */
export function FlowDataTab({ flow }: { flow: Flow }) {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState("");
  const [busy, setBusy] = useState(false);

  const cols = flow.vars.filter((v) => v.per_profile === true);
  const editing = flow.id !== "" && cols.length > 0;

  useEffect(() => {
    if (editing) void flows.loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  /** The rows being edited, kept by the flow's model: another tab and back keeps them, and leaving asks. */
  const rows = flows.dataRows;
  const setCell = (pid: string, name: string, value: string) => {
    const row = flows.dataRows[pid];
    if (row) row[name] = value;
    else flows.dataRows[pid] = { [name]: value };
    // Typed over under its new name: the value under the name it was saved with is no longer the one to move.
    const was = cols.find((c) => c.name === name)?.was;
    if (was !== undefined) delete flows.dataRows[pid][was];
  };
  /** A cell's text: under the variable's name, or the one it was saved with while a rename isn't saved yet. */
  const cell = (pid: string, c: FlowVar) => rows[pid]?.[c.name] ?? (c.was !== undefined ? rows[pid]?.[c.was] : undefined) ?? "";

  const save = () => {
    setBusy(true);
    void (async () => {
      await flows.saveData();
      setBusy(false);
    })();
  };

  /** Fills rows from pasted spreadsheet cells: the first column names the profile. */
  const fill = (cols: FlowVar[]) => {
    const table = parseTable(pasted);
    const header = (table[0] ?? []).map((c) => c.trim().toLowerCase());
    const hasHeader = cols.some((c) => header.includes(c.name.toLowerCase()));
    let matched = 0;
    for (const cells of hasHeader ? table.slice(1) : table) {
      const name = cells[0]?.trim().toLowerCase();
      if (name === undefined) continue;
      const p = app.profiles.find((x) => x.name.trim().toLowerCase() === name);
      if (!p) continue;
      matched += 1;
      cols.forEach((c, i) => {
        const found = header.indexOf(c.name.toLowerCase());
        const at = hasHeader ? (found >= 0 ? found : 0) : i + 1;
        if (at > 0 && at < cells.length) setCell(p.id, c.name, cells[at].trim());
      });
      if (flows.dataRows[p.id] === undefined) flows.dataRows[p.id] = {};
    }
    setPasting(false);
    setPasted("");
    app.notify(matched > 0 ? `Filled ${plural(matched, "profile")}. Save to keep it.` : "No row's first column matched a profile's name.", matched === 0);
  };

  if (flow.id === "") return <EmptyState symbol="tablecells" title="Save the flow first" text="Then each profile can have its own values here." />;
  if (cols.length === 0) {
    return (
      <EmptyState
        symbol="tablecells"
        title="No per-profile variables"
        text="On the Variables tab, tick “Per profile” for the values that differ between profiles (a search term, a message, an account name), and fill them in here."
      />
    );
  }

  const shown = app.profiles.filter((p) => rows[p.id] !== undefined);
  const rest = app.profiles.filter((p) => rows[p.id] === undefined);
  return (
    <div className="fr-scroll">
      <div className="fr-data">
        <HStack>
          <span style={{ color: Paint.text2 }}>One row per profile. When the flow runs in a profile, these values replace the variables' starting values.</span>
          <Spacer />
          <Button onClick={() => setPasting(true)}>Paste from a Spreadsheet…</Button>
          <Button kind="primary" onClick={save} disabled={busy || !flows.dataDirty}>
            {busy ? "Saving…" : "Save Data"}
          </Button>
        </HStack>
        <div className="fr-grid" style={{ gridTemplateColumns: `auto repeat(${cols.length}, minmax(120px, 1fr)) auto` }}>
          <span className="fr-grid-head">Profile</span>
          {cols.map((c) => (
            <span key={c.name} className="fr-grid-head mono">
              {c.name}
            </span>
          ))}
          <span style={{ width: 20, height: 1 }} />
          <div className="fr-grid-line" />
          {shown.map((p) => {
            const stored = Object.keys(flows.dataStored[p.id]?.store ?? {}).length;
            return [
              <div key={`${p.id}-name`} className="m-hstack" style={{ gap: 6 }}>
                <span className="fr-oneline">{p.name}</span>
                {stored > 0 && (
                  <span className="fr-caption" style={{ color: Paint.text3 }} title="Values the flow stored in this profile on earlier runs">
                    {plural(stored, "stored value")}
                  </span>
                )}
              </div>,
              ...cols.map((c) => (
                <Input
                  key={`${p.id}-${c.name}`}
                  type={c.type === "secret" ? "password" : "text"}
                  value={cell(p.id, c)}
                  onChange={(v) => setCell(p.id, c.name, v)}
                  aria-label={`${c.name} for ${p.name}`}
                  prompt={c.type === "secret" ? undefined : textOf(c.default)}
                  boxStyle={{ minWidth: 120 }}
                />
              )),
              <Button
                key={`${p.id}-remove`}
                kind="icon"
                icon="minus.circle"
                aria-label={`Remove ${p.name}'s row`}
                title={`Remove ${p.name}'s row`}
                onClick={() => {
                  delete flows.dataRows[p.id];
                }}
              />,
            ];
          })}
          {shown.length === 0 && (
            <span style={{ color: Paint.text2, gridColumn: "1 / -1" }}>No rows yet. Add the profiles this flow runs in.</span>
          )}
        </div>
        {rest.length > 0 && (
          <ControlSize small>
            <FlowLayout>
              <span style={{ color: Paint.text2 }}>Add a row for</span>
              {rest.slice(0, 12).map((p) => (
                <Button
                  key={p.id}
                  onClick={() => {
                    flows.dataRows[p.id] = {};
                  }}
                >
                  {p.name}
                </Button>
              ))}
              {rest.length > 1 && (
                <Button
                  kind="textLink"
                  onClick={() => {
                    for (const p of rest) flows.dataRows[p.id] = {};
                  }}
                >
                  {`All ${rest.length}`}
                </Button>
              )}
            </FlowLayout>
          </ControlSize>
        )}
      </div>
      <Sheet open={pasting} onCancel={() => setPasting(false)}>
        <SheetLayout
          title="Paste from a spreadsheet"
          message={`First column: the profile's name. Then ${cols.map((c) => c.name).join(", ")}. A header row with those names is fine.`}
          width={520}
          actions={
            <>
              <Spacer />
              <Button keyboardShortcut="cancelAction" onClick={() => setPasting(false)}>
                Cancel
              </Button>
              <Button kind="primary" keyboardShortcut="defaultAction" onClick={() => fill(cols)} disabled={pasted.trim() === ""}>
                Fill In
              </Button>
            </>
          }
        >
          <TextArea mono height={170} value={pasted} onChange={setPasted} aria-label="Pasted rows" />
        </SheetLayout>
      </Sheet>
    </div>
  );
}

// MARK: Schedule

/** When Masq starts this flow by itself. */
export function ScheduleTab({ flow }: { flow: Flow }) {
  useStore();
  const app = useApp();
  const [all, setAll] = useState<Schedule[]>([]);
  const [editing, setEditing] = useState<Schedule | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = async () => {
    try {
      const list = await app.api.listSchedules();
      if (alive.current) setAll(list);
    } catch {
      // (Swift's `try?`: the list stays as it was.)
    }
  };

  const save = (schedule: Schedule) => {
    setBusy(true);
    void (async () => {
      if (await app.attempt(() => app.api.saveSchedule(schedule))) {
        setEditing(undefined);
        app.notify("Schedule saved");
        await load();
      }
      setBusy(false);
    })();
  };

  const tick = app.flows.scheduleTick;
  useEffect(() => {
    if (flow.id !== "") void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flow.id, tick]);
  // A schedule asked to be opened from elsewhere (the demo screens): opened once the list has it.
  const toEdit = app.flows.scheduleToEdit;
  useEffect(() => {
    const s = toEdit !== undefined ? all.find((x) => x.id === toEdit) : undefined;
    if (s) {
      app.flows.scheduleToEdit = undefined;
      setEditing(s);
    }
  }, [app, all, toEdit]);

  if (flow.id === "") return <EmptyState symbol="calendar.badge.clock" title="Save the flow first" text="Then it can run on a schedule." />;

  const mine = all.filter((s) => s.flow_id === flow.id);
  return (
    <>
      <FormPage width={860}>
        <Panel title="Schedules" note="Masq starts the flow at these times while it is open. A run is skipped if the one before it is still going.">
          {mine.length === 0 && <span style={{ color: Paint.text2 }}>This flow has no schedule.</span>}
          {mine.map((s) => {
            const last = timeAgo(s.last_run);
            return (
              <HStack key={s.id} gap={10}>
                <Knob
                  checked={s.enabled}
                  aria-label={scheduleWhen(s, ruleText)}
                  onChange={(on) => {
                    const next: Schedule = { ...s, enabled: on };
                    app.run(async () => {
                      await app.api.saveSchedule(next);
                      await load();
                    });
                  }}
                />
                <div className="fr-vstack" style={{ gap: 1 }}>
                  <span>
                    {scheduleWhen(s, ruleText)} <span style={{ color: Paint.text2 }}>{`in ${scheduleTargets(s)}${s.missed === "skip" ? " · skipped if Masq was closed" : ""}`}</span>
                  </span>
                  <span className="fr-callout" style={{ color: Paint.text2 }}>
                    {`${s.enabled && s.next != null ? `Next: ${whenText(s.next) ?? ""}` : "Off"}${last !== undefined ? `. Last ran ${last}` : ""}${s.note != null ? `. ${s.note}` : ""}`}
                  </span>
                </div>
                <Spacer />
                <Button small onClick={() => setEditing(s)}>
                  Edit…
                </Button>
                <Button
                  kind="icon"
                  icon="trash"
                  title="Delete schedule"
                  aria-label="Delete schedule"
                  onClick={() =>
                    app.run(async () => {
                      await app.api.deleteSchedule(s.id);
                      await load();
                    })
                  }
                />
              </HStack>
            );
          })}
          <Button small icon="plus" onClick={() => setEditing(newSchedule(flow.id))}>
            Add Schedule…
          </Button>
        </Panel>
      </FormPage>
      <Sheet open={editing !== undefined} onCancel={() => !busy && setEditing(undefined)}>
        {editing && <ScheduleSheet key={editing.id || "new"} schedule={editing} busy={busy} onSave={save} dismiss={() => setEditing(undefined)} />}
      </Sheet>
    </>
  );
}

/** A time of day as `HH:mm`, read back with 9:00 for what can't be read (Swift's `time(_:)` and `text(_:)`). */
function timeOfDay(text: string): string {
  const parts = text
    .split(":")
    .map((x) => parseInt(x, 10))
    .filter((n) => !Number.isNaN(n));
  const h = parts[0] ?? 9, m = parts.length > 1 ? parts[1] : 0;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** A date as `<input type="datetime-local">` wants it, in this computer's time. */
function localInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** `dismiss` stands in for SwiftUI's environment dismiss: the sheet's owner closes it. `choose`: what it runs can be
 *  picked here, among flows and run plans (a new schedule made on the Schedules page). */
export function ScheduleSheet({ schedule: start, busy, onSave, dismiss, choose = false }: { schedule: Schedule; busy: boolean; onSave: (s: Schedule) => void; dismiss: () => void; choose?: boolean }) {
  useStore();
  const app = useApp();
  const phones = app.phones;
  const [schedule, setSchedule] = useState<Schedule>(start);
  const forPlan = schedule.plan_id != null && schedule.plan_id !== "";
  const runs = forPlan ? `plan:${schedule.plan_id}` : schedule.flow_id !== "" ? `flow:${schedule.flow_id}` : "";
  const runChoices = [
    ...app.flows.flows.filter((f) => f.id !== "").map((f) => ({ value: `flow:${f.id}`, label: f.name || "Untitled flow" })),
    ...app.plans.plans.map((p) => ({ value: `plan:${p.id}`, label: `Run plan: ${p.name}` })),
  ];
  const rule = schedule.rule;
  const kind = rule.kind;
  const setRule = (r: Schedule["rule"]) => setSchedule((s) => ({ ...s, rule: r }));
  useEffect(() => {
    if (!phones.loaded) void phones.load();
  }, [phones]);
  const phoneList = phones.phones;
  // Chosen phones Mobilerun no longer lists (deleted there): each run's part on them fails, so they can be taken off.
  // Only said once the list has been read without trouble, so a missing key or connection doesn't read as deleted.
  const gone = phones.loaded && phones.error === undefined ? schedule.phone_ids.filter((id) => !phoneList.some((p) => p.id === id)) : [];
  const iPhones = schedule.phone_ids.filter((id) => phoneList.some((p) => p.id === id && !phoneCanStop(p))).length;

  return (
    <SheetLayout
      title={schedule.id === "" ? "New schedule" : "Edit schedule"}
      width={520}
      actions={
        <>
          <Spacer />
          <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
            Cancel
          </Button>
          <Button kind="primary" keyboardShortcut="defaultAction" onClick={() => onSave(schedule)} disabled={busy || runs === "" || (!forPlan && schedule.profile_ids.length + schedule.phone_ids.length === 0)}>
            {busy ? "Saving…" : "Save Schedule"}
          </Button>
        </>
      }
    >
      {choose && (
        <Row label="Runs">
          <Dropdown
            title="Runs"
            value={runs}
            onChange={(v) =>
              setSchedule((s) =>
                v.startsWith("plan:") ? { ...s, plan_id: v.slice(5), flow_id: "", profile_ids: [], phone_ids: [] } : { ...s, plan_id: null, flow_id: v.slice(5) },
              )
            }
            current={runChoices.find((c) => c.value === runs)?.label ?? "Choose a flow or run plan"}
            options={[{ value: "", label: "Choose a flow or run plan" }, ...runChoices]}
          />
        </Row>
      )}
      <HStack>
        <Dropdown
          title="How often"
          value={kind}
          onChange={(k) =>
            setRule(
              k === "once"
                ? { kind: "once", at: isoString(new Date(Date.now() + 3600 * 1000)) }
                : k === "every"
                  ? { kind: "every", minutes: 60 }
                  : { kind: "daily", time: "09:00", days: [] },
            )
          }
          current={kind === "once" ? "Once" : kind === "every" ? "Again and again" : "On days, at a time"}
          options={[
            { value: "daily", label: "On days, at a time" },
            { value: "every", label: "Again and again" },
            { value: "once", label: "Once" },
          ]}
        />
        {rule.kind === "daily" && (
          <Input
            type="time"
            aria-label="Time"
            value={timeOfDay(rule.time)}
            onChange={(v) => {
              if (v !== "") setRule({ kind: "daily", time: timeOfDay(v), days: rule.days });
            }}
          />
        )}
        {rule.kind === "every" && (
          <>
            <span>every</span>
            <NumberField label="Minutes" value={rule.minutes} min={1} width={70} onChange={(n) => setRule({ kind: "every", minutes: Math.max(1, n) })} />
            <span>minutes</span>
          </>
        )}
        {rule.kind === "once" && (
          <Input
            type="datetime-local"
            aria-label="When"
            value={localInput(parseDate(rule.at) ?? new Date())}
            onChange={(v) => {
              const d = new Date(v);
              if (v !== "" && !Number.isNaN(d.getTime())) setRule({ kind: "once", at: isoString(d) });
            }}
          />
        )}
        <Spacer />
      </HStack>
      {rule.kind === "daily" && (
        <div className="m-hstack" style={{ gap: 5 }} role="group" aria-label="Days">
          {weekdayNames.map((name, i) => {
            const days = rule.days;
            return (
              <Chip
                key={name}
                checked={days.length === 0 || days.includes(i)}
                onChange={(on) => {
                  const next = new Set(days.length === 0 ? [0, 1, 2, 3, 4, 5, 6] : days);
                  if (on) next.add(i);
                  else next.delete(i);
                  if (next.size === 0) return; // no day at all is stored as "every day": the last one stays ticked
                  setRule({ kind: "daily", time: rule.time, days: next.size === 7 ? [] : [...next].sort((a, b) => a - b) });
                }}
              >
                {name}
              </Chip>
            );
          })}
        </div>
      )}
      <Row label={<Explained title="Spread the start" hint="Each time starts at a random moment up to this many minutes after the time above, so runs don't start on the dot. 0 starts on the dot." />}>
        <HStack gap={6}>
          <NumberField label="Spread the start" value={schedule.spread_minutes} min={0} max={10080} width={70} onChange={(n) => setSchedule((s) => ({ ...s, spread_minutes: Math.max(0, Math.round(n)) }))} />
          <span>minutes</span>
        </HStack>
      </Row>
      {schedule.spread_minutes > 0 && <span className="fr-callout" style={{ color: Paint.text2, marginTop: -4 }}>{scheduleWhen(schedule, ruleText)}</span>}
      <Row label={<Explained title="If Masq was closed then" hint="Masq runs schedules only while it is open. A time that came while it was closed, or while the computer slept, is run when Masq opens again, or skipped." />}>
        <Segmented<Schedule["missed"]>
          aria-label="If Masq was closed then"
          value={schedule.missed}
          onChange={(m) => setSchedule((s) => ({ ...s, missed: m }))}
          options={[
            { value: "run", label: "Run it when Masq opens" },
            { value: "skip", label: "Skip it" },
          ]}
        />
      </Row>
      {forPlan && <InlineNotice tone="info" text="Each time, the plan runs its stages in order, on the profiles each stage says, in groups with its waits." />}
      {!forPlan && (
      <ProfilePicker
        profiles={app.profiles}
        chosen={schedule.profile_ids}
        onChange={(ids) => setSchedule((s) => ({ ...s, profile_ids: ids }))}
        isRunning={isRunningIn(app)}
        engineShort={shortOf}
      />
      )}
      {!forPlan && phoneList.length > 0 && (
        <ProfilePicker
          profiles={phoneList.map((p) => ({ ...p, name: p.name || "Unnamed phone", tags: [] }))}
          chosen={schedule.phone_ids.filter((id) => phoneList.some((p) => p.id === id))}
          onChange={(ids) => setSchedule((s) => ({ ...s, phone_ids: [...ids, ...gone] }))}
          noun={["Phone", "Phones"]}
          fit
          engineShort={phoneDetail}
        />
      )}
      {gone.length > 0 && (
        <InlineNotice
          tone="caution"
          text={`${gone.length === 1 ? "One phone" : `${gone.length} phones`} of this schedule ${gone.length === 1 ? "isn't" : "aren't"} on your Mobilerun account any more, so ${gone.length === 1 ? "its" : "their"} part of each run fails.`}
        >
          <Button small onClick={() => setSchedule((s) => ({ ...s, phone_ids: s.phone_ids.filter((id) => !gone.includes(id)) }))}>
            Take {gone.length === 1 ? "It" : "Them"} Off
          </Button>
        </InlineNotice>
      )}
      {schedule.phone_ids.length > 0 && (
        <InlineNotice
          tone="info"
          text={
            "Each run starts a stopped Android phone and stops it again afterwards, and uses minutes from your Mobilerun plan. Browser steps work on Android phones only." +
            (iPhones > 0 ? " An iPhone can't be started again once stopped: its part fails then." : "")
          }
        />
      )}
      {!forPlan && (
        <Row label="At the same time">
          <NumberField label="At the same time" value={schedule.concurrency} min={1} max={20} width={64} onChange={(n) => setSchedule((s) => ({ ...s, concurrency: n }))} />
        </Row>
      )}
    </SheetLayout>
  );
}

// MARK: Runs

function runTitle(r: RunSummary): string {
  const failed = r.items.filter((i) => i.status === "failed").length;
  switch (r.status) {
    case "done": return failed > 0 ? `${failed} failed` : "Finished";
    case "running": return "Running";
    case "stopped": return "Stopped";
    case "interrupted": return "Cut off";
  }
}

function runColor(r: RunSummary): string {
  switch (r.status) {
    case "running": return Paint.accentText;
    case "done": return r.items.some((i) => i.status === "failed") ? Paint.bad : Paint.good;
    case "stopped": return Paint.text2;
    case "interrupted": return Paint.warn;
  }
}

/** What happened each time this flow ran. */
export function RunsTab() {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const runs = flows.runs;
  const [openID, setOpenID] = useState<string | undefined>(undefined);
  const [run, setRun] = useState<Run | undefined>(undefined);
  const [who, setWho] = useState<string | undefined>(undefined);

  // The newest run shows until another is chosen.
  const shownID = (openID !== undefined && runs.some((r) => r.id === openID) ? openID : undefined) ?? runs[0]?.id;
  const summary = runs.find((r) => r.id === shownID);
  const taskId = `${shownID ?? ""}|${summary?.status ?? ""}|${summary?.items.map((i) => i.status).join("") ?? ""}`;
  useEffect(() => {
    if (shownID === undefined) return;
    let live = true;
    app.api.getRun(shownID).then(
      (r) => live && setRun(r),
      () => live && setRun(undefined),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);

  if (runs.length === 0) return <EmptyState symbol="clock.arrow.circlepath" title="No runs yet" text="Each time this flow runs, what happened is kept here." />;

  return (
    <div className="fr-runs">
      <div className="fr-runs-list">
        {runs.map((r) => {
          const good = r.items.filter((i) => i.status === "ok").length, on = r.id === shownID;
          const totalBytes = r.items.reduce((sum, i) => sum + (i.traffic_bytes ?? 0), 0);
          return (
            <button
              key={r.id}
              type="button"
              className={on ? "fr-runrow fr-runrow-on" : "fr-runrow"}
              aria-pressed={on}
              onClick={() => {
                setOpenID(r.id);
                setWho(undefined);
              }}
            >
              <div className="m-hstack" style={{ gap: 6 }}>
                <span className="fr-dot" style={{ background: runColor(r) }} />
                <span className="fr-medium">{runTitle(r)}</span>
                <Spacer />
                <span className="fr-callout" style={{ color: Paint.text2 }}>
                  {timeAgo(r.started_at) ?? ""}
                </span>
              </div>
              <span className="fr-callout fr-oneline" style={{ color: Paint.text2 }}>
                {`${runTargets(r.items)}${good > 0 ? `, ${good} done` : ""}${totalBytes > 0 ? ` · ${formatBytes(totalBytes)}` : ""}, ${r.trigger === "schedule" ? "by schedule" : r.trigger === "api" ? "from the API" : r.trigger === "telegram" ? "from Telegram" : r.trigger === "plan" ? "by a run plan" : "started by you"}`}
              </span>
            </button>
          );
        })}
      </div>
      <div className="fr-vline" />
      <div className="fr-runs-detail">
        <RunDetail run={run} who={who} setWho={setWho} flows={flows} />
      </div>
    </div>
  );
}

function RunDetail({ run, who, setWho, flows }: { run: Run | undefined; who: string | undefined; setWho: (id: string) => void; flows: FlowModel }) {
  const item = run ? (run.items.find((i) => i.profile_id === who) ?? run.items[0]) : undefined;
  if (!run || !item) return <span style={{ color: Paint.text2 }}>Choose a run to see what happened.</span>;
  const started = parseDate(item.started_at);
  const scraped = scrapeSummary(item.outputs?.["scrape"]);
  const pairs = Object.entries(item.outputs ?? {}).filter(([k, v]) => k !== "scrape" || scrapeSummary(v as JSONValue) === undefined);
  const error = item.error;
  const failedCount = run.items.filter((i) => i.status === "failed").length;
  const totalBytes = run.items.reduce((sum, i) => sum + (i.traffic_bytes ?? 0), 0);
  const itemBytes = item.traffic_bytes ?? 0;
  const itemBlocked = item.traffic_blocked ?? 0;
  return (
    <div className="fr-vstack" style={{ gap: 12 }}>
      {run.items.length > 1 && (
        <FlowLayout>
          {run.items.map((i) => (
            <Chip key={i.profile_id} checked={item.profile_id === i.profile_id} onChange={() => setWho(i.profile_id)}>
              <span className="fr-label">
                <Icon name={itemStatusSymbol(i.status)} />
                {i.profile_name}
              </span>
            </Chip>
          ))}
        </FlowLayout>
      )}
      <div className="fr-vstack" style={{ gap: 4 }}>
        <div className="m-hstack" style={{ gap: 8 }}>
          <span style={{ fontSize: 15, fontWeight: 600 }}>{item.profile_name}</span>
          <Pill text={itemStatusLabel(item.status)} color={itemStatusColor(item.status)} fill={Paint.hover} symbol={itemStatusSymbol(item.status)} />
          <Spacer />
          {run.status !== "running" && failedCount > 0 && (
            <Button small icon="arrow.clockwise" onClick={() => void flows.retryFailed(run.id)} title="Re-run only the failed profiles with the same inputs and per-profile data">
              {failedCount === 1 ? "Run Failed Again" : `Run Failed Again (${failedCount})`}
            </Button>
          )}
        </div>
        <span className="fr-callout" style={{ color: Paint.text2 }}>
          {`${plural(item.steps_run, "step")} run${started ? `, started ${started.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : ""}${itemBytes > 0 ? ` · ${formatBytes(itemBytes)} used` : ""}${run.items.length > 1 && totalBytes > 0 ? ` (${formatBytes(totalBytes)} run total)` : ""}${itemBlocked > 0 ? ` · ${plural(itemBlocked, "media")} blocked` : ""}${item.note != null ? `. ${item.note}` : ""}`}
        </span>
      </div>
      {error != null && (
        <InlineNotice tone="error" text={error.message + (item.screenshot != null ? `\nPicture of the page: ${item.screenshot}` : "")} style={{ whiteSpace: "pre-wrap" }}>
          {error.step != null ? <Button onClick={() => flows.jump(error.step!)}>Show Step</Button> : undefined}
          <Button
            icon="wand.and.stars"
            title="Ask the AI to find out why this failed and fix the flow"
            onClick={() => {
              flows.tab = "steps";
              flows.ai.start(`The run ${run.id} failed in profile ${item.profile_name} (${item.profile_id})${error.step != null ? ` at step ${error.step}` : ""}: ${error.message}\nRead that run, find out why it failed (look at the page in that profile's browser if it's open), fix the flow, and test the fix.`, item.profile_id);
            }}
          >
            Fix with AI
          </Button>
        </InlineNotice>
      )}
      {scraped && <ScrapeFiles summary={scraped} title="Saved" />}
      {pairs.length > 0 && (
        <>
          <span className="fr-callout fr-semibold" style={{ color: Paint.text2 }}>
            Outputs
          </span>
          <div className="fr-outputs">
            {pairs.map(([k, v]) => [
              <span key={`${k}-k`} className="mono" style={{ color: Paint.text2 }}>
                {k}
              </span>,
              <span key={`${k}-v`} className="fr-logline-text selectable">
                {textOf(v as JSONValue)}
              </span>,
            ])}
          </div>
        </>
      )}
      <span className="fr-callout fr-semibold" style={{ color: Paint.text2 }}>
        Log
      </span>
      {item.log.length === 0 && <span style={{ color: Paint.text3 }}>Nothing was logged.</span>}
      <div className="fr-vstack fr-callout" style={{ gap: 3 }}>
        {item.log.map((line, i) => {
          const at = parseDate(line.at);
          return (
            <div key={i} className="fr-logline">
              <span className="fr-time">{at ? clock(at) : ""}</span>
              <span className="fr-logline-text selectable" style={{ color: logColor(line.level) }}>
                {line.message}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
