// Backups at scale (the owner, 2026-12-02): a synthetic very large dataset (over 10M rows by default, so its source
// rows aren't kept), the Directory on this Mac and the working space with its backups on another drive. Measures the
// first backup, an incremental one after a small import, the weekly test restore and a whole restore (counts and a
// few searches compared), then the floor on a small disk image (FLOOR_IMAGE=1: hdiutil, detached afterwards).
//
//   npx esbuild src/engine/data/bench-backups.ts --bundle --platform=node --format=esm \
//     --external:@electric-sql/pglite '--external:@duckdb/*' --outfile=.bench/bench-backups.mjs \
//     --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
//   ROWS=11000000 MEMORY=4GB node .bench/bench-backups.mjs <data folder on this Mac> <working space on the drive>

import { execFileSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg } from "../local-supabase/pg";
import { handleRest, type RpcOverride } from "../local-supabase/rest";
import { loadSchema } from "../local-supabase/schema";
import { makeLocalDirectoryDelete } from "../directory/delete-job";
import { openDuck, rows } from "../directory/duck";
import { makeLocalDirectoryImport, type ImportTask } from "../directory/import";
import { LOCAL_DIRECTORY_SQL } from "../directory/index";
import { DirectoryModel } from "../directory/merged";
import { directoryRpc } from "../directory/rpc";
import { DirectoryStore } from "../directory/store";
import { WorkingSpace } from "../directory/working-space";
import { uniqueBytes } from "./backup-files";
import { listBackups } from "./backups";
import { openLocalData } from "./index";

const dataDir = process.argv[2] ?? "/tmp/climbos-bench-backups";
const wsDir = process.argv[3] ?? "/tmp/climbos-bench-ws";
const ROWS = Number(process.env.ROWS ?? 11_000_000);
const MIGRATIONS = process.env.MIGRATIONS ?? join(process.cwd(), "..", "..", "supabase", "migrations");
const gb = (n: number) => `${(n / 1e9).toFixed(2)} GB`;
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

async function writeCsv(file: string, n: number, from = 0): Promise<void> {
  const out = createWriteStream(file, { highWaterMark: 4 * 1024 * 1024 });
  const write = (s: string) => (out.write(s) ? Promise.resolve() : new Promise<void>((r) => out.once("drain", () => r())));
  await write("First Name,Last Name,Email,Company,Website,Title,Phone,City,State,Country\n");
  const FIRST = ["James", "Mary", "John", "Linda", "Robert", "Susan", "Michael", "Sarah"];
  const LAST = ["Smith", "Garcia", "Lee", "Brown", "Walker", "Young", "King", "Scott"];
  const TITLES = ["CEO", "VP Sales", "Head of Marketing", "Software Engineer", "CFO", "Office Manager"];
  const PLACES = [["Austin", "TX", "US"], ["Denver", "CO", "US"], ["Toronto", "ON", "CA"], ["Sydney", "NSW", "AU"], ["Chicago", "IL", "US"]];
  let buf = "";
  for (let i = from; i < from + n; i++) {
    const p = i % 20 === 19 ? Math.floor(i / 3) : i;
    const [city, state, country] = PLACES[p % PLACES.length]!;
    const co = p % 400_000;
    buf += `${FIRST[p % 8]},${LAST[(p >> 3) % 8]},${FIRST[p % 8]!.toLowerCase()}.${p}@company${co}.com,Company ${co},company${co}.com,${TITLES[p % 6]},(512) 555-${String(p % 10000).padStart(4, "0")},${city},${state},${country}\n`;
    if (buf.length > 1_000_000) {
      await write(buf);
      buf = "";
    }
  }
  await write(buf);
  await new Promise<void>((r) => out.end(() => r()));
}

async function main() {
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(wsDir, { recursive: true });
  const csv = join(wsDir, `bench-people-${ROWS}.csv`);
  if (!existsSync(csv)) {
    const t = Date.now();
    await writeCsv(csv, ROWS);
    console.log(`wrote ${csv}: ${gb(statSync(csv).size)} in ${secs(Date.now() - t)}`);
  }
  const pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  const schema = await loadSchema(pg.db);
  const admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('bench@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  if (!(await pg.db.query("select 1 from public.team_members where user_id = $1", [admin])).rows.length) await pg.db.query("insert into public.team_members (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  const root = join(dataDir, "directory");
  const duck = await openDuck({ tempDir: join(root, "tmp"), memoryLimit: process.env.MEMORY, watchDirs: [root] });
  const ws = new WorkingSpace(root);
  ws.set(wsDir);
  const store = new DirectoryStore(root, duck);
  const model = await DirectoryModel.open(store, pg.db);
  const rpcs = directoryRpc({ pg, store, model, workingSpace: ws }).rpc;
  const log = { info: () => {}, warn: (m: string, x?: object) => console.warn(m, x ?? "") };
  const importTask: ImportTask = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(dataDir, "storage"), log, model, workingSpace: ws });
  const data = await openLocalData({
    pg,
    directory: { duck, store, model, rpc: rpcs, importTask, deleteTask: makeLocalDirectoryDelete({ pg, store, log }), connections: undefined as never, tasks: {}, close: async () => {} },
    dataDir,
    log,
    syncEveryMs: 0,
    notify: async (n) => console.log(`  [alert] ${n.title}: ${n.body}`),
  });
  const all: Map<string, RpcOverride> = new Map([...rpcs, ...data.rpc]);
  const call = async <T>(name: string, body: unknown = {}) => {
    const r = await handleRest(pg, () => schema, { method: "POST", path: `rpc/${name}`, query: new URLSearchParams(), headers: {}, body, role: "authenticated", claims: { sub: admin } }, all);
    if (r.status >= 400) throw new Error(`${name}: ${JSON.stringify(r.body)}`);
    return r.body as T;
  };
  const wsId = (await call<string>("create_workspace", { ws_name: "Bench", ws_slug: "bench" })) as string;
  const run = async (id: string) => {
    const { kind } = (await pg.db.query<{ kind: string }>("select kind from public.directory_jobs where id = $1", [id])).rows[0]!;
    const task = kind === "directory_import" ? importTask : (data.tasks as Record<string, ImportTask>)[kind]!;
    const t = Date.now();
    // The engine's own memory while the job runs (backups stream files 4 MB at a time).
    const rss0 = process.memoryUsage().rss;
    let rss = rss0;
    const sample = setInterval(() => (rss = Math.max(rss, process.memoryUsage().rss)), 100);
    await duck.heavy(() => task({ directory_job_id: id }, { job: { attempts: 1, max_attempts: 1 } }));
    clearInterval(sample);
    console.log(`  [memory] ${kind}: engine RSS ${(rss0 / 1e6).toFixed(0)} MB before, ${(rss / 1e6).toFixed(0)} MB peak`);
    duck.recycle();
    const j = (await pg.db.query<{ status: string; error: string | null; result: { detail?: string; result?: Record<string, unknown> } | null }>("select status, error, result from public.directory_jobs where id = $1", [id])).rows[0]!;
    return { ...j, ms: Date.now() - t };
  };
  const importFile = async (name: string, file: string) => {
    const pv = await call<{ headers: string[] }>("climbos_directory_preview", { path: file });
    const r = await call<{ job_id: string }>("climbos_directory_import_local", { name, path: file, mapping: guessDirectoryMapping(pv.headers), keep_blocked: true });
    const j = await run(r.job_id);
    if (j.status !== "done") throw new Error(`import ${name}: ${j.error}`);
    return j;
  };
  const searches = async () => {
    const out: Record<string, number> = {};
    for (const q of ["", "james", "cfo", "company123"]) out[q || "(all)"] = (await call<{ total: number }>("climbos_directory_search", { ws: wsId, limit: 25, q })).total;
    return out;
  };
  const drive = join(wsDir, "climbos-backups");
  const driveBytes = () => (existsSync(drive) ? uniqueBytes(drive, []) : 0);

  if (!store.manifest.people) {
    console.log(`importing ${ROWS.toLocaleString("en-GB")} rows (${gb(statSync(csv).size)})…`);
    const j = await importFile("Very large synthetic", csv);
    console.log(`import: ${secs(j.ms)}; ${store.manifest.totals.people.toLocaleString("en-GB")} people; Directory ${gb(uniqueBytes(root, []))} on this Mac`);
  }
  const notKept = existsSync(join(root, "source")) ? execFileSync("find", [join(root, "source"), "-name", "NOT_KEPT.json"]).toString().trim() : "";
  console.log(`source rows not kept: ${notKept ? "yes" : "no"}`);

  const b1 = await run((await call<{ job_id: string }>("climbos_data_backup_now")).job_id);
  console.log(`backup 1: ${b1.status} in ${secs(b1.ms)}; drive holds ${gb(driveBytes())}\n  ${b1.result?.detail ?? b1.error}`);
  const small = join(wsDir, "bench-small.csv");
  await writeCsv(small, 1000, ROWS + 1_000_000);
  const s = await importFile("Small follow-up", small);
  console.log(`small import (1,000 rows): ${secs(s.ms)}`);
  const before = await searches();
  const counts = { people: store.manifest.totals.people };
  const b2 = await run((await call<{ job_id: string }>("climbos_data_backup_now")).job_id);
  console.log(`backup 2 (incremental): ${b2.status} in ${secs(b2.ms)}; drive holds ${gb(driveBytes())}\n  ${b2.result?.detail ?? b2.error}`);
  const t = await run((await call<{ job_id: string }>("climbos_data_backup_test")).job_id);
  console.log(`test restore: ${t.status} in ${secs(t.ms)}\n  ${t.result?.detail ?? t.error}`);
  // Damage: delete the very large dataset, then restore everything from backup 2.
  const big = (await pg.db.query<{ id: string }>("select id::text from public.directory_datasets where name = 'Very large synthetic'")).rows[0]!.id;
  await duck.heavy(() => store.deleteDataset(big));
  console.log(`after deleting the very large dataset: ${store.manifest.totals.people.toLocaleString("en-GB")} people`);
  const latest = listBackups(dataDir, root)[0]!;
  const r = await run((await call<{ job_id: string }>("climbos_data_backup_restore", { backup_id: latest.id })).job_id);
  const after = await searches();
  const c = await model.connect();
  const [n] = await rows<{ n: number }>(c, `select count(*) as n from ${store.visibleSql()}`);
  c.closeSync();
  console.log(`whole restore: ${r.status} in ${secs(r.ms)}; people ${Number(n?.n).toLocaleString("en-GB")} (before ${counts.people.toLocaleString("en-GB")}); searches ${JSON.stringify(after) === JSON.stringify(before) ? "identical" : `DIFFER ${JSON.stringify(before)} vs ${JSON.stringify(after)}`}\n  ${r.result?.detail ?? r.error}`);

  if (process.env.FLOOR_IMAGE === "1") {
    // A 1 GB disk image as the working space, with a floor that leaves less room than the backup: it goes to this Mac.
    const img = join(dataDir, "floor.dmg");
    const out = execFileSync("hdiutil", ["create", "-size", "1g", "-fs", "APFS", "-volname", "climbos-floor", "-ov", img]).toString();
    void out;
    const mount = execFileSync("hdiutil", ["attach", "-nobrowse", img]).toString();
    const point = /\/Volumes\/climbos-floor[^\n]*/.exec(mount)![0].trim();
    try {
      ws.set(point);
      process.env.CLIMBOS_DUCK_FREE_FLOOR = process.env.IMAGE_FLOOR ?? "700MB";
      const f1 = await run((await call<{ job_id: string }>("climbos_data_backup_now")).job_id);
      console.log(`floor, small drive: ${f1.status}\n  ${f1.result?.detail ?? f1.error}`);
      // And both disks short: the floor above this Mac's free space.
      const free = Number(execFileSync("df", ["-k", dataDir]).toString().trim().split("\n")[1]!.split(/\s+/)[3]) * 1024;
      process.env.CLIMBOS_DUCK_FREE_FLOOR = String(free + 1e9);
      const f2 = await run((await call<{ job_id: string }>("climbos_data_backup_now")).job_id);
      console.log(`floor, both short: ${f2.status}\n  ${f2.result?.detail ?? f2.error}`);
    } finally {
      delete process.env.CLIMBOS_DUCK_FREE_FLOOR;
      ws.set(wsDir);
      execFileSync("hdiutil", ["detach", point, "-force"]);
      rmSync(img, { force: true });
    }
  }
  writeFileSync(join(dataDir, "done.txt"), new Date().toISOString());
  data.close();
  await model.stop();
  await store.settled();
  duck.close();
  await pg.close();
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
