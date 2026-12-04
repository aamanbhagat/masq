import { MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Circle, PanelLeft, Play, Plus, Redo2, Settings as Gear, Square, StepForward, Trash2, Undo2, Workflow } from "lucide-react";
import { flowApi, FlowEvent, FlowProblem, Profile, RunSummary, StatusInfo } from "../api";
import { newStep, varFields } from "../flow/catalog";
import * as T from "../flow/tree";
import { plural } from "../format";
import { ConfirmDialog } from "./dialogs";
import { Drag, Inspector, Palette, StepList, StepState, WrapBar } from "./FlowBuilder";
import { Console, DataTab, LiveLine, RecordDialog, RunDialog, RunsTab, RunStrip, ScheduleTab, VariablesTab } from "./FlowRun";
import { Button, IconButton, Kbd, Notice, Tabs } from "./ui";

export type View = "profiles" | "automations";
/** What the app needs from whichever editor is showing, to guard unsaved changes and handle ⌘S. */
export interface EditHandle { dirty: boolean; name: string; save: () => Promise<boolean>; discard: () => void }
type Tab = "steps" | "variables" | "data" | "schedule" | "runs";
type Live = { states: Record<string, StepState>; current: string | null; lines: LiveLine[]; vars: Record<string, string> };
const NO_LIVE: Live = { states: {}, current: null, lines: [], vars: {} };
const BUILT_IN = ["profile.name", "profile.tags", "run.started", "loop.index", "loop.round", "error.message", "last_error.message", "globals"];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function ViewSwitch({ view, setView }: { view: View; setView: (v: View) => void }) {
  return (
    <div role="tablist" aria-label="Section" className="mx-2.5 mb-3 flex rounded-[8px] bg-ink/60 p-[3px]">
      {(["profiles", "automations"] as View[]).map((v) => (
        <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)}
          className={`flex-1 rounded-[6px] py-[5px] text-base capitalize transition-colors ${view === v ? "bg-raised-hi text-text shadow-[0_1px_2px_rgb(0_0_0/0.3)]" : "text-muted hover:text-soft"}`}>{v}</button>
      ))}
    </div>
  );
}

export default function Automations({ profiles, statuses, notify, guard, handle, setView, libraryHidden, setLibraryHidden, onOpenSettings }: {
  profiles: Profile[]; statuses: Record<string, StatusInfo>; notify: (m: string, e?: boolean) => void; guard: (fn: () => void) => void;
  handle: MutableRefObject<EditHandle | null>; setView: (v: View) => void; libraryHidden: boolean; setLibraryHidden: (h: boolean) => void; onOpenSettings: () => void;
}) {
  const [flows, setFlows] = useState<T.Flow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selId, setSelId] = useState<string | null>(null);
  const [ds, setDs] = useState<{ base: T.Flow; draft: T.Flow } | null>(null);
  const [tab, setTab] = useState<Tab>("steps");
  const [selected, setSelected] = useState<string[]>([]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [drag, setDrag] = useState<Drag | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [watching, setWatching] = useState<{ run: string; profile: string } | null>(null);
  const [live, setLive] = useState<Live>(NO_LIVE);
  const [showLog, setShowLog] = useState(false);
  const [recording, setRecording] = useState<{ profileId: string; at: T.Loc } | null>(null);
  const [dialog, setDialog] = useState<{ kind: "run"; from: string | null; step: boolean } | { kind: "record" } | { kind: "delete" } | null>(null);
  const [problems, setProblems] = useState<FlowProblem[]>([]);
  const history = useRef<{ past: T.Flow[]; future: T.Flow[]; merge: string; at: number }>({ past: [], future: [], merge: "", at: 0 });

  const loadFlows = useCallback(async () => {
    const list = await flowApi.list();
    setFlows(list);
    setSelId((cur) => (cur && list.some((f) => f.id === cur) ? cur : list[0]?.id ?? null));
  }, []);
  useEffect(() => { loadFlows().catch((e) => notify(String(e), true)).finally(() => setLoaded(true)); }, [loadFlows, notify]);

  // The draft follows the selected flow; edits stay until saved or discarded.
  const flow = flows.find((f) => f.id === selId) ?? null;
  useEffect(() => {
    if (!flow) { setDs(null); return; }
    setDs((cur) => (cur && cur.base.id === flow.id ? (same(cur.base, flow) ? cur : { base: flow, draft: same(cur.draft, cur.base) ? flow : cur.draft }) : { base: flow, draft: flow }));
  }, [flow]);
  useEffect(() => { history.current = { past: [], future: [], merge: "", at: 0 }; setSelected([]); setProblems([]); setLive(NO_LIVE); setWatching(null); setSaveError(null); }, [selId]);

  const draft = ds && flow && ds.base.id === flow.id ? ds.draft : null;
  const dirty = !!ds && !!draft && !same(ds.draft, ds.base);

  /** Changes the draft and remembers the step before, so it can be undone. Quick edits to one field merge into one undo. */
  const dsRef = useRef(ds);
  dsRef.current = ds;
  const edit = useCallback((fn: (f: T.Flow) => T.Flow, merge?: string) => {
    const cur = dsRef.current;
    if (!cur) return;
    const next = fn(cur.draft);
    if (next === cur.draft) return;
    const h = history.current, now = Date.now();
    if (!(merge && merge === h.merge && now - h.at < 1500)) h.past = [...h.past.slice(-99), cur.draft];
    h.future = [];
    h.merge = merge ?? "";
    h.at = now;
    dsRef.current = { ...cur, draft: next };       // so two edits in one tick build on each other
    setDs(dsRef.current);
    setSaveError(null);
  }, []);
  const change = useCallback((steps: T.Step[], merge?: string) => edit((f) => (f.steps === steps ? f : { ...f, steps }), merge), [edit]);
  const undo = useCallback((dir: -1 | 1) => {
    const cur = dsRef.current, h = history.current;
    const from = dir === -1 ? h.past : h.future;
    if (!cur || !from.length) return;
    const to = from[from.length - 1];
    if (dir === -1) { h.past = h.past.slice(0, -1); h.future = [...h.future, cur.draft]; } else { h.future = h.future.slice(0, -1); h.past = [...h.past, cur.draft]; }
    h.merge = "";
    dsRef.current = { ...cur, draft: to };
    setDs(dsRef.current);
  }, []);

  const save = useCallback(async (): Promise<boolean> => {
    if (!ds || !dirty) return true;
    if (!ds.draft.name.trim()) { setSaveError("Give the flow a name."); return false; }
    setSaving(true);
    try {
      const saved = await flowApi.save(ds.draft);
      setFlows((fs) => fs.map((f) => (f.id === saved.id ? saved : f)).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })));
      setDs({ base: saved, draft: saved });
      setSaveError(null);
      notify("Flow saved");
      return true;
    } catch (e) { setSaveError(String(e)); return false; } finally { setSaving(false); }
  }, [ds, dirty, notify]);
  const discard = useCallback(() => { setDs((cur) => (cur ? { ...cur, draft: cur.base } : cur)); history.current = { past: [], future: [], merge: "", at: 0 }; setSaveError(null); }, []);
  handle.current = { dirty, name: draft?.name || "this flow", save, discard };
  useEffect(() => () => { handle.current = null; }, [handle]);

  // Runs of this flow, and what the watched one is doing.
  const loadRuns = useCallback(() => { if (selId) flowApi.runs(selId).then(setRuns).catch(() => {}); else setRuns([]); }, [selId]);
  useEffect(loadRuns, [loadRuns]);
  const watchRef = useRef(watching);
  watchRef.current = watching;
  const recRef = useRef(recording);
  recRef.current = recording;
  useEffect(() => {
    const onEvent = ({ run, profile, event: ev }: FlowEvent) => {
      const w = watchRef.current;
      if (!w || w.run !== run || w.profile !== profile) return;
      setLive((cur) => {
        const next = { ...cur };
        const line = (level: string, message: string) => { next.lines = [...cur.lines.slice(-299), { at: Date.now(), level, message, step: ev.step }]; };
        if (ev.t === "step_start" && ev.step) { next.states = { ...cur.states, [ev.step]: "run" }; next.current = ev.step; }
        else if (ev.t === "step_end" && ev.step) {
          next.states = { ...cur.states, [ev.step]: ev.status === "ok" ? "ok" : ev.status === "retry" ? "retry" : "failed" };
          if (ev.status !== "ok") line(ev.status === "retry" ? "warn" : "error", ev.status === "retry" ? `${ev.error} Trying again.` : ev.error ?? "The step failed.");
        } else if (ev.t === "log") line(ev.level ?? "info", ev.message ?? "");
        else if (ev.t === "vars") next.vars = { ...cur.vars, ...ev.changed };
        else if (ev.t === "paused") line("warn", ev.reason === "challenge" ? `Paused for you: ${ev.message || "a bot check is showing"}` : ev.reason === "step" ? "Paused after this step." : `Paused${ev.message ? `: ${ev.message}` : "."}`);
        else if (ev.t === "done") { next.current = null; line(ev.status === "ok" ? "info" : "error", ev.status === "ok" ? "Finished." : ev.status === "stopped" ? "Stopped." : "Failed."); }
        return next;
      });
    };
    const un = [flowApi.onEvent(onEvent), flowApi.onRuns(() => loadRuns()), flowApi.onFlows(() => { loadFlows().catch(() => {}); }),
      flowApi.onRecorded(({ profile, event }) => {
        const rec = recRef.current;
        if (!rec || rec.profileId !== profile) return;
        if (event.op === "var" && event.var) {
          const v = event.var;
          edit((f) => ({ ...f, vars: f.vars.some((x) => x.name === v.name) ? f.vars.map((x) => (x.name === v.name ? { ...x, default: v.default } : x)) : [...f.vars, { name: v.name, type: "secret", default: v.default }] }), `rec.${v.name}`);
          return;
        }
        let at = rec.at;
        edit((f) => { const [steps, next] = T.applyRecorded(f.steps, event, rec.at); at = next; return { ...f, steps }; }, event.op === "update" ? `rec.${event.id}` : undefined);
        recRef.current = { ...rec, at };
        setRecording(recRef.current);
      })];
    return () => { un.forEach((u) => u.then((f) => f())); };
  }, [loadRuns, loadFlows, edit]);

  const activeRun = runs.find((r) => r.status === "running") ?? null;
  const shownRun = activeRun ?? (watching ? runs.find((r) => r.id === watching.run) ?? null : null);
  const watch = (run: string, profile: string) => {
    setWatching({ run, profile });
    setLive(NO_LIVE);
    flowApi.getRun(run).then((r) => {
      const item = r.items.find((i) => i.profile_id === profile);
      if (item) setLive((cur) => ({ ...cur, current: item.status === "running" || item.status === "paused" ? item.step : null,
        lines: cur.lines.length ? cur.lines : item.log.map((l) => ({ at: new Date(l.at).getTime(), level: l.level, message: l.message, step: l.step ?? undefined })) }));
    }).catch(() => {});
  };

  const select = (id: string) => { if (id !== selId) guard(() => { stopRecording(); setSelId(id); setTab("steps"); }); };
  const createFlow = () => guard(async () => {
    try {
      const made = await flowApi.save(T.emptyFlow(`Flow ${flows.length + 1}`));
      setFlows((fs) => [...fs, made]);
      setSelId(made.id);
      setTab("steps");
      requestAnimationFrame(() => (document.getElementById("flow-name") as HTMLInputElement | null)?.select());
    } catch (e) { notify(String(e), true); }
  });

  const openRun = async (from: string | null, step: boolean) => {
    if (!draft) return;
    try {
      const found = await flowApi.check(draft);
      setProblems(found);
      if (found.length) { setTab("steps"); notify(`Fix ${plural(found.length, "problem")} before running.`, true); return; }
    } catch (e) { notify(String(e), true); return; }
    setDialog({ kind: "run", from, step });
  };
  const startRun = async (ids: string[], concurrency: number, keepOpen: boolean) => {
    if (!draft || dialog?.kind !== "run") return;
    const run = await flowApi.run({ flow: draft, profile_ids: ids, concurrency, keep_open: keepOpen, from_step: dialog.from ?? undefined, mode: dialog.step ? "step" : undefined });
    setLive(NO_LIVE);
    setWatching({ run, profile: ids[0] });
    setShowLog(true);
    setTab("steps");
    loadRuns();
  };
  const startRecording = async (profileId: string) => {
    if (!draft) return;
    const last = selected[selected.length - 1], at = last ? T.locate(draft.steps, last) : null;
    const where = at ? { ...at, index: at.index + 1 } : { parent: null, branch: 0, index: draft.steps.length };
    setRecording({ profileId, at: where });
    recRef.current = { profileId, at: where };
    try { await flowApi.recordStart(profileId); notify("Recording. Do the task in the browser, then press Stop recording."); }
    catch (e) { setRecording(null); recRef.current = null; throw e; }
  };
  const stopRecording = () => {
    const rec = recRef.current;
    if (!rec) return;
    setRecording(null);
    recRef.current = null;
    flowApi.recordStop(rec.profileId).catch(() => {});
  };
  useEffect(() => () => { const rec = recRef.current; if (rec) flowApi.recordStop(rec.profileId).catch(() => {}); }, []);

  // ⌘Z and ⇧⌘Z, outside text fields (which have their own undo).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.key.toLowerCase() !== "z" || (e.target as HTMLElement).closest?.("input, textarea, select")) return;
      e.preventDefault();
      undo(e.shiftKey ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo]);

  const vars = useMemo(() => (draft ? [...new Set([...draft.vars.map((v) => v.name).filter(Boolean), ...T.writtenVars(draft.steps, varFields), ...BUILT_IN])] : []), [draft]);
  const pickers = useMemo(() => profiles.filter((p) => statuses[p.id]?.status === "running" && p.engine !== "aliasmode-firefox").map((p) => ({ id: p.id, name: p.name })), [profiles, statuses]);
  const step = draft && selected.length === 1 ? T.get(draft.steps, selected[0]) : null;
  const jump = (id: string) => {
    if (!draft || !T.get(draft.steps, id)) return;
    setTab("steps");
    setSelected([id]);
    const open = new Set(collapsed);
    for (let l = T.locate(draft.steps, id); l && l.parent; l = T.locate(draft.steps, l.parent)) open.delete(l.parent);
    setCollapsed(open);
  };
  const addStep = (s: T.Step) => {
    if (!draft) return;
    const last = selected[selected.length - 1], at = last ? T.locate(draft.steps, last) : null;
    const target = last ? T.get(draft.steps, last) : null;
    // After the selected step; into a selected block that is still empty.
    const into = target?.branches && !target.branches[0].steps.length ? { parent: target.id, branch: 0, index: 0 } : null;
    change(T.insert(draft.steps, into ?? (at ? { ...at, index: at.index + 1 } : { parent: null, branch: 0, index: draft.steps.length }), [s]));
    setSelected([s.id]);
    setTab("steps");
  };
  const h = history.current;

  return (
    <>
      {!libraryHidden && (
        <aside className="flex h-full w-[212px] shrink-0 flex-col border-r border-rule bg-slate" aria-label="Flows">
          <div data-tauri-drag-region className="h-[52px] shrink-0" />
          <ViewSwitch view="automations" setView={(v) => v !== "automations" && guard(() => { stopRecording(); setView(v); })} />
          <div className="mb-1 flex items-center justify-between pr-3 pl-5">
            <h2 className="text-sm font-semibold text-muted">Flows</h2>
            <button type="button" aria-label="New flow" title="New flow (⌘N)" onClick={createFlow} className="rounded-[5px] p-1 text-foil hover:bg-raised hover:text-foil-hi"><Plus size={14} /></button>
          </div>
          <nav className="flex-1 space-y-px overflow-y-auto px-2.5 pb-4">
            {flows.map((f) => {
              const on = f.id === selId;
              return (
                <button key={f.id} type="button" aria-current={on ? "true" : undefined} onClick={() => select(f.id)}
                  className={`flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-[6px] text-left text-md ${on ? "bg-raised-hi text-text" : "text-soft hover:bg-raised/70"}`}>
                  <Workflow size={14} className="shrink-0 text-muted" />
                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  <span className="text-sm text-muted">{T.count(f.steps)}</span>
                </button>
              );
            })}
            {loaded && flows.length === 0 && (
              <button type="button" onClick={createFlow} className="w-full rounded-[7px] px-2.5 py-2 text-left text-sm text-muted hover:bg-raised/70 hover:text-soft">A flow is a task Masq does in a browser for you, step by step.</button>
            )}
          </nav>
        </aside>
      )}

      {draft && tab === "steps" && <Palette flows={flows} currentId={draft.id} onAdd={addStep} onDrag={(s) => setDrag({ add: s })} />}

      <main className="flex min-w-0 flex-1 flex-col">
        <header data-tauri-drag-region className={`flex h-[52px] shrink-0 items-center gap-1.5 pr-3 ${libraryHidden && !(draft && tab === "steps") ? "pl-[84px]" : "pl-3"}`}>
          <IconButton label={libraryHidden ? "Show flows" : "Hide flows"} onClick={() => setLibraryHidden(!libraryHidden)}><PanelLeft size={15} /></IconButton>
          {draft ? (
            <>
              <input id="flow-name" aria-label="Flow name" value={draft.name} spellCheck={false} onChange={(e) => edit((f) => ({ ...f, name: e.target.value }), "name")}
                className="min-w-0 flex-1 rounded-[6px] border border-transparent bg-transparent px-2 py-1 text-lg font-semibold outline-none hover:border-rule focus:border-foil/70 focus:bg-ink/60" />
              <IconButton label="Undo (⌘Z)" disabled={!h.past.length} onClick={() => undo(-1)}><Undo2 size={15} /></IconButton>
              <IconButton label="Redo (⇧⌘Z)" disabled={!h.future.length} onClick={() => undo(1)}><Redo2 size={15} /></IconButton>
              {recording
                ? <Button size="sm" kind="danger" onClick={stopRecording}><Square size={11} /> Stop recording</Button>
                : <Button size="sm" onClick={() => setDialog({ kind: "record" })} disabled={!!activeRun}><Circle size={11} className="fill-stop text-stop" /> Record</Button>}
              <Button size="sm" onClick={() => openRun(null, true)} disabled={!!activeRun || !!recording} title="Run one step at a time"><StepForward size={13} /> Step</Button>
              <Button size="sm" kind={dirty ? "secondary" : "primary"} onClick={() => openRun(null, false)} disabled={!!activeRun || !!recording}><Play size={12} fill="currentColor" /> Run</Button>
              {dirty && <Button size="sm" kind="primary" onClick={save} disabled={saving}>{saving ? "Saving…" : "Save"} {!saving && <Kbd onFoil>⌘S</Kbd>}</Button>}
              {dirty && <Button size="sm" kind="ghost" onClick={discard} disabled={saving}>Discard</Button>}
              <IconButton label="Delete this flow" className="hover:text-stop" onClick={() => setDialog({ kind: "delete" })}><Trash2 size={15} /></IconButton>
            </>
          ) : <div data-tauri-drag-region className="flex-1" />}
          <IconButton label="Settings (⌘,)" onClick={onOpenSettings}><Gear size={16} /></IconButton>
        </header>

        {draft && shownRun && <RunStrip run={shownRun} watching={watching?.run === shownRun.id ? watching.profile : null} onWatch={(p) => { watch(shownRun.id, p); setShowLog(true); }} onHide={() => { setWatching(null); setLive(NO_LIVE); setShowLog(false); }} notify={notify} />}

        {draft ? (
          <>
            <div className="shrink-0 px-4"><Tabs<Tab> value={tab} onChange={setTab} marks={{ steps: !same(draft.steps, ds!.base.steps), variables: !same([draft.vars, draft.settings, draft.inputs, draft.outputs], [ds!.base.vars, ds!.base.settings, ds!.base.inputs, ds!.base.outputs]) }}
              tabs={[{ id: "steps", label: `Steps (${T.count(draft.steps)})` }, { id: "variables", label: "Variables" }, { id: "data", label: "Data" }, { id: "schedule", label: "Schedule" }, { id: "runs", label: `Runs${runs.length ? ` (${runs.length})` : ""}` }]} /></div>
            {saveError && <div className="px-4 pt-3"><Notice tone="error">Couldn't save: {saveError}</Notice></div>}
            {tab === "steps" && (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex min-h-0 flex-1">
                  <div className="min-w-0 flex-1 overflow-y-auto" onClick={(e) => e.target === e.currentTarget && setSelected([])}>
                    {problems.length > 0 && (
                      <div className="space-y-1.5 px-4 pt-3">
                        {problems.slice(0, 6).map((p, i) => (
                          <Notice key={i} tone="caution" action={p.step ? <Button size="sm" onClick={() => jump(p.step!)}>Show step</Button> : undefined}>{p.message}</Notice>
                        ))}
                        {problems.length > 6 && <p className="px-1 text-sm text-muted">And {problems.length - 6} more.</p>}
                      </div>
                    )}
                    <StepList flow={draft} flows={flows} selected={selected} setSelected={setSelected} collapsed={collapsed} setCollapsed={setCollapsed} change={change}
                      states={live.states} current={live.current} drag={drag} setDrag={setDrag} recording={!!recording} onRunFrom={(id) => openRun(id, false)} />
                  </div>
                  {step && <Inspector key={step.id} step={step} flow={draft} flows={flows} vars={vars} change={change} pickers={pickers} notify={notify} onClose={() => setSelected([])} onRunFrom={(id) => openRun(id, false)} />}
                </div>
                {selected.length > 1 && <WrapBar count={selected.length} onDelete={() => { change(T.remove(draft.steps, selected)); setSelected([]); }}
                  onWrap={(type) => { const block = newStep(type); const out = T.wrap(draft.steps, selected, block); if (out === draft.steps) notify("Select steps that sit next to each other to put them in one block.", true); else { change(out); setSelected([block.id]); } }} />}
                {showLog && watching && <Console lines={live.lines} vars={live.vars} onClose={() => setShowLog(false)} onJump={jump} />}
              </div>
            )}
            <div className={`min-h-0 flex-1 overflow-y-auto ${tab === "steps" ? "hidden" : ""}`}>
              {tab === "variables" && <VariablesTab flow={draft} edit={edit} notify={notify} />}
              {tab === "data" && <DataTab flow={draft} profiles={profiles} notify={notify} />}
              {tab === "schedule" && <ScheduleTab flow={draft} profiles={profiles} statuses={statuses} notify={notify} />}
              {tab === "runs" && <RunsTab runs={runs} onJump={jump} />}
            </div>
          </>
        ) : loaded ? (
          <div className="flex flex-1 items-center justify-center px-8 pb-16">
            <div className="max-w-[440px] text-center">
              <Workflow size={40} className="mx-auto mb-5 text-foil" strokeWidth={1.5} />
              <h1 className="text-2xl font-semibold tracking-[-0.01em]">Automate a task</h1>
              <p className="mx-auto mt-2 max-w-[46ch] text-md text-soft">Record what you do in a browser once, or build it from actions: clicks, typing, loops, conditions. Masq then does it for you in any profile, moving and typing the way a person does.</p>
              <div className="mt-6 flex justify-center"><Button kind="primary" size="lg" onClick={createFlow}>New flow</Button></div>
            </div>
          </div>
        ) : null}
      </main>

      {dialog?.kind === "run" && draft && <RunDialog flow={draft} profiles={profiles} statuses={statuses} fromStep={dialog.from} stepMode={dialog.step} onClose={() => setDialog(null)} onStart={startRun} />}
      {dialog?.kind === "record" && <RecordDialog profiles={profiles} statuses={statuses} onClose={() => setDialog(null)} onStart={startRecording} />}
      {dialog?.kind === "delete" && draft && (
        <ConfirmDialog title={`Delete “${draft.name}”?`} confirm="Delete flow" onClose={() => setDialog(null)}
          message="Its schedules and each profile's data for it are deleted too. Past runs stay in the history."
          onConfirm={async () => { try { await flowApi.remove(draft.id); setDs(null); await loadFlows(); notify("Flow deleted"); } catch (e) { notify(String(e), true); } }} />
      )}
    </>
  );
}
