// Port of MasqUI/ProfileList.swift: the profiles table, its floating bar for ticked rows, and the Launch buttons.
import { useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { useStore } from "../store";
import { isMac, quietMenu, screenArea, shortcut, swallowSecondClick } from "../native";
import type { AppModel, ProfileDraft, ProfileSort } from "../app/AppModel";
import { browserStateIsActive, browserStateLabel, engineName, type BrowserState, type Profile } from "../kit/models";
import { formatBytes, plural, proxyLabel, timeAgo } from "../kit/format";
import { googleView, type GoogleTone } from "../kit/google";
import {
  Avatar,
  Button,
  EmptyState,
  Icon,
  Menu,
  Paint,
  SearchField,
  StatePill,
  TagChip,
  Tick,
  TopBar,
  hexColor,
  useContextMenu,
  type MenuEntry,
} from "../ui";
import { useApp } from "./context";
import { SyncBar } from "./Sheets";
import { FilterBar } from "./ProfileFilters";
import "./ProfileList.css";
import { ProgressView } from "../ui";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/** A click with the command key held: ⌘ on a Mac, Ctrl elsewhere. */
export function commandClick(e: ReactMouseEvent): boolean {
  return isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/** One line of text cut in the middle when it doesn't fit (`.truncationMode(.middle)`): the end stays readable. */
export function MiddleText({ text, className, style, title }: { text: string; className?: string; style?: CSSProperties; title?: string }) {
  const chars = Array.from(text);
  const keep = Math.min(12, Math.floor(chars.length / 3));
  const head = chars.slice(0, chars.length - keep).join("");
  const tail = chars.slice(chars.length - keep).join("");
  return (
    <span className={cx("pl-mid", className)} style={style} title={title}>
      <span className="pl-mid-head">{head}</span>
      {tail !== "" && <span className="pl-mid-tail">{tail}</span>}
    </span>
  );
}

/** Which columns fit, and how wide the fixed ones are. The name takes what is left: each column shows only when
 *  the name keeps about 150 px beside it (120 for Google's, so it shows in the smallest window, scroll bar and all). */
export class Columns {
  static tick = 46;
  static status = 138;
  static google = 128;
  static proxy = 210;
  static tags = 170;
  static launched = 100;
  static run = 150;
  static actions = 148;
  showGoogle: boolean;
  showTags: boolean;
  showLaunched: boolean;
  showRun: boolean;
  constructor(width: number) {
    this.showGoogle = width >= 790;
    this.showLaunched = width >= 920;
    this.showTags = width >= 1090;
    this.showRun = width >= 1240;
  }
}

/** The profiles of the sidebar's choice, as a table: one row each, with its state and a button to launch it. */
export function ProfilesPage() {
  useStore();
  const app = useApp();
  const shown = app.visible;
  const ticked = app.ticked;
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const hasTable = app.loaded && shown.length > 0;

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasTable]);

  return (
    <div className="pl-page">
      <TopBar
        leading={
          <>
            <span className="pl-title">{app.listTitle}</span>
            <span className="pl-count" aria-label={plural(shown.length, "profile")}>
              {shown.length === app.profiles.length ? `${shown.length}` : `${shown.length} of ${app.profiles.length}`}
            </span>
          </>
        }
        trailing={
          <>
            <SearchField
              value={app.search}
              onChange={(v) => (app.search = v)}
              prompt="Search name, proxy, tag or note"
              focusNow={app.searching}
              onFocusTaken={() => (app.searching = false)}
              width={270}
            />
            {app.runningIds.size > 1 && (
              <Menu
                kind="secondary"
                icon="square.grid.2x2"
                align="end"
                title="Lay the open profile windows out on this screen"
                items={[
                  { label: "Grid", icon: "square.grid.2x2", action: () => app.arrangeWindows("grid", screenArea()) },
                  { label: "Side by Side", icon: "rectangle.split.3x1", action: () => app.arrangeWindows("side_by_side", screenArea()) },
                  { label: "Cascade", icon: "square.on.square", action: () => app.arrangeWindows("cascade", screenArea()) },
                ]}
              >
                Arrange
              </Menu>
            )}
            {app.runningIds.size > 0 && (
              <Button icon="power" title="Close every open profile" onClick={() => app.stopAll()}>
                Stop All ({app.runningIds.size})
              </Button>
            )}
            <NewProfileButton />
          </>
        }
      />
      {app.sync && (
        <div className="pl-syncbar">
          <SyncBar state={app.sync} />
        </div>
      )}
      {app.loaded && app.profiles.length > 0 && <FilterBar />}
      {!app.loaded ? (
        <div className="pl-fill pl-center">
          <ProgressView size={16} label="Loading" />
        </div>
      ) : shown.length === 0 ? (
        <div className="pl-fill">
          <Empty />
        </div>
      ) : (
        <div className="pl-scroll" ref={scroller}>
          <Table shown={shown} cols={new Columns(width - 48)} />
        </div>
      )}
      {ticked.length > 0 && <BulkBar ids={ticked} />}
    </div>
  );
}

function Empty() {
  useStore();
  const app = useApp();
  const q = app.search.trim();
  if (q !== "") {
    return (
      <EmptyState symbol="magnifyingglass" title={`No profiles match “${q}”`} text="Search looks at names, proxies, tags and notes.">
        <Button onClick={() => (app.search = "")}>Clear Search</Button>
      </EmptyState>
    );
  }
  if (app.filters.size > 0 && app.profiles.length > 0) {
    return (
      <EmptyState symbol="magnifyingglass" title="No profile matches these filters" text="A profile has to match every filter that is on.">
        <Button onClick={() => (app.filters = new Set())}>Clear Filters</Button>
      </EmptyState>
    );
  }
  if (app.loadError !== undefined && app.profiles.length === 0) {
    // Not "Make your first profile": the profiles are there, they couldn't be read.
    return (
      <EmptyState symbol="exclamationmark.triangle" title="Couldn't load your profiles" text={app.loadError}>
        <Button onClick={() => void app.loadProfiles()}>Try Again</Button>
      </EmptyState>
    );
  }
  if (app.profiles.length === 0) {
    return (
      <EmptyState
        symbol="person.crop.rectangle.stack"
        title="Make your first profile"
        text="Each profile is a separate browser with its own fingerprint, proxy, cookies and history. Sites see every one as a different person."
      >
        <Button kind="primary" icon="plus" onClick={() => app.createProfile()}>
          New Profile
        </Button>
        <Button onClick={() => (app.sheet = { kind: "bulkCreate" })}>Create Several…</Button>
        <Button onClick={() => (app.sheet = { kind: "templates" })}>Templates…</Button>
        <Button onClick={() => (app.sheet = { kind: "restore" })}>Restore from Backup…</Button>
      </EmptyState>
    );
  }
  switch (app.sidebar.kind) {
    case "running":
      return <EmptyState symbol="play.circle" title="No profile is open" text="Profiles you launch show up here while their browsers are open." />;
    case "warming":
      return <EmptyState symbol="flame" title="No warm-ups in progress" text="Start one from a profile's Warm-up tab, or select several profiles and choose Warm Up." />;
    default:
      return <EmptyState symbol="tray" title="No profiles here yet" text="Move profiles here from their menu, or make a new one." />;
  }
}

function Table({ shown, cols }: { shown: Profile[]; cols: Columns }) {
  useStore();
  const app = useApp();
  return (
    <div className="pl-table" style={{ marginBottom: app.selection.size === 0 ? 24 : 86 }}>
      <Header shown={shown} cols={cols} />
      {shown.map((p, i) => (
        <ProfileRow key={p.id} profile={p} cols={cols} last={i === shown.length - 1} />
      ))}
    </div>
  );
}

function Header({ shown, cols }: { shown: Profile[]; cols: Columns }) {
  useStore();
  const app = useApp();
  const ticked = shown.filter((p) => app.selection.has(p.id)).length;
  const all = ticked === shown.length;
  return (
    <div className="pl-header">
      <button
        type="button"
        className="pl-tickcell"
        style={{ width: Columns.tick, height: 36 }}
        title={all ? "Deselect all" : "Select all"}
        aria-label={all ? "Deselect all" : "Select all"}
        onClick={() => {
          const next = new Set(app.selection);
          for (const p of shown) {
            if (all) next.delete(p.id);
            else next.add(p.id);
          }
          app.selection = next;
        }}
      >
        <Tick on={all} mixed={ticked > 0 && ticked < shown.length} />
      </button>
      <div className="pl-namecol">
        <Sortable title="Name" sortKey="name" />
      </div>
      <div style={{ width: Columns.status }}>Status</div>
      {cols.showGoogle && <div style={{ width: Columns.google }}>Google</div>}
      <div style={{ width: Columns.proxy }}>Proxy</div>
      {cols.showTags && <div style={{ width: Columns.tags }}>Tags</div>}
      {cols.showLaunched && (
        <div style={{ width: Columns.launched }}>
          <Sortable title="Last launched" sortKey="launched" />
        </div>
      )}
      {cols.showRun && (
        <div style={{ width: Columns.run }}>
          <Sortable title="Last run" sortKey="run" />
        </div>
      )}
      <div style={{ width: Columns.actions }} />
    </div>
  );
}

function Sortable({ title, sortKey }: { title: string; sortKey: ProfileSort["key"] }) {
  useStore();
  const app = useApp();
  const on = app.sort?.key === sortKey;
  return (
    <button type="button" className={cx("pl-sortable", on && "pl-sortable-on")} title={`Sort by ${title.toLowerCase()}`} onClick={() => app.sortBy(sortKey)}>
      <span>{title}</span>
      {on && <Icon name={app.sort?.ascending === true ? "chevron.up" : "chevron.down"} size={8} weight="bold" />}
    </button>
  );
}

/** "New Profile", with the other things that can be made behind the arrow. */
export function NewProfileButton() {
  useStore();
  const app = useApp();
  return (
    <div className="pl-newprofile">
      <button type="button" className="pl-newprofile-main" title={`New Profile (${shortcut("N")})`} onClick={() => app.createProfile()}>
        <Icon name="plus" />
        <span>New Profile</span>
      </button>
      <span className="pl-newprofile-rule" />
      <Menu
        className="pl-newprofile-more"
        title="More to make"
        aria-label="More to make"
        items={[
          { label: "Create Several…", action: () => (app.sheet = { kind: "bulkCreate" }) },
          { label: "Templates…", action: () => (app.sheet = { kind: "templates" }) },
          { label: "New Group…", action: () => (app.sheet = { kind: "group" }) },
          { divider: true },
          { label: "Back Up Everything…", action: () => (app.sheet = { kind: "backupAll" }) },
          { label: "Restore from Backup…", action: () => (app.sheet = { kind: "restore" }) },
        ]}
      >
        <Icon name="chevron.down" size={9} weight="bold" />
      </Menu>
    </div>
  );
}

/** One profile in the table. A click opens its settings; the tick box, or a Command-click, selects it. */
export function ProfileRow({ profile, cols, last }: { profile: Profile; cols: Columns; last: boolean }) {
  useStore();
  const app = useApp();
  const menu = useContextMenu();
  const status = app.statuses[profile.id];
  const state: BrowserState = status?.status ?? "stopped";
  const ticked = app.selection.has(profile.id);
  const group = app.group(profile.group_id);
  const proxy = proxyLabel(profile.proxy);
  const extra = profile.tags.slice(2);

  const contextItems = (): MenuEntry[] => [
    { label: "Open Settings", icon: "slider.horizontal.3", action: () => app.openProfile(profile.id) },
    { divider: true },
    ...ProfileActions({
      app,
      // The ticked rows the list shows, as the toolbar acts on: never one a search or a filter hides now.
      ids: ticked && app.ticked.length > 1 ? app.ticked : [profile.id],
      inMenu: true,
    }),
  ];

  return (
    <>
      <div
        className={cx("pl-row", ticked && "pl-row-ticked", last && "pl-row-last")}
        onClick={(e) => {
          if (commandClick(e)) app.tick(profile.id);
          else {
            app.openProfile(profile.id);
            swallowSecondClick();
          }
        }}
        onContextMenu={(e) => menu.open(e, contextItems)}
      >
        <button
          type="button"
          className="pl-tickcell"
          style={{ width: Columns.tick, height: 56 }}
          aria-label={ticked ? `Deselect ${profile.name}` : `Select ${profile.name}`}
          onClick={(e) => {
            e.stopPropagation();
            app.tick(profile.id, e.shiftKey);
          }}
        >
          <Tick on={ticked} />
        </button>

        <div className="pl-namecol pl-namecell" title={profile.notes || undefined}>
          <Avatar name={profile.name} seed={profile.fingerprint_seed} />
          <div className="pl-namelines">
            <div className="pl-nameline">
              <span className="pl-name" title={profile.name}>{profile.name}</span>
              <SyncMark id={profile.id} />
            </div>
            <div className="pl-subline" title={[engineName(profile.engine), group?.name ?? ""].filter((t) => t !== "").join(" · ")}>
              <span className="pl-ellipsis">{engineName(profile.engine)}</span>
              {group && (
                <span className="pl-group">
                  <span className="pl-group-dot" style={{ background: hexColor(group.color) }} />
                  <span className="pl-ellipsis">{group.name}</span>
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="pl-statuscell" style={{ width: Columns.status }}>
          <div className="pl-statusline">
            <span title={status?.error ?? browserStateLabel(state)}>
              <StatePill state={state} />
            </span>
            {app.warmingIds.has(profile.id) && (
              <span title="Warming up" style={{ color: Paint.warn, display: "inline-flex" }}>
                <Icon name="flame.fill" size={11} label="Warming up" />
              </span>
            )}
          </div>
          {state === "starting" && status?.progress && <span className="pl-progress">{status.progress}</span>}
          {state === "starting" && status?.progress && geoDownloadPercent(status.progress) !== null && (
            <span className="pl-download-track" role="progressbar" aria-label="GeoIP database download"
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={geoDownloadPercent(status.progress) ?? 0}>
              <span className="pl-download-fill" style={{ width: `${geoDownloadPercent(status.progress)}%` }} />
            </span>
          )}
        </div>

        {cols.showGoogle && <GoogleCell profile={profile} state={state} />}

        <div className="pl-proxycell" style={{ width: Columns.proxy - 12, marginRight: 12 }}>
          {proxy ? (
            <>
              <span className="pl-scheme">{proxy.scheme}</span>
              <MiddleText text={proxy.host} className="pl-host" title={proxy.host} />
              {(app.traffic[profile.id]?.bytes ?? 0) > 0 && (
                <span className="pl-direct" style={{ fontSize: 11, flexShrink: 0 }} title="Proxy data used by this profile">
                  · {formatBytes(app.traffic[profile.id].bytes)}
                </span>
              )}
              {app.deadProxy(profile.id) && (
                <button
                  type="button"
                  className="pl-deadproxy"
                  title={`This proxy stopped answering: ${app.deadProxy(profile.id)?.check?.error ?? "no exit IP"}. Replace it with a working, unused one of the same country.`}
                  disabled={app.replacing.has(profile.id)}
                  onClick={(e) => {
                    e.stopPropagation();
                    app.replaceDeadProxies([profile.id]);
                  }}
                >
                  {app.replacing.has(profile.id) ? "Replacing…" : "Dead · Replace"}
                </button>
              )}
            </>
          ) : (
            <span className="pl-direct">Direct connection</span>
          )}
        </div>

        {cols.showTags && (
          <div className="pl-tagscell" style={{ width: Columns.tags - 8, marginRight: 8 }}>
            {profile.tags.slice(0, 2).map((t) => (
              <TagChip key={t.tag} tag={t} />
            ))}
            {extra.length > 0 && (
              <span className="pl-moretags" title={extra.map((t) => t.tag).join(", ")}>
                +{extra.length}
              </span>
            )}
          </div>
        )}
        {cols.showLaunched && (
          <div className="pl-launched" style={{ width: Columns.launched }}>
            {timeAgo(profile.last_launched_at) ?? "Never"}
          </div>
        )}
        {cols.showRun && <LastRun profile={profile} />}

        {/* Clicks here (and in the menus, drawn over the page but inside this in React) don't open the profile. */}
        <div className="pl-actions" style={{ width: Columns.actions - 14, marginRight: 14 }} onClick={(e) => e.stopPropagation()} onContextMenu={(e) => { quietMenu(e); e.stopPropagation(); }}>
          <RowLaunchButton profile={profile} state={state} />
          <Menu
            className="pl-rowmore"
            align="end"
            title="More"
            aria-label={`More for ${profile.name}`}
            items={() => [
              { label: "Open Settings", icon: "slider.horizontal.3", action: () => app.openProfile(profile.id) },
              { divider: true },
              ...ProfileActions({ app, ids: [profile.id], inMenu: true }),
            ]}
          >
            <Icon name="ellipsis" size={13} weight="semibold" />
          </Menu>
        </div>
      </div>
      {menu.element}
    </>
  );
}

function geoDownloadPercent(message: string): number | null {
  const match = /^Downloading GeoIP database, (\d+)%$/.exec(message);
  return match ? Math.min(100, Number(match[1])) : null;
}


const googleColors: Record<GoogleTone, { color: string; fill: string }> = {
  good: { color: Paint.good, fill: Paint.goodSoft },
  warn: { color: Paint.warn, fill: Paint.warnSoft },
  bad: { color: Paint.bad, fill: Paint.badSoft },
  plain: { color: Paint.text2, fill: Paint.hover },
  off: { color: Paint.text3, fill: "transparent" },
};

/** The profile's Google sign-in, as a button: what is known now, and a press checks it live (a hidden browser opens
 *  Gmail in the profile). */
function GoogleCell({ profile, state }: { profile: Profile; state: BrowserState }) {
  useStore();
  const app = useApp();
  const busy = app.googleBusy.has(profile.id);
  const view = googleView(app.google[profile.id]);
  const open = state !== "stopped" && state !== "error";
  const { color, fill } = googleColors[view.tone];
  const tip = open ? `${view.help} Close the profile to check it again.` : `${view.help} Click to check now (a hidden copy opens Gmail on this profile's proxy).`;
  return (
    <div className="pl-googlecell" style={{ width: Columns.google - 10, marginRight: 10 }} onClick={(e) => e.stopPropagation()}>
      {busy ? (
        <span className="pl-busy">
          <ProgressView size={12} label="Checking Google" />
          <span>Checking</span>
        </span>
      ) : (
        <button
          type="button"
          className="pl-googlebtn"
          title={tip}
          aria-label={`Google sign-in of ${profile.name}: ${view.label}. ${open ? "Close the profile to check it." : "Check it now."}`}
          disabled={open}
          onClick={() => app.checkGoogle([profile.id])}
        >
          <span className="pl-googlemark" style={{ color, backgroundImage: `linear-gradient(${fill}, ${fill})` }}>
            <span className="pl-googleg" aria-hidden>G</span>
            <span className="pl-googlelabel">{view.label}</span>
          </span>
          {view.email && <span className="pl-googlemail">{view.email}</span>}
        </button>
      )}
    </div>
  );
}

/** When a flow or a warm-up last started in the profile, and which. */
function LastRun({ profile }: { profile: Profile }) {
  const when = timeAgo(profile.last_run_at);
  return (
    <div className="pl-lastrun" style={{ width: Columns.run }} title={when && profile.last_run_name ? `${profile.last_run_name}, ${when}` : undefined}>
      <span className="pl-launched">{when ?? "Never"}</span>
      {when && profile.last_run_name && <span className="pl-lastrun-name">{profile.last_run_name}</span>}
    </div>
  );
}

function SyncMark({ id }: { id: string }) {
  useStore();
  const app = useApp();
  const sync = app.sync;
  if (!sync) return null;
  if (sync.leader === id) {
    return (
      <span className="pl-syncmark" style={{ color: Paint.accentText }} title="Main window of the sync">
        <Icon name="dot.radiowaves.left.and.right" size={11} />
      </span>
    );
  }
  const f = sync.followers.find((x) => x.id === id);
  if (!f) return null;
  return (
    <span className="pl-syncmark" style={{ color: f.active ? Paint.accentText : Paint.text3 }} title={f.active ? "Following the sync" : "Sync paused"}>
      <Icon name={f.active ? "link" : "pause.circle"} size={11} />
    </span>
  );
}

/** Launch or Stop, in a profile's row. */
export function RowLaunchButton({ profile, state }: { profile: Profile; state: BrowserState }) {
  useStore();
  const app = useApp();
  if (state === "running") {
    return (
      <Button small icon="stop.fill" onClick={() => app.stop([profile.id])}>
        Stop
      </Button>
    );
  }
  if (browserStateIsActive(state)) {
    return (
      <span className="pl-busy">
        <ProgressView size={12} label="Loading" />
        <span>{state === "starting" ? "Starting" : "Stopping"}</span>
      </span>
    );
  }
  const blocked = app.launchBlocked(profile.engine);
  return (
    <Button
      kind="tinted"
      small
      icon={state === "error" ? "arrow.clockwise" : "play.fill"}
      disabled={blocked !== undefined}
      title={blocked ?? "Open this profile's browser"}
      onClick={() => void app.launch([profile.id])}
    >
      {state === "error" ? "Retry" : "Launch"}
    </Button>
  );
}

/** The groups to move profiles to, as menu items. */
function moveItems(app: AppModel, ids: string[]): MenuEntry[] {
  return [
    { label: "Ungrouped", action: () => app.move(ids, undefined) },
    app.groups.length > 0 && { divider: true },
    ...app.groups.map((g): MenuEntry => ({ label: g.name, action: () => app.move(ids, g.id) })),
  ];
}

/** What can be done with one or more profiles, as menu items: in a row's menu and its right-click menu. (A SwiftUI
 *  view of menu buttons there; here the items themselves.) */
export function ProfileActions({ app, ids, inMenu = false }: { app: AppModel; ids: string[]; inMenu?: boolean }): MenuEntry[] {
  return [
    { label: "Launch", icon: "play.fill", action: () => void app.launch(ids.filter((id) => !app.isActive(id))) },
    { label: "Stop", icon: "stop.fill", action: () => app.stop(ids) },
    inMenu && { divider: true },
    { label: "Warm Up…", icon: "flame", action: () => (app.sheet = { kind: "warmup", ids }) },
    { label: "Synchronize…", icon: "link", action: () => app.startSync(ids) },
    { label: "Change Proxy…", icon: "network", action: () => (app.sheet = { kind: "proxy", ids }) },
    { label: "Proxies by Location…", icon: "globe", action: () => (app.sheet = { kind: "geoProxy", ids }) },
    inMenu && ids.length === 1 && { label: "Check Profile…", icon: "checkmark.shield", action: () => (app.sheet = { kind: "check", id: ids[0] }) },
    ids.length > 1 && { label: `Check ${ids.length} Profiles…`, icon: "checkmark.shield", action: () => app.checkProfiles(ids) },
    ids.some((id) => app.deadProxy(id)) && { label: "Replace Dead Proxy from Pool", icon: "arrow.triangle.2.circlepath", action: () => app.replaceDeadProxies(ids) },
    {
      label: ids.length === 1 ? "Check Google Sign-in" : `Check Google Sign-in of ${ids.length}`,
      icon: "person.crop.circle.badge.checkmark",
      action: () => app.checkGoogle(ids),
      disabled: ids.every((id) => app.isActive(id) || app.googleBusy.has(id)),
    },
    { label: "Change Session ID", icon: "arrow.triangle.2.circlepath", action: () => app.newProxySessions(ids), disabled: app.withProxySession(ids).length === 0 },
    { label: "Change Seed…", icon: "dice", action: () => (app.reseeding = ids) },
    { label: "Clear Data…", icon: "eraser", action: () => (app.sheet = { kind: "clear", ids }) },
    { label: ids.length === 1 ? "Back Up…" : `Back Up ${ids.length} Profiles…`, icon: "square.and.arrow.up", action: () => (app.sheet = { kind: "backup", ids }) },
    { label: "Move to Group", icon: "folder", items: moveItems(app, ids) },
    inMenu && ids.length === 1 && { label: "Clone", icon: "plus.square.on.square", action: () => app.clone(ids[0]) },
    inMenu && { divider: true },
    { label: ids.length === 1 ? "Delete…" : `Delete ${ids.length} Profiles…`, icon: "trash", destructive: true, action: () => (app.deleting = ids) },
  ];
}

// MARK: Bulk bar

type BarLayout = { folded: boolean; iconOnly: boolean };
/** Everything by name where the window has room. With less, the actions used less often go into a More menu. In the
 *  narrowest window, the pictures alone, named by their tooltips. (SwiftUI's ViewThatFits: the first that fits.) */
const barLayouts: BarLayout[] = [
  { folded: false, iconOnly: false },
  { folded: true, iconOnly: false },
  { folded: false, iconOnly: true },
];

/** The bar that floats over the table while rows are ticked: what to do with all of them. */
export function BulkBar({ ids }: { ids: string[] }) {
  useStore();
  const wrap = useRef<HTMLDivElement>(null);
  const measures = useRef<(HTMLDivElement | null)[]>([]);
  const [room, setRoom] = useState(Infinity);
  const [widths, setWidths] = useState<number[]>([]);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => setRoom(el.clientWidth - 32);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The width each layout takes, measured from copies drawn out of sight; again whenever anything is drawn anew.
  useLayoutEffect(() => {
    const next = measures.current.map((m) => (m ? Math.ceil(m.getBoundingClientRect().width) : 0));
    if (next.length !== widths.length || next.some((w, i) => w !== widths[i])) setWidths(next);
  });

  let chosen = barLayouts.length - 1;
  if (widths.length === barLayouts.length) {
    const fit = widths.findIndex((w) => w <= room);
    if (fit >= 0) chosen = fit;
  } else chosen = 0;

  return (
    <div className="pl-bulkwrap" ref={wrap}>
      <div className="pl-bulkmeasure" aria-hidden ref={(el) => el?.setAttribute("inert", "")}>
        {barLayouts.map((l, i) => (
          <div key={i} ref={(el) => void (measures.current[i] = el)} className="pl-bulkmeasure-one">
            <Bar ids={ids} layout={l} />
          </div>
        ))}
      </div>
      <div className="pl-bulkshown" role="group" aria-label="Selected profiles">
        <Bar ids={ids} layout={barLayouts[chosen]} />
      </div>
    </div>
  );
}

function Bar({ ids, layout }: { ids: string[]; layout: BarLayout }) {
  useStore();
  const app = useApp();
  const { folded, iconOnly } = layout;
  const noSession = app.withProxySession(ids).length === 0;
  const occasional = (
    <>
      <BarButton iconOnly={iconOnly} title="Warm Up" icon="flame" help="Warm up" onClick={() => (app.sheet = { kind: "warmup", ids })} />
      <BarButton iconOnly={iconOnly} title="Synchronize" icon="link" help="Synchronize" onClick={() => app.startSync(ids)} />
      <BarButton iconOnly={iconOnly} title="Clear Data" icon="eraser" help="Clear data" onClick={() => (app.sheet = { kind: "clear", ids })} />
      <Menu className="pl-barbtn" title="Move to a group" aria-label={iconOnly ? "Move" : undefined} items={() => moveItems(app, ids)}>
        <BarLabel title="Move" icon="folder" iconOnly={iconOnly} />
      </Menu>
    </>
  );
  return (
    <div className="pl-bulkbar">
      <span className="pl-bulkcount">{ids.length} selected</span>
      <BarRule />
      <BarButton iconOnly={iconOnly} title="Launch" icon="play.fill" help="Launch" onClick={() => void app.launch(ids.filter((id) => !app.isActive(id)))} />
      <BarButton iconOnly={iconOnly} title="Stop" icon="stop.fill" help="Stop" onClick={() => app.stop(ids)} />
      {!folded && occasional}
      <BarButton iconOnly={iconOnly} title="Proxy" icon="network" help="Change the proxy" onClick={() => (app.sheet = { kind: "proxy", ids })} />
      <BarButton iconOnly={iconOnly} title="Check" icon="checkmark.shield" help="Check what sites see for each" disabled={app.bulkCheck.running} onClick={() => app.checkProfiles(ids)} />
      <BarButton
        iconOnly={iconOnly}
        title="Change Session"
        icon="arrow.triangle.2.circlepath"
        disabled={noSession}
        help={
          noSession
            ? `Change session: no session ID in ${ids.length === 1 ? "this profile's proxy" : "these profiles' proxies"}`
            : "Change session: a new session ID in the proxy, so the provider gives a new exit IP"
        }
        onClick={() => app.newProxySessions(ids)}
      />
      <BarButton iconOnly={iconOnly} title="Change Seed" icon="dice" help={`Change seed: a new fingerprint for ${ids.length === 1 ? "this profile" : "each one"}`} onClick={() => (app.reseeding = ids)} />
      {folded && (
        <Menu
          className="pl-barbtn"
          title="Warm up, synchronize, clear data, move"
          items={() => [
            { label: "Warm Up", icon: "flame", action: () => (app.sheet = { kind: "warmup", ids }) },
            { label: "Synchronize", icon: "link", action: () => app.startSync(ids) },
            { label: "Clear Data", icon: "eraser", action: () => (app.sheet = { kind: "clear", ids }) },
            { label: "Move", icon: "folder", items: moveItems(app, ids) },
          ]}
        >
          <BarLabel title="More" icon="ellipsis" iconOnly={false} />
        </Menu>
      )}
      <BarButton iconOnly={iconOnly} title="Delete" icon="trash" help="Delete" destructive onClick={() => (app.deleting = ids)} />
      <BarRule />
      <button type="button" className="pl-barbtn" title="Clear the selection" aria-label="Clear the selection" onClick={() => (app.selection = new Set())}>
        <Icon name="xmark" />
      </button>
    </div>
  );
}

export function BarRule() {
  return <span className="pl-barrule" aria-hidden />;
}

function BarLabel({ title, icon, iconOnly }: { title: string; icon: string; iconOnly: boolean }): ReactNode {
  return (
    <>
      <Icon name={icon} />
      {!iconOnly && <span>{title}</span>}
    </>
  );
}

export function BarButton({ title, icon, help, onClick, destructive, disabled, iconOnly }: { title: string; icon: string; help: string; onClick: () => void; destructive?: boolean; disabled?: boolean; iconOnly: boolean }) {
  return (
    <button
      type="button"
      className={cx("pl-barbtn", destructive && "pl-barbtn-destructive")}
      title={help}
      aria-label={iconOnly ? title : undefined}
      disabled={disabled}
      onClick={onClick}
    >
      <BarLabel title={title} icon={icon} iconOnly={iconOnly} />
    </button>
  );
}

// MARK: Launch button

/** Launch, Save and Launch, or Stop, for the profile whose settings are open. */
export function LaunchButton({ profile, draft }: { profile: Profile; draft: ProfileDraft }) {
  useStore();
  const app = useApp();
  const state: BrowserState = app.statuses[profile.id]?.status ?? "stopped";
  if (browserStateIsActive(state)) {
    return (
      <Button icon="stop.fill" disabled={state !== "running"} onClick={() => app.stop([profile.id])}>
        {state === "starting" ? "Starting…" : state === "stopping" ? "Stopping…" : "Stop"}
      </Button>
    );
  }
  const blocked = app.launchBlocked(draft.fields.engine);
  return (
    <Button
      kind="primary"
      icon="play.fill"
      disabled={app.saving || blocked !== undefined}
      title={blocked ?? "Open this profile's browser"}
      onClick={() => void app.launchSelected()}
    >
      {blocked !== undefined ? (app.launchBlockedLabel(draft.fields.engine) ?? "Can't Launch") : draft.isDirty ? "Save and Launch" : "Launch"}
    </Button>
  );
}
