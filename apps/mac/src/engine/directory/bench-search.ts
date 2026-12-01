// Directory search timings on a directory a bench run left (bench.ts), without importing again:
//   npx esbuild src/engine/directory/bench-search.ts --bundle --platform=node --format=esm \
//     --external:@electric-sql/pglite '--external:@duckdb/*' --outfile=.bench/bench-search.mjs \
//     --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
//   EVERYDAY=512MB RUNS=5 node .bench/bench-search.mjs <work folder>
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
  console.log(`${store.manifest.totals.people.toLocaleString("en-GB")} people; everyday cap ${duck.everydayLimit}; search index ${model.search.textPath() ? "on" : "off"}`);
  for (const [label, body] of [
    ["no filters + 4 facets", { ws, limit: 25, facets: ["country", "seniority", "department", "employees_band"] }],
    ["title include + country + employees band", { ws, limit: 25, person: { titles: { include: ["sales", "growth"] }, countries: ["US"] }, company: { employees: { bands: ["51-200", "201-500"] } } }],
    ["keywords + industry + facets", { ws, limit: 25, keywords: "mary", company: { industries: { include: ["software"] } }, facets: ["industry", "state"] }],
    ["sort by employees, page 1", { ws, limit: 50, sort: { field: "employees", dir: "desc" } }],
    ["keyword name word", { ws, limit: 25, keywords: "patricia" }],
    ["two keywords + facets", { ws, limit: 25, keywords: "mary smith", facets: ["country", "seniority"] }],
    ["keyword prefix + country", { ws, limit: 25, keywords: "gro", person: { countries: ["US"] } }],
  ] as const) {
    const ms: number[] = [];
    let total = 0;
    for (let i = 0; i < RUNS; i++) {
      const t = Date.now();
      const r = (await call("rpc/climbos_directory_search", body)) as { total: number };
      ms.push(Date.now() - t);
      total = r.total;
    }
    ms.sort((a, b) => a - b);
    console.log(`${label}: ${total.toLocaleString("en-GB")} in median ${ms[Math.floor(ms.length / 2)]} ms (min ${ms[0]}, max ${ms.at(-1)})`);
  }
  console.log(`process footprint after searches ${((await duck.rss()) / 1e9).toFixed(2)} GB`);
  duck.close();
  await pg.close();
  process.exit(0);
}

void main();
