// The one-time move of the AI clean-up's values out of Postgres (ai-clean/move.ts), at scale: fills
// public.directory_clean_values the way 1.2.06 left it (VALUES rows, team sync on, so each row is also a sync log entry
// and a version), times how long 1.2.06's apply step took just to page through the applied values, then runs the move
// as the app does (a clean-up job) and the new apply step, and reports time, Postgres statements (the longest holds
// the window's database, and every page, that long), rows touched and table sizes before and after.
//
//   npx esbuild src/engine/directory/bench-ai-clean-move.ts --bundle --platform=node --format=esm \
//     --external:@electric-sql/pglite --outfile=.bench/bench-ai-clean-move.mjs \
//     --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
//   VALUES=1000000 node .bench/bench-ai-clean-move.mjs <scratch folder>

import type { PGlite } from "@electric-sql/pglite";
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg } from "../local-supabase/pg";
import { installSync } from "../sync/store";
import { makeLocalDirectoryAiClean, queueAiClean } from "./ai-clean/job";
import { queueAiCleanMove } from "./ai-clean/move";
import { openDuck } from "./duck";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { DirectoryModel } from "./merged";
import { DirectoryStore } from "./store";

const work = process.argv[2] ?? "/tmp/climbos-bench-ai-move";
const N = Number(process.env.VALUES ?? 1_000_000);
const MIGRATIONS = process.env.MIGRATIONS ?? join(process.cwd(), "..", "..", "supabase", "migrations");
const TABLES = ["public.directory_clean_values", "climbos_sync.changes", "climbos_sync.versions"];
const mb = (b: number) => `${(b / 1e6).toFixed(0)} MB`;

function timed(db: PGlite) {
  const s = { n: 0, ms: 0, max: 0, maxSql: "" };
  const note = (sql: string, t: number) => {
    const ms = performance.now() - t;
    s.n++;
    s.ms += ms;
    if (ms > s.max) (s.max = ms), (s.maxSql = sql.replace(/\s+/g, " ").slice(0, 90));
  };
  const wrap = <T extends object>(target: T): T =>
    new Proxy(target, {
      get(o, k) {
        const v = (o as Record<string | symbol, unknown>)[k];
        if (k === "query" || k === "exec")
          return async (sql: string, ...rest: unknown[]) => {
            const t = performance.now();
            try {
              return await (v as (...a: unknown[]) => Promise<unknown>).call(o, sql, ...rest);
            } finally {
              note(sql, t);
            }
          };
        if (k === "transaction") return (fn: (tx: unknown) => Promise<unknown>) => (v as (f: unknown) => Promise<unknown>).call(o, (tx: object) => fn(wrap(tx)));
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(o) : v;
      },
    });
  return { db: wrap(db), stats: s, reset: () => Object.assign(s, { n: 0, ms: 0, max: 0, maxSql: "" }) };
}

async function pgState(db: PGlite) {
  const r = await db.query<{ name: string; ins: number; upd: number; del: number; bytes: number; rows: number }>(
    `select s.schemaname || '.' || s.relname as name, s.n_tup_ins::float8 as ins, s.n_tup_upd::float8 as upd, s.n_tup_del::float8 as del,
            pg_total_relation_size(s.relid)::float8 as bytes, s.n_live_tup::float8 as rows
       from pg_stat_user_tables s where s.schemaname || '.' || s.relname = any($1::text[])`,
    [TABLES],
  );
  return Object.fromEntries(r.rows.map((x) => [x.name, x]));
}
const dirBytes = (dir: string): number => {
  let n = 0;
  for (const f of readdirSync(dir, { withFileTypes: true })) n += f.isDirectory() ? dirBytes(join(dir, f.name)) : statSync(join(dir, f.name)).size;
  return n;
};

async function main() {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  // On disk, like the app's database.
  const pg = await openLocalPg(join(work, "pg"), MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  const duck = await openDuck({ tempDir: join(work, "directory", "tmp"), memoryLimit: process.env.MEMORY ?? "2GB" });
  const store = new DirectoryStore(join(work, "directory"), duck);
  const model = await DirectoryModel.open(store, pg.db, { info: () => {}, warn: console.warn });
  const admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('bench@example.com', '{}') returning id")).rows[0]!.id;

  // 1.2.06's layout: every value a synced row (mostly places, as on the owner's Mac), plus a few hundred decisions.
  let t = Date.now();
  for (let i = 0; i < N; i += 100_000) {
    await pg.db.query(
      `insert into public.directory_clean_values (field, value_key, value, suggestion, context, cleaned_by, confidence, model, pipeline, stage, status, reason, rows_seen, run_id, batch)
       select f, 'value ' || lpad(i::text, 8, '0') || ' ' || md5(i::text), 'Value ' || i || ' ' || md5(i::text),
              case f when 'title' then '{"seniority":"head","department":"sales","region":null}'::jsonb
                     when 'place' then jsonb_build_object('city', 'City ' || (i % 5000), 'state', 'TX', 'country', 'US') else '{"industry":"software"}'::jsonb end,
              case f when 'place' then jsonb_build_object('place', jsonb_build_object('city', 'City ' || i, 'state', null, 'country', null)) else '{"examples":["Acme Inc","Beta LLC"]}'::jsonb end,
              'rule', 0.9, 'rules@1', 'r1|e5:614241f|gl:6ddaeb9|qw:-', 3, (array['auto', 'auto', 'auto', 'review', 'none'])[1 + i % 5], 'Read as a city and state', 1 + i % 9,
              '00000000-0000-4000-8000-0000000000aa', 1
         from generate_series($1::int, $2::int) i, lateral (select case when i % 10 < 7 then 'place' when i % 10 < 9 then 'title' else 'industry' end as f) x`,
      [i + 1, Math.min(N, i + 100_000)],
    );
  }
  await pg.db.query(
    `update public.directory_clean_values set status = 'accepted', decided_by = $1, decided_at = now() where value_key in (select value_key from public.directory_clean_values where status = 'review' limit 300)`,
    [admin],
  );
  // Team sync switched on afterwards: its first pass logs every existing row (a sync change and a version each), as
  // the trigger did for every write on the owner's Mac (much faster to fill this way).
  await installSync(pg.db, "bench-mac");
  await pg.db.exec("vacuum analyze public.directory_clean_values");
  await pg.db.exec("checkpoint");
  console.log(`filled ${N} values in ${((Date.now() - t) / 1000).toFixed(1)} s`);
  const s0 = await pgState(pg.db);
  console.log(`before: ${TABLES.map((n) => `${n} ${s0[n]?.rows} rows, ${mb(s0[n]?.bytes ?? 0)}`).join(" · ")} · database folder ${mb(dirBytes(join(work, "pg")))}`);

  // 1.2.06's apply step, its Postgres part only: paging through every applied value by key, 5,000 at a time.
  const tm = timed(pg.db);
  t = Date.now();
  for (const f of ["title", "company", "industry", "place"]) {
    let after = "";
    for (;;) {
      const r = await tm.db.query<{ value_key: string }>(
        `select value_key, suggestion from public.directory_clean_values
          where field = $1 and status in ('auto', 'accepted') and suggestion is not null and value_key > $2 order by value_key limit 5000`,
        [f, after],
      );
      if (r.rows.length < 5000) break;
      after = r.rows[r.rows.length - 1]!.value_key;
    }
  }
  console.log(`1.2.06 apply, reading the applied values from Postgres: ${((Date.now() - t) / 1000).toFixed(1)} s, ${tm.stats.n} statements, longest ${Math.round(tm.stats.max)} ms`);

  // The move, as the app runs it: a clean-up job queued at startup.
  const logs: string[] = [];
  const task = makeLocalDirectoryAiClean({ db: tm.db, model, log: { info: (m, meta) => logs.push(`${m} ${JSON.stringify(meta ?? {})}`), warn: (m, meta) => logs.push(`WARN ${m} ${JSON.stringify(meta ?? {})}`) } });
  const id = (await queueAiCleanMove(pg.db, { dispatch: false }))!;
  tm.reset();
  t = Date.now();
  await duck.heavy(() => task({ directory_job_id: id }, { job: { attempts: 1, max_attempts: 3 } }));
  duck.recycle();
  const moveSecs = (Date.now() - t) / 1000;
  const j = (await pg.db.query<{ status: string; error: string | null; progress: { move?: unknown; took?: unknown } }>("select status, error, progress from public.directory_jobs where id = $1", [id])).rows[0]!;
  await pg.db.exec("checkpoint");
  const s1 = await pgState(pg.db);
  console.log(
    `move job: ${j.status}${j.error ? ` (${j.error})` : ""} in ${moveSecs.toFixed(1)} s · ${tm.stats.n} statements, ${(tm.stats.ms / 1000).toFixed(1)} s in them, longest ${Math.round(tm.stats.max)} ms (${tm.stats.maxSql})`,
  );
  console.log(`  progress: ${JSON.stringify(j.progress.move)} took ${JSON.stringify(j.progress.took)}`);
  const d = (n: string, k: "ins" | "upd" | "del") => (s1[n]?.[k] ?? 0) - (s0[n]?.[k] ?? 0);
  console.log(`  rows touched: ${TABLES.map((n) => `${n} +${d(n, "ins")} ins, ${d(n, "upd")} upd, ${d(n, "del")} del`).join(" · ")}`);
  console.log(`after: ${TABLES.map((n) => `${n} ${s1[n]?.rows} rows, ${mb(s1[n]?.bytes ?? 0)}`).join(" · ")} · database folder ${mb(dirBytes(join(work, "pg")))} · cache files ${mb(dirBytes(model.clean.cache.root))}`);
  for (const l of logs.filter((x) => /vacuum|moved|phase/.test(x))) console.log(`  log: ${l}`);

  // The new apply step: decisions from Postgres, everything else from the cache with DuckDB.
  const applyId = (await queueAiClean(pg.db, { mode: "apply", dispatch: false }))!;
  tm.reset();
  t = Date.now();
  await duck.heavy(() => task({ directory_job_id: applyId }, { job: { attempts: 1, max_attempts: 3 } }));
  duck.recycle();
  console.log(`new apply step: ${((Date.now() - t) / 1000).toFixed(1)} s · ${tm.stats.n} statements, ${(tm.stats.ms / 1000).toFixed(1)} s in them, longest ${Math.round(tm.stats.max)} ms (${tm.stats.maxSql})`);
  duck.close();
  await pg.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
