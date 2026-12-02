// Phase 0 timing (docs/native-rust-plan.md section 4): an AI clean-up-like workload on PGlite and on native PostgreSQL,
// while small "page" queries run beside it, as the interface's would.
//
//   node scripts/bench-native-db.mjs [rows=1000000] [--only=native|pglite]
//
// Workload: bulk upsert of `rows` rows into a table shaped like public.directory_clean_values (AI_CLEAN_SQL), in
// batches of 2,000, then keyset paging through all of it 1,000 rows at a time. Meanwhile a page query runs every 100 ms
// (a review list and a count); its latency, counted from when it was due, shows how long a page waits behind the job. Both databases on disk, with
// climbOS's settings (native: postgres.rs settings(); PGlite: shared_buffers 32 MB as the app's engine).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { buildDir } from "./build-postgres.mjs";

const mac = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROWS = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 1_000_000);
const ONLY = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
const BATCH = 2000;
const PAGE = 1000;

const schemaTs = readFileSync(join(mac, "src/engine/directory/ai-clean/schema.ts"), "utf8");
const AI_CLEAN_SQL = schemaTs.match(/export const AI_CLEAN_SQL = `([\s\S]*?)`;/)[1];

const FIELDS = ["title", "company", "industry", "place"];
const UPSERT = `
  insert into public.directory_clean_values (field, value_key, value, context, cleaned_by, confidence, stage, status, rows_seen, run_id, batch)
  select f, k, v, jsonb_build_object('n', n), 'rule', 0.5, 1, 'review', n, null, 0
    from unnest($1::text[], $2::text[], $3::text[], $4::int[]) as t(f, k, v, n)
  on conflict (field, value_key) do update set
    value = excluded.value, rows_seen = public.directory_clean_values.rows_seen + excluded.rows_seen, updated_at = now()`;
const PAGE_SQL = "select field, value, status, confidence from public.directory_clean_values where field = 'title' and status = 'review' order by confidence desc limit 50";
const COUNT_SQL = "select count(*)::int as n from public.directory_clean_values where field = 'industry' and stage < 3";

function batch(i) {
  const f = [], k = [], v = [], n = [];
  for (let j = 0; j < BATCH && i + j < ROWS; j++) {
    const id = i + j;
    f.push(FIELDS[id % 4]);
    k.push(`value ${id} ${(id * 2654435761) % 1000003}`);
    v.push(`Value ${id} with some words like engineer manager director of operations`);
    n.push(1 + (id % 50));
  }
  return [f, k, v, n];
}

const pct = (xs, p) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]);
};

/** Runs the workload; `job` and `page` are query functions (on separate connections when the database allows). */
async function run(name, { setup, job, page }) {
  await setup(AI_CLEAN_SQL);
  const lat = [];
  let running = true;
  // A page is due every 100 ms; its time counts from when it was due, so a page stuck behind the job (PGlite runs one
  // statement at a time and blocks this thread while it does) shows the wait.
  const pager = (async () => {
    let due = performance.now();
    while (running) {
      await new Promise((r) => setTimeout(r, Math.max(0, due - performance.now())));
      await page(PAGE_SQL);
      await page(COUNT_SQL);
      const now = performance.now();
      lat.push(now - due);
      due = Math.max(due + 100, now);
    }
  })();
  const t0 = performance.now();
  for (let i = 0; i < ROWS; i += BATCH) await job(UPSERT, batch(i));
  const upsertMs = performance.now() - t0;
  const t1 = performance.now();
  let last = ["", ""];
  let pages = 0;
  for (;;) {
    const r = await job("select field, value_key, value, rows_seen from public.directory_clean_values where (field, value_key) > ($1, $2) order by field, value_key limit " + PAGE, last);
    if (!r.length) break;
    pages += 1;
    last = [r[r.length - 1].field, r[r.length - 1].value_key];
  }
  const pagingMs = performance.now() - t1;
  running = false;
  await pager;
  const out = { name, rows: ROWS, upsertSeconds: +(upsertMs / 1000).toFixed(1), rowsPerSecond: Math.round(ROWS / (upsertMs / 1000)), keysetPages: pages, pagingSeconds: +(pagingMs / 1000).toFixed(1), pageQueries: lat.length, pageP50Ms: pct(lat, 50), pageP95Ms: pct(lat, 95), pageMaxMs: pct(lat, 100) };
  console.log(JSON.stringify(out));
  return out;
}

async function native() {
  const bin = join(buildDir(), "bin");
  const dir = mkdtempSync("/tmp/climbos-bench-");
  execFileSync(join(bin, "initdb"), ["-D", join(dir, "data"), "-U", "climbos_owner", "-A", "trust", "-E", "UTF8", "--locale=C", "--locale-provider=builtin", "--builtin-locale=C.UTF-8", "--data-checksums", "--no-instructions"], { stdio: "ignore" });
  const settings = { listen_addresses: "''", max_connections: "30", shared_buffers: "64MB", work_mem: "8MB", maintenance_work_mem: "64MB", checkpoint_timeout: "5min", max_wal_size: "512MB", wal_compression: "on", default_toast_compression: "lz4", timezone: "UTC" };
  const opts = [`-k ${dir}`, ...Object.entries(settings).map(([k, v]) => `-c ${k}=${v}`)].join(" ");
  execFileSync(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-l", join(dir, "log"), "-o", opts, "-w", "start"], { stdio: "ignore" });
  const conn = () => new pg.Client({ host: dir, user: "climbos_owner", database: "postgres" });
  const a = conn();
  const b = conn();
  await a.connect();
  await b.connect();
  try {
    return await run("native", {
      setup: (sql) => a.query(sql),
      job: async (sql, params) => (await a.query(sql, params)).rows,
      page: (sql) => b.query(sql),
    });
  } finally {
    await a.end();
    await b.end();
    execFileSync(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-m", "fast", "-w", "stop"], { stdio: "ignore" });
    rmSync(dir, { recursive: true, force: true });
  }
}

async function pglite() {
  const dir = mkdtempSync(join(tmpdir(), "climbos-bench-pglite-"));
  const db = await PGlite.create(dir, { startParams: [...PGlite.defaultStartParams, "-c", "shared_buffers=32MB"] });
  try {
    return await run("pglite", {
      setup: (sql) => db.exec(sql),
      job: async (sql, params) => (await db.query(sql, params)).rows,
      // One connection: a page waits for the job's statement in progress, as in the app.
      page: (sql) => db.query(sql),
    });
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const results = [];
if (ONLY !== "pglite") results.push(await native());
if (ONLY !== "native") results.push(await pglite());
console.log(JSON.stringify(results, null, 2));
