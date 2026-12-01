// Bundles the engine (src/engine/main.ts, plus the worker and packages it
// imports) into dist-engine/main.mjs, which the Tauri shell runs with Node
// (and src/engine/window-main.ts into window-main.mjs for CLIMBOS_RUNTIME=window).
// Packages that load files from beside themselves (PGlite's WebAssembly,
// DuckDB's native binary) aren't bundled; they're copied into
// dist-engine/node_modules. `--watch` rebuilds on change.
import { cpSync, existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { context, build } from "esbuild";
import { authUrl } from "./auth-config.mjs";
import { appVersion, sentryDsn, sentryEnvironment, sentryRelease } from "./error-tracking-config.mjs";

const options = {
  // window-main.mjs: the engine when the background window owns the data (CLIMBOS_RUNTIME=window, stage 3).
  entryPoints: { main: "src/engine/main.ts", "window-main": "src/engine/window-main.ts" },
  outdir: "dist-engine",
  outExtension: { ".js": ".mjs" },
  // The two entries share most of their code (chunks), so the app doesn't carry it twice.
  splitting: true,
  chunkNames: "[name]-[hash]",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: true,
  // Lets bundled CommonJS dependencies call require().
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: "info",
  // Error tracking (src/engine/error-tracking.ts): off when the DSN is empty.
  define: {
    __CLIMBOS_SENTRY_DSN__: JSON.stringify(sentryDsn()),
    __CLIMBOS_SENTRY_ENVIRONMENT__: JSON.stringify(sentryEnvironment()),
    __CLIMBOS_SENTRY_RELEASE__: JSON.stringify(sentryRelease()),
    // The version people see (1.0.05); the shell's CLIMBOS_VERSION is Tauri's semver form.
    __CLIMBOS_APP_VERSION__: JSON.stringify(appVersion()),
    // Google sign-in and the team list (apps/auth, src/engine/account/): the Convex site URL (scripts/auth-config.mjs).
    __CLIMBOS_AUTH_URL__: JSON.stringify(authUrl()),
  },
  // @duckdb/* only for the worker's own Overture path, which the Mac engine never takes (directory/overture.ts runs it
  // on the Rust DuckDB instead): left out of the bundle and not shipped.
  external: ["@electric-sql/pglite", "@electric-sql/pglite/*", "@duckdb/*"],
  // The Mac app reads JavaScript-built pages with its own hidden window (src/engine/page-reader.ts), so the worker's
  // headless-Chrome path (apps/worker/src/browser-render.ts, servers only) never runs here: playwright-core is
  // replaced by a stub instead of shipping (docs/mac-architecture-plan.md stage 1).
  plugins: [
    {
      name: "no-playwright",
      setup(b) {
        b.onResolve({ filter: /^playwright-core$/ }, () => ({ path: "playwright-core", namespace: "no-playwright" }));
        b.onLoad({ filter: /.*/, namespace: "no-playwright" }, () => ({
          contents: 'throw new Error("The Mac app reads pages with its own window; playwright-core is not included.");',
          loader: "js",
        }));
      },
    },
  ],
};

/** The package folder for `name`, found the way code in `fromFile`'s folder would find it (exports may hide package.json). */
function pkgDir(fromFile, name) {
  let dir = dirname(realpathSync(fromFile));
  for (;;) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json")) && JSON.parse(readFileSync(join(candidate, "package.json"), "utf8")).name === name) return realpathSync(candidate);
    const up = dirname(dir);
    if (up === dir) throw new Error(`Couldn't find ${name} from ${fromFile}`);
    dir = up;
  }
}

function copyExternals() {
  // DuckDB runs in Rust (src-tauri/directory, answered by the app's shell): no DuckDB child process or
  // @duckdb/node-api beside the bundle any more (docs/mac-architecture-plan.md stage 2).
  const here = join(process.cwd(), "package.json");
  const copies = [["@electric-sql/pglite", pkgDir(here, "@electric-sql/pglite")]];
  // Left over from builds before stages 1 and 2 (the page reader and the Rust Directory replaced them).
  for (const old of ["playwright-core", "@duckdb"]) rmSync(join("dist-engine", "node_modules", old), { recursive: true, force: true });
  rmSync(join("dist-engine", "duck-child.mjs"), { force: true });
  for (const [name, src] of copies) {
    const dest = join("dist-engine", "node_modules", name);
    rmSync(dest, { recursive: true, force: true });
    cpSync(src, dest, { recursive: true, dereference: true });
  }
  // The webappanalyzer fingerprints are imported as JSON by packages/leads/src/tools.ts, so the bundle carries them.
  rmSync(join("dist-engine", "data"), { recursive: true, force: true });
}

if (process.argv.includes("--watch")) {
  copyExternals();
  const ctx = await context(options);
  await ctx.watch();
} else {
  // A clean folder: esbuild names chunks by content, so old chunks would otherwise pile up and ship.
  rmSync("dist-engine", { recursive: true, force: true });
  await build(options);
  copyExternals();
}
