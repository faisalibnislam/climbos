import { describe, expect, it } from "vitest";
import { publishOrder } from "../scripts/release.mjs";
import { BETA_KEY, LATEST_KEY, compareSemver, feedsFor, isBeta, parseManifest, renderManifest, semverOf, tarballKey, tauriUploadPlan } from "../scripts/tauri-feed.mjs";
import { isUpdaterPubkey, compare } from "../scripts/updater-key.mjs";
import { uploadPlan } from "../scripts/appcast.mjs";

const SIG = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQ==";

describe("the Tauri updater feed", () => {
  it("names versions as Tauri compares them", () => {
    expect(semverOf("1.2.00")).toBe("1.2.0");
    expect(semverOf("1.0.05")).toBe("1.0.5");
    expect(semverOf("1.2.00-beta.1")).toBe("1.2.0-beta.1");
    expect(() => semverOf("1.2")).toThrow();
    expect(isBeta("1.2.00-beta.2")).toBe(true);
    expect(isBeta("1.2.00")).toBe(false);
  });

  it("orders versions, pre-releases before their release", () => {
    expect(compareSemver("1.2.0", "1.1.9")).toBeGreaterThan(0);
    expect(compareSemver("1.2.0-beta.1", "1.2.0")).toBeLessThan(0);
    expect(compareSemver("1.2.0-beta.2", "1.2.0-beta.1")).toBeGreaterThan(0);
    expect(compareSemver("1.10.0", "1.9.0")).toBeGreaterThan(0);
    expect(compareSemver("1.2.0", "1.2.0")).toBe(0);
  });

  it("writes Tauri's static manifest for the Apple silicon build", () => {
    const m = renderManifest({ version: "1.2.00", notes: "- Faster", signature: SIG, url: "https://updates.climbos.app/tauri/x.app.tar.gz", date: new Date("2026-12-02T10:00:00.123Z") });
    expect(m).toEqual({ version: "1.2.0", notes: "- Faster", pub_date: "2026-12-02T10:00:00Z", platforms: { "darwin-aarch64": { signature: SIG, url: "https://updates.climbos.app/tauri/x.app.tar.gz" } } });
    expect(() => renderManifest({ version: "1.2.00", notes: "", signature: "", url: "x" })).toThrow();
    expect(parseManifest(JSON.stringify(m))).toEqual(m);
    expect(parseManifest("<html>")).toBeNull();
    expect(parseManifest(null)).toBeNull();
  });

  it("puts a stable release in both feeds and a beta in the beta feed only", () => {
    const stable = renderManifest({ version: "1.2.00", notes: "", signature: SIG, url: "u" });
    expect(feedsFor({ manifest: stable, liveBeta: null })).toEqual({ latest: stable, beta: stable });
    const beta = renderManifest({ version: "1.3.00-beta.1", notes: "", signature: SIG, url: "b" });
    expect(feedsFor({ manifest: beta, liveBeta: JSON.stringify(stable) })).toEqual({ beta });
    // A stable release older than the live beta leaves the beta feed on the beta.
    expect(feedsFor({ manifest: stable, liveBeta: JSON.stringify(beta) })).toEqual({ latest: stable, beta });
  });

  it("uploads the downloads before any feed that points at them", () => {
    const plan = [
      ...uploadPlan({ dmgPath: "/r/x.dmg", dmgFile: "climbOS-1.2.00-7.dmg", appcastPath: "/r/appcast.xml" }),
      ...tauriUploadPlan({ tarPath: "/r/x.tar.gz", tarKey: tarballKey("1.2.00", 7), latestPath: "/r/latest.json", betaPath: "/r/beta.json" }),
    ];
    const { downloads, feeds } = publishOrder(plan);
    expect(downloads.map((d) => d.key)).toEqual(["climbOS-1.2.00-7.dmg", "tauri/climbOS-1.2.00-7-aarch64.app.tar.gz"]);
    expect(feeds.map((d) => d.key)).toEqual(["appcast.xml", LATEST_KEY, BETA_KEY]);
    for (const d of downloads) expect(d.cacheControl).toContain("immutable");
    expect(feeds.every((f) => f.args.includes("--remote"))).toBe(true);
    // A beta release leaves latest.json alone.
    expect(tauriUploadPlan({ tarPath: "t", tarKey: "k", latestPath: null, betaPath: "b" }).map((p) => p.key)).toEqual(["k", BETA_KEY]);
  });

  it("checks the shipped public key against the Keychain's", () => {
    const pub = Buffer.from(`untrusted comment: minisign public key: 6ACD8AF3310CDC2B\nRW${"A".repeat(54)}\n`).toString("base64");
    expect(isUpdaterPubkey(pub)).toBe(true);
    expect(isUpdaterPubkey("")).toBe(false);
    expect(isUpdaterPubkey(Buffer.from("hello").toString("base64"))).toBe(false);
    expect(compare(pub, pub)).toEqual([]);
    expect(compare("", pub)).toHaveLength(1);
    expect(compare(pub, "")).toHaveLength(1);
    expect(compare(pub, `${pub}x`)[0]).toMatch(/isn't the public half/);
  });
});
