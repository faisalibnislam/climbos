// The worker's tables and functions (supabase/migrations/20261129090000_worker.sql)
// and its tasks, run against in-memory Postgres with the real migrations.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { leadSearchCacheKey } from "../apps/worker/src/cache-keys";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import type { JobContext } from "../apps/worker/src/tasks/context";
import { makeLeadSearch } from "../apps/worker/src/tasks/lead-search";
import { makeSweepJobRequests } from "../apps/worker/src/tasks/maintenance";
import { makeSiteAudit } from "../apps/worker/src/tasks/site-audit";
import { localAudit } from "../packages/plan/src/test/fixtures";

const quiet = createLog({ level: "error", write: () => {} });
const ctx = (attempts = 1, maxAttempts = 3): JobContext => ({ log: quiet, attempts, maxAttempts });
const workerDb = (db: PGlite): Database =>
  createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));

// Stands in for Graphile Worker's schema: records add_job calls.
const FAKE_GRAPHILE = `
  create schema graphile_worker;
  create table graphile_worker.calls (identifier text, payload json, max_attempts int, job_key text);
  create function graphile_worker.add_job(identifier text, payload json default null, queue_name text default null,
    run_at timestamptz default null, max_attempts int default null, job_key text default null,
    priority int default null, flags text[] default null, job_key_mode text default 'replace')
  returns void language sql as $$
    insert into graphile_worker.calls values (identifier, payload, max_attempts, job_key)
  $$;
`;

async function setup() {
  const db = await freshDatabase();
  const owner = await createUser(db, "o@example.com");
  const viewer = await createUser(db, "v@example.com");
  const outsider = await createUser(db, "x@example.com");
  const ws = await as(db, { userId: owner }, async (tx) => {
    const { rows } = await tx.query<{ id: string }>("select public.create_workspace('Acme', 'acme') as id");
    return rows[0].id;
  });
  await as(db, { role: "service_role" }, (tx) =>
    tx.query("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws, viewer]),
  );
  return { db, owner, viewer, outsider, ws };
}

const enqueue = (db: PGlite, userId: string, ws: string, kind: string, payload: unknown) =>
  as(db, { userId }, async (tx) => {
    const { rows } = await tx.query<{ id: string }>("select public.enqueue_job($1, $2, $3::jsonb) as id", [
      ws,
      kind,
      JSON.stringify(payload),
    ]);
    return rows[0].id;
  });

const request = (db: PGlite, id: string) =>
  as(db, { role: "service_role" }, async (tx) => {
    const { rows } = await tx.query<{ status: string; enqueued_at: string | null; result: any; error: string | null; attempts: number }>(
      "select status, enqueued_at, result, error, attempts from public.job_requests where id = $1",
      [id],
    );
    return rows[0];
  });

describe("job requests", () => {
  let s: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => {
    s = await setup();
  });

  it("lets owners and editors enqueue, and nobody else", async () => {
    await expect(enqueue(s.db, s.viewer, s.ws, "lead_search", { category: "dentist", place: "Leeds" })).rejects.toThrow(/Only owners and editors/);
    await expect(enqueue(s.db, s.outsider, s.ws, "lead_search", { category: "dentist", place: "Leeds" })).rejects.toThrow(/Only owners and editors/);
    await expect(
      as(s.db, { role: "anon" }, (tx) => tx.query("select public.enqueue_job($1, 'lead_search', '{}')", [s.ws])),
    ).rejects.toThrow(/permission denied/);
    await expect(enqueue(s.db, s.owner, s.ws, "drop_tables", {})).rejects.toThrow(/Unknown kind/);
    await expect(enqueue(s.db, s.owner, s.ws, "lead_search", [1, 2])).rejects.toThrow(/not valid/);
  });

  it("records the request even without Graphile Worker's schema", async () => {
    const id = await enqueue(s.db, s.owner, s.ws, "lead_search", { category: "plumber", place: "York" });
    expect(await request(s.db, id)).toMatchObject({ status: "queued", enqueued_at: null });
  });

  it("shows requests to members of the workspace only", async () => {
    const seen = (userId: string) =>
      as(s.db, { userId }, async (tx) => (await tx.query("select id from public.job_requests where workspace_id = $1", [s.ws])).rows.length);
    expect(await seen(s.viewer)).toBeGreaterThan(0);
    expect(await seen(s.outsider)).toBe(0);
  });

  it("takes requests only through enqueue_job, never direct inserts", async () => {
    // Direct inserts skipped enqueue_job's checks and limits (migration 20261129320000).
    await expect(
      as(s.db, { userId: s.owner }, (tx) =>
        tx.query("insert into public.job_requests (workspace_id, kind, payload) values ($1, 'lead_search', '{}')", [s.ws]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      as(s.db, { userId: s.viewer }, (tx) =>
        tx.query("insert into public.job_requests (workspace_id, kind, payload) values ($1, 'lead_search', '{}')", [s.ws]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      as(s.db, { userId: s.owner }, (tx) =>
        tx.query("insert into public.job_requests (workspace_id, kind, status) values ($1, 'lead_search', 'done')", [s.ws]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      as(s.db, { userId: s.owner }, (tx) => tx.query("update public.job_requests set status = 'done' where workspace_id = $1", [s.ws])),
    ).rejects.toThrow(/permission denied/);
  });

  it("keeps the worker cache away from signed-in users", async () => {
    await expect(as(s.db, { userId: s.owner }, (tx) => tx.query("select * from public.worker_cache"))).rejects.toThrow(/permission denied/);
    await expect(
      as(s.db, { userId: s.owner }, (tx) => tx.query("select public.dispatch_pending_job_requests()")),
    ).rejects.toThrow(/permission denied/);
  });

  it("hands requests to Graphile Worker once its schema exists, through enqueue or the sweep", async () => {
    const before = await enqueue(s.db, s.owner, s.ws, "google_sync", { connection_id: "x" });
    await s.db.exec(FAKE_GRAPHILE);

    await makeSweepJobRequests({ db: workerDb(s.db) })({}, ctx());
    expect((await request(s.db, before)).enqueued_at).not.toBeNull();

    const audit = await enqueue(s.db, s.owner, s.ws, "site_audit", { audit_id: "00000000-0000-0000-0000-000000000000" });
    expect((await request(s.db, audit)).enqueued_at).not.toBeNull();

    const { rows } = await s.db.query<{ identifier: string; payload: any; max_attempts: number; job_key: string }>(
      "select * from graphile_worker.calls",
    );
    expect(rows.find((r) => r.job_key === `job_request:${audit}`)).toMatchObject({
      identifier: "site_audit",
      max_attempts: 1,
      payload: { request_id: audit, workspace_id: s.ws },
    });
    expect(rows.find((r) => r.job_key === `job_request:${before}`)).toMatchObject({ identifier: "google_sync", max_attempts: 3 });
    // Handed over once only.
    const again = await s.db.query<{ n: number }>("select public.dispatch_pending_job_requests() as n");
    expect(again.rows[0].n).toBe(0);
  });
});

describe("lead_search task", () => {
  let s: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => {
    s = await setup();
  });

  const found = {
    companies: [{ name: "Smile Dental", website: "https://smile.example" }] as any[],
    place: { name: "Leeds", bbox: [53.7, -1.6, 53.9, -1.4] as [number, number, number, number] },
  };

  it("builds the same cache key as the database", async () => {
    const { rows } = await s.db.query<{ k: string }>("select public.lead_search_cache_key($1, $2) as k", ["  Dentist ", "Leeds,   UK"]);
    expect(rows[0].k).toBe(leadSearchCacheKey("  Dentist ", "Leeds,   UK"));
  });

  it("fetches once, caches for 7 days, and answers later requests from the cache", async () => {
    let calls = 0;
    const task = makeLeadSearch({
      db: workerDb(s.db),
      find: async (input) => {
        calls++;
        expect(input).toEqual({ category: "dentist", place: "Leeds", limit: 60, workspaceId: expect.any(String) });
        return found;
      },
      attribution: "© OpenStreetMap contributors",
    });

    const first = await enqueue(s.db, s.owner, s.ws, "lead_search", { category: "dentist", place: "Leeds" });
    await task({ request_id: first, workspace_id: s.ws }, ctx());
    const done = await request(s.db, first);
    expect(done).toMatchObject({ status: "done", attempts: 1, error: null });
    expect(done.result).toMatchObject({
      cached: false,
      place: { name: "Leeds" },
      companies: [{ name: "Smile Dental" }],
      sources: ["openstreetmap"],
      attributions: ["© OpenStreetMap contributors"],
      attribution: "© OpenStreetMap contributors",
    });

    const { rows } = await s.db.query<{ days: number }>(
      "select round(extract(epoch from expires_at - now()) / 86400) as days from public.worker_cache",
    );
    expect(Number(rows[0].days)).toBe(7);

    // Same search, different spacing and case: answered by enqueue_job itself.
    const second = await enqueue(s.db, s.owner, s.ws, "lead_search", { category: "Dentist ", place: " leeds" });
    expect(await request(s.db, second)).toMatchObject({ status: "done", result: { cached: true } });

    // And by the task, if it gets there first.
    const third = await as(s.db, { role: "service_role" }, async (tx) => {
      const r = await tx.query<{ id: string }>(
        "insert into public.job_requests (workspace_id, kind, payload) values ($1, 'lead_search', $2) returning id",
        [s.ws, JSON.stringify({ category: "DENTIST", place: "Leeds" })],
      );
      return r.rows[0].id;
    });
    await task({ request_id: third, workspace_id: s.ws }, ctx());
    expect(await request(s.db, third)).toMatchObject({ status: "done", result: { cached: true } });
    expect(calls).toBe(1);
  });

  it("records the sources that answered and credits each", async () => {
    const task = makeLeadSearch({
      db: workerDb(s.db),
      find: async () => ({ ...found, sources: ["openstreetmap", "overture"], attributions: ["OSM credit", "Overture credit"] }),
      attribution: "unused",
    });
    const id = await enqueue(s.db, s.owner, s.ws, "lead_search", { category: "optician", place: "Ripon" });
    await task({ request_id: id, workspace_id: s.ws }, ctx());
    expect((await request(s.db, id)).result).toMatchObject({
      sources: ["openstreetmap", "overture"],
      attributions: ["OSM credit", "Overture credit"],
      attribution: "OSM credit Overture credit",
    });
  });

  it("ignores a job whose request belongs to another workspace", async () => {
    const other = await as(s.db, { userId: s.outsider }, async (tx) => {
      const { rows } = await tx.query<{ id: string }>("select public.create_workspace('Other', 'other') as id");
      return rows[0].id;
    });
    const id = await enqueue(s.db, s.owner, s.ws, "lead_search", { category: "florist", place: "Bath" });
    const task = makeLeadSearch({ db: workerDb(s.db), find: async () => found, attribution: "" });
    await task({ request_id: id, workspace_id: other }, ctx());
    expect(await request(s.db, id)).toMatchObject({ status: "queued", attempts: 0 });
  });

  it("waits for a retry on errors, fails after the last attempt, and fails bad input at once", async () => {
    const task = makeLeadSearch({
      db: workerDb(s.db),
      find: async () => {
        throw new Error("Overpass is busy");
      },
      attribution: "",
    });
    const id = await enqueue(s.db, s.owner, s.ws, "lead_search", { category: "baker", place: "Hull" });
    await expect(task({ request_id: id, workspace_id: s.ws }, ctx(1, 3))).rejects.toThrow(/busy/);
    expect(await request(s.db, id)).toMatchObject({ status: "queued", error: "Overpass is busy" });
    await expect(task({ request_id: id, workspace_id: s.ws }, ctx(3, 3))).rejects.toThrow(/busy/);
    expect(await request(s.db, id)).toMatchObject({ status: "failed", attempts: 2 });

    const bad = await enqueue(s.db, s.owner, s.ws, "lead_search", { category: "baker" });
    await task({ request_id: bad, workspace_id: s.ws }, ctx());
    expect(await request(s.db, bad)).toMatchObject({ status: "failed", error: "place is required." });
  });
});

describe("site_audit task", () => {
  let s: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => {
    s = await setup();
  });

  const startAudit = (userId: string) =>
    as(s.db, { userId }, async (tx) => {
      const { rows } = await tx.query<{ id: string }>("select public.start_site_audit($1, $2) as id", [s.ws, "https://www.brightplumbing.example/"]);
      return rows[0].id;
    });
  const auditRow = (id: string) =>
    as(s.db, { role: "service_role" }, async (tx) => {
      const a = await tx.query<{ status: string; score: number | null; error: string | null }>(
        "select status, score, error from public.site_audits where id = $1",
        [id],
      );
      const items = await tx.query("select key from public.plan_items where audit_id = $1", [id]);
      const log = await tx.query<{ actor_id: string }>(
        "select actor_id from public.audit_log where target_id = $1 and action = 'audit.finished'",
        [id],
      );
      return { ...a.rows[0], items: items.rows.length, actor: log.rows[0]?.actor_id ?? null };
    });

  it("crawls, builds the plan and stores it as the person who asked", async () => {
    const auditId = await startAudit(s.owner);
    const id = await enqueue(s.db, s.owner, s.ws, "site_audit", { audit_id: auditId });
    const task = makeSiteAudit({
      db: workerDb(s.db),
      audit: async () => localAudit as any,
      speed: async () => {
        throw new Error("no key");
      },
    });
    await task({ request_id: id, workspace_id: s.ws }, ctx(1, 1));
    const r = await request(s.db, id);
    expect(r.status).toBe("done");
    expect(r.result).toMatchObject({ auditId, score: 71 });
    const a = await auditRow(auditId);
    expect(a).toMatchObject({ status: "done", score: 71, actor: s.owner });
    expect(a.items).toBeGreaterThan(0);
  });

  it("closes the audit as failed when the crawl fails, without retrying", async () => {
    const auditId = await startAudit(s.owner);
    const id = await enqueue(s.db, s.owner, s.ws, "site_audit", { audit_id: auditId });
    const task = makeSiteAudit({
      db: workerDb(s.db),
      audit: async () => {
        throw new Error("Site blocked us");
      },
      speed: async () => null,
    });
    await task({ request_id: id, workspace_id: s.ws }, ctx(1, 1));
    expect(await request(s.db, id)).toMatchObject({ status: "failed", error: "Site blocked us" });
    expect(await auditRow(auditId)).toMatchObject({ status: "failed", error: "Site blocked us" });
  });

  it("won't store results for someone who can no longer edit, but still closes the audit", async () => {
    const editor = await createUser(s.db, "e@example.com");
    await as(s.db, { role: "service_role" }, (tx) =>
      tx.query("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')", [s.ws, editor]),
    );
    const auditId = await startAudit(editor);
    const id = await enqueue(s.db, editor, s.ws, "site_audit", { audit_id: auditId });
    await as(s.db, { role: "service_role" }, (tx) =>
      tx.query("update public.workspace_members set role = 'viewer' where workspace_id = $1 and user_id = $2", [s.ws, editor]),
    );
    const task = makeSiteAudit({ db: workerDb(s.db), audit: async () => localAudit as any, speed: async () => null });
    await task({ request_id: id, workspace_id: s.ws }, ctx(1, 1));
    expect(await request(s.db, id)).toMatchObject({ status: "failed" });
    expect(await auditRow(auditId)).toMatchObject({ status: "failed", items: 0 });
  });

  it("refuses an audit id from another workspace", async () => {
    const other = await as(s.db, { userId: s.outsider }, async (tx) => {
      const { rows } = await tx.query<{ id: string }>("select public.create_workspace('Other', 'other2') as id");
      return rows[0].id;
    });
    const foreign = await as(s.db, { userId: s.outsider }, async (tx) => {
      const { rows } = await tx.query<{ id: string }>("select public.start_site_audit($1, 'https://other.example') as id", [other]);
      return rows[0].id;
    });
    const id = await enqueue(s.db, s.owner, s.ws, "site_audit", { audit_id: foreign });
    let crawled = false;
    const task = makeSiteAudit({
      db: workerDb(s.db),
      audit: async () => {
        crawled = true;
        return localAudit as any;
      },
      speed: async () => null,
    });
    await task({ request_id: id, workspace_id: s.ws }, ctx(1, 1));
    expect(crawled).toBe(false);
    expect(await request(s.db, id)).toMatchObject({ status: "failed", error: "Audit not found." });
    expect(await auditRow(foreign)).toMatchObject({ status: "running" });
  });
});
