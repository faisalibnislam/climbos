// The Tauri updater's feed on R2 (docs/mac-architecture-plan.md stage 5, apps/mac/updates/README.md):
//
//   https://updates.climbos.app/tauri/latest.json        stable releases (what most Macs read)
//   https://updates.climbos.app/tauri/beta.json          "Get Beta Updates": the newest of beta and stable
//   https://updates.climbos.app/tauri/climbOS-<version>-<build>-aarch64.app.tar.gz   the signed app (immutable)
//
// Each JSON is Tauri's static manifest: { version (semver), notes, pub_date, platforms: { "darwin-aarch64":
// { signature, url } } }. The signature is `tauri signer sign --app-version <semver>` over the .tar.gz, made with the
// key in the login Keychain (scripts/updater-key.mjs); the app checks it against tauri.conf.json's public key and
// refuses a manifest whose version isn't the one signed (requireSignedVersion).
import { BUCKET, UPDATES_HOST } from "./appcast.mjs";
import { toSemver } from "./version.mjs";

export const TAURI_PREFIX = "tauri";
export const LATEST_KEY = `${TAURI_PREFIX}/latest.json`;
export const BETA_KEY = `${TAURI_PREFIX}/beta.json`;
export const LATEST_URL = `${UPDATES_HOST}/${LATEST_KEY}`;
export const BETA_URL = `${UPDATES_HOST}/${BETA_KEY}`;
export const PLATFORM = "darwin-aarch64";

export const tarballKey = (version, build) => `${TAURI_PREFIX}/climbOS-${version}-${build}-aarch64.app.tar.gz`;

/** climbOS's 1.2.00 (or 1.2.00-beta.1) as the semver Tauri compares: 1.2.0 (1.2.0-beta.1). */
export function semverOf(version) {
  const m = /^(\d+\.\d+\.\d+)(-beta\.\d+)?$/.exec(String(version).trim());
  if (!m) throw new Error(`"${version}" isn't MAJOR.UPDATE.PATCH (like 1.2.00)`);
  return `${toSemver(m[1])}${m[2] ?? ""}`;
}

export const isBeta = (version) => /-beta\b/.test(version);

/** Semver order (a pre-release sorts before its release). */
export function compareSemver(a, b) {
  const parse = (v) => {
    const [core, pre] = String(v).split("-", 2);
    return { nums: core.split(".").map(Number), pre: pre ?? null };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if ((x.nums[i] ?? 0) !== (y.nums[i] ?? 0)) return (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
  if (x.pre === y.pre) return 0;
  if (x.pre === null) return 1;
  if (y.pre === null) return -1;
  const n = (p) => Number(/(\d+)$/.exec(p)?.[1] ?? 0);
  return n(x.pre) - n(y.pre);
}

/** One release as Tauri's static manifest. */
export function renderManifest({ version, notes, signature, url, date = new Date() }) {
  if (!signature || !/^[A-Za-z0-9+/=]+$/.test(signature)) throw new Error("The updater signature is missing or malformed.");
  return { version: semverOf(version), notes: notes ?? "", pub_date: date.toISOString().replace(/\.\d{3}Z$/, "Z"), platforms: { [PLATFORM]: { signature, url } } };
}

/** Parses a live manifest (null when missing or not one of ours). */
export function parseManifest(text) {
  if (!text) return null;
  try {
    const m = JSON.parse(text);
    return typeof m?.version === "string" && m.platforms?.[PLATFORM]?.url ? m : null;
  } catch {
    return null;
  }
}

/**
 * Which manifests to write for a release: a stable release replaces latest.json and beta.json (unless the live beta
 * feed already offers something newer); a beta release replaces beta.json only.
 */
export function feedsFor({ manifest, liveBeta }) {
  const out = {};
  if (!isBeta(manifest.version)) out.latest = manifest;
  const current = parseManifest(liveBeta);
  out.beta = current && compareSemver(current.version, manifest.version) > 0 ? current : manifest;
  return out;
}

/** The R2 uploads for the Tauri feed, in order: the tarball (immutable), then the manifests (no-cache). */
export function tauriUploadPlan({ tarPath, tarKey, latestPath = null, betaPath }) {
  const objects = [
    { key: tarKey, file: tarPath, contentType: "application/gzip", cacheControl: "public, max-age=31536000, immutable" },
    ...(latestPath ? [{ key: LATEST_KEY, file: latestPath, contentType: "application/json; charset=utf-8", cacheControl: "no-cache" }] : []),
    { key: BETA_KEY, file: betaPath, contentType: "application/json; charset=utf-8", cacheControl: "no-cache" },
  ];
  return objects.map((o) => ({
    ...o,
    url: `${UPDATES_HOST}/${o.key}`,
    args: ["r2", "object", "put", `${BUCKET}/${o.key}`, "--file", o.file, "--content-type", o.contentType, "--cache-control", o.cacheControl, "--remote"],
  }));
}
