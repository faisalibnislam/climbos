import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * Modules the background window replaces (stage 5): the Common Crawl rank file reads a large index with
 * node:fs streams, so the window gets the same names with the store off (src/window/shims/cc-ranks.ts).
 */
function windowShims(): Plugin {
  const ranks = resolve(import.meta.dirname, "src/window/shims/cc-ranks.ts");
  return {
    name: "climbos-window-shims",
    enforce: "pre",
    resolveId(source, importer) {
      if (source === "./cc-ranks" && importer && /[\\/]packages[\\/]seo[\\/]src[\\/]/.test(importer)) return ranks;
      return null;
    },
  };
}

// The UI that runs in Tauri's web view. Port 1420 is what tauri.conf.json's devUrl points at.
// Two pages: the main window (index.html) and the hidden background window (background.html,
// src/window/: the database, sync, sign-in and jobs, docs/mac-architecture-plan.md stage 3).
export default defineConfig({
  plugins: [windowShims(), react(), tailwindcss()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, host: "127.0.0.1" },
  // PGlite loads its WebAssembly and data files from beside itself.
  optimizeDeps: { exclude: ["@electric-sql/pglite"] },
  worker: { format: "es" },
  build: {
    outDir: "dist",
    target: "safari18",
    sourcemap: true,
    rollupOptions: { input: { main: resolve(import.meta.dirname, "index.html"), background: resolve(import.meta.dirname, "background.html"), "data-check": resolve(import.meta.dirname, "data-check.html") } },
  },
});
