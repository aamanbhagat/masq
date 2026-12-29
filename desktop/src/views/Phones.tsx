// Phones: Android cloud phones on the person's own Mobilerun account. The list, a phone's page with its live screen
// (Mobilerun's DeviceStream: video, touch and keys over WebRTC), the New Phone sheet and the question before a delete.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { useDismiss } from "./Sheets";
import { openSettingsAt } from "./SettingsView";
import { errorText, plural, proxyLabel, timeAgo, whenText } from "../kit/format";
import { openUrl, swallowSecondClick } from "../native";
import {
  autoStopMinutes, autoStopProblem, countryFlag, minutesText, mobilerunKeyOptions, phoneAutoStop, phoneCanStop, type AutoStop, phoneIsChanging, phoneProxies, phoneStateLabel, phoneTimeLeft, phoneWarmupDay, type Phone, type PhoneLink,
  type PhoneWarmup,
} from "../kit/models";
import {
  Alert,
  BackButton,
  Button,
  Check,
  CopyButton,
  Dropdown,
  EmptyState,
  Icon,
  InlineNotice,
  Input,
  Menu,
  Paint,
  Pill,
  ProgressView,
  Row,
  Sheet,
  SheetLayout,
  Spacer,
  Tick,
  TopBar,
  Segmented,
} from "../ui";
import { BarButton, BarRule, commandClick } from "./ProfileList";
import { LivePhone, PhoneRecordNotes } from "./PhoneLive";
import { PhoneRecorder } from "../kit/phoneRecord";
import "./ProfileList.css";
import "./ProfileEditor.css";
import "./Sheets.css";
import "./Phones.css";

const IPHONE_NOTE =
  "Mobilerun can't stop an iPhone: it runs, using 3 credits a minute (an Android phone uses 1), until you delete it. Delete it when you're done.";

const COST_NOTE =
  "A running phone uses minutes from your Mobilerun plan, and goes on running when Masq is closed. Stop it when you're done: a stopped phone keeps its apps and data and uses no minutes.";

/** Where Mobilerun shows the minutes left on the plan: its API doesn't give them to apps. */
const MOBILERUN_CLOUD = "https://cloud.mobilerun.ai";

const CREDITS_HINT =
  "Mobilerun doesn't let apps read how many phone minutes your plan has left. This opens your Mobilerun account: Usage shows them.";

/** A phone's time left, for its row: the minutes, and what happens then. */
function TimeLeft({ phone }: { phone: Phone }) {
  const left = phoneTimeLeft(phone);
  if (left === null) {
    const text = phone.state === "ready" ? (phoneCanStop(phone) ? "Until you stop it" : "Until you delete it") : phone.state === "stopped" ? "Uses no minutes" : "";
    return <span className="ph-left-none">{text}</span>;
  }
  return (
    <div className="ph-lines">
      <span className={`ph-left${left.minutes <= 5 ? " ph-left-soon" : ""}`}>{left.minutes === 0 ? "Any moment" : minutesText(left.minutes)}</span>
      <span className="ph-sub">{left.kind === "idle" ? "Until it stops, unused" : "Until Mobilerun deletes it"}</span>
    </div>
  );
}

/** The idle stop, for the phone's page: "After 30 min unused · 12 min left". */
function autoStopText(phone: Phone): string {
  if (!phoneCanStop(phone)) return "Can't stop";
  if (!phone.idle_timeout_minutes) return "Off";
  const after = `After ${minutesText(phone.idle_timeout_minutes)} unused`;
  const left = phoneTimeLeft({ ...phone, terminates_at: null });
  return left === null ? after : `${after} · ${left.minutes === 0 ? "due now" : `${minutesText(left.minutes)} left`}`;
}

const AUTO_STOP_OFF_WARNING =
  "Off: the phone keeps running, and keeps using minutes from your Mobilerun plan, until you stop it, even while nobody uses it.";

/** The choice of an auto-stop: Mobilerun's default, off, or after some minutes unused. Shared by the New Phone and
 *  Auto-Stop sheets. `defaultMinutes`: what the default is, when known. */
function AutoStopFields({ value, onChange, defaultMinutes, width = 280 }: { value: AutoStop; onChange: (v: AutoStop) => void; defaultMinutes?: number | null; width?: number }) {
  // Typed minutes are kept as typed, so a half-typed number isn't put right under the cursor.
  const [typed, setTyped] = useState<string | undefined>(undefined);
  const defaultLabel = defaultMinutes ? `Mobilerun default (after ${minutesText(defaultMinutes)})` : "Mobilerun default";
  const current = value.kind === "off" ? "Off" : value.kind === "default" ? defaultLabel : "After some minutes unused";
  const problem = autoStopProblem(value);
  return (
    <>
      <Row label="Auto-stop">
        <div className="m-hstack" style={{ gap: 8 }}>
          <Dropdown<AutoStop["kind"]>
            title="Auto-stop"
            value={value.kind}
            onChange={(k) => {
              setTyped(undefined);
              onChange(k === "minutes" ? { kind: "minutes", minutes: value.kind === "minutes" ? value.minutes : (defaultMinutes ?? 30) } : { kind: k });
            }}
            current={current}
            width={value.kind === "minutes" ? width - 120 : width}
            options={[
              { value: "default", label: defaultLabel },
              { value: "minutes", label: "After some minutes unused" },
              { value: "off", label: "Off" },
            ]}
          />
          {value.kind === "minutes" && (
            <>
              <Input
                aria-label="Minutes unused"
                inputMode="numeric"
                width={60}
                value={typed ?? String(value.minutes)}
                onChange={(t) => {
                  setTyped(t);
                  const n = Number(t.trim());
                  onChange({ kind: "minutes", minutes: t.trim() === "" || !Number.isFinite(n) ? NaN : Math.trunc(n) });
                }}
                onBlur={() => setTyped(undefined)}
              />
              <span>min</span>
            </>
          )}
        </div>
      </Row>
      {problem !== null && <InlineNotice tone="caution" text={`${problem} Mobilerun stops a phone after 5 minutes unused at the soonest, 4 hours at the latest.`} />}
      {value.kind === "off" && <InlineNotice tone="caution" text={AUTO_STOP_OFF_WARNING} />}
    </>
  );
}

/** Changes how long a phone may sit unused before Mobilerun stops it. Nothing changes until Save. */
function AutoStopSheet({ id }: { id: string }) {
  useStore();
  const app = useApp();
  const phones = app.phones;
  const phone = phones.phones.find((p) => p.id === id);
  const now = phone ? phoneAutoStop(phone) : { choice: { kind: "default" } as AutoStop, defaultMinutes: null };
  const [choice, setChoice] = useState<AutoStop>(now.choice);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const close = () => (phones.autoStopFor = undefined);
  const changed = JSON.stringify(choice) !== JSON.stringify(now.choice);
  const save = () => {
    if (!changed || busy || autoStopProblem(choice) !== null) return;
    setBusy(true);
    setError(undefined);
    void (async () => {
      try {
        await phones.setIdleTimeout(id, autoStopMinutes(choice));
        close();
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
    })();
  };
  return (
    <Sheet open={true} onCancel={() => !busy && close()}>
      <SheetLayout
        title="Auto-stop"
        message={`How long “${phones.name(id)}” may sit unused before Mobilerun stops it. A stopped phone keeps its apps and data and uses no minutes. Using it (its live screen here, a flow, a warm-up) counts as use.`}
        width={540}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={save} disabled={busy || !changed || autoStopProblem(choice) !== null}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </>
        }
      >
        <AutoStopFields value={choice} onChange={setChoice} defaultMinutes={now.defaultMinutes} />
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
  );
}

/** The Phones page, or one phone's. */
export function PhonesArea() {
  useStore();
  const app = useApp();
  const phones = app.phones;
  // The list is read again while it shows: soon while a phone is on its way somewhere, now and then otherwise.
  const changing = phones.phones.some((p) => phoneIsChanging(p.state));
  useEffect(() => {
    const t = setInterval(() => void phones.load(), changing ? 4000 : 20000);
    return () => clearInterval(t);
  }, [phones, changing]);

  const phone = phones.selected;
  const deleting = phones.deleting ?? [];
  return (
    <>
      {phone ? <PhonePage key={phone.id} phone={phone} /> : <PhonesPage />}
      {phones.networkFor !== undefined && <PhoneNetworkSheet key={`network-${phones.networkFor}`} id={phones.networkFor} />}
      {phones.sameIpFor !== undefined && <SameIpSheet key={`sameip-${phones.sameIpFor}`} id={phones.sameIpFor} />}
      {phones.autoStopFor !== undefined && <AutoStopSheet key={`autostop-${phones.autoStopFor}`} id={phones.autoStopFor} />}
      {phones.recordSave && phones.recording !== undefined && <SaveRecordingSheet />}
      <Alert
        open={deleting.length > 0}
        title={deleting.length === 1 ? `Delete “${phones.name(deleting[0])}”?` : `Delete ${deleting.length} phones?`}
        message={`Mobilerun erases ${deleting.length === 1 ? "the phone with its" : "the phones with their"} apps, accounts and data. This can't be undone.`}
        buttons={[
          { label: deleting.length === 1 ? "Delete Phone" : "Delete Phones", role: "destructive", action: () => phones.remove(deleting) },
          { label: deleting.length === 1 ? "Keep Phone" : "Keep Phones", role: "cancel" },
        ]}
        onClose={() => (phones.deleting = undefined)}
      />
    </>
  );
}

function PhonesPage() {
  useStore();
  const app = useApp();
  const phones = app.phones;
  const [keyFilter, setKeyFilter] = useState<string>("all");
  useEffect(() => {
    if (!app.settingsSaved) void app.loadSettings();
  }, [app]);
  const keyOptions = mobilerunKeyOptions(app.settingsSaved ?? app.settingsDraft);
  const allPhones = phones.phones;
  const list = keyFilter === "all" ? allPhones : allPhones.filter((p) => p.key_label === keyFilter);
  const noKey = phones.error?.includes("Mobilerun API key") === true;
  const ticked = list.filter((p) => phones.selection.has(p.id)).map((p) => p.id);
  const all = list.length > 0 && ticked.length === list.length;

  return (
    <div className="pl-page">
      <TopBar
        leading={
          <>
            <span className="pl-title">Phones</span>
            {phones.loaded && phones.error === undefined && (
              <span className="pl-count" aria-label={plural(list.length, "phone")}>
                {list.length}
              </span>
            )}
            {keyOptions.length > 0 && !noKey && (
              <Dropdown<string>
                title="Filter by Mobilerun key"
                value={keyFilter}
                onChange={setKeyFilter}
                current={keyFilter === "all" ? "All keys" : keyFilter}
                options={[
                  { value: "all", label: "All keys" },
                  ...keyOptions.map((o) => ({ value: o.label, label: o.label })),
                ]}
              />
            )}
          </>
        }
        trailing={
          <>
            {!noKey && (
              <Button icon="arrow.up.forward.circle" title={CREDITS_HINT} onClick={() => void openUrl(MOBILERUN_CLOUD)}>
                Minutes Left
              </Button>
            )}
            <Button kind="primary" icon="plus" onClick={() => (app.sheet = { kind: "newPhone" })} disabled={noKey || !phones.loaded}>
              New Phone
            </Button>
          </>
        }
      />
      {!phones.loaded ? (
        <div className="pl-fill pl-center">
          <ProgressView size={16} label="Loading" />
        </div>
      ) : noKey ? (
        <div className="pl-fill">
          <EmptyState
            symbol="iphone"
            title="Phones need your Mobilerun key"
            text="Masq makes and runs Android cloud phones on your own Mobilerun account. Make an API key at cloud.mobilerun.ai (API Keys), then paste it in Settings → Licenses."
          >
            <Button
              kind="primary"
              onClick={() => {
                openSettingsAt("licenses");
                app.show({ kind: "settings" });
              }}
            >
              Open Settings
            </Button>
          </EmptyState>
        </div>
      ) : phones.error !== undefined && list.length === 0 ? (
        <div className="pl-fill">
          <EmptyState symbol="exclamationmark.triangle" title="Couldn't read your phones" text={phones.error}>
            <Button onClick={() => void phones.load()}>Try Again</Button>
          </EmptyState>
        </div>
      ) : list.length === 0 ? (
        <div className="pl-fill">
          <EmptyState symbol="iphone" title="No phones yet" text="A phone is an Android cloud phone on your Mobilerun account. Make one, then use it here as you would a phone in your hand.">
            <Button kind="primary" icon="plus" onClick={() => (app.sheet = { kind: "newPhone" })}>
              New Phone
            </Button>
          </EmptyState>
        </div>
      ) : (
        <div className="pl-scroll">
          {phones.error !== undefined && (
            <div className="ph-notice">
              <InlineNotice tone="caution" text={`The list may be out of date. ${phones.error}`} />
            </div>
          )}
          <div className="pl-table" role="table" aria-label="Phones">
            <div className="pl-header ph-header" role="row">
              <button
                type="button"
                className="pl-tickcell ph-tickcell"
                style={{ height: 36 }}
                title={all ? "Deselect all" : "Select all"}
                aria-label={all ? "Deselect all" : "Select all"}
                onClick={() => phones.tickAll()}
              >
                <Tick on={all} mixed={ticked.length > 0 && !all} />
              </button>
              <div className="ph-col-name" role="columnheader">Name</div>
              <div className="ph-col-state" role="columnheader">Status</div>
              <div className="ph-col-left" role="columnheader">Time left</div>
              <div className="ph-col-made" role="columnheader">Made</div>
              <div className="ph-col-actions" />
            </div>
            {list.map((p, i) => (
              <PhoneRow key={p.id} phone={p} last={i === list.length - 1} />
            ))}
          </div>
          <div className="ph-cost">
            {COST_NOTE} Time left counts down while a phone sits unused; using it starts the count again. Mobilerun shows
            the minutes left on your plan in your account (Minutes Left, above): it doesn't share them with apps.
          </div>
        </div>
      )}
      {ticked.length > 0 && <PhonesBar ids={ticked} />}
    </div>
  );
}

/** The bar that floats over the list while rows are ticked: what to do with all of them. */
function PhonesBar({ ids }: { ids: string[] }) {
  useStore();
  const app = useApp();
  const phones = app.phones;
  const chosen = phones.phones.filter((p) => ids.includes(p.id) && !phones.busy.has(p.id));
  const stopped = chosen.filter((p) => phoneCanStop(p) && p.state === "stopped").length;
  const running = chosen.filter((p) => phoneCanStop(p) && p.state === "ready").length;
  return (
    <div className="pl-bulkwrap">
      <div className="pl-bulkshown" role="group" aria-label="Selected phones">
        <div className="pl-bulkbar">
          <span className="pl-bulkcount">{ids.length} selected</span>
          <BarRule />
          <BarButton iconOnly={false} title="Start" icon="play.fill" help={`Start the stopped ones (${stopped})`} disabled={stopped === 0} onClick={() => phones.start(ids)} />
          <BarButton iconOnly={false} title="Stop" icon="stop.fill" help={`Stop the running ones (${running})`} disabled={running === 0} onClick={() => phones.stop(ids)} />
          <BarButton iconOnly={false} title="Delete" icon="trash" help="Delete" destructive onClick={() => (phones.deleting = ids)} />
          <BarRule />
          <button type="button" className="pl-barbtn" title="Clear the selection" aria-label="Clear the selection" onClick={() => (phones.selection = new Set())}>
            <Icon name="xmark" />
          </button>
        </div>
      </div>
    </div>
  );
}

function PhoneRow({ phone, last }: { phone: Phone; last: boolean }) {
  useStore();
  const app = useApp();
  const phones = app.phones;
  const open = () => (phones.open = phone.id);
  const ticked = phones.selection.has(phone.id);
  return (
    <div
      className={`pl-row ph-row${ticked ? " pl-row-ticked" : ""}${last ? " pl-row-last" : ""}`}
      role="row"
      tabIndex={0}
      onClick={(e) => {
        if (commandClick(e)) phones.tick(phone.id);
        else {
          open();
          swallowSecondClick();
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) open();
      }}
    >
      <button
        type="button"
        className="pl-tickcell ph-tickcell"
        style={{ height: 56 }}
        aria-label={ticked ? `Deselect ${phone.name || "the phone"}` : `Select ${phone.name || "the phone"}`}
        onClick={(e) => {
          e.stopPropagation();
          phones.tick(phone.id, e.shiftKey);
        }}
      >
        <Tick on={ticked} />
      </button>
      <div className="ph-col-name" role="cell">
        <PhoneGlyph />
        <div className="ph-lines">
          <span className="ph-name">{phone.name || "Unnamed phone"}</span>
          <span className="ph-sub">
            {phone.platform === "ios" ? "iPhone" : "Android cloud phone"}
            {phone.key_label ? ` · ${phone.key_label}` : ""}
          </span>
        </div>
      </div>
      <div className="ph-col-state" role="cell" title={phone.state_message || undefined}>
        <PhoneStatePill state={phone.state} />
      </div>
      <div className="ph-col-left" role="cell">
        <TimeLeft phone={phone} />
      </div>
      <div className="ph-col-made" role="cell">
        {timeAgo(phone.created_at) ?? ""}
      </div>
      <div className="ph-col-actions" role="cell" onClick={(e) => e.stopPropagation()}>
        <StartStop phone={phone} small />
        <Menu
          className="pl-rowmore"
          align="end"
          title="More"
          aria-label={`More for ${phone.name || "the phone"}`}
          items={[
            { label: "Open", icon: "iphone", action: open },
            { divider: true },
            { label: "Delete…", icon: "trash", destructive: true, action: () => (phones.deleting = [phone.id]) },
          ]}
        >
          <Icon name="ellipsis" size={13} weight="semibold" />
        </Menu>
      </div>
    </div>
  );
}

function PhoneGlyph() {
  return (
    <span className="ph-glyph" aria-hidden>
      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
        <path d="M11 18.5h2" />
      </svg>
    </span>
  );
}

function PhoneStatePill({ state }: { state: string }) {
  const label = phoneStateLabel(state);
  if (state === "ready") return <Pill text={label} color={Paint.good} fill={Paint.goodSoft} dot />;
  if (phoneIsChanging(state)) return <Pill text={label} color={Paint.warn} fill={Paint.warnSoft} dot />;
  if (state === "unknown") return <Pill text={label} color={Paint.bad} fill={Paint.badSoft} dot />;
  return <Pill text={label} />;
}

/** Start or Stop, by the phone's state; nothing while it is on its way somewhere. */
function StartStop({ phone, small = false }: { phone: Phone; small?: boolean }) {
  useStore();
  const app = useApp();
  const phones = app.phones;
  if (phones.busy.has(phone.id) || phoneIsChanging(phone.state)) {
    return (
      <span className="ph-busy">
        <ProgressView size={small ? 12 : 14} label="Working" />
      </span>
    );
  }
  if (!phoneCanStop(phone)) return null;
  if (phone.state === "ready") {
    return (
      <Button icon="stop.fill" onClick={() => phones.stop([phone.id])} title="Stop the phone: it keeps everything and uses no minutes">
        Stop
      </Button>
    );
  }
  if (phone.state === "stopped") {
    return (
      <Button kind="tinted" icon="play.fill" onClick={() => phones.start([phone.id])} title="Start the phone: it uses minutes while it runs">
        Start
      </Button>
    );
  }
  return null;
}

/** How many pages show each phone now, so leaving a phone's page can tell a real leave from a quick re-show. */
const pagesShowing = new Map<string, number>();

function PhonePage({ phone }: { phone: Phone }) {
  useStore();
  const app = useApp();
  const phones = app.phones;
  const details = phones.details[phone.id];
  const ready = phone.state === "ready";
  const rec = phones.recording?.id === phone.id ? phones.recording : undefined;
  const recordingHere = rec !== undefined && !rec.stopped;
  const [readTrouble, setReadTrouble] = useState<string | undefined>(undefined);
  // A recorder for each recording; its steps are kept in the model until they are saved into a flow.
  const recorder = useMemo(
    () => (recordingHere ? new PhoneRecorder({ emit: (e) => phones.recorded(e), ios: !phoneCanStop(phone), skipped: (w) => phones.noteSkipped(w) }) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [recordingHere, phones],
  );
  // Leaving the page ends a recording on it: nothing would be recorded with its live screen gone. Its steps wait in
  // the Save Recorded Steps sheet. The stop waits a moment and is skipped if the page shows again at once: React
  // takes a page down and puts it straight back up when it is checking for mistakes, and that isn't leaving.
  useEffect(() => {
    const id = phone.id;
    pagesShowing.set(id, (pagesShowing.get(id) ?? 0) + 1);
    return () => {
      pagesShowing.set(id, (pagesShowing.get(id) ?? 1) - 1);
      setTimeout(() => {
        if ((pagesShowing.get(id) ?? 0) > 0) return;
        if (phones.recording?.id === id && !phones.recording.stopped) phones.stopRecording();
      }, 0);
    };
  }, [phones, phone.id]);

  useEffect(() => {
    if (ready) void phones.loadDetails(phone.id);
  }, [phones, phone.id, ready]);
  // Mobilerun says which proxy a phone uses only while it runs, so this waits for it like the details above.
  useEffect(() => {
    if (ready) void phones.loadLink(phone.id);
  }, [phones, phone.id, ready]);

  const proxy = details ? (details.proxy_name ? `${details.proxy_name}${details.proxy_connected ? "" : " (not connected)"}` : "Mobilerun's own connection") : undefined;

  return (
    <div className="pl-page">
      <TopBar
        leading={
          <>
            <BackButton title="Phones" onClick={() => (phones.open = undefined)} />
            <span className="pe-title">{phone.name || "Unnamed phone"}</span>
            <PhoneStatePill state={phone.state} />
            {phone.state_message && phoneIsChanging(phone.state) && <span className="pe-progress">{phone.state_message}</span>}
          </>
        }
        trailing={
          <>
            {recordingHere ? (
              <>
                {rec.paused ? (
                  <Button kind="tinted" icon="record.circle" onClick={() => phones.pauseRecording(false)} title="Carry on recording">
                    Resume Recording
                  </Button>
                ) : (
                  <Button icon="pause.fill" onClick={() => phones.pauseRecording(true)} title="Stop turning what you do into steps for now">
                    Pause Recording
                  </Button>
                )}
                <Button destructive icon="stop.circle.fill" onClick={() => phones.stopRecording()}>
                  Stop Recording
                </Button>
              </>
            ) : rec?.stopped ? (
              <Button icon="square.and.arrow.down" onClick={() => (phones.recordSave = true)} title="Save the steps you recorded into a flow">
                Save Recorded Steps…
              </Button>
            ) : (
              ready && (
                <Button icon="record.circle" onClick={() => phones.startRecording(phone.id)} title="Record what you do on the phone as steps for a flow">
                  Record
                </Button>
              )
            )}
            <StartStop phone={phone} />
            <Menu
              className="pe-more"
              align="end"
              title="More"
              aria-label="More"
              items={[{ label: "Delete…", icon: "trash", destructive: true, action: () => (phones.deleting = [phone.id]) }]}
            >
              <Icon name="ellipsis" size={13} weight="semibold" />
            </Menu>
          </>
        }
      />
      <div className="ph-page">
        <LivePhone phone={phone} recorder={recorder} paused={rec?.paused === true} onReadTrouble={setReadTrouble} />
        <aside className="pe-summary ph-summary">
          {rec !== undefined && (
            <Block title={rec.stopped ? "Recorded" : rec.paused ? "Recording paused" : "Recording"}>
              <Fact label="Steps" value={String(rec.steps.length)} />
              {rec.stopped ? (
                <div className="ph-warm-actions">
                  <Button kind="primary" onClick={() => (phones.recordSave = true)}>
                    Save Steps…
                  </Button>
                  <Button destructive onClick={() => phones.discardRecording()}>
                    Discard
                  </Button>
                </div>
              ) : (
                <PhoneRecordNotes skipped={phones.skipped} readTrouble={readTrouble} />
              )}
            </Block>
          )}
          {/* Mobilerun reads no fingerprint from an iPhone: it is a real iPhone or Apple's own virtual one. */}
          {phone.platform !== "ios" && (
            <Block title="What apps see">
              <Fact label="Phone" value={details ? [details.brand, details.model].filter(Boolean).join(" ") : undefined} />
              <Fact label="Android" value={details?.android} />
              <Fact label="Screen" value={details?.screen} />
              <Fact label="Carrier" value={details?.carrier} />
              <Fact label="SIM country" value={details?.sim_country ? `${countryFlag(details.sim_country)} ${details.sim_country.toUpperCase()}` : details ? "" : undefined} />
            </Block>
          )}
          <Block title="Network">
            <Fact label="Proxy" value={proxy} />
            <SameIp phone={phone} link={phones.links[phone.id]} />
          </Block>
          {phone.platform !== "ios" && (
            <Block title="Gmail warm-up">
              <GmailWarmup phone={phone} warmup={phones.warmups[phone.id]} />
            </Block>
          )}
          <Block title="Phone">
            <Fact label="Made" value={timeAgo(phone.created_at) ?? ""} />
            <div className="pe-fact">
              <span className="pe-fact-label">Auto-stop</span>
              <span className="pe-fact-value ph-fact-value" title={autoStopText(phone)}>
                {autoStopText(phone)}
              </span>
              {phoneCanStop(phone) && (
                <Button small onClick={() => (phones.autoStopFor = phone.id)} title="Change how long the phone may sit unused before it stops">
                  Change…
                </Button>
              )}
            </div>
            {phone.state === "stopped" && phone.stop_reason === "IDLE_TIMEOUT" && <Fact label="Stopped" value="It sat unused" />}
            {phone.terminates_at && (
              <Fact
                label="Deleted by Mobilerun"
                value={(() => {
                  const left = phoneTimeLeft({ ...phone, idle_timeout_minutes: null });
                  const when = timeAgo(phone.terminates_at) ?? phone.terminates_at;
                  return left === null ? when : `${when} · ${left.minutes === 0 ? "due now" : `${minutesText(left.minutes)} left`}`;
                })()}
              />
            )}
            {phone.key_label && <Fact label="Mobilerun key" value={phone.key_label} />}
            <div className="pe-fact">
              <span className="pe-fact-label">Mobilerun id</span>
              <Spacer />
              <span className="ph-id mono" title={phone.id}>
                {phone.id.slice(0, 8)}
              </span>
              <CopyButton text={phone.id} what="the phone's Mobilerun id" />
            </div>
          </Block>
          <div className="ph-cost">{phoneCanStop(phone) ? COST_NOTE : IPHONE_NOTE}</div>
        </aside>
      </div>
    </div>
  );
}

const SAME_IP_NOTE =
  "The profile goes online through the same Mobilerun proxy as this phone, so sites see the phone's IP, and its time zone and language follow that IP. If Mobilerun moves the proxy to a new IP, the phone and the profile move together. Its traffic counts against your Mobilerun proxy data, and deleting the phone can end a proxy Mobilerun made for it.";

/** A new browser profile on the phone's IP: through the proxy the phone goes online through. */
function SameIp({ phone, link }: { phone: Phone; link: PhoneLink | undefined }) {
  const phones = useApp().phones;
  if (link === undefined) {
    const failed = phones.linkErrors[phone.id];
    if (phone.state !== "ready") {
      return <div className="ph-cost">To make a browser profile on this phone's IP, start the phone: Mobilerun says which proxy it uses only while it runs.</div>;
    }
    if (failed === undefined) return <div className="ph-cost">Reading which proxy this phone uses…</div>;
    return (
      <div className="ph-sameip">
        <div className="ph-cost">Masq couldn't read which proxy this phone uses, so it can't make a profile on its IP yet: {failed}</div>
        <Button onClick={() => void phones.loadLink(phone.id)}>Try Again</Button>
      </div>
    );
  }
  const busy = phones.linking.has(phone.id);
  const go = (choice: { proxyId?: string; poolId?: string }) => void phones.profileOnIp(phone.id, choice);
  if (link.name === "") {
    return (
      <div className="ph-sameip">
        <div className="ph-cost">
          This phone uses Mobilerun's own data-centre connection, which a profile can't share. New Profile on a Shared IP puts the phone on
          a home-internet IP and makes a browser profile on the same IP, in one go.
        </div>
        <Button icon="plus" disabled={busy || phones.networking.has(phone.id)} onClick={() => (phones.sameIpFor = phone.id)}>
          {busy ? "Making Profile…" : "New Profile on a Shared IP…"}
        </Button>
        <Button icon="network" disabled={busy || phones.networking.has(phone.id)} onClick={() => (phones.networkFor = phone.id)}>
          {phones.networking.has(phone.id) ? "Putting on Proxy…" : "Put This Phone on a Proxy…"}
        </Button>
      </div>
    );
  }
  const known = link.proxy ? { proxyId: link.proxy.id } : link.pool_id ? { poolId: link.pool_id } : undefined;
  if (known) {
    return (
      <div className="ph-sameip">
        <Button icon="plus" disabled={busy} onClick={() => go(known)}>
          {busy ? "Making Profile…" : "New Profile on This IP"}
        </Button>
        <div className="ph-cost">{SAME_IP_NOTE}</div>
      </div>
    );
  }
  if (link.choices.length === 0) {
    return <div className="ph-cost">Masq couldn't find the Mobilerun proxy this phone uses (Mobilerun calls it “{link.name}”).</div>;
  }
  return (
    <div className="ph-sameip">
      <Menu kind="secondary" icon="plus" disabled={busy} items={link.choices.map((c) => ({ label: c.name || c.id, action: () => go({ proxyId: c.id }) }))}>
        {busy ? "Making Profile…" : "New Profile on This IP…"}
      </Menu>
      <div className="ph-cost">
        Masq can't tell which of your Mobilerun proxies this phone uses (Mobilerun calls it “{link.name}”): choose it. {SAME_IP_NOTE}
      </div>
    </div>
  );
}

const WARMUP_ABOUT =
  "Opens the Gmail app on this phone once a day for a few minutes, at a time in the phone's own morning to evening: it looks down the inbox, reads a mail or two (unread ones first) and leaves. It never sends, replies, deletes, archives or types, and never signs in. After 14 days it can keep going every few days.";
const WARMUP_COST =
  "Each session starts the phone and stops it afterwards, so it uses a few minutes of your Mobilerun plan (and proxy data) each time. Sign in to the Gmail app on the phone yourself first. Masq has to be open for sessions to run.";

const HELD_LABEL: Record<string, string> = {
  out: "Held: Gmail is signed out",
  check: "Held: Google wants a check",
  disabled: "Held: the account is disabled",
  no_app: "Held: no Gmail app",
};

function warmupStatus(w: PhoneWarmup): string {
  if (w.running) return "In a session now";
  if (w.held) return HELD_LABEL[w.held] ?? "Held";
  switch (w.state) {
    case "active": {
      const day = phoneWarmupDay(w);
      return day > w.days ? "Upkeep" : `Day ${day} of ${w.days}`;
    }
    case "paused":
      return "Paused";
    case "stopped":
      return "Stopped";
    case "done":
      return `Done: ${w.days} days`;
  }
}

function visitText(w: PhoneWarmup): string | undefined {
  const v = w.visits.at(-1);
  if (!v) return undefined;
  const when = timeAgo(v.at) ?? "";
  if (v.state === "ok") return `${plural(v.mails, "mail")} read, ${Math.max(1, Math.round(v.seconds / 60))} min · ${when}`;
  return `${v.state === "error" ? "Couldn't run" : (HELD_LABEL[v.state] ?? v.state).replace("Held: ", "")} · ${when}`;
}

/** The phone's Gmail warm-up: start one, or follow the one it has. */
function GmailWarmup({ phone, warmup }: { phone: Phone; warmup: PhoneWarmup | undefined }) {
  const phones = useApp().phones;
  const [upkeep, setUpkeep] = useState(true);
  const busy = phones.warmupBusy.has(phone.id);
  const open = warmup !== undefined && (warmup.state === "active" || warmup.state === "paused");
  if (!open) {
    return (
      <div className="ph-sameip">
        {warmup && <Fact label="Last warm-up" value={`${warmupStatus(warmup)} · ${plural(warmup.sessions, "session")}, ${plural(warmup.mails, "mail")} read`} />}
        <div className="ph-cost">{WARMUP_ABOUT}</div>
        <Check checked={upkeep} onChange={setUpkeep}>
          Keep it up every few days after 14 days
        </Check>
        <Button icon="play" disabled={busy} onClick={() => void phones.startWarmup(phone.id, upkeep)}>
          {busy ? "Starting…" : "Start Gmail Warm-up"}
        </Button>
        <div className="ph-cost">{WARMUP_COST}</div>
      </div>
    );
  }
  const w = warmup;
  const op = (name: string) => () => void phones.warmupOp(phone.id, name);
  return (
    <>
      <Fact label="Status" value={warmupStatus(w)} />
      {w.state === "active" && !w.running && <Fact label="Next session" value={w.next_at ? (w.forced ? "In a moment" : (whenText(w.next_at) ?? "")) : ""} />}
      <Fact label="So far" value={`${plural(w.sessions, "session")}, ${plural(w.mails, "mail")} read`} />
      {visitText(w) && <Fact label="Last session" value={visitText(w)} />}
      {w.note && <div className="ph-cost">{w.note}</div>}
      <div className="ph-warm-actions">
        {w.held ? (
          <Button icon="arrow.clockwise" disabled={busy || w.running} onClick={op("resume")}>
            Try Again
          </Button>
        ) : w.state === "paused" ? (
          <Button icon="play" disabled={busy} onClick={op("resume")}>
            Resume
          </Button>
        ) : (
          <>
            <Button icon="play" disabled={busy || w.running} onClick={op("run_now")}>
              Run Now
            </Button>
            <Button icon="pause" disabled={busy} onClick={op("pause")}>
              Pause
            </Button>
          </>
        )}
        <Spacer />
        <Menu
          kind="secondary"
          align="end"
          title="More"
          aria-label="More"
          disabled={busy}
          items={[
            { label: w.upkeep ? "Turn Off Upkeep After 14 Days" : "Keep It Up After 14 Days", action: op(w.upkeep ? "upkeep_off" : "upkeep_on") },
            { label: "Stop Warm-up", icon: "stop", destructive: true, action: op("stop") },
          ]}
        >
          <Icon name="ellipsis" size={13} weight="semibold" />
        </Menu>
      </div>
      {w.held === "check" || w.held === "out" ? (
        <div className="ph-cost">Do what the phone asks yourself (in its live screen on the left), then press Try Again.</div>
      ) : null}
    </>
  );
}

/** For a running phone on Mobilerun's own connection: a new Mobilerun proxy in a country, the phone put on it, and a
 *  browser profile on the same proxy, so both share one IP. */
function SameIpSheet({ id }: { id: string }) {
  useStore();
  const app = useApp();
  const phones = app.phones;
  const [country, setCountry] = useState(() => localStorage.getItem(SAME_IP_COUNTRY) ?? "");
  const [accountIndex, setAccountIndex] = useState<number | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);
  const busy = phones.linking.has(id);
  const close = () => (phones.sameIpFor = undefined);
  const keyOptions = mobilerunKeyOptions(app.settingsSaved ?? app.settingsDraft);

  useEffect(() => {
    void phones.loadCountries();
    if (!app.settingsSaved) void app.loadSettings();
  }, [app, phones]);

  const countries = phones.countries ?? [];
  const countryName = (code: string) => countries.find((c) => c.code === code)?.name ?? code.toUpperCase();
  const go = () => {
    if (country === "" || busy) return;
    setError(undefined);
    localStorage.setItem(SAME_IP_COUNTRY, country);
    void (async () => {
      try {
        await phones.profileOnNewIp(id, country, accountIndex);
        close();
      } catch (e) {
        setError(errorText(e));
      }
    })();
  };

  return (
    <Sheet open={true} onCancel={() => !busy && close()}>
      <SheetLayout
        title="New profile on a shared IP"
        message={`“${phones.name(id)}” goes online through Mobilerun's own data-centre connection, which a profile can't share. Masq makes a Mobilerun home-internet proxy in the country you choose, puts the phone on it, and makes a browser profile on the same proxy: the phone and the profile then have one IP, and their time zone and language follow it.`}
        width={540}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={go} disabled={country === "" || busy}>
              {busy ? "Making Profile…" : "Make Profile"}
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
              disabled={busy}
              current={
                accountIndex === null
                  ? "Same key as this phone"
                  : (keyOptions.find((o) => o.index === accountIndex)?.label ?? `Key ${accountIndex + 1}`)
              }
              width={300}
              options={[
                { value: null, label: "Same key as this phone" },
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
            disabled={busy}
            current={country === "" ? "Choose…" : `${countryFlag(country)} ${countryName(country)}`}
            width={300}
            options={[{ value: "", label: "Choose…" }, ...countries.map((c) => ({ value: c.code, label: `${countryFlag(c.code)} ${c.name}` }))]}
          />
        </Row>
        {phones.countries !== undefined && countries.length === 0 && (
          <InlineNotice tone="caution" text="Masq couldn't read Mobilerun's list of countries just now. Close this and open it again to try once more." />
        )}
        <div className="sheets-callout">
          Each time makes a new Mobilerun proxy just for this phone, billed by the data the phone and the profile use. If Mobilerun moves it to
          a new IP, the phone and the profile move together. Setting it up can take a minute.
        </div>
        <div className="sheets-callout">
          The accounts on this phone see its IP change once. Choose the account's own country, and let the phone use the new IP for a few days
          before you sign in to the account in the profile.
        </div>
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
  );
}

/** The country last chosen in New Profile on a Shared IP, to choose it again. */
const SAME_IP_COUNTRY = "masq.sameIpCountry";

/** Puts a running phone that uses Mobilerun's own connection on a proxy: a Mobilerun IP in a country, or a pool proxy. */
function PhoneNetworkSheet({ id }: { id: string }) {
  useStore();
  const app = useApp();
  const phones = app.phones;
  const [country, setCountry] = useState("");
  const [proxyId, setProxyId] = useState<string | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);
  const busy = phones.networking.has(id);
  const close = () => (phones.networkFor = undefined);

  useEffect(() => {
    void phones.loadCountries();
    void app.attempt(() => app.loadProxyPool());
    if (!app.settingsSaved) void app.loadSettings();
  }, [app, phones]);

  const usable = phoneProxies(app.proxyPool).filter((p) => !p.phone_id || p.phone_id === id);
  const countries = phones.countries ?? [];
  const countryName = (code: string) => countries.find((c) => c.code === code)?.name ?? code.toUpperCase();
  const proxyName = (pid: string | null) => {
    const p = usable.find((x) => x.id === pid);
    return p ? (p.name || (proxyLabel(p.address)?.host ?? "Proxy")) : "None";
  };
  const chosen = proxyId !== null || country !== "";
  const go = () => {
    if (!chosen || busy) return;
    setError(undefined);
    void (async () => {
      try {
        await phones.setNetwork(id, proxyId !== null ? { proxyId } : { country });
        close();
      } catch (e) {
        setError(errorText(e));
      }
    })();
  };

  return (
    <Sheet open={true} onCancel={() => !busy && close()}>
      <SheetLayout
        title="Put this phone on a proxy"
        message={`“${phones.name(id)}” goes online through Mobilerun's own data-centre connection now. On a proxy it has a home-internet IP, its time zone and language follow that IP, and a browser profile can share it (New Profile on This IP).`}
        width={540}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={go} disabled={!chosen || busy}>
              {busy ? "Putting on Proxy…" : "Put on Proxy"}
            </Button>
          </>
        }
      >
        <Row label="Proxy">
          <Dropdown<string | null>
            title="Proxy"
            value={proxyId}
            onChange={(pid) => {
              setProxyId(pid);
              if (pid !== null) setCountry("");
            }}
            current={proxyId === null ? "None" : proxyName(proxyId)}
            width={300}
            options={[{ value: null, label: "None" }, ...usable.map((p) => ({ value: p.id as string | null, label: p.name || (proxyLabel(p.address)?.host ?? p.address) }))]}
          />
        </Row>
        <Row label="Or a country">
          <Dropdown<string>
            title="Country"
            value={country}
            onChange={setCountry}
            disabled={proxyId !== null}
            current={proxyId !== null ? "Where the proxy comes out" : country === "" ? "Choose…" : `${countryFlag(country)} ${countryName(country)}`}
            width={300}
            options={[{ value: "", label: "Choose…" }, ...countries.map((c) => ({ value: c.code, label: `${countryFlag(c.code)} ${c.name}` }))]}
          />
        </Row>
        <div className="sheets-callout">
          Best: a proxy of its own for each phone, from your pool (Proxies → Add from Mobilerun makes one). With a country, Mobilerun picks a
          home-internet IP there and bills it by the data the phone uses; it may give phones in the same country the same proxy, so check each
          phone's Proxy line shows a different name afterwards.
        </div>
        <div className="sheets-callout">
          The accounts on this phone see its IP change once. Do it once, choose the account's own country, and let the phone use the new IP
          for a few days before you move an account to a computer. Don't change it again.
        </div>
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
  );
}

/** Saves the steps recorded on the phone page: as a new flow, or after the last step of one there is. Nothing is
 *  saved until Save. */
function SaveRecordingSheet() {
  useStore();
  const app = useApp();
  const phones = app.phones;
  const rec = phones.recording;
  const flows = app.flows.plainFlows;
  const [into, setInto] = useState<"new" | "flow">("new");
  const [name, setName] = useState(() => `${phones.name(rec?.id ?? "").replace(/^the phone$/, "Phone")} flow`);
  const [flowId, setFlowId] = useState<string | undefined>(flows[0]?.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!app.flows.loaded) void app.flows.load();
  }, [app]);
  if (!rec) return null;
  const close = () => (phones.recordSave = false);
  const can = into === "new" ? name.trim() !== "" : flowId !== undefined;
  const save = () => {
    if (!can || busy) return;
    setBusy(true);
    setError(undefined);
    void (async () => {
      try {
        await phones.saveRecording(into === "new" ? { name } : { flowId: flowId! });
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
    })();
  };
  const chosen = flows.find((f) => f.id === flowId);
  return (
    <Sheet open={true} onCancel={() => !busy && close()}>
      <SheetLayout
        title="Save recorded steps"
        message={`${plural(rec.steps.length, "step")} recorded on “${phones.name(rec.id)}”. Save them into a flow to run on phones, alone or on a schedule.`}
        width={520}
        actions={
          <>
            <Button destructive onClick={() => phones.discardRecording()} disabled={busy}>
              Discard Steps
            </Button>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={close} disabled={busy}>
              Not Now
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={save} disabled={!can || busy}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </>
        }
      >
        {flows.length > 0 && (
          <Row label="Save into">
            <Segmented
              aria-label="Save into"
              value={into}
              onChange={(v) => setInto(v as "new" | "flow")}
              options={[
                { value: "new", label: "A New Flow" },
                { value: "flow", label: "A Flow There Is" },
              ]}
              width={280}
            />
          </Row>
        )}
        {into === "new" ? (
          <Row label="Name">
            <Input value={name} onChange={setName} onCommit={save} prompt="Flow name" aria-label="Flow name" width={280} />
          </Row>
        ) : (
          <Row label="Flow">
            <Dropdown<string | undefined>
              title="Flow"
              value={flowId}
              onChange={setFlowId}
              current={chosen?.name ?? "Choose…"}
              width={280}
              options={flows.map((f) => ({ value: f.id as string | undefined, label: f.name }))}
            />
          </Row>
        )}
        <div className="sheets-callout">
          {into === "new"
            ? "The steps become a new flow. Open it under Automations → Flows to check them, then run it on a phone."
            : "The steps go after the flow's last step."}{" "}
          {rec.vars.length > 0 ? "What you typed into password fields is kept as a secret variable, not in the steps." : ""}
        </div>
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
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

/** A line of the summary. `undefined`: not read yet; "": Mobilerun didn't say. */
function Fact({ label, value }: { label: string; value: string | undefined }) {
  return (
    <div className="pe-fact">
      <span className="pe-fact-label">{label}</span>
      <span className="pe-fact-value ph-fact-value" style={{ color: value ? Paint.text : Paint.text3 }} title={value || undefined}>
        {value === undefined ? "Not known yet" : value || "Not given"}
      </span>
    </div>
  );
}

const NO_COUNTRY = "None: Mobilerun's own connection";

/** Makes a phone: its name, and where it goes online: a Mobilerun IP in a country, or a proxy from the pool. */
export function NewPhoneSheet() {
  useStore();
  const app = useApp();
  const phones = app.phones;
  const dismiss = useDismiss();
  const [name, setName] = useState("");
  const [platform, setPlatform] = useState<"android" | "ios">("android");
  const [country, setCountry] = useState("");
  const [proxyId, setProxyId] = useState<string | null>(null);
  const [accountIndex, setAccountIndex] = useState<number | null>(null);
  const [autoStop, setAutoStop] = useState<AutoStop>({ kind: "default" });
  const keyOptions = mobilerunKeyOptions(app.settingsSaved ?? app.settingsDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    void phones.loadCountries();
    void app.attempt(() => app.loadProxyPool());
    if (!app.settingsSaved) void app.loadSettings();
  }, [app, phones]);

  const usable = phoneProxies(app.proxyPool);
  // Mobilerun can't stop an iPhone, so it has no auto-stop to set.
  const stops = platform !== "ios";
  const others = app.proxyPool.length - usable.length;
  const countries = phones.countries ?? [];
  const countryName = (code: string) => countries.find((c) => c.code === code)?.name ?? code.toUpperCase();
  const proxyName = (id: string | null) => {
    const p = usable.find((x) => x.id === id);
    return p ? (proxyLabel(p.address)?.host ?? "Proxy") : "None";
  };

  // Held in a ref, not only in state: Return in the name field twice before the sheet redraws would otherwise make
  // two phones, each paid for.
  const making = useRef(false);
  const create = () => {
    if (making.current || (stops && autoStopProblem(autoStop) !== null)) return;
    making.current = true;
    setBusy(true);
    setError(undefined);
    void (async () => {
      try {
        await phones.create({ name: name.trim(), platform, country, proxy_id: proxyId, idle_timeout: stops ? autoStopMinutes(autoStop) : null, account_index: accountIndex });
        dismiss();
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
        making.current = false;
      }
    })();
  };

  return (
    <Sheet open={true} onCancel={() => !busy && dismiss()}>
      <SheetLayout
        title="New phone"
        message="A cloud phone, Android or iPhone, on your Mobilerun account. It's ready in a minute or two, and you use it here in Masq."
        width={520}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={create} disabled={busy || (stops && autoStopProblem(autoStop) !== null)}>
              {busy ? "Making Phone…" : "Make Phone"}
            </Button>
          </>
        }
      >
        <Row label="Name">
          <Input value={name} onChange={setName} onCommit={create} prompt="Shop A phone" aria-label="Name" width={280} />
        </Row>
        {keyOptions.length > 0 && (
          <Row label="Mobilerun key">
            <Dropdown<number | null>
              title="Mobilerun key"
              value={accountIndex}
              onChange={setAccountIndex}
              current={accountIndex === null ? "Auto (next available key)" : (keyOptions.find((o) => o.index === accountIndex)?.label ?? `Key ${accountIndex + 1}`)}
              width={280}
              options={[
                { value: null, label: "Auto (next available key)" },
                ...keyOptions.map((o) => ({ value: o.index, label: o.label })),
              ]}
            />
          </Row>
        )}
        <Row label="Kind">
          <Dropdown<"android" | "ios">
            title="Kind"
            value={platform}
            onChange={setPlatform}
            current={platform === "ios" ? "iPhone" : "Android"}
            width={280}
            options={[
              { value: "android", label: "Android" },
              { value: "ios", label: "iPhone" },
            ]}
          />
        </Row>
        <Row label="Country">
          <Dropdown<string>
            title="Country"
            value={country}
            onChange={setCountry}
            disabled={proxyId !== null}
            current={proxyId !== null ? "Where the proxy comes out" : country === "" ? NO_COUNTRY : `${countryFlag(country)} ${countryName(country)}`}
            width={280}
            options={[{ value: "", label: NO_COUNTRY }, ...countries.map((c) => ({ value: c.code, label: `${countryFlag(c.code)} ${c.name}` }))]}
          />
        </Row>
        <Row label="Proxy">
          <Dropdown<string | null>
            title="Proxy"
            value={proxyId}
            onChange={(id) => {
              setProxyId(id);
              if (id !== null) setCountry(""); // the proxy decides the country
            }}
            current={proxyId === null ? "None" : proxyName(proxyId)}
            width={280}
            options={[
              { value: null, label: "None" },
              ...usable.map((p) => ({ value: p.id as string | null, label: proxyLabel(p.address)?.host ?? p.address })),
            ]}
          />
        </Row>
        {stops && <AutoStopFields value={autoStop} onChange={setAutoStop} />}
        <div className="sheets-callout">
          {proxyId !== null
            ? "The phone goes online through this proxy. Its location, time zone, language and carrier follow where the proxy comes out."
            : country !== ""
              ? `Mobilerun gives the phone a home-internet IP in ${countryName(country)}, and sets its location, time zone, language and carrier to match. Mobilerun bills that IP by the data the phone uses.`
              : platform === "ios"
                ? "Without a country or a proxy, the iPhone uses Mobilerun's own connection."
                : "Without a country or a proxy, the phone uses Mobilerun's data-centre IP in Europe, with New York time and US English, which apps can notice."}{" "}
          Phones take SOCKS5 proxies with a user name and password from your pool
          {others > 0 ? ` (${plural(others, "other proxy", "other proxies")} in it can't be used)` : ""}.
        </div>
        <div className="sheets-callout">{platform === "ios" ? IPHONE_NOTE : COST_NOTE}</div>
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
  );
}
