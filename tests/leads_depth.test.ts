// Enrichment runs and log, lead settings, lists, imports, suppression-aware
// export and the enrichment job kinds (supabase/migrations/20261129140000_leads_depth.sql).
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import type { CompanyEnrichment } from "../packages/leads/src/people";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { makeBulkEnrich } from "../apps/worker/src/tasks/bulk-enrich";
import { makeEnrichCompany, type EnrichOptions } from "../apps/worker/src/tasks/enrich-company";
import { makeOpenOutreachSync } from "../apps/worker/src/tasks/openoutreach-sync";

let db: PGlite;
let owner: string;
let editor: string;
let viewer: string;
let rival: string;
let outsider: string;
let ws: string;
let rivalWs: string;
let company: string;
let rivalCompany: string;

const newWorkspace = (userId: string, slug: string) =>
  as(db, { userId }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace($1, $1) as id", [slug])).rows[0].id);

const one = async <T = Record<string, unknown>>(userId: string, sql: string, params: unknown[] = []) =>
  as(db, { userId }, async (tx) => (await tx.query<T>(sql, params)).rows[0]);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  editor = await createUser(db, "e@example.com");
  viewer = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = await newWorkspace(owner, "acme");
  // The owner is the team's Owner; the rival an Admin on the same team, the editor and viewer Members, the outsider on none.
  await joinTeam(db, rival, "admin");
  rivalWs = await newWorkspace(rival, "rival");
  await as(db, { role: "service_role" }, async (tx) => {
    await tx.query("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'viewer')", [ws, editor, viewer]);
  });
  company = (await one<{ id: string }>(owner, "insert into public.companies (workspace_id, name, domain) values ($1, 'Smile', 'smile.co.uk') returning id", [ws])).id;
  rivalCompany = (await one<{ id: string }>(rival, "insert into public.companies (workspace_id, name) values ($1, 'Theirs') returning id", [rivalWs])).id;
});

describe("enrichment runs and log", () => {
  it("records a run with each source's fields, confidence and cost, visible to members only", async () => {
    const run = await one<{ id: string }>(editor, "insert into public.enrichment_runs (workspace_id, company_id) values ($1, $2) returning id", [ws, company]);
    await as(db, { userId: editor }, (tx) =>
      tx.query(
        `insert into public.enrichment_log (workspace_id, run_id, company_id, source, ok, fields, confidence, cost_credits, paid)
         values ($1, $2, $3, 'website', true, '{email,phone}', 0.9, 0, false), ($1, $2, $3, 'bettercontact', true, '{email}', 0.9, 2, true)`,
        [ws, run.id, company],
      ),
    );
    await as(db, { userId: editor }, (tx) => tx.query("update public.enrichment_runs set status = 'done', cost_credits = 2, finished_at = now() where id = $1", [run.id]));
    const seen = await as(db, { userId: viewer }, async (tx) => (await tx.query("select source from public.enrichment_log order by id")).rows);
    expect(seen).toEqual([{ source: "website" }, { source: "bettercontact" }]);
    expect(await as(db, { userId: outsider }, async (tx) => (await tx.query("select * from public.enrichment_log")).rows.length)).toBe(0);
    expect((await one<{ n: number }>(viewer, "select public.enrichment_paid_this_month($1) as n", [ws])).n).toBe(2);
    expect((await one<{ n: number }>(outsider, "select public.enrichment_paid_this_month($1) as n", [ws])).n).toBe(0);
  });

  it("keeps outsiders from writing and stops cross-workspace links", async () => {
    await expect(
      as(db, { userId: outsider }, (tx) => tx.query("insert into public.enrichment_runs (workspace_id, company_id) values ($1, $2)", [ws, company])),
    ).rejects.toThrow(/row-level security/);
    await expect(
      as(db, { userId: rival }, (tx) => tx.query("insert into public.enrichment_runs (workspace_id, company_id) values ($1, $2)", [rivalWs, company])),
    ).rejects.toThrow(/another workspace/);
    const theirRun = await one<{ id: string }>(rival, "insert into public.enrichment_runs (workspace_id, company_id) values ($1, $2) returning id", [rivalWs, rivalCompany]);
    await expect(
      as(db, { userId: owner }, (tx) =>
        tx.query("insert into public.enrichment_log (workspace_id, run_id, source, ok) values ($1, $2, 'website', true)", [ws, theirRun.id]),
      ),
    ).rejects.toThrow(/another workspace/);
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("insert into public.enrichment_runs (workspace_id) values ($1)", [ws])),
    ).rejects.toThrow(/check constraint/);
  });

  it("stores scores with reasons and verification details", async () => {
    await as(db, { userId: editor }, async (tx) => {
      await tx.query("update public.companies set fit_score = 72, score_reasons = $2::jsonb, scored_at = now() where id = $1", [
        company,
        JSON.stringify([{ factor: "category", points: 25, max: 25, text: "Category matches" }]),
      ]);
      await tx.query(
        `insert into public.contacts (workspace_id, company_id, full_name, email, email_status, seniority, linkedin_url, email_check)
         values ($1, $2, 'Ana Lee', 'ana@smile.co.uk', 'valid', 'owner', 'https://www.linkedin.com/in/ana', '{"source":"reacher"}')`,
        [ws, company],
      );
    });
    await expect(
      as(db, { userId: editor }, (tx) => tx.query("insert into public.contacts (workspace_id, full_name, linkedin_url) values ($1, 'X', 'https://evil.example/in/x')", [ws])),
    ).rejects.toThrow(/check constraint/);
    const c = await one<{ fit_score: number }>(viewer, "select fit_score from public.companies where id = $1", [company]);
    expect(c.fit_score).toBe(72);
  });
});

describe("lead settings", () => {
  it("lets editors set score targets but only owners turn on paid lookups", async () => {
    await as(db, { userId: editor }, (tx) =>
      tx.query("insert into public.lead_settings (workspace_id, target_categories, target_locations) values ($1, '{dentist}', '{Leeds}')", [ws]),
    );
    await expect(
      as(db, { userId: editor }, (tx) => tx.query("update public.lead_settings set allow_paid_lookups = true where workspace_id = $1", [ws])),
    ).rejects.toThrow(/Only an Owner or Admin/);
    await as(db, { userId: owner }, (tx) =>
      tx.query("update public.lead_settings set allow_paid_lookups = true, monthly_paid_cap_credits = 50 where workspace_id = $1", [ws]),
    );
    await as(db, { userId: editor }, (tx) => tx.query("update public.lead_settings set target_tech = '{WordPress}' where workspace_id = $1", [ws]));
    const s = await one<{ allow_paid_lookups: boolean; target_tech: string[] }>(viewer, "select * from public.lead_settings where workspace_id = $1", [ws]);
    expect(s).toMatchObject({ allow_paid_lookups: true, target_tech: ["WordPress"] });
    await expect(
      as(db, { userId: outsider }, (tx) => tx.query("update public.lead_settings set target_tech = '{}' where workspace_id = $1 returning 1", [ws])).then((r) => r.rows.length),
    ).resolves.toBe(0);
  });
});

describe("lists", () => {
  it("saves filters and hand-picked lists, within the workspace", async () => {
    await as(db, { userId: editor }, (tx) =>
      tx.query(`insert into public.lead_lists (workspace_id, name, filters) values ($1, 'Leeds dentists', '{"city":"Leeds","min_score":60}')`, [ws]),
    );
    const picked = await one<{ id: string }>(editor, "insert into public.lead_lists (workspace_id, name, kind) values ($1, 'Call this week', 'static') returning id", [ws]);
    await as(db, { userId: editor }, (tx) => tx.query("insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $3)", [picked.id, company, ws]));
    await expect(
      as(db, { userId: rival }, (tx) => tx.query("insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $3)", [picked.id, rivalCompany, rivalWs])),
    ).rejects.toThrow(/hand-picked lists/);
    const filterList = await one<{ id: string }>(owner, "select id from public.lead_lists where kind = 'filter'");
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $3)", [filterList.id, company, ws])),
    ).rejects.toThrow(/hand-picked lists/);
    expect(await as(db, { userId: viewer }, async (tx) => (await tx.query("select * from public.lead_lists")).rows.length)).toBe(2);
    expect(await as(db, { userId: outsider }, async (tx) => (await tx.query("select * from public.lead_lists")).rows.length)).toBe(0);
  });
});

describe("imports and export", () => {
  it("records imports and leaves suppressed people out of exports", async () => {
    await as(db, { userId: editor }, async (tx) => {
      await tx.query("insert into public.lead_imports (workspace_id, kind, filename, rows_total, rows_added, rows_skipped) values ($1, 'people', 'a.csv', 3, 2, 1)", [ws]);
      await tx.query("insert into public.contacts (workspace_id, full_name, email) values ($1, 'Bo', 'bo@blocked.io'), ($1, 'Cy', 'cy@ok.io'), ($1, 'Di', 'di@ok.io'), ($1, 'No Email', null)", [ws]);
      await tx.query("insert into public.suppressions (workspace_id, value) values ($1, 'blocked.io'), ($1, 'di@ok.io')", [ws]);
    });
    const names = await as(db, { userId: viewer }, async (tx) =>
      (await tx.query<{ full_name: string }>("select full_name from public.contacts_not_suppressed($1) order by full_name", [ws])).rows.map((r) => r.full_name),
    );
    expect(names).toEqual(["Ana Lee", "Cy", "No Email"]);
    const rivalNames = await as(db, { userId: outsider }, async (tx) => (await tx.query("select * from public.contacts_not_suppressed($1)", [ws])).rows.length);
    expect(rivalNames).toBe(0);
  });
});

describe("enrichment jobs", () => {
  const enqueue = (userId: string, kind: string, payload: unknown) =>
    one<{ id: string }>(userId, "select public.enqueue_job($1, $2, $3::jsonb) as id", [ws, kind, JSON.stringify(payload)]);

  it("accepts the new kinds and still the old ones", async () => {
    for (const [kind, payload] of [
      ["enrich_company", { company_id: company }],
      ["bulk_enrich", { company_ids: [company] }],
      ["openoutreach_sync", {}],
      ["lead_search", { category: "dentist", place: "Leeds" }],
    ] as const) {
      expect((await enqueue(editor, kind, payload)).id).toMatch(/^[0-9a-f-]{36}$/);
    }
    await expect(enqueue(editor, "drop_tables", {})).rejects.toThrow(/Unknown kind/);
    await expect(enqueue(outsider, "enrich_company", { company_id: company })).rejects.toThrow(/Only people on the team/);
  });

  it("limits bulk enrichment to 150 companies", async () => {
    await expect(enqueue(editor, "bulk_enrich", { company_ids: Array.from({ length: 151 }, () => company) })).rejects.toThrow(/at most 150|not valid/);
  });
});

describe("enrichment worker tasks", () => {
  const quiet = createLog({ level: "error", write: () => {} });
  const ctx = { log: quiet, attempts: 1, maxAttempts: 3 };
  const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
  const outcome = (paidSpent = 0): CompanyEnrichment => ({
    facts: {
      url: "https://smile.co.uk/",
      title: "Smile",
      description: null,
      emails: [{ address: "hello@smile.co.uk", kind: "generic", foundOn: "https://smile.co.uk/" }],
      phones: [{ number: "+441130000000", foundOn: "https://smile.co.uk/" }],
      socials: [],
      people: [],
      tech: [{ name: "WordPress", category: "CMS" }],
      contactPage: null,
      address: null,
    },
    pattern: { pattern: "first.last", confidence: 0.8, examples: ["ana.lee@smile.co.uk"], evidence: 1, conflicts: 0 },
    companyEmail: { address: "hello@smile.co.uk", check: { email: "hello@smile.co.uk", status: "risky", reason: "", checks: { syntax: true, disposable: false, role: true, mx: true, mxHosts: [] } } },
    people: [
      {
        name: "Ana Lee", firstName: "Ana", lastName: "Lee", role: "Owner", seniority: "owner", linkedin: "https://www.linkedin.com/in/ana", foundOn: "https://smile.co.uk/team",
        email: { address: "ana.lee@smile.co.uk", status: "valid", source: "reacher", confidence: 0.95 }, phone: null,
        log: [{ source: "pattern", ok: true, fields: ["email"], confidence: 0.68, costCredits: 0, ms: 0 }, { source: "reacher", ok: true, fields: ["email", "email_status"], confidence: 0.95, costCredits: 0, ms: 9 }],
        costCredits: 0,
      },
      {
        name: "New Person", firstName: "New", lastName: "Person", role: "Nurse", seniority: "staff", linkedin: null, foundOn: "https://smile.co.uk/team",
        email: { address: "new.person@smile.co.uk", status: "valid", source: "bettercontact", confidence: 0.9 }, phone: null,
        log: paidSpent ? [{ source: "bettercontact", ok: true, fields: ["email"], confidence: 0.9, costCredits: paidSpent, ms: 9 }] : [],
        costCredits: paidSpent,
      },
    ],
    log: [{ source: "website", ok: true, fields: ["email", "phone"], confidence: 0.9, costCredits: 0, ms: 50 }],
    costCredits: paidSpent,
  });

  const enqueue = (kind: string, payload: unknown) =>
    one<{ id: string }>(editor, "select public.enqueue_job($1, $2, $3::jsonb) as id", [ws, kind, JSON.stringify(payload)]).then((r) => r.id);
  const jobRow = (id: string) => as(db, { role: "service_role" }, async (tx) => (await tx.query<{ status: string; result: any; error: string | null }>("select status, result, error from public.job_requests where id = $1", [id])).rows[0]);

  it("enrich_company writes people (consent none), the log, the run and the score; paid only within the cap", async () => {
    await as(db, { userId: owner }, (tx) => tx.query("update public.companies set website = 'https://smile.co.uk', category = 'dentist', city = 'Leeds' where id = $1", [company]));
    const seen: EnrichOptions[] = [];
    const task = makeEnrichCompany({ db: workerDb(), paidCostCredits: 1, enrich: async (_c, opts) => (seen.push(opts), outcome(opts.allowPaid ? 1 : 0)) });
    const id = await enqueue("enrich_company", { company_id: company });
    await task({ request_id: id, workspace_id: ws }, ctx);
    expect(await jobRow(id)).toMatchObject({ status: "done", result: { ok: true, summary: { people_found: 2, verified: 2, pattern: "first.last" } } });
    // Paid lookups were on (owner, cap 50) with 2 spent earlier this month: 48 left, reserved up to 15.
    expect(seen[0]).toMatchObject({ allowPaid: true, budgetCredits: 15 });

    const people = await as(db, { userId: viewer }, async (tx) =>
      (await tx.query<{ full_name: string; email: string; email_status: string; consent: string; seniority: string }>(
        "select full_name, email, email_status, consent, seniority from public.contacts where company_id = $1 order by full_name", [company])).rows);
    expect(people).toEqual([
      { full_name: "Ana Lee", email: "ana@smile.co.uk", email_status: "valid", consent: "none", seniority: "owner" },
      { full_name: "New Person", email: "new.person@smile.co.uk", email_status: "valid", consent: "none", seniority: "staff" },
    ]);
    const c = await one<{ fit_score: number; phone: string; email_pattern: any; score_reasons: unknown[] }>(viewer, "select fit_score, phone, email_pattern, score_reasons from public.companies where id = $1", [company]);
    expect(c).toMatchObject({ phone: "+441130000000", email_pattern: { pattern: "first.last" } });
    expect(c.fit_score).toBeGreaterThan(70);
    expect(c.score_reasons).toHaveLength(7);
    const log = await as(db, { userId: viewer }, async (tx) =>
      (await tx.query<{ source: string; paid: boolean; contact: string | null }>(
        `select l.source, l.paid, p.full_name as contact from public.enrichment_log l left join public.contacts p on p.id = l.contact_id
         where l.run_id = (select id from public.enrichment_runs where job_request_id = $1) order by l.id`, [id])).rows);
    expect(log).toEqual([
      { source: "website", paid: false, contact: null },
      { source: "pattern", paid: false, contact: "Ana Lee" },
      { source: "reacher", paid: false, contact: "Ana Lee" },
      { source: "bettercontact", paid: true, contact: "New Person" },
    ]);
    expect((await one<{ n: number }>(viewer, "select public.enrichment_paid_this_month($1) as n", [ws])).n).toBe(3);
  });

  it("enriches a company with no website anywhere as far as it can (website not found), and fails for another workspace's", async () => {
    const bare = (await one<{ id: string }>(owner, "insert into public.companies (workspace_id, name) values ($1, 'No Site') returning id", [ws])).id;
    const task = makeEnrichCompany({ db: workerDb(), paidCostCredits: 0, enrich: async () => outcome() });
    const a = await enqueue("enrich_company", { company_id: bare });
    await task({ request_id: a, workspace_id: ws }, ctx);
    expect(await jobRow(a)).toMatchObject({ status: "done", result: { ok: true, summary: { website_found: false }, message: expect.stringMatching(/^Website not found\./) } });
    const marked = await one<{ enriched: boolean; website: { source: string } }>(viewer, "select enriched_at is not null as enriched, enrichment->'website' as website from public.companies where id = $1", [bare]);
    expect(marked).toMatchObject({ enriched: true, website: { source: "not_found" } });
    const why = await one<{ note: string }>(viewer, "select note from public.enrichment_log where company_id = $1 and source = 'website' order by id limit 1", [bare]);
    expect(why.note).toMatch(/web search isn't set up/);
    const b = await enqueue("enrich_company", { company_id: rivalCompany });
    await task({ request_id: b, workspace_id: ws }, ctx);
    expect(await jobRow(b)).toMatchObject({ status: "failed", error: "Company not found." });
  });

  it("looks up the website of a company saved without one (an SEC Form D filer) by one web search", async () => {
    const search = { provider: "serper" as const, apiKey: "test-key" };
    const filer = (name: string) =>
      one<{ id: string }>(owner, "insert into public.companies (workspace_id, name, city, address, country, source) values ($1, $2, 'San Antonio', '715 Atlanta Ave, San Antonio, TX 78212', 'US', '{\"kind\":\"sec_form_d\",\"id\":\"0002159786-26-000004\"}') returning id", [ws, name]).then((r) => r.id);
    const asked: { name: string; city: string | null; region: string | null }[] = [];
    const seenSites: string[] = [];
    const task = makeEnrichCompany({
      db: workerDb(),
      paidCostCredits: 0,
      loadSearch: async () => search,
      findWebsite: async (c, s) => {
        asked.push(c);
        expect(s).toEqual(search);
        if (c.name === "Delos Meridian Corp.") return { website: "https://www.delosmeridian.example/", domain: "delosmeridian.example", url: "https://www.delosmeridian.example/about", confidence: 0.85 };
        if (c.name === "Smile Again") return { website: "https://smile.co.uk/", domain: "smile.co.uk", url: "https://smile.co.uk/", confidence: 0.85 };
        return null;
      },
      enrich: async (c) => (seenSites.push(c.website), outcome()),
    });

    const found = await filer("Delos Meridian Corp.");
    const a = await enqueue("enrich_company", { company_id: found });
    await task({ request_id: a, workspace_id: ws }, ctx);
    expect(await jobRow(a)).toMatchObject({ status: "done", result: { ok: true } });
    expect(asked[0]).toEqual({ name: "Delos Meridian Corp.", city: "San Antonio", region: "TX" });
    expect(seenSites).toEqual(["https://www.delosmeridian.example/"]);
    expect(await one(viewer, "select website, domain from public.companies where id = $1", [found])).toEqual({ website: "https://www.delosmeridian.example/", domain: "delosmeridian.example" });
    const log = await one<{ source: string; ok: boolean; fields: string[] }>(viewer, "select source, ok, fields from public.enrichment_log where company_id = $1 order by id limit 1", [found]);
    expect(log).toEqual({ source: "web_search", ok: true, fields: ["website"] });

    // Nothing found: enriched without a website (marked "website not found"); the search is still logged.
    const missing = await filer("Nowhere Labs LLC");
    const b = await enqueue("enrich_company", { company_id: missing });
    await task({ request_id: b, workspace_id: ws }, ctx);
    expect(await jobRow(b)).toMatchObject({ status: "done", result: { summary: { website_found: false } } });
    // The site belongs to a company already saved: a clear failure.
    const taken = await filer("Smile Again");
    const c = await enqueue("enrich_company", { company_id: taken });
    await task({ request_id: c, workspace_id: ws }, ctx);
    expect(await jobRow(c)).toMatchObject({ status: "failed", error: expect.stringMatching(/smile\.co\.uk, which is already saved as Smile/) });
    expect(await one(viewer, "select website, domain from public.companies where id = $1", [taken])).toEqual({ website: null, domain: null });
    const logged = await one<{ n: number }>(viewer, "select count(*)::int as n from public.enrichment_log where source = 'web_search' and company_id = any($1)", [[found, missing, taken]]);
    expect(logged.n).toBe(3);
  });

  it("bulk_enrich runs politely and reports each company", async () => {
    const other = (await one<{ id: string }>(owner, "insert into public.companies (workspace_id, name, domain, website) values ($1, 'Other', 'other.io', 'https://other.io') returning id", [ws])).id;
    const calls: string[] = [];
    const task = makeBulkEnrich({
      db: workerDb(),
      paidCostCredits: 0,
      gapMs: 0,
      enrich: async (c) => {
        calls.push(c.website);
        if (c.website.includes("other")) throw new Error("timed out");
        return outcome();
      },
    });
    const id = await enqueue("bulk_enrich", { company_ids: [company, other, rivalCompany] });
    await task({ request_id: id, workspace_id: ws }, ctx);
    const row = await jobRow(id);
    expect(row).toMatchObject({ status: "done", result: { total: 2, done: 1, failed: 1, skipped: 0 } });
    expect(row!.result.items.find((i: { company_id: string }) => i.company_id === other)).toMatchObject({ ok: false, error: "timed out" });
    expect(calls.sort()).toEqual(["https://other.io", "https://smile.co.uk"]);
  });

  it("openoutreach_sync explains it isn't set up", async () => {
    const id = await enqueue("openoutreach_sync", {});
    await makeOpenOutreachSync({ db: workerDb() })({ request_id: id, workspace_id: ws }, ctx);
    expect(await jobRow(id)).toMatchObject({ status: "failed", error: expect.stringMatching(/isn't set up/) });
  });
});
