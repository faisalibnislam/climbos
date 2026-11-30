import { describe, expect, it } from "vitest";
import { cleanPickedCompanies, httpUrl, MAX_PICKED_COMPANIES } from "./leads-input";

const company = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    name: "Acme Dental",
    website: "https://www.acme.example/",
    phone: "0113 000",
    email: "Hello@Acme.example",
    lat: 53.8,
    lon: -1.5,
    source: { kind: "openstreetmap", id: "node/123", url: "https://www.openstreetmap.org/node/123" },
    ...extra,
  });

describe("cleanPickedCompanies", () => {
  it("keeps good rows and derives the domain from the website", () => {
    const [c] = cleanPickedCompanies([company()]);
    expect(c).toMatchObject({ name: "Acme Dental", website: "https://www.acme.example/", domain: "acme.example", email: "hello@acme.example", lat: 53.8 });
    expect(c!.source.kind).toBe("openstreetmap");
  });

  it("caps the number of rows", () => {
    const many = Array.from({ length: 100 }, () => company());
    expect(cleanPickedCompanies(many)).toHaveLength(MAX_PICKED_COMPANIES);
  });

  it("drops anything that isn't an http(s) website and junk rows", () => {
    for (const website of ["javascript:alert(1)", "file:///etc/passwd", "ftp://acme.example", "https://user:pw@acme.example", "not a url"]) {
      expect(cleanPickedCompanies([company({ website })])[0]!.website).toBeNull();
    }
    expect(cleanPickedCompanies(["not json", "[]", "null", JSON.stringify({ name: "" }), 42])).toEqual([]);
  });

  it("refuses bad types, coordinates and sources", () => {
    const [c] = cleanPickedCompanies([company({ name: { x: 1 } }), company({ lat: 500, phone: 12, source: { kind: "openstreetmap", id: "x", url: "https://evil.example" } })]);
    expect(c!.lat).toBeNull();
    expect(c!.phone).toBeNull();
    expect(c!.source).toEqual({ kind: "manual" });
  });

  it("keeps Overture sources that point at the Overture explorer only", () => {
    const good = { kind: "overture", id: "7c112200-d77a-4c75-92b5-524ece167ae8", url: "https://explore.overturemaps.org/#18/53.7/-1.6" };
    expect(cleanPickedCompanies([company({ source: good })])[0]!.source).toEqual(good);
    expect(cleanPickedCompanies([company({ source: { ...good, url: "https://evil.example/" } })])[0]!.source).toEqual({ kind: "manual" });
    expect(cleanPickedCompanies([company({ source: { ...good, id: "../x" } })])[0]!.source).toEqual({ kind: "manual" });
  });

  it("keeps NPI sources that link their own registry page", () => {
    const good = { kind: "npi", id: "1154494250", url: "https://npiregistry.cms.hhs.gov/provider-view/1154494250" };
    expect(cleanPickedCompanies([company({ source: good })])[0]!.source).toEqual(good);
    expect(cleanPickedCompanies([company({ source: { ...good, url: "https://npiregistry.cms.hhs.gov/provider-view/1" } })])[0]!.source).toEqual({ kind: "manual" });
    expect(cleanPickedCompanies([company({ source: { ...good, id: "12345" } })])[0]!.source).toEqual({ kind: "manual" });
  });

  it("keeps licence sources that link a configured dataset, with a valid issue date only", () => {
    const good = { kind: "licence", id: "chicago/3104563", url: "https://data.cityofchicago.org/d/uupf-x98q", issued: "2026-11-27" };
    expect(cleanPickedCompanies([company({ source: good })])[0]!.source).toEqual(good);
    expect(cleanPickedCompanies([company({ source: { ...good, issued: "<b>" } })])[0]!.source).toEqual({ ...good, issued: null });
    expect(cleanPickedCompanies([company({ source: { ...good, url: "https://evil.example/d/uupf-x98q" } })])[0]!.source).toEqual({ kind: "manual" });
    expect(cleanPickedCompanies([company({ source: { ...good, id: "../../x" } })])[0]!.source).toEqual({ kind: "manual" });
  });
});

describe("SEC Form D sources", () => {
  const good = { kind: "sec_form_d", id: "0002159786-26-000004", cik: "0002159786", filed: "2026-11-10", url: "https://www.sec.gov/Archives/edgar/data/2159786/000215978626000004/0002159786-26-000004-index.htm" };

  it("keeps the filing and rebuilds its link on sec.gov", () => {
    const [c] = cleanPickedCompanies([company({ website: null, source: good })]);
    expect(c!.source).toEqual(good);
    expect(c!.domain).toBeNull();
    // A link from the browser is never kept: it is rebuilt from the accession number.
    expect(cleanPickedCompanies([company({ source: { ...good, url: "https://evil.example/" } })])[0]!.source).toEqual(good);
  });

  it("refuses bad accession numbers, CIKs and dates", () => {
    for (const bad of [{ id: "../x" }, { cik: "12" }, { cik: "abcdefghij" }, { filed: "yesterday" }]) {
      expect(cleanPickedCompanies([company({ source: { ...good, ...bad } })])[0]!.source).toEqual({ kind: "manual" });
    }
  });
});

describe("httpUrl", () => {
  it("accepts only http and https", () => {
    expect(httpUrl("http://acme.example")).toBe("http://acme.example/");
    expect(httpUrl("data:text/html,hi")).toBeNull();
  });
});
