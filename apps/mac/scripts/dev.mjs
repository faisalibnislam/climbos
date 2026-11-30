// `tauri dev` runs this first: it builds the engine and keeps rebuilding it,
// and serves the UI with Vite on port 1420. Quit the app and run again to pick
// up engine changes; UI changes reload on their own.
import { context } from "esbuild";
import { createServer } from "vite";

const engine = await context({
  entryPoints: ["src/engine/main.ts"],
  outfile: "dist-engine/main.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: true,
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: "info",
});
await engine.rebuild();
await engine.watch();

const ui = await createServer();
await ui.listen();
ui.printUrls();
