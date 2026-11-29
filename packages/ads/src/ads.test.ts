import { describe, expect, it } from "vitest";
import {
  AdsApiError,
  GoogleAdsClient,
  MetaAdsClient,
  buildUtmUrl,
  campaignDaysToFacts,
  formatMoney,
  googleLength,
  majorToMinor,
  minorToMicros,
  needsNewApproval,
  parseMoney,
  planGuard,
  recordingFetch,
  refreshGoogleAccessToken,
  utmQuery,
  validateAudience,
  validateBudget,
  validateCreative,
  type CampaignPlan,
  type FetchLike,
} from "./index";

type Call = { url: string; method: string; headers: Record<string, string>; body: string };

function fakeFetch(answers: (call: Call, n: number) => { status?: number; body: unknown }): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call = { url, method: init?.method ?? "GET", headers: init?.headers ?? {}, body: init?.body ?? "" };
    calls.push(call);
    const a = answers(call, calls.length);
    const text = JSON.stringify(a.body);
    const status = a.status ?? 200;
    return { ok: status < 400, status, json: async () => a.body, text: async () => text };
  };
  return { fetch, calls };
}

const day = 86_400_000;
const plan = (over: Partial<CampaignPlan> = {}): CampaignPlan => ({
  name: "Spring sale",
  objective: "traffic",
  audience: { countries: ["GB"], ageMin: 25, ageMax: 54, keywords: [{ text: "oak tables", match: "phrase" }] },
  creatives: [
    {
      headlines: ["Oak tables", "Made in Leeds", "Free delivery"],
      descriptions: ["Solid oak, built to last.", "Order by Friday for spring delivery."],
      primaryTexts: ["Our spring sale is on."],
      imageUrl: "https://cdn.example.com/table.jpg",
    },
  ],
  landingUrl: "https://shop.example.com/tables",
  urlTags: "utm_source=facebook",
  dailyBudgetMinor: 2000,
  lifetimeCapMinor: 30000,
  currency: "GBP",
  startAt: new Date("2026-12-01T00:00:00Z"),
  endAt: new Date("2026-12-31T00:00:00Z"),
  ...over,
});

describe("money", () => {
  it("converts minor units, micros and typed amounts", () => {
    expect(minorToMicros(1234, "GBP")).toBe(12_340_000);
    expect(minorToMicros(500, "JPY")).toBe(500_000_000);
    expect(majorToMinor("12.345", "USD")).toBe(1235);
    expect(parseMoney("1,200.50", "GBP")).toBe(120050);
    expect(parseMoney("12.345", "GBP")).toBeNull();
    expect(parseMoney("abc", "GBP")).toBeNull();
    expect(formatMoney(120050, "GBP")).toBe("£1,200.50");
  });
});

describe("budgets and caps", () => {
  const base = {
    platform: "meta" as const,
    dailyBudgetMinor: 2000,
    lifetimeCapMinor: 30000,
    currency: "GBP",
    accountCurrency: "GBP",
    monthlyCap: { minor: 100000, currency: "GBP" },
    startAt: new Date(Date.now() + day),
    endAt: new Date(Date.now() + 10 * day),
  };

  it("accepts a sensible budget", () => {
    expect(validateBudget(base)).toEqual([]);
  });

  it("refuses currency mismatches, a missing monthly cap and a cap below the daily budget", () => {
    const issues = validateBudget({ ...base, accountCurrency: "USD", monthlyCap: null, lifetimeCapMinor: 1000 }).map((i) => i.field);
    expect(issues).toContain("currency");
    expect(issues).toContain("monthly_cap");
    expect(issues).toContain("lifetime_cap");
    expect(validateBudget({ ...base, monthlyCap: { minor: 100000, currency: "EUR" } }).map((i) => i.message).join()).toMatch(/monthly ad cap is in EUR/);
  });

  it("refuses a daily budget whose worst day passes the monthly cap, and past or reversed dates", () => {
    expect(validateBudget({ ...base, monthlyCap: { minor: 3000, currency: "GBP" } }).map((i) => i.field)).toContain("daily_budget");
    expect(validateBudget({ ...base, endAt: new Date(Date.now() - day) }).map((i) => i.field)).toContain("end_at");
    expect(validateBudget({ ...base, dailyBudgetMinor: 0 }).map((i) => i.field)).toContain("daily_budget");
  });

  it("needs a new approval for any increase or currency change, not for decreases", () => {
    const a = { dailyBudgetMinor: 2000, lifetimeCapMinor: 30000, currency: "GBP" };
    expect(needsNewApproval(a, { ...a, dailyBudgetMinor: 1500 })).toBe(false);
    expect(needsNewApproval(a, { ...a, dailyBudgetMinor: 2001 })).toBe(true);
    expect(needsNewApproval(a, { ...a, lifetimeCapMinor: 30001 })).toBe(true);
    expect(needsNewApproval(a, { ...a, currency: "USD" })).toBe(true);
  });

  it("pauses campaigns a worst-case day would push past their cap, then the biggest until the month fits", () => {
    const now = new Date("2026-12-10T12:00:00Z");
    const c = (id: string, daily: number, spent: number, cap = 100000) => ({ id, platform: "google" as const, lifetimeCapMinor: cap, dailyBudgetMinor: daily, spentMinor: spent, currency: "GBP", endAt: new Date("2026-12-31") });
    // a: 9000 spent + 2 x 1000 > 10000 cap.
    expect(planGuard({ campaigns: [c("a", 1000, 9000, 10000)], monthlyCap: { minor: 1e9, currency: "GBP" }, monthSpentMinor: 0, now })).toEqual([
      expect.objectContaining({ id: "a", reason: "campaign_cap" }),
    ]);
    // Exactly at the cap after a worst day is fine.
    expect(planGuard({ campaigns: [c("a", 1000, 8000, 10000)], monthlyCap: { minor: 1e9, currency: "GBP" }, monthSpentMinor: 0, now })).toEqual([]);
    // Month: 50000 spent + worst days 2x3000 + 2x1000 = 58000 > 55000, so the 3000 one goes and the rest fit.
    const out = planGuard({ campaigns: [c("small", 1000, 0), c("big", 3000, 0)], monthlyCap: { minor: 55000, currency: "GBP" }, monthSpentMinor: 50000, now });
    expect(out.map((a) => [a.id, a.reason])).toEqual([["big", "monthly_cap"]]);
    // No monthly cap, other currency, or past the end: pause.
    expect(planGuard({ campaigns: [c("a", 1000, 0)], monthlyCap: null, monthSpentMinor: 0, now })[0]?.reason).toBe("no_monthly_cap");
    expect(planGuard({ campaigns: [c("a", 1000, 0)], monthlyCap: { minor: 1e9, currency: "USD" }, monthSpentMinor: 0, now })[0]?.reason).toBe("currency_mismatch");
    expect(planGuard({ campaigns: [{ ...c("a", 1000, 0), endAt: new Date("2026-12-01") }], monthlyCap: { minor: 1e9, currency: "GBP" }, monthSpentMinor: 0, now })[0]?.reason).toBe("ended");
  });
});

describe("ad copy", () => {
  it("checks Google responsive search ad limits, counting wide characters twice", () => {
    expect(googleLength("日本")).toBe(4);
    const ok = validateCreative("google", { headlines: ["One", "Two", "Three"], descriptions: ["First line.", "Second line."], paths: ["tables", "oak"] });
    expect(ok.filter((i) => i.level === "error")).toEqual([]);
    const bad = validateCreative("google", { headlines: ["A".repeat(31), "Two!", "Two!"], descriptions: ["Only one"], paths: ["has space"] });
    const msgs = bad.map((i) => i.message).join("\n");
    expect(msgs).toMatch(/Headline 1 is 31 characters; the limit is 30/);
    expect(msgs).toMatch(/exclamation marks in headlines/);
    expect(msgs).toMatch(/repeats an earlier one/);
    expect(msgs).toMatch(/at least 2 descriptions/);
    expect(msgs).toMatch(/spaces or slashes/);
  });

  it("warns past Meta's recommended lengths and needs an image", () => {
    const issues = validateCreative("meta", { headlines: ["H".repeat(41)], descriptions: [], primaryTexts: ["Hi"] });
    expect(issues).toContainEqual(expect.objectContaining({ field: "headline", level: "warning" }));
    expect(issues).toContainEqual(expect.objectContaining({ field: "image", level: "error" }));
  });

  it("checks audiences per platform", () => {
    expect(validateAudience("google", { countries: ["GB"], keywords: [{ text: "oak", match: "broad" }] }, "traffic")).toEqual([]);
    expect(validateAudience("google", { countries: ["GB"] }, "awareness").map((i) => i.field)).toEqual(["objective", "keywords"]);
    expect(validateAudience("meta", { countries: [], ageMin: 70 }, "traffic").map((i) => i.field)).toEqual(["countries", "age"]);
  });
});

describe("UTM tags", () => {
  it("replaces old utm_ tags and keeps the rest", () => {
    const url = buildUtmUrl("https://shop.example.com/t?utm_source=old&colour=oak#top", { source: "facebook", medium: "paid_social", campaign: "Spring Sale 2026!" });
    expect(url).toBe("https://shop.example.com/t?colour=oak&utm_source=facebook&utm_medium=paid_social&utm_campaign=spring-sale-2026#top");
    expect(utmQuery({ source: "google", medium: "cpc", campaign: "Café" })).toBe("utm_source=google&utm_medium=cpc&utm_campaign=cafe");
    expect(() => buildUtmUrl("http://shop.example.com", { source: "a", medium: "b", campaign: "c" })).toThrow(/https/);
  });
});

describe("insights to facts", () => {
  it("maps Meta rows, counting only de-duplicated conversion actions", async () => {
    const { fetch, calls } = fakeFetch((c) =>
      c.url.includes("after=2")
        ? { body: { data: [{ date_start: "2026-12-02", campaign_id: "11", spend: "5.00", impressions: "100", clicks: "4" }] } }
        : {
            body: {
              data: [
                {
                  date_start: "2026-12-01",
                  campaign_id: "11",
                  spend: "12.34",
                  impressions: "1000",
                  clicks: "40",
                  actions: [{ action_type: "omni_purchase", value: "2" }, { action_type: "offsite_conversion.fb_pixel_purchase", value: "2" }],
                  action_values: [{ action_type: "omni_purchase", value: "80.5" }],
                },
              ],
              paging: { next: "https://graph.facebook.com/v27.0/act_12345/insights?after=2" },
            },
          },
    );
    const client = new MetaAdsClient({ accessToken: "tok", adAccountId: "act_12345", fetch });
    const days = await client.insights({ since: "2026-12-01", until: "2026-12-02", currency: "GBP" });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toContain("time_increment=1");
    // Meta takes the token as a parameter, not a header.
    expect(new URL(calls[0]!.url).searchParams.get("access_token")).toBe("tok");
    expect(new URL(calls[1]!.url).searchParams.get("access_token")).toBe("tok");
    expect(calls[0]!.headers.authorization).toBeUndefined();
    expect(days[0]).toEqual({ date: "2026-12-01", campaignId: "11", spendMinor: 1234, impressions: 1000, clicks: 40, conversions: 2, revenue: 80.5 });
    const facts = campaignDaysToFacts(days, "GBP");
    expect(facts).toContainEqual({ date: "2026-12-01", metric: "ad_spend", dimension: "campaign:11", value: 12.34 });
    expect(facts).toContainEqual({ date: "2026-12-01", metric: "ad_spend", dimension: "", value: 12.34 });
    expect(facts.filter((f) => f.dimension === "" && f.metric !== "ad_spend")).toEqual([]);
  });

  it("maps Google rows from GAQL search, following page tokens", async () => {
    const { fetch, calls } = fakeFetch((_c, n) => ({
      body:
        n === 1
          ? { results: [{ campaign: { id: "77" }, segments: { date: "2026-12-01" }, metrics: { costMicros: "12340000", impressions: "500", clicks: "20", conversions: 1.5, conversionsValue: 60 } }], nextPageToken: "p2" }
          : { results: [] },
    }));
    const client = new GoogleAdsClient({ customerId: "123-456-7890", developerToken: "dev", accessToken: "tok", loginCustomerId: "1112223333", fetch });
    const days = await client.insights({ since: "2026-12-01", until: "2026-12-01", currency: "GBP", campaignIds: ["77", "1; drop"] });
    expect(calls[0]!.url).toBe("https://googleads.googleapis.com/v26/customers/1234567890/googleAds:search");
    expect(calls[0]!.headers["developer-token"]).toBe("dev");
    expect(calls[0]!.headers["login-customer-id"]).toBe("1112223333");
    expect(JSON.parse(calls[0]!.body).query).toContain("campaign.id IN (77)");
    expect(JSON.parse(calls[1]!.body).pageToken).toBe("p2");
    expect(days).toEqual([{ date: "2026-12-01", campaignId: "77", spendMinor: 1234, impressions: 500, clicks: 20, conversions: 1.5, revenue: 60 }]);
  });
});

describe("Meta client", () => {
  it("creates everything paused, with the cap and budget, then enables it", async () => {
    let n = 0;
    const { fetch, calls } = fakeFetch(() => ({ body: { id: `id${++n}` } }));
    const client = new MetaAdsClient({ accessToken: "tok", adAccountId: "12345", fetch });
    const ids = await client.launchPaused(plan(), { pageId: "999" });
    expect(ids).toEqual({ campaignId: "id1", adSetId: "id2", creativeIds: ["id3"], adIds: ["id4"] });
    const forms = calls.map((c) => Object.fromEntries(new URLSearchParams(c.body)));
    expect(calls[0]!.url).toBe("https://graph.facebook.com/v27.0/act_12345/campaigns");
    expect(forms[0]).toMatchObject({ objective: "OUTCOME_TRAFFIC", status: "PAUSED", spend_cap: "30000", special_ad_categories: "[]", is_adset_budget_sharing_enabled: "false", access_token: "tok" });
    expect(forms[1]).toMatchObject({ daily_budget: "2000", status: "PAUSED", campaign_id: "id1", end_time: "2026-12-31T00:00:00.000Z" });
    expect(JSON.parse(forms[1]!.targeting!)).toMatchObject({ geo_locations: { countries: ["GB"] }, age_min: 25, age_max: 54 });
    expect(JSON.parse(forms[2]!.object_story_spec!)).toMatchObject({ page_id: "999", link_data: { link: "https://shop.example.com/tables", name: "Oak tables" } });
    expect(forms[3]).toMatchObject({ adset_id: "id2", status: "PAUSED" });
    await client.enable(ids);
    expect(calls.slice(4).map((c) => [c.url.split("/").pop(), new URLSearchParams(c.body).get("status")])).toEqual([
      ["id4", "ACTIVE"],
      ["id2", "ACTIVE"],
      ["id1", "ACTIVE"],
    ]);
  });

  it("needs a pixel for sales, and reports partial ids and retryable errors", async () => {
    const { fetch } = fakeFetch((_c, n) => (n === 1 ? { body: { id: "c1" } } : { status: 400, body: { error: { message: "Bad targeting", code: 100 } } }));
    const client = new MetaAdsClient({ accessToken: "tok", adAccountId: "12345", fetch });
    await expect(client.launchPaused(plan({ objective: "sales" }), { pageId: "1" })).rejects.toThrow(/pixel/);
    const err = await client.launchPaused(plan(), { pageId: "1" }).catch((e) => e);
    expect(err).toBeInstanceOf(AdsApiError);
    expect(err.message).toBe("Bad targeting");
    expect(err.retryable).toBe(false);
    expect(err.partial).toMatchObject({ campaignId: "c1" });
    const limited = new MetaAdsClient({ accessToken: "t", adAccountId: "12345", fetch: fakeFetch(() => ({ status: 400, body: { error: { message: "Too many calls", code: 17 } } })).fetch });
    await expect(limited.pause("1")).rejects.toMatchObject({ retryable: true });
  });
});

describe("Google client", () => {
  it("creates a paused Search campaign with budget, countries, keywords and an RSA, then enables it", async () => {
    let n = 0;
    const { fetch, calls } = fakeFetch((c) => {
      const ops = JSON.parse(c.body).operations as unknown[];
      const service = c.url.split("/").pop()!.replace(":mutate", "");
      return { body: { results: ops.map(() => ({ resourceName: `customers/1234567890/${service}/${++n}` })) } };
    });
    const client = new GoogleAdsClient({ customerId: "1234567890", developerToken: "dev", accessToken: "tok", fetch });
    const ids = await client.launchPaused(plan());
    expect(ids.campaignId).toBe("2");
    const bodies = calls.map((c) => JSON.parse(c.body).operations[0]);
    expect(bodies[0].create).toMatchObject({ amountMicros: "20000000", deliveryMethod: "STANDARD" });
    expect(bodies[1].create).toMatchObject({ status: "PAUSED", advertisingChannelType: "SEARCH", campaignBudget: ids.budget, targetSpend: {}, startDateTime: "2026-12-01 00:00:00", endDateTime: "2026-12-31 23:59:59", containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING" });
    expect(bodies[1].create).not.toHaveProperty("startDate");
    expect(bodies[2].create).toEqual({ campaign: ids.campaign, location: { geoTargetConstant: "geoTargetConstants/2826" } });
    expect(bodies[4].create.keyword).toEqual({ text: "oak tables", matchType: "PHRASE" });
    expect(bodies[5].create.ad.responsiveSearchAd.headlines).toHaveLength(3);
    await client.enable(ids);
    expect(JSON.parse(calls.at(-1)!.body).operations[0]).toEqual({ update: { resourceName: ids.campaign, status: "ENABLED" }, updateMask: "status" });
  });

  it("reads Google Ads failures and refreshes tokens", async () => {
    const { fetch } = fakeFetch(() => ({
      status: 400,
      body: { error: { code: 400, status: "INVALID_ARGUMENT", message: "Request contains an invalid argument.", details: [{ errors: [{ errorCode: { budgetError: "NON_MULTIPLE_OF_MINIMUM_CURRENCY_UNIT" }, message: "Budget amount is not valid." }] }] } },
    }));
    const client = new GoogleAdsClient({ customerId: "1234567890", developerToken: "dev", accessToken: "tok", fetch });
    await expect(client.pause("customers/1234567890/campaigns/1")).rejects.toMatchObject({ message: "Budget amount is not valid.", code: "budgetError.NON_MULTIPLE_OF_MINIMUM_CURRENCY_UNIT" });
    const ok = fakeFetch(() => ({ body: { access_token: "new", expires_in: 60 } }));
    expect((await refreshGoogleAccessToken({ fetch: ok.fetch, clientId: "c", clientSecret: "s", refreshToken: "r" })).accessToken).toBe("new");
    expect(ok.calls[0]!.body).toContain("grant_type=refresh_token");
  });

  it("dry runs record calls without credentials", async () => {
    const dry = recordingFetch();
    const client = new MetaAdsClient({ accessToken: "secret-token", adAccountId: "12345", fetch: dry.fetch });
    await client.launchPaused(plan(), { pageId: "1" });
    expect(dry.calls).toHaveLength(4);
    expect(JSON.stringify(dry.calls)).not.toContain("secret-token");
  });
});
