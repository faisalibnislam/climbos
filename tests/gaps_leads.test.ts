// The leads gaps wave (docs/gaps-2026-12.md): catch-all as its own email status (G18,
// 20261227100000_catch_all_email_status.sql), and saved Companies and People filtered by country, industry, size,
// revenue and email status (G5, 20261227100200_lead_fact_filters.sql).
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let ws: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const run = async <T = Record<string, unknown>>(userId: string, sql: string, params: unknown[] = []) => as(db, { userId }, async (tx) => (await tx.query<T>(sql, params)).rows);
const companies = async (f: Record<string, unknown>) =>
  (await run<{ name: string }>(owner, "select name from public.company_search($1, $2::jsonb, 'name', null, 100, 0, null)", [ws, JSON.stringify(f)])).map((r) => r.name);
const people = async (f: Record<string, unknown>) =>
  (await run<{ full_name: string }>(owner, "select full_name from public.contact_search($1, null, 'name', null, 100, $2::jsonb)", [ws, JSON.stringify(f)])).map((r) => r.full_name);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@acme.test", "Olive Owner");
  ws = (await run<{ id: string }>(owner, "select public.create_workspace('Acme', 'acme') as id"))[0]!.id;
  const co = async (name: string, country: string | null, category: string | null, facts: unknown) =>
    (await svc<{ id: string }>("insert into public.companies (workspace_id, name, country, category, facts) values ($1, $2, $3, $4, $5::jsonb) returning id", [ws, name, country, category, JSON.stringify(facts)]))[0]!.id;
  const at = "2026-12-06T00:00:00Z";
  const alpha = await co("Alpha", "GB", null, { industry: { value: "Software Development", source: "directory", at }, employees: { value: "51-200", count: 101, min: 51, max: 200, source: "directory", at }, revenue: { value: "10M-50M", amount: 12000000, source: "directory", at } });
  const beta = await co("Beta", "US", "Marketing agency", { employees: { value: "11-50", count: 30, min: 11, max: 50, source: "companies_house", at } });
  const gamma = await co("Gamma", "GB", "Bakery", {});
  const person = (name: string, company: string, email: string | null, status: string | null) =>
    svc("insert into public.contacts (workspace_id, company_id, full_name, email, email_status) values ($1, $2, $3, $4, $5)", [ws, company, name, email, status]);
  await person("Ann Alpha", alpha, "ann@alpha.test", "valid");
  await person("Cat Alpha", alpha, "cat@alpha.test", "catch_all");
  await person("Bob Beta", beta, "bob@beta.test", "risky");
  await person("Gus Gamma", gamma, null, null);
});

describe("catch-all addresses (G18)", () => {
  it("is a status of its own, kept apart from risky", async () => {
    expect(await people({ email_status: "catch_all" })).toEqual(["Cat Alpha"]);
    expect(await people({ email_status: "risky" })).toEqual(["Bob Beta"]);
    await expect(svc("insert into public.contacts (workspace_id, full_name, email, email_status) values ($1, 'X', 'x@x.test', 'maybe')", [ws])).rejects.toThrow();
  });
});

describe("filters on saved companies and people (G5)", () => {
  it("companies by country, industry, size, revenue and their people's email status", async () => {
    expect(await companies({ country: "GB" })).toEqual(["Alpha", "Gamma"]);
    expect(await companies({ country: "gb, us" })).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(await companies({ industry: "software" })).toEqual(["Alpha"]);
    expect(await companies({ industry: "agency" })).toEqual(["Beta"]);
    expect(await companies({ size: "11-50" })).toEqual(["Beta"]);
    expect(await companies({ size: "1-10,51-200" })).toEqual(["Alpha"]);
    expect(await companies({ revenue: "10M-50M" })).toEqual(["Alpha"]);
    expect(await companies({ revenue: "0-1M" })).toEqual([]);
    expect(await companies({ email_status: "valid" })).toEqual(["Alpha"]);
    expect(await companies({ email_status: "risky,catch_all" })).toEqual(["Alpha", "Beta"]);
    expect(await companies({ country: "GB", size: "51-200", email_status: "valid" })).toEqual(["Alpha"]);
  });

  it("people by their company's facts and their own email status; the counts agree", async () => {
    expect(await people({ country: "GB" })).toEqual(["Ann Alpha", "Cat Alpha", "Gus Gamma"]);
    expect(await people({ size: "51-200", email_status: "valid" })).toEqual(["Ann Alpha"]);
    expect(await people({ email_status: "unverified" })).toEqual([]);
    expect(await people({ industry: "bakery" })).toEqual(["Gus Gamma"]);
    const counts = await run<{ c: unknown }>(owner, "select public.contact_filter_counts($1, null, $2::jsonb) as c", [ws, JSON.stringify({ country: "US" })]);
    expect(counts[0]!.c).toEqual({ time_in_role: {} });
  });
});
