// "Recently raised money" end to end: enqueue_job('funding_search') on the
// shared 'sec' queue, the worker task reading SEC Form D filings through an
// injected fetch (real filings as fixtures), the 12-hour cache, the minimum
// amount applied after it, the not-set-up state, the notification, and adding
// a result to the leads (supabase/migrations/20261130160000_funding_search.sql).
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { fundingSearchCacheKey } from "../apps/worker/src/cache-keys";
import { QUEUES } from "../apps/worker/src/crontab";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import type { JobContext } from "../apps/worker/src/tasks/context";
import { makeFundingSearch, readFundingQuery } from "../apps/worker/src/tasks/funding-search";
import { FORM_D_NOT_SET_UP, formDSearchUrl, formDXmlUrl } from "../packages/leads/src/form-d";
import { fakeFetch, fixture } from "../packages/leads/src/test-helpers";

const quiet = createLog({ level: "error", write: () => {} });
const ctx: JobContext = { log: quiet, attempts: 1, maxAttempts: 3 };
const NOW = new Date("2026-11-30T15:00:00Z");
const UA = "climbOS research hello@climbos.app";
const FILINGS = ["0002159786-26-000001", "0002159786-26-000002", "0002159786-26-000004", "0002164506-26-000001"];

const FAKE_GRAPHILE = `
  create schema graphile_worker;
  create table graphile_worker.calls (identifier text, payload json, queue_name text);
  create function graphile_worker.add_job(identifier text, payload json default null, queue_name text default null,
    run_at timestamptz default null, max_attempts int default null, job_key text default null,
    priority int default null, flags text[] default null, job_key_mode text default 'replace')
  returns void language sql as $$ insert into graphile_worker.calls values (identifier, payload, queue_name) $$;
`;

let db: PGlite;
let owner: string;
let ws: string;

beforeAll(async () => {
  db = await freshDatabase();
  await db.exec(FAKE_GRAPHILE);
  owner = await createUser(db, "o@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Acme', 'acme') as id")).rows[0].id);
});

const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const enqueue = (payload: unknown) =>
  as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.enqueue_job($1, 'funding_search', $2::jsonb) as id", [ws, JSON.stringify(payload)])).rows[0].id);
const row = (id: string) =>
  as(db, { role: "service_role" }, async (tx) => (await tx.query<{ status: string; result: any; error: string | null }>("select status, result, error from public.job_requests where id = $1", [id])).rows[0]);

function sec() {
  return fakeFetch({
    [formDSearchUrl({ state: "TX", industry: "technology", days: 30 }, NOW)]: { body: fixture("form-d/search-tx.json"), headers: { "content-type": "application/json" } },
    ...Object.fromEntries(FILINGS.map((a) => [formDXmlUrl(a.slice(0, 10), a), { body: fixture(`form-d/${a}.xml`), headers: { "content-type": "text/xml" } }])),
  });
}

describe("funding_search", () => {
  it("runs on the shared SEC queue, reads the filings once and caches them for 12 hours", async () => {
    const { fetch, calls } = sec();
    const task = makeFundingSearch({ db: workerDb(), userAgent: UA, fetch, sleep: async () => {}, now: () => NOW });

    const id = await enqueue({ state: "TX", industry: "technology", days: 30 });
    const queued = (await db.query<{ identifier: string; queue_name: string }>("select identifier, queue_name from graphile_worker.calls where identifier = 'funding_search'")).rows;
    expect(queued).toEqual([{ identifier: "funding_search", queue_name: QUEUES.sec }]);

    await task({ request_id: id, workspace_id: ws }, ctx);
    const done = await row(id);
    expect(done.status).toBe("done");
    expect(done.result).toMatchObject({
      cached: false,
      found: 1,
      query: { state: "TX", industry: "technology", days: 30, minAmount: null, label: "Technology companies in Texas, last 30 days" },
      sources: ["sec_form_d"],
      attributions: ["Source: SEC EDGAR Form D filings."],
    });
    expect(done.result.companies).toHaveLength(1);
    expect(done.result.companies[0]).toMatchObject({
      name: "Delos Meridian Corp.",
      website: null,
      source: { kind: "sec_form_d", id: "0002159786-26-000004" },
      formD: { amendment: true, filings: 3, amountSold: 55000, relatedPersons: [{ name: "Russell Owen Owen", roles: ["Executive Officer", "Director"], clarification: "President and CEO" }, {}, {}] },
    });
    const n = calls.length;
    expect(n).toBe(4);

    const cache = (await db.query<{ hours: number }>("select round(extract(epoch from expires_at - now()) / 3600) as hours from public.worker_cache where key = $1", [fundingSearchCacheKey("TX", "technology", 30)])).rows;
    expect(cache.map((c) => Number(c.hours))).toEqual([12]);

    // Same state, industry and window with a minimum amount: from the cache, filtered after it.
    const again = await enqueue({ state: "tx", industry: "technology", days: 30, min_amount: 50_000 });
    await task({ request_id: again, workspace_id: ws }, ctx);
    expect((await row(again)).result).toMatchObject({ cached: true, companies: [{ name: "Delos Meridian Corp." }] });
    const higher = await enqueue({ state: "TX", industry: "technology", days: 30, min_amount: 100_000 });
    await task({ request_id: higher, workspace_id: ws }, ctx);
    expect((await row(higher)).result).toMatchObject({ cached: true, companies: [], query: { label: "Technology companies in Texas, last 30 days, at least $100k raised" } });
    expect(calls.length).toBe(n);

    // The person who asked hears about the fresh search, with a link back to Find.
    const notes = await as(db, { role: "service_role" }, async (tx) =>
      (await tx.query<{ title: string; body: string; link: string }>("select title, body, link from public.notifications where user_id = $1 and kind = 'job.done'", [owner])).rows,
    );
    expect(notes).toEqual([{ title: "Search for companies that raised money finished", body: "1 company found", link: `/app/acme/leads?find=funding&request=${id}` }]);
  });

  it("keeps every earlier job kind", async () => {
    for (const kind of ["lead_search", "site_audit", "enrich_company", "bulk_enrich", "leads_import", "rescore_companies", "commerce_sync", "livoform_import", "openoutreach_sync", "google_sync"]) {
      await as(db, { role: "service_role" }, (tx) => tx.query("insert into public.job_requests (workspace_id, kind) values ($1, $2)", [ws, kind]));
    }
    await expect(as(db, { role: "service_role" }, (tx) => tx.query("insert into public.job_requests (workspace_id, kind) values ($1, 'mine_bitcoin')", [ws]))).rejects.toThrow(/job_requests_kind_check/);
  });

  it("fails clearly, without asking the SEC, when SEC_USER_AGENT isn't set up", async () => {
    const { fetch, calls } = sec();
    for (const userAgent of [null, "climbOS"]) {
      const task = makeFundingSearch({ db: workerDb(), userAgent, fetch, now: () => NOW });
      const id = await enqueue({ state: "CA", industry: "energy", days: 90 });
      await task({ request_id: id, workspace_id: ws }, ctx);
      expect(await row(id)).toMatchObject({ status: "failed", error: FORM_D_NOT_SET_UP });
    }
    expect(calls).toHaveLength(0);
  });

  it("refuses bad searches at once", async () => {
    const task = makeFundingSearch({ db: workerDb(), userAgent: UA, fetch: sec().fetch, now: () => NOW });
    const id = await enqueue({ state: "Narnia", industry: "technology", days: 30 });
    await task({ request_id: id, workspace_id: ws }, ctx);
    expect(await row(id)).toMatchObject({ status: "failed", error: "Pick a US state, or all states." });
    expect(() => readFundingQuery({ state: "all", industry: "crypto", days: 30 })).toThrow(/industry/);
    expect(() => readFundingQuery({ state: "all", industry: "any", days: 7 })).toThrow(/30, 90 or 180/);
    expect(() => readFundingQuery({ state: "all", industry: "any", days: 30, min_amount: -1 })).toThrow(/minimum/);
    expect(readFundingQuery({ state: "all", industry: "any", days: "180", min_amount: "2500000" })).toEqual({ state: "all", industry: "any", days: 180, minAmount: 2_500_000 });
  });

  it("adds a result to the leads like a map result, once", async () => {
    const id = await enqueue({ state: "TX", industry: "technology", days: 30 });
    await makeFundingSearch({ db: workerDb(), userAgent: UA, fetch: sec().fetch, now: () => NOW })({ request_id: id, workspace_id: ws }, ctx);
    const lead = { ...(await row(id)).result.companies[0], formD: undefined };
    const add = () => as(db, { userId: owner }, async (tx) => (await tx.query<{ n: number }>("select public.add_companies($1, $2::jsonb) as n", [ws, JSON.stringify([lead])])).rows[0].n);
    expect(await add()).toBe(1);
    expect(await add()).toBe(0);
    const saved = await as(db, { userId: owner }, async (tx) => (await tx.query<{ name: string; domain: string | null; source: any }>("select name, domain, source from public.companies where workspace_id = $1", [ws])).rows);
    expect(saved).toEqual([{ name: "Delos Meridian Corp.", domain: null, source: expect.objectContaining({ kind: "sec_form_d", id: "0002159786-26-000004", cik: "0002159786" }) }]);
  });
});
