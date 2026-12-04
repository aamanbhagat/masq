// Masq's colours for code (theme.css has their values), the badge colours, and the appearance switch.
import { useSyncExternalStore } from "react";
import { isMac } from "../native";
import "./theme.css";
import "./base.css";

/** Theme.swift's `Paint`: each colour as a CSS value that follows the appearance, for inline styles
 *  (`style={{ color: Paint.text2 }}`). */
export const Paint = {
  canvas: "var(--canvas)",
  surface: "var(--surface)",
  raised: "var(--raised)",
  sunken: "var(--sunken)",
  hover: "var(--hover)",
  line: "var(--line)",
  lineStrong: "var(--line-strong)",
  text: "var(--text)",
  text2: "var(--text2)",
  text3: "var(--text3)",
  accent: "var(--accent)",
  accentText: "var(--accent-text)",
  accentSoft: "var(--accent-soft)",
  good: "var(--good)",
  goodSoft: "var(--good-soft)",
  warn: "var(--warn)",
  warnSoft: "var(--warn-soft)",
  bad: "var(--bad)",
  badSoft: "var(--bad-soft)",
  sidebar: "var(--sidebar)",
  sidebarText: "var(--sidebar-text)",
  sidebarMuted: "var(--sidebar-muted)",
  sidebarHover: "var(--sidebar-hover)",
  sidebarActive: "var(--sidebar-active)",
  sidebarLine: "var(--sidebar-line)",
  float: "var(--float)",
} as const;

export type PaintName = keyof typeof Paint;

/** Colours a profile's badge can have, picked by its seed. The same in both appearances. */
export const badges: readonly string[] = ["#5B67F1", "#1FA97A", "#D9822B", "#D6557A", "#2C9BD6", "#8D5BE0", "#C9A227", "#3FA6A0"];

/** The corner radius of buttons, fields and boxes. */
export const corner = 7;

// MARK: Appearance

export type Appearance = "system" | "light" | "dark";
const key = "masq.appearance";
const listeners = new Set<() => void>();

/** What the appearance switch is set to (`@AppStorage("masq.appearance")`, "system" by default). */
export function appearance(): Appearance {
  let v: string | null = null;
  try {
    v = localStorage.getItem(key);
  } catch {
    // storage unavailable: follow the system
  }
  return v === "light" || v === "dark" ? v : "system";
}

/** Puts the chosen appearance on <html> (no attribute = follow the system). */
export function applyAppearance(a: Appearance = appearance()): void {
  const root = document.documentElement;
  if (a === "system") root.removeAttribute("data-appearance");
  else root.setAttribute("data-appearance", a);
}

export function setAppearance(a: Appearance): void {
  try {
    localStorage.setItem(key, a);
  } catch {
    // keep it for this session only
  }
  applyAppearance(a);
  for (const l of listeners) l();
}

/** The appearance switch, as state a view can read and set. */
export function useAppearance(): [Appearance, (a: Appearance) => void] {
  const a = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      const onStorage = (e: StorageEvent) => {
        if (e.key === key) {
          applyAppearance();
          l();
        }
      };
      window.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(l);
        window.removeEventListener("storage", onStorage);
      };
    },
    appearance,
    appearance,
  );
  return [a, setAppearance];
}

/** Call once before the first draw: the chosen appearance, and `.mac` on <html> on a Mac. */
export function installChrome(): void {
  applyAppearance();
  document.documentElement.classList.toggle("mac", isMac);
}
