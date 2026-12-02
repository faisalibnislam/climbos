// The AI clean-up's load on the window's database, at scale (decided 2026-12-02, "Faster AI clean-up"): imports a
// file whose titles and places are mostly distinct (about a million values to work on, like the owner's 93M import's
// 3.1M places), runs the clean-up with the rules only, runs it again (every value already worked out), undoes a
// field and applies, and reports each step's time with what it did to Postgres: statements, the longest one (it
// holds the window's database, and so every page, that long), rows written to the clean-up's table and the sync log,
// and table sizes. Uses only what 1.2.06 had too, so the same file measures the old and the new layout.
//
//   npx esbuild src/engine/directory/bench-ai-clean-run.ts --bundle --platform=node --format=esm \
//     --external:@electric-sql/pglite --outfile=.bench/bench-ai-clean-run.mjs \
//     --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
//   ROWS=1000000 node .bench/bench-ai-clean-run.mjs <scratch folder>

import type { PGlite } from "@electric-sql/pglite";
import { createWriteStream, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg } from "../local-supabase/pg";
import { handleRest } from "../local-supabase/rest";
import { loadSchema } from "../local-supabase/schema";
import { installSync } from "../sync/store";
import { makeLocalDirectoryAiClean, queueAiClean } from "./ai-clean/job";
import { openDuck } from "./duck";
import { makeLocalDirectoryImport } from "./import";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { DirectoryModel } from "./merged";
import { directoryRpcOverrides } from "./rpc";
import { DirectoryStore } from "./store";

const work = process.argv[2] ?? "/tmp/climbos-bench-ai-run";
const ROWS = Number(process.env.ROWS ?? 1_000_000);
const MIGRATIONS = process.env.MIGRATIONS ?? join(process.cwd(), "..", "..", "supabase", "migrations");

const ODD = ["Lighthouse Keeper", "Store Associate", "Barista", "Warehouse Associate", "Line Cook", "Dispatcher", "Estimator", "Foreman", "Machinist", "Welder"];
const CITIES = ["Austin", "Denver", "Chicago", "Seattle", "Phoenix", "Portland", "Boston", "Dallas", "Miami", "Atlanta"];

const letters = (n: number) => {
  let s = "";
  for (let x = n + 1; x > 0; x = Math.floor(x / 26)) s = "bcdfghjklmnpqrstvwxzaeiouy"[x % 26]! + s;
  return s.charAt(0).toUpperCase() + s.slice(1) + "son";
};

async function writeCsv(file: string, n: number): Promise<void> {
  const out = createWriteStream(file, { highWaterMark: 4 * 1024 * 1024 });
  const write = (s: string) => (out.write(s) ? Promise.resolve() : new Promise<void>((r) => out.once("drain", () => r())));
  await write("Name,Email,Company,Website,Title,City,State,Country,Industry\n");
  let buf = "";
  for (let p = 0; p < n; p++) {
    const co = p % 50_000;
    const h = Math.imul(p + 1, 2654435761) >>> 0;
    // Titles: half are the import's (placed), half distinct odd ones the pass works on.
    const title = p % 2 ? `${ODD[h % ODD.length]!} ${["Shift", "Site", "Team", "Unit"][(h >>> 4) % 4]} ${p}` : ["CEO", "VP Sales", "Software Engineer", "HR Manager"][p % 4]!;
    // Places: half clean, half "City 12345"-style texts the pass reads (distinct).
    const [city, state, country] = p % 2 ? [`${CITIES[h % CITIES.length]!} ${10000 + p}`, "", ""] : [CITIES[p % CITIES.length]!, "TX", "US"];
    // (Names without digits: a digit in a name is a junk pattern, which isn't what this measures.)
    const name = `Pat ${letters(p)}`;
    buf += `${name},pat${p}@company${co}.com,Company ${co},company${co}.com,${title},${city},${state},${country},Software\n`;
    if (buf.length > 1_000_000) {
      await write(buf);
      buf = "";
    }
  }
  await write(buf);
  await new Promise<void>((r) => out.end(() => r()));
}

/** Times every statement the job sends to Postgres. */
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

const TABLES = ["public.directory_clean_values", "climbos_sync.changes", "climbos_sync.versions"];
async function pgState(db: PGlite) {
  const r = await db.query<{ name: string; w: number; bytes: number; live: number }>(
    `select s.schemaname || '.' || s.relname as name, (s.n_tup_ins + s.n_tup_upd + s.n_tup_del)::float8 as w, pg_total_relation_size(s.relid)::float8 as bytes, s.n_live_tup::float8 as live
       from pg_stat_user_tables s where s.schemaname || '.' || s.relname = any($1::text[])`,
    [TABLES],
  );
  return Object.fromEntries(r.rows.map((x) => [x.name, x]));
}
const mb = (b: number) => `${(b / 1e6).toFixed(0)} MB`;

async function main() {
  mkdirSync(work, { recursive: true });
  rmSync(join(work, "directory"), { recursive: true, force: true });
  const csv = join(work, `run-people-v2-${ROWS}.csv`);
  if (!existsSync(csv)) await writeCsv(csv, ROWS);
  console.log(`file: ${mb(statSync(csv).size)} (${ROWS} rows)`);
  const pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  const schema = await loadSchema(pg.db);
  const admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('bench@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  const caller = { role: "authenticated" as const, claims: { sub: admin } };
  const duck = await openDuck({ tempDir: join(work, "directory", "tmp"), memoryLimit: process.env.MEMORY ?? "2GB" });
  const store = new DirectoryStore(join(work, "directory"), duck);
  const model = await DirectoryModel.open(store, pg.db, { info: () => {}, warn: console.warn });
  // Team sync on, as on the owner's Mac: every write to a synced table is also a sync log entry.
  await installSync(pg.db, "bench-mac");
  const overrides = directoryRpcOverrides({ pg, store, model });
  const call = async (path: string, body: unknown) => (await handleRest(pg, () => schema, { method: "POST", path, query: new URLSearchParams(), headers: {}, body, ...caller }, overrides)).body;

  const pv = (await call("rpc/climbos_directory_preview", { path: csv })) as { headers: string[] };
  const { job_id } = (await call("rpc/climbos_directory_import_local", { name: "Bench", path: csv, mapping: guessDirectoryMapping(pv.headers), keep_blocked: true })) as { job_id: string };
  const t0 = Date.now();
  await duck.heavy(() => makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(work, "storage"), log: { info: () => {}, warn: console.warn }, model })({ directory_job_id: job_id }, { job: { attempts: 1, max_attempts: 3 } }));
  duck.recycle();
  console.log(`import: ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  const t = timed(pg.db);
  const logs: string[] = [];
  const task = makeLocalDirectoryAiClean({ db: t.db, model, log: { info: (m, meta) => logs.push(`${m} ${JSON.stringify(meta ?? {})}`), warn: (m, meta) => logs.push(`WARN ${m} ${JSON.stringify(meta ?? {})}`) } });
  const step = async (label: string, run: () => Promise<unknown>) => {
    const before = await pgState(pg.db);
    t.reset();
    const ts = Date.now();
    await run();
    const secs = (Date.now() - ts) / 1000;
    const after = await pgState(pg.db);
    const w = (n: string) => (after[n]?.w ?? 0) - (before[n]?.w ?? 0);
    console.log(
      `${label}: ${secs.toFixed(1)} s · Postgres: ${t.stats.n} statements, ${(t.stats.ms / 1000).toFixed(1)} s in them, longest ${Math.round(t.stats.max)} ms (${t.stats.maxSql}) · rows written: clean values ${w(TABLES[0]!)}, sync log ${w(TABLES[1]!)}, sync versions ${w(TABLES[2]!)} · sizes: ${TABLES.map((n) => `${n.split(".")[1]} ${mb(after[n]?.bytes ?? 0)}`).join(", ")}`,
    );
  };
  const runJob = async (dataset: string | null, mode: "run" | "apply") => {
    const id = mode === "apply" ? (await queueAiClean(pg.db, { mode: "apply", dispatch: false }))! : (await queueAiClean(pg.db, { dataset_id: dataset, mode: "run", dispatch: false }))!;
    await duck.heavy(() => task({ directory_job_id: id }, { job: { attempts: 1, max_attempts: 3 } }));
    duck.recycle();
    const j = (await pg.db.query<{ status: string; error: string | null; result: { fields?: Record<string, { found: number; cached: number; auto: number; review: number }> } | null }>("select status, error, result from public.directory_jobs where id = $1", [id])).rows[0]!;
    if (j.status !== "done") throw new Error(`job ${j.status}: ${j.error}`);
    return j.result;
  };
  let first: unknown;
  await step("clean-up, first run (rules only)", async () => void (first = await runJob(null, "run")));
  console.log(`  values: ${JSON.stringify((first as { fields?: unknown })?.fields)}`);
  await step("clean-up, second run (every value already worked out)", () => runJob(null, "run"));
  await step("undo the place field, then apply", async () => {
    console.log(`  undo: ${JSON.stringify(await call("rpc/climbos_directory_ai_clean_undo", { field: "place" }))}`);
    const ids = (await pg.db.query<{ id: string }>("select id from public.directory_jobs where kind = 'directory_ai_clean' and status = 'queued'")).rows;
    for (const { id } of ids) await duck.heavy(() => task({ directory_job_id: id }, { job: { attempts: 1, max_attempts: 3 } }));
  });
  await step("review list (applied places, first page)", () => call("rpc/climbos_directory_ai_clean_review", { field: "place", status: "applied", lim: 50 }));
  await step("status counts", () => call("rpc/climbos_directory_ai_clean_status", {}));
  for (const l of logs.filter((x) => /phase done|vacuum|moved/.test(x))) console.log(`  log: ${l}`);
  duck.close();
  await pg.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
