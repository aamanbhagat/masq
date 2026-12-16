// Clean Up: what Masq keeps that nothing uses (downloaded browsers, caches, old profiles, flows, proxies and more),
// found when the page opens. Nothing is ticked for the person; Delete asks first, and each thing goes on its own.
import { useCallback, useEffect, useRef, useState } from "react";
import { cleanedText, cleanupGroups, confirmText, countText, itemKey, totalBytes, unusedPeriods, type CleanupItem, type CleanupScan } from "../kit/cleanup";
import { bytesText } from "../kit/cloud";
import { errorText } from "../kit/format";
import { useStore } from "../store";
import { Alert, Button, Check, Dropdown, EmptyState, FormPage, InlineNotice, Panel, PanelRow, ProgressView, Spacer, TopBar } from "../ui";
import { useApp } from "./context";
import "./Cleanup.css";

export function CleanupPage() {
  useStore();
  const app = useApp();
  const [days, setDays] = useState(30);
  const [scan, setScan] = useState<CleanupScan>();
  const [looking, setLooking] = useState(false);
  const [error, setError] = useState<string>();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [failed, setFailed] = useState<string[]>([]);
  const asked = useRef(0);

  const look = useCallback(async (period: number) => {
    const mine = ++asked.current;
    setLooking(true);
    try {
      const got = await app.api.cleanupScan(period);
      if (mine !== asked.current) return;
      setScan(got);
      setError(undefined);
      // Whatever was ticked and is still there stays ticked.
      const there = new Set(got.items.map(itemKey));
      setChosen((c) => new Set([...c].filter((k) => there.has(k))));
    } catch (e) {
      if (mine === asked.current) setError(errorText(e));
    } finally {
      if (mine === asked.current) setLooking(false);
    }
  }, [app]);

  useEffect(() => {
    void look(days);
  }, [look, days]);

  const items = scan?.items ?? [];
  const picked = items.filter((i) => chosen.has(itemKey(i)));
  const groups = cleanupGroups(items);
  const busy = looking || deleting;

  const toggle = (list: CleanupItem[], on: boolean) => {
    const next = new Set(chosen);
    for (const i of list) {
      if (on) next.add(itemKey(i));
      else next.delete(itemKey(i));
    }
    setChosen(next);
  };

  const remove = async () => {
    const these = picked;
    setDeleting(true);
    try {
      const done = await app.api.cleanupDelete(these);
      const said = cleanedText(done);
      app.notify(said.text, said.isError);
      setFailed(done.failed);
      setChosen(new Set());
      // What went may be on any page: read them all again.
      await Promise.allSettled([app.reload(), app.flows.load(), app.loadExtensions(), app.loadEngines(), app.plans.load()]);
    } catch (e) {
      app.notify(errorText(e), true);
    } finally {
      setDeleting(false);
    }
    await look(days);
  };

  const question = confirmText(picked);
  const period = unusedPeriods.find((p) => p.value === days);

  return (
    <div className="pl-page cu-page">
      <TopBar
        leading={<span className="pl-title">Clean Up</span>}
        trailing={
          <>
            <span className="cu-period-label">Unused for</span>
            <Dropdown
              title="Unused for"
              value={days}
              current={period?.label ?? `${days} days`}
              options={unusedPeriods}
              onChange={setDays}
              disabled={deleting}
              help="Profiles, flows, schedules and proxies count as unused once nothing has used them this long"
              width={120}
            />
            <Button icon="arrow.clockwise" onClick={() => void look(days)} disabled={busy}>
              Look Again
            </Button>
          </>
        }
      />
      {scan === undefined && error === undefined ? (
        <div className="pl-fill pl-center">
          <ProgressView size={16} label="Looking for what Masq doesn't use" />
        </div>
      ) : (
        <>
          <FormPage className="cu-scroll">
            {error !== undefined && (
              <InlineNotice tone="error" title="Couldn't look for unused things." text={error}>
                <Button onClick={() => void look(days)}>Try Again</Button>
              </InlineNotice>
            )}
            {scan?.browsers_error !== undefined && (
              <InlineNotice tone="caution" title="Couldn't check the downloaded browsers." text={scan.browsers_error} />
            )}
            {failed.length > 0 && (
              <InlineNotice tone="caution" title="Some things couldn't be deleted." text={failed.join("\n")}>
                <Button onClick={() => setFailed([])}>OK</Button>
              </InlineNotice>
            )}
            {scan !== undefined && items.length === 0 ? (
              <div className="cu-empty">
                <EmptyState
                  symbol="checkmark.circle"
                  title="Nothing to clean up"
                  text={`Nothing has gone unused for ${period?.label ?? `${days} days`}, and nothing is left over from things you deleted.`}
                />
              </div>
            ) : (
              <>
                {scan !== undefined && (
                  <div className="cu-summary" aria-live="polite">
                    Found {countText(items)} that can go. Nothing is deleted until you tick it and press Delete.
                  </div>
                )}
                {groups.map((g) => {
                  const on = g.items.filter((i) => chosen.has(itemKey(i))).length;
                  return (
                    <Panel key={g.kind} title={g.title} note={g.note}>
                      {g.items.length > 1 && (
                        <PanelRow className="cu-all">
                          <Check checked={on === g.items.length} mixed={on > 0 && on < g.items.length} onChange={(v) => toggle(g.items, v)} disabled={busy}>
                            {`Choose all ${g.items.length}`}
                          </Check>
                          <Spacer />
                          {totalBytes(g.items) > 0 && <span className="cu-size">{bytesText(totalBytes(g.items))}</span>}
                        </PanelRow>
                      )}
                      {g.items.map((i) => (
                        <PanelRow key={itemKey(i)} className="cu-row">
                          <Check wrap checked={chosen.has(itemKey(i))} onChange={(v) => toggle([i], v)} disabled={busy}>
                            <span className="cu-name">{i.name}</span>
                            <span>{i.why}</span>
                          </Check>
                          <Spacer min={12} />
                          {i.bytes !== undefined && i.bytes > 0 && <span className="cu-size">{bytesText(i.bytes)}</span>}
                        </PanelRow>
                      ))}
                    </Panel>
                  );
                })}
              </>
            )}
          </FormPage>
          {items.length > 0 && (
            <div className="cu-bar">
              <span className="cu-bar-text">{picked.length === 0 ? "Nothing chosen" : `${countText(picked)} chosen`}</span>
              {deleting && <ProgressView size={14} label="Deleting" />}
              <Spacer />
              {picked.length > 0 && (
                <Button kind="ghost" onClick={() => setChosen(new Set())} disabled={busy}>
                  Choose None
                </Button>
              )}
              <Button kind="primary" destructive disabled={picked.length === 0 || busy} onClick={() => setAsking(true)}>
                {deleting ? "Deleting…" : "Delete…"}
              </Button>
            </div>
          )}
        </>
      )}
      <Alert
        open={asking}
        title={question.title}
        message={question.message}
        buttons={[
          { label: "Cancel", role: "cancel" },
          { label: "Delete", role: "destructive", action: () => void remove() },
        ]}
        onClose={() => setAsking(false)}
      />
    </div>
  );
}
