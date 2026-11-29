// Copyright (c) 2026 the Climbos authors. Licensed under AGPL-3.0-or-later.

import { beforeAll, describe, expect, it } from "vitest";
import { ACME_SITE, ORIGIN } from "./__fixtures__/acme-site";
import { fakeFetch, html, redirect, words, type FakeSite } from "./__fixtures__/fake-fetch";
import { auditSite, SiteAuditError, type SiteAudit } from "./index";

const u = (path: string) => `${ORIGIN}${path}`;

describe("auditSite on the fixture site", () => {
  let audit: SiteAudit;
  let requests: string[];

  beforeAll(async () => {
    const fetch = fakeFetch(ACME_SITE);
    audit = await auditSite("acme.test", { fetch, maxPages: 50 });
    requests = fetch.requests;
  });

  const issue = (code: string) => audit.issues.find((i) => i.code === code);
  const pagesFor = (code: string) => issue(code)?.pages ?? [];

  it("crawls the whole site and finishes", () => {
    expect(audit.url).toBe(ORIGIN);
    expect(audit.stats.stoppedBecause).toBe("done");
    expect(audit.stats.pagesCrawled).toBe(audit.pages.length);
    const urls = audit.pages.map((p) => p.url).sort();
    expect(urls).toEqual(
      [
        "/", "/about", "/app", "/blog", "/brochure", "/contact", "/elsewhere",
        "/error", "/go-internal", "/loop-a", "/members", "/missing", "/no-title",
        "/old-page", "/orphan", "/services", "/slow",
      ].map(u).sort(),
    );
    expect(new Date(audit.finishedAt) >= new Date(audit.startedAt)).toBe(true);
  });

  it("reports every check on the right pages", () => {
    const expected: Record<string, string[]> = {
      "broken-page": ["/missing"],
      "server-error": ["/error"],
      "slow-response": ["/slow"],
      "redirect-chain": ["/old-page"],
      "redirect-loop": ["/loop-a"],
      "missing-title": ["/no-title"],
      "title-too-long": ["/about"],
      "title-too-short": ["/blog"],
      "missing-meta-description": ["/about"],
      "meta-description-too-long": ["/no-title"],
      "meta-description-too-short": ["/blog"],
      "missing-h1": ["/about"],
      "multiple-h1": ["/services", "/contact"],
      "heading-order-skip": ["/about"],
      "noindex-page": ["/blog"],
      "canonical-conflict": ["/services"],
      "canonical-points-elsewhere": ["/elsewhere"],
      "thin-content": ["/about"],
      "images-missing-alt": ["/about"],
      "no-outgoing-links": ["/contact"],
      "duplicate-title": ["/services", "/contact"],
      "duplicate-meta-description": ["/services", "/contact"],
      "duplicate-content": ["/services", "/contact"],
      "orphan-page": ["/orphan"],
      "blocked-page": ["/members"],
      "fetch-failed": ["/go-internal"],
      "javascript-rendering-suspected": ["/app"],
    };
    for (const [code, paths] of Object.entries(expected)) {
      expect(pagesFor(code).sort(), code).toEqual(paths.map(u).sort());
    }
  });

  it("counts each broken internal link on the page that holds it", () => {
    const broken = issue("broken-internal-link")!;
    expect(broken.severity).toBe("critical");
    // home -> /missing, /members, /go-internal; about -> /error
    expect(broken.pages.sort()).toEqual([u("/"), u("/about")].sort());
    expect(broken.count).toBe(4);
  });

  it("gives each issue plain-English copy and a severity", () => {
    for (const found of audit.issues) {
      expect(found.title.length).toBeGreaterThan(5);
      expect(found.description.length).toBeGreaterThan(20);
      expect(found.howToFix.length).toBeGreaterThan(10);
      expect(["critical", "warning", "notice"]).toContain(found.severity);
      expect(found.count).toBeGreaterThanOrEqual(found.pages.length);
      expect(found.description).not.toMatch(/openseo/i);
    }
    const order = audit.issues.map((i) => i.severity);
    const rank = { critical: 0, warning: 1, notice: 2 };
    expect(order).toEqual([...order].sort((a, b) => rank[a] - rank[b]));
  });

  it("respects robots.txt for its own user agent", () => {
    expect(requests).not.toContain(u("/private/staff"));
    expect(requests[0]).toBe(u("/robots.txt"));
  });

  it("never requests private addresses, even through a redirect", () => {
    expect(requests.some((r) => r.includes("169.254.169.254"))).toBe(false);
  });

  it("skips files and other sites, and drops tracking parameters", () => {
    expect(requests).not.toContain(u("/logo.png"));
    expect(requests.some((r) => r.startsWith("https://other.test"))).toBe(false);
    expect(requests.filter((r) => r === u("/about"))).toHaveLength(1);
  });

  it("follows the redirect chain to the final page and analyses it once", () => {
    const old = audit.pages.find((p) => p.url === u("/old-page"))!;
    expect(old.status).toBe(200);
    expect(old.finalUrl).toBe(u("/services-new"));
    expect(old.title).toBe("Our Plumbing Services in Leeds | Acme Plumbing");
    expect(requests.filter((r) => r === u("/services-new"))).toHaveLength(1);
  });

  it("fills in page results", () => {
    const home = audit.pages.find((p) => p.url === u("/"))!;
    expect(home).toMatchObject({
      status: 200,
      finalUrl: u("/"),
      title: "Acme Plumbing | Emergency Plumbers in Leeds",
      h1: ["Plumbers in Leeds"],
      canonical: u("/"),
      noindex: false,
    });
    expect(home.wordCount).toBeGreaterThan(150);
    expect(home.internalLinks).toBeGreaterThan(10);
    expect(audit.pages.find((p) => p.url === u("/blog"))!.noindex).toBe(true);
    const about = audit.pages.find((p) => p.url === u("/about"))!;
    expect(about.metaDescription).toBeNull();
    expect(audit.pages.find((p) => p.url === u("/missing"))!.status).toBe(404);
    expect(audit.pages.find((p) => p.url === u("/go-internal"))!.status).toBe(0);
  });

  it("scores the site and counts pages with issues", () => {
    expect(audit.stats.score).toBeGreaterThanOrEqual(0);
    expect(audit.stats.score).toBeLessThan(60);
    expect(audit.stats.pagesWithIssues).toBeGreaterThan(10);
    expect(audit.stats.pagesWithIssues).toBeLessThanOrEqual(audit.stats.pagesCrawled);
  });
});

function chainSite(count: number, delayMs = 0): FakeSite {
  const site: FakeSite = {};
  for (let i = 0; i < count; i++) {
    const path = i === 0 ? "/" : `/p${i}`;
    site[`https://big.test${path}`] = {
      ...html({
        title: `Page number ${i} of the big test site`,
        meta: `This is page ${i}. ${"It has a long enough description for the check. ".repeat(2)}`,
        body: `<h1>Page ${i}</h1><p>${words(200, `p${i}`)}</p><a href="/p${i + 1}">Next</a><a href="/p${i + 2}">Skip</a>`,
      }),
      delayMs,
    };
  }
  return site;
}

describe("limits", () => {
  it("stops at maxPages", async () => {
    const fetch = fakeFetch(chainSite(20));
    const audit = await auditSite("https://big.test", { fetch, maxPages: 3 });
    expect(audit.stats.pagesCrawled).toBe(3);
    expect(audit.stats.stoppedBecause).toBe("page-limit");
  });

  it("stops at the time budget", async () => {
    const fetch = fakeFetch(chainSite(50, 150));
    const started = Date.now();
    const audit = await auditSite("https://big.test", {
      fetch,
      timeBudgetMs: 500,
      concurrency: 2,
    });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(audit.stats.stoppedBecause).toBe("time-limit");
    expect(audit.stats.pagesCrawled).toBeGreaterThan(0);
    expect(audit.stats.pagesCrawled).toBeLessThan(10);
  });

  it("reports done when the site is smaller than the limit", async () => {
    const site = chainSite(3);
    const audit = await auditSite("big.test", { fetch: fakeFetch(site) });
    expect(audit.stats.stoppedBecause).toBe("done");
    // p1, p2 exist; p3 and p4 are linked but 404.
    expect(audit.pages).toHaveLength(5);
  });
});

describe("robots.txt and redirects at the start", () => {
  it("stops when robots.txt blocks the homepage", async () => {
    const fetch = fakeFetch({
      "https://shy.test/robots.txt": {
        headers: { "content-type": "text/plain" },
        body: "User-agent: *\nDisallow: /",
      },
    });
    const audit = await auditSite("shy.test", { fetch });
    expect(audit.pages).toEqual([]);
    expect(audit.issues.map((i) => i.code)).toEqual(["robots-blocks-homepage"]);
    expect(audit.stats.score).toBe(92);
    expect(fetch.requests).toEqual(["https://shy.test/robots.txt"]);
  });

  it("follows the homepage to its new domain and crawls there", async () => {
    const fetch = fakeFetch({
      "https://old.test/": redirect("https://www.new.test/"),
      "https://www.new.test/": html({
        title: "New Home of the Business | Example",
        meta: "x",
        body: `<h1>Hi</h1><a href="/about">About</a>`,
      }),
      "https://www.new.test/about": html({ title: "About", body: "<h1>About</h1>" }),
    });
    const audit = await auditSite("old.test", { fetch });
    expect(audit.url).toBe("https://www.new.test");
    expect(audit.pages.map((p) => p.finalUrl)).toEqual([
      "https://www.new.test/",
      "https://www.new.test/about",
    ]);
    expect(fetch.requests).toContain("https://www.new.test/robots.txt");
  });
});

describe("SSRF protection", () => {
  it.each([
    "http://127.0.0.1",
    "localhost:3000",
    "http://10.1.2.3/admin",
    "http://[::1]/",
    "http://169.254.169.254/latest/meta-data/",
    "file:///etc/passwd",
    "http://2130706433/",
    "printer.local",
  ])("refuses %s", async (target) => {
    const fetch = fakeFetch({});
    await expect(auditSite(target, { fetch })).rejects.toBeInstanceOf(SiteAuditError);
    expect(fetch.requests).toEqual([]);
  });
});
