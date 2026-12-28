// Flow Health tab: pass rate, recent outcomes, most failing step, and backup-selector ("about to break") warnings.
import { useStore } from "../store";
import { useApp } from "./context";
import { findStep, type Flow } from "../kit/flowTree";
import { plural, timeAgo } from "../kit/format";
import type { StepHealth } from "../kit/models";
import { Button, EmptyState, Icon, InlineNotice, Paint, Panel, Pill, Spacer } from "../ui";

function passRateColor(rate: number): string {
  if (rate >= 80) return Paint.good;
  if (rate >= 50) return Paint.warn;
  return Paint.bad;
}

function stepDisplay(flow: Flow, s: StepHealth, summarize: (stepId: string) => string | undefined): string {
  return summarize(s.step_id) || s.label || s.step_type.replace(/_/g, " ");
}

export function HealthTab({ flow }: { flow: Flow }) {
  useStore();
  const flows = useApp().flows;
  const health = flows.health;

  if (!health || (health.total_items === 0 && health.stopped_items === 0 && health.fragile_steps.length === 0 && health.unattributed_backup_warnings === 0)) {
    return (
      <EmptyState
        symbol="exclamationmark.shield"
        title="No health data yet"
        text="Once this flow finishes a run, its pass rate, most failing step, and backup-selector warnings will show here."
      />
    );
  }

  const summarize = (stepId: string): string | undefined => {
    const step = findStep(flow.steps, stepId);
    if (!step) return undefined;
    if (step.note && step.note.trim() !== "") return step.note.trim();
    const parts = flows.catalog.summarize(step, (id) => flows.flowName(id));
    const joined = parts.map((p) => p.text).join("").trim();
    return joined === "" ? undefined : joined;
  };

  const hasStep = (stepId: string) => findStep(flow.steps, stepId) !== undefined;
  const rate = health.pass_rate;
  const fragileCount = health.fragile_steps.length + (health.unattributed_backup_warnings > 0 ? 1 : 0);
  const top = health.top_failing_step;

  return (
    <div className="fr-scroll">
      <div className="fh-page">
        <div className="fh-kpis">
          <div className="fh-kpi">
            <span className="fh-kpi-label">Pass rate</span>
            <span className="fh-kpi-value" style={{ color: rate == null ? Paint.text2 : passRateColor(rate) }}>
              {rate == null ? "—" : `${rate.toFixed(rate % 1 === 0 ? 0 : 1)}%`}
            </span>
            <span className="fh-kpi-sub">
              {`${health.passed_items} passed, ${health.failed_items} failed${health.stopped_items > 0 ? `, ${health.stopped_items} stopped` : ""}`}
            </span>
          </div>
          <div className="fh-kpi">
            <span className="fh-kpi-label">Most failing step</span>
            {top ? (
              <>
                <span className="fh-kpi-value fh-oneline" style={{ color: Paint.bad, fontSize: 15 }}>
                  {stepDisplay(flow, top, summarize)}
                </span>
                <div className="m-hstack" style={{ gap: 6 }}>
                  <span className="fh-kpi-sub">{plural(top.failures, "failure")}</span>
                  {hasStep(top.step_id) && (
                    <Button small onClick={() => flows.jump(top.step_id)}>
                      Show Step
                    </Button>
                  )}
                </div>
              </>
            ) : (
              <>
                <span className="fh-kpi-value" style={{ color: Paint.good, fontSize: 16 }}>None</span>
                <span className="fh-kpi-sub">No step failures recorded</span>
              </>
            )}
          </div>
          <div className="fh-kpi">
            <span className="fh-kpi-label">About to break</span>
            <span className="fh-kpi-value" style={{ color: fragileCount > 0 ? Paint.warn : Paint.good }}>
              {fragileCount > 0 ? `${health.fragile_steps.length}${health.unattributed_backup_warnings > 0 ? "+" : ""}` : "0"}
            </span>
            <span className="fh-kpi-sub">
              {health.fragile_steps.length > 0
                ? `${plural(health.fragile_steps.length, "step")} using backup selector`
                : health.unattributed_backup_warnings > 0
                  ? `${plural(health.unattributed_backup_warnings, "warning")} from older runs`
                  : "All selectors healthy"}
            </span>
          </div>
        </div>

        {health.recent.length > 0 && (
          <Panel title="Recent runs" note={`Last ${plural(health.recent.length, "profile run")}${health.last_run_at ? ` · updated ${timeAgo(health.last_run_at) ?? ""}` : ""}`}>
            <div className="fh-dots" role="list" aria-label="Recent profile outcomes">
              {health.recent.map((r, i) => {
                const ok = r.status === "ok";
                const title = `${r.profile_name}: ${ok ? "Passed" : "Failed"}${r.at ? ` (${timeAgo(r.at) ?? ""})` : ""}${r.error ? ` — ${r.error}` : ""}`;
                return (
                  <span
                    key={`${r.run_id}:${r.profile_id}:${i}`}
                    role="listitem"
                    className="fh-dot"
                    title={title}
                    style={{ background: ok ? Paint.good : Paint.bad }}
                  />
                );
              })}
            </div>
          </Panel>
        )}

        {(health.fragile_steps.length > 0 || health.unattributed_backup_warnings > 0) && (
          <Panel
            title="Steps about to break"
            note="Elements found only by a backup selector or picture fallback. Update their primary selector before the site breaks the flow."
          >
            <div className="fh-list">
              {health.fragile_steps.map((s) => (
                <div key={s.step_id} className="fh-warnrow">
                  <span className="fh-warnicon" aria-hidden>
                    <Icon name="exclamationmark.triangle.fill" size={14} />
                  </span>
                  <div className="fh-warntext">
                    <div className="m-hstack" style={{ gap: 8, flexWrap: "wrap" }}>
                      <span className="fr-semibold">{stepDisplay(flow, s, summarize)}</span>
                      <Pill text="This step is about to break" color={Paint.warn} fill="var(--warn-soft)" />
                      <span className="fr-callout" style={{ color: Paint.text2 }}>
                        {`${plural(s.backup_warnings, "time")}${s.last_backup_at ? ` · last ${timeAgo(s.last_backup_at) ?? ""}` : ""}`}
                      </span>
                    </div>
                    {s.last_backup_message && (
                      <span className="fr-callout" style={{ color: Paint.text2 }}>
                        {s.last_backup_message}
                      </span>
                    )}
                  </div>
                  <Spacer />
                  {hasStep(s.step_id) && (
                    <Button small onClick={() => flows.jump(s.step_id)}>
                      Show Step
                    </Button>
                  )}
                </div>
              ))}
              {health.unattributed_backup_warnings > 0 && (
                <InlineNotice
                  tone="caution"
                  text={`${plural(health.unattributed_backup_warnings, "backup-selector warning")} logged in older runs before step tracking was added${health.last_unattributed_backup_message ? `: ${health.last_unattributed_backup_message}` : ""}`}
                />
              )}
            </div>
          </Panel>
        )}

        {health.steps.length > 0 && (
          <Panel title="Step breakdown" note="Sorted by failures, then backup-selector warnings and retries.">
            <div className="fh-table">
              <div className="fh-thead">
                <span className="fh-col-step">Step</span>
                <span className="fh-col-num">Failures</span>
                <span className="fh-col-num">Retries</span>
                <span className="fh-col-num">Backups</span>
                <span className="fh-col-status">Status</span>
                <span className="fh-col-action" />
              </div>
              {health.steps.map((s) => (
                <div key={s.step_id} className="fh-trow">
                  <div className="fh-col-step fh-stepinfo">
                    <span className="fr-medium fh-oneline">{stepDisplay(flow, s, summarize)}</span>
                    {s.last_error && (
                      <span className="fr-callout fh-oneline" style={{ color: Paint.text2 }} title={s.last_error}>
                        {s.last_error}
                      </span>
                    )}
                  </div>
                  <span className="fh-col-num" style={{ color: s.failures > 0 ? Paint.bad : Paint.text3 }}>
                    {s.failures}
                  </span>
                  <span className="fh-col-num" style={{ color: s.retries > 0 ? Paint.warn : Paint.text3 }}>
                    {s.retries}
                  </span>
                  <span className="fh-col-num" style={{ color: s.backup_warnings > 0 ? Paint.warn : Paint.text3 }}>
                    {s.backup_warnings}
                  </span>
                  <span className="fh-col-status">
                    {s.about_to_break ? (
                      <Pill text="About to break" color={Paint.warn} fill="var(--warn-soft)" />
                    ) : s.failures > 0 ? (
                      <Pill text="Failing" color={Paint.bad} fill={Paint.hover} />
                    ) : (
                      <Pill text="Retrying" color={Paint.warn} fill={Paint.hover} />
                    )}
                  </span>
                  <span className="fh-col-action">
                    {hasStep(s.step_id) && (
                      <Button small onClick={() => flows.jump(s.step_id)}>
                        Show Step
                      </Button>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}
