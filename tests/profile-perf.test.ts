// Performance probe for the profile re-rank (PROFILE_PERF=1): 5,000 fixture
// companies and 15,000 signals on PGlite; a who-buys change (fit, scores,
// opportunities) and a pains change (relevance, scores, opportunities), each
// stage timed, plus profileTargets and signalRelevance per call. Skipped in
// the normal run; numbers go in docs/intelligence-reference.md section 10.
import { appendFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { as, createUser, freshDatabase } from "./db";
import { createDatabase, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { makeProfileRerank } from "../apps/worker/src/tasks/business-profile-rerank";
import { profileTargets, signalRelevance } from "../packages/leads/src/business-profile";

const ON = !!process.env.PROFILE_PERF;
const COMPANIES = Number(process.env.PROFILE_PERF_COMPANIES ?? 5000);
/** Vitest hides a passing test's console: PROFILE_PERF=<file> appends the lines there. */
const say = (...a: unknown[]) => {
  console.log(...a);
  if (process.env.PROFILE_PERF && process.env.PROFILE_PERF !== "1") appendFileSync(process.env.PROFILE_PERF, `${a.join(" ")}\n`);
};

describe.skipIf(!ON)("profile re-rank performance", () => {
  it("re-ranks 5,000 companies and 15,000 signals", async () => {
    const db = await freshDatabase();
    const owner = await createUser(db, "fixture-perf@example.test");
    const ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Fixture Perf', 'fixture-perf') as id")).rows[0]!.id);
    const svc = (sql: string, p: unknown[] = []) => as(db, { role: "service_role" }, (tx) => tx.query(sql, p));
    const cats = ["Logistics", "Trucking company", "Bakery", "Dentist", "Software company", "Casino", "Hotel", "Plumber"];
    await svc(
      `insert into public.companies (workspace_id, name, category, address, country, website, email, facts)
       select $1, 'Fixture ' || g, ($2::text[])[1 + g % 8], 'Toronto, ON', case when g % 3 = 0 then 'Canada' else 'UK' end,
         'https://fixture-' || g || '.example.test', 'hi@fixture-' || g || '.example.test', jsonb_build_object('employees', jsonb_build_object('count', 10 + (g % 400)))
       from generate_series(1, $3::int) g`,
      [ws, cats, COMPANIES],
    );
    const texts = ["is hiring a dispatcher", "still plans routes on spreadsheets", "wins an award", "opens a new depot", "is hiring a pastry chef"];
    await svc(
      `insert into public.company_signals (workspace_id, company_id, kind, title, source, source_url, event_at, relevance)
       select $1, c.id, case when k % 5 in (0, 4) then 'hiring' when k % 5 = 3 then 'expansion' else 'news' end, c.name || ' ' || ($2::text[])[1 + k % 5], 'fixture', 'https://news.example.test/' || c.id || '/' || k, now() - (k || ' days')::interval, 0
       from public.companies c cross join generate_series(0, 2) k where c.workspace_id = $1`,
      [ws, texts],
    );
    const workerDb = createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
    const ctx = { log: createLog({ level: "error", write: () => {} }), attempts: 1, maxAttempts: 1 };
    const save = (fields: Record<string, unknown>) => as(db, { userId: owner }, (tx) => tx.query("select public.save_business_profile($1, $2::jsonb)", [ws, JSON.stringify(fields)]));
    const run = async (label: string) => {
      const id = (await svc("select id from public.job_requests where workspace_id = $1 and kind = 'profile_rerank' and status = 'queued' order by created_at desc limit 1", [ws])).rows[0] as { id: string };
      let t = Date.now() + 60_000;
      const started = performance.now();
      await makeProfileRerank({ db: workerDb, intel: {}, now: () => t, sleep: async (ms) => void (t += ms) })({ request_id: id.id, workspace_id: ws }, ctx);
      const r = (await svc("select result from public.job_requests where id = $1", [id.id])).rows[0] as { result: { stages: { stage: string; rows: number; changed: number; ms: number }[] } };
      say(label, `${Math.round(performance.now() - started)} ms total`, r.result.stages.map((s) => `${s.stage} ${s.rows} rows ${s.changed} changed ${s.ms} ms`).join(" | "));
      return r.result.stages;
    };
    await save({ "icp.industries": ["Logistics", "Trucking"], "icp.countries": ["Canada"], pains: ["spreadsheets"], triggers: [{ kind: "hiring", words: ["dispatcher"] }], "exclusions.industries": ["Casino"] });
    const first = await run("first (all stages)");
    expect(first.map((s) => s.stage)).toEqual(["fit", "relevance", "scores", "opportunities"]);
    await save({ pains: ["spreadsheets", "routes"] });
    expect((await run("pains changed")).map((s) => s.stage)).toEqual(["relevance", "scores", "opportunities"]);
    await save({ "icp.sizes": ["51-200", "201-500"] });
    expect((await run("who buys changed")).map((s) => s.stage)).toEqual(["fit", "scores", "opportunities"]);

    const p = { icp: { industries: ["Logistics"], countries: ["Canada"] }, pains: ["spreadsheets", "routes"], triggers: [{ kind: "hiring", words: ["dispatcher"] }] };
    let t0 = performance.now();
    for (let i = 0; i < 1000; i++) profileTargets({ profile: p });
    const targetsMs = (performance.now() - t0) / 1000;
    const t = profileTargets({ profile: p });
    t0 = performance.now();
    for (let i = 0; i < 10_000; i++) signalRelevance(t, { id: "s", kind: "hiring", text: `Fixture ${i} is hiring a dispatcher to replace spreadsheets`, topicId: null }, new Map());
    const relUs = ((performance.now() - t0) / 10_000) * 1000;
    say(`profileTargets ${targetsMs.toFixed(3)} ms a call; signalRelevance ${relUs.toFixed(1)} µs a signal`);
    await db.close();
  }, 900_000);
});
