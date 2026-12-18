// The Accounts page's state: the accounts the sign-up engine made (core `list_accounts`), the filters, the runs that
// wait on the person to answer the AI's idea, and what the page's buttons do. The notices for `signup-needs-you`
// come from here too, wherever the window is. Passwords are never kept here: the reveal sheet asks for one and lets
// it go when it closes.
import type { API } from "../kit/api";
import type { AppModel } from "./AppModel";
import { errorText } from "../kit/format";
import { filterAccounts, parseRescue, siteHost, type AccountFilter, type Rescue } from "../kit/accounts";
import { newFlow } from "../kit/flowTree";
import { Catalog } from "../kit/catalog";
import { runRequest, type AccountItem, type SignupOptions } from "../kit/models";
import { notify as postNotification, windowIsActive } from "../native";

/** A run part waiting for the person's answer to the AI's idea (paused with reason "rescue"). */
export interface RescueWait {
  run: string;
  profile: string;
  profileName: string;
  rescue: Rescue;
}

export class AccountsModel {
  readonly api: API;
  private appRef: (() => AppModel) | undefined = undefined;

  accounts: AccountItem[] = [];
  loaded = false;
  error: string | undefined = undefined;
  filter: AccountFilter = { profile: "", status: "all", search: "" };
  /** Runs waiting on an answer, newest first. */
  waits: RescueWait[] = [];
  /** Answers on their way, by "run/profile". */
  answering: Set<string> = new Set();
  /** Accounts whose Check, Log in or Open was just asked, by id: their buttons wait a moment. */
  busy: Set<string> = new Set();
  /** The account the Delete question is about. */
  deleting: AccountItem | undefined = undefined;

  constructor(api: API) {
    this.api = api;
  }

  connect(app: AppModel): void {
    this.appRef = () => app;
  }
  private get app(): AppModel | undefined {
    return this.appRef?.();
  }
  private notify(text: string, error = false): void {
    this.app?.notify(text, error);
  }

  get shown(): AccountItem[] {
    return filterAccounts(this.accounts, this.filter);
  }

  private loadSeq = 0;
  async load(): Promise<void> {
    const mine = ++this.loadSeq;
    try {
      const list = await this.api.listAccounts();
      if (mine !== this.loadSeq) return;
      this.accounts = list;
      this.error = undefined;
      this.loaded = true; // not after a failure: the page says what went wrong instead of "No accounts yet"
    } catch (e) {
      if (mine !== this.loadSeq) return;
      this.error = errorText(e);
    }
    if (this.filter.profile !== "" && !this.app?.profiles.some((p) => p.id === this.filter.profile)) this.filter = { ...this.filter, profile: "" };
  }

  private waitsSeq = 0;
  /** Looks through the runs going on for parts waiting on an answer. Quietly: a failure leaves what was shown. */
  async loadWaits(): Promise<void> {
    const mine = ++this.waitsSeq;
    let runs;
    try {
      runs = await this.api.listRuns(undefined);
    } catch {
      return;
    }
    const out: RescueWait[] = [];
    if (mine !== this.waitsSeq) return; // a newer look is out, or a wait was answered meanwhile
    for (const run of runs) {
      if (run.status !== "running") continue;
      for (const item of run.items) {
        if (item.status !== "paused") continue;
        const rescue = parseRescue(item.rescue ?? item.note);
        if (rescue) out.push({ run: run.id, profile: item.profile_id, profileName: item.profile_name, rescue });
      }
    }
    this.waits = out;
  }

  /** Events from the core. Answers whether it was one of this page's. */
  handle(name: string, payload: unknown): boolean {
    switch (name) {
      case "accounts-changed":
        if (this.loaded || this.error !== undefined) void this.load();
        return true;
      case "signup-error": {
        // The sign-up went on, but its password or the account itself couldn't be kept: the person has to know.
        const p = (payload ?? {}) as { profile?: string; site?: string; error?: string };
        const who = this.app?.profiles.find((x) => x.id === p.profile)?.name ?? "A profile";
        this.notify(`${who}'s sign-up${p.site ? ` on ${p.site}` : ""}: ${p.error ?? "something couldn't be saved."}`, true);
        return true;
      }
      case "signup-needs-you": {
        const p = (payload ?? {}) as { profile?: string; run?: string; site?: string; screen?: string; reason?: string; suggestion?: string };
        const who = this.app?.profiles.find((x) => x.id === p.profile)?.name ?? "A profile";
        const where = p.site ? ` on ${p.site}` : "";
        const why = p.reason?.trim() ? `: ${p.reason.trim()}` : "";
        const text = `${who} needs you${where}${why}`;
        this.notify(text, true);
        void (async () => {
          try {
            if (!(await windowIsActive())) await postNotification("A sign-up needs you", text);
          } catch {
            // A courtesy only.
          }
        })();
        if (this.loaded) void this.load();
        void this.loadWaits();
        return true;
      }
      case "runs-changed":
        if (this.loaded) void this.loadWaits();
        return false; // the flows want it too
    }
    return false;
  }

  private working(id: string, on: boolean): void {
    const next = new Set(this.busy);
    if (on) next.add(id);
    else next.delete(id);
    this.busy = next;
  }

  /** Answers a run waiting on the AI's idea. Resolves to whether the run took the answer. */
  async answer(w: Pick<RescueWait, "run" | "profile">, value: "do" | "self" | "stop"): Promise<boolean> {
    const key = `${w.run}/${w.profile}`;
    if (this.answering.has(key)) return false;
    this.answering = new Set([...this.answering, key]);
    try {
      await this.api.runAnswer(w.run, w.profile, value);
      this.waitsSeq++; // a look that went out before the answer still has this wait in it
      this.waits = this.waits.filter((x) => !(x.run === w.run && x.profile === w.profile));
      this.notify(value === "do" ? "Carrying out the AI's idea" : value === "self" ? "Finish the screen in the browser, then press Resume on the run" : "Sign-up stopped");
      return true;
    } catch (e) {
      this.notify(errorText(e), true);
      return false;
    } finally {
      const next = new Set(this.answering);
      next.delete(key);
      this.answering = next;
    }
  }

  /** Starts a sign-up: one Sign up step in one profile. Resolves to whether it started. */
  async signup(profile: string, url: string, options: SignupOptions): Promise<void> {
    await this.api.signupStart(profile, url, options);
    this.notify(`Signing up on ${siteHost(url)}. The account shows here as it goes.`);
    await this.load();
  }

  /** Starts sign-ups on several sites in one run of one profile, one after another. */
  async signupSites(profile: string, urls: string[], options: SignupOptions): Promise<void> {
    await this.api.signupSitesStart(profile, urls, options);
    this.notify(`Signing up on ${urls.length} sites, one after another. The accounts show here as they go.`);
    await this.load();
  }

  check(a: AccountItem): void {
    this.act(a, async () => {
      await this.api.accountCheckStart(a.id);
      this.notify(`Checking the account on ${a.site}`);
    });
  }

  login(a: AccountItem): void {
    this.act(a, async () => {
      await this.api.loginStart(a.id);
      this.notify(`Logging in to ${a.site}`);
    });
  }

  /** Opens the account's profile at its site: a run of one Go to step that leaves the browser open. */
  open(a: AccountItem): void {
    this.act(a, async () => {
      const flow = newFlow(`Open ${a.site}`);
      flow.settings.keep_open = true;
      flow.steps = [Catalog.shared.newStep("goto", { url: a.url || `https://${a.site}/` })];
      await this.api.runFlow(runRequest(flow, [a.profile_id], 1, undefined, false, true));
    });
  }

  private act(a: AccountItem, work: () => Promise<void>): void {
    if (this.busy.has(a.id)) return;
    this.working(a.id, true);
    void (async () => {
      try {
        await work();
      } catch (e) {
        this.notify(errorText(e), true);
      } finally {
        // A moment, so a second press doesn't start the same run twice.
        setTimeout(() => this.working(a.id, false), 1500);
      }
    })();
  }

  /** Deletes the account from the list, and its saved login too when asked. */
  async remove(a: AccountItem, alsoLogin: boolean): Promise<void> {
    // The login first: should it fail, the account is still on the list to try again from.
    let loginGone = false;
    if (alsoLogin) {
      const logins = await this.api.listLogins(a.profile_id);
      const login = logins.find((l) => l.site === a.site);
      if (login) {
        await this.api.deleteLogin(login.id);
        loginGone = true;
      }
    }
    await this.api.deleteAccount(a.id);
    this.accounts = this.accounts.filter((x) => x.id !== a.id);
    this.notify(loginGone ? `Account and saved login for ${a.site} deleted` : `Account for ${a.site} taken off the list`);
    await this.load();
  }

  async exportTo(path: string, ids?: string[]): Promise<void> {
    await this.api.exportAccounts(path, ids);
    this.notify(ids === undefined ? "Accounts exported" : ids.length === 1 ? "1 account exported" : `${ids.length} accounts exported`);
  }
}
