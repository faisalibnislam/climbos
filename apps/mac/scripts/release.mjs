#!/usr/bin/env node
// Builds a climbOS for Mac release and publishes it to climbOS's own update feed: Developer ID (team 7K32QQ2FX8),
// hardened runtime, the designed DMG, notarized and stapled; the app as a .app.tar.gz signed for Tauri's updater
// (stage 5) and the DMG signed for Sparkle (the Mac's updater; copies on 1.2.00 to 1.2.05 use the Tauri feed); then the
// downloads and both feeds (tauri/latest.json, tauri/beta.json, appcast.xml) uploaded to the climbos-updates R2
// bucket (https://updates.climbos.app, apps/mac/updates/README.md).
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
//   --skip-perf      skip the performance check (dry runs only). By default the signed app is opened on a scratch
//                    data folder and its launch time and memory are checked against apps/mac/perf-budgets.json
//                    (scripts/perf-check.mjs); a build over budget isn't fit to release
//   --out DIR        where the app, DMG and appcast go (default apps/mac/release/<version>-<build>, gitignored)
//
// Steps: Node 24 sidecar → engine + web + UI → `tauri build` (arm64, release, unsigned) → sign inside out: native
// addons and other Mach-O files in Resources, the Node sidecar (node.entitlements), Sparkle's XPC services,
// Autoupdate, Updater.app and framework, then the app (climbOS.entitlements) → checks → DMG (climbOS's own design,
// apps/mac/dmg, with the vendored dmgbuild; else a plain hdiutil one) → sign the DMG → notarize + staple → Sparkle EdDSA
// signature (sign_update --account climbos) → appcast (the live feed's items + this one, newest 10) → the stapled
// app as climbOS-<version>-<build>-aarch64.app.tar.gz, signed with the Keychain's Tauri updater key
// (scripts/updater-key.mjs) → tauri/latest.json and tauri/beta.json → with --publish: `wrangler r2 object put` the
// DMG and the tarball, check both are served, then the appcast and the manifests.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareNode, NODE_MAJOR } from "./prepare-node.mjs";
import { PG_VERSION, SHIPPED_BINS, buildPostgres, copyRuntime, postgresMachOs } from "./build-postgres.mjs";
import { PRODUCTION_AUTH_URL, authUrl } from "./auth-config.mjs";
import { rustErrorTrackingEnv } from "./error-tracking-config.mjs";
import { ACCOUNT, SPARKLE_BIN, checkSparkleKey, keychainKey } from "./check-sparkle-key.mjs";
import { DEVELOPER_ID, TEAM, findIdentity, machOFiles, signApp } from "./signing.mjs";
import { FEED_URL, KEEP, dmgKey, nextBuild, renderItem, uploadPlan, writeAppcast } from "./appcast.mjs";
import { makeDesignedDmg } from "../dmg/make-dmg.mjs";
import { bumpVersion, readVersion, toSemver, writeVersion } from "./version.mjs";
import { BUDGETS_FILE, overBudget, perfCheck } from "./perf-check.mjs";
import { checkUpdaterKey, updaterSecrets } from "./updater-key.mjs";
import { BETA_URL, feedsFor, renderManifest, semverOf, tarballKey, tauriUploadPlan } from "./tauri-feed.mjs";

export { TEAM };
export const IDENTITY_NAME = `Developer ID Application: Abu Mohammad Faisal (${TEAM})`;
export const BUNDLE_ID = "app.climbos.climbOS";
export const NOTARY_PROFILE = process.env.NOTARY_PROFILE ?? "airly-notary";
export const NAME = "climbOS";
const TARGET = "aarch64-apple-darwin";
const MAC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TAURI = join(MAC, "src-tauri");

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
  const bump = value("--bump");
  if (argv.includes("--bump") && !["patch", "update", "major", "current"].includes(bump ?? "")) throw new Error("--bump takes patch, update, major or current.");
  if (bump && !release) throw new Error("--bump changes the version, so it goes with --release or --publish.");
  const notes = value("--notes");
  if (argv.includes("--notes") && (!notes || notes.startsWith("--"))) throw new Error("--notes takes a file.");
  if (argv.includes("--skip-perf") && release) throw new Error("A release always runs the performance check (--skip-perf is for dry runs).");
  return {
    publish,
    release,
    notarize: release || argv.includes("--notarize"),
    notes,
    skipWeb: argv.includes("--skip-web"),
    launchCheck: argv.includes("--launch-check"),
    perfCheck: !argv.includes("--skip-perf"),
    build,
    bump,
    majorApproved: argv.includes("--major-approved"),
    out: value("--out"),
  };
}

/** The version: the mac-v<version> tag on HEAD, else apps/mac/VERSION (dry runs). */
export function versionInfo() {
  const conf = readVersion();
  const tags = git("tag", "--points-at", "HEAD").stdout.split("\n").filter((t) => /^mac-v\d+\.\d+(\.\d+)?(-beta\.\d+)?$/.test(t));
  const tag = tags[0];
  if (!tag) return { version: conf, tag: null, notes: "" };
  const annotated = git("cat-file", "-t", tag).stdout.trim() === "tag";
  const notes = annotated ? git("tag", "-l", "--format=%(contents)", tag).stdout.replace(/-----BEGIN PGP[\s\S]*$/, "").trim() : "";
  return { version: tag.slice("mac-v".length), tag, annotated, notes };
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
  problems.push(...postgresProblems(app, signedBy, notes));
  const appEnt = read("codesign", ["-d", "--entitlements", "-", "--xml", app]).out;
  for (const banned of ["get-task-allow", "com.apple.security.app-sandbox", "com.apple.security.cs.allow-jit"]) if (appEnt.includes(banned)) problems.push(`the app's entitlements have ${banned}`);
  // The assistant's voice input needs the microphone under the hardened runtime, and macOS asks with this text.
  if (!appEnt.includes("com.apple.security.device.audio-input")) problems.push("the app's entitlements lack com.apple.security.device.audio-input (voice input)");
  if (!plist(info, "NSMicrophoneUsageDescription")) problems.push("Info.plist has no NSMicrophoneUsageDescription (voice input)");
  const unsigned = machOFiles(join(app, "Contents", "Resources")).filter((f) => !read("codesign", ["-dv", "--verbose=2", f]).out.includes(`TeamIdentifier=${TEAM}`));
  if (unsigned.length) problems.push(`native files not signed by the team:\n    ${unsigned.join("\n    ")}`);
  // DuckDB is in the shell binary (src-tauri/directory, stage 2): a leftover node-api copy would be a second DuckDB.
  if (existsSync(join(app, "Contents", "Resources", "dist-engine", "node_modules", "@duckdb"))) problems.push("@duckdb/node-api is in the bundle (DuckDB runs in the shell now)");
  else notes.push("DuckDB built into the shell (no node-api copy)");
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

/**
 * The bundled PostgreSQL (Resources/postgres, plan section 2): the programs climbOS runs are there, signed by the team
 * with the hardened runtime, are version PG_VERSION, and link nothing outside the bundle and the system.
 */
export function postgresProblems(app, signedBy, notes = []) {
  const problems = [];
  const dir = join(app, "Contents", "Resources", "postgres");
  if (!existsSync(join(dir, "bin", "postgres"))) return ["no PostgreSQL at Contents/Resources/postgres (scripts/build-postgres.mjs)"];
  for (const b of SHIPPED_BINS) {
    const p = join(dir, "bin", b);
    if (!existsSync(p)) problems.push(`PostgreSQL's ${b} is missing`);
    else if (!signedBy(p)) problems.push(`postgres/bin/${b} isn't signed with the team's Developer ID and hardened runtime`);
  }
  if (!existsSync(join(dir, "lib", "pg_trgm.dylib")) && !existsSync(join(dir, "lib", "postgresql", "pg_trgm.dylib"))) problems.push("PostgreSQL has no pg_trgm");
  const v = read(join(dir, "bin", "postgres"), ["--version"]).stdout.trim();
  if (!v.includes(`PostgreSQL) ${PG_VERSION}`)) problems.push(`bundled PostgreSQL says "${v || "nothing"}", expected ${PG_VERSION}`);
  else notes.push(`bundled ${v}, ${postgresMachOs(dir).length} programs and libraries`);
  for (const f of postgresMachOs(dir)) {
    for (const line of read("otool", ["-L", f]).stdout.split("\n").slice(1)) {
      const lib = line.trim().split(" (")[0];
      if (lib && !lib.startsWith("@loader_path/") && !lib.startsWith("@rpath/") && !lib.startsWith("/usr/lib/") && !lib.startsWith("/System/")) problems.push(`${f.slice(dir.length + 1)} links ${lib} (outside the bundle)`);
    }
  }
  return problems;
}

/** The executable a process runs (its first text mapping), whatever title it gives itself (Next's is "next-server"). */
const executableOf = (pid) => /^n(.*)$/m.exec(read("lsof", ["-a", "-p", String(pid), "-d", "txt", "-Fn"]).stdout)?.[1] ?? "";
const alive = (pid) => spawnSync("kill", ["-0", String(pid)]).status === 0;

/** Opens the signed app on a scratch data folder with updates off, signed in as a scratch person (no Google, the relay
 * and the local network off); checks the shell stays up, the background window opens the database, the engine runs on
 * the bundled Node, and the window shows the desktop bundle on the shell's climbos:// scheme with no local web server
 * (the engine listens on no TCP port) and no interface process (stage 5). */
export async function launchCheck(app, out) {
  const data = mkdtempSync(join(out, "launch-check-"));
  const exe = join(app, "Contents", "MacOS", plist(join(app, "Contents", "Info.plist"), "CFBundleExecutable"));
  const node = join(app, "Contents", "MacOS", "node");
  const env = { ...process.env, CLIMBOS_DATA_DIR: data, CLIMBOS_UPDATES: "off", CLIMBOS_NODE: "/nonexistent", CLIMBOS_PERF_TRACE: "1", CLIMBOS_DEV_USER: "Launch Check <launch-check@climbos.test>", CLIMBOS_DEV_TEAM: "start", CLIMBOS_LAN: "off", CLIMBOS_RELAY_URL: "http://127.0.0.1:9" };
  const child = spawn(exe, [], { env, stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  child.stderr.on("data", (d) => (log += d));
  const result = { alive: false, engine: false, web: false, postgres: false, localServer: false, listening: [], interfaceProcesses: 0, log: "" };
  const helpers = () => {
    try {
      return JSON.parse(readFileSync(join(data, "helpers.json"), "utf8"));
    } catch {
      return [];
    }
  };
  let engine = null;
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline && child.exitCode === null) {
    await new Promise((r) => setTimeout(r, 1000));
    engine ??= read("pgrep", ["-f", join(app, "Contents", "Resources", "dist-engine")]).stdout.trim().split("\n")[0] || null;
    result.engine = Boolean(engine) && executableOf(engine) === node;
    // The bundle in the window, from the shell's scheme (the shell logs each page the main window loads).
    result.web = /\[perf\] page_loaded \d+ climbos:\/\/localhost\/app/.test(log) && /interface on climbos:\/\/localhost, no local server/.test(log);
    // The bundled PostgreSQL started on the scratch folder and the window uses it (postgres.rs, window/db.ts).
    result.postgres = /\[postgres\] ready in \d+ ms/.test(log) && existsSync(join(data, "postgres", "PG_VERSION"));
    if (result.engine && result.web) {
      // Still up a few seconds later, with no interface server beside the engine and no port open by it?
      await new Promise((r) => setTimeout(r, 5000));
      result.interfaceProcesses = helpers().filter((pid) => alive(pid)).length;
      result.localServer = /local server at http/.test(log);
      result.listening = read("lsof", ["-a", "-p", engine, "-iTCP", "-sTCP:LISTEN", "-P", "-n", "-Fn"]).stdout.split("\n").filter((l) => l.startsWith("n")).map((l) => l.slice(1));
      break;
    }
  }
  result.alive = child.exitCode === null;
  // Quit like the app does: the shell, then the engine's process group, then anything still listed.
  child.kill("SIGTERM");
  if (engine) spawnSync("kill", ["-TERM", `-${engine}`]);
  await new Promise((r) => setTimeout(r, 3000));
  for (const pid of [engine, ...helpers()].filter(Boolean)) if (alive(pid) && executableOf(pid) === node) spawnSync("kill", ["-KILL", `-${pid}`]);
  if (child.exitCode === null) child.kill("SIGKILL");
  result.log = log.split("\n").filter((l) => !l.startsWith("[jobs]")).slice(-15).join("\n");
  rmSync(data, { recursive: true, force: true });
  return result;
}

/** climbOS's own designed disk image (apps/mac/dmg); a plain one if that can't be made. */
export function makeDmg(app, dmg) {
  rmSync(dmg, { force: true });
  try {
    makeDesignedDmg(app, NAME, dmg);
    return "climbOS's disk image design (apps/mac/dmg)";
  } catch (e) {
    console.log(`The designed disk image failed (${e instanceof Error ? e.message : String(e)}); making a plain one instead.`);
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

/** The order uploads go in: the downloads (DMG, the Tauri tarball) first, then the feeds that point at them. */
export function publishOrder(plan) {
  const isFeed = (p) => p.cacheControl === "no-cache";
  return { downloads: plan.filter((p) => !isFeed(p)), feeds: plan.filter(isFeed) };
}

/**
 * Uploads the DMG and the Tauri tarball, checks updates.climbos.app serves each at the right size, then uploads the
 * feeds: the Sparkle appcast (the Mac's updater) and the Tauri manifests (the fallback, and copies on 1.2.00 to 1.2.05).
 */
export async function publish(plan) {
  const [cmd, pre] = wrangler();
  const { downloads, feeds } = publishOrder(plan);
  for (const d of downloads) {
    console.log(`Uploading ${d.key} (${(statSync(d.file).size / 1e6).toFixed(1)} MB)`);
    run(cmd, [...pre, ...d.args]);
  }
  // Don't point a feed at a file Macs can't download: wait until the custom domain serves each whole.
  for (const d of downloads) {
    const size = statSync(d.file).size;
    let served = null;
    for (let i = 0; i < 10 && served !== size; i++) {
      if (i) await new Promise((r) => setTimeout(r, 3000));
      try {
        const res = await fetch(`${d.url}?release=${Date.now()}`, { method: "HEAD", cache: "no-store" });
        served = res.ok ? Number(res.headers.get("content-length")) : null;
      } catch {
        served = null;
      }
    }
    if (served !== size) throw new Error(`${d.url} isn't served at ${size} bytes (got ${served ?? "nothing"}); no feed was uploaded. Check the custom domain (apps/mac/updates/README.md), then run --publish again (the feed still has the old latest build, so it reuses this number).`);
    console.log(`  ok  ${d.url} serves ${size} bytes`);
  }
  for (const f of feeds) {
    console.log(`Uploading ${f.key}`);
    run(cmd, [...pre, ...f.args]);
  }
}

/** The signed app as the Tauri updater's package: <out>/<name>.app.tar.gz with climbOS.app at its root. */
export function makeTarball(app, file) {
  rmSync(file, { force: true });
  // No AppleDouble (._*) files; symlinks inside frameworks stay symlinks.
  run("tar", ["-czf", file, "-C", dirname(app), basename(app)], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  return file;
}

/** Signs the tarball with the Keychain's Tauri updater key, the version bound in; returns the signature (base64). */
export function updaterSignature(file, version) {
  const r = spawnSync("npx", ["tauri", "signer", "sign", "--app-version", semverOf(version), file], { cwd: MAC, env: { ...process.env, ...updaterSecrets() }, encoding: "utf8" });
  // Never echo the command's output: it could carry the key's comment lines.
  if (r.status !== 0 || !existsSync(`${file}.sig`)) throw new Error(`tauri signer sign failed (exit ${r.status}).`);
  return readFileSync(`${file}.sig`, "utf8").trim();
}

/**
 * --bump: sets the release's version (scripts/version.mjs: patch, update, or major with --major-approved; "current"
 * releases VERSION as it is), commits the version files and tags HEAD mac-v<version> with the release notes (--notes
 * FILE, else the commit subjects since the previous mac-v tag). Versions change only here, never in development.
 */
export function prepareRelease(opts) {
  if (git("status", "--porcelain").stdout.trim()) throw new Error("--bump needs a clean working tree (commit first).");
  const current = readVersion();
  const version = opts.bump === "current" ? current : bumpVersion(current, opts.bump, { majorApproved: opts.majorApproved });
  const tag = `mac-v${version}`;
  if (git("tag", "-l", tag).stdout.trim()) throw new Error(`${tag} already exists.`);
  if (version !== current) {
    const files = writeVersion(version).map((f) => join(MAC, f));
    run("git", ["add", ...files]);
    run("git", ["commit", "-q", "-m", `climbOS for Mac ${version}`]);
  }
  const previous = git("describe", "--tags", "--abbrev=0", "--match", "mac-v*", "HEAD^").stdout.trim();
  const subjects = git("log", "--format=- %s", "--no-merges", ...(previous ? [`${previous}..HEAD`] : ["-20"]), "--", MAC, join(MAC, "..", "web"), join(MAC, "..", "..", "packages")).stdout.trim();
  const notes = opts.notes ? readFileSync(opts.notes, "utf8").trim() : subjects || "- Fixes and improvements";
  run("git", ["tag", "-a", tag, "-m", notes]);
  console.log(`Version ${current} → ${version}, tagged ${tag}`);
  return version;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.bump) prepareRelease(opts);
  const mode = opts.publish ? "release and publish" : opts.release ? "release, not published" : opts.notarize ? "dry run with notarization" : "dry run";

  step(`Checking (${mode})`);
  // Always Developer ID (teammates' Macs and notarization need it); CLIMBOS_SIGN_IDENTITY is for local builds only.
  const { id } = findIdentity(DEVELOPER_ID);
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
  // The Tauri updater (stage 5): an app shipped with the wrong public key could never update again.
  (opts.release ? blockers : warnings).push(...checkUpdaterKey());
  const liveBeta = await fetchFeed(BETA_URL);
  for (const w of warnings) console.log(`  warning: ${w}`);
  if (blockers.length) throw new Error(`Not releasable:\n  ${blockers.join("\n  ")}`);
  console.log(`${NAME} ${version} (build ${build}: ${next.source}), signing as ${IDENTITY_NAME}`);

  const out = resolve(opts.out ?? join(MAC, "release", `${version}-${build}`));
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  step(`PostgreSQL ${PG_VERSION} (built once per version, then from the cache)`);
  copyRuntime(buildPostgres().prefix);

  step(`Bundling Node ${NODE_MAJOR} (arm64)`);
  const n = prepareNode({ release: true });
  console.log(`${n.copied ? "Copied" : "Already in place"}: ${n.source} → ${n.dest}`);

  step("Building the engine, the web app and the UI");
  // Error reports from this build say "production" and this version (scripts/error-tracking-config.mjs).
  process.env.CLIMBOS_SENTRY_ENVIRONMENT = "production";
  process.env.CLIMBOS_VERSION = version;
  // Sign-in service (scripts/auth-config.mjs): the production Convex deployment once PRODUCTION_AUTH_URL is filled in;
  // until then release builds use the committed dev URL (or CLIMBOS_AUTH_URL from the environment).
  if (PRODUCTION_AUTH_URL && !process.env.CLIMBOS_AUTH_URL) process.env.CLIMBOS_AUTH_URL = PRODUCTION_AUTH_URL;
  console.log(`Sign-in service: ${authUrl()}`);
  run("node", ["scripts/build-engine.mjs"], { cwd: MAC });
  if (opts.skipWeb && existsSync(join(MAC, "dist-web")) && existsSync(join(MAC, "migrations"))) console.log("Reusing dist-web/ and migrations/ (--skip-web)");
  else run("node", ["scripts/build-web.mjs"], { cwd: MAC });
  run("npx", ["vite", "build"], { cwd: MAC });

  step("tauri build (release, arm64, unsigned)");
  const config = join(out, "tauri.release.json");
  // beforeBuildCommand is null: the step above built everything. Signing happens below, not in Tauri.
  // Tauri needs semver (1.0.5); the app shows the release's own form (1.0.05), set in Info.plist below before signing.
  writeFileSync(config, JSON.stringify({ version: toSemver(version), build: { beforeBuildCommand: null }, bundle: { macOS: { bundleVersion: String(build), signingIdentity: null } } }));
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^APPLE_|^TAURI_SIGNING_/.test(k)) delete env[k];
  // The shell's error tracking and the pages' Content Security Policy name the DSN at build time (src-tauri/src/api/csp.rs).
  Object.assign(env, rustErrorTrackingEnv());
  run("npx", ["tauri", "build", "--target", TARGET, "--bundles", "app", "--no-sign", "--config", config], { cwd: MAC, env });
  const built = join(TAURI, "target", TARGET, "release", "bundle", "macos", `${NAME}.app`);
  if (!existsSync(built)) throw new Error(`tauri build made no ${built}`);
  const app = join(out, `${NAME}.app`);
  run("ditto", [built, app]);
  run("/usr/libexec/PlistBuddy", ["-c", `Set :CFBundleShortVersionString ${version}`, join(app, "Contents", "Info.plist")]);

  step("Signing with Developer ID, inside out");
  signApp(app, id);

  step("Checking the app");
  const { problems, notes: checks } = verifyApp(app, { version, build });
  for (const c of checks) console.log(`  ok  ${c}`);
  if (opts.launchCheck) {
    const r = await launchCheck(app, out);
    if (!r.alive) problems.push(`the app quit during the launch check:\n${r.log}`);
    if (!r.engine) problems.push("the engine didn't start on the bundled Node");
    if (!r.postgres) problems.push(`the bundled PostgreSQL didn't start:\n${r.log}`);
    if (!r.web) problems.push(`the window didn't show the desktop bundle from climbos://:\n${r.log}`);
    if (r.interfaceProcesses) problems.push(`${r.interfaceProcesses} interface process(es) beside the engine (the shell serves the bundle)`);
    if (r.localServer || r.listening.length) problems.push(`the engine started a local web server (${r.listening.join(", ") || "logged"}); window mode has none`);
    if (r.alive && r.engine && r.web && r.postgres && !r.interfaceProcesses && !r.localServer && !r.listening.length) console.log("  ok  opens; PostgreSQL starts from the bundle, the window owns the database, the engine runs on Contents/MacOS/node, the shell shows the desktop bundle on climbos:// and no local web server runs (scratch data, updates off)");
  }
  if (opts.perfCheck) {
    // Launch time and memory against the budgets: idle, then after a round of the main pages. No soak here; run
    // scripts/perf-check.mjs --app <app> for the 10-minute leak check.
    step("Checking launch time and memory (perf-budgets.json)");
    const result = await perfCheck({ app, idle: 30, soak: 0, pages: 1, companies: 2000, heap: false, keep: false });
    const over = overBudget(result, JSON.parse(readFileSync(BUDGETS_FILE, "utf8")));
    console.log(`  launch: first window ${result.launch.firstWindow} ms, ready ${result.launch.ready} ms; memory idle ${result.idle.total} MB, after pages ${result.pages.total} MB`);
    if (over.length) problems.push(`over the performance budget (${BUDGETS_FILE}):\n    ${over.join("\n    ")}`);
    else console.log("  ok  within the launch time and memory budgets");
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

  step("Packaging for the Tauri updater");
  // The app inside the notarized DMG is notarized too; stapling it lets the tarball's copy open offline.
  if (notarized) run("xcrun", ["stapler", "staple", "-q", app]);
  const tarKey = tarballKey(version, build);
  const tarball = makeTarball(app, join(out, basename(tarKey)));
  let updaterSig = null;
  try {
    updaterSig = updaterSignature(tarball, version);
    console.log(`Signed ${basename(tarball)} (${(statSync(tarball).size / 1e6).toFixed(1)} MB) with the Keychain's Tauri updater key, version ${semverOf(version)} bound in.`);
  } catch (e) {
    if (opts.release) throw e;
    console.log(`Skipped the updater signature: ${e.message}`);
  }
  const notesText = releaseNotes({ file: opts.notes, tagNotes });
  const manifest = renderManifest({ version, notes: notesText, signature: updaterSig ?? "MISSING", url: `https://updates.climbos.app/${tarKey}` });
  const feeds = feedsFor({ manifest, liveBeta: liveBeta.feed ?? null });
  const latestPath = feeds.latest ? join(out, "latest.json") : null;
  const betaPath = join(out, "beta.json");
  if (latestPath) writeFileSync(latestPath, `${JSON.stringify(feeds.latest, null, 2)}\n`);
  writeFileSync(betaPath, `${JSON.stringify(feeds.beta, null, 2)}\n`);
  console.log(`${latestPath ?? "(beta release: latest.json unchanged)"}\n${betaPath}`);

  step("Signing for Sparkle (the Mac's updater: the appcast)");
  const signature = sparkleSignature(dmg);
  if (signature) console.log(`EdDSA signature made with the Keychain's "${ACCOUNT}" key.`);
  else console.log(`Skipped: no Sparkle key for "${ACCOUNT}" in the Keychain yet (the owner runs apps/mac/vendor/Sparkle/bin/generate_keys --account ${ACCOUNT}).`);

  step(`Writing the appcast (newest ${KEEP} items)`);
  const notes = notesText;
  const item = renderItem({ version, build, signature: signature ?? "MISSING-NO-CLIMBOS-SPARKLE-KEY", length: statSync(dmg).size, notes });
  const appcastPath = join(out, "appcast.xml");
  writeFileSync(appcastPath, writeAppcast({ existing: live.feed ?? null, item }));
  console.log(`${appcastPath}\n${item}`);
  const plan = [...uploadPlan({ dmgPath: dmg, dmgFile: file, appcastPath }), ...tauriUploadPlan({ tarPath: tarball, tarKey, latestPath, betaPath })];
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
    console.log(`  uploads go in this order: ${publishOrder(plan).downloads.map((d) => d.key).join(", ")} first, checked as served at their sizes, then ${publishOrder(plan).feeds.map((d) => d.key).join(", ")}.`);
  }

  const ls = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
  for (const a of [built, app]) spawnSync(ls, ["-u", a], { stdio: "ignore" });
  console.log(`\n\x1b[32m✓ ${NAME} ${version} (${build}): ${notarized ? "signed, notarized and stapled" : "signed, not notarized"}. ${opts.publish ? `Published to ${FEED_URL}.` : "Nothing was uploaded."}\x1b[0m`);
  console.log(`  app      ${app}\n  dmg      ${dmg}\n  appcast  ${appcastPath}\n  tarball  ${tarball}\n  manifest ${latestPath ?? betaPath}\n  log      ${join(out, "release.json")}`);
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(`\x1b[31m✗ ${e.message ?? e}\x1b[0m`);
    process.exit(1);
  });
}
