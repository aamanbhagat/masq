// A phone's live screen (Mobilerun's DeviceStream: video, touch and keys over WebRTC), and recording on it.
//
// While a recording is on, the box around the live view listens to the mouse, touch, wheel and keyboard events the
// live view itself acts on, in the capture phase, and passes them to the recorder (kit/phoneRecord.ts). It never
// stops or changes them, so the phone gets exactly what it would get without the recording. It also reads the
// phone's screen (its accessibility tree) a moment after each input, for the recorder to name what a tap hit.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { DeviceStream, type StreamError } from "@mobilerun/react";
import "@mobilerun/react/styles.css";
import { useStore } from "../store";
import { useApp } from "./context";
import { errorText } from "../kit/format";
import { shortcut } from "../native";
import { phoneCanStop, phoneStateLabel, type Phone } from "../kit/models";
import { PhoneRecorder, SETTLE_MS, type Point, type Skipped } from "../kit/phoneRecord";
import { Button, Icon, InlineNotice, Paint, ProgressView, useAppearance } from "../ui";
import "./Phones.css";

/** Where the live view connects when Mobilerun's answer didn't say. */
const streamUrlOf = (p: Phone) => p.stream_url || `wss://api.mobilerun.ai/v1/devices/${encodeURIComponent(p.id)}/stream`;

const STREAM_TROUBLE: Record<string, string> = {
  credentials_unavailable: "Masq couldn't get a pass from Mobilerun to show this phone.",
  connection_refused: "Mobilerun refused the connection to this phone's screen.",
  disconnected: "The connection to this phone's screen dropped.",
  device_unavailable: "The phone isn't available right now.",
  unknown: "The phone's screen couldn't be shown.",
};

/** The live view's own names for its buttons under the screen, given so the recorder can tell them apart. */
const NAV_LABELS = { back: "Back", home: "Home", recentApps: "Recent apps" } as const;
const NAV_OF: Record<string, "back" | "home" | "recents"> = { [NAV_LABELS.back]: "back", [NAV_LABELS.home]: "home", [NAV_LABELS.recentApps]: "recents" };

/** After an input, the screen is read again once it has settled, and once more later for screens that load slowly. */
const READ_AFTER = [SETTLE_MS + 80, 2600];
/** While nothing happens, the screen is read this often, so the next tap has a fresh read to be named from. */
const READ_IDLE_MS = 5000;

/** The app's dark or light look as it is now (the switch, or the system's when it follows it). */
export function useDark(): boolean {
  const [appearance] = useAppearance();
  const systemDark = useSyncExternalStore(
    (l) => {
      const m = window.matchMedia("(prefers-color-scheme: dark)");
      m.addEventListener("change", l);
      return () => m.removeEventListener("change", l);
    },
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  return appearance === "dark" || (appearance === "system" && systemDark);
}

/** Where a point of the window falls in the live picture, in its pixels, as the live view works it out (the
 *  picture is letterboxed in its element). Null outside the picture. */
function pictureAt(video: HTMLVideoElement, clientX: number, clientY: number): { pt: Point; size: { w: number; h: number } } | null {
  const vw = video.videoWidth, vh = video.videoHeight;
  const r = video.getBoundingClientRect();
  if (!vw || !vh || r.width <= 0 || r.height <= 0) return null;
  const ratio = vw / vh;
  let w = r.width, h = r.height;
  if (ratio > r.width / r.height) h = r.width / ratio;
  else w = r.height * ratio;
  const x = clientX - r.left - (r.width - w) / 2, y = clientY - r.top - (r.height - h) / 2;
  if (x < 0 || x > w || y < 0 || y > h) return null;
  return { pt: { x: Math.min(vw, Math.max(0, (x / w) * vw)), y: Math.min(vh, Math.max(0, (y / h) * vh)) }, size: { w: vw, h: vh } };
}

/** A phone's live screen in a box with a phone's shape. With `recorder` (and not `paused`), what is done on it is
 *  recorded. */
export function LivePhone({ phone, recorder, paused = false, onReadTrouble }: { phone: Phone; recorder?: PhoneRecorder; paused?: boolean; onReadTrouble?: (why: string | undefined) => void }) {
  useStore();
  const app = useApp();
  const phones = app.phones;
  const dark = useDark();
  const ready = phone.state === "ready";
  const box = useRef<HTMLDivElement>(null);
  const connected = useRef(false);
  // Why the last stream pass couldn't be had: Mobilerun's own reason beats the viewer's short code.
  const passError = useRef<string | undefined>(undefined);
  const recording = recorder !== undefined && !paused && ready;
  const read = useScreenReads(phone.id, recording ? recorder : undefined, onReadTrouble);

  useEffect(() => {
    const el = box.current;
    if (!el || !recorder || !recording) return;
    const video = () => el.querySelector<HTMLVideoElement>("video.rc-video");
    const picture = () => el.querySelector<HTMLElement>(".rc-container");
    const inPicture = (t: EventTarget | null) => t instanceof Node && picture()?.contains(t) === true;
    const now = () => performance.now();
    let lastSize = { w: 1, h: 1 };
    const map = (x: number, y: number) => {
      const v = video();
      const got = v ? pictureAt(v, x, y) : null;
      if (got) lastSize = got.size;
      return got;
    };
    // Only what the live view sends counts: its data channel is open only while it shows the phone.
    let pressed: "mouse" | number | undefined = undefined;
    const down = (x: number, y: number, who: "mouse" | number) => {
      const m = map(x, y);
      if (!m || !connected.current) return;
      pressed = who;
      recorder.down(m.pt, m.size, now());
    };
    const move = (x: number, y: number) => {
      const m = map(x, y);
      if (m) recorder.move(m.pt, m.size);
    };
    const up = (x: number | null, y: number | null) => {
      pressed = undefined;
      const m = x !== null && y !== null ? map(x, y) : null;
      recorder.up(m?.pt ?? null, m?.size ?? lastSize, now());
      read.soon();
    };
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 0 && pressed === undefined && inPicture(e.target)) down(e.clientX, e.clientY, "mouse");
    };
    const onMouseMove = (e: MouseEvent) => {
      if (pressed === "mouse") move(e.clientX, e.clientY);
    };
    const onMouseUp = (e: MouseEvent) => {
      if (pressed === "mouse" && e.button === 0) up(e.clientX, e.clientY);
    };
    // The live view lifts the finger when the mouse leaves its picture with the button down.
    const onMouseLeave = (e: MouseEvent) => {
      if (pressed === "mouse" && e.target === picture()) up(null, null);
    };
    const onTouchStart = (e: TouchEvent) => {
      if (!inPicture(e.target)) return;
      for (const t of Array.from(e.changedTouches)) {
        if (pressed === undefined) down(t.clientX, t.clientY, t.identifier);
        else recorder.down({ x: 0, y: 0 }, lastSize, now()); // a second finger: said, not recorded
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      for (const t of Array.from(e.changedTouches)) if (t.identifier === pressed) move(t.clientX, t.clientY);
    };
    const onTouchEnd = (e: TouchEvent) => {
      for (const t of Array.from(e.changedTouches)) if (t.identifier === pressed) up(e.type === "touchcancel" ? null : t.clientX, e.type === "touchcancel" ? null : t.clientY);
    };
    const onWheel = (e: WheelEvent) => {
      if (!inPicture(e.target) || !connected.current || !map(e.clientX, e.clientY)) return;
      recorder.scroll(e.deltaX, e.deltaY, e.deltaMode, now());
      read.soon();
    };
    // The live view takes keys only while its picture has the focus (a click on it gives it the focus).
    const onKeyDown = (e: KeyboardEvent) => {
      const v = video();
      if (!v || e.target !== v || document.activeElement !== v || !connected.current || e.isComposing) return;
      recorder.key({ key: e.key, code: e.code, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey }, now());
      read.soon();
    };
    const onClick = (e: MouseEvent) => {
      const b = e.target instanceof Element ? e.target.closest<HTMLButtonElement>(".mobilerun-navigation-bar button") : null;
      const which = b && !b.disabled ? NAV_OF[b.getAttribute("aria-label") ?? ""] : undefined;
      if (which && connected.current) {
        recorder.nav(which, now());
        read.soon();
      }
    };
    const on: [string, EventListener][] = [
      ["mousedown", onMouseDown as EventListener], ["mousemove", onMouseMove as EventListener], ["mouseup", onMouseUp as EventListener],
      ["mouseleave", onMouseLeave as EventListener], ["touchstart", onTouchStart as EventListener], ["touchmove", onTouchMove as EventListener],
      ["touchend", onTouchEnd as EventListener], ["touchcancel", onTouchEnd as EventListener], ["wheel", onWheel as EventListener],
      ["keydown", onKeyDown as EventListener], ["click", onClick as EventListener],
    ];
    // Passive and in the capture phase: seen before the live view acts on them, never held up or stopped.
    for (const [name, fn] of on) el.addEventListener(name, fn, { capture: true, passive: true });
    return () => {
      for (const [name, fn] of on) el.removeEventListener(name, fn, { capture: true });
    };
  }, [recorder, recording, read]);

  const tokenProvider = async () => {
    try {
      const token = await phones.streamToken(phone.id);
      passError.current = undefined;
      return token;
    } catch (e) {
      passError.current = errorText(e);
      throw e;
    }
  };
  const onError = (e: StreamError) => {
    if (e.final) app.notify(passError.current ?? STREAM_TROUBLE[e.reason] ?? STREAM_TROUBLE.unknown, true);
  };

  return (
    <div className={`ph-screen${dark ? " dark" : ""}`}>
      {phone.state === "stopped" || ready ? (
        <div ref={box} className={`ph-device${recording ? " ph-device-recording" : ""}`}>
          <DeviceStream
            key={phone.state}
            streamUrl={ready ? streamUrlOf(phone) : undefined}
            deviceState={phone.state}
            onResume={async () => phones.start([phone.id])}
            tokenProvider={tokenProvider}
            onError={onError}
            onConnectionStateChange={(on) => (connected.current = on)}
            labels={NAV_LABELS}
            hasControl
            muted
            hidePublishControls
            placeholderLabel="Connecting"
          />
        </div>
      ) : (
        <div className="ph-waiting">
          <ProgressView size={18} label={phoneStateLabel(phone.state)} />
          <span>{phoneStateLabel(phone.state)}…</span>
        </div>
      )}
    </div>
  );
}

/** Reads the phone's screen for the recorder: now, a moment after each input (`soon`), and now and then while
 *  nothing happens. One read at a time; one asked while another is out follows it. */
function useScreenReads(id: string, recorder: PhoneRecorder | undefined, onTrouble?: (why: string | undefined) => void) {
  const app = useApp();
  const timers = useRef<number[]>([]);
  const trouble = useRef(onTrouble);
  trouble.current = onTrouble;
  const reader = useMemo(() => {
    let busy = false, again = false, alive = true, last = 0;
    const once = async () => {
      if (!recorder || !alive) return;
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        do {
          again = false;
          const askedAt = performance.now();
          last = askedAt;
          try {
            const screen = await app.api.phoneScreen(id);
            if (alive) recorder.read(screen, askedAt);
            trouble.current?.(undefined);
          } catch (e) {
            trouble.current?.(errorText(e));
          }
        } while (again && alive);
      } finally {
        busy = false;
      }
    };
    return {
      once,
      soon: () => {
        for (const t of timers.current) clearTimeout(t);
        timers.current = READ_AFTER.map((ms) => window.setTimeout(() => void once(), ms));
      },
      idle: () => performance.now() - last > READ_IDLE_MS - 500 && void once(),
      end: () => {
        alive = false;
        for (const t of timers.current) clearTimeout(t);
      },
    };
  }, [app, id, recorder]);
  useEffect(() => {
    if (!recorder) return;
    void reader.once();
    const t = setInterval(() => reader.idle(), READ_IDLE_MS);
    return () => {
      clearInterval(t);
      reader.end();
    };
  }, [reader, recorder]);
  return reader;
}

/** What recording on a phone can and can't see, said plainly. */
export const PHONE_RECORD_ABOUT =
  "Taps, long presses, drags, scrolling with the mouse wheel or trackpad, typing with this computer's keyboard, and the Back, Home and Recent apps buttons under the screen become steps. A tap is found again by its text where the screen gives one, else by its place. Taps on the phone's own on-screen keyboard stay taps on places: type with this computer's keyboard instead.";

const SKIPPED_TEXT: Record<Skipped, string> = {
  keys: "Some keys you pressed (arrows, Esc, shortcuts) went to the phone but aren't steps: no phone step presses them.",
  paste: `Text pasted with ${shortcut("V")} isn't seen: a note step marks the place, for a Type on the phone step.`,
  multitouch: "Only one finger is recorded: pinches and other two-finger moves aren't steps.",
};

/** The notes under a phone recording: what it can't see, and anything it missed so far. */
export function PhoneRecordNotes({ skipped, readTrouble }: { skipped: Skipped[]; readTrouble?: string }) {
  return (
    <>
      <div className="ph-cost">{PHONE_RECORD_ABOUT}</div>
      {readTrouble !== undefined && <InlineNotice tone="caution" text={`Masq can't read the phone's screen now, so taps are kept as places: ${readTrouble}`} />}
      {skipped.map((w) => (
        <InlineNotice key={w} tone="caution" text={SKIPPED_TEXT[w]} />
      ))}
    </>
  );
}

/** The builder's side panel while it records on a phone: the phone's live screen, and what recording on it can't
 *  see. Steps go into the flow as they are recorded, like the browser recorder's. */
export function PhoneRecordPanel() {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const phones = app.phones;
  const id = flows.recordingPhone;
  const phone = phones.phones.find((p) => p.id === id);
  const [skipped, setSkipped] = useState<Skipped[]>([]);
  const [readTrouble, setReadTrouble] = useState<string | undefined>(undefined);
  const recorder = useMemo(
    () =>
      id === undefined
        ? undefined
        : new PhoneRecorder({
            emit: (e) => flows.phoneRecorded(id, e),
            // Asked when a tap is named, so a phone list read after recording started still counts.
            ios: () => {
              const now = phones.phones.find((p) => p.id === id);
              return now !== undefined && !phoneCanStop(now);
            },
            taken: flows.varNames,
            skipped: (w) => setSkipped((all) => (all.includes(w) ? all : [...all, w])),
          }),
    // A new recorder for each recording on a phone; the flow's names are read once, when it starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id],
  );
  // The phone's state (it may stop, or be stopped by Mobilerun) is read now and then, as the Phones page does.
  useEffect(() => {
    void phones.load();
    const t = setInterval(() => void phones.load(), 15000);
    return () => clearInterval(t);
  }, [phones]);
  if (id === undefined) return null;
  return (
    <div className="ph-recpanel">
      <div className="ph-recpanel-head">
        <Icon name={flows.recording?.paused ? "pause.circle.fill" : "record.circle.fill"} />
        <span className="ph-recpanel-title">{phone?.name || "Phone"}</span>
        {phone && phone.state !== "ready" && <span style={{ color: Paint.text2 }}>{phoneStateLabel(phone.state)}</span>}
      </div>
      <div className="ph-recpanel-screen">
        {phone ? (
          <LivePhone phone={phone} recorder={recorder} paused={flows.recording?.paused === true} onReadTrouble={setReadTrouble} />
        ) : (
          <div className="ph-waiting">
            <span>Reading the phone…</span>
          </div>
        )}
      </div>
      <div className="ph-recpanel-notes">
        {phone && phone.state === "stopped" && (
          <InlineNotice tone="caution" text="The phone has stopped, so nothing more can be recorded on it.">
            <Button small onClick={() => flows.stopRecording()}>
              Stop Recording
            </Button>
          </InlineNotice>
        )}
        <PhoneRecordNotes skipped={skipped} readTrouble={readTrouble} />
      </div>
    </div>
  );
}
