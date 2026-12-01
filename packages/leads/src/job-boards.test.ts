// Public job boards (1.1.02): Remote OK's real feed, USAJOBS (hand-written answer; the 401 is real),
// conservative matching, de-duplication with the company's own careers board, attribution links.
import { describe, expect, it } from "vitest";
import { boardSignals, matchPostings, parseRemoteOk, parseUsajobs, parseUsajobsKey, readRemoteOk, remoteOkClient, REMOTE_OK_API, searchUsajobs, USAJOBS_API, usajobsClient } from "./job-boards";
import { fakeFetch, fixture } from "./test-helpers";

const AT = "2026-12-01T10:00:00.000Z";
const noSleep = { sleep: async () => {} };

describe("Remote OK", () => {
  it("reads the real feed, skipping the legal notice, linking Remote OK's own job pages", async () => {
    const f = fakeFetch({ [REMOTE_OK_API]: { body: fixture("jobs/remoteok-api-2026-12-01.trimmed.json"), headers: { "content-type": "application/json" } } });
    const postings = await readRemoteOk({ client: remoteOkClient({ fetch: f.fetch, ...noSleep }) });
    expect(postings.map((p) => [p.company, p.title])).toEqual([
      ["Vonage", "Mid-Market Account Manager (German Speaking)"],
      ["ElevenLabs", "GTM Lead - Outbound & Prospecting"],
    ]);
    expect(postings.every((p) => p.url.startsWith("https://remoteok.com/remote-jobs/"))).toBe(true);
    expect(() => parseRemoteOk({ error: "x" })).toThrow();
  });

  it("matches only an exact, unique, long enough name, marked ambiguous; skips titles already on their own board", () => {
    const postings = parseRemoteOk(JSON.parse(fixture("jobs/remoteok-api-2026-12-01.trimmed.json")));
    const m = matchPostings(postings, [
      { id: "a", name: "Vonage Holdings Corp", domain: "vonage.com" },
      { id: "b", name: "ElevenLabs Inc.", domain: "elevenlabs.io", hiring: { titles: ["GTM Lead - Outbound & Prospecting"] } },
    ]);
    // "Vonage Holdings" isn't "Vonage"; ElevenLabs' post is already on its careers board.
    expect(m.size).toBe(0);
    const twins = matchPostings(postings, [
      { id: "a", name: "Vonage", domain: "vonage.com" },
      { id: "c", name: "VONAGE LTD", domain: null },
    ]);
    expect(twins.size).toBe(0);
    const one = matchPostings(postings, [{ id: "a", name: "Vonage Inc", domain: "vonage.com" }]);
    const s = boardSignals(one.get("a")!, { at: AT });
    expect(s).toEqual([
      expect.objectContaining({
        kind: "hiring",
        title: "Hiring: Mid-Market Account Manager (German Speaking), Europe (Remote OK)",
        source: "remoteok",
        sourceUrl: expect.stringMatching(/^https:\/\/remoteok\.com\//),
        dedupeKey: "job_board:remoteok:1138361",
        detail: expect.objectContaining({ board: "Remote OK", matched_by: "name", ambiguous: true }),
      }),
    ]);
  });
});

describe("USAJOBS", () => {
  const auth = { email: "ops@example.test", key: "fixture-key-123" };
  const url = `${USAJOBS_API}?${new URLSearchParams({ Keyword: "Department of Veterans Affairs", DatePosted: "7", ResultsPerPage: "100", Fields: "Min" })}`;

  it("sends the key in its header and the email as User-Agent, and matches an agency with a .gov website", async () => {
    const f = fakeFetch({ [url]: { body: fixture("jobs/usajobs-search.handwritten.json"), headers: { "content-type": "application/json" } } });
    const postings = await searchUsajobs("Department of Veterans Affairs", { auth, client: usajobsClient({ fetch: f.fetch, ...noSleep }) });
    expect(f.calls[0]!.headers["authorization-key"]).toBe("fixture-key-123");
    expect(f.calls[0]!.headers["user-agent"]).toBe("ops@example.test");
    expect(f.calls[0]!.url).not.toContain("fixture-key");
    const va = { id: "va", name: "Department of Veterans Affairs", domain: "va.gov" };
    const notGov = { id: "x", name: "Department of Veterans Affairs", domain: "va-fan-club.com" };
    expect([...matchPostings(postings, [va]).keys()]).toEqual(["va"]);
    expect(matchPostings(postings, [notGov]).size).toBe(0);
    expect(boardSignals(matchPostings(postings, [va]).get("va")!, { at: AT })[0]).toMatchObject({ source: "usajobs", sourceUrl: "https://www.usajobs.gov/job/800000001", detail: { matched_by: "name_and_gov_domain" } });
  });

  it("refuses without a key (real 401) and reads email:key slots", async () => {
    const f = fakeFetch({ [url]: { status: 401, body: fixture("jobs/usajobs-search-nokey.json"), headers: { "content-type": "application/json" } } });
    await expect(searchUsajobs("Department of Veterans Affairs", { auth, client: usajobsClient({ fetch: f.fetch, ...noSleep }) })).rejects.toMatchObject({ refused: true });
    expect(parseUsajobsKey("ops@example.test:abcdefgh12")).toEqual({ email: "ops@example.test", key: "abcdefgh12" });
    expect(parseUsajobsKey("nokey")).toBeNull();
    expect(parseUsajobs({})).toEqual([]);
  });
});
