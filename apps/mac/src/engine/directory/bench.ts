// Directory import benchmark (docs/Plan.md 10.14 and 10.17): writes a
// synthetic contact CSV, imports it through the Mac app's directory_import
// job on PGlite and DuckDB, and reports rows/s, MB/s, time per step, peak
// memory of the whole process and a few search timings; then the merged-record
// layers of Plan 10.17: a full rebuild from source rows, index and company
// builds, single and 10k-batch key lookups, an incremental batch of edits,
// Apollo-style searches with facets, and the disk taken by each layer.
//
//   node scripts/build-engine.mjs is not needed; bundle and run this file:
//   npx esbuild src/engine/directory/bench.ts --bundle --platform=node --format=esm \
//     --external:@electric-sql/pglite '--external:@duckdb/*' --outfile=.bench/bench.mjs \
//     --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
//   ROWS=10000000 MEMORY=3GB node .bench/bench.mjs <work folder>

import { createWriteStream, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { execFile } from "node:child_process";
import { DirectoryModel } from "./merged";
import { dirBytes } from "./store";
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
import { WorkingSpace } from "./working-space";

const work = process.argv[2] ?? "/tmp/climbos-bench";
const ROWS = Number(process.env.ROWS ?? 5_000_000);
const MIGRATIONS = process.env.MIGRATIONS ?? join(process.cwd(), "..", "..", "supabase", "migrations");

const FIRST = ["James", "Mary", "John", "Patricia", "Robert", "Jennifer", "Michael", "Linda", "William", "Elizabeth", "David", "Barbara", "Richard", "Susan", "Joseph", "Jessica", "Thomas", "Sarah", "Ana María", "Seán"];
const LAST = ["Smith", "Johnson", "Williams", "Brown", "Jones", "Garcia", "Miller", "Davis", "Rodriguez", "Martinez", "O'Neill", "Lee", "Walker", "Hall", "Allen", "Young", "King", "Wright", "Scott", "Green"];
const INDUSTRIES = ["Software", "Retail", "Finance", "Healthcare", "Construction", "Education", "Manufacturing"];
const TITLES = ["CEO", "Founder", "VP Sales", "Head of Marketing", "Software Engineer", "Account Executive", "Operations Manager", "CFO", "Director of Growth", "Office Manager"];
const PLACES = [
  ["Austin", "TX", "US"], ["Denver", "CO", "US"], ["New York", "NY", "United States"], ["Toronto", "ON", "Canada"], ["Sydney", "NSW", "Australia"],
  ["Chicago", "IL", "USA"], ["Seattle", "WA", "US"], ["Vancouver", "BC", "CA"], ["Melbourne", "VIC", "AU"], ["London", "", "United Kingdom"], ["Berlin", "", "Germany"],
];

async function writeCsv(file: string, n: number): Promise<void> {
  const out = createWriteStream(file, { highWaterMark: 4 * 1024 * 1024 });
  const write = (s: string) => (out.write(s) ? Promise.resolve() : new Promise<void>((r) => out.once("drain", () => r())));
  await write("First Name,Last Name,Email,Company,Website,Title,Phone,LinkedIn,City,State,Country,Source,Notes,Industry,Employees\n");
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
    buf += `${f},${l},${email},Company ${co} Inc,https://www.company${co}.com,${TITLES[p % TITLES.length]},(512) 555-${String(p % 10000).padStart(4, "0")},${p % 3 === 0 ? `https://www.linkedin.com/in/${f.toLowerCase().replace(/[^a-z]/g, "")}-${p}` : ""},${city},${state},${country},list-${p % 5},${notes},${INDUSTRIES[co % INDUSTRIES.length]},${[8, 40, 150, 400, 900, 3000, 8000, 20000][co % 8]}\n`;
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
  // CSV=<file> imports that file instead of the generated one.
  const csv = process.env.CSV ?? join(work, `people-v2-${ROWS}${process.env.MULTILINE === "0" ? "-oneline" : ""}.csv`);
  if (!existsSync(csv)) {
    const t = Date.now();
    await writeCsv(csv, ROWS);
    console.log(`wrote ${csv}: ${(statSync(csv).size / 1e9).toFixed(2)} GB in ${((Date.now() - t) / 1000).toFixed(1)} s`);
  }
  const bytes = statSync(csv).size;
  // REBUILD_ONLY=1 reuses the directory a previous run left and times only the full rebuild.
  if (!process.env.REBUILD_ONLY) rmSync(join(work, "directory"), { recursive: true, force: true });

  let peak = 0;
  let phase = "start";
  const phasePeak = new Map<string, number>();
  const phaseMain = new Map<string, number>();
  const phaseChild = new Map<string, number>();
  // macOS's physical footprint (what Activity Monitor shows and memory pressure counts; RSS also counts freed pages
  // the system can take back at any time), sampled once a second for the engine and DuckDB's process.
  const footprint = (pid: number) =>
    new Promise<number>((resolve) =>
      execFile("footprint", ["-p", String(pid)], (err, out) => {
        const m = /Footprint:\s*([\d.]+)\s*(KB|MB|GB)/.exec(String(out));
        resolve(err || !m ? 0 : Number(m[1]) * ({ KB: 1e3, MB: 1e6, GB: 1e9 } as Record<string, number>)[m[2]!]!);
      }),
    );
  const phaseFoot = new Map<string, number>();
  let peakFoot = 0;
  const foot = setInterval(() => {
    const at = phase;
    const cpid = (duckForRss as { pid?: () => number | null } | null)?.pid?.() ?? null;
    void Promise.all([footprint(process.pid), cpid ? footprint(cpid) : Promise.resolve(0)]).then(([a, b]) => {
      peakFoot = Math.max(peakFoot, a + b);
      phaseFoot.set(at, Math.max(phaseFoot.get(at) ?? 0, a + b));
    });
  }, 1000);
  // The engine's memory plus DuckDB's process (sampled together).
  let childRss = 0;
  let duckForRss: { rss(): Promise<number> } | null = null;
  const memChild = setInterval(() => void duckForRss?.rss().then((r) => (childRss = r)), 100);
  const mem = setInterval(() => {
    const rss = process.memoryUsage().rss + childRss;
    peak = Math.max(peak, rss);
    phasePeak.set(phase, Math.max(phasePeak.get(phase) ?? 0, rss));
    phaseMain.set(phase, Math.max(phaseMain.get(phase) ?? 0, process.memoryUsage().rss));
    phaseChild.set(phase, Math.max(phaseChild.get(phase) ?? 0, childRss));
  }, 100);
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
  // As the app runs it: DuckDB in its own process (CHILD=0 keeps it in this one).
  const duck = await openDuck({ tempDir: join(work, "directory", "tmp"), memoryLimit: process.env.MEMORY, threads: process.env.THREADS ? Number(process.env.THREADS) : undefined, watchDirs: [join(work, "directory")] });
  // WORKING_SPACE=<folder>: big imports' temporary and staging files there (another drive), as Admin › Directory › Settings sets it.
  const workingSpace = new WorkingSpace(join(work, "directory"));
  if (process.env.WORKING_SPACE) workingSpace.set(process.env.WORKING_SPACE);
  const store = new DirectoryStore(join(work, "directory"), duck);
  const model = await DirectoryModel.open(store, pg.db, { info: (m, x) => console.log(`  [model] ${m} ${JSON.stringify(x ?? {})}`), warn: console.warn });
  const overrides = directoryRpcOverrides({ pg, store, model });
  duckForRss = duck as unknown as { rss(): Promise<number> };
  const baseline = process.memoryUsage().rss;
  peak = baseline;
  console.log(`DuckDB: memory_limit ${duck.memoryLimit} for heavy jobs, ${duck.everydayLimit} for searches, ${duck.threads} threads; engine RSS before import ${(baseline / 1e6).toFixed(0)} MB`);

  const pv = (await call("rpc/climbos_directory_preview", { path: csv }, overrides)) as { headers: string[] };
  const task = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(work, "storage"), log: { info: () => {}, warn: console.warn }, model, workingSpace, chunkBytes: process.env.CHUNK_MB ? Number(process.env.CHUNK_MB) * 1024 * 1024 : undefined });
  // TWICE=1 imports the same file again as a second dataset: every row then matches someone stored (the worst case for merging).
  for (let pass = 1; pass <= (process.env.REBUILD_ONLY ? 0 : process.env.TWICE ? 2 : 1); pass++) {
  console.log(`-- import ${pass}${pass === 2 ? " (same file again: every row matches someone stored)" : ""}`);
  const { job_id } = (await call("rpc/climbos_directory_import_local", { name: `Bench ${pass}`, path: csv, mapping: guessDirectoryMapping(pv.headers) }, overrides)) as { job_id: string };

  const stages: { stage: string; at: number }[] = [];
  const t0 = Date.now();
  let lastDetail = "";
  const finishSteps: { what: string; at: number }[] = [];
  const watch = setInterval(() => {
    void pg.db.query<{ p: { stage: string; detail: string } }>("select progress as p from public.directory_jobs where id = $1", [job_id]).then((r) => {
      const p = r.rows[0]?.p;
      if (!p) return;
      if (stages.at(-1)?.stage !== p.stage) stages.push({ stage: p.stage, at: Date.now() });
      phase = p.stage === "Finishing" ? `Finishing: ${p.detail.replace(/ · .*$/, "").replace(/[\d,]+/g, "N")}` : p.stage;
      if (p.stage === "Finishing") {
        const what = p.detail.replace(/ · .*$/, "").replace(/[\d,]+/g, "N").replace(/\(N of N\)/, "");
        if (finishSteps.at(-1)?.what !== what) finishSteps.push({ what, at: Date.now() });
      }
      if (p.detail !== lastDetail && (Date.now() % 10 < 2 || process.env.VERBOSE)) console.log(`  ${p.stage}: ${p.detail}`);
      lastDetail = p.detail;
    });
  }, 500);
  await duck.heavy(() => task({ directory_job_id: job_id }, { job: { attempts: 1, max_attempts: 3 } }));
  duck.recycle();
  clearInterval(watch);
  const total = (Date.now() - t0) / 1000;
  const j = (await pg.db.query<{ status: string; progress: Record<string, number>; error: string }>("select status, progress, error from public.directory_jobs where id = $1", [job_id])).rows[0]!;
  console.log(`status ${j.status} ${j.error ?? ""}`);
  console.log(`rows ${j.progress.rows_read}, new ${j.progress.inserted}, merged ${j.progress.merged}, blocked ${j.progress.blocked}, unusable ${j.progress.invalid}`);
  console.log(`total ${total.toFixed(1)} s: ${Math.round(j.progress.rows_read! / total).toLocaleString("en-GB")} rows/s, ${(bytes / 1e6 / total).toFixed(0)} MB/s`);
  stages.forEach((s, i) => console.log(`  ${s.stage}: ${(((stages[i + 1]?.at ?? Date.now()) - s.at) / 1000).toFixed(1)} s`));
  finishSteps.forEach((s, i) => console.log(`    finish step "${s.what}": ${(((finishSteps[i + 1]?.at ?? Date.now()) - s.at) / 1000).toFixed(1)} s`));
  finishSteps.length = 0;
  for (const [k, v] of phasePeak)
    console.log(`  import peak RSS in "${k.slice(0, 90)}": ${(v / 1e9).toFixed(2)} GB (engine ${((phaseMain.get(k) ?? 0) / 1e9).toFixed(2)}, DuckDB ${((phaseChild.get(k) ?? 0) / 1e9).toFixed(2)}); footprint ${((phaseFoot.get(k) ?? 0) / 1e9).toFixed(2)} GB`);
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
  if (process.env.IMPORT_ONLY) {
    clearInterval(mem);
    clearInterval(memChild);
    clearInterval(foot);
    console.log(`peak physical footprint (engine + DuckDB) ${(peakFoot / 1e9).toFixed(2)} GB`);
    for (const [k, v] of phasePeak) console.log(`  peak RSS in "${k.slice(0, 90)}": ${(v / 1e9).toFixed(2)} GB; footprint ${((phaseFoot.get(k) ?? 0) / 1e9).toFixed(2)} GB`);
    duck.close();
    await pg.close();
    return;
  }
  const timed = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
    phase = label;
    // A connection per step, as the app opens one per job (DuckDB's process can then restart between steps).
    if (conn) {
      conn.closeSync();
      await duck.relieve();
      conn = c = await model.connect();
    }
    const t = Date.now();
    // Builds and rebuilds get the heavy-job cap, as the app's jobs do (searches keep the everyday one).
    const r = await duck.heavy(fn);
    console.log(`${label}: ${((Date.now() - t) / 1000).toFixed(2)} s`);
    return r;
  };
  let conn: Awaited<ReturnType<typeof model.connect>> | null = null;
  console.log("-- merged-record layers (Plan 10.17)");
  if (process.env.REBUILD_ONLY) {
    const t0rb = Date.now();
    // ONLY=companies times just the merged companies build.
    if (process.env.ONLY === "companies") {
      const cc = await model.connect();
      await timed("merged companies, full build", () => model.buildCompanies(cc));
      cc.closeSync();
    } else await timed("full rebuild of merged people from source + change rows (then indexes and companies)", () =>
      model.rebuild({ onProgress: (st, d) => process.env.VERBOSE && console.log(`  [${((Date.now() - t0rb) / 1000).toFixed(1)} s] ${st}: ${d}`) }),
    );
    console.log(`peak physical footprint (engine + DuckDB) ${(peakFoot / 1e9).toFixed(2)} GB`);
    for (const [k, v] of phasePeak) console.log(`  peak RSS in "${k.slice(0, 90)}": ${(v / 1e9).toFixed(2)} GB; footprint ${((phaseFoot.get(k) ?? 0) / 1e9).toFixed(2)} GB`);
    process.exit(0);
  }
  let c = await model.connect();
  conn = c;
  try {
    const people = store.manifest.totals.people;
    await timed(`key indexes, full build (${people.toLocaleString("en-GB")} people, ${KeyIndexesBuckets(people)} buckets)`, () => model.indexes.build(c, store.visibleSql(), people));
    console.log(`  index rows: ${JSON.stringify(model.indexes.manifest!.rows)}`);
    await timed("merged companies, full build", () => model.buildCompanies(c));
    console.log(`  companies: ${model.companies.manifest.companies.toLocaleString("en-GB")}`);
    const sample = (await c.runAndReadAll(`select email, phone from ${store.visibleSql()} using sample 20000 rows`)).getRowObjectsJS() as { email: string | null; phone: string | null }[];
    const emails = sample.flatMap((x) => (x.email ? [x.email] : []));
    const times: number[] = [];
    for (const e of emails.slice(0, 50)) {
      const t = performance.now();
      await model.indexes.lookup(c, "email", [e]);
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    console.log(`single email lookup: median ${times[25]!.toFixed(1)} ms, p95 ${times[47]!.toFixed(1)} ms (50 lookups)`);
    const batch = [...emails.slice(0, 5000), ...Array.from({ length: 5000 }, (_, i) => `nobody${i}@nowhere${i}.com`)];
    const hits = await timed("10,000-key email batch lookup (5,000 known)", () => model.indexes.lookup(c, "email", batch));
    console.log(`  found ${hits.size.toLocaleString("en-GB")}`);
    const phones = [...new Set(sample.flatMap((x) => (x.phone ? [x.phone] : [])))].slice(0, 10_000);
    const ph = await timed(`${phones.length.toLocaleString("en-GB")}-key phone batch lookup`, () => model.indexes.lookup(c, "phone", phones));
    console.log(`  found ${ph.size.toLocaleString("en-GB")} phones`);
  } finally {
    c.closeSync();
  }
  // An incremental batch: 1,000 edits from the team.
  const edits = (await (async () => {
    const cc = await model.connect();
    try {
      return (await cc.runAndReadAll(`select email from ${store.visibleSql()} where email is not null using sample 1000 rows`)).getRowObjectsJS() as { email: string }[];
    } finally {
      cc.closeSync();
    }
  })()).map((x, i) => ({ record_key: `e:${x.email}`, kind: "edit" as const, field: "title", value: `Edited title ${i}`, source: "edit" }));
  await model.addChanges(edits);
  const applied = await timed("incremental batch of 1,000 edits (delta, indexes, companies, links)", () => model.applyPending());
  console.log(`  ${JSON.stringify(applied)}; deltas ${store.manifest.delta?.length}, version unchanged at v${store.manifest.version}`);
  const t0rb = Date.now();
  await timed("full rebuild of merged people from source + change rows (then indexes and companies)", () =>
    duck.heavy(() => model.rebuild({ mode: "full", onProgress: (st, d) => process.env.VERBOSE && console.log(`  [${((Date.now() - t0rb) / 1000).toFixed(1)} s] ${st}: ${d}`) })),
  );
  duck.recycle();
  // A small import afterwards (10,000 rows: half new people, half a second source for people already there), then the
  // rebuild re-merges only the people it touched.
  {
    const small = join(work, "people-small-10000.csv");
    const lines = ["First Name,Last Name,Email,Company,Website,Title,City,State,Country"];
    for (let i = 0; i < 10_000; i++) {
      const p = i % 2 === 0 ? ROWS + 1_000_000 + i : Math.floor((i * 7919) % Math.max(1, ROWS - 1));
      const f = FIRST[p % FIRST.length]!;
      const l = LAST[(p >> 3) % LAST.length]!;
      const co = p % 400_000;
      const [city, state, country] = PLACES[p % PLACES.length]!;
      lines.push(`${f},${l},${f.toLowerCase().replace(/[^a-z]/g, "")}.${l.toLowerCase().replace(/[^a-z]/g, "")}${p}@company${co}.com,Company ${co} Inc,https://www.company${co}.com,Head of Partnerships,${city},${state},${country}`);
    }
    const { writeFileSync } = await import("node:fs");
    writeFileSync(small, lines.join("\n"));
    const spv = (await call("rpc/climbos_directory_preview", { path: small }, overrides)) as { headers: string[] };
    const { job_id } = (await call("rpc/climbos_directory_import_local", { name: "Bench small", path: small, mapping: guessDirectoryMapping(spv.headers) }, overrides)) as { job_id: string };
    phase = "small import";
    const ts = Date.now();
    await duck.heavy(() => task({ directory_job_id: job_id }, { job: { attempts: 1, max_attempts: 3 } }));
    console.log(`import of 10,000 rows into ${store.manifest.totals.people.toLocaleString("en-GB")} people: ${((Date.now() - ts) / 1000).toFixed(2)} s`);
    const inc = await timed("incremental rebuild after the 10,000-row import", () => duck.heavy(() => model.rebuild({ onProgress: () => {} })));
    console.log(`  ${inc.mode}, ${inc.remerged.toLocaleString("en-GB")} people re-merged`);
    duck.recycle();
  }
  phase = "apollo searches";
  for (const [label, body] of [
    ["apollo search: no filters + 4 facets", { ws, limit: 25, facets: ["country", "seniority", "department", "employees_band"] }],
    ["apollo search: title include + country + employees band", { ws, limit: 25, person: { titles: { include: ["sales", "growth"] }, countries: ["US"] }, company: { employees: { bands: ["51-200", "201-500"] } } }],
    ["apollo search: keywords + industry + facets", { ws, limit: 25, keywords: "mary", company: { industries: { include: ["software"] } }, facets: ["industry", "state"] }],
    ["apollo search: sort by employees, page 1", { ws, limit: 50, sort: { field: "employees", dir: "desc" } }],
    ["apollo search: keyword name word", { ws, limit: 25, keywords: "patricia" }],
    ["apollo search: two keywords + facets", { ws, limit: 25, keywords: "mary smith", facets: ["country", "seniority"] }],
    ["apollo search: keyword prefix + country", { ws, limit: 25, keywords: "gro", person: { countries: ["US"] } }],
  ] as const) {
    const t = Date.now();
    const r = (await call("rpc/climbos_directory_search", body, overrides)) as { total: number; people: unknown[]; tookMs: number };
    console.log(`${label}: ${r.people.length} of ${r.total.toLocaleString("en-GB")} in ${Date.now() - t} ms`);
  }
  clearInterval(mem);
  clearInterval(memChild);
  clearInterval(foot);
  console.log(`peak physical footprint (engine + DuckDB) ${(peakFoot / 1e9).toFixed(2)} GB`);
  console.log(`peak RSS including searches ${(peak / 1e9).toFixed(2)} GB`);
  for (const [k, v] of phasePeak)
    console.log(`  peak RSS in "${k.slice(0, 90)}": ${(v / 1e9).toFixed(2)} GB (engine ${((phaseMain.get(k) ?? 0) / 1e9).toFixed(2)}, DuckDB ${((phaseChild.get(k) ?? 0) / 1e9).toFixed(2)}); footprint ${((phaseFoot.get(k) ?? 0) / 1e9).toFixed(2)} GB`);
  const root = join(work, "directory");
  for (const d of ["people", "delta", "source", "index", "companies"]) console.log(`disk ${d}: ${(dirBytes(join(root, d)) / 1e9).toFixed(2)} GB`);
  duck.close();
  await pg.close();
}

function KeyIndexesBuckets(people: number): number {
  let b = 16;
  while (b < 4096 && people / b > 60_000) b *= 2;
  return b;
}

void main();
