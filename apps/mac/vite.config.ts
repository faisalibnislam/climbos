import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The launch and sign-in screen that runs in Tauri's web view (src/ui/). Port 1420 is what tauri.conf.json's devUrl
// points at. The interface itself is the desktop bundle (apps/web, scripts/build-web.mjs), served on climbos:// by the
// app (src-tauri/src/app_scheme.rs); since 1.5.00 there is no background window.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, host: "127.0.0.1" },
  build: {
    outDir: "dist",
    target: "safari18",
    sourcemap: true,
    rollupOptions: { input: { main: resolve(import.meta.dirname, "index.html") } },
  },
});
