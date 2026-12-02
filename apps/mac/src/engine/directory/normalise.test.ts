import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DuckDBConnection } from "./duck";
import { guessDirectoryMapping, normaliseDirectoryRow } from "@climbos/leads/directory";
import { loadPlaces } from "@climbos/leads/directory-fields";
import { CLEAN_RULES, cleanedMask, cleanedRules, isPersonalEmail } from "@climbos/leads/clean";
import { lit, openDuck, rows, type Duck } from "./duck";
import { freeMailFromDefinition, normaliseChunk, planColumns, prepareLookups } from "./normalise";

// The DuckDB port of normaliseDirectoryRow must give the same people as the
// TypeScript original (plus the database's company-domain fallback).

const HEADERS = [
  "Name", "First name", "Last name", "Email", "Company", "Website", "Title", "Phone", "LinkedIn", "City", "State", "Country", "Notes", "Source",
  "Zip", "Industry", "Employees", "Revenue", "Company LinkedIn", "Twitter", "Facebook", "Instagram", "YouTube", "TikTok", "Domain",
  "Seniority", "Function", "Job start", "Geo",
];
const BASE: string[][] = [
  ["Dr Sarah O'Neill, BDS", "", "", "  Sarah@Acme.COM ", "Acme Ltd", "https://www.Acme.co.uk/about", "Dentist", "+44 20 7946 0958", "", "London", "", "United Kingdom", "vip", "list A"],
  ["", "Jane", "Doe", "mailto:jane.doe@example.com; other@example.com", "Example Inc", "example.com", "CEO", "(512) 555-0100 ext 12", "linkedin.com/in/Jane-Doe-123/", "Austin", "TX", "", "", ""],
  ["Bob J. Smith Jr.", "", "", "bob@gmail.com", "", "", "", "512.867.5309", "", "", "Texas", "USA", "", ""],
  ["Ana María López", "", "", "not-an-email", "", "", "", "", "", "", "", "Spain", "", ""],
  ["Nobody", "", "", "", "", "", "", "", "", "", "", "", "", ""],
  ["Li Wei", "", "", "", "", "", "", "0086 10 1234 5678", "https://www.linkedin.com/in/li-wei-%E6%9D%8E/", "", "", "", "", ""],
  ["Prof. Hans Müller III", "", "", "hans@firma.de", "Firma GmbH", "http://firma.de", "", "", "", "Berlin", "", "Deutschland", "", ""],
  ["  Mary   Ann  ", "", "", "<mary@shop.ca>", "Shop", "shop.ca/path/", "Owner", "604-555-0101", "", "Vancouver", "BC", "Canada", "a", "b"],
  ["Mr. X", "", "", "x@corp.eu", "", "", "", "", "", "", "", "Europe", "", ""],
  ["Tom (Tommy) Lee", "", "", "TOM@lee.io", "", "www2.lee.io", "", "+61 2 9374 4000", "", "Sydney", "NSW", "", "", ""],
  // The clean-up rules.
  ["JOHN MCDONALD", "", "", "John.McDonald @ Gmial . con", "ACME HOLDINGS, INC.", "", "SR. MKTG MGR", "(415) 867-5309", "", "NYC", "N.Y.", "US", "", "", "2134", "SaaS", "50-200", "$10M", "linkedin.com/company/Acme-Inc/", "@AcmeHQ", "facebook.com/profile.php?id=100012345678", "@acme.co", "https://m.youtube.com/@AcmeTV", "@acme_tok", ""],
  ["", "MARY", "VAN DER BERG", "info@vanderberg.com", "IBM", "https://m.facebook.com/vanderbergnl", "VP Eng", "0412 345 678", "", "SYD", "Western Australia", "N/A", "", "", "800", "Information Technology & Services", "10,000+", "1B", "", "", "", "", "", "", ""],
  ["JosÃ© GarcÃ­a", "", "", "jose.garcia@empresa.mx", "Empresa S.A.", "bit.ly/abc", "Gerente", "55 1234 5678", "", "Ciudad de México", "", "Mexico", "", "", "", "", "", "", "", "", "", "", "", "", "facebook.com"],
  ["Joe Bloggs", "", "", "joesplumbing@gmail.com", "Joe's Plumbing", "", "Owner", "+1 (212) 555-0150", "", "", "", "", "", "", "", "Plumbing & Heating", "Self-employed", "", "", "", "", "", "", "", ""],
  ["Jane Smith", "", "", "jane@mailinator.com", "", "", "", "", "", "", "", "", "", ""],
  ["Jane Smith", "", "", "test@test.com", "", "", "", "", "", "", "", "", "", ""],
  ["asdf", "", "", "jane@acme.com", "", "", "", "", "", "", "", "", "", ""],
  ["Test Test", "", "", "", "", "", "", "", "linkedin.com/in/test-test-1", "", "", "", "", ""],
  ["Mark Wilson", "", "", "j.doe@acme.org", "acme", "acme.wordpress.com", "Software Eng", "020 7946 0958", "", "o'fallon", "mo", "", "", "", "", "Dental office", "1k-5k", "£2.5m", "", "x.com/share", "", "instagram.com/p/xyz", "", "", ""],
  ["Chloé D'Angelo-Smith 🚀", "", "", "chloe@etsy.com", "", "https://www.etsy.com/shop/chloe", "Head of Customer Success", "07700 900123", "", "", "", "GB", "", "", "sw1a1aa", "", "", "", "", "", "", "", "", "", ""],
  ["Zoë Ærø", "", "", "zoe@aero.com.au", "", "", "Teacher", "", "", "", "", "", "", "", "K1A0B1", "", "", "", "", "", "", "", "", "", ""],
  ["Na Kim", "", "", "na.kim@kim.co", "N/A", "-", "null", "000-000-0000", "", "-", "--", "NA", "", "", "", "", "", "", "", "", "", "", "", "", ""],
  ["Robert Jones", "", "", "bob.jones@jonesco.com", "Jones Co", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", ""],
  ["Elizabeth Ward", "", "", "liz@gmail.com", "Ward Bakery", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", ""],
  ["Margaret Hale", "", "", "peggy.stone@hale.com", "Hale", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", ""],
  ["Peter Müller-Lüdenscheidt", "", "", "peter.mueller@firma.com", "The Acme Company, Inc.", "", "VP of Sales & Mktg", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", ""],
  ["Ben Cohen", "", "", "ben@benjerry.com", "Ben & Jerry's", "", "Co-Founder", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", ""],
  ["Søren Ærø", "", "", "soren@sg.com", "Société Générale S.A.", "", "Directeur", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", ""],
  ["Dee Ng", "", "", "dee.ng@abc.com", "A.B.C. Supply Co.", "sites.google.com/view/abc", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", ""],
  // Job start, seniority and department columns, geo locations (directory-fields).
  ["Kim Park", "", "", "kim@parkco.com", "Park Co", "", "Software Engineer", "", "", "Austin", "TX", "US", "", "", "", "", "", "", "", "", "", "", "", "", "", "Entry Level", "['engineering']", "Jun 2017", "-97.75, 30.26"],
  ["Lou Reed", "", "", "lou@reedco.com", "Reed Co", "", "CTO", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "entry", "human_resources", "2031-01-01", "-97.75, 30.26"],
  ["Sam Hill", "", "", "sam@hillco.com", "Hill Co", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "2017", "nowhere"],
  ["Ana Ruiz", "", "", "ana@ruizco.com", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "2019-03-04", "-74.255735, 40.9152555; -73.7002721, 40.4961154"],
  ["\u200BAnn\u00A0Lee\u200D", "", "", "ann.lee@acme.com.", "\u00C3\u00A9cole", "", "Intern", "123-456-7890", "", "Ft. Worth", "Calif.", "", "", "", "", "", "", "", "", "", "", "", "", "", ""],
];
const ROWS: string[][] = BASE.map((r) => Array.from({ length: HEADERS.length }, (_, i) => JSON.parse(`"${(r[i] ?? "").replace(/"/g, '\\"')}"`) as string));

let duck: Duck;
let c: DuckDBConnection;

beforeAll(async () => {
  // normaliseDirectoryRow reads coordinates against the place list too (the SQL side loads it itself).
  await loadPlaces();
  duck = await openDuck({ tempDir: mkdtempSync(join(tmpdir(), "duck-")), threads: 2, memoryLimit: "1GB" });
  c = await duck.connect();
  await prepareLookups(c, ["gmail.com", "yahoo.com"], []);
  const cols = HEADERS.map((_, i) => `c${i}`).join(", ");
  const values = ROWS.map((r, n) => `(${n}, ${r.map((v) => (v === "" ? "null" : lit(v))).join(", ")})`).join(",\n");
  await c.run(`create table raw as select * from (values ${values}) t(ord, ${cols})`);
});

afterAll(() => {
  c?.closeSync();
  duck?.close();
});

describe("normaliseSql", () => {
  it("gives the same people as normaliseDirectoryRow", async () => {
    const mapping = guessDirectoryMapping(HEADERS);
    const plan = planColumns(mapping, HEADERS);
    const out = await rows<Record<string, unknown>>(c, `${await normaliseChunk(c, "raw", plan)} order by ord`);
    expect(out).toHaveLength(ROWS.length);
    ROWS.forEach((cells, n) => {
      const js = normaliseDirectoryRow(cells, mapping, HEADERS);
      const got = out[n]!;
      if (!js.ok) {
        expect(got.reason, `row ${n}`).toBe(js.code);
        return;
      }
      expect(got.reason, `row ${n}`).toBeNull();
      const { ord, reason, raw_email, raw_linkedin, extra, ...rest } = got;
      void ord, reason, raw_email, raw_linkedin;
      const r = js.row;
      const fallback = r.company_domain ?? (r.email_domain && !isPersonalEmail(`x@${r.email_domain}`) ? r.email_domain : null);
      expect({ ...rest, extra: JSON.parse(String(extra)) }, `row ${n}: ${cells[0] || cells[1]}`).toEqual({ ...r, company_domain: fallback, domain_from_email: !r.company_domain && !!fallback, cleaned: cleanedMask(r.cleaned) });
    });
  });

  it("puts general management in the executive department, keeping seniority apart", async () => {
    const h = ["Name", "Email", "Title"];
    const titles = ["CEO", "Founder", "Owner", "President", "Managing Director", "General Manager", "Chief of Staff", "Managing Partner", "CFO", "VP Sales", "Product Owner"];
    const values = titles.map((t, n) => `(${n}, ${lit(`Pat Lee${n}`)}, ${lit(`pat${n}@exec${n}.com`)}, ${lit(t)})`).join(", ");
    await c.run(`create or replace table exec_raw as select * from (values ${values}) t(ord, c0, c1, c2)`);
    const plan = planColumns(guessDirectoryMapping(h), h);
    const out = await rows<{ title: string; seniority: string; department: string }>(c, `select title, seniority, department from (${await normaliseChunk(c, "exec_raw", plan)}) order by ord`);
    expect(out.map((r) => r.department)).toEqual(["executive", "executive", "executive", "executive", "executive", "executive", "executive", "executive", "finance", "sales", "product"]);
    expect(out.map((r) => r.seniority)).toEqual(["c_suite", "founder", "owner", "c_suite", "c_suite", "director", "c_suite", "partner", "c_suite", "vp", "staff"]);
  });

  it("covers every clean-up rule in the fixture", async () => {
    const plan = planColumns(guessDirectoryMapping(HEADERS), HEADERS);
    const got = await rows<{ m: number }>(c, `select bit_or(cleaned) as m from (${await normaliseChunk(c, "raw", plan)})`);
    expect(cleanedRules(got[0]!.m)).toEqual(Object.keys(CLEAN_RULES));
  });

  it("marks suppressed rows and keeps none of their data", async () => {
    await c.run("insert or ignore into supp values ('firma.de')");
    const plan = planColumns(guessDirectoryMapping(HEADERS), HEADERS);
    const out = await rows<{ ord: number; reason: string | null; email: string | null; full_name: string | null }>(c, `${await normaliseChunk(c, "raw", plan)} order by ord`);
    expect(out[6]).toMatchObject({ reason: "suppressed", email: null, full_name: null });
    await c.run("delete from supp");
  });

  it("reads the free-mail list from is_free_mail's definition", () => {
    expect(freeMailFromDefinition("select lower(split_part(x, '@', 2)) in (\n 'gmail.com', 'yahoo.co.uk',\n 'mail.ru')")).toEqual(["gmail.com", "yahoo.co.uk", "mail.ru"]);
  });
});
