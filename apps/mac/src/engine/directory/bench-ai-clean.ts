// The Directory's AI clean-up at scale (docs/mac-architecture-plan.md, stage 2, "AI clean-up"): writes a synthetic
// contact file with messy titles (English, German, French, Spanish, regions), industries, places, company name
// variants and junk rows, imports it, runs the clean-up with the real local models (the climbos-models CLI, the
// same Rust code as the app's shell), and reports the distinct values found, time per phase, peak memory of the
// engine, DuckDB's process and the models' process (physical footprint), search latency while the pass runs
// against before it, and the cache hit rate when a second import repeats values.
//
//   npx esbuild src/engine/directory/bench-ai-clean.ts --bundle --platform=node --format=esm \
//     --external:@electric-sql/pglite --outfile=.bench/bench-ai-clean.mjs \
//     --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
//   ROWS=1000000 MEMORY=2GB MODELS_BIN=<climbos-models> MODELS=<folder> TIER=16gb node .bench/bench-ai-clean.mjs <scratch folder>

import { execFile } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import type { CleanModels } from "@climbos/leads/directory-clean";
import type { ModelTier } from "@climbos/leads/models";
import { cliModels } from "../../../../../packages/leads/quality/cli-models";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg } from "../local-supabase/pg";
import { handleRest } from "../local-supabase/rest";
import { loadSchema } from "../local-supabase/schema";
import { makeLocalDirectoryAiClean, queueAiClean } from "./ai-clean/job";
import { openDuck } from "./duck";
import { makeLocalDirectoryImport } from "./import";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { DirectoryModel } from "./merged";
import { directoryRpcOverrides } from "./rpc";
import { DirectoryStore } from "./store";

const work = process.argv[2] ?? "/tmp/climbos-bench-ai";
const ROWS = Number(process.env.ROWS ?? 1_000_000);
const ROWS2 = Number(process.env.ROWS2 ?? Math.round(ROWS / 5));
const MIGRATIONS = process.env.MIGRATIONS ?? join(process.cwd(), "..", "..", "supabase", "migrations");
const BIN = process.env.MODELS_BIN ?? join(homedir(), ".climbos-worktrees/clusters/apps/mac/src-tauri/target/release/climbos-models");
const MODELS = process.env.MODELS ?? join(homedir(), ".climbos-worktrees/stage2b-models/models");
const TIER = (process.env.TIER ?? "16gb") as ModelTier | "none";

// Titles: most are ones the import's rules place; the rest is what the pass works on.
const PLACED = ["CEO", "Founder", "VP Sales", "Head of Marketing", "Software Engineer", "Account Executive", "Operations Manager", "CFO", "HR Manager", "Product Manager", "Office Manager", "Customer Success Manager"];
const FOREIGN = [
  "Vertriebsleiterin", "Leiter Einkauf", "Teamleiter Kundenservice", "Geschäftsführer", "Softwareentwickler", "Personalreferentin", "Buchhalterin", "Marketingleiter",
  "Projektleiter Bau", "Rechtsanwältin", "Systemadministrator", "Lagerleiter", "Produktmanagerin", "Mediengestalterin", "Directeur commercial", "Responsable comptabilité",
  "Développeur full stack", "Chargée de communication", "Acheteur", "Responsable logistique", "Juriste", "Comptable", "Chargé de recrutement", "Conseillère clientèle",
  "Jefe de ventas", "Directora de marketing", "Gerente general", "Desarrolladora web", "Responsable de compras", "Contable", "Abogada", "Asesora comercial", "Jefe de producto",
];
const ODD = ["Store Associate", "Barista", "Warehouse Associate", "Plant Manager", "Electrician", "Truck Driver", "Copy Chief", "Growth Hacker", "Solutions Consultant", "Implementation Specialist", "Data Scientist", "Talent Partner", "Line Cook", "Cashier", "Welder", "Machinist", "Dispatcher", "Estimator", "Superintendent", "Foreman"];
const REGIONS = ["EMEA", "APAC", "LATAM", "DACH", "North America", "France", "Germany"];
const INDUSTRIES = ["Software", "Retail", "Maschinenbau", "Services informatiques", "Construcción", "Immobilier", "Versicherungsmakler", "Logistikdienstleister", "Plumbing contractor", "Dental clinic", "B2B SaaS platform", "Craft brewery", "Commercial cleaning", "Medical billing", "Agroalimentaire", "Consultoría"];
const PLACES: [string, string, string][] = [
  ["Austin", "TX", "US"], ["Denver", "CO", "US"], ["Chicago", "IL", "US"], ["Toronto", "ON", "CA"], ["Sydney", "NSW", "AU"], ["Seattle", "WA", "US"],
  ["Austin, Texas", "", ""], ["Greater Boston", "", ""], ["San Francisco Bay Area", "", ""], ["Toronto, Ontario, Canada", "", ""], ["Remote", "", ""], ["Seattle WA", "", ""],
];
const MORE_CITIES: [string, string, string][] = [
  ["Munich", "Bavaria", "Germany"], ["Lyon", "Auvergne-Rhône-Alpes", "France"], ["Valencia", "Comunidad Valenciana", "Spain"], ["Austin", "Texas", "USA"], ["Boston", "MA", "USA"],
  ["Toronto", "Ontario", "Canada"], ["Melbourne", "Victoria", "Australia"], ["Portland", "Oregon", "US"], ["Calgary", "Alberta", "Canada"], ["Phoenix", "Arizona", "United States"],
  ["Dublin", "Leinster", "Ireland"], ["Mexico City", "CDMX", "Mexico"], ["São Paulo", "SP", "Brazil"], ["Bangalore", "Karnataka", "India"], ["Singapore", "Central", "Singapore"],
];
const FIRST = ["James", "Mary", "John", "Patricia", "Robert", "Jennifer", "Michael", "Linda", "Ana", "Seán", "Zoë", "Nguyen"];
const LAST = ["Smith", "Johnson", "Brown", "Garcia", "Miller", "Davis", "Martinez", "Lee", "Walker", "Hall", "Young", "King"];

/** A row's title: 70% placed by the import; the rest foreign, odd, numbered variants and regions (many distinct values). */
function titleOf(p: number): string {
  const r = p % 100;
  if (r < 70) return PLACED[p % PLACED.length]!;
  if (r < 82) return FOREIGN[p % FOREIGN.length]!;
  if (r < 92) return `${ODD[p % ODD.length]!}${p % 4 === 0 ? ` ${["I", "II", "III", "IV"][(p >> 2) % 4]}` : ""}`;
  // Long tail (tens of thousands of distinct titles, as real files have): odd titles with a team, site or shift, and
  // titles with a region.
  if (r < 96) {
    const h = Math.imul(p, 2654435761) >>> 0;
    return `${ODD[h % ODD.length]!} ${["Shift", "Site", "Team", "Unit", "Store"][(h >>> 5) % 5]} ${(h >>> 8) % 4000}`;
  }
  return `${PLACED[p % PLACED.length]!} (${REGIONS[p % REGIONS.length]!})`;
}

async function writeCsv(file: string, n: number, offset: number): Promise<void> {
  const out = createWriteStream(file, { highWaterMark: 4 * 1024 * 1024 });
  const write = (s: string) => (out.write(s) ? Promise.resolve() : new Promise<void>((r) => out.once("drain", () => r())));
  await write("Name,Email,Company,Website,Title,City,State,Country,Industry\n");
  let buf = "";
  for (let i = 0; i < n; i++) {
    const p = i + offset;
    const co = p % 80_000;
    const f = FIRST[p % FIRST.length]!;
    const l = LAST[(p >> 3) % LAST.length]!;
    let name = `${f} ${l}`;
    let email = `${f.toLowerCase().replace(/[^a-z]/g, "")}.${l.toLowerCase()}${p}@company${co}.com`;
    // Junk: team inboxes without a name (1%), with a name (0.5%), test names (0.3%), digits (0.2%).
    const j = p % 1000;
    if (j < 10) (name = ""), (email = `${["info", "sales", "office", "kontakt", "contact"][p % 5]}@company${co}.com`);
    else if (j < 15) email = `${["info", "hello", "support"][p % 3]}@company${co}.com`;
    else if (j < 18) name = `Demo User ${p % 50}`;
    else if (j < 20) name = `Customer ${p % 9000}`;
    // Company names written three ways per domain.
    const coName = [`Company ${co} Inc`, `COMPANY ${co} HOLDINGS LTD.`, `Company ${co}`][p % 3 === 0 && co % 4 === 0 ? 1 : p % 7 === 0 ? 2 : 0]!;
    // Places: mostly clean, 6% messy, 1% a street address.
    let [city, state, country] = PLACES[p % 6]!;
    if (p % 100 < 6) [city, state, country] = PLACES[6 + (p % 6)]!;
    // Messy forms of many cities ("City, Region, Country", "Greater City Area", "City 12345").
    else if (p % 100 < 9) {
      const c = MORE_CITIES[(p * 3) % MORE_CITIES.length]!;
      [city, state, country] = [[`${c[0]}, ${c[1]}`, `Greater ${c[0]} Area`, `${c[0]} ${10000 + (p % 89999)}`, `${c[0]}, ${c[1]}, ${c[2]}`][(p >> 2) % 4]!, "", ""];
    } else if (p % 100 === 9) [city, state, country] = [`${100 + (p % 900)} Main St, Springfield, IL 62704`, "", ""];
    // Industry text: one of the list, or two of them combined, with a few ways of writing them (about 1,500 distinct).
    const a = INDUSTRIES[co % INDUSTRIES.length]!;
    const b = INDUSTRIES[(co >> 4) % INDUSTRIES.length]!;
    const ind = co % 3 === 0 ? a : `${a}${[" & ", " / ", ", "][co % 3]}${b}${["", " services", " (B2B)", " company", " sector"][(co >> 8) % 5]}`;
    const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    buf += `${q(name)},${email},${q(coName)},company${co}.com,${q(titleOf(p))},${q(city)},${state},${country},${q(ind)}\n`;
    if (buf.length > 1_000_000) {
      await write(buf);
      buf = "";
    }
  }
  await write(buf);
  await new Promise<void>((r) => out.end(() => r()));
}

const footprint = (pid: number) =>
  new Promise<number>((resolve) =>
    execFile("footprint", ["-p", String(pid)], (err, out) => {
      const m = /Footprint:\s*([\d.]+)\s*(KB|MB|GB)/.exec(String(out));
      resolve(err || !m ? 0 : Number(m[1]) * ({ KB: 1e3, MB: 1e6, GB: 1e9 } as Record<string, number>)[m[2]!]!);
    }),
  );
const mb = (b: number) => `${Math.round(b / 1e6)} MB`;
const pct = (xs: number[], q: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))]! : 0);

async function main() {
  mkdirSync(work, { recursive: true });
  rmSync(join(work, "directory"), { recursive: true, force: true });
  const csv1 = join(work, `ai-people-${ROWS}.csv`);
  const csv2 = join(work, `ai-people-b-${ROWS2}.csv`);
  if (!existsSync(csv1)) await writeCsv(csv1, ROWS, 0);
  // The second file: new people, the same kinds of values (titles, industries, places repeat).
  if (!existsSync(csv2)) await writeCsv(csv2, ROWS2, ROWS);
  console.log(`files: ${mb(statSync(csv1).size)} (${ROWS} rows), ${mb(statSync(csv2).size)} (${ROWS2} rows)`);

  const pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  const schema = await loadSchema(pg.db);
  const admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('bench@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  const caller = { role: "authenticated" as const, claims: { sub: admin } };
  const duck = await openDuck({ tempDir: join(work, "directory", "tmp"), memoryLimit: process.env.MEMORY ?? "2GB", threads: process.env.THREADS ? Number(process.env.THREADS) : undefined });
  const store = new DirectoryStore(join(work, "directory"), duck);
  const model = await DirectoryModel.open(store, pg.db, { info: () => {}, warn: console.warn });
  const overrides = directoryRpcOverrides({ pg, store, model });
  const call = async (path: string, body: unknown) => (await handleRest(pg, () => schema, { method: "POST", path, query: new URLSearchParams(), headers: {}, body, ...caller }, overrides)).body;
  const ws = (await call("rpc/create_workspace", { ws_name: "Bench", ws_slug: "bench" })) as string;

  // Memory: physical footprint of this process (the engine), DuckDB's process and the models' process, once a second.
  let phase = "setup";
  let modelsPid: number | null = null;
  const peaks = new Map<string, { engine: number; duck: number; models: number; total: number }>();
  const foot = setInterval(() => {
    const at = phase;
    const dp = duck.pid();
    void Promise.all([footprint(process.pid), dp ? footprint(dp) : 0, modelsPid ? footprint(modelsPid) : 0]).then(([e, d, m]) => {
      const p = peaks.get(at) ?? { engine: 0, duck: 0, models: 0, total: 0 };
      peaks.set(at, { engine: Math.max(p.engine, e), duck: Math.max(p.duck, d), models: Math.max(p.models, m), total: Math.max(p.total, e + d + m) });
    });
  }, 1000);

  const importFile = async (name: string, file: string) => {
    const pv = (await call("rpc/climbos_directory_preview", { path: file })) as { headers: string[] };
    const { job_id } = (await call("rpc/climbos_directory_import_local", { name, path: file, mapping: guessDirectoryMapping(pv.headers), keep_blocked: true })) as { job_id: string };
    const task = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(work, "storage"), log: { info: () => {}, warn: console.warn }, model });
    const t = Date.now();
    await duck.heavy(() => task({ directory_job_id: job_id }, { job: { attempts: 1, max_attempts: 3 } }));
    duck.recycle();
    const ds = (await pg.db.query<{ dataset_id: string }>("select dataset_id from public.directory_jobs where id = $1", [job_id])).rows[0]!.dataset_id;
    return { ds, secs: (Date.now() - t) / 1000 };
  };

  const searches = [
    { person: { department: ["sales"] }, facets: ["seniority", "department", "country"] },
    { person: { seniority: ["head", "director"], countries: ["US"] }, company: { industries: { include: ["software"] } } },
    { keywords: "manager", person: { department: ["operations"] } },
  ];
  const searchOnce = async (i: number) => {
    const t = performance.now();
    await call("rpc/climbos_directory_search", { ws, limit: 25, ...searches[i % searches.length] });
    return performance.now() - t;
  };

  phase = "import";
  const imp1 = await importFile("Bench A", csv1);
  console.log(`import A: ${imp1.secs.toFixed(1)} s`);
  phase = "idle";
  const before: number[] = [];
  for (let i = 0; i < 9; i++) before.push(await searchOnce(i));

  // The models (the same Rust code as the app's shell).
  let models: CleanModels | null = null;
  let close = () => {};
  if (TIER !== "none") {
    const cli = cliModels(BIN, MODELS, TIER);
    const status = (await cli.status()) as { pid?: number };
    void status;
    models = { ...cli, versions: { embed: cli.has.embed ? "e5-small@614241f" : null, entities: cli.has.entities ? "gliner-multi@6ddaeb9" : null, llm: cli.has.llm ? (TIER === "24gb" ? "qwen3-4b@bc64014" : "qwen3-1.7b@d7f544e") : null } };
    if (TIER === "8gb") models.has = { ...models.has, llm: false };
    close = () => cli.close();
    // The CLI's pid, for its footprint.
    modelsPid = await new Promise<number | null>((resolve) => execFile("pgrep", ["-n", "-f", BIN], (err, out) => resolve(err ? null : Number(String(out).trim()) || null)));
  }

  const runClean = async (ds: string, label: string) => {
    const id = (await queueAiClean(pg.db, { dataset_id: ds, mode: "run", dispatch: false }))!;
    const task = makeLocalDirectoryAiClean({ db: pg.db, model, models: async () => models, progressEveryMs: 200, qwenMax: Number(process.env.QWEN_MAX ?? 50) });
    // Phase timings from the job's own progress; searches every 2 s while it runs; the event loop's delay.
    const stages: { stage: string; at: number }[] = [];
    let last = "";
    const t0 = Date.now();
    const watch = setInterval(() => {
      void pg.db.query<{ progress: { stage?: string } }>("select progress from public.directory_jobs where id = $1", [id]).then((r) => {
        const s = r.rows[0]?.progress?.stage ?? "";
        if (s && s !== last) {
          stages.push({ stage: s, at: Date.now() - t0 });
          last = s;
          phase = `${label}: ${s}`;
        }
      });
    }, 100);
    const during: number[] = [];
    let searching = true;
    const loop = (async () => {
      let i = 0;
      while (searching) {
        during.push(await searchOnce(i++));
        await new Promise((r) => setTimeout(r, 2000));
      }
    })();
    const lag = monitorEventLoopDelay({ resolution: 20 });
    lag.enable();
    await duck.heavy(() => task({ directory_job_id: id }, { job: { attempts: 1, max_attempts: 3 } }));
    duck.recycle();
    lag.disable();
    searching = false;
    await loop;
    clearInterval(watch);
    const total = (Date.now() - t0) / 1000;
    const job = (await pg.db.query<{ status: string; result: { fields: Record<string, { found: number; cached: number; rules: number; models: number; qwen: number; auto: number; review: number; rows_auto: number }>; applied: unknown } }>("select status, result from public.directory_jobs where id = $1", [id])).rows[0]!;
    const per = stages.map((s, i) => ({ stage: s.stage, secs: Math.round(((stages[i + 1]?.at ?? total * 1000) - s.at) / 100) / 10 }));
    return { status: job.status, total: Math.round(total * 10) / 10, fields: job.result?.fields, applied: job.result?.applied, per, during, lag: { p50: lag.percentile(50) / 1e6, p99: lag.percentile(99) / 1e6, max: lag.max / 1e6 } };
  };

  const a = await runClean(imp1.ds, "clean A");
  console.log(`clean A: ${a.status} in ${a.total} s`);
  console.log(JSON.stringify({ fields: a.fields, applied: a.applied, per: a.per }, null, 1));
  phase = "import B";
  const imp2 = await importFile("Bench B", csv2);
  const b = await runClean(imp2.ds, "clean B");
  console.log(`clean B: ${b.status} in ${b.total} s`);
  close();
  clearInterval(foot);
  await new Promise((r) => setTimeout(r, 1200));
  const hit = (f: Record<string, { found: number; cached: number }> | undefined) =>
    Object.fromEntries(Object.entries(f ?? {}).filter(([k]) => k !== "junk").map(([k, v]) => [k, { found: v.found, cached: v.cached, rate: v.found ? Math.round((v.cached / v.found) * 1000) / 10 : null }]));
  const report = {
    rows: ROWS,
    rows2: ROWS2,
    tier: TIER,
    heavyCap: duck.memoryLimit,
    import: { a: imp1.secs, b: imp2.secs },
    cleanA: { total: a.total, per: a.per, fields: a.fields, applied: a.applied },
    cleanB: { total: b.total, per: b.per, fields: b.fields, cacheHits: hit(b.fields) },
    searchMs: {
      before: { p50: Math.round(pct(before, 0.5)), p95: Math.round(pct(before, 0.95)), n: before.length },
      duringA: { p50: Math.round(pct(a.during, 0.5)), p95: Math.round(pct(a.during, 0.95)), max: Math.round(Math.max(...a.during)), n: a.during.length },
    },
    eventLoopMs: a.lag,
    peaks: Object.fromEntries([...peaks].map(([k, v]) => [k, { engine: mb(v.engine), duck: mb(v.duck), models: mb(v.models), total: mb(v.total) }])),
  };
  console.log(JSON.stringify(report, null, 2));
  writeFileSync(join(work, "bench-ai-clean.json"), JSON.stringify(report, null, 2));
  await store.settled();
  duck.close();
  await pg.close();
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
