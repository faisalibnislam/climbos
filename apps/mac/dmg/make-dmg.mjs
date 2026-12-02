// climbOS's disk image: the app and an Applications link side by side on climbOS's own artwork (background.html,
// rendered to background.png and background@2x.png by render.mjs), the app's icon as the volume icon. Built with the
// vendored dmgbuild (apps/mac/vendor/dmgbuild) and the system python3: nothing is downloaded at release time.
// Signing and notarizing stay with release.mjs.
//
//   node apps/mac/dmg/make-dmg.mjs <climbOS.app> <volume name> <out.dmg>
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const VENDOR = resolve(HERE, "..", "vendor", "dmgbuild");

/** Builds the designed DMG; throws when it can't. */
export function makeDesignedDmg(app, name, out) {
  const icon = join(app, "Contents", "Resources", "icon.icns");
  for (const f of [app, icon, join(HERE, "background.png"), join(HERE, "background@2x.png"), join(VENDOR, "dmgbuild")]) {
    if (!existsSync(f)) throw new Error(`Missing ${f}`);
  }
  const tmp = mkdtempSync(join(tmpdir(), "climbos-dmg-"));
  try {
    // One TIFF with both resolutions, so Finder shows the sharp one on a Retina screen.
    const tiff = join(tmp, "background.tiff");
    const t = spawnSync("tiffutil", ["-cathidpicheck", join(HERE, "background.png"), join(HERE, "background@2x.png"), "-out", tiff], { stdio: "ignore" });
    if (t.status !== 0 || !existsSync(tiff)) throw new Error("tiffutil couldn't combine the backgrounds");
    rmSync(out, { force: true });
    const r = spawnSync(
      "python3",
      ["-s", "-m", "dmgbuild", "-s", join(HERE, "settings.py"), "-D", `app=${app}`, "-D", `background=${tiff}`, "-D", `icon=${icon}`, name, out],
      { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, PYTHONPATH: VENDOR, PYTHONDONTWRITEBYTECODE: "1" } },
    );
    if (r.status !== 0 || !existsSync(out)) throw new Error("dmgbuild failed");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [app, name, out] = process.argv.slice(2);
  if (!app || !name || !out) {
    console.error("Usage: make-dmg.mjs <climbOS.app> <volume name> <out.dmg>");
    process.exit(2);
  }
  makeDesignedDmg(resolve(app), name, resolve(out));
  console.log(`Designed disk image: ${out}`);
}
