import { useEffect, useMemo, useState } from "react";
import { CircleCheck, CircleX, CirclePause, Clock, LoaderCircle, Pause, Play, Plus, Square, StepForward, Trash2, X } from "lucide-react";
import { api, ENGINES, flowApi, ItemStatus, Profile, ProfileFlowData, Rule, Run, RunSummary, Schedule, Settings, StatusInfo } from "../api";
import { plural, timeAgo } from "../format";
import * as T from "../flow/tree";
import { Seal } from "./Seal";
import { Button, Group as Block, IconButton, inputCls, Modal, monoCls, Notice, Row, Switch, SwitchRow } from "./ui";

const smallInput = inputCls.replace("py-[7px]", "py-[5px]");
/** The same field without its full width, for one that sets its own. */
const narrow = smallInput.replace("w-full ", "");
const CHROMIUM = (p: Profile) => p.engine !== "aliasmode-firefox";
const short = (p: Profile) => ENGINES.find((e) => e.id === p.engine)?.short ?? p.engine;
export const ITEM_LABEL: Record<ItemStatus, string> = { queued: "Waiting", starting: "Opening", running: "Running", paused: "Paused", ok: "Done", failed: "Failed", stopped: "Stopped" };
const ITEM_TONE: Record<ItemStatus, string> = { queued: "text-muted", starting: "text-caution", running: "text-foil", paused: "text-caution", ok: "text-go", failed: "text-stop", stopped: "text-muted" };

function ItemIcon({ status }: { status: ItemStatus }) {
  if (status === "ok") return <CircleCheck size={13} className="text-go" />;
  if (status === "failed") return <CircleX size={13} className="text-stop" />;
  if (status === "paused") return <CirclePause size={13} className="text-caution" />;
  if (status === "running" || status === "starting") return <LoaderCircle size={13} className="animate-spin text-foil" />;
  if (status === "queued") return <Clock size={13} className="text-muted" />;
  return <Square size={11} className="text-muted" />;
}

/** A checklist of profiles. `only` limits which can be ticked and says why not. */
function ProfilePicker({ profiles, statuses, value, onChange, single, only }: {
  profiles: Profile[]; statuses: Record<string, StatusInfo>; value: string[]; onChange: (ids: string[]) => void; single?: boolean;
  only?: (p: Profile) => string | null;
}) {
  const [q, setQ] = useState("");
  const shown = profiles.filter((p) => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase()) || p.tags.some((t) => t.tag.toLowerCase().includes(q.trim().toLowerCase())));
  const usable = shown.filter((p) => !only?.(p));
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-2">
        {profiles.length > 6 && <input type="search" aria-label="Search profiles" className={smallInput} placeholder="Name or tag" value={q} onChange={(e) => setQ(e.target.value)} />}
        {!single && usable.length > 1 && (
          <button type="button" className="shrink-0 text-sm text-muted hover:text-text" onClick={() => onChange(usable.every((p) => value.includes(p.id)) ? [] : usable.map((p) => p.id))}>
            {usable.every((p) => value.includes(p.id)) ? "Deselect all" : "Select all"}</button>
        )}
      </div>
      <div className="max-h-[240px] divide-y divide-rule/60 overflow-y-auto rounded-[8px] border border-rule">
        {shown.map((p) => {
          const why = only?.(p) ?? null, on = value.includes(p.id), open = statuses[p.id]?.status === "running";
          return (
            <label key={p.id} className={`flex items-center gap-2.5 px-3 py-2 ${why ? "opacity-50" : "hover:bg-raised/50"}`} title={why ?? undefined}>
              <input type={single ? "radio" : "checkbox"} name="flow-profile" className={single ? "" : "check"} disabled={!!why} checked={on}
                onChange={() => onChange(single ? [p.id] : on ? value.filter((x) => x !== p.id) : [...value, p.id])} />
              <Seal seed={p.fingerprint_seed} size={22} detail="mini" className="shrink-0 rounded-full" />
              <span className="min-w-0 flex-1 truncate text-md">{p.name}</span>
              <span className="shrink-0 text-sm text-muted">{why ?? (open ? "Open: runs in a new tab" : short(p))}</span>
            </label>
          );
        })}
        {!shown.length && <p className="px-3 py-3 text-base text-muted">No profiles match.</p>}
      </div>
    </div>
  );
}

export function RunDialog({ flow, profiles, statuses, fromStep, stepMode, onClose, onStart }: {
  flow: T.Flow; profiles: Profile[]; statuses: Record<string, StatusInfo>; fromStep: string | null; stepMode: boolean; onClose: () => void;
  onStart: (ids: string[], concurrency: number, keepOpen: boolean) => Promise<void>;
}) {
  const key = `masq.flow.profiles.${flow.id || "draft"}`;
  const [ids, setIds] = useState<string[]>(() => { try { return (JSON.parse(localStorage.getItem(key) ?? "[]") as string[]).filter((id) => profiles.some((p) => p.id === id)); } catch { return []; } });
  const [limit, setLimit] = useState(3);
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const one = ids.length <= 1;
  const start = async () => {
    setBusy(true);
    setError(null);
    try { localStorage.setItem(key, JSON.stringify(ids)); await onStart(ids, limit, one ? keep : false); onClose(); }
    catch (e) { setError(String(e)); setBusy(false); }
  };
  return (
    <Modal title={stepMode ? `Step through “${flow.name}”` : fromStep ? `Run “${flow.name}” from the chosen step` : `Run “${flow.name}”`} width={520} onClose={onClose}
      description={stepMode ? "Runs one step, then waits for you. Use it to see where a flow goes wrong." : "Each profile runs it in its own browser, with its own row from the Data tab."}
      footer={<><Button kind="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button kind="primary" disabled={busy || !ids.length} onClick={start}>{busy ? "Starting…" : ids.length > 1 ? `Run in ${ids.length} profiles` : "Run"}</Button></>}>
      <ProfilePicker profiles={profiles} statuses={statuses} value={ids} onChange={setIds} single={stepMode} />
      {!one && (
        <Row label="At the same time" hint="The rest wait their turn. Fewer at once is gentler on this Mac and looks less alike.">
          <input type="number" min={1} max={20} className={`${narrow} w-[80px]`} value={limit} onChange={(e) => setLimit(Math.max(1, Math.min(20, +e.target.value || 1)))} />
        </Row>
      )}
      {one && <SwitchRow label="Leave the browser open afterwards" hint="So you can look at where it ended up. A browser that was already open always stays open." checked={keep} onChange={setKeep} />}
      {error && <Notice tone="error">{error}</Notice>}
    </Modal>
  );
}

export function RecordDialog({ profiles, statuses, onClose, onStart }: {
  profiles: Profile[]; statuses: Record<string, StatusInfo>; onClose: () => void; onStart: (id: string) => Promise<void>;
}) {
  const open = profiles.filter((p) => statuses[p.id]?.status === "running" && CHROMIUM(p));
  const [ids, setIds] = useState<string[]>(open.length ? [open[0].id] : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal title="Record in a browser" width={520} onClose={onClose} description="Do the task once. Each thing you do becomes a step, added after the selected step."
      footer={<><Button kind="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button kind="primary" disabled={busy || !ids.length} onClick={async () => { setBusy(true); setError(null); try { await onStart(ids[0]); onClose(); } catch (e) { setError(String(e)); setBusy(false); } }}>
          {busy ? "Opening…" : "Start recording"}</Button></>}>
      <ProfilePicker profiles={profiles} statuses={statuses} value={ids} onChange={setIds} single only={(p) => (CHROMIUM(p) ? null : "Firefox can't record")} />
      <p className="text-sm text-muted">Passwords you type are kept as secret variables, never shown in the steps. Scrolling isn't recorded: when the flow runs it scrolls to each element by itself.
        Hovering to open a menu isn't recorded either; add a Hover step where a menu needs one.</p>
      {error && <Notice tone="error">{error}</Notice>}
    </Modal>
  );
}

/** The strip under the header while this flow runs: one chip per profile, and the controls. */
export function RunStrip({ run, watching, onWatch, onHide, notify }: { run: RunSummary; watching: string | null; onWatch: (profileId: string) => void; onHide: () => void; notify: (m: string, e?: boolean) => void }) {
  const done = run.items.filter((i) => ["ok", "failed", "stopped"].includes(i.status)).length;
  const watched = run.items.find((i) => i.profile_id === watching) ?? run.items[0];
  const act = (fn: () => Promise<unknown>) => fn().catch((e) => notify(String(e), true));
  return (
    <div role="region" aria-label="Run in progress" className="rise flex shrink-0 items-center gap-2 border-y border-foil/25 bg-foil/[0.07] px-4 py-2 text-base">
      <span className="shrink-0 text-soft">{run.status === "running" ? `Running, ${done} of ${run.items.length} done` : run.status === "done" ? "Last run finished" : run.status === "stopped" ? "Last run was stopped" : "Last run was cut off"}</span>
      <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto">
        {run.items.map((i) => (
          <button key={i.profile_id} type="button" aria-pressed={watched?.profile_id === i.profile_id} onClick={() => onWatch(i.profile_id)} title={i.note ?? i.error ?? ITEM_LABEL[i.status]}
            className={`flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-sm ${watched?.profile_id === i.profile_id ? "border-foil/60 bg-foil/15 text-text" : "border-rule text-soft hover:text-text"}`}>
            <ItemIcon status={i.status} />{i.profile_name}
          </button>
        ))}
      </div>
      {watched && run.status === "running" && (
        <>
          {watched.status === "paused" ? (
            <>
              <span className="max-w-[260px] truncate text-sm text-caution">{watched.note}</span>
              <Button size="sm" kind="primary" onClick={() => act(() => flowApi.control(run.id, watched.profile_id, "resume"))}><Play size={12} /> Resume</Button>
              <Button size="sm" onClick={() => act(() => flowApi.control(run.id, watched.profile_id, "step"))} title="Run one step, then pause again"><StepForward size={12} /> Step</Button>
            </>
          ) : watched.status === "running" ? (
            <Button size="sm" onClick={() => act(() => flowApi.control(run.id, watched.profile_id, "pause"))}><Pause size={12} /> Pause</Button>
          ) : null}
          <Button size="sm" kind="danger" onClick={() => act(() => flowApi.stop(run.id))}><Square size={11} /> Stop</Button>
        </>
      )}
      {run.status !== "running" && <IconButton label="Hide this" className="size-6" onClick={onHide}><X size={13} /></IconButton>}
    </div>
  );
}

export interface LiveLine { at: number; level: string; message: string; step?: string }

/** What the watched profile's run is saying, and its variables right now. */
export function Console({ lines, vars, onClose, onJump }: { lines: LiveLine[]; vars: Record<string, string>; onClose: () => void; onJump: (step: string) => void }) {
  const names = Object.keys(vars);
  return (
    <div className="flex h-[176px] shrink-0 border-t border-rule bg-ink/50" aria-label="Run log">
      <div className="min-w-0 flex-1 overflow-y-auto px-4 py-2">
        {lines.length === 0 && <p className="text-base text-muted">The run's log appears here.</p>}
        {lines.map((l, i) => (
          <div key={i} className="flex gap-3 py-[2px] text-base">
            <span className="w-[62px] shrink-0 text-faint">{new Date(l.at).toLocaleTimeString([], { hour12: false })}</span>
            <span className={`selectable min-w-0 flex-1 ${l.level === "error" ? "text-[#f6b3b3]" : l.level === "warn" ? "text-[#f1cf94]" : "text-soft"}`}>{l.message}</span>
            {l.step && <button type="button" className="shrink-0 text-sm text-muted hover:text-text" onClick={() => onJump(l.step!)}>Show step</button>}
          </div>
        ))}
      </div>
      <div className="w-[260px] shrink-0 overflow-y-auto border-l border-rule px-3 py-2">
        <div className="mb-1 flex items-center justify-between text-sm font-semibold text-muted">Variables<IconButton label="Hide the log" className="size-6" onClick={onClose}><X size={12} /></IconButton></div>
        {names.length === 0 && <p className="text-sm text-faint">None set yet.</p>}
        {names.map((n) => <div key={n} className="flex gap-2 py-[1px] text-sm"><span className={`shrink-0 text-muted ${monoCls}`}>{n}</span><span className="selectable min-w-0 truncate text-soft" title={vars[n]}>{vars[n]}</span></div>)}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tabs: Variables, Data, Schedule, Runs
// ---------------------------------------------------------------------------

const VAR_TYPES: [T.FlowVar["type"], string][] = [["text", "Text"], ["number", "Number"], ["bool", "True or false"], ["list", "List"], ["object", "Object"], ["secret", "Secret"]];

export function VariablesTab({ flow, edit, notify }: { flow: T.Flow; edit: (f: (flow: T.Flow) => T.Flow, merge?: string) => void; notify: (m: string, e?: boolean) => void }) {
  const setVar = (i: number, patch: Partial<T.FlowVar>, merge?: string) => edit((f) => ({ ...f, vars: f.vars.map((v, k) => (k === i ? { ...v, ...patch } : v)) }), merge);
  const rename = (i: number, name: string) => edit((f) => {
    const old = f.vars[i].name, clean = name.replace(/[^A-Za-z0-9_]/g, "_");
    return { ...f, vars: f.vars.map((v, k) => (k === i ? { ...v, name: clean } : v)), inputs: f.inputs.map((x) => (x === old ? clean : x)), outputs: f.outputs.map((x) => (x === old ? clean : x)) };
  }, `var${i}.name`);
  const flag = (list: "inputs" | "outputs", name: string, on: boolean) => edit((f) => ({ ...f, [list]: on ? [...f[list].filter((x) => x !== name), name] : f[list].filter((x) => x !== name) }));
  const [settings, setSettings] = useState<Settings | null>(null);
  const [globals, setGlobals] = useState<[string, string][]>([]);
  useEffect(() => { api.getSettings().then((s) => { setSettings(s); setGlobals(Object.entries(s.global_vars ?? {})); }).catch(() => {}); }, []);
  const globalsDirty = settings && JSON.stringify(Object.fromEntries(globals.filter(([k]) => k.trim()))) !== JSON.stringify(settings.global_vars ?? {});
  return (
    <div className="mx-auto max-w-[860px] px-6 py-5">
      <Block title="Variables" description="Values the steps read as {{ name }} and change as they go. A step can also make a variable just by saving into a new name."
        aside={<Button size="sm" onClick={() => edit((f) => ({ ...f, vars: [...f.vars, { name: `var${f.vars.length + 1}`, type: "text", default: "" }] }))}><Plus size={12} /> Add variable</Button>}>
        {flow.vars.length === 0 && <p className="px-4 py-4 text-base text-muted">No variables yet.</p>}
        {flow.vars.map((v, i) => (
          <div key={i} className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-4 py-2.5">
            <input aria-label="Name" className={`${narrow} w-[150px] ${monoCls}`} value={v.name} spellCheck={false} onChange={(e) => rename(i, e.target.value)} />
            <select aria-label="Kind" className={`${narrow} w-[128px] pr-6`} value={v.type} onChange={(e) => setVar(i, { type: e.target.value as T.FlowVar["type"] })}>
              {VAR_TYPES.map(([t, label]) => <option key={t} value={t}>{label}</option>)}</select>
            <input aria-label="Starting value" type={v.type === "secret" ? "password" : "text"} className={`${narrow} min-w-[140px] flex-1`} placeholder={v.type === "list" ? '["a", "b"] or {{ expression }}' : "Starting value"}
              value={v.default === undefined || v.default === null ? "" : typeof v.default === "object" ? JSON.stringify(v.default) : String(v.default)} onChange={(e) => setVar(i, { default: e.target.value }, `var${i}.default`)} />
            <label className="flex items-center gap-1.5 text-sm text-soft" title="Each profile can have its own value, on the Data tab."><input type="checkbox" className="check" checked={!!v.per_profile} onChange={(e) => setVar(i, { per_profile: e.target.checked })} />Per profile</label>
            <label className="flex items-center gap-1.5 text-sm text-soft" title="Another flow that runs this one must give it a value."><input type="checkbox" className="check" checked={flow.inputs.includes(v.name)} onChange={(e) => flag("inputs", v.name, e.target.checked)} />Input</label>
            <label className="flex items-center gap-1.5 text-sm text-soft" title="Handed back when the flow ends, to a flow that ran it and to the API."><input type="checkbox" className="check" checked={flow.outputs.includes(v.name)} onChange={(e) => flag("outputs", v.name, e.target.checked)} />Output</label>
            <IconButton label={`Remove ${v.name}`} className="size-6" onClick={() => edit((f) => ({ ...f, vars: f.vars.filter((_, k) => k !== i), inputs: f.inputs.filter((x) => x !== v.name), outputs: f.outputs.filter((x) => x !== v.name) }))}><Trash2 size={12} /></IconButton>
          </div>
        ))}
      </Block>
      <Block title="How it runs">
        <Row label="Pace" hint="How long it pauses between steps, as a person does. Mouse, typing and scrolling stay human-like at every pace.">
          <select className={`${narrow} w-[200px] pr-6`} value={flow.settings.pace ?? "normal"} onChange={(e) => edit((f) => ({ ...f, settings: { ...f.settings, pace: e.target.value as T.FlowSettings["pace"] } }))}>
            <option value="careful">Careful (slower)</option><option value="normal">Normal</option><option value="quick">Quick</option></select>
        </Row>
        <Row label="Wait for the page up to" hint="Seconds a step waits for its element before it fails. A step can set its own.">
          <input type="number" min={1} max={600} className={`${narrow} w-[100px]`} value={flow.settings.step_timeout ?? 30} onChange={(e) => edit((f) => ({ ...f, settings: { ...f.settings, step_timeout: +e.target.value || 30 } }), "timeout")} />
        </Row>
        <Row label="When a step fails" hint="A step can set its own, and Try and Retry blocks handle failures inside them.">
          <select className={`${narrow} w-[200px] pr-6`} value={flow.settings.on_error ?? "stop"} onChange={(e) => edit((f) => ({ ...f, settings: { ...f.settings, on_error: e.target.value as "stop" | "continue" } }))}>
            <option value="stop">Stop the flow</option><option value="continue">Carry on</option></select>
        </Row>
        <SwitchRow label="Leave browsers open when it ends" hint="Only browsers the run opened itself are ever closed." checked={!!flow.settings.keep_open} onChange={(v) => edit((f) => ({ ...f, settings: { ...f.settings, keep_open: v } }))} />
      </Block>
      <Block title="Shared with every flow" description="Read as {{ globals.name }} in any flow. Saved separately from this flow."
        aside={<Button size="sm" kind={globalsDirty ? "primary" : "secondary"} disabled={!globalsDirty} onClick={async () => {
          if (!settings) return;
          try { const next = { ...settings, global_vars: Object.fromEntries(globals.filter(([k]) => k.trim())) }; await api.saveSettings(next); setSettings(next); notify("Shared values saved"); } catch (e) { notify(String(e), true); }
        }}>Save shared values</Button>}>
        {globals.map(([k, v], i) => (
          <div key={i} className="flex items-center gap-2 px-4 py-2">
            <input aria-label="Name" className={`${narrow} w-[180px] ${monoCls}`} placeholder="name" value={k} spellCheck={false} onChange={(e) => setGlobals(globals.map((g, n) => (n === i ? [e.target.value.replace(/[^A-Za-z0-9_]/g, "_"), v] : g)))} />
            <input aria-label="Value" className={smallInput} placeholder="Value" value={v} onChange={(e) => setGlobals(globals.map((g, n) => (n === i ? [k, e.target.value] : g)))} />
            <IconButton label="Remove" className="size-6" onClick={() => setGlobals(globals.filter((_, n) => n !== i))}><Trash2 size={12} /></IconButton>
          </div>
        ))}
        <div className="px-4 py-2.5"><button type="button" className="flex items-center gap-1 text-sm text-muted hover:text-text" onClick={() => setGlobals([...globals, ["", ""]])}><Plus size={12} />Add a shared value</button></div>
      </Block>
    </div>
  );
}

/** Splits pasted spreadsheet or CSV text into rows of cells. */
export function parseTable(text: string): string[][] {
  const sep = text.includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
    else if (c === '"' && cell === "") quoted = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); cell = ""; if (row.some((x) => x.trim())) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

export function DataTab({ flow, profiles, notify }: { flow: T.Flow; profiles: Profile[]; notify: (m: string, e?: boolean) => void }) {
  const cols = flow.vars.filter((v) => v.per_profile);
  const [saved, setSaved] = useState<Record<string, ProfileFlowData>>({});
  const [rows, setRows] = useState<Record<string, Record<string, string>>>({});
  const [paste, setPaste] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const asRows = (d: Record<string, ProfileFlowData>) => Object.fromEntries(Object.entries(d).filter(([, v]) => Object.keys(v.vars).length).map(([id, v]) => [id, Object.fromEntries(Object.entries(v.vars).map(([k, x]) => [k, typeof x === "string" ? x : JSON.stringify(x)]))]));
  useEffect(() => { if (flow.id) flowApi.inputs(flow.id).then((d) => { setSaved(d); setRows(asRows(d)); }).catch((e) => notify(String(e), true)); }, [flow.id, notify]);
  const ids = Object.keys(rows).filter((id) => profiles.some((p) => p.id === id));
  const dirty = JSON.stringify(rows) !== JSON.stringify(asRows(saved));
  const rest = profiles.filter((p) => !ids.includes(p.id));
  const save = async () => {
    setBusy(true);
    try { await flowApi.saveInputs(flow.id, rows); const d = await flowApi.inputs(flow.id); setSaved(d); setRows(asRows(d)); notify("Data saved"); } catch (e) { notify(String(e), true); } finally { setBusy(false); }
  };
  const importRows = () => {
    const table = parseTable(paste ?? ""), next = { ...rows };
    let matched = 0;
    const header = table[0]?.map((h) => h.trim().toLowerCase()) ?? [];
    const hasHeader = cols.some((c) => header.includes(c.name.toLowerCase()));
    for (const r of hasHeader ? table.slice(1) : table) {
      const p = profiles.find((x) => x.name.trim().toLowerCase() === r[0]?.trim().toLowerCase());
      if (!p) continue;
      matched++;
      next[p.id] = { ...next[p.id] };
      cols.forEach((c, i) => { const at = hasHeader ? header.indexOf(c.name.toLowerCase()) : i + 1; if (at > 0 && r[at] !== undefined) next[p.id][c.name] = r[at].trim(); });
    }
    setRows(next);
    setPaste(null);
    notify(matched ? `Filled ${plural(matched, "profile")}. Save to keep it.` : "No row's first column matched a profile's name.", !matched);
  };
  if (!flow.id) return <div className="px-6 py-8 text-md text-muted">Save the flow first. Then each profile can have its own values here.</div>;
  if (!cols.length) return <div className="max-w-[60ch] px-6 py-8 text-md text-soft">No variable is marked “Per profile” yet. On the Variables tab, tick it for the values that differ between profiles (a search term, a message, an account name), and fill them in here.</div>;
  return (
    <div className="px-6 py-5">
      <div className="mb-3 flex items-center gap-2">
        <p className="mr-auto max-w-[70ch] text-base text-muted">One row per profile. When the flow runs in a profile, these values replace the variables' starting values.</p>
        <Button size="sm" onClick={() => setPaste("")}>Paste from a spreadsheet</Button>
        <Button size="sm" kind={dirty ? "primary" : "secondary"} disabled={!dirty || busy} onClick={save}>{busy ? "Saving…" : "Save data"}</Button>
      </div>
      <div className="overflow-x-auto rounded-[10px] border border-rule bg-slate">
        <table className="w-full border-collapse text-base">
          <thead><tr className="border-b border-rule text-left text-sm text-muted"><th className="px-3 py-2 font-semibold">Profile</th>
            {cols.map((c) => <th key={c.name} className={`px-2 py-2 font-semibold ${monoCls}`}>{c.name}</th>)}<th className="w-8" /></tr></thead>
          <tbody>
            {ids.map((id) => {
              const p = profiles.find((x) => x.id === id)!, stored = Object.keys(saved[id]?.store ?? {}).length;
              return (
                <tr key={id} className="border-b border-rule/60 last:border-0">
                  <td className="px-3 py-1.5 whitespace-nowrap"><span className="flex items-center gap-2"><Seal seed={p.fingerprint_seed} size={20} detail="mini" className="rounded-full" />{p.name}
                    {stored > 0 && <span className="text-sm text-faint" title="Values the flow stored in this profile on earlier runs">{plural(stored, "stored value")}</span>}</span></td>
                  {cols.map((c) => <td key={c.name} className="px-1.5 py-1"><input aria-label={`${c.name} for ${p.name}`} type={c.type === "secret" ? "password" : "text"} className={smallInput}
                    placeholder={c.default ? String(c.default) : ""} value={rows[id]?.[c.name] ?? ""} onChange={(e) => setRows({ ...rows, [id]: { ...rows[id], [c.name]: e.target.value } })} /></td>)}
                  <td><IconButton label={`Remove ${p.name}'s row`} className="size-6" onClick={() => { const n = { ...rows }; delete n[id]; setRows(n); }}><X size={12} /></IconButton></td>
                </tr>
              );
            })}
            {!ids.length && <tr><td colSpan={cols.length + 2} className="px-3 py-4 text-muted">No rows yet. Add the profiles this flow runs in.</td></tr>}
          </tbody>
        </table>
      </div>
      {rest.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 text-sm"><span className="text-muted">Add a row for</span>
          {rest.slice(0, 12).map((p) => <button key={p.id} type="button" onClick={() => setRows({ ...rows, [p.id]: {} })} className="rounded-full border border-rule px-2 py-0.5 text-soft hover:text-text">{p.name}</button>)}
          {rest.length > 1 && <button type="button" onClick={() => setRows({ ...Object.fromEntries(rest.map((p) => [p.id, {}])), ...rows })} className="text-muted hover:text-text">all {rest.length}</button>}
        </div>
      )}
      {paste !== null && (
        <Modal title="Paste from a spreadsheet" width={560} onClose={() => setPaste(null)} description={`First column: the profile's name. Then ${cols.map((c) => c.name).join(", ")}. A header row with those names is fine.`}
          footer={<><Button kind="ghost" onClick={() => setPaste(null)}>Cancel</Button><Button kind="primary" disabled={!paste.trim()} onClick={importRows}>Fill in</Button></>}>
          <textarea autoFocus rows={9} className={`${inputCls} ${monoCls} resize-y`} placeholder={`Profile 1\tshoes\nProfile 2\thats`} value={paste} spellCheck={false} onChange={(e) => setPaste(e.target.value)} />
        </Modal>
      )}
    </div>
  );
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const localInput = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : null);
export const ruleText = (r: Rule) => r.kind === "once" ? `Once, ${when(r.at)}` : r.kind === "every" ? `Every ${r.minutes >= 120 && r.minutes % 60 === 0 ? `${r.minutes / 60} hours` : plural(r.minutes, "minute")}`
  : `${r.days.length === 0 || r.days.length === 7 ? "Every day" : r.days.map((d) => DAYS[d]).join(", ")} at ${r.time}`;

export function ScheduleTab({ flow, profiles, statuses, notify }: { flow: T.Flow; profiles: Profile[]; statuses: Record<string, StatusInfo>; notify: (m: string, e?: boolean) => void }) {
  const [all, setAll] = useState<Schedule[]>([]);
  const [edit, setEdit] = useState<Schedule | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => flowApi.schedules().then(setAll).catch(() => {});
  useEffect(() => { load(); const un = flowApi.onSchedules(load); return () => { un.then((f) => f()); }; }, []);
  const mine = all.filter((s) => s.flow_id === flow.id);
  const fresh = (): Schedule => ({ id: "", flow_id: flow.id, profile_ids: [], rule: { kind: "daily", time: "09:00", days: [] }, enabled: true, concurrency: 3, last_run: null, next: null, note: null });
  const save = async () => { if (!edit) return; setBusy(true); try { await flowApi.saveSchedule(edit); setEdit(null); notify("Schedule saved"); load(); } catch (e) { notify(String(e), true); } finally { setBusy(false); } };
  if (!flow.id) return <div className="px-6 py-8 text-md text-muted">Save the flow first. Then it can run on a schedule.</div>;
  const rule = edit?.rule;
  return (
    <div className="mx-auto max-w-[760px] px-6 py-5">
      <Block title="Schedules" description="Masq starts the flow at these times while it is open. A run is skipped if the one before it is still going."
        aside={<Button size="sm" onClick={() => setEdit(fresh())}><Plus size={12} /> Add schedule</Button>}>
        {!mine.length && <p className="px-4 py-4 text-base text-muted">This flow has no schedule.</p>}
        {mine.map((s) => (
          <div key={s.id} className="flex items-center gap-3 px-4 py-2.5">
            <Switch checked={s.enabled} label={s.enabled ? "On" : "Off"} onChange={(v) => flowApi.saveSchedule({ ...s, enabled: v }).then(load).catch((e) => notify(String(e), true))} />
            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setEdit(s)}>
              <span className="block text-md text-text">{ruleText(s.rule)} <span className="text-muted">in {plural(s.profile_ids.length, "profile")}</span></span>
              <span className="block text-sm text-muted">{s.enabled && s.next ? `Next: ${when(s.next)}` : "Off"}{s.last_run ? `. Last ran ${timeAgo(s.last_run)}` : ""}{s.note ? `. ${s.note}` : ""}</span>
            </button>
            <IconButton label="Delete schedule" className="size-7 hover:text-stop" onClick={() => flowApi.removeSchedule(s.id).then(load).catch((e) => notify(String(e), true))}><Trash2 size={13} /></IconButton>
          </div>
        ))}
      </Block>
      {edit && rule && (
        <Modal title={edit.id ? "Edit schedule" : "New schedule"} width={540} onClose={() => setEdit(null)}
          footer={<><Button kind="ghost" onClick={() => setEdit(null)} disabled={busy}>Cancel</Button><Button kind="primary" disabled={busy || !edit.profile_ids.length} onClick={save}>{busy ? "Saving…" : "Save schedule"}</Button></>}>
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="How often" className={`${narrow} w-[150px] pr-6`} value={rule.kind}
              onChange={(e) => setEdit({ ...edit, rule: e.target.value === "once" ? { kind: "once", at: new Date(Date.now() + 3600e3).toISOString() } : e.target.value === "every" ? { kind: "every", minutes: 60 } : { kind: "daily", time: "09:00", days: [] } })}>
              <option value="daily">On days, at a time</option><option value="every">Again and again</option><option value="once">Once</option></select>
            {rule.kind === "daily" && <input aria-label="Time" type="time" className={`${narrow} w-[120px]`} value={rule.time} onChange={(e) => setEdit({ ...edit, rule: { ...rule, time: e.target.value } })} />}
            {rule.kind === "every" && <><span className="text-soft">every</span><input aria-label="Minutes" type="number" min={1} className={`${narrow} w-[90px]`} value={rule.minutes}
              onChange={(e) => setEdit({ ...edit, rule: { ...rule, minutes: Math.max(1, +e.target.value || 1) } })} /><span className="text-soft">minutes</span></>}
            {rule.kind === "once" && <input aria-label="When" type="datetime-local" className={`${narrow} w-[220px]`} value={localInput(rule.at)} onChange={(e) => e.target.value && setEdit({ ...edit, rule: { kind: "once", at: new Date(e.target.value).toISOString() } })} />}
          </div>
          {rule.kind === "daily" && (
            <div role="group" aria-label="Days" className="flex gap-1.5">
              {DAYS.map((d, i) => { const on = rule.days.length === 0 || rule.days.includes(i); return (
                <button key={d} type="button" aria-pressed={on} onClick={() => { const cur = rule.days.length ? rule.days : [0, 1, 2, 3, 4, 5, 6]; const next = cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i].sort(); setEdit({ ...edit, rule: { ...rule, days: next.length === 7 ? [] : next } }); }}
                  className={`rounded-[6px] border px-2.5 py-1 text-sm ${on ? "border-foil/60 bg-foil/15 text-text" : "border-rule text-muted"}`}>{d}</button>); })}
            </div>
          )}
          <ProfilePicker profiles={profiles} statuses={statuses} value={edit.profile_ids} onChange={(ids) => setEdit({ ...edit, profile_ids: ids })} />
          <Row label="At the same time"><input type="number" min={1} max={20} className={`${narrow} w-[80px]`} value={edit.concurrency} onChange={(e) => setEdit({ ...edit, concurrency: Math.max(1, Math.min(20, +e.target.value || 1)) })} /></Row>
        </Modal>
      )}
    </div>
  );
}

const RUN_TONE: Record<string, string> = { running: "text-foil", done: "text-go", stopped: "text-muted", interrupted: "text-caution" };

export function RunsTab({ runs, onJump }: { runs: RunSummary[]; onJump: (step: string) => void }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [who, setWho] = useState<string | null>(null);
  useEffect(() => { if (!openId && runs.length) setOpenId(runs[0].id); }, [runs, openId]);   // the newest run, until another is chosen
  const current = useMemo(() => runs.find((r) => r.id === openId) ?? null, [runs, openId]);
  useEffect(() => { if (!openId) { setRun(null); return; } flowApi.getRun(openId).then(setRun).catch(() => setRun(null)); }, [openId, current?.status, current?.items.map((i) => i.status).join()]);
  const item = run?.items.find((i) => i.profile_id === who) ?? run?.items[0];
  if (!runs.length) return <div className="px-6 py-8 text-md text-muted">This flow hasn't run yet.</div>;
  return (
    <div className="flex h-full min-h-0">
      <div className="w-[320px] shrink-0 overflow-y-auto border-r border-rule py-2">
        {runs.map((r) => {
          const bad = r.items.filter((i) => i.status === "failed").length, good = r.items.filter((i) => i.status === "ok").length;
          return (
            <button key={r.id} type="button" aria-current={openId === r.id ? "true" : undefined} onClick={() => { setOpenId(r.id); setWho(null); }}
              className={`block w-full px-4 py-2 text-left ${openId === r.id ? "bg-raised-hi" : "hover:bg-raised/60"}`}>
              <span className="flex items-center justify-between gap-2 text-md"><span className={RUN_TONE[r.status]}>{r.status === "done" ? (bad ? `${bad} failed` : "Finished") : r.status === "running" ? "Running" : r.status === "stopped" ? "Stopped" : "Cut off"}</span>
                <span className="text-sm text-muted">{timeAgo(r.started_at)}</span></span>
              <span className="block text-sm text-muted">{plural(r.items.length, "profile")}{good ? `, ${good} done` : ""} · {r.trigger === "schedule" ? "by schedule" : r.trigger === "api" ? "from the API" : "started by you"}</span>
            </button>
          );
        })}
      </div>
      <div className="min-w-0 flex-1 overflow-y-auto px-5 py-4">
        {!run || !item ? <p className="text-md text-muted">Choose a run to see what happened.</p> : (
          <>
            {run.items.length > 1 && (
              <div className="mb-3 flex flex-wrap gap-1.5">{run.items.map((i) => (
                <button key={i.profile_id} type="button" aria-pressed={item.profile_id === i.profile_id} onClick={() => setWho(i.profile_id)}
                  className={`flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-sm ${item.profile_id === i.profile_id ? "border-foil/60 bg-foil/15 text-text" : "border-rule text-soft"}`}><ItemIcon status={i.status} />{i.profile_name}</button>))}</div>
            )}
            <h3 className="text-lg font-semibold">{item.profile_name} <span className={`ml-1 text-md font-normal ${ITEM_TONE[item.status]}`}>{ITEM_LABEL[item.status]}</span></h3>
            <p className="text-sm text-muted">{plural(item.steps_run, "step")} run{item.started_at ? `, started ${new Date(item.started_at).toLocaleString()}` : ""}{item.note ? `. ${item.note}` : ""}</p>
            {item.error && (
              <div className="mt-3"><Notice tone="error" action={item.error.step ? <Button size="sm" onClick={() => onJump(item.error!.step!)}>Show step</Button> : undefined}>
                <span className="selectable">{item.error.message}</span>{item.screenshot && <span className={`selectable mt-1 block text-sm opacity-80 ${monoCls}`}>Picture of the page: {item.screenshot}</span>}</Notice></div>
            )}
            {item.outputs && Object.keys(item.outputs).length > 0 && (
              <div className="mt-4"><h4 className="mb-1 text-sm font-semibold text-muted">Outputs</h4>
                {Object.entries(item.outputs).map(([k, v]) => <div key={k} className="flex gap-3 py-[1px] text-base"><span className={`w-[140px] shrink-0 truncate text-muted ${monoCls}`}>{k}</span><span className="selectable min-w-0 break-words text-soft">{typeof v === "string" ? v : JSON.stringify(v)}</span></div>)}</div>
            )}
            <h4 className="mt-4 mb-1 text-sm font-semibold text-muted">Log</h4>
            {!item.log.length && <p className="text-base text-faint">Nothing was logged.</p>}
            {item.log.map((l, i) => (
              <div key={i} className="flex gap-3 py-[2px] text-base"><span className="w-[62px] shrink-0 text-faint">{new Date(l.at).toLocaleTimeString([], { hour12: false })}</span>
                <span className={`selectable min-w-0 flex-1 ${l.level === "error" ? "text-[#f6b3b3]" : l.level === "warn" ? "text-[#f1cf94]" : "text-soft"}`}>{l.message}</span></div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
