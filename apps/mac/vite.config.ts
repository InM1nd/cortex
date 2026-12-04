import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Two pages: the main workspace and the frameless capture spotlight (tauri.conf.json `capture`).
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: {
    // WKWebView on macOS 13+.
    target: "safari16",
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: { main: "index.html", capture: "capture.html" },
    },
  },
});
