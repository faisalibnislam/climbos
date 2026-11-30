import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DuckDBConnection } from "@duckdb/node-api";
import { guessDirectoryMapping, normaliseDirectoryRow } from "@climbos/leads/directory";
import { lit, openDuck, rows, type Duck } from "./duck";
import { fillGeo, freeMailFromDefinition, normaliseSql, planColumns, prepareLookups } from "./normalise";

// The DuckDB port of normaliseDirectoryRow must give the same people as the
// TypeScript original (plus the database's company-domain fallback).

const HEADERS = ["Name", "First name", "Last name", "Email", "Company", "Website", "Title", "Phone", "LinkedIn", "City", "State", "Country", "Notes", "Source"];
const ROWS: string[][] = [
  ["Dr Sarah O'Neill, BDS", "", "", "  Sarah@Acme.COM ", "Acme Ltd", "https://www.Acme.co.uk/about", "Dentist", "+44 20 7946 0958", "", "London", "", "United Kingdom", "vip", "list A"],
  ["", "Jane", "Doe", "mailto:jane.doe@example.com; other@example.com", "Example Inc", "example.com", "CEO", "(512) 555-0100 ext 12", "linkedin.com/in/Jane-Doe-123/", "Austin", "TX", "", "", ""],
  ["Bob J. Smith Jr.", "", "", "bob@gmail.com", "", "", "", "512.555.0199", "", "", "Texas", "USA", "", ""],
  ["Ana María López", "", "", "not-an-email", "", "", "", "", "", "", "", "Spain", "", ""],
  ["Nobody", "", "", "", "", "", "", "", "", "", "", "", "", ""],
  ["Li Wei", "", "", "", "", "", "", "0086 10 1234 5678", "https://www.linkedin.com/in/li-wei-%E6%9D%8E/", "", "", "", "", ""],
  ["Prof. Hans Müller III", "", "", "hans@firma.de", "Firma GmbH", "http://firma.de", "", "", "", "Berlin", "", "Deutschland", "", ""],
  ["  Mary   Ann  ", "", "", "<mary@shop.ca>", "Shop", "shop.ca/path/", "Owner", "604-555-0101", "", "Vancouver", "BC", "Canada", "a", "b"],
  ["Mr. X", "", "", "x@corp.eu", "", "", "", "", "", "", "", "Europe", "", ""],
  ["Tom (Tommy) Lee", "", "", "TOM@lee.io", "", "www2.lee.io", "", "+61 2 9374 4000", "", "Sydney", "NSW", "", "", ""],
];

let duck: Duck;
let c: DuckDBConnection;

beforeAll(async () => {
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
    await fillGeo(c, "raw", plan);
    const out = await rows<Record<string, unknown>>(c, `${normaliseSql("raw", plan)} order by ord`);
    expect(out).toHaveLength(ROWS.length);
    ROWS.forEach((cells, n) => {
      const js = normaliseDirectoryRow(cells, mapping, HEADERS);
      const got = out[n]!;
      if (!js.ok) {
        expect(got.reason, `row ${n}`).toBe(js.reason.includes("isn't valid") ? "invalid_email" : "no_key");
        return;
      }
      const r = js.row;
      const fallback = r.company_domain ?? (r.email_domain && !["gmail.com", "yahoo.com"].includes(r.email_domain) ? r.email_domain : null);
      expect({ ...got, ord: undefined, reason: undefined, raw_email: undefined, raw_linkedin: undefined, extra: JSON.parse(String(got.extra)) }, `row ${n}`).toEqual({
        ord: undefined,
        reason: undefined,
        email: r.email,
        email_domain: r.email_domain,
        full_name: r.full_name,
        first_name: r.first_name,
        last_name: r.last_name,
        title: r.title,
        company_name: r.company_name,
        company_domain: fallback,
        domain_from_email: !r.company_domain && !!fallback,
        website: r.website,
        phone: r.phone,
        linkedin_url: r.linkedin_url,
        city: r.city,
        state: r.state,
        country: r.country,
        country_source: r.country_source,
        region_blocked: r.region_blocked,
        extra: r.extra,
      });
    });
  });

  it("marks suppressed rows and keeps none of their data", async () => {
    await c.run("insert or ignore into supp values ('example.com')");
    const plan = planColumns(guessDirectoryMapping(HEADERS), HEADERS);
    const out = await rows<{ ord: number; reason: string | null; email: string | null; full_name: string | null }>(c, `${normaliseSql("raw", plan)} order by ord`);
    expect(out[1]).toMatchObject({ reason: "suppressed", email: null, full_name: null });
    await c.run("delete from supp");
  });

  it("reads the free-mail list from is_free_mail's definition", () => {
    expect(freeMailFromDefinition("select lower(split_part(x, '@', 2)) in (\n 'gmail.com', 'yahoo.co.uk',\n 'mail.ru')")).toEqual(["gmail.com", "yahoo.co.uk", "mail.ru"]);
  });
});
