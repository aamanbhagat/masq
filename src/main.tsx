import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";

const start = () => ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// `npm run dev` opened in an ordinary browser has no Rust core to talk to: use the stand-in (devmock.ts).
if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) import("./devmock").then(start);
else start();
