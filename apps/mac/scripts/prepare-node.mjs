// Copies the Node that runs this script into src-tauri/binaries/node-<target triple>, the Tauri sidecar
// (bundle.externalBin "binaries/node") that release builds start the engine with, so teammates' Macs don't
// need Homebrew or nvm. Tauri puts it at Contents/MacOS/node; lib.rs node_path() prefers it.
//
//   node scripts/prepare-node.mjs [--release]
//
// --release   refuse anything but Node 24 on arm64 (what release builds ship).
// The copy is skipped when the sidecar is already this Node. The file is gitignored; release.mjs signs it.
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const NODE_MAJOR = 24;
const mac = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The Rust target triple Tauri names sidecars after (TAURI_ENV_TARGET_TRIPLE when the Tauri CLI runs us). */
export function targetTriple(platform = process.platform, arch = process.arch) {
  if (process.env.TAURI_ENV_TARGET_TRIPLE) return process.env.TAURI_ENV_TARGET_TRIPLE;
  const cpu = { arm64: "aarch64", x64: "x86_64" }[arch];
  if (!cpu) throw new Error(`No sidecar name for ${arch}`);
  if (platform === "darwin") return `${cpu}-apple-darwin`;
  if (platform === "win32") return `${cpu}-pc-windows-msvc`;
  if (platform === "linux") return `${cpu}-unknown-linux-gnu`;
  throw new Error(`No sidecar name for ${platform}`);
}

export function sidecarPath(triple = targetTriple()) {
  return join(mac, "src-tauri", "binaries", `node-${triple}${triple.includes("windows") ? ".exe" : ""}`);
}

/** Problems with shipping this Node in a release (empty when it's fit). */
export function releaseProblems(version = process.versions.node, arch = process.arch, platform = process.platform) {
  const problems = [];
  if (Number(version.split(".")[0]) !== NODE_MAJOR) problems.push(`Release builds ship Node ${NODE_MAJOR}; this is Node ${version} (nvm use ${NODE_MAJOR}).`);
  if (platform === "darwin" && arch !== "arm64") problems.push(`Release builds are Apple silicon only; this Node is ${arch}.`);
  return problems;
}

const hash = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

export function prepareNode({ release = false } = {}) {
  if (release) {
    const problems = releaseProblems();
    if (problems.length) throw new Error(problems.join("\n"));
  }
  const source = realpathSync(process.execPath);
  const dest = sidecarPath();
  if (existsSync(dest) && statSync(dest).size === statSync(source).size && hash(dest) === hash(source)) {
    return { dest, source, copied: false };
  }
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(source, dest);
  chmodSync(dest, 0o755);
  return { dest, source, copied: true };
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const { dest, source, copied } = prepareNode({ release: process.argv.includes("--release") });
    console.log(`${copied ? "Bundled" : "Already bundled"} Node ${process.versions.node} (${process.arch}) from ${source} → ${dest}`);
  } catch (e) {
    console.error(e.message ?? e);
    process.exit(1);
  }
}
