// A profile's Warm-up tab (start one, or follow the one that's planned: who the profile is, what it has built, its
// schedule and what it did), the options it shares with the sheet for several profiles, and that sheet.
import { Fragment, useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { useDismiss } from "./Sheets";
import { CoreError } from "../backend";
import { errorText, parseDate, plural } from "../kit/format";
import {
  SOCIAL_SITES, socialName, warmupGmailHeld, warmupInUpkeep, warmupIsOpen, warmupNext, warmupSessionStateLabel, warmupStateLabel,
  type Profile, type Warmup, type WarmupGoal, type WarmupSessionState, type WarmupSocial,
} from "../kit/models";
import {
  Button, Chip, ControlSize, Disabled, Explained, Icon, InlineNotice, Knob, Panel, Paint, Pill, Row, Segmented, Sheet, SheetLayout, Spacer,
  StringListEditor, numbered,
} from "../ui";
import { PersonaPicker, WarmupPersona } from "./Personas";
import "./Warmup.css";

const warmupRules =
  "Warm-up browses as someone living where the profile's proxy exits does: it reads that country's news sites and keeps going back to its favourites, looks things up in the local language, watches music from the local chart, looks round local shops and reads Wikipedia, all at a natural pace. It never solves CAPTCHAs or bot checks (it leaves those sites), never clicks ads, never logs in, signs up, fills in forms or buys anything, and stays away from adult and gambling pages.";

const socialRules =
  "Sign in to each account in this profile yourself first: Masq never signs in. Each session spends a few minutes on one to three of them, more as the days go on: it scrolls the feed, watches videos, opens a post now and then and comes back, and sometimes searches. It never likes, follows, comments, shares, saves, posts or sends messages or requests, and stops at a sign-in page or an identity check. Gmail: it opens the inbox, reads a mail or two (unread first) and goes back; it never sends, replies, deletes, archives or opens a link in a mail. With Gmail, any new network pauses the warm-up, and at most 2 Gmail accounts warm up at the same time.";

const logLabels: Record<string, string> = {
  plan: "Planned",
  start: "Session started",
  consent: "Accepted cookies",
  popup: "Closed a pop-up",
  done: "Session ended",
  search: "Searched",
  visit: "Visited",
  home: "Went to a regular site",
  link: "Followed a link",
  tab: "Opened in a tab",
  read: "Read",
  shop: "Looked round a shop",
  video: "Watched",
  revisit: "Returned to",
  target: "Visited (logged out)",
  hobby: "Visited an interest site",
  pack_drop: "Left out a site",
  social: "Used a social account",
  social_out: "Signed out",
  social_check: "Identity check",
  gmail_disabled: "Account disabled",
  homes: "Chose regular sites",
  thin: "No local list",
  warmed: "Warmed",
  refused: "Refused by site",
  challenge: "Skipped a bot check",
  ip: "IP changed",
  new_ip: "New IP",
  error: "Problem",
};

const interestLabels: Record<string, string> = {
  nation: "local news",
  world: "world news",
  business: "business",
  technology: "technology",
  entertainment: "entertainment",
  sports: "sport",
  science: "science",
  health: "health",
  cooking: "cooking",
  travel: "travel",
  games: "games",
  cars: "cars",
  fashion: "fashion",
};

const engineLabels: Record<string, string> = {
  google: "Google",
  bing: "Bing",
  duckduckgo: "DuckDuckGo",
  yandex: "Yandex",
  naver: "Naver",
  seznam: "Seznam",
  yahoo_jp: "Yahoo! JAPAN",
};

const cookieLabels: Record<string, string> = {
  search: "Search",
  video: "Video",
  advertising: "Advertising",
  social: "Social",
  shopping: "Shopping",
};

const goalLabels: Record<string, string> = {
  days: "Days browsed",
  span: "Days since first visit",
  sites: "Sites",
  returns: "Return visits",
  searches: "Searches answered",
};

/** A time in a profile's own time zone (or this computer's): `Tue 8 Dec, 9:30 AM`. */
function timeText(iso: string, zone?: string, day = true): string {
  const date = parseDate(iso);
  if (!date) return iso;
  const options: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
  if (day) Object.assign(options, { weekday: "short", day: "numeric", month: "short" });
  if (zone) {
    try {
      return new Intl.DateTimeFormat(undefined, { ...options, timeZone: zone }).format(date);
    } catch {
      // Not a time zone this computer knows: its own.
    }
  }
  return new Intl.DateTimeFormat(undefined, options).format(date);
}

function dayText(iso: string | null | undefined): string {
  const date = parseDate(iso);
  return date ? new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long" }).format(date) : "";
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

/** "a, b and c". */
function listed(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** A country's or a language's name from its code, as this computer writes it; the code where it knows none. */
function named(kind: "region" | "language", code: string): string {
  try {
    return new Intl.DisplayNames(undefined, { type: kind }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** How long a warm-up's build lasts, whether it carries on afterwards, and which sites it should visit; shared by the
 *  profile's tab and the sheet for several profiles. */
export function WarmupOptions({
  days,
  onDaysChange,
  upkeep,
  onUpkeepChange,
  targets,
  onTargetsChange,
  socials,
  onSocialsChange,
  pack,
  onPackChange,
}: {
  days: number;
  onDaysChange: (days: number) => void;
  upkeep: boolean;
  onUpkeepChange: (upkeep: boolean) => void;
  targets: string[];
  onTargetsChange: (targets: string[]) => void;
  socials: string[];
  onSocialsChange: (socials: string[]) => void;
  /** The persona pack's id, or null for none. */
  pack: string | null;
  onPackChange: (pack: string | null) => void;
}) {
  return (
    <>
      <Panel>
        <Row
          label={
            <Explained
              title="Build"
              hint="The first weeks: 1 to 3 sessions a day at the profile's local hours. It starts gently, takes the odd day off, and browses later and longer on days off."
            />
          }
        >
          <Segmented value={days} onChange={onDaysChange} options={[7, 14, 21].map((d) => ({ value: d, label: `${d} days` }))} width={240} aria-label="Build length" />
        </Row>
        <Row
          label={
            <Explained
              title="Upkeep"
              hint="After the build, 2 or 3 short sessions a week for as long as you leave it on. Each uses a license key while it runs, and Masq has to be open."
            />
          }
        >
          <Knob checked={upkeep} onChange={onUpkeepChange} aria-label="Upkeep" />
        </Row>
      </Panel>
      <PersonaPicker value={pack} onChange={onPackChange} />
      <Panel title="Social accounts" note="Optional. New accounts you signed in to in this profile, used from the first day." footer={socialRules}>
        <SocialPicker chosen={socials} onChange={onSocialsChange} />
      </Panel>
      <Panel title="Sites to visit" note="Optional. Visited logged out from day 3, for example the platform you'll use the profile on.">
        <StringListEditor values={targets} onChange={onTargetsChange} placeholder="https://example.com" addLabel="Add Site" />
      </Panel>
    </>
  );
}

/** The social sites as chips to turn on and off, in the order Masq lists them. */
function SocialPicker({ chosen, onChange, disabled }: { chosen: string[]; onChange: (socials: string[]) => void; disabled?: boolean }) {
  return (
    <div className="warmup-socials" role="group" aria-label="Social accounts">
      {SOCIAL_SITES.map((s) => (
        <Chip
          key={s.key}
          checked={chosen.includes(s.key)}
          disabled={disabled}
          onChange={(on) => onChange(SOCIAL_SITES.map((x) => x.key).filter((k) => (k === s.key ? on : chosen.includes(k))))}
        >
          {s.name}
        </Chip>
      ))}
    </div>
  );
}

/** How the latest visit found a social account, in a few words, and whether that needs the person. */
function socialState(key: string, seen: WarmupSocial | undefined): { text: string; bad: boolean } {
  if (seen === undefined) return { text: "Not visited yet", bad: false };
  if (seen.state === "signed_out") return { text: "Signed out: sign in to it in this profile", bad: true };
  if (seen.state === "check" && key === "gmail") return { text: "Google wants you to confirm it. Do that in this profile, then Try Again", bad: true };
  if (seen.state === "check") return { text: "Wants you to confirm the account", bad: true };
  if (seen.state === "disabled") return { text: "Google shows it disabled. Appeal from this profile only, then Try Again", bad: true };
  if (seen.state === "retry") return { text: "Trying again at the next session", bad: false };
  return { text: `${plural(seen.visits, "visit")}, ${Math.round(seen.minutes)} min`, bad: false };
}

/** A warm-up's social accounts: how each is doing, and the list, which can change while it runs. */
function Socials({ w, id, busy, act }: { w: Warmup; id: string; busy: boolean; act: (done: string | undefined, work: () => Promise<void>) => void }) {
  const app = useApp();
  const chosen = w.socials ?? [];
  const [editing, setEditing] = useState<string[] | undefined>(undefined);
  const open = warmupIsOpen(w);
  if (!open && chosen.length === 0) return null;
  const save = (next: string[]) =>
    act(undefined, async () => {
      await app.api.warmupSetSocials(id, next);
      setEditing(undefined);
    });
  return (
    <Panel title="Social accounts" note={chosen.length === 0 ? "None yet. Add the new accounts you signed in to in this profile." : "Used in its sessions from now on."} footer={editing !== undefined ? socialRules : undefined}>
      {editing !== undefined ? (
        <>
          <SocialPicker chosen={editing} onChange={setEditing} disabled={busy} />
          <div className="warmup-socials-actions">
            <Spacer />
            <Button onClick={() => setEditing(undefined)} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" onClick={() => save(editing)} disabled={busy}>
              Save
            </Button>
          </div>
        </>
      ) : (
        <>
          {chosen.map((key) => {
            const seen = w.report.socials?.[key];
            const state = socialState(key, seen);
            return (
              <Row key={key} label={socialName(key)}>
                <span className="warmup-callout" style={{ color: state.bad ? Paint.warn : Paint.text2 }}>
                  {state.text}
                </span>
                {key === "gmail" && open && warmupGmailHeld(w) && (
                  <Button disabled={busy} onClick={() => save(chosen)}>
                    Try Again
                  </Button>
                )}
              </Row>
            );
          })}
          {open && (
            <div>
              <Button icon="pencil" onClick={() => setEditing(chosen)} disabled={busy}>
                {chosen.length === 0 ? "Add Social Accounts" : "Change"}
              </Button>
            </div>
          )}
        </>
      )}
    </Panel>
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

/** A profile's Warm-up tab: start one, or follow the one that's planned. */
export function WarmupTab({ profile, warmup }: { profile: Profile; warmup?: Warmup }) {
  useStore();
  const app = useApp();
  const [days, setDays] = useState(14);
  const [upkeep, setUpkeep] = useState(true);
  const [targets, setTargets] = useState<string[]>([]);
  const [socials, setSocials] = useState<string[]>([]);
  const [pack, setPack] = useState<string | null>(null);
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
      const failed = (await app.api.warmupStart([profile.id], days, upkeep, targets, socials, pack))[0];
      if (failed !== undefined) throw new CoreError(failed.error);
    });
  };

  // The plan fixes the exit IP, time zone and language of the profile as saved: edits not saved yet would be left out.
  const unsaved = app.draft?.id === profile.id && app.draft?.isDirty === true;

  if (warmup !== undefined) return <Following w={warmup} id={profile.id} busy={busy} act={act} />;
  return (
    <>
      <WarmupOptions
        days={days}
        onDaysChange={setDays}
        upkeep={upkeep}
        onUpkeepChange={setUpkeep}
        targets={targets}
        onTargetsChange={setTargets}
        socials={socials}
        onSocialsChange={setSocials}
        pack={pack}
        onPackChange={setPack}
      />
      <Panel footer={`Builds the browsing history and cookies of someone who lives in the profile's country, over weeks, so the profile doesn't look brand new. ${warmupRules}`}>
        <Row
          label={
            <>
              {"Warm up this profile"}
              {unsaved
                ? "Save your changes first: the warm-up uses the profile as saved."
                : profile.proxy.trim() === ""
                  ? "No proxy set: the warm-up uses your own IP and the country it is in."
                  : "Uses this profile's proxy, and the country, time zone and language it exits in."}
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

/** One thing "warmed" needs: how much there is of how much, and a bar of it. */
function Goal({ goal }: { goal: WarmupGoal }) {
  const met = goal.has >= goal.needs;
  const label = goalLabels[goal.key] ?? capitalized(goal.key);
  return (
    <div className="warmup-goal" title={met ? `${label}: enough` : `${label}: ${goal.has} of the ${goal.needs} needed`}>
      <div className="warmup-goal-top">
        <span className="warmup-goal-value">{goal.has}</span>
        {met ? (
          <span style={{ color: Paint.good }} aria-label="enough">
            <Icon name="checkmark.circle.fill" size={13} />
          </span>
        ) : (
          <span className="warmup-goal-needs">of {goal.needs}</span>
        )}
      </div>
      <div className="warmup-goal-label">{label}</div>
      <div className="warmup-goal-bar">
        <div style={{ width: `${Math.min(100, (100 * goal.has) / Math.max(1, goal.needs))}%`, background: met ? Paint.good : Paint.warn }} />
      </div>
    </div>
  );
}

/** What is still short of "warmed", in words. */
function shortOf(goals: WarmupGoal[]): string {
  const parts = goals
    .filter((g) => g.has < g.needs)
    .map((g) => {
      const n = g.needs - g.has;
      switch (g.key) {
        case "days": return `${plural(n, "more day")} of browsing`;
        case "span": return `${plural(n, "more day")} since its first visit`;
        case "sites": return plural(n, "more site");
        case "returns": return `${plural(n, "more visit")} back to sites it knows`;
        case "searches": return "a search that a search engine answers";
        default: return `${n} more ${g.key}`;
      }
    });
  return listed(parts);
}

/** What the sessions have built: how far each thing "warmed" needs has got, the rest of the counts, and the verdict. */
function Built({ w }: { w: Warmup }) {
  const r = w.report;
  // A warm-up that ran before reports were kept has none.
  if (r.goals.length === 0) return null;
  const blocked = r.challenges + r.refused;
  return (
    <Panel title="What it has built" note={r.sessions === 0 ? "Fills in as sessions run." : `${plural(r.sessions, "session")}, ${plural(r.pages, "page")} read.`}>
      <div className="warmup-goals">
        {r.goals.map((g) => (
          <Goal key={g.key} goal={g} />
        ))}
      </div>
      {r.sessions > 0 && (
        <div className="warmup-facts">
          <span>
            <b>{r.videos}</b> {r.videos === 1 ? "video" : "videos"} watched
          </span>
          <span>
            <b>{r.cookie_sites}</b> {r.cookie_sites === 1 ? "site has" : "sites have"} set cookies
          </span>
          <span style={blocked > 0 ? { color: Paint.warn } : undefined}>
            <b>{r.challenges}</b> {r.challenges === 1 ? "bot check" : "bot checks"} met, <b>{r.refused}</b> {r.refused === 1 ? "refusal" : "refusals"}
          </span>
        </div>
      )}
      {r.cookies.length > 0 && (
        <div className="warmup-fact">
          <span className="warmup-fact-label">Kinds of cookie</span>
          <div className="warmup-pills">
            {r.cookies.map((c) => (
              <Pill key={c} text={cookieLabels[c] ?? capitalized(c)} />
            ))}
          </div>
        </div>
      )}
      {r.warning != null && <InlineNotice tone="caution" text={r.warning} />}
      {r.warmed_at != null ? (
        <InlineNotice tone="success" text={`Warmed since ${dayText(r.warmed_at)}. The profile is tagged “Warmed”.`} />
      ) : (
        r.sessions > 0 && <InlineNotice tone="info" text={`Not warmed yet. Still to come: ${shortOf(r.goals)}.`} />
      )}
    </Panel>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="warmup-fact">
      <span className="warmup-fact-label">{label}</span>
      <div className="warmup-fact-value selectable">{children}</div>
    </div>
  );
}

/** Who the profile is while it warms up: where it lives, what it reads, follows and goes back to. */
function Person({ w }: { w: Warmup }) {
  const p = w.persona;
  const langs = (p.langs ?? []).map((l) => named("language", l));
  const interests = (p.interests ?? []).map((i) => interestLabels[i] ?? i);
  const when = p.chronotype === "evening" ? "in the evening" : p.chronotype === "morning" ? "in the morning" : "during the day";
  const habits = [
    `Browses mostly ${when}`,
    ...(p.max_sessions_per_day != null ? [`up to ${plural(p.max_sessions_per_day, "session")} a day`] : []),
    ...(p.wpm != null && p.wpm > 0 ? [`reads about ${Math.round(p.wpm)} words a minute`] : []),
  ];
  return (
    <Panel title="Who it is" note="Fixed by the profile's seed and the country its proxy exits in, so it is the same person every session.">
      <Fact label="Lives in">
        {[named("region", w.country), p.city ?? "", `${w.timezone} time`, w.ip != null ? `exit IP ${w.ip}` : ""].filter((t) => t !== "").join(" · ")}
      </Fact>
      {langs.length > 0 && <Fact label="Reads">{listed(langs)}</Fact>}
      {interests.length > 0 && <Fact label="Follows">{capitalized(listed(interests))}</Fact>}
      {p.engine != null && <Fact label="Searches with">{engineLabels[p.engine] ?? p.engine}</Fact>}
      <Fact label="Goes back to">
        {w.homes.length === 0 ? (
          <span style={{ color: Paint.text2 }}>Chosen from the country's news in its first session.</span>
        ) : (
          <div className="warmup-pills">
            {w.homes.map((h) => (
              <Pill key={h.url} text={host(h.url)} title={h.name ?? undefined} />
            ))}
          </div>
        )}
      </Fact>
      {p.shops != null && p.shops.length > 0 && (
        <Fact label="Shops at">
          <div className="warmup-pills">
            {p.shops.map((s) => (
              <Pill key={s} text={s} />
            ))}
          </div>
        </Fact>
      )}
      <Fact label="Habits">{`${listed(habits)}.`}</Fact>
    </Panel>
  );
}

/** The sessions planned: the last few that are over and the next ones, or all of them. */
function Schedule({ w }: { w: Warmup }) {
  const [all, setAll] = useState(false);
  const rows = numbered(w.sessions);
  const next = w.sessions.findIndex((s) => s.state === "pending" || s.state === "running");
  const from = Math.max(0, (next === -1 ? rows.length : next) - 4);
  const shown = all ? rows : rows.slice(from, from + 14);
  return (
    <Panel title="Schedule" note={`Times in ${w.timezone}.`}>
      {shown.map(({ id: rowId, value: s }) => (
        <div key={rowId} className="warmup-session">
          <span style={{ color: Paint.text2, width: 52 }}>Day {s.day}</span>
          <span style={{ width: 148 }}>{timeText(s.at, w.timezone)}</span>
          <span style={{ color: Paint.text2, width: 52 }}>{Math.round(s.minutes)} min</span>
          <span style={{ color: tone(s.state), width: 96 }}>{warmupSessionStateLabel(s.state)}</span>
          <span className="warmup-callout warmup-oneline" title={s.note ?? ""}>
            {[s.upkeep === true ? "Upkeep" : "", s.note != null ? capitalized(s.note) : ""].filter((t) => t !== "").join(" · ")}
          </span>
        </div>
      ))}
      {shown.length < rows.length && (
        <div>
          <Button kind="textLink" onClick={() => setAll(true)}>
            Show all {rows.length} sessions
          </Button>
        </div>
      )}
    </Panel>
  );
}

/** The warm-up that's planned: where it stands, what it has built, who the profile is, its schedule and what it did. */
function Following({ w, id, busy, act }: { w: Warmup; id: string; busy: boolean; act: (done: string | undefined, work: () => Promise<void>) => void }) {
  const app = useApp();
  const upkeep = warmupInUpkeep(w);
  const build = w.sessions.filter((s) => s.upkeep !== true);
  const done = build.filter((s) => s.state === "done").length;
  const over = build.filter((s) => s.state !== "pending" && s.state !== "running").length;
  // Old sessions drop off the schedule once upkeep has run for a while; the report has counted them all.
  const ran = Math.max(w.report.sessions, w.sessions.filter((s) => s.state === "done").length);
  const next = warmupNext(w);
  const running = next?.state === "running";
  const open = warmupIsOpen(w);
  const gmail = (w.socials ?? []).includes("gmail");
  const dayNow = next?.day ?? (w.sessions.length > 0 ? Math.max(...w.sessions.map((s) => s.day)) : w.days);
  const perWeek = w.persona.upkeep_per_week ?? 2;

  return (
    <>
      <Panel>
        <div className="warmup-head">
          <ControlSize small>
            <Disabled when={busy} className="warmup-bar">
              <span style={{ color: w.state === "active" ? Paint.warn : Paint.text3 }}>
                <Icon name="flame.fill" />
              </span>
              <span className="warmup-title">{running ? "Session running now" : w.state === "active" && upkeep ? "Keeping it up" : warmupStateLabel(w.state)}</span>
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
          <div>
            {!open
              ? `${plural(ran, "session")} run.`
              : upkeep
                ? `Day ${dayNow}. The ${w.days}-day build is over; ${plural(ran, "session")} so far.`
                : `Day ${dayNow} of the ${w.days}-day build. ${done} of ${build.length} sessions done.`}
          </div>
          {open && !upkeep && (
            <div
              className="warmup-progress"
              role="progressbar"
              aria-label="Build progress"
              aria-valuemin={0}
              aria-valuemax={build.length}
              aria-valuenow={over}
              aria-valuetext={`${over} of ${build.length} sessions`}
            >
              <div
                className="warmup-progress-fill"
                style={{ width: `${(100 * over) / Math.max(1, build.length)}%`, background: w.state === "active" ? Paint.warn : Paint.text3 }}
              />
            </div>
          )}
        </div>
        {next !== undefined && w.state === "active" && !running && (
          <div>
            {`Next session ${timeText(next.at, w.timezone)} their time (${timeText(next.at)} yours), about ${Math.round(next.minutes)} minutes.${next.note != null ? ` ${capitalized(next.note)}.` : ""}`}
          </div>
        )}
        {w.state === "active" && next === undefined && upkeep && <div>Planning the next weeks of upkeep…</div>}
        {w.reason != null && w.state !== "active" && <InlineNotice tone={w.state === "paused" ? "caution" : "info"} text={w.reason} />}
        {w.state !== "stopped" && (
          <Row
            label={
              <Explained
                title={w.upkeep ? "Upkeep is on" : "Upkeep is off"}
                hint={
                  w.upkeep
                    ? `After the build, ${perWeek} short sessions a week until you turn it off or stop the warm-up. Each uses a license key while it runs.`
                    : w.state === "done"
                      ? `Turn it on to carry on from here with ${perWeek} short sessions a week.`
                      : "The warm-up ends with its build."
                }
              />
            }
          >
            <Button disabled={busy} onClick={() => act(undefined, () => app.api.warmupSetUpkeep(id, !w.upkeep))}>
              {w.upkeep ? "Turn Off" : "Turn On"}
            </Button>
          </Row>
        )}
        {open && (
          <Row
            label={
              <Explained
                title={w.follow_ip && !gmail ? "Keeps going on a new IP" : "Pauses on a new IP"}
                hint={
                  gmail
                    ? "This profile warms up a Gmail account, so any change of its exit IP (switching Wi-Fi does this) pauses the warm-up until you resume it: Google would see the account jump from one network to another."
                    : w.follow_ip
                    ? `When the proxy's exit IP changes to another one in ${named("region", w.country)}, as rotating and mobile proxies do, the warm-up carries on with it. A move to another country, or to an IP whose country can't be told, still pauses it.`
                    : "Any change of the proxy's exit IP pauses the warm-up until you resume it."
                }
              />
            }
          >
            {!gmail && (
              <Button disabled={busy} onClick={() => act(undefined, () => app.api.warmupSetFollowIp(id, !w.follow_ip))}>
                {w.follow_ip ? "Turn Off" : "Turn On"}
              </Button>
            )}
          </Row>
        )}
        {!open && (
          <Row label="Warm up again with a new schedule.">
            <Button icon="arrow.counterclockwise" disabled={busy} onClick={() => act(undefined, () => app.api.warmupDelete(id))}>
              New Warm-up
            </Button>
          </Row>
        )}
      </Panel>

      <Built w={w} />
      <Socials w={w} id={id} busy={busy} act={act} />
      <WarmupPersona w={w} id={id} busy={busy} act={act} />
      <Person w={w} />
      <Schedule w={w} />

      <Panel title="Activity" note={w.log.length === 0 ? "Appears once the first session runs." : "Most recent first."}>
        {w.log.length === 0 && <span style={{ color: Paint.text2 }}>Nothing yet.</span>}
        {numbered(w.log.slice().reverse().slice(0, 150)).map(({ id: rowId, value: e }, i, all) => {
          // The entries span days: each day's first one is headed by its date, as the rows show only the time.
          const day = dayText(e.t);
          const newDay = day !== "" && (i === 0 || dayText(all[i - 1].value.t) !== day);
          const what = [e.title, e.detail].find((t): t is string => t != null && t !== "") ?? host(e.url);
          const bad = ["refused", "challenge", "error", "ip", "social_out", "social_check", "gmail_disabled", "pack_drop"].includes(e.kind);
          const more = e.title != null && e.title !== "" && (e.url != null || (e.detail != null && e.detail !== ""));
          return (
            <Fragment key={rowId}>
              {newDay && <div className="warmup-callout warmup-day">{day}</div>}
              <div className="warmup-entry">
                <span className="warmup-callout" style={{ color: Paint.text3, width: 64 }} title={timeText(e.t)}>
                  {timeText(e.t, undefined, false)}
                </span>
                <span className="warmup-callout" style={{ color: bad ? Paint.warn : e.kind === "warmed" ? Paint.good : Paint.text2, width: 140 }}>
                  {logLabels[e.kind] ?? capitalized(e.kind)}
                </span>
                <div className="warmup-entry-what">
                  <span className="warmup-oneline" title={what}>
                    {what}
                  </span>
                  {more && <span className="warmup-callout warmup-oneline" title={[host(e.url), e.detail ?? ""].filter((t) => t !== "").join(", ")}>{[host(e.url), e.detail ?? ""].filter((t) => t !== "").join(", ")}</span>}
                </div>
              </div>
            </Fragment>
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
  const [days, setDays] = useState(14);
  const [upkeep, setUpkeep] = useState(true);
  const [targets, setTargets] = useState<string[]>([]);
  const [socials, setSocials] = useState<string[]>([]);
  const [pack, setPack] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dismiss = useDismiss();

  const start = () => {
    setBusy(true);
    void (async () => {
      try {
        const errors = await app.api.warmupStart(
          profiles.map((p) => p.id),
          days,
          upkeep,
          targets,
          socials,
          pack,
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
        message="Each becomes a resident of the country its own proxy exits in, with its own tastes and schedule in its own local time (and, with a persona, the same interests). A license key is used only while a session runs."
        width={560}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={start} disabled={busy}>
              {busy ? "Planning…" : "Start Warm-ups"}
            </Button>
          </>
        }
      >
        <WarmupOptions
          days={days}
          onDaysChange={setDays}
          upkeep={upkeep}
          onUpkeepChange={setUpkeep}
          targets={targets}
          onTargetsChange={setTargets}
          socials={socials}
          onSocialsChange={setSocials}
          pack={pack}
          onPackChange={setPack}
        />
        <div className="warmup-callout">{warmupRules}</div>
      </SheetLayout>
    </Sheet>
  );
}
