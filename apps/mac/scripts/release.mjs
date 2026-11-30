#!/usr/bin/env node
// Builds a climbOS for Mac release and publishes it to climbOS's own update feed: Developer ID (team 7K32QQ2FX8),
// hardened runtime, the designed DMG, notarized and stapled, signed for Sparkle, then the DMG and a new appcast
// uploaded to the climbos-updates R2 bucket (https://updates.climbos.app, apps/mac/updates/README.md).
// A DRY RUN BY DEFAULT: without --publish nothing is uploaded; it prints exactly what --publish would upload.
//
//   node apps/mac/scripts/release.mjs                    dry run: build, sign, DMG, appcast, checks; no notarization
//   node apps/mac/scripts/release.mjs --notarize         also notarize and staple (airly-notary profile)
//   node apps/mac/scripts/release.mjs --release          everything a release does except uploading; requires an
//                                                        annotated tag mac-v<version> on HEAD, a clean tree and the
//                                                        Sparkle key
//   node apps/mac/scripts/release.mjs --publish          a real release: --release, then upload the DMG and the appcast
// Options:
//   --build N        CFBundleVersion, what Sparkle compares. By default the live appcast's latest sparkle:version + 1
//                    (1 when there is no feed yet). N is used when the feed can't be read, and must be newer than it.
//   --notes FILE     release notes (plain text, "- " lines become a list). Default: the mac-v tag's message, else
//                    the commit subjects since the previous mac-v tag.
//   --skip-web       reuse dist-web/ and migrations/ (the web build takes a few minutes)
//   --launch-check   open the signed app once on a scratch data folder (updates off) and check the engine runs
//                    on the bundled Node
//   --out DIR        where the app, DMG and appcast go (default apps/mac/release/<version>-<build>, gitignored)
//
// Steps: Node 24 sidecar → engine + web + UI → `tauri build` (arm64, release, unsigned) → sign inside out: native
// addons and other Mach-O files in Resources, the Node sidecar (node.entitlements), Sparkle's XPC services,
// Autoupdate, Updater.app and framework, then the app (climbOS.entitlements) → checks → DMG (DMG Designer from
// macloving-release when it's installed locally, else hdiutil) → sign the DMG → notarize + staple → Sparkle EdDSA
// signature (sign_update --account climbos) → appcast (the live feed's items + this one, newest 10) → with
// --publish: `wrangler r2 object put` the DMG, check it's served, then the appcast.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareNode, NODE_MAJOR } from "./prepare-node.mjs";
import { ACCOUNT, SPARKLE_BIN, checkSparkleKey, keychainKey } from "./check-sparkle-key.mjs";
import { FEED_URL, KEEP, dmgKey, nextBuild, renderItem, uploadPlan, writeAppcast } from "./appcast.mjs";

export const TEAM = "7K32QQ2FX8";
export const IDENTITY_NAME = `Developer ID Application: Abu Mohammad Faisal (${TEAM})`;
export const BUNDLE_ID = "app.climbos.climbOS";
export const NOTARY_PROFILE = process.env.NOTARY_PROFILE ?? "airly-notary";
export const NAME = "climbOS";
const TARGET = "aarch64-apple-darwin";
const MAC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TAURI = join(MAC, "src-tauri");
const ENTITLEMENTS = { app: join(TAURI, "entitlements", "climbOS.entitlements"), node: join(TAURI, "entitlements", "node.entitlements") };

const step = (s) => console.log(`\n\x1b[1m▸ ${s}\x1b[0m`);
const run = (cmd, args, o = {}) => execFileSync(cmd, args, { stdio: "inherit", maxBuffer: 256 * 1024 * 1024, ...o });
const read = (cmd, args, o = {}) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...o });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`, stdout: r.stdout ?? "" };
};
const plist = (file, key) => read("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, file]).stdout.trim();
const git = (...args) => read("git", ["-C", MAC, ...args]);

export function parseArgs(argv) {
  const value = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const publish = argv.includes("--publish");
  const release = publish || argv.includes("--release");
  const build = value("--build");
  if (build !== undefined && !/^[1-9][0-9]*$/.test(build)) throw new Error(`--build takes a whole number (got ${build}).`);
  const notes = value("--notes");
  if (argv.includes("--notes") && (!notes || notes.startsWith("--"))) throw new Error("--notes takes a file.");
  return {
    publish,
    release,
    notarize: release || argv.includes("--notarize"),
    notes,
    skipWeb: argv.includes("--skip-web"),
    launchCheck: argv.includes("--launch-check"),
    build,
    out: value("--out"),
  };
}

/** The version: the mac-v<version> tag on HEAD, else tauri.conf.json's (dry runs). */
export function versionInfo() {
  const conf = JSON.parse(readFileSync(join(TAURI, "tauri.conf.json"), "utf8")).version;
  const tags = git("tag", "--points-at", "HEAD").stdout.split("\n").filter((t) => /^mac-v\d+\.\d+(\.\d+)?(-beta\.\d+)?$/.test(t));
  const tag = tags[0];
  if (!tag) return { version: conf, tag: null, notes: "" };
  const annotated = git("cat-file", "-t", tag).stdout.trim() === "tag";
  const notes = annotated ? git("tag", "-l", "--format=%(contents)", tag).stdout.replace(/-----BEGIN PGP[\s\S]*$/, "").trim() : "";
  return { version: tag.slice("mac-v".length), tag, annotated, notes };
}

/** The Developer ID Application identity's SHA-1 in the login keychain. */
export function identity() {
  const m = new RegExp(`([0-9A-F]{40}) "Developer ID Application: [^"]*\\(${TEAM}\\)"`).exec(read("security", ["find-identity", "-v", "-p", "codesigning"]).out);
  if (!m) throw new Error(`No "Developer ID Application: … (${TEAM})" identity in the login keychain.`);
  return m[1];
}

const MACHO = new Set(["feedface", "feedfacf", "cefaedfe", "cffaedfe", "cafebabe", "bebafeca"]);
/** Whether a file is Mach-O code (a native addon, dylib or executable). Java classes share the fat magic; `file` decides. */
export function isMachO(file) {
  const fd = openSync(file, "r");
  const buf = Buffer.alloc(4);
  const n = readSync(fd, buf, 0, 4, 0);
  closeSync(fd);
  if (n < 4 || !MACHO.has(buf.toString("hex"))) return false;
  return /Mach-O/.test(read("file", ["-b", file]).stdout);
}

/** Every Mach-O file under `dir` (symlinks aren't followed), deepest first so nested code is signed before its container. */
export function machOFiles(dir) {
  const found = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && statSync(p).size >= 4 && isMachO(p)) found.push(p);
    }
  };
  walk(dir);
  return found.sort((a, b) => b.split("/").length - a.split("/").length);
}

/** Files that must never ship (a developer's secrets copied in by a build). */
export function secretFiles(dir) {
  const found = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/^\.env(\..+)?$/.test(e.name) && e.name !== ".env.example") found.push(p);
    }
  };
  walk(dir);
  return found;
}

/** Signs the app inside out with Developer ID, the hardened runtime and a secure timestamp. */
export function signApp(app, id) {
  const sign = (path, ...extra) => {
    const r = read("codesign", ["--force", "--options", "runtime", "--timestamp", ...extra, "--sign", id, path]);
    if (!r.ok) throw new Error(`codesign ${path}: ${r.out.trim()}`);
  };
  const resources = join(app, "Contents", "Resources");
  const native = machOFiles(resources);
  console.log(`Signing ${native.length} native files in Resources (addons, dylibs, executables)`);
  for (const f of native) sign(f);
  console.log("Signing the Node sidecar (node.entitlements)");
  sign(join(app, "Contents", "MacOS", "node"), "--entitlements", ENTITLEMENTS.node);
  // Sparkle's documented order for Developer ID (sparkle-project.org/documentation/sandboxing#code-signing).
  const fw = join(app, "Contents", "Frameworks", "Sparkle.framework");
  const b = join(fw, "Versions", "B");
  console.log("Signing Sparkle (XPC services, Autoupdate, Updater.app, framework)");
  sign(join(b, "XPCServices", "Installer.xpc"));
  sign(join(b, "XPCServices", "Downloader.xpc"), "--preserve-metadata=entitlements");
  sign(join(b, "Autoupdate"));
  sign(join(b, "Updater.app"));
  sign(fw);
  console.log("Signing climbOS.app (climbOS.entitlements)");
  sign(app, "--entitlements", ENTITLEMENTS.app);
}

/** Every check on the signed app; returns problems and notes. */
export function verifyApp(app, { version, build, notarized = false }) {
  const problems = [];
  const notes = [];
  const info = join(app, "Contents", "Info.plist");
  const sig = read("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
  if (!sig.ok) problems.push(`codesign --verify: ${sig.out.trim()}`);
  const signedBy = (path) => {
    const d = read("codesign", ["-dv", "--verbose=4", path]).out;
    return d.includes(`Authority=${IDENTITY_NAME}`) && d.includes(`TeamIdentifier=${TEAM}`) && /flags=0x10000\(runtime\)/.test(d) && /Timestamp=/.test(d);
  };
  if (!signedBy(app)) problems.push("climbOS.app isn't signed with the team's Developer ID, hardened runtime and a timestamp");
  const node = join(app, "Contents", "MacOS", "node");
  if (!existsSync(node)) problems.push("no Node sidecar at Contents/MacOS/node");
  else {
    if (!signedBy(node)) problems.push("Contents/MacOS/node isn't signed with the team's Developer ID and hardened runtime");
    const ent = read("codesign", ["-d", "--entitlements", "-", "--xml", node]).out;
    for (const want of ["com.apple.security.cs.allow-jit", "com.apple.security.cs.allow-unsigned-executable-memory"]) if (!ent.includes(want)) problems.push(`node lacks ${want}`);
    const v = read(node, ["--version"]).stdout.trim();
    if (!v.startsWith(`v${NODE_MAJOR}.`)) problems.push(`bundled Node is ${v || "not runnable"}, not Node ${NODE_MAJOR}`);
    else notes.push(`bundled Node ${v}, ${read("lipo", ["-archs", node]).stdout.trim()}`);
  }
  const appEnt = read("codesign", ["-d", "--entitlements", "-", "--xml", app]).out;
  for (const banned of ["get-task-allow", "com.apple.security.app-sandbox", "com.apple.security.cs.allow-jit"]) if (appEnt.includes(banned)) problems.push(`the app's entitlements have ${banned}`);
  const unsigned = machOFiles(join(app, "Contents", "Resources")).filter((f) => !read("codesign", ["-dv", "--verbose=2", f]).out.includes(`TeamIdentifier=${TEAM}`));
  if (unsigned.length) problems.push(`native files not signed by the team:\n    ${unsigned.join("\n    ")}`);
  const duck = join(app, "Contents", "Resources", "dist-engine", "node_modules", "@duckdb", "node-bindings-darwin-arm64", "duckdb.node");
  if (!existsSync(duck)) problems.push("DuckDB's duckdb.node isn't in the bundle");
  else notes.push("duckdb.node signed by the team");
  const fw = join(app, "Contents", "Frameworks", "Sparkle.framework");
  if (!existsSync(fw)) problems.push("no Sparkle.framework");
  else {
    const fwVersion = plist(join(fw, "Resources", "Info.plist"), "CFBundleShortVersionString");
    if (fwVersion !== "2.10.0") problems.push(`Sparkle ${fwVersion}, expected 2.10.0`);
    for (const part of ["Versions/B/XPCServices/Installer.xpc", "Versions/B/XPCServices/Downloader.xpc", "Versions/B/Autoupdate", "Versions/B/Updater.app", "."]) {
      if (!signedBy(join(fw, part))) problems.push(`Sparkle ${part} isn't signed by the team with the hardened runtime`);
    }
    notes.push(`Sparkle ${fwVersion} signed inside out by the team`);
  }
  const secrets = secretFiles(join(app, "Contents", "Resources"));
  if (secrets.length) problems.push(`environment files in the bundle (secrets must never ship):\n    ${secrets.join("\n    ")}`);
  if (plist(info, "CFBundleIdentifier") !== BUNDLE_ID) problems.push(`bundle id ${plist(info, "CFBundleIdentifier")}`);
  if (plist(info, "CFBundleShortVersionString") !== version) problems.push(`version ${plist(info, "CFBundleShortVersionString")}, expected ${version}`);
  if (plist(info, "CFBundleVersion") !== String(build)) problems.push(`CFBundleVersion ${plist(info, "CFBundleVersion")}, expected ${build}`);
  if (plist(info, "LSMinimumSystemVersion") !== "26.0") problems.push(`minimum macOS ${plist(info, "LSMinimumSystemVersion")}`);
  if (plist(info, "SUFeedURL") !== FEED_URL) problems.push(`SUFeedURL is "${plist(info, "SUFeedURL")}", expected ${FEED_URL}`);
  for (const k of ["SUEnableAutomaticChecks", "SUAutomaticallyUpdate", "SUAllowsAutomaticUpdates"]) if (plist(info, k) !== "true") problems.push(`Info.plist's ${k} isn't true (updates must be silent)`);
  if (!plist(info, "SUPublicEDKey")) problems.push("Info.plist has no SUPublicEDKey");
  const archs = read("lipo", ["-archs", join(app, "Contents", "MacOS", plist(info, "CFBundleExecutable"))]).stdout.trim();
  if (archs !== "arm64") problems.push(`architectures: ${archs}`);
  notes.push(`${plist(info, "CFBundleIdentifier")} ${plist(info, "CFBundleShortVersionString")} (${plist(info, "CFBundleVersion")}), ${archs}, macOS ${plist(info, "LSMinimumSystemVersion")}+`);
  const gate = read("spctl", ["-a", "-t", "exec", "-vv", app]).out;
  const source = /source=([^\n]*)/.exec(gate)?.[1] ?? gate.trim();
  if (notarized ? !/Notarized Developer ID/.test(source) : !/(Unnotarized|Notarized) Developer ID/.test(source)) problems.push(`Gatekeeper: ${gate.trim()}`);
  else notes.push(`Gatekeeper: ${source}`);
  return { problems, notes };
}

/** The executable a process runs (its first text mapping), whatever title it gives itself (Next's is "next-server"). */
const executableOf = (pid) => /^n(.*)$/m.exec(read("lsof", ["-a", "-p", String(pid), "-d", "txt", "-Fn"]).stdout)?.[1] ?? "";
const alive = (pid) => spawnSync("kill", ["-0", String(pid)]).status === 0;

/** Opens the signed app on a scratch data folder with updates off; checks the shell stays up, and that the engine
 * and the web app's server (the engine's helper, listed in helpers.json) run on the bundled Node. */
export async function launchCheck(app, out) {
  const data = mkdtempSync(join(out, "launch-check-"));
  const exe = join(app, "Contents", "MacOS", plist(join(app, "Contents", "Info.plist"), "CFBundleExecutable"));
  const node = join(app, "Contents", "MacOS", "node");
  const child = spawn(exe, [], { env: { ...process.env, CLIMBOS_DATA_DIR: data, CLIMBOS_UPDATES: "off", CLIMBOS_NODE: "/nonexistent" }, stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  child.stderr.on("data", (d) => (log += d));
  const result = { alive: false, engine: false, web: false, log: "" };
  const helpers = () => {
    try {
      return JSON.parse(readFileSync(join(data, "helpers.json"), "utf8"));
    } catch {
      return [];
    }
  };
  let engine = null;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline && child.exitCode === null) {
    await new Promise((r) => setTimeout(r, 1000));
    engine ??= read("pgrep", ["-f", join(app, "Contents", "Resources", "dist-engine", "main.mjs")]).stdout.trim().split("\n")[0] || null;
    result.engine = Boolean(engine) && executableOf(engine) === node;
    result.web = helpers().some((pid) => alive(pid) && executableOf(pid) === node && read("ps", ["-p", String(pid), "-o", "command="]).stdout.includes("next-server"));
    if (result.engine && result.web) {
      // Still up a few seconds later?
      await new Promise((r) => setTimeout(r, 5000));
      result.web = helpers().some((pid) => alive(pid));
      break;
    }
  }
  result.alive = child.exitCode === null;
  // Quit like the app does: the shell, then the engine's process group (on TERM it stops its helpers), then
  // anything still listed.
  child.kill("SIGTERM");
  if (engine) spawnSync("kill", ["-TERM", `-${engine}`]);
  await new Promise((r) => setTimeout(r, 3000));
  for (const pid of [engine, ...helpers()].filter(Boolean)) if (alive(pid) && executableOf(pid) === node) spawnSync("kill", ["-KILL", `-${pid}`]);
  if (child.exitCode === null) child.kill("SIGKILL");
  result.log = log.split("\n").filter((l) => !l.startsWith("[jobs]")).slice(-15).join("\n");
  rmSync(data, { recursive: true, force: true });
  return result;
}

/** macloving-release (for DMG Designer): MACLOVING_RELEASE_DIR, else beside this repository's main checkout. */
export function maclovingRelease() {
  const common = read("git", ["-C", MAC, "rev-parse", "--path-format=absolute", "--git-common-dir"]).stdout.trim();
  const candidates = [process.env.MACLOVING_RELEASE_DIR, common && join(dirname(dirname(common)), "macloving-release"), join(homedir(), "Documents", "GitHub", "Airly Studio", "macloving-release")];
  return candidates.find((d) => d && existsSync(join(d, "dmg-designer", "make-dmg.sh"))) ?? null;
}

export function makeDmg(app, dmg) {
  rmSync(dmg, { force: true });
  const mr = maclovingRelease();
  const venv = process.env.DMG_DESIGNER_VENV ?? join(homedir(), "Library", "Caches", "macloving-release", "dmgbuild-venv");
  // DMG Designer installs dmgbuild on first use; only use it when that's already done, so a release never downloads.
  if (mr && read(join(venv, "bin", "dmgbuild"), ["--help"]).ok) {
    const r = spawnSync(join(mr, "dmg-designer", "make-dmg.sh"), [app, NAME, dmg], { stdio: "inherit" });
    if (r.status === 0 && existsSync(dmg)) return "DMG Designer (macloving-release)";
    console.log("DMG Designer failed; making a plain disk image instead.");
  }
  const stage = mkdtempSync(join(tmpdir(), "climbos-dmg-"));
  run("ditto", [app, join(stage, basename(app))]);
  run("ln", ["-s", "/Applications", join(stage, "Applications")]);
  run("hdiutil", ["create", "-quiet", "-volname", NAME, "-srcfolder", stage, "-fs", "APFS", "-format", "ULFO", "-ov", dmg]);
  rmSync(stage, { recursive: true, force: true });
  return "hdiutil";
}

/** Notarizes and staples the DMG; returns the submission id. */
export function notarize(dmg) {
  const r = read("xcrun", ["notarytool", "submit", dmg, "--keychain-profile", NOTARY_PROFILE, "--wait", "--timeout", "30m", "--output-format", "json"]);
  let res = {};
  try {
    res = JSON.parse(r.stdout);
  } catch {
    throw new Error(`notarytool: ${r.out.trim()}`);
  }
  console.log(`Notarization ${res.id}: ${res.status}`);
  if (res.status !== "Accepted") {
    const log = read("xcrun", ["notarytool", "log", res.id, "--keychain-profile", NOTARY_PROFILE]).out;
    throw new Error(`Notarization wasn't accepted (${res.status}):\n${log}`);
  }
  run("xcrun", ["stapler", "staple", "-q", dmg]);
  const gate = read("spctl", ["-a", "-t", "open", "--context", "context:primary-signature", "-vv", dmg]);
  if (!gate.ok) throw new Error(`Gatekeeper rejects the disk image: ${gate.out.trim()}`);
  console.log(`Stapled. Gatekeeper: ${/source=([^\n]*)/.exec(gate.out)?.[1] ?? "accepted"}`);
  return res.id;
}

/** The EdDSA signature for the appcast (sparkle:edSignature), or null while the Keychain has no climbOS key. */
export function sparkleSignature(dmg) {
  if (!keychainKey()) return null;
  // sign_update reads the private key from the Keychain itself (the Keychain may ask once); it's never exported.
  const r = read(join(SPARKLE_BIN, "sign_update"), ["--account", ACCOUNT, "-p", dmg]);
  const sig = r.stdout.trim();
  if (!r.ok || !sig) throw new Error(`sign_update failed: ${r.out.trim()}`);
  return sig;
}

/** The live appcast: { feed } (null when the bucket has none yet) or { reachable: false } when it can't be read. */
export async function fetchFeed(url = FEED_URL) {
  try {
    // A query string the edge hasn't cached, so a just-published feed is read as it is now.
    const res = await fetch(`${url}?release=${Date.now()}`, { cache: "no-store", headers: { "cache-control": "no-cache" } });
    // A 404 means "no feed yet" only when R2 (through Cloudflare) says it; before the custom domain exists the name
    // falls through to Vercel's wildcard, which also answers 404.
    const server = res.headers.get("server") ?? "unknown";
    if (!/cloudflare/i.test(server)) return { reachable: false, why: `served by ${server}, not the R2 bucket (HTTP ${res.status})` };
    if (res.status === 404) return { reachable: true, feed: null };
    if (!res.ok) return { reachable: false, why: `HTTP ${res.status}` };
    return { reachable: true, feed: await res.text() };
  } catch (e) {
    return { reachable: false, why: e.cause?.code ?? e.message };
  }
}

/** Release notes: --notes FILE, else the annotated tag's message, else commit subjects since the last mac-v tag. */
export function releaseNotes({ file, tagNotes }) {
  if (file) return readFileSync(resolve(file), "utf8").trim();
  if (tagNotes) return tagNotes;
  const previous = git("describe", "--tags", "--abbrev=0", "--match", "mac-v*", "HEAD^").stdout.trim();
  const range = previous ? `${previous}..HEAD` : "HEAD~20..HEAD";
  return git("log", "--no-merges", "--format=- %s", range, "--", MAC).stdout.trim();
}

/** Wrangler from the relay's devDependencies (no download), else npx. */
function wrangler() {
  const local = join(MAC, "..", "relay", "node_modules", ".bin", "wrangler");
  return existsSync(local) ? [local, []] : ["npx", ["--yes", "wrangler@4"]];
}

/** Uploads the DMG, checks updates.climbos.app serves it at the right size, then uploads the appcast. */
export async function publish(plan) {
  const [cmd, pre] = wrangler();
  const [dmg, appcast] = plan;
  console.log(`Uploading ${dmg.key} (${(statSync(dmg.file).size / 1e6).toFixed(1)} MB)`);
  run(cmd, [...pre, ...dmg.args]);
  // Don't point the feed at a DMG Macs can't download: wait until the custom domain serves it whole.
  const size = statSync(dmg.file).size;
  let served = null;
  for (let i = 0; i < 10 && served !== size; i++) {
    if (i) await new Promise((r) => setTimeout(r, 3000));
    try {
      const res = await fetch(`${dmg.url}?release=${Date.now()}`, { method: "HEAD", cache: "no-store" });
      served = res.ok ? Number(res.headers.get("content-length")) : null;
    } catch {
      served = null;
    }
  }
  if (served !== size) throw new Error(`${dmg.url} isn't served at ${size} bytes (got ${served ?? "nothing"}); the appcast was NOT uploaded. Check the custom domain (apps/mac/updates/README.md), then run --publish again (the feed still has the old latest build, so it reuses this number).`);
  console.log(`  ok  ${dmg.url} serves ${size} bytes`);
  console.log(`Uploading ${appcast.key}`);
  run(cmd, [...pre, ...appcast.args]);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const mode = opts.publish ? "release and publish" : opts.release ? "release, not published" : opts.notarize ? "dry run with notarization" : "dry run";

  step(`Checking (${mode})`);
  const id = identity();
  const { version, tag, annotated, notes: tagNotes } = versionInfo();
  const warnings = [];
  const blockers = [];
  const live = await fetchFeed();
  let next;
  try {
    next = nextBuild({ feed: live.feed ?? null, reachable: live.reachable, flag: opts.build });
  } catch (e) {
    if (opts.release || live.reachable) throw e;
    // A dry run can go on without the feed (before updates.climbos.app exists).
    warnings.push(`${e.message} (${live.why}); this dry run uses build 1.`);
    next = { build: 1, source: "dry run without the feed" };
  }
  const build = next.build;
  // Publishing without reading the feed would drop its older items (and the DMG check needs the domain anyway).
  if (opts.publish && !live.reachable) blockers.push(`Couldn't read ${FEED_URL} (${live.why}): set up the bucket's custom domain first (apps/mac/updates/README.md).`);
  else if (!live.reachable && next.source !== "dry run without the feed") warnings.push(`Couldn't read ${FEED_URL} (${live.why}); the new appcast has only this release.`);
  (opts.release ? blockers : warnings).push(
    ...(!tag ? [`HEAD has no mac-v${version} tag (git tag -a mac-v${version} -m "- What changed"); its message is the release notes.`] : []),
    ...(tag && !annotated && !opts.notes ? [`${tag} is a lightweight tag; use an annotated one (or --notes FILE) so the release has notes.`] : []),
    ...(git("status", "--porcelain", "--", MAC, join(MAC, "..", "web"), join(MAC, "..", "..", "packages")).stdout.trim() ? ["Uncommitted changes in apps/mac, apps/web or packages would ship."] : []),
  );
  const key = checkSparkleKey();
  (opts.release ? blockers : warnings).push(...key.problems);
  for (const w of warnings) console.log(`  warning: ${w}`);
  if (blockers.length) throw new Error(`Not releasable:\n  ${blockers.join("\n  ")}`);
  console.log(`${NAME} ${version} (build ${build}: ${next.source}), signing as ${IDENTITY_NAME}`);

  const out = resolve(opts.out ?? join(MAC, "release", `${version}-${build}`));
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  step(`Bundling Node ${NODE_MAJOR} (arm64)`);
  const n = prepareNode({ release: true });
  console.log(`${n.copied ? "Copied" : "Already in place"}: ${n.source} → ${n.dest}`);

  step("Building the engine, the web app and the UI");
  run("node", ["scripts/build-engine.mjs"], { cwd: MAC });
  if (opts.skipWeb && existsSync(join(MAC, "dist-web")) && existsSync(join(MAC, "migrations"))) console.log("Reusing dist-web/ and migrations/ (--skip-web)");
  else run("node", ["scripts/build-web.mjs"], { cwd: MAC });
  run("npx", ["vite", "build"], { cwd: MAC });

  step("tauri build (release, arm64, unsigned)");
  const config = join(out, "tauri.release.json");
  // beforeBuildCommand is null: the step above built everything. Signing happens below, not in Tauri.
  writeFileSync(config, JSON.stringify({ version, build: { beforeBuildCommand: null }, bundle: { macOS: { bundleVersion: String(build), signingIdentity: null } } }));
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^APPLE_|^TAURI_SIGNING_/.test(k)) delete env[k];
  run("npx", ["tauri", "build", "--target", TARGET, "--bundles", "app", "--no-sign", "--config", config], { cwd: MAC, env });
  const built = join(TAURI, "target", TARGET, "release", "bundle", "macos", `${NAME}.app`);
  if (!existsSync(built)) throw new Error(`tauri build made no ${built}`);
  const app = join(out, `${NAME}.app`);
  run("ditto", [built, app]);

  step("Signing with Developer ID, inside out");
  signApp(app, id);

  step("Checking the app");
  const { problems, notes: checks } = verifyApp(app, { version, build });
  for (const c of checks) console.log(`  ok  ${c}`);
  if (opts.launchCheck) {
    const r = await launchCheck(app, out);
    if (!r.alive) problems.push(`the app quit during the launch check:\n${r.log}`);
    if (!r.engine) problems.push("the engine didn't start on the bundled Node");
    if (!r.web) problems.push(`the web app's server didn't start on the bundled Node:\n${r.log}`);
    if (r.alive && r.engine && r.web) console.log("  ok  opens; engine and web server run on Contents/MacOS/node (scratch data, updates off)");
  }
  if (problems.length) throw new Error(`The app isn't fit to release:\n  ${problems.join("\n  ")}`);

  step("Making the disk image");
  const file = dmgKey(version, build);
  const dmg = join(out, file);
  console.log(`Made with ${makeDmg(app, dmg)}`);
  run("codesign", ["--sign", id, "--timestamp", dmg]);

  let notarized = false;
  if (opts.notarize) {
    step("Notarizing (usually a few minutes)");
    notarize(dmg);
    notarized = true;
    const gate = read("spctl", ["-a", "-t", "exec", "-vv", app]).out;
    console.log(`  app: ${/source=([^\n]*)/.exec(gate)?.[1] ?? gate.trim()}`);
  } else console.log("\nNot notarized (dry run). Add --notarize to notarize and staple.");

  step("Signing for Sparkle");
  const signature = sparkleSignature(dmg);
  if (signature) console.log(`EdDSA signature made with the Keychain's "${ACCOUNT}" key.`);
  else console.log(`Skipped: no Sparkle key for "${ACCOUNT}" in the Keychain yet (the owner runs apps/mac/vendor/Sparkle/bin/generate_keys --account ${ACCOUNT}).`);

  step(`Writing the appcast (newest ${KEEP} items)`);
  const notes = releaseNotes({ file: opts.notes, tagNotes });
  const item = renderItem({ version, build, signature: signature ?? "MISSING-NO-CLIMBOS-SPARKLE-KEY", length: statSync(dmg).size, notes });
  const appcastPath = join(out, "appcast.xml");
  writeFileSync(appcastPath, writeAppcast({ existing: live.feed ?? null, item }));
  console.log(`${appcastPath}\n${item}`);
  const plan = uploadPlan({ dmgPath: dmg, dmgFile: file, appcastPath });
  const [wcmd, wpre] = wrangler();
  const commands = plan.map((p) => [wcmd, ...wpre, ...p.args].map((a) => (/[\s;]/.test(a) ? JSON.stringify(a) : a)).join(" "));
  writeFileSync(
    join(out, "release.json"),
    `${JSON.stringify({ version, build, buildSource: next.source, mode, notarized, published: false, at: new Date().toISOString(), sha256: createHash("sha256").update(readFileSync(dmg)).digest("hex"), uploads: plan.map(({ args, ...p }) => p) }, null, 2)}\n`,
  );

  if (opts.publish) {
    step(`Publishing to ${FEED_URL}`);
    await publish(plan);
    const log = JSON.parse(readFileSync(join(out, "release.json"), "utf8"));
    writeFileSync(join(out, "release.json"), `${JSON.stringify({ ...log, published: true }, null, 2)}\n`);
  } else {
    step("Upload: NOT sent (dry run). --publish would run, in this order:");
    for (const c of commands) console.log(`  ${c}`);
    console.log(`  then check ${plan[0].url} is served at ${statSync(dmg).size} bytes before uploading the appcast.`);
  }

  const ls = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
  for (const a of [built, app]) spawnSync(ls, ["-u", a], { stdio: "ignore" });
  console.log(`\n\x1b[32m✓ ${NAME} ${version} (${build}): ${notarized ? "signed, notarized and stapled" : "signed, not notarized"}. ${opts.publish ? `Published to ${FEED_URL}.` : "Nothing was uploaded."}\x1b[0m`);
  console.log(`  app      ${app}\n  dmg      ${dmg}\n  appcast  ${appcastPath}\n  log      ${join(out, "release.json")}`);
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(`\x1b[31m✗ ${e.message ?? e}\x1b[0m`);
    process.exit(1);
  });
}
