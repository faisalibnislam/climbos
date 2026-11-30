// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// The details fix briefs need: each broken link with its text and status,
// the contact details every page shows, and the files behind a slow
// PageSpeed score (classic audits and Lighthouse insights).

import { describe, expect, it } from "vitest";
import { ACME_SITE, ORIGIN } from "./__fixtures__/acme-site";
import { fakeFetch } from "./__fixtures__/fake-fetch";
import { auditSite } from "./index";
import { phonesInText } from "./contact";
import { analyzeHtml } from "./page-analyzer";
import { parsePageSpeedReport } from "./pagespeed-report";

describe("broken link details", () => {
  it("lists each broken internal link with its page, text and status", async () => {
    const audit = await auditSite("acme.test", { fetch: fakeFetch(ACME_SITE), maxPages: 50 });
    const broken = audit.issues.find((i) => i.code === "broken-internal-link");
    expect(broken?.links?.length).toBe(broken?.count);
    expect(broken?.links).toContainEqual({ from: `${ORIGIN}/`, to: `${ORIGIN}/missing`, text: "Old offer", status: 404 });
    for (const l of broken?.links ?? []) expect(l.status === 0 || l.status >= 400).toBe(true);
  });
});

describe("contact details on a page", () => {
  it("reads tel: and mailto: links, phones in text, <address> and JSON-LD business data", () => {
    const html = `<html><head><script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "WebSite", name: "Ignored" },
        { "@type": ["LocalBusiness", "Dentist"], name: "Bright Smile Dental", telephone: "+1 512-555-0100", address: { "@type": "PostalAddress", streetAddress: "1 Congress Ave", addressLocality: "Austin", addressRegion: "TX", postalCode: "78701" } },
      ],
    })}</script></head><body>
      <header><a href="tel:+15125550100">Call us</a> <a href="mailto:Hello@BrightSmile.example?subject=Hi">Email</a></header>
      <p>Or ring (512) 555-0199 any weekday. Open since 2026-01-05.</p>
      <footer><address>1 Congress Ave<br>Austin, TX 78701</address></footer>
    </body></html>`;
    const c = analyzeHtml(html, "https://brightsmile.example/").contact;
    expect(c.phones).toEqual(["+1 512-555-0100", "(512) 555-0199"]);
    expect(c.emails).toEqual(["hello@brightsmile.example"]);
    expect(c.addresses).toEqual(["1 Congress Ave, Austin, TX, 78701", "1 Congress Ave Austin, TX 78701"]);
    expect(c.names).toEqual(["Bright Smile Dental"]);
    expect(c.schemaTypes).toEqual(["LocalBusiness", "Dentist"]);
  });

  it("ignores broken JSON-LD and numbers that aren't phones", () => {
    const c = analyzeHtml(`<script type="application/ld+json">{not json</script><p>Order 2026-11-30, ref 123456789012, price 1,299.00</p>`, "https://x.example/").contact;
    expect(c.phones).toEqual([]);
    expect(c.schemaTypes).toEqual([]);
    expect(phonesInText("+44 20 7946 0958, or 0161 496 0000")).toEqual(["+44 20 7946 0958", "0161 496 0000"]);
  });

  it("stores contact details with each crawled page only when there are some", async () => {
    const audit = await auditSite("acme.test", { fetch: fakeFetch(ACME_SITE), maxPages: 50 });
    const home = audit.pages.find((p) => p.url === `${ORIGIN}/`);
    expect(home?.contact?.emails).toEqual(["hi@acme.test"]);
    expect(audit.pages.filter((p) => p.contact).length).toBeLessThan(audit.pages.length);
  });
});

const psi = (audits: Record<string, unknown>) => ({
  lighthouseResult: {
    categories: { performance: { score: 0.41 } },
    audits: { "largest-contentful-paint": { numericValue: 6100 }, "first-contentful-paint": { numericValue: 2900 }, "cumulative-layout-shift": { numericValue: 0.02 }, ...audits },
  },
});

describe("PageSpeed findings", () => {
  it("reads classic audits: files, sizes and savings, worst first", () => {
    const r = parsePageSpeedReport(
      psi({
        "uses-optimized-images": { score: 0.2, details: { type: "opportunity", overallSavingsMs: 1800, overallSavingsBytes: 900_000, items: [{ url: "https://x.example/hero.jpg", totalBytes: 1_200_000, wastedBytes: 800_000 }, { url: "https://x.example/team.png", totalBytes: 300_000, wastedBytes: 100_000 }] } },
        "render-blocking-resources": { score: 0, details: { type: "opportunity", overallSavingsMs: 900, items: [{ url: "https://x.example/style.css", totalBytes: 80_000, wastedMs: 600 }] } },
        "font-display": { score: 1, details: { items: [{ url: "https://fonts.example/a.woff2", wastedMs: 100 }] } },
        "server-response-time": { score: 0.5, numericValue: 1400, details: { items: [{ url: "https://x.example/", responseTime: 1400 }] } },
        "total-byte-weight": { numericValue: 3_456_789 },
        "largest-contentful-paint-element": { details: { type: "list", items: [{ type: "table", items: [{ node: { type: "node", snippet: '<img src="/hero.jpg" class="hero">' } }] }] } },
      }),
      "https://x.example/",
    );
    expect(r.performance).toBe(41);
    expect(r.lcpMs).toBe(6100);
    expect(r.findings.map((f) => f.category)).toEqual(["images", "server", "render-blocking"]);
    expect(r.findings[0]!.items[0]).toEqual({ url: "https://x.example/hero.jpg", totalBytes: 1_200_000, wastedBytes: 800_000, wastedMs: null });
    expect(r.findings[0]!.savingsMs).toBe(1800);
    expect(r.totalBytes).toBe(3_456_789);
    expect(r.serverMs).toBe(1400);
    expect(r.lcpElement).toBe('<img src="/hero.jpg" class="hero">');
  });

  it("reads Lighthouse insights (nested tables, third parties by name) and merges them with classic audits", () => {
    const r = parsePageSpeedReport(
      psi({
        "image-delivery-insight": { score: 0, metricSavings: { LCP: 2400, FCP: 0 }, details: { type: "table", items: [{ url: "https://x.example/hero.jpg", totalBytes: 1_200_000, wastedBytes: 950_000 }] } },
        "modern-image-formats": { score: 0.3, details: { overallSavingsMs: 1200, items: [{ url: "https://x.example/hero.jpg", totalBytes: 1_200_000, wastedBytes: 700_000 }, { url: "https://x.example/b.png", totalBytes: 50_000, wastedBytes: 20_000 }] } },
        "third-parties-insight": { score: 0, metricSavings: { FCP: 300 }, details: { type: "list", items: [{ type: "table", items: [{ entity: "Chat widget", transferSize: 420_000, mainThreadTime: 380 }, { entity: { text: "Google Tag Manager" }, transferSize: 150_000, mainThreadTime: 120 }] }] } },
      }),
      "https://x.example/",
    );
    const images = r.findings.find((f) => f.category === "images")!;
    expect(images.savingsMs).toBe(2400);
    expect(images.items).toEqual([
      { url: "https://x.example/hero.jpg", totalBytes: 1_200_000, wastedBytes: 950_000, wastedMs: null },
      { url: "https://x.example/b.png", totalBytes: 50_000, wastedBytes: 20_000, wastedMs: null },
    ]);
    expect(r.findings.find((f) => f.category === "third-party")!.items.map((i) => i.url)).toEqual(["Chat widget", "Google Tag Manager"]);
  });
});

describe("link checks", () => {
  it("follows redirects to the final status, retries HEAD as GET, and never contacts private addresses", async () => {
    const { checkLinkStatus } = await import("./link-check");
    const { redirect } = await import("./__fixtures__/fake-fetch");
    const fetch = fakeFetch({
      "https://x.test/old": redirect("/moved"),
      "https://x.test/moved": { status: 404 },
      "https://x.test/ok": { status: 200 },
      "https://x.test/nohead": (u) => ({ status: fetch.requests.filter((r) => r === u).length === 1 ? 405 : 200 }),
    });
    expect(await checkLinkStatus("https://x.test/old", { fetch })).toBe(404);
    expect(await checkLinkStatus("https://x.test/ok", { fetch })).toBe(200);
    expect(await checkLinkStatus("https://x.test/nohead", { fetch })).toBe(200);
    expect(await checkLinkStatus("http://127.0.0.1/admin", { fetch })).toBe(0);
    expect(await checkLinkStatus("http://localhost/", { fetch })).toBe(0);
    expect(fetch.requests.some((r) => r.includes("127.0.0.1") || r.includes("localhost"))).toBe(false);
  });
});
