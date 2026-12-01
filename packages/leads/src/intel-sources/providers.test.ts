// DataForSEO and Hunter adapters on fixtures (no network, no key). The fixtures are
// hand-written from the providers' documented answers (named *-handwritten-from-docs):
// neither provider has a key set yet, so nothing was recorded.
import { describe, expect, it } from "vitest";
import { fixture } from "../test-helpers";
import { findPersonEmail } from "../waterfall";
import { SourceError } from "./adapter";
import { dataForSeoClient, dataForSeoEstimates, dataForSeoFits, targetDomain } from "./dataforseo";
import { hunterClient, hunterFindEmail, hunterFits, hunterStatus, hunterVerifyEmail } from "./hunter";

type Call = { url: string; init: RequestInit | undefined };
const fakeFetch = (routes: Record<string, string | ((init?: RequestInit) => Response)>, calls: Call[]) =>
  (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    const key = Object.keys(routes).find((k) => url.startsWith(k));
    if (!key) return new Response("{}", { status: 404 });
    const r = routes[key]!;
    return typeof r === "string" ? new Response(r, { status: 200, headers: { "content-type": "application/json" } }) : r(init);
  }) as typeof fetch;
const noWait = { sleep: async () => {} };

describe("DataForSEO", () => {
  it("reads traffic, keywords and backlinks as estimates, adds up the reported cost, and skips an API that isn't on", async () => {
    const calls: Call[] = [];
    const fetch = fakeFetch(
      {
        "https://api.dataforseo.com/v3/dataforseo_labs/google/bulk_traffic_estimation/live": fixture("intel/dataforseo-bulk-traffic-handwritten-from-docs.json"),
        "https://api.dataforseo.com/v3/dataforseo_labs/google/ranked_keywords/live": fixture("intel/dataforseo-ranked-keywords-handwritten-from-docs.json"),
        "https://api.dataforseo.com/v3/backlinks/summary/live": fixture("intel/dataforseo-backlinks-summary-not-active-handwritten-from-docs.json"),
      },
      calls,
    );
    const r = await dataForSeoEstimates("https://www.Fixture-Co.example/about", { login: "fixture-login", password: "fixture-password", client: dataForSeoClient({ fetch, ...noWait }) });
    expect(r.domain).toBe("fixture-co.example");
    expect(r.costUsd).toBeCloseTo(0.0253, 4);
    expect(r.estimates.find((e) => e.metric === "organic_traffic")!.value).toBe(1843.6);
    expect(r.estimates.find((e) => e.metric === "paid_keywords")!.value).toBe(9);
    expect(r.estimates.find((e) => e.metric === "top_keywords")!.detail).toEqual({
      total: 412,
      keywords: [
        { keyword: "fixture payroll software", volume: 880, position: 3, url: "https://fixture-co.example/payroll" },
        { keyword: "fixture co", volume: 320, position: 1, url: "https://fixture-co.example/" },
      ],
    });
    expect(r.estimates.some((e) => e.metric === "backlinks")).toBe(false);
    // Basic auth in the header; one task per POST; the target without scheme or www.
    expect(calls[0]!.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual([{ targets: ["fixture-co.example"], item_types: ["organic", "paid"] }]);
    const headers = calls[0]!.init?.headers as Record<string, string>;
    expect(headers.Authorization ?? headers.authorization).toBe(`Basic ${Buffer.from("fixture-login:fixture-password").toString("base64")}`);
    expect(calls.every((c) => !c.url.includes("fixture-password"))).toBe(true);
  });

  it("stops when the account is out of funds, and the monthly cap holds", async () => {
    const fetch = fakeFetch({ "https://api.dataforseo.com/": fixture("intel/dataforseo-out-of-funds-handwritten-from-docs.json") }, []);
    await expect(dataForSeoEstimates("fixture-co.example", { login: "l", password: "p", client: dataForSeoClient({ fetch, ...noWait }) })).rejects.toMatchObject({ refused: true });
    expect(dataForSeoFits(9.9, 10)).toBe(true);
    expect(dataForSeoFits(9.95, 10)).toBe(false);
    expect(dataForSeoFits(0, 0)).toBe(false);
    expect(targetDomain("not a domain")).toBeNull();
  });
});

describe("Hunter", () => {
  it("finds an email (provider-reported), with the key in a header and never in the address", async () => {
    const calls: Call[] = [];
    const fetch = fakeFetch({ "https://api.hunter.io/v2/email-finder": fixture("intel/hunter-email-finder-handwritten-from-docs.json") }, calls);
    const r = await hunterFindEmail({ domain: "fixture-co.example", first: "Alexis", last: "Fixture", fullName: "Alexis Fixture" }, { key: "hunter-fixture-key", client: hunterClient({ fetch, ...noWait }) });
    expect(r).toEqual({ finding: { address: "alexis.fixture@fixture-co.example", status: "valid", source: "hunter", confidence: 0.97, catchAll: null }, credits: 1 });
    expect(calls[0]!.url).toBe("https://api.hunter.io/v2/email-finder?domain=fixture-co.example&first_name=Alexis&last_name=Fixture");
    const h = Object.fromEntries(Object.entries((calls[0]!.init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    expect(h["x-api-key"]).toBe("hunter-fixture-key");
  });

  it("nothing found costs nothing; an opted-out person is dropped; a used-up plan stops", async () => {
    const empty = fakeFetch({ "https://api.hunter.io/": JSON.stringify({ data: { email: null, score: null } }) }, []);
    expect(await hunterFindEmail({ domain: "x.example", first: "A", last: "B", fullName: "A B" }, { key: "k", client: hunterClient({ fetch: empty, ...noWait }) })).toEqual({ finding: null, credits: 0 });
    const gone = fakeFetch({ "https://api.hunter.io/": () => new Response("{}", { status: 451 }) }, []);
    expect(await hunterFindEmail({ domain: "x.example", first: "A", last: "B", fullName: "A B" }, { key: "k", client: hunterClient({ fetch: gone, ...noWait }) })).toEqual({ finding: null, credits: 0, optedOut: true });
    const out = fakeFetch({ "https://api.hunter.io/": () => new Response("{}", { status: 429 }) }, []);
    await expect(hunterFindEmail({ domain: "x.example", first: "A", last: "B", fullName: "A B" }, { key: "k", client: hunterClient({ fetch: out, ...noWait }) })).rejects.toBeInstanceOf(SourceError);
  });

  it("verifies, waiting out a 202, and maps Hunter's words", async () => {
    let n = 0;
    const fetch = fakeFetch(
      { "https://api.hunter.io/v2/email-verifier": () => (n++ === 0 ? new Response("{}", { status: 202 }) : new Response(fixture("intel/hunter-email-verifier-accept-all-handwritten-from-docs.json"), { status: 200 })) },
      [],
    );
    const r = await hunterVerifyEmail("sam.fixture@fixture-co.example", { key: "k", client: hunterClient({ fetch, ...noWait }), sleep: async () => {} });
    expect(r).toEqual({ finding: { address: "sam.fixture@fixture-co.example", status: "risky", source: "hunter", confidence: 0.72, catchAll: true }, credits: 0.5 });
    expect(n).toBe(2);
    expect([hunterStatus("valid"), hunterStatus("invalid"), hunterStatus("disposable"), hunterStatus("webmail"), hunterStatus("unknown")]).toEqual(["valid", "invalid", "invalid", "risky", "unverified"]);
    expect(hunterFits(49, 50)).toBe(true);
    expect(hunterFits(49.5, 50)).toBe(false);
  });

  it("runs in the email waterfall after the free guesses, alongside them, and only when nothing is verified", async () => {
    const asked: string[] = [];
    const hunter = async (i: { domain: string }) => {
      asked.push(i.domain);
      return { address: "alexis.fixture@fixture-co.example", status: "valid" as const, source: "hunter" as const, confidence: 0.97 };
    };
    const person = { name: { first: "Alexis", last: "Fixture" }, fullName: "Alexis Fixture", websiteEmail: null, linkedin: null, companyName: "Fixture Co", domain: "www.fixture-co.example" };
    const resolveMx = async () => [{ exchange: "mx.fixture-co.example", priority: 10 }];
    const refused = async () => ({ status: "invalid" as const, reachable: "invalid", catchAll: false });
    const r = await findPersonEmail(person, { pattern: null, resolveMx, reacher: refused as never, hunter });
    expect(asked).toEqual(["fixture-co.example"]);
    expect(r.email).toMatchObject({ address: "alexis.fixture@fixture-co.example", source: "hunter", status: "valid" });
    expect(r.log.map((l) => l.source)).toEqual(["pattern", "checks", "reacher", "hunter"]);
    const valid = async () => ({ status: "valid" as const, reachable: "safe", catchAll: false });
    asked.length = 0;
    await findPersonEmail(person, { pattern: null, resolveMx, reacher: valid as never, hunter });
    expect(asked).toEqual([]);
  });

  it("asks Hunter's verifier only when Reacher can't settle the address (catch-all or unknown)", async () => {
    const person = { name: { first: "Sam", last: "Fixture" }, fullName: "Sam Fixture", websiteEmail: null, linkedin: null, companyName: "Fixture Co", domain: "fixture-co.example" };
    const resolveMx = async () => [{ exchange: "mx.fixture-co.example", priority: 10 }];
    const verified: string[] = [];
    // The verifier's answer is the hand-written-from-docs accept-all fixture, then a valid one.
    const hunterVerify = (status: "valid" | "risky" | "invalid") => async (email: string) => {
      verified.push(email);
      return { address: email, status, source: "hunter" as const, confidence: 0.9, catchAll: status === "risky" ? true : null };
    };
    const catchAll = async (email: string) => ({ email, status: "risky" as const, reachable: "risky", catchAll: true });
    const unknown = async (email: string) => ({ email, status: "unknown" as const, reachable: "unknown", catchAll: null });

    // Catch-all: the first guess goes to Hunter; a valid verdict settles it, labelled Hunter's.
    let r = await findPersonEmail(person, { pattern: null, resolveMx, reacher: catchAll as never, hunterVerify: hunterVerify("valid") });
    expect(verified).toEqual(["sam.fixture@fixture-co.example"]);
    expect(r.email).toMatchObject({ address: "sam.fixture@fixture-co.example", status: "valid", source: "hunter" });
    expect(r.log.map((l) => l.source)).toEqual(["pattern", "checks", "reacher", "hunter_verify"]);
    expect(r.log.at(-1)!.note).toContain("provider-reported");

    // Unknown: Hunter's accept-all answer moves an unverified address to risky, nothing more.
    verified.length = 0;
    r = await findPersonEmail(person, { pattern: null, resolveMx, reacher: unknown as never, hunterVerify: hunterVerify("risky") });
    expect(verified).toEqual(["sam.fixture@fixture-co.example"]);
    expect(r.email).toMatchObject({ status: "risky", source: "hunter" });

    // Undeliverable per Hunter: the address is dropped and the finder may still look.
    verified.length = 0;
    const found: string[] = [];
    r = await findPersonEmail(person, {
      pattern: null,
      resolveMx,
      reacher: catchAll as never,
      hunterVerify: hunterVerify("invalid"),
      hunter: async (i) => (found.push(i.domain), null),
    });
    expect(r.rejected).toContain("sam.fixture@fixture-co.example");
    expect(r.email).toBeNull();
    expect(found).toEqual(["fixture-co.example"]);

    // Cap reached or Hunter refused (null): the Reacher answer stands.
    r = await findPersonEmail(person, { pattern: null, resolveMx, reacher: catchAll as never, hunterVerify: async () => null });
    expect(r.email).toMatchObject({ status: "risky", source: "reacher", catchAll: true });

    // Reacher settled it (valid, or a clear answer): Hunter isn't asked.
    verified.length = 0;
    const valid = async (email: string) => ({ email, status: "valid" as const, reachable: "safe", catchAll: false });
    await findPersonEmail(person, { pattern: null, resolveMx, reacher: valid as never, hunterVerify: hunterVerify("valid") });
    const refused = async (email: string) => ({ email, status: "invalid" as const, reachable: "invalid", catchAll: false });
    await findPersonEmail(person, { pattern: null, resolveMx, reacher: refused as never, hunterVerify: hunterVerify("valid") });
    expect(verified).toEqual([]);
  });
});

describe("source errors", () => {
  it("never carry a key from the address into the message (SAM.gov's key is a query parameter)", async () => {
    const { tenderClient, readSamGov } = await import("./tenders");
    const { withoutQueries } = await import("./adapter");
    const key = "SAMFIXTUREKEY0123456789abcdefghijklmnopq";
    // A redirect loop makes the fetch layer quote the whole request address in its error.
    const loop = (async (url: string) => new Response(null, { status: 302, headers: { location: url } })) as unknown as typeof fetch;
    const client = tenderClient("sam_gov", { fetch: loop, sleep: async () => undefined });
    const err = await readSamGov(client, { apiKey: key, fromIso: "2026-11-01", toIso: "2026-12-01", maxPages: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(String((err as Error).message)).toContain("api.sam.gov/opportunities/v2/search");
    expect(String((err as Error).message)).not.toContain(key.slice(0, 12));
    expect(withoutQueries("failed at https://x.example/a?api_key=secret#f and http://y.example")).toBe("failed at https://x.example/a and http://y.example/");
  });
});
