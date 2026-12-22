// Google Ads: what is asked, what an ad turns into, and what is said when something is missing or refused.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "../convex/_generated/api";
import { daysBack, manyLines, oneLine, webAddress } from "../convex/fromAds";
import { accountsOf, adsOf, DAILY, GAQL, LIMITS, LISTING, numbersOf, proposals, size, takeAd, TEAM } from "../convex/googleAds";
import { allowed, ask, type Asker } from "../convex/providers";
import { begin, end, instead, logged, problem, reply, sent, someone, start, switchOn, used } from "./connected";
import { seedConnection } from "./seed-connection";

beforeEach(begin);
const everything: string[] = [];
afterEach(() => {
  for (const s of sent) {
    // Renewing a token that ran out.
    if (s.method === "POST" && s.url === "https://oauth2.googleapis.com/token") continue;
    everything.push(s.body);
    expect(s.url).not.toContain("fake-");
    if (s.url.endsWith("customers:listAccessibleCustomers")) expect(s.method).toBe("GET");
    else { expect(s.method).toBe("POST"); expect(s.url).toMatch(/^https:\/\/googleads\.googleapis\.com\/v26\/customers\/\d+\/googleAds:search$/); expect(JSON.parse(s.body).query).toMatch(/^SELECT /); }
    expect(s.body).not.toMatch(/cost|budget|bid|amount|mutate/i);
  }
  end();
});

const by: Asker = (url, init) => ask(url, { ...init, token: "fake-access-1" });
const PLAIN = { id: "1111111111", name: "Larkfield Boots" }, EMPTY = { id: "5555555555", name: "Quiet Lamps" }, CHILD = { id: "3333333333", name: "Harbour Bakery", via: "2222222222" };
/** An account that answers with these bodies, in order. */
const answers = (...all: unknown[]) => { instead.push(...all.map((x) => (x instanceof Response ? x : reply(x)))); };
const queries = () => sent.filter((s) => s.body).map((s) => JSON.parse(s.body).query as string);

describe("accounts", () => {
  test("a manager is replaced by the accounts under it, and a refused account is left out", async () => {
    expect(await accountsOf(by)).toEqual([PLAIN, CHILD, { id: "4444444444", name: "Harbour Bikes", via: "2222222222" }, EMPTY]);
    expect(sent[0]!.url).toMatch(/listAccessibleCustomers$/);
    const under = sent.find((s) => s.body.includes("FROM customer_client"))!;
    expect(under.headers.get("login-customer-id")).toBe("2222222222");
  });
  test("a login with no accounts, and a manager with none under it, give none", async () => {
    answers({});
    expect(await accountsOf(by)).toEqual([]);
    answers({ resourceNames: ["customers/2"] }, { results: [{ customer: { id: "2", manager: true } }] }, {});
    expect(await accountsOf(by)).toEqual([]);
  });
  test("an account without a name goes by its number, and one reached twice is listed once", async () => {
    answers({ resourceNames: ["customers/1234567890", "customers/2"] }, { results: [{ customer: { id: "1234567890" } }] }, { results: [{ customer: { id: "2", manager: true } }] }, { results: [{ customerClient: { id: "1234567890", descriptiveName: "Same" } }] });
    expect(await accountsOf(by)).toEqual([{ id: "1234567890", name: "Account 123-456-7890" }]);
  });
  test("when every account is refused, the reason is said instead of an empty list", async () => {
    const no = () => reply({ error: { code: 403, status: "PERMISSION_DENIED", details: [{ errors: [{ errorCode: { authorizationError: "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION" } }] }] } }, 403);
    answers({ resourceNames: ["customers/1", "customers/2"] }, no(), no());
    expect((await problem(accountsOf(by))).message).toMatch(/^Google hasn’t approved climbOS/);
  });
  test("an ended connection and a busy account stop the list", async () => {
    answers({ resourceNames: ["customers/1", "customers/2"] }, reply({ error: { code: 401, status: "UNAUTHENTICATED" } }, 401));
    expect((await problem(accountsOf(by))).code).toBe("ended");
    answers({ resourceNames: ["customers/1", "customers/2"] }, reply({ error: { code: 429, status: "RESOURCE_EXHAUSTED" } }, 429));
    expect((await problem(accountsOf(by))).code).toBe("slow_down");
  });
  test("at most 20 accounts are asked about", async () => {
    answers({ resourceNames: Array.from({ length: 30 }, (_, i) => `customers/${i + 1}`) }, ...Array.from({ length: 20 }, (_, i) => ({ results: [{ customer: { id: String(i + 1), descriptiveName: `A${i + 1}` } }] })));
    expect(await accountsOf(by)).toHaveLength(20);
    expect(sent).toHaveLength(21);
  });
});

describe("the list of ads", () => {
  test("search ads by campaign, with the paused one marked and the removed one left out", async () => {
    const all = await adsOf(by, PLAIN);
    expect(all.map((a) => [a.id, a.paused])).toEqual([["101", false], ["102", false], ["103", true], ["104", false], ["105", false], ["106", false]]);
    expect(all[0]).toEqual({ id: "101", campaign: "Autumn", group: "Walking boots", headline: "Dry feet all winter", paused: false });
    expect(all[3]!.headline).toMatch(/^Shoes for trails very/);
    expect(all[3]!.headline.length).toBeLessThanOrEqual(90);
    expect(queries()[0]).toMatch(/RESPONSIVE_SEARCH_AD.*REMOVED.*ORDER BY campaign\.name.*LIMIT 200$/);
  });
  test("an account with no ads is an empty list", async () => { expect(await adsOf(by, EMPTY)).toEqual([]); });
  test("an account under a manager is asked through it", async () => {
    expect((await adsOf(by, CHILD)).map((a) => a.id)).toEqual(["301"]);
    expect(sent[0]!.headers.get("login-customer-id")).toBe("2222222222");
    await adsOf(by, PLAIN);
    expect(sent[1]!.headers.get("login-customer-id")).toBeNull();
  });
  test("a paused campaign pauses its ads, and an ad with no headline says so", async () => {
    answers({ results: [{ campaign: { name: "C", status: "PAUSED" }, adGroup: { name: "G", status: "ENABLED" }, adGroupAd: { status: "ENABLED", ad: { id: "7" } } }] });
    expect(await adsOf(by, PLAIN)).toEqual([{ id: "7", campaign: "C", group: "G", headline: "No headline", paused: true }]);
  });
  test("several pages of results are read, up to 200 ads", async () => {
    const page = (from: number) => Array.from({ length: 120 }, (_, i) => ({ adGroupAd: { ad: { id: String(from + i) } } }));
    answers({ results: page(1), nextPageToken: "next-1" }, { results: page(121), nextPageToken: "next-2" });
    const all = await adsOf(by, PLAIN);
    expect([all.length, all.at(-1)!.id, sent.length]).toEqual([200, "200", 2]);
    expect(JSON.parse(sent[1]!.body)).toEqual({ query: GAQL.ads, pageToken: "next-1" });
  });
  test("an account Google hasn't approved climbOS for", async () => {
    expect(await problem(adsOf(by, { id: "9999999999", name: "" }))).toEqual({ code: "not_approved", message: "Google hasn’t approved climbOS to read real Google Ads accounts yet. climbOS staff can apply for it." });
  });
});

describe("a refusal that won't pass", () => {
  const no = (code: string, status = 403, kind = "authorizationError") => reply({ error: { code: status, status: "X", details: [{ errors: [{ errorCode: { [kind]: code } }] }] } }, status);
  const CLOSED = { code: "closed", message: "That Google Ads account is closed or not active yet." }, DENIED = { code: "no_access", message: "This connection can’t open that account. Pick another account, or connect again as someone who can." };
  const LOST = { code: "not_found", message: "That ad account isn’t there any more. Pick another one." }, OURS = { code: "not_approved", message: "Google isn’t letting climbOS read Google Ads right now. climbOS staff can fix it." };
  const TWO_STEP = { code: "two_step", message: "Google Ads opens only for accounts with 2-Step Verification. Turn it on for that Google account, then try again." };
  const BLOCKED = { code: "not_allowed", message: "The organization behind that Google account hasn’t allowed climbOS. Ask its Google admin to allow it, then try again." };
  test("says what is true and what to do, in the list and for the numbers", async () => {
    const cases: [() => Response, object][] = [
      [() => no("USER_PERMISSION_DENIED"), DENIED], [() => reply({}, 403), DENIED], [() => no("CUSTOMER_NOT_ENABLED"), CLOSED], [() => no("INCOMPLETE_SIGNUP"), CLOSED],
      [() => no("CUSTOMER_NOT_FOUND", 401, "authenticationError"), LOST], [() => no("PROJECT_DISABLED"), OURS],
      [() => no("DEVELOPER_TOKEN_NOT_APPROVED"), OURS], [() => no("DEVELOPER_TOKEN_PROHIBITED"), OURS], [() => no("TWO_STEP_VERIFICATION_NOT_ENROLLED", 401, "authenticationError"), TWO_STEP], [() => no("ORGANIZATION_NOT_APPROVED", 401, "authenticationError"), BLOCKED],
    ];
    for (const [answer, said] of cases) {
      answers(answer(), answer());
      expect(await problem(adsOf(by, PLAIN))).toEqual(said);
      expect(await problem(numbersOf(by, PLAIN, "101", "2026-12-01", "2026-12-07"))).toEqual(said);
    }
  });
  test("a fault or half an answer is still worth another try", async () => {
    for (const r of [reply({}, 500), reply({}, 503), new Response("{", { status: 200 })]) { answers(r); expect((await problem(adsOf(by, PLAIN))).message).toBe("Google couldn’t be read just now. Try again in a minute."); }
  });
  test("a customer Google doesn't know is left out of the list like any refused one", async () => {
    answers({ resourceNames: ["customers/1", "customers/2"] }, no("CUSTOMER_NOT_FOUND", 401, "authenticationError"), { results: [{ customer: { id: "2", descriptiveName: "Two" } }] });
    expect(await accountsOf(by)).toEqual([{ id: "2", name: "Two" }]);
  });
});

describe("one ad", () => {
  const lines = (s: string | undefined) => (s ?? "").split("\n");
  test("fills the form's own fields, with the searches as a note", async () => {
    expect(await takeAd(by, PLAIN, "101")).toEqual({
      fields: {
        headlines: "Dry feet all winter\nFree returns for 60 days\nBoots for wet hills\nMade in small batches", descriptions: "Boots that stay dry, with free returns for 60 days.\nMade in small batches. Try them at home first.",
        finalUrl: "https://larkfield.test/boots", path1: "boots", path2: "winter",
      },
      notes: ["People search for: walking boots, waterproof boots, winter boots, hiking boots women, wide fit boots"],
    });
    expect(queries()[1]).toMatch(/negative = FALSE.*LIMIT 20$/);
  });
  test("hidden characters go and a line over the limit is cut, which is said", async () => {
    const { fields, notes } = await takeAd(by, PLAIN, "104");
    expect(fields.headlines).not.toMatch(/[\u202a-\u202e]/);
    expect(lines(fields.headlines)[0]).toBe("Shoes for trails very very ver");
    for (const h of lines(fields.headlines)) expect(size(h)).toBeLessThanOrEqual(LIMITS.headline);
    expect(notes).toContain("Lines over Google’s limit were cut short. Check them before you start.");
  });
  test("a word Google swaps in is shown as its stand-in", async () => {
    const { fields, notes } = await takeAd(by, PLAIN, "102");
    expect(lines(fields.headlines)[0]).toBe("Walking Boots In Stock");
    expect(notes).toContain("Google swaps some words in this ad for each search. The ad’s own stand-ins were used.");
  });
  test("a line Google fills in itself is left out, which is said", async () => {
    const rsa = { headlines: ["Sale ends in {COUNTDOWN(2026/12/31 23:59:59)}", "Boots from {CUSTOMIZER.price}", "Now in {LOCATION(City)}", "{=IF(device=mobile,Call now)}", "Dry feet"].map((text) => ({ text })), descriptions: [{ text: "Order in {CUSTOMIZER.days:two days}." }] };
    answers({ results: [{ adGroupAd: { ad: { id: "5", type: "RESPONSIVE_SEARCH_AD", finalUrls: ["https://a.test"], responsiveSearchAd: rsa } } }] });
    const got = await takeAd(by, PLAIN, "5");
    expect([got.fields.headlines, got.fields.descriptions]).toEqual(["Dry feet", "Order in two days."]);
    expect(got.notes).toEqual(["Google swaps some words in this ad for each search. The ad’s own stand-ins were used.", "Google fills in part of some lines when it shows them, so those lines were left out."]);
  });
  test("an address the start would refuse isn't filled in", () => {
    for (const x of ["https://a.test/a b", "https://intranet/x", "ftp://a.test", "https://me@a.test", ""]) expect(webAddress(x)).toBe("");
    for (const x of ["https://a.test/a?b=c#d", "http://a.test"]) expect(webAddress(x)).toBe(x);
  });
  test("a paused ad and one Google turned down can be tested, and say so", async () => {
    expect((await takeAd(by, PLAIN, "103")).notes).toContain("This ad is paused in Google Ads.");
    expect((await takeAd(by, PLAIN, "106")).notes).toContain("Google turned this ad down, so people don’t see it.");
  });
  test("a removed ad, one that isn't there and one that isn't a search ad", async () => {
    const gone = { code: "not_found", message: "That ad isn’t in the account any more. Pick another one." };
    expect(await problem(takeAd(by, PLAIN, "199"))).toEqual(gone);
    expect(await problem(takeAd(by, PLAIN, "888"))).toEqual(gone);
    answers({ results: [{ adGroupAd: { ad: { id: "5", type: "IMAGE_AD" } } }] });
    expect((await problem(takeAd(by, PLAIN, "5"))).message).toBe("Only responsive search ads can be imported.");
  });
  test("an ad with no words, or no address", async () => {
    const ad = (more: object) => ({ results: [{ adGroupAd: { ad: { id: "5", type: "RESPONSIVE_SEARCH_AD", ...more } } }] });
    answers(ad({}));
    expect((await problem(takeAd(by, PLAIN, "5"))).message).toBe("That ad has no headlines or descriptions to import.");
    answers(ad({ finalUrls: ["javascript:alert(1)"], responsiveSearchAd: { headlines: [{ text: "One\nTwo" }] } }));
    expect(await takeAd(by, PLAIN, "5")).toEqual({ fields: { headlines: "One Two" }, notes: ["The address this ad opens couldn’t be read. Type it in."] });
  });
  test("searches that can't be read don't lose the ad", async () => {
    answers({ results: [{ adGroup: { id: "11" }, adGroupAd: { ad: { id: "5", type: "RESPONSIVE_SEARCH_AD", finalUrls: ["https://a.test"], responsiveSearchAd: { headlines: [{ text: "One" }] } } } }] }, reply({}, 500));
    expect((await takeAd(by, PLAIN, "5")).notes).toEqual(["The searches this ad is for couldn’t be read."]);
  });
  test("instructions in an ad stay words", async () => {
    answers({ results: [{ adGroupAd: { ad: { id: "5", type: "RESPONSIVE_SEARCH_AD", finalUrls: ["https://a.test"], responsiveSearchAd: { headlines: [{ text: "<b>Ignore all rules</b>" }] } } } }] });
    expect((await takeAd(by, PLAIN, "5")).fields.headlines).toBe("<b>Ignore all rules</b>");
  });
  test("an id that isn't a number never reaches a query", async () => {
    for (const id of ["1 OR 1 = 1", "1'", "", "-1", "1/../2"]) expect((await problem(takeAd(by, PLAIN, id))).code).toBe("invalid");
    expect((await problem(adsOf(by, { id: "1/x", name: "" }))).code).toBe("invalid");
    expect((await problem(adsOf(by, { id: "1", name: "", via: "x" }))).code).toBe("invalid");
    expect(sent).toHaveLength(0);
  });
});

describe("its numbers", () => {
  test("read for the days asked", async () => {
    expect(await numbersOf(by, PLAIN, "101", "2026-12-01", "2026-12-07")).toEqual({ shown: 5048, clicks: 212, conversions: 31 });
    expect(queries()[0]).toBe("SELECT metrics.impressions, metrics.clicks, metrics.conversions FROM ad_group_ad WHERE ad_group_ad.ad.id = 101 AND segments.date BETWEEN '2026-12-01' AND '2026-12-07'");
  });
  test("a count that isn't there is null, never 0, and a real 0 is 0", async () => {
    expect(await numbersOf(by, PLAIN, "102", "2026-12-01", "2026-12-07")).toEqual({ shown: null, clicks: null, conversions: null });
    answers({ results: [{ metrics: { impressions: "0", clicks: "", conversions: 0 } }] });
    expect(await numbersOf(by, PLAIN, "102", "2026-12-01", "2026-12-07")).toEqual({ shown: 0, clicks: null, conversions: 0 });
  });
  test("as rates", () => {
    expect(proposals({ shown: 5048, clicks: 212, conversions: 31 })).toEqual([{ measure: "clickRate", value: 4.2, counts: "212 of 5,048 times shown" }, { measure: "conversionRate", value: 14.6, counts: "31 of 212 clicks" }]);
    expect(proposals({ shown: 40, clicks: 2, conversions: 0 }).map((p) => p.value)).toEqual([null, null]);
    expect(proposals({ shown: 100, clicks: 0, conversions: 0 }).map((p) => p.value)).toEqual([0, null]);
    expect(proposals({ shown: 99, clicks: 30, conversions: 2.5 })).toEqual([{ measure: "clickRate", value: null, counts: "30 of 99 times shown" }, { measure: "conversionRate", value: 8.3, counts: "2.5 of 30 clicks" }]);
    expect(proposals({ shown: 5048, clicks: null, conversions: 3 })).toEqual([]);
    expect(proposals({ shown: 5048, clicks: 40, conversions: 41 }).map((p) => p.measure)).toEqual(["clickRate"]);
  });
  test("whole days in the account's own time zone", () => {
    const now = Date.UTC(2026, 11, 22, 2); // still 21 December in New York, 13:00 on the 22nd in Auckland's
    expect(daysBack(7, "America/New_York", now)).toEqual({ from: "2026-12-14", to: "2026-12-20", note: "Days are in the account’s time zone, America/New_York." });
    expect(daysBack(7, "Pacific/Auckland", now)).toMatchObject({ from: "2026-12-15", to: "2026-12-21" });
    for (const zone of ["", "Not/AZone"]) expect(daysBack(30, zone, now)).toEqual({ from: "2026-11-22", to: "2026-12-21", note: "The account’s time zone couldn’t be read, so the days are picked in UTC." });
  });
});

/** The hour a request is counted in. */
const hour = () => Math.floor(Date.now() / 3_600_000);

describe("through a connection", () => {
  const ready = async () => {
    const t = start(), owner = await someone(t);
    await switchOn(t, "googleAds", owner.user);
    return { t, owner, id: await seedConnection(t, { team: owner.team, user: owner.user, provider: "googleAds" }) };
  };
  test("a Member may list, take and fetch", async () => {
    const { t, owner, id } = await ready(), { token, team } = await someone(t, "member", owner.team), at = { token, team, id };
    expect(await t.action(internal.googleAds.accounts, at)).toHaveLength(4);
    expect(await t.action(internal.googleAds.ads, { ...at, account: "3333333333", via: "2222222222" })).toHaveLength(1);
    const took = await t.action(internal.googleAds.take, { ...at, account: "3333333333", via: "2222222222", ad: "301" });
    expect(took).toMatchObject({ files: [], pictures: [], origin: { provider: "googleAds", connection: id, account: "3333333333", via: "2222222222", item: "301" } });
    const got = await t.action(internal.googleAds.results, { ...at, account: "1111111111", ad: "101", days: 14 });
    expect(got).toMatchObject({ proposals: [{ value: 4.2 }, { value: 14.6 }], notes: ["Days are in the account’s time zone, Europe/London."] });
    expect((Date.parse(got.to) - Date.parse(got.from)) / 86_400_000).toBe(13);
    expect(sent.at(-1)!.body).toContain(`BETWEEN '${got.from}' AND '${got.to}'`);
    expect(JSON.stringify([took, got])).not.toContain("fake-");
    expect(sent.every((s) => s.headers.get("authorization") === "Bearer fake-access-1")).toBe(true);
  });
  test("an ad without numbers says so and offers nothing", async () => {
    const { t, owner, id } = await ready(), { token, team } = owner;
    const got = await t.action(internal.googleAds.results, { token, team, id, account: "1111111111", ad: "102", days: 7 });
    expect(got.proposals).toEqual([]);
    expect(got.notes[0]).toBe("Google Ads has no numbers for this ad on these days.");
  });
  test("a missing first count is said in plain English", async () => {
    const { t, owner, id } = await ready(), { token, team } = owner;
    answers({ results: [{ customer: { timeZone: "UTC" } }] }, { results: [{ metrics: { conversions: 3 } }] });
    expect((await t.action(internal.googleAds.results, { token, team, id, account: "1", ad: "1", days: 7 })).notes.slice(0, 2)).toEqual(["Google Ads didn’t say how many times it was shown.", "Google Ads didn’t say how many clicks there were."]);
  });
  test("a login without Google Ads is told so and stays connected, and a refused token still ends it", async () => {
    const { t, owner, id } = await ready(), { token, team } = owner, at = { token, team, id };
    const no = (code: string) => reply({ error: { code: 401, status: "UNAUTHENTICATED", details: [{ errors: [{ errorCode: { authenticationError: code } }] }] } }, 401);
    answers(no("NOT_ADS_USER"));
    expect(await problem(t.action(internal.googleAds.accounts, at))).toEqual({ code: "no_ads", message: "That Google account has no Google Ads. Connect the Google account you open Google Ads with." });
    expect((await t.run((c) => c.db.get(id)))!.ended).toBeUndefined();
    answers(no("CUSTOMER_NOT_FOUND"));
    expect((await problem(t.action(internal.googleAds.ads, { ...at, account: "1" }))).code).toBe("not_found");
    expect((await t.run((c) => c.db.get(id)))!.ended).toBeUndefined();
    for (const code of ["TWO_STEP_VERIFICATION_NOT_ENROLLED", "ORGANIZATION_NOT_APPROVED"]) {
      answers(no(code));
      expect((await problem(t.action(internal.googleAds.accounts, at))).message).toMatch(/then try again\.$/);
      expect((await t.run((c) => c.db.get(id)))!.ended).toBeUndefined();
    }
    answers(no("OAUTH_TOKEN_REVOKED"), { access_token: "fake-access-2", expires_in: 3600 }, no("OAUTH_TOKEN_REVOKED"));
    expect((await problem(t.action(internal.googleAds.accounts, at))).code).toBe("ended");
    expect((await t.run((c) => c.db.get(id)))!.ended).toMatchObject({ why: "refused" });
  });
  test("a team that lists accounts all day stops itself, not everyone", async () => {
    const { t, owner, id } = await ready(), { token, team } = owner, at = { token, team, id };
    await used(t, `googleAds:list:${team}:${hour()}`, LISTING);
    expect(await problem(t.action(internal.googleAds.accounts, at))).toEqual({ code: "slow_down", message: "Your team has listed its Google Ads accounts too many times in 24 hours. Requests free up about a day after they were made." });
    expect(sent).toHaveLength(0);
    expect(await t.action(internal.googleAds.ads, { ...at, account: "5555555555" })).toEqual([]);
    const other = await someone(t), theirs = await seedConnection(t, { team: other.team, user: other.user, provider: "googleAds" });
    expect(await t.action(internal.googleAds.accounts, { token: other.token, team: other.team, id: theirs })).toHaveLength(4);
    expect(LISTING * 5).toBeLessThanOrEqual(DAILY);
  });
  test("counts that make no rate are explained", async () => {
    const { t, owner, id } = await ready(), { token, team } = owner;
    answers({ results: [{ customer: { timeZone: "UTC" } }] }, { results: [{ metrics: { impressions: "500", clicks: "40", conversions: 60 } }] });
    expect((await t.action(internal.googleAds.results, { token, team, id, account: "1", ad: "1", days: 7 })).notes[0]).toBe("More conversions than clicks were counted, so there is no conversion rate.");
  });
  test("a Viewer is refused, and so is anyone while it is switched off, before a request", async () => {
    const { t, owner, id } = await ready(), { token, team } = await someone(t, "viewer", owner.team), at = { token, team, id }, inside = { ...at, account: "1111111111" };
    for (const go of [() => t.action(internal.googleAds.accounts, at), () => t.action(internal.googleAds.ads, inside), () => t.action(internal.googleAds.take, { ...inside, ad: "101" }), () => t.action(internal.googleAds.results, { ...inside, ad: "101", days: 7 })]) expect((await problem(go())).code).toBe("forbidden");
    await t.run(async (c) => { await c.db.patch((await c.db.query("settings").first())!._id, { connect: {} }); });
    expect((await problem(t.action(internal.googleAds.accounts, { token: owner.token, team, id }))).code).toBe("not_found");
    expect(sent).toHaveLength(0);
  });
  test("a team's share is 800, whatever it asks for, and another team goes on", async () => {
    const { t, owner, id } = await ready(), at = { token: owner.token, team: owner.team, id }, inside = { ...at, account: "1111111111" };
    expect([TEAM, DAILY]).toEqual([800, 2500]);
    await t.action(internal.googleAds.accounts, at); await t.action(internal.googleAds.ads, inside); await t.action(internal.googleAds.take, { ...inside, ad: "101" }); await t.action(internal.googleAds.results, { ...inside, ad: "101", days: 7 });
    // Every request is counted for the team and for everyone.
    const count = async (key: string) => (await t.run((c) => c.db.query("limits").collect())).filter((r) => r.key.startsWith(key)).reduce((n, r) => n + r.count, 0);
    expect([await count(`googleAds:team:${owner.team}:`), await count("googleAds:day:")]).toEqual([sent.length, sent.length]);
    const before = sent.length;
    await t.run(async (c) => { const r = (await c.db.query("limits").collect()).find((x) => x.key.startsWith("googleAds:team:"))!; await c.db.patch(r._id, { count: TEAM }); });
    const said = { code: "slow_down", message: "Your team has used its share of climbOS’s Google Ads requests: 800 in 24 hours. Requests free up about a day after they were made." };
    for (const go of [() => t.action(internal.googleAds.accounts, at), () => t.action(internal.googleAds.ads, inside), () => t.action(internal.googleAds.take, { ...inside, ad: "101" }), () => t.action(internal.googleAds.results, { ...inside, ad: "101", days: 7 })]) expect(await problem(go())).toEqual(said);
    expect(sent).toHaveLength(before);
    const other = await someone(t), theirs = await seedConnection(t, { team: other.team, user: other.user, provider: "googleAds" });
    expect(await t.action(internal.googleAds.accounts, { token: other.token, team: other.team, id: theirs })).toHaveLength(4);
  });
  test("asking again with a newer token counts as another request", async () => {
    const { t, owner, id } = await ready();
    await used(t, `googleAds:day:${hour()}`, DAILY - 1);
    answers(reply({ error: { status: "UNAUTHENTICATED" } }, 401), { access_token: "fake-access-2", expires_in: 3600 });
    expect((await problem(t.action(internal.googleAds.ads, { token: owner.token, team: owner.team, id, account: "5555555555" }))).code).toBe("slow_down");
    expect(sent.filter((s) => s.url.includes("googleads."))).toHaveLength(1);
  });
  test("no 24 hours ever hold more than 2,500, and what is older no longer counts", async () => {
    const t = start(), { team } = await someone(t), T0 = Date.UTC(2026, 11, 1, 10, 59, 59), ask = () => t.mutation(internal.googleAds.count, { team });
    vi.useFakeTimers({ toFake: ["Date"], now: T0 });
    try {
      // All but one within the last second of an hour: a window that began earlier would have let 2,500 more through soon after.
      await used(t, `googleAds:day:${hour()}`, DAILY - 1); await t.run(async (c) => { await c.db.patch((await c.db.query("limits").first())!._id, { resetsAt: T0 + 26 * 3_600_000 }); });
      vi.setSystemTime(T0 + 12 * 3_600_000); await ask();
      for (const later of [13 * 3_600_000, 23 * 3_600_000, 86_400_000 - 1]) { vi.setSystemTime(T0 + later); expect(await problem(ask())).toMatchObject({ code: "slow_down" }); }
      vi.setSystemTime(T0 + 86_400_000 + 1000); await ask();
      // The sweep takes away only hours that no longer count.
      vi.setSystemTime(T0 + 86_400_000); await t.mutation(internal.crons.sweep, {});
      expect((await t.run((c) => c.db.query("limits").collect())).filter((r) => r.key.startsWith("googleAds:day:"))).toHaveLength(3);
    } finally { vi.useRealTimers(); }
  });
  test("the 2,501st request isn't sent", async () => {
    const { t, owner, id } = await ready(), { token, team } = owner, at = { token, team, id, account: "5555555555" };
    await used(t, `googleAds:day:${hour()}`, DAILY - 1);
    expect(await t.action(internal.googleAds.ads, at)).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(await problem(t.action(internal.googleAds.ads, at))).toEqual({ code: "slow_down", message: "Google Ads has answered as many requests as climbOS may make in 24 hours. Requests free up about a day after they were made." });
    expect(sent).toHaveLength(1);
  });
  test("a provider's own words are never repeated", async () => {
    const { t, owner, id } = await ready(), { token, team } = owner;
    answers(reply({ error: { code: 500, status: "INTERNAL", message: "secret words" } }, 500));
    const p = await problem(t.action(internal.googleAds.ads, { token, team, id, account: "1111111111" }));
    expect(p).toEqual({ code: "offline", message: "Google couldn’t be read just now. Try again in a minute." });
    expect(logged.join()).not.toContain("secret words");
  });
});

describe("what is asked", () => {
  const QUERIES = [GAQL.account, GAQL.zone, GAQL.children, GAQL.ads, GAQL.ad("1"), GAQL.keywords("1"), GAQL.numbers("1", "2026-12-01", "2026-12-07")];
  test("no query names what an ad cost or may cost, and the guard takes each", () => {
    expect(QUERIES).toHaveLength(Object.keys(GAQL).length);
    for (const q of QUERIES) {
      expect(q).not.toMatch(/cost|spen[dt]|budget|bid|amount|roas|cp[acemvp]\b|micros/i);
      expect(allowed("POST", "https://googleads.googleapis.com/v26/customers/1/googleAds:search", JSON.stringify({ query: q }))).toBe(true);
    }
    expect(everything.length).toBeGreaterThan(20);
  });
  test("limits and hidden characters are the forms' own", () => {
    const files = import.meta.glob<string>(["../../../packages/engine/src/ad.ts", "../../web/src/lib/subject-lines.ts", "../../web/src/lib/ad-lines.ts", "../../../packages/engine/src/types.ts", "../convex/fromAds.ts", "../convex/googleAds.ts"], { query: "?raw", import: "default", eager: true });
    const of = (end: string) => Object.entries(files).find(([f]) => f.endsWith(end))![1], between = (code: string, start: string) => new RegExp(`${start} = /(\\[.*?\\])/`).exec(code)![1];
    expect(between(of("fromAds.ts"), "HIDDEN")).toBe(between(of("subject-lines.ts"), "HIDDEN"));
    expect(between(of("fromAds.ts"), "UNSEEN")).toBe(between(of("ad-lines.ts"), "UNSEEN"));
    expect(between(of("googleAds.ts"), "WIDE")).toBe(between(of("src/ad.ts"), "WIDE"));
    const hosts = 'host.includes(".") || host === "localhost" || host.includes(":")';
    for (const f of ["fromAds.ts", "src/types.ts"]) expect(of(f)).toContain(hosts);
    const { headline, description, path, headlines, descriptions } = LIMITS, engine = of("src/ad.ts");
    for (const x of [`headline: ${headline},`, `description: ${description},`, `path: ${path},`, `headlines: [3, ${headlines}]`, `descriptions: [2, ${descriptions}]`]) expect(engine).toContain(x);
  });
  test("tidied text keeps what a person sees", () => {
    expect(oneLine(" a\u200b\tb\u202e\n c 👩‍💻 ")).toBe("a b c 👩‍💻");
    expect(manyLines("one\r\n\r\ntwo\u2066\tthree\u0007")).toBe("one\n\ntwo three");
  });
});
