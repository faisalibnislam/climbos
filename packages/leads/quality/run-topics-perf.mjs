#!/usr/bin/env node
// Bundles topics-perf.ts with esbuild (the Mac app's) and runs it: time and memory for topic groups at 10k and 50k companies.
//   node packages/leads/quality/run-topics-perf.mjs [--sizes 10000,50000] [--bin <climbos-models>]
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "../../../apps/mac/package.json"));
const { buildSync } = require("esbuild");
// Next to the repo's node_modules (PGlite stays outside the bundle: it loads its WebAssembly from its own folder).
const out = join(here, "../../../node_modules/.cache/climbos-topics-perf.mjs");
buildSync({ entryPoints: [join(here, "topics-perf.ts")], bundle: true, external: ["@electric-sql/pglite", "@electric-sql/pglite/*"], platform: "node", format: "esm", outfile: out, logLevel: "warning", banner: { js: `import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url); const __dirname = ${JSON.stringify(join(here, "../../../tests"))};` }, define: { "import.meta.url": JSON.stringify(`file://${join(here, "topics-perf.ts")}`) } });
const r = spawnSync(process.execPath, ["--expose-gc", out, ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(r.status ?? 1);
