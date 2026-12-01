// The national registers added in 1.1.02 (Norway, France, Finland, Australia): conservative
// matching, the facts kept, register changes as signals, and the lookup through
// lookupCompanyFacts. Fixtures are real answers recorded on 2026-12-01 (personal names
// redacted, see fixtures/registries/README.md); ABN Lookup's matches are hand-written
// (no GUID yet). No network: injected fetch.
import { describe, expect, it } from "vitest";
import { ABR_JSON, abrLookup, abrClient, parseAbrDetails, unwrapJsonp, type AbrDetails } from "./abr";
import { BRREG_API, brregCandidates, brregClient, brregLookup, brregOfficers, brregRead, brregReading, brregRole, parseBrregUnit, type BrregUnit } from "./brreg";
import { mergeFacts } from "./facts";
import { PRH_API, parsePrh, prhCandidates, prhClient, prhRead, type PrhCompany } from "./prh";
import { RECHERCHE_API, parseRecherche, rechercheCandidates, rechercheClient, rechercheLookup, rechercheOfficers, rechercheRead, type RechercheResult } from "./recherche-entreprises";
import { lookupCompanyFacts } from "./registry";
import { officerHash, pickRegisterMatch, registerChanges, registerCountry, websiteDomain, type RegisterReading } from "./registry-match";
import { fakeFetch, fixture, type FakeRoute } from "./test-helpers";

const AT = "2026-12-01T10:00:00.000Z";
const json = (name: string): FakeRoute => ({ body: fixture(`registries/${name}`), headers: { "content-type": "application/json" } });
const js = (name: string): FakeRoute => ({ body: fixture(`registries/${name}`), headers: { "content-type": "text/javascript" } });
const noSleep = { sleep: async () => {} };

describe("register matching", () => {
  const candidates = [
    { id: "1", name: "Smile Dental AS", website: "smiledental.no", postcode: "0150", city: "Oslo" },
    { id: "2", name: "Smile Dental Bergen AS", website: null, postcode: "5003", city: "Bergen" },
  ];

  it("never matches on a similar name alone", () => {
    expect(pickRegisterMatch({ name: "Smile Dental" }, candidates)).toBeNull();
    expect(pickRegisterMatch({ name: "Smile Dentl" , postcode: "0150" }, candidates)).toBeNull();
  });

  it("matches the same name with the postcode or town, or the register's website", () => {
    expect(pickRegisterMatch({ name: "Smile Dental", postcode: "0150" }, candidates)).toMatchObject({ candidate: { id: "1" }, confidence: 0.9, basis: "name_postcode" });
    expect(pickRegisterMatch({ name: "Smile Dental", city: "oslo" }, candidates)).toMatchObject({ candidate: { id: "1" }, confidence: 0.8 });
    expect(pickRegisterMatch({ name: "Smile", domain: "www.smiledental.no" }, candidates)).toMatchObject({ candidate: { id: "1" }, basis: "website" });
  });

  it("refuses a name whose register record lists another website, and two equal candidates", () => {
    expect(pickRegisterMatch({ name: "Smile Dental", domain: "other.no", postcode: "0150" }, candidates)).toBeNull();
    const twins = [
      { id: "a", name: "Acme AS", postcode: "0150" },
      { id: "b", name: "ACME AS", postcode: "0150" },
    ];
    expect(pickRegisterMatch({ name: "Acme", postcode: "0150" }, twins)).toBeNull();
  });

  it("picks the register by country, then the country-code domain", () => {
    expect(registerCountry({ country: "Norway" })).toBe("NO");
    expect(registerCountry({ domain: "kone.fi" })).toBe("FI");
    expect(registerCountry({ domain: "example.com" }, "FR")).toBe("FR");
    expect(websiteDomain("www.Equinor.com/")).toBe("equinor.com");
  });

  it("hashes officers with the register number, never keeping the name", () => {
    const h = officerHash("923609016", "Ola Nordmann");
    expect(h).toMatch(/^[0-9a-f]{16}$/);
    expect(officerHash("923609016", "OLA  NORDMANN")).toBe(h);
    expect(officerHash("111111111", "Ola Nordmann")).not.toBe(h);
  });
});

describe("register changes", () => {
  const prev: RegisterReading = { status: "Active", closing: false, address: "4035 Stavanger, NO", officers: ["DAGL:aaa", "MEDL:bbb", "MEDL:ccc"], url: "https://x.test/1" };
  const opts = { source: "brreg", register: "Brønnøysund", registerId: "1", at: AT, roleLabel: brregRole };

  it("says nothing on the first reading or an unchanged one", () => {
    expect(registerChanges(null, prev, opts)).toEqual([]);
    expect(registerChanges(prev, { ...prev }, opts)).toEqual([]);
  });

  it("turns status, address and officer changes into signals (roles only)", () => {
    const next = { ...prev, status: "Bankrupt", closing: true, address: "0150 Oslo, NO", officers: ["DAGL:ddd", "MEDL:bbb", "MEDL:ccc"] };
    const s = registerChanges(prev, next, opts);
    expect(s.map((x) => [x.kind, x.detail.change])).toEqual([
      ["registry", "status"],
      ["registry", "address"],
      ["leadership", "officers_joined"],
      ["leadership", "officers_left"],
    ]);
    expect(s[0]).toMatchObject({ title: "Brønnøysund: status changed from Active to Bankrupt", strength: 0.6, source: "brreg" });
    expect(s[2]!.title).toBe("Brønnøysund: new CEO (daglig leder)");
    // Hashes stay in the dedupe keys only, never in what people read.
    expect(JSON.stringify(s.map((x) => [x.title, x.reason, x.detail]))).not.toMatch(/ddd|aaa/);
  });

  it("treats a whole board replaced at once as a data change, not news", () => {
    const s = registerChanges(prev, { ...prev, officers: ["DAGL:x", "MEDL:y", "MEDL:z"] }, opts);
    expect(s).toEqual([]);
  });
});

describe("Norway (Brønnøysund)", () => {
  const search = `${BRREG_API}/enheter?${new URLSearchParams({ navn: "Equinor", size: "20" })}`;

  it("matches Equinor ASA by its website among the other Equinor units", async () => {
    const f = fakeFetch({ [search]: json("brreg-search-equinor.json") });
    const r = await brregLookup({ name: "Equinor", domain: "equinor.com" }, { client: brregClient({ fetch: f.fetch, ...noSleep }), at: AT });
    expect(r?.id).toBe("923609016");
    expect(r?.facts).toMatchObject({
      legal_name: { value: "EQUINOR ASA", source: "brreg" },
      status: { value: "Active" },
      registered_office: { value: "Stavanger, 4035, NO" },
      country: { value: "NO" },
      registry_ids: { value: { brreg: "923609016" } },
    });
    expect(r?.facts.employees?.count).toBeGreaterThan(10_000);
    expect(r?.facts.industry?.value).toMatch(/NACE 06\.100/);
    expect(r?.facts.founded?.year).toBeGreaterThan(1900);
  });

  it("doesn't match a company of the same name without anything to corroborate it", async () => {
    const f = fakeFetch({ [search]: json("brreg-search-equinor.json") });
    expect(await brregLookup({ name: "Equinor" }, { client: brregClient({ fetch: f.fetch, ...noSleep }), at: AT })).toBeNull();
  });

  it("reads status, address and hashed roles for change detection", async () => {
    const f = fakeFetch({ [`${BRREG_API}/enheter/923609016`]: json("brreg-enhet-923609016.json"), [`${BRREG_API}/enheter/923609016/roller`]: json("brreg-roller-923609016.redacted.json") });
    const r = await brregRead("923609016", { client: brregClient({ fetch: f.fetch, ...noSleep }) });
    expect(r).toMatchObject({ status: "Active", closing: false, address: "4035 Stavanger, NO" });
    expect(r!.officers!.length).toBeGreaterThan(3);
    expect(r!.officers!.some((o) => o.startsWith("DAGL:"))).toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/Person/);
  });

  it("knows bankrupt and wound-up units", () => {
    const unit = JSON.parse(fixture("registries/brreg-enhet-923609016.json")) as BrregUnit;
    expect(brregReading({ ...unit, konkurs: true }, null)).toMatchObject({ status: "Bankrupt", closing: true });
    expect(parseBrregUnit({ ...unit, underAvvikling: true }, AT, 0.9).status?.value).toBe("Being wound up");
    expect(brregCandidates({ _embedded: { enheter: [{ navn: "X" }] } })).toEqual([]);
    expect(brregOfficers({ rollegrupper: [{ roller: [{ type: { kode: "MEDL" }, person: { navn: { fornavn: "A", etternavn: "B" } }, fratraadt: true }] }] }, "1")).toEqual([]);
  });
});

describe("France (Recherche d'entreprises)", () => {
  const results = (JSON.parse(fixture("registries/recherche-search-danone.redacted.json")) as { results: RechercheResult[] }).results;

  it("skips sole traders and keeps only the SIREN for companies opposing prospecting", () => {
    const c = rechercheCandidates({ results });
    expect(c.map((x) => x.id)).not.toContain("482694759");
    const danone = results.find((r) => r.siren === "552032534")!;
    expect(danone.opposition_diffusion_commerciale).toBe(true);
    const facts = parseRecherche(danone, AT, 0.9);
    expect(Object.keys(facts).sort()).toEqual(["register_opt_out", "registry_ids"]);
    expect(facts.registry_ids?.value).toEqual({ recherche_entreprises: "552032534" });
  });

  it("keeps register facts for a company that doesn't oppose", () => {
    const open = results.find((r) => !r.opposition_diffusion_commerciale && !r.complements?.est_entrepreneur_individuel)!;
    const facts = parseRecherche(open, AT, 0.9);
    expect(facts.legal_name?.value).toBeTruthy();
    expect(facts.country?.value).toBe("FR");
    expect(facts.industry?.value).toMatch(/NAF /);
    expect(rechercheOfficers(open).every((o) => /^[^:]+:[0-9a-f]{16}$/.test(o))).toBe(true);
  });

  it("needs a postcode or town to look a company up, and matches on them", async () => {
    const url = `${RECHERCHE_API}/search?${new URLSearchParams({ q: "Danone", per_page: "25" })}`;
    const f = fakeFetch({ [url]: json("recherche-search-danone.redacted.json") });
    const client = rechercheClient({ fetch: f.fetch, ...noSleep });
    expect(await rechercheLookup({ name: "Danone" }, { client, at: AT })).toBeNull();
    expect(f.calls).toHaveLength(0);
    const r = await rechercheLookup({ name: "Danone", postcode: "75009" }, { client, at: AT });
    expect(r?.id).toBe("552032534");
    expect(r?.facts.register_opt_out).toBeTruthy();
  });

  it("gives no register reading for a company that opposes prospecting", async () => {
    const url = `${RECHERCHE_API}/search?${new URLSearchParams({ q: "552032534", per_page: "1" })}`;
    const f = fakeFetch({ [url]: json("recherche-siren-552032534.redacted.json") });
    expect(await rechercheRead("552032534", { client: rechercheClient({ fetch: f.fetch, ...noSleep }) })).toBeNull();
  });
});

describe("Finland (PRH)", () => {
  it("matches Supercell by its website, not Supercell Ventures or Next", () => {
    const c = prhCandidates(JSON.parse(fixture("registries/prh-search-supercell.json")));
    expect(c).toHaveLength(3);
    const m = pickRegisterMatch({ name: "Supercell", domain: "supercell.com" }, c);
    expect(m?.candidate.id).toBe("2336509-6");
    expect(m?.candidate.city).toBe("Helsinki");
    // Same name and postcode, no website: Supercell Oy only (the others' names differ).
    expect(pickRegisterMatch({ name: "Supercell Oy", postcode: "00180" }, c)?.candidate.id).toBe("2336509-6");
  });

  it("parses Nokia's record: status, industry in English, Finnish town", async () => {
    const company = (JSON.parse(fixture("registries/prh-company-0112038-9.json")) as { companies: PrhCompany[] }).companies[0]!;
    const facts = parsePrh(company, AT, 0.95);
    expect(facts).toMatchObject({ legal_name: { value: "Nokia Oyj" }, status: { value: "Registered" }, registered_office: { value: "Espoo, 02610, FI" }, industry: { value: "Activities of head offices (TOL 70100)" } });
    expect(facts.founded?.value).toBe("1978-03-15");
    expect(parsePrh({ ...company, companySituations: [{ type: "KONK" }] }, AT, 0.9).status?.value).toBe("Bankruptcy");
    const f = fakeFetch({ [`${PRH_API}/companies?${new URLSearchParams({ businessId: "0112038-9" })}`]: json("prh-company-0112038-9.json") });
    expect(await prhRead("0112038-9", { client: prhClient({ fetch: f.fetch, ...noSleep }) })).toMatchObject({ status: "Registered", address: "02610 Espoo", officers: null });
  });
});

describe("Australia (ABN Lookup)", () => {
  it("reads JSONP and refuses a bad GUID", async () => {
    expect(unwrapJsonp(fixture("registries/abr-matchingnames-noguid.js"))).toMatchObject({ Names: [] });
    const url = `${ABR_JSON}/MatchingNames.aspx?${new URLSearchParams({ name: "Atlassian", maxResults: "20", callback: "c", guid: "bad" })}`;
    const f = fakeFetch({ [url]: js("abr-matchingnames-noguid.js") });
    await expect(abrLookup({ name: "Atlassian", postcode: "2000" }, { guid: "bad", client: abrClient({ fetch: f.fetch, ...noSleep }), at: AT })).rejects.toThrow(/refused the GUID/);
  });

  it("matches by name and postcode, then reads the ABN's details (hand-written fixtures)", async () => {
    const guid = "00000000-0000-0000-0000-000000000000";
    const f = fakeFetch({
      [`${ABR_JSON}/MatchingNames.aspx?${new URLSearchParams({ name: "Atlassian", maxResults: "20", callback: "c", guid })}`]: js("abr-matchingnames-atlassian.handwritten.js"),
      [`${ABR_JSON}/AbnDetails.aspx?${new URLSearchParams({ abn: "53102443916", callback: "c", guid })}`]: js("abr-abndetails-53102443916.handwritten.js"),
    });
    const client = abrClient({ fetch: f.fetch, ...noSleep });
    expect(await abrLookup({ name: "Atlassian" }, { guid, client, at: AT })).toBeNull();
    const r = await abrLookup({ name: "Atlassian", postcode: "2000" }, { guid, client, at: AT });
    expect(r?.id).toBe("53102443916");
    expect(r?.facts).toMatchObject({ legal_name: { value: "ATLASSIAN PTY LTD", source: "abr" }, status: { value: "Active" }, registered_office: { value: "NSW, 2000, AU" } });
    expect(parseAbrDetails({ Abn: "1", AbnStatus: "Cancelled" } as AbrDetails, AT, 0.9).status?.value).toBe("Cancelled");
  });
});

describe("lookupCompanyFacts with the national registers", () => {
  it("asks only the register of the company's country, and the registers win over GLEIF", async () => {
    const search = `${BRREG_API}/enheter?${new URLSearchParams({ navn: "Equinor", size: "20" })}`;
    const f = fakeFetch({ [search]: json("brreg-search-equinor.json") });
    const out = await lookupCompanyFacts(
      { name: "Equinor", domain: "equinor.com", country: "NO" },
      { fetch: f.fetch, gleif: false, now: () => new Date(AT), nationalRegisters: { clients: { brreg: brregClient({ fetch: f.fetch, ...noSleep }) } } },
    );
    expect(out.facts.legal_name).toMatchObject({ value: "EQUINOR ASA", source: "brreg" });
    expect(out.log.find((l) => l.source === "brreg")).toMatchObject({ ok: true });
    expect(f.calls.map((c) => c.url)).toContain(search);
    expect(f.calls.some((c) => c.url.includes("recherche-entreprises") || c.url.includes("prh.fi"))).toBe(false);
    const merged = mergeFacts({ legal_name: { value: "Equinor (GLEIF)", source: "gleif", at: AT } }, out.facts);
    expect(merged.legal_name?.source).toBe("brreg");
  });

  it("skips a register switched off, and Australia without a GUID", async () => {
    const f = fakeFetch({});
    const off = await lookupCompanyFacts({ name: "Equinor", domain: "equinor.com", country: "NO" }, { fetch: f.fetch, gleif: false, nationalRegisters: { off: { brreg: true } } });
    expect(off.log.some((l) => l.source === "brreg")).toBe(false);
    const au = await lookupCompanyFacts({ name: "Atlassian", domain: "atlassian.com", country: "AU", postcode: "2000" }, { fetch: f.fetch, gleif: false });
    expect(au.log.some((l) => l.source === "abr")).toBe(false);
    expect(f.calls.some((c) => /brreg|abr\.business|recherche-entreprises|prh\.fi/.test(c.url))).toBe(false);
  });
});
