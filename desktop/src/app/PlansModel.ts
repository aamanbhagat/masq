// Run plans (core plans.rs): flows run on many profiles in stages and groups, with waits between, and the
// Schedules page's list of every schedule. Plans are edited in a sheet with an explicit Save; what a plan run is doing
// comes from the core's "plans-changed" events.
import type { API } from "../kit/api";
import { errorText } from "../kit/format";
import { cloneJSON, type JSONValue } from "../kit/json";
import { newPlan, type Plan, type PlanRun, type Schedule } from "../kit/models";
import type { AppModel } from "./AppModel";

export class PlansModel {
  plans: Plan[] = [];
  runs: PlanRun[] = [];
  schedules: Schedule[] = [];
  loaded = false;
  /** The plan the sheet edits (a copy: nothing changes until Save). */
  editing: Plan | undefined = undefined;
  saving = false;
  saveError: string | undefined = undefined;
  /** The schedule the schedule sheet edits, from the Run Plans or Schedules page. */
  schedule: Schedule | undefined = undefined;
  /** A plan asked to be deleted, waiting for the person to confirm. */
  deleting: string | undefined = undefined;
  private app: AppModel | undefined;

  constructor(private readonly api: API) {}

  connect(app: AppModel): void {
    this.app = app;
  }

  /** Counts the looks at each list: answers may come out of order, and only the newest look's is kept. */
  private readonly looks = { plans: 0, runs: 0, schedules: 0 };
  private async readPlans(): Promise<void> {
    const mine = ++this.looks.plans;
    const got = await this.api.listPlans();
    if (mine === this.looks.plans) this.plans = got;
  }
  private async readRuns(): Promise<void> {
    const mine = ++this.looks.runs;
    const got = await this.api.listPlanRuns();
    if (mine === this.looks.runs) this.runs = got;
  }
  private async readSchedules(): Promise<void> {
    const mine = ++this.looks.schedules;
    const got = await this.api.listSchedules();
    if (mine === this.looks.schedules) this.schedules = got;
  }

  async load(): Promise<void> {
    try {
      await Promise.all([this.readPlans(), this.readRuns(), this.readSchedules()]);
    } finally {
      this.loaded = true;
    }
  }

  handle(name: string): void {
    if (name === "plans-changed") {
      void this.readRuns().catch(() => undefined);
      void this.readPlans().catch(() => undefined);
    }
    if (name === "schedules-changed") void this.readSchedules().catch(() => undefined);
  }

  /** The plan run going on for plan `id`, if any. */
  live(id: string): PlanRun | undefined {
    return this.runs.find((r) => r.plan_id === id && r.status === "running");
  }

  last(id: string): PlanRun | undefined {
    return this.runs.find((r) => r.plan_id === id);
  }

  schedulesOf(id: string): Schedule[] {
    return this.schedules.filter((s) => s.plan_id === id);
  }

  create(): void {
    this.saveError = undefined;
    this.editing = newPlan();
  }

  edit(id: string): void {
    const p = this.plans.find((x) => x.id === id);
    if (!p) return;
    this.saveError = undefined;
    this.editing = cloneJSON(p as unknown as JSONValue) as unknown as Plan;
  }

  async save(plan: Plan): Promise<void> {
    this.saving = true;
    this.saveError = undefined;
    try {
      const saved = await this.api.savePlan(plan);
      const i = this.plans.findIndex((p) => p.id === saved.id);
      this.plans = i >= 0 ? this.plans.map((p) => (p.id === saved.id ? saved : p)) : [...this.plans, saved];
      this.editing = undefined;
      this.app?.notify(`Saved “${saved.name}”`);
    } catch (e) {
      this.saveError = errorText(e);
    } finally {
      this.saving = false;
    }
  }

  start(id: string): void {
    this.app?.run(async () => {
      await this.api.startPlan(id);
      await this.readRuns();
      this.app?.notify(`Started “${this.plans.find((p) => p.id === id)?.name ?? "the plan"}”`);
    });
  }

  stop(runId: string): void {
    this.app?.run(async () => {
      await this.api.stopPlan(runId);
      await this.readRuns();
    });
  }

  remove(id: string): void {
    this.app?.run(async () => {
      await this.api.deletePlan(id);
      this.plans = this.plans.filter((p) => p.id !== id);
      await this.readSchedules();
    });
  }

  async saveSchedule(s: Schedule): Promise<boolean> {
    const ok = (await this.app?.attempt(() => this.api.saveSchedule(s))) === true;
    if (ok) {
      this.schedule = undefined;
      await this.readSchedules().catch(() => undefined); // it is saved: a list that can't be read now comes with the next event
      this.app?.notify("Schedule saved");
    }
    return ok;
  }

  setScheduleOn(s: Schedule, on: boolean): void {
    this.app?.run(async () => {
      await this.api.saveSchedule({ ...s, enabled: on });
      await this.readSchedules();
    });
  }

  deleteSchedule(id: string): void {
    this.app?.run(async () => {
      await this.api.deleteSchedule(id);
      await this.readSchedules();
    });
  }
}
