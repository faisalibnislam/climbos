// The Leads area in SQL (supabase/migrations/20261201020000_leads_area.sql):
// Companies and People pages keyset-paged past 1,000 rows, "select all
// matching" bulk actions, list counts, the pipeline board and totals, the
// atomic company delete and the cheap duplicates check.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let viewer: string;
let rival: string;
let outsider: string;
let ws: string;
let rivalWs: string;

type Who = { userId?: string; role?: "service_role" };
const svc: Who = { role: "service_role" };
const q = async <T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []) => (await q<T>(who, sql, params))[0]!;

type Row = { id: string; name: string; people: string; tools: string[]; k1: string; k2: string; created_at: string; total: string };
const cursor = (r: Row) => JSON.stringify({ k1: r.k1, k2: r.k2, at: r.created_at, id: r.id });

/** Every page of company_search for a filter, following the keyset cursor. */
async function allPages(f: Record<string, unknown>, sort: string, lim = 100): Promise<Row[]> {
  const out: Row[] = [];
  let after: string | null = null;
  for (let i = 0; i < 100; i++) {
    const page: Row[] = await q<Row>({ userId: owner }, "select * from public.company_search($1, $2::jsonb, $3, $4::jsonb, $5)", [ws, JSON.stringify(f), sort, after, lim]);
    out.push(...page);
    if (page.length < lim) break;
    after = cursor(page.at(-1)!);
  }
  return out;
}

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  viewer = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  outsider = await createUser(db, "x@example.com");
  const newWorkspace = (userId: string, slug: string) =>
    as(db, { userId }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace($1, $1) as id", [slug])).rows[0]!.id);
  ws = await newWorkspace(owner, "acme");
  // The owner is the team's Owner; the rival an Admin on the same team, the viewer a Member, the outsider on none.
  await joinTeam(db, rival, "admin");
  rivalWs = await newWorkspace(rival, "rival");
  await q(svc, "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws, viewer]);

  // 1,500 companies: scores 0..99 with ties (and every 7th unscored), half in
  // Leeds, a third enriched, the same created_at for blocks of 10 (ties for
  // the keyset), every 5th "dentist" with a tool list.
  await q(
    svc,
    `insert into public.companies (workspace_id, name, city, category, fit_score, enriched_at, tech, created_at, intent_score)
     select $1, 'Company ' || g,
       case when g % 2 = 0 then 'Leeds' else 'York' end,
       case when g % 5 = 0 then 'dentist' else 'software' end,
       case when g % 7 = 0 then null else g % 100 end,
       case when g % 3 = 0 then now() end,
       case when g % 5 = 0 then '[{"name":"WordPress"},{"name":"Stripe"},{"name":"Hotjar"},{"name":"Intercom"}]'::jsonb else '[]'::jsonb end,
       timestamptz '2026-11-01' + ((g / 10) || ' minutes')::interval,
       case when g % 4 = 0 then (g % 100)::smallint end
     from generate_series(1, 1500) g`,
    [ws],
  );
  // People at the first 30 companies, two each, one with a checked email.
  await q(
    svc,
    `insert into public.contacts (workspace_id, company_id, full_name, email, email_status)
     select c.workspace_id, c.id, 'Person ' || c.name || ' ' || n, lower(replace(c.name, ' ', '')) || n || '@example.com', case when n = 1 then 'valid' else 'unverified' end
     from (select * from public.companies where workspace_id = $1 order by name limit 30) c, generate_series(1, 2) n`,
    [ws],
  );
  // 1,200 more people with no company, for the People pages.
  await q(svc, "insert into public.contacts (workspace_id, full_name, created_at) select $1, 'Loner ' || g, timestamptz '2026-11-01' + (g || ' seconds')::interval from generate_series(1, 1200) g", [ws]);
  await q(svc, "insert into public.companies (workspace_id, name) values ($1, 'Rival Co')", [rivalWs]);
});

describe("company_search", () => {
  it("pages through all 1,500 companies with no row twice and none missing, in score order", async () => {
    const rows = await allPages({}, "score");
    expect(rows).toHaveLength(1500);
    expect(new Set(rows.map((r) => r.id)).size).toBe(1500);
    expect(Number(rows[0]!.total)).toBe(1500);
    const keys = rows.map((r) => Number(r.k1));
    expect([...keys].sort((a, b) => b - a)).toEqual(keys);
    // Unscored companies come last.
    expect(keys.at(-1)).toBe(-1);
  });

  it("pages a filtered, intent-sorted list the same way", async () => {
    const f = { city: "leeds", category: "dent" };
    const rows = await allPages(f, "intent", 37);
    // Even g and g % 5 = 0: every 10th company.
    expect(rows).toHaveLength(150);
    expect(new Set(rows.map((r) => r.id)).size).toBe(150);
    expect(rows.every((r) => r.name.startsWith("Company "))).toBe(true);
    expect(rows[0]!.tools).toEqual(["WordPress", "Stripe", "Hotjar"]);
  });

  it("applies score, enriched, verified-email and intent filters", async () => {
    const total = async (f: Record<string, unknown>) => Number((await one<Row>({ userId: owner }, "select * from public.company_search($1, $2::jsonb)", [ws, JSON.stringify(f)])).total);
    const [{ n: scored80 }] = await q<{ n: number }>(svc, "select count(*)::int as n from public.companies where workspace_id = $1 and fit_score >= 80", [ws]);
    expect(await total({ min_score: "80" })).toBe(scored80);
    expect(await total({ enriched: "yes" })).toBe(500);
    expect(await total({ enriched: "no" })).toBe(1000);
    expect(await total({ has_email: "verified" })).toBe(30);
    const [{ n: warm }] = await q<{ n: number }>(svc, "select count(*)::int as n from public.companies where workspace_id = $1 and intent_score >= 40 and intent_score < 70", [ws]);
    expect(await total({ intent_lo: 40, intent_hi: 70 })).toBe(warm);
    // A malformed value is ignored, not an error.
    expect(await total({ min_score: "lots" })).toBe(1500);
  });

  it("counts people per company", async () => {
    const rows = await allPages({ has_email: "verified" }, "new");
    expect(rows.every((r) => Number(r.people) === 2)).toBe(true);
  });

  it("is members only", async () => {
    await expect(q({ userId: outsider }, "select * from public.company_search($1, '{}'::jsonb)", [ws])).rejects.toThrow(/not found/i);
    await expect(q({}, "select * from public.company_search($1, '{}'::jsonb)", [ws])).rejects.toThrow();
  });
});

describe("select all matching", () => {
  it("returns every matching id past 1,000 rows", async () => {
    const { ids } = await one<{ ids: string[] }>({ userId: owner }, "select public.company_ids_matching($1, $2::jsonb) as ids", [ws, JSON.stringify({ city: "York" })]);
    expect(ids).toHaveLength(750);
    expect(new Set(ids).size).toBe(750);
  });

  it("adds all 1,500 matching companies to a list in one call, and counts it", async () => {
    const r = await one<{ list_id: string; added: string; total: string }>({ userId: owner }, "select * from public.add_companies_to_list($1, 'Everyone', null, '{}'::jsonb)", [ws]);
    expect(Number(r.added)).toBe(1500);
    expect(Number(r.total)).toBe(1500);
    // Again: nothing new, and the count says so.
    const again = await one<{ added: string; total: string }>({ userId: owner }, "select * from public.add_companies_to_list($1, 'Everyone', null, '{}'::jsonb)", [ws]);
    expect([Number(again.added), Number(again.total)]).toEqual([0, 1500]);
    // The list is a page filter too.
    expect((await allPages({ list: r.list_id }, "score")).length).toBe(1500);
  });

  it("adds ticked ids only, and refuses outsiders and saved-filter names", async () => {
    const ids = (await q<{ id: string }>(svc, "select id from public.companies where workspace_id = $1 order by name limit 3", [ws])).map((r) => r.id);
    const r = await one<{ added: string }>({ userId: owner }, "select * from public.add_companies_to_list($1, 'Three', $2::uuid[])", [ws, ids]);
    expect(Number(r.added)).toBe(3);
    await expect(q({ userId: outsider }, "select * from public.add_companies_to_list($1, 'Nope', $2::uuid[])", [ws, ids])).rejects.toThrow(/not found|people on the team/i);
    await q(svc, "insert into public.lead_lists (workspace_id, name, kind, filters) values ($1, 'Leeds dentists', 'filter', '{\"city\":\"Leeds\",\"category\":\"dentist\"}')", [ws]);
    await expect(q({ userId: owner }, "select * from public.add_companies_to_list($1, 'Leeds dentists', $2::uuid[])", [ws, ids])).rejects.toThrow(/saved filter/);
    // Another workspace's company can't be slipped in.
    const [{ id: theirs }] = await q<{ id: string }>(svc, "select id from public.companies where workspace_id = $1", [rivalWs]);
    const r2 = await one<{ added: string }>({ userId: owner }, "select * from public.add_companies_to_list($1, 'Three', $2::uuid[])", [ws, [theirs]]);
    expect(Number(r2.added)).toBe(0);
  });

  it("counts hand-picked and saved-filter lists, with the app's intent ranges", async () => {
    await q(svc, "insert into public.lead_lists (workspace_id, name, kind, filters) values ($1, 'Hot ones', 'filter', '{\"intent\":\"hot\"}')", [ws]);
    const rows = await q<{ list_id: string; companies: string }>({ userId: owner }, "select * from public.lead_list_counts($1, $2::jsonb)", [ws, JSON.stringify({ hot: [70, 101] })]);
    const byName = new Map<string, number>();
    for (const r of rows) {
      const [{ name }] = await q<{ name: string }>(svc, "select name from public.lead_lists where id = $1", [r.list_id]);
      byName.set(name, Number(r.companies));
    }
    const [{ n: hot }] = await q<{ n: number }>(svc, "select count(*)::int as n from public.companies where workspace_id = $1 and intent_score >= 70", [ws]);
    expect(byName.get("Everyone")).toBe(1500);
    expect(byName.get("Three")).toBe(3);
    expect(byName.get("Leeds dentists")).toBe(150);
    expect(byName.get("Hot ones")).toBe(hot);
  });
});

describe("saved lists as filters", () => {
  const total = async (f: Record<string, unknown>) => Number((await one<Row>({ userId: owner }, "select * from public.company_search($1, $2::jsonb)", [ws, JSON.stringify(f)]))?.total ?? 0);
  const listId = async (name: string) => (await one<{ id: string }>(svc, "select id from public.lead_lists where workspace_id = $1 and name = $2", [ws, name])).id;

  it("applies a saved filter's own filters, with the address's winning", async () => {
    const leedsDentists = await listId("Leeds dentists");
    expect(await total({ saved_list: leedsDentists })).toBe(150);
    // The address says York: York dentists (odd g, g % 5 = 0).
    expect(await total({ saved_list: leedsDentists, city: "York" })).toBe(150);
    expect(await total({ saved_list: leedsDentists, min_score: "90" })).toBeLessThan(150);
  });

  it("reads a saved intent tier through the app's ranges, and a hand-picked list by its members", async () => {
    const [{ n: hot }] = await q<{ n: number }>(svc, "select count(*)::int as n from public.companies where workspace_id = $1 and intent_score >= 70", [ws]);
    expect(await total({ saved_list: await listId("Hot ones"), intent_ranges: { hot: [70, 101] } })).toBe(hot);
    expect(await total({ saved_list: await listId("Three") })).toBe(3);
  });

  it("matches nothing for a list that isn't there or is another workspace's", async () => {
    expect(await total({ saved_list: "00000000-0000-4000-8000-000000000000" })).toBe(0);
    const [{ id: theirs }] = await q<{ id: string }>(svc, "insert into public.lead_lists (workspace_id, name, kind) values ($1, 'Theirs', 'static') returning id", [rivalWs]);
    expect(await total({ saved_list: theirs })).toBe(0);
  });
});

describe("contact_search", () => {
  it("pages through all 1,260 people", async () => {
    const seen: string[] = [];
    let after: string | null = null;
    for (let i = 0; i < 20; i++) {
      const page: { id: string; k1: string; created_at: string; total: string }[] = await q({ userId: owner }, "select * from public.contact_search($1, null, 'new', $2::jsonb, 100)", [ws, after]);
      seen.push(...page.map((p) => p.id));
      if (page.length < 100) break;
      const last = page.at(-1)!;
      after = JSON.stringify({ k1: last.k1, at: last.created_at, id: last.id });
    }
    expect(seen).toHaveLength(1260);
    expect(new Set(seen).size).toBe(1260);
  });

  it("searches names, emails and company names", async () => {
    const byCompany = await q<{ company_name: string; total: string }>({ userId: owner }, "select * from public.contact_search($1, 'company 10')", [ws]);
    expect(byCompany.length).toBeGreaterThan(0);
    expect(byCompany.every((r) => r.company_name.toLowerCase().includes("company 10"))).toBe(true);
    const loners = await one<{ total: string }>({ userId: owner }, "select * from public.contact_search($1, 'loner 12')", [ws]);
    // Loner 12 and Loner 120..129 and Loner 1200.
    expect(Number(loners.total)).toBe(12);
  });
});

describe("pipeline", () => {
  beforeAll(async () => {
    // 1,500 open leads, 40 qualified, 30 won this month, 30 won a year ago.
    await q(svc, "insert into public.deals (workspace_id, title, stage, value_cents, currency, updated_at) select $1, 'Lead ' || g, 'lead', 1000, 'GBP', now() - (g || ' minutes')::interval from generate_series(1, 1500) g", [ws]);
    await q(svc, "insert into public.deals (workspace_id, title, stage, value_cents, currency) select $1, 'Qualified ' || g, 'qualified', 500, 'USD' from generate_series(1, 40) g", [ws]);
    await q(svc, "insert into public.deals (workspace_id, title, stage, value_cents, currency, closed_at) select $1, 'Won ' || g, 'won', 2000, 'GBP', now() - interval '3 days' from generate_series(1, 30) g", [ws]);
    await q(svc, "insert into public.deals (workspace_id, title, stage, value_cents, currency, closed_at, updated_at) select $1, 'Old win ' || g, 'won', 2000, 'GBP', now() - interval '400 days', now() - interval '400 days' from generate_series(1, 30) g", [ws]);
  });

  it("totals every open deal past 1,000 rows, and only recent closed ones", async () => {
    const rows = await q<{ stage: string; currency: string; deals: string; value_cents: string }>({ userId: owner }, "select * from public.pipeline_totals($1)", [ws]);
    const lead = rows.find((r) => r.stage === "lead")!;
    expect([Number(lead.deals), Number(lead.value_cents)]).toEqual([1500, 1_500_000]);
    const won = rows.find((r) => r.stage === "won")!;
    expect([Number(won.deals), Number(won.value_cents)]).toEqual([30, 60_000]);
    expect(rows.find((r) => r.stage === "qualified")?.currency).toBe("USD");
  });

  it("returns the newest cards per stage, and all of one stage when expanded", async () => {
    const cards = await q<{ stage: string; title: string }>({ userId: owner }, "select * from public.pipeline_board($1, 50)", [ws]);
    expect(cards.filter((c) => c.stage === "lead")).toHaveLength(50);
    expect(cards.filter((c) => c.stage === "lead")[0]!.title).toBe("Lead 1");
    expect(cards.filter((c) => c.stage === "qualified")).toHaveLength(40);
    expect(cards.filter((c) => c.stage === "won")).toHaveLength(30);
    expect(cards.some((c) => c.title.startsWith("Old win"))).toBe(false);
    const all = await q<{ stage: string }>({ userId: owner }, "select * from public.pipeline_board($1, 50, 90, 'lead')", [ws]);
    expect(all.filter((c) => c.stage === "lead")).toHaveLength(1500);
    await expect(q({ userId: outsider }, "select * from public.pipeline_board($1)", [ws])).rejects.toThrow(/not found/i);
  });
});

describe("delete_company", () => {
  it("erases the people, suppresses the domain and deletes the company in one call", async () => {
    const [{ id: co }] = await q<{ id: string }>(svc, "insert into public.companies (workspace_id, name, domain) values ($1, 'Gone Ltd', 'gone.example') returning id", [ws]);
    await q(svc, "insert into public.contacts (workspace_id, company_id, full_name, email) select $1, $2, 'Gone ' || g, 'gone' || g || '@gone.example' from generate_series(1, 25) g", [ws, co]);
    const [{ id: deal }] = await q<{ id: string }>(svc, "insert into public.deals (workspace_id, title, company_id) values ($1, 'Gone deal', $2) returning id", [ws, co]);
    const { n } = await one<{ n: number }>({ userId: owner }, "select public.delete_company($1, true, true) as n", [co]);
    expect(n).toBe(25);
    expect(await q(svc, "select 1 from public.companies where id = $1", [co])).toHaveLength(0);
    expect(await q(svc, "select 1 from public.contacts where company_id = $1 or email like '%@gone.example'", [co])).toHaveLength(0);
    expect(await q(svc, "select 1 from public.suppressions where workspace_id = $1 and value = 'gone.example'", [ws])).toHaveLength(1);
    // Erased addresses stay suppressed as hashes, not as addresses.
    expect(await q(svc, "select 1 from public.suppressions where workspace_id = $1 and value like 'sha256:%'", [ws])).toHaveLength(25);
    expect((await one<{ company_id: string | null }>(svc, "select company_id from public.deals where id = $1", [deal])).company_id).toBeNull();
  });

  it("keeps the people when asked, without a company", async () => {
    const [{ id: co }] = await q<{ id: string }>(svc, "insert into public.companies (workspace_id, name) values ($1, 'Keep Ltd') returning id", [ws]);
    await q(svc, "insert into public.contacts (workspace_id, company_id, full_name) values ($1, $2, 'Kept Person')", [ws, co]);
    expect((await one<{ n: number }>({ userId: owner }, "select public.delete_company($1, false, false) as n", [co])).n).toBe(0);
    expect((await one<{ company_id: string | null }>(svc, "select company_id from public.contacts where full_name = 'Kept Person'")).company_id).toBeNull();
  });

  it("is all or nothing, and refuses people who aren't on the team", async () => {
    const [{ id: co }] = await q<{ id: string }>(svc, "insert into public.companies (workspace_id, name) values ($1, 'Stays Ltd') returning id", [ws]);
    await q(svc, "insert into public.contacts (workspace_id, company_id, full_name) select $1, $2, 'Stays ' || g from generate_series(1, 3) g", [ws, co]);
    await expect(q({ userId: outsider }, "select public.delete_company($1)", [co])).rejects.toThrow(/not found/i);
    expect(await q(svc, "select 1 from public.contacts where company_id = $1", [co])).toHaveLength(3);
    // A failure part-way (here a trigger refusing the company delete) rolls the erasures back.
    await db.exec(`create function public.test_refuse() returns trigger language plpgsql as $$ begin raise exception 'refused'; end; $$;
      create trigger test_refuse before delete on public.companies for each row when (old.name = 'Stays Ltd') execute function public.test_refuse();`);
    await expect(q({ userId: owner }, "select public.delete_company($1, true, false)", [co])).rejects.toThrow(/refused/);
    expect(await q(svc, "select 1 from public.contacts where company_id = $1", [co])).toHaveLength(3);
    await db.exec("drop trigger test_refuse on public.companies; drop function public.test_refuse();");
  });
});

describe("has_duplicates", () => {
  let dupWs: string;
  let me: string;
  beforeAll(async () => {
    me = await createUser(db, "d@example.com");
    await joinTeam(db, me, "admin");
    dupWs = await as(db, { userId: me }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Dups', 'dups') as id")).rows[0]!.id);
  });

  it("says no when nothing looks the same, and yes for the same website, phone or name in one place", async () => {
    const has = async (kind: string) => (await one<{ v: boolean }>({ userId: me }, "select public.has_duplicates($1, $2) as v", [dupWs, kind])).v;
    await q(svc, "insert into public.companies (workspace_id, name, city) values ($1, 'Alpha', 'Leeds'), ($1, 'Beta', 'Leeds')", [dupWs]);
    expect(await has("companies")).toBe(false);
    await q(svc, "insert into public.companies (workspace_id, name, city) values ($1, 'Alpha Ltd', 'Leeds')", [dupWs]);
    expect(await has("companies")).toBe(true);
    // The full scan agrees.
    expect((await q({ userId: me }, "select * from public.duplicate_companies($1)", [dupWs])).length).toBeGreaterThan(0);
  });

  it("forgets a pair once it's dismissed", async () => {
    const ids = (await q<{ id: string }>(svc, "select id from public.companies where workspace_id = $1 and name like 'Alpha%'", [dupWs])).map((r) => r.id);
    await q({ userId: me }, "select public.dismiss_duplicates($1, 'companies', $2::uuid[])", [dupWs, ids]);
    expect((await one<{ v: boolean }>({ userId: me }, "select public.has_duplicates($1, 'companies') as v", [dupWs])).v).toBe(false);
  });

  it("plans the checks with hash joins (nested loops compared every company with every other)", async () => {
    const rows = await q<{ proname: string; proconfig: string[] | null }>(svc, "select proname, proconfig from pg_proc where proname in ('has_duplicates', 'duplicate_companies', 'duplicate_contacts') order by proname");
    expect(rows.map((r) => r.proname)).toEqual(["duplicate_companies", "duplicate_contacts", "has_duplicates"]);
    for (const r of rows) expect(r.proconfig).toContain("enable_nestloop=off");
  });

  it("finds people with the same name at the same company", async () => {
    const has = async () => (await one<{ v: boolean }>({ userId: me }, "select public.has_duplicates($1, 'people') as v", [dupWs])).v;
    const [{ id: co }] = await q<{ id: string }>(svc, "select id from public.companies where workspace_id = $1 and name = 'Beta'", [dupWs]);
    await q(svc, "insert into public.contacts (workspace_id, company_id, full_name, email) values ($1, $2, 'Ana Lee', 'ana@beta.example')", [dupWs, co]);
    expect(await has()).toBe(false);
    await q(svc, "insert into public.contacts (workspace_id, company_id, full_name, email) values ($1, $2, 'ana lee', 'a.lee@beta.example')", [dupWs, co]);
    expect(await has()).toBe(true);
    await expect(q({ userId: outsider }, "select public.has_duplicates($1, 'people')", [dupWs])).rejects.toThrow(/not found/i);
  });
});
