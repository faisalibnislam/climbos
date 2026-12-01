// What a bulk manual run costs climbOS itself: 500 companies (1,500 people)
// enriched with free sources only, and their buying intent checked, through
// "all matching", on PGlite in Node with every network call stubbed (so the
// numbers are climbOS's own work: planning, freshness, writes, progress,
// summaries). Prints time and memory; fails only far beyond today's figures.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import type { CompanyEnrichment } from "../packages/leads/src/people";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { makeEnrichNow, makeIntentCheckNow, type ManualRunDeps } from "../apps/worker/src/tasks/manual-run";

const N = 500;
let db: PGlite;
let ws: string;
let owner: string;
const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 3 };
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const svc = async (sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, (tx) => tx.query(sql, params));

const site = (): CompanyEnrichment => ({
  facts: { url: "https://fixture.example.test/", title: "Fixture", description: null, emails: [], phones: [], socials: [], people: [], tech: [], contactPage: null, address: null },
  pattern: null,
  companyEmail: null,
  people: [],
  log: [{ source: "website", ok: true, fields: [], confidence: 0.9, costCredits: 0, ms: 1 }],
  costCredits: 0,
});

const deps = (): ManualRunDeps => ({
  db: workerDb(),
  enrich: { paidCostCredits: 0, enrich: async () => site() },
  verifyEmail: async () => async () => ({ status: "valid", source: "reacher", check: { source: "reacher" } }),
  finders: async () => [],
  firmographics: async () => null,
  searchService: async () => null,
  intentWatch: { secUserAgent: null, companiesHouseKey: async () => null, searchKeys: async () => ({}), detect: { news: async () => ({ signals: [] }), npi: async () => ({ signals: [] }) }, gaps: {} },
  watch: { snapshot: async () => ({ pages: [], boards: [], home: null }) as never },
  infra: { home: async () => null },
  gapMs: 0,
  saveEveryMs: 2000,
});

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "fixture-perf@example.test");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Fixture Perf', 'fixture-perf') as id")).rows[0]!.id);
  await svc(
    `insert into public.companies (workspace_id, name, domain, website)
     select $1, 'Fixture Co ' || g, 'fixture-' || g || '.example.test', 'https://fixture-' || g || '.example.test' from generate_series(1, $2) g`,
    [ws, N],
  );
  await svc(
    `insert into public.contacts (workspace_id, company_id, full_name, first_name, last_name, email, email_status, email_checked_at)
     select c.workspace_id, c.id, 'Fixture Person ' || k, 'Fixture', 'Person' || k, case when k = 1 then 'p' || k || '@' || c.domain end,
       case when k = 1 then 'valid' end, case when k = 1 then now() - interval '40 days' end
     from public.companies c cross join generate_series(1, 3) k where c.workspace_id = $1`,
    [ws],
  );
}, 180_000);

async function measure(kind: "enrich_now" | "intent_check_now") {
  const id = (await as(db, { userId: owner }, (tx) => tx.query<{ id: string }>("select public.start_manual_run($1, $2, $3::jsonb) as id", [ws, kind, JSON.stringify({ filter: {} })]))).rows[0]!.id;
  global.gc?.();
  const heap0 = process.memoryUsage().heapUsed;
  const rss0 = process.memoryUsage().rss;
  let peak = heap0;
  let peakRss = rss0;
  const sample = setInterval(() => {
    const m = process.memoryUsage();
    peak = Math.max(peak, m.heapUsed);
    peakRss = Math.max(peakRss, m.rss);
  }, 20);
  const t0 = performance.now();
  await (kind === "enrich_now" ? makeEnrichNow(deps()) : makeIntentCheckNow(deps()))({ request_id: id, workspace_id: ws }, ctx);
  const ms = performance.now() - t0;
  clearInterval(sample);
  const row = (await svc("select status, result, error, octet_length(result::text) as bytes from public.job_requests where id = $1", [id])).rows[0] as { status: string; result: { totals: { targets: number; updated: number } }; error: string | null; bytes: number };
  return { ms, peakMb: (peak - heap0) / 1e6, rssMb: (peakRss - rss0) / 1e6, row };
}

describe("a bulk run of 500 companies on free sources", () => {
  it("enrich_now", async () => {
    const { ms, peakMb, rssMb, row } = await measure("enrich_now");
    console.log(`enrich_now, ${N} companies (${N * 3} people): ${(ms / 1000).toFixed(1)} s, ${(ms / N).toFixed(1)} ms a company, heap peak +${peakMb.toFixed(0)} MB, RSS peak +${rssMb.toFixed(0)} MB, result ${(row.bytes / 1024).toFixed(0)} KB`);
    expect(row.status).toBe("done");
    expect(row.result.totals.targets).toBe(N);
    expect(ms).toBeLessThan(120_000);
    // A second run finds everything fresh and does next to nothing.
    const again = await measure("enrich_now");
    console.log(`enrich_now again (all fresh): ${(again.ms / 1000).toFixed(1)} s, ${(again.ms / N).toFixed(1)} ms a company`);
    expect(again.ms).toBeLessThan(ms);
  }, 300_000);

  it("intent_check_now", async () => {
    const { ms, peakMb, rssMb, row } = await measure("intent_check_now");
    console.log(`intent_check_now, ${N} companies: ${(ms / 1000).toFixed(1)} s, ${(ms / N).toFixed(1)} ms a company, heap peak +${peakMb.toFixed(0)} MB, RSS peak +${rssMb.toFixed(0)} MB, result ${(row.bytes / 1024).toFixed(0)} KB`);
    expect(row.status).toBe("done");
    expect(row.result.totals.targets).toBe(N);
    expect(ms).toBeLessThan(180_000);
  }, 300_000);
});
