// Phones: Android cloud phones on the person's own Mobilerun account. Mobilerun keeps them; this reads the list from
// the core (which holds the API key and asks Mobilerun), and starts, stops, makes and deletes them. Sets are replaced,
// never changed in place (store.ts).
import type { API } from "../kit/api";
import { errorText } from "../kit/format";
import { phoneCanStop, type NewPhone, type Phone, type PhoneCountry, type PhoneDetails, type PhoneLink, type PhoneWarmup } from "../kit/models";
import type { AppModel } from "./AppModel";
import { applyRecorded, newFlow, type Flow, type FlowVar, type Loc, type Step } from "../kit/flowTree";
import type { RecordedEditBody } from "../kit/models";
import { fitRecording, type Skipped } from "../kit/phoneRecord";

const PHONE_RECORDING_NOTICE = "Recording. Use the phone, then press Stop Recording to save the steps into a flow.";

export class PhonesModel {
  private readonly api: API;
  private appRef: (() => AppModel) | undefined = undefined;
  private reading: Promise<void> | undefined = undefined;
  private again = false;

  phones: Phone[] = [];
  /** The list has been asked for at least once (and answered, or failed). */
  loaded = false;
  /** Why the list couldn't be read: no key, a key Mobilerun refused, no connection. */
  error: string | undefined = undefined;
  /** The phone whose page is showing. */
  open: string | undefined = undefined;
  /** Phones a start, stop or delete is on its way for. */
  busy: Set<string> = new Set();
  /** The rows ticked in the list. */
  selection: Set<string> = new Set();
  private lastTicked: string | undefined = undefined;
  /** Phones deleted here that Mobilerun still lists for a while as it takes them down: kept out of the list until
   *  it stops listing them. Without this a deleted phone came back for a read or two. */
  private gone: Set<string> = new Set();
  /** What apps on each phone see, once read (by id). */
  details: Record<string, PhoneDetails> = {};
  /** Which proxy each phone goes online through, once read (by id). */
  links: Record<string, PhoneLink> = {};
  /** Why a phone's proxy couldn't be read (by id), shown on its page with a way to try again. */
  linkErrors: Record<string, string> = {};
  /** The phones a profile on their IP is being made for. */
  linking: Set<string> = new Set();
  /** The phones being put on a proxy now. */
  networking: Set<string> = new Set();
  /** The phone whose "Put This Phone on a Proxy" sheet is open. */
  networkFor: string | undefined = undefined;
  /** The phone whose "New Profile on a Shared IP" sheet is open (a phone on Mobilerun's own connection). */
  sameIpFor: string | undefined = undefined;
  /** A recording on the phone page: the steps so far (kept here until saved into a flow), where the next goes, and
   *  whether it is paused. `stopped`: recording ended, the steps wait to be saved or thrown away. */
  recording: { id: string; steps: Step[]; vars: FlowVar[]; at: Loc; paused: boolean; stopped: boolean } | undefined = undefined;
  /** What the recorder couldn't turn into steps in this recording, to say so. */
  skipped: Skipped[] = [];
  /** The Save Recorded Steps sheet is open. */
  recordSave = false;
  /** The phone whose Auto-Stop sheet is open. */
  autoStopFor: string | undefined = undefined;
  /** Gmail warm-ups, by phone id. */
  warmups: Record<string, PhoneWarmup> = {};
  /** Phones a warm-up action is on its way for. */
  warmupBusy: Set<string> = new Set();
  /** The phones being asked about deleting. */
  deleting: string[] | undefined = undefined;
  /** Where Mobilerun has residential IPs, for the New Phone sheet; undefined until read. */
  countries: PhoneCountry[] | undefined = undefined;

  constructor(api: API) {
    this.api = api;
  }

  /** Set by createApp once the app is observable. */
  connect(app: AppModel): void {
    this.appRef = () => app;
  }

  private notify(text: string, error = false): void {
    this.appRef?.().notify(text, error);
  }

  get selected(): Phone | undefined {
    return this.phones.find((p) => p.id === this.open);
  }

  name(id: string): string {
    return this.phones.find((p) => p.id === id)?.name || "the phone";
  }

  /** Reads the list again. A failure is kept in `error` (the page shows it), not announced: this runs on a timer. */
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
      const listed = await this.api.listPhones();
      const ids = new Set(listed.map((p) => p.id));
      this.gone = new Set([...this.gone].filter((id) => ids.has(id)));
      this.phones = listed.filter((p) => !this.gone.has(p.id));
      this.selection = new Set([...this.selection].filter((id) => ids.has(id) && !this.gone.has(id)));
      this.error = undefined;
    } catch (e) {
      this.error = errorText(e);
    } finally {
      this.loaded = true;
    }
    await this.loadWarmups();
  }

  /** The Gmail warm-ups Masq keeps for phones. A failure leaves the last ones read. */
  async loadWarmups(): Promise<void> {
    try {
      const all = await this.api.phoneWarmups();
      this.warmups = Object.fromEntries(all.map((w) => [w.phone_id, w]));
    } catch {
      // Read again with the list, or when one changes.
    }
  }

  async startWarmup(id: string, upkeep: boolean): Promise<void> {
    await this.warmupDo(id, async () => {
      await this.api.startPhoneWarmup(id, upkeep);
      this.notify(`Gmail warm-up started on “${this.name(id)}”. Its first session is in a few minutes, or in the phone's next morning.`);
    });
  }

  /** pause, resume (also Try Again), run_now, stop, upkeep_on, upkeep_off, delete. */
  async warmupOp(id: string, op: string): Promise<void> {
    await this.warmupDo(id, async () => {
      await this.api.phoneWarmupOp(id, op);
      if (op === "run_now") this.notify(`A Gmail session on “${this.name(id)}” starts in a moment.`);
    });
  }

  private async warmupDo(id: string, work: () => Promise<void>): Promise<void> {
    if (this.warmupBusy.has(id)) return;
    this.warmupBusy = new Set([...this.warmupBusy, id]);
    try {
      await work();
    } catch (e) {
      this.notify(errorText(e), true);
    } finally {
      const still = new Set(this.warmupBusy);
      still.delete(id);
      this.warmupBusy = still;
      await this.loadWarmups();
    }
  }

  /** Puts a running phone that uses Mobilerun's own connection on a proxy. Throws for the sheet to show. */
  async setNetwork(id: string, choice: { country?: string; proxyId?: string }): Promise<void> {
    this.networking = new Set([...this.networking, id]);
    try {
      await this.api.setPhoneNetwork(id, choice);
      // What it goes online through now: read again.
      const links = { ...this.links };
      delete links[id];
      this.links = links;
      this.notify(`“${this.name(id)}” now goes online through the new proxy. Its time zone and language follow the new IP.`);
      await Promise.all([this.loadDetails(id), this.loadLink(id)]);
    } finally {
      const still = new Set(this.networking);
      still.delete(id);
      this.networking = still;
    }
  }

  /** Sets phone `id`'s auto-stop: minutes unused, 0 for off, null for Mobilerun's default. Throws for the page to
   *  show; the phone's row shows what Mobilerun answered. */
  async setIdleTimeout(id: string, minutes: number | null): Promise<void> {
    const got = await this.api.setPhoneIdleTimeout(id, minutes);
    // Mobilerun's answer to the change; its state may be older than the list's, so only the auto-stop is taken.
    this.phones = this.phones.map((p) =>
      p.id === id
        ? {
            ...p,
            idle_timeout_minutes: got.idle_timeout_minutes ?? null,
            idle_timeout_source: got.idle_timeout_source ?? null,
            idle_timeout_default_minutes: got.idle_timeout_default_minutes ?? null,
            last_activity_at: got.last_activity_at ?? p.last_activity_at,
          }
        : p,
    );
    this.notify(minutes === 0 ? `“${this.name(id)}” no longer stops by itself. Stop it when you're done.` : "Auto-stop saved");
  }

  // MARK: Recording on the phone page

  /** Starts recording what the person does on phone `id`'s live screen. */
  startRecording(id: string): void {
    if (this.recording && !this.recording.stopped) return;
    this.recording = { id, steps: [], vars: [], at: { branch: 0, index: 0 }, paused: false, stopped: false };
    this.skipped = [];
    this.notify(PHONE_RECORDING_NOTICE);
  }

  /** An edit from the phone recorder (kit/phoneRecord.ts). */
  recorded(e: RecordedEditBody): void {
    const rec = this.recording;
    if (!rec || rec.stopped) return;
    if (e.op === "var" && e.var) {
      const v = e.var;
      this.recording = { ...rec, vars: [...rec.vars.filter((x) => x.name !== v.name), v] };
      return;
    }
    const [steps, at] = applyRecorded(rec.steps, { op: e.op, step: e.step, id: e.id, p: e.p, at: rec.at });
    this.recording = { ...rec, steps, at };
  }

  noteSkipped(what: Skipped): void {
    if (!this.skipped.includes(what)) this.skipped = [...this.skipped, what];
  }

  pauseRecording(on: boolean): void {
    if (this.recording && !this.recording.stopped) this.recording = { ...this.recording, paused: on };
  }

  /** Ends the recording; its steps wait in the Save Recorded Steps sheet. */
  stopRecording(): void {
    const rec = this.recording;
    if (!rec) return;
    this.appRef?.().unnotify(PHONE_RECORDING_NOTICE);
    if (rec.steps.length === 0) {
      this.recording = undefined;
      this.notify("Nothing was recorded.");
      return;
    }
    this.recording = { ...rec, stopped: true, paused: false };
    this.recordSave = true;
  }

  discardRecording(): void {
    this.recording = undefined;
    this.recordSave = false;
    this.skipped = [];
  }

  /** Saves the recorded steps as a new flow (`name`) or at the end of flow `flowId`. Throws for the sheet to show. */
  async saveRecording(to: { name: string } | { flowId: string }): Promise<void> {
    const app = this.appRef?.();
    const rec = this.recording;
    if (!app || !rec) return;
    const flows = app.flows;
    let flow: Flow;
    if ("name" in to) {
      const name = to.name.trim();
      if (name === "") throw new Error("Give the flow a name.");
      flow = { ...newFlow(name), steps: rec.steps, vars: rec.vars };
    } else {
      const was = flows.flows.find((f) => f.id === to.flowId);
      if (!was) throw new Error("That flow isn't there any more.");
      // Its unsaved edits in the builder would be lost, or would lose these steps, whichever is saved last.
      if (flows.draft?.id === was.id && flows.dirty) throw new Error(`“${was.name}” has unsaved changes in Automations. Save or revert them first.`);
      const fit = fitRecording(rec.steps, rec.vars, was.vars.map((v) => v.name));
      flow = { ...was, steps: [...was.steps, ...fit.steps], vars: [...was.vars, ...fit.vars] };
    }
    const saved = await this.api.saveFlow(flow);
    await flows.load();
    this.discardRecording();
    this.notify(`Saved ${rec.steps.length === 1 ? "1 step" : `${rec.steps.length} steps`} in “${saved.name}”. It is under Automations → Flows.`);
  }

  /** Back to the list: what the key opens may be another account now. */
  reset(): void {
    this.phones = [];
    this.loaded = false;
    this.error = undefined;
    this.open = undefined;
    this.selection = new Set();
    this.gone = new Set();
    this.details = {};
    this.links = {};
    this.linkErrors = {};
    this.warmups = {};
    this.networkFor = undefined;
    this.sameIpFor = undefined;
    this.autoStopFor = undefined;
    this.countries = undefined;
    this.recording = undefined;
    this.skipped = [];
    this.recordSave = false;
    // Work on the old account's phones: its spinners would stay on phones that aren't listed any more.
    this.busy = new Set();
    this.warmupBusy = new Set();
    this.linking = new Set();
    this.networking = new Set();
    this.deleting = undefined;
    this.lastTicked = undefined;
  }

  /** Makes a phone. Throws for the sheet to show; the new phone's page opens. */
  async create(spec: NewPhone): Promise<void> {
    const phone = await this.api.createPhone(spec);
    this.phones = [phone, ...this.phones.filter((p) => p.id !== phone.id)];
    this.open = phone.id;
    this.notify(`Making “${phone.name || "the phone"}”. It is ready in a minute or two.`);
  }

  /** Ticks a row or unticks it; with `range`, every row from the one ticked last to this one. */
  tick(id: string, range = false): void {
    const ids = this.phones.map((p) => p.id);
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

  /** Ticks every phone, or none when all are ticked. */
  tickAll(): void {
    this.selection = this.selection.size === this.phones.length ? new Set() : new Set(this.phones.map((p) => p.id));
  }

  /** Starts the stopped ones of these phones (iPhones can't be stopped, so aren't started either). */
  start(ids: string[]): void {
    const some = this.phones.filter((p) => ids.includes(p.id) && phoneCanStop(p) && p.state === "stopped").map((p) => p.id);
    void this.act(some, (id) => this.api.startPhone(id));
  }

  /** Stops the running ones of these phones, but for iPhones: Mobilerun can't stop them. */
  stop(ids: string[]): void {
    const some = this.phones.filter((p) => ids.includes(p.id) && phoneCanStop(p) && p.state === "ready").map((p) => p.id);
    void this.act(some, (id) => this.api.stopPhone(id), (n) =>
      n === 1 ? `Stopped “${this.name(some[0])}”. It keeps its apps and data, and uses no minutes now.` : `Stopped ${n} phones. They keep their apps and data, and use no minutes now.`);
  }

  /** Deletes the phones at Mobilerun, with everything on them. */
  remove(ids: string[]): void {
    const first = this.name(ids[0]);
    void this.act(ids, async (id) => {
      await this.api.deletePhone(id);
      this.gone = new Set([...this.gone, id]);
      if (this.open === id) this.open = undefined;
      this.phones = this.phones.filter((p) => p.id !== id);
      const next = new Set(this.selection);
      next.delete(id);
      this.selection = next;
    }, (n) => (n === 1 && ids.length === 1 ? `Deleted “${first}”` : `Deleted ${n} phones`));
  }

  /** Does `work` for each phone, a few at a time (Mobilerun turns away too many requests at once), says what
   *  happened, then reads the list again. */
  private async act(ids: string[], work: (id: string) => Promise<void>, done?: (n: number) => string): Promise<void> {
    if (ids.length === 0) return;
    this.busy = new Set([...this.busy, ...ids]);
    const failed: [string, unknown][] = [];
    const queue = [...ids];
    const worker = async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        try {
          await work(id);
        } catch (e) {
          failed.push([id, e]);
        }
        const next = new Set(this.busy);
        next.delete(id);
        this.busy = next;
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, ids.length) }, worker));
    const worked = ids.length - failed.length;
    if (worked > 0 && done !== undefined) this.notify(done(worked));
    if (failed.length > 0) {
      const [id, e] = failed[0];
      const more = failed.length > 1 ? ` (and ${failed.length - 1} more)` : "";
      this.notify(ids.length > 1 ? `“${this.name(id)}”${more}: ${errorText(e)}` : errorText(e), true);
    }
    await this.load();
  }

  async loadDetails(id: string): Promise<void> {
    try {
      const got = await this.api.phoneDetails(id);
      this.details = { ...this.details, [id]: got };
    } catch {
      // Shown as "not known yet"; read again when the page next opens.
    }
  }

  async loadLink(id: string): Promise<void> {
    try {
      const got = await this.api.phoneLink(id);
      this.links = { ...this.links, [id]: got };
      if (id in this.linkErrors) {
        const rest = { ...this.linkErrors };
        delete rest[id];
        this.linkErrors = rest;
      }
    } catch (e) {
      this.linkErrors = { ...this.linkErrors, [id]: errorText(e) };
    }
  }

  /** A new browser profile that goes online through the same proxy as phone `id`, so it has the phone's IP; its time
   *  zone and language follow that IP. */
  async profileOnIp(id: string, choice: { proxyId?: string; poolId?: string }): Promise<void> {
    const app = this.appRef?.();
    if (!app || this.linking.has(id)) return;
    this.linking = new Set([...this.linking, id]);
    try {
      const proxy = await this.api.takePhoneLink(id, choice);
      const name = this.phones.find((p) => p.id === id)?.name.trim() || "Phone";
      app.createProfile({ name: `${name} · PC`, proxy: proxy.address, geoip: true });
      void this.loadLink(id);
    } catch (e) {
      this.notify(errorText(e), true);
    } finally {
      const still = new Set(this.linking);
      still.delete(id);
      this.linking = still;
    }
  }

  /** For a running phone on Mobilerun's own connection, in one go: a new Mobilerun proxy in `country`, the phone
   *  put on it, and a browser profile on the same proxy, so the phone and the profile share one IP. Throws for the
   *  sheet to show. */
  async profileOnNewIp(id: string, country: string, accountIndex?: number | null): Promise<void> {
    const app = this.appRef?.();
    if (!app || this.linking.has(id)) return;
    this.linking = new Set([...this.linking, id]);
    try {
      const proxy = await this.api.phoneProfileIp(id, country, accountIndex);
      const name = this.phones.find((p) => p.id === id)?.name.trim() || "Phone";
      // What the phone goes online through now: read again.
      const links = { ...this.links };
      delete links[id];
      this.links = links;
      app.createProfile({ name: `${name} · PC`, proxy: proxy.address, geoip: true });
      this.notify(`“${this.name(id)}” and the new profile now share one IP. Their time zone and language follow it.`);
      void Promise.all([this.loadDetails(id), this.loadLink(id)]);
    } finally {
      const still = new Set(this.linking);
      still.delete(id);
      this.linking = still;
    }
  }

  async loadCountries(): Promise<void> {
    if (this.countries !== undefined && this.countries.length > 0) return;
    try {
      this.countries = await this.api.phoneCountries();
    } catch {
      this.countries = []; // only "Any country" to choose; asked again the next time a list opens
    }
  }

  /** For the live view: a token for one connection to this phone. */
  streamToken(id: string): Promise<string> {
    return this.api.phoneStreamToken(id);
  }
}
