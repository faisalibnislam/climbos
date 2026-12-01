// The release tooling (scripts/prepare-node.mjs, check-sparkle-key.mjs, signing.mjs, appcast.mjs, release.mjs) and how the Tauri
// config wires the bundled Node, Sparkle and the entitlements.
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { releaseProblems, targetTriple } from "../scripts/prepare-node.mjs";
import { PLACEHOLDER, compare, isEdKey } from "../scripts/check-sparkle-key.mjs";
import { parseArgs, secretFiles } from "../scripts/release.mjs";
import { APPLE_DEVELOPMENT, DEVELOPER_ID, TEAM, chooseIdentity, isMachO, machOFiles } from "../scripts/signing.mjs";
import {
  APPCAST_KEY,
  BUCKET,
  FEED_URL,
  dmgKey,
  latestBuild,
  nextBuild,
  notesHtml,
  parseItems,
  renderItem,
  rfc822,
  uploadPlan,
  writeAppcast,
} from "../scripts/appcast.mjs";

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
  it("is a dry run unless --publish, which is a release, which also notarizes", () => {
    expect(parseArgs([])).toMatchObject({ publish: false, release: false, notarize: false });
    expect(parseArgs(["--notarize"])).toMatchObject({ publish: false, release: false, notarize: true });
    expect(parseArgs(["--release", "--build", "12"])).toMatchObject({ publish: false, release: true, notarize: true, build: "12" });
    expect(parseArgs(["--publish", "--notes", "notes.txt"])).toMatchObject({ publish: true, release: true, notarize: true, notes: "notes.txt" });
    expect(() => parseArgs(["--build", "1.2"])).toThrow(/whole number/);
    expect(() => parseArgs(["--notes"])).toThrow(/file/);
    expect(() => parseArgs(["--notes", "--publish"])).toThrow(/file/);
  });

  it("checks launch time and memory unless a dry run skips it", () => {
    expect(parseArgs([])).toMatchObject({ perfCheck: true });
    expect(parseArgs(["--skip-perf"])).toMatchObject({ perfCheck: false });
    expect(() => parseArgs(["--release", "--skip-perf"])).toThrow(/always runs the performance check/);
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

});

describe("signing identity", () => {
  const list = [
    { sha: "A".repeat(40), name: "Apple Development: Someone Else (ZZZZZZZZZZ)", team: "558GMKM4KY" },
    { sha: "B".repeat(40), name: "Apple Distribution: Abu Mohammad Faisal (7K32QQ2FX8)", team: TEAM },
    { sha: "C".repeat(40), name: "Developer ID Application: Abu Mohammad Faisal (7K32QQ2FX8)", team: TEAM },
    { sha: "D".repeat(40), name: "Apple Development: Abu Mohammad Faisal (BM8PK4JCA2)", team: TEAM },
    { sha: "E".repeat(40), name: "Developer ID Application: Emily Lien (MP3F2VY4AY)", team: "MP3F2VY4AY" },
  ];

  it("picks the team's identity of each kind by the certificate's team, not its name", () => {
    expect(chooseIdentity({ kind: APPLE_DEVELOPMENT, list })).toEqual({ id: "D".repeat(40), name: "Apple Development: Abu Mohammad Faisal (BM8PK4JCA2)" });
    expect(chooseIdentity({ kind: DEVELOPER_ID, list }).id).toBe("C".repeat(40));
  });

  it("never signs with another team's identity", () => {
    expect(() => chooseIdentity({ kind: APPLE_DEVELOPMENT, list: list.filter((i) => i.team !== TEAM) })).toThrow(/No valid "Apple Development: …" identity of team 7K32QQ2FX8/);
    expect(() => chooseIdentity({ kind: APPLE_DEVELOPMENT, list, override: "Apple Development: Someone Else (ZZZZZZZZZZ)" })).toThrow(/team 558GMKM4KY, not 7K32QQ2FX8/);
    expect(() => chooseIdentity({ kind: APPLE_DEVELOPMENT, list, override: "E".repeat(40) })).toThrow(/not 7K32QQ2FX8/);
    expect(() => chooseIdentity({ kind: APPLE_DEVELOPMENT, list, override: "missing" })).toThrow(/isn't a valid signing identity/);
  });

  it("takes CLIMBOS_SIGN_IDENTITY: another team identity by name or SHA-1, or - for ad hoc", () => {
    expect(chooseIdentity({ kind: APPLE_DEVELOPMENT, list, override: "-" })).toEqual({ id: "-", name: "ad hoc", adhoc: true });
    expect(chooseIdentity({ kind: APPLE_DEVELOPMENT, list, override: "c".repeat(40) }).name).toMatch(/^Developer ID Application/);
    expect(chooseIdentity({ kind: APPLE_DEVELOPMENT, list, override: "Apple Distribution: Abu Mohammad Faisal (7K32QQ2FX8)" }).id).toBe("B".repeat(40));
  });
});

const SIG = "pXo4WzcvGJxJ9VJ1W1N8n+3xVd0yS3iq2lBH0b8Hq5O0D4dyF6LtLwQmZ8j5Gq2kT5r1D1G2v6C1yH0m9b5lCg==";
const at = new Date(Date.UTC(2026, 10, 30, 12, 0, 0));
const item = (build: number, version = "0.1.0", extra: Record<string, unknown> = {}) => renderItem({ version, build, signature: SIG, length: 1000 + build, notes: "- Faster imports", date: at, ...extra });
const builds = (xml: string) => parseItems(xml).map((i) => i.build);

describe("appcast", () => {
  it("writes the item Sparkle 2 reads", () => {
    const xml = item(7);
    expect(xml).toContain("<sparkle:version>7</sparkle:version>");
    expect(xml).toContain("<sparkle:shortVersionString>0.1.0</sparkle:shortVersionString>");
    expect(xml).toContain("<sparkle:minimumSystemVersion>26.0</sparkle:minimumSystemVersion>");
    expect(xml).toContain("<pubDate>Mon, 30 Nov 2026 12:00:00 +0000</pubDate>");
    expect(xml).toContain(`<enclosure url="https://updates.climbos.app/climbOS-0.1.0-7.dmg" length="1007" type="application/octet-stream" sparkle:edSignature="${SIG}"/>`);
    expect(xml).toMatch(/<description><!\[CDATA\[\s*<ul>\n<li>Faster imports<\/li>\n<\/ul>\s*\]\]><\/description>/);
    expect(xml).not.toContain("sparkle:channel");
    expect(item(8, "0.2.0-beta.1")).toContain("<sparkle:channel>beta</sparkle:channel>");
  });

  it("refuses an item Sparkle couldn't install", () => {
    expect(() => item(7, "0.1.0", { signature: "" })).toThrow(/EdDSA/);
    expect(() => item(7, "0.1.0", { length: 0 })).toThrow(/length/);
    expect(() => item(0)).toThrow(/whole number/);
  });

  it("escapes release notes so they can't break the XML or close the CDATA", () => {
    const html = notesHtml("Fixed <script> & ]]> issues\n- a & b\n- c\nLast");
    expect(html).toBe("<p>Fixed &lt;script&gt; &amp; ]]&gt; issues</p>\n<ul>\n<li>a &amp; b</li>\n<li>c</li>\n</ul>\n<p>Last</p>");
    expect(notesHtml("")).toBe("<p>Bug fixes and improvements.</p>");
    expect(rfc822(at)).toBe("Mon, 30 Nov 2026 12:00:00 +0000");
  });

  it("is a well-formed RSS feed with the Sparkle namespace", () => {
    const xml = writeAppcast({ item: item(1) });
    expect(xml.startsWith('<?xml version="1.0" encoding="utf-8"?>\n<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle"')).toBe(true);
    expect(xml).toContain(`<link>${FEED_URL}</link>`);
    expect(xml.match(/<item>/g)).toHaveLength(1);
    expect(xml.trimEnd().endsWith("</channel>\n</rss>")).toBe(true);
    // Well-formed: every element opened is closed (DOMParser isn't in Node, so balance the tags).
    const stack: string[] = [];
    for (const [, close, name, self] of xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "").replace(/<\?xml[^>]*\?>/, "").matchAll(/<(\/?)([\w:]+)[^>]*?(\/?)>/g)) {
      if (self) continue;
      if (close) expect(stack.pop()).toBe(name);
      else stack.push(name!);
    }
    expect(stack).toEqual([]);
  });

  it("puts the newest build first, keeps the old items as written, and trims to the last 10", () => {
    let feed: string | null = null;
    for (const b of [3, 1, 2]) feed = writeAppcast({ existing: feed, item: item(b) });
    expect(builds(feed!)).toEqual([3, 2, 1]);
    expect(feed).toContain(item(1).trim());
    for (let b = 4; b <= 14; b++) feed = writeAppcast({ existing: feed, item: item(b) });
    expect(builds(feed!)).toEqual([14, 13, 12, 11, 10, 9, 8, 7, 6, 5]);
    expect(builds(writeAppcast({ existing: feed, item: item(15), keep: 3 }))).toEqual([15, 14, 13]);
  });

  it("replaces an item with the same build instead of listing it twice", () => {
    const feed = writeAppcast({ existing: writeAppcast({ item: item(5) }), item: item(5, "0.1.1") });
    expect(builds(feed)).toEqual([5]);
    expect(feed).toContain("0.1.1");
    expect(feed).not.toContain("<sparkle:shortVersionString>0.1.0<");
  });

  it("reads build numbers from Sparkle 2 elements and older enclosure attributes", () => {
    const old = '<rss><channel><item><enclosure url="x" sparkle:version="41" sparkle:shortVersionString="1.0"/></item><item><title>no build</title></item></channel></rss>';
    expect(builds(old)).toEqual([41, null]);
    expect(latestBuild(old)).toBe(41);
    expect(latestBuild(writeAppcast({ existing: old, item: item(42) }))).toBe(42);
    expect(builds(writeAppcast({ existing: old, item: item(42) }))).toEqual([42, 41]);
    expect(latestBuild("")).toBe(0);
    expect(latestBuild(null as unknown as string)).toBe(0);
  });

  it("numbers the next build from the live feed, --build, or 1", () => {
    const feed = writeAppcast({ item: item(9) });
    expect(nextBuild({ feed })).toEqual({ build: 10, source: "feed's latest build 9 + 1" });
    expect(nextBuild({ feed, flag: "12" }).build).toBe(12);
    expect(() => nextBuild({ feed, flag: "9" })).toThrow(/isn't newer than the feed's latest build 9/);
    expect(nextBuild({ feed: null }).build).toBe(1);
    expect(nextBuild({ feed: null, flag: "5" }).build).toBe(5);
    expect(() => nextBuild({ feed: null, reachable: false })).toThrow(/--build 1/);
    expect(nextBuild({ feed: null, reachable: false, flag: "3" }).build).toBe(3);
    expect(() => nextBuild({ feed, flag: "x" })).toThrow(/whole number/);
  });

  it("uploads the immutable DMG first, then the no-cache appcast, to the climbos-updates bucket", () => {
    expect(dmgKey("0.1.0", 7)).toBe("climbOS-0.1.0-7.dmg");
    const plan = uploadPlan({ dmgPath: "/out/climbOS-0.1.0-7.dmg", dmgFile: "climbOS-0.1.0-7.dmg", appcastPath: "/out/appcast.xml" });
    expect(plan.map((p) => p.key)).toEqual(["climbOS-0.1.0-7.dmg", APPCAST_KEY]);
    expect(plan[0]!.url).toBe("https://updates.climbos.app/climbOS-0.1.0-7.dmg");
    expect(plan[0]!.args).toEqual(["r2", "object", "put", `${BUCKET}/climbOS-0.1.0-7.dmg`, "--file", "/out/climbOS-0.1.0-7.dmg", "--content-type", "application/x-apple-diskimage", "--cache-control", "public, max-age=31536000, immutable", "--remote"]);
    expect(plan[1]!.args).toEqual(["r2", "object", "put", "climbos-updates/appcast.xml", "--file", "/out/appcast.xml", "--content-type", "application/xml; charset=utf-8", "--cache-control", "no-cache", "--remote"]);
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

  it("points Sparkle at climbOS's own feed and updates silently", () => {
    expect(plist).toContain("<key>SUPublicEDKey</key>");
    expect(plist).toContain(`<key>SUFeedURL</key>\n  <string>${FEED_URL}</string>`);
    expect(FEED_URL).toBe("https://updates.climbos.app/appcast.xml");
    for (const k of ["SUEnableAutomaticChecks", "SUAutomaticallyUpdate", "SUAllowsAutomaticUpdates"]) expect(plist).toContain(`<key>${k}</key>\n  <true/>`);
    expect(plist).toContain("<key>SUScheduledCheckInterval</key>\n  <integer>14400</integer>");
    expect(plist).not.toMatch(/macloving/i);
    const swift = readFileSync(join(mac, "src-tauri", "native", "Updates.swift"), "utf8");
    expect(swift).not.toMatch(/feedURLString|macloving/i);
  });
});
