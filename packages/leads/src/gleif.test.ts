// GLEIF: matching, parents, merge priority and failure handling. Fixtures
// are real api.gleif.org answers saved on 2026-11-30 (golden copy of
// 2026-11-29). No network: injected fetch.
import { beforeEach, describe, expect, it } from "vitest";
import { mergeFacts, type CompanyFacts } from "./facts";
import {
  clearGleifCache,
  countryCode,
  formatGleifAddress,
  GLEIF_API,
  gleifCountry,
  gleifLookup,
  gleifRecordsPath,
  gleifSearchPath,
  legalNameKey,
  parentLeis,
  parseGleifRecord,
  pickGleifMatch,
  type GleifRecord,
} from "./gleif";
import { lookupCompanyFacts } from "./registry";
import { fakeFetch, fixture, type FakeRoute } from "./test-helpers";

const AT = "2026-11-30T10:00:00.000Z";
const now = () => new Date(AT);

const json = (name: string): FakeRoute => ({ body: fixture(name), headers: { "content-type": "application/vnd.api+json" } });
const records = (name: string) => (JSON.parse(fixture(name)) as { data: GleifRecord[] }).data;
const search = (name: string, country: string) => `${GLEIF_API}${gleifSearchPath(name, country)}`;
const legalForm = (code: string) => `${GLEIF_API}/entity-legal-forms/${code}`;

const APPLE = "HWUPKR0MPOU8FGXBT394";
const TESCO_UNDERWRITING = "21380051YUPNMTZ37W15";
const TPF_GROUP = "213800IZX26LIAH44T95";
const TESCO_PLC = "2138002P5RNKC5W2JZ46";

beforeEach(() => clearGleifCache());

describe("GLEIF names and countries", () => {
  it("drops legal suffixes, including dotted and trailing-only ones", () => {
    expect(legalNameKey("Apple Inc.")).toBe("apple");
    expect(legalNameKey("APPLE INC")).toBe("apple");
    expect(legalNameKey("TESCO UNDERWRITING LIMITED")).toBe(legalNameKey("Tesco Underwriting Ltd"));
    expect(legalNameKey("Muster GmbH & Co. KG")).toBe("muster");
    expect(legalNameKey("Rossi S.p.A.")).toBe("rossi");
    expect(legalNameKey("Green Apple, L.L.C.")).toBe("green apple");
    expect(legalNameKey("As You Like It AB")).toBe("as you like it"); // "as" kept mid-name
    expect(legalNameKey("Apple Bank")).not.toBe(legalNameKey("Apple"));
  });

  it("reads countries as codes and needs one before asking", () => {
    expect(countryCode("GB")).toBe("GB");
    expect(countryCode("uk")).toBe("GB");
    expect(countryCode("United Kingdom")).toBe("GB");
    expect(countryCode("England")).toBe("GB");
    expect(countryCode("United States")).toBe("US");
    expect(countryCode("USA")).toBe("US");
    expect(countryCode("Germany")).toBe("DE");
    expect(countryCode("Narnia")).toBeNull();
    expect(gleifCountry({ country: "US", domain: "acme.co.uk" })).toBe("US");
    expect(gleifCountry({ domain: "smile.co.uk" })).toBe("GB");
    expect(gleifCountry({ domain: "muster.de" })).toBe("DE");
    expect(gleifCountry({ domain: "startup.io" })).toBeNull();
    expect(gleifCountry({ domain: "apple.com" })).toBeNull();
    expect(gleifCountry({ domain: "apple.com" }, "United States")).toBe("US");
  });

  it("formats addresses without street lines", () => {
    const e = records("gleif-search-apple.json")[0]!.attributes!.entity!;
    expect(formatGleifAddress(e.headquartersAddress)).toBe("Cupertino, CA 95014, United States");
    expect(formatGleifAddress(e.legalAddress)).toBe("Glendale, CA 91203, United States");
    expect(formatGleifAddress(e.legalAddress)).not.toMatch(/Brand Blvd|C\/O/);
  });
});

describe("GLEIF matching", () => {
  it("matches the exact legal name in the company's country", () => {
    const m = pickGleifMatch({ name: "Apple Inc." }, "US", records("gleif-search-apple.json"));
    expect(m).toMatchObject({ record: { id: APPLE }, confidence: 0.85 });
  });

  it("matches when only the legal suffix differs, and ignores near names", () => {
    // The answer has Apple Bank, Apple Ford, Inc., New Apple, Inc. and more: only "Apple Inc." is "apple".
    expect(pickGleifMatch({ name: "Apple" }, "US", records("gleif-search-apple.json"))?.record.id).toBe(APPLE);
    expect(pickGleifMatch({ name: "Tesco Underwriting Ltd" }, "GB", records("gleif-search-tesco-underwriting.json"))?.record.id).toBe(TESCO_UNDERWRITING);
    expect(pickGleifMatch({ name: "Apple Computers" }, "US", records("gleif-search-apple.json"))).toBeNull();
  });

  it("rejects a record in another country or town", () => {
    expect(pickGleifMatch({ name: "Apple Inc." }, "GB", records("gleif-search-apple.json"))).toBeNull();
    // Either the legal or the head-office town will do; any other town won't.
    expect(pickGleifMatch({ name: "Apple Inc.", city: "Cupertino" }, "US", records("gleif-search-apple.json"))).toMatchObject({ record: { id: APPLE }, confidence: 0.9 });
    expect(pickGleifMatch({ name: "Apple Inc.", city: "glendale" }, "US", records("gleif-search-apple.json"))?.record.id).toBe(APPLE);
    expect(pickGleifMatch({ name: "Apple Inc.", city: "Austin" }, "US", records("gleif-search-apple.json"))).toBeNull();
  });

  it("takes none when two records fit, unless the town tells them apart", () => {
    const rows = records("gleif-search-green-apple.json"); // two "Green Apple, LLC": Elkhart and Raleigh
    expect(pickGleifMatch({ name: "Green Apple LLC" }, "US", rows)).toBeNull();
    // Both LEIs have lapsed (not renewed), so a little less sure.
    expect(pickGleifMatch({ name: "Green Apple LLC", city: "Raleigh" }, "US", rows)).toMatchObject({ record: { id: "549300ITNXCF6QHO9X68" }, confidence: 0.85 });
  });

  it("matches an inactive entity with less confidence, and prefers an active one", () => {
    const rows = records("gleif-search-cities-worldwide.json");
    const m = pickGleifMatch({ name: "Cities Worldwide Ltd" }, "GB", rows);
    expect(m).toMatchObject({ record: { id: "391200930PA5GH6K6W61" }, confidence: 0.7 });
    expect(parseGleifRecord(m!, AT).facts.status).toMatchObject({ value: "inactive", source: "gleif" });
    const active = structuredClone(rows[0]!);
    active.id = "TESTACTIVE0000000000";
    active.attributes!.entity!.status = "ACTIVE";
    expect(pickGleifMatch({ name: "Cities Worldwide Ltd" }, "GB", [rows[0]!, active])?.record.id).toBe("TESTACTIVE0000000000");
    // Two active records with the name: can't tell.
    expect(pickGleifMatch({ name: "Cities Worldwide Ltd" }, "GB", [active, { ...active, id: "TESTACTIVE0000000001" }])).toBeNull();
  });

  it("never uses sole proprietors or duplicate registrations", () => {
    const [r] = records("gleif-search-tesco-underwriting.json");
    const sole = structuredClone(r!);
    sole.attributes!.entity!.category = "SOLE_PROPRIETOR";
    expect(pickGleifMatch({ name: "Tesco Underwriting" }, "GB", [sole])).toBeNull();
    const dup = structuredClone(r!);
    dup.attributes!.registration!.status = "DUPLICATE";
    dup.id = "TESTDUPLICATE0000000";
    expect(pickGleifMatch({ name: "Tesco Underwriting" }, "GB", [r!, dup])?.record.id).toBe(TESCO_UNDERWRITING);
  });

  it("reads parent LEIs, ignoring reporting exceptions", () => {
    expect(parentLeis(records("gleif-search-tesco-underwriting.json")[0]!)).toEqual({ direct: TPF_GROUP, ultimate: TESCO_PLC });
    expect(parentLeis(records("gleif-search-apple.json")[0]!)).toEqual({ direct: null, ultimate: null });
    expect(parentLeis(records("gleif-search-cities-worldwide.json")[0]!)).toEqual({ direct: null, ultimate: null });
  });
});

describe("GLEIF lookup", () => {
  it("fills the LEI, legal name, form, addresses, status and register in two requests", async () => {
    const { fetch, calls } = fakeFetch({ [search("Apple Inc.", "US")]: json("gleif-search-apple.json"), [legalForm("H1UM")]: json("gleif-legal-form-H1UM.json") });
    const r = await gleifLookup({ name: "Apple Inc.", domain: "apple.com", country: "US" }, { fetch, at: AT, gapMs: 0 });
    expect(r?.id).toBe(APPLE);
    const src = { source: "gleif", at: AT, url: `https://search.gleif.org/#/record/${APPLE}`, confidence: 0.85 };
    expect(r?.facts).toEqual({
      registry_ids: { value: { gleif: APPLE }, at: AT },
      legal_name: { ...src, value: "Apple Inc." },
      legal_form: { ...src, value: "For-Profit Corporation General Stock", code: "H1UM" },
      status: { ...src, value: "active" },
      registered_office: { ...src, value: "Glendale, CA 91203, United States" },
      hq: { ...src, value: "Cupertino, CA 95014, United States" },
      country: { ...src, value: "United States" },
      registration_authority: { ...src, value: "RA000598", number: "806592" },
    });
    expect(calls.map((c) => c.url)).toEqual([search("Apple Inc.", "US"), legalForm("H1UM")]);
    expect(calls[0]!.url).toContain("filter%5Bentity.legalName%5D=Apple+Inc.&filter%5Bentity.legalAddress.country%5D=US");
    expect(calls[0]!.headers.accept).toBe("application/vnd.api+json");
    expect(calls[0]!.headers["user-agent"]).toMatch(/^ClimbosBot\/1\.0/);
  });

  it("names the direct and ultimate parents in one more request (three in all)", async () => {
    const { fetch, calls } = fakeFetch({
      [search("Tesco Underwriting Limited", "GB")]: json("gleif-search-tesco-underwriting.json"),
      [`${GLEIF_API}${gleifRecordsPath([TPF_GROUP, TESCO_PLC])}`]: json("gleif-parents-tesco-underwriting.json"),
      [legalForm("H0PO")]: json("gleif-legal-form-H0PO.json"),
    });
    const r = await gleifLookup({ name: "Tesco Underwriting Limited", domain: null, country: "United Kingdom", city: "Reigate" }, { fetch, at: AT, gapMs: 0 });
    expect(r?.facts).toMatchObject({
      legal_name: { value: "TESCO UNDERWRITING LIMITED" },
      legal_form: { value: "Private Limited Company", code: "H0PO" },
      registered_office: { value: "Reigate, RH2 7LD, United Kingdom" },
      direct_parent: { value: "TESCO PERSONAL FINANCE GROUP LIMITED", lei: TPF_GROUP, source: "gleif", url: `https://search.gleif.org/#/record/${TPF_GROUP}` },
      ultimate_parent: { value: "TESCO PLC", lei: TESCO_PLC, source: "gleif" },
    });
    expect(calls).toHaveLength(3);
  });

  it("keeps the company's facts when the parents or legal form can't be read", async () => {
    const { fetch } = fakeFetch({ [search("Tesco Underwriting Limited", "GB")]: json("gleif-search-tesco-underwriting.json") }); // everything else 404s
    const r = await gleifLookup({ name: "Tesco Underwriting Limited", domain: null, country: "GB" }, { fetch, at: AT, gapMs: 0 });
    expect(r?.facts.legal_name?.value).toBe("TESCO UNDERWRITING LIMITED");
    expect(r?.facts.direct_parent).toBeUndefined();
    expect(r?.facts.legal_form).toBeUndefined();
  });

  it("asks nothing without a name or a country, and finds nothing for a small business", async () => {
    const empty = { body: JSON.stringify({ meta: { pagination: { total: 0 } }, data: [] }) };
    const { fetch, calls } = fakeFetch({ [search("Joe's Corner Bakery", "US")]: empty });
    expect(await gleifLookup({ name: "Joe's Corner Bakery", domain: "joesbakery.com" }, { fetch, at: AT, gapMs: 0 })).toBeNull();
    expect(calls).toHaveLength(0);
    expect(await gleifLookup({ name: "Joe's Corner Bakery", domain: "joesbakery.com", country: "US" }, { fetch, at: AT, gapMs: 0 })).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("throws when GLEIF is down or slowing us down", async () => {
    const { fetch } = fakeFetch({ [search("Apple Inc.", "US")]: { status: 503, body: "down" } });
    await expect(gleifLookup({ name: "Apple Inc.", country: "US" }, { fetch, at: AT, gapMs: 0 })).rejects.toThrow(/GLEIF answered 503/);
    const slow = fakeFetch({ [search("Apple Inc.", "US")]: { status: 429, body: "" } });
    await expect(gleifLookup({ name: "Apple Inc.", country: "US" }, { fetch: slow.fetch, at: AT, gapMs: 0 })).rejects.toThrow(/slow down/);
  });
});

describe("GLEIF in the merged facts", () => {
  const gleif = () => parseGleifRecord(pickGleifMatch({ name: "Apple Inc." }, "US", records("gleif-search-apple.json"))!, AT, { legalFormName: "For-Profit Corporation General Stock" }).facts;

  it("ranks GLEIF below Companies House and EDGAR, above Wikidata", () => {
    const ch: CompanyFacts = {
      legal_name: { value: "APPLE (UK) LIMITED", source: "companies_house", at: AT },
      registered_office: { value: "London, EC1A 1BB, United Kingdom", source: "companies_house", at: AT },
      status: { value: "active", source: "companies_house", at: AT },
      registry_ids: { value: { companies_house: "01234567" }, at: AT },
    };
    const edgar: CompanyFacts = { legal_name: { value: "Apple Inc.", source: "sec_edgar", at: AT }, hq: { value: "Cupertino, CA", source: "sec_edgar", at: AT }, registry_ids: { value: { sec_edgar: "0000320193" }, at: AT } };
    const wiki: CompanyFacts = { hq: { value: "Cupertino, United States", source: "wikidata", at: AT }, country: { value: "United States", source: "wikidata", at: AT }, registry_ids: { value: { wikidata: "Q312" }, at: AT } };
    for (const order of [[wiki, gleif(), edgar, ch], [ch, edgar, gleif(), wiki]]) {
      const m = mergeFacts(...order);
      expect(m.legal_name?.source).toBe("companies_house");
      expect(m.registered_office?.source).toBe("companies_house");
      expect(m.status?.source).toBe("companies_house");
      expect(m.hq).toMatchObject({ source: "sec_edgar", value: "Cupertino, CA" });
      expect(m.country).toMatchObject({ source: "gleif", value: "United States" });
      expect(m.legal_form?.source).toBe("gleif");
      expect(m.registry_ids?.value).toEqual({ companies_house: "01234567", sec_edgar: "0000320193", gleif: APPLE, wikidata: "Q312" });
    }
    // With only Wikidata to beat, GLEIF's head office wins.
    expect(mergeFacts(wiki, gleif()).hq).toMatchObject({ source: "gleif", value: "Cupertino, CA 95014, United States" });
    expect(mergeFacts(gleif(), wiki).hq?.source).toBe("gleif");
  });

  it("runs after the other registries, using their country when the company has none", async () => {
    const routed = fakeFetch({ [search("Apple Inc.", "US")]: json("gleif-search-apple.json"), [legalForm("H1UM")]: json("gleif-legal-form-H1UM.json") });
    const wikidata = (url: string) =>
      url.startsWith("https://query.wikidata.org/")
        ? {
            body: JSON.stringify({
              results: { bindings: [{ item: { type: "uri", value: "http://www.wikidata.org/entity/Q312" }, itemLabel: { type: "literal", value: "Apple Inc." }, countryLabel: { type: "literal", value: "United States" }, hqLabel: { type: "literal", value: "Cupertino" } }] },
            }),
          }
        : null;
    const both = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const w = wikidata(url);
      return w ? new Response(w.body, { status: 200 }) : routed.fetch(input, init);
    }) as typeof globalThis.fetch;
    const r = await lookupCompanyFacts({ name: "Apple Inc.", domain: "apple.com" }, { fetch: both, wikidataGapMs: 0, gleifGapMs: 0, now });
    expect(r.log.map((l) => [l.source, l.ok])).toEqual([["wikidata", true], ["gleif", true]]);
    expect(r.log[1]!.note).toBe(`Matched GLEIF record ${APPLE}.`);
    expect(r.facts).toMatchObject({ legal_name: { source: "gleif" }, hq: { source: "gleif" }, registry_ids: { value: { wikidata: "Q312", gleif: APPLE } } });
    expect(routed.calls[0]!.url).toBe(search("Apple Inc.", "US"));
  });

  it("keeps the other sources when GLEIF is down", async () => {
    const wikidataBody = JSON.stringify({
      results: { bindings: [{ item: { type: "uri", value: "http://www.wikidata.org/entity/Q9" }, itemLabel: { type: "literal", value: "Smile Dental" }, employees: { type: "literal", value: "25" } }] },
    });
    const fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("https://query.wikidata.org/")) return new Response(wikidataBody, { status: 200 });
      if (url.startsWith(GLEIF_API)) return new Response("<html>Service Unavailable</html>", { status: 503 });
      return new Response("not found", { status: 404 });
    }) as typeof globalThis.fetch;
    const r = await lookupCompanyFacts({ name: "Smile Dental", domain: "smile.co.uk", country: "GB" }, { fetch, wikidataGapMs: 0, gleifGapMs: 0, now });
    expect(r.facts).toMatchObject({ employees: { value: "11-50", source: "wikidata" } });
    expect(r.log.map((l) => [l.source, l.ok])).toEqual([["wikidata", true], ["gleif", false]]);
    expect(r.log[1]!.error).toBe("GLEIF answered 503.");
  });

  it("can be turned off", async () => {
    const { fetch, calls } = fakeFetch({});
    const r = await lookupCompanyFacts({ name: "Apple Inc.", domain: null, country: "US" }, { fetch, gleif: false, now });
    expect(calls).toHaveLength(0);
    expect(r.log).toEqual([]);
  });
});
