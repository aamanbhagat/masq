// Popup lists: a button's menu, a dropdown's choices, a context menu at the pointer. SwiftUI and AppKit drew
// these; here they are drawn in a portal over the page, kept inside the window, and worked by mouse and keyboard.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactElement, type ReactNode, cloneElement, isValidElement } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icon";
// kit.tsx and this file use each other's components, only while drawing, so either may load first.
import { Button as MenuButton } from "./kit";

// MARK: Items

/** A menu item that does something. */
export interface MenuAction {
  label: string;
  /** An SF Symbol (`systemImage:`). */
  icon?: string;
  action: () => void;
  /** `role: .destructive`. */
  destructive?: boolean;
  disabled?: boolean;
  /** A tick beside it (a chosen value). Set on any item to leave room for ticks. */
  checked?: boolean;
  /** Its key, for show: `shortcut("S")`. */
  shortcut?: string;
  help?: string;
}

/** A menu inside a menu (`Menu("Move to Group") { … }`). */
export interface MenuSubmenu {
  label: string;
  icon?: string;
  items: MenuEntry[];
  disabled?: boolean;
}

/** A line between items (`Divider()`). */
export interface MenuDivider {
  divider: true;
}

/** Items under a heading (`Section("…") { … }`). */
export interface MenuSection {
  section: string;
  items: MenuEntry[];
}

/** One entry of a menu. `null`, `undefined` and `false` are left out, so `cond && { … }` works. */
export type MenuEntry = MenuAction | MenuSubmenu | MenuDivider | MenuSection | null | undefined | false;

export type MenuItems = MenuEntry[] | (() => MenuEntry[]);

type Line =
  | { kind: "item"; item: MenuAction | MenuSubmenu }
  | { kind: "divider" }
  | { kind: "header"; text: string };

function lines(items: MenuEntry[]): Line[] {
  const out: Line[] = [];
  const add = (l: Line) => {
    // No line at the top, at the bottom or twice in a row.
    if (l.kind === "divider" && (out.length === 0 || out[out.length - 1].kind === "divider")) return;
    out.push(l);
  };
  for (const e of items) {
    if (!e) continue;
    if ("divider" in e) add({ kind: "divider" });
    else if ("section" in e) {
      add({ kind: "divider" });
      if (e.section) add({ kind: "header", text: e.section });
      for (const l of lines(e.items)) add(l);
      add({ kind: "divider" });
    } else add({ kind: "item", item: e });
  }
  while (out.length && out[out.length - 1].kind === "divider") out.pop();
  return out;
}

const isSub = (i: MenuAction | MenuSubmenu): i is MenuSubmenu => "items" in i;

// MARK: Placement

/** Where a popup opens: under (or over) an element, at a point, or beside a menu item. */
export type PopupAnchor =
  | { kind: "below"; element: HTMLElement | null; align?: "start" | "end" }
  | { kind: "point"; x: number; y: number; element?: Element | null }
  | { kind: "side"; element: HTMLElement | null };

const margin = 6;

/** Keeps a w×h popup inside the window: flips it to the other side when it doesn't fit, then slides it in. */
export function placePopup(anchor: PopupAnchor, w: number, h: number): { left: number; top: number; maxHeight: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clampX = (x: number) => Math.max(margin, Math.min(x, vw - margin - w));
  const clampY = (y: number, hh: number) => Math.max(margin, Math.min(y, vh - margin - hh));
  if (anchor.kind === "point") {
    const left = anchor.x + w > vw - margin ? anchor.x - w : anchor.x;
    const top = anchor.y + h > vh - margin ? anchor.y - h : anchor.y;
    const maxHeight = vh - 2 * margin;
    return { left: clampX(left), top: clampY(top, Math.min(h, maxHeight)), maxHeight };
  }
  const r = anchor.element?.getBoundingClientRect() ?? new DOMRect(vw / 2, vh / 2, 0, 0);
  if (anchor.kind === "side") {
    const right = r.right - 2;
    const left = right + w > vw - margin && r.left + 2 - w >= margin ? r.left + 2 - w : right;
    const maxHeight = vh - 2 * margin;
    return { left: clampX(left), top: clampY(r.top - 5, Math.min(h, maxHeight)), maxHeight };
  }
  const gap = 4;
  const below = vh - margin - (r.bottom + gap);
  const above = r.top - gap - margin;
  const down = h <= below || below >= above;
  const maxHeight = Math.max(80, down ? below : above);
  const hh = Math.min(h, maxHeight);
  const left = anchor.align === "end" ? r.right - w : r.left;
  return { left: clampX(left), top: down ? r.bottom + gap : r.top - gap - hh, maxHeight };
}

/** The appearance the popup's opener is drawn in, so it is drawn the same way. */
function appearanceOf(el: Element | null | undefined): string | undefined {
  return el?.closest("[data-appearance]")?.getAttribute("data-appearance") ?? undefined;
}

/** Something drawn over the page at a place worked out from `anchor` once its size is known. */
export function Popup({
  anchor,
  children,
  minWidth,
  className,
  style,
}: {
  anchor: PopupAnchor;
  children: ReactNode;
  minWidth?: number;
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setPlace(placePopup(anchor, el.offsetWidth, el.scrollHeight));
    // Placed once, when it opens; it closes when the window changes size.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const appearance = appearanceOf(anchor.element);
  return createPortal(
    <div
      ref={ref}
      className={["m-popup", className].filter(Boolean).join(" ")}
      data-appearance={appearance}
      style={{
        left: place?.left ?? 0,
        top: place?.top ?? 0,
        maxHeight: place?.maxHeight,
        minWidth,
        // Not `visibility: hidden` while it is measured: the list must be able to take the keyboard at once.
        opacity: place ? 1 : 0,
        pointerEvents: place ? undefined : "none",
        ...style,
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

// MARK: The list

export interface MenuPopupProps {
  items: MenuEntry[];
  anchor: PopupAnchor;
  /** Close it, all the way up from a submenu. `refocus` puts the keyboard back where it was. */
  onClose: (refocus?: boolean) => void;
  /** Where the keyboard goes back to when it closes. */
  returnFocus?: HTMLElement | null;
  /** Choices of one value (a Dropdown): the chosen one is ticked and starts highlighted. */
  listbox?: boolean;
  /** Highlight the first item at once (opened from the keyboard). */
  keyboard?: boolean;
  minWidth?: number;
  /** For a submenu: go back to the menu it came from. */
  onBack?: () => void;
  /** Set on the element the menu was opened from, so a click on it doesn't count as a click outside. */
  opener?: HTMLElement | null;
  /** For a submenu: the pointer has reached it. */
  onPointerIn?: () => void;
}

/** How long a submenu opened by the pointer stays once the pointer is on another item: long enough to cross the
 *  items between on the way to it. */
const SUB_GRACE = 250;

/** A menu's list of items, open over the page. */
/** The part of an item's name that typing matches: without what it starts with that no one types (a country's flag,
 * an emoji, a symbol), lower case. */
export function typedName(label: string): string {
  return label.replace(/^[^\p{L}\p{N}]+/u, "").toLowerCase();
}

export function MenuPopup({ items, anchor, onClose, returnFocus, listbox, keyboard, minWidth, onBack, opener, onPointerIn }: MenuPopupProps) {
  const all = useMemo(() => lines(items), [items]);
  const usable = (i: number) => {
    const l = all[i];
    return l?.kind === "item" && !l.item.disabled;
  };
  const first = () => all.findIndex((_, i) => usable(i));
  const [active, setActive] = useState<number>(() => {
    if (listbox) {
      const chosen = all.findIndex((l) => l.kind === "item" && !isSub(l.item) && l.item.checked);
      if (chosen >= 0) return chosen;
    }
    return keyboard || listbox ? first() : -1;
  });
  const [sub, setSub] = useState<{ index: number; keyboard: boolean } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const typed = useRef({ text: "", at: 0 });
  const id = useMemo(() => `m-menu-${Math.random().toString(36).slice(2, 9)}`, []);
  const root = onBack === undefined;
  /** What the pointer's last move asks of the submenu (open another, or close), done after `SUB_GRACE`. */
  const pending = useRef<ReturnType<typeof setTimeout>>();
  const settle = (next: { index: number; keyboard: boolean } | null) => {
    clearTimeout(pending.current);
    pending.current = setTimeout(() => {
      setSub(next);
      // The submenu had the keyboard; with it gone the keyboard comes back here, not to nowhere.
      if (next === null) list.current?.focus({ preventScroll: true });
    }, SUB_GRACE);
  };
  useEffect(() => () => clearTimeout(pending.current), []);

  const close = useCallback(
    (refocus: boolean) => {
      onClose(refocus);
      if (refocus) returnFocus?.focus();
    },
    [onClose, returnFocus],
  );

  useEffect(() => {
    list.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (active >= 0) rows.current[active]?.scrollIntoView({ block: "nearest" });
  }, [active]);

  // A click anywhere else, the window losing focus or changing size, or the menu's place scrolling away closes it.
  // But for the click (which takes the keyboard where it lands) the keyboard goes back to what opened the menu.
  const anchorElement = anchor.element;
  useEffect(() => {
    if (!root) return;
    const inside = (t: EventTarget | null) => t instanceof Node && ((t instanceof Element && t.closest(".m-popup")) || (opener && opener.contains(t)));
    const down = (e: PointerEvent) => {
      if (!inside(e.target)) onClose(false);
    };
    const scroll = (e: Event) => {
      if (e.target instanceof Element && e.target.closest(".m-popup")) return;
      // Only what moves the menu's own place: a list elsewhere scrolling by itself (a run's log) is nothing to it.
      if (anchorElement && e.target instanceof Node && !e.target.contains(anchorElement)) return;
      close(true);
    };
    const away = () => close(true);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("scroll", scroll, true);
    window.addEventListener("blur", away);
    window.addEventListener("resize", away);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("scroll", scroll, true);
      window.removeEventListener("blur", away);
      window.removeEventListener("resize", away);
    };
  }, [root, onClose, close, opener, anchorElement]);

  const choose = (i: number) => {
    const l = all[i];
    if (l?.kind !== "item" || l.item.disabled) return;
    if (isSub(l.item)) {
      setSub({ index: i, keyboard: true });
      return;
    }
    const act = l.item.action;
    close(true);
    act();
  };

  const move = (from: number, dir: 1 | -1) => {
    const n = all.length;
    for (let k = 1; k <= n; k++) {
      const i = (((from < 0 ? (dir === 1 ? -1 : n) : from) + dir * k) % n + n) % n;
      if (usable(i)) return i;
    }
    return from;
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    // Handled here, so nothing behind the menu (a sheet's Return or Escape) sees it.
    const done = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    switch (e.key) {
      case "ArrowDown":
        done();
        setActive((a) => move(a, 1));
        return;
      case "ArrowUp":
        done();
        setActive((a) => move(a, -1));
        return;
      case "Home":
        done();
        setActive(move(-1, 1));
        return;
      case "End":
        done();
        setActive(move(-1, -1));
        return;
      case "Enter":
      case " ":
        // A space while a name is being typed is part of the name ("client c…"), not a choice.
        if (e.key === " " && typed.current.text !== "" && Date.now() - typed.current.at < 700) break;
        done();
        if (active >= 0) choose(active);
        else if (e.key === "Enter") close(true);
        return;
      case "ArrowRight": {
        const l = all[active];
        if (l?.kind === "item" && isSub(l.item) && !l.item.disabled) {
          done();
          setSub({ index: active, keyboard: true });
        }
        return;
      }
      case "ArrowLeft":
        if (onBack) {
          done();
          onBack();
        }
        return;
      case "Escape":
        done();
        if (onBack) onBack();
        else close(true);
        return;
      case "Tab":
        done();
        close(true);
        return;
    }
    // Typing a name's first letters goes to it.
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      done();
      const now = Date.now();
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : "") + e.key.toLowerCase(), at: now };
      const t = typed.current.text;
      const start = t.length === 1 ? active : active - 1;
      for (let k = 1; k <= all.length; k++) {
        const i = (start + k + all.length) % all.length;
        const l = all[i];
        if (usable(i) && l.kind === "item" && typedName(l.item.label).startsWith(t)) {
          setActive(i);
          break;
        }
      }
    }
  };

  const hasChecks = all.some((l) => l.kind === "item" && !isSub(l.item) && l.item.checked !== undefined);
  const hasIcons = all.some((l) => l.kind === "item" && l.item.icon);
  const subLine = sub ? all[sub.index] : undefined;

  return (
    <>
      <Popup anchor={anchor} minWidth={minWidth} className="m-menu-popup">
        <div
          ref={list}
          id={id}
          role={listbox ? "listbox" : "menu"}
          tabIndex={-1}
          className="m-menu"
          aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
          onKeyDown={onKeyDown}
          onMouseEnter={onPointerIn}
          onMouseLeave={() => {
            if (!sub) setActive(-1);
          }}
        >
          {all.map((l, i) => {
            if (l.kind === "divider") return <div key={i} className="m-menu-divider" role="separator" />;
            if (l.kind === "header") return <div key={i} className="m-menu-header" role="presentation">{l.text}</div>;
            const item = l.item;
            const submenu = isSub(item);
            const checked = !submenu && item.checked;
            return (
              <div
                key={i}
                id={`${id}-${i}`}
                ref={(el) => void (rows.current[i] = el)}
                role={listbox ? "option" : submenu ? "menuitem" : item.checked !== undefined ? "menuitemcheckbox" : "menuitem"}
                aria-selected={listbox ? !!checked : undefined}
                aria-checked={!listbox && !submenu && item.checked !== undefined ? !!checked : undefined}
                aria-disabled={item.disabled || undefined}
                aria-haspopup={submenu ? "menu" : undefined}
                aria-expanded={submenu ? sub?.index === i : undefined}
                title={!submenu ? item.help : undefined}
                className={[
                  "m-menu-item",
                  i === active && "m-menu-item-active",
                  !submenu && item.destructive && "m-menu-item-destructive",
                  item.disabled && "m-menu-item-disabled",
                ]
                  .filter(Boolean)
                  .join(" ")}
                onMouseEnter={() => {
                  if (item.disabled) {
                    setActive(-1);
                    return;
                  }
                  setActive(i);
                  if (sub?.index === i) clearTimeout(pending.current); // back on the open submenu's own item
                  else if (sub) settle(submenu ? { index: i, keyboard: false } : null); // crossing on the way to it, maybe
                  else if (submenu) setSub({ index: i, keyboard: false });
                }}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  clearTimeout(pending.current);
                  if (submenu) setSub({ index: i, keyboard: false });
                  else choose(i);
                }}
              >
                {hasChecks && <span className="m-menu-check">{checked && <Icon name="checkmark" size={11} weight="semibold" />}</span>}
                {hasIcons && <span className="m-menu-icon">{item.icon && <Icon name={item.icon} size={13} />}</span>}
                <span className="m-menu-label">{item.label}</span>
                {!submenu && item.shortcut && <span className="m-menu-shortcut">{item.shortcut}</span>}
                {submenu && <Icon name="chevron.right" size={10} weight="semibold" className="m-menu-more" />}
              </div>
            );
          })}
        </div>
      </Popup>
      {sub && subLine?.kind === "item" && isSub(subLine.item) && (
        <MenuPopup
          key={sub.index}
          items={subLine.item.items}
          anchor={{ kind: "side", element: rows.current[sub.index] }}
          keyboard={sub.keyboard}
          onClose={(refocus) => {
            onClose(refocus);
            if (refocus) returnFocus?.focus();
          }}
          onBack={() => {
            setSub(null);
            list.current?.focus({ preventScroll: true });
          }}
          onPointerIn={() => {
            // The pointer made it across: the submenu stays, and its item is the one lit here.
            clearTimeout(pending.current);
            setActive(sub.index);
          }}
        />
      )}
    </>
  );
}

// MARK: Menu button, context menus

export interface MenuProps {
  items: MenuItems;
  /** What the button shows. */
  children?: ReactNode;
  /** An SF Symbol before (or instead of) the words. */
  icon?: string;
  /** How the button is drawn; `plain` (SwiftUI's `.buttonStyle(.plain)` with a label of its own) by default. */
  kind?: "primary" | "secondary" | "tinted" | "ghost" | "icon" | "textLink" | "plain";
  small?: boolean;
  /** Which edge of the button the list lines up with. */
  align?: "start" | "end";
  disabled?: boolean;
  /** `.help(…)`. */
  title?: string;
  "aria-label"?: string;
  className?: string;
  style?: CSSProperties;
}

/** A button that opens a menu. */
export function Menu({ items, children, icon, kind = "plain", small, align = "start", disabled, title, className, style, ...aria }: MenuProps) {
  const [open, setOpen] = useState<{ keyboard: boolean } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <MenuButton
        ref={button}
        kind={kind}
        small={small}
        icon={icon}
        disabled={disabled}
        title={title}
        className={className}
        style={style}
        aria-label={aria["aria-label"]}
        aria-haspopup="menu"
        aria-expanded={!!open}
        onClick={(e) => setOpen((o) => (o ? null : { keyboard: e.detail === 0 }))}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen({ keyboard: true });
          }
        }}
      >
        {children}
      </MenuButton>
      {open && (
        <MenuPopup
          items={typeof items === "function" ? items() : items}
          anchor={{ kind: "below", element: button.current, align }}
          keyboard={open.keyboard}
          onClose={() => setOpen(null)}
          returnFocus={button.current}
          opener={button.current}
        />
      )}
    </>
  );
}

/** A context menu: call `open(event, items)` from an `onContextMenu`, and put `element` anywhere in the view. */
export function useContextMenu(): { open: (e: ReactMouseEvent | MouseEvent, items: MenuItems) => void; close: () => void; element: ReactNode } {
  const [state, setState] = useState<{ x: number; y: number; items: MenuEntry[]; from: Element | null; back: HTMLElement | null; keyboard: boolean } | null>(null);
  const open = useCallback((e: ReactMouseEvent | MouseEvent, items: MenuItems) => {
    e.preventDefault();
    e.stopPropagation();
    const list = typeof items === "function" ? items() : items;
    if (!list.some(Boolean)) return;
    const target = e.currentTarget instanceof Element ? e.currentTarget : e.target instanceof Element ? e.target : null;
    let { clientX: x, clientY: y } = e;
    // Opened from the keyboard (the menu key, Shift+F10): at the element rather than the pointer.
    const keyboard = x === 0 && y === 0 && e.button === 0;
    if (keyboard && target) {
      const r = target.getBoundingClientRect();
      x = r.left + 8;
      y = r.bottom;
    }
    const active = document.activeElement;
    setState({ x, y, items: list, from: target, back: active instanceof HTMLElement ? active : null, keyboard });
  }, []);
  const close = useCallback(() => setState(null), []);
  const element = state ? (
    <MenuPopup
      items={state.items}
      anchor={{ kind: "point", x: state.x, y: state.y, element: state.from }}
      keyboard={state.keyboard}
      onClose={close}
      returnFocus={state.back}
    />
  ) : null;
  return { open, close, element };
}

/** Gives its one child a context menu (`.contextMenu { … }`). The child must pass `onContextMenu` on to an element. */
export function ContextMenu({ items, children, disabled }: { items: MenuItems; children: ReactElement<{ onContextMenu?: (e: ReactMouseEvent) => void }>; disabled?: boolean }) {
  const menu = useContextMenu();
  if (!isValidElement(children)) return children;
  const own = children.props.onContextMenu;
  return (
    <>
      {cloneElement(children, {
        onContextMenu: (e: ReactMouseEvent) => {
          own?.(e);
          if (!e.defaultPrevented && !disabled) menu.open(e, items);
        },
      })}
      {menu.element}
    </>
  );
}
