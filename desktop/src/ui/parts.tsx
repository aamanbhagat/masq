// Small pieces the screens share (Parts.swift), and the top bar, back button and mark (MainWindow.swift).
import { useContext, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { chooseFile, chooseFiles, chooseSaveFile, copyText, shortcut } from "../native";
import { Button, ControlSize, Icon, Input, InputBox, PanelRow, Pill, SheetTitleContext, Spacer, Tick, windowDrag } from "./kit";
import "./parts.css";

export { Tick } from "./kit";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/** `Color(hex: "#7c6cf6")`: the colour as CSS, grey when the text isn't a colour. */
export function hexColor(hex: string): string {
  const t = hex.trim().replace(/^#+|#+$/g, "");
  const v = /^[0-9a-fA-F]{1,8}$/.test(t) ? parseInt(t, 16) >>> 0 : 0x888888;
  return `rgb(${(v >> 16) & 0xff}, ${(v >> 8) & 0xff}, ${v & 0xff})`;
}

// MARK: Browser state

/** A browser's state, as the core sends it (BrowserState in kit/models). */
export type BrowserStateName = "starting" | "running" | "stopping" | "stopped" | "error";

/** BrowserState's `label`. */
function stateLabel(s: BrowserStateName): string {
  switch (s) {
    case "starting":
      return "Starting";
    case "running":
      return "Running";
    case "stopping":
      return "Stopping";
    case "stopped":
      return "Not running";
    case "error":
      return "Failed to start";
  }
}

/** BrowserState's `color`. */
export function browserStateColor(s: BrowserStateName): string {
  switch (s) {
    case "running":
      return "var(--good)";
    case "starting":
    case "stopping":
      return "var(--warn)";
    case "error":
      return "var(--bad)";
    case "stopped":
      return "var(--text2)";
  }
}

/** BrowserState's `soft`. */
export function browserStateSoft(s: BrowserStateName): string {
  switch (s) {
    case "running":
      return "var(--good-soft)";
    case "starting":
    case "stopping":
      return "var(--warn-soft)";
    case "error":
      return "var(--bad-soft)";
    case "stopped":
      return "var(--hover)";
  }
}

/** BrowserState's `title`: what the profile list calls it. A closed browser is ready to launch. */
export function browserStateTitle(s: BrowserStateName): string {
  return s === "stopped" ? "Ready" : s === "error" ? "Failed" : stateLabel(s);
}

/** A browser's state as a pill. */
export function StatePill({ state }: { state?: BrowserStateName | null }) {
  const s = state ?? "stopped";
  return <Pill text={browserStateTitle(s)} color={browserStateColor(s)} fill={browserStateSoft(s)} dot={s !== "stopped"} />;
}

// MARK: Tags

export function TagChip({ tag, onRemove }: { tag: { tag: string; color: string }; onRemove?: () => void }) {
  return (
    <span className="m-tagchip">
      <span className="m-tagchip-dot" style={{ background: hexColor(tag.color) }} />
      <span className="m-tagchip-text">{tag.tag}</span>
      {onRemove && (
        <button type="button" className="m-tagchip-remove" onClick={onRemove} aria-label={`Remove tag ${tag.tag}`}>
          <Icon name="xmark" size={8} weight="bold" />
        </button>
      )}
    </span>
  );
}

/** The eight colours a tag or group can have (MasqKit's `tagColors`). */
const tagColors = ["#7c6cf6", "#5fb85f", "#d9a63a", "#d0624f", "#6aaed6", "#9b5de5", "#e08a3c", "#d3649b"];

/** What the tag colours are called, for VoiceOver and the pointer's tip. */
const colorNames: Record<string, string> = {
  "#7c6cf6": "Indigo",
  "#5fb85f": "Green",
  "#d9a63a": "Amber",
  "#d0624f": "Red",
  "#6aaed6": "Blue",
  "#9b5de5": "Purple",
  "#e08a3c": "Orange",
  "#d3649b": "Pink",
};

export function Swatches({ color, onChange, size = 18 }: { color: string; onChange: (color: string) => void; size?: number }) {
  return (
    <div className="m-swatches" role="radiogroup" aria-label="Color">
      {tagColors.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={color === c}
          aria-label={colorNames[c] ?? "Color"}
          title={colorNames[c] ?? "Color"}
          className="m-swatch"
          style={{ width: size, height: size, background: hexColor(c) }}
          onClick={() => onChange(c)}
        >
          {color === c && <Icon name="checkmark" size={size * 0.5} weight="bold" />}
        </button>
      ))}
    </div>
  );
}

// MARK: Notices

export type NoticeTone = "caution" | "error" | "success" | "info";

const toneTint: Record<NoticeTone, string> = { caution: "var(--warn)", error: "var(--bad)", success: "var(--good)", info: "var(--accent-text)" };
const toneFill: Record<NoticeTone, string> = { caution: "var(--warn-soft)", error: "var(--bad-soft)", success: "var(--good-soft)", info: "var(--accent-soft)" };
const toneSymbol: Record<NoticeTone, string> = {
  caution: "exclamationmark.triangle.fill",
  error: "xmark.octagon.fill",
  success: "checkmark.circle.fill",
  info: "info.circle.fill",
};

/** A coloured strip with a message: a caution, a failure, a success. The children are its (small) buttons. */
export function InlineNotice({ tone, text, title, children, className, style }: { tone: NoticeTone; text: string; title?: string; children?: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <div className={cx("m-notice", className)} style={{ background: toneFill[tone], ...style }} role={tone === "error" ? "alert" : "status"}>
      <span className="m-notice-symbol" style={{ color: toneTint[tone] }}>
        <Icon name={toneSymbol[tone]} />
      </span>
      <span className="m-notice-text selectable">
        {title !== undefined && <b>{title} </b>}
        {text}
      </span>
      <Spacer min={8} />
      {children !== undefined && (
        <div className="m-notice-actions">
          <ControlSize small>{children}</ControlSize>
        </div>
      )}
    </div>
  );
}

/** The bar that appears while an editor has unsaved changes. Saving is always the user's choice. */
export function SaveBar({ text, error, saving, canSave = true, onRevert, onSave }: { text: string; error?: string | null; saving: boolean; canSave?: boolean; onRevert: () => void; onSave: () => void }) {
  return (
    <div className="m-savebar">
      {error ? (
        <span className="m-savebar-error selectable">
          <Icon name="exclamationmark.triangle.fill" />
          <span>Couldn't save: {error}</span>
        </span>
      ) : (
        <>
          <span className="m-savebar-dot" style={{ background: canSave ? "var(--accent)" : "var(--text3)" }} />
          <span className="m-savebar-text">{text}</span>
        </>
      )}
      <Spacer />
      <Button onClick={onRevert} disabled={saving || !canSave}>
        Revert
      </Button>
      <Button kind="primary" onClick={onSave} disabled={saving || !canSave} title={`Save (${shortcut("S")})`}>
        {saving ? "Saving…" : "Save Changes"}
      </Button>
    </div>
  );
}

/** A short message that shows for a few seconds at the bottom of the window (AppModel's `Notice`). The window
 *  places it at its bottom centre; it keeps clear of the Save bar itself. */
export function NoticeView({ notice }: { notice: { text: string; isError?: boolean } }) {
  return (
    <div className="m-toast" role="status" aria-live="polite">
      <span style={{ color: notice.isError ? hexColor("#FF8A84") : hexColor("#54D69C") }}>
        <Icon name={notice.isError ? "exclamationmark.triangle.fill" : "checkmark.circle.fill"} />
      </span>
      <span className="m-toast-text selectable">{notice.text}</span>
    </div>
  );
}

// MARK: Lists and fields

/** A list's items with text ids, for rows that have no id of their own. */
export function numbered<T>(items: Iterable<T>): { id: string; index: number; value: T }[] {
  return Array.from(items, (value, index) => ({ id: `row${index}`, index, value }));
}

/** A list of short text values (start pages, launch arguments): edit, remove, add. Each is a row of the panel it
 *  is in. */
export function StringListEditor({ values, onChange, placeholder, addLabel, mono = false }: { values: string[]; onChange: (values: string[]) => void; placeholder: string; addLabel: string; mono?: boolean }) {
  const [adding, setAdding] = useState("");
  const add = () => {
    const v = adding.trim();
    if (v !== "" && !values.includes(v)) onChange([...values, v]);
    setAdding("");
  };
  return (
    <>
      {numbered(values).map(({ id, index: i, value }) => (
        <PanelRow key={id}>
          <div className="m-hstack">
            <Input
              plain
              mono={mono}
              value={value}
              aria-label={`${placeholder} ${i + 1}`}
              prompt={`${placeholder} ${i + 1}`}
              onChange={(v) => onChange(values.map((old, j) => (j === i ? v : old)))}
            />
            <Button kind="icon" icon="minus.circle" aria-label={`Remove ${value}`} title={`Remove ${value}`} onClick={() => onChange(values.filter((_, j) => j !== i))} />
          </div>
        </PanelRow>
      ))}
      <PanelRow>
        <div className="m-hstack">
          <Input plain mono={mono} value={adding} prompt={placeholder} aria-label={placeholder} onChange={setAdding} onCommit={add} />
          <Button small icon="plus" onClick={add} disabled={adding.trim() === ""}>
            {addLabel}
          </Button>
        </div>
      </PanelRow>
    </>
  );
}
StringListEditor.panelRows = true;

/** A sheet's layout: title, what it's about, the content, and the buttons along the bottom. */
export function SheetLayout({ title, message, width = 480, children, actions }: { title: string; message?: ReactNode; width?: number; children?: ReactNode; actions?: ReactNode }) {
  const titleId = useContext(SheetTitleContext);
  return (
    <div className="m-sheetlayout" style={{ width }}>
      <div className="m-sheetlayout-head">
        <h2 className="m-sheetlayout-title" id={titleId}>
          {title}
        </h2>
        {message !== undefined && <div className="m-sheetlayout-message">{message}</div>}
      </div>
      <div className="m-sheetlayout-content">{children}</div>
      <div className="m-sheetlayout-actions">{actions}</div>
    </div>
  );
}

/** A row's label with a line of explanation under it. Inside a Switch, Check or Row label it is two lines. */
export function Explained({ title, hint }: { title: ReactNode; hint?: ReactNode }) {
  return (
    <>
      <span>{title}</span>
      {hint !== undefined && hint !== null && <span>{hint}</span>}
    </>
  );
}
Explained.rowLines = (p: { title: ReactNode; hint?: ReactNode }): ReactNode[] => [p.title, p.hint];

/** A field that needs the row's full width, with its label above it and an explanation under it. */
export function StackedField({ title, hint, error, children }: { title: ReactNode; hint?: ReactNode; error?: string | null; children: ReactNode }) {
  return (
    <div className="m-stacked">
      <div>{title}</div>
      {children}
      {error ? <div className="m-stacked-error">{error}</div> : hint !== undefined && hint !== null && <div className="m-stacked-hint">{hint}</div>}
    </div>
  );
}

/** One of several choices, each on its own line. */
export function RadioRow({ on, title, detail, onClick, disabled }: { on: boolean; title: string; detail?: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" role="radio" aria-checked={on} disabled={disabled} className="m-radiorow" onClick={onClick}>
      <Tick on={on} round />
      <span>{title}</span>
      {detail !== undefined && <span className="m-radiorow-detail">{detail}</span>}
    </button>
  );
}

/** A field to search with. Set `focusNow` to put the cursor here; the field calls `onFocusTaken` to set it back. */
export function SearchField({
  value,
  onChange,
  prompt,
  focusNow,
  onFocusTaken,
  width,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  prompt: string;
  focusNow?: boolean;
  onFocusTaken?: () => void;
  width?: number;
  className?: string;
}) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!focusNow) return;
    // Told only once it has the keyboard: telling first redraws with focusNow off, whose cleanup would cancel this.
    const t = setTimeout(() => {
      field.current?.focus();
      onFocusTaken?.();
    });
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusNow]);
  return (
    <InputBox className={cx("m-search", className)} width={width}>
      <Icon name="magnifyingglass" size={12} weight="medium" className="m-search-glass" />
      <input
        ref={field}
        type="text"
        className="m-field"
        value={value}
        placeholder={prompt}
        aria-label="Search"
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        onChange={(e) => onChange(e.target.value)}
      />
      {value !== "" && (
        <button type="button" className="m-search-clear" aria-label="Clear the search" title="Clear the search" onClick={() => onChange("")}>
          <Icon name="xmark.circle.fill" />
        </button>
      )}
    </InputBox>
  );
}

/** What ProfilePicker needs of a profile (kit's Profile has all of it). */
export interface PickerProfile {
  id: string;
  name: string;
  tags: { tag: string }[];
}

/** A checklist of profiles. `unavailable` says why a profile can't be chosen, when it can't. The right-hand text is
 *  "Open: uses the tab in front" for a running profile (`isRunning`), else `engineShort(profile)`. */
export function ProfilePicker<P extends PickerProfile>({
  profiles,
  chosen,
  onChange,
  single = false,
  unavailable = () => null,
  isRunning = () => false,
  engineShort,
  noun = ["Profile", "Profiles"],
  fit = false,
}: {
  profiles: P[];
  chosen: string[];
  onChange: (chosen: string[]) => void;
  single?: boolean;
  unavailable?: (p: P) => string | null | undefined;
  isRunning?: (id: string) => boolean;
  engineShort: (p: P) => string;
  /** What a row is, one and many: "Profile", "Profiles" unless given. */
  noun?: [string, string];
  /** The list is only as tall as its rows (up to the usual height), for a short list under another. */
  fit?: boolean;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = profiles.filter((p) => q === "" || p.name.toLowerCase().includes(q) || p.tags.some((t) => t.tag.toLowerCase().includes(q)));
  const usable = shown.filter((p) => !unavailable(p));
  const all = usable.length > 0 && usable.every((p) => chosen.includes(p.id));
  const listId = useId();
  const toggle = (id: string) => {
    if (single) onChange([id]);
    else if (chosen.includes(id)) onChange(chosen.filter((c) => c !== id));
    else onChange([...chosen, id]);
  };
  return (
    <div className="m-picker">
      <div className="m-hstack">
        {profiles.length > 6 ? <SearchField value={query} onChange={setQuery} prompt="Name or tag" width={220} /> : <span style={{ color: "var(--text2)" }} id={listId}>{single ? noun[0] : noun[1]}</span>}
        <Spacer />
        {!single && usable.length > 1 && (
          <Button
            kind="textLink"
            onClick={() => {
              // Only the profiles shown (a search may hide some): the ones chosen out of sight stay as they are.
              const ids = usable.map((p) => p.id);
              if (all) onChange(chosen.filter((c) => !ids.includes(c)));
              else onChange([...chosen, ...ids.filter((id) => !chosen.includes(id))]);
            }}
          >
            {all ? "Deselect All" : "Select All"}
          </Button>
        )}
      </div>
      <div className={cx("m-picker-list", fit && "m-picker-list-fit")} role={single ? "radiogroup" : "group"} aria-labelledby={profiles.length > 6 ? undefined : listId} aria-label={profiles.length > 6 ? (single ? noun[0] : noun[1]) : undefined}>
        {shown.map((p) => {
          const why = unavailable(p);
          const on = chosen.includes(p.id);
          return (
            <button
              key={p.id}
              type="button"
              role={single ? "radio" : "checkbox"}
              aria-checked={on}
              aria-disabled={why ? true : undefined}
              className={cx("m-picker-row", on && "m-picker-row-on", why && "m-picker-row-off")}
              onClick={() => {
                if (!why) toggle(p.id);
              }}
            >
              <Tick on={on} round={single} />
              <span className="m-picker-name">{p.name}</span>
              <Spacer />
              <span className="m-picker-detail">{why || (isRunning(p.id) ? "Open: uses the tab in front" : engineShort(p))}</span>
            </button>
          );
        })}
        {shown.length === 0 && <div className="m-picker-none">{profiles.length === 0 ? `No ${noun[1].toLowerCase()} yet.` : `No ${noun[1].toLowerCase()} match.`}</div>}
      </div>
    </div>
  );
}

// MARK: Files, clipboard

/** Asks where to save a file. Null when the user cancels. */
export async function askSavePath(name: string, types: string[] = []): Promise<string | null> {
  return chooseSaveFile({ defaultPath: name, filters: types.length ? [{ name: types.join(", ").toUpperCase(), extensions: types }] : undefined });
}

/** Asks for files or a folder. Empty when the user cancels. */
export async function askOpenPaths({ folders = false, many = false, types = [] }: { folders?: boolean; many?: boolean; types?: string[] } = {}): Promise<string[]> {
  const filters = types.length ? [{ name: types.join(", ").toUpperCase(), extensions: types }] : undefined;
  if (many && !folders) return chooseFiles({ filters });
  const one = await chooseFile({ directory: folders, filters: folders ? undefined : filters });
  return one ? [one] : [];
}

export function copyToClipboard(text: string): Promise<boolean> {
  return copyText(text).then(() => true, () => false);
}

/** A text field is being typed in, so Copy, Paste, Undo and Delete belong to it. */
export function textIsFocused(): boolean {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) return !["checkbox", "radio", "button", "submit", "range", "color", "file"].includes(el.type);
  return el.isContentEditable;
}

/** A button that copies some text and shows for a moment that it did. */
export function CopyButton({ text, what }: { text: string; what: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <Button
      kind="icon"
      icon={copied === true ? "checkmark" : copied === false ? "xmark" : "doc.on.doc"}
      title={copied === true ? "Copied" : copied === false ? "Couldn't copy" : `Copy ${what}`}
      aria-label={`Copy ${what}`}
      onClick={() => {
        void copyToClipboard(text).then((done) => {
          setCopied(done);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(null), 1500);
        });
      }}
    />
  );
}

// MARK: Top bar, back button, mark (MainWindow.swift)

/** The bar along the top of a page: where you are on the left, what you can do on the right. It stands in for the
 *  window's title bar, so the window can be dragged by it. */
export function TopBar({ leading, trailing, className }: { leading?: ReactNode; trailing?: ReactNode; className?: string }) {
  return (
    <div className={cx("m-topbar", className)} {...windowDrag}>
      {leading}
      <div className="m-topbar-gap" {...windowDrag} />
      {trailing}
    </div>
  );
}

/** The way back from a page to the list it came from. */
export function BackButton({ title, onClick }: { title: string; onClick: () => void }) {
  return (
    <Button kind="ghost" icon="chevron.left" className="m-back" title={`Back to ${title}`} onClick={onClick}>
      {title}
    </Button>
  );
}

/** Masq's mark, the mask on the app's icon, as an SVG path on the icon's grid: 660 across, centred on 0, y down
 *  (MaskShape's curves with y turned over). Fill it with `fill-rule="evenodd"` so the eyes are holes. */
export const maskPath: string = (() => {
  const parts: string[] = [];
  const f = (n: number) => String(Math.round(n * 100) / 100);
  for (const side of [1, -1]) {
    const p = (x: number, y: number) => `${f(side * x)} ${f(-y)}`;
    parts.push(
      `M${p(0, 58)}`,
      `C${p(50, 60)} ${p(104, 128)} ${p(176, 128)}`,
      `C${p(236, 128)} ${p(288, 124)} ${p(312, 92)}`,
      `C${p(330, 40)} ${p(300, -42)} ${p(236, -84)}`,
      `C${p(196, -110)} ${p(136, -132)} ${p(92, -128)}`,
      `C${p(50, -124)} ${p(30, -62)} ${p(0, -34)}`,
      "Z",
      `M${p(58, -4)}`,
      `C${p(104, 62)} ${p(186, 74)} ${p(228, 34)}`,
      `C${p(196, -44)} ${p(104, -58)} ${p(58, -4)}`,
      "Z",
    );
  }
  return parts.join(" ");
})();

/** The mask alone, `width` across (its height is half that), in `fill` (white by default). */
export function MaskShape({ width, fill = "#fff", className }: { width: number; fill?: string; className?: string }) {
  return (
    <svg className={className} width={width} height={width / 2} viewBox="-330 -165 660 330" aria-hidden focusable="false">
      <path d={maskPath} fill={fill} fillRule="evenodd" />
    </svg>
  );
}

/** Masq's mark: the mask on the accent colour. */
export function BrandMark({ size = 26 }: { size?: number }) {
  return (
    <span className="m-brandmark" aria-hidden style={{ width: size, height: size, borderRadius: size * 0.28 }}>
      <MaskShape width={size * 0.72} />
    </span>
  );
}
