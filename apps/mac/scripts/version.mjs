// climbOS for Mac's version: MAJOR.UPDATE.PATCH with the patch shown in two
// digits or more (1.0.00, 1.0.05, 1.12.130). apps/mac/VERSION holds it; this
// file is the only thing that changes it, and only when a release is prepared
// (owner rules, 2026-12-01):
//   patch   1.0.05 → 1.0.06   small update or fix (the default)
//   update  1.0.05 → 1.1.05   big update: the update number goes up, the patch stays
//   major   1.0.05 → 2.0.00   only when the owner explicitly asks (needs --major-approved)
// Tauri, npm and Cargo need semver (no leading zeros), so tauri.conf.json,
// package.json and Cargo.toml get the same number in that form (1.0.05 → 1.0.5);
// everything people see (the app's CFBundleShortVersionString, the appcast,
// the mac-v tag, Sentry's release, the engine) uses VERSION as written.
//
//   node scripts/version.mjs                    prints the version
//   node scripts/version.mjs next <kind>        prints what <kind> would make it
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MAC = join(dirname(fileURLToPath(import.meta.url)), "..");
export const VERSION_FILE = join(MAC, "VERSION");
const FORMAT = /^(\d+)\.(\d+)\.(\d+)$/;

export function parseVersion(v) {
  const m = FORMAT.exec(String(v).trim());
  if (!m) throw new Error(`"${v}" isn't MAJOR.UPDATE.PATCH (like 1.0.05)`);
  return { major: Number(m[1]), update: Number(m[2]), patch: Number(m[3]) };
}

export function formatVersion({ major, update, patch }) {
  return `${major}.${update}.${String(patch).padStart(2, "0")}`;
}

/** The next version for a release of this kind. Major needs the owner's explicit approval. */
export function bumpVersion(v, kind, { majorApproved = false } = {}) {
  const p = parseVersion(v);
  if (kind === "patch") return formatVersion({ ...p, patch: p.patch + 1 });
  if (kind === "update") return formatVersion({ ...p, update: p.update + 1 });
  if (kind === "major") {
    if (!majorApproved) throw new Error("A major release needs the owner's explicit approval (--major-approved).");
    return formatVersion({ major: p.major + 1, update: 0, patch: 0 });
  }
  throw new Error(`Unknown kind "${kind}": patch, update or major`);
}

/** 1.0.05 → 1.0.5, for the files that need semver. */
export function toSemver(v) {
  const p = parseVersion(v);
  return `${p.major}.${p.update}.${p.patch}`;
}

export function readVersion() {
  return formatVersion(parseVersion(readFileSync(VERSION_FILE, "utf8")));
}

/** Writes VERSION and the semver copies; returns the files it changed (relative to apps/mac). */
export function writeVersion(v) {
  const version = formatVersion(parseVersion(v));
  const semver = toSemver(version);
  writeFileSync(VERSION_FILE, `${version}\n`);
  const conf = join(MAC, "src-tauri", "tauri.conf.json");
  writeFileSync(conf, readFileSync(conf, "utf8").replace(/("version":\s*")[^"]+(")/, `$1${semver}$2`));
  const pkg = join(MAC, "package.json");
  writeFileSync(pkg, readFileSync(pkg, "utf8").replace(/("version":\s*")[^"]+(")/, `$1${semver}$2`));
  const cargo = join(MAC, "src-tauri", "Cargo.toml");
  writeFileSync(cargo, readFileSync(cargo, "utf8").replace(/^version = "[^"]+"/m, `version = "${semver}"`));
  // The lock file records the app's own version too; keep it in step so a build leaves the tree clean.
  const lock = join(MAC, "src-tauri", "Cargo.lock");
  writeFileSync(lock, readFileSync(lock, "utf8").replace(/(\[\[package\]\]\nname = "climbos-mac"\nversion = ")[^"]+(")/, `$1${semver}$2`));
  return ["VERSION", "src-tauri/tauri.conf.json", "package.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock"];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, kind] = process.argv.slice(2);
  if (!cmd) console.log(readVersion());
  else if (cmd === "next") console.log(bumpVersion(readVersion(), kind, { majorApproved: process.argv.includes("--major-approved") }));
  else {
    console.error("Usage: node scripts/version.mjs [next patch|update|major]");
    process.exit(1);
  }
}
