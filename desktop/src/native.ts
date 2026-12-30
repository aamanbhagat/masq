// What the app needs from the computer it runs on: file dialogs, the file manager, the clipboard,
// notifications, the window. In a plain browser (screens drawn for review) each does nothing harmful.
import { inTauri } from "./backend";

export const platform: "mac" | "windows" | "linux" = /Mac/i.test(navigator.userAgent)
  ? "mac"
  : /Win/i.test(navigator.userAgent)
    ? "windows"
    : "linux";
export const isMac = platform === "mac";

/** The key that goes with a letter for a command: ⌘ on a Mac, Ctrl elsewhere. */
export function isCommandKey(e: KeyboardEvent | React.KeyboardEvent): boolean {
  return isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/** How a shortcut is written in a tooltip or menu: "⌘S" on a Mac, "Ctrl+S" elsewhere. `shift` adds Shift. */
export function shortcut(key: string, shift = false): string {
  const k = key.length === 1 ? key.toUpperCase() : key;
  return isMac ? `${shift ? "⇧" : ""}⌘${k === "Backspace" ? "⌫" : k}` : `Ctrl+${shift ? "Shift+" : ""}${k}`;
}

/** Where deleted things go, by this system's name for it. */
export const trashName = platform === "windows" ? "Recycle Bin" : "Trash";

/** The free part of the screen Masq's window is on (without the menu bar and Dock, or the taskbar), in screen
 *  points from the main screen's top left: where Arrange Windows lays the profile windows out. */
export function screenArea(): { left: number; top: number; width: number; height: number } {
  const s = window.screen as Screen & { availLeft?: number; availTop?: number };
  return { left: Math.round(s.availLeft ?? 0), top: Math.round(s.availTop ?? 0), width: Math.round(s.availWidth), height: Math.round(s.availHeight) };
}

/** The file manager's name, for "Show in Finder" and the like. */
export const fileManager = isMac ? "Finder" : platform === "windows" ? "File Explorer" : "Files";

export interface FileFilter {
  name: string;
  extensions: string[];
}

/** Asks for a file (or a folder with `directory`). Null when cancelled. */
export async function chooseFile(opts: { title?: string; filters?: FileFilter[]; directory?: boolean; defaultPath?: string } = {}): Promise<string | null> {
  if (!inTauri) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const got = await open({ title: opts.title, filters: opts.filters, directory: opts.directory, defaultPath: opts.defaultPath, multiple: false });
  return typeof got === "string" ? got : null;
}

/** Asks for several files. Empty when cancelled. */
export async function chooseFiles(opts: { title?: string; filters?: FileFilter[] } = {}): Promise<string[]> {
  if (!inTauri) return [];
  const { open } = await import("@tauri-apps/plugin-dialog");
  const got = await open({ title: opts.title, filters: opts.filters, multiple: true });
  return Array.isArray(got) ? got : typeof got === "string" ? [got] : [];
}

/** Stand-in answers for the screens drawn in a plain browser (mock.ts sets them, to draw what comes after a
 *  dialog). Never set in the app, where Tauri's dialogs answer. */
export const browserDialogs: { savePath?: (defaultPath?: string) => string | null } = {};

/** Asks where to save. Null when cancelled. */
export async function chooseSaveFile(opts: { title?: string; defaultPath?: string; filters?: FileFilter[] } = {}): Promise<string | null> {
  if (!inTauri) return browserDialogs.savePath?.(opts.defaultPath) ?? null;
  const { save } = await import("@tauri-apps/plugin-dialog");
  return (await save({ title: opts.title, defaultPath: opts.defaultPath, filters: opts.filters })) ?? null;
}

/** Shows the file selected in the file manager. */
export async function revealFile(path: string): Promise<void> {
  if (!inTauri) return;
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path);
}

/** Opens a file in the app the computer uses for it. */
export async function openFile(path: string): Promise<void> {
  if (!inTauri) return;
  const { openPath } = await import("@tauri-apps/plugin-opener");
  await openPath(path);
}

export async function openUrl(url: string): Promise<void> {
  if (!inTauri) {
    window.open(url, "_blank", "noopener");
    return;
  }
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}

export async function copyText(text: string): Promise<void> {
  if (inTauri) {
    const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
    await writeText(text);
  } else {
    if (!navigator.clipboard) throw new Error("The clipboard can't be used here.");
    await navigator.clipboard.writeText(text);
  }
}

/** The clipboard's text ("" when it holds none). Throws when it can't be read, for the caller to say so. */
export async function readClipboard(): Promise<string> {
  if (inTauri) {
    const { readText } = await import("@tauri-apps/plugin-clipboard-manager");
    try {
      return (await readText()) ?? "";
    } catch (e) {
      // The plugin says so when the clipboard holds no text (a picture, nothing): that's no failure.
      if (/empty|not available|no text|format/i.test(String(e))) return "";
      throw e;
    }
  }
  if (!navigator.clipboard) throw new Error("The clipboard can't be used here.");
  return (await navigator.clipboard.readText()) ?? "";
}

/** Whether Masq's window is the one in front. */
export async function windowIsActive(): Promise<boolean> {
  if (!inTauri) return document.hasFocus();
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow().isFocused();
}

/** A system notification, with the Dock or taskbar icon asking for attention when Masq is behind other windows. */
export async function notify(title: string, body: string): Promise<void> {
  if (!inTauri) return;
  const n = await import("@tauri-apps/plugin-notification");
  let granted = await n.isPermissionGranted();
  if (!granted) granted = (await n.requestPermission()) === "granted";
  if (granted) n.sendNotification({ title, body });
  const { getCurrentWindow, UserAttentionType } = await import("@tauri-apps/api/window");
  await getCurrentWindow().requestUserAttention(UserAttentionType.Informational);
}

/** Whether the system's own menu belongs at this place: over a text field (its Cut, Copy and Paste) or over text
 *  that is selected (its Copy). Anywhere else the webview offers what a browser page has — Reload, Back — and a
 *  reload would start the app over and drop every unsaved edit. */
function wantsSystemMenu(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) return !["checkbox", "radio", "button", "submit", "range", "color", "file"].includes(target.type);
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  const picked = window.getSelection();
  return picked !== null && !picked.isCollapsed && target instanceof Node && picked.containsNode(target, true);
}

/** In the app (not in a plain browser, nor while it is being developed, where Inspect is wanted). */
const guarded = inTauri && !(import.meta as { env?: { DEV?: boolean } }).env?.DEV;

/** For a right-click nothing of Masq's answers: keeps the webview's own menu away, except where `wantsSystemMenu`. */
export function quietMenu(e: { target: EventTarget | null; preventDefault: () => void }): void {
  if (guarded && !wantsSystemMenu(e.target)) e.preventDefault();
}

/** Keeps the window from acting as a browser page would. Call once at the start. Reload keys are in
 *  views/Commands.ts, with the other keys; on Windows the shell's `browserAcceleratorKeys: false` turns off the rest. */
export function guardWebview(): void {
  if (!guarded) return;
  // A right-click Masq has no menu for. (One of Masq's own menus has prevented the default already.)
  window.addEventListener("contextmenu", (e) => {
    if (!e.defaultPrevented) quietMenu(e);
  });
  // A file dropped on the window would be opened in place of the app.
  const refuseFiles = (e: DragEvent) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "none";
  };
  window.addEventListener("dragover", refuseFiles, true);
  window.addEventListener("drop", refuseFiles, true);
}

/** Call when a click on a row opens a page in its place. A double click is then one opening: its second click,
 *  which would land on whatever the new page put under the pointer (and change it), is dropped. */
export function swallowSecondClick(): void {
  const drop = (e: MouseEvent) => {
    if (e.detail < 2) return;
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener("click", drop, true);
  setTimeout(() => window.removeEventListener("click", drop, true), 500);
}

/** Asks before the window closes: `shouldClose` gets what to run to close it after all, and says whether to close now. */
export async function guardClose(shouldClose: (closeAnyway: () => void) => boolean): Promise<void> {
  if (!inTauri) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const w = getCurrentWindow();
  await w.onCloseRequested((e) => {
    if (!shouldClose(() => void w.destroy())) e.preventDefault();
  });
}

/** Ends the app (the shell closes the core first, so browsers save their tabs). */
export async function quitApp(): Promise<void> {
  if (!inTauri) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().destroy();
}

export interface AppUpdateInfo {
  supported: boolean;
  available: boolean;
  currentVersion: string;
  version?: string;
  date?: string;
  body?: string;
  error?: string;
  install?: (onProgress: (downloaded: number, total?: number) => void) => Promise<void>;
}

/** Checks GitHub Releases via tauri-plugin-updater. Safe to call in plain browsers or before pubkey setup. */
export async function checkAppUpdate(): Promise<AppUpdateInfo> {
  if (!inTauri) {
    return {
      supported: false,
      available: false,
      currentVersion: "dev",
      error: "In-app updates work in installed desktop builds.",
    };
  }
  const { getVersion } = await import("@tauri-apps/api/app");
  const currentVersion = await getVersion().catch(() => "");
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check();
    if (!update) {
      return { supported: true, available: false, currentVersion };
    }
    return {
      supported: true,
      available: true,
      currentVersion: update.currentVersion,
      version: update.version,
      date: update.date,
      body: update.body,
      install: async (onProgress) => {
        let downloaded = 0;
        let total: number | undefined;
        await update.downloadAndInstall((ev) => {
          if (ev.event === "Started") {
            total = ev.data.contentLength;
            onProgress(0, total);
          } else if (ev.event === "Progress") {
            downloaded += ev.data.chunkLength;
            onProgress(downloaded, total);
          } else if (ev.event === "Finished") {
            onProgress(downloaded, total ?? downloaded);
          }
        });
        const { relaunch } = await import("@tauri-apps/plugin-process");
        await relaunch();
      },
    };
  } catch (e) {
    const msg = String(e ?? "");
    const unconfigured = /pubkey|public key|signature|missing|empty/i.test(msg);
    return {
      supported: !unconfigured,
      available: false,
      currentVersion,
      error: unconfigured
        ? "App auto-updater isn't enabled yet: add your minisign public key to tauri.conf.json and TAURI_SIGNING_PRIVATE_KEY in GitHub Secrets."
        : msg,
    };
  }
}
