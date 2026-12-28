// What a team has, uses or limits is said in credits. Dollars are for a package's price, and what Claude costs is for the platform owner.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const SRC = join(import.meta.dirname, "..");
/** Where real dollars belong: buying a package, and what only the platform owner sees. */
const OWNER = ["screens/admin.tsx", "screens/admin-figures.tsx", "screens/admin-keys.tsx", "screens/admin-money.tsx", "screens/admin-overview.tsx", "screens/admin-prices.tsx", "screens/admin-teams.tsx", "screens/admin-tests.tsx", "screens/models.tsx"], SOME = { "screens/settings.tsx": "u.monthLimit", "screens/spending.tsx": "l.cost", "screens/test.tsx": "info.cost" } as Record<string, string>;
const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f)).map((f) => f.replaceAll("\\", "/")).filter((f) => !OWNER.includes(f) && f !== "lib/format.ts");

test("no screen, answer or page shows usage in dollars", () => {
  const wrong = files.flatMap((f) => [...readFileSync(join(SRC, f), "utf8").matchAll(/(?<![\w.])money\(([^)]*)\)/g)].filter((m) => m[1] !== SOME[f]).map((m) => `${f}: ${m[0]}`));
  expect(wrong).toEqual([]);
});
test("nothing outside the owner's pages says at Anthropic, or multiplies by the old mark-up", () => {
  const said = files.flatMap((f) => { const m = /charged at Anthropic|Anthropic charges|times as much|(charged|balance|credit|set_aside)_usd|\? 1\.5 : 1\b|\? 1 : 1\.5\b/.exec(readFileSync(join(SRC, f), "utf8")); return m ? [`${f}: ${m[0]}`] : []; });
  expect(said).toEqual([]);
});
