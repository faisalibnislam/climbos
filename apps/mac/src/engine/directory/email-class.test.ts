import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DuckDBConnection } from "@duckdb/node-api";
import { emailClass, emailNameMatch, FREE_MAIL_DOMAINS } from "@climbos/leads/clean";
import { lit, openDuck, rows, type Duck } from "./duck";
import { rankMacros } from "./model";

// dir-model's email_class() and email_name_match() macros follow the shared
// emailClass() and emailNameMatch(), nicknames included.

let duck: Duck;
let c: DuckDBConnection;
beforeAll(async () => {
  duck = await openDuck({ tempDir: mkdtempSync(join(tmpdir(), "ec-")), threads: 2, memoryLimit: "1GB" });
  c = await duck.connect();
  await c.run(rankMacros({}, [...FREE_MAIL_DOMAINS]));
});
afterAll(() => {
  c?.closeSync();
  duck?.close();
});

const CASES: [string, string | null, string | null, string | null, string | null][] = [
  ["info@acme.com", "acme.com", "Acme", "Jane", "Doe"],
  ["jane.doe@acme.com", "acme.com", "Acme", "Jane", "Doe"],
  ["jane.doe@gmail.com", "acme.com", "Acme", "Jane", "Doe"],
  ["joesplumbing@gmail.com", null, "Joe's Plumbing", "Joe", "Bloggs"],
  ["joe@gmail.com", null, "Joes Cafe", "Joe", "Bloggs"],
  ["john.smith@gmail.com", null, "Acme Holdings", "John", "Smith"],
  ["bob.smith@gmail.com", null, "Acme Holdings", "Robert", "Smith"],
  ["liz@gmail.com", null, "Ward Bakery", "Elizabeth", "Ward"],
  ["peggy.stone@gmail.com", null, "Hale Ltd", "Margaret", "Hale"],
  ["mark.wilson@gmail.com", null, "Hale Ltd", "Jane", "Doe"],
  ["jane@gmail.com", null, null, "Jane", "Doe"],
  ["sales+x@gmail.com", null, "Shop", "Jane", "Doe"],
];

describe("email class macros", () => {
  it("match emailClass() and emailNameMatch()", async () => {
    const values = CASES.map((r) => `(${r.map((v) => (v === null ? "null" : lit(v))).join(", ")})`).join(", ");
    const out = await rows<{ k: string; m: string | null }>(c, `select email_class_named(e, d, n, f, l) as k, email_name_match(e, f, l) as m from (values ${values}) t(e, d, n, f, l)`);
    CASES.forEach(([e, d, n, f, l], i) => {
      expect([e, out[i]!.k], e).toEqual([e, emailClass(e, { companyDomain: d, companyName: n, firstName: f, lastName: l })]);
      expect([e, out[i]!.m], e).toEqual([e, emailNameMatch(e, f, l)]);
    });
    expect(out[6]).toEqual({ k: "personal", m: "high" }); // bob.smith@ is Robert Smith's own address
  });
});
