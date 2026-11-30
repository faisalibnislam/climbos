// Leads fixes (supabase/migrations/20261129366000_leads_fixes.sql): deal
// history survives deletes, job notifications for the leads jobs, stuck
// enrichment runs.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let ws: string;

const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  as(db, { userId: owner }, async (tx) => (await tx.query<T>(sql, params)).rows);
const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async (sql: string, params: unknown[] = []) => (await q<{ id: string }>(sql, params))[0]!.id;

type Act = { id: string; kind: string; title: string; company_id: string | null; contact_id: string | null; deal_id: string | null };
const activities = (ids: string[]) =>
  svc<Act>("select id::text, kind, title, company_id, contact_id, deal_id from public.activities where id = any($1::bigint[]) order by id", [ids]);

/** A company with a person, a deal for both, two deal activities and the company's and person's own notes. */
async function setup(name: string, email: string) {
  const company = await one("insert into public.companies (workspace_id, name) values ($1, $2) returning id", [ws, name]);
  const contact = await one("insert into public.contacts (workspace_id, company_id, full_name, email) values ($1, $2, 'Ana Lee', $3) returning id", [ws, company, email]);
  const deal = await one("insert into public.deals (workspace_id, title, company_id, contact_id) values ($1, $2, $3, $4) returning id", [ws, name + " deal", company, contact]);
  await q("update public.deals set stage = 'qualified' where id = $1", [deal]); // adds a deal.stage activity
  const dealNote = await one(
    "insert into public.activities (workspace_id, deal_id, company_id, contact_id, kind, title, actor_id) values ($1, $2, $3, $4, 'note', 'Called, wants a quote', $5) returning id::text",
    [ws, deal, company, contact, owner],
  );
  const stage = (await svc<{ id: string }>("select id::text from public.activities where deal_id = $1 and kind = 'deal.stage'", [deal]))[0]!.id;
  const companyNote = await one(
    "insert into public.activities (workspace_id, company_id, kind, title, actor_id) values ($1, $2, 'note', 'Company note', $3) returning id::text",
    [ws, company, owner],
  );
  const contactNote = await one(
    "insert into public.activities (workspace_id, contact_id, company_id, kind, title, actor_id) values ($1, $2, $3, 'note', 'Person note', $4) returning id::text",
    [ws, contact, company, owner],
  );
  return { company, contact, deal, dealNote, stage, companyNote, contactNote };
}

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  ws = (await q<{ id: string }>("select public.create_workspace('Acme', 'acme') as id"))[0]!.id;
});

describe("deal history", () => {
  it("keeps a deal's activities when its company is deleted, and removes the company's own notes", async () => {
    const s = await setup("Smile Dental", "ana@smile.example");
    await q("delete from public.companies where id = $1", [s.company]);
    const left = await activities([s.dealNote, s.stage, s.companyNote, s.contactNote]);
    expect(left.map((a) => a.id).sort()).toEqual([s.dealNote, s.stage].sort());
    for (const a of left) expect(a).toMatchObject({ company_id: null, contact_id: s.contact, deal_id: s.deal });
    // The person stays, with no company.
    expect(await svc("select 1 from public.contacts where id = $1 and company_id is null", [s.contact])).toHaveLength(1);
  });

  it("keeps a deal's activities when a person is erased, and removes the person's own notes", async () => {
    const s = await setup("Bright Smiles", "ben@bright.example");
    await q("select public.erase_contact($1)", [s.contact]);
    const left = await activities([s.dealNote, s.stage, s.companyNote, s.contactNote]);
    expect(left.map((a) => a.id).sort()).toEqual([s.dealNote, s.stage, s.companyNote].sort());
    for (const a of left.filter((a) => a.deal_id)) expect(a).toMatchObject({ contact_id: null, company_id: s.company, deal_id: s.deal });
    expect(await svc("select 1 from public.contacts where id = $1", [s.contact])).toHaveLength(0);
  });

  it("still removes a deal's activities when the deal itself is deleted", async () => {
    const s = await setup("Gone Dental", "cy@gone.example");
    await q("delete from public.deals where id = $1", [s.deal]);
    expect(await activities([s.dealNote, s.stage])).toEqual([]);
  });
});

describe("job notifications", () => {
  type Note = { kind: string; title: string; body: string | null; link: string | null };
  const notes = () => q<Note>("select kind, title, body, link from public.notifications order by created_at, id");
  const finish = async (kind: string, payload: unknown, status: "done" | "failed", result: unknown = null, error: string | null = null) => {
    const id = (await svc<{ id: string }>(
      "insert into public.job_requests (workspace_id, kind, payload, status, requested_by) values ($1, $2, $3::jsonb, 'running', $4) returning id",
      [ws, kind, JSON.stringify(payload), owner],
    ))[0]!.id;
    await svc("update public.job_requests set status = $2, result = $3::jsonb, error = $4, finished_at = now() where id = $1", [
      id, status, result === null ? null : JSON.stringify(result), error,
    ]);
  };

  it("names the leads jobs and links to them, and skips rescoring", async () => {
    const company = await one("insert into public.companies (workspace_id, name) values ($1, 'Smile Clinic') returning id", [ws]);
    await svc("delete from public.notifications");

    await finish("enrich_company", { company_id: company, trigger: "manual" }, "done", { company_id: company, ok: true, summary: { people_found: 3 } });
    await finish("enrich_company", { company_id: "not-a-uuid" }, "failed", null, "No website to read.");
    await finish("bulk_enrich", { company_ids: [company] }, "done", { total: 4, done: 3, failed: 1, skipped: 0 });
    await finish("leads_import", { batch_id: company }, "done", { added: 12, skipped_total: 2 });
    await finish("leads_import", { batch_id: company }, "failed", null, "The file has no email column.");
    await finish("rescore_companies", {}, "done", { companies: 1, updated: 1 });

    // Notifications made in the same instant have no order (random uuid ids), so compare them as a set.
    const byTitle = (a: Note, b: Note) => a.title.localeCompare(b.title);
    expect((await notes()).sort(byTitle)).toEqual([
      { kind: "job.done", title: "Enrichment finished: Smile Clinic", body: "3 people found", link: `/app/acme/leads/companies/${company}` },
      { kind: "job.failed", title: "Enrichment failed: a company", body: "No website to read.", link: "/app/acme/leads/companies" },
      { kind: "job.done", title: "Bulk enrichment finished", body: "3 of 4 companies enriched", link: "/app/acme/leads/companies" },
      { kind: "job.done", title: "Import finished", body: "12 added, 2 skipped", link: "/app/acme/leads/import" },
      { kind: "job.failed", title: "Import failed", body: "The file has no email column.", link: "/app/acme/leads/import" },
    ].sort(byTitle));
  });
});

describe("expire_stuck_enrichment_runs", () => {
  it("fails runs running for over 30 minutes, once, and only for the service role", async () => {
    const company = await one("insert into public.companies (workspace_id, name) values ($1, 'Slow Co') returning id", [ws]);
    const run = async (ago: string, status = "running") =>
      (await svc<{ id: string }>(
        "insert into public.enrichment_runs (workspace_id, company_id, status, started_at) values ($1, $2, $3, now() - $4::interval) returning id",
        [ws, company, status, ago],
      ))[0]!.id;
    const stuck = await run("45 minutes");
    const fresh = await run("10 minutes");
    const done = await run("2 hours", "done");

    expect((await svc<{ n: number }>("select public.expire_stuck_enrichment_runs() as n"))[0]!.n).toBe(1);
    const rows = await svc<{ id: string; status: string; error: string | null; finished_at: string | null }>(
      "select id, status, error, finished_at from public.enrichment_runs where id = any($1::uuid[])",
      [[stuck, fresh, done]],
    );
    const by = new Map(rows.map((r) => [r.id, r]));
    expect(by.get(stuck)).toMatchObject({ status: "failed", error: "Stopped: took too long" });
    expect(by.get(stuck)!.finished_at).not.toBeNull();
    expect(by.get(fresh)).toMatchObject({ status: "running", error: null });
    expect(by.get(done)).toMatchObject({ status: "done", error: null });
    expect((await svc<{ n: number }>("select public.expire_stuck_enrichment_runs() as n"))[0]!.n).toBe(0);

    await expect(svc("select public.expire_stuck_enrichment_runs(interval '1 minute')")).rejects.toThrow(/at least 10 minutes/);
    await expect(q("select public.expire_stuck_enrichment_runs()")).rejects.toThrow(/permission denied/);
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select public.expire_stuck_enrichment_runs()"))).rejects.toThrow(/permission denied/);
  });
});
