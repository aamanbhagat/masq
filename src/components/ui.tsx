import { ReactNode, useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import type { Status } from "../api";

export const inputCls =
  "w-full rounded-[7px] bg-ink/70 border border-rule px-2.5 py-[7px] text-md text-text placeholder:text-faint outline-none transition-colors " +
  "hover:border-raised-hi focus:border-foil/80 focus:bg-ink disabled:opacity-45 disabled:pointer-events-none";
export const monoCls = "font-mono text-[12.5px]";
/** A fixed-width select for the right side of an inline row. */
export const selectCls = inputCls.replace("w-full ", "") + " w-[220px]";

type BtnKind = "primary" | "secondary" | "ghost" | "danger";
export function Button({ kind = "secondary", size = "md", className = "", ...props }:
  React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: BtnKind; size?: "sm" | "md" | "lg" }) {
  const k = {
    primary: "bg-foil text-foil-ink hover:bg-foil-hi font-semibold",
    secondary: "bg-raised text-text hover:bg-raised-hi border border-rule",
    ghost: "text-soft hover:bg-raised hover:text-text",
    danger: "bg-stop/90 text-white hover:bg-stop font-semibold",
  }[kind];
  const s = { sm: "h-7 px-2.5 text-sm gap-1.5", md: "h-8 px-3 text-base gap-1.5", lg: "h-9 px-4 text-md gap-2" }[size];
  return (
    <button type="button" {...props}
      className={`inline-flex shrink-0 items-center justify-center rounded-[7px] font-medium whitespace-nowrap transition-colors disabled:opacity-45 disabled:pointer-events-none ${k} ${s} ${className}`} />
  );
}

export function IconButton({ label, className = "", ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" aria-label={label} title={label} {...props}
      className={`inline-flex size-8 shrink-0 items-center justify-center rounded-[7px] text-muted transition-colors hover:bg-raised hover:text-text disabled:opacity-45 ${className}`} />
  );
}

export function Switch({ checked, onChange, disabled, label, id }: {
  checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string; id?: string;
}) {
  return (
    <button type="button" role="switch" id={id} aria-checked={checked} aria-label={label} disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-[20px] w-[34px] shrink-0 rounded-full transition-colors disabled:opacity-40 ${checked ? "bg-foil" : "bg-raised-hi"}`}>
      <span className={`absolute top-[2px] left-[2px] size-4 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.35)] transition-transform ${checked ? "translate-x-[14px]" : ""}`} />
    </button>
  );
}

/** A titled block of settings rows. */
export function Group({ title, description, children, aside }: { title?: string; description?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="mb-8">
      {(title || aside) && (
        <div className="mb-2.5 flex items-end justify-between gap-4 px-1">
          <div>
            {title && <h3 className="text-md font-semibold text-text">{title}</h3>}
            {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
          </div>
          {aside}
        </div>
      )}
      <div className="divide-y divide-rule/70 rounded-[10px] border border-rule bg-slate">{children}</div>
    </section>
  );
}

/**
 * One setting. `inline` puts the control on the right (switches, selects);
 * `stack` puts it below the label at full width (text inputs, lists).
 */
export function Row({ label, hint, children, layout = "inline", htmlFor, error }: {
  label: ReactNode; hint?: ReactNode; children?: ReactNode; layout?: "inline" | "stack"; htmlFor?: string; error?: ReactNode;
}) {
  const Label = htmlFor ? "label" : "div";
  return (
    <div className={`px-4 py-3 ${layout === "inline" ? "flex items-center justify-between gap-6" : "space-y-2"}`}>
      <Label htmlFor={htmlFor} className="block min-w-0">
        <span className="block text-md text-text">{label}</span>
        {hint && <span className="mt-0.5 block max-w-[52ch] text-sm leading-snug text-muted">{hint}</span>}
      </Label>
      {children}
      {error && <p role="alert" className="text-sm text-stop">{error}</p>}
    </div>
  );
}

/** A switch row; the whole label toggles it. */
export function SwitchRow({ label, hint, checked, onChange, disabled, children }: {
  label: ReactNode; hint?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; children?: ReactNode;
}) {
  const id = useId();
  return (
    <div className={`px-4 py-3 ${disabled ? "opacity-60" : ""}`}>
      <div className="flex items-center justify-between gap-6">
        <label htmlFor={id} className="block min-w-0">
          <span className="block text-md text-text">{label}</span>
          {hint && <span className="mt-0.5 block max-w-[52ch] text-sm leading-snug text-muted">{hint}</span>}
        </label>
        <Switch id={id} checked={checked} onChange={onChange} disabled={disabled} />
      </div>
      {children}
    </div>
  );
}

export function Notice({ tone = "info", children, action }: { tone?: "info" | "caution" | "error" | "success"; children: ReactNode; action?: ReactNode }) {
  const t = {
    info: "border-rule bg-raised/60 text-soft",
    caution: "border-caution/35 bg-caution/10 text-[#f1cf94]",
    error: "border-stop/40 bg-stop/10 text-[#f6b3b3]",
    success: "border-go/35 bg-go/10 text-[#a9e9c9]",
  }[tone];
  return (
    <div role={tone === "error" ? "alert" : undefined} className={`flex items-start gap-3 rounded-[8px] border px-3.5 py-2.5 text-base ${t}`}>
      <div className="min-w-0 flex-1">{children}</div>
      {action}
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, marks }: {
  tabs: { id: T; label: string }[]; value: T; onChange: (t: T) => void; marks?: Partial<Record<T, boolean>>;
}) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const onKey = (e: React.KeyboardEvent, i: number) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = tabs[(i + d + tabs.length) % tabs.length];
    onChange(next.id);
    refs.current[next.id]?.focus();
  };
  return (
    <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-rule">
      {tabs.map((t, i) => {
        const on = t.id === value;
        return (
          <button key={t.id} ref={(el) => { refs.current[t.id] = el; }} role="tab" type="button" aria-selected={on} tabIndex={on ? 0 : -1}
            onClick={() => onChange(t.id)} onKeyDown={(e) => onKey(e, i)}
            className={`relative -mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-base whitespace-nowrap transition-colors ${on ? "border-foil text-text" : "border-transparent text-muted hover:text-soft"}`}>
            {t.label}
            {marks?.[t.id] && <span className="size-1.5 rounded-full bg-foil" aria-label="unsaved changes" />}
          </button>
        );
      })}
    </div>
  );
}

export function Modal({ title, description, onClose, children, footer, width = 480 }: {
  title: string; description?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // Captured during the first render, before any autofocus inside the dialog.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    // Respect an element React already autofocused; otherwise focus the first field.
    if (!box.current?.contains(document.activeElement)) {
      box.current?.querySelector<HTMLElement>("input:not([disabled]), select, textarea")?.focus();
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); close.current(); }
      if (e.key === "Tab" && box.current) {
        const f = [...box.current.querySelectorAll<HTMLElement>("button, input, select, textarea, [tabindex]:not([tabindex='-1'])")].filter((x) => !x.hasAttribute("disabled"));
        if (!f.length) return;
        const [a, z] = [f[0], f[f.length - 1]];
        if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
        else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("keydown", onKey, true); if (opener?.isConnected) opener.focus(); };
  }, [opener]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#070b14]/70 p-6 backdrop-blur-[2px]" onMouseDown={() => close.current()}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()} style={{ maxWidth: width }}
        className="rise flex max-h-[88vh] w-full flex-col overflow-hidden rounded-[12px] border border-rule bg-slate shadow-[0_24px_60px_-12px_rgb(0_0_0/0.6)]">
        <div className="flex items-start justify-between gap-4 px-5 pt-4 pb-3">
          <div>
            <h2 className="text-lg font-semibold">{title}</h2>
            {description && <p className="mt-0.5 text-base text-muted">{description}</p>}
          </div>
          <IconButton label="Close" onClick={onClose} className="-mt-1 -mr-2"><X size={16} /></IconButton>
        </div>
        <div className="space-y-4 overflow-y-auto px-5 pb-5">{children}</div>
        {footer && <div className="flex items-center justify-end gap-2 border-t border-rule bg-ink/40 px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

/** Editable list of strings (extensions, start URLs, launch args). */
export function StringList({ values, onChange, placeholder, mono, addLabel = "Add" }: {
  values: string[]; onChange: (v: string[]) => void; placeholder: string; mono?: boolean; addLabel?: string;
}) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const v = draft.trim();
    if (v && !values.includes(v)) onChange([...values, v]);
    setDraft("");
  };
  return (
    <div className="space-y-1.5">
      {values.map((v) => (
        <div key={v} className="group flex items-center gap-2 rounded-[7px] bg-ink/50 py-1 pr-1 pl-2.5">
          <span className={`selectable min-w-0 flex-1 truncate text-base ${mono ? monoCls : ""}`} title={v}>{v}</span>
          <IconButton label={`Remove ${v}`} className="size-6" onClick={() => onChange(values.filter((x) => x !== v))}><X size={13} /></IconButton>
        </div>
      ))}
      <div className="flex gap-2">
        <input className={`${inputCls} ${mono ? monoCls : ""}`} placeholder={placeholder} value={draft} spellCheck={false}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), add())} />
        <Button onClick={add} disabled={!draft.trim()}>{addLabel}</Button>
      </div>
    </div>
  );
}

export const STATUS_LABEL: Record<Status, string> = {
  starting: "Starting", running: "Running", stopping: "Stopping", stopped: "Stopped", error: "Failed to start",
};

export function StatusDot({ status, className = "" }: { status?: Status; className?: string }) {
  const c = status === "running" ? "bg-go shadow-[0_0_0_3px_rgb(85_201_149/0.18)]"
    : status === "starting" || status === "stopping" ? "bg-caution animate-pulse"
    : status === "error" ? "bg-stop" : "bg-faint";
  return <span role="img" className={`inline-block size-2 shrink-0 rounded-full ${c} ${className}`} aria-label={STATUS_LABEL[status ?? "stopped"]} />;
}

export function Kbd({ children, onFoil }: { children: ReactNode; onFoil?: boolean }) {
  return (
    <kbd className={`rounded border px-1 font-sans text-xs font-medium ${onFoil ? "border-foil-ink/20 bg-foil-ink/10 text-foil-ink/70" : "border-rule bg-ink/60 text-muted"}`}>
      {children}
    </kbd>
  );
}

/** A button that opens a small panel under it (a list to pick from, a few options). Closes on Escape, on a
 * click elsewhere, and when `children` calls `close`. */
export function Menu({ trigger, children, align = "left", label, className = "" }: {
  trigger: ReactNode; children: (close: () => void) => ReactNode; align?: "left" | "right"; label: string; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", key, true);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", key, true); };
  }, [open]);
  return (
    <div ref={box} className={`relative ${className}`}>
      <button type="button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center rounded-[7px] text-muted transition-colors hover:text-text">{trigger}</button>
      {open && (
        <div role="menu" className={`rise absolute top-full z-40 mt-1 max-h-[320px] min-w-[190px] overflow-y-auto rounded-[9px] border border-rule bg-raised p-1 shadow-[0_14px_36px_-10px_rgb(0_0_0/0.65)] ${align === "right" ? "right-0" : "left-0"}`}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ onClick, children, hint }: { onClick: () => void; children: ReactNode; hint?: ReactNode }) {
  return (
    <button type="button" role="menuitem" onClick={onClick}
      className="flex w-full items-center justify-between gap-4 rounded-[6px] px-2.5 py-1.5 text-left text-base text-text hover:bg-raised-hi">
      <span className="min-w-0 truncate">{children}</span>
      {hint && <span className="shrink-0 text-sm text-muted">{hint}</span>}
    </button>
  );
}
