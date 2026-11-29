// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.

import { describe, expect, it } from "vitest";
import psiFixture from "./__fixtures__/pagespeed-mobile.json";
import { analyzeHtml } from "./page-analyzer";
import { parsePageSpeed } from "./pagespeed";
import { createDnsHostCheck, isCrawlableUrl } from "./url-policy";
import { normaliseSiteUrl, pageSpeed, scoreSite, type Issue } from "./index";

describe("normaliseSiteUrl", () => {
  it.each([
    ["acme.com", "https://acme.com"],
    ["  ACME.com  ", "https://acme.com"],
    ["https://acme.com/x?y=1#z", "https://acme.com"],
    ["http://www.acme.co.uk/about", "http://www.acme.co.uk"],
    ["acme.com:443/shop", "https://acme.com"],
    ["https://shop.acme.com.", "https://shop.acme.com."],
    ["8.8.8.8", "https://8.8.8.8"],
  ])("%s -> %s", (input, expected) => {
    expect(normaliseSiteUrl(input)).toBe(expected);
  });

  it.each([
    "",
    "   ",
    "localhost",
    "localhost:3000",
    "acme.com:8080/shop",
    "http://acme.com:22",
    "http://127.0.0.1",
    "127.0.0.1:8080",
    "http://10.0.0.5",
    "192.168.1.1",
    "172.16.0.1",
    "http://[::1]",
    "http://[fd00::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://0x7f000001/",
    "169.254.169.254",
    "metadata.google.internal",
    "nas.local",
    "intranet",
    "ftp://acme.com",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "mailto:hi@acme.com",
    "https://user:pass@acme.com",
    "acme com",
  ])("rejects %j", (input) => {
    expect(normaliseSiteUrl(input)).toBeNull();
  });
});

describe("isCrawlableUrl", () => {
  it("allows public http(s) and refuses private targets", () => {
    expect(isCrawlableUrl("https://acme.com/page")).toBe(true);
    expect(isCrawlableUrl("http://192.168.0.1/")).toBe(false);
    expect(isCrawlableUrl("http://[fe80::1]/")).toBe(false);
    expect(isCrawlableUrl("gopher://acme.com/")).toBe(false);
    expect(isCrawlableUrl("https://acme.com:443/")).toBe(true);
    expect(isCrawlableUrl("http://acme.com:80/")).toBe(true);
    expect(isCrawlableUrl("https://acme.com:8443/")).toBe(false);
    expect(isCrawlableUrl("http://acme.com:6379/")).toBe(false);
  });

  it("the DNS check fails closed when a name doesn't resolve", async () => {
    const check = createDnsHostCheck();
    expect(await check("no-such-host.invalid")).toBe(false);
  });

  it("the DNS check refuses names that resolve to loopback", async () => {
    // "localhost" resolves from the hosts file, so this needs no network.
    const check = createDnsHostCheck();
    expect(await check("localhost")).toBe(false);
    expect(await check("10.0.0.1")).toBe(false);
    expect(await check("93.184.216.34")).toBe(true);
  });
});

describe("analyzeHtml", () => {
  it("extracts titles, headings, links, canonicals and images", () => {
    const page = analyzeHtml(
      `<html><head><title> Hello </title>
        <meta name="Description" content=" A page ">
        <meta name="robots" content="NOINDEX">
        <link rel="canonical" href="/a"><link rel="canonical" href="/b">
        <svg><title>icon</title></svg></head>
       <body><h1>One</h1><h3>Skip</h3><p>two words</p><p>more</p>
        <img src="a.png"><img src="b.png" alt="">
        <a href="/x#frag">X</a><a href="/x">X again</a><a href="https://other.com/">O</a>
        <a href="tel:123">call</a><script>var hidden = "not counted";</script></body></html>`,
      "https://acme.com/page",
    );
    expect(page.title).toBe("Hello");
    expect(page.metaDescription).toBe("A page");
    expect(page.robotsMeta).toBe("NOINDEX");
    expect(page.canonicals).toEqual(["/a", "/b"]);
    expect(page.h1s).toEqual(["One"]);
    expect(page.headingOrder).toEqual([1, 3]);
    expect(page.images.map((i) => i.alt)).toEqual([null, ""]);
    expect(page.links.map((l) => [l.targetUrl, l.isInternal])).toEqual([
      ["https://acme.com/x", true],
      ["https://other.com/", false],
    ]);
    expect(page.bodyText).not.toContain("hidden");
    // Inline anchors with no space between them run together, as in a browser.
    expect(page.bodyText).toBe("One Skip two words more XX againO call");
    expect(page.wordCount).toBe(8);
  });
});

describe("scoreSite", () => {
  const make = (severity: Issue["severity"], pages: number): Issue => ({
    code: "x",
    severity,
    title: "",
    description: "",
    howToFix: "",
    pages: Array.from({ length: pages }, (_, i) => `https://a.test/${i}`),
    count: pages,
  });

  it("is 100 with no issues", () => {
    expect(scoreSite([], 10)).toBe(100);
  });

  it("weights by severity and share of pages", () => {
    // critical on 1 of 10 pages: 8 * (0.5 + 0.05) = 4.4
    expect(scoreSite([make("critical", 1)], 10)).toBe(96);
    // warning on every page: 3 * 1 = 3; notice on half: 1 * 0.75
    expect(scoreSite([make("warning", 10), make("notice", 5)], 10)).toBe(96);
    expect(scoreSite([make("critical", 10)], 10)).toBe(92);
  });

  it("never goes below 0", () => {
    expect(scoreSite(Array.from({ length: 20 }, () => make("critical", 5)), 5)).toBe(0);
  });
});

describe("pageSpeed", () => {
  it("parses a PageSpeed Insights response", () => {
    expect(parsePageSpeed(psiFixture, "mobile")).toEqual({
      strategy: "mobile",
      performance: 67,
      seo: 92,
      accessibility: 88,
      lcpMs: 4512,
      cls: 0.084,
      inpMs: 212,
      fcpMs: 2135,
    });
  });

  it("returns nulls for missing data", () => {
    expect(parsePageSpeed({}, "desktop")).toEqual({
      strategy: "desktop",
      performance: null,
      seo: null,
      accessibility: null,
      lcpMs: null,
      cls: null,
      inpMs: null,
      fcpMs: null,
    });
  });

  it("calls the v5 API with the strategy, categories and optional key", async () => {
    const calls: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      calls.push(String(input));
      return new Response(JSON.stringify(psiFixture), {
        headers: { "content-type": "application/json" },
      });
    }) as typeof globalThis.fetch;

    const result = await pageSpeed("https://acme.test/", {
      fetch,
      strategy: "desktop",
      apiKey: "test-key",
    });
    expect(result.strategy).toBe("desktop");
    expect(result.performance).toBe(67);
    const called = new URL(calls[0]!);
    expect(called.origin + called.pathname).toBe(
      "https://www.googleapis.com/pagespeedonline/v5/runPagespeed",
    );
    expect(called.searchParams.get("url")).toBe("https://acme.test/");
    expect(called.searchParams.get("strategy")).toBe("desktop");
    expect(called.searchParams.getAll("category")).toEqual([
      "performance",
      "seo",
      "accessibility",
    ]);
    expect(called.searchParams.get("key")).toBe("test-key");

    await pageSpeed("https://acme.test/", { fetch });
    const second = new URL(calls[1]!);
    expect(second.searchParams.get("strategy")).toBe("mobile");
    expect(second.searchParams.has("key")).toBe(false);
  });

  it("throws with Google's message on an API error", async () => {
    const fetch = (async () =>
      new Response(
        JSON.stringify({ error: { code: 429, message: "Quota exceeded" } }),
        { status: 429 },
      )) as typeof globalThis.fetch;
    await expect(pageSpeed("https://acme.test/", { fetch })).rejects.toThrow(
      /429.*Quota exceeded/,
    );
  });

  it("refuses private addresses", async () => {
    await expect(pageSpeed("http://127.0.0.1/")).rejects.toThrow();
  });
});
