// What answers the app's requests: the core process, through the Tauri shell, or a stand-in in a plain browser.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** Something the core announced on its own: a browser changed state, a run moved on. */
export interface CoreEvent {
  name: string;
  payload: any;
}

export class CoreError extends Error {}

export interface Backend {
  call(method: string, params?: Record<string, unknown>): Promise<any>;
  /** Everything the core announces, in order. Returns a function that stops listening. */
  onEvent(handler: (e: CoreEvent) => void): () => void;
}

export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** The core, run by the shell as a child process. The shell sends `core-event` for each event line,
 *  and `core-exit` (as an event named so, with why as its payload) when the process ends by itself. */
export class TauriBackend implements Backend {
  async call(method: string, params: Record<string, unknown> = {}): Promise<any> {
    try {
      return await invoke("core_call", { method, params });
    } catch (e) {
      throw new CoreError(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
    }
  }

  onEvent(handler: (e: CoreEvent) => void): () => void {
    let stop: (() => void) | undefined;
    let stopped = false;
    listen<{ event: string; payload: any }>("core-event", (e) => handler({ name: e.payload.event, payload: e.payload.payload })).then((un) => {
      if (stopped) return un();
      stop = un;
      // The core may have ended before this was listening (another Masq has the data, say): its end is asked
      // for once, so it is never missed. Told twice does no harm.
      void invoke<string | null>("core_failure").then(
        (why) => {
          if (typeof why === "string" && !stopped) handler({ name: "core-exit", payload: why });
        },
        () => undefined,
      );
    });
    return () => {
      stopped = true;
      stop?.();
    };
  }
}
