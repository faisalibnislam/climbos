import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DuckDBConnection } from "@duckdb/node-api";
import { departmentOfTitle, parseEmployees, parseRevenue, seniorityOfTitle, standardIndustry } from "@climbos/leads/clean";
import { lit, openDuck, rows, type Duck } from "./duck";
import { TAXONOMY_MACROS } from "./taxonomy";

// Search's macros are built from the shared clean-up rules: they must read
// titles, industries and sizes exactly as the TypeScript does.

let duck: Duck;
let c: DuckDBConnection;
beforeAll(async () => {
  duck = await openDuck({ tempDir: mkdtempSync(join(tmpdir(), "tax-")), threads: 2, memoryLimit: "1GB" });
  c = await duck.connect();
  await c.run("create or replace macro extra_of(x, k) as null");
  await c.run(TAXONOMY_MACROS);
});
afterAll(() => {
  c?.closeSync();
  duck?.close();
});

const TITLES = [
  "Founder & CEO", "Co-Founder", "Owner", "Product Owner", "Managing Partner", "Partner", "Channel Partner Manager", "HR Business Partner",
  "Chief Financial Officer", "CFO", "President", "Vice President of Sales", "SVP Marketing", "Head of Growth", "Director of Operations",
  "General Manager", "Operations Manager", "Team Lead", "Senior Software Engineer", "Principal Engineer", "Lead Generation Specialist",
  "Software Engineer", "Account Executive", "Marketing Intern", "Junior Developer", "Executive Assistant to the CEO", "IT Manager",
  "System Administrator", "Talent Acquisition Partner", "General Counsel", "Registered Nurse", "Physician, MD", "Teacher", "UX Designer",
  "Customer Success Manager", "Chief of Staff", "Barista", "", "MD",
];
const INDUSTRIES = ["SaaS", "Computer Software", "Information Technology & Services", "Plumbing & Heating", "Restaurants", "Dental office",
  "B2B SaaS platform for HR teams", "Non-Profit Organization Management", "Insurance agencies", "xyz widgets", "Software industry"];
const SIZES = ["50-200", "51 to 200", "1k–5k", "1-5k", "10,000+", "10001+ employees", "2-10 employees", "250", "Self-employed", "lots", "0-10", "1,000"];
const REVENUES = ["$10M", "10 million", "£2.5m", "1B", "$1M-$10M", "$500K", "1,000,000", "Over $1B", "Less than $1M", "unknown revenue", "2,5m"];

describe("search taxonomy macros", () => {
  it("read seniority and department like the TypeScript", async () => {
    const out = await rows<{ t: string; s: string | null; d: string | null }>(c, `select t, seniority_of(t) as s, department_of(t) as d from (values ${TITLES.map((t) => `(${lit(t)})`).join(", ")}) v(t)`);
    for (const r of out) expect([r.t, r.s, r.d]).toEqual([r.t, seniorityOfTitle(r.t), departmentOfTitle(r.t)]);
    expect(out.find((r) => r.t === "Founder & CEO")).toMatchObject({ s: "founder", d: "executive" });
  });

  it("read industries like the TypeScript (keeping text it doesn't know)", async () => {
    const out = await rows<{ t: string; i: string | null }>(c, `select t, industry_std(t) as i from (values ${INDUSTRIES.map((t) => `(${lit(t)})`).join(", ")}) v(t)`);
    for (const r of out) expect([r.t, r.i]).toEqual([r.t, standardIndustry(r.t)?.name ?? r.t]);
  });

  it("read sizes and revenue into the same points and bands", async () => {
    const e = await rows<{ t: string; n: number | null; b: string | null }>(c, `select t, employees_num(t) as n, employees_band(employees_num(t)) as b from (values ${SIZES.map((t) => `(${lit(t)})`).join(", ")}) v(t)`);
    for (const r of e) expect([r.t, r.n, r.b]).toEqual([r.t, parseEmployees(r.t)?.point ?? null, parseEmployees(r.t)?.band ?? null]);
    const rv = await rows<{ t: string; n: number | null; b: string | null }>(c, `select t, revenue_num(t) as n, revenue_band(revenue_num(t)) as b from (values ${REVENUES.map((t) => `(${lit(t)})`).join(", ")}) v(t)`);
    for (const r of rv) expect([r.t, r.n, r.b]).toEqual([r.t, parseRevenue(r.t)?.point ?? null, parseRevenue(r.t)?.band ?? null]);
  });
});
