// Tomba, Snov.io and People Data Labs (1.1.02): parsing, refusals, credits, and their place in the
// email waterfall (after Hunter, only while nothing verified is found). Success answers are
// hand-written from the providers' docs (no keys yet); the refusals are real recordings.
import { describe, expect, it } from "vitest";
import { fakeFetch, fixture, type FakeRoute } from "../test-helpers";
import { findPersonEmail, type EmailFinding, type EmailProviderStep } from "../waterfall";
import {
  PDL_API,
  SNOV_API,
  TOMBA_API,
  capFits,
  parseSnovKey,
  parseTombaKey,
  pdlClient,
  pdlCompanyFacts,
  pdlFindEmail,
  providerStatus,
  snovClient,
  snovFindEmail,
  snovToken,
  snovVerifyEmail,
  tombaClient,
  tombaFindEmail,
  tombaVerifyEmail,
} from "./email-providers";

const json = (name: string, status = 200): FakeRoute => ({ status, body: fixture(`email-providers/${name}`), headers: { "content-type": "application/json" } });
const noSleep = { sleep: async () => {} };
const KEY = { key: "ta_fixture", secret: "ts_fixture" };
const input = { domain: "example.com", first: "Jane", last: "Doe", fullName: "Jane Doe" };

describe("Tomba", () => {
  const finder = `${TOMBA_API}/email-finder?${new URLSearchParams({ domain: "example.com", first_name: "Jane", last_name: "Doe" })}`;

  it("reads a found address with its verdict, and sends the key in headers only", async () => {
    const f = fakeFetch({ [finder]: json("tomba-finder.handwritten.json") });
    const r = await tombaFindEmail(input, { key: KEY, client: tombaClient({ fetch: f.fetch, ...noSleep }) });
    expect(r).toEqual({ finding: { address: "jane.doe@example.com", status: "valid", source: "tomba", confidence: 0.97, catchAll: false }, credits: 1 });
    expect(f.calls[0]!.url).not.toContain("ta_fixture");
    expect(f.calls[0]!.headers["x-tomba-secret"]).toBe("ts_fixture");
  });

  it("treats the real 400 for a bad key as a refusal, not as 'no address'", async () => {
    const f = fakeFetch({ [finder]: json("tomba-finder-nokey.json", 400) });
    await expect(tombaFindEmail(input, { key: KEY, client: tombaClient({ fetch: f.fetch, ...noSleep }) })).rejects.toMatchObject({ refused: true });
  });

  it("verifies an accept-all address as risky", async () => {
    const f = fakeFetch({ [`${TOMBA_API}/email-verifier?${new URLSearchParams({ email: "jane.doe@example.com" })}`]: json("tomba-verifier-acceptall.handwritten.json") });
    const r = await tombaVerifyEmail("jane.doe@example.com", { key: KEY, client: tombaClient({ fetch: f.fetch, ...noSleep }) });
    expect(r.finding).toMatchObject({ status: "risky", catchAll: true, source: "tomba" });
  });

  it("parses key:secret pairs and verdict words", () => {
    expect(parseTombaKey("ta_x:ts_y")).toEqual({ key: "ta_x", secret: "ts_y" });
    expect(parseTombaKey("nocolon")).toBeNull();
    expect(parseSnovKey("id:secret")).toEqual({ clientId: "id", clientSecret: "secret" });
    expect([providerStatus("valid"), providerStatus(null, "undeliverable"), providerStatus("webmail"), providerStatus("unknown")]).toEqual(["valid", "invalid", "risky", "unverified"]);
    expect([capFits(24, 25), capFits(25, 25), capFits(0, 0)]).toEqual([true, false, false]);
  });
});

describe("Snov.io", () => {
  const routes = (result: string): Record<string, FakeRoute> => ({
    [`${SNOV_API}/v1/oauth/access_token`]: json("snov-token.handwritten.json"),
    [`${SNOV_API}/v2/emails-by-domain-by-name/start`]: json("snov-start.handwritten.json"),
    [`${SNOV_API}/v2/emails-by-domain-by-name/result?task_hash=fixturehash`]: json(result),
    [`${SNOV_API}/v2/email-verification/start`]: json("snov-start.handwritten.json"),
    [`${SNOV_API}/v2/email-verification/result?task_hash=fixturehash`]: json("snov-verify-result.handwritten.json"),
  });

  it("gets a token once, starts the lookup and reads its result (catch-all as risky)", async () => {
    const f = fakeFetch(routes("snov-finder-result.handwritten.json"));
    const client = snovClient({ fetch: f.fetch, ...noSleep });
    const token = snovToken({ clientId: "id", clientSecret: "secret" }, client);
    const r = await snovFindEmail(input, { token, client, ...noSleep });
    expect(r).toEqual({ finding: { address: "jane@example.com", status: "risky", source: "snov", confidence: 0.5, catchAll: true }, credits: 1 });
    const v = await snovVerifyEmail("jane@example.com", { token, client, ...noSleep });
    expect(v.finding?.status).toBe("invalid");
    expect(f.calls.filter((c) => c.url.endsWith("/oauth/access_token"))).toHaveLength(1);
    expect(f.calls.find((c) => c.url.endsWith("/start"))!.headers.authorization).toBe("Bearer fixture-token");
    expect(JSON.parse(f.calls.find((c) => c.url.endsWith("emails-by-domain-by-name/start"))!.body!)).toEqual({ rows: [{ first_name: "Jane", last_name: "Doe", domain: "example.com" }] });
  });

  it("refuses bad credentials (real answer)", async () => {
    const f = fakeFetch({ [`${SNOV_API}/v1/oauth/access_token`]: json("snov-token-badcreds.json", 401) });
    const client = snovClient({ fetch: f.fetch, ...noSleep });
    await expect(snovFindEmail(input, { token: snovToken({ clientId: "x", clientSecret: "y" }, client), client, ...noSleep })).rejects.toMatchObject({ refused: true });
  });
});

describe("People Data Labs", () => {
  const person = `${PDL_API}/person/enrich?${new URLSearchParams({ min_likelihood: "6", company: "example.com", first_name: "Jane", last_name: "Doe" })}`;

  it("takes a work address at the company's domain only, never a personal one", async () => {
    const f = fakeFetch({ [person]: json("pdl-person.handwritten.json") });
    const r = await pdlFindEmail(input, { key: "pdl_fixture", client: pdlClient({ fetch: f.fetch, ...noSleep }) });
    expect(r.finding).toMatchObject({ address: "jane.doe@example.com", status: "unverified", source: "pdl" });
    expect(f.calls[0]!.headers["x-api-key"]).toBe("pdl_fixture");
  });

  it("gives nothing (but counts the match) on the free plan, where addresses are withheld", async () => {
    const f = fakeFetch({ [person]: json("pdl-person-free-plan.handwritten.json") });
    expect(await pdlFindEmail(input, { key: "k", client: pdlClient({ fetch: f.fetch, ...noSleep }) })).toEqual({ finding: null, credits: 1 });
  });

  it("charges nothing without a match and refuses a missing key (real 401)", async () => {
    const none = fakeFetch({ [person]: { status: 404, body: '{"status":404,"error":{"type":"not_found"}}' } });
    expect(await pdlFindEmail(input, { key: "k", client: pdlClient({ fetch: none.fetch, ...noSleep }) })).toEqual({ finding: null, credits: 0 });
    const f = fakeFetch({ [person]: json("pdl-person-nokey.json", 401) });
    await expect(pdlFindEmail(input, { key: "k", client: pdlClient({ fetch: f.fetch, ...noSleep }) })).rejects.toMatchObject({ refused: true });
  });

  it("company facts are provider-reported with the lowest priority", async () => {
    const f = fakeFetch({ [`${PDL_API}/company/enrich?${new URLSearchParams({ website: "https://example.com", min_likelihood: "6" })}`]: json("pdl-company.handwritten.json") });
    const r = await pdlCompanyFacts("https://example.com", { key: "k", client: pdlClient({ fetch: f.fetch, ...noSleep }), at: "2026-12-01T00:00:00Z" });
    expect(r?.facts).toMatchObject({ employees: { value: "51-200", count: 120, source: "pdl" }, founded: { year: 2012 }, industry: { value: "computer software" } });
  });
});

describe("the waterfall after Hunter", () => {
  const step = (source: EmailProviderStep["source"], finding: EmailFinding | null, calls: string[]): EmailProviderStep => ({
    source,
    name: source,
    find: async () => (calls.push(source), finding),
  });

  it("asks each provider in order, only while nothing verified is found", async () => {
    const calls: string[] = [];
    const out = await findPersonEmail(
      { name: { first: "Jane", last: "Doe" }, fullName: "Jane Doe", websiteEmail: null, linkedin: null, companyName: "Example", domain: "example.com" },
      {
        pattern: null,
        // A mail server that exists, so the free checks keep the guesses (Reacher is off).
        resolveMx: async () => [{ exchange: "mx.example.com", priority: 10 }],
        hunter: async () => (calls.push("hunter"), null),
        providers: [
          step("tomba", { address: "jane@example.com", status: "risky", source: "tomba", confidence: 0.6 }, calls),
          step("snov", { address: "jane.doe@example.com", status: "valid", source: "snov", confidence: 0.85 }, calls),
          step("pdl", null, calls),
        ],
      },
    );
    expect(calls).toEqual(["hunter", "tomba", "snov"]);
    expect(out.email).toMatchObject({ address: "jane.doe@example.com", status: "valid", source: "snov" });
    expect(out.log.find((l) => l.source === "snov")?.note).toMatch(/provider-reported/);
  });
});
