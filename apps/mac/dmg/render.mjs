#!/usr/bin/env node
// Renders background.html into background.png (640 × 400) and background@2x.png (1280 × 800) with headless Chrome.
// Run it after changing the artwork and commit both images; releases only use the images (make-dmg.mjs).
//
//   node apps/mac/dmg/render.mjs
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..", "..");
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const require = createRequire(join(ROOT, "apps", "web", "package.json"));
const inter = join(dirname(require.resolve("@fontsource-variable/inter/package.json")), "files", "inter-latin-wght-normal.woff2");
const logo = join(ROOT, "apps", "web", "public", "brand", "climbos-logo.svg");
for (const f of [CHROME, inter, logo]) if (!existsSync(f)) throw new Error(`Missing ${f}`);

const tmp = mkdtempSync(join(tmpdir(), "climbos-dmg-art-"));
try {
  const html = readFileSync(join(HERE, "background.html"), "utf8").replace("{{INTER}}", pathToFileURL(inter).href).replace("{{LOGO}}", pathToFileURL(logo).href);
  const page = join(tmp, "background.html");
  writeFileSync(page, html);
  for (const [scale, name] of [[1, "background.png"], [2, "background@2x.png"]]) {
    const out = join(HERE, name);
    const r = spawnSync(
      CHROME,
      ["--headless", "--disable-gpu", "--hide-scrollbars", `--force-device-scale-factor=${scale}`, "--window-size=640,400", `--user-data-dir=${join(tmp, "profile")}`, `--screenshot=${out}`, "--virtual-time-budget=2000", pathToFileURL(page).href],
      { stdio: "ignore" },
    );
    if (r.status !== 0 || !existsSync(out)) throw new Error(`Chrome couldn't render ${name}`);
    console.log(`  ${name}`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
