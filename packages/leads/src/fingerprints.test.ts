// The webappanalyzer import (scripts/webappanalyzer-refresh.mts) and its
// interpreter (fingerprints.ts, tools.ts): a fixture subset copied unchanged
// from enthec/webappanalyzer@7dba7bf (GPL-3.0, see NOTICE), the text a
// pattern needs, versions, implies/requires/excludes, js globals, own rules
// winning, and the speed of matching.
import { describe, expect, it } from "vitest";
import raw from "./fixtures/tech/webappanalyzer-subset-7dba7bf.json" with { type: "json" };
import { convert } from "../../../scripts/webappanalyzer-refresh.mts";
import { buildFingerprints, fingerprint, hasRequired, pageParts, requiredText, textIndex, versionFrom, type RawTech } from "./fingerprints";
import { canonicalTool, detectStack, ruleCounts } from "./tools";

const CATEGORIES = { "1": "CMS", "12": "JavaScript frameworks", "22": "Web servers", "27": "Programming languages", "32": "Marketing automation", "51": "Page builders", "54": "SEO", "59": "JavaScript libraries", "6": "Ecommerce", "87": "WordPress plugins", "10": "Analytics", "34": "Databases", "14": "Video players", "53": "CRM" };
const converted = Object.fromEntries(Object.entries(raw as Record<string, Record<string, unknown>>).map(([k, v]) => [k, convert(v)]).filter(([, v]) => v)) as Record<string, RawTech>;
const rules = buildFingerprints({ categories: CATEGORIES, technologies: converted });
const run = (html: string, headers: Record<string, string> = {}, url = "") => fingerprint(rules, pageParts(html, headers, url));

describe("the refresh script's conversion", () => {
  it("keeps the patterns climbOS reads, unchanged, and drops the rest", () => {
    const wp = converted.WordPress!;
    expect(Object.keys(wp).sort()).toEqual(["cats", "headers", "html", "implies", "js", "meta", "scriptSrc", "website"]);
    expect(wp.meta!.generator).toBe((raw as Record<string, { meta: Record<string, string> }>).WordPress!.meta.generator);
    expect(converted.Elementor!.requires).toEqual(["WordPress"]);
    // Header and meta names are lower-cased; js paths keep their case.
    expect(Object.keys(converted.Shopify!.headers!).every((k) => k === k.toLowerCase())).toBe(true);
    expect(Object.keys(converted.Shopify!.js!)).toContain("ShopifyAnalytics");
    // MySQL has no pattern a page shows (only a CPE): kept, but it can only be implied.
    expect(Object.keys(converted.MySQL!)).toEqual(["cats", "website"]);
  });
});

describe("the text a pattern needs", () => {
  it("finds required literals outside groups, classes and optional parts", () => {
    expect(requiredText("cdn\\.shopify\\.com")).toEqual([["cdn.shopify.com"]]);
    expect(requiredText("(?:foo|bar)baz-qux")).toEqual([["baz-qux"], ["foo", "bar"]]);
    expect(requiredText("abc|defg")).toEqual([["abc", "defg"]]);
    expect(requiredText("wordpress?-x")).toEqual([["wordpres"]]);
    expect(requiredText("ab|c")).toBeNull();
    expect(requiredText("(?=lookahead)xyz")).toEqual([["xyz"]]);
    expect(requiredText("[a-z]+\\d")).toBeNull();
  });

  it("the trigram index never rules out text that is there", () => {
    const page = "<html><script src='https://cdn.shopify.com/x.js'></script> Ünïcode 東京 text</html>".toLowerCase();
    const ix = textIndex(page);
    for (const s of ["cdn.shopify.com", "ünïcode", "東京 t", "x.js'><"]) expect(hasRequired([[s]], ix)).toBe(true);
    expect(hasRequired([["cdn.shopifx.com"]], ix)).toBe(false);
  });

  it("reads Wappalyzer's version templates", () => {
    const m = /jquery-(\d[\d.]*)\.js/.exec("jquery-3.6.0.js")!;
    expect(versionFrom("\\1", m)).toBe("3.6.0");
    expect(versionFrom("\\1?\\1:2", /x(\d)?/.exec("x")!)).toBe("2");
    expect(versionFrom("\\1", /(abc)/.exec("abc")!)).toBeNull();
  });
});

describe("interpreting the fixture rules", () => {
  it("meta, html and script versions; implies; requires; js globals; headers", () => {
    const wp = run(`<meta name="generator" content="WordPress 6.4.2"><!-- This site is optimized with the Yoast SEO plugin v21.5 - https://yoast.com/wordpress/plugins/seo/ -->`);
    expect(wp.find((t) => t.name === "WordPress")).toMatchObject({ version: "6.4.2", groups: ["cms"] });
    expect(wp.find((t) => t.name === "Yoast SEO")).toMatchObject({ version: "21.5" });
    // WordPress implies PHP and MySQL.
    expect(wp.map((t) => t.name)).toEqual(expect.arrayContaining(["PHP", "MySQL"]));
    expect(wp.find((t) => t.name === "MySQL")!.evidence).toMatch(/^implied by/);

    // Elementor requires WordPress: its cookie alone isn't enough.
    const alone = run("<p>hi</p>", { "set-cookie": "elementor_pro_login=1; Path=/" });
    expect(alone.map((t) => t.name)).not.toContain("Elementor");
    expect(run("<meta name=\"generator\" content=\"WordPress 6.4\">", { "set-cookie": "elementor_pro_login=1; Path=/" }).map((t) => t.name)).toContain("Elementor");
    const withWp = run(`<meta name="generator" content="WordPress 6.4.2"><script src="/wp-content/plugins/elementor/assets/js/frontend-modules.min.js?ver=3.18.3"></script>`);
    expect(withWp.find((t) => t.name === "Elementor")).toMatchObject({ version: "3.18.3" });

    // A js global read from an inline script (static HTML only shows that it is mentioned).
    const shop = run(`<script>window.ShopifyAnalytics = window.ShopifyAnalytics || {};</script>`);
    expect(shop.find((t) => t.name === "Shopify")).toMatchObject({ evidence: expect.stringMatching(/inline script/) });

    expect(run(`<script src="https://code.jquery.com/jquery-3.6.0.min.js"></script>`).find((t) => t.name === "jQuery")).toMatchObject({ version: "3.6.0" });
    expect(run("<p>hi</p>", { server: "nginx/1.18.0" }).find((t) => t.name === "Nginx")).toMatchObject({ version: "1.18.0" });
    expect(run("<p>Nothing here</p>")).toEqual([]);
  });
});

describe("the bundled rules with climbOS's own", () => {
  it("counts: climbOS's rules and every webappanalyzer technology", () => {
    const c = ruleCounts();
    expect(c.climbos).toBeGreaterThanOrEqual(150);
    expect(c.webappanalyzer).toBeGreaterThan(7_000);
    expect(c.webappanalyzerReadable).toBeGreaterThan(6_500);
  });

  it("own rules win on conflicts; webappanalyzer's spellings fold into climbOS's names; other groups are added", () => {
    expect(canonicalTool("MailChimp")).toBe("Mailchimp");
    expect(canonicalTool("Apache HTTP Server")).toBe("Apache");
    expect(canonicalTool("Facebook Pixel")).toBe("Meta Pixel");
    expect(canonicalTool("constructor")).toBe("constructor");
    const { tools } = detectStack(`<script src="https://chimpstatic.com/mcjs-connected/js/users/1/2.js"></script><script src="https://js.hs-scripts.com/1.js"></script>`, { server: "Apache/2.4.41 (Ubuntu)" });
    const mc = tools.filter((t) => /mailchimp/i.test(t.name));
    expect(mc).toHaveLength(1);
    expect(mc[0]).toMatchObject({ name: "Mailchimp", source: "climbos", group: "email" });
    expect(tools.find((t) => t.name === "Apache")).toMatchObject({ source: "climbos", version: "2.4.41" });
    expect(tools.filter((t) => /apache/i.test(t.name))).toHaveLength(1);
  });

  it("matches a big page quickly with the patterns compiled once", () => {
    const chunk = `<div class="card"><a href="/p/1">Product</a><img src="/i/1.jpg" alt=""></div>\n`;
    const page = `<html><head><meta name="generator" content="WordPress 6.4.2"><script src="https://www.googletagmanager.com/gtag/js?id=G-1"></script></head><body>${chunk.repeat(6000)}</body></html>`;
    expect(page.length).toBeGreaterThan(450_000);
    detectStack(page, { server: "nginx" }); // first run compiles what it needs
    const start = performance.now();
    for (let i = 0; i < 5; i++) detectStack(page, { server: "nginx" });
    const per = (performance.now() - start) / 5;
    // ~10-30 ms on a laptop; generous for a loaded test machine.
    expect(per).toBeLessThan(400);
  });
});
