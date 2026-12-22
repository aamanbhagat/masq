// Cloud browsers: Clearcote's hosted browsers on the person's own account. The page has three tabs: the browsers (a
// list, and a browser's page with its live screen, which the person can take control of), agent runs (a task in, an
// answer out) and cloud logins (cookies a browser starts signed in with). Plus the sheets that start and share them.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { useDismiss } from "./Sheets";
import { openSettingsAt } from "./SettingsView";
import { errorText, plural, proxyLabel, timeAgo } from "../kit/format";
import { countryFlag } from "../kit/models";
import { isMac, openUrl, readClipboard, swallowSecondClick } from "../native";
import { onLiveFrame, type CloudTab } from "../app/CloudModel";
import {
  BD_DEVICE_PRESETS, CLOUD_COUNTRIES, bytesText, countryName, euro, keyMessage, modifierBits, mouseButton, newCloudBrowser, phaseLabel, pick,
  pickRandomBdDevice, pickRandomBdLocation, pointOnPicture,
  providerLabel, runActive, runBrowserId, runCost, runHandoffLink, runHandoffReason, runOutput, runPhase, runPhaseLabel, runResultNote, runStarted, runSteps,
  runTask, schemaOf, sessionBytes, sessionCost, sessionCountry, sessionDevice, sessionEndReason, sessionEnded, sessionKeepsRunning, sessionLive, sessionName,
  sessionPhase, sessionPlace, sessionProvider, sessionRecording, sessionStarted, sessionTraffic, type AnswerField, type CloudLogin, type CloudObject, type CloudPhase,
  type CloudProvider, type CloudRun, type CloudSecret, type CloudSession, type LiveMessage, type NewCloudBrowser, type RunPhase,
} from "../kit/cloud";
import {
  Alert, BackButton, Button, Check, CopyButton, Dropdown, EmptyState, Icon, InlineNotice, Input, Menu, Paint, Pill, ProgressView, Row, Segmented,
  Sheet, SheetLayout, Spacer, StackedField, Switch, TextArea, Tick, TopBar, askOpenPaths,
} from "../ui";
import { BarButton, BarRule, commandClick } from "./ProfileList";
import "./ProfileList.css";
import "./ProfileEditor.css";
import "./Sheets.css";
import "./Cloud.css";

/** Clearcote's own pages: money goes in there (its API can't take payments), and keys are made there. */
const ADD_FUNDS = "https://www.clearcotelabs.com/dashboard/browsers";
const API_KEYS = "https://www.clearcotelabs.com/dashboard/api-keys";

const COST_NOTE =
  "Clearcote bills €1 per GB of data a cloud browser uses, with its home-internet IP included; time is free. A browser needs €0.50 on the account to start, and every one stops when the balance reaches €0. A browser Masq starts ends when Masq closes, unless it was started with Keep running.";

const BRIGHTDATA_COST_NOTE =
  "Bright Data Browser API bills per GB (~$8/GB pay-as-you-go). Sessions support manual control inside Masq, DevTools inspect links, and Masq flows. Max 60 minutes per session, single-domain context, and password entry requires Bright Data KYC. Sessions end when Masq closes.";

/** The Cloud Browsers page, or one browser's, or one run's. */
export function CloudArea() {
  useStore();
  const app = useApp();
  const cloud = app.cloud;
  // The list is read again while it shows: soon while something starts or an agent works, now and then otherwise.
  const busy = cloud.sessions.some((s) => sessionPhase(s) === "starting") || cloud.runsActive;
  useEffect(() => {
    const t = setInterval(() => {
      void cloud.load();
      if (cloud.tab === "runs" || cloud.openRun !== undefined) void cloud.loadRuns();
    }, busy ? 4000 : 15000);
    return () => clearInterval(t);
  }, [cloud, busy]);

  const stopping = cloud.stopping ?? [];
  const session = cloud.selected;
  const run = cloud.selectedRun;
  return (
    <>
      {session ? <BrowserPage key={session.id} session={session} /> : run ? <RunPage key={run.id} run={run} /> : <CloudHome />}
      <Alert
        open={stopping.length > 0}
        title={stopping.length === 1 ? `Stop “${cloud.name(stopping[0])}”?` : `Stop ${stopping.length} cloud browsers?`}
        message="It ends for good: its tabs close and its IP is let go. A cloud login it saves to keeps the cookies."
        buttons={[
          { label: stopping.length === 1 ? "Stop Browser" : "Stop Browsers", role: "destructive", action: () => void cloud.stop(stopping) },
          { label: "Keep Running", role: "cancel" },
        ]}
        onClose={() => (cloud.stopping = undefined)}
      />
      <Alert
        open={cloud.deletingLogin !== undefined}
        title={`Delete the cloud login “${cloud.deletingLogin ?? ""}”?`}
        message="Clearcote erases its cookies and site storage. Browsers can't start signed in with it any more."
        buttons={[
          { label: "Delete Login", role: "destructive", action: () => cloud.deletingLogin !== undefined && void cloud.deleteLogin(cloud.deletingLogin) },
          { label: "Keep Login", role: "cancel" },
        ]}
        onClose={() => (cloud.deletingLogin = undefined)}
      />
    </>
  );
}

function CloudHome() {
  useStore();
  const app = useApp();
  const cloud = app.cloud;
  useEffect(() => {
    if (cloud.tab === "runs") void cloud.loadRuns();
    if (cloud.tab === "logins") void cloud.loadLogins();
  }, [cloud, cloud.tab]);
  const noKey = cloud.noKey;
  const newOne = () => {
    if (cloud.tab === "runs") app.sheet = { kind: "newCloudRun" };
    else if (cloud.tab === "logins") app.sheet = { kind: "cloudLogin" };
    else app.sheet = { kind: "newCloudBrowser" };
  };
  return (
    <div className="pl-page">
      <TopBar
        leading={
          <>
            <span className="pl-title">Cloud Browsers</span>
            {cloud.balance !== undefined && !noKey && (
              <span className={`cl-balance${cloud.balance < 0.5 ? " cl-balance-low" : ""}`} title="What's left on your Clearcote account">
                {euro(cloud.balance)} left
              </span>
            )}
          </>
        }
        trailing={
          <>
            {!noKey && cloud.hasClearcote && (
              <Button icon="arrow.up.forward.circle" title="Clearcote takes payments on its own site" onClick={() => void openUrl(ADD_FUNDS)}>
                Add Funds
              </Button>
            )}
            <Button kind="primary" icon="plus" onClick={newOne} disabled={noKey || !cloud.loaded}>
              {cloud.tab === "runs" ? "New Agent Run" : cloud.tab === "logins" ? "New Cloud Login" : "New Cloud Browser"}
            </Button>
          </>
        }
      />
      {noKey ? (
        <div className="pl-fill">
          <EmptyState
            symbol="cloud"
            title="Cloud browsers need a provider key"
            text="Add a Clearcote API key (cc_live_…) or Bright Data Browser API credentials (username and password) in Settings → Licenses to start cloud browser sessions, control them manually, and run flows."
          >
            <Button onClick={() => void openUrl(API_KEYS)}>Clearcote Key</Button>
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
      ) : (
        <>
          {cloud.providerErrors.clearcote && (
            <InlineNotice tone="caution" text={`Clearcote: ${cloud.providerErrors.clearcote}`} />
          )}
          <div className="cl-tabs">
            <Segmented<CloudTab>
              aria-label="Show"
              value={cloud.tab}
              onChange={(t) => (cloud.tab = t)}
              options={[
                { value: "browsers", label: "Browsers" },
                { value: "runs", label: "Agent Runs" },
                { value: "logins", label: "Cloud Logins" },
              ]}
            />
            {cloud.tab === "browsers" && (
              <>
                <Spacer />
                <Check checked={cloud.onlyLive} onChange={(v) => (cloud.onlyLive = v)}>
                  Only running
                </Check>
              </>
            )}
          </div>
          {cloud.tab === "browsers" && <BrowserList />}
          {cloud.tab === "runs" && <RunList />}
          {cloud.tab === "logins" && <LoginList />}
        </>
      )}
    </div>
  );
}

// MARK: The browsers

function BrowserList() {
  useStore();
  const app = useApp();
  const cloud = app.cloud;
  const list = cloud.visible;
  const ticked = list.filter((s) => cloud.selection.has(s.id)).map((s) => s.id);
  const all = list.length > 0 && ticked.length === list.length;
  if (!cloud.loaded) {
    return (
      <div className="pl-fill pl-center">
        <ProgressView size={16} label="Loading" />
      </div>
    );
  }
  if (cloud.error !== undefined && cloud.sessions.length === 0) {
    return (
      <div className="pl-fill">
        <EmptyState symbol="exclamationmark.triangle" title="Couldn't read your cloud browsers" text={cloud.error}>
          <Button onClick={() => void cloud.load()}>Try Again</Button>
        </EmptyState>
      </div>
    );
  }
  if (list.length === 0) {
    return (
      <div className="pl-fill">
        <EmptyState
          symbol="cloud"
          title={cloud.onlyLive && cloud.sessions.length > 0 ? "None running" : "No cloud browsers yet"}
          text="A cloud browser runs on Clearcote's servers with a home-internet IP in the country you choose. Watch it here, or take control and use it as you would a browser on this computer."
        >
          <Button kind="primary" icon="plus" onClick={() => (app.sheet = { kind: "newCloudBrowser" })}>
            New Cloud Browser
          </Button>
        </EmptyState>
        <div className="ph-cost cl-cost">{COST_NOTE}</div>
      </div>
    );
  }
  return (
    <>
      <div className="pl-scroll">
        {cloud.error !== undefined && (
          <div className="cl-notice">
            <InlineNotice tone="caution" text={`The list may be out of date. ${cloud.error}`} />
          </div>
        )}
        <div className="pl-table" role="table" aria-label="Cloud browsers">
          <div className="pl-header cl-header" role="row">
            <button type="button" className="pl-tickcell cl-tickcell" style={{ height: 36 }} aria-label={all ? "Deselect all" : "Select all"} title={all ? "Deselect all" : "Select all"} onClick={() => cloud.tickAll()}>
              <Tick on={all} mixed={ticked.length > 0 && !all} />
            </button>
            <div className="cl-col-name" role="columnheader">Name</div>
            <div className="cl-col-state" role="columnheader">Status</div>
            <div className="cl-col-num" role="columnheader">Data</div>
            <div className="cl-col-num" role="columnheader">Cost</div>
            <div className="cl-col-when" role="columnheader">Started</div>
            <div className="cl-col-actions" />
          </div>
          {list.map((s, i) => (
            <BrowserRow key={s.id} session={s} last={i === list.length - 1} />
          ))}
        </div>
        <div className="ph-cost cl-cost">{COST_NOTE}</div>
      </div>
      {ticked.length > 0 && <BrowsersBar ids={ticked} />}
    </>
  );
}

function BrowsersBar({ ids }: { ids: string[] }) {
  useStore();
  const cloud = useApp().cloud;
  const running = cloud.sessions.filter((s) => ids.includes(s.id) && sessionLive(s) && !cloud.busy.has(s.id)).map((s) => s.id);
  const on = running.length;
  return (
    <div className="pl-bulkwrap">
      <div className="pl-bulkshown" role="group" aria-label="Selected cloud browsers">
        <div className="pl-bulkbar">
          <span className="pl-bulkcount">{ids.length} selected</span>
          <BarRule />
          <BarButton iconOnly={false} title="Stop" icon="stop.fill" help={`Stop the running ones (${on})`} disabled={on === 0} onClick={() => (cloud.stopping = running)} />
          <BarRule />
          <button type="button" className="pl-barbtn" title="Clear the selection" aria-label="Clear the selection" onClick={() => (cloud.selection = new Set())}>
            <Icon name="xmark" />
          </button>
        </div>
      </div>
    </div>
  );
}

function PhasePill({ phase }: { phase: CloudPhase }) {
  const label = phaseLabel(phase);
  if (phase === "running") return <Pill text={label} color={Paint.good} fill={Paint.goodSoft} dot />;
  if (phase === "starting" || phase === "waiting") return <Pill text={label} color={Paint.warn} fill={Paint.warnSoft} dot />;
  if (phase === "failed") return <Pill text={label} color={Paint.bad} fill={Paint.badSoft} dot />;
  return <Pill text={label} />;
}

function CloudGlyph() {
  return (
    <span className="ph-glyph cl-glyph" aria-hidden>
      <Icon name="cloud" size={13} />
    </span>
  );
}

function BrowserRow({ session, last }: { session: CloudSession; last: boolean }) {
  useStore();
  const cloud = useApp().cloud;
  const ticked = cloud.selection.has(session.id);
  const phase = sessionPhase(session);
  const name = sessionName(session);
  const open = () => (cloud.open = session.id);
  const place = sessionPlace(session);
  const country = sessionCountry(session);
  const provider = sessionProvider(session);
  const isBd = provider === "brightdata";
  return (
    <div
      className={`pl-row cl-row${ticked ? " pl-row-ticked" : ""}${last ? " pl-row-last" : ""}`}
      role="row"
      tabIndex={0}
      onClick={(e) => {
        if (commandClick(e)) cloud.tick(session.id);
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
        className="pl-tickcell cl-tickcell"
        style={{ height: 56 }}
        aria-label={ticked ? `Deselect ${name}` : `Select ${name}`}
        onClick={(e) => {
          e.stopPropagation();
          cloud.tick(session.id, e.shiftKey);
        }}
      >
        <Tick on={ticked} />
      </button>
      <div className="cl-col-name" role="cell">
        <CloudGlyph />
        <div className="ph-lines">
          <span className="ph-name">
            {name} <Pill text={providerLabel(provider)} />
          </span>
          <span className="ph-sub">
            {place ? `${country ? `${countryFlag(country)} ` : ""}${place}` : isBd ? "Bright Data IP" : "Clearcote IP"}
            {sessionDevice(session) ? ` · ${sessionDevice(session)}` : ""}
            {session.masq_held === "connected" ? " · Held by Masq" : ""}
          </span>
        </div>
      </div>
      <div className="cl-col-state" role="cell">
        <PhasePill phase={phase} />
      </div>
      <div className="cl-col-num" role="cell">
        {bytesText(sessionBytes(session)) || "—"}
      </div>
      <div className="cl-col-num" role="cell">
        {euro(sessionCost(session)) || "—"}
      </div>
      <div className="cl-col-when" role="cell">
        {timeAgo(sessionStarted(session)) ?? ""}
      </div>
      <div className="cl-col-actions" role="cell" onClick={(e) => e.stopPropagation()}>
        {cloud.busy.has(session.id) ? (
          <span className="ph-busy">
            <ProgressView size={12} label="Working" />
          </span>
        ) : (
          sessionLive(session) && (
            <Button icon="stop.fill" onClick={() => (cloud.stopping = [session.id])} title="Stop the browser: it ends for good">
              Stop
            </Button>
          )
        )}
        <Menu
          className="pl-rowmore"
          align="end"
          title="More"
          aria-label={`More for ${name}`}
          items={[
            { label: "Open", icon: "cloud", action: open },
            ...(sessionLive(session)
              ? [{ divider: true as const }, { label: "Stop…", icon: "stop.fill", destructive: true, disabled: cloud.busy.has(session.id), action: () => (cloud.stopping = [session.id]) }]
              : []),
          ]}
        >
          <Icon name="ellipsis" size={13} weight="semibold" />
        </Menu>
      </div>
    </div>
  );
}

// MARK: A browser's page

function BrowserPage({ session }: { session: CloudSession }) {
  useStore();
  const app = useApp();
  const cloud = app.cloud;
  const id = session.id;
  const phase = sessionPhase(session);
  const live = sessionLive(session);
  const held = session.masq_held === "connected";
  const provider = sessionProvider(session);
  const isBd = provider === "brightdata";
  const keeps = !isBd && sessionKeepsRunning(session);
  const video = isBd ? undefined : sessionRecording(session);
  const [openingDevtools, setOpeningDevtools] = useState(false);

  const openDevTools = () => {
    setOpeningDevtools(true);
    void (async () => {
      try {
        const url = await cloud.inspectUrl(id);
        if (url) await openUrl(url);
      } finally {
        setOpeningDevtools(false);
      }
    })();
  };

  useEffect(() => {
    void cloud.loadDetail(id);
    if (!isBd) void cloud.loadEvents(id);
    void cloud.loadTabs(id);
  }, [cloud, id, isBd]);
  // A browser left running (Keep running) that Masq isn't connected to: connect again, so it stays awake. Once for
  // each time its page is opened: if that fails it is told, and Connect Again in the menu tries again.
  const attached = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!isBd && live && keeps && session.masq_held === undefined && phase === "running" && attached.current !== id) {
      attached.current = id;
      void cloud.attach(id);
    }
  }, [cloud, id, isBd, live, keeps, session.masq_held, phase]);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => void cloud.loadDetail(id), 15000);
    return () => clearInterval(t);
  }, [cloud, id, live]);

  const menu = [
    { label: "Rename…", icon: "pencil", action: () => (app.sheet = { kind: "cloudRename", id }) },
    ...(isBd
      ? [{ label: "Open DevTools", icon: "safari", disabled: !held || openingDevtools, action: openDevTools }]
      : [{ label: "Share a Link…", icon: "link", disabled: !live, action: () => (app.sheet = { kind: "cloudShare", id }) }]),
    { label: "Copy Cookies to a Profile…", icon: "doc.on.doc", disabled: !held, action: () => (app.sheet = { kind: "cloudCookies", id }) },
    ...(!isBd
      ? [
          { divider: true as const },
          { label: "Save the Video…", icon: "square.and.arrow.down", disabled: video?.status !== "ready" || cloud.busy.has(`video:${id}`), action: () => void cloud.saveRecording(id) },
          { label: "Share the Video…", icon: "square.and.arrow.up", disabled: video?.status !== "ready", action: () => (app.sheet = { kind: "cloudShare", id, video: true }) },
        ]
      : []),
    ...(!isBd && live && keeps && !held ? [{ divider: true as const }, { label: "Connect Again", icon: "arrow.triangle.2.circlepath", action: () => void cloud.attach(id) }] : []),
    ...(live ? [{ divider: true as const }, { label: "Stop…", icon: "stop.fill", destructive: true, disabled: cloud.busy.has(id), action: () => (cloud.stopping = [id]) }] : []),
  ];

  return (
    <div className="pl-page">
      <TopBar
        leading={
          <>
            <BackButton
              title="Cloud Browsers"
              onClick={() => {
                cloud.closeLive();
                cloud.open = undefined;
              }}
            />
            <span className="pe-title">{sessionName(session)}</span>
            <Pill text={providerLabel(provider)} />
            <PhasePill phase={phase} />
          </>
        }
        trailing={
          <>
            {isBd && live && (
              <Button icon="safari" onClick={openDevTools} disabled={!held || openingDevtools} title="Open Bright Data's live Chrome DevTools debugger URL">
                {openingDevtools ? "Opening…" : "Open DevTools"}
              </Button>
            )}
            {live && (
              <Button icon="stop.fill" onClick={() => (cloud.stopping = [id])} disabled={cloud.busy.has(id)}>
                Stop
              </Button>
            )}
            {live && (
              <Button
                icon="sidebar.trailing"
                aria-pressed={!cloud.hideDetails}
                onClick={() => (cloud.hideDetails = !cloud.hideDetails)}
                title={cloud.hideDetails ? "Show the browser's details beside the screen" : "Hide the details for a bigger screen"}
              >
                {cloud.hideDetails ? "Show Details" : "Hide Details"}
              </Button>
            )}
            <Menu className="pe-more" align="end" title="More" aria-label="More" items={menu}>
              <Icon name="ellipsis" size={13} weight="semibold" />
            </Menu>
          </>
        }
      />
      <div className="cl-page">
        <div className="cl-screen-col">
          {live ? (
            <LiveScreen id={id} starting={phase === "starting"} controlFirst />
          ) : (
            <div className="cl-ended">
              <Icon name="cloud" size={22} />
              <span>{phase === "failed" ? "This browser didn't start." : "This browser has ended."}</span>
              {sessionEndReason(session) && <span className="cl-ended-why">{sessionEndReason(session)}</span>}
            </div>
          )}
        </div>
        <aside className="pe-summary cl-summary" hidden={live && cloud.hideDetails}>
          <Block title="Browser">
            <Fact label="Provider" value={providerLabel(provider)} />
            <Fact label="Status" value={phaseLabel(phase)} />
            <Fact label="Location" value={sessionPlace(session) ?? (isBd ? "Bright Data IP" : "Clearcote IP")} />
            {!isBd && <Fact label="Data used" value={bytesText(sessionBytes(session)) || "None yet"} />}
            {!isBd && <Fact label="Cost" value={euro(sessionCost(session)) || "€0.00"} />}
            {isBd && typeof session.maxMinutes === "number" && <Fact label="Max length" value={`${session.maxMinutes} min`} />}
            <Fact label="Started" value={timeAgo(sessionStarted(session)) ?? ""} />
            {!live && sessionEnded(session) && <Fact label="Ended" value={timeAgo(sessionEnded(session)) ?? ""} />}
            {!live && sessionEndReason(session) && <Fact label="Why" value={sessionEndReason(session)} />}
            {live && <Fact label="When Masq closes" value={keeps ? "Keeps running" : "Ends"} />}
            {live && <Fact label="Masq" value={held ? "Holds it (keeps it awake)" : session.masq_held === "connecting" ? "Connecting" : "Not connected"} />}
            <div className="pe-fact">
              <span className="pe-fact-label">{isBd ? "Session id" : "Clearcote id"}</span>
              <Spacer />
              <span className="ph-id mono" title={id}>
                {id.slice(0, 12)}
              </span>
              <CopyButton text={id} what={isBd ? "the Bright Data session id" : "the browser's Clearcote id"} />
            </div>
          </Block>
          {!isBd && <TrafficBlock session={session} />}
          {video && (
            <Block title="Video">
              <Fact label="Status" value={video.status === "ready" ? "Ready" : video.status === "recording" ? "Recording" : video.status === "processing" ? "Being made" : video.status} />
              {video.seconds !== undefined && <Fact label="Length" value={video.seconds < 60 ? `${Math.max(1, Math.round(video.seconds))} s` : `${Math.round(video.seconds / 60)} min`} />}
              {video.status === "ready" && (
                <div className="cl-block-buttons">
                  <Button small icon="square.and.arrow.down" disabled={cloud.busy.has(`video:${id}`)} onClick={() => void cloud.saveRecording(id)}>
                    Save…
                  </Button>
                  <Button small icon="square.and.arrow.up" onClick={() => (app.sheet = { kind: "cloudShare", id, video: true })}>
                    Share…
                  </Button>
                </div>
              )}
            </Block>
          )}
          {!isBd && <ActivityBlock id={id} />}
          <div className="ph-cost">{isBd ? BRIGHTDATA_COST_NOTE : COST_NOTE}</div>
        </aside>
      </div>
    </div>
  );
}

function TrafficBlock({ session }: { session: CloudSession }) {
  const sites = sessionTraffic(session).slice(0, 8);
  if (sites.length === 0) return null;
  const most = sites[0].bytes || 1;
  return (
    <Block title="Data by site">
      {sites.map((s) => (
        <div key={s.site} className="cl-traffic" title={`${s.site}: ${bytesText(s.bytes)}`}>
          <span className="cl-traffic-site">{s.site}</span>
          <span className="cl-traffic-bar" style={{ width: `${Math.max(4, (s.bytes / most) * 70)}px` }} />
          <span className="cl-traffic-num">{bytesText(s.bytes)}</span>
        </div>
      ))}
    </Block>
  );
}

/** What happened in the browser, as Clearcote logged it (pages, puzzles solved, limits), newest first. */
function ActivityBlock({ id }: { id: string }) {
  useStore();
  const cloud = useApp().cloud;
  const all = cloud.events[id];
  const shown = (all ?? []).filter((e) => !["input", "traffic"].includes(String(e.type))).slice(-40).reverse();
  return (
    <Block
      title="Activity"
      action={
        <button type="button" className="cl-refresh" title="Read again" aria-label="Read the activity again" onClick={() => void cloud.loadEvents(id)}>
          <Icon name="arrow.clockwise" size={11} />
        </button>
      }
    >
      {all === undefined ? (
        <span className="cl-muted">Reading…</span>
      ) : shown.length === 0 ? (
        <span className="cl-muted">Nothing yet</span>
      ) : (
        shown.map((e, i) => (
          <div key={`${String(e.seq ?? i)}`} className="cl-event">
            <span className="cl-event-what" title={eventText(e)}>{eventText(e)}</span>
            <span className="cl-event-when">{timeAgo(typeof e.at === "string" ? e.at : undefined) ?? ""}</span>
          </div>
        ))
      )}
    </Block>
  );
}

function eventText(e: CloudObject): string {
  const url = pick(e, "data.url");
  const reason = pick(e, "data.reason") ?? pick(e, "data.kind");
  switch (String(e.type)) {
    case "session.started": return "Started";
    case "session.ended": return typeof reason === "string" ? `Ended: ${reason.replace(/_/g, " ")}` : "Ended";
    case "navigation": return typeof url === "string" ? `Opened ${url.replace(/^https?:\/\//, "")}` : "Opened a page";
    case "slider": return "Solved a slider puzzle";
    case "checkbox": return "Passed a tick-box check";
    case "pressHold": return "Did a press-and-hold check";
    case "challenge.service": return "Used the paid challenge solver";
    case "limit": return typeof reason === "string" ? `Reached a limit: ${reason.replace(/_/g, " ")}` : "Reached a limit";
    case "run.step": {
      const s = pick(e, "data.summary") ?? pick(e, "data.action");
      return typeof s === "string" ? `Agent: ${s}` : "Agent took a step";
    }
    default: return String(e.type ?? "Event").replace(/[._]/g, " ");
  }
}

/** The live screen: Clearcote's pictures of the browser, and, with control, the person's mouse and keys going back.
 *  `handBack`: a run waiting for a person, which goes on when they say they're done. */
function LiveScreen({ id, starting, controlFirst = false, handBack }: { id: string; starting?: boolean; controlFirst?: boolean; handBack?: () => void }) {
  useStore();
  const app = useApp();
  const cloud = app.cloud;
  const live = cloud.live?.id === id ? cloud.live : undefined;
  const interactive = live?.interactive === true && live.ended === undefined;
  const tabs = cloud.tabs[id];
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const picture = useRef({ width: 0, height: 0 });
  const [shape, setShape] = useState<string | undefined>(undefined);
  const [address, setAddress] = useState("");
  const editing = useRef(false);

  // Open the live screen once the browser is up; close it when the page goes.
  useEffect(() => {
    if (starting) return;
    void cloud.openLive(id, controlFirst);
    return () => cloud.closeLive();
  }, [cloud, id, starting, controlFirst]);

  // Pictures: decoded off the observed model, the newest drawn, any that come while one decodes replaced.
  useEffect(() => {
    let pending: string | undefined;
    let decoding = false;
    const draw = async () => {
      while (pending !== undefined) {
        const b64 = pending;
        pending = undefined;
        try {
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          const bmp = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
          const c = canvas.current;
          if (c) {
            if (c.width !== bmp.width || c.height !== bmp.height) {
              c.width = bmp.width;
              c.height = bmp.height;
            }
            c.getContext("2d")?.drawImage(bmp, 0, 0);
            picture.current = { width: bmp.width, height: bmp.height };
            setShape(`${bmp.width} / ${bmp.height}`);
          }
          bmp.close();
        } catch {
          // A picture that can't be read: the next one comes soon.
        }
      }
      decoding = false;
    };
    onLiveFrame((jpeg) => {
      pending = jpeg;
      if (!decoding) {
        decoding = true;
        void draw();
      }
    });
    return () => onLiveFrame(undefined);
  }, []);

  useEffect(() => {
    if (!editing.current) setAddress(live?.info.url ?? "");
  }, [live?.info.url]);

  // Input: mouse moves go one per frame; keys held down are let go if the screen loses the keyboard.
  const moveQueued = useRef<LiveMessage | undefined>(undefined);
  const held = useRef(new Map<string, LiveMessage>());
  // The last point sent and the presses so far: a pointer event's `detail` is always 0, so a double click is counted
  // here, and a button let go of outside the picture is let go of where the pointer last was on it.
  const lastPoint = useRef<{ x: number; y: number } | undefined>(undefined);
  const presses = useRef({ at: 0, x: 0, y: 0, b: -1, n: 0 });
  const at = (e: { clientX: number; clientY: number }) => {
    const c = canvas.current;
    if (!c) return undefined;
    const r = c.getBoundingClientRect();
    return pointOnPicture(e.clientX - r.left, e.clientY - r.top, { width: r.width, height: r.height }, picture.current);
  };
  const send = (m: LiveMessage[]) => cloud.send(m);
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const wheel = (e: WheelEvent) => {
      if (!interactive) return;
      const p = at(e);
      if (!p) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      send([{ t: "wheel", x: p.x, y: p.y, dx: Math.round(e.deltaX * unit), dy: Math.round(e.deltaY * unit) }]);
    };
    c.addEventListener("wheel", wheel, { passive: false });
    return () => c.removeEventListener("wheel", wheel);
  });
  const letGo = () => {
    const up = [...held.current.values()].map((m) => ({ ...m, e: "up" }) as LiveMessage);
    held.current.clear();
    if (up.length > 0) send(up);
  };

  const showing = live?.ended === undefined && live?.seen === true;
  // The screen takes the keyboard once it shows with control, unless the person is typing somewhere else.
  useEffect(() => {
    const active = document.activeElement;
    if (interactive && showing && (active === null || active === document.body)) canvas.current?.focus();
  }, [interactive, showing]);
  return (
    <div className="cl-live">
      <div className="cl-livebar">
        <button type="button" className="cl-navbtn" title="Back" aria-label="Back" disabled={!interactive} onClick={() => cloud.navigate("back")}>
          <Icon name="chevron.left" size={13} />
        </button>
        <button type="button" className="cl-navbtn" title="Forward" aria-label="Forward" disabled={!interactive} onClick={() => cloud.navigate("forward")}>
          <Icon name="chevron.right" size={13} />
        </button>
        <button type="button" className="cl-navbtn" title="Reload" aria-label="Reload" disabled={!interactive} onClick={() => cloud.navigate("reload")}>
          <Icon name="arrow.clockwise" size={12} />
        </button>
        <Input
          className="cl-address"
          value={address}
          onChange={setAddress}
          onFocus={() => (editing.current = true)}
          onBlur={() => {
            editing.current = false;
            setAddress(live?.info.url ?? "");
          }}
          onCommit={() => {
            if (address.trim() !== "") cloud.navigate("go", address.trim());
            editing.current = false;
            (document.activeElement as HTMLElement | null)?.blur();
          }}
          disabled={!interactive}
          prompt={interactive ? "Type an address" : live?.info.url ? "" : "Address"}
          aria-label="Address"
        />
        {handBack && (
          <Button kind="primary" icon="checkmark" onClick={handBack} disabled={cloud.busy.has(`handoff:${id}`)} title="The agent goes on from here">
            I'm Done
          </Button>
        )}
        {live && live.ended === undefined && !live.connecting && (
          interactive ? (
            <Button icon="eye" onClick={() => void cloud.openLive(id, false)} title="Only watch: your mouse and keys stop going to the browser">
              Just Watch
            </Button>
          ) : (
            <Button kind="primary" icon="hand.tap" onClick={() => void cloud.openLive(id, true)} title="Use the browser with your mouse and keyboard">
              Take Control
            </Button>
          )
        )}
      </div>
      {tabs !== undefined && tabs.length > 0 && (
        <div className="cl-tabstrip" role="tablist" aria-label="Tabs">
          {tabs.map((t) => (
            <div key={t.id} className={`cl-tab${live?.info.url === t.url ? " cl-tab-on" : ""}`} role="tab" aria-selected={live?.info.url === t.url}>
              <button type="button" className="cl-tab-name" title={t.url} onClick={() => void cloud.tabAction(id, "show", t.id)}>
                {t.title || t.url.replace(/^https?:\/\//, "") || "New tab"}
              </button>
              {tabs.length > 1 && (
                <button type="button" className="cl-tab-close" title="Close tab" aria-label={`Close ${t.title || "tab"}`} onClick={() => void cloud.tabAction(id, "close", t.id)}>
                  <Icon name="xmark" size={9} />
                </button>
              )}
            </div>
          ))}
          <button type="button" className="cl-tab-new" title="New tab" aria-label="New tab" onClick={() => void cloud.tabAction(id, "new")}>
            <Icon name="plus" size={11} />
          </button>
        </div>
      )}
      <div className={`cl-stage${interactive ? " cl-stage-control" : ""}${shape && showing ? " cl-stage-shaped" : ""}`} style={shape && showing ? { aspectRatio: shape } : undefined}>
        <canvas
          ref={canvas}
          className="cl-canvas"
          tabIndex={0}
          aria-label={interactive ? "The cloud browser's screen. You are using it." : "The cloud browser's screen"}
          style={{ visibility: showing ? "visible" : "hidden" }}
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={(e) => {
            canvas.current?.focus();
            if (!interactive) return;
            const p = at(e);
            if (!p) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            lastPoint.current = p;
            const before = presses.current;
            const again = e.button === before.b && e.timeStamp - before.at < 500 && Math.abs(e.clientX - before.x) < 6 && Math.abs(e.clientY - before.y) < 6;
            presses.current = { at: e.timeStamp, x: e.clientX, y: e.clientY, b: e.button, n: again ? Math.min(3, before.n + 1) : 1 };
            send([{ t: "mouse", e: "down", x: p.x, y: p.y, b: mouseButton(e.button), n: presses.current.n, m: modifierBits(e, isMac) }]);
          }}
          onPointerUp={(e) => {
            if (!interactive) return;
            const p = at(e) ?? lastPoint.current;
            if (!p) return;
            send([{ t: "mouse", e: "up", x: p.x, y: p.y, b: mouseButton(e.button), n: presses.current.n || 1, m: modifierBits(e, isMac) }]);
          }}
          onPointerMove={(e) => {
            if (!interactive) return;
            const p = at(e);
            if (!p) return;
            const first = moveQueued.current === undefined;
            lastPoint.current = p;
            moveQueued.current = { t: "mouse", e: "move", x: p.x, y: p.y, m: modifierBits(e, isMac) };
            if (first) {
              requestAnimationFrame(() => {
                const m = moveQueued.current;
                moveQueued.current = undefined;
                if (m) send([m]);
              });
            }
          }}
          onKeyDown={(e) => {
            if (!interactive) return;
            e.preventDefault();
            e.stopPropagation();
            // Paste: this computer's clipboard, typed into the browser (its own clipboard is on the server).
            if ((isMac ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === "v") {
              void readClipboard().then(
                (text) => {
                  if (!text) return;
                  // Counted as Masq counts it (characters, not halves of one), and never cut: a cut paste goes unseen.
                  if ([...text].length > 5000) app.notify("Paste up to 5,000 characters at a time.", true);
                  else send([{ t: "text", text }]);
                },
                () => app.notify("Couldn't read this computer's clipboard, so nothing was pasted.", true),
              );
              return;
            }
            const m = keyMessage(e.nativeEvent, isMac);
            if (!m) return;
            held.current.set(String(m.code || m.key), m);
            send([m]);
          }}
          onKeyUp={(e) => {
            if (!interactive) return;
            e.preventDefault();
            e.stopPropagation();
            const m = keyMessage(e.nativeEvent, isMac);
            if (!m) return;
            held.current.delete(String(m.code || m.key));
            send([m]);
            // A Mac sends no key-up for a key let go of while ⌘ is down: with ⌘ up, the others are let go of too.
            if (isMac && e.key === "Meta") letGo();
          }}
          onBlur={letGo}
        />
        {!showing && (
          <div className="cl-overlay">
            {live?.ended !== undefined ? (
              <>
                <span>{live.ended}</span>
                <Button onClick={() => void cloud.openLive(id, live.interactive)}>Show It Again</Button>
              </>
            ) : (
              <>
                <ProgressView size={18} label="Connecting" />
                <span>{starting ? "Starting the browser…" : "Connecting to the screen…"}</span>
              </>
            )}
          </div>
        )}
      </div>
      <div className="cl-livehint">
        {interactive
          ? `You're using the browser. Click into the screen to type; ${isMac ? "⌘" : "Ctrl+"}V pastes from this computer. It runs on Windows, so ${isMac ? "⌘ shortcuts are sent as Ctrl" : "shortcuts are as on Windows"}.`
          : showing && !live?.connecting
            ? "Watching. Take Control to use it with your mouse and keyboard."
            : ""}
      </div>
    </div>
  );
}

function Block({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="pe-block">
      <div className="pe-block-title cl-block-title">
        <span>{title}</span>
        {action}
      </div>
      <div className="pe-block-rows">{children}</div>
    </div>
  );
}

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

// MARK: Agent runs

function RunList() {
  useStore();
  const app = useApp();
  const cloud = app.cloud;
  if (!cloud.hasClearcote) {
    return (
      <div className="pl-fill">
        <EmptyState
          symbol="wand.and.stars"
          title="Agent Runs use Clearcote"
          text="Bright Data Browser API doesn't include built-in agent runs. Add a Clearcote API key in Settings → Licenses to use Agent Runs, or run your own Masq flows on Bright Data sessions."
        />
      </div>
    );
  }
  const runs = cloud.runs;
  if (runs === undefined) {
    return (
      <div className="pl-fill pl-center">
        <ProgressView size={16} label="Loading" />
      </div>
    );
  }
  if (cloud.runsError !== undefined && runs.length === 0) {
    return (
      <div className="pl-fill">
        <EmptyState symbol="exclamationmark.triangle" title="Couldn't read your agent runs" text={cloud.runsError}>
          <Button onClick={() => void cloud.loadRuns()}>Try Again</Button>
        </EmptyState>
      </div>
    );
  }
  if (runs.length === 0) {
    return (
      <div className="pl-fill">
        <EmptyState
          symbol="wand.and.stars"
          title="No agent runs yet"
          text="Tell an AI agent what to do in a cloud browser, in your own words: it does it and brings back the answer, as a table of fields if you like. It can stop and ask you to take over for a sign-in."
        >
          <Button kind="primary" icon="plus" onClick={() => (app.sheet = { kind: "newCloudRun" })}>
            New Agent Run
          </Button>
        </EmptyState>
      </div>
    );
  }
  return (
    <div className="pl-scroll">
      <div className="pl-table" role="table" aria-label="Agent runs">
        <div className="pl-header cl-header" role="row">
          <div className="cl-col-task" role="columnheader">Task</div>
          <div className="cl-col-state" role="columnheader">Status</div>
          <div className="cl-col-num" role="columnheader">Cost</div>
          <div className="cl-col-when" role="columnheader">Started</div>
        </div>
        {runs.map((r, i) => (
          <div
            key={r.id}
            className={`pl-row cl-row${i === runs.length - 1 ? " pl-row-last" : ""}`}
            role="row"
            tabIndex={0}
            onClick={() => (cloud.openRun = r.id)}
            onKeyDown={(e) => {
              if (e.key === "Enter") cloud.openRun = r.id;
            }}
          >
            <div className="cl-col-task" role="cell">
              <span className="ph-glyph cl-glyph" aria-hidden>
                <Icon name="wand.and.stars" size={13} />
              </span>
              <span className="ph-name">{runTask(r)}</span>
            </div>
            <div className="cl-col-state" role="cell">
              <RunPill phase={runPhase(r)} />
            </div>
            <div className="cl-col-num" role="cell">
              {euro(runCost(r)) || "—"}
            </div>
            <div className="cl-col-when" role="cell">
              {timeAgo(runStarted(r)) ?? ""}
            </div>
          </div>
        ))}
      </div>
      <div className="ph-cost cl-cost">An agent run is billed for its browser's data (€1 per GB) and for the AI's work, at the prices Clearcote shows in your dashboard. A run Clearcote couldn't start in 5 minutes isn't billed.</div>
    </div>
  );
}

function RunPill({ phase }: { phase: RunPhase }) {
  const label = runPhaseLabel(phase);
  if (phase === "succeeded") return <Pill text={label} color={Paint.good} fill={Paint.goodSoft} dot />;
  if (phase === "running" || phase === "queued" || phase === "waiting") return <Pill text={label} color={Paint.warn} fill={Paint.warnSoft} dot />;
  if (phase === "failed") return <Pill text={label} color={Paint.bad} fill={Paint.badSoft} dot />;
  return <Pill text={label} />;
}

function RunPage({ run }: { run: CloudRun }) {
  useStore();
  const cloud = useApp().cloud;
  const phase = runPhase(run);
  const active = runActive(run);
  const out = runOutput(run);
  const steps = runSteps(run);
  const browser = runBrowserId(run);
  const takeOver = runHandoffLink(run);
  const note = runResultNote(run);
  const [cancelling, setCancelling] = useState(false);
  useEffect(() => {
    void cloud.loadRun(run.id);
    if (!active) return;
    const t = setInterval(() => void cloud.loadRun(run.id), 2500);
    return () => clearInterval(t);
  }, [cloud, run.id, active]);

  return (
    <div className="pl-page">
      <TopBar
        leading={
          <>
            <BackButton title="Agent Runs" onClick={() => (cloud.openRun = undefined)} />
            <span className="pe-title cl-run-title" title={runTask(run)}>{runTask(run)}</span>
            <RunPill phase={phase} />
          </>
        }
        trailing={
          active ? (
            <Button icon="stop.fill" onClick={() => setCancelling(true)}>
              Cancel Run
            </Button>
          ) : undefined
        }
      />
      <div className="cl-page">
        <div className="cl-run-main">
          {phase === "waiting" && (
            <div className="cl-handoff">
              <InlineNotice tone="caution" title="The agent needs you" text={runHandoffReason(run) ?? "Take control, do what it can't (a sign-in, a code), then press I'm Done."} />
              {browser !== undefined ? (
                <LiveScreen id={browser} controlFirst handBack={() => void cloud.handoffDone(browser, run.id)} />
              ) : takeOver !== undefined ? (
                <Button kind="primary" icon="hand.tap" onClick={() => void openUrl(takeOver)}>
                  Take Control in Your Browser
                </Button>
              ) : null}
            </div>
          )}
          {phase !== "waiting" && active && browser !== undefined && <LiveScreen id={browser} />}
          {active && browser === undefined && phase !== "waiting" && (
            <div className="cl-working">
              <ProgressView size={16} label="Working" />
              <span>{phase === "queued" ? "Waiting for a browser…" : "The agent is working…"}</span>
            </div>
          )}
          {!active && (
            <>
              {note && <InlineNotice tone="caution" text={note} />}
              {out.error && <InlineNotice tone="error" text={out.error} />}
              {out.json !== undefined && (
                <Section title="Answer" action={<CopyButton text={JSON.stringify(out.json, null, 2)} what="the answer" />}>
                  <AnswerView value={out.json} />
                </Section>
              )}
              {out.text && (
                <Section title={out.json !== undefined ? "In words" : "Answer"} action={<CopyButton text={out.text} what="the answer" />}>
                  <div className="cl-answer-text">{out.text}</div>
                </Section>
              )}
              {out.json === undefined && !out.text && !out.error && phase === "succeeded" && <span className="cl-muted">The agent finished without an answer.</span>}
            </>
          )}
          {steps.length > 0 && (
            <Section title={plural(steps.length, "step")}>
              <ol className="cl-steps">
                {steps.map((s, i) => (
                  <li key={i}>
                    <span>{s.text}</span>
                    {s.url && <span className="cl-step-url">{s.url.replace(/^https?:\/\//, "")}</span>}
                  </li>
                ))}
              </ol>
            </Section>
          )}
        </div>
        <aside className="pe-summary cl-summary">
          <Block title="Run">
            <Fact label="Status" value={runPhaseLabel(phase)} />
            <Fact label="Started" value={timeAgo(runStarted(run)) ?? ""} />
            <Fact label="Cost" value={euro(runCost(run)) || (active ? "Counted at the end" : "")} />
            <Fact label="Steps" value={steps.length > 0 ? String(steps.length) : active ? "None yet" : "None"} />
            <div className="pe-fact">
              <span className="pe-fact-label">Run id</span>
              <Spacer />
              <span className="ph-id mono" title={run.id}>
                {run.id.slice(0, 12)}
              </span>
              <CopyButton text={run.id} what="the run's id" />
            </div>
          </Block>
          {browser !== undefined && (
            <Block title="Browser">
              <Button small icon="cloud" onClick={() => {
                cloud.openRun = undefined;
                cloud.tab = "browsers";
                cloud.open = browser;
                // Not in the list (an agent's own browser, or past the first page of it): its page is read for itself.
                void cloud.loadDetail(browser);
              }}>
                Open Its Browser
              </Button>
            </Block>
          )}
        </aside>
      </div>
      <Alert
        open={cancelling && active}
        title="Cancel the run?"
        message="The agent stops where it is and can't carry on later. What it has done so far stays done."
        buttons={[
          { label: "Cancel Run", role: "destructive", action: () => void cloud.cancelRun(run.id) },
          { label: "Keep Running", role: "cancel" },
        ]}
        onClose={() => setCancelling(false)}
      />
    </div>
  );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="cl-section">
      <div className="cl-section-head">
        <span>{title}</span>
        <Spacer />
        {action}
      </div>
      {children}
    </div>
  );
}

/** A JSON answer as a person reads it: an object as rows, a list of objects as a table, anything else as text. */
function AnswerView({ value }: { value: unknown }) {
  const rows = Array.isArray(value) ? value : value !== null && typeof value === "object" && Array.isArray((value as CloudObject).items) ? ((value as CloudObject).items as unknown[]) : undefined;
  const cell = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
  if (rows !== undefined && rows.length > 0 && rows.every((r) => r !== null && typeof r === "object" && !Array.isArray(r))) {
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r as CloudObject)))];
    return (
      <div className="cl-answer-table-wrap">
        <table className="cl-answer-table">
          <thead>
            <tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>{cols.map((c) => <td key={c}>{cell((r as CloudObject)[c])}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return (
      <div className="cl-answer-rows">
        {Object.entries(value as CloudObject).map(([k, v]) => (
          <div key={k} className="cl-answer-row">
            <span className="cl-answer-key">{k}</span>
            <span className="cl-answer-val">{cell(v)}</span>
          </div>
        ))}
      </div>
    );
  }
  return <pre className="cl-answer-text mono">{JSON.stringify(value, null, 2)}</pre>;
}

// MARK: Cloud logins

function LoginList() {
  useStore();
  const app = useApp();
  const cloud = app.cloud;
  if (!cloud.hasClearcote) {
    return (
      <div className="pl-fill">
        <EmptyState
          symbol="person.crop.circle"
          title="Cloud Logins use Clearcote"
          text="Bright Data Browser API doesn't include persistent server profiles. Add a Clearcote API key in Settings → Licenses to save Cloud Logins, or use Copy Cookies to a Profile on a running Bright Data session."
        />
      </div>
    );
  }
  const logins = cloud.logins;
  if (logins === undefined) {
    return (
      <div className="pl-fill pl-center">
        <ProgressView size={16} label="Loading" />
      </div>
    );
  }
  if (cloud.loginsError !== undefined && logins.length === 0) {
    return (
      <div className="pl-fill">
        <EmptyState symbol="exclamationmark.triangle" title="Couldn't read your cloud logins" text={cloud.loginsError}>
          <Button onClick={() => void cloud.loadLogins()}>Try Again</Button>
        </EmptyState>
      </div>
    );
  }
  if (logins.length === 0) {
    return (
      <div className="pl-fill">
        <EmptyState
          symbol="key"
          title="No cloud logins yet"
          text="A cloud login keeps a browser's cookies and site storage on Clearcote, so the next browser that uses it starts signed in. Copy the cookies of a Masq profile into one, or start a browser that saves to one."
        >
          <Button kind="primary" icon="plus" onClick={() => (app.sheet = { kind: "cloudLogin" })}>
            New Cloud Login
          </Button>
        </EmptyState>
      </div>
    );
  }
  return (
    <div className="pl-scroll">
      <div className="pl-table" role="table" aria-label="Cloud logins">
        <div className="pl-header cl-header" role="row">
          <div className="cl-col-task" role="columnheader">Name</div>
          <div className="cl-col-sites" role="columnheader">Sites</div>
          <div className="cl-col-num" role="columnheader">Cookies</div>
          <div className="cl-col-when" role="columnheader">Saved</div>
          <div className="cl-col-actions" />
        </div>
        {logins.map((l, i) => (
          <LoginRow key={l.name} login={l} last={i === logins.length - 1} />
        ))}
      </div>
      <div className="ph-cost cl-cost">Clearcote keeps a cloud login's cookies encrypted, up to 5,000 cookies or 3.5 MB. Masq can't read them back out: a browser that uses the login can, and Copy Cookies to a Profile on its page brings them into Masq.</div>
    </div>
  );
}

function LoginRow({ login, last }: { login: CloudLogin; last: boolean }) {
  const app = useApp();
  const cloud = app.cloud;
  const domains = Array.isArray(login.domains) ? (login.domains as unknown[]).filter((d): d is string => typeof d === "string") : [];
  const cookies = typeof login.cookies === "number" ? login.cookies : undefined;
  const saved = typeof login.updatedAt === "string" ? login.updatedAt : undefined;
  return (
    <div className={`pl-row cl-row${last ? " pl-row-last" : ""}`} role="row">
      <div className="cl-col-task" role="cell">
        <span className="ph-glyph cl-glyph" aria-hidden>
          <Icon name="key" size={13} />
        </span>
        <span className="ph-name">{login.name}</span>
      </div>
      <div className="cl-col-sites" role="cell" title={domains.join(", ")}>
        <span className="cl-ellipsis">{domains.length === 0 ? "—" : domains.slice(0, 3).join(", ") + (domains.length > 3 ? ` +${domains.length - 3}` : "")}</span>
      </div>
      <div className="cl-col-num" role="cell">
        {cookies ?? "—"}
      </div>
      <div className="cl-col-when" role="cell">
        {timeAgo(saved) ?? ""}
      </div>
      <div className="cl-col-actions" role="cell">
        <Button onClick={() => (app.sheet = { kind: "newCloudBrowser", login: login.name })} title="Start a browser signed in with this login">
          Start Browser
        </Button>
        <Menu
          className="pl-rowmore"
          align="end"
          title="More"
          aria-label={`More for ${login.name}`}
          items={[
            { label: "Copy Cookies In…", icon: "square.and.arrow.down", action: () => (app.sheet = { kind: "cloudLogin", name: login.name }) },
            { divider: true },
            { label: "Delete…", icon: "trash", destructive: true, action: () => (cloud.deletingLogin = login.name) },
          ]}
        >
          <Icon name="ellipsis" size={13} weight="semibold" />
        </Menu>
      </div>
    </div>
  );
}

// MARK: Sheets

function useCloudLogins(): CloudLogin[] {
  useStore();
  const cloud = useApp().cloud;
  useEffect(() => {
    if (cloud.logins === undefined) void cloud.loadLogins();
  }, [cloud]);
  return cloud.logins ?? [];
}

const NEW_LOGIN = "\u0000new";

/** Starts cloud browsers: where their IP is, the device, the login they start with, what they do, and their limits. */
export function NewCloudBrowserSheet({ login: startLogin }: { login?: string }) {
  useStore();
  const app = useApp();
  const cloud = app.cloud;
  const dismiss = useDismiss();
  const logins = useCloudLogins();
  const bothProviders = cloud.hasClearcote && cloud.hasBrightData;
  const defaultProvider: CloudProvider = cloud.hasClearcote ? "clearcote" : "brightdata";
  const [provider, setProvider] = useState<CloudProvider>(defaultProvider);
  const isBd = provider === "brightdata";
  const [b, setB] = useState<NewCloudBrowser>(() => ({ ...newCloudBrowser(), login: startLogin ?? "" }));
  const [where, setWhere] = useState<"clearcote" | "proxy">("clearcote");
  const [loginChoice, setLoginChoice] = useState<string>(startLogin ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const set = <K extends keyof NewCloudBrowser>(k: K, v: NewCloudBrowser[K]) => setB((x) => ({ ...x, [k]: v }));

  useEffect(() => {
    void app.attempt(() => app.loadProxyPool());
  }, [app]);
  const proxies = app.proxyPool.filter((p) => /^(https?|socks5h?):\/\//i.test(p.address.trim()) || !p.address.includes("://"));
  const usable = proxies.filter((p) => !/^https:\/\//i.test(p.address.trim()));
  const newLogin = loginChoice === NEW_LOGIN;
  const count = Math.max(1, Math.min(20, b.count || 1));

  // Your own proxy chosen, but which one not yet: the browser would start on Clearcote's IP instead.
  const noProxy = !isBd && where === "proxy" && !b.proxy_id;
  const start = () => {
    if (noProxy) return;
    setBusy(true);
    setError(undefined);
    const spec: NewCloudBrowser = isBd
      ? {
          ...newCloudBrowser(),
          provider: "brightdata",
          name: b.name,
          url: b.url,
          country: b.country,
          minutes: b.minutes !== null ? Math.max(1, Math.min(60, b.minutes)) : 60,
          count,
        }
      : {
          ...b,
          provider: "clearcote",
          count,
          login: newLogin ? b.login.trim() : loginChoice,
          proxy_id: where === "proxy" ? b.proxy_id : null,
          country: where === "proxy" ? "" : b.country,
          state: where === "proxy" ? "" : b.state,
          city: where === "proxy" ? "" : b.city,
          sticky: where === "proxy" ? "" : b.sticky,
        };
    void (async () => {
      try {
        await cloud.create(spec);
        dismiss();
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
    })();
  };

  const numberInput = (value: number | null, onChange: (n: number | null) => void, prompt: string, label: string, step = false) => (
    <NumberText value={value} onChange={onChange} prompt={prompt} label={label} decimals={step} />
  );

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title="New cloud browser"
        message={
          isBd
            ? "A Bright Data Browser API session you can control manually inside Masq, open in Chrome DevTools, or run flows on."
            : "A browser on Clearcote's servers, with its own home-internet IP and device. It's ready in a few seconds; watch it or take control of it in Masq."
        }
        width={600}
        actions={
          <>
            <span className="cl-sheet-cost">{isBd ? "~$8 per GB used · max 60 min" : "€1 per GB used · needs €0.50 to start"}</span>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={start} disabled={busy || noProxy || (!isBd && newLogin && b.login.trim() === "")}>
              {busy ? "Starting…" : count > 1 ? `Start ${count} Browsers` : "Start Browser"}
            </Button>
          </>
        }
      >
        {bothProviders && (
          <SheetGroup title="Provider">
            <Segmented<CloudProvider>
              aria-label="Provider"
              value={provider}
              onChange={setProvider}
              options={[
                { value: "clearcote", label: "Clearcote" },
                { value: "brightdata", label: "Bright Data" },
              ]}
            />
          </SheetGroup>
        )}
        <SheetGroup title="Browser">
          <Row label="Name">
            <Input value={b.name} onChange={(v) => set("name", v)} prompt="Shop A" aria-label="Name" width={300} />
          </Row>
          <Row label="Opens">
            <Input value={b.url} onChange={(v) => set("url", v)} prompt="https://example.com (optional)" aria-label="First page" width={300} />
          </Row>
          <Row label="How many">
            {/* Emptied while typing stays empty (it counts as 1), so "3" typed over "1" isn't "13". */}
            {numberInput(b.count || null, (n) => set("count", n ?? 0), "1", "How many")}
            <span className="cl-hint">Each its own IP and device</span>
          </Row>
        </SheetGroup>

        {isBd ? (
          <>
            <SheetGroup title="Where it is">
              <Row label="Country">
                <Dropdown<string>
                  title="Country"
                  value={b.country}
                  onChange={(c) => setB((x) => ({ ...x, country: c, state: c === "" ? "" : x.state, city: c === "" ? "" : x.city, zip: c === "" ? "" : x.zip }))}
                  current={b.country === "" ? "Zone default" : `${countryFlag(b.country)} ${countryName(b.country)}`}
                  width={216}
                  options={[{ value: "", label: "Zone default" }, ...[...CLOUD_COUNTRIES].sort((x, y) => countryName(x).localeCompare(countryName(y))).map((c) => ({ value: c, label: `${countryFlag(c)} ${countryName(c)}` }))]}
                />
                <Button
                  icon="shuffle"
                  title="Pick a random country, state, city, and ZIP"
                  onClick={() => {
                    const loc = pickRandomBdLocation();
                    setB((x) => ({ ...x, country: loc.country, state: loc.state, city: loc.city, zip: loc.zip }));
                  }}
                >
                  Random
                </Button>
              </Row>
              <Row label="State, city">
                <Input value={b.state} onChange={(v) => set("state", v)} prompt="State (e.g. ny)" aria-label="State or region" width={146} disabled={b.country === ""} />
                <Input value={b.city} onChange={(v) => set("city", v)} prompt="City (e.g. new_york)" aria-label="City" width={146} disabled={b.country === ""} />
              </Row>
              <Row label="ZIP, ASN">
                <Input value={b.zip} onChange={(v) => set("zip", v)} prompt="ZIP (optional)" aria-label="ZIP or postal code" width={146} disabled={b.country === ""} />
                <Input value={b.asn} onChange={(v) => set("asn", v)} prompt="ASN digits (optional)" aria-label="ASN number" width={146} />
              </Row>
              <Row label="Same IP">
                <Input value={b.sticky} onChange={(v) => set("sticky", v)} prompt="Sticky label, e.g. shop-a (optional)" aria-label="Same IP label" width={300} />
              </Row>
              <div className="sheets-callout">
                Country works on all Bright Data networks; state, city, ZIP, and ASN require a Residential Browser API zone. Single-domain context, max 60 minutes per session, and password entry requires Bright Data KYC. Sessions end when Masq closes.
              </div>
            </SheetGroup>
            <SheetGroup title="Device">
              <Row label="Device">
                <Dropdown<string>
                  title="Device"
                  value={b.bd_device}
                  onChange={(v) => set("bd_device", v)}
                  current={
                    b.bd_device === ""
                      ? "Zone default"
                      : b.bd_device === "random"
                        ? "Random device (per browser)"
                        : (BD_DEVICE_PRESETS.find((p) => p.id === b.bd_device)?.label ?? b.bd_device)
                  }
                  width={216}
                  options={[
                    { value: "", label: "Zone default" },
                    { value: "random", label: "Random device (per browser)" },
                    { divider: true },
                    ...BD_DEVICE_PRESETS.map((p) => ({ value: p.id, label: p.label })),
                  ]}
                />
                <Button
                  icon="shuffle"
                  title="Pick a random device preset"
                  onClick={() => set("bd_device", pickRandomBdDevice().id)}
                >
                  Random
                </Button>
              </Row>
              <div className="sheets-callout">
                Bright Data runs managed remote Chromium. Selecting a device applies CDP viewport, touch, and user-agent emulation when the session connects. Choose Random device to pick a different preset for each browser.
              </div>
            </SheetGroup>
            <SheetGroup title="Limits">
              <Row label="Ends after">
                {numberInput(b.minutes, (n) => set("minutes", n), "60", "Minutes it may run")}
                <span className="cl-hint">minutes (1–60)</span>
              </Row>
            </SheetGroup>
          </>
        ) : (
        <>

        <SheetGroup title="Where it is">
          <Segmented
            aria-label="IP"
            value={where}
            onChange={setWhere}
            options={[
              { value: "clearcote", label: "Clearcote home IP" },
              { value: "proxy", label: "My proxy" },
            ]}
          />
          {where === "clearcote" ? (
            <>
              <Row label="Country">
                <Dropdown<string>
                  title="Country"
                  value={b.country}
                  onChange={(c) => setB((x) => ({ ...x, country: c, state: c === "" ? "" : x.state, city: c === "" ? "" : x.city }))}
                  current={b.country === "" ? "Any country" : `${countryFlag(b.country)} ${countryName(b.country)}`}
                  width={300}
                  options={[{ value: "", label: "Any country" }, ...[...CLOUD_COUNTRIES].sort((x, y) => countryName(x).localeCompare(countryName(y))).map((c) => ({ value: c, label: `${countryFlag(c)} ${countryName(c)}` }))]}
                />
              </Row>
              <Row label="State, city">
                <Input value={b.state} onChange={(v) => setB((x) => ({ ...x, state: v, city: v.trim() === "" ? "" : x.city }))} prompt="State or region" aria-label="State or region" width={146} disabled={b.country === ""} />
                <Input value={b.city} onChange={(v) => set("city", v)} prompt="City" aria-label="City" width={146} disabled={b.country === "" || b.state.trim() === ""} />
              </Row>
              <Row label="Same IP">
                <Input value={b.sticky} onChange={(v) => set("sticky", v)} prompt="A label, e.g. shop-a (optional)" aria-label="Same IP label" width={300} />
              </Row>
              <div className="sheets-callout">
                Each browser gets its own home-internet IP, kept while it runs. Give a label to get the same IP again later (for 24 hours, while that home is online). The narrower the place, the fewer IPs there are.
              </div>
            </>
          ) : (
            <>
              <Row label="Proxy">
                <Dropdown<string | null>
                  title="Proxy"
                  value={b.proxy_id}
                  onChange={(id) => set("proxy_id", id)}
                  current={b.proxy_id === null ? "Choose a proxy" : (proxyLabel(usable.find((p) => p.id === b.proxy_id)?.address ?? "")?.host ?? "Proxy")}
                  width={300}
                  options={[{ value: null, label: "Choose a proxy" }, ...usable.map((p) => ({ value: p.id as string | null, label: proxyLabel(p.address)?.host ?? p.address }))]}
                />
              </Row>
              <div className="sheets-callout">
                The browser goes online through your proxy (HTTP or SOCKS5, from Masq's proxy pool), and its time zone and language follow the proxy's IP. It must be reachable from the internet. Clearcote still bills the data.
              </div>
            </>
          )}
        </SheetGroup>

        <SheetGroup title="Device">
          <Row label="Device name">
            <Input value={b.device} onChange={(v) => set("device", v)} prompt="Same name, same device (optional)" aria-label="Device name" width={300} />
          </Row>
          <Row label="Browser">
            <Dropdown<string>
              title="Browser"
              value={b.brand}
              onChange={(v) => set("brand", v)}
              current={b.brand || "Chrome (Clearcote's choice)"}
              width={300}
              options={[{ value: "", label: "Chrome (Clearcote's choice)" }, ...["Chrome", "Edge", "Opera", "Vivaldi"].map((x) => ({ value: x, label: x }))]}
            />
          </Row>
          <Row label="Time zone, language">
            <Input value={b.timezone} onChange={(v) => set("timezone", v)} prompt="From the IP" aria-label="Time zone" width={146} />
            <Input value={b.locale} onChange={(v) => set("locale", v)} prompt="From the IP" aria-label="Language" width={146} />
          </Row>
          <div className="sheets-callout">A Windows computer, with the time zone and language of where its IP is unless you set them (Europe/Berlin, de-DE). A set time zone that doesn't fit the IP stops it from starting, at no charge.</div>
        </SheetGroup>

        <SheetGroup title="Sign-ins">
          <Row label="Cloud login">
            <Dropdown<string>
              title="Cloud login"
              value={loginChoice}
              onChange={(v) => {
                setLoginChoice(v);
                // A new cloud login is made by saving into it: its name starts empty, not as the one chosen before.
                if (v === NEW_LOGIN) setB((x) => ({ ...x, login: x.login !== "" && loginChoice !== NEW_LOGIN ? "" : x.login, save_login: true }));
                else setB((x) => ({ ...x, login: v, save_login: v === "" ? false : x.save_login }));
              }}
              current={loginChoice === "" ? "None: a fresh browser" : newLogin ? "A new cloud login" : loginChoice}
              width={300}
              options={[
                { value: "", label: "None: a fresh browser" },
                ...logins.map((l) => ({ value: l.name, label: l.name })),
                { divider: true },
                { value: NEW_LOGIN, label: "A new cloud login…" },
              ]}
            />
          </Row>
          {newLogin && (
            <Row label="Its name">
              <Input value={b.login} onChange={(v) => set("login", v.replace(/[^A-Za-z0-9._-]/g, "-"))} prompt="shop-a" aria-label="New cloud login's name" width={300} />
            </Row>
          )}
          <Switch checked={b.save_login} onChange={(v) => set("save_login", v)} disabled={loginChoice === "" || newLogin}>
            Save the sign-ins when it ends
            <span>Its cookies and site storage go back to the cloud login, for the next browser.</span>
          </Switch>
        </SheetGroup>

        <SheetGroup title="While it runs">
          <Switch checked={b.solvers} onChange={(v) => set("solvers", v)}>
            Solve are-you-human checks
            <span>Sliders and press-and-hold, free.</span>
          </Switch>
          <Switch checked={b.solvers && b.box_clicks} onChange={(v) => set("box_clicks", v)} disabled={!b.solvers}>
            Let Clearcote tick are-you-human boxes
            <span>Leave off when flows solve captchas: Masq and Clearcote pressing the same box undo each other.</span>
          </Switch>
          <Switch checked={b.block_ads} onChange={(v) => set("block_ads", v)}>
            Block ads
            <span>Less data, so it costs less.</span>
          </Switch>
          <Switch checked={b.record} onChange={(v) => set("record", v)}>
            Record a video
            <span>Kept 14 days; save or share it from the browser's page.</span>
          </Switch>
          <Switch checked={b.keep_running} onChange={(v) => set("keep_running", v)}>
            Keep running when Masq closes
            <span>Until its time runs out or you stop it. Otherwise it ends with Masq.</span>
          </Switch>
        </SheetGroup>

        <SheetGroup title="Limits">
          <Row label="Ends after">
            {numberInput(b.minutes, (n) => set("minutes", n), "240", "Minutes it may run")}
            <span className="cl-hint">minutes (at most 240)</span>
          </Row>
          <Row label="Ends unused">
            {numberInput(b.idle_minutes, (n) => set("idle_minutes", n), "5", "Minutes unused before it ends")}
            <span className="cl-hint">minutes with nothing done in it, its live screen closed and no flow running (1–30)</span>
          </Row>
          <Row label="Data limit">
            {numberInput(b.max_gb, (n) => set("max_gb", n), "No limit", "GB it may use", true)}
            <span className="cl-hint">GB, then it stops (at most this many euros)</span>
          </Row>
        </SheetGroup>
        </>
        )}
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
  );
}

function SheetGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="cl-group">
      <div className="cl-group-title">{title}</div>
      {children}
    </div>
  );
}

export function CloudRenameSheet({ id }: { id: string }) {
  useStore();
  const cloud = useApp().cloud;
  const dismiss = useDismiss();
  const s = cloud.selected ?? cloud.sessions.find((x) => x.id === id);
  const [name, setName] = useState(typeof s?.note === "string" ? s.note : "");
  // Return in the field and the button both save: one rename, not two.
  const [busy, setBusy] = useState(false);
  const save = () => {
    if (busy) return;
    setBusy(true);
    void cloud.rename(id, name).then(dismiss);
  };
  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title="Rename"
        message="The name Clearcote keeps with this browser."
        width={420}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={save} disabled={busy}>
              Rename
            </Button>
          </>
        }
      >
        <Input value={name} onChange={setName} onCommit={save} prompt="Name" aria-label="Name" autoFocus />
      </SheetLayout>
    </Sheet>
  );
}

/** A link anyone can open, to watch the browser (or drive it), or to see its video. */
export function CloudShareSheet({ id, video = false }: { id: string; video?: boolean }) {
  useStore();
  const cloud = useApp().cloud;
  const dismiss = useDismiss();
  const [control, setControl] = useState(false);
  const [minutes, setMinutes] = useState(video ? 60 : 30);
  const [link, setLink] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const make = () => {
    setBusy(true);
    setError(undefined);
    void cloud.share(id, { control: !video && control, minutes, recording: video }).then(setLink, (e) => setError(errorText(e))).finally(() => setBusy(false));
  };
  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title={video ? "Share the video" : "Share a link"}
        message={video ? "A link anyone can open to watch the video, with no account." : "A link anyone can open to watch this browser live, with no account."}
        width={520}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              {link ? "Done" : "Cancel"}
            </Button>
            {!link && (
              <Button kind="primary" keyboardShortcut="defaultAction" onClick={make} disabled={busy}>
                {busy ? "Making Link…" : "Make Link"}
              </Button>
            )}
          </>
        }
      >
        {link ? (
          <div className="cl-link">
            <Input value={link} readOnly mono aria-label="Link" />
            <CopyButton text={link} what="the link" />
            <Button icon="arrow.up.forward.circle" onClick={() => void openUrl(link)}>
              Open
            </Button>
          </div>
        ) : (
          <>
            {!video && (
              <Switch checked={control} onChange={setControl}>
                Let them use it
                <span>Whoever has the link can click and type in the browser, not only watch.</span>
              </Switch>
            )}
            <Row label="Works for">
              <Dropdown<number>
                title="Works for"
                value={minutes}
                onChange={setMinutes}
                current={minutes >= 60 ? plural(minutes / 60, "hour") : plural(minutes, "minute")}
                width={200}
                options={[15, 30, 60, 120, 240].map((m) => ({ value: m, label: m >= 60 ? plural(m / 60, "hour") : plural(m, "minute") }))}
              />
            </Row>
          </>
        )}
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
  );
}

/** Copies a running cloud browser's cookies into a Masq profile. */
export function CloudCookiesSheet({ id }: { id: string }) {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const [profile, setProfile] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = app.profiles.find((p) => p.id === profile);
  const copy = () => {
    if (!chosen) return;
    setBusy(true);
    void app.cloud.cookiesToProfile(id, chosen.id, chosen.name).then(dismiss);
  };
  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title="Copy cookies to a profile"
        message="The cloud browser's cookies go into a Masq profile, beside the ones it has: its sign-ins carry over to this computer."
        width={480}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={copy} disabled={!chosen || busy}>
              {busy ? "Copying…" : "Copy Cookies"}
            </Button>
          </>
        }
      >
        <Row label="Profile">
          <Dropdown<string | null>
            title="Profile"
            value={profile}
            onChange={setProfile}
            current={chosen?.name ?? "Choose a profile"}
            width={280}
            options={[{ value: null, label: "Choose a profile" }, ...app.profiles.map((p) => ({ value: p.id as string | null, label: p.name }))]}
          />
        </Row>
      </SheetLayout>
    </Sheet>
  );
}

/** Makes a cloud login, or adds to one: cookies from a Masq profile or a cookie file. */
export function CloudLoginSheet({ name: existing }: { name?: string }) {
  useStore();
  const app = useApp();
  const cloud = app.cloud;
  const dismiss = useDismiss();
  const [name, setName] = useState(existing ?? "");
  const [from, setFrom] = useState<"profile" | "file">("profile");
  const [profile, setProfile] = useState<string | null>(null);
  const [file, setFile] = useState<string | undefined>(undefined);
  const [sites, setSites] = useState("");
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const chosen = app.profiles.find((p) => p.id === profile);
  const ready = name.trim() !== "" && (from === "profile" ? chosen !== undefined : file !== undefined);
  const copy = () => {
    setBusy(true);
    setError(undefined);
    const list = sites.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    void cloud.importCookies(name.trim(), from === "profile" ? { profile_id: chosen?.id } : { file }, list, replace).then(dismiss, (e) => {
      setError(errorText(e));
      setBusy(false);
    });
  };
  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title={existing ? `Copy cookies into “${existing}”` : "New cloud login"}
        message="Copy sign-ins to Clearcote, so a cloud browser that uses this login starts signed in."
        width={540}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={copy} disabled={!ready || busy}>
              {busy ? "Copying…" : "Copy Cookies"}
            </Button>
          </>
        }
      >
        {!existing && (
          <Row label="Name">
            <Input value={name} onChange={(v) => setName(v.replace(/[^A-Za-z0-9._-]/g, "-"))} prompt="shop-a" aria-label="Name" width={300} />
          </Row>
        )}
        <Segmented
          aria-label="Copy from"
          value={from}
          onChange={setFrom}
          options={[
            { value: "profile", label: "From a Masq profile" },
            { value: "file", label: "From a cookie file" },
          ]}
        />
        {from === "profile" ? (
          <Row label="Profile">
            <Dropdown<string | null>
              title="Profile"
              value={profile}
              onChange={setProfile}
              current={chosen?.name ?? "Choose a profile"}
              width={300}
              options={[{ value: null, label: "Choose a profile" }, ...app.profiles.map((p) => ({ value: p.id as string | null, label: p.name }))]}
            />
          </Row>
        ) : (
          <Row label="File">
            <Button
              onClick={() =>
                void askOpenPaths({ types: ["json", "txt"] }).then((paths) => {
                  if (paths[0]) setFile(paths[0]);
                })
              }
            >
              Choose File…
            </Button>
            <span className="cl-hint cl-ellipsis" title={file}>
              {file ? file.split(/[\\/]/).pop() : "JSON (Playwright, EditThisCookie) or cookies.txt"}
            </span>
          </Row>
        )}
        <StackedField title="Only these sites" hint="Separate with commas: example.com also covers its subdomains. Empty: every cookie.">
          <Input value={sites} onChange={setSites} prompt="example.com, accounts.example.com" aria-label="Sites" />
        </StackedField>
        {existing && (
          <Switch checked={replace} onChange={setReplace}>
            Replace what it has
            <span>Otherwise the cookies are added to the ones it keeps.</span>
          </Switch>
        )}
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
  );
}

const NO_SECRET: CloudSecret = { name: "", kind: "value", value: "", sites: "" };

/** Starts an agent run: what to do, where, what to bring back, the secrets it may type, and whether to ask for help. */
export function NewCloudRunSheet() {
  useStore();
  const app = useApp();
  const cloud = app.cloud;
  const dismiss = useDismiss();
  const logins = useCloudLogins();
  const [task, setTask] = useState("");
  const [url, setUrl] = useState("");
  const [fields, setFields] = useState<AnswerField[]>([]);
  const [many, setMany] = useState(false);
  const [rawSchema, setRawSchema] = useState<string | undefined>(undefined);
  const [secrets, setSecrets] = useState<CloudSecret[]>([]);
  const [askMe, setAskMe] = useState(true);
  const [record, setRecord] = useState(false);
  const [maxSteps, setMaxSteps] = useState("");
  const [country, setCountry] = useState("");
  const [login, setLogin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const start = () => {
    setBusy(true);
    setError(undefined);
    const steps = maxSteps.trim() === "" ? null : Number(maxSteps);
    void cloud
      .createRun({ task: task.trim(), url: url.trim(), schema: rawSchema ?? schemaOf(fields, many), secrets, max_steps: steps !== null && Number.isFinite(steps) ? Math.round(steps) : null,
        ask_me: askMe, record, country, login })
      .then(dismiss, (e) => {
        setError(errorText(e));
        setBusy(false);
      });
  };
  const setField = (i: number, f: Partial<AnswerField>) => setFields((all) => all.map((x, j) => (j === i ? { ...x, ...f } : x)));
  const setSecret = (i: number, s: Partial<CloudSecret>) => setSecrets((all) => all.map((x, j) => (j === i ? { ...x, ...s } : x)));
  const kinds: { value: AnswerField["kind"]; label: string }[] = [
    { value: "text", label: "Text" }, { value: "number", label: "Number" }, { value: "yesno", label: "Yes or no" }, { value: "list", label: "List of text" },
  ];

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title="New agent run"
        message="An AI agent does this in a cloud browser and brings back the answer."
        width={620}
        actions={
          <>
            <span className="cl-sheet-cost">Billed for data and the AI's work</span>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" onClick={start} disabled={busy || task.trim() === ""}>
              {busy ? "Starting…" : "Start Run"}
            </Button>
          </>
        }
      >
        <StackedField title="What to do" hint="In your own words. Write {{name}} where a secret below goes: the AI never sees its value.">
          <TextArea value={task} onChange={setTask} minHeight={90} aria-label="What to do" placeholder="Sign in as {{user}} with {{password}}, open Billing and read the plan name and the next invoice date." />
        </StackedField>
        <Row label="Starts at">
          <Input value={url} onChange={setUrl} prompt="https://example.com (optional)" aria-label="Start page" width={320} />
        </Row>

        <SheetGroup title="What to bring back">
          {rawSchema === undefined ? (
            <>
              {fields.map((f, i) => (
                <div key={i} className="cl-fieldrow">
                  <Input value={f.name} onChange={(v) => setField(i, { name: v.replace(/\s+/g, "_") })} prompt="field name" aria-label="Field name" width={200} />
                  <Dropdown<AnswerField["kind"]> title="Kind" value={f.kind} onChange={(k) => setField(i, { kind: k })} current={kinds.find((k) => k.value === f.kind)?.label ?? ""} width={140} options={kinds} />
                  <button type="button" className="cl-remove" aria-label="Remove the field" title="Remove" onClick={() => setFields((all) => all.filter((_, j) => j !== i))}>
                    <Icon name="minus.circle" size={13} />
                  </button>
                </div>
              ))}
              <div className="cl-fieldrow">
                <Button small icon="plus" onClick={() => setFields((all) => [...all, { name: "", kind: "text" }])}>
                  Add a Field
                </Button>
                {fields.length > 0 && (
                  <Check checked={many} onChange={setMany}>
                    A list of these (one per item found)
                  </Check>
                )}
                <Spacer />
                <Button kind="textLink" onClick={() => setRawSchema(schemaOf(fields, many) || '{"type":"object","properties":{}}')}>
                  Write JSON Schema
                </Button>
              </div>
              {fields.length === 0 && <span className="cl-hint">No fields: the agent answers in its own words.</span>}
            </>
          ) : (
            <>
              <TextArea value={rawSchema} onChange={setRawSchema} mono minHeight={100} aria-label="JSON Schema" />
              <div className="cl-fieldrow">
                <Spacer />
                <Button kind="textLink" onClick={() => setRawSchema(undefined)}>
                  Use Fields Instead
                </Button>
              </div>
            </>
          )}
        </SheetGroup>

        <SheetGroup title="Secrets">
          {secrets.map((s, i) => (
            <div key={i} className="cl-fieldrow">
              <Input value={s.name} onChange={(v) => setSecret(i, { name: v.replace(/[^A-Za-z0-9_]/g, "_") })} prompt="name" aria-label="Secret name" width={110} />
              <Dropdown<CloudSecret["kind"]> title="Kind" value={s.kind} onChange={(k) => setSecret(i, { kind: k })} current={s.kind === "totp" ? "2FA key" : "Value"} width={100}
                options={[{ value: "value", label: "Value" }, { value: "totp", label: "2FA key" }]} />
              <Input value={s.value} onChange={(v) => setSecret(i, { value: v })} type="password" prompt={s.kind === "totp" ? "Base32 key" : "Value"} aria-label="Secret value" width={150} />
              <Input value={s.sites} onChange={(v) => setSecret(i, { sites: v })} prompt="Only on (sites)" aria-label="Sites it may be typed on" width={130} />
              <button type="button" className="cl-remove" aria-label="Remove the secret" title="Remove" onClick={() => setSecrets((all) => all.filter((_, j) => j !== i))}>
                <Icon name="minus.circle" size={13} />
              </button>
            </div>
          ))}
          <div className="cl-fieldrow">
            <Button small icon="plus" onClick={() => setSecrets((all) => [...all, { ...NO_SECRET }])} disabled={secrets.length >= 20}>
              Add a Secret
            </Button>
            <span className="cl-hint">Typed only on their sites (the start page's, unless you say). A 2FA key makes the six-digit codes.</span>
          </div>
        </SheetGroup>

        <SheetGroup title="How it runs">
          <Switch checked={askMe} onChange={setAskMe}>
            Ask me when it's stuck
            <span>It stops and waits for you to take control (a sign-in, a code), then goes on.</span>
          </Switch>
          <Switch checked={record} onChange={setRecord}>
            Record a video
          </Switch>
          <Row label="Country">
            <Dropdown<string>
              title="Country"
              value={country}
              onChange={setCountry}
              current={country === "" ? "Any country" : `${countryFlag(country)} ${countryName(country)}`}
              width={240}
              options={[{ value: "", label: "Any country" }, ...[...CLOUD_COUNTRIES].sort((x, y) => countryName(x).localeCompare(countryName(y))).map((c) => ({ value: c, label: `${countryFlag(c)} ${countryName(c)}` }))]}
            />
          </Row>
          <Row label="Cloud login">
            <Dropdown<string>
              title="Cloud login"
              value={login}
              onChange={setLogin}
              current={login || "None"}
              width={240}
              options={[{ value: "", label: "None" }, ...logins.map((l) => ({ value: l.name, label: l.name }))]}
            />
          </Row>
          <Row label="Most steps">
            <Input value={maxSteps} onChange={(v) => setMaxSteps(v.replace(/[^0-9]/g, ""))} prompt="40" aria-label="Most steps" width={80} />
            <span className="cl-hint">1–100; it stops there</span>
          </Row>
        </SheetGroup>
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
  );
}

/** A number typed as text: what is typed stays as typed ("0." on the way to "0.5") while the number it reads as is
 *  handed on. Empty is null. */
function NumberText({ value, onChange, prompt, label, decimals }: { value: number | null; onChange: (n: number | null) => void; prompt: string; label: string; decimals: boolean }) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const read = (t: string): number | null | undefined => {
    const s = t.trim().replace(",", ".");
    if (s === "") return null;
    const n = Number(s);
    return Number.isFinite(n) ? (decimals ? n : Math.round(n)) : undefined;
  };
  // Changed from outside (a choice reset it): shown as it is now.
  if (read(text) !== value && !(value === null && text.trim() === "")) {
    const shown = value === null ? "" : String(value);
    if (shown !== text) setText(shown);
  }
  return (
    <Input
      value={text}
      onChange={(v) => {
        const n = read(v);
        if (n === undefined) return;
        setText(v);
        onChange(n);
      }}
      prompt={prompt}
      aria-label={label}
      width={120}
    />
  );
}
