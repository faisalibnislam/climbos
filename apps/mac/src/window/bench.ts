import type { PGlite } from "@electric-sql/pglite";
import { prepareLocalPg, type Migration } from "../engine/local-supabase/pg-core";
import { loadSchema } from "../engine/local-supabase/schema";

// The stage-3 benchmark (docs/mac-architecture-plan.md, risk "PGlite in a
// webview performs differently from Node"): the same workload on PGlite in
// Node and in the app's background window, with each way of keeping the files.
// Run in the app with CLIMBOS_PGLITE_BENCH=1 (results in <data>/bench-window.json)
// and in Node with `node scripts/bench-pglite.mjs`.

export type BenchResult = {
  name: string;
  /** New database: create plus all migrations. */
  firstOpenMs: number;
  /** Existing database: open, check migrations, first query. */
  reopenMs: number;
  queries: { loadSchemaMs: number; pointLookups1000Ms: number; listPage200Ms: number; aggregate20Ms: number; asCaller200Ms: number };
  writes: { import20kRowsMs: number; autocommitUpdates1000Ms: number; smallTx200Ms: number };
  error?: string;
};

const now = () => performance.now();
const round = (n: number) => Math.round(n * 10) / 10;

/**
 * Runs the workload. `open` opens (or creates) the same database each time it's
 * called; `migrations` are the app's real migrations.
 */
export async function runBench(name: string, open: () => Promise<PGlite>, migrations: Migration[], log: (m: string) => void = () => {}): Promise<BenchResult> {
  const names = migrations.map((m) => m.name);
  const sql = new Map(migrations.map((m) => [m.name, m.sql]));
  let t = now();
  let db = await open();
  const pg = await prepareLocalPg(db, names, (n) => sql.get(n)!);
  const firstOpenMs = now() - t;
  log(`${name}: first open ${round(firstOpenMs)} ms`);

  await db.exec(`
    create table public.bench_items (id serial primary key, workspace int not null, name text not null, score int not null, payload jsonb, created_at timestamptz default now());
    create index on public.bench_items (workspace, score);
  `);
  // Write-heavy job 1: an import, 20,000 rows in one transaction, 100 per statement.
  t = now();
  await db.transaction(async (tx) => {
    for (let b = 0; b < 200; b++) {
      const values: string[] = [];
      const params: unknown[] = [];
      for (let i = 0; i < 100; i++) {
        const n = b * 100 + i;
        params.push(n % 50, `item ${n}`, (n * 7919) % 1000, JSON.stringify({ n, tags: ["a", "b"], note: "x".repeat(40) }));
        const p = params.length;
        values.push(`($${p - 3}, $${p - 2}, $${p - 1}, $${p}::jsonb)`);
      }
      await tx.query(`insert into public.bench_items (workspace, name, score, payload) values ${values.join(", ")}`, params);
    }
  });
  const import20kRowsMs = now() - t;
  // Write-heavy job 2: progress updates, one statement each (each one is saved on its own).
  t = now();
  for (let i = 0; i < 1000; i++) await db.query("update public.bench_items set score = score + 1 where id = $1", [1 + ((i * 37) % 20000)]);
  const autocommitUpdates1000Ms = now() - t;
  // Write-heavy job 3: 200 small transactions of 10 inserts.
  t = now();
  for (let i = 0; i < 200; i++) {
    await db.transaction(async (tx) => {
      for (let j = 0; j < 10; j++) await tx.query("insert into public.bench_items (workspace, name, score) values ($1, $2, $3)", [i % 50, `tx ${i}.${j}`, j]);
    });
  }
  const smallTx200Ms = now() - t;
  log(`${name}: writes ${round(import20kRowsMs)} / ${round(autocommitUpdates1000Ms)} / ${round(smallTx200Ms)} ms`);
  await pg.close();

  t = now();
  db = await open();
  const again = await prepareLocalPg(db, names, (n) => sql.get(n)!);
  await db.query("select count(*) from public.bench_items");
  const reopenMs = now() - t;
  log(`${name}: reopen ${round(reopenMs)} ms`);

  t = now();
  for (let i = 0; i < 3; i++) await loadSchema(db);
  const loadSchemaMs = (now() - t) / 3;
  t = now();
  for (let i = 0; i < 1000; i++) await db.query("select * from public.bench_items where id = $1", [1 + ((i * 13) % 20000)]);
  const pointLookups1000Ms = now() - t;
  t = now();
  for (let i = 0; i < 200; i++) await db.query("select id, name, score, payload from public.bench_items where workspace = $1 order by score desc limit 50", [i % 50]);
  const listPage200Ms = now() - t;
  t = now();
  for (let i = 0; i < 20; i++) await db.query("select workspace, count(*), avg(score) from public.bench_items group by 1 order by 1");
  const aggregate20Ms = now() - t;
  // What every data call from a page costs: a transaction as the caller, with row-level security.
  const user = (await db.query<{ id: string }>("insert into auth.users (email) values ('bench@example.com') returning id")).rows[0]!.id;
  t = now();
  for (let i = 0; i < 200; i++) await again.as("authenticated", { sub: user, role: "authenticated" }, (tx) => tx.query("select id, name from public.workspaces limit 20"));
  const asCaller200Ms = now() - t;
  await again.close();

  const r: BenchResult = {
    name,
    firstOpenMs: round(firstOpenMs),
    reopenMs: round(reopenMs),
    queries: { loadSchemaMs: round(loadSchemaMs), pointLookups1000Ms: round(pointLookups1000Ms), listPage200Ms: round(listPage200Ms), aggregate20Ms: round(aggregate20Ms), asCaller200Ms: round(asCaller200Ms) },
    writes: { import20kRowsMs: round(import20kRowsMs), autocommitUpdates1000Ms: round(autocommitUpdates1000Ms), smallTx200Ms: round(smallTx200Ms) },
  };
  log(`${name}: ${JSON.stringify(r)}`);
  return r;
}

/** Runs a variant, turning a failure into a result that says why. */
export async function tryBench(name: string, run: () => Promise<BenchResult>): Promise<BenchResult> {
  try {
    return await run();
  } catch (e) {
    const z = { loadSchemaMs: 0, pointLookups1000Ms: 0, listPage200Ms: 0, aggregate20Ms: 0, asCaller200Ms: 0 };
    return { name, firstOpenMs: 0, reopenMs: 0, queries: z, writes: { import20kRowsMs: 0, autocommitUpdates1000Ms: 0, smallTx200Ms: 0 }, error: e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e) };
  }
}
