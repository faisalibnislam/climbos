// Bundles the engine (src/engine/main.ts and the packages it imports) into one
// file that the Tauri shell runs with Node. `--watch` rebuilds on change.
import { context, build } from "esbuild";

const options = {
  entryPoints: ["src/engine/main.ts"],
  outfile: "dist-engine/main.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: true,
  // Lets bundled CommonJS dependencies call require().
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: "info",
};

if (process.argv.includes("--watch")) {
  const ctx = await context(options);
  await ctx.watch();
} else {
  await build(options);
}
