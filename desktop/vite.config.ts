import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri serves the built page from dist/; `npm run dev` serves it on a fixed port for `tauri dev`.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    proxy: {
      "/healthz": "http://127.0.0.1:35200",
      "/ws": { target: "ws://127.0.0.1:35200", ws: true },
    },
  },
  build: { target: "es2022", outDir: "dist", emptyOutDir: true },
});
