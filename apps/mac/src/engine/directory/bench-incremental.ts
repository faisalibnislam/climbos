// An import of 10,000 rows and the incremental rebuild after it, on a directory a bench run left (bench.ts):
//   npx esbuild src/engine/directory/bench-incremental.ts --bundle --platform=node --format=esm \
//     --external:@electric-sql/pglite '--external:@duckdb/*' --outfile=.bench/bench-incremental.mjs \
//     --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
//   DUCK_TRACE=1 node .bench/bench-incremental.mjs <work folder>
import { join } from "node:path";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg } from "../local-supabase/pg";
import { handleRest } from "../local-supabase/rest";
import { loadSchema } from "../local-supabase/schema";
import { openDuck } from "./duck";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { DirectoryModel } from "./merged";
import { directoryRpcOverrides } from "./rpc";
import { DirectoryStore } from "./store";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import { makeLocalDirectoryImport } from "./import";

const work = process.argv[2] ?? "/tmp/climbos-bench";
const MIGRATIONS = process.env.MIGRATIONS ?? join(process.cwd(), "..", "..", "supabase", "migrations");
const RUNS = Number(process.env.RUNS ?? 5);

async function main() {
  const pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  const schema = await loadSchema(pg.db);
  const admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('bench@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  const caller = { role: "authenticated" as const, claims: { sub: admin } };
  const duck = await openDuck({ tempDir: join(work, "directory", "tmp"), memoryLimit: process.env.MEMORY ?? "2GB", everydayLimit: process.env.EVERYDAY, threads: 8 });
  const store = new DirectoryStore(join(work, "directory"), duck);
  const model = await DirectoryModel.open(store, pg.db);
  const overrides = directoryRpcOverrides({ pg, store, model });
  const call = async (path: string, body: unknown) => (await handleRest(pg, () => schema, { method: "POST", path, query: new URLSearchParams(), headers: {}, body, ...caller }, overrides)).body;
  const ws = (await call("rpc/create_workspace", { ws_name: "Bench", ws_slug: "bench" })) as string;
  if (process.env.TEXT) {
    // TEXT=1: only the keyword index build, with DuckDB's process footprint sampled every 250 ms.
    let peak = 0;
    const timer = setInterval(() => void duck.rss().then((r) => (peak = Math.max(peak, r))), 250);
    const c = await model.connect();
    const t = Date.now();
    const docs = await duck.heavy(() => model.search.buildText(c));
    clearInterval(timer);
    c.closeSync();
    console.log(`keyword index of ${docs.toLocaleString("en-GB")} people: ${((Date.now() - t) / 1000).toFixed(2)} s, peak footprint ${(peak / 1e9).toFixed(2)} GB`);
    duck.close();
    await pg.close();
    process.exit(0);
  }
  if (process.env.FULL) {
    // FULL=1: only a full rebuild (it also folds every delta into a new version).
    const t = Date.now();
    await duck.heavy(() => model.rebuild({ mode: "full", onProgress: () => {} }));
    console.log(`full rebuild: ${((Date.now() - t) / 1000).toFixed(2)} s`);
    duck.close();
    await pg.close();
    process.exit(0);
  }
  const small = join(work, "people-small-10000.csv");
  const pv = (await call("rpc/climbos_directory_preview", { path: small })) as { headers: string[] };
  const { job_id } = (await call("rpc/climbos_directory_import_local", { name: "Small", path: small, mapping: guessDirectoryMapping(pv.headers) })) as { job_id: string };
  const task = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(work, "storage"), log: { info: () => {}, warn: console.warn }, model });
  let t = Date.now();
  await duck.heavy(() => task({ directory_job_id: job_id }, { job: { attempts: 1, max_attempts: 3 } }));
  console.log(`import of 10,000 rows into ${store.manifest.totals.people.toLocaleString("en-GB")} people: ${((Date.now() - t) / 1000).toFixed(2)} s`);
  t = Date.now();
  const r = await duck.heavy(() => model.rebuild({ onProgress: (st, d) => process.env.VERBOSE && console.log(`  [${((Date.now() - t) / 1000).toFixed(1)} s] ${st}: ${d}`) }));
  console.log(`incremental rebuild: ${((Date.now() - t) / 1000).toFixed(2)} s, ${r.mode}, ${r.remerged} people`);
  duck.close();
  await pg.close();
  process.exit(0);
}

void main();
