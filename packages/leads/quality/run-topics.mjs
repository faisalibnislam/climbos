#!/usr/bin/env node
// Bundles topics.ts with esbuild (the Mac app's) and runs it: the quality gate for topic groups, similar companies and look-alikes.
//   node packages/leads/quality/run-topics.mjs [--qwen 16gb] [--models <folder>] [--bin <climbos-models>]
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "../../../apps/mac/package.json"));
const { buildSync } = require("esbuild");
const out = join(mkdtempSync(join(tmpdir(), "climbos-quality-topics-")), "evaluate.mjs");
buildSync({ entryPoints: [join(here, "topics.ts")], bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "warning", banner: { js: `import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);` }, define: { "import.meta.url": JSON.stringify(`file://${join(here, "topics.ts")}`) } });
const r = spawnSync(process.execPath, [out, ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(r.status ?? 1);
