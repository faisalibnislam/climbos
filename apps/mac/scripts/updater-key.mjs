#!/usr/bin/env node
// The Tauri updater's signing key (docs/mac-architecture-plan.md stage 5). Like the Sparkle key, it lives in this
// Mac's login Keychain and nowhere else: the private key (minisign format, password-protected) and its password are
// two generic-password items of the service below; only the public key is in src-tauri/tauri.conf.json
// (plugins.updater.pubkey). release.mjs reads the two secrets into the environment of `tauri signer sign` and never
// prints them.
//
//   node scripts/updater-key.mjs --check        the public key in tauri.conf.json is the Keychain's (release.mjs runs it)
//   node scripts/updater-key.mjs --generate     once, on the Mac that releases: makes the key pair, stores it in the
//                                               Keychain and writes the public key into tauri.conf.json
//
// Back the two Keychain items up somewhere safe (Keychain Access → File → Export, or a password manager): an app
// shipped with this public key can only ever be updated with this private key.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const SERVICE = "climbOS Tauri updater";
const ACCOUNTS = { privateKey: "private-key", password: "password", publicKey: "public-key" };
const MAC = join(dirname(fileURLToPath(import.meta.url)), "..");
export const TAURI_CONF = join(MAC, "src-tauri", "tauri.conf.json");

/** A minisign public key as `tauri signer generate` writes it: base64 of the two-line text file. */
export const isUpdaterPubkey = (key) => {
  if (typeof key !== "string" || !/^[A-Za-z0-9+/]+=*$/.test(key)) return false;
  const text = Buffer.from(key, "base64").toString("utf8");
  return /^untrusted comment: minisign public key[^\n]*\n[A-Za-z0-9+/]{56}\n?$/.test(text);
};

/** One Keychain item's value ("" when missing). Read with `security -w`, never echoed. */
function keychainRead(account) {
  const r = spawnSync("security", ["find-generic-password", "-s", SERVICE, "-a", account, "-w"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.replace(/\n$/, "") : "";
}

/** Stores one value; through `security -i` on stdin so the secret is never on a command line. */
function keychainWrite(account, value) {
  if (!/^[A-Za-z0-9+/=_-]+$/.test(value)) throw new Error("Only base64 values are stored.");
  const r = spawnSync("security", ["-i"], { input: `add-generic-password -U -s "${SERVICE}" -a "${account}" -l "${SERVICE} (${account})" -w "${value}"\n`, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`Couldn't save the ${account} in the Keychain: ${r.stderr.trim()}`);
}

/** The private key and its password, for TAURI_SIGNING_PRIVATE_KEY / _PASSWORD. Throws when either is missing. */
export function updaterSecrets() {
  const privateKey = keychainRead(ACCOUNTS.privateKey);
  const password = keychainRead(ACCOUNTS.password);
  if (!privateKey || !password) throw new Error(`No Tauri updater key in the login Keychain (service "${SERVICE}"). Run once: node apps/mac/scripts/updater-key.mjs --generate`);
  return { TAURI_SIGNING_PRIVATE_KEY: privateKey, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password };
}

export const keychainPubkey = () => keychainRead(ACCOUNTS.publicKey);

export function confPubkey(conf = TAURI_CONF) {
  return JSON.parse(readFileSync(conf, "utf8")).plugins?.updater?.pubkey ?? "";
}

/** Problems with the shipped public key (empty when it is the Keychain's). */
export function compare(shipped, inKeychain) {
  const problems = [];
  if (!isUpdaterPubkey(shipped)) problems.push("plugins.updater.pubkey in src-tauri/tauri.conf.json isn't a Tauri updater public key: run node apps/mac/scripts/updater-key.mjs --generate on the releasing Mac.");
  if (!inKeychain) problems.push(`No Tauri updater public key in the login Keychain (service "${SERVICE}").`);
  if (problems.length === 0 && shipped !== inKeychain) problems.push("plugins.updater.pubkey isn't the public half of the Keychain's Tauri updater key.");
  return problems;
}

export function checkUpdaterKey({ conf } = {}) {
  return compare(confPubkey(conf), keychainPubkey());
}

function generate() {
  if (keychainRead(ACCOUNTS.privateKey)) throw new Error(`A Tauri updater key is already in the Keychain (service "${SERVICE}"). Replacing it would strand every installed copy; delete it by hand first if you really mean to.`);
  const dir = mkdtempSync(join(tmpdir(), "climbos-updater-key-"));
  try {
    const password = randomBytes(32).toString("base64url");
    const file = join(dir, "climbos.key");
    // The password goes on this one short-lived local command line (the CLI has no environment variable for generate).
    const r = spawnSync("npx", ["tauri", "signer", "generate", "--ci", "-w", file, "-p", password], { cwd: MAC, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`tauri signer generate failed (${r.status})`);
    const privateKey = readFileSync(file, "utf8").trim();
    const publicKey = readFileSync(`${file}.pub`, "utf8").trim();
    if (!isUpdaterPubkey(publicKey)) throw new Error("tauri signer generate wrote an unexpected public key.");
    keychainWrite(ACCOUNTS.password, password);
    keychainWrite(ACCOUNTS.privateKey, privateKey);
    keychainWrite(ACCOUNTS.publicKey, publicKey);
    // Only the key's value changes, so the file keeps its layout.
    const text = readFileSync(TAURI_CONF, "utf8");
    if (!/"pubkey": "[^"]*"/.test(text)) throw new Error("tauri.conf.json has no plugins.updater.pubkey to fill in.");
    writeFileSync(TAURI_CONF, text.replace(/"pubkey": "[^"]*"/, `"pubkey": "${publicKey}"`));
    console.log(`Made a Tauri updater key: private key and password in the login Keychain (service "${SERVICE}"), public key in src-tauri/tauri.conf.json.`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.includes("--generate")) generate();
    else {
      const problems = checkUpdaterKey();
      if (problems.length) {
        for (const p of problems) console.error(`✗ ${p}`);
        process.exit(1);
      }
      console.log("✓ The app's updater public key is the Keychain's Tauri updater key.");
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
