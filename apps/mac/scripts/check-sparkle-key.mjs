// Checks that the Sparkle public key the app ships (SUPublicEDKey in src-tauri/Info.plist, or in a built app's
// Info.plist with --app) is the public half of the climbOS key in this Mac's login Keychain
// (`generate_keys --account climbos`, Keychain service https://sparkle-project.org). release.mjs runs it and
// stops when they differ or either is missing: an app shipped with the wrong key can never update again.
//
//   node scripts/check-sparkle-key.mjs [--app path/to/climbOS.app]
//
// Only the PUBLIC key is read (generate_keys -p). The private key never leaves the Keychain.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ACCOUNT = "climbos";
export const PLACEHOLDER = "REPLACE_WITH_CLIMBOS_SPARKLE_PUBLIC_KEY";
const mac = join(dirname(fileURLToPath(import.meta.url)), "..");
export const SPARKLE_BIN = join(mac, "vendor", "Sparkle", "bin");
export const INFO_PLIST = join(mac, "src-tauri", "Info.plist");

/** An EdDSA (ed25519) public key as Sparkle prints it: 32 bytes, base64. */
export const isEdKey = (key) => typeof key === "string" && /^[A-Za-z0-9+/]{43}=$/.test(key);

/** SUPublicEDKey from an Info.plist ("" when it has none). */
export function plistKey(plist) {
  const r = spawnSync("/usr/libexec/PlistBuddy", ["-c", "Print :SUPublicEDKey", plist], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

/** The Keychain key's public half ("" when there is no key for the account). */
export function keychainKey(account = ACCOUNT) {
  // Without -p generate_keys would MAKE a key; only ever call it with -p here.
  const r = spawnSync(join(SPARKLE_BIN, "generate_keys"), ["-p", "--account", account], { encoding: "utf8" });
  const key = r.status === 0 ? r.stdout.trim().split(/\s+/).pop() : "";
  return isEdKey(key) ? key : "";
}

/** Compares the two; returns the problems (empty when the app's key is the Keychain's). */
export function compare(shipped, inKeychain) {
  const problems = [];
  if (!shipped || shipped === PLACEHOLDER) problems.push("SUPublicEDKey is still the placeholder: put the climbOS public key in apps/mac/src-tauri/Info.plist.");
  else if (!isEdKey(shipped)) problems.push(`SUPublicEDKey isn't an EdDSA public key (${shipped}).`);
  if (!inKeychain) problems.push(`No Sparkle key for "${ACCOUNT}" in the login Keychain. The owner runs once: apps/mac/vendor/Sparkle/bin/generate_keys --account ${ACCOUNT}`);
  if (problems.length === 0 && shipped !== inKeychain) problems.push(`SUPublicEDKey (${shipped}) isn't the Keychain's climbOS key (${inKeychain}).`);
  return problems;
}

export function checkSparkleKey({ app } = {}) {
  const plist = app ? join(app, "Contents", "Info.plist") : INFO_PLIST;
  if (!existsSync(plist)) return { problems: [`No ${plist}`], key: "" };
  const shipped = plistKey(plist);
  return { problems: compare(shipped, keychainKey()), key: shipped };
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf("--app");
  const { problems, key } = checkSparkleKey({ app: i >= 0 ? process.argv[i + 1] : undefined });
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`SUPublicEDKey ${key} is the login Keychain's climbOS Sparkle key.`);
}
