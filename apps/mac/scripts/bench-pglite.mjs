// The Node side of the stage-3 PGlite benchmark (src/window/bench.ts):
//   node scripts/bench-pglite.mjs [out.json]
// The window side runs in the app: CLIMBOS_PGLITE_BENCH=1 CLIMBOS_DATA_DIR=<scratch> (results in <scratch>/bench-window.json).
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";

const dir = mkdtempSync(join(tmpdir(), "climbos-bench-build-"));
const outfile = join(process.cwd(), "src", "window", ".bench-node.mjs");
await build({ entryPoints: ["src/window/bench-node.ts"], outfile, bundle: true, platform: "node", format: "esm", target: "node22", external: ["@electric-sql/pglite", "@electric-sql/pglite/*"], logLevel: "warning" });
execFileSync(process.execPath, [outfile, process.argv[2] ?? join(dir, "bench-node.json")], { stdio: "inherit" });
