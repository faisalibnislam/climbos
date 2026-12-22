// Packs the Mac app's helper into one folder: Node, the runner as one script, the test browser and the few libraries that can't be packed.
// Usage: node helper.mjs <folder>. Scripts/player.sh in apps/mac calls it and signs the result.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { build } from "esbuild";

const out = resolve(process.argv[2] ?? "dist/player"), here = import.meta.dirname, from = createRequire(join(here, "package.json"));
const folder = (name, near = from) => { for (let d = dirname(near.resolve(name)); ; d = dirname(d)) if (existsSync(join(d, "package.json")) && JSON.parse(readFileSync(join(d, "package.json"), "utf8")).name === name) return d; };
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "node_modules"), { recursive: true });

await build({
  entryPoints: [join(here, "src/mac.ts")], outfile: join(out, "helper.mjs"), bundle: true, platform: "node", format: "esm", target: "node24", charset: "utf8", legalComments: "none",
  alias: { playwright: "playwright-core" }, external: ["playwright-core", "sharp"],
  // Packed CommonJS parts still call require.
  banner: { js: 'import { createRequire as climbRequire } from "node:module"; const require = climbRequire(import.meta.url);' },
});

const copy = (dir, name, filter) => cpSync(dir, join(out, "node_modules", name), { recursive: true, dereference: true, filter });
const playwright = folder("playwright-core", createRequire(join(folder("playwright"), "package.json")));
// Without the parts for recording, tracing and tests, none of which the helper uses.
copy(playwright, "playwright-core", (f) => !/\/(lib\/(vite|tools)|types|bin|node_modules)(\/|$)/.test(f.slice(playwright.length)));
const sharp = folder("sharp"), near = createRequire(join(sharp, "package.json"));
copy(sharp, "sharp", (f) => !/\/(src|install)(\/|$)/.test(f.slice(sharp.length)));
for (const name of ["detect-libc", "semver", "@img/colour"]) copy(folder(name, near), name);
for (const name of ["sharp-darwin-arm64", "sharp-libvips-darwin-arm64"]) copy(join(sharp, "..", "@img", name), `@img/${name}`);
mkdirSync(join(out, "node_modules/axe-core"));
const axe = dirname(from.resolve("axe-core/package.json"));
for (const f of ["axe.min.js", "package.json", "LICENSE"]) cpSync(join(axe, f), join(out, "node_modules/axe-core", f));
// pdf.js runs inside the test browser to draw a PDF's pages; the runner serves these parts of it to the page.
const pdfjs = dirname(from.resolve("pdfjs-dist/package.json"));
for (const f of ["package.json", "LICENSE", "build", "cmaps", "standard_fonts", "wasm", "iccs"]) if (existsSync(join(pdfjs, f))) cpSync(join(pdfjs, f), join(out, "node_modules/pdfjs-dist", f), { recursive: true, dereference: true, filter: (p) => !p.endsWith(".map") });

const { browsers } = JSON.parse(readFileSync(join(playwright, "browsers.json"), "utf8")), webkit = `webkit-${browsers.find((b) => b.name === "webkit").revision}`;
const kept = join(process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), "Library/Caches/ms-playwright"), webkit);
if (!existsSync(kept)) throw new Error(`The test browser isn't on this Mac: ${kept}. Run pnpm --filter @climbos/runner exec playwright install webkit.`);
execFileSync("ditto", [kept, join(out, "browsers", webkit)]);

if (process.arch !== "arm64") throw new Error("The helper is for Apple silicon. Run this with an arm64 Node.");
cpSync(process.execPath, join(out, "node"));
// The made-up feed's photographs, which src/photos.ts looks for beside the script.
cpSync(join(here, "../../packages/scenes/photos"), join(out, "photos"), { recursive: true });
const { mcp } = JSON.parse(readFileSync(new URL("../../packages/engine/shared/engine.json", import.meta.url), "utf8"));
writeFileSync(join(out, "mcp.json"), JSON.stringify(mcp));
writeFileSync(join(out, "package.json"), '{"type":"module"}');
console.log(`Packed the helper into ${out}`);
