// `tauri dev` runs this first: it builds the engine and keeps rebuilding it,
// and serves the UI with Vite on port 1420. Quit the app and run again to pick
// up engine changes; UI changes reload on their own.
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "vite";

// Build the engine once before the app starts it, then keep rebuilding (build-engine.mjs).
spawnSync(process.execPath, ["scripts/build-engine.mjs"], { stdio: "inherit" });
spawn(process.execPath, ["scripts/build-engine.mjs", "--watch"], { stdio: "inherit" });

const ui = await createServer();
await ui.listen();
ui.printUrls();
