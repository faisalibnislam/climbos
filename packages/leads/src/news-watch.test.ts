// The daily news watch's rules (1.1.02): Google Alerts links and entries, GDELT topic answers
// matched to companies with the company-news rules. GDELT's answer is a real recording; the
// Google Alerts feed is hand-written (no alert account), see fixtures/news/README.md.
import { describe, expect, it } from "vitest";
import { parseFeed } from "./feeds";
import { alertArticles, cleanAlertFeeds, signalsForCompanies, unwrapGoogleLink, type WatchedCompany } from "./news-watch";
import { askGdelt, gdeltQueryUrl, parseGdelt } from "./signals-news";
import { fakeFetch, fixture } from "./test-helpers";

const NOW = Date.parse("2026-12-01T10:00:00Z");
const FEED = "https://www.google.com/alerts/feeds/00000000000000000000/1111111111111111111";
const equinor: WatchedCompany = { id: "c1", name: "Equinor", domain: "equinor.com", city: "Stavanger", address: null, postcode: null, country: "NO", category: "Energy" };

describe("Google Alerts feeds", () => {
  it("accepts Google Alerts feed links only", () => {
    expect(cleanAlertFeeds([` ${FEED} `, FEED, "http://www.google.com/alerts/feeds/00000000000000000000/2222222222222222222", "https://example.com/feed", "https://www.google.com/alerts"])).toEqual({
      feeds: [FEED, "https://www.google.com/alerts/feeds/00000000000000000000/2222222222222222222"],
      rejected: ["https://example.com/feed", "https://www.google.com/alerts"],
    });
  });

  it("unwraps Google's redirect links and strips its bold marks", () => {
    expect(unwrapGoogleLink("https://www.google.com/url?rct=j&sa=t&url=https://a.example/x&ct=ga")).toBe("https://a.example/x");
    expect(unwrapGoogleLink("https://www.google.com/url?url=javascript:alert(1)")).toBeNull();
    const articles = alertArticles(parseFeed(fixture("news/google-alerts-equinor.handwritten.xml"), FEED)!);
    expect(articles.map((a) => [a.title, a.domain])).toEqual([
      ["Equinor opens new offshore wind office in Bergen", "offshorewind.example"],
      ["Norway's Equinor opens Bergen office for wind projects", "news.example.org"],
      ["Equinor's Bergen expansion adds 200 staff", "energy.example.net"],
    ]);
  });

  it("matches entries to the company they name, corroborated by several publishers", () => {
    const articles = alertArticles(parseFeed(fixture("news/google-alerts-equinor.handwritten.xml"), FEED)!);
    const other: WatchedCompany = { ...equinor, id: "c2", name: "Bergen Energi", domain: "bergenenergi.com" };
    const out = signalsForCompanies(articles, [equinor, other], { source: "google_alerts", now: NOW, extra: { alert_feed: "Google Alert - Equinor" } });
    expect([...out.keys()]).toEqual(["c1"]);
    const signals = out.get("c1")!;
    expect(signals.length).toBeGreaterThan(0);
    expect(signals[0]).toMatchObject({ source: "google_alerts", detail: { alert_feed: "Google Alert - Equinor" } });
    expect(signals.every((s) => s.dedupeKey?.startsWith("news:"))).toBe(true);
  });
});

describe("GDELT topics", () => {
  it("builds a phrase query for a topic, newest first", () => {
    const u = new URL(gdeltQueryUrl('offshore "wind"'));
    expect(u.searchParams.get("query")).toBe('"offshore wind" sourcelang:english');
    expect(u.searchParams.get("timespan")).toBe("2d");
  });

  it("is conservative with a real answer: one headline naming a one-word company isn't enough", async () => {
    const url = gdeltQueryUrl("Equinor", { timespan: "1w", max: 5 });
    const f = fakeFetch({ [url]: { body: fixture("news/gdelt-equinor-1w-2026-12-01.json"), headers: { "content-type": "application/json" } } });
    const articles = await askGdelt(url, { fetch: f.fetch });
    expect(articles).toHaveLength(5);
    const pwned: WatchedCompany = { ...equinor, id: "c3", name: "Have I Been Pwned", domain: "haveibeenpwned.com" };
    expect(signalsForCompanies(articles, [equinor, pwned], { source: "gdelt", now: NOW }).size).toBe(0);
  });

  it("retries GDELT's real refusal once, then gives up", async () => {
    const url = gdeltQueryUrl("Equinor");
    const f = fakeFetch({ [url]: { status: 429, body: fixture("news/gdelt-429.txt"), headers: { "content-type": "text/plain" } } });
    await expect(askGdelt(url, { fetch: f.fetch, sleep: async () => {} })).rejects.toThrow(/slow down/);
    expect(f.calls).toHaveLength(2);
    expect(parseGdelt(fixture("news/gdelt-429.txt"))).toEqual([]);
  });
});
