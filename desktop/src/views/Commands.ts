// The menu bar's commands of MasqApp.swift (MasqCommands) as keyboard shortcuts of the main window. The commands
// without a shortcut there (Create Several Profiles…, Revert Changes, Stop, Clone, …) are on the pages' own buttons
// and menus. On a Mac the standard Edit menu (Cut, Copy, Paste, Undo in text fields) comes from the shell's own
// menu; here only what Masq does differently: Undo and Redo of a flow, and Copy, Paste and Select All of steps,
// while no text field has the keyboard.
import { useEffect } from "react";
import type { AppModel } from "../app/AppModel";
import { inTauri } from "../backend";
import { isCommandKey } from "../native";
import { textIsFocused } from "../ui";

/** The letter a shortcut is typed with, whatever the keyboard layout writes for it. */
function letter(e: KeyboardEvent): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  if (e.code.startsWith("Key")) return e.code.slice(3).toLowerCase();
  return e.key;
}

/** The keys a browser reloads its page with. The window is the app, not a page: a reload would start it over and
 *  drop every unsaved edit. */
function reloads(e: KeyboardEvent): boolean {
  return e.key === "F5" || (isCommandKey(e) && !e.altKey && letter(e) === "r");
}

/** Acts on a key press the way the menu bar's command for it did. Says whether it took the key. */
export function handleCommand(app: AppModel, e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.isComposing || e.altKey || !isCommandKey(e)) return false;
  // A sheet or a question over the window has the keyboard: its own Return and Escape are all that count.
  // The setup screen covers the window: nothing behind it is there to act on.
  if (document.querySelector(".m-modal-layer") || app.firstSetup !== undefined) return false;
  const flows = app.flows;
  /** A flow's or scraper's editor is in front, with no sheet over it. */
  const flowOpen = app.inAutomations && flows.draft !== undefined && app.sheet === undefined && flows.sheet === undefined;
  /** A phone's live screen (beside the steps while recording on it) has the keyboard: its keys go to the phone, so
   *  ⌘Z, ⌘C, ⌘V, ⌘A, ⌘D and ⌘⌫ (Ctrl off a Mac) mustn't also undo, paste, duplicate or delete steps. */
  const inLiveScreen = e.target instanceof Element && e.target.closest(".ph-device, .cl-stage-control") !== null;
  /** A flow is open and no text is being typed, so Undo and Redo mean the flow's. */
  const flowActive = flowOpen && !textIsFocused() && !inLiveScreen;
  /** The step list is what Copy, Paste and Select All act on. */
  const stepsActive = flowActive && flows.tab === "steps";
  const shift = e.shiftKey;
  // Held down, a key repeats: one New Profile, one Save and one Launch for one press, not one per repeat.
  if (e.repeat && ["n", "s", "l"].includes(letter(e))) return true;

  switch (letter(e)) {
    case "n": // New Profile, New Flow
      if (shift) flows.createFlow();
      else app.createProfile();
      return true;
    case "s": // Save
      if (shift) return false;
      void app.saveCurrent();
      return true;
    case "z": // Undo, Redo: the flow's, or else the text field's own
      if (!flowActive) return false;
      if (shift) flows.redo();
      else flows.undo();
      return true;
    case "c": // Copy: the steps, unless some text is selected (a run's log, a notice), which is then what is meant
      if (shift || !stepsActive || !(window.getSelection()?.isCollapsed ?? true)) return false;
      flows.copySteps();
      return true;
    case "v": // Paste
      if (shift || !stepsActive) return false;
      void flows.pasteSteps();
      return true;
    case "a": // Select All
      if (shift || !stepsActive) return false;
      flows.selectAll();
      return true;
    case "f": // Find Profiles
      if (shift) return false;
      // From a page without the profile list's search field (Automations, Settings, Proxies, Phones, Cloud
      // Browsers), All Profiles is shown with it.
      if (app.inAutomations || app.settingsInFront || app.inProxies || app.inPhones || app.inCloud || app.open !== undefined) {
        app.show(app.inAutomations || app.settingsInFront || app.inProxies || app.inPhones || app.inCloud ? { kind: "all" } : app.sidebar);
      }
      app.searching = true;
      return true;
    case "l": { // Launch (or Save and Launch): the open profile, or else the ticked rows
      if (!shift) return false;
      const ids = app.targets;
      if (app.open !== undefined) void app.launchSelected();
      else void app.launch(ids.filter((id) => !app.isActive(id)));
      return true;
    }
    case "r": // Run…, Step Through…: as the toolbar allows. The key is taken either way, so it never reloads the page.
      if (flowOpen && flows.canRun) flows.openRun(shift ? { stepMode: true } : {});
      return true;
    case "d": // Duplicate Step: of the step list, with no text being typed. The key is taken either way.
      if (shift) return false;
      if (stepsActive) flows.duplicateSteps(flows.selected);
      return true;
    case "Backspace": // Delete Step. Typed in a text field it stays the field's own (delete to the start of the line).
      if (shift || textIsFocused() || inLiveScreen) return false;
      if (flowOpen && flows.tab === "steps") flows.deleteSteps(flows.selected);
      return true;
    default:
      return false;
  }
}

/** The menu bar's shortcuts, for as long as the window is drawn. */
export function useCommands(app: AppModel): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (handleCommand(app, e)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    // Taken on the way down, before a sheet or a menu can keep the key to itself: it is Run where that applies,
    // and never a reload.
    const onReload = (e: KeyboardEvent) => {
      if (!inTauri || !reloads(e)) return;
      e.preventDefault();
      // A cloud browser's screen being used takes the key itself: there it is the remote page's reload.
      if (e.target instanceof Element && e.target.closest(".cl-stage-control")) return;
      if (handleCommand(app, e)) e.stopPropagation();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keydown", onReload, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keydown", onReload, true);
    };
  }, [app]);
}
