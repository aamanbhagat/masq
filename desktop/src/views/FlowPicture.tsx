// Port of MasqUI/FlowPicture.swift: a step's picture (taken in a browser or chosen from a file), where a press lands on
// it, how closely it must match, and what a Test found: the verdict and, for a picture, every look-alike to choose from.
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import { isMac } from "../native";
import { useStore } from "../store";
import { useApp } from "./context";
import { useLater } from "./later";
import { pictureFromFile } from "../app/files";
import type { FlowModel } from "../app/FlowModel";
import { errorText } from "../kit/format";
import type { JSONValue } from "../kit/json";
import { elementTestVerdict, type ElementTest } from "../kit/models";
import { StepPicture, type Point } from "../kit/picture";
import { Button, ChoiceDropdown, Icon, Input, Menu, askOpenPaths } from "../ui";
import "./FlowPicture.css";
import { ProgressView } from "../ui";

/** Pictures come as base64 text in a step: as something an <img> can show (the browser keeps the decoded copy). */
export function pictureImage(base64: string | null | undefined): string | undefined {
  if (!base64) return undefined;
  const type = base64.startsWith("/9j/") ? "jpeg" : base64.startsWith("iVBOR") ? "png" : "*";
  return `data:image/${type};base64,${base64}`;
}

/** A step's picture: taken by clicking the element in an open browser or chosen from a file; where to press on it;
 *  how closely the page must match; and, when several places look alike, which one a run uses. */
export function PictureEditor({ value, onChange, onRemove, seekChoice = false }: { value: JSONValue | undefined; onChange: (v: JSONValue | undefined) => void; onRemove?: () => void; seekChoice?: boolean }) {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const [tested, setTested] = useState<ElementTest | undefined>(undefined);
  const [testing, setTesting] = useState(false);
  // The look-alike number as typed: 1 is stored as nothing (the first), so showing the stored value would wipe the
  // "1" of "12" under the cursor.
  const [nthTyped, setNthTyped] = useState<string | undefined>(undefined);
  const pic = new StepPicture(value);
  const set = (change: (p: StepPicture) => void) => {
    const p = new StepPicture(value);
    change(p);
    onChange(p.json);
  };
  // A picture taken or a file chosen goes into the picture as it is when it comes (its look-alike or press point may
  // have been changed meanwhile), and nowhere when this picture was removed.
  const later = useLater({ value, onChange });
  const png = pic.png;
  useEffect(() => setTested(undefined), [png]);
  // The picture shown now: a look that answers after the picture was taken again or changed isn't about it.
  const shownPng = useRef(png);
  shownPng.current = png;

  const look = async (p: StepPicture, id: string) => {
    setTesting(true);
    const got = await flows.testElement({ by: [{ image: p.json }] }, id);
    if (shownPng.current === p.png) setTested(got);
    setTesting(false);
  };

  const chooseFile = async () => {
    try {
      // HEIC and TIFF are pictures only a Mac's webview can read.
      const path = (await askOpenPaths({ types: ["png", "jpg", "jpeg", ...(isMac ? ["heic", "tiff"] : []), "gif", "bmp", "webp"] }))[0];
      if (path === undefined) return;
      const got = await pictureFromFile(path);
      const now = later.now();
      if (now === undefined) return;
      const p = new StepPicture(now.value);
      p.replace(got);
      now.onChange(p.json);
    } catch (e) {
      flows.notify(errorText(e), true);
    }
  };

  return (
    <div className="fp-editor">
      {pic.isEmpty ? (
        <div className="fp-callout fp-text2">No picture yet. Take one by clicking the element in an open browser, or choose a screenshot of it.</div>
      ) : (
        <>
          <PressPoint picture={pic} choose={(at) => set((p) => void (p.point = at))} />
          <div className="fp-hstack">
            <span className="fp-caption fp-text2">{pic.point === undefined ? "Presses near the middle. Click the picture to choose the spot." : "Presses where the cross is."}</span>
            {pic.point !== undefined && (
              <Button kind="textLink" className="fp-caption" onClick={() => set((p) => void (p.point = undefined))}>
                Use the Middle
              </Button>
            )}
          </div>
        </>
      )}
      <div className="fp-flow fp-callout">
        <Take
          flows={flows}
          pic={pic}
          take={async (id) => {
            const r = await later.pick(() => flows.pickElement(id, true));
            if (r === undefined) return;
            const next = new StepPicture(r.now.value);
            next.replace(r.got);
            r.now.onChange(next.json);
            void look(next, id);
          }}
        />
        <Button kind="textLink" onClick={() => void chooseFile()}>
          {pic.isEmpty ? "Choose File…" : "Choose Another File…"}
        </Button>
        {!pic.isEmpty && <Find flows={flows} testing={testing} look={(id) => void look(pic, id)} />}
        {onRemove && (
          <Button kind="textLink" onClick={onRemove}>
            Remove Picture
          </Button>
        )}
      </div>
      {!pic.isEmpty && (
        <div className="fp-hstack">
          <ChoiceDropdown
            title="Must match"
            value={pic.match}
            onChange={(m) => set((p) => void (p.match = m))}
            choices={StepPicture.matches}
            width={128}
            help="How alike the page must look. Roughly also finds it when the page draws it a little differently (another size of text, a hover colour)."
          />
          <span className="fp-callout fp-text2">If several look alike, use number</span>
          <Input
            aria-label="Number"
            value={nthTyped ?? (pic.nth !== undefined ? String(pic.nth) : "")}
            prompt="1"
            width={44}
            onChange={(t) => {
              const digits = t.replace(/\D/g, "");
              setNthTyped(digits);
              set((p) => void (p.nth = digits === "" ? undefined : Number(digits)));
            }}
            onBlur={() => setNthTyped(undefined)}
          />
        </div>
      )}
      {!pic.isEmpty && seekChoice && (
        <div className="fp-hstack">
          <span className="fp-callout fp-text2">If it's not in view</span>
          <ChoiceDropdown
            title="If it's not in view"
            value={pic.seek}
            onChange={(v) => set((p) => void (p.seek = v))}
            choices={StepPicture.seeks}
            width={200}
            help="When a step presses or points at it by its picture: scrolling looks a screen at a time, down to the bottom and then up from where it started. Waits and conditions only look at what is showing."
          />
        </div>
      )}
      {tested && (
        <>
          <TestVerdict test={tested} />
          <MatchChooser
            test={tested}
            choose={(n) => {
              set((p) => void (p.nth = n));
              setTested({ ...tested, chosen: n });
            }}
          />
        </>
      )}
    </div>
  );
}

/** Taking the picture by clicking the element in an open browser; then it is looked for on that page at once, so
 *  several look-alikes are found (and the choice of which one asked for) before any run. (Swift's `take`.) */
function Take({ flows, pic, take }: { flows: FlowModel; pic: StepPicture; take: (id: string) => Promise<void> }) {
  const open = flows.pickers;
  const choose = take;
  const label = pic.isEmpty ? "Take in" : "Take Again in";
  if (flows.picking !== undefined) {
    return (
      <span className="fp-picking">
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
      <Button kind="textLink" icon="camera.viewfinder" onClick={() => void choose(open[0].id)} title={`Click the element in ${open[0].name}'s window; Masq keeps a picture of it as the page shows it now.`}>
        {`${label} ${open[0].name}`}
      </Button>
    );
  }
  if (open.length > 1) {
    return (
      <Menu kind="textLink" icon="camera.viewfinder" items={open.map((p) => ({ label: p.name, action: () => void choose(p.id) }))}>
        {`${label} a Browser`}
      </Menu>
    );
  }
  return (
    <span className="fp-text3" title="Open a profile and go to the page; then click the element there and Masq keeps its picture.">
      Open a profile to take it by clicking
    </span>
  );
}

/** Looking for the picture in an open browser (Swift's `test`). */
function Find({ flows, testing, look }: { flows: FlowModel; testing: boolean; look: (id: string) => void }) {
  const open = flows.openProfiles;
  if (testing) return <ProgressView />;
  if (open.length === 1) {
    return (
      <Button kind="textLink" icon="checkmark.circle" onClick={() => look(open[0].id)} title={`Looks for the picture in ${open[0].name}'s window and shows every place that matches. Nothing is clicked.`}>
        {`Find in ${open[0].name}`}
      </Button>
    );
  }
  if (open.length > 1) {
    return (
      <Menu kind="textLink" icon="checkmark.circle" items={open.map((p) => ({ label: p.name, action: () => look(p.id) }))}>
        Find in a Browser
      </Menu>
    );
  }
  return null;
}

/** The picture, drawn as the page shows it (shrunk to fit), with a cross where a press lands. Clicking moves the cross. */
export function PressPoint({ picture, choose }: { picture: StepPicture; choose: (at: Point) => void }) {
  const size = picture.size;
  const fit = size.width > 0 && size.height > 0 ? Math.min(1, 300 / size.width, 150 / size.height) * (Math.max(size.width, size.height) < 40 ? 2 : 1) : 1;
  const shown = { width: Math.max(8, size.width * fit), height: Math.max(8, size.height * fit) };
  const image = pictureImage(picture.png);
  const at = picture.point;
  const click = (e: ReactMouseEvent<HTMLDivElement>) => {
    // By the size it is drawn at, which is less than `shown` where the column is narrower than the picture.
    const r = e.currentTarget.getBoundingClientRect();
    choose({ x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height });
  };
  /** The arrow keys move the cross a little (more with Shift), for whoever has no pointer. */
  const nudge = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const by = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key];
    if (!by) return;
    e.preventDefault();
    const step = e.shiftKey ? 0.1 : 0.02, from = at ?? { x: 0.5, y: 0.5 };
    const within = (v: number) => Math.min(1, Math.max(0, v));
    choose({ x: within(from.x + by[0] * step), y: within(from.y + by[1] * step) });
  };
  return (
    <div
      className="fp-press"
      style={{ width: shown.width, aspectRatio: `${shown.width} / ${shown.height}` }}
      onClick={click}
      onKeyDown={nudge}
      tabIndex={0}
      title="Click where a press should land on it, or move the cross with the arrow keys"
      role="group"
      aria-label="The step's picture, and where a press lands on it"
    >
      {image && <img src={image} alt="" draggable={false} />}
      {at && (
        <span className="fp-cross" style={{ left: `calc(${at.x * 100}% - 8.5px)`, top: `calc(${at.y * 100}% - 8.5px)` }}>
          <Cross color="#fff" width={4} />
          <Cross color="var(--accent)" width={2} />
        </span>
      )}
    </div>
  );
}

/** Two lines through the middle of its box. */
export function Cross({ color, width }: { color: string; width: number }) {
  return (
    <svg width={17} height={17} viewBox="0 0 17 17" aria-hidden>
      <path d="M8.5 0V17M0 8.5H17" stroke={color} strokeWidth={width} fill="none" />
    </svg>
  );
}

/** What a Test or Find found, in a sentence. */
export function TestVerdict({ test }: { test: ElementTest }) {
  const verdict = elementTestVerdict(test);
  const color = verdict.level === "good" ? "var(--good)" : verdict.level === "bad" ? "var(--bad)" : "var(--warn)";
  const symbol = verdict.level === "good" ? "checkmark.circle.fill" : verdict.level === "bad" ? "xmark.circle.fill" : "exclamationmark.circle.fill";
  return (
    <div className="fp-verdict fp-callout selectable" style={{ color }}>
      <Icon name={symbol} />
      <span>{verdict.text}</span>
    </div>
  );
}

/** The window as the picture was looked for in it, every match outlined and numbered in reading order. With more
 *  than one, clicking a match makes it the one a run uses. */
export function MatchChooser({ test, choose }: { test: ElementTest; choose: (n: number) => void }) {
  const image = pictureImage(test.shot);
  const view = test.view;
  if (test.picture !== true || !image || !view || view.length !== 2 || !(view[0] > 0)) return null;
  const boxes = test.boxes ?? [];
  const width = Math.min(300, view[0]);
  const pct = (share: number) => `${share * 100}%`;
  const chosen = test.chosen ?? 1;
  return (
    <div className="fp-matches">
      <div className="fp-shot" style={{ width, aspectRatio: `${view[0]} / ${view[1]}` }}>
        <img src={image} alt="" draggable={false} />
        {boxes.map((b, i) => {
          const on = i + 1 === chosen;
          return (
            <button
              key={i}
              type="button"
              className={on ? "fp-box fp-box-on" : "fp-box"}
              style={{ left: pct(b[0] / view[0]), top: pct(b[1] / view[1]), width: pct(b[2] / view[0]), height: pct(b[3] / view[1]), minWidth: 6, minHeight: 6 }}
              onClick={() => choose(i + 1)}
              title={boxes.length > 1 ? `Use number ${i + 1}` : "The place that matches"}
              aria-label={`Match number ${i + 1}${on ? ", chosen" : ""}`}
            >
              <span className="fp-box-number">{i + 1}</span>
            </button>
          );
        })}
      </div>
      {boxes.length > 1 && <div className="fp-caption fp-text3">Numbered in reading order: rows from the top, left to right in a row.</div>}
    </div>
  );
}
