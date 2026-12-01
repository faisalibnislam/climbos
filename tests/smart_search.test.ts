// Smart search in the database (migration 20261217100000_smart_search.sql):
// Leads › People's chips as contact_search's filter, and ⌘K's workspace
// search over signals, opportunities, tenders, lists and topics.

import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let outsider: string;
let ws: string;
let otherWs: string;

type Who = { userId?: string; role?: "authenticated" | "anon" | "service_role" };
const q = async <T>(who: Who, sql: string, params: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, params)).rows);
const svc = <T>(sql: string, params: unknown[] = []) => q<T>({ role: "service_role" }, sql, params);
type Hit = { kind: string; id: string; title: string; subtitle: string | null };

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = (await q<{ id: string }>({ userId: owner }, "select public.create_workspace('Acme','acme') as id"))[0]!.id;
  otherWs = (await q<{ id: string }>({ userId: owner }, "select public.create_workspace('Other','other') as id"))[0]!.id;
  const [co] = await svc<{ id: string }>("insert into public.companies (workspace_id, name, domain) values ($1, 'Northwind Freight', 'northwind.test') returning id", [ws]);
  const people: [string, string, string | null, string | null, string | null][] = [
    ["Ada Head", "Head of IT", "director", "ada@northwind.test", "valid"],
    ["Ben CIO", "Chief Information Officer", "director", "ben@northwind.test", "unverified"],
    ["Cal Dev", "Software Engineer", "staff", "cal@northwind.test", "valid"],
    ["Dee Sales", "VP Sales", "director", null, null],
    ["Eve Ops", "IT manager", "manager", "eve@northwind.test", "risky"],
  ];
  for (const [name, role, seniority, email, status] of people)
    await svc("insert into public.contacts (workspace_id, company_id, full_name, role, seniority, email, email_status) values ($1, $2, $3, $4, $5, $6, $7)", [ws, co!.id, name, role, seniority, email, status]);
  const [sig] = await svc<{ id: string }>(
    "insert into public.company_signals (workspace_id, company_id, kind, title, strength, dedupe_key, source) values ($1, $2, 'funding', 'Northwind raised a Series B', 0.9, 'smart-1', 'website') returning id",
    [ws, co!.id],
  );
  await svc("insert into public.opportunities (workspace_id, company_id, problem, problem_key, evidence_ids, score) values ($1, $2, 'Freight tracking is manual', 'smart-1', array[$3::uuid], 70)", [ws, co!.id, sig!.id]);
  const [t] = await svc<{ id: string }>("insert into public.tenders (source, notice_id, title, buyer, status, url) values ('ted', 'smart-1', 'Freight forwarding framework', 'Port Authority', 'open', 'https://ted.example/smart-1') returning id");
  await svc("insert into public.tender_matches (workspace_id, tender_id, score, reason) values ($1, $2, 0.8, 'Mentions freight')", [ws, t!.id]);
  await svc("insert into public.lead_lists (workspace_id, name, kind) values ($1, 'Freight prospects', 'static')", [ws]);
  // Another workspace's records must never show.
  const [their] = await svc<{ id: string }>("insert into public.companies (workspace_id, name) values ($1, 'Freight Rival') returning id", [otherWs]);
  await svc("insert into public.lead_lists (workspace_id, name, kind) values ($1, 'Freight elsewhere', 'static')", [otherWs]);
  await svc("insert into public.company_signals (workspace_id, company_id, kind, title, strength, dedupe_key, source) values ($1, $2, 'hiring', 'Freight Rival is hiring', 0.5, 'smart-2', 'website')", [otherWs, their!.id]);
});

describe("contact_search with smart search's filter", () => {
  const names = async (f: unknown, text: string | null = null) =>
    (await q<{ full_name: string }>({ userId: owner }, "select full_name from public.contact_search($1, $2, 'new', null, 100, $3::jsonb) order by full_name", [ws, text, JSON.stringify(f)])).map((r) => r.full_name);

  it("filters by exact titles (any case), words in the title, level and email", async () => {
    expect(await names({ roles: ["head of it", "CHIEF INFORMATION OFFICER", "it"] })).toEqual(["Ada Head", "Ben CIO"]);
    expect(await names({ role_any: ["it manager", "vp"] })).toEqual(["Dee Sales", "Eve Ops"]);
    expect(await names({ seniority: ["director"] })).toEqual(["Ada Head", "Ben CIO", "Dee Sales"]);
    expect(await names({ seniority: ["director"], has_email: "verified" })).toEqual(["Ada Head"]);
    expect(await names({ has_email: "any" })).toHaveLength(4);
    expect(await names({ roles: ["Head of IT"] }, "ada")).toEqual(["Ada Head"]);
  });

  it("ignores what isn't a filter, and still pages and counts as before", async () => {
    expect(await names({ seniority: ["boss"], roles: "not a list", has_email: "maybe" })).toHaveLength(5);
    expect(await names(null)).toHaveLength(5);
    const old = await q<{ total: string }>({ userId: owner }, "select total from public.contact_search($1, 'northwind')", [ws]);
    expect(Number(old[0]!.total)).toBe(5);
  });

  it("is members only", async () => {
    await expect(q({ userId: outsider }, "select * from public.contact_search($1)", [ws])).rejects.toThrow(/not found/);
    await expect(q({ role: "anon" }, "select * from public.contact_search($1)", [ws])).rejects.toThrow(/permission denied/);
  });
});

describe("search_workspace for ⌘K", () => {
  const search = (who: string, term: string) => q<Hit>({ userId: who }, "select * from public.search_workspace($1, $2)", [ws, term]);

  it("finds signals, opportunities, tenders, lists and topics, only this workspace's", async () => {
    const hits = await search(owner, "freight");
    const kinds = new Set(hits.map((h) => h.kind));
    for (const k of ["company", "opportunity", "tender", "list"]) expect(kinds).toContain(k);
    expect(hits.find((h) => h.kind === "tender")).toMatchObject({ title: "Freight forwarding framework", subtitle: "Port Authority" });
    expect(hits.some((h) => h.title.includes("Rival") || h.title.includes("elsewhere"))).toBe(false);
    expect((await search(owner, "series b")).find((h) => h.kind === "signal")).toMatchObject({ title: "Northwind raised a Series B", subtitle: "Northwind Freight" });
    expect((await search(outsider, "freight"))).toEqual([]);
  });
});

describe("search_workspace speed", () => {
  it("answers ⌘K over a few thousand records in well under the keystroke budget", async () => {
    await svc("insert into public.companies (workspace_id, name, domain) select $1, 'Company ' || g, 'c' || g || '.test' from generate_series(1, 2000) g", [ws]);
    await svc("insert into public.contacts (workspace_id, full_name, email, role) select $1, 'Person ' || g, 'p' || g || '@c.test', 'Role ' || (g % 50) from generate_series(1, 4000) g", [ws]);
    const ms: number[] = [];
    for (const term of ["company 1", "person 12", "role 7", "freight", "zzz", "company 19", "person 3"]) {
      const t = performance.now();
      await q({ userId: owner }, "select * from public.search_workspace($1, $2)", [ws, term]);
      ms.push(performance.now() - t);
    }
    ms.sort((a, b) => a - b);
    const median = ms[Math.floor(ms.length / 2)]!;
    console.log(`search_workspace over 2,000 companies and 4,000 people (PGlite): median ${median.toFixed(1)} ms, slowest ${ms.at(-1)!.toFixed(1)} ms`);
    expect(median).toBeLessThan(300);
  });
});
