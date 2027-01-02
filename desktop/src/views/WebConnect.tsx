// Web Mode entry UI: token gate (shown only when connecting to `masq-core --web` without a valid token)
// and the sidebar "Watch Live" button that opens the live browser desktop (noVNC) on Codespaces / localhost.
import { useEffect, useState, type FormEvent } from "react";
import { createApp, type AppModel } from "../app/AppModel";
import {
  clearWebToken,
  saveWebToken,
  webMode,
  WebSocketBackend,
} from "../backend";
import { openUrl } from "../native";
import { useStore } from "../store";
import { BrandMark, Button, ErrorBoundary, Icon, Input, Paint, hexColor } from "../ui";
import { AppContext, useApp } from "./context";
import { MainWindow } from "./MainWindow";
import "./WebConnect.css";

interface WebShellProps {
  initialToken?: string;
}

export function WebShell({ initialToken }: WebShellProps) {
  const [token, setToken] = useState(initialToken ?? "");
  const [draft, setDraft] = useState(initialToken ?? "");
  const [error, setError] = useState<string | undefined>();
  const [connecting, setConnecting] = useState(Boolean(initialToken));
  const [connState, setConnState] = useState<"connected" | "reconnecting">("connected");
  const [app, setApp] = useState<AppModel | undefined>();

  useEffect(() => {
    if (!token) {
      setApp(undefined);
      setConnecting(false);
      return;
    }

    let cancelled = false;
    setConnecting(true);
    setError(undefined);

    const backend = new WebSocketBackend(token, {
      onAuthFailed: (why) => {
        if (cancelled) return;
        clearWebToken();
        setApp(undefined);
        setToken("");
        setError(why || "That access token wasn't accepted.");
      },
    });

    const unsub = backend.onEvent((e) => {
      if (e.name !== "web-connection" || cancelled) return;
      if (e.payload === "reconnecting") setConnState("reconnecting");
      else if (e.payload === "connected") setConnState("connected");
    });

    backend
      .waitReady()
      .then(() => {
        if (cancelled) {
          unsub();
          backend.dispose();
          return;
        }
        saveWebToken(token);
        const created = createApp(backend);
        setApp(created);
        setConnecting(false);
        setConnState("connected");
        void created.start();
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setApp(undefined);
        setToken("");
        setConnecting(false);
        setError(
          e instanceof Error
            ? e.message
            : "Couldn't connect to masq-core --web. Make sure the server is running and try again.",
        );
      });

    return () => {
      cancelled = true;
      unsub();
      backend.dispose();
    };
  }, [token]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned) {
      setError("Paste the access token printed by masq-core --web.");
      return;
    }
    setToken(cleaned);
  };

  if (app) {
    return (
      <ErrorBoundary>
        <AppContext.Provider value={app}>
          <MainWindow />
          {connState === "reconnecting" && (
            <div className="m-web-banner" role="status">
              Reconnecting to Masq…
            </div>
          )}
        </AppContext.Provider>
      </ErrorBoundary>
    );
  }

  return (
    <div className="m-web-gate">
      <div className="m-web-card">
        <div className="m-web-head">
          <BrandMark />
          <div>
            <div className="m-web-title">Masq Web</div>
          </div>
        </div>
        <p className="m-web-sub">
          {connecting
            ? "Connecting to your Masq core…"
            : "Paste the access token from the Codespace or terminal where masq-core --web is running."}
        </p>
        <form className="m-web-form" onSubmit={submit}>
          <Input
            type="password"
            value={draft}
            onChange={setDraft}
            placeholder="Access token"
            autoFocus
            disabled={connecting}
          />
          {error && <div className="m-web-error">{error}</div>}
          <div className="m-web-actions">
            <Button kind="primary" type="submit" disabled={connecting}>
              {connecting ? "Connecting…" : "Connect"}
            </Button>
            {webMode.vncUrl && (
              <a className="m-web-vnc" href={webMode.vncUrl} target="_blank" rel="noopener noreferrer">
                Open Live Browsers
              </a>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}

const liveDot = hexColor("#40CB8E");

/** Sidebar button shown only in Web Mode to open the live virtual desktop (noVNC). */
export function WebWatchButton() {
  useStore();
  const model = useApp();
  if (!webMode.active || !webMode.vncUrl) return null;
  const running = model.runningIds.size;
  return (
    <button
      type="button"
      className="m-web-watch"
      title="Open the live browser desktop (noVNC) to watch and interact with running profiles"
      onClick={() => void openUrl(webMode.vncUrl!)}
    >
      <span className="m-web-watch-dot" style={{ background: running > 0 ? liveDot : Paint.sidebarMuted }} />
      <Icon name="eye" size={14} />
      <span className="m-web-watch-label">Watch Live</span>
      {running > 0 && <span className="m-web-watch-count">{running}</span>}
    </button>
  );
}
