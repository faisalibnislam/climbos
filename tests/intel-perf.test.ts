// The intelligence engine at size (step 6 quality pass): several thousand companies with signals on
// PGlite, the database the Mac app runs. Times the hourly intel_refresh and intel_alerts passes, the
// screens' reads, and logs every statement over 80 ms (as the engine's perf trace does, CLIMBOS_PERF_TRACE).
//
// Off by default (it takes a minute or two):
//   CLIMBOS_INTEL_PERF=1 pnpm vitest run tests/intel-perf.test.ts
//   CLIMBOS_INTEL_PERF=1 CLIMBOS_INTEL_PERF_COMPANIES=8000 CLIMBOS_INTEL_PERF_OUT=/tmp/intel-perf.txt pnpm vitest run tests/intel-perf.test.ts
// Every company is a fixture.
import { writeFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { alertsForWorkspace } from "../apps/worker/src/tasks/alerts";
import { refreshWorkspace } from "../apps/worker/src/tasks/intel";
import { traceSlowStatements } from "../apps/mac/src/engine/perf-trace";
import { analyzeStale } from "../apps/mac/src/engine/analyze";

const ON = process.env.CLIMBOS_INTEL_PERF === "1";
const COMPANIES = Number(process.env.CLIMBOS_INTEL_PERF_COMPANIES ?? 5000);
const SIGNALS_PER_COMPANY = 4;
/** The Mac engine analyzes changed tables every 15 minutes (analyze.ts); CLIMBOS_INTEL_PERF_NO_ANALYZE=1 measures without. */
const ANALYZE = process.env.CLIMBOS_INTEL_PERF_NO_ANALYZE !== "1";

let db: PGlite;
let ws: string;
let owner: string;
const slow: string[] = [];
const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 1 };
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const asUser = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { userId: owner }, async (tx) => (await tx.query<T>(sql, params)).rows);
const timings: Record<string, number> = {};
const engineAnalyze = async () => {
  await db.query("select pg_stat_force_next_flush()");
  await db.query("select 1");
  return analyzeStale(db as never, { yieldEach: async () => undefined });
};
const timed = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
  const t = performance.now();
  try {
    return await fn();
  } finally {
    timings[name] = Math.round(performance.now() - t);
  }
};

const KINDS: [string, string][] = [
  ["hiring", "Hiring a payroll manager"],
  ["funding", "Raised a growth round"],
  ["expansion", "Opening a second warehouse"],
  ["tool_change", "Replaced Sage with Xero"],
  ["news", "Wins a regional award"],
  ["leadership", "Appointed a new finance director"],
  ["launch", "Launched a new product line"],
  ["mention", "Asked on Reddit for a bookkeeper"],
];

describe.skipIf(!ON)("the intelligence engine at size", () => {
  beforeAll(async () => {
    db = await freshDatabase();
    owner = await createUser(db, "fixture-perf-owner@example.test", "Perf Owner");
    ws = (await asUser<{ id: string }>("select public.create_workspace('Fixture Perf', 'fixture-perf') as id"))[0]!.id;
    await svc(
      `insert into public.workspace_offers (workspace_id, name, problems, signals) values
         ($1, 'Bookkeeping', array['month-end close', 'payroll'], array['hiring', 'funding']),
         ($1, 'Payroll', array['payroll errors'], array['hiring']),
         ($1, 'Fractional finance director', array['cash flow', 'reporting'], array['leadership', 'expansion'])`,
      [ws],
    );
    await timed("seed", async () => {
      const cats = ["Manufacturing", "Retail", "Dental", "Logistics", "Construction", "Hotel", "Accounting", "School"];
      await svc(
        `insert into public.companies (workspace_id, name, domain, city, country, category)
         select $1, 'Fixture Perf ' || g, 'fixture-perf-' || g || '.example', (array['London','Leeds','Austin','Berlin'])[1 + g % 4], 'GB', ($3::text[])[1 + g % 8]
         from generate_series(1, $2) g`,
        [ws, COMPANIES, cats],
      );
      await svc(
        `insert into public.contacts (workspace_id, company_id, full_name, email, role)
         select c.workspace_id, c.id, 'Person ' || n || ' ' || c.name, 'p' || n || '@' || c.domain, case when n = 0 then 'Finance Director' else 'Founder' end
         from public.companies c cross join generate_series(0, 1) n where c.workspace_id = $1`,
        [ws],
      );
      await svc(
        `insert into public.company_signals (workspace_id, company_id, kind, title, reason, strength, event_at, dedupe_key, source)
         select c.workspace_id, c.id, k.kind, k.title, k.title, 0.4 + (abs(hashtext(c.id::text || n)) % 60) / 100.0,
                now() - make_interval(days => abs(hashtext(c.id::text || n || 'd')) % 200), 'perf:' || c.id || ':' || n, 'website'
         from public.companies c cross join generate_series(0, $2 - 1) n
         cross join lateral (select (($3::jsonb) -> ((abs(hashtext(c.id::text || n)) % jsonb_array_length($3::jsonb))))) j(v)
         cross join lateral (select j.v ->> 0 as kind, j.v ->> 1 as title) k
         where c.workspace_id = $1`,
        [ws, SIGNALS_PER_COMPANY, JSON.stringify(KINDS)],
      );
    });
    if (ANALYZE) await timed("analyze after seeding", () => engineAnalyze());
    // From here on, statements over 80 ms are logged as the engine's perf trace does.
    traceSlowStatements(db as never, (line) => slow.push(line));
  }, 600_000);

  it("runs the hourly passes incrementally and the screens' reads quickly", async () => {
    const deps = { db: workerDb(), env: {} };
    // intel_refresh maps 2,000 signals and scores 2,000 companies a run, so a fresh workspace takes several runs.
    const runs: Record<string, unknown>[] = [];
    await timed("intel_refresh first run", async () => runs.push(await refreshWorkspace(deps, ws, ctx)));
    let n = 1;
    await timed("intel_refresh catch-up runs", async () => {
      while (n < 20) {
        const r = await refreshWorkspace(deps, ws, ctx);
        runs.push(r);
        n += 1;
        if (!r.mapped && !r.scored) break;
      }
    });
    if (ANALYZE) await timed("analyze after catching up", () => engineAnalyze());
    await timed("intel_refresh with nothing new", async () => runs.push(await refreshWorkspace(deps, ws, ctx)));
    const idle = runs.at(-1)!;
    expect(idle).toMatchObject({ mapped: 0, scored: 0 });
    // Ten companies get a new signal: the next run scores just those.
    await svc(
      "insert into public.company_signals (workspace_id, company_id, kind, title, strength, dedupe_key, source) select workspace_id, id, 'funding', 'Raised a fresh round', 0.9, 'perf-new:' || id, 'website' from public.companies where workspace_id = $1 order by id limit 10",
      [ws],
    );
    const after = await timed("intel_refresh after 10 new signals", () => refreshWorkspace(deps, ws, ctx));
    expect(after.scored).toBe(10);

    await svc("update public.intent_settings set alerts_checked_at = null where workspace_id = $1", [ws]).catch(() => undefined);
    const firstAlerts = await timed("intel_alerts first run (24 h of evidence)", () => as(db, { role: "service_role" }, (tx) => alertsForWorkspace(tx as unknown as Queryable, ws)));
    // A run reads at most 2,000 new signals; the rest come on the next runs (the cursor's overlap keeps them in reach).
    let alertRuns = 1;
    let alerted = firstAlerts.created;
    await timed("intel_alerts catch-up runs", async () => {
      for (;;) {
        const r = await as(db, { role: "service_role" }, (tx) => alertsForWorkspace(tx as unknown as Queryable, ws));
        alertRuns += 1;
        alerted += r.created;
        if (!r.created || alertRuns > 20) break;
      }
    });
    const nextAlerts = await timed("intel_alerts with nothing new", () => as(db, { role: "service_role" }, (tx) => alertsForWorkspace(tx as unknown as Queryable, ws)));
    expect(nextAlerts.created).toBe(0);

    await timed("signal_search", () => asUser("select * from public.signal_search($1, '{}', 'newest', 50, 0)", [ws]));
    await timed("signal_search strongest, category", () => asUser("select * from public.signal_search($1, '{\"category\":\"funding\"}', 'strongest', 50, 0)", [ws]));
    await timed("intent_search", () => asUser("select * from public.intent_search($1, '{}', 'intent', 50, 0)", [ws]));
    await timed("opportunity_search", () => asUser("select * from public.opportunity_search($1, '{}', 'score', 50, 0)", [ws]));
    await timed("intel_overview", () => asUser("select public.intel_overview($1)", [ws]));
    await timed("tender_search", () => asUser("select * from public.tender_search($1, '{}', 'deadline', 50, 0)", [ws]));
    await timed("site_summary", () => asUser("select public.site_summary($1, 30)", [ws]));
    await timed("company_search", () => asUser("select * from public.company_search($1, '{}', 'name', 50, null)", [ws]).catch(() => null));

    const counts = (await svc<{ signals: number; scored: number; opportunities: number }>(
      "select (select count(*)::int from public.company_signals where workspace_id = $1) as signals, (select count(*)::int from public.company_scores where workspace_id = $1) as scored, (select count(*)::int from public.opportunities where workspace_id = $1) as opportunities",
      [ws],
    ))[0]!;
    const report = [
        `intelligence at size${ANALYZE ? "" : " (never analyzed)"}: ${COMPANIES} companies, ${counts.signals} signals, ${counts.scored} scored, ${counts.opportunities} opportunities, ${alerted} alerts in ${alertRuns} alert runs`,
        `refresh runs to catch up: ${n}`,
        ...Object.entries(timings).map(([k, v]) => `  ${k}: ${v} ms`),
        `statements over 80 ms: ${slow.length}`,
        ...[...new Set(slow.map((l) => l.replace(/\d+ ms/, "N ms")))].slice(0, 30).map((l) => `  ${l} (×${slow.filter((x) => x.replace(/\d+ ms/, "N ms") === l).length}, max ${Math.max(...slow.filter((x) => x.replace(/\d+ ms/, "N ms") === l).map((x) => Number(/(\d+) ms/.exec(x)?.[1] ?? 0)))} ms)`),
      ].join("\n");
    console.log(report);
    if (process.env.CLIMBOS_INTEL_PERF_OUT) writeFileSync(process.env.CLIMBOS_INTEL_PERF_OUT, `${report}\n`);
  }, 1_200_000);
});
