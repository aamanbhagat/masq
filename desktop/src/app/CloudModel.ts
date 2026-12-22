// Cloud browsers: Clearcote's hosted browsers on the person's own account. Clearcote keeps the browsers, the cloud
// logins and the agent runs; this reads them through the core (which holds the API key), starts and stops browsers,
// and runs the live screen of the one whose page shows. Sets are replaced, never changed in place (store.ts).
import type { API } from "../kit/api";
import { errorText, plural } from "../kit/format";
import {
  liveInfo, runActive, sessionLive, sessionName, type CloudList, type CloudLogin, type CloudObject, type CloudRun, type CloudSession, type LiveInfo,
  type LiveMessage, type NewCloudBrowser, type NewCloudRun,
} from "../kit/cloud";
import { chooseSaveFile } from "../native";
import { ref } from "../store";
import type { AppModel } from "./AppModel";

export type CloudTab = "browsers" | "runs" | "logins";

/** The live screen of the browser whose page shows. */
export interface LiveState {
  id: string;
  /** Which opening this is: pictures of an earlier one, still on their way, are dropped. */
  generation: number;
  /** The person may drive it (Take Control was asked for and Clearcote allowed it). */
  interactive: boolean;
  connecting: boolean;
  /** Why it closed, when it did. */
  ended?: string;
  info: LiveInfo;
  /** A picture has arrived. */
  seen: boolean;
}

/** Where the live screen's pictures go: kept out of the observed model, so 10 pictures a second don't redraw the page. */
let frameSink: ((jpeg: string) => void) | undefined;
export function onLiveFrame(sink: ((jpeg: string) => void) | undefined): void {
  frameSink = sink;
}

/** The last closing of a live screen, on its way to the core. The core answers requests in no fixed order, so an
 *  opening sent right behind it waits for it: a close that arrived second would close the new screen. */
let liveClosing: Promise<unknown> = Promise.resolve();

export class CloudModel {
  private readonly api: API;
  private appRef: (() => AppModel) | undefined = undefined;
  private reading: Promise<void> | undefined = undefined;
  private again = false;

  tab: CloudTab = "browsers";
  sessions: CloudSession[] = [];
  /** Which providers are configured in Settings. */
  providers: { clearcote: boolean; brightdata: boolean } = { clearcote: false, brightdata: false };
  /** Non-fatal error for one provider when the other still returned sessions. */
  providerErrors: { clearcote?: string; brightdata?: string } = {};
  /** Euros left on the account, as Clearcote last said. */
  balance: number | undefined = undefined;
  loaded = false;
  /** Why the list couldn't be read: no key, a key Clearcote refused, no connection. */
  error: string | undefined = undefined;
  /** Only browsers still on. */
  onlyLive = false;
  /** The browser whose page shows. */
  open: string | undefined = undefined;
  /** The browser's page shows its screen alone, without the details beside it (a bigger screen). */
  hideDetails = false;
  /** One browser as last read on its own (traffic, cost, recording), by id. */
  detail: Record<string, CloudSession> = {};
  /** Its activity, by id. */
  events: Record<string, CloudObject[]> = {};
  /** Its tabs, read through Masq's connection, by id. */
  tabs: Record<string, { id: string; title: string; url: string }[]> = {};
  busy: Set<string> = new Set();
  selection: Set<string> = new Set();
  private lastTicked: string | undefined = undefined;
  /** The browsers being asked about stopping. */
  stopping: string[] | undefined = undefined;
  live: LiveState | undefined = undefined;
  /** Which opening of the live screen is the newest: an older one's answer is ignored. */
  private liveAsk = 0;
  /** Screens that closed while their opening's answer was still on its way, by `id:generation`: the core can tell
   *  the close first, and the answer would otherwise leave the screen saying "Connecting…" for good. */
  private endedEarly = ref(new Map<string, string>());

  logins: CloudLogin[] | undefined = undefined;
  loginsError: string | undefined = undefined;
  deletingLogin: string | undefined = undefined;

  runs: CloudRun[] | undefined = undefined;
  runsError: string | undefined = undefined;
  openRun: string | undefined = undefined;
  runDetail: Record<string, CloudRun> = {};

  constructor(api: API) {
    this.api = api;
  }

  connect(app: AppModel): void {
    this.appRef = () => app;
  }

  private notify(text: string, error = false): void {
    this.appRef?.().notify(text, error);
  }

  get selected(): CloudSession | undefined {
    const id = this.open;
    if (id === undefined) return undefined;
    const listed = this.sessions.find((s) => s.id === id);
    const one = this.detail[id];
    return listed || one ? ({ ...(listed ?? {}), ...(one ?? {}), id, masq_held: listed?.masq_held ?? one?.masq_held } as CloudSession) : undefined;
  }

  get visible(): CloudSession[] {
    return this.onlyLive ? this.sessions.filter(sessionLive) : this.sessions;
  }

  name(id: string): string {
    const s = this.sessions.find((x) => x.id === id) ?? this.detail[id];
    return s ? sessionName(s) : "the browser";
  }

  get noKey(): boolean {
    return !this.providers.clearcote && !this.providers.brightdata && [this.error, this.runsError, this.loginsError].some((e) => e?.includes("Settings → Licenses") === true);
  }

  get hasClearcote(): boolean {
    return this.providers.clearcote;
  }

  get hasBrightData(): boolean {
    return this.providers.brightdata;
  }

  /** Reads the list again. A failure is kept in `error` (the page shows it): this runs on a timer. */
  load(): Promise<void> {
    // Asked while a read is under way (after a change, say): that read may have started before the change, so one
    // more follows it, and the caller waits for that one.
    if (this.reading) {
      this.again = true;
      return this.reading;
    }
    this.reading = (async () => {
      try {
        do {
          this.again = false;
          await this.readOnce();
        } while (this.again);
      } finally {
        this.reading = undefined;
      }
    })();
    return this.reading;
  }

  private async readOnce(): Promise<void> {
    try {
      const list: CloudList = await this.api.cloudList();
      this.sessions = Array.isArray(list.sessions) ? list.sessions.filter((s) => typeof s?.id === "string") : [];
      this.providers = list.providers ?? { clearcote: true, brightdata: false };
      this.providerErrors = list.providerErrors ?? {};
      this.balance = typeof list.balanceEur === "number" ? list.balanceEur : this.providers.clearcote ? this.balance : undefined;
      const ids = new Set(this.sessions.map((s) => s.id));
      this.selection = new Set([...this.selection].filter((id) => ids.has(id)));
      this.error = undefined;
    } catch (e) {
      this.error = errorText(e);
      if (this.error.includes("Settings → Licenses")) {
        this.providers = { clearcote: false, brightdata: false };
      }
    } finally {
      this.loaded = true;
    }
  }

  /** Back to nothing read: another key may be another account. */
  reset(): void {
    this.closeLive();
    this.sessions = [];
    this.balance = undefined;
    this.loaded = false;
    this.error = undefined;
    this.open = undefined;
    this.detail = {};
    this.events = {};
    this.tabs = {};
    this.selection = new Set();
    this.logins = undefined;
    this.loginsError = undefined;
    this.runs = undefined;
    this.runsError = undefined;
    this.openRun = undefined;
    this.runDetail = {};
    // A read of the old account's logins or runs still out isn't shown when it answers.
    this.loginsAsked += 1;
    this.runsAsked += 1;
  }

  /** The browser's own read (traffic by site, cost, video). */
  async loadDetail(id: string): Promise<void> {
    try {
      const got = await this.api.cloudGet(id);
      this.detail = { ...this.detail, [id]: got };
    } catch {
      // The list's row stands in.
    }
  }

  async loadEvents(id: string): Promise<void> {
    try {
      const all = await this.api.cloudEvents(id);
      this.events = { ...this.events, [id]: Array.isArray(all) ? all : [] };
    } catch {
      this.events = { ...this.events, [id]: [] };
    }
  }

  async loadTabs(id: string): Promise<void> {
    try {
      const got = await this.api.cloudTabs(id);
      this.tabs = { ...this.tabs, [id]: got };
    } catch {
      // Not held by Masq (started elsewhere): no tab list, the live screen still shows.
      const next = { ...this.tabs };
      delete next[id];
      this.tabs = next;
    }
  }

  async tabAction(id: string, op: "new" | "show" | "close", tab = "", url = ""): Promise<void> {
    try {
      await this.api.cloudTab(id, op, tab, url);
      setTimeout(() => void this.loadTabs(id), 600);
    } catch (e) {
      this.notify(errorText(e), true);
    }
  }

  /** Starts browsers; throws for the sheet to show. The first new one's page opens. */
  async create(spec: NewCloudBrowser): Promise<void> {
    const made = await this.api.cloudCreate(spec);
    if (made.length === 0) return;
    this.sessions = [...made.map((m) => ({ ...m, status: "starting", note: m.note ?? (spec.name || undefined), masq_held: "connecting" as const })),
      ...this.sessions.filter((s) => !made.some((m) => m.id === s.id))];
    this.tab = "browsers";
    if (made.length === 1) this.open = made[0].id;
    this.notify(made.length === 1 ? "Starting the cloud browser. It's ready in a few seconds." : `Starting ${made.length} cloud browsers.`);
    void this.load();
  }

  tick(id: string, range = false): void {
    const ids = this.visible.map((s) => s.id);
    const on = !this.selection.has(id);
    const next = new Set(this.selection);
    const a = this.lastTicked !== undefined ? ids.indexOf(this.lastTicked) : -1;
    const b = ids.indexOf(id);
    for (const one of range && a >= 0 && b >= 0 ? ids.slice(Math.min(a, b), Math.max(a, b) + 1) : [id]) {
      if (on) next.add(one);
      else next.delete(one);
    }
    this.selection = next;
    this.lastTicked = id;
  }

  tickAll(): void {
    const ids = this.visible.map((s) => s.id);
    this.selection = ids.every((id) => this.selection.has(id)) ? new Set() : new Set(ids);
  }

  /** Stops the browsers that are still on. */
  async stop(ids: string[]): Promise<void> {
    const some = ids.filter((id) => {
      const s = this.sessions.find((x) => x.id === id) ?? this.detail[id];
      return s === undefined || sessionLive(s);
    });
    if (some.length === 0) return;
    const first = this.name(some[0]);
    this.busy = new Set([...this.busy, ...some]);
    const failed: [string, unknown][] = [];
    const queue = [...some];
    const worker = async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        try {
          await this.api.cloudStop(id);
          if (this.live?.id === id) this.closeLive();
        } catch (e) {
          failed.push([id, e]);
        }
        const next = new Set(this.busy);
        next.delete(id);
        this.busy = next;
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, some.length) }, worker));
    const worked = some.length - failed.length;
    if (worked > 0) this.notify(worked === 1 && some.length === 1 ? `Stopped “${first}”` : `Stopped ${plural(worked, "cloud browser")}`);
    if (failed.length > 0) this.notify(errorText(failed[0][1]), true);
    await this.load();
    if (this.open !== undefined) void this.loadDetail(this.open);
  }

  async rename(id: string, name: string): Promise<void> {
    try {
      const s = await this.api.cloudLabel(id, name);
      this.detail = { ...this.detail, [id]: { ...(this.detail[id] ?? { id }), ...s, note: name.trim() || null } };
      this.sessions = this.sessions.map((x) => (x.id === id ? { ...x, note: name.trim() || null } : x));
    } catch (e) {
      this.notify(errorText(e), true);
    }
  }

  async attach(id: string): Promise<void> {
    try {
      await this.api.cloudAttach(id);
      this.notify("Connected to the browser again. It keeps running while Masq is open.");
      await this.load();
    } catch (e) {
      this.notify(errorText(e), true);
    }
  }

  async inspectUrl(id: string): Promise<string | undefined> {
    try {
      const res = await this.api.cloudInspectUrl(id);
      return res.url;
    } catch (e) {
      this.notify(errorText(e), true);
      return undefined;
    }
  }

  // ── the live screen ─────────────────────────────────────────────────────────────────────────────

  /** Opens (or reopens, to take or give back control) the live screen of a browser. */
  async openLive(id: string, control: boolean): Promise<void> {
    const before = this.live;
    const ask = ++this.liveAsk;
    this.live = { id, generation: -1, interactive: false, connecting: true, info: before?.id === id ? before.info : {}, seen: before?.id === id && before.seen };
    try {
      await liveClosing;
      if (this.liveAsk !== ask || this.live?.id !== id) return; // left, or opened again, meanwhile
      const got = await this.api.cloudLiveStart(id, control);
      if (this.liveAsk !== ask || this.live?.id !== id) {
        // Left while it opened: the core may have taken the stop before this start, so the screen it opened has no
        // one to show it and would keep the browser in use (and billed). It is closed again.
        if (this.live?.id !== id) void this.api.cloudLiveStop(id).catch(() => undefined);
        return;
      }
      const early = this.endedEarly.get(`${id}:${got.generation}`);
      this.endedEarly.clear();
      this.live = { ...this.live, generation: got.generation, interactive: got.interactive, connecting: false, ended: early };
      if (early !== undefined) return;
      if (control && !got.interactive) this.notify("Clearcote let Masq watch this browser, but not drive it.", true);
    } catch (e) {
      if (this.liveAsk === ask && this.live?.id === id) {
        this.endedEarly.clear();
        this.live = { ...this.live, connecting: false, ended: errorText(e) };
      }
    }
  }

  closeLive(): void {
    const id = this.live?.id;
    this.live = undefined;
    if (id !== undefined) liveClosing = this.api.cloudLiveStop(id).catch(() => undefined);
  }

  /** The person's mouse and keys, to the live screen. Failures are quiet: the screen shows when it closes. */
  send(messages: LiveMessage[]): void {
    const live = this.live;
    if (!live || !live.interactive || live.ended !== undefined || messages.length === 0) return;
    void this.api.cloudLiveSend(live.id, messages).catch(() => undefined);
  }

  /** Back, forward, reload or go to an address: Clearcote takes these only with control. */
  navigate(a: "back" | "forward" | "reload" | "go", url = ""): void {
    this.send([a === "go" ? { t: "nav", a, url } : { t: "nav", a }]);
  }

  /** What the core said about the live screen, Clearcote's events and the browsers Masq holds. */
  handle(name: string, payload: unknown): void {
    const p = (payload ?? {}) as CloudObject;
    const mine = () => this.live !== undefined && this.live.id === p.id && this.live.generation === p.generation;
    // The first pictures can come before the answer that names their screen, and a page that doesn't change sends no
    // more: while it connects, this browser's pictures and page details are taken whatever screen they are from.
    const shows = () => mine() || (this.live !== undefined && this.live.id === p.id && this.live.connecting);
    switch (name) {
      case "cloud-frame":
        if (shows() && typeof p.jpeg === "string") {
          if (!this.live!.seen) this.live = { ...this.live!, seen: true };
          frameSink?.(p.jpeg);
        }
        break;
      case "cloud-live":
        if (shows()) {
          const info = liveInfo(p.info);
          const was = this.live!.info;
          // A tab opened or closed, or the page changed (the tab strip shows each tab's page and title). Nothing new
          // leaves the live screen as it is, so the page isn't drawn again for every message.
          const changed = (info.tabs !== undefined && info.tabs !== was.tabs) || (info.url !== undefined && info.url !== was.url) || (info.title !== undefined && info.title !== was.title);
          if (!changed) break;
          this.live = { ...this.live!, info: { url: info.url ?? was.url, title: info.title ?? was.title, tabs: info.tabs ?? was.tabs } };
          if (typeof p.id === "string") void this.loadTabs(p.id);
        }
        break;
      case "cloud-live-ended": {
        const reason = typeof p.reason === "string" ? p.reason : "The live screen closed";
        if (mine()) this.live = { ...this.live!, ended: reason };
        // The opening's answer (which names the screen) hasn't come yet: kept for when it does.
        else if (this.live !== undefined && this.live.id === p.id && this.live.connecting && this.live.generation === -1 && typeof p.generation === "number") {
          this.endedEarly.set(`${p.id}:${p.generation}`, reason);
        }
        break;
      }
      case "cloud-changed": {
        // Clearcote's launch of it failed, and Masq started the same browser again: this one takes its place.
        const next = p.replaced_by as CloudSession | undefined;
        if (typeof p.id === "string" && next !== undefined && typeof next === "object" && typeof next.id === "string") {
          const was = this.sessions.find((s) => s.id === p.id);
          this.sessions = [{ ...next, status: "starting", note: next.note ?? was?.note, masq_held: "connecting" as const },
            ...this.sessions.filter((s) => s.id !== p.id && s.id !== next.id)];
          if (this.open === p.id) {
            this.closeLive();
            this.open = next.id;
          }
          this.notify(`Clearcote couldn't launch “${this.name(next.id)}”, so Masq started it again.`);
          void this.load();
          break;
        }
        if (typeof p.error === "string" && p.error !== "") {
          const id = typeof p.id === "string" ? p.id : "";
          // `attach`: one that was running already (Keep running), which goes on without Masq's connection.
          this.notify(p.attach === true ? `Masq couldn't connect to “${this.name(id)}” again: ${p.error}` : `“${this.name(id)}” didn't start: ${p.error}`, true);
        }
        void this.load();
        if (typeof p.id === "string" && p.id === this.open) {
          void this.loadDetail(p.id);
          void this.loadTabs(p.id);
        }
        break;
      }
      case "cloud-notice":
        if (typeof p.text === "string") this.notify(p.text, p.error === true);
        break;
    }
  }

  // ── links, video, cookies ───────────────────────────────────────────────────────────────────────

  /** A link anyone can open, for watching (or driving) the browser, or its video. Throws for the sheet. */
  async share(id: string, opts: { control?: boolean; minutes: number; recording?: boolean }): Promise<string> {
    const got = await this.api.cloudShare(id, opts);
    if (typeof got?.url !== "string" || got.url === "") throw new Error("Clearcote didn't give a link");
    return got.url;
  }

  async saveRecording(id: string): Promise<void> {
    // One save at a time: two would write the same file at once.
    if (this.busy.has(`video:${id}`)) return;
    let path: string | null;
    try {
      path = await chooseSaveFile({ title: "Save the Video", defaultPath: `${sessionName(this.selected ?? { id }).replace(/[\\/:*?"<>|]/g, "-")}.mp4`,
        filters: [{ name: "Video", extensions: ["mp4"] }] });
    } catch (e) {
      this.notify(errorText(e), true);
      return;
    }
    if (!path || this.busy.has(`video:${id}`)) return;
    this.busy = new Set([...this.busy, `video:${id}`]);
    try {
      await this.api.cloudSaveRecording(id, path);
      this.notify("Saved the video");
    } catch (e) {
      this.notify(errorText(e), true);
    } finally {
      const next = new Set(this.busy);
      next.delete(`video:${id}`);
      this.busy = next;
    }
  }

  async cookiesToProfile(id: string, profileId: string, profileName: string): Promise<void> {
    try {
      const got = await this.api.cloudCookiesToProfile(id, profileId);
      const n = typeof got?.imported === "number" ? got.imported : undefined;
      this.notify(n === undefined ? `Copied the cookies to “${profileName}”` : `Copied ${plural(n, "cookie")} to “${profileName}”`);
    } catch (e) {
      this.notify(errorText(e), true);
    }
  }

  // ── cloud logins ────────────────────────────────────────────────────────────────────────────────

  /** Numbers the reads of the logins and the runs: an older answer that comes last doesn't undo a change made since
   *  (a login deleted, a run just started). */
  private loginsAsked = 0;
  private runsAsked = 0;

  async loadLogins(): Promise<void> {
    const mine = ++this.loginsAsked;
    try {
      const all = await this.api.cloudLogins();
      if (mine !== this.loginsAsked) return;
      this.logins = Array.isArray(all) ? all.filter((l) => typeof l?.name === "string") : [];
      this.loginsError = undefined;
    } catch (e) {
      if (mine !== this.loginsAsked) return; // a later read has answered, or will
      this.loginsError = errorText(e);
      this.logins ??= [];
    }
  }

  async deleteLogin(name: string): Promise<void> {
    try {
      await this.api.cloudLoginDelete(name);
      this.loginsAsked += 1;
      this.logins = (this.logins ?? []).filter((l) => l.name !== name);
      this.notify(`Deleted the cloud login “${name}”`);
    } catch (e) {
      this.notify(errorText(e), true);
    }
  }

  /** Copies cookies into a cloud login; throws for the sheet. */
  async importCookies(name: string, from: { profile_id?: string; file?: string }, sites: string[], replace: boolean): Promise<void> {
    const got = await this.api.cloudImportCookies(name, from, sites, replace);
    const n = typeof got?.imported === "number" ? got.imported : undefined;
    this.notify(n === undefined ? `Copied the cookies to “${name}”` : `Copied ${plural(n, "cookie")} to “${name}”`);
    await this.loadLogins();
  }

  // ── agent runs ──────────────────────────────────────────────────────────────────────────────────

  get selectedRun(): CloudRun | undefined {
    const id = this.openRun;
    if (id === undefined) return undefined;
    const listed = this.runs?.find((r) => r.id === id);
    return listed || this.runDetail[id] ? ({ ...(listed ?? {}), ...(this.runDetail[id] ?? {}), id } as CloudRun) : undefined;
  }

  async loadRuns(): Promise<void> {
    const mine = ++this.runsAsked;
    try {
      const all = await this.api.cloudRuns();
      if (mine !== this.runsAsked) return;
      this.runs = Array.isArray(all) ? all.filter((r) => typeof r?.id === "string") : [];
      this.runsError = undefined;
    } catch (e) {
      if (mine !== this.runsAsked) return; // a later read has answered, or will
      this.runsError = errorText(e);
      this.runs ??= [];
    }
  }

  async loadRun(id: string): Promise<void> {
    try {
      const r = await this.api.cloudRunGet(id);
      this.runDetail = { ...this.runDetail, [id]: r };
      if (this.runs?.some((x) => x.id === id)) this.runs = this.runs.map((x) => (x.id === id ? { ...x, ...r } : x));
    } catch {
      // The list's row stands in.
    }
  }

  /** Starts an agent run; throws for the sheet. Its page opens. */
  async createRun(spec: NewCloudRun): Promise<void> {
    const r = await this.api.cloudRunCreate(spec);
    this.runsAsked += 1;
    this.runs = [{ task: spec.task, ...r }, ...(this.runs ?? []).filter((x) => x.id !== r.id)];
    this.tab = "runs";
    this.openRun = r.id;
    this.notify("The agent is on it. Its answer shows here when it's done.");
  }

  async cancelRun(id: string): Promise<void> {
    try {
      await this.api.cloudRunCancel(id);
      this.notify("Cancelled the run");
      await this.loadRun(id);
    } catch (e) {
      this.notify(errorText(e), true);
    }
  }

  /** The person has done what the waiting run asked for (signed in, entered a code): it goes on. */
  async handoffDone(browserId: string, runId?: string): Promise<void> {
    // Once: a second press would hand back a step the agent has already gone on from.
    const key = `handoff:${browserId}`;
    if (this.busy.has(key)) return;
    this.busy = new Set([...this.busy, key]);
    try {
      await this.api.cloudHandoffDone(browserId);
      this.notify("Handed back to the agent");
      if (runId !== undefined) await this.loadRun(runId);
    } catch (e) {
      this.notify(errorText(e), true);
    } finally {
      this.busy = new Set([...this.busy].filter((b) => b !== key));
    }
  }

  get runsActive(): boolean {
    return (this.runs ?? []).some(runActive);
  }
}
