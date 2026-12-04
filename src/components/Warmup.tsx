import { useState } from "react";
import { CirclePause, CirclePlay, Flame, RotateCcw, Square, StepForward } from "lucide-react";
import { Profile, Warmup, warmupApi, WarmupLogEntry, WarmupSession } from "../api";
import { Button, Group as Block, Notice, Row, StringList } from "./ui";

export const DAY_CHOICES = [3, 5, 7];

const STATE_LABEL = { active: "Warming up", paused: "Paused", done: "Finished", stopped: "Stopped" } as const;
const SESSION_LABEL = { pending: "Planned", running: "Running now", done: "Done", missed: "Skipped", failed: "Didn't finish" } as const;
const LOG_LABEL: Record<string, string> = {
  plan: "Planned", start: "Session started", consent: "Accepted cookies", done: "Session ended", search: "Searched", visit: "Visited", read: "Read",
  video: "Watched", revisit: "Returned to", target: "Visited (logged out)", refused: "Refused by site", challenge: "Skipped a bot check",
  ip: "IP changed", error: "Problem",
};

function fmt(iso: string, timeZone?: string, withDay = true) {
  try {
    return new Intl.DateTimeFormat(undefined, { timeZone, weekday: withDay ? "short" : undefined, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString();
  }
}

function host(url?: string) {
  try { return url ? new URL(url).hostname.replace(/^www\./, "") : ""; } catch { return url ?? ""; }
}

/** Options for starting a warm-up; shared by the profile tab and the bulk dialog. */
export function WarmupOptions({ days, setDays, targets, setTargets }: {
  days: number; setDays: (d: number) => void; targets: string[]; setTargets: (t: string[]) => void;
}) {
  return (
    <>
      <Row label="Length" hint="Sessions happen at the profile's local hours, 1 to 3 a day, with the odd day off.">
        <div className="flex rounded-[7px] border border-rule bg-ink/50 p-0.5" role="radiogroup" aria-label="Warm-up length">
          {DAY_CHOICES.map((d) => (
            <button key={d} type="button" role="radio" aria-checked={days === d} onClick={() => setDays(d)}
              className={`rounded-[5px] px-3 py-1 text-base whitespace-nowrap ${days === d ? "bg-raised-hi text-text" : "text-muted hover:text-soft"}`}>{d} days</button>
          ))}
        </div>
      </Row>
      <Row label="Sites to visit" layout="stack" hint="Optional. Visited logged out from day 3, for example the platform you'll use the profile on.">
        <StringList values={targets} onChange={setTargets} placeholder="https://example.com" addLabel="Add site" />
      </Row>
    </>
  );
}

export function RulesNote() {
  return (
    <p className="px-1 text-sm leading-relaxed text-muted">
      Warm-up browses like a person: it searches local trending topics, reads articles at a natural pace, watches some
      videos and comes back to sites it saw before. It never solves CAPTCHAs or bot checks (it leaves those sites), never
      clicks ads, and never logs in, signs up, fills in forms or buys anything.
    </p>
  );
}

export default function WarmupTab({ profile, warmup, notify }: { profile: Profile; warmup: Warmup | null; notify: (m: string, e?: boolean) => void }) {
  const [days, setDays] = useState(5);
  const [targets, setTargets] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try { await fn(); if (done) notify(done); } catch (e) { notify(String(e), true); } finally { setBusy(false); }
  };

  const start = () => act(async () => {
    if (warmup) await warmupApi.remove(profile.id);
    const errors = await warmupApi.start([profile.id], days, targets);
    if (errors.length) throw new Error(errors[0][1]);
  }, "Warm-up planned");

  if (!warmup) {
    return (
      <>
        <Block title="Warm up this profile" description="Builds ordinary browsing history and cookies over a few days, so the profile doesn't look brand new.">
          <WarmupOptions days={days} setDays={setDays} targets={targets} setTargets={setTargets} />
          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <span className="text-sm text-muted">{profile.proxy.trim() ? "Uses this profile's proxy, time zone and language." : "No proxy set: the warm-up uses your own IP."}</span>
            <Button kind="primary" onClick={start} disabled={busy}><Flame size={14} /> {busy ? "Planning…" : "Start warm-up"}</Button>
          </div>
        </Block>
        <RulesNote />
      </>
    );
  }

  const done = warmup.sessions.filter((s) => s.state === "done").length;
  const next = warmup.sessions.find((s) => s.state === "pending" || s.state === "running");
  const lastDay = Math.max(...warmup.sessions.map((s) => s.day));
  const today = next?.day ?? lastDay;
  const p = warmup.persona;
  const open = warmup.state === "active" || warmup.state === "paused";
  const running = next?.state === "running";
  const pct = Math.round((warmup.sessions.filter((s) => s.state !== "pending" && s.state !== "running").length / warmup.sessions.length) * 100);

  return (
    <>
      <section className="mb-8 rounded-[10px] border border-rule bg-slate">
        <div className="flex items-start justify-between gap-4 px-4 pt-4">
          <div>
            <div className="flex items-center gap-2">
              <Flame size={15} className={warmup.state === "active" ? "text-foil" : "text-muted"} />
              <h3 className="text-lg font-semibold">{running ? "Session running now" : STATE_LABEL[warmup.state]}</h3>
            </div>
            <p className="mt-1 text-base text-soft">
              {open ? `Day ${today} of ${warmup.days}. ${done} of ${warmup.sessions.length} sessions done.` : `${done} of ${warmup.sessions.length} sessions done.`}
            </p>
            <p className="mt-0.5 text-sm text-muted">
              {warmup.timezone} time, {warmup.locale}{warmup.ip ? `, exit IP ${warmup.ip}` : ""}.
              {p.wpm ? ` Reads about ${p.wpm} words a minute, mostly ${p.chronotype === "evening" ? "in the evening" : p.chronotype === "morning" ? "in the morning" : "during the day"}.` : ""}
            </p>
          </div>
          <div className="flex shrink-0 gap-1.5">
            {warmup.state === "active" && !running && next && (
              <Button size="sm" onClick={() => act(() => warmupApi.runNow(profile.id), "The next session starts in a few seconds")} disabled={busy}>
                <StepForward size={13} /> Run next now
              </Button>
            )}
            {warmup.state === "active" && <Button size="sm" onClick={() => act(() => warmupApi.pause(profile.id))} disabled={busy}><CirclePause size={13} /> Pause</Button>}
            {warmup.state === "paused" && <Button size="sm" onClick={() => act(() => warmupApi.resume(profile.id))} disabled={busy}><CirclePlay size={13} /> Resume</Button>}
            {open && <Button size="sm" kind="ghost" className="text-stop hover:text-stop" onClick={() => act(() => warmupApi.stop(profile.id), "Warm-up stopped")} disabled={busy}><Square size={12} /> Stop</Button>}
          </div>
        </div>
        <div className="mx-4 mt-3 mb-4 h-1.5 overflow-hidden rounded-full bg-ink/70" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Warm-up progress">
          <div className="h-full rounded-full bg-foil transition-[width] duration-500" style={{ width: `${pct}%` }} />
        </div>
        {next && warmup.state === "active" && !running && (
          <div className="border-t border-rule/70 px-4 py-3 text-base">
            Next session {fmt(next.at, warmup.timezone)} their time ({fmt(next.at)} yours), about {Math.round(next.minutes)} minutes.
            {next.note && <span className="text-muted"> {capitalize(next.note)}.</span>}
          </div>
        )}
        {warmup.reason && warmup.state === "paused" && <div className="border-t border-rule/70 px-4 py-3"><Notice tone="caution">{warmup.reason}</Notice></div>}
        {warmup.state === "done" && (
          <div className="border-t border-rule/70 px-4 py-3"><Notice tone="success">Finished. The profile is tagged “Warmed”.</Notice></div>
        )}
        {!open && (
          <div className="flex items-center justify-between gap-4 border-t border-rule/70 px-4 py-3">
            <span className="text-sm text-muted">Warm up again with a new schedule.</span>
            <Button size="sm" onClick={() => act(() => warmupApi.remove(profile.id))} disabled={busy}><RotateCcw size={13} /> New warm-up</Button>
          </div>
        )}
      </section>

      <Block title="Schedule" description={`Times in ${warmup.timezone}.`}>
        <ol className="divide-y divide-rule/60">
          {warmup.sessions.map((s, i) => <SessionRow key={i} s={s} tz={warmup.timezone} />)}
        </ol>
      </Block>

      <Block title="Activity" description={warmup.log.length ? "Most recent first." : "Appears once the first session runs."}>
        <ul className="max-h-[420px] divide-y divide-rule/60 overflow-y-auto">
          {[...warmup.log].reverse().slice(0, 150).map((e, i) => <LogRow key={i} e={e} />)}
          {!warmup.log.length && <li className="px-4 py-3 text-sm text-muted">Nothing yet.</li>}
        </ul>
      </Block>
    </>
  );
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function SessionRow({ s, tz }: { s: WarmupSession; tz: string }) {
  const tone = s.state === "done" ? "text-go" : s.state === "running" ? "text-foil" : s.state === "failed" ? "text-stop" : s.state === "missed" ? "text-faint" : "text-soft";
  return (
    <li className="flex items-center gap-4 px-4 py-2 text-base">
      <span className="w-12 text-sm text-muted">Day {s.day}</span>
      <span className="w-[110px]">{fmt(s.at, tz)}</span>
      <span className="w-16 text-muted">{Math.round(s.minutes)} min</span>
      <span className={`w-[100px] ${tone}`}>{SESSION_LABEL[s.state]}</span>
      <span className="min-w-0 flex-1 truncate text-sm text-muted" title={s.note ?? undefined}>{s.note ? capitalize(s.note) : ""}</span>
    </li>
  );
}

function LogRow({ e }: { e: WarmupLogEntry }) {
  const bad = ["refused", "challenge", "error", "ip"].includes(e.kind);
  const what = e.title || e.detail || host(e.url);
  return (
    <li className="flex items-baseline gap-3 px-4 py-2">
      <span className="w-[46px] shrink-0 text-sm text-faint">{fmt(e.t, undefined, false)}</span>
      <span className={`w-[150px] shrink-0 text-sm ${bad ? "text-caution" : "text-muted"}`}>{LOG_LABEL[e.kind] ?? capitalize(e.kind)}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-base text-text" title={what}>{what}</span>
        {(e.url && e.title) || (e.detail && e.title) ? (
          <span className="block truncate text-sm text-muted" title={e.url}>{[host(e.url), e.title && e.detail].filter(Boolean).join(", ")}</span>
        ) : null}
      </span>
    </li>
  );
}
