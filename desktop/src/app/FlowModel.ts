// Port of MasqUI/FlowModel.swift: the Automations side of the app: the flows, the one being edited (with undo), its
// runs, recording and picking elements, and a scraper's try-outs. Reached as `app.flows`, in the same observable tree.
//
// The draft is never changed in place: every change goes through `edit` (a copy of the flow to change), `change`
// (new steps from the kit/flowTree.ts functions), `setParam`, `setMeta` or `editScraper`, so it can be undone and
// compared with what is saved.
import type { CoreEvent } from "../backend";
import { chooseFiles, chooseSaveFile, copyText, notify as postNotification, readClipboard, shortcut, windowIsActive } from "../native";
import { ref } from "../store";
import type { API } from "../kit/api";
import { Catalog } from "../kit/catalog";
import {
  applyRecorded, callers, clone, decodeStep, dropLoc, duplicate, findStep, flowFile, flowsInFile, insert, locate, move, newFlow, NotAFlowFile,
  nudge, remove, renameBlock, roots, rowStep, rows as treeRows, setParam as treeSetParam, uniqueIDs, update, wrap, writtenVars,
  type Flow, type Loc, type Row, type Step,
} from "../kit/flowTree";
import { deepEqual, errorText, parseDate, plural } from "../kit/format";
import { newQueue, queued } from "../kit/serial";
import { parseRescue } from "../kit/accounts";
import { asArray, cloneJSON, jsonText, parseJSON, textOf, type JSONValue } from "../kit/json";
import {
  decodeFlowEvent, decodeRecordedEdit, canPick, runRequest, RunWatch, type ElementTest, type FlowEvent, type FlowHealth, type FlowProblem,
  type OnBusy, type Profile, type ProfileFlowData, type RecordedEdit, type RecordedEditBody, type RunNews, type RunSummary, type StepHealth,
} from "../kit/models";
import {
  flowIsScraper, flowScraper, newScraperFlow, setFlowScraper, setStepScraperSpec, stepScraperSpec, type ScrapeCandidate, type ScrapePicked,
  type ScrapePreview, type ScraperSpec,
} from "../kit/scraper";
import { duplicateSearchBoostAsFlow, flowIsSearchBoost, newSearchBoostFlow, refreshSearchBoostFlow, type SearchBoostSpec } from "../kit/searchBoost";
import { AiModel } from "./AiModel";
import { commitEditing, type AppModel } from "./AppModel";
import { readTextFile, writeTextFile } from "./files";

const PHONE_RECORDING_NOTICE = "Recording. Use the phone on the right, then press Stop Recording.";

export type FlowTab = "steps" | "variables" | "data" | "schedule" | "runs" | "health";
/** Swift `FlowTab.allCases`. */
export const flowTabCases: FlowTab[] = ["steps", "variables", "data", "schedule", "runs", "health"];

export type StepState = "running" | "ok" | "failed" | "retry";

/** One line of the run log shown under the steps. */
export interface LiveLine {
  readonly id: string;
  at: Date;
  level: string;
  message: string;
  step?: string;
}

/** What the watched profile's run is doing right now. */
export interface Live {
  states: Record<string, StepState>;
  current?: string;
  lines: LiveLine[];
  vars: { name: string; value: string }[];
}

/** Data rows as they are kept: a cell left empty holds nothing, and a row with nothing in it isn't stored. */
export function filledRows(rows: Record<string, Record<string, string>>): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const [id, row] of Object.entries(rows)) {
    const kept = Object.fromEntries(Object.entries(row).filter(([, v]) => v !== ""));
    if (Object.keys(kept).length > 0) out[id] = kept;
  }
  return out;
}

export function newLive(): Live {
  return { states: {}, lines: [], vars: [] };
}

/** The sheets over a flow (Swift `enum FlowSheet`). `run`: the flow is the one to run: the open flow as edited, or a
 *  saved one chosen in the list of flows. `scraper`: a Scraper step's whole setup, by the step's id. */
export type FlowSheet =
  | { kind: "run"; flow: Flow; from?: string; stepMode: boolean }
  | { kind: "record" }
  | { kind: "scraper"; step: string }
  /** A step's picture, shown large (`png`: its base64 data). */
  | { kind: "picture"; png: string }
  | { kind: "history"; flowId: string; name: string }
  | { kind: "trash" };

/** Swift `sheet.id`. */
export function flowSheetId(s: FlowSheet): string {
  switch (s.kind) {
    case "run": return "run";
    case "record": return "record";
    case "scraper": return `scraper-${s.step}`;
    case "picture": return "picture";
    case "history": return "history";
    case "trash": return "trash";
  }
}

/** What is being dragged over the step list: steps already in the flow, or a new one from the action list. */
export type FlowDrag = { kind: "steps"; ids: string[] } | { kind: "add"; step: Step };

/** One of the values every flow shares, as edited (Swift `FlowModel.GlobalRow`). */
export interface GlobalRow {
  readonly id: string;
  name: string;
  value: string;
}

export function newGlobalRow(name: string, value: string): GlobalRow {
  return { id: crypto.randomUUID(), name, value };
}

/** What a click on a step held down (Swift's NSEvent modifier flags): `command` is ⌘ on a Mac and Ctrl elsewhere. */
export interface PickModifiers {
  command?: boolean;
  shift?: boolean;
}

/** Tells the person, through the computer's own notifications, what a run did while they were elsewhere (Swift's
 *  Notifier: macOS showed these only while Masq wasn't the app in front, so they go only then). */
async function post(news: RunNews): Promise<void> {
  try {
    if (await windowIsActive()) return;
    await postNotification(news.title, news.body);
  } catch {
    // Notifications are a courtesy: one that can't be shown is no error to report.
  }
}

export class FlowModel {
  readonly api: API;
  private appRef: (() => AppModel) | undefined = undefined;
  readonly catalog: Catalog = ref(Catalog.shared);

  flows: Flow[] = [];
  loaded = false;
  selectedID: string | undefined = undefined;
  /** The selected flow as saved, and the copy being edited. Don't assign them from a view (Swift `private(set)`). */
  base: Flow | undefined = undefined;
  draft: Flow | undefined = undefined;
  tab: FlowTab = "steps";
  /** Selected step ids; the last is the one keyboard moves start from. */
  selected: string[] = [];
  /** Replace it (`flows.collapsed = new Set(...)`) or use toggleCollapsed; a Set isn't watched in place. */
  collapsed: Set<string> = new Set();
  saving = false;
  saveError: string | undefined = undefined;
  problems: FlowProblem[] = [];
  sheet: FlowSheet | undefined = undefined;
  /** The flow the user is being asked about deleting. */
  deleting: string | undefined = undefined;
  /** Number of deleted flows currently in Trash. */
  trashCount = 0;
  /** Aggregated health metrics by flow id (pass rate, top failing step, backup-selector warnings). */
  healthByFlow: Record<string, FlowHealth> = {};
  /** Bumped when the core says schedules changed, so the Schedule tab loads them again. */
  scheduleTick = 0;
  /** A schedule for the Schedule tab to open in its sheet once it has read the list. */
  scheduleToEdit: string | undefined = undefined;

  runs: RunSummary[] = [];
  watching: { run: string; profile: string } | undefined = undefined;
  live: Live = newLive();
  showLog = false;
  /** `at`: where the next recorded step goes (after the last one); `paused`: the person paused the recording. */
  recording: { profileId: string; at: Loc; paused: boolean; after?: string; trail?: string[] } | undefined = undefined;
  /** The profile whose browser is waiting for a click on an element. */
  picking: string | undefined = undefined;
  /** A scraper's try-out on an open page: the profile it looks in, what it found there. */
  lookID: string | undefined = undefined;
  preview: ScrapePreview | undefined = undefined;
  detected: ScrapeCandidate[] = [];
  detectedAt = 0;
  looking = false;
  private runWatch: RunWatch = ref(new RunWatch());

  /** The AI flow maker's chat beside the editor. It reaches this model through the app (the observable copy). */
  readonly ai: AiModel = new AiModel(() => this.app?.flows ?? this);
  /** Flows the AI made, or saved flows it changed, besides the open one: saved with it (before it, so its call steps
   *  find them), dropped with Revert. */
  pendingFlows: Flow[] = [];
  /** Steps the AI added or changed, marked in the list until the flow is saved or reverted. Replace it, don't change it. */
  aiMarks: Set<string> = new Set();

  inspectorShown = true;
  inspectorShowsStep = false;
  drag: FlowDrag | undefined = undefined;
  /** What this drag carries, so a drop that brings something else (text from another app, after a drag of ours was
   *  let go somewhere else) is never taken for it. */
  dragToken = "";
  /** The row the dragged steps would land above. */
  dropLine: number | undefined = undefined;

  private past: Flow[] = [];
  private future: Flow[] = [];
  private mergeKey = "";
  private mergeAt = -Infinity;
  /** The block whose name is being typed, and the Run block steps that follow it (fixed when typing began). */
  private blockRename: { id: string; callers: string[] } | undefined = undefined;
  private flowsAsked = 0;
  private runsAsked = 0;

  static readonly builtIn = ["profile.name", "profile.tags", "run.started", "loop.index", "loop.round", "error.message", "last_error.message", "globals", "logins"];

  constructor(api: API) {
    this.api = api;
  }

  /** Swift's `weak var app`: set by createApp once the app is observable. */
  connect(app: AppModel): void {
    this.appRef = () => app;
  }
  get app(): AppModel | undefined {
    return this.appRef?.();
  }

  notify(text: string, error = false): void {
    this.app?.notify(text, error);
  }

  /** Starts a drag of steps (or of a new one from the list of actions). Returns the text the drag carries
   *  (`dataTransfer.setData("text/plain", token)`); a drop is ours when it brings back `dragToken`. */
  startDrag(what: FlowDrag): string {
    this.drag = what;
    this.dragToken = "masq-steps:" + crypto.randomUUID();
    return this.dragToken;
  }

  cancelDrag(): void {
    this.drag = undefined;
    this.dropLine = undefined;
  }

  // MARK: Loading and choosing

  async load(): Promise<void> {
    // The core answers requests side by side: only the newest look at the list counts, so an older answer that
    // arrives last can't put back a version from before a save.
    this.flowsAsked += 1;
    const mine = this.flowsAsked;
    try {
      // Every step the editor holds has an id of its own; a flow saved without that is repaired here and stored so on its next save.
      const got = (await this.api.listFlows()).map((flow) => ({ ...flow, steps: uniqueIDs(flow.steps) }));
      if (mine !== this.flowsAsked) return;
      this.flows = got;
      if (!this.flows.some((f) => f.id === this.selectedID)) {
        // The open flow was deleted (here, or from Telegram or the Automation API): a recording or a pick still going
        // in a browser would have nowhere to go and no Stop button left to end it.
        if (this.selectedID !== undefined) {
          this.cancelPick();
          this.stopRecording();
        }
        this.selectedID = undefined;
      }
      this.syncDraft();
      await Promise.all([this.loadRuns(), this.loadTrashCount(), this.loadHealth()]);
      await this.announce(); // the first look: runs already over are not news
    } catch (e) {
      this.notify(errorText(e), true);
    }
    this.loaded = true;
  }

  /** The draft follows the selected flow as saved; edits stay until saved or discarded. */
  private syncDraft(): void {
    const flow = this.flows.find((f) => f.id === this.selectedID);
    if (!flow) {
      this.base = undefined;
      this.draft = undefined;
      this.pendingFlows = [];
      if (this.ai.flowId !== undefined) this.ai.reset(undefined);
      return;
    }
    if (this.base?.id === flow.id) {
      if (deepEqual(this.draft, this.base)) this.draft = flow;
      this.base = flow;
    } else {
      this.base = flow;
      this.draft = flow;
      this.past = [];
      this.future = [];
      this.mergeKey = "";
      this.selected = [];
      this.problems = [];
      this.live = newLive();
      this.watching = undefined;
      this.saveError = undefined;
      this.showLog = false;
      this.dataRows = {};
      this.dataStored = {};
      this.dataFor = undefined;
      this.preview = undefined;
      this.detected = [];
      this.detectedAt = 0;
      this.blockRename = undefined;
      this.pendingFlows = [];
      this.aiMarks = new Set();
      if (this.ai.flowId !== flow.id) this.ai.reset(flow.id);
    }
  }

  /** Unsaved edits: the flow's own, and the Data tab's and shared values', which are saved apart but asked about alike. */
  get dirty(): boolean {
    return (this.draft !== undefined && !deepEqual(this.draft, this.base)) || this.dataDirty || this.globalsDirty || this.pendingFlows.length > 0;
  }

  // MARK: Values kept apart from the flow

  /** The Data tab's rows (a profile's values for the per-profile variables) as edited, by profile id then variable
   *  name, and as saved with what each profile has stored. Saved on their own, but kept here so switching tabs keeps
   *  them and leaving asks about them. Views may change `dataRows` in place. */
  dataRows: Record<string, Record<string, string>> = {};
  dataStored: Record<string, ProfileFlowData> = {};
  private dataFor: string | undefined = undefined;
  get dataSavedRows(): Record<string, Record<string, string>> {
    return this.rowsOf(this.dataStored);
  }
  get dataDirty(): boolean {
    return this.dataFor !== undefined && this.dataFor === this.selectedID && !deepEqual(filledRows(this.dataRows), filledRows(this.dataSavedRows));
  }

  /** The values every flow shares, as edited (views may change the rows in place or replace the list), and as saved
   *  (undefined until looked up). */
  globalRows: GlobalRow[] = [];
  globalsSaved: Record<string, string> | undefined = undefined;
  get globalsDirty(): boolean {
    return this.globalsSaved !== undefined && !deepEqual(this.globalsSaved, this.globalsOf(this.globalRows));
  }

  private rowsOf(data: Record<string, ProfileFlowData>): Record<string, Record<string, string>> {
    const out: Record<string, Record<string, string>> = {};
    for (const [id, d] of Object.entries(data)) {
      if (Object.keys(d.vars).length === 0) continue;
      const row: Record<string, string> = {};
      for (const [k, v] of Object.entries(d.vars)) row[k] = textOf(v);
      out[id] = row;
    }
    return out;
  }

  globalsOf(rows: GlobalRow[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const r of rows) if (r.name.trim() !== "") out[r.name] = r.value;
    return out;
  }

  private globalRowsOf(saved: Record<string, string>): GlobalRow[] {
    return Object.keys(saved).sort().map((k) => newGlobalRow(k, saved[k]));
  }

  /** The open flow's Data rows as stored, unless there are edits to them not saved yet. */
  async loadData(): Promise<void> {
    const id = this.selectedID;
    if (!id || (this.dataFor === id && this.dataDirty)) return;
    try {
      const got = await this.api.flowInputs(id);
      if (this.selectedID !== id || (this.dataFor === id && this.dataDirty)) return; // typed in meanwhile: kept
      this.dataStored = got;
      this.dataRows = this.rowsOf(got);
      this.dataFor = id;
    } catch (e) {
      this.notify(errorText(e), true);
    }
  }

  async saveData(): Promise<boolean> {
    const id = this.dataFor;
    if (id === undefined || !this.dataDirty) return true;
    try {
      const sent = cloneJSON(this.dataRows);
      await this.api.saveFlowInputs(id, sent);
      const got = await this.api.flowInputs(id);
      if (this.selectedID === id) {
        this.dataStored = got;
        if (deepEqual(this.dataRows, sent)) this.dataRows = this.rowsOf(got); // else: typed in meanwhile, kept
      }
      this.notify("Data saved");
      return true;
    } catch (e) {
      this.notify(errorText(e), true);
      return false;
    }
  }

  async loadGlobals(): Promise<void> {
    if (this.globalsDirty) return;
    let s;
    try {
      s = await this.api.getSettings();
    } catch {
      return;
    }
    if (this.globalsDirty) return; // typed in meanwhile: kept
    this.globalsSaved = s.global_vars;
    this.globalRows = this.globalRowsOf(s.global_vars);
  }

  async saveGlobals(): Promise<boolean> {
    if (!this.globalsDirty) return true;
    try {
      // Onto the settings as they are now, not as they were when the tab opened: a key saved in Settings meanwhile must stay.
      const next = await this.api.getSettings();
      next.global_vars = this.globalsOf(this.globalRows);
      const kept = await this.api.saveSettings(next);
      const app = this.app;
      if (app) {
        // The Settings page's own copy follows, so its next save doesn't put the old values back.
        if (app.settingsDraft && deepEqual(app.settingsDraft.global_vars, app.settingsSaved?.global_vars)) app.settingsDraft.global_vars = cloneJSON(kept.global_vars);
        if (app.settingsSaved) app.settingsSaved.global_vars = cloneJSON(kept.global_vars);
      }
      this.globalsSaved = kept.global_vars;
      this.notify("Shared values saved");
      return true;
    } catch (e) {
      this.notify(errorText(e), true);
      return false;
    }
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }
  get stepsChanged(): boolean {
    return !deepEqual(this.draft?.steps, this.base?.steps);
  }
  get variablesChanged(): boolean {
    const d = this.draft, b = this.base;
    return !deepEqual(d?.vars, b?.vars) || !deepEqual(d?.settings, b?.settings) || !deepEqual(d?.inputs, b?.inputs) || !deepEqual(d?.outputs, b?.outputs);
  }

  select(id: string | undefined): void {
    if (id === undefined || id === this.selectedID) return;
    this.app?.guarded(() => {
      this.show(id);
      void this.loadRuns();
    });
  }

  /** Makes a flow the open one without asking. For callers that know nothing unsaved is open. */
  private show(id: string): void {
    this.stopRecording();
    this.selectedID = id;
    this.tab = "steps";
    this.syncDraft();
  }

  /** Goes back from a flow to the list of flows, asking about unsaved changes first. */
  close(): void {
    this.app?.guarded(() => this.leave());
  }

  /** Leaves the open flow without asking. For callers that have already dealt with unsaved changes. */
  leave(): void {
    this.cancelPick(); // a pick still waiting would land in whatever is open next
    this.stopRecording();
    this.selectedID = undefined;
    this.syncDraft();
    this.runs = [];
  }

  // MARK: Editing, with undo

  /** Changes the draft and remembers what it was, so the change can be undone. `change` gets a copy of the flow to
   *  change in place (Swift's inout). Quick edits to one field (the same `merge` key within a moment) count as one. */
  edit(change: (f: Flow) => void, merge?: string): void {
    const current = this.draft;
    if (!current) return;
    this.resetRename(merge);
    const next = cloneJSON(current);
    change(next);
    this.commit(current, next, merge);
  }

  /** New steps for the draft (from the kit/flowTree.ts functions), undoable like any edit. */
  change(steps: Step[], merge?: string): void {
    const current = this.draft;
    if (!current) return;
    this.resetRename(merge);
    this.commit(current, { ...current, steps }, merge);
  }

  /** Anything else done: the next rename looks again. */
  private resetRename(merge: string | undefined): void {
    const r = this.blockRename;
    if (r && merge !== `${r.id}.name`) this.blockRename = undefined;
  }

  private commit(current: Flow, next: Flow, merge: string | undefined): void {
    if (deepEqual(next, current)) return;
    // A problem about a step that is gone can't be shown any more (its Show Step would lead nowhere).
    if (this.problems.length > 0) this.problems = this.problems.filter((p) => p.step == null || findStep(next.steps, p.step) !== undefined);
    const now = Date.now();
    if (!(merge !== undefined && merge === this.mergeKey && now - this.mergeAt < 1500)) this.past = [...this.past, current].slice(-100);
    this.future = [];
    this.mergeKey = merge ?? "";
    this.mergeAt = now;
    this.draft = next;
    this.saveError = undefined;
  }

  undo(): void {
    this.blockRename = undefined;
    const current = this.draft;
    if (!current || this.past.length === 0) return;
    const to = this.past[this.past.length - 1];
    this.past = this.past.slice(0, -1);
    this.future = [...this.future, current];
    this.mergeKey = "";
    this.draft = to;
    this.saveError = undefined;
    this.selected = this.selected.filter((id) => findStep(to.steps, id) !== undefined); // steps the undo took away aren't selected
  }

  redo(): void {
    this.blockRename = undefined;
    const current = this.draft;
    if (!current || this.future.length === 0) return;
    const to = this.future[this.future.length - 1];
    this.future = this.future.slice(0, -1);
    this.past = [...this.past, current];
    this.mergeKey = "";
    this.draft = to;
    this.saveError = undefined;
    this.selected = this.selected.filter((id) => findStep(to.steps, id) !== undefined); // steps the redo took away aren't selected
  }

  /** Saves wait for one still going: ⌘S pressed twice saves once, and an edit made while it was out is saved by the
   *  second (the first leaves it marked unsaved). */
  private saveQueue = ref(newQueue());

  save(): Promise<boolean> {
    commitEditing();
    return queued(this.saveQueue, () => this.saveNow());
  }

  private async saveNow(): Promise<boolean> {
    if (!(await this.saveData())) return false;
    if (!(await this.saveGlobals())) return false;
    if (!(await this.savePending())) return false;
    const d = this.draft;
    if (!d || deepEqual(d, this.base)) {
      this.aiMarks = new Set();
      return true;
    }
    if (d.name.trim() === "") {
      this.saveError = flowIsScraper(d) ? "Give the scraper a name." : flowIsSearchBoost(d) ? "Give the campaign a name." : "Give the flow a name.";
      return false;
    }
    this.saving = true;
    try {
      const toSave = flowIsSearchBoost(d) ? refreshSearchBoostFlow(d) : d;
      const saved = await this.api.saveFlow(toSave);
      this.flowsAsked += 1; // a look at the list sent before the save would put the flow back as it was
      this.flows = this.flows.map((f) => (f.id === saved.id ? saved : f)).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "accent" }));
      // Unless the flow was left while the save was out (its edits discarded, another opened): those have their own.
      if (this.selectedID === saved.id) {
        this.base = saved;
        // An edit made while the save was out (a recorded step) stays, as an unsaved change.
        if (this.draft === d) this.draft = saved;
        this.saveError = undefined;
        this.aiMarks = new Set();
      }
      this.notify(flowIsScraper(saved) ? "Scraper saved" : flowIsSearchBoost(saved) ? "Campaign saved" : "Flow saved");
      // A renamed per-profile variable took its Data values along in the core: the rows here are read again.
      if (d.vars.some((v) => v.was !== undefined) && this.dataFor === saved.id) await this.loadData();
      // Problems shown from the last check are looked at again, so the ones just fixed go.
      if (this.problems.length > 0) {
        try {
          const fresh = await this.api.checkFlow(saved);
          if (this.draft?.id === saved.id) this.problems = fresh;
        } catch {
          // Swift: try?
        }
      }
      return true;
    } catch (e) {
      this.saveError = errorText(e);
      return false;
    } finally {
      this.saving = false;
    }
  }

  /** Saves the flows the AI made or changed besides the open one. */
  private async savePending(): Promise<boolean> {
    if (this.pendingFlows.length === 0) return true;
    this.saving = true;
    try {
      for (const f of [...this.pendingFlows]) {
        if (f.name.trim() === "") throw new Error("A flow the AI made has no name.");
        const saved = await this.api.saveFlow(f);
        this.flowsAsked += 1;
        this.flows = [...this.flows.filter((x) => x.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "accent" }));
        this.pendingFlows = this.pendingFlows.filter((x) => x.id !== f.id);
      }
      return true;
    } catch (e) {
      this.saveError = errorText(e);
      return false;
    } finally {
      this.saving = false;
    }
  }

  /** A flow the AI made or changed besides the open one, kept until Save. */
  setPending(flow: Flow): void {
    const i = this.pendingFlows.findIndex((f) => f.id === flow.id);
    this.pendingFlows = i < 0 ? [...this.pendingFlows, flow] : this.pendingFlows.map((f) => (f.id === flow.id ? flow : f));
  }

  /** The AI's change to the open flow. Its changes in one reply are one undo step, unless the person edits between. */
  aiApply(next: Flow, turn: string, marks: string[]): void {
    const current = this.draft;
    if (!current) return;
    const key = `ai:${turn}`;
    this.resetRename(key);
    this.commit(current, next, key);
    this.mergeAt = this.mergeKey === key ? Infinity : this.mergeAt; // the window stays open for the rest of the reply
    const kept = [...this.aiMarks].filter((id) => findStep(next.steps, id) !== undefined);
    this.aiMarks = new Set([...kept, ...marks]);
  }

  /** The AI is trying steps of the open flow: their marks show on the list, unless a run is being watched. */
  showTry(on: boolean): void {
    if (this.watching) return;
    if (on) this.live = newLive();
    else this.settleLive();
  }
  tryState(step: string, state: StepState): void {
    if (this.watching) return;
    this.live.states[step] = state;
    if (state === "running") this.live.current = step;
  }

  discard(): void {
    this.pendingFlows = [];
    this.aiMarks = new Set();
    this.draft = this.base;
    this.blockRename = undefined;
    const kept = this.base;
    this.selected = kept ? this.selected.filter((id) => findStep(kept.steps, id) !== undefined) : [];
    this.past = [];
    this.future = [];
    this.mergeKey = "";
    this.saveError = undefined;
    this.dataRows = this.dataSavedRows;
    if (this.globalsSaved) this.globalRows = this.globalRowsOf(this.globalsSaved);
  }

  /** A new flow, with the AI chat open on it, started with what the person asked for (or waiting for it). */
  createFlowWithAI(ask = ""): void {
    this.createFlow(() => {
      this.ai.open = true;
      this.inspectorShown = true;
      if (ask.trim() !== "") this.ai.start(ask);
      else if (this.app) this.app.focusName = false;
    });
  }

  createFlow(then?: () => void): void {
    this.app?.guarded(() => {
      void (async () => {
        try {
          const made = await this.api.saveFlow(newFlow(this.freeName("Flow")));
          this.flowsAsked += 1; // a look at the list sent before it was made would close it again
          this.flows = [...this.flows, made];
          this.cancelPick(); // a pick or a recording still going would land in the new flow
          this.stopRecording();
          if (this.app) this.app.sidebar = { kind: "flows" };
          this.selectedID = made.id;
          this.tab = "steps";
          this.syncDraft();
          this.runs = [];
          if (this.app) this.app.focusName = true;
          then?.();
        } catch (e) {
          this.notify(errorText(e), true);
        }
      })();
    });
  }

  createScraper(): void {
    this.app?.guarded(() => {
      void (async () => {
        try {
          const made = await this.api.saveFlow(newScraperFlow(this.freeName("Scraper")));
          this.flowsAsked += 1;
          this.flows = [...this.flows, made];
          this.cancelPick();
          this.stopRecording();
          if (this.app) this.app.sidebar = { kind: "scrapers" };
          this.selectedID = made.id;
          this.tab = "steps";
          this.syncDraft();
          this.runs = [];
          if (this.app) this.app.focusName = true;
        } catch (e) {
          this.notify(errorText(e), true);
        }
      })();
    });
  }

  createSearchBoost(preset?: Partial<SearchBoostSpec>, baseName = "Search Campaign"): void {
    this.app?.guarded(() => {
      void (async () => {
        try {
          const made = await this.api.saveFlow(newSearchBoostFlow(this.freeName(baseName), preset));
          this.flowsAsked += 1;
          this.flows = [...this.flows, made];
          this.cancelPick();
          this.stopRecording();
          if (this.app) this.app.sidebar = { kind: "search" };
          this.selectedID = made.id;
          this.tab = "steps";
          this.syncDraft();
          this.runs = [];
          if (this.app) this.app.focusName = true;
        } catch (e) {
          this.notify(errorText(e), true);
        }
      })();
    });
  }

  duplicateAsFlow(id: string): void {
    const src = this.draft?.id === id ? this.draft : this.flows.find((f) => f.id === id);
    if (!src) return;
    this.app?.guarded(() => {
      void (async () => {
        try {
          const made = await this.api.saveFlow(duplicateSearchBoostAsFlow(src, this.freeName(`${src.name || "Search Campaign"} (flow)`)));
          this.flowsAsked += 1;
          this.flows = [...this.flows, made];
          this.cancelPick();
          this.stopRecording();
          if (this.app) this.app.sidebar = { kind: "flows" };
          this.selectedID = made.id;
          this.tab = "steps";
          this.syncDraft();
          this.runs = [];
          this.notify("Copied as an editable flow");
        } catch (e) {
          this.notify(errorText(e), true);
        }
      })();
    });
  }

  /** The Scraper step whose setup is open over a plain flow (undefined: a scraper's own page, or none). */
  get scraperStepID(): string | undefined {
    return this.sheet?.kind === "scraper" ? this.sheet.step : undefined;
  }

  /** The setup being edited: the open scraper's, or that of the Scraper step open over a flow. A fresh copy each time
   *  it is read; change it with editScraper. */
  get scraperSpec(): ScraperSpec | undefined {
    const d = this.draft;
    if (!d) return undefined;
    if (flowIsScraper(d)) return flowScraper(d);
    const id = this.scraperStepID;
    const step = id !== undefined ? findStep(d.steps, id) : undefined;
    if (!step || step.type !== "scrape") return undefined;
    return stepScraperSpec(step);
  }

  setUpScraper(stepID: string): void {
    this.preview = undefined;
    this.detected = [];
    this.detectedAt = 0;
    this.sheet = { kind: "scraper", step: stepID };
  }

  /** Changes the setup being edited (undoable like any edit). `change` gets a copy to change in place. */
  editScraper(change: (spec: ScraperSpec) => void, merge?: string): void {
    const d = this.draft;
    if (!d) return;
    if (flowIsScraper(d)) {
      this.edit((f) => {
        const spec = flowScraper(f);
        change(spec);
        setFlowScraper(f, spec);
      }, merge);
      return;
    }
    // A plain flow: only the step whose setup is open (writing the flow's scraper would replace all its steps with one).
    const id = this.scraperStepID;
    if (id === undefined || findStep(d.steps, id)?.type !== "scrape") return;
    this.edit((f) => {
      f.steps = update(f.steps, id, (s) => {
        const copy = cloneJSON(s);
        const spec = stepScraperSpec(copy);
        change(spec);
        setStepScraperSpec(copy, spec);
        return copy;
      });
    }, merge !== undefined ? `${id}.${merge}` : undefined);
  }

  // MARK: Flows as files

  /** Saves a flow, as it was last saved, to a file the person chooses. */
  async exportFlow(id: string): Promise<void> {
    const found0 = this.flows.find((f) => f.id === id);
    if (!found0) return;
    const flow = flowIsSearchBoost(found0) ? refreshSearchBoostFlow(found0) : found0;
    const name = flow.name.replace(/[/\\:*?"<>|]/g, "-");
    const path = await chooseSaveFile({ defaultPath: `${name}.masqflow.json`, filters: [{ name: "JSON", extensions: ["json"] }] });
    if (path) await this.exportFlowTo(id, path);
  }

  /** Swift `exportFlow(_:to:)`. */
  async exportFlowTo(id: string, path: string): Promise<void> {
    const found0 = this.flows.find((f) => f.id === id);
    if (!found0) return;
    const flow = flowIsSearchBoost(found0) ? refreshSearchBoostFlow(found0) : found0;
    try {
      await writeTextFile(path, flowFile(flow, this.flows));
      this.notify(`Exported ${flow.name}`);
    } catch (e) {
      this.notify(`Couldn't save the file: ${errorText(e)}`, true);
    }
  }

  async importFlows(): Promise<void> {
    const paths = await chooseFiles({ filters: [{ name: "JSON", extensions: ["json"] }] });
    if (paths.length > 0) await this.importFlowsFrom(paths);
  }

  /** "Flow 3": the first number no flow or scraper's name already has (a count would repeat a name after a delete). */
  private freeName(base: string): string {
    let n = 1;
    while (this.flows.some((f) => f.name === `${base} ${n}`)) n++;
    return `${base} ${n}`;
  }

  /** Adds the flows in exported files as new flows; nothing already here is replaced (Swift `importFlows(from:)`). */
  async importFlowsFrom(paths: string[]): Promise<void> {
    let made = 0, scrapersMade = 0, campaignsMade = 0;
    const failed: string[] = [];
    for (const path of paths) {
      try {
        const found = flowsInFile(await readTextFile(path), this.flows.map((f) => f.name));
        for (const flow of found) {
          this.flows = [...this.flows, await this.api.saveFlow(flow)];
          if (flowIsScraper(flow)) scrapersMade++;
          else if (flowIsSearchBoost(flow)) campaignsMade++;
          else made++;
        }
      } catch (e) {
        const file = path.split(/[\\/]/).pop() ?? path;
        failed.push(e instanceof NotAFlowFile ? `${file} isn't a flow exported from Masq.` : `${file}: ${errorText(e)}`);
      }
    }
    await this.load();
    // One notice for the whole import, so what failed isn't covered at once by what worked.
    const parts = [
      made > 0 ? plural(made, "flow") : undefined,
      scrapersMade > 0 ? plural(scrapersMade, "scraper") : undefined,
      campaignsMade > 0 ? plural(campaignsMade, "campaign") : undefined,
    ].filter((p): p is string => p !== undefined);
    const said = [...(parts.length > 0 ? ["Imported " + parts.join(" and ") + "."] : []), ...failed];
    if (said.length > 0) this.notify(said.join(" "), failed.length > 0);
  }

  async loadTrashCount(): Promise<void> {
    try {
      this.trashCount = (await this.api.listFlowTrash()).length;
    } catch {
      // keep previous count
    }
  }

  async loadHealth(): Promise<void> {
    try {
      const list = await this.api.flowsHealth();
      const map: Record<string, FlowHealth> = {};
      for (const h of list) map[h.flow_id] = h;
      this.healthByFlow = map;
    } catch {
      // keep previous health snapshot
    }
  }

  get health(): FlowHealth | undefined {
    const id = this.selectedID;
    return id ? this.healthByFlow[id] : undefined;
  }

  get fragileSteps(): Record<string, StepHealth> {
    const out: Record<string, StepHealth> = {};
    for (const s of this.health?.fragile_steps ?? []) out[s.step_id] = s;
    return out;
  }

  async restoreVersion(flowId: string, versionId: string): Promise<void> {
    const saved = await this.api.restoreFlowVersion(flowId, versionId);
    const fixed = { ...saved, steps: uniqueIDs(saved.steps) };
    const i = this.flows.findIndex((f) => f.id === fixed.id);
    if (i >= 0) this.flows[i] = fixed;
    else this.flows = [...this.flows, fixed];
    this.past = [];
    this.future = [];
    this.aiMarks = new Set();
    if (this.selectedID === fixed.id) {
      this.base = cloneJSON(fixed);
      this.draft = cloneJSON(fixed);
    }
    this.sheet = undefined;
    this.notify("Version restored (previous copy saved to History)");
  }

  async restoreFromTrash(id: string): Promise<void> {
    await this.api.restoreDeletedFlow(id);
    await this.load();
    this.notify("Flow restored from Trash (its schedules are turned off)");
  }

  async retryFailed(runId: string): Promise<void> {
    try {
      const nextRunId = await this.api.retryFailedRun(runId);
      const nextRun = await this.api.getRun(nextRunId);
      const first = nextRun.items[0]?.profile_id;
      this.live = newLive();
      if (first) this.watching = { run: nextRunId, profile: first };
      this.showLog = true;
      await this.loadRuns();
      this.notify(`Re-running ${plural(nextRun.items.length, "failed profile")}`);
    } catch (e) {
      this.notify(errorText(e), true);
    }
  }

  deleteFlow(id: string): void {
    const gone = this.flows.find((f) => f.id === id);
    const what = gone && flowIsScraper(gone) ? "Scraper" : gone && flowIsSearchBoost(gone) ? "Campaign" : "Flow";
    void (async () => {
      try {
        await this.api.deleteFlow(id);
        if (this.draft?.id === id) {
          this.base = undefined;
          this.draft = undefined;
        }
        await this.load();
        this.notify(`${what} moved to Trash`);
      } catch (e) {
        this.notify(errorText(e), true);
      }
    })();
  }

  // MARK: The step list

  get steps(): Step[] {
    return this.draft?.steps ?? [];
  }
  get rows(): Row[] {
    return treeRows(this.steps, this.collapsed);
  }
  get primary(): string | undefined {
    return this.selected[this.selected.length - 1];
  }
  /** The step whose settings the inspector shows. */
  get step(): Step | undefined {
    return this.selected.length === 1 ? findStep(this.steps, this.selected[0]) : undefined;
  }

  /** The flows of steps, the scrapers, and the search traffic campaigns: each has a list of its own. */
  get plainFlows(): Flow[] {
    return this.flows.filter((f) => !flowIsScraper(f) && !flowIsSearchBoost(f));
  }
  get scrapers(): Flow[] {
    return this.flows.filter(flowIsScraper);
  }
  get searchBoosts(): Flow[] {
    return this.flows.filter(flowIsSearchBoost);
  }

  flowName(id: string): string {
    return this.flows.find((f) => f.id === id)?.name ?? "a flow that no longer exists";
  }

  /** Variable names the pickers offer: the flow's own, those its steps write, and the built-in ones. */
  get vars(): string[] {
    const d = this.draft;
    if (!d) return [];
    const out: string[] = [];
    for (const name of [...d.vars.map((v) => v.name), ...writtenVars(d.steps, this.catalog.varFields), ...FlowModel.builtIn]) {
      if (name !== "" && !out.includes(name)) out.push(name);
    }
    return out;
  }

  /** Open profiles: where a step's element can be looked for. */
  get openProfiles(): Profile[] {
    const app = this.app;
    if (!app) return [];
    return app.profiles.filter((p) => app.statuses[p.id]?.status === "running");
  }

  /** Open profiles where an element or a place can be picked by clicking it (every engine). */
  get pickers(): Profile[] {
    const app = this.app;
    if (!app) return [];
    return app.profiles.filter((p) => app.statuses[p.id]?.status === "running" && canPick(p.engine));
  }

  /** A click on a step: alone it selects that step, with `command` it adds or removes it, with `shift` it selects the range. */
  pick(id: string, modifiers: PickModifiers = {}): void {
    const ids = this.rows.map(rowStep).filter((s): s is Step => s !== undefined).map((s) => s.id);
    const primary = this.primary;
    if (modifiers.command) {
      this.selected = this.selected.includes(id) ? this.selected.filter((x) => x !== id) : [...this.selected, id];
    } else if (modifiers.shift && primary !== undefined && ids.includes(primary) && ids.includes(id)) {
      const a = ids.indexOf(primary), b = ids.indexOf(id);
      this.selected = [...ids.slice(Math.min(a, b), Math.max(a, b) + 1).filter((x) => x !== id), id];
    } else {
      this.selected = [id];
    }
    this.inspectorShowsStep = this.selected.length === 1;
  }

  moveSelection(dir: number): void {
    const ids = this.rows.map(rowStep).filter((s): s is Step => s !== undefined).map((s) => s.id);
    if (ids.length === 0) return;
    const at = this.primary !== undefined ? ids.indexOf(this.primary) : -1;
    const i = at >= 0 ? at : dir > 0 ? -1 : ids.length;
    this.selected = [ids[Math.min(Math.max(0, i + dir), ids.length - 1)]];
  }

  /** The step commands (select all, delete, copy, paste, move, wrap) work on a flow's steps. A scraper is a flow with
   *  one hidden step: they would change that. */
  private get stepsEditable(): boolean {
    return this.draft !== undefined && !flowIsScraper(this.draft) && !flowIsSearchBoost(this.draft);
  }

  nudgeSelection(dir: number): void {
    const primary = this.primary;
    if (primary === undefined || !this.stepsEditable) return;
    this.change(nudge(this.steps, primary, dir), "nudge");
    this.reveal(primary); // moved into a closed block: it is opened, so the step stays in sight
  }

  /** Opens the blocks around a step. */
  private reveal(id: string): void {
    const open = new Set(this.collapsed);
    let at = locate(this.steps, id);
    while (at?.parent !== undefined) {
      open.delete(at.parent);
      at = locate(this.steps, at.parent);
    }
    if (open.size !== this.collapsed.size) this.collapsed = open;
  }

  selectAll(): void {
    if (!this.stepsEditable) return;
    this.selected = this.rows.map(rowStep).filter((s): s is Step => s !== undefined).map((s) => s.id);
  }

  deleteSteps(ids: string[]): void {
    if (ids.length === 0 || !this.stepsEditable) return;
    this.change(remove(this.steps, ids));
    this.selected = [];
  }

  duplicateSteps(ids: string[]): void {
    if (!this.stepsEditable) return;
    const [out, copies] = duplicate(this.steps, ids);
    if (copies.length === 0) return;
    this.change(out);
    this.selected = copies;
  }

  toggleDisabled(id: string): void {
    this.change(update(this.steps, id, (s) => {
      const copy = { ...s };
      if (s.disabled === true) delete copy.disabled;
      else copy.disabled = true;
      return copy;
    }));
  }

  /** Puts a stop point on a step, or takes it off: a run (any run, once saved) ends after that step. */
  toggleStopPoint(id: string): void {
    this.change(update(this.steps, id, (s) => {
      const copy = { ...s };
      if (s.stop_here === true) delete copy.stop_here;
      else copy.stop_here = true;
      return copy;
    }));
  }

  toggleCollapsed(id: string): void {
    const next = new Set(this.collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.collapsed = next;
  }

  /** Copies the selected steps to the clipboard as text, so they can be pasted into any flow. */
  copySteps(): void {
    if (!this.stepsEditable) return;
    const picked = roots(this.steps, this.selected);
    if (picked.length === 0) return;
    void copyText(jsonText(picked)).catch(() => this.notify("Couldn't copy the steps.", true));
  }

  /** Pastes copied steps after the selected one. */
  async pasteSteps(): Promise<void> {
    if (!this.stepsEditable) return;
    let text: string;
    try {
      text = await readClipboard();
    } catch {
      this.notify("Couldn't read the clipboard.", true);
      return;
    }
    const list = asArray(parseJSON(text));
    if (!this.stepsEditable) return; // another flow opened meanwhile
    if (!list || list.length === 0) return;
    let copied: Step[];
    try {
      copied = list.map(decodeStep);
    } catch {
      return;
    }
    const copies = copied.map(clone);
    this.change(insert(this.steps, this.placeAfterSelection(), copies));
    this.selected = copies.map((s) => s.id);
  }

  private placeAfterSelection(): Loc {
    const primary = this.primary;
    const at = primary !== undefined ? locate(this.steps, primary) : undefined;
    if (at) return { parent: at.parent, branch: at.branch, index: at.index + 1 };
    return { branch: 0, index: this.steps.length };
  }

  /** Adds a step after the selected one, or into a selected block that is still empty. */
  addStep(step: Step): void {
    let at = this.placeAfterSelection();
    const primary = this.primary;
    const target = primary !== undefined ? findStep(this.steps, primary) : undefined;
    const first = target?.branches?.[0];
    if (target && first && first.steps.length === 0) at = { parent: target.id, branch: 0, index: 0 };
    this.change(insert(this.steps, at, [step]));
    this.selected = [step.id];
    this.reveal(step.id);
    this.tab = "steps";
  }

  /** Puts the selected steps inside a new block of this kind. */
  wrapSelection(type: string): void {
    if (!this.stepsEditable) return;
    const block = this.catalog.newStep(type);
    const out = wrap(this.steps, this.selected, block);
    if (deepEqual(out, this.steps)) {
      this.notify("Select steps that sit next to each other to put them in one block.", true);
      return;
    }
    this.change(out);
    this.selected = [block.id];
    this.inspectorShowsStep = true;
  }

  /** Ends a drag over the step list by putting the steps where the line is. */
  drop(): void {
    try {
      const drag = this.drag, line = this.dropLine;
      if (!drag || line === undefined) return;
      const to = dropLoc(this.rows, line, this.steps);
      if (drag.kind === "add") {
        this.change(insert(this.steps, to, [drag.step]));
        this.selected = [drag.step.id];
      } else {
        this.change(move(this.steps, drag.ids, to));
      }
    } finally {
      this.drag = undefined;
      this.dropLine = undefined;
    }
  }

  /** Shows a step: selects it and opens the blocks around it. */
  jump(id: string): void {
    if (findStep(this.steps, id) === undefined) return;
    this.tab = "steps";
    this.selected = [id];
    this.inspectorShowsStep = true;
    this.reveal(id);
  }

  /** A step's setting, for a field to show (the read side of Swift's `param(_:_:)` binding). */
  param(id: string, key: string): JSONValue | undefined {
    return findStep(this.steps, id)?.p[key];
  }

  /** Sets a step's setting, as typed (the write side of Swift's `param(_:_:)` binding); undefined removes it.
   *  Renaming a Block takes its Run block steps along. */
  setParam(id: string, key: string, value: JSONValue | undefined): void {
    let next = treeSetParam(this.steps, id, key, value);
    const s = findStep(this.steps, id);
    if (key === "name" && s && s.type === "define") {
      if (this.blockRename?.id !== id) this.blockRename = { id, callers: callers(this.steps, textOf(s.p.name)) };
      next = renameBlock(next, this.blockRename.callers, textOf(value));
    }
    this.change(next, `${id}.${key}`);
  }

  /** Changes something about a step other than its settings (its note, its time limit). `change` gets a copy of the
   *  step to change in place. */
  setMeta(id: string, merge: string, change: (s: Step) => void): void {
    this.change(update(this.steps, id, (s) => {
      const copy = cloneJSON(s);
      change(copy);
      return copy;
    }), `${id}.${merge}`);
  }

  // MARK: Runs

  async loadRuns(): Promise<void> {
    const id = this.selectedID;
    if (!id) {
      this.runs = [];
      return;
    }
    this.runsAsked += 1;
    const mine = this.runsAsked;
    let list: RunSummary[];
    try {
      list = await this.api.listRuns(id);
    } catch {
      return;
    }
    if (this.selectedID !== id || mine !== this.runsAsked) return;
    this.runs = list;
    // The part being watched ended without a last word (its browser closed): nothing is going on its steps.
    const w = this.watching;
    const item = w ? list.find((r) => r.id === w.run)?.items.find((i) => i.profile_id === w.profile) : undefined;
    if (item && item.status !== "running" && item.status !== "paused") this.settleLive();
  }

  /** The watched part is over: no step is shown as going any more. */
  private settleLive(): void {
    const states: Record<string, StepState> = {};
    for (const [step, state] of Object.entries(this.live.states)) if (state !== "running") states[step] = state;
    this.live = { ...this.live, current: undefined, states };
  }

  /** Notifies the person of runs that ended, or that stopped for them, since the last look. */
  private async announce(): Promise<void> {
    let all: RunSummary[];
    try {
      all = await this.api.listRuns(undefined);
    } catch {
      return;
    }
    for (const news of this.runWatch.news(all)) void post(news);
  }

  get activeRun(): RunSummary | undefined {
    return this.runs.find((r) => r.status === "running");
  }
  /** What the toolbar's buttons and the menu's shortcuts both allow. */
  get canRun(): boolean {
    return this.draft !== undefined && this.activeRun === undefined && this.recording === undefined;
  }
  get canRecord(): boolean {
    return this.draft !== undefined && !flowIsScraper(this.draft) && !flowIsSearchBoost(this.draft) && this.activeRun === undefined && this.recording === undefined;
  }
  /** The run the strip under the toolbar shows: one in progress, or the one being looked at. */
  get shownRun(): RunSummary | undefined {
    const w = this.watching;
    return this.activeRun ?? (w ? this.runs.find((r) => r.id === w.run) : undefined);
  }

  handle(event: CoreEvent): void {
    switch (event.name) {
      case "flow-event": {
        let e: FlowEvent;
        try {
          e = decodeFlowEvent(event.payload);
        } catch {
          return;
        }
        this.progress(e);
        this.ai.event(e);
        break;
      }
      case "runs-changed":
        void (async () => {
          await this.loadRuns();
          await this.loadHealth();
          await this.announce();
        })();
        break;
      case "flows-changed":
        void this.load();
        break;
      case "schedules-changed":
        this.scheduleTick += 1;
        break;
      case "flow-recorded": {
        let e: RecordedEdit;
        try {
          e = decodeRecordedEdit(event.payload);
        } catch {
          return;
        }
        this.recorded(e);
        break;
      }
    }
  }

  private progress(e: FlowEvent): void {
    const w = this.watching;
    if (!w || w.run !== e.run || w.profile !== e.profile) return;
    const ev = e.event;
    const line = (level: string, message: string) => {
      this.live.lines = [...this.live.lines, { id: crypto.randomUUID(), at: new Date(), level, message, step: ev.step }].slice(-300);
    };
    switch (ev.t) {
      case "step_start":
        if (ev.step !== undefined) {
          this.live.states[ev.step] = "running";
          this.live.current = ev.step;
        }
        break;
      case "step_end": {
        const step = ev.step;
        if (step === undefined) return;
        if (ev.status === "stopped") {
          delete this.live.states[step]; // stopped by you: it neither failed nor finished
          return;
        }
        this.live.states[step] = ev.status === "ok" ? "ok" : ev.status === "retry" ? "retry" : "failed";
        if (ev.status === "retry") line("warn", `${ev.error ?? "The step failed."} Trying again.`);
        else if (ev.status !== "ok") line("error", ev.error ?? "The step failed.");
        break;
      }
      case "log":
        line(ev.level ?? "info", ev.message ?? "");
        break;
      case "vars":
        for (const [name, value] of Object.entries(ev.changed ?? {})) {
          const hit = this.live.vars.find((v) => v.name === name);
          if (hit) hit.value = textOf(value);
          else this.live.vars = [...this.live.vars, { name, value: textOf(value) }];
        }
        break;
      case "paused": {
        const message = ev.message ?? "";
        const rescue = ev.reason === "rescue" ? parseRescue(message) : undefined;
        if (rescue) {
          line("warn", `Waiting for your answer${rescue.why ? `: ${rescue.why}` : ""}${rescue.suggestion ? ` The AI suggests: ${rescue.suggestion}` : ""}`);
          break;
        }
        line("warn", ev.reason === "challenge" ? `Paused for you: ${message === "" ? "a bot check is showing" : message}`
          : ev.reason === "step" ? "Paused after this step." : message === "" ? "Paused." : `Paused: ${message}`);
        break;
      }
      case "done":
        this.settleLive();
        line(ev.status === "ok" ? "info" : "error", ev.status === "ok" ? "Finished." : ev.status === "stopped" ? "Stopped."
          : ev.error !== undefined ? `Failed: ${ev.error}` : "Failed.");
        break;
    }
  }

  /** Follows one profile of a run in the log and on the steps. */
  watch(run: string, profile: string): void {
    if (this.watching?.run === run && this.watching.profile === profile) {
      this.showLog = true; // already followed: its marks stay
      return;
    }
    this.watching = { run, profile };
    this.live = newLive();
    this.showLog = true;
    void (async () => {
      let r;
      try {
        r = await this.api.getRun(run);
      } catch {
        return;
      }
      const item = r.items.find((i) => i.profile_id === profile);
      if (!item || this.watching?.run !== run || this.watching.profile !== profile) return;
      this.live.current = item.status === "running" || item.status === "paused" ? item.step ?? undefined : undefined;
      // What was stored comes first; lines that came live while asking (the newest) stay after it.
      const stored = item.log.map((l) => ({ id: crypto.randomUUID(), at: parseDate(l.at) ?? new Date(), level: l.level, message: l.message, step: l.step ?? undefined }));
      const seen = new Set(stored.map((l) => `${l.at.getTime()} ${l.message}`));
      this.live.lines = [...stored, ...this.live.lines.filter((l) => !seen.has(`${l.at.getTime()} ${l.message}`))];
    })();
  }

  hideRun(): void {
    this.watching = undefined;
    this.live = newLive();
    this.showLog = false;
  }

  /** Checks the flow, then asks which profiles to run it in. */
  openRun(opts: { from?: string; stepMode?: boolean } = {}): void {
    const d = this.draft;
    if (!d) return;
    const ready = flowIsSearchBoost(d) ? refreshSearchBoostFlow(d) : d;
    void (async () => {
      try {
        const found = await this.api.checkFlow(ready);
        if (this.draft?.id !== d.id) return; // another flow opened meanwhile
        this.problems = found;
        if (this.problems.length > 0) {
          this.tab = "steps";
          this.notify(`Fix ${plural(this.problems.length, "problem")} before running.`, true);
          return;
        }
        this.sheet = { kind: "run", flow: ready, from: opts.from, stepMode: opts.stepMode ?? false };
      } catch (e) {
        this.notify(errorText(e), true);
      }
    })();
  }

  /** Runs a saved flow from the list of flows. The list stays until there is something to see in the flow: a run
   *  already going, problems to fix, or the run this starts. */
  run(id: string): void {
    const found0 = this.flows.find((f) => f.id === id);
    if (!found0) return;
    const flow = flowIsSearchBoost(found0) ? refreshSearchBoostFlow(found0) : found0;
    void (async () => {
      try {
        const going = (await this.api.listRuns(id)).some((r) => r.status === "running");
        const found = going ? [] : await this.api.checkFlow(flow);
        if (this.selectedID !== undefined) return; // the user opened a flow meanwhile
        if (!going && found.length === 0) {
          this.sheet = { kind: "run", flow, stepMode: false };
          return;
        }
        this.show(id);
        this.problems = found;
        await this.loadRuns();
        if (going) this.notify(`“${flow.name}” is already running.`);
        else this.notify(`Fix ${plural(found.length, "problem")} before running.`, true);
      } catch (e) {
        this.notify(errorText(e), true);
      }
    })();
  }

  /** Swift `startRun(_:in:concurrency:keepOpen:from:stepMode:)`. Throws what the core said. */
  async startRun(
    flow: Flow,
    ids: string[],
    opts: { concurrency: number; keepOpen: boolean; from?: string; stepMode: boolean; phones?: string[]; clouds?: string[]; onBusy?: OnBusy; proxyRecovery?: boolean },
  ): Promise<void> {
    const phones = opts.phones ?? [];
    const clouds = opts.clouds ?? [];
    // A phone stands in a run as "phone:<its Mobilerun id>", where a profile's id would (the core's RunItem); a cloud
    // browser as "cloud:<its Clearcote id>".
    const first = ids[0] ?? (phones[0] !== undefined ? `phone:${phones[0]}` : clouds[0] !== undefined ? `cloud:${clouds[0]}` : undefined);
    if (first === undefined) return;
    const run = await this.api.runFlow(
      runRequest(flowIsSearchBoost(flow) ? refreshSearchBoostFlow(flow) : flow, ids, opts.concurrency, opts.from, opts.stepMode, opts.keepOpen, phones, clouds, {
        onBusy: opts.onBusy,
        proxyRecovery: opts.proxyRecovery,
      }),
    );
    if (this.selectedID !== flow.id) this.show(flow.id); // started from the list: open it, to watch the run
    this.live = newLive();
    this.watching = { run, profile: first };
    this.showLog = true;
    this.tab = "steps";
    await this.loadRuns();
  }

  /** Whether the runner took it (what went wrong is shown). */
  control(op: string, run: string, profile: string): Promise<boolean> {
    return this.api.controlRun(run, profile, op).then(
      () => true,
      (e) => {
        this.notify(errorText(e), true);
        return false;
      },
    );
  }

  stopRun(run: string): void {
    this.api.stopRun(run).catch((e) => {
      // Stop pressed as the run ended: what the person wanted has happened, so it isn't told as a failure.
      const said = errorText(e);
      this.notify(said, !said.includes("already finished"));
    });
  }

  // MARK: Recording and picking

  /** Throws what the core said. */
  async startRecording(profileId: string, adaptive: boolean): Promise<void> {
    const at = this.placeAfterSelection();
    this.recording = { profileId, at, paused: false, after: this.primary, trail: [] };
    try {
      await this.api.recordStart(profileId, this.draft?.vars.map((v) => v.name) ?? [], adaptive);
      this.notify("Recording. Do the task in the browser, then press Stop Recording.");
    } catch (e) {
      this.recording = undefined;
      throw e;
    }
  }

  stopRecording(): void {
    const rec = this.recording;
    if (!rec) return;
    this.recording = undefined;
    // A phone's recording is the live view's, here in the window: nothing in the core to stop.
    if (rec.profileId.startsWith("phone:")) {
      this.appRef?.().unnotify(PHONE_RECORDING_NOTICE);
      return;
    }
    this.api.recordStop(rec.profileId).catch(() => {});
  }

  /** The phone being recorded on, if a phone recording is going (its Mobilerun id). */
  get recordingPhone(): string | undefined {
    const id = this.recording?.profileId;
    return id?.startsWith("phone:") ? id.slice("phone:".length) : undefined;
  }

  /** Records on phone `id` in its live view, which the builder shows while the recording lasts (PhoneRecordPanel).
   *  A stopped Android phone is started first. Throws what went wrong. */
  async startPhoneRecording(id: string): Promise<void> {
    const app = this.app;
    const phone = app?.phones.phones.find((p) => p.id === id);
    if (!app || !phone) throw new Error("That phone isn't on your Mobilerun account any more.");
    if (phone.state === "stopped") {
      if (phone.platform === "ios") throw new Error("Mobilerun can't start this iPhone again.");
      await this.api.startPhone(id);
      await app.phones.load();
    }
    this.recording = { profileId: `phone:${id}`, at: this.placeAfterSelection(), paused: false, after: this.primary, trail: [] };
    this.notify(PHONE_RECORDING_NOTICE);
  }

  /** An edit the phone recorder made (kit/phoneRecord.ts), for the phone being recorded on. */
  phoneRecorded(id: string, event: RecordedEditBody): void {
    this.recorded({ profile: `phone:${id}`, event });
  }

  /** The variable names the open flow has, so a recorded password gets one of its own. */
  get varNames(): string[] {
    return this.draft?.vars.map((v) => v.name) ?? [];
  }

  private recorded(e: RecordedEdit): void {
    const rec = this.recording;
    if (!rec || rec.profileId !== e.profile) return;
    const ev = e.event;
    const v = ev.var;
    if (ev.op === "var" && v) {
      // A password typed while recording: kept as a secret variable, never shown in the steps.
      this.edit((f) => {
        const hit = f.vars.find((x) => x.name === v.name);
        if (hit) {
          if (v.default === undefined) delete hit.default;
          else hit.default = cloneJSON(v.default);
        } else {
          f.vars.push(v.default === undefined ? { name: v.name, type: "secret" } : { name: v.name, type: "secret", default: cloneJSON(v.default) });
        }
      }, `rec.${v.name}`);
      return;
    }
    // A new step goes after the last recorded step still in the flow, wherever edits, Undo or a pause moved it;
    // with none yet or none left, after the step that was selected when recording started, where it is now (steps
    // added or removed before it since move it); with none selected then, at the end.
    let at = rec.at;
    if (ev.op === "add") {
      const anchor = [...(rec.trail ?? [])].reverse().find((id) => findStep(this.steps, id) !== undefined) ?? rec.after;
      const was = anchor !== undefined ? locate(this.steps, anchor) : undefined;
      if (was) at = { parent: was.parent, branch: was.branch, index: was.index + 1 };
      else if (rec.after === undefined && !rec.trail?.length) at = { branch: 0, index: this.steps.length };
    }
    const from = at;
    this.edit((f) => {
      [f.steps, at] = applyRecorded(f.steps, { op: ev.op, step: ev.step, id: ev.id, p: ev.p, at: from });
    }, ev.op === "update" ? `rec.${ev.id ?? ""}` : undefined);
    const trail = ev.op === "add" && ev.step ? [...(rec.trail ?? []), ev.step.id].slice(-200) : rec.trail;
    this.recording = { ...rec, at, trail };
  }

  /** A profile's browser closed: a recording in it has ended. */
  browserClosed(profileId: string): void {
    if (this.recording?.profileId !== profileId) return;
    this.recording = undefined;
    this.notify("The browser being recorded in closed, so the recording ended. The steps recorded are kept.");
  }

  /** Pauses (`on`) or resumes the recording. Resumed, steps go on after the last one recorded. */
  async pauseRecording(on: boolean): Promise<void> {
    const rec = this.recording;
    if (!rec || rec.paused === on) return;
    if (rec.profileId.startsWith("phone:")) {
      this.recording = { ...rec, paused: on };
      this.notify(on ? "Recording paused: what you do on the phone now doesn't become steps." : "Recording again: new steps go after the last one recorded.");
      return;
    }
    try {
      await this.api.recordPause(rec.profileId, on);
      const now = this.recording;
      if (now?.profileId !== rec.profileId) return; // stopped meanwhile
      this.recording = { ...now, paused: on };
      this.notify(on ? "Recording paused: what you do in the browser now doesn't become steps." : "Recording again: new steps go after the last one recorded.");
    } catch (e) {
      this.notify(errorText(e), true);
    }
  }

  /** Waits for a click on an element in a profile's browser and hands back how to find it. */
  async pickElement(profileId: string, image = false): Promise<JSONValue | undefined> {
    this.picking = profileId;
    try {
      const got = await this.api.pickElement(profileId, image);
      if (got !== undefined) return got;
      this.notify(image ? "No picture was taken." : "No element was picked.");
    } catch (e) {
      this.notify(errorText(e), true);
    } finally {
      this.picking = undefined;
    }
    return undefined;
  }

  /** Waits for the person to point at a place in a profile's browser window (`keys`: hover, then Shift with ⌘ or
   *  Ctrl; `click`: click it) and hands back where, in pixels of the page area. */
  async pickPoint(profileId: string, mode: "keys" | "click"): Promise<{ x: number; y: number } | undefined> {
    this.picking = profileId;
    try {
      const got = await this.api.pickPoint(profileId, mode);
      if (got !== undefined) return got;
      this.notify("No place was chosen.");
    } catch (e) {
      this.notify(errorText(e), true);
    } finally {
      this.picking = undefined;
    }
    return undefined;
  }

  /** Looks for a step's element in a profile's open browser, the way a run would, and outlines it there.
   *  (Swift `testElement(_:in:)`.) */
  async testElement(target: JSONValue, profileId: string): Promise<ElementTest | undefined> {
    try {
      return await this.api.testElement(profileId, target);
    } catch (e) {
      this.notify(errorText(e), true);
    }
    return undefined;
  }

  /** For a scraper: waits for a click in a profile's browser and returns a selector for what was clicked.
   *  (Swift `scrapePick(in:mode:within:taken:)`.) */
  async scrapePick(profileId: string, mode: string, within = "", taken: string[] = []): Promise<ScrapePicked | undefined> {
    this.picking = profileId;
    const asked = this.draft?.id;
    try {
      const got = await this.api.scrapePick(profileId, mode, within, taken);
      if (got) {
        if (this.draft?.id !== asked) return undefined; // another flow is open now: it isn't about that one
        if (got.error === "outside") {
          this.notify("That isn't inside one of the items. Pick something inside an item, or change the items first.", true);
          return undefined;
        }
        return got;
      }
      this.notify("Nothing was picked.");
    } catch (e) {
      this.notify(errorText(e), true);
    } finally {
      this.picking = undefined;
    }
    return undefined;
  }

  /** The open profile a scraper is tried in: the one chosen, while it stays open, else the first open one that can pick. */
  get lookProfile(): Profile | undefined {
    const open = this.openProfiles;
    return open.find((p) => p.id === this.lookID) ?? this.pickers[0] ?? open[0];
  }

  async scrapePreview(): Promise<void> {
    const id = this.lookProfile?.id, d = this.draft, spec = this.scraperSpec, step = this.scraperStepID;
    if (id === undefined || !d || !spec) return;
    this.looking = true;
    const same = () => this.draft?.id === d.id && this.scraperStepID === step; // the same scraper still open
    try {
      const got = await this.api.scrapePreview(id, spec);
      if (same()) this.preview = got;
    } catch (e) {
      if (same()) this.notify(errorText(e), true);
    } finally {
      this.looking = false;
    }
  }

  /** Looks for repeating items on the page and takes the best guess (undo brings the earlier setup back). */
  async scrapeDetect(): Promise<void> {
    const id = this.lookProfile?.id, asked = this.draft?.id, step = this.scraperStepID;
    if (id === undefined || asked === undefined) return;
    this.looking = true;
    try {
      const got = await this.api.scrapeDetect(id);
      this.looking = false;
      if (this.draft?.id !== asked || this.scraperStepID !== step) return; // left for another flow or Scraper step meanwhile
      this.detected = got.found;
      if (got.found.length === 0) {
        this.notify("Found no repeating items on that page. Pick an item yourself, or collect the whole page.", true);
        return;
      }
      this.useDetected(0);
    } catch (e) {
      this.looking = false;
      this.notify(errorText(e), true);
    }
  }

  useDetected(i: number): void {
    if (i < 0 || i >= this.detected.length) return;
    this.detectedAt = i;
    const c = this.detected[i];
    this.editScraper((s) => {
      s.collect = "fields";
      s.items = c.items;
      s.fields = cloneJSON(c.fields);
    });
    // Over a flow, the setup is a sheet, and a sheet keeps the keyboard to itself: Undo is the flow's, once it is closed.
    const undo = this.scraperStepID !== undefined ? `After Done, ${shortcut("Z")} puts back what you had.` : `${shortcut("Z")} puts back what you had.`;
    this.notify(`Found ${plural(c.count, "item")} with ${plural(c.fields.length, "field")}. ${undo}`);
    void this.scrapePreview();
  }

  cancelPick(): void {
    const id = this.picking;
    if (id === undefined) return;
    this.api.pickCancel(id).catch(() => {});
  }
}

