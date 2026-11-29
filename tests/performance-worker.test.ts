// The worker's leads_import and rescore_companies tasks against the real
// migrations (PGlite), running as the requester.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { makeLeadsImport } from "../apps/worker/src/tasks/leads-import";
import { makeRescoreCompanies } from "../apps/worker/src/tasks/rescore";

let db: PGlite;
let owner: string;
let viewer: string;
let ws: string;

const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 3 };
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));

const one = async <T>(userId: string, sql: string, args: unknown[] = []) => as(db, { userId }, async (tx) => (await tx.query<T>(sql, args)).rows[0]!);
const svc = async <T>(sql: string, args: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, args)).rows);
const enqueue = (userId: string, kind: string, payload: unknown) =>
  one<{ id: string }>(userId, "select public.enqueue_job($1, $2, $3::jsonb) as id", [ws, kind, JSON.stringify(payload)]).then((r) => r.id);
const request = (id: string) =>
  svc<{ status: string; result: Record<string, unknown> | null; error: string | null }>("select status, result, error from public.job_requests where id = $1", [id]).then((r) => r[0]!);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  viewer = await createUser(db, "v@example.com");
  ws = (await one<{ id: string }>(owner, "select public.create_workspace('acme', 'acme') as id")).id;
  await svc("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws, viewer]);
});

describe("leads_import", () => {
  it("imports a waiting batch as its uploader and removes it", async () => {
    const batch = (
      await one<{ id: string }>(
        owner,
        "insert into public.lead_import_batches (workspace_id, kind, data, rows_total, filename, attested, attestation_text) values ($1, 'people', $2::jsonb, 3, 'big.csv', true, $3) returning id",
        [ws, JSON.stringify([
          { full_name: "Ann", email: "ann@big.example", company: "Big", company_domain: "big.example", consent: "opted_in" },
          { full_name: "Ann again", email: "ANN@big.example" },
          { full_name: "Bea", email: "bea.big@gmail.com" },
        ]), "I have permission to contact everyone in this file."],
      )
    ).id;
    const id = await enqueue(owner, "leads_import", { batch_id: batch });
    await makeLeadsImport({ db: workerDb() })({ request_id: id, workspace_id: ws }, ctx);
    const r = await request(id);
    expect(r.status).toBe("done");
    expect(r.result).toMatchObject({ added: 2, with_consent: 1, consent_dropped: 0, free_mail_consumers: 1, skipped_total: 1 });
    expect(await svc("select id from public.lead_import_batches where id = $1", [batch])).toEqual([]);
    const rec = await svc<{ filename: string; rows_added: number; created_by: string; attested_by: string; attestation_text: string }>(
      "select filename, rows_added, created_by, attested_by, attestation_text from public.lead_imports where filename = 'big.csv'",
    );
    expect(rec).toEqual([{ filename: "big.csv", rows_added: 2, created_by: owner, attested_by: owner, attestation_text: "I have permission to contact everyone in this file." }]);
  });

  it("fails for good, and drops the file, when the uploader can no longer edit", async () => {
    const editor = await createUser(db, "e@example.com");
    await svc("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')", [ws, editor]);
    const batch = (await one<{ id: string }>(editor, "insert into public.lead_import_batches (workspace_id, kind, data) values ($1, 'companies', '[{\"name\":\"Late\"}]') returning id", [ws])).id;
    const id = await enqueue(editor, "leads_import", { batch_id: batch });
    await svc("update public.workspace_members set role = 'viewer' where workspace_id = $1 and user_id = $2", [ws, editor]);
    await makeLeadsImport({ db: workerDb() })({ request_id: id, workspace_id: ws }, ctx);
    const r = await request(id);
    expect(r.status).toBe("failed");
    expect(await svc("select id from public.lead_import_batches where id = $1", [batch])).toEqual([]);
    expect(await svc("select id from public.companies where name = 'Late'")).toEqual([]);
  });
});

describe("rescore_companies", () => {
  it("scores every company page by page and writes them back", async () => {
    await svc("insert into public.lead_settings (workspace_id, target_categories) values ($1, '{dentist}') on conflict (workspace_id) do update set target_categories = excluded.target_categories", [ws]);
    await svc(
      "insert into public.companies (workspace_id, name, category, website, phone) select $1, 'Co ' || g, case when g % 2 = 0 then 'Dentist' else 'Bakery' end, 'https://co' || g || '.example', '0113 000' from generate_series(1, 5) g",
      [ws],
    );
    const id = await enqueue(owner, "rescore_companies", {});
    await makeRescoreCompanies({ db: workerDb(), pageSize: 2 })({ request_id: id, workspace_id: ws }, ctx);
    const r = await request(id);
    expect(r.status).toBe("done");
    const total = (await svc<{ n: number }>("select count(*)::int as n from public.companies where workspace_id = $1", [ws]))[0]!.n;
    expect(r.result).toEqual({ companies: total, updated: total });
    const scores = await svc<{ category: string | null; fit_score: number }>("select category, fit_score from public.companies where workspace_id = $1 and name like 'Co %' order by name", [ws]);
    const dentist = scores.find((s) => s.category === "Dentist")!.fit_score;
    const bakery = scores.find((s) => s.category === "Bakery")!.fit_score;
    expect(dentist).toBeGreaterThan(bakery);
    expect(scores.every((s) => typeof s.fit_score === "number")).toBe(true);
  });
});
