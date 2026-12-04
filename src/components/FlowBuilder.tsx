import { useEffect, useMemo, useRef, useState } from "react";
import {
  Braces, Bug, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleX, Clock, Code, Cookie, Copy, Crosshair, Database, Eye, EyeOff, FileText,
  GitBranch, Globe, GripVertical, Keyboard, LoaderCircle, MousePointerClick, Play, Plus, Repeat, ScanText, Search, Send, ShieldAlert, Trash2, Workflow, X,
} from "lucide-react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { ACTIONS, Action, condText, emptyCond, Field, GROUPS, missing, newBranch, newStep, OPERATORS, shows, specOf, summarize } from "../flow/catalog";
import * as T from "../flow/tree";
import { flowApi } from "../api";
import { Button, IconButton, inputCls, Menu, MenuItem, monoCls, Switch } from "./ui";

export type StepState = "run" | "ok" | "failed" | "retry";
/** What is being dragged: steps already in the flow, or a new one from the palette. */
export type Drag = { ids: string[]; add?: undefined } | { add: T.Step; ids?: undefined };

const GROUP_ICON: Record<string, typeof Globe> = {
  browser: Globe, mouse: MousePointerClick, keyboard: Keyboard, wait: Clock, read: ScanText, data: Braces, files: FileText, web: Send, site: Cookie,
  logic: GitBranch, errors: ShieldAlert, custom: Workflow,
};
const TYPE_ICON: Record<string, typeof Globe> = { loop: Repeat, js: Code, breakpoint: Bug, store: Database, recall: Database };
const iconOf = (type: string) => TYPE_ICON[type] ?? GROUP_ICON[specOf(type)?.group ?? ""] ?? Workflow;
const smallInput = inputCls.replace("py-[7px]", "py-[5px]");
/** The same field without its full width, for one that sets its own. */
const narrow = smallInput.replace("w-full ", "");

// ---------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------

export function Palette({ flows, currentId, onAdd, onDrag }: {
  flows: T.Flow[]; currentId: string; onAdd: (step: T.Step) => void; onDrag: (step: T.Step, e: React.PointerEvent) => void;
}) {
  const [q, setQ] = useState("");
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const needle = q.trim().toLowerCase();
  const hit = (a: Action) => !needle || a.label.toLowerCase().includes(needle) || (a.hint ?? "").toLowerCase().includes(needle);
  const mine = flows.filter((f) => f.id && f.id !== currentId && (!needle || f.name.toLowerCase().includes(needle)));
  const item = (key: string, label: string, title: string | undefined, make: () => T.Step, Icon: typeof Globe) => (
    <button key={key} type="button" title={title} onClick={() => onAdd(make())} onPointerDown={(e) => e.button === 0 && onDrag(make(), e)}
      className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-[5px] text-left text-base text-soft hover:bg-raised/70 hover:text-text">
      <Icon size={14} className="shrink-0 text-muted" /><span className="truncate">{label}</span>
    </button>
  );
  return (
    <section className="flex h-full w-[248px] shrink-0 flex-col border-r border-rule bg-[#172036]" aria-label="Actions">
      <header data-tauri-drag-region className="flex h-[52px] shrink-0 items-center px-4">
        <h2 data-tauri-drag-region className="text-lg font-semibold">Actions</h2>
      </header>
      <div className="px-3 pb-2">
        <div className="relative">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint" />
          <input type="search" aria-label="Search actions" placeholder="Find an action" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setQ("")}
            className="w-full rounded-[7px] border border-transparent bg-ink/60 py-[6px] pr-2 pl-8 text-base text-text outline-none placeholder:text-faint focus:border-foil/70" />
        </div>
      </div>
      <nav className="flex-1 overflow-y-auto px-2 pb-3">
        {GROUPS.map((g) => {
          const list = ACTIONS.filter((a) => a.group === g.id && hit(a));
          if (!list.length) return null;
          const shut = closed.has(g.id) && !needle;
          return (
            <div key={g.id} className="mb-1">
              <button type="button" aria-expanded={!shut} onClick={() => setClosed((c) => { const n = new Set(c); if (n.has(g.id)) n.delete(g.id); else n.add(g.id); return n; })}
                className="flex w-full items-center gap-1 px-1.5 py-1.5 text-sm font-semibold text-muted hover:text-soft">
                {shut ? <ChevronRight size={12} /> : <ChevronDown size={12} />}{g.label}
              </button>
              {!shut && list.map((a) => item(a.type, a.label, a.hint, () => newStep(a.type), iconOf(a.type)))}
            </div>
          );
        })}
        {mine.length > 0 && (
          <div className="mb-1">
            <div className="px-1.5 py-1.5 pl-[18px] text-sm font-semibold text-muted">My actions</div>
            {mine.map((f) => item(f.id, f.name, "Runs this flow as one step, with its inputs and outputs.", () => newStep("call", { flow: f.id }), Workflow))}
          </div>
        )}
        <p className="px-2.5 pt-3 text-sm text-faint">Click to add after the selected step, or drag into place.</p>
      </nav>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Step list
// ---------------------------------------------------------------------------

const BRANCH_LABEL: Record<string, string> = { then: "Then", elif: "Else if", else: "Else", case: "Case", default: "Otherwise", body: "Do", try: "Try", catch: "If it fails", finally: "Always, at the end" };

export function StepList({ flow, flows, selected, setSelected, collapsed, setCollapsed, change, states, current, drag, setDrag, recording, onRunFrom }: {
  flow: T.Flow; flows: T.Flow[]; selected: string[]; setSelected: (ids: string[]) => void;
  collapsed: Set<string>; setCollapsed: (c: Set<string>) => void; change: (steps: T.Step[], merge?: string) => void;
  states: Record<string, StepState>; current: string | null; drag: Drag | null; setDrag: (d: Drag | null) => void; recording: boolean; onRunFrom: (id: string) => void;
}) {
  const steps = flow.steps;
  const list = useMemo(() => T.rows(steps, collapsed), [steps, collapsed]);
  const rowEls = useRef<(HTMLDivElement | null)[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const [line, setLine] = useState<number | null>(null);
  const [clip, setClip] = useState<T.Step[]>([]);
  const flowName = (id: string) => flows.find((f) => f.id === id)?.name ?? "a flow that no longer exists";
  const stepRows = list.filter((r): r is Extract<T.Row, { kind: "step" }> => r.kind === "step");
  const primary = selected[selected.length - 1];

  // Dragging: follow the pointer, show where the steps would land, drop on release.
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const lineRef = useRef<number | null>(null);
  useEffect(() => {
    if (!drag) return;
    const at = (y: number, x: number): number | null => {
      const b = box.current?.getBoundingClientRect();
      if (!b || x < b.left - 40 || x > b.right + 40 || y < b.top - 30 || y > b.bottom + 30) return null;
      for (let i = 0; i < list.length; i++) {
        const r = rowEls.current[i]?.getBoundingClientRect();
        if (r && y < r.top + r.height / 2) return i;
      }
      return list.length;
    };
    const move = (e: PointerEvent) => {
      lineRef.current = at(e.clientY, e.clientX);
      setLine(lineRef.current);
      const b = box.current?.parentElement;            // scroll the list when the pointer nears its edges
      if (b) { const r = b.getBoundingClientRect(); if (e.clientY < r.top + 36) b.scrollTop -= 14; else if (e.clientY > r.bottom - 36) b.scrollTop += 14; }
    };
    const up = () => {
      const i = lineRef.current, d = dragRef.current;
      if (i !== null && d) {
        const to = T.dropLoc(list, i, steps);
        if (d.add) { change(T.insert(steps, to, [d.add])); setSelected([d.add.id]); }
        else change(T.move(steps, d.ids, to));
      }
      lineRef.current = null;
      setLine(null);
      setDrag(null);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { lineRef.current = null; setLine(null); setDrag(null); } };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("keydown", esc); };
  }, [drag, list, steps, change, setDrag, setSelected]);

  /** A press on a row's grip becomes a drag once the pointer has moved a little. */
  const grip = (id: string, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const [x, y] = [e.clientX, e.clientY];
    const ids = selected.includes(id) ? selected : [id];
    const move = (m: PointerEvent) => {
      if (Math.hypot(m.clientX - x, m.clientY - y) > 5) { stop(); if (!selected.includes(id)) setSelected([id]); setDrag({ ids }); }
    };
    const stop = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", stop); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  };

  const pick = (id: string, e: React.MouseEvent) => {
    if (e.metaKey) setSelected(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
    else if (e.shiftKey && primary) {
      const ids = stepRows.map((r) => r.step.id), [a, b] = [ids.indexOf(primary), ids.indexOf(id)].sort((m, n) => m - n);
      setSelected([...ids.slice(a, b + 1).filter((x) => x !== id), id]);
    } else setSelected([id]);
  };

  const del = () => { if (!selected.length) return; change(T.remove(steps, selected)); setSelected([]); };
  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input, textarea, select")) return;
    const i = stepRows.findIndex((r) => r.step.id === primary);
    const k = e.key;
    if (k === "ArrowDown" || k === "ArrowUp") {
      e.preventDefault();
      if (e.altKey && primary) { change(T.nudge(steps, primary, k === "ArrowDown" ? 1 : -1), "nudge"); return; }
      const next = stepRows[Math.max(0, Math.min(stepRows.length - 1, i + (k === "ArrowDown" ? 1 : -1)))];
      if (next) { setSelected([next.step.id]); rowEls.current[list.indexOf(next)]?.scrollIntoView({ block: "nearest" }); }
    } else if ((k === "Backspace" || k === "Delete") && selected.length) { e.preventDefault(); del(); }
    else if (e.metaKey && k.toLowerCase() === "d" && selected.length) { e.preventDefault(); const [out, ids] = T.duplicate(steps, selected); change(out); setSelected(ids); }
    else if (e.metaKey && k.toLowerCase() === "c" && selected.length) { setClip(T.roots(steps, selected).map(T.clone)); }
    else if (e.metaKey && k.toLowerCase() === "v" && clip.length) {
      e.preventDefault();
      const copies = clip.map(T.clone), at = primary ? T.locate(steps, primary) : null;
      change(T.insert(steps, at ? { ...at, index: at.index + 1 } : { parent: null, branch: 0, index: steps.length }, copies));
      setSelected(copies.map((c) => c.id));
    } else if (e.metaKey && k.toLowerCase() === "a") { e.preventDefault(); setSelected(stepRows.map((r) => r.step.id)); }
    else if (k === "Escape") setSelected([]);
  };

  const toggle = (id: string) => { const n = new Set(collapsed); if (n.has(id)) n.delete(id); else n.add(id); setCollapsed(n); };
  const lineDepth = line === null ? 0 : (() => { const r = list[line]; return !r ? 0 : r.kind === "step" || r.kind === "empty" ? r.depth : r.depth + 1; })();
  const lineTop = line === null ? 0 : (() => {
    const b = box.current?.getBoundingClientRect(); const r = rowEls.current[Math.min(line, list.length - 1)]?.getBoundingClientRect();
    return b && r ? (line < list.length ? r.top : r.bottom) - b.top : 0;
  })();

  if (!steps.length) {
    return (
      <div ref={box} className={`m-6 flex min-h-[220px] flex-col items-center justify-center rounded-[12px] border border-dashed px-8 text-center ${drag && line !== null ? "border-foil bg-foil/[0.06]" : "border-rule"}`}>
        <div ref={(el) => { rowEls.current[0] = el; }} />
        <h3 className="text-lg font-semibold">This flow has no steps yet</h3>
        <p className="mt-1.5 max-w-[46ch] text-md text-soft">Pick actions from the list on the left, or press Record and do the task once in a browser. Masq writes the steps as you go.</p>
      </div>
    );
  }

  return (
    <div ref={box} role="tree" aria-label="Steps" tabIndex={0} onKeyDown={onKey} className={`relative px-3 py-3 outline-none ${drag ? "cursor-grabbing select-none" : ""}`}>
      {list.map((row, i) => {
        const pad = { paddingLeft: 8 + row.depth * 22 };
        const ref = (el: HTMLDivElement | null) => { rowEls.current[i] = el; };
        if (row.kind === "step") {
          const s = row.step, spec = specOf(s.type), Icon = iconOf(s.type), on = selected.includes(s.id), state = states[s.id];
          const gaps = missing(s);
          return (
            <div key={s.id} ref={ref} role="treeitem" aria-level={row.depth + 1} aria-selected={on} style={pad} onClick={(e) => pick(s.id, e)} onDoubleClick={() => s.branches && toggle(s.id)}
              className={`group relative flex min-h-[34px] items-center gap-2 rounded-[8px] pr-1.5 ${on ? "bg-raised-hi" : "hover:bg-raised/60"} ${s.disabled ? "opacity-45" : ""} ${drag?.ids?.includes(s.id) ? "opacity-40" : ""}`}>
              {on && <span className="absolute inset-y-1 left-0 w-[3px] rounded-full bg-foil" />}
              {current === s.id && <span className="absolute inset-0 rounded-[8px] ring-1 ring-foil/60" />}
              <span onPointerDown={(e) => grip(s.id, e)} className="flex w-4 shrink-0 cursor-grab justify-center text-faint opacity-0 group-hover:opacity-100" aria-hidden="true"><GripVertical size={13} /></span>
              <span className="w-6 shrink-0 text-right text-sm text-faint">{row.n}</span>
              {s.branches ? (
                <button type="button" aria-label={collapsed.has(s.id) ? "Show its steps" : "Hide its steps"} onClick={(e) => { e.stopPropagation(); toggle(s.id); }} className="text-muted hover:text-text">
                  {collapsed.has(s.id) ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                </button>
              ) : <span className="w-[14px] shrink-0" />}
              <Icon size={14} className={`shrink-0 ${spec?.block ? "text-foil" : "text-muted"}`} />
              <span className="min-w-0 flex-1 truncate py-1.5 text-md">
                {s.type === "comment" ? <span className="text-muted italic">{String(s.p.text || "Comment")}</span>
                  : summarize(s, flowName).map((part, k) => <span key={k} className={part.value ? "font-medium text-text" : "text-soft"}>{part.text}</span>)}
                {s.branches && collapsed.has(s.id) && <span className="ml-2 text-sm text-faint">{T.count(s.branches.flatMap((b) => b.steps))} steps inside</span>}
                {s.note && <span className="ml-2.5 text-sm text-muted">{s.note}</span>}
              </span>
              {gaps.length > 0 && !state && <span title={`Not filled in: ${gaps.join(", ")}`} className="shrink-0 text-caution"><CircleAlert size={14} /></span>}
              {s.on_error?.mode === "retry" && !state && <span className="shrink-0 rounded bg-ink/60 px-1.5 text-xs text-muted" title="Tries again when it fails">retry</span>}
              {state === "run" && <LoaderCircle size={14} className="shrink-0 animate-spin text-foil" aria-label="Running" />}
              {state === "ok" && <CircleCheck size={14} className="shrink-0 text-go" aria-label="Done" />}
              {state === "failed" && <CircleX size={14} className="shrink-0 text-stop" aria-label="Failed" />}
              {state === "retry" && <Repeat size={13} className="shrink-0 text-caution" aria-label="Trying again" />}
              <span className="flex shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
                <IconButton label="Run from this step" className="size-6" onClick={(e) => { e.stopPropagation(); onRunFrom(s.id); }}><Play size={12} /></IconButton>
                <IconButton label={s.disabled ? "Turn this step on" : "Skip this step"} className="size-6" onClick={(e) => { e.stopPropagation(); change(T.update(steps, s.id, (x) => ({ ...x, disabled: !x.disabled }))); }}>
                  {s.disabled ? <EyeOff size={12} /> : <Eye size={12} />}</IconButton>
                <IconButton label="Duplicate" className="size-6" onClick={(e) => { e.stopPropagation(); const [out, ids] = T.duplicate(steps, [s.id]); change(out); setSelected(ids); }}><Copy size={12} /></IconButton>
                <IconButton label="Delete" className="size-6 hover:text-stop" onClick={(e) => { e.stopPropagation(); change(T.remove(steps, selected.includes(s.id) ? selected : [s.id])); setSelected([]); }}><Trash2 size={12} /></IconButton>
              </span>
            </div>
          );
        }
        if (row.kind === "branch") {
          const b = row.owner.branches![row.branch], spec = specOf(row.owner.type)?.branches?.find((x) => x.k === b.k);
          return (
            <div key={`${row.owner.id}-b${row.branch}`} ref={ref} style={{ paddingLeft: 8 + row.depth * 22 + 48 }} onClick={() => setSelected([row.owner.id])}
              className="group flex h-7 items-center gap-2 text-sm">
              <span className="font-semibold text-foil/90">{BRANCH_LABEL[b.k] ?? spec?.label ?? b.k}</span>
              {b.cond && <span className="truncate text-soft">{condText(b.cond)}</span>}
              {b.match !== undefined && <span className="truncate text-soft">{b.match || "…"}</span>}
              {(spec?.optional || spec?.many) && (row.owner.branches!.filter((x) => x.k === b.k).length > 1 || spec.optional) && (
                <button type="button" aria-label={`Remove this ${BRANCH_LABEL[b.k] ?? "branch"}`} title="Remove this branch and its steps"
                  onClick={(e) => { e.stopPropagation(); change(T.removeBranch(steps, row.owner.id, row.branch)); }} className="text-faint opacity-0 group-hover:opacity-100 hover:text-stop"><X size={12} /></button>
              )}
            </div>
          );
        }
        if (row.kind === "empty") {
          return (
            <div key={`${row.owner.id}-e${row.branch}`} ref={ref} style={pad} className="flex h-8 items-center">
              <span className={`ml-[48px] rounded-[6px] border border-dashed px-2.5 py-0.5 text-sm ${line === i ? "border-foil text-foil" : "border-rule text-faint"}`}>Drop steps here</span>
            </div>
          );
        }
        const spec = specOf(row.owner.type), have = row.owner.branches ?? [];
        const addable = (spec?.branches ?? []).filter((b) => (b.many && b.k !== have[0]?.k) || (b.optional && !have.some((x) => x.k === b.k)) || (b.many && b.k === "case"));
        const place = (k: string) => { const order = (spec?.branches ?? []).map((b) => b.k); let i = have.length; while (i > 0 && order.indexOf(have[i - 1].k) > order.indexOf(k)) i--; return i; };
        return (
          <div key={`${row.owner.id}-end`} ref={ref} style={{ paddingLeft: 8 + row.depth * 22 + 48 }} className="flex h-7 items-center gap-3 text-sm text-faint">
            <span>End {(spec?.label ?? "").toLowerCase()}</span>
            {addable.map((b) => (
              <button key={b.k} type="button" onClick={() => { change(T.addBranch(steps, row.owner.id, newBranch(b), place(b.k))); setSelected([row.owner.id]); }}
                className="flex items-center gap-0.5 rounded px-1 text-muted hover:bg-raised hover:text-text"><Plus size={11} />{BRANCH_LABEL[b.k] ?? b.label}</button>
            ))}
          </div>
        );
      })}
      {line !== null && drag && (
        <div className="pointer-events-none absolute right-3 h-[2px] rounded-full bg-foil shadow-[0_0_0_3px_rgb(226_187_107/0.18)]" style={{ top: lineTop - 1, left: 12 + lineDepth * 22 + 44 }} />
      )}
      {recording && <div className="mt-2 ml-[56px] flex items-center gap-2 text-sm text-stop"><span className="size-2 animate-pulse rounded-full bg-stop" />Recording: new steps appear here as you work in the browser.</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Inspector
// ---------------------------------------------------------------------------

/** Text that may hold `{{ variables }}`, with a button to drop one in at the cursor. */
function VarText({ value, onChange, vars, placeholder, long, mono, id }: {
  value: string; onChange: (v: string) => void; vars: string[]; placeholder?: string; long?: boolean; mono?: boolean; id?: string;
}) {
  const el = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const add = (name: string) => {
    const at = el.current?.selectionStart ?? value.length, end = el.current?.selectionEnd ?? at, token = `{{ ${name} }}`;
    onChange(value.slice(0, at) + token + value.slice(end));
    requestAnimationFrame(() => { el.current?.focus(); el.current?.setSelectionRange(at + token.length, at + token.length); });
  };
  const cls = `${smallInput} ${mono ? monoCls : ""} pr-8`;
  return (
    <div className="relative">
      {long ? <textarea ref={el} id={id} rows={3} className={`${cls} resize-y`} value={value} placeholder={placeholder} spellCheck={false} onChange={(e) => onChange(e.target.value)} />
        : <input ref={el} id={id} className={cls} value={value} placeholder={placeholder} spellCheck={false} autoComplete="off" onChange={(e) => onChange(e.target.value)} />}
      <div className="absolute top-[5px] right-1.5">
        <Menu label="Insert a variable" align="right" trigger={<span className="rounded px-1 py-0.5 hover:bg-raised-hi"><Braces size={13} /></span>}>
          {(close) => vars.length ? vars.map((v) => <MenuItem key={v} onClick={() => { add(v); close(); }}><span className={monoCls}>{v}</span></MenuItem>)
            : <p className="px-2.5 py-2 text-sm text-muted">No variables yet. Add one on the Variables tab, or save a value with a Read step.</p>}
        </Menu>
      </div>
    </div>
  );
}

const CAND_KINDS: [string, string][] = [["text", "Text"], ["label", "Label"], ["role", "Role and name"], ["placeholder", "Placeholder"], ["testid", "Test ID"], ["css", "CSS selector"], ["xpath", "XPath"]];
const candKind = (c: T.Cand) => CAND_KINDS.find(([k]) => c[k as keyof T.Cand] !== undefined)?.[0] ?? "css";

/** How a step finds its element: ways to find it, tried in order. */
function TargetEditor({ value, onChange, vars, pickers, notify }: {
  value: unknown; onChange: (t: unknown) => void; vars: string[]; pickers: { id: string; name: string }[]; notify: (m: string, e?: boolean) => void;
}) {
  const [picking, setPicking] = useState<string | null>(null);
  const asVar = typeof value === "string";
  const t: T.Target = !value || asVar ? { by: [{ css: "" }] } : (value as T.Target);
  const set = (patch: Partial<T.Target>) => onChange({ ...t, ...patch });
  const pickIn = async (profileId: string) => {
    setPicking(profileId);
    try {
      const got = await flowApi.pick(profileId);
      if (got) onChange(got); else notify("No element was picked.");
    } catch (e) { notify(String(e), true); } finally { setPicking(null); }
  };
  if (asVar) {
    return (
      <div className="space-y-1.5">
        <VarText value={value as string} onChange={onChange} vars={vars} placeholder="{{ item }}" mono />
        <button type="button" className="text-sm text-muted hover:text-text" onClick={() => onChange({ by: [{ css: "" }] })}>Describe the element instead</button>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      {t.by.map((c, i) => {
        const kind = candKind(c);
        const setCand = (next: T.Cand) => set({ by: t.by.map((x, k) => (k === i ? next : x)) });
        return (
          <div key={i} className="flex items-center gap-1.5">
            <select aria-label="Find it by" className={`${narrow} w-[128px] shrink-0 pr-6`} value={kind}
              onChange={(e) => { const v = kind === "role" ? c.name ?? "" : (c[kind as keyof T.Cand] as string) ?? ""; setCand(e.target.value === "role" ? { role: "button", name: v } : { [e.target.value]: v }); }}>
              {CAND_KINDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
            {kind === "role" && <input aria-label="Role" className={`${narrow} w-[92px] shrink-0`} value={c.role ?? ""} placeholder="button" onChange={(e) => setCand({ ...c, role: e.target.value })} />}
            <input aria-label="Value" className={`${smallInput} ${kind === "css" || kind === "xpath" ? monoCls : ""}`} spellCheck={false}
              value={kind === "role" ? c.name ?? "" : (c[kind as keyof T.Cand] as string) ?? ""} placeholder={kind === "css" ? "#buy, .card button" : kind === "role" ? "Sign in" : "Sign in"}
              onChange={(e) => setCand(kind === "role" ? { ...c, name: e.target.value } : { ...c, [kind]: e.target.value })} />
            {t.by.length > 1 && <IconButton label="Remove this way" className="size-6" onClick={() => set({ by: t.by.filter((_, k) => k !== i) })}><X size={12} /></IconButton>}
          </div>
        );
      })}
      {t.by.length > 1 && <p className="text-sm text-muted">Tried in this order. The first that finds exactly one visible element is used.</p>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-sm">
        {picking ? (
          <span className="flex items-center gap-2 text-foil"><LoaderCircle size={13} className="animate-spin" />Click the element in the browser…
            <button type="button" className="text-muted hover:text-text" onClick={() => { flowApi.pickCancel(picking).catch(() => {}); }}>Cancel</button></span>
        ) : pickers.length === 1 ? (
          <button type="button" className="flex items-center gap-1 text-foil hover:text-foil-hi" onClick={() => pickIn(pickers[0].id)}><Crosshair size={13} />Pick in {pickers[0].name}</button>
        ) : pickers.length > 1 ? (
          <Menu label="Pick the element in an open browser" trigger={<span className="flex items-center gap-1 text-foil hover:text-foil-hi"><Crosshair size={13} />Pick in a browser</span>}>
            {(close) => pickers.map((p) => <MenuItem key={p.id} onClick={() => { close(); pickIn(p.id); }}>{p.name}</MenuItem>)}
          </Menu>
        ) : <span className="text-faint" title="Open a Chromium-based profile and go to the page; then you can click the element there.">Open a profile to pick by clicking</span>}
        <button type="button" className="text-muted hover:text-text" onClick={() => set({ by: [...t.by, { css: "" }] })}>Add another way</button>
        <button type="button" className="text-muted hover:text-text" onClick={() => set({ frame: t.frame ? undefined : [{ url: "" }] })}>{t.frame ? "Not in a frame" : "It's inside a frame"}</button>
        <button type="button" className="text-muted hover:text-text" onClick={() => onChange("{{ item }}")}>Use a variable</button>
      </div>
      {t.frame && (
        <input aria-label="Frame address contains, or the frame's name" className={smallInput} placeholder="Part of the frame's address, e.g. checkout.example.com" spellCheck={false}
          value={t.frame[0]?.url ?? t.frame[0]?.name ?? ""} onChange={(e) => set({ frame: [{ url: e.target.value }] })} />
      )}
      <input aria-label="What to call it" className={smallInput} placeholder="What to call it in the list (optional)" value={t.name ?? ""} onChange={(e) => set({ name: e.target.value || undefined })} />
    </div>
  );
}

const rowKind = (r: T.CondRow) => (r.op === "expr" ? "expr" : OPERATORS.element.some(([o]) => o === r.op) ? "element" : OPERATORS.page.some(([o]) => o === r.op) ? "page" : "value");

function CondEditor({ value, onChange, vars, pickers, notify }: {
  value: T.Cond | undefined; onChange: (c: T.Cond) => void; vars: string[]; pickers: { id: string; name: string }[]; notify: (m: string, e?: boolean) => void;
}) {
  const cond = value ?? emptyCond();
  const setRow = (i: number, r: T.CondRow) => onChange({ ...cond, rows: cond.rows.map((x, k) => (k === i ? r : x)) });
  return (
    <div className="space-y-2">
      {cond.rows.map((raw, i) => {
        if (T.isCond(raw)) return null;
        const r = raw, kind = rowKind(r), unary = OPERATORS.unary.includes(r.op);
        const ops = kind === "element" ? OPERATORS.element : kind === "page" ? OPERATORS.page : OPERATORS.value;
        return (
          <div key={i} className="space-y-1.5 rounded-[8px] bg-ink/40 p-2">
            <div className="flex items-center gap-1.5">
              <select aria-label="What to check" className={`${narrow} w-[108px] shrink-0 pr-6`} value={kind}
                onChange={(e) => setRow(i, e.target.value === "element" ? { target: { by: [{ css: "" }] }, op: "exists" } : e.target.value === "page" ? { op: "url_contains", right: "" }
                  : e.target.value === "expr" ? { left: "", op: "expr" } : { left: "", op: "eq", right: "" })}>
                <option value="value">A value</option><option value="element">An element</option><option value="page">The page</option><option value="expr">Expression</option>
              </select>
              {kind !== "expr" && (
                <select aria-label="Comparison" className={`${smallInput} pr-6`} value={r.op} onChange={(e) => setRow(i, { ...r, op: e.target.value })}>
                  {ops.map(([op, label]) => <option key={op} value={op}>{label}</option>)}
                </select>
              )}
              <IconButton label={r.not ? "Stop reversing this" : "Reverse this (not)"} className={`size-6 text-xs font-semibold ${r.not ? "bg-foil/20 text-foil" : ""}`} onClick={() => setRow(i, { ...r, not: !r.not })}>not</IconButton>
              {cond.rows.length > 1 && <IconButton label="Remove this condition" className="size-6" onClick={() => onChange({ ...cond, rows: cond.rows.filter((_, k) => k !== i) })}><X size={12} /></IconButton>}
            </div>
            {kind === "element" && <TargetEditor value={r.target} onChange={(t) => setRow(i, { ...r, target: t })} vars={vars} pickers={pickers} notify={notify} />}
            {(kind === "value" || kind === "expr") && <VarText value={String(r.left ?? "")} onChange={(v) => setRow(i, { ...r, left: v })} vars={vars} mono={kind === "expr"}
              placeholder={kind === "expr" ? "count > 3 and status == 'ok'" : "{{ variable }}"} />}
            {!unary && kind !== "expr" && <VarText value={String(r.right ?? "")} onChange={(v) => setRow(i, { ...r, right: v })} vars={vars} placeholder={kind === "page" ? "Text or part of the address" : "Value to compare with"} />}
          </div>
        );
      })}
      <div className="flex items-center gap-3 text-sm">
        <button type="button" className="flex items-center gap-1 text-muted hover:text-text" onClick={() => onChange({ ...cond, rows: [...cond.rows, { left: "", op: "eq", right: "" }] })}><Plus size={12} />Add a condition</button>
        {cond.rows.length > 1 && (
          <select aria-label="How conditions combine" className={`${narrow} w-auto pr-6`} value={cond.any ? "any" : "all"} onChange={(e) => onChange({ ...cond, any: e.target.value === "any" })}>
            <option value="all">All must be true</option><option value="any">Any one is enough</option>
          </select>
        )}
      </div>
    </div>
  );
}

function Pairs({ value, onChange, vars, keyLabel, valueLabel, fixed, plain }: {
  value: Record<string, unknown> | undefined; onChange: (v: Record<string, unknown>) => void; vars: string[]; keyLabel: string; valueLabel: string; fixed?: string[]; plain?: boolean;
}) {
  const entries = Object.entries(value ?? {});
  const all = fixed ? fixed.map((k) => [k, (value ?? {})[k] ?? ""] as [string, unknown]) : entries;
  const set = (i: number, k: string, v: unknown) => onChange(Object.fromEntries(all.map((e, n) => (n === i ? [k, v] : e))));
  return (
    <div className="space-y-1.5">
      {all.map(([k, v], i) => (
        <div key={i} className="flex items-center gap-1.5">
          {fixed ? <span className={`w-[110px] shrink-0 truncate text-base text-soft ${monoCls}`} title={k}>{k}</span>
            : <input aria-label={keyLabel} className={`${narrow} w-[110px] shrink-0 ${monoCls}`} placeholder={keyLabel} value={k} spellCheck={false} onChange={(e) => set(i, e.target.value, v)} />}
          <div className="min-w-0 flex-1">{plain
            ? <input aria-label={valueLabel} className={`${smallInput} ${monoCls}`} placeholder={valueLabel} value={String(v ?? "")} spellCheck={false} onChange={(e) => set(i, k, e.target.value)} />
            : <VarText value={String(v ?? "")} onChange={(x) => set(i, k, x)} vars={vars} placeholder={valueLabel} />}</div>
          {!fixed && <IconButton label="Remove" className="size-6" onClick={() => onChange(Object.fromEntries(all.filter((_, n) => n !== i)))}><X size={12} /></IconButton>}
        </div>
      ))}
      {!fixed && <button type="button" className="flex items-center gap-1 text-sm text-muted hover:text-text" onClick={() => onChange({ ...Object.fromEntries(all), "": "" })}><Plus size={12} />Add</button>}
      {fixed && !fixed.length && <p className="text-sm text-muted">That flow has none.</p>}
    </div>
  );
}

function FieldInput({ field, step, set, flows, vars, pickers, notify }: {
  field: Field; step: T.Step; set: (key: string, v: unknown) => void; flows: T.Flow[]; vars: string[]; pickers: { id: string; name: string }[]; notify: (m: string, e?: boolean) => void;
}) {
  const v = step.p[field.key], id = `fi-${step.id}-${field.key}`;
  const text = v === undefined || v === null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  const called = step.type === "call" ? flows.find((f) => f.id === step.p.flow) : undefined;
  switch (field.kind) {
    case "choice":
      return <select id={id} className={`${smallInput} pr-6`} value={String(v ?? field.default ?? "")} onChange={(e) => set(field.key, e.target.value)}>
        {field.options!.map(([o, label]) => <option key={o} value={o}>{label}</option>)}</select>;
    case "choices": {
      const on = Array.isArray(v) ? (v as string[]) : [];
      return <div className="flex flex-wrap gap-1.5">{field.options!.map(([o, label]) => (
        <button key={o} type="button" role="checkbox" aria-checked={on.includes(o)} onClick={() => set(field.key, on.includes(o) ? on.filter((x) => x !== o) : [...on, o])}
          className={`rounded-[6px] border px-2 py-0.5 text-sm ${on.includes(o) ? "border-foil/60 bg-foil/15 text-text" : "border-rule text-muted hover:text-text"}`}>{label}</button>))}</div>;
    }
    case "bool":
      return <Switch id={id} checked={v === undefined ? Boolean(field.default) : Boolean(v)} onChange={(x) => set(field.key, x)} label={field.label} />;
    case "target":
      return <TargetEditor value={v} onChange={(t) => set(field.key, t)} vars={vars} pickers={pickers} notify={notify} />;
    case "cond":
      return <CondEditor value={v as T.Cond | undefined} onChange={(c) => set(field.key, c)} vars={vars} pickers={pickers} notify={notify} />;
    case "var":
      return <><input id={id} list={`${id}-list`} className={`${smallInput} ${monoCls}`} value={text} placeholder={field.placeholder ?? "name"} spellCheck={false} autoComplete="off"
        onChange={(e) => set(field.key, e.target.value.replace(/[^A-Za-z0-9_]/g, "_"))} /><datalist id={`${id}-list`}>{vars.map((x) => <option key={x} value={x} />)}</datalist></>;
    case "flow":
      return <select id={id} className={`${smallInput} pr-6`} value={text} onChange={(e) => set(field.key, e.target.value)}>
        <option value="">Choose a flow</option>{flows.filter((f) => f.id).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select>;
    case "map":
      return <Pairs value={v as Record<string, unknown>} onChange={(x) => set(field.key, x)} vars={vars} keyLabel="Name" valueLabel="Value" fixed={called && field.key === "args" ? called.inputs : undefined} />;
    case "vars":
      return <Pairs value={v as Record<string, unknown>} onChange={(x) => set(field.key, x)} vars={vars} keyLabel="Output" valueLabel="Save into variable" fixed={called ? called.outputs : undefined} plain />;
    case "code":
      return <textarea id={id} rows={6} className={`${smallInput} ${monoCls} resize-y`} value={text} placeholder={field.placeholder} spellCheck={false} onChange={(e) => set(field.key, e.target.value)} />;
    case "columns": {
      const cols = (Array.isArray(v) ? v : []) as { name: string; selector: string; what?: string; attr?: string }[];
      const setCol = (i: number, c: Partial<(typeof cols)[0]>) => set(field.key, cols.map((x, k) => (k === i ? { ...x, ...c } : x)));
      return <div className="space-y-1.5">{cols.map((c, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <input aria-label="Column name" className={`${narrow} w-[96px] shrink-0`} placeholder="name" value={c.name} onChange={(e) => setCol(i, { name: e.target.value })} />
          <input aria-label="Selector inside the row" className={`${smallInput} ${monoCls}`} placeholder=".price (inside the row)" value={c.selector} spellCheck={false} onChange={(e) => setCol(i, { selector: e.target.value })} />
          <input aria-label="Attribute, or empty for its text" className={`${narrow} w-[84px] shrink-0 ${monoCls}`} placeholder="text" value={c.attr ?? ""} spellCheck={false}
            onChange={(e) => setCol(i, { attr: e.target.value, what: e.target.value ? "attr" : "text" })} />
          <IconButton label="Remove column" className="size-6" onClick={() => set(field.key, cols.filter((_, k) => k !== i))}><X size={12} /></IconButton>
        </div>))}
        <button type="button" className="flex items-center gap-1 text-sm text-muted hover:text-text" onClick={() => set(field.key, [...cols, { name: "", selector: "" }])}><Plus size={12} />Add a column</button></div>;
    }
    case "file": case "files": {
      const many = field.kind === "files", list = many ? ((Array.isArray(v) ? v : v ? [v] : []) as string[]) : [];
      const browse = async () => {
        const got = field.save ? await saveDialog({}) : await openDialog({ multiple: many, directory: !!field.folder });
        if (!got) return;
        set(field.key, many ? [...list, ...(Array.isArray(got) ? got : [got])] : got);
      };
      return <div className="space-y-1.5">
        {many ? list.map((f, i) => <div key={i} className="flex items-center gap-1.5 rounded-[7px] bg-ink/50 py-0.5 pr-1 pl-2.5"><span className={`selectable min-w-0 flex-1 truncate ${monoCls}`}>{f}</span>
          <IconButton label="Remove" className="size-6" onClick={() => set(field.key, list.filter((_, k) => k !== i))}><X size={12} /></IconButton></div>)
          : <VarText id={id} value={text} onChange={(x) => set(field.key, x)} vars={vars} placeholder="/Users/you/Documents/file.csv" mono />}
        <Button size="sm" onClick={browse}>{many ? "Add files…" : field.folder ? "Choose folder…" : "Choose…"}</Button></div>;
    }
    case "keys":
      return <div className="space-y-1.5"><input id={id} className={`${smallInput} ${monoCls}`} value={text} placeholder={field.placeholder} spellCheck={false} onChange={(e) => set(field.key, e.target.value)} />
        <div className="flex flex-wrap gap-1.5">{["Enter", "Tab", "Escape", "Backspace", "ArrowDown", "Meta+A", "Meta+C", "Meta+V"].map((k) => (
          <button key={k} type="button" onClick={() => set(field.key, text.trim() ? `${text.trim()}, ${k}` : k)} className="rounded border border-rule px-1.5 text-xs text-muted hover:text-text">{k.replace("Meta", "⌘")}</button>))}</div></div>;
    default:
      return <VarText id={id} value={text} onChange={(x) => set(field.key, x)} vars={vars} placeholder={field.placeholder} long={field.long} />;
  }
}

export function Inspector({ step, flow, flows, vars, change, pickers, notify, onClose, onRunFrom }: {
  step: T.Step; flow: T.Flow; flows: T.Flow[]; vars: string[]; change: (steps: T.Step[], merge?: string) => void;
  pickers: { id: string; name: string }[]; notify: (m: string, e?: boolean) => void; onClose: () => void; onRunFrom: (id: string) => void;
}) {
  const spec = specOf(step.type);
  const [more, setMore] = useState(false);
  const set = (key: string, v: unknown) => change(T.setParam(flow.steps, step.id, key, v), `${step.id}.${key}`);
  const meta = (patch: Partial<T.Step>, merge: string) => change(T.update(flow.steps, step.id, (s) => ({ ...s, ...patch })), `${step.id}.${merge}`);
  if (!spec) return <aside className="w-[348px] shrink-0 border-l border-rule p-4 text-md text-soft">This version of Masq doesn't know the action “{step.type}”.</aside>;
  const fields = spec.fields.filter((f) => shows(f, spec, step.p));
  const policy = step.on_error ?? { mode: "stop" as const };
  const branchSpecs = spec.branches ?? [];
  return (
    <aside className="flex w-[348px] shrink-0 flex-col border-l border-rule bg-slate/60" aria-label="Step settings">
      <div className="flex items-start justify-between gap-2 px-4 pt-3.5 pb-2">
        <div className="min-w-0">
          <h3 className="truncate text-lg font-semibold">{spec.label}</h3>
          {spec.hint && <p className="mt-0.5 text-sm leading-snug text-muted">{spec.hint}</p>}
        </div>
        <IconButton label="Close settings" className="-mt-1 -mr-2" onClick={onClose}><X size={15} /></IconButton>
      </div>
      <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 pb-6">
        {fields.map((f) => (
          <div key={f.key} className={f.kind === "bool" ? "flex items-center justify-between gap-4" : "space-y-1.5"}>
            <label htmlFor={`fi-${step.id}-${f.key}`} className="block text-base text-soft">{f.label}{f.hint && <span className="mt-0.5 block text-sm leading-snug text-muted">{f.hint}</span>}</label>
            <FieldInput field={f} step={step} set={set} flows={flows} vars={vars} pickers={pickers} notify={notify} />
          </div>
        ))}
        {(step.branches ?? []).map((b, i) => {
          const bs = branchSpecs.find((x) => x.k === b.k);
          if (!bs?.cond && !bs?.match) return null;
          return (
            <div key={i} className="space-y-1.5">
              <div className="text-base text-soft">{i === 0 && step.type === "if" ? "If" : BRANCH_LABEL[b.k] ?? bs.label}</div>
              {bs.cond ? <CondEditor value={b.cond} onChange={(c) => change(T.setBranch(flow.steps, step.id, i, { cond: c }), `${step.id}.b${i}`)} vars={vars} pickers={pickers} notify={notify} />
                : <VarText value={b.match ?? ""} onChange={(m) => change(T.setBranch(flow.steps, step.id, i, { match: m }), `${step.id}.b${i}`)} vars={vars} placeholder="Value, or a list such as {{ ['a', 'b'] }}" />}
            </div>
          );
        })}
        {fields.length === 0 && !(step.branches ?? []).some((b) => b.cond || b.match !== undefined) && <p className="text-base text-muted">Nothing to set for this step.</p>}

        <button type="button" aria-expanded={more} onClick={() => setMore((m) => !m)} className="flex items-center gap-1 pt-1 text-sm font-semibold text-muted hover:text-soft">
          {more ? <ChevronDown size={12} /> : <ChevronRight size={12} />}Timing, errors and notes
        </button>
        {more && (
          <div className="space-y-3.5">
            <div className="space-y-1.5">
              <label htmlFor={`fi-${step.id}-timeout`} className="block text-base text-soft">Give up after
                <span className="mt-0.5 block text-sm leading-snug text-muted">{spec.timeout === false ? "Seconds for the whole step. Empty means no limit." : "Seconds to wait for the page (for an element to appear). Empty uses the flow's setting."}</span></label>
              <input id={`fi-${step.id}-timeout`} className={smallInput} placeholder={spec.timeout === false ? "No limit" : `${flow.settings.step_timeout ?? 30}`} value={step.timeout ?? ""}
                onChange={(e) => meta({ timeout: e.target.value || undefined }, "timeout")} />
            </div>
            <div className="space-y-1.5">
              <label htmlFor={`fi-${step.id}-err`} className="block text-base text-soft">If this step fails</label>
              <select id={`fi-${step.id}-err`} className={`${smallInput} pr-6`} value={step.on_error ? policy.mode : ""} onChange={(e) => meta({ on_error: e.target.value ? { ...policy, mode: e.target.value as T.ErrorPolicy["mode"] } : undefined }, "err")}>
                <option value="">Do what the flow does ({flow.settings.on_error === "continue" ? "carry on" : "stop"})</option><option value="stop">Stop the flow</option><option value="continue">Carry on with the next step</option><option value="retry">Try again</option>
              </select>
              {policy.mode === "retry" && step.on_error && (
                <div className="flex items-center gap-1.5 text-base text-soft">
                  <input aria-label="Attempts" type="number" min={2} max={50} className={`${narrow} w-[58px]`} value={policy.attempts ?? 3} onChange={(e) => meta({ on_error: { ...policy, attempts: +e.target.value } }, "err")} /> tries,
                  <input aria-label="Seconds between tries" type="number" min={0} step={0.5} className={`${narrow} w-[58px]`} value={policy.delay ?? 1} onChange={(e) => meta({ on_error: { ...policy, delay: +e.target.value } }, "err")} /> s apart,
                  <select aria-label="How the wait changes" className={`${narrow} w-auto pr-6`} value={policy.backoff ?? "fixed"} onChange={(e) => meta({ on_error: { ...policy, backoff: e.target.value as T.ErrorPolicy["backoff"] } }, "err")}>
                    <option value="fixed">steady</option><option value="grow">doubling</option><option value="random">random</option></select>
                </div>
              )}
            </div>
            <div className="flex gap-2">
              <div className="flex-1 space-y-1.5"><label htmlFor={`fi-${step.id}-before`} className="block text-base text-soft">Pause before</label>
                <input id={`fi-${step.id}-before`} className={smallInput} placeholder="e.g. 1-3" value={step.before ?? ""} onChange={(e) => meta({ before: e.target.value || undefined }, "before")} /></div>
              <div className="flex-1 space-y-1.5"><label htmlFor={`fi-${step.id}-after`} className="block text-base text-soft">Pause after</label>
                <input id={`fi-${step.id}-after`} className={smallInput} placeholder="seconds" value={step.after ?? ""} onChange={(e) => meta({ after: e.target.value || undefined }, "after")} /></div>
            </div>
            <div className="space-y-1.5"><label htmlFor={`fi-${step.id}-note`} className="block text-base text-soft">Note</label>
              <input id={`fi-${step.id}-note`} className={smallInput} placeholder="Shown next to the step" value={step.note ?? ""} onChange={(e) => meta({ note: e.target.value || undefined }, "note")} /></div>
          </div>
        )}
        <div className="flex flex-wrap gap-2 pt-1">
          <Button size="sm" onClick={() => onRunFrom(step.id)}><Play size={12} /> Run from here</Button>
          {step.branches && <Button size="sm" kind="ghost" onClick={() => change(T.unwrap(flow.steps, step.id))} title="Remove this block and keep the steps inside it">Remove block, keep steps</Button>}
        </div>
      </div>
    </aside>
  );
}

/** For several selected steps: put them in a block. */
export function WrapBar({ count, onWrap, onDelete }: { count: number; onWrap: (type: string) => void; onDelete: () => void }) {
  const kinds: [string, string][] = [["loop", "Loop"], ["if", "If"], ["retry", "Retry"], ["try", "Try"], ["group", "Group"]];
  return (
    <div className="flex items-center gap-2 border-t border-rule bg-slate px-4 py-2 text-base">
      <span className="text-soft">{count} steps selected</span>
      <span className="ml-2 text-muted">Put them in a</span>
      {kinds.map(([t, label]) => <Button key={t} size="sm" onClick={() => onWrap(t)}>{label}</Button>)}
      <Button size="sm" kind="ghost" className="ml-auto hover:text-stop" onClick={onDelete}><Trash2 size={12} /> Delete</Button>
    </div>
  );
}
