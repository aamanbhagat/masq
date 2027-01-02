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

export interface WebModeInfo {
  ok: boolean;
  mode: "web";
  version?: string;
  has_ui?: boolean;
  vnc_url?: string | null;
}

const WEB_TOKEN_KEY = "masq_web_token";

/** Mutable state describing whether this tab is connected to `masq-core --web`. */
export const webMode: { active: boolean; vncUrl?: string } = { active: false };

/** Reads `#token=<secret>` from the URL fragment (if present), stores it in sessionStorage, and strips it from the bar. */
export function extractHashToken(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const raw = window.location.hash.replace(/^#/, "");
  if (!raw) return undefined;
  const params = new URLSearchParams(raw);
  const tok = params.get("token")?.trim();
  if (!tok) return undefined;
  try {
    sessionStorage.setItem(WEB_TOKEN_KEY, tok);
  } catch {
    // ignore storage failures (private browsing)
  }
  params.delete("token");
  const nextHash = params.toString();
  const nextUrl = `${window.location.pathname}${window.location.search}${nextHash ? `#${nextHash}` : ""}`;
  window.history.replaceState(null, "", nextUrl);
  return tok;
}

export function savedWebToken(): string | undefined {
  try {
    return sessionStorage.getItem(WEB_TOKEN_KEY)?.trim() || undefined;
  } catch {
    return undefined;
  }
}

export function saveWebToken(token: string): void {
  try {
    if (token.trim()) sessionStorage.setItem(WEB_TOKEN_KEY, token.trim());
    else sessionStorage.removeItem(WEB_TOKEN_KEY);
  } catch {
    // ignore storage failures
  }
}

export function clearWebToken(): void {
  try {
    sessionStorage.removeItem(WEB_TOKEN_KEY);
  } catch {
    // ignore storage failures
  }
}

/** Resolves the noVNC live-browser URL from server config, Codespaces hostname, or localhost. */
export function resolveVncUrl(serverVncUrl?: string | null): string | undefined {
  if (serverVncUrl && serverVncUrl.trim()) return serverVncUrl.trim();
  if (typeof window === "undefined") return undefined;
  const host = window.location.hostname;
  const cs = host.match(/^(.+)-\d+\.(app\.github\.dev|githubpreview\.dev)$/);
  if (cs) return `https://${cs[1]}-6080.${cs[2]}/`;
  if (host === "localhost" || host === "127.0.0.1") return "http://localhost:6080/";
  return undefined;
}

/** Returns the Web Mode config injected directly into `index.html` by `masq-core --web`, if present. */
export function injectedWebMode(): WebModeInfo | null {
  if (typeof window === "undefined" || inTauri) return null;
  const info = (window as { __MASQ_WEB__?: WebModeInfo }).__MASQ_WEB__;
  if (info && info.mode === "web" && info.ok === true) return info;
  return null;
}

/** True only when `?mock=1` is explicitly passed in the query string. */
export function isExplicitMock(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("mock") === "1";
}

/** Probes `/healthz` on the current origin to check if `masq-core --web` is serving this page. */
export async function probeWebMode(): Promise<WebModeInfo | null> {
  if (typeof window === "undefined" || inTauri) return null;
  const injected = injectedWebMode();
  if (injected) return injected;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch("/healthz", { cache: "no-store", credentials: "same-origin", signal: ctrl.signal });
    if (!res.ok) return null;
    const ctype = res.headers.get("content-type") ?? "";
    if (!ctype.includes("application/json")) return null;
    const data = await res.json();
    if (data && data.mode === "web" && data.ok === true) return data as WebModeInfo;
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface PendingCall {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
}

/** Talks to `masq-core --web` over `/ws` using the exact same JSON RPC and event protocol as stdio mode. */
export class WebSocketBackend implements Backend {
  private ws?: WebSocket;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private handlers = new Set<(e: CoreEvent) => void>();
  private readyPromise?: Promise<void>;
  private authedOnce = false;
  private disposed = false;
  private retryDelay = 1000;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private token: string;
  private onAuthFailed?: (message: string) => void;

  constructor(token: string, opts: { onAuthFailed?: (message: string) => void } = {}) {
    this.token = token.trim();
    this.onAuthFailed = opts.onAuthFailed;
    this.readyPromise = this.connect();
  }

  private wsUrl(): string {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}/ws`;
  }

  private emit(e: CoreEvent): void {
    for (const h of this.handlers) {
      try {
        h(e);
      } catch {
        // Keep other listeners running if one throws.
      }
    }
  }

  private failAll(message: string): void {
    for (const [, p] of this.pending) p.reject(new CoreError(message));
    this.pending.clear();
  }

  private connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.disposed) {
        reject(new CoreError("Connection closed."));
        return;
      }
      let settled = false;
      const ws = new WebSocket(this.wsUrl());
      this.ws = ws;

      ws.addEventListener("open", () => {
        ws.send(JSON.stringify({ type: "auth", token: this.token }));
      });

      ws.addEventListener("message", (ev) => {
        let msg: any;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (typeof msg.id === "number") {
          const p = this.pending.get(msg.id);
          if (!p) return;
          this.pending.delete(msg.id);
          if (msg.ok) p.resolve(msg.result);
          else p.reject(new CoreError(typeof msg.error === "string" ? msg.error : "Request failed."));
          return;
        }
        if (typeof msg.event === "string") {
          if (msg.event === "auth-ok") {
            this.authedOnce = true;
            this.retryDelay = 1000;
            if (msg.payload?.vnc_url) webMode.vncUrl = resolveVncUrl(msg.payload.vnc_url);
            if (!settled) {
              settled = true;
              resolve();
            }
            this.emit({ name: "web-connection", payload: "connected" });
            return;
          }
          if (msg.event === "auth-error") {
            const why = typeof msg.payload === "string" ? msg.payload : "Invalid access token.";
            if (!settled) {
              settled = true;
              reject(new CoreError(why));
            }
            this.disposed = true;
            this.emit({ name: "web-connection", payload: "auth-failed" });
            this.onAuthFailed?.(why);
            ws.close();
            return;
          }
          this.emit({ name: msg.event, payload: msg.payload });
        }
      });

      ws.addEventListener("close", () => {
        if (this.ws !== ws) return;
        this.ws = undefined;
        if (!settled) {
          settled = true;
          reject(new CoreError("Couldn't connect to Masq."));
        }
        this.failAll("Lost connection to Masq. Reconnecting…");
        if (!this.disposed && this.authedOnce) {
          this.emit({ name: "web-connection", payload: "reconnecting" });
          const delay = this.retryDelay;
          this.retryDelay = Math.min(this.retryDelay * 2, 8000);
          this.retryTimer = setTimeout(() => {
            if (!this.disposed) this.readyPromise = this.connect();
          }, delay);
        }
      });

      ws.addEventListener("error", () => {
        // Close handler handles rejection and reconnection.
      });
    });
  }

  /** Resolves once the initial open+auth handshake finishes. */
  async waitReady(): Promise<void> {
    if (this.readyPromise) await this.readyPromise;
  }

  async call(method: string, params: Record<string, unknown> = {}): Promise<any> {
    if (this.disposed) throw new CoreError("Disconnected from Masq.");
    if (this.readyPromise) await this.readyPromise;
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      throw new CoreError("Not connected to Masq.");
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        this.pending.delete(id);
        reject(new CoreError(e instanceof Error ? e.message : String(e)));
      }
    });
  }

  onEvent(handler: (e: CoreEvent) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  dispose(): void {
    this.disposed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.failAll("Disconnected from Masq.");
    this.ws?.close();
    this.ws = undefined;
  }
}
