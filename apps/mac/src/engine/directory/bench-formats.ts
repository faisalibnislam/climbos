// Excel and NDJSON import benchmark (docs/Plan.md 10.14): writes a synthetic
// 1M-row .xlsx (shared strings, like Excel saves) and NDJSON file, imports
// each through the Mac app's directory_import job on PGlite and DuckDB, and
// reports rows/s, time per step and peak memory of the whole process.
//
//   npx esbuild src/engine/directory/bench-formats.ts --bundle --platform=node --format=esm \
//     --external:@electric-sql/pglite '--external:@duckdb/*' --outfile=.bench/bench-formats.mjs \
//     --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
//   ROWS=1000000 MEMORY=3GB FORMATS=xlsx,ndjson node .bench/bench-formats.mjs <work folder>

import { createWriteStream, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg } from "../local-supabase/pg";
import { handleRest } from "../local-supabase/rest";
import { loadSchema } from "../local-supabase/schema";
import { openDuck } from "./duck";
import { makeLocalDirectoryImport } from "./import";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { directoryRpcOverrides } from "./rpc";
import { DirectoryStore } from "./store";
import { writeXlsxStream, type XCell } from "./xlsx-write";

const work = process.argv[2] ?? "/tmp/climbos-bench";
const ROWS = Number(process.env.ROWS ?? 1_000_000);
const FORMATS = (process.env.FORMATS ?? "xlsx,ndjson").split(",");
const MIGRATIONS = process.env.MIGRATIONS ?? join(process.cwd(), "..", "..", "supabase", "migrations");

const FIRST = ["James", "Mary", "John", "Patricia", "Robert", "Jennifer", "Michael", "Linda", "William", "Elizabeth", "Ana María", "Seán"];
const LAST = ["Smith", "Johnson", "Williams", "Brown", "Jones", "Garcia", "Miller", "Davis", "O'Neill", "Lee", "Walker", "Hall"];
const TITLES = ["CEO", "Founder", "VP Sales", "Head of Marketing", "Software Engineer", "Account Executive", "CFO", "Director of Growth"];
const PLACES: [string, string, string][] = [["Austin", "TX", "US"], ["Denver", "CO", "US"], ["Toronto", "ON", "Canada"], ["Sydney", "NSW", "Australia"], ["London", "", "United Kingdom"]];
const HEADER = ["First Name", "Last Name", "Email", "Company", "Website", "Title", "Phone", "City", "State", "Country", "Joined"];

function person(i: number) {
  const p = i % 20 === 19 ? Math.floor(i / 3) : i;
  const f = FIRST[p % FIRST.length]!;
  const l = LAST[(p >> 3) % LAST.length]!;
  const co = p % 400_000;
  const [city, state, country] = PLACES[p % PLACES.length]!;
  const email = i % 50 === 49 ? "n/a" : `${f.toLowerCase().replace(/[^a-z]/g, "")}.${l.toLowerCase().replace(/[^a-z]/g, "")}${p}@company${co}.com`;
  return { f, l, email, company: `Company ${co} Inc`, web: `https://www.company${co}.com`, title: TITLES[p % TITLES.length]!, phone: 5125550000 + (p % 10000), city, state, country, joined: new Date(Date.UTC(2020, 0, 1 + (p % 2000))) };
}

async function writeNdjson(file: string, n: number) {
  const out = createWriteStream(file, { highWaterMark: 4 * 1024 * 1024 });
  const write = (s: string) => (out.write(s) ? Promise.resolve() : new Promise<void>((r) => out.once("drain", () => r())));
  let buf = "";
  for (let i = 0; i < n; i++) {
    const x = person(i);
    buf += `${JSON.stringify({ name: { first: x.f, last: x.l }, email: x.email, company: { name: x.company, website: x.web }, title: x.title, phone: String(x.phone), location: { city: x.city, state: x.state, country: x.country }, joined: x.joined.toISOString().slice(0, 10), tags: ["list", i % 5] })}\n`;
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
  const files: Record<string, string> = { xlsx: join(work, `people-${ROWS}.xlsx`), ndjson: join(work, `people-${ROWS}.ndjson`) };
  for (const f of FORMATS) {
    if (existsSync(files[f]!)) continue;
    const t = Date.now();
    if (f === "xlsx") await writeXlsxStream(files.xlsx!, HEADER, ROWS, (i): XCell[] => {
      const x = person(i);
      return [x.f, x.l, x.email, x.company, x.web, x.title, x.phone, x.city, x.state || null, x.country, x.joined];
    });
    else await writeNdjson(files.ndjson!, ROWS);
    console.log(`wrote ${files[f]}: ${(statSync(files[f]!).size / 1e6).toFixed(0)} MB in ${((Date.now() - t) / 1000).toFixed(1)} s`);
  }

  let peak = 0;
  let peakJs = 0;
  const mem = setInterval(() => {
    const m = process.memoryUsage();
    peak = Math.max(peak, m.rss);
    peakJs = Math.max(peakJs, m.heapUsed + m.external);
  }, 50);
  const pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  const schema = await loadSchema(pg.db);
  const admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('bench@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  const call = async (path: string, body: unknown, overrides: ReturnType<typeof directoryRpcOverrides>) =>
    (await handleRest(pg, () => schema, { method: "POST", path, query: new URLSearchParams(), headers: {}, body, role: "authenticated", claims: { sub: admin } }, overrides)).body;

  for (const f of FORMATS) {
    rmSync(join(work, "directory"), { recursive: true, force: true });
    const duck = await openDuck({ tempDir: join(work, "directory", "tmp"), memoryLimit: process.env.MEMORY });
    const store = new DirectoryStore(join(work, "directory"), duck);
    const overrides = directoryRpcOverrides({ pg, store });
    const baseline = process.memoryUsage().rss;
    const baseJs = process.memoryUsage().heapUsed + process.memoryUsage().external;
    peak = baseline;
    peakJs = baseJs;
    const tp = Date.now();
    const pv = (await call("rpc/climbos_directory_preview", { path: files[f] }, overrides)) as { headers: string[] };
    const previewMs = Date.now() - tp;
    const mapping: Record<string, string> =
      f === "xlsx"
        ? { "0": "first_name", "1": "last_name", "2": "email", "3": "company", "4": "website", "5": "title", "6": "phone", "7": "city", "8": "state", "9": "country", "10": "extra" }
        : Object.fromEntries(
            pv.headers.map((h, i) => [String(i), ({ "name.first": "first_name", "name.last": "last_name", email: "email", "company.name": "company", "company.website": "website", title: "title", phone: "phone", "location.city": "city", "location.state": "state", "location.country": "country" } as Record<string, string>)[h] ?? "extra"]),
          );
    const task = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(work, "storage"), log: { info: () => {}, warn: console.warn } });
    const { job_id } = (await call("rpc/climbos_directory_import_local", { name: `Bench ${f}`, path: files[f], table: f === "xlsx" ? "People" : null, mapping }, overrides)) as { job_id: string };
    const stages: { stage: string; at: number }[] = [];
    const details: string[] = [];
    const t0 = Date.now();
    const watch = setInterval(() => {
      void pg.db.query<{ p: { stage: string; detail: string } }>("select progress as p from public.directory_jobs where id = $1", [job_id]).then((r) => {
        const p = r.rows[0]?.p;
        if (!p) return;
        if (stages.at(-1)?.stage !== p.stage) stages.push({ stage: p.stage, at: Date.now() });
        if (details.at(-1) !== p.detail) details.push(`${p.stage}: ${p.detail}`);
      });
    }, 250);
    await task({ directory_job_id: job_id }, { job: { attempts: 1, max_attempts: 3 } });
    clearInterval(watch);
    const total = (Date.now() - t0) / 1000;
    const j = (await pg.db.query<{ status: string; progress: Record<string, number>; error: string }>("select status, progress, error from public.directory_jobs where id = $1", [job_id])).rows[0]!;
    const read = stages.find((s) => s.stage === "Reading rows");
    const readSecs = read ? ((stages[stages.indexOf(read) + 1]?.at ?? Date.now()) - read.at) / 1000 : total;
    console.log(`\n== ${f}: ${(statSync(files[f]!).size / 1e6).toFixed(0)} MB, preview ${previewMs} ms, DuckDB ${duck.memoryLimit} / ${duck.threads} threads, RSS before ${(baseline / 1e6).toFixed(0)} MB`);
    console.log(`status ${j.status} ${j.error ?? ""}; rows ${j.progress.rows_read}, new ${j.progress.inserted}, merged ${j.progress.merged}, unusable ${j.progress.invalid}`);
    console.log(`total ${total.toFixed(1)} s = ${Math.round(j.progress.rows_read! / total).toLocaleString("en-GB")} rows/s; reading ${readSecs.toFixed(1)} s = ${Math.round(j.progress.rows_read! / readSecs).toLocaleString("en-GB")} rows/s`);
    stages.forEach((s, i) => console.log(`  ${s.stage}: ${(((stages[i + 1]?.at ?? Date.now()) - s.at) / 1000).toFixed(1)} s`));
    console.log(`peak RSS ${(peak / 1e9).toFixed(2)} GB (engine + PGlite + DuckDB); JS heap + buffers peak ${(peakJs / 1e6).toFixed(0)} MB (${((peakJs - baseJs) / 1e6).toFixed(0)} MB above before)`);
    for (const d of details.filter((_, i) => i % Math.max(1, Math.floor(details.length / 6)) === 0)) console.log(`  · ${d}`);
    duck.close();
  }
  clearInterval(mem);
  await pg.close();
}

void main();
