// Check Profile over several profiles: one row each, pass, warning or fail. A click on a row says why.
import { Fragment, useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { useDismiss } from "./Sheets";
import { verdict, type BulkCheckRow, type Verdict } from "../kit/bulkCheck";
import type { ProfileCheckItem } from "../kit/models";
import { Button, Icon, Paint, Sheet, SheetLayout, Spacer } from "../ui";
import "./BulkCheck.css";

const columns: [ProfileCheckItem["key"], string][] = [
  ["proxy", "Proxy"],
  ["ip", "IP"],
  ["timezone", "Time zone"],
  ["language", "Language"],
  ["webrtc", "WebRTC"],
  ["dns", "DNS"],
];

const marks: Record<ProfileCheckItem["state"], { icon: string; color: string; said: string }> = {
  ok: { icon: "checkmark.circle.fill", color: Paint.good, said: "Passed" },
  warn: { icon: "exclamationmark.triangle.fill", color: Paint.warn, said: "Warning" },
  bad: { icon: "xmark.octagon.fill", color: Paint.bad, said: "Failed" },
};

const verdicts: Record<Verdict, { text: string; color: string }> = {
  pass: { text: "Pass", color: Paint.good },
  warn: { text: "Warning", color: Paint.warn },
  fail: { text: "Fail", color: Paint.bad },
};

const waiting: Record<BulkCheckRow["state"], string> = { waiting: "Waiting", running: "Checking…", done: "", error: "Couldn't run", stopped: "Stopped" };

export function BulkCheckSheet() {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const [open, setOpen] = useState<string | undefined>(undefined);
  const { ids, rows, running } = app.bulkCheck;
  const done = ids.filter((id) => rows[id].state === "done" || rows[id].state === "error").length;
  const again = ids.filter((id) => !rows[id].result || verdict(rows[id].result!) !== "pass");

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title={`Check ${ids.length} profiles`}
        message={running ? `${done} of ${ids.length} checked. Closing this leaves it running.` : "A hidden copy of each profile looked at what sites see."}
        width={780}
        actions={
          <>
            {running ? (
              <Button onClick={() => app.stopBulkCheck()} title="The checks already open still finish">
                Stop
              </Button>
            ) : (
              <Button icon="arrow.clockwise" disabled={again.length === 0} onClick={() => app.checkProfiles(again)}>
                Check {again.length} Again
              </Button>
            )}
            <Spacer />
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={dismiss}>
              Done
            </Button>
          </>
        }
      >
        <div className="bc-scroll">
          <table className="bc-table">
            <thead>
              <tr>
                <th>Profile</th>
                <th>Result</th>
                {columns.map(([key, label]) => (
                  <th key={key} className="bc-mid">{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ids.map((id) => {
                const row = rows[id];
                const v = row.result ? verdicts[verdict(row.result)] : undefined;
                const notes = row.result?.checks.filter((c) => c.state !== "ok") ?? [];
                return (
                  <Fragment key={id}>
                    <tr className="bc-row" onClick={() => setOpen(open === id ? undefined : id)}>
                      <td className="bc-name">{app.name(id)}</td>
                      <td style={{ color: v?.color ?? (row.state === "error" ? Paint.bad : Paint.text2), fontWeight: v ? 600 : 400 }}>{v?.text ?? waiting[row.state]}</td>
                      {columns.map(([key]) => {
                        const item = row.result?.checks.find((c) => c.key === key);
                        const m = item && marks[item.state];
                        return (
                          <td key={key} className="bc-mid">
                            {m ? (
                              <span style={{ color: m.color }} title={item.title} role="img" aria-label={m.said}>
                                <Icon name={m.icon} size={13} />
                              </span>
                            ) : (
                              "–"
                            )}
                          </td>
                        );
                      })}
                    </tr>
                    {open === id && (
                      <tr>
                        <td colSpan={2 + columns.length} className="bc-detail selectable">
                          {row.error ?? (notes.length === 0 ? (row.result ? "Nothing to fix." : waiting[row.state]) : notes.map((c) => <div key={c.key}><b>{c.title}.</b> {c.detail}</div>))}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </SheetLayout>
    </Sheet>
  );
}
