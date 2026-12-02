// Directory enrichment benchmark: imports a contact CSV (CSV=<file>) through the directory_import job, then runs the
// directory_enrich job on the dataset and on the whole directory, with the free email checks, Reacher and the web
// search mocked (no network, no paid calls). Reports time and the DuckDB process's peak memory per step.
//
//   npx esbuild src/engine/directory/bench-enrich.ts --bundle --platform=node --format=esm \
//     --external:@electric-sql/pglite '--external:@duckdb/*' --outfile=.bench/bench-enrich.mjs \
//     --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
//   CSV=<file> MEMORY=512MB MAX_PEOPLE=250000 node .bench/bench-enrich.mjs <work folder>
//   (MEMORY=4GB EVERYDAY=512MB ENRICH_CAP=everyday: import under 4 GB, enrich under 512 MB)

import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import type { EmailCheck } from "@climbos/leads";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg } from "../local-supabase/pg";
import { handleRest } from "../local-supabase/rest";
import { loadSchema } from "../local-supabase/schema";
import { openDuck } from "./duck";
import { makeLocalDirectoryEnrich } from "./enrich";
import { makeLocalDirectoryImport } from "./import";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { DirectoryModel } from "./merged";
import { directoryRpcOverrides } from "./rpc";
import { DirectoryStore } from "./store";

const work = process.argv[2] ?? "/tmp/climbos-bench-enrich";
const csv = process.env.CSV!;
const MIGRATIONS = process.env.MIGRATIONS ?? join(process.cwd(), "..", "..", "supabase", "migrations");
const maxPeople = Number(process.env.MAX_PEOPLE ?? 250_000);

async function main() {
  rmSync(join(work, "directory"), { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  const schema = await loadSchema(pg.db);
  const admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('bench@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  const caller = { role: "authenticated" as const, claims: { sub: admin } };
  const duck = await openDuck({ tempDir: join(work, "directory", "tmp"), memoryLimit: process.env.MEMORY, everydayLimit: process.env.EVERYDAY, threads: process.env.THREADS ? Number(process.env.THREADS) : undefined });
  const store = new DirectoryStore(join(work, "directory"), duck);
  const model = await DirectoryModel.open(store, pg.db, { info: () => {}, warn: console.warn });
  const overrides = directoryRpcOverrides({ pg, store, model });
  const call = async (path: string, body: unknown) => {
    const r = await handleRest(pg, () => schema, { method: "POST", path, query: new URLSearchParams(), headers: {}, body, ...caller }, overrides);
    if (r.status >= 400) throw new Error(`${path}: ${JSON.stringify(r.body)}`);
    return r.body;
  };
  let peak = 0;
  const sample = setInterval(() => void duck.rss().then((r) => (peak = Math.max(peak, r))), 100);
  // ENRICH_CAP=everyday runs enrichment under the everyday cap (EVERYDAY), the import still under the heavy one.
  const step = async (label: string, fn: () => Promise<void>, heavy = true) => {
    peak = 0;
    const t = Date.now();
    await (heavy ? duck.heavy(fn) : fn());
    duck.recycle();
    console.log(`${label}: ${((Date.now() - t) / 1000).toFixed(1)} s, DuckDB process peak ${(peak / 1e9).toFixed(2)} GB`);
  };
  const job = async (id: string) =>
    (await pg.db.query<{ status: string; error: string | null; progress: Record<string, unknown> }>("select status, error, progress from public.directory_jobs where id = $1", [id])).rows[0]!;

  console.log(`DuckDB: heavy cap ${duck.memoryLimit}, searches ${duck.everydayLimit}, ${duck.threads} threads`);
  const pv = (await call("rpc/climbos_directory_preview", { path: csv })) as { headers: string[] };
  const importTask = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(work, "storage"), log: { info: () => {}, warn: console.warn }, model });
  const { job_id, dataset_id } = (await call("rpc/climbos_directory_import_local", { name: "Apollo-like", path: csv, mapping: guessDirectoryMapping(pv.headers) })) as { job_id: string; dataset_id: string };
  await step("import", () => importTask({ directory_job_id: job_id }, { job: { attempts: 1, max_attempts: 1 } }));
  const ij = await job(job_id);
  console.log(`import ${ij.status} ${ij.error ?? ""}: rows ${ij.progress.rows_read}, new ${ij.progress.inserted}, merged ${ij.progress.merged}, unusable ${ij.progress.invalid}`);

  // Free checks answer at once; no mailbox checker and no search key, as on a Mac with no keys set.
  const checkEmail = async (email: string): Promise<EmailCheck> => ({ email, status: "valid", reason: "", checks: { syntax: true, disposable: false, role: false, mx: true, mxHosts: [] } });
  const enrich = makeLocalDirectoryEnrich({ db: pg.db, model, checkEmail, reacher: null, searchService: async () => null, progressEveryMs: 1000, batchSize: process.env.BATCH ? Number(process.env.BATCH) : undefined });
  for (const [label, ds] of [
    ["enrich the dataset", dataset_id],
    ["enrich the whole directory", null],
  ] as const) {
    const id = (await call("rpc/admin_directory_start_enrich", { dataset_in: ds, max_people_in: maxPeople, linkedin_budget_in: Number(process.env.BUDGET ?? 100), recheck_in: ds === null })) as string;
    await pg.db.query("update public.directory_jobs set status = 'queued' where id = $1", [id]);
    await step(label, async () => {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          await enrich({ directory_job_id: id }, { job: { attempts: attempt, max_attempts: 3 } });
          break;
        } catch (e) {
          console.log(`  attempt ${attempt} failed: ${String((e as Error).message).slice(0, 300)}`);
        }
      }
    }, process.env.ENRICH_CAP !== "everyday");
    const j = await job(id);
    console.log(`  ${j.status} ${j.error ?? ""}: ${j.progress.processed} checked, ${j.progress.valid} valid, ${j.progress.findings} findings, ${j.progress.found_in_directory} from the directory; ${j.progress.note ?? ""}`);
  }
  clearInterval(sample);
  await model.stop().catch(() => {});
  duck.close();
  await pg.close();
}

main().then(
  () => setTimeout(() => process.exit(0), 300),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
