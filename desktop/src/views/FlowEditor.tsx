// Port of MasqUI/FlowEditor.swift: the Automations side of the window: the table of flows, and one flow open with its
// steps (a numbered, nested list to select, drag, collapse and right-click), its other tabs and the Save bar.
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import type { FlowModel, FlowTab } from "../app/FlowModel";
import { Catalog, Target } from "../kit/catalog";
import { StepPicture } from "../kit/picture";
import { addBranch, canRunFrom, inner, removeBranch, rowId, stepIsDisabled, unwrap, update as updateStep, walk, type Flow, type Row, type Step } from "../kit/flowTree";
import { errorText, plural, timeAgo, whenText } from "../kit/format";
import type { FlowVersionSummary, TrashedFlowSummary } from "../kit/models";
import { textOf } from "../kit/json";
import { flowIsScraper } from "../kit/scraper";
import { flowIsSearchBoost } from "../kit/searchBoost";
import { isCommandKey, quietMenu, shortcut, swallowSecondClick } from "../native";
import {
  Alert, BackButton, Button, ControlSize, EmptyState, Icon, InlineNotice, Input, Menu, Paint, Pill, SaveBar, Sheet, SheetLayout, Spacer, TabStrip, TopBar, hexColor,
  useContextMenu, type MenuEntry,
} from "../ui";
import { FlowAI } from "./FlowAI";
import { HealthTab } from "./FlowHealth";
import { FlowInspector } from "./FlowInspector";
import { FlowDataTab, RecordSheet, RunLog, RunSheet, RunStrip, RunsTab, ScheduleTab, VariablesTab } from "./FlowRun";
import { PhoneRecordPanel } from "./PhoneLive";
import { ScraperEditor, ScrapersPage, ScraperStepSheet } from "./ScraperEditor";
import { SearchBoostEditor, SearchBoostPage } from "./SearchBoost";
import { pictureImage } from "./FlowPicture";
import "./FlowEditor.css";
import { ProgressView } from "../ui";

const groupSymbols: Record<string, string> = {
  browser: "globe", mouse: "cursorarrow.click", human: "person", keyboard: "keyboard", wait: "clock", read: "text.viewfinder", data: "curlybraces",
  files: "doc.text", web: "paperplane", site: "tray.full", logic: "arrow.triangle.branch", errors: "exclamationmark.shield", custom: "wrench.and.screwdriver", phone: "iphone",
  ai: "wand.and.stars", accounts: "person.badge.plus", profile: "fingerprint",
};
const typeSymbols: Record<string, string> = {
  loop: "repeat", js: "chevron.left.forwardslash.chevron.right", breakpoint: "ladybug", store: "cylinder", recall: "cylinder",
  browse: "eyeglasses", social: "person.2", mouse_move: "cursorarrow.motionlines", consent: "checkmark.shield", captcha: "person.badge.shield.checkmark", bot_checks: "shield.slash",
  close_browser: "xmark.rectangle", sometimes: "dice", one_of: "shuffle",
  new_seed: "fingerprint", set_proxy: "network", mobilerun_proxy: "network",
  hold: "hand.tap", dblhold: "hand.tap", image: "photo",
  wait_picture: "photo.badge.checkmark", if_picture: "photo.on.rectangle", define: "square.stack.3d.up", run_block: "play.square.stack",
  phone_tap: "hand.tap", phone_type: "keyboard", phone_link: "link", phone_wait: "clock", phone_read: "text.viewfinder",
  phone_clipboard: "doc.on.doc", phone_screenshot: "camera.viewfinder", phone_ai: "wand.and.stars", if_phone: "iphone",
  signup: "person.badge.plus", signup_sites: "person.2", login: "person.badge.key", email_code: "envelope", totp_code: "key", account_check: "person.crop.circle.badge.checkmark",
  tutorials: "xmark.rectangle",
};
/** Each group of actions has its own colour, so a flow's shape can be read at a glance. */
const groupTints: Record<string, string> = {
  browser: "#2C9BD6", mouse: "#8D5BE0", human: "#86A52F", keyboard: "#3FA6A0", wait: "#D9822B", read: "#1FA97A", data: "#D6557A",
  files: "#B8922A", web: "#4C8DF0", site: "#7C8798", logic: "#5B67F1", errors: "#E0554E", custom: "#7C8798", phone: "#C25BB0",
  ai: "#7C6CF6", accounts: "#2E9E8F", profile: "#C0703A",
};

/** The symbol for a kind of step. */
export function stepSymbol(type: string): string {
  return typeSymbols[type] ?? groupSymbols[Catalog.shared.spec(type)?.group ?? ""] ?? "gearshape";
}

/** `Color(hex:)` with `.brightness(amount)` and `.opacity(alpha)`. */
function tint(hex: string, brightness = 0, alpha = 1): string {
  const m = /rgb\((\d+), (\d+), (\d+)\)/.exec(hexColor(hex));
  const [r, g, b] = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [124, 135, 152];
  const up = (c: number) => Math.min(255, Math.round(c + brightness * 255));
  return `rgba(${up(r)}, ${up(g)}, ${up(b)}, ${alpha})`;
}

/** A step's picture on its group's colour: by its kind (`type`), or a symbol and group of its own. */
export function StepIcon(props: { type: string; size?: number } | { symbol: string; group?: string; size?: number }) {
  const size = props.size ?? 22;
  const symbol = "type" in props ? stepSymbol(props.type) : props.symbol;
  const group = "type" in props ? Catalog.shared.spec(props.type)?.group : props.group;
  const hex = groupTints[group ?? ""] ?? "#7C8798";
  return (
    <span className="fe-stepicon" aria-hidden style={{ width: size, height: size, borderRadius: size * 0.27, background: tint(hex, 0, 0.18), color: tint(hex, 0.06) }}>
      <Icon name={symbol} size={size * 0.5} weight="semibold" />
    </span>
  );
}

/** The picture a step works with, as base64: its own (Mouse on a picture, Wait for picture, If picture shows), or
 *  the first picture among the ways its element is found. */
export function stepPicturePNG(s: Step): string | undefined {
  const own = new StepPicture(s.p.image);
  if (!own.isEmpty) return own.png;
  const shown = new Target(s.p.target).pictures.find((x) => !x.picture.isEmpty);
  return shown?.picture.png;
}

/** A step's picture, shown large over the flow. */
function PictureSheet({ png }: { png: string }) {
  const flows = useApp().flows;
  const close = () => (flows.sheet = undefined);
  return (
    <SheetLayout
      title="Picture"
      width={560}
      actions={
        <>
          <Spacer />
          <Button kind="primary" keyboardShortcut="defaultAction" onClick={close}>
            Done
          </Button>
        </>
      }
    >
      <div className="fe-picturebig">
        <img src={pictureImage(png)} alt="The step's picture" />
      </div>
    </SheetLayout>
  );
}

export const branchLabels: Record<string, string> = {
  then: "Then", elif: "Else if", else: "Else", case: "Case", default: "Otherwise", body: "Do", try: "Try", catch: "If it fails", finally: "Always, at the end",
};

/** Clicks inside a popup (a menu drawn in a portal) still bubble through the React tree; this keeps them from
 *  reaching the row or list the menu was opened from. */
function Isolated({ children }: { children: ReactNode }) {
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <div style={{ display: "contents" }} onClick={stop} onMouseDown={stop} onKeyDown={stop} onContextMenu={(e) => { quietMenu(e); e.stopPropagation(); }} onDoubleClick={stop}>
      {children}
    </div>
  );
}

/** The Automations side of the window: the list of flows, or the one that is open. */
export function FlowsArea() {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const draft = flows.draft;
  const sheet = flows.sheet;
  const deleting = flows.deleting !== undefined ? flows.flows.find((f) => f.id === flows.deleting) : undefined;
  return (
    <>
      {draft ? (
        flowIsScraper(draft) ? <ScraperEditor /> : flowIsSearchBoost(draft) ? <SearchBoostEditor /> : <FlowEditor />
      ) : app.sidebar.kind === "scrapers" ? (
        <ScrapersPage />
      ) : app.sidebar.kind === "search" ? (
        <SearchBoostPage />
      ) : (
        <FlowsPage />
      )}
      <Sheet open={sheet !== undefined} onCancel={sheet?.kind === "picture" || sheet?.kind === "history" || sheet?.kind === "trash" ? () => (flows.sheet = undefined) : undefined}>
        {sheet?.kind === "run" && <RunSheet flow={sheet.flow} from={sheet.from} stepMode={sheet.stepMode} />}
        {sheet?.kind === "record" && <RecordSheet />}
        {sheet?.kind === "scraper" && <ScraperStepSheet />}
        {sheet?.kind === "picture" && <PictureSheet png={sheet.png} />}
        {sheet?.kind === "history" && <FlowHistorySheet flowId={sheet.flowId} name={sheet.name} />}
        {sheet?.kind === "trash" && <FlowTrashSheet />}
      </Sheet>
      <Alert
        open={flows.deleting !== undefined}
        title={`Move “${deleting?.name ?? ""}” to Trash?`}
        message="Its schedules and each profile's data for it move to Trash too, where you can restore them. Past runs stay in the history."
        buttons={[
          {
            label: deleting && flowIsScraper(deleting) ? "Move Scraper to Trash" : deleting && flowIsSearchBoost(deleting) ? "Move Campaign to Trash" : "Move to Trash",
            role: "destructive",
            action: () => {
              const id = flows.deleting;
              if (id !== undefined) flows.deleteFlow(id);
            },
          },
          { label: "Cancel", role: "cancel" },
        ]}
        onClose={() => (flows.deleting = undefined)}
      />
    </>
  );
}

/** Every flow, as a table. A click opens one. */
export function FlowsPage() {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const list = flows.plainFlows;
  return (
    <div className="fe-page">
      <TopBar
        leading={
          <>
            <span className="fe-title">Flows</span>
            <span className="fe-count" aria-label={plural(list.length, "flow")}>
              {list.length}
            </span>
          </>
        }
        trailing={
          <>
            <Button icon="trash" onClick={() => (flows.sheet = { kind: "trash" })} title="View and restore deleted flows">
              {flows.trashCount > 0 ? `Trash (${flows.trashCount})` : "Trash"}
            </Button>
            <Button icon="square.and.arrow.down" onClick={() => void flows.importFlows()} title="Add flows from a file exported from Masq">
              Import…
            </Button>
            <Button icon="wand.and.stars" onClick={() => flows.createFlowWithAI()} title="Describe a task and let the AI build the flow">
              New Flow with AI
            </Button>
            <Button kind="primary" icon="plus" onClick={() => flows.createFlow()} title={`New Flow (${shortcut("N", true)})`}>
              New Flow
            </Button>
          </>
        }
      />
      {!flows.loaded ? (
        <div className="fe-center">
          <ProgressView />
        </div>
      ) : list.length === 0 ? (
        <EmptyState
          symbol="wand.and.stars"
          title="Automate a task"
          text="Record what you do in a browser once, or build it from actions: clicks, typing, loops, conditions. Masq then does it for you in any profile, moving and typing the way a person does."
        >
          <Button kind="primary" icon="plus" onClick={() => flows.createFlow()}>
            New Flow
          </Button>
          <Button icon="wand.and.stars" onClick={() => flows.createFlowWithAI()}>
            New Flow with AI
          </Button>
        </EmptyState>
      ) : (
        <div className="fe-scroll">
          <div className="fe-table">
            <div className="fe-table-head">
              <span className="fe-col-name">Name</span>
              <span style={{ width: 90 }}>Steps</span>
              <span style={{ width: 100 }}>Variables</span>
              <span style={{ width: 155 }}>Health</span>
              <span style={{ width: 160 }}>Used as an action</span>
              <span style={{ width: FlowRow.actionsWidth }} />
            </div>
            {list.map((f) => (
              <FlowRow key={f.id} flow={f} last={f.id === list[list.length - 1]?.id} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function FlowRow({ flow, last }: { flow: Flow; last: boolean }) {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const menu = useContextMenu();
  const count = walk(flow.steps).length;
  const health = flows.healthByFlow[flow.id];
  const fragileCount = (health?.fragile_steps.length ?? 0) + (health && health.unattributed_backup_warnings > 0 ? 1 : 0);
  const rate = health?.pass_rate;
  const rateColor = rate == null ? Paint.text3 : rate >= 80 ? Paint.good : rate >= 50 ? Paint.warn : Paint.bad;
  const healthTitle = health
    ? [
        rate != null ? `${rate.toFixed(rate % 1 === 0 ? 0 : 1)}% pass rate (${health.passed_items}/${health.total_items})` : "No finished runs yet",
        health.top_failing_step ? `Most failing: ${health.top_failing_step.label} (${health.top_failing_step.failures})` : undefined,
        fragileCount > 0 ? "Has steps found only by a backup selector — about to break" : undefined,
      ]
        .filter(Boolean)
        .join(" · ")
    : "No runs yet";
  /** The same in the row's menu and its right-click menu. */
  const actions = (): MenuEntry[] => [
    { label: "Run…", icon: "play", action: () => flows.run(flow.id) },
    { label: "Open", icon: "arrow.right", action: () => flows.select(flow.id) },
    { label: "Export…", icon: "square.and.arrow.up", action: () => void flows.exportFlow(flow.id) },
    { divider: true },
    { label: "Delete Flow…", icon: "trash", destructive: true, action: () => (flows.deleting = flow.id) },
  ];
  return (
    <>
      <div className={last ? "fe-flowrow fe-flowrow-last" : "fe-flowrow"} onClick={() => { flows.select(flow.id); swallowSecondClick(); }} onContextMenu={(e) => menu.open(e, actions)}>
        <div className="fe-col-name fe-flowrow-name">
          <StepIcon symbol="arrow.triangle.branch" group="logic" size={30} />
          <div className="fe-flowrow-words">
            <div className="fe-flowrow-title">{flow.name === "" ? "Untitled flow" : flow.name}</div>
            {flow.description !== undefined && flow.description !== "" && <div className="fe-flowrow-about">{flow.description}</div>}
          </div>
        </div>
        <span style={{ width: 90, color: count === 0 ? "var(--text3)" : undefined }}>{plural(count, "step")}</span>
        <span style={{ width: 100, color: flow.vars.length === 0 ? "var(--text3)" : undefined }}>{flow.vars.length === 0 ? "None" : String(flow.vars.length)}</span>
        <span className="m-hstack" style={{ width: 155, gap: 6, flex: "none" }} title={healthTitle}>
          {rate == null ? (
            <span style={{ color: "var(--text3)" }}>No runs</span>
          ) : (
            <span style={{ color: rateColor, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>
              {`${rate.toFixed(rate % 1 === 0 ? 0 : 1)}%`}
            </span>
          )}
          {fragileCount > 0 && <Pill text="About to break" color={Paint.warn} fill="var(--warn-soft)" />}
        </span>
        <span className="fe-oneline" style={{ width: 160 }}>
          {flow.inputs.length === 0 && flow.outputs.length === 0 ? (
            <span style={{ color: "var(--text3)" }}>No inputs or outputs</span>
          ) : (
            `${plural(flow.inputs.length, "input")}, ${plural(flow.outputs.length, "output")}`
          )}
        </span>
        <div className="fe-flowrow-actions" style={{ width: FlowRow.actionsWidth - 14 }} onClick={(e) => e.stopPropagation()} onContextMenu={(e) => { quietMenu(e); e.stopPropagation(); }}>
          <Button kind="tinted" small icon="play.fill" onClick={() => flows.run(flow.id)} title="Choose profiles and run this flow" aria-label={`Run ${flow.name}`}>
            Run
          </Button>
          <Button small onClick={() => flows.select(flow.id)} title="See and edit its steps">
            Open
          </Button>
          <Menu kind="plain" className="fe-more" icon="ellipsis" items={actions} align="end" title="More" aria-label={`More for ${flow.name}`} />
        </div>
      </div>
      <Isolated>{menu.element}</Isolated>
    </>
  );
}
/** The width of the buttons at the end of a row; the table's heading leaves the same room. */
FlowRow.actionsWidth = 178;

/** One flow: its steps, variables, per-profile data, schedules and runs. */
export function FlowEditor() {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const busy = flows.activeRun !== undefined;
  const name = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (app.focusName) {
      app.focusName = false;
      name.current?.focus();
    }
  }, [app, app.focusName]);
  const draft = flows.draft;
  const run = flows.shownRun;
  const health = flows.health;
  const fragileCount = (health?.fragile_steps.length ?? 0) + (health && health.unattributed_backup_warnings > 0 ? 1 : 0);
  const tabs: { value: FlowTab; label: string; changed?: boolean }[] = [
    { value: "steps", label: `Steps (${walk(flows.steps).length})`, changed: flows.stepsChanged },
    { value: "variables", label: "Variables", changed: flows.variablesChanged },
    { value: "data", label: "Data" },
    { value: "schedule", label: "Schedule" },
    { value: "runs", label: flows.runs.length === 0 ? "Runs" : `Runs (${flows.runs.length})` },
    { value: "health", label: fragileCount > 0 ? `Health · ${fragileCount}` : "Health", changed: fragileCount > 0 },
  ];
  return (
    <div className="fe-page">
      <TopBar
        leading={
          <>
            <BackButton title="Flows" onClick={() => flows.close()} />
            <Input
              ref={name}
              plain
              aria-label="Flow name"
              className="fe-name"
              value={draft?.name ?? ""}
              prompt="Flow name"
              onChange={(v) => flows.edit((f) => void (f.name = v), "name")}
            />
          </>
        }
        trailing={
          <>
            {draft !== undefined && draft.id !== "" && (
              <Button
                icon="clock.arrow.circlepath"
                onClick={() => (flows.sheet = { kind: "history", flowId: draft.id, name: draft.name })}
                title="View and restore the last 20 saved versions of this flow"
              >
                History
              </Button>
            )}
            <Button
              kind={flows.ai.open ? "tinted" : undefined}
              icon="wand.and.stars"
              onClick={() => flows.ai.toggle()}
              title={flows.ai.open ? "Hide the AI" : "Ask the AI to build, change, explain or fix this flow"}
              aria-pressed={flows.ai.open}
            >
              AI
            </Button>
            {flows.recording !== undefined ? (
              <>
                {flows.recording.paused ? (
                  <Button kind="tinted" icon="record.circle" onClick={() => void flows.pauseRecording(false)} title="Carry on recording, after the last step recorded">
                    Resume Recording
                  </Button>
                ) : (
                  <Button icon="pause.fill" onClick={() => void flows.pauseRecording(true)} title="Stop turning what you do into steps for now">
                    Pause Recording
                  </Button>
                )}
                <Button destructive icon="stop.circle.fill" onClick={() => flows.stopRecording()}>
                  Stop Recording
                </Button>
              </>
            ) : (
              <Button icon="record.circle" disabled={busy} onClick={() => (flows.sheet = { kind: "record" })} title="Record what you do in a browser or on a phone as steps">
                Record
              </Button>
            )}
            <Button icon="forward.frame" disabled={busy || flows.recording !== undefined} onClick={() => flows.openRun({ stepMode: true })} title="Run one step at a time">
              Step Through
            </Button>
            <Button kind="primary" icon="play.fill" disabled={busy || flows.recording !== undefined} onClick={() => flows.openRun()} title={`Run this flow (${shortcut("R")})`}>
              Run
            </Button>
          </>
        }
      />
      <div className="fe-tabbar">
        <TabStrip value={flows.tab} onChange={(t) => (flows.tab = t)} items={tabs} />
        <Spacer />
        {flows.tab === "steps" && (
          <Button
            kind="icon"
            icon="sidebar.trailing"
            onClick={() => (flows.inspectorShown = !flows.inspectorShown)}
            title={flows.inspectorShown ? "Hide the actions and step settings" : "Show the actions and step settings"}
            aria-label="Actions and step settings"
          />
        )}
      </div>
      {run && (
        <div className="fe-runstrip">
          <RunStrip run={run} />
        </div>
      )}
      {draft && (
        <div className="fe-body">
          <div className="fe-tab">
            {flows.tab === "steps" && <StepsPane />}
            {flows.tab === "variables" && <VariablesTab flow={draft} />}
            {flows.tab === "data" && <FlowDataTab key={draft.id} flow={draft} />}
            {flows.tab === "schedule" && <ScheduleTab key={draft.id} flow={draft} />}
            {flows.tab === "runs" && <RunsTab />}
            {flows.tab === "health" && <HealthTab flow={draft} />}
          </div>
          {flows.ai.open ? (
            <>
              <div className="fe-vline" />
              <div className="fe-inspector fe-ai">
                <FlowAI />
              </div>
            </>
          ) : flows.recordingPhone !== undefined && flows.tab === "steps" ? (
            <>
              <div className="fe-vline" />
              <div className="fe-inspector">
                <PhoneRecordPanel />
              </div>
            </>
          ) : (
            flows.inspectorShown &&
            flows.tab === "steps" && (
              <>
                <div className="fe-vline" />
                <div className="fe-inspector">
                  <FlowInspector />
                </div>
              </>
            )
          )}
        </div>
      )}
      {(flows.dirty || flows.saveError !== undefined) && (
        <SaveBar text="Unsaved changes" error={flows.saveError} saving={flows.saving} canSave={flows.dirty} onRevert={() => flows.discard()} onSave={() => void flows.save()} />
      )}
    </div>
  );
}

// MARK: Steps

export function StepsPane() {
  useStore();
  const app = useApp();
  const flows = app.flows;
  return (
    <div className="fe-stepspane">
      {flows.problems.length > 0 && (
        <div className="fe-problems">
          {flows.problems.slice(0, 6).map((p, i) => {
            const step = p.step;
            return (
              <InlineNotice key={i} tone="caution" text={p.message}>
                {step != null && <Button onClick={() => flows.jump(step)}>Show Step</Button>}
              </InlineNotice>
            );
          })}
          {flows.problems.length > 6 && <div className="fe-callout fe-text2">{`And ${flows.problems.length - 6} more.`}</div>}
        </div>
      )}
      <StopPoints />
      <StepList />
      {flows.selected.length > 1 && <WrapBar />}
      {flows.showLog && flows.watching !== undefined && <RunLog />}
    </div>
  );
}

/** Says where runs end while the flow has stop points, since they count in every run once saved. */
function StopPoints() {
  useStore();
  const flows = useApp().flows;
  const all = walk(flows.steps);
  // A step switched off, or inside a block switched off, never runs: its stop point ends nothing.
  const off = new Set(all.filter(stepIsDisabled).flatMap((s) => [s.id, ...inner(s).map((x) => x.id)]));
  const numbers = all.flatMap((s, i) => (s.stop_here === true && !off.has(s.id) && s.type !== "define" ? [i + 1] : []));
  if (numbers.length === 0) return null;
  const list = numbers.length === 1 ? `step ${numbers[0]}` : `step ${numbers.slice(0, -1).join(", ")} or ${numbers[numbers.length - 1]}, whichever comes first`;
  return (
    <div className="fe-problems">
      <InlineNotice tone="info" text={`Runs end after ${list}. Click a step's number to add or remove a stop point.`}>
        <Button
          onClick={() => {
            let steps = flows.steps;
            for (const s of all) if (s.stop_here === true) steps = updateStep(steps, s.id, (x) => {
              const copy = { ...x };
              delete copy.stop_here;
              return copy;
            });
            flows.change(steps);
          }}
        >
          Remove All
        </Button>
      </InlineNotice>
    </div>
  );
}

/** Where dragged steps land: the line above the row the pointer is nearest to. */
export class StepDrop {
  constructor(
    readonly flows: FlowModel,
    readonly heights: number[],
  ) {}

  private line(y: number): number {
    let top = 0;
    for (let i = 0; i < this.heights.length; i++) {
      const h = this.heights[i];
      if (y < top + h / 2) return i;
      top += h;
    }
    return this.heights.length;
  }
  private y(e: DragEvent): number {
    return e.clientY - e.currentTarget.getBoundingClientRect().top;
  }
  validateDrop(e: DragEvent): boolean {
    return this.flows.drag !== undefined && Array.from(e.dataTransfer.types).includes("text/plain");
  }
  dropEntered = (e: DragEvent): void => {
    if (!this.validateDrop(e)) return;
    e.preventDefault();
    this.flows.dropLine = this.line(this.y(e));
  };
  dropUpdated = (e: DragEvent): void => {
    if (!this.validateDrop(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = this.flows.drag?.kind === "add" ? "copy" : "move";
    const at = this.line(this.y(e));
    if (this.flows.dropLine !== at) this.flows.dropLine = at;
  };
  dropExited = (e: DragEvent): void => {
    // Only when the pointer has left the whole list, not when it passes from one row to the next.
    const r = e.currentTarget.getBoundingClientRect();
    if (e.clientX <= r.left || e.clientX >= r.right || e.clientY <= r.top || e.clientY >= r.bottom) this.flows.dropLine = undefined;
  };
  performDrop = (e: DragEvent): void => {
    // Only a drop carrying this drag's own token is one of ours: a drag of ours let go elsewhere leaves `drag` set,
    // and text dropped later from anywhere would otherwise put its steps in.
    e.preventDefault();
    const at = this.line(this.y(e)), token = this.flows.dragToken, flows = this.flows;
    const text = e.dataTransfer.getData("text/plain");
    if (text !== "" && text === token && flows.dragToken === token) {
      flows.dropLine = at;
      flows.drop();
    } else flows.cancelDrag();
  };
  /** The handlers for the element the steps are dropped on. */
  get handlers() {
    return { onDragEnter: this.dropEntered, onDragOver: this.dropUpdated, onDragLeave: this.dropExited, onDrop: this.performDrop };
  }
}

function rowHeight(row: Row): number {
  switch (row.kind) {
    case "step": return 40;
    case "branch": case "end": return 26;
    case "empty": return 34;
  }
}
const indent = 22;
/** The width of the column of step numbers, to the left of everything else. */
const gutter = 36;

/** The flow as a numbered, nested list. Click to select, drag to reorder, right-click for more. */
export function StepList() {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const rows = flows.rows;
  const list = useRef<HTMLDivElement>(null);
  const menu = useContextMenu();

  const scrollTo = (id: string) => {
    const el = list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`);
    el?.scrollIntoView({ block: "nearest" });
  };
  const primary = flows.primary;
  useEffect(() => {
    if (primary !== undefined) scrollTo(primary);
  }, [primary]);
  const dropLineAt = flows.dropLine;
  useEffect(() => {
    // While steps are dragged, keep two rows either side of the line in view, so the list scrolls at its edges.
    const line = dropLineAt;
    const now = flows.rows;
    if (line === undefined || now.length === 0) return;
    scrollTo(rowId(now[Math.min(now.length - 1, line + 2)]));
    scrollTo(rowId(now[Math.max(0, line - 2)]));
  }, [dropLineAt, flows]);

  const focus = () => list.current?.focus({ preventScroll: true });
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.metaKey || e.ctrlKey) return;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const dir = e.key === "ArrowDown" ? 1 : -1;
      if (e.altKey) flows.nudgeSelection(dir);
      else flows.moveSelection(dir);
    } else if (e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      flows.deleteSteps(flows.selected);
    } else if (e.key === "Escape") {
      e.preventDefault();
      flows.selected = [];
    }
  };
  const onBackground = (e: ReactMouseEvent) => {
    if ((e.target as HTMLElement).closest("button, [data-row-click]")) return;
    flows.selected = [];
    flows.inspectorShowsStep = false;
    focus();
  };

  /** The lines that show how deep a row sits inside blocks. */
  const guides = (depth: number) => (
    <span className="fe-guides" style={{ width: Math.max(0, depth) * indent }}>
      {Array.from({ length: Math.max(0, depth) }, (_, i) => (
        <span key={i} className="fe-guide" />
      ))}
    </span>
  );

  const summary = (s: Step) => {
    if (s.type === "comment") {
      const t = textOf(s.p.text);
      return <span className="fe-summary fe-comment">{t === "" ? "Comment" : t}</span>;
    }
    return (
      <span className="fe-summary">
        {flows.catalog.summarize(s, (id) => flows.flowName(id)).map((part, i) => (
          <span key={i} className={part.value ? "fe-part-value" : "fe-part"}>
            {part.text}
          </span>
        ))}
      </span>
    );
  };

  const stepRow = (row: Extract<Row, { kind: "step" }>) => {
    const s = row.step;
    const spec = flows.catalog.spec(s.type);
    const on = flows.selected.includes(s.id), state = flows.live.states[s.id], shut = flows.collapsed.has(s.id);
    const gaps = flows.catalog.missing(s);
    const fragile = flows.fragileSteps[s.id];
    const current = flows.live.current === s.id;
    const stop = s.stop_here === true;
    const stoppable = s.type !== "define"; // a block's definition never runs by itself: the steps in it do
    const png = stepPicturePNG(s);
    const items = (): MenuEntry[] => [
      canRunFrom(flows.steps, s.id) && { label: "Run from Here", icon: "play", action: () => flows.openRun({ from: s.id }) },
      {
        label: stepIsDisabled(s) ? "Turn This Step On" : "Skip This Step",
        icon: stepIsDisabled(s) ? "eye" : "eye.slash",
        action: () => flows.toggleDisabled(s.id),
      },
      (stoppable || stop) && {
        label: stop ? "Remove Stop Point" : "Stop Runs After This Step",
        icon: "stop.circle",
        action: () => flows.toggleStopPoint(s.id),
      },
      { label: "Duplicate", icon: "plus.square.on.square", action: () => flows.duplicateSteps(on ? flows.selected : [s.id]) },
      s.branches !== undefined && { label: "Remove Block, Keep Steps", action: () => flows.change(unwrap(flows.steps, s.id)) },
      { divider: true },
      { label: "Delete", icon: "trash", destructive: true, action: () => flows.deleteSteps(on ? flows.selected : [s.id]) },
    ];
    const border = on || current ? "inset 0 0 0 1.5px var(--accent)" : `inset 0 0 0 1px ${spec?.block === true ? "var(--line-strong)" : "var(--line)"}`;
    return (
      <div
        className="fe-row fe-steprow"
        data-row-click=""
        id={`fe-step-${s.id}`}
        role="option"
        aria-selected={on}
        style={{ opacity: stepIsDisabled(s) ? 0.45 : 1 }}
        draggable
        onDragStart={(e) => {
          const token = flows.startDrag({ kind: "steps", ids: on ? flows.selected : [s.id] });
          e.dataTransfer.setData("text/plain", token);
          e.dataTransfer.effectAllowed = "move";
        }}
        onDragEnd={() => flows.cancelDrag()}
        onClick={(e) => {
          focus();
          if (e.detail === 2 && s.branches !== undefined) flows.toggleCollapsed(s.id);
          // isCommandKey reads only the modifier keys, which a click has too.
          else flows.pick(s.id, { command: isCommandKey(e as unknown as ReactKeyboardEvent), shift: e.shiftKey });
        }}
        onContextMenu={(e) => menu.open(e, items)}
      >
        <button
          type="button"
          className={stop ? "fe-number fe-number-stop" : "fe-number"}
          aria-pressed={stop}
          disabled={!stoppable && !stop}
          aria-label={stop ? `Step ${row.number}, stop point: runs end after it` : `Step ${row.number}: stop runs after it`}
          title={
            !stoppable && !stop
              ? "A block's definition doesn't run by itself. Put the stop point on a step inside it."
              : stop
                ? "Runs end after this step. Click to remove the stop point."
                : "Click to end runs after this step (a stop point)"
          }
          onClick={(e) => {
            e.stopPropagation();
            flows.toggleStopPoint(s.id);
          }}
          onMouseDown={(e) => e.stopPropagation()}
          draggable={false}
        >
          <span>{row.number}</span>
        </button>
        {guides(row.depth)}
        <div className="fe-stepbox" style={{ background: on ? "var(--accent-soft)" : "var(--surface)", boxShadow: border, paddingLeft: s.branches !== undefined ? 8 : 9 }}>
          {s.branches !== undefined && (
            <button
              type="button"
              className="fe-chevron"
              onClick={(e) => {
                e.stopPropagation();
                flows.toggleCollapsed(s.id);
              }}
              aria-label={shut ? "Show its steps" : "Hide its steps"}
              title={shut ? "Show its steps" : "Hide its steps"}
            >
              <Icon name={shut ? "chevron.right" : "chevron.down"} size={9} weight="bold" />
            </button>
          )}
          <StepIcon type={s.type} />
          {summary(s)}
          {flows.aiMarks.has(s.id) && (
            <span className="fe-aimark" title="Added or changed by the AI, not saved yet" aria-label="Changed by the AI">
              <Icon name="wand.and.stars" size={11} />
            </span>
          )}
          {png !== undefined && (
            <button
              type="button"
              className="fe-thumb"
              title="Show the picture larger"
              aria-label="Show the step's picture larger"
              onClick={(e) => {
                e.stopPropagation();
                flows.sheet = { kind: "picture", png };
              }}
            >
              <img src={pictureImage(png)} alt="" draggable={false} />
            </button>
          )}
          {shut && <span className="fe-callout fe-text3 fe-nowrap">{`${plural(inner(s).length, "step")} inside`}</span>}
          {s.note !== undefined && s.note !== "" && <span className="fe-callout fe-text2 fe-note">{s.note}</span>}
          <Spacer min={4} />
          {state === undefined && gaps.length > 0 && (
            <span className="fe-mark" style={{ color: "var(--warn)" }} title={`Not filled in: ${gaps.join(", ")}`}>
              <Icon name="exclamationmark.circle.fill" />
            </span>
          )}
          {state === undefined && fragile !== undefined && (
            <Pill
              text="About to break"
              color={Paint.warn}
              fill="var(--warn-soft)"
              symbol="exclamationmark.triangle.fill"
              title={`This step is about to break: found only by a backup selector (${plural(fragile.backup_warnings, "time")}). ${fragile.last_backup_message ?? ""}`}
            />
          )}
          {state === undefined && s.on_error?.mode === "retry" && <Pill text="Retries" title="Tries again when it fails" />}
          {state === "running" && <ProgressView size={11} label="Running" />}
          {state === "ok" && (
            <span className="fe-mark" style={{ color: "var(--good)" }}>
              <Icon name="checkmark.circle.fill" label="Done" />
            </span>
          )}
          {state === "failed" && (
            <span className="fe-mark" style={{ color: "var(--bad)" }}>
              <Icon name="xmark.circle.fill" label="Failed" />
            </span>
          )}
          {state === "retry" && (
            <span className="fe-mark" style={{ color: "var(--warn)" }}>
              <Icon name="arrow.clockwise" label="Trying again" />
            </span>
          )}
        </div>
      </div>
    );
  };

  const rowView = (row: Row) => {
    switch (row.kind) {
      case "step":
        return stepRow(row);
      case "branch": {
        const owner = row.owner, bi = row.branch;
        const b = owner.branches![bi];
        const spec = flows.catalog.spec(owner.type)?.branches?.find((x) => x.k === b.k);
        const name = branchLabels[b.k] ?? spec?.label ?? b.k;
        const removable = spec?.optional === true || (spec?.many === true && owner.branches!.filter((x) => x.k === b.k).length > 1);
        return (
          <div
            className="fe-row fe-branchrow fe-callout"
            data-row-click=""
            onClick={(e) => {
              if ((e.target as HTMLElement).closest("button")) return;
              focus();
              flows.pick(owner.id);
            }}
          >
            <span style={{ width: gutter, flex: "none" }} />
            {guides(row.depth + 1)}
            <div className="fe-branchline">
              <span className="fe-branchname">{name}</span>
              {b.cond !== undefined && <span className="fe-text2 fe-oneline">{flows.catalog.condText(b.cond)}</span>}
              {b.match !== undefined && <span className="fe-text2 fe-oneline">{b.match === "" ? "…" : b.match}</span>}
              {removable && (
                <Button
                  kind="plain"
                  className="fe-removebranch"
                  onClick={() => flows.change(removeBranch(flows.steps, owner.id, bi))}
                  title="Remove this branch and its steps"
                  aria-label={`Remove this ${name}`}
                >
                  <Icon name="xmark.circle.fill" />
                </Button>
              )}
            </div>
          </div>
        );
      }
      case "empty":
        return (
          <div className="fe-row">
            <span style={{ width: gutter, flex: "none" }} />
            {guides(row.depth)}
            <span className="fe-dropzone fe-callout">Drop steps here</span>
          </div>
        );
      case "end": {
        const owner = row.owner;
        const spec = flows.catalog.spec(owner.type), have = owner.branches ?? [];
        const addable = (spec?.branches ?? []).filter((b) => b.many === true || (b.optional === true && !have.some((x) => x.k === b.k)));
        return (
          <div className="fe-row fe-callout">
            <span style={{ width: gutter, flex: "none" }} />
            {guides(row.depth + 1)}
            <div className="fe-endline">
              <span className="fe-text3">{`End ${(spec?.label ?? "").toLowerCase()}`}</span>
              {addable.map((b) => (
                <Button
                  key={b.k}
                  kind="icon"
                  icon="plus"
                  onClick={() => {
                    // A new branch goes where its kind belongs: Else if before Else, Catch before Finally.
                    const order = (spec?.branches ?? []).map((x) => x.k);
                    const rank = (k: string) => Math.max(0, order.indexOf(k));
                    let at = have.length;
                    while (at > 0 && rank(have[at - 1].k) > rank(b.k)) at -= 1;
                    flows.change(addBranch(flows.steps, owner.id, flows.catalog.newBranch(b), at));
                    flows.pick(owner.id);
                  }}
                >
                  {branchLabels[b.k] ?? b.label}
                </Button>
              ))}
            </div>
          </div>
        );
      }
    }
  };

  const dropLine = () => {
    const line = flows.dropLine;
    if (line === undefined || flows.drag === undefined) return null;
    const y = rows.slice(0, line).reduce((sum, r) => sum + rowHeight(r), 0);
    const at = rows[line];
    const depth = at ? (at.kind === "step" || at.kind === "empty" ? at.depth : at.depth + 1) : 0;
    return <div className="fe-dropline" style={{ top: y - 1.5, left: depth * indent + gutter }} />;
  };

  return (
    <div
      ref={list}
      className="fe-steplist"
      tabIndex={0}
      onClick={onBackground}
      onKeyDown={onKeyDown}
      aria-label="Steps"
      role="listbox"
      aria-multiselectable
      aria-activedescendant={flows.selected.length > 0 ? `fe-step-${flows.selected[flows.selected.length - 1]}` : undefined}
    >
      {rows.length === 0 ? (
        <div className="fe-emptylist-pad">
          <div className="fe-emptylist" style={{ borderColor: flows.dropLine !== undefined ? "var(--accent)" : "var(--line-strong)" }} {...new StepDrop(flows, []).handlers}>
            <div className="fe-emptylist-title">This flow has no steps yet</div>
            <div className="fe-text2 fe-emptylist-text">
              Pick actions from the list on the right, or press Record and do the task once in a browser. Masq writes the steps as you go.
            </div>
          </div>
        </div>
      ) : (
        <div className="fe-rows" {...new StepDrop(flows, rows.map(rowHeight)).handlers}>
          {rows.map((row) => (
            <div key={rowId(row)} data-row={rowId(row)} style={{ height: rowHeight(row) }} className="fe-rowbox">
              {rowView(row)}
            </div>
          ))}
          {dropLine()}
        </div>
      )}
      {flows.recording !== undefined && (
        <div className={flows.recording.paused ? "fe-recording fe-recording-paused fe-callout" : "fe-recording fe-callout"}>
          <Icon name={flows.recording.paused ? "pause.circle.fill" : "record.circle.fill"} />
          <span>
            {flows.recording.paused
              ? `Recording paused: what you do ${flows.recordingPhone !== undefined ? "on the phone" : "in the browser"} now isn't recorded. Resume to carry on after the last step recorded.`
              : `Recording: new steps appear here as you work ${flows.recordingPhone !== undefined ? "on the phone" : "in the browser"}.`}
          </span>
        </div>
      )}
      <Isolated>{menu.element}</Isolated>
    </div>
  );
}

/** For several selected steps: put them in a block, or delete them. */
export function WrapBar() {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const kinds: [string, string][] = [["loop", "Loop"], ["if", "If"], ["retry", "Retry"], ["try", "Try"], ["group", "Group"]];
  return (
    <ControlSize small>
      <div className="fe-wrapbar">
        <span className="fe-medium">{`${flows.selected.length} steps selected`}</span>
        <span className="fe-text2" style={{ paddingLeft: 6 }}>
          Put them in a
        </span>
        {kinds.map(([type, label]) => (
          <Button key={type} onClick={() => flows.wrapSelection(type)}>
            {label}
          </Button>
        ))}
        <Spacer />
        <Button destructive icon="trash" onClick={() => flows.deleteSteps(flows.selected)}>
          Delete
        </Button>
      </div>
    </ControlSize>
  );
}

/** Shows up to 20 previously saved versions of a flow, with one-click Restore (current copy is saved first). */
function FlowHistorySheet({ flowId, name }: { flowId: string; name: string }) {
  useStore();
  const flows = useApp().flows;
  const [versions, setVersions] = useState<FlowVersionSummary[] | undefined>(undefined);
  const [busyId, setBusyId] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    flows.api.listFlowVersions(flowId).then(
      (list) => alive && setVersions(list),
      (e) => alive && setError(errorText(e)),
    );
    return () => {
      alive = false;
    };
  }, [flows.api, flowId]);
  const close = () => {
    flows.sheet = undefined;
  };
  return (
    <SheetLayout
      title={`History — ${name || "Untitled flow"}`}
      message="Up to 20 previous saved versions are kept (including edits made through MCP or the API). Restoring saves the current copy first."
      width={540}
      actions={
        <>
          <Spacer />
          <Button kind="primary" keyboardShortcut="defaultAction" onClick={close} disabled={busyId !== undefined}>
            Done
          </Button>
        </>
      }
    >
      {error && <InlineNotice tone="error" text={error} />}
      {versions === undefined && !error && <ProgressView size={14} label="Loading history" />}
      {versions !== undefined && versions.length === 0 && (
        <span style={{ color: "var(--text2)" }}>No earlier versions saved yet. Changes saved to this flow appear here automatically.</span>
      )}
      {versions !== undefined && versions.length > 0 && (
        <div className="fr-vstack" style={{ gap: 6, maxHeight: 360, overflowY: "auto" }}>
          {versions.map((v) => (
            <div key={v.id} className="m-hstack" style={{ gap: 10, padding: "8px 10px", borderRadius: 8, background: "var(--surface)", border: "1px solid var(--line)" }}>
              <div className="fr-vstack" style={{ gap: 2, minWidth: 0 }}>
                <span style={{ fontWeight: 500 }}>{v.name || "Untitled flow"}</span>
                <span className="fe-callout" style={{ color: "var(--text2)" }}>
                  {`${whenText(v.saved_at) ?? v.saved_at} · ${timeAgo(v.saved_at) ?? ""} · ${plural(v.steps_count, "step")}, ${plural(v.vars_count, "var")}`}
                </span>
              </div>
              <Spacer />
              <Button
                small
                disabled={busyId !== undefined}
                onClick={() => {
                  setBusyId(v.id);
                  setError(undefined);
                  void flows.restoreVersion(flowId, v.id).catch((e) => {
                    setError(errorText(e));
                    setBusyId(undefined);
                  });
                }}
              >
                {busyId === v.id ? "Restoring…" : "Restore"}
              </Button>
            </div>
          ))}
        </div>
      )}
    </SheetLayout>
  );
}

/** Deleted flows kept in Trash, with Restore (data + disabled schedules) and permanent delete. */
function FlowTrashSheet() {
  useStore();
  const flows = useApp().flows;
  const [items, setItems] = useState<TrashedFlowSummary[] | undefined>(undefined);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const load = async () => {
    try {
      const list = await flows.api.listFlowTrash();
      setItems(list);
      flows.trashCount = list.length;
    } catch (e) {
      setError(errorText(e));
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const close = () => {
    flows.sheet = undefined;
  };
  return (
    <SheetLayout
      title="Flows Trash"
      message="Deleted flows sit here with their per-profile data, schedules, and version history. Restored schedules come back turned off."
      width={560}
      actions={
        <>
          {items !== undefined && items.length > 0 && (
            <Button
              destructive
              disabled={busy !== undefined}
              onClick={() => {
                setBusy("empty");
                setError(undefined);
                void (async () => {
                  try {
                    await flows.api.emptyFlowTrash();
                    await load();
                    flows.notify("Flows Trash emptied");
                  } catch (e) {
                    setError(errorText(e));
                  }
                  setBusy(undefined);
                })();
              }}
            >
              Empty Trash
            </Button>
          )}
          <Spacer />
          <Button kind="primary" keyboardShortcut="defaultAction" onClick={close} disabled={busy !== undefined}>
            Done
          </Button>
        </>
      }
    >
      {error && <InlineNotice tone="error" text={error} />}
      {items === undefined && !error && <ProgressView size={14} label="Loading trash" />}
      {items !== undefined && items.length === 0 && (
        <span style={{ color: "var(--text2)" }}>Trash is empty.</span>
      )}
      {items !== undefined && items.length > 0 && (
        <div className="fr-vstack" style={{ gap: 6, maxHeight: 360, overflowY: "auto" }}>
          {items.map((item) => (
            <div key={item.id} className="m-hstack" style={{ gap: 8, padding: "8px 10px", borderRadius: 8, background: "var(--surface)", border: "1px solid var(--line)" }}>
              <div className="fr-vstack" style={{ gap: 2, minWidth: 0 }}>
                <span style={{ fontWeight: 500 }}>{item.name || "Untitled flow"}</span>
                <span className="fe-callout" style={{ color: "var(--text2)" }}>
                  {`Deleted ${timeAgo(item.deleted_at) ?? whenText(item.deleted_at) ?? ""} · ${plural(item.steps_count, "step")}${item.schedules_count > 0 ? `, ${plural(item.schedules_count, "schedule")}` : ""}`}
                </span>
              </div>
              <Spacer />
              <Button
                small
                kind="tinted"
                disabled={busy !== undefined}
                onClick={() => {
                  setBusy(item.id);
                  setError(undefined);
                  void (async () => {
                    try {
                      await flows.restoreFromTrash(item.id);
                      await load();
                    } catch (e) {
                      setError(errorText(e));
                    }
                    setBusy(undefined);
                  })();
                }}
              >
                Restore
              </Button>
              <Button
                small
                destructive
                disabled={busy !== undefined}
                title="Delete permanently along with its version history"
                onClick={() => {
                  setBusy(item.id);
                  setError(undefined);
                  void (async () => {
                    try {
                      await flows.api.purgeDeletedFlow(item.id);
                      await load();
                      flows.notify("Deleted permanently");
                    } catch (e) {
                      setError(errorText(e));
                    }
                    setBusy(undefined);
                  })();
                }}
              >
                Delete Forever
              </Button>
            </div>
          ))}
        </div>
      )}
    </SheetLayout>
  );
}
