// Long jobs leave a notification with what ran, how it went and what it cost, linking to the result; the run
// dialog's estimates (dry runs) leave none (supabase/migrations/20261225200000_run_notifications.sql). Find's
// directory_enrich_now is a Mac-only kind (its check constraint comes from the app), so it isn't inserted here.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let ws: string;

const service = <T>(fn: (tx: Parameters<Parameters<typeof as>[2]>[0]) => Promise<T>) => as(db, { role: "service_role" }, fn);
const mine = (kind: string) =>
  as(db, { userId: owner }, async (tx) => (await tx.query<{ title: string; body: string | null; link: string | null }>("select title, body, link from public.notifications where kind = $1 order by created_at, id", [kind])).rows);
const clear = () => service((tx) => tx.query("delete from public.notifications"));

/** A job request as the run dialog makes it, then finished the way the engine finishes it. */
async function finish(kind: string, payload: unknown, status: "done" | "failed", result: unknown, error: string | null = null) {
  const id = await service(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      "insert into public.job_requests (workspace_id, kind, payload, requested_by, status) values ($1, $2, $3::jsonb, $4, 'running') returning id",
      [ws, kind, JSON.stringify(payload), owner],
    );
    return rows[0].id;
  });
  await service((tx) => tx.query("update public.job_requests set status = $2, result = $3::jsonb, error = $4 where id = $1", [id, status, JSON.stringify(result), error]));
  return id;
}

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Acme', 'acme') as id")).rows[0].id);
});

describe("run notifications", () => {
  it("never notifies for an estimate (dry run)", async () => {
    await clear();
    await finish("enrich_now", { company_ids: ["00000000-0000-4000-8000-000000000001"], dry_run: true }, "done", { dry_run: true, message: "1 of 1 to enrich." });
    await finish("intent_check_now", { filter: {}, dry_run: true }, "done", { dry_run: true });
    expect(await mine("job.done")).toEqual([]);
  });

  it("says what ran, the outcome and the cost, and links to the page it started from", async () => {
    await clear();
    const message = "Enrichment done: 2 updated, 1 already fresh. Paid: 3 Hunter credits.";
    await finish("enrich_now", { company_ids: ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000003"], include_paid: true }, "done", { message });
    await finish("intent_check_now", { opportunity_filter: { stage: "new" } }, "done", { message: "Buying intent checked: 4 updated.", cancelled: true });
    await finish("enrich_now", { contact_ids: ["00000000-0000-4000-8000-000000000004"] }, "done", { message: "Enrichment done: 1 updated." });
    expect(await mine("job.done")).toEqual([
      { title: "Enrichment finished: 3 companies", body: message, link: "/app/acme/leads/companies" },
      { title: "Buying-intent check stopped: all matching", body: "Buying intent checked: 4 updated.", link: "/app/acme/leads/opportunities" },
      { title: "Enrichment finished: 1 person", body: "Enrichment done: 1 updated.", link: "/app/acme/leads/contacts" },
    ]);
  });

  it("gives the reason when a run fails", async () => {
    await clear();
    await finish("enrich_now", { filter: {} }, "failed", null, "This would need up to 40 Hunter credits with 10 left this month.");
    expect(await mine("job.failed")).toEqual([{ title: "Enrichment failed: all matching", body: "This would need up to 40 Hunter credits with 10 left this month.", link: "/app/acme/leads/companies" }]);
  });
});
