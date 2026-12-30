// Port of MasqUI/AppModel.swift: the state the window shows, what the core holds, and everything the menus and pages
// do with profiles, groups, Settings and the questions about unsaved changes. Also `createApp`, which builds the
// observable model the views use (Swift's `Launch` in MasqApp.swift), and `commitEditing`.
//
// Swift's `@Observable` class is a plain class here, wrapped by `observable()` (store.ts): views call `useStore()`
// and then read and assign the model directly. Swift nil is `undefined`. Sets are replaced, never changed in place.
import type { Backend, CoreEvent } from "../backend";
import { ref, observable } from "../store";
import { API } from "../kit/api";
import { cloneJSON, asArray, asBool, asNumber, member, type JSONValue } from "../kit/json";
import { deepEqual, errorText, hasProxySession, keyUsage, clearcoteUsage, plural, updateNotice, withNewProxySession, type KeyUsage } from "../kit/format";
import { newQueue, queued, ReadOrder } from "../kit/serial";
import {
  browserStateIsActive, engineName, engineScreenFromSeed, profileFields, seedValid, transparentProxyValid, warmupIsOpen, withProfiles,
  type AppSettings, type TelegramState, type Engine, type EngineInfo, type ExtensionInfo, type Profile, type ProfileFields, type ProfileGroup, type RuntimeInfo,
  type Login, type PoolProxy, type ProfileTraffic,
  type ProxyWatch,
  warmupGmailHeld, type ScreenArea, type StatusInfo, type SyncState, type Warmup, type WindowLayout, type Persona,
} from "../kit/models";
import { flowIsScraper } from "../kit/scraper";
import { flowIsSearchBoost } from "../kit/searchBoost";
import { matchesFilter, type FilterFacts, type ProfileFilter } from "../kit/profileFilters";
import { runQueue, verdict, type BulkCheckRow } from "../kit/bulkCheck";
import { googleView, googleSummary, mergeGoogle, type GoogleInfo, type GoogleState } from "../kit/google";
import { FlowModel } from "./FlowModel";
import { dispatchClaudeStream } from "../kit/claudeStream";
import { claudeKeyProblem } from "./claudeKey";
import { PhonesModel } from "./PhonesModel";
import { CloudModel } from "./CloudModel";
import { AccountsModel } from "./AccountsModel";
import { connectionsProblem } from "../kit/aiConnections";
import { PlansModel } from "./PlansModel";

/** Ends typing in the page, so what was typed counts before it is saved or left. (In Swift a number field took what
 *  was typed only on Return or when it lost the keyboard; here fields commit as they are typed, so this only takes
 *  the keyboard away from the field, as Swift did.) */
export function commitEditing(): void {
  if (typeof document === "undefined") return;
  const el = document.activeElement;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLElement && el.isContentEditable)) el.blur();
}

/** What the sidebar can show. `settings` is new: Settings was a window of its own in the Swift app and is a page of the
 *  main window here, shown by the sidebar's Settings row (`app.show({ kind: "settings" })`). */
export type SidebarItem =
  | { kind: "all" }
  | { kind: "running" }
  | { kind: "warming" }
  | { kind: "ungrouped" }
  | { kind: "group"; id: string }
  | { kind: "flows" }
  | { kind: "scrapers" }
  | { kind: "search" }
  | { kind: "accounts" }
  | { kind: "plans" }
  | { kind: "schedules" }
  | { kind: "proxies" }
  | { kind: "phones" }
  | { kind: "cloud" }
  | { kind: "cleanup" }
  | { kind: "settings" };

/** Swift `==` on SidebarItem. */
export function sameSidebarItem(a: SidebarItem, b: SidebarItem): boolean {
  return a.kind === b.kind && (a.kind !== "group" || a.id === (b as { id: string }).id);
}

export type EditorTab = "identity" | "network" | "hardware" | "behavior" | "compatibility" | "extensions" | "warmup" | "logins" | "data";
/** Swift `EditorTab.allCases`. */
export const editorTabCases: EditorTab[] = ["identity", "network", "hardware", "behavior", "compatibility", "extensions", "warmup", "logins", "data"];

/** Swift `tab.label`. */
export function editorTabLabel(t: EditorTab): string {
  return t === "warmup" ? "Warm-up" : t.charAt(0).toUpperCase() + t.slice(1);
}

/** The tab a profile setting is on, by its name on the wire (Swift `EditorTab.of(_:)`). */
export function editorTabOf(key: string): EditorTab {
  switch (key) {
    case "proxy": case "timezone": case "locale": case "geoip": case "data_saver": return "network";
    case "screen_w": case "screen_h": case "gpu_mode": case "gpu_vendor": case "gpu_renderer": return "hardware";
    case "humanize": case "human_preset": case "auto_launch": case "capture_preview": case "restore_tabs": case "start_urls": return "behavior";
    case "allow_3p_cookies": case "transparent_proxy": case "portable_cookies": case "search_engine": return "compatibility";
    case "extension_paths": case "launch_args": return "extensions";
    case "signup": case "passkeys": return "logins";
    default: return "identity";
  }
}

/** The sheets over the main window (Swift `enum Sheet`). `group` without a group is a new one. */
export type Sheet =
  | { kind: "clear"; ids: string[] }
  | { kind: "bulkCreate" }
  | { kind: "templates" }
  | { kind: "group"; group?: ProfileGroup }
  | { kind: "warmup"; ids: string[] }
  | { kind: "sync"; ids: string[] }
  | { kind: "proxy"; ids: string[] }
  | { kind: "login"; profileId: string; login?: Login }
  | { kind: "importLogins"; profileId: string; name: string }
  | { kind: "backup"; ids: string[] }
  | { kind: "backupAll" }
  | { kind: "restore"; file?: string }
  | { kind: "addProxies" }
  | { kind: "geoProxy"; ids?: string[] }
  | { kind: "bulkCheck" }
  | { kind: "check"; id: string }
  | { kind: "changeIp"; id: string }
  | { kind: "mobilerunProxies" }
  | { kind: "newMobilerunProxy"; profileId?: string }
  | { kind: "newPhone" }
  | { kind: "newCloudBrowser"; login?: string }
  | { kind: "newCloudRun" }
  | { kind: "cloudLogin"; name?: string }
  | { kind: "cloudRename"; id: string }
  | { kind: "cloudShare"; id: string; video?: boolean }
  | { kind: "cloudCookies"; id: string }
  | { kind: "signup"; profileId?: string; url?: string }
  | { kind: "accountLogin"; id: string };

/** Swift `sheet.id`. */
export function sheetId(s: Sheet): string {
  switch (s.kind) {
    case "clear": return "clear";
    case "bulkCreate": return "bulk";
    case "templates": return "templates";
    case "group": return `group-${s.group?.id ?? "new"}`;
    case "warmup": return "warmup";
    case "sync": return "sync";
    case "proxy": return "proxy";
    case "addProxies": return "addProxies";
    case "geoProxy": return "geoProxy";
    case "bulkCheck": return "bulkCheck";
    case "newPhone": return "newPhone";
    case "newCloudBrowser": return "newCloudBrowser";
    case "newCloudRun": return "newCloudRun";
    case "cloudLogin": return `cloudLogin-${s.name ?? "new"}`;
    case "cloudRename": return `cloudRename-${s.id}`;
    case "cloudShare": return `cloudShare-${s.id}-${s.video ? "video" : "live"}`;
    case "cloudCookies": return `cloudCookies-${s.id}`;
    case "signup": return "signup";
    case "accountLogin": return `accountLogin-${s.id}`;
    case "check": return `check-${s.id}`;
    case "changeIp": return `changeIp-${s.id}`;
    case "mobilerunProxies": return "mobilerunProxies";
    case "newMobilerunProxy": return `newMobilerunProxy-${s.profileId ?? "pool"}`;
    case "login": return `login-${s.login?.id ?? "new"}`;
    case "importLogins": return `importLogins-${s.profileId}`;
    case "backup": return "backup";
    case "backupAll": return "backupAll";
    case "restore": return "restore";
  }
}

/** Browsers this computer can have but doesn't yet, downloading: on a new computer's first start the AliasMode
 *  engines, and CloakBrowser or Clearcote once its license key is in. `done` of `total` bytes. */
export interface FirstSetup {
  done: number;
  total: number;
  /** A server gave no size ahead, so `total` is partly a guess. */
  estimated: boolean;
  labels: string[];
  /** Why the download stopped, once it has. */
  error?: string;
}

/** The order the profile list is in, when it isn't the order they were made in. */
export interface ProfileSort {
  key: "name" | "launched" | "run";
  ascending: boolean;
}

export interface Notice {
  readonly id: string;
  text: string;
  isError: boolean;
}

/** The editable copy of the selected profile. `base` is what's saved. Views edit `fields` through
 *  `app.setField(key, value)` or `app.editFields(f => …)`, which also clear the save error. */
export class ProfileDraft {
  id: string;
  base: ProfileFields;
  fields: ProfileFields;

  constructor(id: string, base: ProfileFields, fields: ProfileFields) {
    this.id = id;
    this.base = profileFields(base);
    this.fields = profileFields(fields);
  }

  get isDirty(): boolean {
    return !deepEqual(this.fields, this.base);
  }

  /** The settings that differ from what's saved, by their names on the wire. */
  get changed(): string[] {
    if (!this.isDirty) return [];
    const a = this.fields as unknown as Record<string, unknown>, b = this.base as unknown as Record<string, unknown>;
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].filter((k) => !deepEqual(a[k], b[k])).sort();
  }

  /** Takes on a newer saved profile. Settings the user hasn't touched follow it (a bulk "move to group", a tag a
   *  warm-up added); edited ones keep the user's value. */
  follow(saved: ProfileFields): void {
    const now = profileFields(saved);
    if (deepEqual(now, this.base)) return;
    const was = this.base as unknown as Record<string, unknown>, next = now as unknown as Record<string, unknown>;
    const mine = profileFields(this.fields) as unknown as Record<string, unknown>;
    for (const key of new Set([...Object.keys(was), ...Object.keys(next)])) {
      if (!deepEqual(mine[key], was[key])) continue;
      if (next[key] === undefined) delete mine[key];
      else mine[key] = cloneJSON(next[key]);
    }
    this.base = now;
    this.fields = mine as unknown as ProfileFields;
  }
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export class AppModel {
  readonly api: API;
  readonly flows: FlowModel;
  readonly phones: PhonesModel;
  readonly cloud: CloudModel;
  readonly accounts: AccountsModel;
  readonly plans: PlansModel;

  // What the core holds.
  profiles: Profile[] = [];
  groups: ProfileGroup[] = [];
  statuses: Record<string, StatusInfo> = {};
  warmups: Record<string, Warmup> = {};
  /** The persona packs warm-ups can use, by name. */
  personas: Persona[] = [];
  /** The proxy pool, each with the profiles that use it. */
  proxyPool: PoolProxy[] = [];
  /** Cumulative proxy/network bytes and blocked image/video counts per profile. */
  traffic: Record<string, ProfileTraffic> = {};
  /** Bumped whenever the core reports a passkey added, updated or removed. */
  passkeysVersion = 0;
  searchEventsVersion = 0;
  /** Pool proxies being checked or given a new IP right now. Replace it; a Set isn't watched in place. */
  proxiesBusy: Set<string> = new Set();
  /** Each profile's Google sign-in, by id: from its cookies, with the last live check. */
  google: Record<string, GoogleInfo> = {};
  /** Profiles whose Google sign-in is being checked right now. Replace it; a Set isn't watched in place. */
  googleBusy: Set<string> = new Set();
  sync: SyncState | undefined = undefined;
  info: RuntimeInfo | undefined = undefined;
  /** The Telegram bot's state, while Settings shows its tab. */
  telegram: TelegramState | undefined = undefined;
  infoLoaded = false;
  /** Why the browser and key check couldn't be done, if it couldn't. */
  infoError: string | undefined = undefined;
  enginesError: string | undefined = undefined;
  clearcoteKeyCount = 0;
  engines: Record<string, EngineInfo> = {};
  /** The extension library, every profile's to use. */
  extensions: ExtensionInfo[] = [];
  installing: Engine | undefined = undefined;
  loaded = false;
  /** Why the profiles couldn't be read, while they can't: the list then says so, instead of looking like an
   *  account with no profiles in it. */
  loadError: string | undefined = undefined;
  coreStopped = false;
  /** Why the core ended, when it said. */
  coreStoppedWhy: string | undefined = undefined;
  /** Set while a new computer's first start downloads the browsers; the window shows the wait instead of the app. */
  firstSetup: FirstSetup | undefined = undefined;
  /** The core is downloading for `firstSetup`, so its progress counts. A report that arrives after the answer doesn't. */
  private settingUp = false;
  /** Settings gained a key while a download ran, so look again once it's done. */
  private setupAgain = false;

  // What the window shows.
  sidebar: SidebarItem = { kind: "all" };
  /** The profile whose settings are open. */
  open: string | undefined = undefined;
  /** The rows ticked in the list. Replace it (`app.selection = new Set(...)`); a Set isn't watched in place. */
  selection: Set<string> = new Set();
  search = "";
  /** The quick filters that are on: a profile must match every one. Replace it; a Set isn't watched in place. */
  filters: Set<ProfileFilter> = new Set();
  /** Profiles whose latest flow run failed. */
  runFailed: Set<string> = new Set();
  proxyWatch: ProxyWatch | undefined = undefined;
  /** Profiles being moved off a dead proxy right now. */
  replacing: Set<string> = new Set();
  /** The last check of several profiles; it carries on when its sheet is closed. */
  bulkCheck: { ids: string[]; rows: Record<string, BulkCheckRow>; running: boolean } = { ids: [], rows: {}, running: false };
  private bulkStop = false;
  private failuresTimer: ReturnType<typeof setTimeout> | undefined = undefined;
  /** Set to put the cursor in the search field; the field clears it once it has. */
  searching = false;
  sort: ProfileSort | undefined = undefined;
  tab: EditorTab = "identity";
  sheet: Sheet | undefined = undefined;
  deleting: string[] | undefined = undefined;
  /** The profiles the user is being asked about giving new fingerprint seeds. */
  reseeding: string[] | undefined = undefined;
  notice: Notice | undefined = undefined;
  /** What to do once the user has decided about unsaved changes ("Save changes to “…”?"). */
  pending: (() => void) | undefined = undefined;
  /** Set to put the cursor in the name field of a profile, flow or scraper just made; its page clears it once it has. */
  focusName = false;
  /** A restore from a backup is going on (the Restore sheet sets it). Quitting then waits for it to end. */
  restoring = false;
  /** Quitting was asked while a restore ran: what to do once it has ended. The Restore sheet says "Finishing the
   *  restore…" meanwhile. */
  quitAfterRestore: (() => void) | undefined = undefined;

  // The Settings page's edits, kept here so Save, Revert and the questions about unsaved changes reach them.
  settingsDraft: AppSettings | undefined = undefined;
  settingsSaved: AppSettings | undefined = undefined;
  settingsError: string | undefined = undefined;
  savingSettings = false;
  /** What to do once the user has decided about unsaved settings ("Save changes to Settings?"): leaving the page,
   *  closing the window, quitting. */
  settingsPending: (() => void) | undefined = undefined;

  private lastTicked: string | undefined = undefined;
  draft: ProfileDraft | undefined = undefined;
  saving = false;
  saveError: string | undefined = undefined;
  private shownUpdate = false;
  private stopEvents: (() => void) | undefined = undefined;
  /** Status events that come while the first read of every status is out (`start`). */
  private statusNews = ref({ told: undefined as StatusInfo[] | undefined });
  /** The order of the reads of the profile list, the proxy pool and the warm-ups: an answer overtaken by a later one
   *  is dropped (see `ReadOrder`). Not shown: kept out of the observable tree. */
  private listOrder = ref(new ReadOrder());
  private poolOrder = ref(new ReadOrder());
  private warmupOrder = ref(new ReadOrder());

  constructor(api: API) {
    this.api = ref(api);
    this.flows = new FlowModel(this.api);
    this.phones = new PhonesModel(this.api);
    this.cloud = new CloudModel(this.api);
    this.accounts = new AccountsModel(this.api);
    this.plans = new PlansModel(this.api);
  }

  get settingsDirty(): boolean {
    return this.settingsDraft !== undefined && !deepEqual(this.settingsDraft, this.settingsSaved);
  }
  /** The Settings page is the one showing: Save and Revert mean its edits. (A stored flag set by the Settings window
   *  in Swift; here it follows the sidebar, so don't assign it.) */
  get settingsInFront(): boolean {
    return this.sidebar.kind === "settings";
  }
  /** The proxy pool's page is the one showing. */
  get inProxies(): boolean {
    return this.sidebar.kind === "proxies";
  }
  /** The Phones page (or a phone's) is the one showing. */
  get inPhones(): boolean {
    return this.sidebar.kind === "phones";
  }

  /** The Cloud Browsers page (or a browser's, or a run's) is the one showing. */
  get inCloud(): boolean {
    return this.sidebar.kind === "cloud";
  }
  /** The Accounts page is the one showing. */
  get inAccounts(): boolean {
    return this.sidebar.kind === "accounts";
  }
  /** The Clean Up page is the one showing. */
  get inCleanup(): boolean {
    return this.sidebar.kind === "cleanup";
  }
  /** A page that isn't the profiles' is showing: a profile opened from elsewhere goes back to the profile list. */
  get awayFromProfiles(): boolean {
    return this.inAutomations || this.settingsInFront || this.inProxies || this.inPhones || this.inCloud || this.inAccounts || this.inPlans || this.inCleanup;
  }

  /** The Run Plans or Schedules page is the one showing. */
  get inPlans(): boolean {
    return this.sidebar.kind === "plans" || this.sidebar.kind === "schedules";
  }

  // MARK: Start

  /** Loads everything and starts listening to the core. Resolves when the first load is done. */
  async start(): Promise<void> {
    this.stopEvents?.();
    this.stopEvents = this.api.backend.onEvent((e) => this.handle(e));
    void this.prepare();
    await this.loadProfiles();
    this.loaded = true;
    void this.loadGoogle();
    void this.attempt(() => this.loadRunFailures());
    void this.attempt(async () => void (this.proxyWatch = await this.api.getProxyWatch()));
    void this.loadInfo();
    void this.loadEngines();
    await this.attempt(async () => {
      const told: StatusInfo[] = [];
      this.statusNews.told = told;
      const list = await this.api.statuses().finally(() => (this.statusNews.told = undefined));
      const statuses: Record<string, StatusInfo> = {};
      for (const s of list) statuses[s.id] = s;
      for (const s of told) statuses[s.id] = s; // told while the read was out: newer than what it brings
      this.statuses = statuses;
      await this.loadWarmups();
      await this.loadPersonas();
      this.sync = await this.api.syncState();
    });
    await this.flows.load();
    void this.accounts.load(); // the sidebar counts the accounts that need the person
    void this.plans.load().catch(() => undefined); // the sidebar counts plans and schedules
    try {
      this.showUpdate(await this.api.browserUpdates());
    } catch {
      // Swift: try? — no notice when the check itself can't be asked.
    }
  }

  private handle(event: CoreEvent): void {
    const payload = event.payload as JSONValue;
    switch (event.name) {
      case "claude-stream":
        dispatchClaudeStream(payload);
        break;
      case "profile-status": {
        const s = payload as unknown as StatusInfo;
        if (!s || typeof s.id !== "string") return;
        this.statuses = { ...this.statuses, [s.id]: s };
        this.statusNews.told?.push(s);
        if (s.status === "error" && s.error) this.notify(s.error, true);
        if (s.status === "stopped" || s.status === "error") {
          this.flows.browserClosed(s.id);
          void this.loadGoogle([s.id]); // its cookies may hold a new sign-in, or none
        }
        if (s.status === "running") void this.attempt(() => this.reload()); // its "last launched" changed
        break;
      }
      case "warmup-changed":
        void this.attempt(() => this.loadWarmups());
        break;
      case "profiles-changed": {
        void this.attempt(() => this.reload()); // the core changed one itself (a warm-up's tag, the Automation API, Telegram)
        // Only the profile the core names (a run or a warm-up starting in it says so each time): reading every
        // profile's cookie file for each would be slow with many. None named: all of them.
        const ids = typeof payload === "string" ? [payload] : Array.isArray(payload) ? payload.filter((x): x is string => typeof x === "string") : undefined;
        this.googleSoon(ids);
        break;
      }
      case "google-changed": {
        const g = payload as unknown as GoogleInfo;
        if (g && typeof g.id === "string") this.setGoogle(g);
        break;
      }
      case "telegram-changed":
        if (this.telegram) void this.attempt(() => this.loadTelegram());
        break;
      case "extensions-changed":
        void this.attempt(() => this.loadExtensions()); // the update check found a newer build, or one fewer
        break;
      case "proxies-changed":
        void this.attempt(() => this.loadProxyPool());
        break;
      case "traffic-changed":
        void this.attempt(() => this.loadTraffic());
        break;
      case "passkeys-changed":
        this.passkeysVersion += 1;
        break;
      case "search-event":
        this.searchEventsVersion += 1;
        break;
      case "phone-warmup-changed":
        void this.phones.loadWarmups();
        break;
      case "phones-changed":
        void this.phones.load(); // a new phone's auto-stop took, after it came up
        break;
      case "captcha-notice": // Solve captchas while I browse
      case "phone-notice":
      case "proxy-notice": {
        const text = member(payload, "text");
        if (typeof text === "string" && text !== "") this.notify(text, member(payload, "error") === true);
        break;
      }
      case "sync-changed":
        this.sync = payload === null || payload === undefined ? undefined : (payload as unknown as SyncState);
        break;
      case "browsers-updated":
        this.showUpdate(payload);
        break;
      case "setup-progress": {
        const total = asNumber(member(payload, "total"));
        if (this.settingUp && total !== undefined && total > 0) {
          this.firstSetup = {
            done: asNumber(member(payload, "done")) ?? 0,
            total,
            estimated: asBool(member(payload, "estimated")) ?? false,
            labels: (asArray(member(payload, "labels")) ?? []).filter((x): x is string => typeof x === "string"),
          };
        }
        break;
      }
      case "core-exit":
        this.coreStopped = true;
        if (typeof payload === "string" && payload !== "") this.coreStoppedWhy = payload;
        break;
      default:
        if (event.name === "runs-changed") this.runFailuresSoon();
        if (event.name.startsWith("cloud-")) this.cloud.handle(event.name, event.payload);
        else if (!this.accounts.handle(event.name, event.payload)) {
          if (event.name === "plans-changed" || event.name === "schedules-changed") this.plans.handle(event.name);
          this.flows.handle(event);
        }
    }
  }

  /** Downloads the browsers this computer is missing, showing the wait while it does: at every start (a new
   *  computer's first, or one after a download stopped), after a license key is saved, and for Try Again. When
   *  nothing is missing the core answers at once and nothing shows. */
  async prepare(): Promise<void> {
    if (this.settingUp) {
      this.setupAgain = true;
      return;
    }
    this.settingUp = true;
    try {
      if (this.firstSetup) this.firstSetup.error = undefined;
      try {
        await this.api.setup();
        this.settingUp = false;
        if (this.firstSetup) {
          this.firstSetup = undefined;
          this.notify("The browsers are ready");
          await this.loadEngines();
        }
      } catch (e) {
        this.settingUp = false;
        if (this.firstSetup) this.firstSetup.error = errorText(e);
        else this.notify(`Couldn't download the browsers: ${errorText(e)}`, true);
      }
    } finally {
      if (this.setupAgain && this.firstSetup?.error === undefined) {
        this.setupAgain = false;
        void this.prepare();
      }
    }
  }

  /** Browsers update themselves at every start; say what changed, once. */
  private showUpdate(updates: JSONValue): void {
    if (this.shownUpdate || updates === null || updates === undefined) return;
    this.shownUpdate = true;
    const n = updateNotice(updates);
    if (n) this.notify(n.text, n.isError);
    void (async () => {
      await this.loadInfo();
      await this.loadEngines();
    })();
  }

  // MARK: Notices and errors

  /** Shows a notice at the bottom of the window: 3 seconds, or 8 for an error. */
  notify(text: string, error = false): void {
    const n: Notice = { id: crypto.randomUUID(), text, isError: error };
    this.notice = n;
    setTimeout(() => {
      if (this.notice?.id === n.id) this.notice = undefined;
    }, error ? 8000 : 3000);
  }

  /** Takes down the notice showing, if it is this one: a "Recording…" notice once the recording has ended. */
  unnotify(text: string): void {
    if (this.notice?.text === text) this.notice = undefined;
  }

  /** Runs a request and shows what went wrong, if anything did. Resolves to whether it worked. */
  async attempt(work: () => Promise<void>): Promise<boolean> {
    try {
      await work();
      return true;
    } catch (e) {
      this.notify(errorText(e), true);
      return false;
    }
  }

  /** `attempt` without waiting for it. */
  run(work: () => Promise<void>): void {
    void this.attempt(work);
  }

  // MARK: Loading

  /** The first read of the profiles, and Try Again after one that failed. */
  async loadProfiles(): Promise<void> {
    try {
      await this.reload();
    } catch (e) {
      this.loadError = errorText(e);
    }
  }

  async reload(): Promise<void> {
    const asked = this.listOrder.ask();
    const [ps, gs] = await Promise.all([this.api.listProfiles(), this.api.listGroups()]);
    // Overtaken by a later read, or by a change made here (which reads again): what this one brings is older, and
    // would take a profile just made off the list or put a saved one back as it was.
    if (!this.listOrder.take(asked)) return;
    this.loadError = undefined;
    this.profiles = ps;
    this.groups = gs;
    const known = new Set(ps.map((p) => p.id));
    this.selection = new Set([...this.selection].filter((id) => known.has(id)));
    if (this.open !== undefined && !known.has(this.open)) this.open = undefined;
    this.syncDraft();
    await Promise.all([this.loadProxyPool(), this.loadTraffic()]); // which profiles use each proxy and their data usage
  }

  /** Puts profiles the core just made, copied or saved into the list. A read of the list still out was asked for
   *  before them: it is dropped, and the list read again. */
  keepProfiles(got: Profile[]): void {
    this.profiles = withProfiles(this.profiles, got);
    if (this.listOrder.overtake()) void this.attempt(() => this.reload());
  }

  /** Reads whether profiles' cookies hold a Google sign-in (all of them, or those given). Quietly: a failure leaves
   *  what was shown. */
  async loadGoogle(ids?: string[]): Promise<void> {
    const asked = ++this.googleSeq;
    try {
      const got = await this.api.googleStatus(ids);
      // A live check that answered while this read was out isn't put back to what the read found before it.
      this.google = mergeGoogle(this.google, got, ids === undefined, asked, this.googleStamps);
    } catch {
      // Only a hint on each row: the next load tries again.
    }
  }

  /** Numbers the Google reads and live answers in the order they happen (see `mergeGoogle`). Not shown: kept out of
   *  the observable tree. */
  private googleSeq = 0;
  private googleStamps = ref({} as Record<string, number>) as Record<string, number>;

  /** Profiles whose sign-in is to be read again in a moment ("all" for every one): a burst of changes is one read. */
  private googleDue: Set<string> | "all" | undefined = undefined;

  /** Reads the Google sign-in of these profiles (all when undefined) half a second from now, with any others asked
   *  for meanwhile. */
  private googleSoon(ids: string[] | undefined): void {
    const first = this.googleDue === undefined;
    if (ids === undefined || this.googleDue === "all") this.googleDue = "all";
    else this.googleDue = ref(new Set([...(this.googleDue ?? []), ...ids]));
    if (!first) return;
    setTimeout(() => {
      const due = this.googleDue;
      this.googleDue = undefined;
      if (due === "all") void this.loadGoogle();
      else if (due && due.size > 0) void this.loadGoogle([...due]);
    }, 500);
  }

  /** A live answer about one profile's Google sign-in. */
  private setGoogle(g: GoogleInfo): void {
    this.googleStamps[g.id] = ++this.googleSeq;
    this.google = { ...this.google, [g.id]: g };
  }

  private googleWorking(id: string, on: boolean): void {
    const next = new Set(this.googleBusy);
    if (on) next.add(id);
    else next.delete(id);
    this.googleBusy = next;
  }

  /** Checks the Google sign-in of closed profiles, two at a time: a hidden browser opens each on its own proxy and
   *  goes to Gmail. One profile's answer is told in a notice; several are counted. */
  checkGoogle(ids: string[]): void {
    const open = ids.filter((id) => this.isActive(id));
    const todo = ids.filter((id) => !this.isActive(id) && !this.googleBusy.has(id));
    if (open.length > 0 && todo.length === 0) {
      this.notify(open.length === 1 ? "This profile is open. Close it to check its Google sign-in." : "These profiles are open. Close them to check their Google sign-in.", true);
      return;
    }
    // Asked again for profiles already being checked: those checks say how they went.
    if (todo.length === 0) return;
    for (const id of todo) this.googleWorking(id, true);
    const states: GoogleState[] = [];
    let failed = 0;
    let lastError = "";
    const queue = [...todo];
    const worker = async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        try {
          const g = await this.api.googleCheck(id);
          this.setGoogle(g);
          if (g.live) states.push(g.live.state);
        } catch (e) {
          failed += 1;
          lastError = errorText(e);
        }
        this.googleWorking(id, false);
      }
    };
    void (async () => {
      await Promise.all([worker(), worker()]);
      if (todo.length === 1 && open.length === 0) {
        const name = this.profiles.find((p) => p.id === todo[0])?.name ?? "Profile";
        const live = this.google[todo[0]]?.live;
        if (lastError) this.notify(`${name}: ${lastError}`, true);
        else if (live) this.notify(`${name}: ${live.title}${live.email ? ` (${live.email})` : ""}`, live.state !== "working" && live.state !== "none");
      } else {
        this.notify(googleSummary(states, failed, open.length) + (lastError && failed === 1 ? ` ${lastError}` : ""), failed > 0 || open.length > 0);
      }
    })();
  }

  async loadProxyPool(): Promise<void> {
    const asked = this.poolOrder.ask();
    const pool = await this.api.listProxyPool();
    if (this.poolOrder.take(asked)) this.proxyPool = pool; // each checked proxy asks for a read: the last one asked counts
  }

  async loadTraffic(): Promise<void> {
    try {
      this.traffic = await this.api.listProfileTraffic();
    } catch {
      // Quietly keep the last readings on transient errors.
    }
  }

  resetTraffic(profileId: string): void {
    this.run(async () => {
      await this.api.resetProfileTraffic(profileId);
      await this.loadTraffic();
      this.notify("Data meter reset");
    });
  }

  private proxiesWorking(ids: string[], on: boolean): void {
    const next = new Set(this.proxiesBusy);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    this.proxiesBusy = next;
  }

  /** Checks pool proxies: does each answer, its exit IP and country, how fast. The list fills in as each is done. */
  checkPoolProxies(ids: string[]): void {
    const todo = ids.filter((id) => !this.proxiesBusy.has(id));
    if (todo.length === 0) return;
    this.proxiesWorking(todo, true);
    void (async () => {
      try {
        const ok = await this.api.checkPoolProxies(todo);
        this.notify(todo.length === 1 ? (ok === 1 ? "The proxy answered" : "The proxy didn't answer") : `${ok} of ${todo.length} proxies answered`, ok < todo.length);
      } catch (e) {
        this.notify(errorText(e), true);
      } finally {
        this.proxiesWorking(todo, false);
        await this.attempt(() => this.loadProxyPool());
      }
    })();
  }

  /** Opens a pool proxy's change-IP link, or switches the phone it runs on, and checks it again. */
  changeProxyIp(id: string): void {
    if (this.proxiesBusy.has(id)) return;
    const phone = this.proxyPool.find((p) => p.id === id)?.phone;
    this.proxiesWorking([id], true);
    void (async () => {
      try {
        const { before, check, way } = await this.api.changeProxyIp(id);
        const done = way === "link" ? "The link was opened" : way === "airplane" ? "Airplane mode went on and off" : "Mobile data went off and on";
        if (way === "data" && phone?.way === "airplane") this.notify("This Android can't switch airplane mode from a computer, so Masq switched its mobile data instead.");
        if (!check.ok) this.notify(`${done}, but the proxy didn't answer afterwards: ${check.error ?? "no exit IP"}`, true);
        else if (before && check.ip === before) this.notify(`The proxy is still on ${before}. Some providers take longer: check it again in a minute.`, true);
        else this.notify(`New IP: ${check.ip}${check.country ? ` (${check.country})` : ""}`);
      } catch (e) {
        this.notify(errorText(e), true);
      } finally {
        this.proxiesWorking([id], false);
        await this.attempt(() => this.loadProxyPool());
      }
    })();
  }

  /** Takes proxies out of the pool. Profiles that use one keep it. */
  deletePoolProxies(ids: string[]): void {
    this.run(async () => {
      await this.api.deletePoolProxies(ids);
      await this.loadProxyPool();
      this.notify(ids.length === 1 ? "Proxy taken out of the pool" : `${ids.length} proxies taken out of the pool`);
    });
  }

  private apiErrorTold = false;
  private restoreUndoneTold = false;

  /** The Restore sheet's restore has ended, finished or not: a quit that waited for it goes on now. */
  restoreEnded(): void {
    this.restoring = false;
    const go = this.quitAfterRestore;
    this.quitAfterRestore = undefined;
    go?.();
  }

  /** Quitting while a restore runs, and the person won't wait: it stops and undoes what it did (or, in the last
   *  seconds of a whole-Masq restore, finishes), then the quit goes on. */
  stopRestore(): void {
    void this.attempt(async () => {
      await this.api.stopRestore();
    });
  }

  async loadInfo(): Promise<void> {
    try {
      this.info = await this.api.runtimeInfo();
      this.infoError = undefined;
      // Said once, when it is first seen (at start, as a rule): Settings goes on showing it.
      if (this.info?.api_error && !this.apiErrorTold) this.notify(`The Automation API isn't running: ${this.info.api_error}. Choose another port in Settings.`, true);
      this.apiErrorTold = Boolean(this.info?.api_error);
      // Said once: the core undid, as it started, a restore that a force quit or a crash had stopped part-way.
      if (this.info?.restore_undone && !this.restoreUndoneTold) {
        this.restoreUndoneTold = true;
        this.notify(this.info.restore_undone, true);
      }
    } catch (e) {
      this.info = undefined;
      this.infoError = errorText(e);
    }
    this.infoLoaded = true;
    try {
      const s = await this.api.getSettings();
      this.clearcoteKeyCount = s.clearcote_keys.length;
    } catch {
      // Swift: try?
    }
  }

  async loadWarmups(): Promise<void> {
    const asked = this.warmupOrder.ask();
    const list = await this.api.listWarmups();
    if (!this.warmupOrder.take(asked)) return;
    const out: Record<string, Warmup> = {};
    for (const w of list) out[w.profile_id] = w;
    this.warmups = out;
  }

  async loadPersonas(): Promise<void> {
    this.personas = await this.api.listPersonas();
  }

  async loadEngines(): Promise<void> {
    try {
      this.engines = await this.api.listEngines();
      this.enginesError = undefined;
    } catch (e) {
      this.enginesError = errorText(e);
    }
  }

  async loadExtensions(): Promise<void> {
    this.extensions = await this.api.listExtensions();
  }

  /** The only screen sizes a browser can show to sites, or undefined when it takes any. AliasMode Firefox copies real
   *  computers, so its runner reports the sizes those have; the list changes when that data is updated. */
  screenSizes(engine: Engine): number[][] | undefined {
    return this.engines[engine]?.screens ?? undefined;
  }
  /** Whether the profile's browser can show its screen size. Where it can't, sites see a screen the browser picked itself. */
  screenFits(f: ProfileFields): boolean {
    const sizes = this.screenSizes(f.engine);
    return engineScreenFromSeed(f.engine) || sizes === undefined || sizes.some((s) => s[0] === f.screen_w && s[1] === f.screen_h);
  }

  install(engine: Engine): void {
    this.installing = engine;
    void (async () => {
      if (await this.attempt(() => this.api.installEngine(engine))) this.notify(`${engineName(engine)} is ready`);
      this.installing = undefined;
      await this.loadEngines();
    })();
  }

  // MARK: What's selected

  /** The profile being edited. */
  get selected(): Profile | undefined {
    return this.open !== undefined ? this.profile(this.open) : undefined;
  }
  /** The profiles a menu command acts on: the open one, or the ticked rows the list shows. */
  get targets(): string[] {
    return this.open !== undefined ? [this.open] : this.ticked;
  }
  /** The ticked rows the list shows now: one ticked and then hidden (it stopped, a search left it out) isn't acted on. */
  get ticked(): string[] {
    return this.visible.map((p) => p.id).filter((id) => this.selection.has(id));
  }
  /** The profile whose settings "Create Several" can copy: the open one, or the only ticked row. */
  get template(): Profile | undefined {
    const ticked = this.ticked;
    return this.selected ?? (ticked.length === 1 ? this.profile(ticked[0]) : undefined);
  }
  profile(id: string): Profile | undefined {
    return this.profiles.find((p) => p.id === id);
  }
  /** Swift `profiles(_ ids:)` (renamed: `profiles` is the list itself here). */
  profilesWith(ids: string[]): Profile[] {
    return this.profiles.filter((p) => ids.includes(p.id));
  }
  name(id: string): string {
    return this.profile(id)?.name ?? id;
  }
  group(id: string | null | undefined): ProfileGroup | undefined {
    return this.groups.find((g) => g.id === id);
  }

  get runningIds(): Set<string> {
    return new Set(Object.values(this.statuses).filter((s) => browserStateIsActive(s.status)).map((s) => s.id));
  }
  get warmingIds(): Set<string> {
    return new Set(Object.values(this.warmups).filter(warmupIsOpen).map((w) => w.profile_id));
  }
  isActive(id: string): boolean {
    const s = this.statuses[id];
    return s !== undefined && browserStateIsActive(s.status);
  }

  count(item: SidebarItem): number {
    switch (item.kind) {
      case "all": return this.profiles.length;
      case "running": return this.runningIds.size;
      case "warming": return this.warmingIds.size;
      case "ungrouped": return this.profiles.filter((p) => p.group_id == null).length;
      case "group": return this.profiles.filter((p) => p.group_id === item.id).length;
      case "flows": return this.flows.plainFlows.length;
      case "scrapers": return this.flows.scrapers.length;
      case "search": return this.flows.searchBoosts.length;
      case "accounts": return this.accounts.accounts.filter((a) => a.status === "needs_you").length;
      case "plans": return this.plans.plans.length;
      case "schedules": return this.plans.schedules.length;
      case "proxies": return this.proxyPool.length;
      case "phones": return this.phones.phones.length;
      case "cloud": return this.cloud.sessions.filter((x) => x.masq_held !== undefined).length;
      case "cleanup":
      case "settings": return 0;
    }
  }

  get listTitle(): string {
    const s = this.sidebar;
    switch (s.kind) {
      case "all": return "All profiles";
      case "running": return "Running";
      case "warming": return "Warming up";
      case "ungrouped": return "Ungrouped";
      case "group": return this.group(s.id)?.name ?? "Group";
      case "flows": return "Flows";
      case "scrapers": return "Scrapers";
      case "search": return "Search Traffic";
      case "accounts": return "Accounts";
      case "plans": return "Run Plans";
      case "schedules": return "Schedules";
      case "proxies": return "Proxies";
      case "phones": return "Phones";
      case "cloud": return "Cloud Browsers";
      case "cleanup": return "Clean Up";
      case "settings": return "Settings";
    }
  }

  /** Whether the sidebar's choice includes this profile, before any search or filter. */
  inSidebar(p: Profile, running = this.runningIds, warming = this.warmingIds): boolean {
    const side = this.sidebar;
    if (side.kind === "running") return running.has(p.id);
    if (side.kind === "warming") return warming.has(p.id);
    if (side.kind === "ungrouped") return p.group_id == null;
    if (side.kind === "group") return p.group_id === side.id;
    return true;
  }

  /** The profiles the list shows: the sidebar's choice, narrowed by the search, in the chosen order. */
  get visible(): Profile[] {
    const q = this.search.trim().toLowerCase();
    const running = this.runningIds, warming = this.warmingIds;
    const shown = this.profiles.filter((p) => {
      if (!this.inSidebar(p, running, warming)) return false;
      if (this.filters.size > 0) {
        const facts = this.filterFacts(p);
        for (const f of this.filters) if (!matchesFilter(f, facts)) return false;
      }
      if (q === "") return true;
      return p.name.toLowerCase().includes(q) || p.proxy.toLowerCase().includes(q) || p.notes.toLowerCase().includes(q) || p.tags.some((t) => t.tag.toLowerCase().includes(q));
    });
    const sort = this.sort;
    if (!sort) return shown;
    const when = (p: Profile): string => (sort.key === "run" ? p.last_run_at : p.last_launched_at) ?? "";
    const sorted = sort.key === "name"
      ? [...shown].sort((a, b) => collator.compare(a.name, b.name))
      : [...shown].sort((a, b) => (when(a) < when(b) ? -1 : when(a) > when(b) ? 1 : 0));
    return sort.ascending ? sorted : sorted.reverse();
  }

  // MARK: Filters, dead proxies, checking many

  filterFacts(p: Profile): FilterFacts {
    const warmup = this.warmups[p.id];
    const google = googleView(this.google[p.id]).label;
    const lastSession = warmup?.sessions.filter((s) => s.state === "done" || s.state === "failed").at(-1);
    return {
      proxyFailing: this.deadProxy(p.id) !== undefined,
      warmed: p.tags.some((t) => t.tag === "Warmed"),
      gmailHeld: (warmup !== undefined && warmupGmailHeld(warmup)) || google === "Verify" || google === "Disabled",
      runFailed: p.last_run_name === "Warm-up" ? lastSession?.state === "failed" : this.runFailed.has(p.id),
      lastUsed: [p.last_launched_at ?? "", p.last_run_at ?? ""].sort()[1] || (p.created_at ?? ""),
    };
  }

  toggleFilter(filter: ProfileFilter): void {
    const next = new Set(this.filters);
    if (next.has(filter)) next.delete(filter);
    else next.add(filter);
    this.filters = next;
  }

  /** The pool proxy this profile is on, when its last check failed. */
  deadProxy(id: string): PoolProxy | undefined {
    return this.proxyPool.find((x) => x.check?.ok === false && x.used_by.includes(id));
  }

  async loadRunFailures(): Promise<void> {
    this.runFailed = new Set(await this.api.runFailures());
  }

  private runFailuresSoon(): void {
    if (this.failuresTimer !== undefined) return;
    this.failuresTimer = setTimeout(() => {
      this.failuresTimer = undefined;
      void this.attempt(() => this.loadRunFailures());
    }, 1500);
  }

  setProxyWatch(watch: ProxyWatch): void {
    this.run(async () => void (this.proxyWatch = await this.api.setProxyWatch(watch)));
  }

  replaceDeadProxies(ids: string[]): void {
    const todo = ids.filter((id) => this.deadProxy(id) !== undefined && !this.replacing.has(id));
    if (todo.length === 0) return;
    this.replacing = new Set([...this.replacing, ...todo]);
    this.run(async () => {
      try {
        const got = await this.api.replaceDeadProxies(todo);
        const failed = got.filter((r) => !r.replaced);
        const open = got.some((r) => r.replaced && this.isActive(r.profile_id));
        const lines = [`Replaced the proxy of ${got.length - failed.length} of ${plural(got.length, "profile")}.`];
        lines.push(...failed.map((r) => `${this.name(r.profile_id)}: ${r.message}`));
        if (open) lines.push("Open browsers use it from their next launch.");
        this.notify(lines.join("\n"), failed.length > 0);
        await this.reload();
      } finally {
        this.replacing = new Set([...this.replacing].filter((id) => !todo.includes(id)));
      }
    });
  }

  private checkRow(id: string, row: BulkCheckRow): void {
    this.bulkCheck = { ...this.bulkCheck, rows: { ...this.bulkCheck.rows, [id]: row } };
  }

  /** Runs Check Profile over several, showing the table as they come in. */
  checkProfiles(ids: string[]): void {
    this.sheet = { kind: "bulkCheck" };
    if (this.bulkCheck.running) {
      this.notify("A check is already running. Stop it or wait for it to finish.", true);
      return;
    }
    this.bulkStop = false;
    this.bulkCheck = { ids, running: true, rows: Object.fromEntries(ids.map((id) => [id, { state: "waiting" } as BulkCheckRow])) };
    void (async () => {
      await runQueue(
        ids,
        async (id) => {
          this.checkRow(id, { state: "running" });
          try {
            this.checkRow(id, { state: "done", result: await this.api.checkProfile(id) });
          } catch (e) {
            this.checkRow(id, { state: "waiting" });
            throw e;
          }
        },
        (id, e) => this.checkRow(id, { state: "error", error: errorText(e) }),
        () => this.bulkStop,
      );
      const rows = { ...this.bulkCheck.rows };
      for (const id of ids) if (rows[id].state === "waiting") rows[id] = { state: "stopped" };
      this.bulkCheck = { ids, rows, running: false };
      const passed = ids.filter((id) => rows[id].result && verdict(rows[id].result!) === "pass").length;
      if (this.sheet?.kind !== "bulkCheck") this.notify(`Profile check finished: ${passed} of ${ids.length} passed.`);
    })();
  }

  stopBulkCheck(): void {
    this.bulkStop = true;
  }

  /** A click on a column's heading: sort by it, then the other way, then back to the order profiles were made in.
   *  (Swift `sort(by:)`, renamed: `sort` is the order itself here.) */
  sortBy(key: ProfileSort["key"]): void {
    if (this.sort?.key !== key) this.sort = { key, ascending: key === "name" };
    else if (this.sort.ascending === (key === "name")) this.sort = { key, ascending: !this.sort.ascending };
    else this.sort = undefined;
  }

  /** Keeps the draft in step with the selected profile as saved. */
  private syncDraft(): void {
    const p = this.selected;
    if (!p) {
      this.draft = undefined;
      return;
    }
    if (this.draft?.id === p.id) this.draft.follow(profileFields(p));
    else this.draft = new ProfileDraft(p.id, profileFields(p), profileFields(p));
  }

  // MARK: Unsaved changes

  /** The Automations side of the window is showing (flows, scrapers or search traffic), not profiles. */
  get inAutomations(): boolean {
    return this.sidebar.kind === "flows" || this.sidebar.kind === "scrapers" || this.sidebar.kind === "search";
  }
  /** Whichever editor is showing has edits that aren't saved. (The Settings page's are `settingsDirty`.) */
  get dirty(): boolean {
    return this.inAutomations ? this.flows.dirty : this.draft?.isDirty === true;
  }
  get dirtyName(): string {
    const name = this.inAutomations ? this.flows.draft?.name : this.draft?.fields.name;
    if (name !== undefined && name.trim() !== "") return name;
    return this.inAutomations ? (this.flows.draft && flowIsScraper(this.flows.draft) ? "Untitled scraper" : this.flows.draft && flowIsSearchBoost(this.flows.draft) ? "Untitled campaign" : "Untitled flow") : "Untitled profile";
  }

  /** Runs `action` now, or after the user decides what to do with unsaved changes: the Settings page's (asked with
   *  `settingsPending`, as the Settings window asked when it closed) or the open profile's or flow's (`pending`). */
  guarded(action: () => void): void {
    commitEditing();
    if (this.settingsInFront && this.settingsDirty) this.settingsPending = action;
    else if (this.dirty) this.pending = action;
    else action();
  }

  /** Save and Revert mean the page in front: Settings, or the profile or flow open. */
  async saveCurrent(): Promise<boolean> {
    if (this.settingsInFront) return this.saveSettings();
    return this.inAutomations ? this.flows.save() : this.save();
  }
  discardCurrent(): void {
    if (this.settingsInFront) this.revertSettings();
    else if (this.inAutomations) this.flows.discard();
    else this.discard();
  }

  /** Whether the window may close (or the app quit) now; with unsaved changes it asks first, and `closeAnyway`
   *  runs once the question is answered. With the core gone nothing can be saved, so there is nothing to ask.
   *  For native.ts `guardClose` (Swift's CloseGuard and applicationShouldTerminate). */
  shouldClose(closeAnyway: () => void): boolean {
    if (this.coreStopped) return true;
    // A restore stopped halfway would have to be undone: the window stays until it has ended, then asks again
    // (about unsaved changes too) and closes.
    if (this.restoring) {
      this.quitAfterRestore = () => {
        if (this.shouldClose(closeAnyway)) closeAnyway();
      };
      return false;
    }
    commitEditing();
    if (this.settingsDirty) {
      if (!this.settingsInFront) this.sidebar = { kind: "settings" };
      this.settingsPending = closeAnyway;
      return false;
    }
    if (this.dirty) {
      this.pending = closeAnyway;
      return false;
    }
    return true;
  }

  // MARK: Settings

  private loadingSettings = false;

  /** What is stored. Unsaved edits are kept. Call it when the Settings page shows. */
  async loadSettings(): Promise<void> {
    if (this.settingsDirty || this.loadingSettings) return; // (the sidebar and the page both ask as it opens)
    this.loadingSettings = true;
    try {
      const s = await this.api.getSettings();
      if (this.settingsDirty) return; // edited while the answer was on its way: the edit stays
      this.settingsDraft = cloneJSON(s);
      this.settingsSaved = s;
      this.settingsError = undefined;
    } catch (e) {
      this.settingsError = errorText(e);
    } finally {
      this.loadingSettings = false;
    }
  }

  async loadTelegram(): Promise<void> {
    this.telegram = await this.api.telegramState();
  }

  private settingsQueue = ref(newQueue());
  /** Saves the Settings page's edits. Saves follow each other: a second press waits for the first, then finds
   *  nothing left to save. */
  saveSettings(): Promise<boolean> {
    return queued(this.settingsQueue, () => this.saveSettingsNow());
  }

  private async saveSettingsNow(): Promise<boolean> {
    commitEditing();
    const s = this.settingsDraft;
    if (!s || !this.settingsDirty) return true;
    const problem = connectionsProblem(s.ai_connections);
    if (problem !== undefined) {
      this.settingsError = problem;
      return false;
    }
    this.savingSettings = true;
    try {
      const before = this.settingsSaved;
      const sent = cloneJSON(s);
      const key = sent.claude_api_key.trim();
      if (key !== "" && (key !== before?.claude_api_key.trim() || sent.ai_model !== before?.ai_model)) {
        const aiBaseURL = (this.api.backend as { aiBaseURL?: string }).aiBaseURL;
        const why = aiBaseURL
          ? await claudeKeyProblem(key, sent.ai_model, aiBaseURL)
          : await this.api.claudeCheckKey(key, sent.ai_model);
        if (why) {
          this.settingsError = why;
          return false;
        }
      }
      const kept = await this.api.saveSettings(sent);
      const newKey = (now: string[], was: string[] | undefined) => now.some((k) => !(was ?? []).includes(k));
      if (newKey(kept.license_keys, before?.license_keys) || newKey(kept.clearcote_keys, before?.clearcote_keys)) {
        void this.prepare(); // a new key: its browser downloads now, not at its first launch
      }
      const mrChanged =
        kept.mobilerun_key !== before?.mobilerun_key ||
        !deepEqual(kept.mobilerun_keys ?? [], before?.mobilerun_keys ?? []);
      if (mrChanged) {
        this.phones.reset(); // keys changed: reload phones across all configured accounts
        if ((kept.mobilerun_keys?.length ?? 0) > 0 || kept.mobilerun_key !== "") void this.phones.load();
      }
      if (
        kept.clearcote_api_key !== before?.clearcote_api_key ||
        kept.brightdata_username !== before?.brightdata_username ||
        kept.brightdata_password !== before?.brightdata_password ||
        kept.brightdata_host !== before?.brightdata_host
      ) {
        this.cloud.reset(); // another key/account: reload clean state
        if (kept.clearcote_api_key !== "" || (kept.brightdata_username !== "" && kept.brightdata_password !== "")) {
          void this.cloud.load();
        }
      }
      // As with a profile: what was changed while the save was out stays on the page, unsaved.
      if (deepEqual(this.settingsDraft, sent)) this.settingsDraft = cloneJSON(kept);
      this.settingsSaved = kept;
      this.settingsError = undefined;
      await this.loadInfo();
      if (this.telegram) void this.attempt(() => this.loadTelegram()); // the bot starts or stops with the save
      this.notify("Settings saved");
      return true;
    } catch (e) {
      this.settingsError = errorText(e);
      // Nothing was kept (a port the API couldn't use puts the stored settings back, core.rs `save_settings`). What
      // is stored is read again all the same (the edits stay on the page), and the keys as they are.
      try {
        this.settingsSaved = await this.api.getSettings();
      } catch {
        // Swift: try?
      }
      await this.loadInfo();
      return false;
    } finally {
      this.savingSettings = false;
    }
  }

  revertSettings(): void {
    this.settingsDraft = this.settingsSaved ? cloneJSON(this.settingsSaved) : undefined;
    this.settingsError = undefined;
  }

  /** Opens a profile's settings. */
  openProfile(id: string): void {
    if (id === this.open) return;
    this.guarded(() => {
      this.saveError = undefined;
      if (this.awayFromProfiles) this.sidebar = { kind: "all" };
      this.open = id;
      this.tab = "identity";
      this.syncDraft();
    });
  }

  /** Goes back from a profile's settings to the list. */
  closeProfile(): void {
    this.guarded(() => {
      this.saveError = undefined;
      this.open = undefined;
      this.syncDraft();
    });
  }

  /** A choice in the sidebar: shows that list (or the Settings page), leaving whatever profile or flow was open. */
  show(item: SidebarItem): void {
    if (sameSidebarItem(item, this.sidebar) && this.open === undefined && this.flows.selectedID === undefined && this.phones.open === undefined
      && this.cloud.open === undefined && this.cloud.openRun === undefined) return;
    this.guarded(() => {
      this.flows.leave();
      if (!sameSidebarItem(item, this.sidebar)) this.selection = new Set();
      this.sidebar = item;
      this.saveError = undefined;
      this.open = undefined;
      this.syncDraft();
      if (item.kind === "settings") void this.loadSettings();
      if (item.kind === "accounts") {
        void this.accounts.load();
        void this.accounts.loadWaits();
      }
      if (item.kind === "phones") {
        this.phones.open = undefined;
        void this.phones.load();
      }
      if (item.kind !== "cloud" || this.cloud.open !== undefined) this.cloud.closeLive(); // the live screen shows only on its page
      if (item.kind === "cloud") {
        this.cloud.open = undefined;
        this.cloud.openRun = undefined;
        void this.cloud.load();
      }
      if (item.kind === "plans" || item.kind === "schedules") void this.attempt(() => this.plans.load());
    });
  }

  /** Ticks or unticks a row. With `range` (Shift), every row between this one and the last one ticked follows it. */
  tick(id: string, range = false): void {
    const ids = this.visible.map((p) => p.id);
    const on = !this.selection.has(id);
    const next = new Set(this.selection);
    const last = this.lastTicked;
    const a = last !== undefined ? ids.indexOf(last) : -1, b = ids.indexOf(id);
    if (range && a >= 0 && b >= 0) {
      for (const other of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) {
        if (on) next.add(other);
        else next.delete(other);
      }
    } else if (on) next.add(id);
    else next.delete(id);
    this.selection = next;
    this.lastTicked = id;
  }

  // MARK: Editing a profile

  /** The open profile's fields as edited (Swift's `fields` binding, read side). Change them with setField/editFields. */
  get fields(): ProfileFields | undefined {
    return this.draft?.fields;
  }
  /** One setting of the open profile, as typed (Swift `$fields.name = …`). */
  setField<K extends keyof ProfileFields>(key: K, value: ProfileFields[K]): void {
    if (!this.draft) return;
    if (value === undefined || value === null) delete (this.draft.fields as unknown as Record<string, unknown>)[key];
    else this.draft.fields[key] = cloneJSON(value);
    this.saveError = undefined;
  }
  /** Several settings at once: `change` gets the draft's fields to change in place. */
  editFields(change: (f: ProfileFields) => void): void {
    if (!this.draft) return;
    const next = profileFields(this.draft.fields);
    change(next);
    this.draft.fields = profileFields(next);
    this.saveError = undefined;
  }

  /** Saves wait for one still going: ⌘S pressed twice saves once, and an edit made while it was out is saved by the
   *  second (the first leaves it marked unsaved). */
  private saveQueue = ref(newQueue());

  save(): Promise<boolean> {
    commitEditing();
    return queued(this.saveQueue, () => this.saveNow());
  }

  private async saveNow(): Promise<boolean> {
    const d = this.draft;
    if (!d || !d.isDirty) return true;
    if (!seedValid(d.fields)) {
      this.tab = "identity";
      this.saveError = "The fingerprint seed must be from 10000 to 99999.";
      return false;
    }
    if (!transparentProxyValid(d.fields)) {
      this.tab = "compatibility";
      this.saveError = "Transparent proxy needs an http:// proxy with a username and password.";
      return false;
    }
    if (d.fields.name.trim() === "") {
      this.tab = "identity";
      this.saveError = "Give the profile a name.";
      return false;
    }
    this.saving = true;
    try {
      const sent = profileFields(d.fields);
      const p = await this.api.updateProfile(d.id, sent);
      this.keepProfiles([p]);
      // A change made while the save was out stays, as an unsaved one; otherwise the draft is what was stored.
      const now = this.draft;
      if (now?.id === p.id) this.draft = new ProfileDraft(p.id, profileFields(p), deepEqual(now.fields, sent) ? profileFields(p) : now.fields);
      this.saveError = undefined;
      if (sent.proxy !== d.base.proxy) void this.attempt(() => this.loadProxyPool()); // which profiles use each proxy
      this.notify("Changes saved");
      return true;
    } catch (e) {
      this.saveError = errorText(e);
      // The core's word on a setting goes with the tab that setting is on.
      const why = this.saveError;
      if (why.toLowerCase().includes("proxy")) this.tab = "network";
      else if (why.includes("Screen resolution")) this.tab = "hardware";
      return false;
    } finally {
      this.saving = false;
    }
  }

  discard(): void {
    if (this.draft) this.draft.fields = profileFields(this.draft.base);
    this.saveError = undefined;
  }

  // MARK: License keys

  get keys(): KeyUsage | undefined {
    return keyUsage(this.info, this.statuses);
  }
  get clearcoteKeys(): KeyUsage | undefined {
    return clearcoteUsage(this.info, this.statuses, this.profiles);
  }

  /** Why a profile on this engine can't launch right now, if it can't. */
  launchBlocked(engine: Engine): string | undefined {
    return this.launchBlock(engine)?.why;
  }
  /** The same, in a button's few words. */
  launchBlockedLabel(engine: Engine): string | undefined {
    return this.launchBlock(engine)?.label;
  }

  private launchBlock(engine: Engine): { label: string; why: string } | undefined {
    switch (engine) {
      case "cloak": {
        const k = this.keys;
        if (!k || k.free !== 0) return undefined;
        return k.valid === 0
          ? { label: "No Valid Key", why: "None of your license keys are valid. Check them in Settings." }
          : { label: "No Free Key", why: `${k.valid === 1 ? "Your license key is" : `All ${plural(k.valid, "license key")} are`} in use. Stop a profile to launch another.` };
      }
      case "clearcote": {
        if (this.clearcoteKeyCount === 0) return { label: "Needs a Key", why: "Add a Clearcote license key in Settings to launch Clearcote profiles." };
        const k = this.clearcoteKeys;
        if (!k) return undefined;
        if (k.valid === 0) return { label: "No Valid Key", why: "None of your Clearcote keys are valid. Check them in Settings." };
        if (k.free === 0) {
          return {
            label: "No Free Seat",
            why: `${k.valid === 1 ? "Your Clearcote key is" : `All ${k.valid} Clearcote keys are`} in use. Stop a Clearcote profile to launch another, or add a key in Settings.`,
          };
        }
        return undefined;
      }
      default:
        return undefined;
    }
  }

  // MARK: Browsers

  async launch(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    let errors: { id: string; error: string }[];
    try {
      errors = await this.api.start(ids);
    } catch (e) {
      this.notify(errorText(e), true);
      return;
    }
    if (errors.length === 0) return;
    // Group identical reasons ("All 4 license keys are in use") instead of repeating them per profile.
    const byReason: { reason: string; names: string[] }[] = [];
    for (const { id, error } of errors) {
      const hit = byReason.find((r) => r.reason === error);
      if (hit) hit.names.push(this.name(id));
      else byReason.push({ reason: error, names: [this.name(id)] });
    }
    const started = ids.length - errors.length;
    const lines = byReason.map((r) => (r.names.length === 1 ? `${r.names[0]}: ${r.reason}` : `${r.names.length} profiles didn't launch: ${r.reason}`));
    this.notify((started > 0 && ids.length > 1 ? `Launched ${started} of ${ids.length}.\n` : "") + lines.join("\n"), true);
    if (errors.some((e) => e.error.includes("license key"))) await this.loadInfo();
  }

  /** Saves the open profile first if it has edits, then launches it. */
  async launchSelected(): Promise<void> {
    const p = this.selected;
    if (!p) return;
    if (this.draft?.isDirty === true && !(await this.save())) return;
    await this.launch([p.id]);
  }

  stop(ids: string[]): void {
    this.run(() => this.api.stop(ids));
  }
  stopAll(): void {
    this.run(() => this.api.stopAll());
  }

  /** Lays the open profile windows out in `area` of the screen: the sync's main window first (the core sees to
   *  that), then in the list's order. */
  arrangeWindows(layout: WindowLayout, area: ScreenArea): void {
    const ids = [...new Set([...this.visible, ...this.profiles].map((p) => p.id))].filter((id) => this.isActive(id));
    this.run(async () => {
      const errors = await this.api.arrangeWindows(ids, layout, area);
      if (errors.length === 0) this.notify("Windows arranged");
      else this.notify(errors.map((e) => `${this.name(e.id)}: ${e.error}`).join("\n"), true);
    });
  }

  // MARK: Making and removing profiles

  /** A new profile, opened on its Identity tab. `preset`: fields it starts with instead of the defaults (a profile
   *  made on a phone's IP comes with its name and proxy). */
  createProfile(preset?: Partial<ProfileFields>): void {
    this.guarded(() => {
      this.run(async () => {
        const fields = await this.api.defaultProfile();
        // The first free number: a count would repeat a name after a delete, and the Data tab matches rows by name.
        let n = 1;
        while (this.profiles.some((x) => x.name === `Profile ${n}`)) n++;
        fields.name = `Profile ${n}`;
        if (this.sidebar.kind === "group") fields.group_id = this.sidebar.id;
        Object.assign(fields, preset);
        const p = await this.api.createProfile(fields);
        this.keepProfiles([p]);
        if (preset?.proxy) void this.attempt(() => this.loadProxyPool()); // which profiles use each proxy changed
        const k = this.sidebar.kind;
        // Pages with no profile list: the new profile is shown in All Profiles.
        if (k === "running" || k === "warming" || this.awayFromProfiles) this.sidebar = { kind: "all" };
        this.flows.leave();
        this.search = "";
        this.filters = new Set();
        this.open = p.id;
        this.syncDraft();
        this.tab = "identity";
        this.focusName = true;
      });
    });
  }

  clone(id: string): void {
    this.guarded(() => {
      this.run(async () => {
        const p = await this.api.cloneProfile(id);
        this.keepProfiles([p]);
        void this.attempt(() => this.loadProxyPool()); // the copy uses its proxy too
        if (this.awayFromProfiles) this.sidebar = { kind: "all" };
        this.flows.leave();
        this.open = p.id;
        this.tab = "identity";
        this.syncDraft();
        this.notify(`Created “${p.name}” with a new fingerprint`);
      });
    });
  }

  delete(ids: string[]): void {
    this.run(async () => {
      // They are deleted one by one, so one that fails may come after others already gone: the list shows what is
      // left either way (reload also lets go of the open page and ticks of deleted ones).
      let failure: unknown;
      try {
        await this.api.deleteProfiles(ids);
      } catch (e) {
        failure = e;
      }
      await this.reload();
      if (failure !== undefined) throw failure;
      this.notify(ids.length === 1 ? "Profile deleted" : `${ids.length} profiles deleted`);
    });
  }

  /** Swift `move(_:toGroup:)`. */
  move(ids: string[], groupId: string | undefined): void {
    this.run(async () => {
      await this.api.setGroup(ids, groupId);
      await this.reload();
      this.notify(`Moved ${plural(ids.length, "profile")}`);
    });
  }

  /** Gives profiles new proxies, saved at once, and says `done`. Only offered from the list, where no profile has
   *  unsaved edits open. */
  async setProxies(proxies: { id: string; proxy: string }[], done: string): Promise<void> {
    await this.api.setProxies(proxies);
    await this.reload();
    // A browser already open was started with the old proxy.
    this.notify(proxies.some((p) => this.isActive(p.id)) ? `${done}. Open browsers use it from their next launch.` : done);
  }

  /** The profiles among these whose proxy login names a session, which is what a new session ID can be made for. */
  withProxySession(ids: string[]): Profile[] {
    return this.profilesWith(ids).filter((p) => hasProxySession(p.proxy));
  }

  /** A fresh session ID in the proxy of each of these profiles that has one, so its provider gives it a new exit IP. */
  newProxySessions(ids: string[]): void {
    const changed = this.withProxySession(ids).map((p) => ({ id: p.id, proxy: withNewProxySession(p.proxy) }));
    if (changed.length === 0) {
      this.notify(`No session ID to change: ${ids.length === 1 ? "this profile's proxy has" : "these profiles' proxies have"} none.`, true);
      return;
    }
    const skipped = ids.length - changed.length;
    this.run(() => this.setProxies(changed, `New session ID for ${plural(changed.length, "profile")}` + (skipped > 0 ? `; ${skipped} had none` : "")));
  }

  /** Gives each of these profiles a new fingerprint seed, saved at once. Only offered from the list, where no profile
   *  has unsaved edits open. */
  reseed(ids: string[]): void {
    this.run(async () => {
      await this.api.reseed(ids);
      await this.reload();
      this.notify(ids.length === 1 ? `“${this.name(ids[0])}” has a new seed` : `${ids.length} profiles have new seeds`);
    });
  }

  /** Opens the sync sheet for these profiles, or says why it can't. */
  startSync(ids: string[]): void {
    if (ids.length < 2) this.notify("Select at least two profiles to synchronize.", true);
    else if (this.sync !== undefined) this.notify("A sync is already running. Stop it first.", true);
    else this.sheet = { kind: "sync", ids };
  }
}

/** Builds the app's model over a backend, observable by the views, with its FlowModel (`app.flows`) in the same
 *  observable tree. Call `app.start()` (without awaiting) once the first screen is up, as Swift's Launch did, and give
 *  `guardClose` from native.ts `(closeAnyway) => app.shouldClose(closeAnyway)`. */
export function createApp(backend: Backend): AppModel {
  const app = observable(new AppModel(new API(backend)));
  app.flows.connect(app);
  app.phones.connect(app);
  app.cloud.connect(app);
  app.accounts.connect(app);
  app.plans.connect(app);
  return app;
}
