// Phones: Android cloud phones on the person's own Mobilerun account. The list, a phone's page with its live screen
// (Mobilerun's DeviceStream: video, touch and keys over WebRTC), the New Phone sheet and the question before a delete.
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { DeviceStream, type StreamError } from "@mobilerun/react";
import "@mobilerun/react/styles.css";
import { useStore } from "../store";
import { useApp } from "./context";
import { useDismiss } from "./Sheets";
import { openSettingsAt } from "./SettingsView";
import { errorText, plural, proxyLabel, timeAgo, whenText } from "../kit/format";
import { openUrl, swallowSecondClick } from "../native";
import {
  countryFlag, minutesText, phoneCanStop, phoneIsChanging, phoneProxies, phoneStateLabel, phoneTimeLeft, phoneWarmupDay, type Phone, type PhoneLink,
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
  useAppearance,
} from "../ui";
import { BarButton, BarRule, commandClick } from "./ProfileList";
import "./ProfileList.css";
import "./ProfileEditor.css";
import "./Sheets.css";
import "./Phones.css";

/** Where the live view connects when Mobilerun's answer didn't say. */
const streamUrlOf = (p: Phone) => p.stream_url || `wss://api.mobilerun.ai/v1/devices/${encodeURIComponent(p.id)}/stream`;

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
  const list = phones.phones;
  const noKey = phones.error?.includes("Add your Mobilerun API key") === true;
  const ticked = list.filter((p) => phones.selection.has(p.id)).map((p) => p.id);
  const all = ticked.length === list.length;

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
  const phones = useApp().phones;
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
          <span className="ph-sub">{phone.platform === "ios" ? "iPhone" : "Android cloud phone"}</span>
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

/** The app's dark or light look as it is now (the switch, or the system's when it follows it). */
function useDark(): boolean {
  const [appearance] = useAppearance();
  const systemDark = useSyncExternalStore(
    (l) => {
      const m = window.matchMedia("(prefers-color-scheme: dark)");
      m.addEventListener("change", l);
      return () => m.removeEventListener("change", l);
    },
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  return appearance === "dark" || (appearance === "system" && systemDark);
}

const STREAM_TROUBLE: Record<string, string> = {
  credentials_unavailable: "Masq couldn't get a pass from Mobilerun to show this phone.",
  connection_refused: "Mobilerun refused the connection to this phone's screen.",
  disconnected: "The connection to this phone's screen dropped.",
  device_unavailable: "The phone isn't available right now.",
  unknown: "The phone's screen couldn't be shown.",
};

function PhonePage({ phone }: { phone: Phone }) {
  useStore();
  const app = useApp();
  const phones = app.phones;
  const dark = useDark();
  const details = phones.details[phone.id];
  const ready = phone.state === "ready";
  // Why the last stream pass couldn't be had: Mobilerun's own reason beats the viewer's short code.
  const passError = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (ready) void phones.loadDetails(phone.id);
  }, [phones, phone.id, ready]);
  // Mobilerun says which proxy a phone uses only while it runs, so this waits for it like the details above.
  useEffect(() => {
    if (ready) void phones.loadLink(phone.id);
  }, [phones, phone.id, ready]);

  const tokenProvider = async () => {
    try {
      const token = await phones.streamToken(phone.id);
      passError.current = undefined;
      return token;
    } catch (e) {
      passError.current = errorText(e);
      throw e;
    }
  };
  const onError = (e: StreamError) => {
    if (e.final) app.notify(passError.current ?? STREAM_TROUBLE[e.reason] ?? STREAM_TROUBLE.unknown, true);
  };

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
        <div className={`ph-screen${dark ? " dark" : ""}`}>
          {phone.state === "stopped" || ready ? (
            <div className="ph-device">
            <DeviceStream
              key={phone.state}
              streamUrl={ready ? streamUrlOf(phone) : undefined}
              deviceState={phone.state}
              onResume={async () => phones.start([phone.id])}
              tokenProvider={tokenProvider}
              onError={onError}
              hasControl
              muted
              hidePublishControls
              placeholderLabel="Connecting"
            />
            </div>
          ) : (
            <div className="ph-waiting">
              <ProgressView size={18} label={phoneStateLabel(phone.state)} />
              <span>{phoneIsChanging(phone.state) ? `${phoneStateLabel(phone.state)}…` : phoneStateLabel(phone.state)}</span>
            </div>
          )}
        </div>
        <aside className="pe-summary ph-summary">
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
            <Fact label="Auto-stop" value={autoStopText(phone)} />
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
          This phone uses Mobilerun's own data-centre connection, so it has no IP a profile can share. Put it on a proxy first: it then
          has a home-internet IP, and a profile can share it.
        </div>
        <Button icon="network" disabled={phones.networking.has(phone.id)} onClick={() => (phones.networkFor = phone.id)}>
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
    <Sheet open={true} onCancel={close}>
      <SheetLayout
        title="Put This Phone on a Proxy"
        message={`“${phones.name(id)}” goes online through Mobilerun's own data-centre connection now. On a proxy it has a home-internet IP, its time zone and language follow that IP, and a browser profile can share it (New Profile on This IP).`}
        width={540}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={close}>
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    void phones.loadCountries();
    void app.attempt(() => app.loadProxyPool());
  }, [app, phones]);

  const usable = phoneProxies(app.proxyPool);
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
    if (making.current) return;
    making.current = true;
    setBusy(true);
    setError(undefined);
    void (async () => {
      try {
        await phones.create({ name: name.trim(), platform, country, proxy_id: proxyId });
        dismiss();
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
        making.current = false;
      }
    })();
  };

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title="New Phone"
        message="A cloud phone, Android or iPhone, on your Mobilerun account. It's ready in a minute or two, and you use it here in Masq."
        width={520}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={create} disabled={busy}>
              {busy ? "Making Phone…" : "Make Phone"}
            </Button>
          </>
        }
      >
        <Row label="Name">
          <Input value={name} onChange={setName} onCommit={create} prompt="Shop A phone" aria-label="Name" width={280} />
        </Row>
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
