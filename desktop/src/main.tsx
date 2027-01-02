// The page's entry (MasqApp.swift's MasqApp and Launch): the app's state over the core, run by the Tauri shell, and the
// main window. In a plain browser (screens drawn for review) a stand-in core answers with made-up data (mock.ts), and
// `#screen=<name>` in the address sets up one of the named screens.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { createApp } from "./app/AppModel";
import {
  TauriBackend,
  extractHashToken,
  inTauri,
  injectedWebMode,
  isExplicitMock,
  probeWebMode,
  resolveVncUrl,
  savedWebToken,
  webMode,
} from "./backend";
import { guardClose, guardWebview } from "./native";
import { Button, EmptyState, ErrorBoundary, installChrome } from "./ui";
import { AppContext } from "./views/context";
import { MainWindow } from "./views/MainWindow";
import { WebShell } from "./views/WebConnect";
import { MockBackend, applyScreen, hasScreenParam, screenName } from "./mock";

installChrome();
guardWebview();
const root = createRoot(document.getElementById("root")!);

/** Why the core couldn't start, as the shell tells it; undefined when it is running. */
async function coreFailure(): Promise<string | undefined> {
  try {
    const got = await invoke<string | null>("core_failure");
    return typeof got === "string" ? got : undefined;
  } catch {
    return undefined;
  }
}

async function launch(): Promise<void> {
  if (inTauri) {
    const failure = await coreFailure();
    if (failure !== undefined) {
      root.render(
        <div className="m-cant-start">
          <div>
            <EmptyState symbol="exclamationmark.triangle" title="Masq can't start" text={failure} />
          </div>
        </div>,
      );
      return;
    }
    const app = createApp(new TauriBackend());
    void guardClose((closeAnyway) => app.shouldClose(closeAnyway));
    root.render(
      <StrictMode>
        <ErrorBoundary>
          <AppContext.Provider value={app}>
            <MainWindow />
          </AppContext.Provider>
        </ErrorBoundary>
      </StrictMode>,
    );
    void app.start();
    return;
  }

  if (!hasScreenParam() && !isExplicitMock()) {
    const webInfo = injectedWebMode() ?? (await probeWebMode());
    if (webInfo) {
      webMode.active = true;
      webMode.vncUrl = resolveVncUrl(webInfo.vnc_url);
      const initialToken = extractHashToken() ?? savedWebToken();
      root.render(
        <StrictMode>
          <WebShell initialToken={initialToken} />
        </StrictMode>,
      );
      return;
    }
    if ((import.meta as { env?: { PROD?: boolean } }).env?.PROD) {
      root.render(
        <div className="m-cant-start">
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 16 }}>
            <EmptyState
              symbol="exclamationmark.triangle"
              title="Masq Web can't reach masq-core"
              text="Start the server with `bash scripts/start-codespace.sh` (or `masq-core --web`), then reload this page. Fake/mock profiles are disabled in production builds."
            />
            <Button kind="primary" onClick={() => location.reload()}>
              Retry
            </Button>
          </div>
        </div>,
      );
      return;
    }
  }

  const screen = screenName();
  const app = createApp(new MockBackend(screen));
  root.render(
    <StrictMode>
      <ErrorBoundary>
        <AppContext.Provider value={app}>
          <MainWindow />
        </AppContext.Provider>
      </ErrorBoundary>
    </StrictMode>,
  );
  await app.start();
  await applyScreen(app, screen);
  // Another screen is another start, as each of MasqShots's screens was.
  window.addEventListener("hashchange", () => location.reload());
}

void launch();
