// Error tracking (Sentry) settings baked into a build: the DSN and the
// environment. The DSN comes from CLIMBOS_SENTRY_DSN, else the login
// Keychain item "climbos-sentry-dsn" (add it once with:
//   security add-generic-password -s climbos-sentry-dsn -a climbos -w '<DSN>'
// ). It is never committed: the repository is public and a DSN lets anyone
// send events to the project. Without a DSN the app sends nothing.
//
// The environment is CLIMBOS_SENTRY_ENVIRONMENT, else "local" (everyday
// builds); release.mjs sets "production".
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MAC = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The DSN, or "" when none is set up. */
export function sentryDsn() {
  const fromEnv = process.env.CLIMBOS_SENTRY_DSN?.trim();
  if (fromEnv !== undefined) return fromEnv;
  if (process.platform !== "darwin") return "";
  const r = spawnSync("security", ["find-generic-password", "-s", "climbos-sentry-dsn", "-w"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

export function sentryEnvironment() {
  return process.env.CLIMBOS_SENTRY_ENVIRONMENT?.trim() || "local";
}

/**
 * What cargo needs at build time (src-tauri/build.rs reruns when they change): the DSN for the pages' Content
 * Security Policy and the shell's own error reports, the environment and the release. Never printed.
 */
export function rustErrorTrackingEnv() {
  return { CLIMBOS_SENTRY_DSN: sentryDsn(), CLIMBOS_SENTRY_ENVIRONMENT: sentryEnvironment(), CLIMBOS_SENTRY_RELEASE: sentryRelease() };
}

/** "climbos-mac@<version>", the release every part of the app reports under. */
export function sentryRelease() {
  return `climbos-mac@${appVersion()}`;
}

/** The version people see (apps/mac/VERSION, scripts/version.mjs); release.mjs passes its own in CLIMBOS_VERSION. */
export function appVersion() {
  return process.env.CLIMBOS_VERSION?.trim() || readFileSync(join(MAC, "VERSION"), "utf8").trim();
}
