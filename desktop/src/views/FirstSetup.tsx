// Port of MasqUI/FirstSetup.swift.
import type { FirstSetup } from "../app/AppModel";
import { useStore } from "../store";
import { Button, Icon, Paint, windowDrag } from "../ui";
import { useApp } from "./context";
import "./FirstSetup.css";

const listFormat = new Intl.ListFormat("en", { type: "conjunction" });

/** What shows while browsers download: on a new computer's first start, and after a license key is added. It covers
 *  the window until they're there, then the app carries on as before. */
export function SetupScreen({ setup }: { setup: FirstSetup }) {
  useStore();
  const model = useApp();
  const failed = setup.error !== undefined;
  const fraction = setup.total > 0 ? Math.min(setup.done / setup.total, 1) : 0;
  const stage = setup.error !== undefined
    ? "Stopped"
    : setup.done >= setup.total
      ? "Checking and unpacking"
      : setup.labels.length === 0
        ? "Downloading"
        : "Downloading " + listFormat.format(setup.labels);

  return (
    // Dragging it moves the window, as a title bar would, and nothing behind it takes a click.
    <div className="m-setup" {...windowDrag}>
      <div
        className="m-setup-symbol"
        style={{ color: failed ? Paint.bad : Paint.accentText, background: failed ? Paint.badSoft : Paint.accentSoft }}
        {...windowDrag}
      >
        <Icon name={failed ? "exclamationmark.triangle" : "arrow.down.circle"} size={24} weight="medium" />
      </div>
      <div className="m-setup-words" {...windowDrag}>
        <div className="m-setup-title">{failed ? "The download stopped" : "Getting Masq ready"}</div>
        <div className="m-setup-text">
          {failed
            ? "Masq couldn't finish downloading its browsers. Check the internet connection and try again: it carries on where it stopped. Or continue now, and each browser downloads the first time a profile uses it."
            : "Please wait while Masq downloads the browsers it needs. Each one downloads only once."}
        </div>
      </div>
      <div className="m-setup-progress" {...windowDrag}>
        <div className="m-setup-stage">{stage}</div>
        <Bar fraction={fraction} fill={failed ? Paint.bad : Paint.accent} />
        <div className="m-setup-numbers">
          <span>{Math.round(fraction * 100)}%</span>
          <span>
            {Math.trunc(setup.done / 1_000_000)} of {setup.estimated ? "about " : ""}
            {Math.trunc(setup.total / 1_000_000)} MB
          </span>
        </div>
      </div>
      {setup.error !== undefined && (
        <>
          <div className="m-setup-error selectable">{setup.error}</div>
          <div className="m-setup-buttons">
            <Button onClick={() => (model.firstSetup = undefined)} title="Use Masq now; each browser downloads the first time a profile uses it">
              Continue Without
            </Button>
            <Button kind="primary" onClick={() => void model.prepare()} title="Carry on downloading where it stopped">
              Try Again
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** A progress bar in the app's colours. */
function Bar({ fraction, fill }: { fraction: number; fill: string }) {
  return (
    <div
      className="m-setup-bar"
      role="progressbar"
      aria-label="Download progress"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.trunc(fraction * 100)}
      aria-valuetext={`${Math.trunc(fraction * 100)} percent`}
    >
      <div className="m-setup-bar-fill" style={{ width: `max(6px, ${fraction * 100}%)`, background: fill }} />
    </div>
  );
}
