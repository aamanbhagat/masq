// Port of MasqUI/Warmup.swift: a profile's Warm-up tab (start one, or follow the one that's planned), the options it
// shares with the sheet for several profiles, and that sheet.
import { useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { useDismiss } from "./Sheets";
import { CoreError } from "../backend";
import { errorText, parseDate, plural } from "../kit/format";
import { warmupIsOpen, warmupNext, warmupSessionStateLabel, warmupStateLabel, type Profile, type Warmup, type WarmupSessionState } from "../kit/models";
import { Button, ControlSize, Disabled, Explained, Icon, InlineNotice, Panel, Paint, Row, Segmented, Sheet, SheetLayout, Spacer, StringListEditor, numbered } from "../ui";
import "./Warmup.css";

const warmupRules =
  "Warm-up browses like a person: it searches local trending topics, reads articles at a natural pace, watches some videos and comes back to sites it saw before. It never solves CAPTCHAs or bot checks (it leaves those sites), never clicks ads, and never logs in, signs up, fills in forms or buys anything.";

const logLabels: Record<string, string> = {
  plan: "Planned",
  start: "Session started",
  consent: "Accepted cookies",
  done: "Session ended",
  search: "Searched",
  visit: "Visited",
  read: "Read",
  video: "Watched",
  revisit: "Returned to",
  target: "Visited (logged out)",
  refused: "Refused by site",
  challenge: "Skipped a bot check",
  ip: "IP changed",
  error: "Problem",
};

/** A time in a profile's own time zone (or this computer's): `Tue 9:30 AM`. */
function timeText(iso: string, zone?: string, day = true): string {
  const date = parseDate(iso);
  if (!date) return iso;
  const options: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
  if (day) options.weekday = "short";
  if (zone) {
    try {
      return new Intl.DateTimeFormat(undefined, { ...options, timeZone: zone }).format(date);
    } catch {
      // Not a time zone this computer knows: its own, as Swift does when TimeZone(identifier:) is nil.
    }
  }
  return new Intl.DateTimeFormat(undefined, options).format(date);
}

function host(url: string | null | undefined): string {
  if (url == null) return "";
  let h = url;
  try {
    h = new URL(url).hostname || url;
  } catch {
    h = url;
  }
  return h.startsWith("www.") ? h.slice(4) : h;
}

function capitalized(s: string): string {
  return s.slice(0, 1).toUpperCase() + s.slice(1);
}

/** How long a warm-up lasts and which sites it should visit; shared by the profile's tab and the sheet for several
 *  profiles. Swift's two bindings are a value and its setter each. */
export function WarmupOptions({
  days,
  onDaysChange,
  targets,
  onTargetsChange,
}: {
  days: number;
  onDaysChange: (days: number) => void;
  targets: string[];
  onTargetsChange: (targets: string[]) => void;
}) {
  return (
    <>
      <Panel>
        <Row label={<Explained title="Length" hint="Sessions happen at the profile's local hours, 1 to 3 a day, with the odd day off." />}>
          <Segmented value={days} onChange={onDaysChange} options={[3, 5, 7].map((d) => ({ value: d, label: `${d} days` }))} width={220} aria-label="Length" />
        </Row>
      </Panel>
      <Panel title="Sites to visit" note="Optional. Visited logged out from day 3, for example the platform you'll use the profile on.">
        <StringListEditor values={targets} onChange={onTargetsChange} placeholder="https://example.com" addLabel="Add Site" />
      </Panel>
    </>
  );
}

function tone(state: WarmupSessionState): string {
  switch (state) {
    case "done": return Paint.good;
    case "running": return Paint.accentText;
    case "failed": return Paint.bad;
    case "missed": return Paint.text3;
    case "pending": return Paint.text;
  }
}

function persona(w: Warmup): string {
  let text = `${w.timezone} time, ${w.locale}${w.ip != null ? `, exit IP ${w.ip}` : ""}.`;
  const wpm = w.persona.wpm;
  if (wpm != null && wpm > 0) {
    const when = w.persona.chronotype === "evening" ? "in the evening" : w.persona.chronotype === "morning" ? "in the morning" : "during the day";
    text += ` Reads about ${Math.round(wpm)} words a minute, mostly ${when}.`;
  }
  return text;
}

/** A profile's Warm-up tab: start one, or follow the one that's planned. */
export function WarmupTab({ profile, warmup }: { profile: Profile; warmup?: Warmup }) {
  useStore();
  const app = useApp();
  const [days, setDays] = useState(5);
  const [targets, setTargets] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const act = (done: string | undefined, work: () => Promise<void>) => {
    setBusy(true);
    void (async () => {
      if ((await app.attempt(work)) && done !== undefined) app.notify(done);
      setBusy(false);
    })();
  };

  const start = () => {
    act("Warm-up planned", async () => {
      if (warmup !== undefined) await app.api.warmupDelete(profile.id);
      const failed = (await app.api.warmupStart([profile.id], days, targets))[0];
      if (failed !== undefined) throw new CoreError(failed.error);
    });
  };

  // The plan fixes the exit IP, time zone and language of the profile as saved: edits not saved yet would be left out.
  const unsaved = app.draft?.id === profile.id && app.draft?.isDirty === true;

  if (warmup !== undefined) return <Following w={warmup} id={profile.id} busy={busy} act={act} />;
  return (
    <>
      <WarmupOptions days={days} onDaysChange={setDays} targets={targets} onTargetsChange={setTargets} />
      <Panel footer={`Builds ordinary browsing history and cookies over a few days, so the profile doesn't look brand new. ${warmupRules}`}>
        <Row
          label={
            <>
              {"Warm up this profile"}
              {unsaved
                ? "Save your changes first: the warm-up uses the profile as saved."
                : profile.proxy.trim() === ""
                  ? "No proxy set: the warm-up uses your own IP."
                  : "Uses this profile's proxy, time zone and language."}
            </>
          }
        >
          <Button kind="primary" icon="flame" onClick={start} disabled={busy || unsaved} title={unsaved ? "Save your changes first" : "Plan the warm-up and start it"}>
            {busy ? "Planning…" : "Start Warm-up"}
          </Button>
        </Row>
      </Panel>
    </>
  );
}

/** WarmupTab's `following(_:)`: the warm-up that's planned, its schedule and what it did. */
function Following({ w, id, busy, act }: { w: Warmup; id: string; busy: boolean; act: (done: string | undefined, work: () => Promise<void>) => void }) {
  const app = useApp();
  const done = w.sessions.filter((s) => s.state === "done").length;
  const over = w.sessions.filter((s) => s.state !== "pending" && s.state !== "running").length;
  const next = warmupNext(w);
  const running = next?.state === "running";
  const open = warmupIsOpen(w);
  const dayNow = next?.day ?? (w.sessions.length > 0 ? Math.max(...w.sessions.map((s) => s.day)) : w.days);

  return (
    <>
      <Panel>
        <div className="warmup-head">
          <ControlSize small>
            <Disabled when={busy} className="warmup-bar">
              <span style={{ color: w.state === "active" ? Paint.warn : Paint.text3 }}>
                <Icon name="flame.fill" />
              </span>
              <span className="warmup-title">{running ? "Session running now" : warmupStateLabel(w.state)}</span>
              <Spacer />
              {w.state === "active" && !running && next !== undefined && (
                <Button icon="forward.end" onClick={() => act("The next session starts within half a minute", () => app.api.warmupRunNow(id))}>
                  Run Next Now
                </Button>
              )}
              {w.state === "active" && (
                <Button icon="pause" onClick={() => act(undefined, () => app.api.warmupPause(id))}>
                  Pause
                </Button>
              )}
              {w.state === "paused" && (
                <Button icon="play" onClick={() => act(undefined, () => app.api.warmupResume(id))}>
                  Resume
                </Button>
              )}
              {open && (
                <Button icon="stop" destructive onClick={() => act("Warm-up stopped", () => app.api.warmupStop(id))}>
                  Stop
                </Button>
              )}
            </Disabled>
          </ControlSize>
          <div>{open ? `Day ${dayNow} of ${w.days}. ${done} of ${w.sessions.length} sessions done.` : `${done} of ${w.sessions.length} sessions done.`}</div>
          <div className="warmup-callout">{persona(w)}</div>
          <div
            className="warmup-progress"
            role="progressbar"
            aria-label="Warm-up progress"
            aria-valuemin={0}
            aria-valuemax={w.sessions.length}
            aria-valuenow={over}
            aria-valuetext={`${over} of ${w.sessions.length} sessions`}
          >
            <div
              className="warmup-progress-fill"
              style={{ width: `${(100 * over) / Math.max(1, w.sessions.length)}%`, background: w.state === "active" ? Paint.warn : Paint.text3 }}
            />
          </div>
        </div>
        {next !== undefined && w.state === "active" && !running && (
          <div>
            {`Next session ${timeText(next.at, w.timezone)} their time (${timeText(next.at)} yours), about ${Math.round(next.minutes)} minutes.${next.note != null ? ` ${capitalized(next.note)}.` : ""}`}
          </div>
        )}
        {w.reason != null && w.state === "paused" && <InlineNotice tone="caution" text={w.reason} />}
        {w.state === "done" && <InlineNotice tone="success" text="Finished. The profile is tagged “Warmed”." />}
        {!open && (
          <Row label="Warm up again with a new schedule.">
            <Button icon="arrow.counterclockwise" disabled={busy} onClick={() => act(undefined, () => app.api.warmupDelete(id))}>
              New Warm-up
            </Button>
          </Row>
        )}
      </Panel>

      <Panel title="Schedule" note={`Times in ${w.timezone}.`}>
        {numbered(w.sessions).map(({ id: rowId, value: s }) => (
          <div key={rowId} className="warmup-session">
            <span style={{ color: Paint.text2, width: 46 }}>Day {s.day}</span>
            <span style={{ width: 96 }}>{timeText(s.at, w.timezone)}</span>
            <span style={{ color: Paint.text2, width: 52 }}>{Math.round(s.minutes)} min</span>
            <span style={{ color: tone(s.state), width: 96 }}>{warmupSessionStateLabel(s.state)}</span>
            <span className="warmup-callout warmup-oneline" title={s.note ?? ""}>
              {s.note != null ? capitalized(s.note) : ""}
            </span>
          </div>
        ))}
      </Panel>

      <Panel title="Activity" note={w.log.length === 0 ? "Appears once the first session runs." : "Most recent first."}>
        {w.log.length === 0 && <span style={{ color: Paint.text2 }}>Nothing yet.</span>}
        {numbered(w.log.slice().reverse().slice(0, 150)).map(({ id: rowId, value: e }) => {
          const what = [e.title, e.detail].find((t): t is string => t != null && t !== "") ?? host(e.url);
          const bad = ["refused", "challenge", "error", "ip"].includes(e.kind);
          const more = e.title != null && e.title !== "" && (e.url != null || (e.detail != null && e.detail !== ""));
          return (
            <div key={rowId} className="warmup-entry">
              <span className="warmup-callout" style={{ color: Paint.text3, width: 64 }}>
                {timeText(e.t, undefined, false)}
              </span>
              <span className="warmup-callout" style={{ color: bad ? Paint.warn : Paint.text2, width: 130 }}>
                {logLabels[e.kind] ?? capitalized(e.kind)}
              </span>
              <div className="warmup-entry-what">
                <span className="warmup-oneline" title={what}>
                  {what}
                </span>
                {more && <span className="warmup-callout warmup-oneline">{[host(e.url), e.detail ?? ""].filter((t) => t !== "").join(", ")}</span>}
              </div>
            </div>
          );
        })}
      </Panel>
    </>
  );
}

/** Starts a warm-up for several profiles at once. */
export function BulkWarmupSheet({ profiles }: { profiles: Profile[] }) {
  useStore();
  const app = useApp();
  const [days, setDays] = useState(5);
  const [targets, setTargets] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const dismiss = useDismiss();

  const start = () => {
    setBusy(true);
    void (async () => {
      try {
        const errors = await app.api.warmupStart(
          profiles.map((p) => p.id),
          days,
          targets,
        );
        const ok = profiles.length - errors.length;
        const lines = [...(ok > 0 ? [`Planned warm-ups for ${plural(ok, "profile")}.`] : []), ...errors.map((e) => `${app.name(e.id)}: ${e.error}`)];
        app.notify(lines.join("\n"), errors.length > 0);
        dismiss();
      } catch (e) {
        app.notify(errorText(e), true);
        setBusy(false);
      }
    })();
  };

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title={`Warm up ${plural(profiles.length, "profile")}`}
        message="Each gets its own schedule in its own local time, and uses a license key only while a session runs."
        width={540}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={start} disabled={busy}>
              {busy ? "Planning…" : "Start Warm-ups"}
            </Button>
          </>
        }
      >
        <WarmupOptions days={days} onDaysChange={setDays} targets={targets} onTargetsChange={setTargets} />
        <div className="warmup-callout">{warmupRules}</div>
      </SheetLayout>
    </Sheet>
  );
}
