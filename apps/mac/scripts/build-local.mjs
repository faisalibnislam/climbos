#!/usr/bin/env node
// A local (non-release) build of climbOS for this Mac, signed with the team's Apple Development identity instead of
// ad hoc, so macOS keeps its privacy permissions (local network, files) and the Keychain keeps trusting the app
// across rebuilds. Signed inside out exactly like release.mjs (signing.mjs), with the hardened runtime and the same
// entitlements; releases still use Developer ID (release.mjs).
//
//   pnpm --filter @climbos/mac build                 build and sign (src-tauri/target/release/bundle/macos)
//   pnpm --filter @climbos/mac build:install         also put it in ~/Applications/climbOS Dev.app
// Options:
//   --debug          a debug build (tauri build --debug); updates stay off unless CLIMBOS_UPDATES=on
//   --skip-web       reuse dist-web/ and migrations/ (the web build takes a few minutes)
//   --install        copy the signed app to ~/Applications/climbOS Dev.app (not while that copy is running)
//   --ui=<vite|next|hybrid>  the interface (default vite, or CLIMBOS_UI): vite = the desktop bundle served by the
//                    engine, next = the Next.js server of 1.0/1.1, hybrid = both (docs/stage4-conversion.md)
// Environment:
//   CLIMBOS_SIGN_IDENTITY   another identity of team 7K32QQ2FX8 (exact name or SHA-1), or "-" to sign ad hoc
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { rustErrorTrackingEnv } from "./error-tracking-config.mjs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareNode } from "./prepare-node.mjs";
import { buildPostgres, copyRuntime } from "./build-postgres.mjs";
import { APPLE_DEVELOPMENT, TEAM, findIdentity, signApp, signatureOf, verifyStrict } from "./signing.mjs";

const MAC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TAURI = join(MAC, "src-tauri");
export const INSTALLED = join(homedir(), "Applications", "climbOS Dev.app");
// Dev builds are their own app: identifier app.climbos.climbOS.dev, so their own data folder
// (~/Library/Application Support/app.climbos.climbOS.dev) and no updates. They never open the installed app's data
// (two engines on one database corrupted it on 2026-12-01; datalock.rs also refuses that now).
export const DEV_IDENTIFIER = "app.climbos.climbOS.dev";
export const DEV_NAME = "climbOS Dev";

const step = (s) => console.log(`\n\x1b[1m▸ ${s}\x1b[0m`);
const run = (cmd, args, o = {}) => execFileSync(cmd, args, { stdio: "inherit", maxBuffer: 256 * 1024 * 1024, ...o });

/** Checks a signed app: strict verification, and the app and its Node signed by `identity` with the hardened runtime. */
export function checkSigned(app, identity) {
  const problems = [];
  const strict = verifyStrict(app);
  if (strict) problems.push(`codesign --verify --deep --strict: ${strict}`);
  for (const path of [app, join(app, "Contents", "MacOS", "node")]) {
    const sig = signatureOf(path);
    if (!sig.runtime) problems.push(`${path} lacks the hardened runtime`);
    if (identity.adhoc) {
      if (!sig.adhoc) problems.push(`${path} isn't signed ad hoc`);
    } else if (sig.authority !== identity.name || sig.team !== TEAM) problems.push(`${path} is signed by "${sig.authority}" (team ${sig.team}), expected "${identity.name}" (team ${TEAM})`);
  }
  return problems;
}

async function main() {
  const argv = process.argv.slice(2);
  const debug = argv.includes("--debug");
  const profile = debug ? "debug" : "release";

  // Before the long build, so a missing identity fails at once.
  const identity = findIdentity(APPLE_DEVELOPMENT, { override: process.env.CLIMBOS_SIGN_IDENTITY });
  console.log(`Signing as ${identity.name}${identity.adhoc ? "" : ` (team ${TEAM})`}`);

  step("PostgreSQL (built once per version, then from the cache)");
  copyRuntime(buildPostgres().prefix);

  step("Bundling Node, building the engine, the web app and the UI");
  prepareNode();
  run("node", ["scripts/build-engine.mjs"], { cwd: MAC });
  if (argv.includes("--skip-web") && existsSync(join(MAC, "dist-web")) && existsSync(join(MAC, "migrations"))) console.log("Reusing dist-web/ and migrations/ (--skip-web)");
  else {
    const ui = argv.find((a) => a.startsWith("--ui="))?.slice("--ui=".length);
    run("node", ["scripts/build-web.mjs"], { cwd: MAC, env: { ...process.env, ...(ui ? { CLIMBOS_UI: ui } : {}) } });
  }
  run("npx", ["vite", "build"], { cwd: MAC });

  step(`tauri build (${profile}, unsigned; signed below)`);
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^APPLE_|^TAURI_SIGNING_/.test(k)) delete env[k];
  // The shell's error tracking and the pages' Content Security Policy name the DSN at build time (src-tauri/src/api/csp.rs).
  Object.assign(env, rustErrorTrackingEnv());
  const config = { build: { beforeBuildCommand: null }, identifier: DEV_IDENTIFIER, productName: DEV_NAME };
  run("npx", ["tauri", "build", ...(debug ? ["--debug"] : []), "--bundles", "app", "--no-sign", "--config", JSON.stringify(config)], { cwd: MAC, env });
  const app = join(TAURI, "target", profile, "bundle", "macos", `${DEV_NAME}.app`);
  if (!existsSync(app)) throw new Error(`tauri build made no ${app}`);

  step("Signing inside out (hardened runtime, the release entitlements)");
  signApp(app, identity.id, { timestamp: false });
  const problems = checkSigned(app, identity);
  if (problems.length) throw new Error(`The signed app doesn't check out:\n  ${problems.join("\n  ")}`);
  console.log(`  ok  ${app}`);

  if (argv.includes("--install")) {
    step(`Installing to ${INSTALLED}`);
    const running = spawnSync("pgrep", ["-f", join(INSTALLED, "Contents", "MacOS")], { encoding: "utf8" }).stdout.trim();
    if (running) throw new Error(`climbOS Dev is running (pid ${running.split("\n").join(", ")}); quit it and run again.`);
    rmSync(INSTALLED, { recursive: true, force: true });
    run("ditto", [app, INSTALLED]);
    const again = checkSigned(INSTALLED, identity);
    if (again.length) throw new Error(`The installed copy doesn't check out:\n  ${again.join("\n  ")}`);
    console.log(`  ok  ${INSTALLED}`);
  }
  console.log(`\n\x1b[32m✓ climbOS (${profile}) signed as ${identity.name}.\x1b[0m`);
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(`\x1b[31m✗ ${e.message ?? e}\x1b[0m`);
    process.exit(1);
  });
}
