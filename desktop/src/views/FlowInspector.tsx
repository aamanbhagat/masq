// Port of MasqUI/FlowInspector.swift: the panel beside the steps: the actions to add, or the selected step's settings,
// each edited the way the catalogue says (text with variables, an element to find, conditions, files, pictures…).
import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import type { FlowModel } from "../app/FlowModel";
import { Cond, CondRow, Target, type Action, type Field } from "../kit/catalog";
import { blocks, canRunFrom, findStep, setBranch, unwrap, type ErrorPolicy, type Step } from "../kit/flowTree";
import { asArray, asBool, asObject, asString, isJSONObject, jsonText, member, textOf, type JSONObject, type JSONValue } from "../kit/json";
import type { ElementTest } from "../kit/models";
import { StepPicture } from "../kit/picture";
import { stepScraperSpec } from "../kit/scraper";
import { proxyLabel } from "../kit/format";
import { isMac, platform } from "../native";
import {
  Button, ChoiceDropdown, Chip, ControlSize, Dropdown, EmptyState, Explained, Icon, InlineNotice, Input, Menu, SearchField, Segmented, Switch, TextArea,
  askOpenPaths, askSavePath, type MenuEntry,
} from "../ui";
import { branchLabels, StepIcon, stepSymbol } from "./FlowEditor";
import { MatchChooser, PictureEditor, TestVerdict } from "./FlowPicture";
import { formatNames } from "./ScraperEditor";
import { AiChooser } from "./AiChooser";
import { useLater } from "./later";
import { StableKeys } from "../kit/keys";
import "./FlowInspector.css";
import { ProgressView } from "../ui";

/** The panel beside the steps: the actions to add, or the selected step's settings. */
export function FlowInspector() {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const step = flows.step;
  return (
    <div className="fi-inspector">
      <div className="fi-segment">
        <Segmented
          value={flows.inspectorShowsStep}
          onChange={(v) => (flows.inspectorShowsStep = v)}
          options={[{ value: false, label: "Actions" }, { value: true, label: "Step" }]}
        />
      </div>
      <div className="fi-line" />
      {!flows.inspectorShowsStep ? (
        <ActionLibrary />
      ) : step ? (
        <StepSettings key={step.id} step={step} />
      ) : (
        <div className="fi-empty">
          <EmptyState symbol="slider.horizontal.3" title={flows.selected.length > 1 ? `${flows.selected.length} steps selected` : "No step selected"} text="Select one step to see its settings." />
        </div>
      )}
    </div>
  );
}

// MARK: Actions

/** Every action, by group, and the user's other flows to run as one step. Click to add after the selected step, or drag into place. */
export function ActionLibrary() {
  useStore();
  const app = useApp();
  const flows = app.flows, catalog = flows.catalog;
  const [query, setQuery] = useState("");
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const needle = query.trim().toLowerCase();
  const mine = flows.flows.filter((f) => f.id !== "" && f.id !== flows.draft?.id && (needle === "" || f.name.toLowerCase().includes(needle)));

  const heading = (title: string, open: boolean, toggle?: () => void) => (
    <button type="button" className="fi-heading" onClick={() => toggle?.()} key={`h-${title}`} aria-expanded={toggle ? open : undefined}>
      {toggle && (
        <span className="fi-heading-chevron">
          <Icon name={open ? "chevron.down" : "chevron.right"} size={8} weight="bold" />
        </span>
      )}
      <span>{title}</span>
    </button>
  );

  return (
    <div className="fi-library">
      <div className="fi-search">
        <SearchField value={query} onChange={setQuery} prompt="Find an action" />
      </div>
      <div className="fi-scroll">
        <div className="fi-actions">
          {catalog.groups.map((group) => {
            const actions = catalog.actions.filter(
              (a) => a.group === group.id && a.hidden !== true && (needle === "" || a.label.toLowerCase().includes(needle) || (a.hint ?? "").toLowerCase().includes(needle)),
            );
            if (actions.length === 0) return null;
            const open = needle !== "" || !closed.has(group.id);
            return (
              <div key={group.id} className="fi-group">
                {heading(group.label, open, () => {
                  const next = new Set(closed);
                  if (open) next.add(group.id);
                  else next.delete(group.id);
                  setClosed(next);
                })}
                {open && actions.map((a) => <ActionItem key={a.type} label={a.label} symbol={stepSymbol(a.type)} group={a.group} hint={a.hint} make={() => catalog.newStep(a.type)} />)}
              </div>
            );
          })}
          {mine.length > 0 && (
            <div className="fi-group">
              {heading("My actions", true)}
              {mine.map((f) => (
                <ActionItem key={f.id} label={f.name} symbol="arrow.triangle.branch" group="logic" hint="Runs this flow as one step, with its inputs and outputs." make={() => catalog.newStep("call", { flow: f.id })} />
              ))}
            </div>
          )}
          <div className="fi-callout fi-text3 fi-library-hint">Click to add after the selected step, or drag into place.</div>
        </div>
      </div>
    </div>
  );
}

/** One action in the list. A click adds it; it can also be dragged into the steps. */
export function ActionItem({ label, symbol, group, hint, make }: { label: string; symbol: string; group?: string; hint?: string; make: () => Step }) {
  const app = useApp();
  const flows = app.flows;
  const onDragStart = (e: DragEvent) => {
    const token = flows.startDrag({ kind: "add", step: make() });
    e.dataTransfer.setData("text/plain", token);
    e.dataTransfer.effectAllowed = "copyMove";
  };
  return (
    <div
      className="fi-action"
      role="button"
      tabIndex={0}
      title={hint ?? label}
      draggable
      onDragStart={onDragStart}
      onDragEnd={() => flows.cancelDrag()}
      onClick={() => flows.addStep(make())}
      onKeyDown={(e: ReactKeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          flows.addStep(make());
        }
      }}
    >
      <StepIcon symbol={symbol} group={group} />
      <span className="fi-action-label">{label}</span>
      <span className="fi-action-plus">
        <Icon name="plus" size={10} weight="bold" />
      </span>
    </div>
  );
}

// MARK: Step settings

/** A number typed into a field, kept when Return is pressed or the field is left (a TextField with `format: .number`). */
function NumberField({ value, onCommit, width, label }: { value: number; onCommit: (n: number) => void; width: number; label: string }) {
  const [text, setText] = useState<string | undefined>(undefined);
  const commit = () => {
    if (text === undefined) return;
    const n = Number(text.trim().replace(",", "."));
    if (text.trim() !== "" && Number.isFinite(n)) onCommit(n);
    setText(undefined);
  };
  return <Input aria-label={label} value={text ?? String(value)} width={width} onChange={setText} onCommit={commit} onBlur={commit} />;
}

export function StepSettings({ step }: { step: Step }) {
  useStore();
  const app = useApp();
  const flows = app.flows, catalog = flows.catalog;
  const [more, setMore] = useState(false);
  const spec = catalog.spec(step.type);
  if (!spec) {
    return <div className="fi-unknown fi-text2">{`This version of Masq doesn't know the action “${step.type}”.`}</div>;
  }
  const fields = spec.fields.filter((f) => catalog.shows(f, spec, step.p));
  const conditions = (step.branches ?? [])
    .map((b, i) => ({ i, b }))
    .filter(({ b }) => {
      const bs = spec.branches?.find((x) => x.k === b.k);
      return bs !== undefined && (bs.cond === true || bs.match === true);
    });
  return (
    <div className="fi-scroll">
      <ControlSize small>
        <div className="fi-settings">
          <div className="fi-settings-head">
            <StepIcon type={step.type} size={30} />
            <div className="fi-settings-title">
              <div className="fi-settings-label">{spec.label}</div>
              {spec.hint !== undefined && <div className="fi-callout fi-text2">{spec.hint}</div>}
            </div>
          </div>
          {fields.map((f) =>
            f.kind === "bool" ? (
              <Switch
                key={f.key}
                checked={asBool(flows.param(step.id, f.key)) ?? asBool(f.default) ?? false}
                onChange={(on) => flows.setParam(step.id, f.key, on)}
              >
                <Explained title={f.label} hint={f.hint} />
              </Switch>
            ) : (
              <div key={f.key} className="fi-field">
                <div className="fi-text2">{f.label}</div>
                {f.hint !== undefined && <div className="fi-caption fi-text2">{f.hint}</div>}
                <FieldEditor field={f} step={step} />
                {f.key === "y" && asString(step.p.on) === "point" && <PlacePicker step={step} />}
              </div>
            ),
          )}
          {conditions.map(({ i, b }) => (
            <div key={`b${i}`} className="fi-field">
              <div className="fi-text2">{i === 0 && step.type === "if" ? "If" : branchLabels[b.k] ?? b.k}</div>
              {spec.branches?.find((x) => x.k === b.k)?.match === true ? (
                <VarText
                  text={findStep(flows.steps, step.id)?.branches?.[i]?.match ?? ""}
                  onChange={(m) => flows.change(setBranch(flows.steps, step.id, i, (x) => void (x.match = m)), `${step.id}.b${i}`)}
                  vars={flows.vars}
                  placeholder="Value, or a list such as {{ ['a', 'b'] }}"
                />
              ) : (
                <CondEditor
                  value={findStep(flows.steps, step.id)?.branches?.[i]?.cond}
                  onChange={(c) =>
                    flows.change(
                      setBranch(flows.steps, step.id, i, (x) => {
                        if (c === undefined) delete x.cond;
                        else x.cond = c;
                      }),
                      `${step.id}.b${i}`,
                    )
                  }
                />
              )}
            </div>
          ))}
          {step.type === "scrape" && asString(step.p.mode) !== "value" && <ScrapeStepCard step={step} />}
          {fields.length === 0 && conditions.length === 0 && <div className="fi-text2">Nothing to set for this step.</div>}

          <div className="fi-line" />
          <button type="button" className="fi-disclosure" onClick={() => setMore(!more)} aria-expanded={more}>
            <span className="fi-heading-chevron">
              <Icon name={more ? "chevron.down" : "chevron.right"} size={9} weight="bold" />
            </span>
            <span className="fi-medium">Timing, errors and notes</span>
          </button>
          {more && <Extras step={step} spec={spec} flows={flows} />}
          <div className="fi-line" />

          <div className="fi-hstack">
            {canRunFrom(flows.steps, step.id) && (
              <Button icon="play" onClick={() => flows.openRun({ from: step.id })}>
                Run from Here
              </Button>
            )}
            {step.branches !== undefined && (
              <Button onClick={() => flows.change(unwrap(flows.steps, step.id))} title="Remove this block and keep the steps inside it">
                Remove Block, Keep Steps
              </Button>
            )}
          </div>
        </div>
      </ControlSize>
    </div>
  );
}

/** The keys that choose the place the pointer is over. */
const placeKeys = isMac ? "⌘ Command and ⇧ Shift" : "Ctrl and Shift";

/** For a step that acts on a place in the window: choose it in an open browser, by hovering it and pressing
 *  ⌘⇧ (Ctrl+Shift off a Mac), or by clicking it (that click doesn't reach the page). */
function PlacePicker({ step }: { step: Step }) {
  useStore();
  const flows = useApp().flows;
  const [mode, setModeState] = useState<"keys" | "click">(() => (localStorage.getItem("masq.placePick") === "click" ? "click" : "keys"));
  const setMode = (m: "keys" | "click") => {
    localStorage.setItem("masq.placePick", m);
    setModeState(m);
  };
  const open = flows.pickers;
  const choose = async (id: string) => {
    const got = await flows.pickPoint(id, mode);
    if (!got) return;
    flows.setMeta(step.id, "place", (s) => {
      s.p.x = String(got.x);
      s.p.y = String(got.y);
    });
  };
  let action;
  if (flows.picking !== undefined) {
    action = (
      <span className="fi-picking">
        <ProgressView />
        <span>{mode === "keys" ? `Hover the place in the browser, then press ${placeKeys}…` : "Click the place in the browser…"}</span>
        <Button kind="textLink" onClick={() => flows.cancelPick()}>
          Cancel
        </Button>
      </span>
    );
  } else if (open.length === 1) {
    action = (
      <Button kind="textLink" icon="scope" onClick={() => void choose(open[0].id)}>
        {`Choose in ${open[0].name}`}
      </Button>
    );
  } else if (open.length > 1) {
    action = (
      <Menu kind="textLink" icon="scope" items={open.map((p) => ({ label: p.name, action: () => void choose(p.id) }))}>
        Choose in a Browser
      </Menu>
    );
  } else {
    action = (
      <span className="fi-text3" title="Open a profile and go to the page; then you can point at the place there.">
        Open a profile to choose the place there
      </span>
    );
  }
  return (
    <div className="fi-place">
      <Segmented
        aria-label="How to choose the place"
        value={mode}
        onChange={setMode}
        options={[
          { value: "keys", label: "Hover + keys" },
          { value: "click", label: "Hover + click" },
        ]}
      />
      <div className="fi-caption fi-text2">
        {mode === "keys"
          ? `Point at the place in the browser and press ${placeKeys} together. Nothing on the page is pressed.`
          : "Point at the place in the browser and click. The click only marks the place; the page doesn't get it."}
      </div>
      <div>{action}</div>
    </div>
  );
}

/** Swift's `extras`: time limit, what to do on a failure, pauses and the note. */
function Extras({ step, spec, flows }: { step: Step; spec: Action; flows: FlowModel }) {
  const policy: ErrorPolicy = step.on_error ?? { mode: "stop" };
  const wholeStep = spec.timeout === false;
  const limit = flows.draft?.settings.step_timeout ?? 30;
  const id = step.id;
  /** A step's own text setting (note, time limit, pauses): empty removes it. */
  const meta = (merge: string, key: "timeout" | "before" | "after" | "note") => ({
    value: findStep(flows.steps, id)?.[key] ?? "",
    onChange: (text: string) =>
      flows.setMeta(id, merge, (s) => {
        if (text === "") delete s[key];
        else s[key] = text;
      }),
  });
  const inherited = `Do what the flow does (${flows.draft?.settings.on_error === "continue" ? "carry on" : "stop"})`;
  const modes: [string, string][] = [["", inherited], ["stop", "Stop the flow"], ["continue", "Carry on with the next step"], ["retry", "Try again"]];
  const waits: [string, string][] = [["fixed", "steady"], ["grow", "doubling"], ["random", "random"]];
  const editPolicy = (change: (p: ErrorPolicy) => void) =>
    flows.setMeta(id, "err", (s) => {
      if (s.on_error) change(s.on_error);
    });
  return (
    <div className="fi-extras">
      <div className="fi-field">
        <div className="fi-text2">Give up after</div>
        <div className="fi-caption fi-text2">
          {wholeStep ? "Seconds for the whole step. Empty or 0 means no limit." : "Seconds to wait for the page (for an element to appear). 0 looks once without waiting; empty uses the flow's setting."}
        </div>
        <Input aria-label="Give up after" {...meta("timeout", "timeout")} prompt={wholeStep ? "No limit" : textOf(limit)} />
      </div>
      <div className="fi-field">
        <div className="fi-text2">If this step fails</div>
        <Dropdown
          title="If this step fails"
          value={step.on_error?.mode ?? ""}
          onChange={(mode) =>
            flows.setMeta(id, "err", (s) => {
              if (mode === "") delete s.on_error;
              else {
                const p: ErrorPolicy = s.on_error ?? { mode };
                p.mode = mode;
                s.on_error = p;
              }
            })
          }
          current={modes.find((m) => m[0] === (step.on_error?.mode ?? ""))?.[1] ?? inherited}
          options={modes.map(([value, label]) => ({ value, label }))}
        />
        {step.on_error?.mode === "retry" && (
          <div className="fi-hstack fi-retry">
            <NumberField label="Attempts" value={policy.attempts ?? 3} width={52} onCommit={(n) => editPolicy((p) => void (p.attempts = Math.min(50, Math.max(2, Math.round(n)))))} />
            <span>tries,</span>
            <NumberField label="Seconds between tries" value={policy.delay ?? 1} width={52} onCommit={(d) => editPolicy((p) => void (p.delay = Math.max(0, d)))} />
            <span>s apart,</span>
            <Dropdown
              title="How the wait changes"
              value={policy.backoff ?? "fixed"}
              onChange={(b) => editPolicy((p) => void (p.backoff = b))}
              current={waits.find((w) => w[0] === (policy.backoff ?? "fixed"))?.[1] ?? "steady"}
              options={waits.map(([value, label]) => ({ value, label }))}
            />
          </div>
        )}
      </div>
      <div className="fi-pauses">
        <div className="fi-field">
          <div className="fi-text2">Pause before</div>
          <Input aria-label="Pause before" {...meta("before", "before")} prompt="e.g. 1-3" />
        </div>
        <div className="fi-field">
          <div className="fi-text2">Pause after</div>
          <Input aria-label="Pause after" {...meta("after", "after")} prompt="seconds" />
        </div>
      </div>
      <div className="fi-field">
        <div className="fi-text2">Note</div>
        <Input aria-label="Note" {...meta("note", "note")} prompt="Shown next to the step" />
      </div>
    </div>
  );
}

/** A Scraper step that scrapes rows: what its setup does, and the button to the whole setup. */
export function ScrapeStepCard({ step }: { step: Step }) {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const s = stepScraperSpec(step);
  const named = s.fields.filter((f) => f.name !== "");
  const how: Record<string, string> = { click: "Press Next", more: "Press Load more", scroll: "Scroll as more loads" };
  const lines: [string, string][] = (
    [
      ["Collects", s.collect === "page" ? "Whole pages" : named.length === 0 ? "No fields yet" : named.slice(0, 4).map((f) => f.name).join(", ") + (named.length > 4 ? ` and ${named.length - 4} more` : "")],
      ["Each item", s.collect === "page" ? "" : s.items === "" ? "One row per page" : s.items],
      ["More pages", how[s.next.how] ?? ""],
      ["Item pages", s.follow.field === "" ? "" : `Opens ${s.follow.field}`],
      ["Follows links", s.crawl.on ? `${s.crawl.depth === 0 ? 2 : s.crawl.depth} deep` : ""],
      ["Files", s.output.save ? formatNames(s.output.formats) : "None: the rows stay in the variable"],
    ] as [string, string][]
  ).filter((l) => l[1] !== "");
  const problems = flows.problems.filter((p) => p.step === step.id);
  return (
    <div className="fi-scrapecard">
      <div className="fi-scrapegrid fi-callout">
        {lines.map(([k, v]) => (
          <div key={k} className="fi-scrapegrid-row">
            <span className="fi-text2">{k}</span>
            <span className="fi-scrapegrid-value selectable" title={v}>
              {v}
            </span>
          </div>
        ))}
      </div>
      {problems[0] && <InlineNotice tone="caution" text={problems[0].message} />}
      <div>
        <Button icon="slider.horizontal.3" onClick={() => flows.setUpScraper(step.id)} title="Items and fields, next pages, each item's page, links across the site, files and pace, with picking on the page and a preview">
          Set Up Scraper…
        </Button>
      </div>
    </div>
  );
}

/** The key that goes with a letter for Select All, Copy and Paste on this computer, as a step writes it. */
const commandKey = isMac ? "Meta" : "Control";
/** The keys the Keys field offers as buttons; the command key is drawn as ⌘ on a Mac and Ctrl elsewhere. */
const keyButtons = ["Enter", "Tab", "Escape", "Backspace", "ArrowDown", `${commandKey}+A`, `${commandKey}+C`, `${commandKey}+V`];

/** One setting of a step, edited the way its kind calls for. */
export function FieldEditor({ field, step }: { field: Field; step: Step }) {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const value = flows.param(step.id, field.key);
  const setValue = (v: JSONValue | undefined) => flows.setParam(step.id, field.key, v);
  const called = step.type === "call" ? flows.flows.find((f) => f.id === asString(step.p.flow)) : undefined;
  switch (field.kind) {
    case "choice":
      return <ChoiceDropdown title={field.label} value={textOf(value ?? field.default)} onChange={(v) => setValue(v)} choices={field.options ?? []} />;
    case "choices": {
      const on = (asArray(value) ?? []).map(asString).filter((s): s is string => s !== undefined);
      return (
        <div className="fi-flow fi-flow-6">
          {(field.options ?? []).map((o) => (
            <Chip key={o.value} checked={on.includes(o.value)} onChange={(add) => setValue(add ? [...on, o.value] : on.filter((x) => x !== o.value))}>
              {o.label}
            </Chip>
          ))}
        </div>
      );
    }
    case "target":
      return <TargetEditor value={value} onChange={setValue} />;
    case "image":
      return <PictureEditor value={value} onChange={setValue} />;
    case "block": {
      const named = blocks(flows.steps);
      const chosen = textOf(value).trim();
      return (
        <div className="fi-field fi-gap4">
          <Dropdown
            title={field.label}
            value={chosen}
            onChange={(v) => setValue(v)}
            current={chosen === "" ? "Choose a block" : named.some((b) => b.name === chosen) ? chosen : `${chosen} (not in this flow)`}
            options={[{ value: "", label: "Choose a block" }, ...named.map((b) => ({ value: b.name, label: b.name }))]}
          />
          {named.length === 0 && (
            <div className="fi-caption fi-text2">This flow has no blocks yet. Add a Block from Conditions and loops, give it a name, and put steps in it.</div>
          )}
        </div>
      );
    }
    case "ai":
      return (
        <AiChooser
          label={field.label}
          value={textOf(value)}
          onChange={(v) => setValue(v === "" ? undefined : v)}
          where="step"
          flowChoice={flows.draft?.settings.ai ?? ""}
        />
      );
    case "proxy":
      return <ProxyChooser label={field.label} value={textOf(value)} onChange={(v) => setValue(v)} />;
    case "country":
      return <CountryField label={field.label} value={textOf(value)} onChange={(v) => setValue(v)} vars={flows.vars} placeholder={field.placeholder ?? ""} />;
    case "cond":
      return <CondEditor value={value} onChange={setValue} />;
    case "var":
      return (
        <div className="fi-hstack fi-gap4">
          <Input
            aria-label={field.label}
            className="fi-grow"
            mono
            value={textOf(value)}
            onChange={(t) => setValue(t.replace(/[^A-Za-z0-9_]/g, "_"))}
            prompt={field.placeholder ?? "name"}
          />
          <IconMenu
            symbol="chevron.down"
            help="Use a variable the flow already has"
            items={flows.vars.filter((n) => !n.includes(".") && n !== "globals").map((name) => ({ label: name, action: () => setValue(name) }))}
          />
        </div>
      );
    case "flow":
      return (
        <Dropdown
          title={field.label}
          value={textOf(value)}
          onChange={(v) => setValue(v)}
          current={flows.flows.find((f) => f.id === asString(value))?.name ?? "Choose a flow"}
          options={[{ value: "", label: "Choose a flow" }, ...flows.flows.filter((f) => f.id !== "").map((f) => ({ value: f.id, label: f.name }))]}
        />
      );
    case "map": {
      const block = step.type === "run_block" ? blocks(flows.steps).find((b) => b.name === textOf(step.p.block).trim()) : undefined;
      return (
        <Pairs value={value} onChange={setValue} keyLabel="Name" valueLabel="Value" fixed={field.key === "args" ? (called !== undefined ? called.inputs : block?.inputs) : undefined} />
      );
    }
    case "vars":
      return <Pairs value={value} onChange={setValue} keyLabel="Output" valueLabel="Save into variable" fixed={called?.outputs} plain />;
    case "code":
      return <TextArea className="fi-code" aria-label={field.label} mono minHeight={110} value={textOf(value)} onChange={(t) => setValue(t)} />;
    case "columns":
      return <Columns value={value} onChange={setValue} />;
    case "file":
    case "files":
      return <Files field={field} value={value} onChange={setValue} />;
    case "keys":
      return (
        <div className="fi-field">
          <Input aria-label={field.label} mono value={textOf(value)} onChange={(t) => setValue(t)} prompt={(field.placeholder ?? "").replaceAll("Meta+", `${commandKey}+`)} />
          <div className="fi-flow fi-flow-5">
            {keyButtons.map((key) => (
              <Button
                key={key}
                small
                onClick={() => {
                  const now = textOf(flows.param(step.id, field.key)).trim();
                  setValue(now === "" ? key : `${now}, ${key}`);
                }}
              >
                {isMac ? key.replaceAll("Meta", "⌘") : key.replaceAll("Control", "Ctrl")}
              </Button>
            ))}
          </div>
        </div>
      );
    default:
      return <VarText text={textOf(value)} onChange={(t) => setValue(t)} vars={flows.vars} placeholder={field.placeholder ?? ""} long={field.long === true} />;
  }
}

/** A proxy from Proxies, by its id: shown by its name or where it is, never its login. */
function ProxyChooser({ label, value, onChange }: { label: string; value: string; onChange: (id: string) => void }) {
  useStore();
  const app = useApp();
  useEffect(() => {
    if (app.proxyPool.length === 0) void app.loadProxyPool().catch(() => undefined);
  }, [app]);
  const name = (p: { name: string; address: string; check?: { country?: string | null } | null }) => {
    const where = p.name.trim() !== "" ? p.name.trim() : (proxyLabel(p.address)?.host ?? "Proxy");
    const country = p.check?.country;
    return country ? `${where} · ${country}` : where;
  };
  const chosen = app.proxyPool.find((p) => p.id === value);
  return (
    <div className="fi-field fi-gap4">
      <Dropdown
        title={label}
        value={value}
        onChange={onChange}
        current={value === "" ? "Choose a proxy" : chosen ? name(chosen) : "A proxy no longer in your list"}
        options={[{ value: "", label: "Choose a proxy" }, ...app.proxyPool.map((p) => ({ value: p.id, label: name(p) }))]}
      />
      {app.proxyPool.length === 0 && <div className="fi-caption fi-text2">Your proxy list is empty. Add proxies under Proxies first.</div>}
    </div>
  );
}

/** A country for Mobilerun, by its two letters: typed (or from a variable), or picked from Mobilerun's list. */
function CountryField({ label, value, onChange, vars, placeholder }: { label: string; value: string; onChange: (v: string) => void; vars: string[]; placeholder: string }) {
  useStore();
  const app = useApp();
  const phones = app.phones;
  const countries = phones.countries ?? [];
  const known = countries.find((c) => c.code.toLowerCase() === value.trim().toLowerCase());
  return (
    <div className="fi-field fi-gap4">
      <div className="fi-hstack fi-gap4">
        <div className="fi-grow">
          <VarText text={value} onChange={onChange} vars={vars} placeholder={placeholder} />
        </div>
        <IconMenu
          symbol="globe"
          help={`Choose the ${label.toLowerCase()} from Mobilerun's list`}
          items={() => {
            void phones.loadCountries();
            return countries.length === 0
              ? [{ label: "Loading Mobilerun's countries… (add your Mobilerun key in Settings if this stays empty)", disabled: true, action: () => undefined }]
              : countries.map((c) => ({ label: `${c.name} (${c.code.toUpperCase()})`, action: () => onChange(c.code.toUpperCase()) }));
          }}
        />
      </div>
      {known && <div className="fi-caption fi-text2">{known.name}</div>}
    </div>
  );
}

/** A small picture that opens a menu. */
export function IconMenu({ symbol, help, items }: { symbol: string; help: string; items: MenuEntry[] | (() => MenuEntry[]) }) {
  return <Menu kind="plain" className="fi-iconmenu" icon={symbol} title={help} aria-label={help} items={items} />;
}

/** Text that may hold `{{ variables }}`, with a button to drop one in at the cursor. */
export function VarText({
  text,
  onChange,
  vars,
  placeholder = "",
  long = false,
  mono = false,
}: {
  text: string;
  onChange: (text: string) => void;
  vars: string[];
  placeholder?: string;
  long?: boolean;
  mono?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  /** Where the cursor was last (kept when the field loses the keyboard to the menu). */
  const selection = useRef<{ start: number; end: number } | null>(null);
  const remember = () => {
    const el = long ? area.current : input.current;
    if (el && el.selectionStart !== null && el.selectionEnd !== null) selection.current = { start: el.selectionStart, end: el.selectionEnd };
  };
  const insert = (name: string) => {
    const token = `{{ ${name} }}`;
    const sel = selection.current;
    if (sel && sel.end <= text.length) {
      onChange(text.slice(0, sel.start) + token + text.slice(sel.end));
      selection.current = { start: sel.start + token.length, end: sel.start + token.length };
    } else {
      onChange(text + token);
    }
  };
  // 3 to 10 lines, growing with what is typed (`axis: .vertical`, `lineLimit(3...10)`).
  useLayoutEffect(() => {
    const el = area.current;
    if (!long || !el || !el.parentElement) return;
    const box = el.parentElement;
    box.style.height = "auto";
    el.style.height = "auto";
    const lines = Math.min(10 * 17, Math.max(3 * 17, el.scrollHeight));
    el.style.height = `${lines}px`;
    box.style.height = `${lines + 10}px`;
  }, [text, long]);
  const items = (): MenuEntry[] =>
    vars.length === 0
      ? [{ label: "No variables yet. Add one on the Variables tab, or save a value with a Read step.", action: () => {}, disabled: true }]
      : vars.map((name) => ({ label: name, action: () => insert(name) }));
  return (
    <div className={long ? "fi-vartext fi-vartext-long" : "fi-vartext"}>
      {long ? (
        <TextArea
          ref={area}
          className="fi-grow"
          aria-label="Value"
          mono={mono}
          value={text}
          onChange={onChange}
          placeholder={placeholder}
          onSelect={remember}
          onKeyUp={remember}
          onBlur={remember}
          minHeight={0}
        />
      ) : (
        <Input
          ref={input}
          className="fi-grow"
          aria-label="Value"
          mono={mono}
          value={text}
          onChange={onChange}
          prompt={placeholder}
          onSelect={remember}
          onKeyUp={remember}
          onBlur={remember}
        />
      )}
      <IconMenu symbol="curlybraces" help="Insert a variable" items={items} />
    </div>
  );
}

/** How a step finds its element: ways to find it, tried in order. */
export function TargetEditor({ value, onChange }: { value: JSONValue | undefined; onChange: (v: JSONValue | undefined) => void }) {
  useStore();
  const app = useApp();
  const flows = app.flows;
  /** What the last Test found; gone as soon as the element is described differently. */
  const [tested, setTested] = useState<ElementTest | undefined>(undefined);
  const [testing, setTesting] = useState(false);
  const isText = asString(value) !== undefined;
  const target = new Target(value);
  // (Which of a picture's look-alikes is meant doesn't count: that is chosen in the Test's own result.)
  const byKey = isText ? "" : jsonText(target.by.map((way) => (isJSONObject(way.image) ? { ...way, image: { ...way.image, nth: undefined } } : way)));
  const frameKey = isText ? undefined : target.frame;
  useEffect(() => setTested(undefined), [byKey, frameKey]);
  // The ways shown now: a test that answers after they were edited isn't about them (its matches would be numbered
  // onto other ways).
  const shownWays = useRef("");
  shownWays.current = `${byKey}\n${frameKey}`;
  // A pick lands in the target as it is when the click comes, not as it was when the pick started.
  const later = useLater({ value, onChange });
  // Each way keeps its key while others are removed, so a picture taken for it lands in it, or nowhere once removed.
  const wayKeys = useRef(new StableKeys()).current;

  if (isText) {
    return (
      <div className="fi-field">
        <VarText text={textOf(value)} onChange={(t) => onChange(t)} vars={flows.vars} placeholder="{{ item }}" mono />
        <div>
          <Button kind="textLink" onClick={() => onChange(new Target().json)}>
            Describe the element instead
          </Button>
        </div>
      </div>
    );
  }

  const set = (change: (t: Target) => void) => {
    const t = new Target(value);
    change(t);
    onChange(t.json);
  };
  const setWay = (i: number, way: JSONObject) =>
    set((t) => {
      const by = t.by;
      by[i] = way;
      t.by = by;
    });
  const removeWay = (i: number) => {
    wayKeys.remove(i);
    set((t) => {
      const by = t.by;
      by.splice(i, 1);
      t.by = by;
    });
  };

  /** Looking for the element in an open browser, before any run: is it there, and is it the only one? */
  const test = () => {
    const open = flows.openProfiles;
    const look = (id: string) => {
      setTesting(true);
      const asked = shownWays.current;
      void flows.testElement(target.json, id).then((got) => {
        if (shownWays.current === asked) setTested(got);
        setTesting(false);
      });
    };
    if (testing) return <ProgressView />;
    if (open.length === 1) {
      return (
        <Button kind="textLink" icon="checkmark.circle" onClick={() => look(open[0].id)} title={`Looks for this element on the page open in ${open[0].name} and outlines it there. Nothing is clicked.`}>
          {`Test in ${open[0].name}`}
        </Button>
      );
    }
    if (open.length > 1) {
      return (
        <Menu kind="textLink" icon="checkmark.circle" items={open.map((p) => ({ label: p.name, action: () => look(p.id) }))}>
          Test in a Browser
        </Menu>
      );
    }
    return null;
  };

  /** Picking by clicking the element in an open browser. */
  const pick = () => {
    const open = flows.pickers;
    const choose = async (id: string) => {
      const r = await later.pick(() => flows.pickElement(id));
      if (r === undefined) return;
      const { got, now } = r;
      // A picture the target has now stays as the backup.
      const kept: JSONObject[] = new Target(now.value).pictures.map((p) => ({ image: p.picture.json }));
      const t = new Target(got);
      if (isJSONObject(got)) t.by = [...t.by, ...kept];
      now.onChange(isJSONObject(got) ? t.json : got);
    };
    if (flows.picking !== undefined) {
      return (
        <span className="fi-picking">
          <ProgressView />
          <span>Click the element in the browser…</span>
          <Button kind="textLink" onClick={() => flows.cancelPick()}>
            Cancel
          </Button>
        </span>
      );
    }
    if (open.length === 1) {
      return (
        <Button kind="textLink" icon="scope" onClick={() => void choose(open[0].id)}>
          {`Pick in ${open[0].name}`}
        </Button>
      );
    }
    if (open.length > 1) {
      return (
        <Menu kind="textLink" icon="scope" items={open.map((p) => ({ label: p.name, action: () => void choose(p.id) }))}>
          Pick in a Browser
        </Menu>
      );
    }
    return (
      <span className="fi-text3" title="Open a profile and go to the page; then you can click the element there.">
        Open a profile to pick by clicking
      </span>
    );
  };

  const by = target.by;
  const keys = wayKeys.sync(by.length);
  const frame = target.frame;
  return (
    <div className="fi-target">
      {by.map((cand, i) => {
        const kind = Target.kind(cand);
        if (kind === "image") {
          return (
            <div key={keys[i]} className="fi-target-picture">
              <div className="fi-callout fi-medium">{by.length > 1 ? `Way ${i + 1}: its picture on the screen` : "Its picture on the screen"}</div>
              <PictureEditor
                value={cand.image}
                onChange={(v) => setWay(i, { ...cand, image: v ?? {} })}
                onRemove={by.length > 1 ? () => removeWay(i) : undefined}
                seekChoice
              />
            </div>
          );
        }
        return (
          <div key={keys[i]} className="fi-hstack fi-gap4">
            <Dropdown
              title="Find it by"
              value={kind}
              onChange={(k) => {
                const text = Target.text(cand);
                setWay(i, k === "role" ? { role: "button", name: text } : { [k]: text });
              }}
              current={Target.kinds.find((x) => x.key === kind)?.label ?? kind}
              options={Target.kinds.map((x) => ({ value: x.key, label: x.label }))}
              width={118}
            />
            {kind === "role" && <Input aria-label="Role" value={textOf(cand.role)} onChange={(r) => setWay(i, { ...cand, role: r })} prompt="button" width={76} boxStyle={{ flexShrink: 0 }} />}
            <Input
              aria-label="Value"
              className="fi-grow"
              mono={kind === "css" || kind === "xpath"}
              value={Target.text(cand)}
              onChange={(v) => setWay(i, { ...cand, [kind === "role" ? "name" : kind]: v })}
              prompt={kind === "css" ? "#buy, .card button" : "Sign in"}
            />
            {by.length > 1 && <Button kind="icon" icon="minus.circle" aria-label="Remove this way" title="Remove this way" onClick={() => removeWay(i)} />}
          </div>
        );
      })}
      {by.length > 1 && (
        <div className="fi-caption fi-text2">
          {target.pictures.length === 0
            ? "Tried in this order. The first that finds exactly one visible element is used."
            : "Tried in this order. A picture is a backup: it is looked for only when the ways that name the element find nothing, and only by steps that point and press."}
        </div>
      )}
      <div className="fi-flow fi-flow-links fi-callout">
        {pick()}
        {test()}
        <Button
          kind="textLink"
          onClick={() => {
            wayKeys.add();
            set((t) => void (t.by = [...t.by, { css: "" }]));
          }}
        >
          Add another way
        </Button>
        {target.pictures.length === 0 && (
          <Button
            kind="textLink"
            title="A picture of the element, looked for on the screen when the other ways find nothing (the page changed, or it has no stable name)."
            onClick={() =>
              set((t) => {
                t.by = [...t.by.filter((c) => !(Target.kind(c) !== "image" && Target.kind(c) !== "role" && Target.text(c).trim() === "")), { image: {} }];
              })
            }
          >
            Add a Picture
          </Button>
        )}
        <Button kind="textLink" onClick={() => set((t) => void (t.frame = frame !== undefined ? undefined : ""))}>
          {frame !== undefined ? "Not in a frame" : "It's inside a frame"}
        </Button>
        <Button kind="textLink" onClick={() => onChange("{{ item }}")}>
          Use a variable
        </Button>
      </div>
      {tested && (
        <>
          <TestVerdict test={tested} />
          <MatchChooser
            test={tested}
            choose={(n) => {
              const way = tested.way;
              if (way == null || way < 1 || way > by.length || by[way - 1].image === undefined) return;
              set((t) => {
                const list = t.by;
                const p = new StepPicture(list[way - 1].image);
                p.nth = n;
                list[way - 1] = { ...list[way - 1], image: p.json };
                t.by = list;
              });
              setTested({ ...tested, chosen: n });
            }}
          />
        </>
      )}
      {frame !== undefined && (
        <Input aria-label="Frame" value={frame} onChange={(f) => set((t) => void (t.frame = f))} prompt="Part of the frame's address, e.g. checkout.example.com" />
      )}
      <Input aria-label="Name" value={target.name ?? ""} onChange={(n) => set((t) => void (t.name = n))} prompt="What to call it in the list (optional)" />
    </div>
  );
}

/** One or more conditions, all or any of which must hold. */
export function CondEditor({ value, onChange }: { value: JSONValue | undefined; onChange: (v: JSONValue | undefined) => void }) {
  useStore();
  const app = useApp();
  const flows = app.flows, ops = flows.catalog.operators;
  const cond = new Cond(value);
  // Each row keeps its key while others are removed, so a pick for a row's element lands in that row, or nowhere
  // once it is removed.
  const rowKeys = useRef(new StableKeys()).current;
  const keys = rowKeys.sync(cond.rows.length);
  const kindOf = (row: CondRow) => (row.op === "expr" ? "expr" : ops.isElement(row.op) ? "element" : ops.isPage(row.op) ? "page" : "value");
  const setRow = (i: number, row: JSONValue) => {
    const c = new Cond(value);
    const rows = c.rows;
    rows[i] = row;
    c.rows = rows;
    onChange(c.json);
  };
  const kinds: [string, string][] = [["value", "A value"], ["element", "An element"], ["page", "The page"], ["expr", "Expression"]];
  return (
    <div className="fi-cond">
      {cond.rows.map((raw, i) => {
        const remove = cond.rows.length > 1 && (
          <Button
            kind="icon"
            icon="minus.circle"
            aria-label="Remove this condition"
            title="Remove this condition"
            onClick={() => {
              rowKeys.remove(i);
              const c = new Cond(value);
              const rows = c.rows;
              rows.splice(i, 1);
              c.rows = rows;
              onChange(c.json);
            }}
          />
        );
        // A group, which the AI or an import can write: read here, so what decides the step isn't hidden.
        if (member(raw, "rows") !== undefined) {
          return (
            <div key={keys[i]} className="fi-cond-row">
              <div className="fi-hstack fi-gap4">
                <div className="fi-grow fi-callout">{`${new CondRow(raw).not ? "not " : ""}(${flows.catalog.condText(raw)})`}</div>
                {remove}
              </div>
            </div>
          );
        }
        const row = new CondRow(raw), kind = kindOf(row);
        const edit = (change: (r: CondRow) => void) => {
          const r = new CondRow(raw);
          change(r);
          setRow(i, r.json);
        };
        return (
          <div key={keys[i]} className="fi-cond-row">
            <div className="fi-hstack fi-gap4">
              <Dropdown
                title="What to check"
                value={kind}
                onChange={(k) =>
                  setRow(i, k === "element" ? { target: new Target().json, op: "exists" } : k === "page" ? { op: "url_contains", right: "" } : k === "expr" ? { left: "", op: "expr" } : CondRow.blank)
                }
                current={kinds.find((x) => x[0] === kind)?.[1] ?? kind}
                options={kinds.map(([v, l]) => ({ value: v, label: l }))}
                width={108}
              />
              {kind !== "expr" && (
                <ChoiceDropdown title="Comparison" value={row.op} onChange={(op) => edit((r) => void (r.op = op))} choices={kind === "element" ? ops.element : kind === "page" ? ops.page : ops.value} />
              )}
              <Chip checked={row.not} onChange={(n) => edit((r) => void (r.not = n))} title={row.not ? "Stop reversing this" : "Reverse this (not)"}>
                not
              </Chip>
              {remove}
            </div>
            {kind === "element" && <TargetEditor value={row.target} onChange={(t) => edit((r) => void (r.target = t))} />}
            {(kind === "value" || kind === "expr") && (
              <VarText
                text={row.left}
                onChange={(v) => edit((r) => void (r.left = v))}
                vars={flows.vars}
                placeholder={kind === "expr" ? "count > 3 and status == 'ok'" : "{{ variable }}"}
                mono={kind === "expr"}
              />
            )}
            {kind !== "expr" && !ops.unary.includes(row.op) && (
              <VarText
                text={row.right}
                onChange={(v) => edit((r) => void (r.right = v))}
                vars={flows.vars}
                placeholder={kind === "page" ? "Text or part of the address" : "Value to compare with"}
              />
            )}
          </div>
        );
      })}
      <div className="fi-hstack fi-callout">
        <Button
          kind="textLink"
          icon="plus"
          onClick={() => {
            rowKeys.add();
            const c = new Cond(value);
            c.rows = [...c.rows, CondRow.blank];
            onChange(c.json);
          }}
        >
          Add a Condition
        </Button>
        {cond.rows.length > 1 && (
          <Dropdown
            title="How conditions combine"
            value={cond.any}
            onChange={(a) => {
              const c = new Cond(value);
              c.any = a;
              onChange(c.json);
            }}
            current={cond.any ? "Any one is enough" : "All must be true"}
            options={[{ value: false, label: "All must be true" }, { value: true, label: "Any one is enough" }]}
          />
        )}
      </div>
    </div>
  );
}

/** Names and values: request headers, a called flow's inputs, where its outputs go. */
export function Pairs({
  value,
  onChange,
  keyLabel,
  valueLabel,
  fixed,
  plain = false,
}: {
  value: JSONValue | undefined;
  onChange: (v: JSONValue | undefined) => void;
  keyLabel: string;
  valueLabel: string;
  /** The names are given (a called flow's inputs) and can't be changed. */
  fixed?: string[];
  /** Values are plain names, with no variables to insert. */
  plain?: boolean;
}) {
  useStore();
  const app = useApp();
  /** A name typed that another row already has (two rows can't share one). */
  const [clash, setClash] = useState<string | undefined>(undefined);
  /** A clashing name, kept in its row as typed (not stored) so typing can go on through it: "Accept" on the way to
   *  "Accept-Language" when an Accept row is there. Leaving the field puts back what is stored. */
  const [typing, setTyping] = useState<{ row: number; key: string } | undefined>(undefined);
  const have = asObject(value) ?? {};
  type Pair = { key: string; value: JSONValue };
  const entries = (o: JSONObject): Pair[] => Object.entries(o).map(([key, v]) => ({ key, value: v }));
  // A given name left empty isn't stored: the flow it runs then uses that input's default (and says when it has none).
  const stored = (pairs: Pair[]): JSONObject => {
    const out: JSONObject = {};
    for (const p of pairs) if (fixed === undefined || textOf(p.value) !== "") out[p.key] = p.value;
    return out;
  };
  // The rows in the order they were made. What is stored can't keep it (a name that looks like a number, "1", goes
  // first in it whatever row it was typed in, and the row would jump away under the typing), so the order is kept
  // here for as long as these rows are what is stored; after an undo or another step, what is stored shows as it is.
  const [rows, setRows] = useState<Pair[]>(() => entries(have));
  const all: Pair[] = fixed ? fixed.map((k) => ({ key: k, value: have[k] ?? "" })) : jsonText(stored(rows)) === jsonText(have) ? rows : entries(have);
  const write = (pairs: Pair[]) => {
    setRows(pairs);
    onChange(stored(pairs));
  };
  return (
    <div className="fi-pairs">
      {all.map((pair, i) => {
        const setText = (v: string) => write(all.map((p, j) => (j === i ? { key: p.key, value: v } : p)));
        return (
          <div key={i} className="fi-hstack fi-gap4">
            {fixed !== undefined ? (
              <span className="fi-pair-key mono" title={pair.key}>
                {pair.key}
              </span>
            ) : (
              <Input
                aria-label={keyLabel}
                mono
                width={104}
                value={typing?.row === i ? typing.key : pair.key}
                prompt={keyLabel}
                onChange={(k) => {
                  if (k !== "" && all.some((p, j) => j !== i && p.key === k)) {
                    setClash(k);
                    setTyping({ row: i, key: k });
                    return;
                  }
                  setClash(undefined);
                  setTyping(undefined);
                  write(all.map((p, j) => (j === i ? { key: k, value: p.value } : p)));
                }}
                onBlur={() => setTyping(undefined)}
              />
            )}
            {plain ? (
              <Input aria-label={valueLabel} className="fi-grow" mono value={textOf(pair.value)} prompt={valueLabel} onChange={setText} />
            ) : (
              <div className="fi-grow">
                <VarText text={textOf(pair.value)} onChange={setText} vars={app.flows.vars} placeholder={valueLabel} />
              </div>
            )}
            {fixed === undefined && (
              <Button
                kind="icon"
                icon="minus.circle"
                aria-label="Remove"
                title="Remove"
                onClick={() => {
                  setTyping(undefined);
                  setClash(undefined);
                  write(all.filter((_, j) => j !== i));
                }}
              />
            )}
          </div>
        );
      })}
      {fixed === undefined && (
        <div className="fi-callout">
          <Button kind="textLink" icon="plus" disabled={all.some((p) => p.key === "")} onClick={() => write([...all, { key: "", value: "" }])}>
            Add
          </Button>
        </div>
      )}
      {fixed !== undefined && fixed.length === 0 && <div className="fi-callout fi-text2">That flow has none.</div>}
      {clash !== undefined && <div className="fi-callout fi-warn">{`There is already a row called ${clash}.`}</div>}
    </div>
  );
}

/** The columns a Read table step takes from each row. */
export function Columns({ value, onChange }: { value: JSONValue | undefined; onChange: (v: JSONValue | undefined) => void }) {
  const cols = (asArray(value) ?? []).filter(isJSONObject);
  const write = (next: JSONObject[]) => onChange(next);
  const cell = (i: number, key: string) => ({
    value: textOf(cols[i][key]),
    onChange: (v: string) => {
      const next = cols.map((c) => ({ ...c }));
      next[i][key] = v;
      if (key === "attr") next[i].what = v === "" ? "text" : "attr";
      write(next);
    },
  });
  return (
    <div className="fi-pairs">
      {cols.map((_, i) => (
        <div key={i} className="fi-hstack fi-gap4">
          <Input aria-label="Column name" width={84} prompt="name" {...cell(i, "name")} />
          <Input aria-label="Selector inside the row" className="fi-grow" mono prompt=".price (inside the row)" {...cell(i, "selector")} />
          <Input aria-label="Attribute, or empty for its text" mono width={70} prompt="text" {...cell(i, "attr")} />
          <Button kind="icon" icon="minus.circle" aria-label="Remove column" title="Remove column" onClick={() => write(cols.filter((__, j) => j !== i))} />
        </div>
      ))}
      <div className="fi-callout">
        <Button kind="textLink" icon="plus" onClick={() => write([...cols, { name: "", selector: "" }])}>
          Add a Column
        </Button>
      </div>
    </div>
  );
}

/** An example path for a file field, as this computer writes paths. */
const examplePath = isMac ? "/Users/you/Documents/file.csv" : platform === "windows" ? "C:\\Users\\you\\Documents\\file.csv" : "/home/you/Documents/file.csv";

/** A file or folder on this computer, typed in or chosen. */
export function Files({ field, value, onChange }: { field: Field; value: JSONValue | undefined; onChange: (v: JSONValue | undefined) => void }) {
  useStore();
  const app = useApp();
  const many = field.kind === "files";
  const one = asString(value);
  const list: string[] = many ? (asArray(value)?.map(asString).filter((s): s is string => s !== undefined) ?? (one !== undefined ? [one] : [])) : [];
  const choose = () =>
    app.run(async () => {
      if (field.save === true) {
        const path = await askSavePath("");
        if (path) onChange(path);
      } else {
        const got = await askOpenPaths({ folders: field.folder === true, many });
        if (got.length === 0) return;
        onChange(many ? [...list, ...got] : got[0]);
      }
    });
  return (
    <div className="fi-field">
      {many ? (
        list.map((path, i) => (
          <div key={i} className="fi-hstack">
            <span className="fi-path mono selectable" title={path}>
              {/* Its own left-to-right run: the box is right-to-left only so a long path is cut at its start. */}
              <bdi dir="ltr">{path}</bdi>
            </span>
            <span className="fi-grow" />
            <Button kind="icon" icon="minus.circle" aria-label="Remove" title="Remove" onClick={() => onChange(list.filter((_, j) => j !== i))} />
          </div>
        ))
      ) : (
        <VarText text={textOf(value)} onChange={(t) => onChange(t)} vars={app.flows.vars} placeholder={examplePath} mono />
      )}
      <div>
        <Button onClick={() => void choose()}>{many ? "Add Files…" : field.folder === true ? "Choose Folder…" : "Choose…"}</Button>
      </div>
    </div>
  );
}

