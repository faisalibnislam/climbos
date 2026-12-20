// Writes the report as one script for the Mac app. With --check it only says whether the one in ClimbOSKit is current.
import { readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const out = new URL("../../apps/mac/Packages/ClimbOSKit/Sources/ClimbOSKit/Resources/report.js", import.meta.url);
const { outputFiles } = await build({ entryPoints: [new URL("src/mac.ts", import.meta.url).pathname.replaceAll("%20", " ")], bundle: true, write: false, format: "iife", target: "safari26", charset: "utf8", minify: true, legalComments: "none" });
const made = outputFiles[0].text;
if (!process.argv.includes("--check")) await writeFile(out, made);
else if ((await readFile(out, "utf8").catch(() => "")) !== made) { console.error("The Mac app's report.js is out of date. Run pnpm --filter @climbos/engine bundle."); process.exit(1); }
