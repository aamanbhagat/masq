// Sheets and alerts: something to finish or answer before going on, over the dimmed window.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button, ShortcutContext, SheetTitleContext, makeShortcutScope, pressShortcut } from "./kit";
import { BrandMark } from "./parts";

const focusable =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(focusable)).filter((el) => !el.closest("fieldset:disabled") && el.getClientRects().length > 0);
}

/** The appearance of the place a modal was opened from, read from an invisible marker left there. */
function useAppearanceProbe(open: boolean) {
  const probe = useRef<HTMLSpanElement>(null);
  const [appearance, setAppearance] = useState<string | undefined>();
  useLayoutEffect(() => {
    if (open) setAppearance(probe.current?.closest("[data-appearance]")?.getAttribute("data-appearance") ?? undefined);
  }, [open]);
  return { probe: <span ref={probe} hidden />, appearance };
}

/** The panels of the layers that are open, the one in front last. */
const openPanels: HTMLElement[] = [];

/** A key pressed while the keyboard is outside the layer in front (the control that had it was turned off or taken
 *  away, a menu closed without giving it back): the layer takes the keyboard, and Tab, Return and Escape act as if
 *  pressed there. Without this a sheet stopped answering the keyboard until something in it was clicked. */
function onStrayKey(e: KeyboardEvent): void {
  const top = openPanels[openPanels.length - 1];
  const at = document.activeElement;
  if (!top || top.contains(at) || (at instanceof Element && at.closest(".m-popup"))) return;
  top.focus({ preventScroll: true });
  if (!["Tab", "Enter", "Escape"].includes(e.key) || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault();
  e.stopPropagation();
  top.dispatchEvent(new KeyboardEvent("keydown", { key: e.key, code: e.code, shiftKey: e.shiftKey, bubbles: true, cancelable: true }));
}

/** While any layer is open the window behind takes neither the pointer nor the keyboard (`inert`); layers and
 *  popups are drawn outside it, in <body>, and stay live. A layer over another (a sheet opened from a sheet, an
 *  alert over one) makes the one under it inert too, until it closes. */
function enterLayer(panel: HTMLElement): () => void {
  if (openPanels.length === 0) {
    document.getElementById("root")?.setAttribute("inert", "");
    document.addEventListener("keydown", onStrayKey, true);
  }
  openPanels[openPanels.length - 1]?.parentElement?.setAttribute("inert", "");
  openPanels.push(panel);
  return () => {
    const i = openPanels.indexOf(panel);
    if (i >= 0) openPanels.splice(i, 1);
    openPanels[openPanels.length - 1]?.parentElement?.removeAttribute("inert");
    if (openPanels.length === 0) {
      document.getElementById("root")?.removeAttribute("inert");
      document.removeEventListener("keydown", onStrayKey, true);
    }
  };
}

/** The layer over the window: dims it, keeps the keyboard inside, and gives the keyboard back when it closes. */
function Layer({
  kind,
  appearance,
  labelId,
  describedBy,
  label,
  initialFocus,
  onKeyDown,
  children,
}: {
  kind: "sheet" | "alert";
  appearance?: string;
  labelId?: string;
  describedBy?: string;
  label?: string;
  initialFocus: (panel: HTMLElement) => HTMLElement | null;
  onKeyDown: (e: ReactKeyboardEvent) => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  // What had the keyboard before the layer was drawn (read now: a field with `autoFocus` takes it as it is drawn).
  const [before] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  useEffect(() => {
    const p = panel.current;
    if (!p) return;
    const leave = enterLayer(p);
    // A field that asked for the keyboard itself keeps it; else the layer's choice, or the panel when that can't
    // take it (a default button that is turned off).
    if (!p.contains(document.activeElement)) (initialFocus(p) ?? p).focus({ preventScroll: true });
    if (!p.contains(document.activeElement)) p.focus({ preventScroll: true });
    return () => {
      leave();
      if (before && before.isConnected) before.focus({ preventScroll: true });
    };
    // Once, when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return createPortal(
    <div
      className={`m-modal-layer m-modal-${kind}`}
      data-appearance={appearance}
      // A click on the dimmed window does nothing: it doesn't take the keyboard out of the panel either.
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) e.preventDefault();
      }}
    >
      <div
        ref={panel}
        className={kind === "sheet" ? "m-sheet" : "m-alert"}
        role={kind === "sheet" ? "dialog" : "alertdialog"}
        aria-modal="true"
        aria-labelledby={label ? undefined : labelId}
        aria-label={label}
        aria-describedby={describedBy}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Tab" && panel.current) {
            const list = focusables(panel.current);
            if (list.length === 0) {
              e.preventDefault();
              return;
            }
            const i = list.indexOf(document.activeElement as HTMLElement);
            const next = e.shiftKey ? (i <= 0 ? list.length - 1 : i - 1) : i === list.length - 1 ? 0 : i + 1;
            e.preventDefault();
            e.stopPropagation();
            list[next].focus();
            return;
          }
          onKeyDown(e);
        }}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** A sheet over the window (`.sheet`), as big as what is in it (usually a SheetLayout). Escape presses the button
 *  with `keyboardShortcut="cancelAction"`, or calls `onCancel` when there is none; Return presses the one with
 *  `keyboardShortcut="defaultAction"`. A click on the dimmed window does nothing, as on a Mac. */
export function Sheet({ open, onCancel, children, "aria-label": label }: { open: boolean; onCancel?: () => void; children: ReactNode; "aria-label"?: string }) {
  const { probe, appearance } = useAppearanceProbe(open);
  const scope = useMemo(makeShortcutScope, []);
  const titleId = useId();
  return (
    <>
      {probe}
      {open && (
        <Layer
          kind="sheet"
          appearance={appearance}
          labelId={titleId}
          label={label}
          initialFocus={(p) => p.querySelector<HTMLElement>("[autofocus], [data-autofocus]") ?? p.querySelector<HTMLElement>("input:not([disabled]):not([type='hidden']), textarea:not([disabled])")}
          onKeyDown={(e) => {
            if (pressShortcut(scope, e)) return;
            if (e.key === "Escape" && !e.defaultPrevented && onCancel) {
              e.preventDefault();
              e.stopPropagation();
              onCancel();
            }
          }}
        >
          <ShortcutContext.Provider value={scope}>
            <SheetTitleContext.Provider value={titleId}>{children}</SheetTitleContext.Provider>
          </ShortcutContext.Provider>
        </Layer>
      )}
    </>
  );
}

export interface AlertButton {
  label: string;
  /** `.destructive` draws it red; `.cancel` is the one Escape presses. */
  role?: "destructive" | "cancel";
  action?: () => void;
  /** The one Return presses. Left out: the first that is neither cancel nor destructive, else the cancel one. */
  default?: boolean;
  disabled?: boolean;
}

/** The button Return presses. */
export function defaultButton(buttons: AlertButton[]): AlertButton | undefined {
  return buttons.find((b) => b.default) ?? buttons.find((b) => !b.role) ?? buttons.find((b) => b.role === "cancel");
}

/** A question over the window (`.alert`): a title, what it means, and the answers. Any answer closes it (`onClose`,
 *  after its action). With no buttons it has one, OK. */
export function Alert({ open, title, message, buttons, onClose }: { open: boolean; title: string; message?: ReactNode; buttons?: AlertButton[]; onClose?: () => void }) {
  const { probe, appearance } = useAppearanceProbe(open);
  const titleId = useId();
  const messageId = useId();
  const all = buttons && buttons.length > 0 ? buttons : [{ label: "OK" }];
  const def = defaultButton(all);
  const cancel = all.find((b) => b.role === "cancel");
  const press = (b: AlertButton) => {
    if (b.disabled) return;
    b.action?.();
    onClose?.();
  };
  // Two answers side by side, the default on the right; more, one above the other, the default on top.
  const stacked = all.length > 2;
  const order = stacked
    ? [...(def ? [def] : []), ...all.filter((b) => b !== def && b !== cancel), ...(cancel && cancel !== def ? [cancel] : [])]
    : [...all.filter((b) => b !== def), ...(def ? [def] : [])];
  return (
    <>
      {probe}
      {open && (
        <Layer
          kind="alert"
          appearance={appearance}
          labelId={titleId}
          describedBy={message !== undefined ? messageId : undefined}
          initialFocus={(p) => p.querySelector<HTMLElement>(".m-alert-default")}
          onKeyDown={(e) => {
            // A question asked from a sheet is drawn inside it: no key reaches the sheet's own Return and Escape.
            e.stopPropagation();
            if (e.defaultPrevented || e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (cancel) press(cancel);
            } else if (e.key === "Enter" && def && !(e.target instanceof HTMLButtonElement)) {
              // (A focused button takes Return itself.)
              e.preventDefault();
              e.stopPropagation();
              press(def);
            }
          }}
        >
          <ShortcutContext.Provider value={null}>
            <BrandMark size={52} />
            <div className="m-alert-title" id={titleId}>
              {title}
            </div>
            {message !== undefined && (
              <div className="m-alert-message selectable" id={messageId}>
                {message}
              </div>
            )}
            <div className={stacked ? "m-alert-buttons m-alert-stacked" : "m-alert-buttons"}>
              {order.map((b) => (
                <Button
                  key={b.label}
                  kind={b === def ? "primary" : "secondary"}
                  destructive={b.role === "destructive"}
                  disabled={b.disabled}
                  className={b === def ? "m-alert-default" : undefined}
                  onClick={() => press(b)}
                >
                  {b.label}
                </Button>
              ))}
            </div>
          </ShortcutContext.Provider>
        </Layer>
      )}
    </>
  );
}
