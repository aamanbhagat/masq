// Check a profile: a hidden, throwaway copy of it opens, and the sheet lists what sites see (IP, time zone, language,
// WebRTC, DNS) and whether any of it gives this computer away.
import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { useDismiss } from "./Sheets";
import { errorText } from "../kit/format";
import type { Profile, ProfileCheck, ProfileCheckItem } from "../kit/models";
import { Button, Icon, InlineNotice, Paint, ProgressView, Sheet, SheetLayout, Spacer } from "../ui";
import "./Check.css";

const symbols: Record<ProfileCheckItem["state"], { icon: string; color: string; fill: string; said: string }> = {
  ok: { icon: "checkmark.circle.fill", color: Paint.good, fill: Paint.goodSoft, said: "Passed" },
  warn: { icon: "exclamationmark.triangle.fill", color: Paint.warn, fill: Paint.warnSoft, said: "Worth a look" },
  bad: { icon: "xmark.octagon.fill", color: Paint.bad, fill: Paint.badSoft, said: "Problem" },
};

const labels: Record<ProfileCheckItem["key"], string> = {
  proxy: "Proxy",
  ip: "IP address",
  timezone: "Time zone",
  language: "Language",
  webrtc: "WebRTC",
  dns: "DNS",
};

export function CheckSheet({ profile }: { profile: Profile | undefined }) {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const [result, setResult] = useState<ProfileCheck | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [running, setRunning] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => void (live.current = false);
  }, []);

  const run = () => {
    if (!profile) return;
    setRunning(true);
    setError(undefined);
    setResult(undefined);
    void (async () => {
      try {
        const got = await app.api.checkProfile(profile.id);
        if (live.current) setResult(got);
      } catch (e) {
        if (live.current) setError(errorText(e));
      }
      if (live.current) setRunning(false);
    })();
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(run, [profile?.id]);
  // The profile was deleted meanwhile (by a bulk delete, the API, Telegram): the sheet goes, rather than staying open
  // unseen and keeping the pages behind it waiting.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void (profile === undefined && dismiss()), [profile === undefined]);
  if (!profile) return null;

  const problems = result?.checks.filter((c) => c.state === "bad").length ?? 0;
  const warnings = result?.checks.filter((c) => c.state === "warn").length ?? 0;
  const verdict =
    result === undefined
      ? undefined
      : problems > 0
        ? { tone: "error" as const, text: `${problems === 1 ? "One problem" : `${problems} problems`} to fix before using this profile.` }
        : warnings > 0
          ? { tone: "caution" as const, text: "Nothing gives this computer away, but some things are worth a look." }
          : { tone: "success" as const, text: "Everything sites can see fits the proxy's location. Nothing gives this computer away." };

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title={`Check “${profile.name}”`}
        message="A hidden copy of this profile opens with its fingerprint and proxy, but none of its data, and looks at what sites see. The profile itself isn't touched, even if it is open."
        width={600}
        actions={
          <>
            <Spacer />
            <Button onClick={run} disabled={running} icon="arrow.clockwise">
              Check Again
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={dismiss}>
              Done
            </Button>
          </>
        }
      >
        {running && (
          <div className="ck-running">
            <ProgressView size={14} label="Checking" />
            <span>Opening a hidden copy of the profile and looking around. This takes up to a minute.</span>
          </div>
        )}
        {error !== undefined && <InlineNotice tone="error" title="The check couldn't run." text={error} />}
        {verdict && <InlineNotice tone={verdict.tone} text={verdict.text} />}
        {result && (
          <ul className="ck-list" aria-label="Checks">
            {result.checks.map((c) => {
              const s = symbols[c.state];
              return (
                <li key={c.key} className="ck-item">
                  <span className="ck-mark" style={{ color: s.color, background: s.fill }} title={s.said} role="img" aria-label={s.said}>
                    <Icon name={s.icon} size={13} />
                  </span>
                  <div className="ck-words">
                    <div className="ck-kind">{labels[c.key]}</div>
                    <div className="ck-title">{c.title}</div>
                    {c.detail && <div className="ck-detail selectable">{c.detail}</div>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </SheetLayout>
    </Sheet>
  );
}
