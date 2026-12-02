// `pnpm --filter @climbos/design-tokens build` writes the generated files; `--check` fails when one is stale
// (tokens.test.ts runs the same check in `pnpm vitest run`).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OUTPUTS, render, type Tokens } from "./generate.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..");
const tokens = JSON.parse(readFileSync(join(here, "tokens.json"), "utf8")) as Tokens;
const files = render(tokens);
const check = process.argv.includes("--check");
let stale = 0;
for (const [key, rel] of Object.entries(OUTPUTS) as [keyof typeof OUTPUTS, string][]) {
  const path = join(repo, rel);
  let now = "";
  try {
    now = readFileSync(path, "utf8");
  } catch {}
  if (now === files[key]) continue;
  if (check) {
    stale += 1;
    console.error(`${rel} is out of date: run pnpm --filter @climbos/design-tokens build`);
  } else {
    writeFileSync(path, files[key]);
    console.log(`wrote ${rel}`);
  }
}
if (stale) process.exit(1);
