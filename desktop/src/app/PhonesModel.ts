// Phones: Android cloud phones on the person's own Mobilerun account. Mobilerun keeps them; this reads the list from
// the core (which holds the API key and asks Mobilerun), and starts, stops, makes and deletes them. Sets are replaced,
// never changed in place (store.ts).
import type { API } from "../kit/api";
import { errorText } from "../kit/format";
import { phoneCanStop, type NewPhone, type Phone, type PhoneCountry, type PhoneDetails } from "../kit/models";
import type { AppModel } from "./AppModel";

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
    this.countries = undefined;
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
