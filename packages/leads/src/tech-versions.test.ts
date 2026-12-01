// Versions read from real home pages (recorded 2026-12-01, trimmed to their
// tags: fixtures/tech/recorded-pages-2026-12-01.json) across industries, and
// the lifecycle table's verdicts. A version is never claimed without evidence.
import { describe, expect, it } from "vitest";
import recorded from "./fixtures/tech/recorded-pages-2026-12-01.json" with { type: "json" };
import { compareVersions, LIFECYCLE_AS_OF, versionStatus } from "./tech-lifecycle";
import { extractVersions } from "./tech-versions";
import { detectStack } from "./tools";

const NOW = new Date(`${LIFECYCLE_AS_OF}T12:00:00Z`);
const page = (domain: string) => recorded.pages.find((p) => p.domain === domain)!;
const versions = (domain: string) => {
  const p = page(domain);
  return Object.fromEntries(
    detectStack(p.html, p.headers as unknown as Record<string, string>, undefined, { url: p.url, now: NOW })
      .tools.filter((t) => t.version)
      .map((t) => [t.name, `${t.version} ${t.versionStatus ?? "unknown"}`]),
  );
};

describe("versions on recorded real pages", () => {
  it("media (WordPress with Yoast)", () => {
    expect(versions("techcrunch.com")).toMatchObject({ WordPress: "6.9.12 outdated", "Yoast SEO": "25.1 unknown" });
  });
  it("software and e-commerce (WordPress, WooCommerce, WordPress's own jQuery)", () => {
    expect(versions("woocommerce.com")).toMatchObject({ WordPress: "7.1.5 current", WooCommerce: "11.5.0 unknown", jQuery: "3.7.1 outdated" });
  });
  it("retail: Bootstrap 4 is past its end of life", () => {
    expect(versions("www.wickes.co.uk")).toMatchObject({ Bootstrap: "4.6.0 eol", jQuery: "3.6.0 outdated" });
  });
  it("education: Apache and PHP from the headers", () => {
    expect(versions("www.manchester.ac.uk")).toMatchObject({ Apache: "2.4.68 outdated", PHP: "8.5.12 outdated", jQuery: "3.6.0 outdated" });
  });
  it("software: an nginx line past its end of life", () => {
    expect(versions("ubuntu.com")).toMatchObject({ Nginx: "1.14.0 eol" });
  });
  it("education on Drupal: the major version only, too vague for a verdict", () => {
    expect(versions("www.cam.ac.uk")).toMatchObject({ Drupal: "11 unknown" });
  });
  it("charity, accounting, real estate and transport: jQuery from CDN paths and file names", () => {
    expect(versions("www.rspca.org.uk")).toMatchObject({ jQuery: "3.5.1 outdated" });
    expect(versions("www.bdo.co.uk")).toMatchObject({ jQuery: "3.5.1 outdated" });
    expect(versions("www.knightfrank.co.uk")).toMatchObject({ jQuery: "3.5.1 outdated" });
    expect(versions("www.nationalexpress.com")).toMatchObject({ jQuery: "3.7.1 outdated" });
  });
  it("WordPress plugins by their own tags and assets", () => {
    expect(versions("elementor.com")).toMatchObject({ WordPress: "7.1.5 current", Elementor: "4.4.1 unknown", "Yoast SEO": "28.9 unknown" });
    expect(versions("www.heroku.com")).toMatchObject({ Elementor: "4.4.0 unknown", jQuery: "3.7.1 outdated" });
  });
  it("every version rests on evidence with a confidence", () => {
    for (const p of recorded.pages) {
      for (const t of detectStack(p.html, p.headers as unknown as Record<string, string>, undefined, { now: NOW }).tools.filter((x) => x.version)) {
        expect(t.versionEvidence, `${p.domain} ${t.name}`).toBeTruthy();
        expect(t.versionConfidence ?? 0).toBeGreaterThan(0);
      }
    }
  });
});

describe("never a version without evidence", () => {
  it("a detected technology without a version marker has no version", () => {
    const { tools } = detectStack(`<link rel="stylesheet" href="/wp-content/themes/x/style.css"><script src="/wp-includes/js/dist/hooks.min.js?ver=4d63a3d491d11ffd8ac6"></script>`, { server: "nginx" }, undefined, { now: NOW });
    expect(tools.find((t) => t.name === "WordPress")!.version ?? null).toBeNull();
    expect(tools.find((t) => t.name === "Nginx")?.version ?? null).toBeNull();
  });
  it("a plugin asset carrying the WordPress version isn't the plugin's version", () => {
    const v = extractVersions(`<meta name="generator" content="WordPress 6.4.2"><link href="/wp-content/plugins/contact-form-7/includes/css/styles.css?ver=6.4.2">`);
    expect(v.map((x) => x.name)).toEqual(["WordPress"]);
  });
  it("jQuery plugins are not jQuery", () => {
    expect(extractVersions(`<script src="/js/jquery-ui-1.12.1.min.js"></script><script src="/js/jquery.validate-1.19.5.js"></script>`)).toEqual([]);
  });
  it("Magento's major version from markers only it has", () => {
    expect(extractVersions(`<script src="/static/version1700000000/frontend/Magento/luma/en_US/requirejs/require.js"></script>`)).toEqual([expect.objectContaining({ name: "Magento", version: "2" })]);
    expect(extractVersions(`<link href="/skin/frontend/default/x/css/styles.css"><script>Mage.Cookies.path = "/";</script>`)).toEqual([expect.objectContaining({ name: "Magento", version: "1" })]);
  });
});

describe("the lifecycle table", () => {
  it("compares versions numerically", () => {
    expect(compareVersions("6.10", "6.9")).toBe(1);
    expect(compareVersions("3.5", "3.5.0")).toBe(0);
  });
  it("end of life, outdated, current, and no verdict when too vague or unknown", () => {
    expect(versionStatus("Magento", "1", 0.8, NOW)).toMatchObject({ status: "eol", confidence: 0.64 });
    expect(versionStatus("Magento", "2", 0.8, NOW)).toBeNull();
    expect(versionStatus("Drupal", "7", 0.9, NOW)).toMatchObject({ status: "eol", eol: "2025-01-05" });
    expect(versionStatus("PHP", "7.4.33", 0.95, NOW)).toMatchObject({ status: "eol", eol: "2022-11-28" });
    expect(versionStatus("WordPress", "6.4.2", 0.95, NOW)).toMatchObject({ status: "outdated" });
    expect(versionStatus("WordPress", "7.1", 0.95, NOW)).toMatchObject({ status: "current" });
    expect(versionStatus("jQuery", "1.12.4", 0.9, NOW)).toMatchObject({ status: "eol" });
    expect(versionStatus("WordPress", "7.3", 0.95, NOW)).toBeNull();
    expect(versionStatus("Elementor", "3.0.0", 0.9, NOW)).toBeNull();
    // The date matters: PHP 8.2 ends on 2026-12-31.
    expect(versionStatus("PHP", "8.2.10", 0.95, NOW)!.status).toBe("outdated");
    expect(versionStatus("PHP", "8.2.10", 0.95, new Date("2027-01-02"))!.status).toBe("eol");
  });
});
