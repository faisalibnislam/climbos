// Code signing shared by release.mjs (Developer ID, for teammates' Macs and notarization) and build-local.mjs
// (Apple Development, for every other build). Both sign the same way, inside out, with the hardened runtime and
// the same entitlements, so a local build behaves like a release and keeps its macOS privacy permissions (local
// network, files) and Keychain access from one rebuild to the next.
//
// Only identities of team 7K32QQ2FX8 are ever used: the team is read from each certificate's subject (OU), not
// from its name, because an Apple Development certificate's name carries the person's id (BM8PK4JCA2), not the team.
import { closeSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const TEAM = "7K32QQ2FX8";
export const DEVELOPER_ID = "Developer ID Application";
export const APPLE_DEVELOPMENT = "Apple Development";
const TAURI = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src-tauri");
export const ENTITLEMENTS = { app: join(TAURI, "entitlements", "climbOS.entitlements"), node: join(TAURI, "entitlements", "node.entitlements") };

const read = (cmd, args, o = {}) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...o });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`, stdout: r.stdout ?? "" };
};

/** The valid code-signing identities in the keychains: [{ sha, name }]. */
export function identities() {
  return [...read("security", ["find-identity", "-v", "-p", "codesigning"]).stdout.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"/gm)].map((m) => ({ sha: m[1], name: m[2] }));
}

/** The team (certificate subject OU) of the identity with this SHA-1, or "" when it can't be read. */
export function teamOf({ sha, name }) {
  const pems = read("security", ["find-certificate", "-a", "-Z", "-p", "-c", name]).stdout;
  const block = pems.split(/(?=^SHA-1 hash:)/m).find((b) => b.startsWith(`SHA-1 hash: ${sha}`));
  const pem = block && /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/.exec(block)?.[0];
  if (!pem) return "";
  const subject = read("openssl", ["x509", "-noout", "-subject"], { input: pem }).stdout;
  return /\bOU\s*=\s*([A-Z0-9]{10})\b/.exec(subject)?.[1] ?? "";
}

/**
 * Picks the signing identity. Pure (the keychain is passed in) so it can be tested.
 * - kind: "Developer ID Application" or "Apple Development"
 * - override: CLIMBOS_SIGN_IDENTITY: "-" for ad hoc, else an identity's exact name or SHA-1, which must be team 7K32QQ2FX8's
 * Returns { id, name } where id is what codesign --sign takes.
 */
export function chooseIdentity({ kind, override, list, team = (i) => i.team }) {
  if (override === "-") return { id: "-", name: "ad hoc", adhoc: true };
  if (override) {
    const found = list.find((i) => i.sha === override.toUpperCase() || i.name === override);
    if (!found) throw new Error(`CLIMBOS_SIGN_IDENTITY="${override}" isn't a valid signing identity in your keychain (security find-identity -v -p codesigning).`);
    if (team(found) !== TEAM) throw new Error(`CLIMBOS_SIGN_IDENTITY="${override}" belongs to team ${team(found) || "unknown"}, not ${TEAM}; climbOS is only signed by team ${TEAM}.`);
    return { id: found.sha, name: found.name };
  }
  const found = list.find((i) => i.name.startsWith(`${kind}: `) && team(i) === TEAM);
  if (!found) {
    const how = kind === APPLE_DEVELOPMENT ? "Xcode › Settings › Accounts › Manage Certificates › + › Apple Development, signed in to team 7K32QQ2FX8" : "the Apple Developer account's Certificates page";
    throw new Error(`No valid "${kind}: …" identity of team ${TEAM} in your keychain. Make one (${how}), or set CLIMBOS_SIGN_IDENTITY=- to sign ad hoc (macOS then asks for permissions again after every build).`);
  }
  return { id: found.sha, name: found.name };
}

/** The keychain's identity of this kind for team 7K32QQ2FX8 (or the CLIMBOS_SIGN_IDENTITY override when allowed). */
export function findIdentity(kind, { override } = {}) {
  return chooseIdentity({ kind, override, list: identities(), team: teamOf });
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

/**
 * Signs the app inside out with the hardened runtime: every Mach-O file in Resources (PostgreSQL's programs and
 * libraries in Resources/postgres, other native modules, dylibs, executables), the Node sidecar (node.entitlements), Sparkle's XPC services, Autoupdate,
 * Updater.app and framework, then the app (climbOS.entitlements). `timestamp` adds Apple's secure timestamp
 * (needed for notarization; local builds skip it, it needs the network).
 */
export function signApp(app, id, { timestamp = true } = {}) {
  const sign = (path, ...extra) => {
    const r = read("codesign", ["--force", "--options", "runtime", timestamp ? "--timestamp" : "--timestamp=none", ...extra, "--sign", id, path]);
    if (!r.ok) throw new Error(`codesign ${path}: ${r.out.trim()}`);
  };
  const resources = join(app, "Contents", "Resources");
  const native = machOFiles(resources);
  const postgres = native.filter((f) => f.startsWith(join(resources, "postgres") + "/"));
  if (!postgres.length) throw new Error(`No PostgreSQL in ${resources}/postgres (node scripts/build-postgres.mjs before tauri build)`);
  // PostgreSQL needs no entitlements: no JIT, and the modules it loads (pg_trgm, plpgsql) carry the same signature.
  console.log(`Signing ${native.length} native files in Resources (${postgres.length} of them PostgreSQL's; addons, dylibs, executables)`);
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

/** What codesign says about a signed path: { authority, team, runtime, timestamp }. */
export function signatureOf(path) {
  const d = read("codesign", ["-dv", "--verbose=4", path]).out;
  return {
    authority: /^Authority=(.*)$/m.exec(d)?.[1] ?? "",
    team: /^TeamIdentifier=(.*)$/m.exec(d)?.[1] ?? "",
    runtime: /flags=0x[0-9a-f]+\([^)]*runtime[^)]*\)/.test(d),
    timestamp: /^Timestamp=/m.test(d),
    adhoc: /Signature=adhoc/.test(d),
  };
}

/** codesign --verify --deep --strict; returns the problem or "". */
export function verifyStrict(app) {
  const r = read("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
  return r.ok ? "" : r.out.trim();
}
