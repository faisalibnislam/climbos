// The Chrome UX Report reader (crux.ts). No network: the CrUX API answers
// below follow Google's documented response format
// (developer.chrome.com/docs/crux/api); the PageSpeed field data is a
// recorded answer for basecamp.com (mobile, 2026-12-01).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CRUX_ENDPOINT,
  CruxError,
  formatVital,
  originCandidates,
  parseCruxHistory,
  parseCruxRecord,
  parsePageSpeedField,
  passesCoreWebVitals,
  readCrux,
  siteOrigin,
  vitalRating,
  type CruxCache,
} from "./crux";
import { checkSite, siteDomain } from "./site-metrics";

const psi = JSON.parse(readFileSync(new URL("./__fixtures__/crux/psi-field-basecamp-mobile.json", import.meta.url), "utf8"));

const date = (y: number, m: number, d: number) => ({ year: y, month: m, day: d });
const hist = (good: number, ni: number, poor: number, start: number | string, mid: number | string) => [
  { start, end: mid, density: good },
  { start: mid, end: typeof mid === "number" ? mid * 2 : "0.25", density: ni },
  { start: typeof mid === "number" ? mid * 2 : "0.25", density: poor },
];

/** A queryRecord answer in the documented shape. */
function recordBody(key: Record<string, string>, lcp = 1900) {
  return {
    record: {
      key,
      metrics: {
        largest_contentful_paint: { histogram: hist(0.81, 0.12, 0.07, 0, 2500), percentiles: { p75: lcp } },
        interaction_to_next_paint: { histogram: hist(0.77, 0.18, 0.05, 0, 200), percentiles: { p75: 180 } },
        cumulative_layout_shift: { histogram: hist(0.9, 0.06, 0.04, "0.00", "0.10"), percentiles: { p75: "0.05" } },
        first_contentful_paint: { histogram: hist(0.7, 0.2, 0.1, 0, 1800), percentiles: { p75: 1500 } },
        experimental_time_to_first_byte: { histogram: hist(0.6, 0.3, 0.1, 0, 800), percentiles: { p75: 820 } },
        navigation_types: { fractions: { navigate: 0.8 } },
      },
      collectionPeriod: { firstDate: date(2026, 11, 1), lastDate: date(2026, 11, 28) },
    },
  };
}

function historyBody(origin: string) {
  return {
    record: {
      key: { origin, formFactor: "PHONE" },
      metrics: {
        largest_contentful_paint: { histogramTimeseries: [], percentilesTimeseries: { p75s: [2600, 2400, null, 1900] } },
        cumulative_layout_shift: { histogramTimeseries: [], percentilesTimeseries: { p75s: ["0.12", "0.10", "0.08", "0.05"] } },
      },
      collectionPeriods: [8, 15, 22, 29].map((d) => ({ firstDate: date(2026, 10, d - 27 > 0 ? d - 27 : 1), lastDate: date(2026, 11, d) })),
    },
  };
}

type Answer = { status: number; body: unknown };
/** A fetch for the CrUX API: `answer(path, payload)` decides; every call is recorded. */
function cruxFetch(answer: (path: string, payload: Record<string, string>) => Answer) {
  const calls: { path: string; payload: Record<string, string> }[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://www.googleapis.com/pagespeedonline")) {
      calls.push({ path: "pagespeed", payload: Object.fromEntries(new URL(url).searchParams) });
      return new Response(JSON.stringify(psi), { status: 200 });
    }
    const path = url.slice(CRUX_ENDPOINT.length + 1).split("?")[0]!;
    const payload = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ path, payload });
    const a = answer(path, payload);
    return new Response(JSON.stringify(a.body), { status: a.status });
  }) as typeof fetch;
  return { fetch: impl, calls };
}

const memCache = (): CruxCache & { map: Map<string, unknown> } => {
  const map = new Map<string, unknown>();
  return { map, get: async <T>(k: string) => (map.get(k) as T) ?? null, set: async (k, v) => void map.set(k, v) };
};

describe("parsing", () => {
  it("reads p75 and the three shares for every Core Web Vital, ignoring other metrics", () => {
    const r = parseCruxRecord(recordBody({ origin: "https://acme.com", formFactor: "PHONE" }), "origin", "phone")!;
    expect(r.target).toBe("https://acme.com");
    expect(r.period).toEqual({ first: "2026-11-01", last: "2026-11-28" });
    expect(r.metrics.lcp).toEqual({ p75: 1900, good: 0.81, needsImprovement: 0.12, poor: 0.07 });
    expect(r.metrics.cls).toEqual({ p75: 0.05, good: 0.9, needsImprovement: 0.06, poor: 0.04 });
    expect(r.metrics.ttfb?.p75).toBe(820);
    expect(Object.keys(r.metrics).sort()).toEqual(["cls", "fcp", "inp", "lcp", "ttfb"]);
  });

  it("reads the 25-week history as p75 series, gaps as null", () => {
    const t = parseCruxHistory(historyBody("https://acme.com"), "phone")!;
    expect(t.periods).toEqual(["2026-11-08", "2026-11-15", "2026-11-22", "2026-11-29"]);
    expect(t.p75.lcp).toEqual([2600, 2400, null, 1900]);
    expect(t.p75.cls).toEqual([0.12, 0.1, 0.08, 0.05]);
  });

  it("reads PageSpeed's copy of the field data (recorded), CLS scaled back from x100", () => {
    const page = parsePageSpeedField(psi.loadingExperience, "url", "phone")!;
    const origin = parsePageSpeedField(psi.originLoadingExperience, "origin", "phone")!;
    expect(page.metrics.lcp).toEqual({ p75: 1434, good: 0.9125, needsImprovement: 0.0572, poor: 0.0303 });
    expect(page.metrics.cls?.p75).toBe(0);
    expect(origin.metrics.inp?.p75).toBe(187);
    expect(origin.metrics.ttfb?.p75).toBe(805);
    expect(origin.target).toBe("https://basecamp.com");
  });

  it("ignores a page's block when it is only the origin's (origin_fallback)", () => {
    expect(parsePageSpeedField({ ...psi.loadingExperience, origin_fallback: true }, "url", "phone")).toBeNull();
  });

  it("rates and formats like Google", () => {
    expect(vitalRating("lcp", 2500)).toBe("good");
    expect(vitalRating("lcp", 2501)).toBe("needs_improvement");
    expect(vitalRating("inp", 501)).toBe("poor");
    expect(vitalRating("cls", null)).toBeNull();
    expect(formatVital("lcp", 1934)).toBe("1.9 s");
    expect(formatVital("inp", 180)).toBe("180 ms");
    expect(formatVital("cls", 0.052)).toBe("0.05");
    const r = parseCruxRecord(recordBody({ origin: "https://acme.com" }), "origin", "phone")!;
    expect(passesCoreWebVitals(r)).toBe(true);
    expect(passesCoreWebVitals(parseCruxRecord(recordBody({ origin: "https://acme.com" }, 3000), "origin", "phone"))).toBe(false);
    expect(passesCoreWebVitals(null)).toBeNull();
  });

  it("works out origins and their www twins", () => {
    expect(siteOrigin("Acme.com/x")).toBe("https://acme.com");
    expect(siteOrigin("http://www.acme.com")).toBe("https://www.acme.com");
    expect(siteOrigin("not a site")).toBeNull();
    expect(originCandidates("https://acme.com")).toEqual(["https://acme.com", "https://www.acme.com"]);
    expect(originCandidates("https://www.acme.com")).toEqual(["https://www.acme.com", "https://acme.com"]);
    expect(siteDomain("https://www.Acme.com/about")).toBe("acme.com");
  });
});

describe("readCrux", () => {
  it("reads the origin and pages on both form factors plus the trend, and caches the report for a day", async () => {
    const { fetch, calls } = cruxFetch((path, p) => (path === "queryHistoryRecord" ? { status: 200, body: historyBody(p.origin!) } : { status: 200, body: recordBody({ ...(p.origin ? { origin: p.origin } : { url: p.url! }), formFactor: p.formFactor! }) }));
    const cache = memCache();
    const r = await readCrux("acme.com", { apiKey: "k", fetch, cache, keyUrls: ["https://acme.com/pricing", "https://elsewhere.com/x"], now: () => Date.parse("2026-12-01T00:00:00Z") });
    expect(r.via).toBe("crux");
    expect(r.origin).toBe("https://acme.com");
    expect(r.originRecords.phone?.metrics.lcp?.p75).toBe(1900);
    expect(r.originRecords.desktop?.formFactor).toBe("desktop");
    // The other site's page is left out.
    expect(r.urls.map((u) => u.url)).toEqual(["https://acme.com/", "https://acme.com/pricing"]);
    expect(r.trend.phone?.p75.lcp).toHaveLength(4);
    expect(r.fetchedAt).toBe("2026-12-01T00:00:00.000Z");
    expect(calls.filter((c) => c.path === "queryRecord")).toHaveLength(6);
    expect(calls.filter((c) => c.path === "queryHistoryRecord")).toHaveLength(2);
    expect(calls[0]!.payload.formFactor).toBe("PHONE");
    const before = calls.length;
    await readCrux("acme.com", { apiKey: "k", fetch, cache, keyUrls: ["https://acme.com/pricing", "https://elsewhere.com/x"] });
    expect(calls.length).toBe(before);
  });

  it("tries the www origin when the bare one has too few visits (404)", async () => {
    const { fetch } = cruxFetch((path, p) =>
      p.origin === "https://acme.com" ? { status: 404, body: { error: { code: 404 } } } : path === "queryHistoryRecord" ? { status: 200, body: historyBody(p.origin!) } : { status: 200, body: recordBody({ ...(p.origin ? { origin: p.origin } : { url: p.url! }) }) },
    );
    const r = await readCrux("acme.com", { apiKey: "k", fetch });
    expect(r.origin).toBe("https://www.acme.com");
    expect(r.originRecords.phone).not.toBeNull();
  });

  it("says so when Chrome has too few visits anywhere", async () => {
    const { fetch, calls } = cruxFetch(() => ({ status: 404, body: {} }));
    const r = await readCrux("tiny.example", { apiKey: "k", fetch });
    expect(r.originRecords).toEqual({ phone: null, desktop: null });
    expect(r.notes[0]).toMatch(/too few visits/);
    expect(calls).toHaveLength(4); // two origins x two form factors, nothing more
  });

  it("falls back to PageSpeed's copy when the key can't use the CrUX API (403)", async () => {
    const { fetch, calls } = cruxFetch(() => ({ status: 403, body: { error: { code: 403, status: "PERMISSION_DENIED" } } }));
    const r = await readCrux("basecamp.com", { apiKey: "k", fetch });
    expect(r.via).toBe("pagespeed");
    expect(r.originRecords.phone?.metrics.lcp?.p75).toBe(1597);
    expect(r.urls[0]!.records.phone?.metrics.lcp?.p75).toBe(1434);
    expect(r.trend).toEqual({ phone: null, desktop: null });
    expect(r.notes.join(" ")).toMatch(/PageSpeed/);
    const ps = calls.filter((c) => c.path === "pagespeed");
    expect(ps.map((c) => c.payload.strategy).sort()).toEqual(["desktop", "mobile"]);
  });

  it("names quota and bad-key errors", async () => {
    await expect(readCrux("acme.com", { apiKey: "k", fetch: cruxFetch(() => ({ status: 429, body: {} })).fetch })).rejects.toMatchObject({ code: "quota" });
    await expect(readCrux("acme.com", { apiKey: "k", fetch: cruxFetch(() => ({ status: 400, body: { error: { message: "API key not valid" } } })).fetch })).rejects.toBeInstanceOf(CruxError);
  });
});

describe("checkSite", () => {
  it("leaves CrUX out when its switch is off or there's no key, and never throws", async () => {
    const { fetch, calls } = cruxFetch(() => ({ status: 200, body: recordBody({ origin: "https://acme.com" }) }));
    expect((await checkSite("acme.com", { flags: { crux: false, commonCrawl: false, ranks: false }, cruxKey: "k", rankStore: null, fetch })).crux).toBeNull();
    expect((await checkSite("acme.com", { flags: { crux: true, commonCrawl: false, ranks: false }, cruxKey: null, rankStore: null, fetch })).crux).toBeNull();
    expect(calls).toHaveLength(0);
    const failed = await checkSite("acme.com", { flags: { crux: true, commonCrawl: false, ranks: false }, cruxKey: "k", rankStore: null, fetch: cruxFetch(() => ({ status: 500, body: {} })).fetch });
    expect(failed.crux).toEqual({ ok: false, error: expect.stringMatching(/answered 500/) });
    expect((await checkSite("not a site", { flags: { crux: true, commonCrawl: true, ranks: false }, cruxKey: "k", rankStore: null })).crux).toMatchObject({ ok: false });
  });
});
