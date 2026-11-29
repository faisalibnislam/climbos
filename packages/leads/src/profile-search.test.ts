import { describe, expect, it } from "vitest";
import { enrichCompanyPeople } from "./people";
import { findLinkedInCompany, findLinkedInProfile, linkedInCompanyUrl, linkedInProfileUrl, pickProfile, serperSearch, type SearchResult } from "./profile-search";
import type { WebsiteFacts } from "./types";

const r = (title: string, url: string, snippet = ""): SearchResult => ({ title, url, snippet });

describe("LinkedIn URLs", () => {
  it("normalises profile and company links from any country subdomain", () => {
    expect(linkedInProfileUrl("https://uk.linkedin.com/in/Jane-Doe-123/")).toBe("https://www.linkedin.com/in/jane-doe-123");
    expect(linkedInProfileUrl("https://www.linkedin.com/company/acme")).toBeNull();
    expect(linkedInProfileUrl("https://linkedin.com.evil.example/in/jane")).toBeNull();
    expect(linkedInCompanyUrl("https://www.linkedin.com/company/upmerch/")).toBe("https://www.linkedin.com/company/upmerch");
  });
});

describe("pickProfile", () => {
  const company = { name: "UpMerch, Inc.", domain: "upmerch.com" };

  it("takes the result with the person's full name at the company", () => {
    const m = pickProfile(
      [
        r("Jane Doe - Teacher - Springfield School | LinkedIn", "https://www.linkedin.com/in/jane-doe-1"),
        r("Jane Doe - Head of Sales - UpMerch | LinkedIn", "https://www.linkedin.com/in/jane-doe-upmerch"),
      ],
      { first: "Jane", last: "Doe" },
      company,
    );
    expect(m).toEqual({ url: "https://www.linkedin.com/in/jane-doe-upmerch", confidence: 0.8, title: "Jane Doe - Head of Sales - UpMerch | LinkedIn" });
  });

  it("accepts the company named only in the snippet, accents and case folded", () => {
    const m = pickProfile([r("Zoë O'Brien | LinkedIn", "https://ie.linkedin.com/in/zoe-obrien", "Founder at UPMERCH · Experience")], { first: "Zoe", last: "OBrien" }, company);
    expect(m?.url).toBe("https://www.linkedin.com/in/zoe-obrien");
  });

  it("rejects a namesake at another company and non-profile links", () => {
    expect(pickProfile([r("Jane Doe - Acme Corp | LinkedIn", "https://www.linkedin.com/in/jane-doe")], { first: "Jane", last: "Doe" }, company)).toBeNull();
    expect(pickProfile([r("UpMerch | LinkedIn", "https://www.linkedin.com/company/upmerch")], { first: "Jane", last: "Doe" }, company)).toBeNull();
  });

  it("needs both names when the last name is known, and gives a first name alone lower confidence", () => {
    expect(pickProfile([r("Jane Smith - UpMerch | LinkedIn", "https://www.linkedin.com/in/jane-smith")], { first: "Jane", last: "Doe" }, company)).toBeNull();
    const m = pickProfile([r("Kevin Lee - CEO - UpMerch | LinkedIn", "https://www.linkedin.com/in/kevinlee")], { first: "Kevin", last: null }, company);
    expect(m?.confidence).toBe(0.55);
  });
});

describe("searching", () => {
  it("asks for the person at the company on linkedin.com/in", async () => {
    const queries: string[] = [];
    const m = await findLinkedInProfile({ fullName: "Jane Doe", first: "Jane", last: "Doe" }, { name: "UpMerch", domain: "upmerch.com" }, async (q) => {
      queries.push(q);
      return [r("Jane Doe - UpMerch | LinkedIn", "https://www.linkedin.com/in/jane-doe")];
    });
    expect(queries).toEqual(['"Jane Doe" "UpMerch" site:linkedin.com/in']);
    expect(m?.url).toBe("https://www.linkedin.com/in/jane-doe");
  });

  it("finds the company page only when it names the company", async () => {
    const search = async () => [r("Some Other Co | LinkedIn", "https://www.linkedin.com/company/other"), r("UpMerch | LinkedIn", "https://www.linkedin.com/company/upmerch")];
    expect(await findLinkedInCompany({ name: "UpMerch", domain: "upmerch.com" }, search)).toBe("https://www.linkedin.com/company/upmerch");
  });

  it("sends the Serper key only to Serper, as a header", async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fake = (async (url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, headers: init.headers });
      return new Response(JSON.stringify({ organic: [{ title: "A", link: "https://www.linkedin.com/in/a", snippet: "" }] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const results = await serperSearch("test-key", { fetch: fake })("hello");
    expect(results).toEqual([{ title: "A", url: "https://www.linkedin.com/in/a", snippet: "" }]);
    expect(calls[0]!.url).toBe("https://google.serper.dev/search");
    expect(calls[0]!.headers["x-api-key"]).toBe("test-key");
  });
});

describe("enrichment with LinkedIn lookups", () => {
  const facts: WebsiteFacts = {
    url: "https://acme.co.uk/",
    title: "Acme",
    description: null,
    emails: [],
    phones: [],
    socials: [],
    people: [
      { name: "Jane Doe", role: "Founder", foundOn: "https://acme.co.uk/team", email: null, linkedin: null },
      { name: "Sam Roe", role: "Designer", foundOn: "https://acme.co.uk/team", email: null, linkedin: "https://www.linkedin.com/in/sam-roe" },
    ],
    tech: [],
    contactPage: null,
    address: null,
  };

  it("looks up people the site didn't link, within the budget, and logs each search", async () => {
    const looked: string[] = [];
    const out = await enrichCompanyPeople(
      { name: "Acme", website: "https://acme.co.uk", domain: "acme.co.uk" },
      {
        crawl: async () => structuredClone(facts),
        resolveMx: async () => [],
        searchBudget: 2,
        findCompanyPage: async () => "https://www.linkedin.com/company/acme",
        findProfile: async (p) => {
          looked.push(p.fullName);
          return { url: "https://www.linkedin.com/in/jane-doe", confidence: 0.8, title: "Jane Doe - Acme" };
        },
      },
    );
    expect(looked).toEqual(["Jane Doe"]); // Sam already had a link from the site
    const jane = out.people.find((p) => p.name === "Jane Doe")!;
    expect(jane).toMatchObject({ linkedin: "https://www.linkedin.com/in/jane-doe", linkedinSource: "search", linkedinConfidence: 0.8 });
    expect(out.people.find((p) => p.name === "Sam Roe")!.linkedinSource).toBe("website");
    expect(out.facts!.socials).toContainEqual({ network: "linkedin", url: "https://www.linkedin.com/company/acme" });
    expect(out.searches).toBe(2);
    expect(jane.log.some((l) => l.source === "web_search" && l.ok)).toBe(true);
  });

  it("stops searching after a failed search", async () => {
    let calls = 0;
    const out = await enrichCompanyPeople(
      { name: "Acme", website: "https://acme.co.uk", domain: "acme.co.uk" },
      {
        crawl: async () => ({ ...structuredClone(facts), people: [facts.people[0]!, { ...facts.people[0]!, name: "Max Poe" }] }),
        resolveMx: async () => [],
        searchBudget: 5,
        findProfile: async () => {
          calls++;
          throw new Error("The search key was refused.");
        },
      },
    );
    expect(calls).toBe(1);
    expect(out.searches).toBe(1);
  });
});
