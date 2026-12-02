// Import speed with Job start date, Seniority, Department and Geo location
// mapped (or kept as extras, as before), and the Time in role and distance
// filters at Directory scale. A synthetic Apollo-style file with messy dates
// and locations, imported through the Mac app's directory_import job.
//
//   npx esbuild src/engine/directory/bench-job-start.ts --bundle --platform=node --format=esm \
//     --external:@electric-sql/pglite --outfile=.bench/bench-job-start.mjs \
//     --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
//   ROWS=1000000 MODE=new|extra node .bench/bench-job-start.mjs <work folder on a big disk>
//
// MODE=extra maps the four columns as "Keep as extra" (what 1.2.02 could do); MODE=new uses the suggestions.

import { createWriteStream, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { guessDirectoryMapping, type DirectoryMapping } from "@climbos/leads/directory";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg } from "../local-supabase/pg";
import { handleRest, type RestRequest } from "../local-supabase/rest";
import { loadSchema } from "../local-supabase/schema";
import { openDuck } from "./duck";
import { makeLocalDirectoryImport } from "./import";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { DirectoryModel } from "./merged";
import { directoryRpc } from "./rpc";
import { DirectoryStore } from "./store";

const work = process.argv[2] ?? "/tmp/climbos-bench-job-start";
const ROWS = Number(process.env.ROWS ?? 1_000_000);
const MODE = process.env.MODE === "extra" ? "extra" : "new";
const MIGRATIONS = process.env.MIGRATIONS ?? join(process.cwd(), "..", "..", "supabase", "migrations");

const HEAD = "first_name,last_name,email,title,person_seniority,person_functions,organization_name,organization_primary_domain,person_location_city,person_location_state,person_location_country,person_location_geojson,job_start_date,linkedin_url";
const FIRST = ["James", "Mary", "John", "Patricia", "Robert", "Jennifer", "Michael", "Linda", "William", "Elizabeth"];
const LAST = ["Smith", "Johnson", "Williams", "Brown", "Jones", "Garcia", "Miller", "Davis", "Lee", "Walker"];
const TITLES = [["CTO", "c_suite", "['engineering']"], ["VP Sales", "vp", "['sales']"], ["Software Engineer", "entry", "['engineering']"], ["Head of Marketing", "head", "marketing"], ["Account Executive", "senior", "sales"], ["Recruiter", "entry", "human_resources"]];
// City, state, country and an area's corners as Apollo writes them (lng,lat; lng,lat), or a point, or nothing.
const PLACES: [string, string, string, number, number][] = [
  ["Austin", "TX", "United States", 30.27, -97.74], ["New York", "NY", "United States", 40.71, -74.01], ["Chicago", "IL", "United States", 41.88, -87.63],
  ["Denver", "CO", "United States", 39.74, -104.99], ["Toronto", "ON", "Canada", 43.65, -79.38], ["Sydney", "NSW", "Australia", -33.87, 151.21],
  ["Seattle", "WA", "United States", 47.61, -122.33], ["", "", "", 37.77, -122.42],
];

function dateCell(i: number): string {
  const y = 1996 + (i % 31), m = 1 + (i % 12), d = 1 + (i % 28);
  switch (i % 10) {
    case 0: return `${y}-${String(m).padStart(2, "0")}-01`;
    case 1: return `${y}-${String(m).padStart(2, "0")}`;
    case 2: return `${String(m).padStart(2, "0")}/${y}`;
    case 3: return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${y}`;
    case 4: return String(y);
    case 5: return String(30000 + (i % 15000));
    case 6: return i % 3 ? "2031-01-01" : "1940-05-05";
    case 7: return "";
    case 8: return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    default: return "soon";
  }
}

async function writeCsv(file: string, n: number): Promise<void> {
  const out = createWriteStream(file, { highWaterMark: 4 * 1024 * 1024 });
  const write = (s: string) => (out.write(s) ? Promise.resolve() : new Promise<void>((r) => out.once("drain", () => r())));
  await write(`${HEAD}\n`);
  let buf = "";
  for (let i = 0; i < n; i++) {
    const f = FIRST[i % FIRST.length]!, l = LAST[(i >> 3) % LAST.length]!;
    const [title, sen, fn] = TITLES[i % TITLES.length]!;
    const [city, state, country, lat, lng] = PLACES[i % PLACES.length]!;
    const jitter = ((i * 7919) % 1000) / 10000;
    const geo = i % 11 === 0 ? "NULL" : i % 5 === 0 ? `"${(lat + jitter).toFixed(6)}, ${(lng - jitter).toFixed(6)}"` : `"${(lng - 0.25).toFixed(6)}, ${(lat + 0.2).toFixed(6)}; ${(lng + 0.3).toFixed(6)}, ${(lat - 0.2).toFixed(6)}"`;
    const co = i % 200_000;
    buf += `${f},${l},${f.toLowerCase()}.${l.toLowerCase()}${i}@company${co}.com,${title},${sen},"${fn}",Company ${co},company${co}.com,${city},${state},${country},${geo},${dateCell(i)},${i % 3 ? `https://www.linkedin.com/in/${f.toLowerCase()}-${i}` : ""}\n`;
    if (buf.length > 1_000_000) {
      await write(buf);
      buf = "";
    }
  }
  await write(buf);
  await new Promise<void>((r) => out.end(() => r()));
}

async function main() {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const file = join(work, "apollo.csv");
  let t = Date.now();
  await writeCsv(file, ROWS);
  console.log(`wrote ${ROWS.toLocaleString("en-GB")} rows in ${Date.now() - t} ms`);
  const pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  const admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('owner@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  const duck = await openDuck({ tempDir: join(work, "duck-tmp"), memoryLimit: process.env.MEMORY ?? "2GB" });
  const store = new DirectoryStore(join(work, "directory"), duck);
  const model = await DirectoryModel.open(store, pg.db);
  const schema = await loadSchema(pg.db);
  const rpcs = directoryRpc({ pg, store, model }).rpc;
  const req = (path: string, body: unknown): RestRequest => ({ method: "POST", path, query: new URLSearchParams(), headers: {}, body, role: "authenticated", claims: { sub: admin, email: "owner@example.com" } });
  const rpc = async <T>(name: string, body: unknown) => (await handleRest(pg, () => schema, req(`rpc/${name}`, body), rpcs)).body as T;
  const ws = (await handleRest(pg, () => schema, req("rpc/create_workspace", { ws_name: "Bench", ws_slug: "bench" }))).body as string;

  const pv = await rpc<{ headers: string[]; sample: string[][] }>("climbos_directory_preview", { path: file });
  let mapping: DirectoryMapping;
  t = performance.now();
  if (MODE === "new") {
    const { suggestMapping } = await import("@climbos/leads/directory-fields");
    for (let k = 0; k < 100; k++) suggestMapping(pv.headers, pv.sample);
    mapping = suggestMapping(pv.headers, pv.sample).mapping;
    console.log(`suggestMapping (${pv.headers.length} columns, ${pv.sample.length} rows): ${((performance.now() - t) / 100).toFixed(2)} ms`);
  } else {
    mapping = guessDirectoryMapping(pv.headers);
    for (const h of ["person_seniority", "person_functions", "person_location_geojson", "job_start_date"]) mapping[String(pv.headers.indexOf(h))] = "extra";
  }
  console.log("mapping", JSON.stringify(mapping));
  const { job_id } = await rpc<{ job_id: string }>("climbos_directory_import_local", { name: "Apollo bench", path: file, mapping, keep_blocked: true });
  const task = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(work, "storage"), log: { info: () => {}, warn: () => {} }, model });
  let peakRss = 0;
  const watch = setInterval(() => (peakRss = Math.max(peakRss, process.memoryUsage().rss)), 200);
  t = Date.now();
  await duck.heavy(() => task({ directory_job_id: job_id }, { job: { attempts: 1, max_attempts: 3 } }));
  clearInterval(watch);
  const ms = Date.now() - t;
  const j = (await pg.db.query<{ status: string; progress: Record<string, unknown>; error: string | null }>("select status, progress, error from public.directory_jobs where id = $1", [job_id])).rows[0]!;
  console.log(`import ${MODE}: ${j.status} in ${(ms / 1000).toFixed(1)} s (${Math.round(ROWS / (ms / 1000)).toLocaleString("en-GB")} rows/s), engine peak RSS ${Math.round(peakRss / 1e6)} MB`, j.error ?? "");
  console.log("cleaned", JSON.stringify(j.progress.cleaned ?? null));

  if (MODE === "new") {
    const searches: [string, Record<string, unknown>][] = [
      ["no filter, facets", {}],
      ["time in role 12m + counts", { timeInRole: { preset: "12m" } }],
      ["within 50 km of Chicago", { near: { lat: 41.88, lng: -87.63, km: 50, label: "Chicago" } }],
      ["within 100 mi of Austin + 1-3y", { near: { lat: 30.27, lng: -97.74, km: 160.9, label: "Austin" }, timeInRole: { preset: "1-3y" } }],
      ["within 25 km of Suva (antimeridian, nobody)", { near: { lat: -18.14, lng: 178.44, km: 25, label: "Suva" } }],
    ];
    for (const [label, person] of searches) {
      const times: number[] = [];
      let total = 0;
      for (let k = 0; k < 4; k++) {
        const s0 = performance.now();
        const r = await rpc<{ total: number; tookMs: number }>("climbos_directory_search", { ws, person, facets: ["seniority", "department", "country", "time_in_role"], limit: 25 });
        if (k) times.push(performance.now() - s0);
        total = r.total;
      }
      times.sort((a, b) => a - b);
      console.log(`search ${label}: median ${Math.round(times[1]!)} ms, worst ${Math.round(times[2]!)} ms, ${total.toLocaleString("en-GB")} people`);
    }
  }
  await store.settled();
  duck.close();
  await pg.close();
  rmSync(work, { recursive: true, force: true });
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
