// The phone recorder: what the person does on a phone's live screen in Masq, turned into phone steps.
//
// Input reaches a phone over the live view's WebRTC data channel (Mobilerun's DeviceStream sends scrcpy touch, scroll
// and key messages from mouse, touch, wheel and keyboard events on its own element). Masq doesn't send anything itself:
// views/PhoneLive.tsx listens to the same events on the element around the live view, in the capture phase and without
// stopping or changing them, and hands them here. So this sees what the live view sends, and only that: taps on the
// phone's own on-screen keyboard are taps, text pasted with ⌘V is out of sight, and nothing done on the phone some
// other way (a flow, the AI, another viewer) is seen at all.
//
// Points come in the live picture's pixels and go out in the phone's own screen space (the one Mobilerun's ui-state
// gives element bounds in, and taps take), scaled by the screen size from the last read of the screen.
//
// A tap is named after what it hit, so replay finds it by its text even where things have moved. The screen is read
// (ui-state, through the core) a moment after each input, once it has settled; a tap is named from a read that began
// after the input before it had settled and before the tap itself, so it is what the person saw. Until such a read
// comes, the tap is a tap on a place; if one comes, the step is updated with the name. A tap that opened an app from
// the home screen becomes an Open app step once a read shows the app (Android: Mobilerun can't open apps on an iPhone).
import { newStepID, type FlowVar, type Step } from "./flowTree.ts";
import type { JSONObject, JSONValue } from "./json.ts";
import type { RecordedEditBody } from "./models.ts";

/** How long after an input the screen is taken to have settled (an animation, a new screen drawing). */
export const SETTLE_MS = 700;
/** A press shorter than this that didn't move is a tap; longer, a long press. */
export const LONG_PRESS_MS = 500;
/** Wheel turns this close together are one swipe. */
export const WHEEL_GAP_MS = 700;
/** Movement (as a share of the screen's shorter side) under which a press counts as staying put. */
const STILL = 0.025;
/** A tap not named by a read asked this long after it is left a tap on a place. */
const FORGET_MS = 15_000;

export interface Point {
  x: number;
  y: number;
}

/** One element of Mobilerun's ui-state tree, as much of it as the recorder reads. */
interface A11yNode {
  text?: unknown;
  contentDescription?: unknown;
  hint?: unknown;
  resourceId?: unknown;
  className?: unknown;
  boundsInScreen?: { left?: unknown; top?: unknown; right?: unknown; bottom?: unknown };
  isVisibleToUser?: unknown;
  isPassword?: unknown;
  children?: unknown;
}

type Box = [number, number, number, number];

const str = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : NaN);

function boxOf(n: A11yNode): Box | null {
  const b = n.boundsInScreen ?? {};
  const [l, t, r, bt] = [num(b.left), num(b.top), num(b.right), num(b.bottom)];
  return r > l && bt > t ? [l, t, r, bt] : null;
}

/** Every element, depth first: phone.py's `nodes`. */
function nodes(screen: JSONValue): A11yNode[] {
  const out: A11yNode[] = [];
  const walk = (n: unknown) => {
    if (n === null || typeof n !== "object" || Array.isArray(n)) return;
    out.push(n as A11yNode);
    const kids = (n as A11yNode).children;
    if (Array.isArray(kids)) kids.forEach(walk);
  };
  walk(screen !== null && typeof screen === "object" && !Array.isArray(screen) ? (screen as JSONObject).a11y_tree : undefined);
  return out;
}

const shown = (n: A11yNode) => n.isVisibleToUser !== false && boxOf(n) !== null;

/** What a tap step would look for: the element's words, description or hint, else its id (phone.py's `find`). */
function nameOf(n: A11yNode): string {
  for (const k of ["text", "contentDescription", "hint"] as const) {
    const v = str(n[k]);
    if (v) return v;
  }
  return str(n.resourceId).split("/").pop() ?? "";
}

/** phone.py's `find`: whole matches (case aside) before ones that only contain the text. */
function found(screen: JSONValue, text: string): A11yNode[] {
  const want = text.trim().toLocaleLowerCase();
  if (!want) return [];
  const whole: A11yNode[] = [];
  const part: A11yNode[] = [];
  for (const n of nodes(screen)) {
    if (!shown(n)) continue;
    const names = (["text", "contentDescription", "hint", "resourceId"] as const).map((k) => str(n[k]).toLocaleLowerCase());
    const rid = names[3].split("/").pop() ?? "";
    if (names.slice(0, 3).includes(want) || (rid !== "" && want === rid)) whole.push(n);
    else if (names.slice(0, 3).some((s) => s !== "" && s.includes(want))) part.push(n);
  }
  return [...whole, ...part];
}

/** The screen's size in the space taps use (phone.py's `size`). */
export function screenSize(screen: JSONValue): { w: number; h: number } | null {
  if (screen === null || typeof screen !== "object" || Array.isArray(screen)) return null;
  const ctx = (screen.device_context ?? {}) as JSONObject;
  const b = (ctx.screen_bounds ?? {}) as JSONObject;
  let w = num(b.width), h = num(b.height);
  if (!(w > 0 && h > 0)) {
    const m = (ctx.display_metrics ?? {}) as JSONObject;
    w = num(m.widthPixels);
    h = num(m.heightPixels);
  }
  if (!(w > 0 && h > 0)) {
    const root = nodes(screen)[0];
    const box = root ? boxOf(root) : null;
    if (!box) return null;
    [w, h] = [box[2], box[3]];
  }
  return { w, h };
}

/** The app in front (phone.py's `app_of`). */
export function appOf(screen: JSONValue): string {
  if (screen === null || typeof screen !== "object" || Array.isArray(screen)) return "";
  const s = (screen.phone_state ?? {}) as JSONObject;
  return str(s.packageName) || str(s.currentApp);
}

/** A home screen: where tapping an icon opens an app. */
const isLauncher = (app: string) => /launcher|\.home$|trebuchet/i.test(app);

/** What a tap at `pt` hit, as a tap step can find it again: the smallest shown element there with a name (or the
 *  nearest named one around it, unless that covers most of the screen), and which of the elements with that name it
 *  is. Null when nothing there has a name a step could find it by. */
export function targetAt(screen: JSONValue, pt: Point): { text: string; nth: number; password: boolean } | null {
  const size = screenSize(screen);
  const whole = size ? size.w * size.h : Infinity;
  const inside = (b: Box) => pt.x >= b[0] && pt.x <= b[2] && pt.y >= b[1] && pt.y <= b[3];
  const hits = nodes(screen).filter((n) => shown(n) && inside(boxOf(n)!));
  // Smallest first: the button under the finger before the list around it.
  hits.sort((a, b) => area(boxOf(a)!) - area(boxOf(b)!));
  for (const n of hits) {
    if (area(boxOf(n)!) > whole * 0.5) break; // a screen-sized container's name says nothing about the tap
    const text = nameOf(n);
    if (!text) continue;
    const all = found(screen, text);
    const i = all.findIndex((m) => m === n || (boxOf(m) !== null && inside(boxOf(m)!) && area(boxOf(m)!) <= area(boxOf(n)!)));
    if (i < 0) continue;
    return { text, nth: i + 1, password: n.isPassword === true || /password/i.test(str(n.className)) };
  }
  return null;
}

const area = (b: Box) => (b[2] - b[0]) * (b[3] - b[1]);

/** A key as the live view reads it (KeyboardEvent's own fields). */
export interface KeyIn {
  key: string;
  code: string;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
}

/** Keys the live view sends that no phone step can do again. */
export type Skipped = "keys" | "paste" | "multitouch";

interface Tap {
  step: string;
  /** Where, in the live picture and its size then: turned into the phone's pixels with the read that names it. */
  video: Point;
  size: { w: number; h: number };
  /** When the press began and when the input before it ended: a read that began between the two is what was tapped. */
  t: number;
  before: number;
  long: number;
  /** Set once named: the app it was tapped in, for spotting an app opened from the home screen. */
  app?: string;
  ended: number;
  password?: boolean;
}

export interface PhoneRecorderOptions {
  emit: (e: RecordedEditBody) => void;
  /** An iPhone: Mobilerun can't open its apps, so a tap that opens one stays a tap. A function is asked each time it
   *  matters, so a phone list that loads after recording starts is still seen. */
  ios?: boolean | (() => boolean);
  /** Variable names the flow has, so a typed password gets one of its own. */
  taken?: string[];
  /** Told when the person did something that can't become a step, to say so. */
  skipped?: (what: Skipped) => void;
}

/** Turns input on a phone's live screen into recorded edits (add, update, var), as the browser recorder sends them. */
export class PhoneRecorder {
  private readonly o: PhoneRecorderOptions;
  private screen: JSONValue = null;
  private readAt = -Infinity;
  /** When the last input ended: the screen may change until SETTLE_MS after it. */
  lastInput = -Infinity;
  private press: { start: Point; at: Point; t: number; far: boolean; id: string } | undefined = undefined;
  /** Taps not named yet, and named taps on a home screen waiting to see what opened. */
  private unnamed: Tap[] = [];
  private launches: Tap[] = [];
  /** The tap that typing would go into: the last one, until something else (a swipe, a button) comes between. */
  private focusTap: Tap | undefined = undefined;
  private typing: { step: string; text: string; enter: boolean; secret?: string; afterTap?: string } | undefined = undefined;
  private button: { step: string; button: string; count: number } | undefined = undefined;
  private wheel: { step: string; dx: number; dy: number; t: number } | undefined = undefined;
  private taken: Set<string>;
  /** A secret variable whose Type step was taken back with Backspace: the next password typed uses it again. */
  private freeSecret: string | undefined = undefined;

  constructor(o: PhoneRecorderOptions) {
    this.o = o;
    this.taken = new Set(o.taken ?? []);
  }

  /** A read of the screen (ui-state) that was asked for at `askedAt`. Names taps it can, and spots apps opened. */
  read(screen: JSONValue, askedAt: number): void {
    if (askedAt >= this.readAt) {
      this.screen = screen;
      this.readAt = askedAt;
    }
    for (const tap of [...this.unnamed]) {
      if (askedAt > tap.t + FORGET_MS) {
        // Reads asked well after the tap only: none from before it is still on its way. It stays a tap on a place.
        this.unnamed = this.unnamed.filter((x) => x !== tap);
      } else if (askedAt <= tap.t && askedAt >= tap.before + SETTLE_MS) {
        this.unnamed = this.unnamed.filter((x) => x !== tap);
        this.name(tap, screen);
      }
    }
    const app = appOf(screen);
    for (const tap of [...this.launches]) {
      if (askedAt < tap.ended + SETTLE_MS) continue;
      this.launches = this.launches.filter((x) => x !== tap);
      if (app && app !== tap.app && !isLauncher(app) && app !== "com.android.systemui") {
        // Opening it by name works wherever its icon has moved to, or when it is on another home screen page.
        this.o.emit({ op: "replace", id: tap.step, step: { id: tap.step, type: "phone_app", p: { do: "open", app } } });
      }
    }
  }

  /** Live-picture pixels in the phone's own, by the screen size of a read (the newest one unless given). */
  private toPhone(pt: Point, video: { w: number; h: number }, screen: JSONValue = this.screen): Point {
    let size = screen !== null ? screenSize(screen) : null;
    if (size && size.w > size.h !== video.w > video.h) size = { w: size.h, h: size.w }; // turned since the read
    const sx = size ? size.w / video.w : 1, sy = size ? size.h / video.h : 1;
    return { x: Math.round(pt.x * sx), y: Math.round(pt.y * sy) };
  }

  private shorter(video: { w: number; h: number }): number {
    return Math.min(video.w, video.h);
  }

  /** The finger (or the mouse button) goes down at a point of the live picture. */
  down(pt: Point, video: { w: number; h: number }, t: number): void {
    if (this.press) {
      this.o.skipped?.("multitouch"); // a second finger: pinches can't be replayed
      return;
    }
    this.press = { start: this.toPhone(pt, video), at: this.toPhone(pt, video), t, far: false, id: "" };
    this.pressVideoStart = pt;
    this.pressVideoSize = video;
  }
  /** Where the press began in the live picture: how far it moved is judged there, whatever the phone's scale. */
  private pressVideoStart: Point = { x: 0, y: 0 };
  private pressVideoSize = { w: 1, h: 1 };

  move(pt: Point, video: { w: number; h: number }): void {
    const p = this.press;
    if (!p) return;
    p.at = this.toPhone(pt, video);
    const s = this.pressVideoStart;
    if (Math.hypot(pt.x - s.x, pt.y - s.y) > STILL * this.shorter(video)) p.far = true;
  }

  /** The finger lifts (or leaves the picture, which the live view takes as a lift). `pt`: where, when known. */
  up(pt: Point | null, video: { w: number; h: number }, t: number): void {
    const p = this.press;
    if (!p) return;
    if (pt) this.move(pt, video);
    this.press = undefined;
    this.endTyping();
    this.button = undefined;
    this.wheel = undefined;
    const ms = Math.max(0, t - p.t);
    const before = this.lastInput;
    this.lastInput = t;
    this.focusTap = undefined;
    if (p.far) {
      const step: Step = { id: newStepID(), type: "phone_swipe", p: { dir: "points", x1: p.start.x, y1: p.start.y, x2: p.at.x, y2: p.at.y, seconds: round1(ms / 1000) } };
      this.o.emit({ op: "add", step });
      return;
    }
    const long = ms >= LONG_PRESS_MS ? round1(ms / 1000) : 0;
    const tp: JSONObject = { on: "point", x: p.start.x, y: p.start.y };
    if (long) {
      tp.long = true;
      tp.hold = long;
    }
    const step: Step = { id: newStepID(), type: "phone_tap", p: tp };
    this.o.emit({ op: "add", step });
    const tap: Tap = { step: step.id, video: this.pressVideoStart, size: this.pressVideoSize, t: p.t, before, long, ended: t };
    if (!long) this.focusTap = tap;
    // A read already in hand that is recent enough names it now; otherwise the next one may.
    if (this.screen !== null && this.readAt <= p.t && this.readAt >= before + SETTLE_MS) this.name(tap, this.screen);
    else this.unnamed.push(tap);
  }

  private isIos(): boolean {
    const ios = this.o.ios;
    return typeof ios === "function" ? ios() : ios === true;
  }

  private name(tap: Tap, screen: JSONValue): void {
    const at = this.toPhone(tap.video, tap.size, screen);
    const hit = targetAt(screen, at);
    tap.app = appOf(screen);
    if (hit) {
      const p: JSONObject = { on: "either", text: hit.text, x: at.x, y: at.y };
      if (hit.nth > 1) p.nth = hit.nth;
      if (tap.long) {
        p.long = true;
        p.hold = tap.long;
      }
      this.o.emit({ op: "update", id: tap.step, p });
      tap.password = hit.password;
      // Typed into a password field before the name came: hidden now.
      if (hit.password && this.typing !== undefined && this.typing.afterTap === tap.step && this.typing.secret === undefined) this.hide(this.typing);
    }
    if (!tap.long && !this.isIos() && isLauncher(tap.app)) this.launches.push(tap);
  }

  /** A turn of the mouse wheel (or a two-finger trackpad scroll) over the picture: the live view scrolls the phone
   *  there. Turns close together become one swipe; the phone's own scroll distance per turn varies, so the distance
   *  is a fair guess, not exact. */
  scroll(deltaX: number, deltaY: number, deltaMode: number, t: number): void {
    this.endTyping();
    this.button = undefined;
    this.focusTap = undefined;
    const unit = deltaMode === 1 ? 1 / 3 : deltaMode === 2 ? 3 : 1 / 100; // in wheel turns, as the live view counts them
    const dx = deltaX * unit, dy = deltaY * unit;
    this.lastInput = t;
    const w = this.wheel;
    if (w && t - w.t < WHEEL_GAP_MS && Math.sign(w.dy) === Math.sign(dy) && Math.sign(w.dx) === Math.sign(dx)) {
      w.dx += dx;
      w.dy += dy;
      w.t = t;
      this.o.emit({ op: "update", id: w.step, p: swipeOf(w.dx, w.dy) });
      return;
    }
    const step: Step = { id: newStepID(), type: "phone_swipe", p: swipeOf(dx, dy) };
    this.wheel = { step: step.id, dx, dy, t };
    this.o.emit({ op: "add", step });
  }

  /** Back, Home or Recent apps, from the live view's buttons. The same one again adds to its count. */
  nav(which: "back" | "home" | "recents", t: number): void {
    this.endTyping();
    this.wheel = undefined;
    this.focusTap = undefined;
    this.lastInput = t;
    this.press1(which);
  }

  private press1(button: string): void {
    const b = this.button;
    if (b && b.button === button) {
      b.count += 1;
      this.o.emit({ op: "update", id: b.step, p: { button, count: b.count } });
      return;
    }
    const step: Step = { id: newStepID(), type: "phone_button", p: { button } };
    this.button = { step: step.id, button, count: 1 };
    this.o.emit({ op: "add", step });
  }

  /** A key pressed while the live view has the keyboard. Mirrors what the live view sends: a character is typed as
   *  text, Enter, Backspace and Tab as keys; ⌘V (Ctrl+V) pastes this computer's clipboard. */
  key(k: KeyIn, t: number): void {
    this.lastInput = t;
    this.wheel = undefined;
    if (k.ctrl || k.meta) {
      const key = k.key.toLowerCase();
      if (key === "v") {
        this.endTyping();
        this.button = undefined;
        // Masq can't read what was pasted without asking for the clipboard itself (the live view already did).
        this.o.emit({ op: "add", step: { id: newStepID(), type: "comment", p: { text: "Pasted text here. Masq can't see what was pasted: put a Type on the phone step with the text in place of this." } } });
        this.o.skipped?.("paste");
      } else if (!/^(Control|Meta|Shift|Alt)/.test(k.key)) {
        this.o.skipped?.("keys");
      }
      return;
    }
    if (/^(Shift|Control|Alt|Meta|CapsLock)/.test(k.key)) return; // only changes the next key
    if (k.key === "Enter") {
      if (this.typing) {
        this.typing.enter = true;
        this.updateTyping();
        this.typing = undefined;
      } else this.press1("enter");
      return;
    }
    if (k.key === "Backspace") {
      if (this.typing && this.typing.text.length > 0) {
        this.typing.text = [...this.typing.text].slice(0, -1).join("");
        if (this.typing.text === "") {
          // Everything typed was taken back: a Type step with no text would type nothing, so it goes. A password's
          // variable name is kept for the next text typed into the same field.
          this.o.emit({ op: "remove", id: this.typing.step });
          this.freeSecret = this.typing.secret;
          this.typing = undefined;
        } else this.updateTyping();
      } else {
        this.endTyping();
        this.press1("delete");
      }
      return;
    }
    if (k.key === "Tab") {
      this.endTyping();
      this.focusTap = undefined; // the cursor moves on to another field
      this.press1("tab");
      return;
    }
    if (isText(k.key) && !k.key.startsWith("Arrow")) {
      this.button = undefined;
      if (this.typing) {
        this.typing.text += k.key;
        this.updateTyping();
        return;
      }
      const step: Step = { id: newStepID(), type: "phone_type", p: { text: k.key } };
      const after = this.focusTap;
      this.typing = { step: step.id, text: k.key, enter: false, afterTap: after?.step };
      this.o.emit({ op: "add", step });
      if (after?.password) this.hide(this.typing);
      return;
    }
    // Arrows, Escape, Delete, Home, End, F-keys: the live view sends them, but no phone step does them.
    this.o.skipped?.("keys");
  }

  /** Typing into a password field: the text goes into a secret variable, never into the step. */
  private hide(typing: NonNullable<PhoneRecorder["typing"]>): void {
    let name = this.freeSecret ?? "";
    this.freeSecret = undefined;
    if (name === "") {
      name = "phone_password";
      for (let i = 2; this.taken.has(name); i++) name = `phone_password_${i}`;
      this.taken.add(name);
    }
    typing.secret = name;
    this.updateTyping();
  }

  private updateTyping(): void {
    const ty = this.typing;
    if (!ty) return;
    if (ty.secret) this.o.emit({ op: "var", var: { name: ty.secret, type: "secret", default: ty.text } });
    const p: JSONObject = { text: ty.secret ? `{{ ${ty.secret} }}` : ty.text };
    if (ty.enter) p.enter = true;
    this.o.emit({ op: "update", id: ty.step, p });
  }

  private endTyping(): void {
    this.typing = undefined;
  }
}

/** A wheel scroll as a swipe: the finger moves the other way to the scroll, by about 12% of the screen per turn. */
function swipeOf(dx: number, dy: number): JSONObject {
  const vertical = Math.abs(dy) >= Math.abs(dx);
  const turns = Math.abs(vertical ? dy : dx);
  const dir = vertical ? (dy > 0 ? "up" : "down") : dx > 0 ? "left" : "right";
  return { dir, distance: Math.max(10, Math.min(90, Math.round(turns * 12))) };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** One character as typed (the live view's own test: a single grapheme that isn't a control character). */
function isText(key: string): boolean {
  if (key.length === 1) return !/\p{Cc}/u.test(key);
  if (key.length < 2 || /\p{Cc}/u.test(key) || typeof Intl === "undefined" || !("Segmenter" in Intl)) return false;
  const it = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(key)[Symbol.iterator]();
  it.next();
  return it.next().done === true;
}

/** Recorded steps and their secret variables, made to fit a flow that already has variables named `taken`: a recorded
 *  password whose name the flow has (one from an earlier recording) goes in under a free name, and the steps that
 *  type it follow. Left as recorded, its steps would type the flow's other password. */
export function fitRecording(steps: Step[], vars: FlowVar[], taken: string[]): { steps: Step[]; vars: FlowVar[] } {
  const used = new Set([...taken, ...vars.map((v) => v.name)]);
  const renamed = new Map<string, string>();
  for (const v of vars) {
    if (!taken.includes(v.name)) continue;
    let name = "phone_password_2";
    for (let i = 3; used.has(name); i++) name = `phone_password_${i}`;
    used.add(name);
    renamed.set(`{{ ${v.name} }}`, name);
  }
  if (renamed.size === 0) return { steps, vars };
  return {
    steps: steps.map((s) => {
      const to = typeof s.p.text === "string" ? renamed.get(s.p.text) : undefined;
      return to === undefined ? s : { ...s, p: { ...s.p, text: `{{ ${to} }}` } };
    }),
    vars: vars.map((v) => ({ ...v, name: renamed.get(`{{ ${v.name} }}`) ?? v.name })),
  };
}
