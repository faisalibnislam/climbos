// The release tooling (scripts/prepare-node.mjs, check-sparkle-key.mjs, release.mjs) and how the Tauri config
// wires the bundled Node, Sparkle and the entitlements.
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { releaseProblems, targetTriple } from "../scripts/prepare-node.mjs";
import { PLACEHOLDER, compare, isEdKey } from "../scripts/check-sparkle-key.mjs";
import { isMachO, machOFiles, parseArgs, secretFiles, uploadPreview } from "../scripts/release.mjs";

const mac = join(import.meta.dirname, "..");
const KEY = "C2DZ3ZpOfkv5Q8bFMqi4h0yvKH5rMHtpD9cRpTUYsHE=";
let dirs: string[] = [];
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), "climbos-release-test-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

describe("prepare-node", () => {
  it("names the sidecar after the Rust target triple", () => {
    const saved = process.env.TAURI_ENV_TARGET_TRIPLE;
    delete process.env.TAURI_ENV_TARGET_TRIPLE;
    try {
      expect(targetTriple("darwin", "arm64")).toBe("aarch64-apple-darwin");
      expect(targetTriple("darwin", "x64")).toBe("x86_64-apple-darwin");
      expect(targetTriple("win32", "x64")).toBe("x86_64-pc-windows-msvc");
    } finally {
      if (saved !== undefined) process.env.TAURI_ENV_TARGET_TRIPLE = saved;
    }
  });

  it("ships only Node 24 on Apple silicon", () => {
    expect(releaseProblems("24.22.2", "arm64", "darwin")).toEqual([]);
    expect(releaseProblems("22.20.0", "arm64", "darwin")).toHaveLength(1);
    expect(releaseProblems("24.1.0", "x64", "darwin")).toHaveLength(1);
  });
});

describe("check-sparkle-key", () => {
  it("recognises an EdDSA public key", () => {
    expect(isEdKey(KEY)).toBe(true);
    expect(isEdKey(PLACEHOLDER)).toBe(false);
    expect(isEdKey("")).toBe(false);
  });

  it("fails while the placeholder ships, the Keychain has no key, or they differ", () => {
    expect(compare(PLACEHOLDER, KEY)[0]).toMatch(/placeholder/);
    expect(compare(KEY, "")[0]).toMatch(/generate_keys --account climbos/);
    expect(compare(KEY, KEY.replace("C2", "D3"))[0]).toMatch(/isn't the Keychain's/);
    expect(compare(KEY, KEY)).toEqual([]);
  });
});

describe("release", () => {
  it("is a dry run unless --release, which also notarizes", () => {
    expect(parseArgs([])).toMatchObject({ release: false, notarize: false });
    expect(parseArgs(["--notarize"])).toMatchObject({ release: false, notarize: true });
    expect(parseArgs(["--release", "--build", "12"])).toMatchObject({ release: true, notarize: true, build: "12" });
    expect(() => parseArgs(["--build", "1.2"])).toThrow(/whole number/);
  });

  it("finds the Mach-O files to sign, deepest first, and nothing else", () => {
    const d = scratch();
    mkdirSync(join(d, "a", "b"), { recursive: true });
    writeFileSync(join(d, "a", "readme.txt"), "not code");
    writeFileSync(join(d, "a", "b", "fake.node"), Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 0x37])); // a Java class header
    expect(isMachO(process.execPath)).toBe(true);
    expect(machOFiles(d)).toEqual([]);
  });

  it("refuses environment files in the bundle", () => {
    const d = scratch();
    mkdirSync(join(d, "web"));
    writeFileSync(join(d, "web", ".env.local"), "SECRET=1");
    writeFileSync(join(d, "web", ".env.example"), "SECRET=");
    expect(secretFiles(d)).toEqual([join(d, "web", ".env.local")]);
  });

  it("previews release.sh's upload and register payloads for the internal listing", () => {
    const d = scratch();
    const dmg = join(d, "climbOS-0.1.0.dmg");
    writeFileSync(dmg, "disk image");
    const p = uploadPreview({ version: "0.1.0", build: 7, dmg, file: "climbOS-0.1.0.dmg", signature: null, notes: "", archs: "arm64" });
    expect(p.upload.body).toEqual({ app: "climbos", version: "0.1.0", build: "7", fileName: "climbOS-0.1.0.dmg" });
    expect(p.register.body).toMatchObject({ app: "climbos", target: "internal", sizeBytes: 10, minMacOS: "26.0", architectures: ["apple_silicon"] });
    expect(p.register.body.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(p.register.body.edSignature).toMatch(/missing/);
  });
});

describe("Tauri config", () => {
  const conf = JSON.parse(readFileSync(join(mac, "src-tauri", "tauri.conf.json"), "utf8"));
  const plist = readFileSync(join(mac, "src-tauri", "Info.plist"), "utf8");

  it("bundles Node as a sidecar, Sparkle as a framework, with hardened-runtime entitlements", () => {
    expect(conf.identifier).toBe("app.climbos.climbOS");
    expect(conf.bundle.externalBin).toEqual(["binaries/node"]);
    expect(conf.bundle.macOS).toMatchObject({ minimumSystemVersion: "26.0", hardenedRuntime: true, frameworks: ["../vendor/Sparkle/Sparkle.framework"] });
    expect(existsSync(join(mac, "vendor", "Sparkle", "Sparkle.framework", "Versions", "B", "Sparkle"))).toBe(true);
    expect(existsSync(join(mac, "src-tauri", conf.bundle.macOS.entitlements))).toBe(true);
    const node = readFileSync(join(mac, "src-tauri", "entitlements", "node.entitlements"), "utf8");
    for (const e of ["allow-jit", "allow-unsigned-executable-memory", "disable-library-validation"]) expect(node).toContain(`com.apple.security.cs.${e}`);
  });

  it("sets SUPublicEDKey and leaves the feed to the updater (no SUFeedURL)", () => {
    expect(plist).toContain("<key>SUPublicEDKey</key>");
    expect(plist).not.toContain("<key>SUFeedURL</key>");
  });
});
