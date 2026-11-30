// Directory import benchmark (docs/Plan.md 10.14 and 10.17): writes a
// synthetic contact CSV, imports it through the Mac app's directory_import
// job on PGlite and DuckDB, and reports rows/s, MB/s, time per step, peak
// memory of the whole process and a few search timings.
//
//   node scripts/build-engine.mjs is not needed; bundle and run this file:
//   npx esbuild src/engine/directory/bench.ts --bundle --platform=node --format=esm \
//     --external:@electric-sql/pglite '--external:@duckdb/*' --outfile=.bench/bench.mjs \
//     --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
//   ROWS=10000000 MEMORY=3GB node .bench/bench.mjs <work folder>

import { createWriteStream, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg } from "../local-supabase/pg";
import { handleRest } from "../local-supabase/rest";
import { loadSchema } from "../local-supabase/schema";
import { openDuck } from "./duck";
import { makeLocalDirectoryImport } from "./import";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { directoryRpcOverrides } from "./rpc";
import { DirectoryStore } from "./store";

const work = process.argv[2] ?? "/tmp/climbos-bench";
const ROWS = Number(process.env.ROWS ?? 5_000_000);
const MIGRATIONS = process.env.MIGRATIONS ?? join(process.cwd(), "..", "..", "supabase", "migrations");

const FIRST = ["James", "Mary", "John", "Patricia", "Robert", "Jennifer", "Michael", "Linda", "William", "Elizabeth", "David", "Barbara", "Richard", "Susan", "Joseph", "Jessica", "Thomas", "Sarah", "Ana María", "Seán"];
const LAST = ["Smith", "Johnson", "Williams", "Brown", "Jones", "Garcia", "Miller", "Davis", "Rodriguez", "Martinez", "O'Neill", "Lee", "Walker", "Hall", "Allen", "Young", "King", "Wright", "Scott", "Green"];
const TITLES = ["CEO", "Founder", "VP Sales", "Head of Marketing", "Software Engineer", "Account Executive", "Operations Manager", "CFO", "Director of Growth", "Office Manager"];
const PLACES = [
  ["Austin", "TX", "US"], ["Denver", "CO", "US"], ["New York", "NY", "United States"], ["Toronto", "ON", "Canada"], ["Sydney", "NSW", "Australia"],
  ["Chicago", "IL", "USA"], ["Seattle", "WA", "US"], ["Vancouver", "BC", "CA"], ["Melbourne", "VIC", "AU"], ["London", "", "United Kingdom"], ["Berlin", "", "Germany"],
];

async function writeCsv(file: string, n: number): Promise<void> {
  const out = createWriteStream(file, { highWaterMark: 4 * 1024 * 1024 });
  const write = (s: string) => (out.write(s) ? Promise.resolve() : new Promise<void>((r) => out.once("drain", () => r())));
  await write("First Name,Last Name,Email,Company,Website,Title,Phone,LinkedIn,City,State,Country,Source,Notes\n");
  let buf = "";
  for (let i = 0; i < n; i++) {
    // About 5% repeat an earlier person (a second source for them), 2% have no usable email.
    const p = i % 20 === 19 ? Math.floor(i / 3) : i;
    const f = FIRST[p % FIRST.length]!;
    const l = LAST[(p >> 3) % LAST.length]!;
    const co = p % 400_000;
    const [city, state, country] = PLACES[p % PLACES.length]!;
    const email = i % 50 === 49 ? "n/a" : `${f.toLowerCase().replace(/[^a-z]/g, "")}.${l.toLowerCase().replace(/[^a-z]/g, "")}${p}@company${co}.com`;
    // Every 7th row has a quoted note; with MULTILINE (the default) it spans two lines, which makes DuckDB read a chunk on one thread.
    const notes = p % 7 === 0 ? (process.env.MULTILINE === "0" ? `"Met at ""Expo"", follow up in Q3"` : `"Met at ""Expo"", follow up\nin Q3"`) : "";
    buf += `${f},${l},${email},Company ${co} Inc,https://www.company${co}.com,${TITLES[p % TITLES.length]},(512) 555-${String(p % 10000).padStart(4, "0")},${p % 3 === 0 ? `https://www.linkedin.com/in/${f.toLowerCase().replace(/[^a-z]/g, "")}-${p}` : ""},${city},${state},${country},list-${p % 5},${notes}\n`;
    if (buf.length > 1_000_000) {
      await write(buf);
      buf = "";
    }
  }
  await write(buf);
  await new Promise<void>((r) => out.end(() => r()));
}

async function main() {
  mkdirSync(work, { recursive: true });
  const csv = join(work, `people-${ROWS}${process.env.MULTILINE === "0" ? "-oneline" : ""}.csv`);
  if (!existsSync(csv)) {
    const t = Date.now();
    await writeCsv(csv, ROWS);
    console.log(`wrote ${csv}: ${(statSync(csv).size / 1e9).toFixed(2)} GB in ${((Date.now() - t) / 1000).toFixed(1)} s`);
  }
  const bytes = statSync(csv).size;
  rmSync(join(work, "directory"), { recursive: true, force: true });

  let peak = 0;
  const mem = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 100);
  const pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  const schema = await loadSchema(pg.db);
  const admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('bench@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  const caller = { role: "authenticated" as const, claims: { sub: admin } };
  const call = async (path: string, body: unknown, overrides?: ReturnType<typeof directoryRpcOverrides>) =>
    (await handleRest(pg, () => schema, { method: "POST", path, query: new URLSearchParams(), headers: {}, body, ...caller }, overrides)).body;
  const ws = (await call("rpc/create_workspace", { ws_name: "Bench", ws_slug: "bench" })) as string;
  const duck = await openDuck({ tempDir: join(work, "directory", "tmp"), memoryLimit: process.env.MEMORY });
  const store = new DirectoryStore(join(work, "directory"), duck);
  const overrides = directoryRpcOverrides({ pg, store });
  const baseline = process.memoryUsage().rss;
  peak = baseline;
  console.log(`DuckDB: memory_limit ${duck.memoryLimit}, ${duck.threads} threads; engine RSS before import ${(baseline / 1e6).toFixed(0)} MB`);

  const pv = (await call("rpc/climbos_directory_preview", { path: csv }, overrides)) as { headers: string[] };
  const task = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(work, "storage"), log: { info: () => {}, warn: console.warn } });
  // TWICE=1 imports the same file again as a second dataset: every row then matches someone stored (the worst case for merging).
  for (let pass = 1; pass <= (process.env.TWICE ? 2 : 1); pass++) {
  console.log(`-- import ${pass}${pass === 2 ? " (same file again: every row matches someone stored)" : ""}`);
  const { job_id } = (await call("rpc/climbos_directory_import_local", { name: `Bench ${pass}`, path: csv, mapping: guessDirectoryMapping(pv.headers) }, overrides)) as { job_id: string };

  const stages: { stage: string; at: number }[] = [];
  const t0 = Date.now();
  let lastDetail = "";
  const watch = setInterval(() => {
    void pg.db.query<{ p: { stage: string; detail: string } }>("select progress as p from public.directory_jobs where id = $1", [job_id]).then((r) => {
      const p = r.rows[0]?.p;
      if (!p) return;
      if (stages.at(-1)?.stage !== p.stage) stages.push({ stage: p.stage, at: Date.now() });
      if (p.detail !== lastDetail && Date.now() % 10 < 2) console.log(`  ${p.stage}: ${p.detail}`);
      lastDetail = p.detail;
    });
  }, 500);
  await task({ directory_job_id: job_id }, { job: { attempts: 1, max_attempts: 3 } });
  clearInterval(watch);
  const total = (Date.now() - t0) / 1000;
  const j = (await pg.db.query<{ status: string; progress: Record<string, number>; error: string }>("select status, progress, error from public.directory_jobs where id = $1", [job_id])).rows[0]!;
  console.log(`status ${j.status} ${j.error ?? ""}`);
  console.log(`rows ${j.progress.rows_read}, new ${j.progress.inserted}, merged ${j.progress.merged}, blocked ${j.progress.blocked}, unusable ${j.progress.invalid}`);
  console.log(`total ${total.toFixed(1)} s: ${Math.round(j.progress.rows_read! / total).toLocaleString("en-GB")} rows/s, ${(bytes / 1e6 / total).toFixed(0)} MB/s`);
  stages.forEach((s, i) => console.log(`  ${s.stage}: ${(((stages[i + 1]?.at ?? Date.now()) - s.at) / 1000).toFixed(1)} s`));
  console.log(`peak RSS ${(peak / 1e9).toFixed(2)} GB (engine + PGlite + DuckDB), directory on disk ${(store.manifest.bytes / 1e9).toFixed(2)} GB for ${store.manifest.totals.people.toLocaleString("en-GB")} people`);
  }

  for (const [label, body] of [
    ["search: name word", { ws, q: "patricia", lim: 26 }],
    ["search: country", { ws, country_q: "CA", lim: 26 }],
    ["search: title contains", { ws, title_q: "growth", lim: 26 }],
    ["search: company domain", { ws, domain_q: "company1234.com", lim: 26 }],
    ["search: words + state", { ws, q: "mary smith", state_q: "tx", lim: 26 }],
  ] as const) {
    const t = Date.now();
    const r = (await call("rpc/directory_search", body, overrides)) as unknown[];
    console.log(`${label}: ${r.length} hits in ${Date.now() - t} ms`);
  }
  clearInterval(mem);
  console.log(`peak RSS including searches ${(peak / 1e9).toFixed(2)} GB`);
  duck.close();
  await pg.close();
}

void main();
