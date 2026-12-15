// Automations → Run Plans and Schedules. A run plan runs flows on many profiles in stages: each stage one flow, on the
// profiles chosen or on those of the stage before, in groups with waits between (core plans.rs). A plan is edited
// in a sheet and saved with Save. The Schedules page lists every schedule of every flow and plan.
import { useState, type ReactNode } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { plural, ruleText, timeAgo, whenText } from "../kit/format";
import {
  engineShort, groupsText, newPlanSchedule, newSchedule, newStage, rangeText, scheduleTargets, scheduleWhen, whoText,
  type GroupMode, type Plan, type PlanRun, type Profile, type Schedule, type Stage, type StageWho,
} from "../kit/models";
import {
  Alert, Button, Dropdown, EmptyState, Explained, InlineNotice, Input, Knob, Menu, Paint, Pill, ProfilePicker, Row, Segmented, Sheet, SheetLayout,
  Spacer, TopBar, type MenuEntry,
} from "../ui";
import { ProgressView } from "../ui";
import { ScheduleSheet } from "./FlowRun";
import { StepIcon } from "./FlowEditor";
import "./FlowEditor.css";
import "./Plans.css";

const shortOf = (p: Profile) => engineShort(p.engine);

/** The page for the sidebar's Run Plans or Schedules, with the sheets they open. */
export function PlansArea() {
  useStore();
  const app = useApp();
  const plans = app.plans;
  const editing = plans.editing;
  const schedule = plans.schedule;
  const deleting = plans.plans.find((p) => p.id === plans.deleting);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  return (
    <>
      {app.sidebar.kind === "schedules" ? <SchedulesPage /> : <PlansPage />}
      <Sheet open={editing !== undefined} onCancel={() => !plans.saving && (plans.editing = undefined)}>
        {editing && <PlanSheet key={editing.id || "new"} start={editing} />}
      </Sheet>
      <Sheet open={schedule !== undefined} onCancel={() => !scheduleBusy && (plans.schedule = undefined)}>
        {schedule && (
          <ScheduleSheet
            key={schedule.id || "new"}
            schedule={schedule}
            busy={scheduleBusy}
            choose={schedule.id === "" && schedule.flow_id === "" && !schedule.plan_id}
            dismiss={() => (plans.schedule = undefined)}
            onSave={(s) => {
              setScheduleBusy(true);
              void plans.saveSchedule(s).finally(() => setScheduleBusy(false));
            }}
          />
        )}
      </Sheet>
      <Alert
        open={deleting !== undefined}
        title={`Delete “${deleting?.name ?? ""}”?`}
        message="Its schedules are deleted too. Past runs of its flows stay in each flow's Runs."
        buttons={[
          { label: "Delete Plan", role: "destructive", action: () => deleting && plans.remove(deleting.id) },
          { label: "Cancel", role: "cancel" },
        ]}
        onClose={() => (plans.deleting = undefined)}
      />
    </>
  );
}

// MARK: Run Plans

function PlansPage() {
  useStore();
  const app = useApp();
  const plans = app.plans;
  return (
    <div className="fe-page">
      <TopBar
        leading={
          <>
            <span className="fe-title">Run Plans</span>
            <span className="fe-count">{plans.plans.length}</span>
          </>
        }
        trailing={
          <Button kind="primary" icon="plus" onClick={() => plans.create()} title="Choose flows, profiles, groups and waits">
            New Plan
          </Button>
        }
      />
      {!plans.loaded ? (
        <div className="fe-center">
          <ProgressView />
        </div>
      ) : plans.plans.length === 0 ? (
        <EmptyState
          symbol="list.number"
          title="Run flows in rounds"
          text="Choose many profiles and run a flow on a few at a time, with a wait between groups. Then run another flow on the ones that passed, or on others. Run it now, or on a schedule."
        >
          <Button kind="primary" icon="plus" onClick={() => plans.create()}>
            New Plan
          </Button>
        </EmptyState>
      ) : (
        <div className="fe-scroll">
          <div className="pl-list">
            {plans.plans.map((p) => (
              <PlanCard key={p.id} plan={p} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function flowName(app: ReturnType<typeof useApp>, id: string): string {
  const f = app.flows.flows.find((x) => x.id === id);
  return f === undefined ? "A deleted flow" : f.name || "Untitled flow";
}

const runStatus: Record<string, { label: string; color: string; fill: string }> = {
  running: { label: "Running", color: Paint.accent, fill: Paint.accentSoft },
  done: { label: "Done", color: Paint.good, fill: Paint.goodSoft },
  stopped: { label: "Stopped", color: Paint.text2, fill: Paint.hover },
  failed: { label: "Ended early", color: Paint.bad, fill: Paint.badSoft },
  interrupted: { label: "Cut off when Masq closed", color: Paint.warn, fill: Paint.warnSoft },
};

function PlanCard({ plan }: { plan: Plan }) {
  useStore();
  const app = useApp();
  const plans = app.plans;
  const live = plans.live(plan.id);
  const last = plans.last(plan.id);
  const schedules = plans.schedulesOf(plan.id);
  const menu = (): MenuEntry[] => [
    { label: "Edit…", icon: "pencil", action: () => plans.edit(plan.id) },
    { label: "Add Schedule…", icon: "calendar.badge.clock", action: () => (plans.schedule = newPlanSchedule(plan.id)) },
    { divider: true },
    { label: "Delete Plan…", icon: "trash", destructive: true, disabled: live !== undefined, action: () => (plans.deleting = plan.id) },
  ];
  return (
    <div className="pl-card">
      <div className="pl-card-head">
        <StepIcon symbol="list.number" group="logic" size={30} />
        <div className="pl-card-words">
          <div className="pl-card-title">{plan.name || "Untitled plan"}</div>
          <div className="pl-card-sub">
            {plural(plan.stages.length, "stage")}
            {last && !live && (
              <>
                {" · Last run "}
                {timeAgo(last.started_at) ?? ""}
                {": "}
                <span style={{ color: runStatus[last.status]?.color }}>{runStatus[last.status]?.label ?? last.status}</span>
              </>
            )}
          </div>
        </div>
        <Spacer />
        {live ? (
          <Button destructive icon="stop.fill" onClick={() => plans.stop(live.id)}>
            Stop
          </Button>
        ) : (
          <Button kind="tinted" icon="play.fill" onClick={() => plans.start(plan.id)} title="Run the plan now">
            Run Now
          </Button>
        )}
        <Button onClick={() => plans.edit(plan.id)}>Edit…</Button>
        <Menu kind="plain" icon="ellipsis" title="More" aria-label={`More for ${plan.name}`} items={menu} />
      </div>
      <ol className="pl-stages">
        {plan.stages.map((s, i) => (
          <StageLine key={i} stage={s} index={i} last={i === plan.stages.length - 1} run={live?.stages[i]} current={live !== undefined && live.stage === i} />
        ))}
      </ol>
      {live && <LiveNote run={live} />}
      <div className="pl-schedules">
        {schedules.length === 0 ? (
          <span className="fe-text2">Runs when you press Run Now.</span>
        ) : (
          schedules.map((s) => <ScheduleLine key={s.id} schedule={s} compact />)
        )}
        <Button small kind="plain" icon="plus" onClick={() => (plans.schedule = newPlanSchedule(plan.id))}>
          Schedule
        </Button>
      </div>
    </div>
  );
}

const stageStatus: Record<string, { label: string; color: string; fill: string }> = {
  waiting: { label: "Waiting", color: Paint.text2, fill: Paint.hover },
  running: { label: "Running", color: Paint.accent, fill: Paint.accentSoft },
  done: { label: "Done", color: Paint.good, fill: Paint.goodSoft },
  skipped: { label: "Skipped", color: Paint.text2, fill: Paint.hover },
  stopped: { label: "Stopped", color: Paint.text2, fill: Paint.hover },
  failed: { label: "Failed", color: Paint.bad, fill: Paint.badSoft },
};

function StageLine({ stage, index, last, run, current }: { stage: Stage; index: number; last: boolean; run?: PlanRun["stages"][number]; current: boolean }) {
  useStore();
  const app = useApp();
  const st = run ? stageStatus[run.status] : undefined;
  const results = run && (run.passed.length > 0 || run.failed.length > 0) ? `${run.passed.length} passed, ${run.failed.length} failed` : undefined;
  return (
    <li className={current ? "pl-stage pl-stage-now" : "pl-stage"}>
      <span className="pl-stage-n">{index + 1}</span>
      <div className="pl-stage-words">
        <div>
          <span className="fe-medium">{flowName(app, stage.flow_id)}</span>
          <span className="fe-text2">{` on ${whoText(stage)}`}</span>
        </div>
        <div className="fe-callout fe-text2">
          {groupsText(stage.groups)}
          {!last && stage.after_max > 0 && ` · then waits ${rangeText(stage.after_min, stage.after_max)}`}
          {stage.on_fail === "stop" && " · ends the plan if any profile fails"}
          {results && ` · ${results}`}
          {run?.note && ` · ${run.note}`}
        </div>
      </div>
      {st && <Pill text={st.label} color={st.color} fill={st.fill} dot={run?.status === "running"} />}
    </li>
  );
}

function LiveNote({ run }: { run: PlanRun }) {
  const stage = run.stages[run.stage];
  let text: string;
  if (run.note) text = run.note;
  else if (run.waiting_until) text = `Waiting until ${whenText(run.waiting_until) ?? ""} before the next stage.`;
  else if (stage?.status === "running") text = `Stage ${run.stage + 1} of ${run.stages.length} is running on ${plural(stage.ids.length, "profile")}. Its progress is in the flow's Runs.`;
  else text = `Stage ${run.stage + 1} of ${run.stages.length}.`;
  return <InlineNotice tone="info" text={text} />;
}

// MARK: The plan's sheet

/** Minutes as typed (decimals allowed) for a wait kept in seconds. */
function MinutesField({ label, seconds, onChange }: { label: string; seconds: number; onChange: (secs: number) => void }) {
  const [text, setText] = useState<string | undefined>(undefined);
  const shown = String(Math.round((seconds / 60) * 100) / 100);
  return (
    <Input
      aria-label={label}
      width={58}
      inputMode="decimal"
      value={text ?? shown}
      onChange={(t) => {
        setText(t);
        const n = Number(t.trim().replace(",", "."));
        if (t.trim() !== "" && Number.isFinite(n) && n >= 0) onChange(Math.round(n * 60));
      }}
      onBlur={() => setText(undefined)}
    />
  );
}

function WaitRange({ label, min, max, onChange }: { label: string; min: number; max: number; onChange: (min: number, max: number) => void }) {
  return (
    <span className="pl-inline">
      <MinutesField label={`${label}, at least`} seconds={min} onChange={(s) => onChange(s, Math.max(s, max))} />
      <span>to</span>
      <MinutesField label={`${label}, at most`} seconds={max} onChange={(s) => onChange(Math.min(min, s), s)} />
      <span>minutes</span>
    </span>
  );
}

function PlanSheet({ start }: { start: Plan }) {
  useStore();
  const app = useApp();
  const plans = app.plans;
  const [plan, setPlan] = useState<Plan>(start);
  const setStage = (i: number, f: (s: Stage) => Stage) => setPlan((p) => ({ ...p, stages: p.stages.map((s, k) => (k === i ? f(s) : s)) }));
  const move = (i: number, by: number) =>
    setPlan((p) => {
      const stages = [...p.stages];
      const [s] = stages.splice(i, 1);
      stages.splice(i + by, 0, s);
      // The first stage has no stage before it: it runs on profiles of its own.
      if (stages[0].who !== "chosen") stages[0] = { ...stages[0], who: "chosen", profile_ids: p.stages[i].who === "chosen" ? p.stages[i].profile_ids : stages[0].profile_ids };
      return { ...p, stages };
    });
  const ready = plan.stages.length > 0 && plan.stages.every((s) => s.flow_id !== "" && (s.who !== "chosen" || s.profile_ids.length > 0));
  return (
    <SheetLayout
      title={start.id === "" ? "New run plan" : "Edit run plan"}
      message="Stages run one after another. Each runs a flow on some profiles, a few at a time, with waits you choose."
      width={680}
      actions={
        <>
          <Spacer />
          <Button keyboardShortcut="cancelAction" onClick={() => (plans.editing = undefined)} disabled={plans.saving}>
            Cancel
          </Button>
          <Button kind="primary" keyboardShortcut="defaultAction" onClick={() => void plans.save(plan)} disabled={plans.saving || !ready}>
            {plans.saving ? "Saving…" : "Save Plan"}
          </Button>
        </>
      }
    >
      <Row label="Name">
        <Input aria-label="Plan name" value={plan.name} prompt="Morning round" onChange={(v) => setPlan((p) => ({ ...p, name: v }))} data-autofocus />
      </Row>
      <div className="pl-edit-stages">
        {plan.stages.map((s, i) => (
          <StageEditor
            key={i}
            stage={s}
            index={i}
            count={plan.stages.length}
            onChange={(f) => setStage(i, f)}
            onMove={(by) => move(i, by)}
            onRemove={() => setPlan((p) => ({ ...p, stages: p.stages.filter((_, k) => k !== i) }))}
          />
        ))}
      </div>
      <div>
        <Button icon="plus" onClick={() => setPlan((p) => ({ ...p, stages: [...p.stages, newStage(p.stages.length === 0)] }))}>
          Add Stage
        </Button>
      </div>
      {plans.saveError !== undefined && <InlineNotice tone="error" text={plans.saveError} />}
    </SheetLayout>
  );
}

const whoChoices: { value: StageWho; label: string }[] = [
  { value: "chosen", label: "Profiles I choose" },
  { value: "same", label: "The same profiles as the stage before" },
  { value: "passed", label: "The ones that passed the stage before" },
  { value: "failed", label: "The ones that failed the stage before" },
];

function StageEditor({ stage, index, count, onChange, onMove, onRemove }: {
  stage: Stage; index: number; count: number; onChange: (f: (s: Stage) => Stage) => void; onMove: (by: number) => void; onRemove: () => void;
}) {
  useStore();
  const app = useApp();
  const flows = app.flows.flows.filter((f) => f.id !== "");
  const g = stage.groups;
  const setGroups = (next: Partial<Stage["groups"]>) => onChange((s) => ({ ...s, groups: { ...s.groups, ...next } }));
  const chosen = stage.profile_ids.filter((id) => app.profiles.some((p) => p.id === id));
  const groupsOf = stage.who === "chosen" && chosen.length > 0 ? Math.ceil(chosen.length / Math.max(1, g.size)) : undefined;
  return (
    <div className="pl-edit-stage">
      <div className="pl-edit-stage-head">
        <span className="pl-stage-n">{index + 1}</span>
        <span className="fe-medium">Stage {index + 1}</span>
        <Spacer />
        <Button small kind="plain" icon="chevron.up" title="Move up" aria-label="Move stage up" disabled={index === 0} onClick={() => onMove(-1)} />
        <Button small kind="plain" icon="chevron.down" title="Move down" aria-label="Move stage down" disabled={index === count - 1} onClick={() => onMove(1)} />
        <Button small kind="plain" icon="trash" title="Remove stage" aria-label="Remove stage" disabled={count === 1} onClick={onRemove} />
      </div>
      <Row label="Flow">
        <Dropdown
          title="Flow"
          value={stage.flow_id}
          onChange={(v) => onChange((s) => ({ ...s, flow_id: v }))}
          current={stage.flow_id === "" ? "Choose a flow" : (flows.find((f) => f.id === stage.flow_id)?.name ?? "A deleted flow")}
          options={[{ value: "", label: "Choose a flow" }, ...flows.map((f) => ({ value: f.id, label: f.name || "Untitled flow" }))]}
        />
      </Row>
      <Row label="Runs on">
        <Dropdown
          title="Runs on"
          value={stage.who}
          onChange={(v) => onChange((s) => ({ ...s, who: v }))}
          current={whoChoices.find((c) => c.value === stage.who)?.label ?? ""}
          options={index === 0 ? whoChoices.slice(0, 1) : whoChoices}
        />
      </Row>
      {stage.who === "chosen" && (
        <>
          <ProfilePicker
            profiles={app.profiles}
            chosen={chosen}
            onChange={(ids) => onChange((s) => ({ ...s, profile_ids: ids }))}
            isRunning={(id) => app.statuses[id]?.status === "running"}
            engineShort={shortOf}
          />
          <div className="fe-callout fe-text2">They run in the order you tick them: the first ones now, the rest after.</div>
        </>
      )}
      <Row label={<Explained title="At once" hint="How many profiles run the flow at the same time." />}>
        <span className="pl-inline">
          <Input
            aria-label="At once"
            width={52}
            inputMode="numeric"
            value={String(g.size)}
            onChange={(t) => {
              const n = Math.trunc(Number(t));
              if (Number.isFinite(n) && n >= 1) setGroups({ size: Math.min(20, n) });
            }}
          />
          <Segmented<GroupMode>
            aria-label="How a group starts"
            value={g.mode}
            onChange={(m) => setGroups({ mode: m })}
            options={[
              { value: "waves", label: "Whole group, then the next" },
              { value: "rolling", label: "Keep that many going" },
            ]}
          />
        </span>
      </Row>
      <Row
        label={
          <Explained
            title={g.mode === "waves" ? "Between groups" : "Before each next one"}
            hint={g.mode === "waves" ? "Once a whole group has ended, the plan waits this long before the next group starts: a random time in the range." : "When one ends, the next starts after this long: a random time in the range."}
          />
        }
      >
        <WaitRange label="Wait" min={g.gap_min} max={g.gap_max} onChange={(a, b) => setGroups({ gap_min: a, gap_max: b })} />
      </Row>
      {groupsOf !== undefined && groupsOf > 1 && g.mode === "waves" && (
        <div className="fe-callout fe-text2">{`${plural(chosen.length, "profile")} in ${groupsOf} groups of up to ${g.size}.`}</div>
      )}
      <Row label={<Explained title="If one fails" hint="A profile fails when the flow stops with an error for it. Ending the plan leaves the stages after this one unrun." />}>
        <Segmented<Stage["on_fail"]>
          aria-label="If one fails"
          value={stage.on_fail}
          onChange={(v) => onChange((s) => ({ ...s, on_fail: v }))}
          options={[
            { value: "go_on", label: "Carry on" },
            { value: "stop", label: "End the plan after this stage" },
          ]}
        />
      </Row>
      {index < count - 1 && (
        <Row label={<Explained title="Then wait" hint="After this stage ends, before the next one starts." />}>
          <WaitRange label="Then wait" min={stage.after_min} max={stage.after_max} onChange={(a, b) => onChange((s) => ({ ...s, after_min: a, after_max: b }))} />
        </Row>
      )}
    </div>
  );
}

// MARK: Schedules

function ScheduleLine({ schedule: s, compact = false }: { schedule: Schedule; compact?: boolean }) {
  useStore();
  const app = useApp();
  const plans = app.plans;
  const last = timeAgo(s.last_run);
  const what: ReactNode = s.plan_id
    ? `Run plan: ${plans.plans.find((p) => p.id === s.plan_id)?.name ?? "a deleted plan"}`
    : flowName(app, s.flow_id);
  return (
    <div className={compact ? "pl-sched pl-sched-compact" : "pl-sched"}>
      <Knob checked={s.enabled} aria-label={s.enabled ? "On" : "Off"} onChange={(on) => plans.setScheduleOn(s, on)} />
      <div className="pl-sched-words">
        <div>
          {!compact && <span className="fe-medium">{what} · </span>}
          {scheduleWhen(s, ruleText)}
          {!s.plan_id && <span className="fe-text2">{` in ${scheduleTargets(s)}`}</span>}
          {s.missed === "skip" && <span className="fe-text2"> · skipped if Masq was closed</span>}
        </div>
        <div className="fe-callout fe-text2">
          {`${s.enabled && s.next != null ? `Next: ${whenText(s.next) ?? ""}` : "Off"}${last !== undefined ? `. Last ran ${last}` : ""}${s.note != null ? `. ${s.note}` : ""}`}
        </div>
      </div>
      <Spacer />
      <Button small onClick={() => (plans.schedule = { ...s })}>
        Edit…
      </Button>
      <Button kind="icon" icon="trash" title="Delete schedule" aria-label="Delete schedule" onClick={() => plans.deleteSchedule(s.id)} />
    </div>
  );
}

function SchedulesPage() {
  useStore();
  const app = useApp();
  const plans = app.plans;
  const list = plans.schedules;
  return (
    <div className="fe-page">
      <TopBar
        leading={
          <>
            <span className="fe-title">Schedules</span>
            <span className="fe-count">{list.length}</span>
          </>
        }
        trailing={
          <Button kind="primary" icon="plus" onClick={() => (plans.schedule = newSchedule(""))} title="Run a flow or a run plan at set times">
            New Schedule
          </Button>
        }
      />
      {!plans.loaded ? (
        <div className="fe-center">
          <ProgressView />
        </div>
      ) : list.length === 0 ? (
        <EmptyState symbol="calendar.badge.clock" title="Nothing is scheduled" text="Run a flow or a run plan once, every so many minutes, or on chosen days. Masq starts it while it is open.">
          <Button kind="primary" icon="plus" onClick={() => (plans.schedule = newSchedule(""))}>
            New Schedule
          </Button>
        </EmptyState>
      ) : (
        <div className="fe-scroll">
          <div className="pl-list">
            <div className="pl-card">
              {list.map((s) => (
                <ScheduleLine key={s.id} schedule={s} />
              ))}
            </div>
            <div className="fe-callout fe-text2 pl-foot">Masq starts these only while it is open. A run is skipped while the one before it is still going.</div>
          </div>
        </div>
      )}
    </div>
  );
}
