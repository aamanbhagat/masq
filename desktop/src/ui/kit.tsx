// Masq's own controls (Theme.swift) and the blocks screens are made of (Kit.swift).
import {
  Children,
  Fragment,
  createContext,
  forwardRef,
  isValidElement,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
  type TextareaHTMLAttributes,
} from "react";
import { Icon } from "./icon";
import { MenuPopup, type MenuEntry } from "./menu";
import { badges } from "./theme";
import "./kit.css";

export { Icon } from "./icon";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

function setRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === "function") ref(value);
  else if (ref) (ref as { current: T | null }).current = value;
}

// MARK: Control size, shortcuts

const SmallContext = createContext(false);

/** SwiftUI's `.controlSize(.small)` for everything inside: buttons, dropdowns, chips. */
export function ControlSize({ small, children }: { small: boolean; children: ReactNode }) {
  return <SmallContext.Provider value={small}>{children}</SmallContext.Provider>;
}

export function useSmall(small?: boolean): boolean {
  const inherited = useContext(SmallContext);
  return small ?? inherited;
}

export type KeyboardShortcut = "defaultAction" | "cancelAction";

/** Where buttons with `keyboardShortcut` sign up, so Return and Escape can press them. A Sheet and an Alert each
 *  give one to what is inside them. */
export interface ShortcutScope {
  add(kind: KeyboardShortcut, button: () => HTMLButtonElement | null): () => void;
  /** The button for Return or Escape, the one added last. */
  get(kind: KeyboardShortcut): HTMLButtonElement | null;
}

export function makeShortcutScope(): ShortcutScope {
  const entries: { kind: KeyboardShortcut; button: () => HTMLButtonElement | null }[] = [];
  return {
    add(kind, button) {
      const entry = { kind, button };
      entries.push(entry);
      return () => {
        const i = entries.indexOf(entry);
        if (i >= 0) entries.splice(i, 1);
      };
    },
    get(kind) {
      for (let i = entries.length - 1; i >= 0; i--) {
        if (entries[i].kind === kind) {
          const b = entries[i].button();
          if (b) return b;
        }
      }
      return null;
    },
  };
}

export const ShortcutContext = createContext<ShortcutScope | null>(null);

/** The id a Sheet gives its title, so the sheet is announced by it (SheetLayout's title takes it). */
export const SheetTitleContext = createContext<string | undefined>(undefined);

/** Presses the scope's button for a Return or Escape press, when it should. Returns whether it did. */
export function pressShortcut(scope: ShortcutScope, e: ReactKeyboardEvent): boolean {
  if (e.defaultPrevented || e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey) return false;
  const kind: KeyboardShortcut | null = e.key === "Enter" ? "defaultAction" : e.key === "Escape" ? "cancelAction" : null;
  if (!kind) return false;
  if (kind === "defaultAction") {
    // A focused button or link takes Return itself; a text editor uses it for a new line.
    const t = e.target as HTMLElement;
    if (t.closest("button, a, textarea, [contenteditable='true'], [role='menu'], [role='listbox']")) return false;
  }
  const b = scope.get(kind);
  if (!b) return false;
  e.preventDefault();
  e.stopPropagation();
  if (!b.disabled) b.click();
  return true;
}

// MARK: Buttons

export type ButtonKind = "primary" | "secondary" | "tinted" | "ghost" | "icon" | "textLink" | "plain";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** `primary` is the one thing to do next; `secondary` (the default) is everything else. `icon` is a small quiet
   *  button; `textLink` is words that act like a link; `plain` draws nothing of its own (SwiftUI's `.plain`). */
  kind?: ButtonKind;
  /** `role: .destructive`. */
  destructive?: boolean;
  /** `.controlSize(.small)`; left out, it follows the nearest `<ControlSize>`. */
  small?: boolean;
  /** An SF Symbol drawn before the words (`Button("Run", systemImage: "play.fill")`). */
  icon?: string;
  /** `.keyboardShortcut(.defaultAction)` (Return) or `.cancelAction` (Escape), inside a Sheet or Alert. */
  keyboardShortcut?: KeyboardShortcut;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { kind = "secondary", destructive, small, icon, keyboardShortcut, className, children, type = "button", ...rest },
  ref,
) {
  const isSmall = useSmall(small);
  const scope = useContext(ShortcutContext);
  const own = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!keyboardShortcut || !scope) return;
    return scope.add(keyboardShortcut, () => own.current);
  }, [keyboardShortcut, scope]);
  const boxed = kind === "primary" || kind === "secondary" || kind === "tinted" || kind === "ghost";
  return (
    <button
      ref={(el) => {
        own.current = el;
        setRef(ref, el);
      }}
      type={type}
      className={cx("m-btn", `m-btn-${kind}`, boxed && isSmall && "m-btn-small", destructive && "m-btn-destructive", className)}
      {...rest}
    >
      {icon && <Icon name={icon} />}
      {children !== undefined && children !== null && children !== false && (kind === "plain" ? children : <span className="m-btn-label">{children}</span>)}
    </button>
  );
});

/** SwiftUI's `Spacer()`: takes the room left in a row. */
export function Spacer({ min = 0 }: { min?: number }) {
  return <div className="m-spacer" style={{ minWidth: min, minHeight: min }} aria-hidden />;
}

/** Whether a `Disabled` group around here is off. For the controls that aren't form controls (a tick box), which a
 *  disabled <fieldset> doesn't turn off by itself. */
const DisabledContext = createContext(false);

/** SwiftUI's `.disabled(…)` on a group: turns off every control inside. */
export function Disabled({ when, children, className, style }: { when: boolean; children: ReactNode; className?: string; style?: CSSProperties }) {
  const off = useContext(DisabledContext) || when;
  return (
    <fieldset disabled={when} className={cx("m-disabled-group", className)} style={style}>
      <DisabledContext.Provider value={off}>{children}</DisabledContext.Provider>
    </fieldset>
  );
}

// MARK: Row labels

/** A component whose one element stands for several lines of a row's label (Explained: title, then hint). */
interface RowLinesType {
  rowLines?: (props: never) => ReactNode[];
}
/** A component whose one element stands for several rows of a Panel (StringListEditor). */
interface PanelRowsType {
  panelRows?: boolean;
}

/** The lines a row's label is made of: each child, with fragments, arrays and Explained opened up. */
export function labelLines(children: ReactNode): ReactNode[] {
  const out: ReactNode[] = [];
  const walk = (node: ReactNode) => {
    Children.forEach(node, (c) => {
      if (c === null || c === undefined || c === false || c === true || c === "") return;
      if (isValidElement(c)) {
        const el = c as ReactElement<{ children?: ReactNode }>;
        if (el.type === Fragment) return walk(el.props.children);
        const t = el.type as RowLinesType;
        if (typeof el.type === "function" && t.rowLines) {
          for (const l of t.rowLines(el.props as never)) if (l !== null && l !== undefined && l !== false && l !== "") out.push(l);
          return;
        }
      }
      out.push(c);
    });
  };
  walk(children);
  return out;
}

/** A row's label: its first line is the title, the lines after it explain it. */
export function RowLabel({ children, id, nowrap, className }: { children: ReactNode; id?: string; nowrap?: boolean; className?: string }) {
  const lines = labelLines(children);
  return (
    <div className={cx("m-rowlabel", nowrap && "m-rowlabel-nowrap", className)} id={id}>
      {lines.map((l, i) => (
        <div key={i} className={i === 0 ? "m-rowlabel-title" : "m-rowlabel-hint"}>
          {l}
        </div>
      ))}
    </div>
  );
}

/** A label on the left, what it's about at the right edge (LabeledContent with `.row`). */
export function Row({ label, children, className, style }: { label: ReactNode; children?: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <div className={cx("m-row", className)} style={style}>
      <RowLabel>{label}</RowLabel>
      <div className="m-row-content">{children}</div>
    </div>
  );
}

// MARK: Switches, checkboxes, chips

interface ToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}

/** The on/off knob alone (`.toggleStyle(.knob)`). */
export function Knob({ checked, onChange, disabled, ...aria }: ToggleProps & { "aria-label"?: string; "aria-labelledby"?: string; title?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      className={cx("m-knob", checked && "m-knob-on")}
      onClick={() => onChange(!checked)}
      {...aria}
    >
      <span className="m-knob-dot" />
    </button>
  );
}

/** A switch as a row: its label on the left (first line the title, more lines explain it), the knob at the right
 *  edge (`.toggleStyle(.switchRow)`, the app's default toggle). */
export function Switch({ checked, onChange, disabled, children, title, className }: ToggleProps & { children: ReactNode; title?: string; className?: string }) {
  const id = useId();
  return (
    <div className={cx("m-switch", className)} title={title}>
      <RowLabel id={id}>{children}</RowLabel>
      <Knob checked={checked} onChange={onChange} disabled={disabled} aria-labelledby={id} />
    </div>
  );
}

/** The box of a tick box, or the dot of a one-of-several choice. */
export function Tick({ on, mixed = false, round = false }: { on: boolean; mixed?: boolean; round?: boolean }) {
  return (
    <span className={cx("m-tick", round && "m-tick-round", (on || mixed) && "m-tick-on")} aria-hidden>
      {round ? on && <span className="m-tick-dot" /> : mixed ? <span className="m-tick-mixed" /> : on && <Icon name="checkmark" size={9.5} weight="bold" />}
    </span>
  );
}

/** A tick box with its label beside it (`.toggleStyle(.check)`). */
export function Check({ checked, onChange, disabled: ownDisabled, children, mixed, title, className, wrap }: ToggleProps & { children?: ReactNode; mixed?: boolean; title?: string; className?: string; /** The label may take several lines (an Explained with a long hint). */ wrap?: boolean }) {
  const id = useId();
  const disabled = useContext(DisabledContext) || ownDisabled;
  const toggle = () => !disabled && onChange(!checked);
  return (
    <div
      role="checkbox"
      aria-checked={mixed ? "mixed" : checked}
      aria-disabled={disabled || undefined}
      aria-labelledby={children ? id : undefined}
      tabIndex={disabled ? -1 : 0}
      title={title}
      className={cx("m-check", wrap && "m-check-wrap", disabled && "m-disabled", className)}
      onClick={toggle}
      onKeyDown={(e) => {
        if (e.key === " ") {
          e.preventDefault();
          toggle();
        }
      }}
    >
      <Tick on={checked} mixed={mixed} />
      {children !== undefined && (
        <RowLabel id={id} nowrap={!wrap}>
          {children}
        </RowLabel>
      )}
    </div>
  );
}

/** A pill that is either chosen or not: a profile in a run, a day of the week (`.toggleStyle(.chip)`). */
export function Chip({ checked, onChange, disabled, children, title, className }: ToggleProps & { children: ReactNode; title?: string; className?: string }) {
  return (
    <button type="button" aria-pressed={checked} disabled={disabled} title={title} className={cx("m-chip", checked && "m-chip-on", className)} onClick={() => onChange(!checked)}>
      {children}
    </button>
  );
}

// MARK: Fields

/** The box a field's text sits in. The border turns to the accent colour while it is being typed in. */
export function InputBox({ children, className, style, width }: { children: ReactNode; className?: string; style?: CSSProperties; width?: number }) {
  return (
    <div className={cx("m-input", className)} style={width !== undefined ? { width, ...style } : style}>
      {children}
    </div>
  );
}

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "size" | "width"> {
  value: string | number;
  onChange?: (value: string) => void;
  /** Return pressed (`.onSubmit`). */
  onCommit?: () => void;
  /** Monospaced text (`.font(.body.monospaced())`). */
  mono?: boolean;
  /** No box (`.textFieldStyle(.plain)`), for a field that is a row of a panel. */
  plain?: boolean;
  /** `.frame(width:)`. */
  width?: number;
  /** The words shown while it is empty (`prompt:`). Same as `placeholder`. */
  prompt?: string;
  /** The style of the box (the input itself takes `style`). */
  boxStyle?: CSSProperties;
}

/** A text field (`.textFieldStyle(.input)`, the app's default). */
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { value, onChange, onCommit, mono, plain, width, prompt, placeholder, className, boxStyle, onKeyDown, disabled, type = "text", ...rest },
  ref,
) {
  const field = (
    <input
      ref={ref}
      type={type}
      value={value}
      disabled={disabled}
      placeholder={prompt ?? placeholder}
      spellCheck={false}
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="off"
      className={cx("m-field", mono && "mono", plain && "m-field-plain", plain && className)}
      style={plain && width !== undefined ? { width } : undefined}
      onChange={(e) => onChange?.(e.target.value)}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (onCommit && e.key === "Enter" && !e.nativeEvent.isComposing && !e.defaultPrevented) {
          e.preventDefault();
          onCommit();
        }
      }}
      {...rest}
    />
  );
  if (plain) return field;
  return (
    <InputBox className={cx(disabled && "m-input-disabled", className)} width={width} style={boxStyle}>
      {field}
    </InputBox>
  );
});

export interface TextAreaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange"> {
  value: string;
  onChange?: (value: string) => void;
  mono?: boolean;
  /** The box's height (`.frame(height:)`); `minHeight` for `.frame(minHeight:)`. */
  height?: number;
  minHeight?: number;
  boxStyle?: CSSProperties;
}

/** A multi-line text editor in its box (`TextEditor` + `.editorBox()`). */
export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  { value, onChange, mono, height, minHeight, boxStyle, className, disabled, ...rest },
  ref,
) {
  return (
    <div className={cx("m-editor", disabled && "m-input-disabled", className)} style={{ height, minHeight, ...boxStyle }}>
      <textarea
        ref={ref}
        value={value}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        className={cx("m-editor-text", mono && "mono")}
        onChange={(e) => onChange?.(e.target.value)}
        {...rest}
      />
    </div>
  );
});

// MARK: Panels

/** One row of a Panel. Panel wraps each of its children in one; a component that makes several rows of its own
 *  (StringListEditor) returns PanelRows and sets `panelRows = true` on itself. */
export function PanelRow({ children, className, style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <div className={cx("m-panel-row", className)} style={style}>
      {children}
    </div>
  );
}

function panelRows(children: ReactNode): ReactNode[] {
  const out: ReactNode[] = [];
  const walk = (node: ReactNode) => {
    Children.forEach(node, (c) => {
      if (c === null || c === undefined || c === false || c === true || c === "") return;
      if (isValidElement(c)) {
        const el = c as ReactElement<{ children?: ReactNode }>;
        if (el.type === Fragment) return walk(el.props.children);
        if (el.type === PanelRow || (typeof el.type === "function" && (el.type as PanelRowsType).panelRows)) {
          out.push(el);
          return;
        }
      }
      out.push(<PanelRow key={isValidElement(c) && c.key !== null ? c.key : `r${out.length}`}>{c}</PanelRow>);
    });
  };
  walk(children);
  return out;
}

/** A titled card of rows, with hairlines between them. */
export function Panel({ title, note, footer, children, className, style }: { title?: string; note?: ReactNode; footer?: string; children?: ReactNode; className?: string; style?: CSSProperties }) {
  const rows = panelRows(children);
  return (
    <section className={cx("m-panel", className)} style={style}>
      {(title !== undefined || note !== undefined) && (
        <div className="m-panel-head">
          {title !== undefined && <h3 className="m-panel-title">{title}</h3>}
          {note !== undefined && <div className="m-panel-note">{note}</div>}
        </div>
      )}
      {rows.length > 0 && <div className="m-panel-rows">{rows}</div>}
      {footer && <div className="m-panel-footer">{footer}</div>}
    </section>
  );
}

/** A scrolling column of panels. */
export function FormPage({ width = 760, children, className }: { width?: number; children: ReactNode; className?: string }) {
  return (
    <div className={cx("m-formpage", className)}>
      <div className="m-formpage-column" style={{ maxWidth: width + 48 }}>
        {children}
      </div>
    </div>
  );
}

// MARK: Dropdowns

export type DropdownOption<V> = { value: V; label: string; disabled?: boolean } | { divider: true };

export interface DropdownProps<V> {
  /** What it chooses, for VoiceOver (`Dropdown("Screen resolution", …)`). */
  title: string;
  value: V;
  onChange: (value: V) => void;
  /** The chosen value's name, shown in the button. */
  current: string;
  options: DropdownOption<V>[];
  width?: number;
  small?: boolean;
  disabled?: boolean;
  /** `.help(…)`. */
  help?: string;
  className?: string;
}

/** A menu to choose one value from: the chosen value's name with the up/down chevron; a click, Return, Space or
 *  an arrow key opens the list, with the chosen value ticked. */
export function Dropdown<V>({ title, value, onChange, current, options, width, small, disabled, help, className }: DropdownProps<V>) {
  const isSmall = useSmall(small);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const items: MenuEntry[] = options.map((o) =>
    "divider" in o ? o : { label: o.label, disabled: o.disabled, checked: Object.is(o.value, value), action: () => onChange(o.value) },
  );
  return (
    <>
      <button
        ref={button}
        type="button"
        className={cx("m-dropdown", isSmall && "m-dropdown-small", width !== undefined && "m-dropdown-wide", className)}
        style={width !== undefined ? { width } : undefined}
        disabled={disabled}
        title={help}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${title}, ${current}`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="m-dropdown-text">{current}</span>
        <Icon name="chevron.up.chevron.down" size={9} weight="semibold" className="m-dropdown-chevron" />
      </button>
      {open && (
        <MenuPopup
          items={items}
          anchor={{ kind: "below", element: button.current }}
          listbox
          minWidth={button.current?.offsetWidth}
          onClose={() => setOpen(false)}
          returnFocus={button.current}
          opener={button.current}
        />
      )}
    </>
  );
}

/** A dropdown whose choices are plain text values. */
export function ChoiceDropdown({
  title,
  value,
  onChange,
  choices,
  width,
  small,
  disabled,
  help,
}: {
  title: string;
  value: string;
  onChange: (value: string) => void;
  choices: { value: string; label: string }[];
  width?: number;
  small?: boolean;
  disabled?: boolean;
  help?: string;
}) {
  return (
    <Dropdown
      title={title}
      value={value}
      onChange={onChange}
      current={choices.find((c) => c.value === value)?.label ?? value}
      options={choices}
      width={width}
      small={small}
      disabled={disabled}
      help={help}
    />
  );
}

// MARK: Tabs, segments, pills

function arrowStep(e: ReactKeyboardEvent, count: number, index: number): number | null {
  if (e.key === "ArrowRight") return (index + 1) % count;
  if (e.key === "ArrowLeft") return (index - 1 + count) % count;
  if (e.key === "Home") return 0;
  if (e.key === "End") return count - 1;
  return null;
}

/** Tabs along the top of a page, with a line under the chosen one. A dot marks a tab with unsaved changes. */
export function TabStrip<V>({ value, onChange, items, className }: { value: V; onChange: (value: V) => void; items: { value: V; label: string; changed?: boolean }[]; className?: string }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div className={cx("m-tabs", className)} role="tablist">
      {items.map((item, i) => {
        const on = Object.is(item.value, value);
        // With none chosen the first still takes the keyboard, or Tab would pass the whole strip by.
        const reachable = on || (i === 0 && !items.some((x) => Object.is(x.value, value)));
        return (
          <button
            key={String(item.value)}
            ref={(el) => void (refs.current[i] = el)}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={reachable ? 0 : -1}
            className={cx("m-tab", on && "m-tab-on")}
            onClick={() => onChange(item.value)}
            onKeyDown={(e) => {
              const next = arrowStep(e, items.length, i);
              if (next === null) return;
              e.preventDefault();
              onChange(items[next].value);
              refs.current[next]?.focus();
            }}
          >
            <span>{item.label}</span>
            {item.changed && <span className="m-tab-dot" role="img" aria-label="has unsaved changes" />}
          </button>
        );
      })}
    </div>
  );
}

/** A row of choices in one box, one of them chosen. */
export function Segmented<V>({ value, onChange, options, className, style, width, "aria-label": label }: { value: V; onChange: (value: V) => void; options: { value: V; label: string }[]; className?: string; style?: CSSProperties; width?: number; "aria-label"?: string }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div className={cx("m-segmented", className)} style={width !== undefined ? { width, ...style } : style} role="radiogroup" aria-label={label}>
      {options.map((o, i) => {
        const on = Object.is(o.value, value);
        const reachable = on || (i === 0 && !options.some((x) => Object.is(x.value, value)));
        return (
          <button
            key={String(o.value)}
            ref={(el) => void (refs.current[i] = el)}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={reachable ? 0 : -1}
            className={cx("m-segment", on && "m-segment-on")}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => {
              const next = arrowStep(e, options.length, i);
              if (next === null) return;
              e.preventDefault();
              onChange(options[next].value);
              refs.current[next]?.focus();
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** A short coloured label: a state, a kind, a count. `color` and `fill` are CSS colours (`Paint.good`). */
export function Pill({ text, color = "var(--text2)", fill = "var(--hover)", dot = false, symbol, title, className }: { text: string; color?: string; fill?: string; dot?: boolean; symbol?: string; title?: string; className?: string }) {
  return (
    // The fill as a layer, so a place that tints what is behind the pill (a ticked row) can put a plain base under
    // it (`--pill-base`) and keep the words as readable as anywhere else.
    <span className={cx("m-pill", className)} style={{ color, backgroundImage: `linear-gradient(${fill}, ${fill})` }} title={title}>
      {dot && <span className="m-pill-dot" style={{ background: color }} />}
      {symbol && <Icon name={symbol} size={9.5} weight="semibold" />}
      <span className="m-pill-text">{text}</span>
    </span>
  );
}

/** A profile's initials: the first letters of its first two words, or the first two letters of a one-word name. */
export function initials(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0);
  const chars = (w: string | undefined) => (w ? Array.from(w) : []);
  const letters = words.length > 1 ? [chars(words[0])[0], chars(words[1])[0]] : [chars(words[0])[0], chars(words[0])[1]];
  return letters.filter((l) => l !== undefined).join("").toUpperCase();
}

/** The badge colour for a seed. */
export function badgeColor(seed: number): string {
  return badges[Math.abs(Math.trunc(seed)) % badges.length];
}

/** A colour made lighter the way SwiftUI's `.brightness(amount)` does: each channel raised by `amount`. */
function brighten(hex: string, amount: number): string {
  const v = parseInt(hex.slice(1), 16);
  const ch = (shift: number) => Math.min(255, Math.round(((v >> shift) & 0xff) + amount * 255));
  return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`;
}

/** A colour with `amount` of black mixed in. */
function darken(hex: string, amount: number): string {
  const v = parseInt(hex.slice(1), 16);
  const ch = (shift: number) => Math.round(((v >> shift) & 0xff) * (1 - amount));
  return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`;
}

function withAlpha(hex: string, alpha: number): string {
  const v = parseInt(hex.slice(1), 16);
  return `rgba(${(v >> 16) & 0xff}, ${(v >> 8) & 0xff}, ${v & 0xff}, ${alpha})`;
}

/** A profile's badge: its initials on its own colour. */
export function Avatar({ name, seed, size = 30 }: { name: string; seed: number; size?: number }) {
  const color = badgeColor(seed);
  const text = initials(name);
  return (
    <span
      className="m-avatar"
      aria-hidden
      // The letters in the badge's own colour, far enough from its pale fill to be read: darker than it on a light
      // page, lighter on a dark one (kit.css picks; the worst of the eight colours is 4.5:1 either way).
      style={{ width: size, height: size, borderRadius: size * 0.27, background: withAlpha(color, 0.2), fontSize: size * 0.38, "--avatar-on-light": darken(color, 0.42), "--avatar-on-dark": brighten(color, 0.26) } as CSSProperties}
    >
      {text === "" ? "?" : text}
    </span>
  );
}

/** What a page shows when it has nothing to list. The children are its buttons. */
export function EmptyState({ symbol, title, text, children }: { symbol: string; title: string; text?: string; children?: ReactNode }) {
  return (
    <div className="m-empty">
      <div className="m-empty-symbol">
        <Icon name={symbol} size={20} weight="medium" />
      </div>
      <div className="m-empty-words">
        <div className="m-empty-title">{title}</div>
        {text !== undefined && <div className="m-empty-text">{text}</div>}
      </div>
      {children !== undefined && <div className="m-empty-actions">{children}</div>}
    </div>
  );
}

/** Lets the window be moved by dragging this part of it, and zoomed by a double click (Kit.swift's WindowDrag). */
export const windowDrag = { "data-tauri-drag-region": "" } as const;

/** SwiftUI's small ProgressView: a ring that turns while something is being done. */
export function ProgressView({ size = 14, label = "Working" }: { size?: number; label?: string }) {
  return <span className="m-progress" style={{ width: size, height: size }} role="progressbar" aria-label={label} />;
}
