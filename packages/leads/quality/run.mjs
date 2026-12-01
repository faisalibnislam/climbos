#!/usr/bin/env node
// Bundles evaluate.ts with esbuild (the Mac app's) and runs it: the quality gate for the local models.
//   node packages/leads/quality/run.mjs [--tiers 8gb,16gb,24gb] [--limit 50] [--models <folder>] [--bin <climbos-models>]
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "../../../apps/mac/package.json"));
const { buildSync } = require("esbuild");
const out = join(mkdtempSync(join(tmpdir(), "climbos-quality-")), "evaluate.mjs");
buildSync({ entryPoints: [join(here, "evaluate.ts")], bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "warning", banner: { js: `import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);` }, define: { "import.meta.url": JSON.stringify(`file://${join(here, "evaluate.ts")}`) } });
const r = spawnSync(process.execPath, [out, ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(r.status ?? 1);
