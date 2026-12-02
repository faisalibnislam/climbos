import { describe, expect, it } from "vitest";
import {
  CsvStream,
  countryCode,
  domainFrom,
  guessDirectoryMapping,
  isRegionBlocked,
  mergeRows,
  normaliseDirectoryRow,
  normaliseLinkedIn,
  normalisePhone,
  personKey,
  readHeader,
  type DirectoryRow,
} from "./directory";

const parseInPieces = (text: string, size: number) => {
  const s = new CsvStream();
  const rows: string[][] = [];
  for (let i = 0; i < text.length; i += size) rows.push(...s.push(text.slice(i, i + size)));
  rows.push(...s.end());
  return rows;
};

describe("CsvStream", () => {
  const file =
    '﻿Name,Email,Notes\r\n"Doe, Jane",jane@acme.com,"said ""hi""\r\nand left"\r\nBob,bob@acme.com,\r\n\r\nCy,cy@x.io,last';
  const expected = [
    ["Name", "Email", "Notes"],
    ["Doe, Jane", "jane@acme.com", 'said "hi"\r\nand left'],
    ["Bob", "bob@acme.com", ""],
    ["Cy", "cy@x.io", "last"],
  ];

  it("gives the same rows however the file is cut into pieces", () => {
    for (const size of [1, 2, 3, 5, 7, 16, 1000]) expect(parseInPieces(file, size)).toEqual(expected);
  });

  it("picks semicolons or tabs from the header line", () => {
    expect(parseInPieces("a;b\n1;2\n", 3)).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseInPieces("a\tb\n1\t2", 2)).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("refuses a runaway quoted field instead of buffering the file", () => {
    const s = new CsvStream();
    s.push("a,b\n");
    expect(() => s.push(`"${"x".repeat(100_001)}`)).toThrow(/too long/);
  });

  it("reads the header from the first bytes", () => {
    expect(readHeader("First Name,Last Name,Work Email\nA,B,c@d.com\npartial,ro")).toEqual(["First Name", "Last Name", "Work Email"]);
  });
});

describe("guessDirectoryMapping", () => {
  it("recognises common export headers and keeps the rest as extra", () => {
    expect(
      guessDirectoryMapping(["First Name", "Last Name", "Email Address", "Company Name", "Job Title", "Person Linkedin Url", "Website", "City", "State", "Country", "Employees", "Zip Code", "Industry", "Twitter", "Notes"]),
    ).toEqual({
      0: "first_name", 1: "last_name", 2: "email", 3: "company", 4: "title", 5: "linkedin", 6: "website", 7: "city", 8: "state", 9: "country", 10: "employees",
      11: "postcode", 12: "industry", 13: "twitter", 14: "extra",
    });
  });
});

describe("normalising values", () => {
  it("cleans domains, phones and LinkedIn links", () => {
    expect(domainFrom("https://WWW.Acme.com/about?x=1")).toBe("acme.com");
    expect(domainFrom("acme.co.uk")).toBe("acme.co.uk");
    expect(domainFrom("not a site")).toBeNull();
    expect(normalisePhone("(415) 867-5309", "US")).toBe("+14158675309");
    expect(normalisePhone("(415) 555-0100", "US")).toBeNull(); // 555-0100 to 0199 are fictional
    expect(normalisePhone("0044 20 7946 0000", null)).toBe("+442079460000");
    expect(normalisePhone("020 7946 0000", null)).toBe("02079460000");
    expect(normalisePhone("12", null)).toBeNull();
    expect(normaliseLinkedIn("linkedin.com/in/Jane-Doe/")).toBe("https://www.linkedin.com/in/jane-doe");
    expect(normaliseLinkedIn("https://uk.linkedin.com/in/jane?trk=x")).toBe("https://www.linkedin.com/in/jane");
    expect(normaliseLinkedIn("https://www.linkedin.com/company/acme")).toBeNull();
  });

  it("reads countries in English, their own languages, codes and locations", () => {
    expect(countryCode("Germany")).toBe("DE");
    expect(countryCode("Deutschland")).toBe("DE");
    expect(countryCode("Österreich")).toBe("AT");
    expect(countryCode("United Kingdom")).toBe("GB");
    expect(countryCode("uk")).toBe("GB");
    expect(countryCode("Berlin, Germany")).toBe("DE");
    expect(countryCode("USA")).toBe("US");
    expect(countryCode("U.S.A.")).toBe("US");
    expect(countryCode("CHE")).toBe("CH");
    expect(countryCode("Narnia")).toBeNull();
  });
});

describe("normaliseDirectoryRow", () => {
  const headers = ["Name", "Email", "Company", "Website", "Title", "Phone", "City", "State", "Country", "Employees", "Drop"];
  const mapping = { ...guessDirectoryMapping(headers), 10: "ignore" as const };
  const row = (cells: string[]) => normaliseDirectoryRow(cells, mapping, headers);

  it("lowercases the email, splits the name, takes the company domain from the website and keeps extra columns", () => {
    const r = row(["Dr Jane Q. Doe", " Jane.Doe@Acme.COM ", "Acme Inc", "www.acme.com", "VP Sales", "415-867-5309", "Austin", "TX", "", "51-200", "x"]);
    expect(r).toEqual({
      ok: true,
      row: {
        email: "jane.doe@acme.com",
        email_domain: "acme.com",
        full_name: "Jane Q. Doe",
        first_name: "Jane",
        last_name: "Doe",
        title: "Vice President Sales",
        company_name: "Acme Inc",
        company_domain: "acme.com",
        website: "https://www.acme.com",
        phone: "+14158675309",
        linkedin_url: null,
        city: "Austin",
        state: "TX",
        country: "US",
        country_source: "state",
        region_blocked: false,
        // A column the stored directory has no place for yet stays in extra too.
        extra: { Employees: "51-200" },
        honorific: "Dr",
        suffix: null,
        name_key: "jane q doe",
        seniority: "vp",
        department: "sales",
        seniority_column: null,
        department_column: null,
        job_start_date: null,
        geo: null,
        place_from_geo: { city: false, state: false, country: false },
        email_class: "work",
        email_name_match: "high",
        company_key: "acme",
        website_flag: null,
        phone_type: null,
        postcode: null,
        industry: null,
        employees_min: 51,
        employees_max: 200,
        employees_band: "51-200",
        revenue_min: null,
        revenue_max: null,
        revenue_band: null,
        linkedin_company_url: null,
        x_url: null,
        x_handle: null,
        facebook_url: null,
        facebook_handle: null,
        instagram_url: null,
        instagram_handle: null,
        youtube_url: null,
        youtube_handle: null,
        tiktok_url: null,
        tiktok_handle: null,
        cleaned: ["name_parts", "name_split", "title", "phone_code", "country", "size"],
      },
    });
  });

  it("applies the clean-up rules and says which changed something", () => {
    const h = ["Full name", "Email", "Company", "Website", "Title", "Phone", "City", "State", "Country", "Zip", "Industry", "Facebook", "Twitter"];
    const m = guessDirectoryMapping(h);
    const r = normaliseDirectoryRow(
      ["MARY O'BRIEN-SMITH, CPA", "Mary@Gmial.con", "JOE'S PLUMBING LLC", "https://m.facebook.com/joesplumbing", "sr acct mgr", "0412 345 678", "SYD", "N.S.W.", "N/A", "800", "Plumbing & Heating", "", "@JoesPlumbing"],
      m,
      h,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.row).toMatchObject({
      email: "mary@gmail.com",
      full_name: "Mary O'Brien-Smith",
      first_name: "Mary",
      last_name: "O'Brien-Smith",
      suffix: "CPA",
      title: "Senior Account Manager",
      seniority: "manager",
      department: "sales",
      company_name: "Joe's Plumbing LLC",
      company_key: "joes plumbing",
      company_domain: null,
      website: null,
      website_flag: "social",
      facebook_url: "https://www.facebook.com/joesplumbing",
      x_url: "https://x.com/joesplumbing",
      x_handle: "joesplumbing",
      phone: "+61412345678",
      phone_type: "mobile",
      city: "Sydney",
      state: "NSW",
      country: "AU",
      country_source: "state",
      postcode: "0800",
      industry: "Specialty Trade Contractors",
      // The address spells her name, not the business's: hers.
      email_class: "personal",
      email_name_match: "medium",
    });
    expect(r.row.cleaned).toEqual(["junk", "name_case", "name_parts", "name_split", "title", "email_typo", "company_case", "website", "social", "phone_code", "place", "country", "industry"]);
  });

  it("refuses throwaway inboxes and test data", () => {
    const h = ["Name", "Email"];
    const m = guessDirectoryMapping(h);
    expect(normaliseDirectoryRow(["Jane Doe", "jane@mailinator.com"], m, h)).toMatchObject({ ok: false, code: "throwaway_email" });
    expect(normaliseDirectoryRow(["Jane Doe", "test@test.com"], m, h)).toMatchObject({ ok: false, code: "test_data" });
    expect(normaliseDirectoryRow(["asdf", "jane@acme.com"], m, h)).toMatchObject({ ok: false, code: "test_data" });
    expect(normaliseDirectoryRow(["Test Test", "jane@acme.com"], m, h)).toMatchObject({ ok: false, code: "test_data" });
    expect(normaliseDirectoryRow(["John Doe", "john.doe@acme.com"], m, h)).toMatchObject({ ok: true });
  });

  it("blocks people in the EU, EEA, UK or Switzerland by any signal", () => {
    const blocked = (cells: string[]) => {
      const r = row(cells);
      return r.ok && r.row.region_blocked;
    };
    expect(blocked(["A", "a@acme.com", "", "", "", "", "", "", "France", "", ""])).toBe(true);
    expect(blocked(["A", "a@acme.com", "", "", "", "+44 20 7946 0000", "", "", "", "", ""])).toBe(true);
    expect(blocked(["A", "a@acme.de", "", "", "", "", "", "", "", "", ""])).toBe(true);
    expect(blocked(["A", "a@gmail.com", "", "acme.ch", "", "", "", "", "", "", ""])).toBe(true);
    expect(blocked(["A", "a@acme.com", "", "", "", "", "", "", "Europe", "", ""])).toBe(true);
    // A US country column doesn't outweigh a UK phone.
    expect(blocked(["A", "a@acme.com", "", "", "", "+44 20 7946 0000", "", "", "United States", "", ""])).toBe(true);
    expect(blocked(["A", "a@acme.com", "", "", "", "+1 415 555 0100", "", "", "United States", "", ""])).toBe(false);
    expect(blocked(["A", "a@acme.com.au", "", "", "", "", "", "", "", "", ""])).toBe(false);
  });

  it("infers the country from the phone, then the email's country domain", () => {
    const a = row(["A", "a@acme.com", "", "", "", "+61 2 9999 9999", "", "", "", "", ""]);
    expect(a.ok && [a.row.country, a.row.country_source]).toEqual(["AU", "phone"]);
    const b = row(["A", "a@acme.co.nz", "", "", "", "", "", "", "", "", ""]);
    expect(b.ok && [b.row.country, b.row.country_source]).toEqual(["NZ", "email"]);
  });

  it("refuses rows with no usable email or LinkedIn profile", () => {
    expect(row(["A", "not-an-email", "", "", "", "", "", "", "", "", ""])).toEqual({ ok: false, reason: "The email address isn't valid.", code: "invalid_email" });
    expect(row(["A", "", "Acme", "", "", "", "", "", "", "", ""])).toEqual({ ok: false, reason: "No email address or LinkedIn profile.", code: "no_key" });
  });

  it("keeps the region rule the same as isRegionBlocked", () => {
    expect(isRegionBlocked({ country: "NO" })).toBe(true);
    expect(isRegionBlocked({ phone: "+41441234567" })).toBe(true);
    expect(isRegionBlocked({ phone: "+35512345678" })).toBe(false); // Albania
    expect(isRegionBlocked({ email_domain: "shop.london" })).toBe(true);
    expect(isRegionBlocked({ country: "US", email_domain: "acme.com" })).toBe(false);
  });
});

describe("mergeRows", () => {
  it("keeps what the first row has, fills gaps from the second and stays blocked", () => {
    const made = normaliseDirectoryRow(["A", "a@x.com", "X", "x.com", "United States"], guessDirectoryMapping(["Name", "Email", "Company", "Website", "Country"]), ["Name", "Email", "Company", "Website", "Country"]);
    if (!made.ok) throw new Error("row refused");
    const base: DirectoryRow = { ...made.row, extra: { a: "1" }, cleaned: ["text"] };
    const other: DirectoryRow = { ...base, full_name: "Someone else", title: "CEO", phone: "+442079460000", region_blocked: true, extra: { a: "2", b: "3" }, cleaned: ["title"] };
    const m = mergeRows(base, other);
    expect(m).toMatchObject({ full_name: "A", title: "CEO", phone: "+442079460000", region_blocked: true, extra: { a: "1", b: "3" }, cleaned: ["text", "title"] });
    expect(personKey(m)).toBe("e:a@x.com");
  });
});
