import { mkdtempSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { suggestMapping } from "@climbos/leads/directory-fields";
import type { DirectoryMapping } from "@climbos/leads/directory";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { handleRest, type RestRequest } from "../local-supabase/rest";
import { loadSchema, type SchemaCache } from "../local-supabase/schema";
import { lit, openDuck, rows, type Duck } from "./duck";
import { makeLocalDirectoryRebuild } from "./enrich";
import { makeLocalDirectoryImport } from "./import";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { DirectoryModel } from "./merged";
import { parseToken } from "./model";
import { makeLocalPromoteExtras, promoteDone, queuePromoteExtras } from "./promote";
import { directoryRpc } from "./rpc";
import { DirectoryStore } from "./store";

// Job start date and geo location end to end (owner, 2026-12-02): the import's
// suggestions and parsing, what the merged records keep, "Which source wins",
// the Time in role and distance filters with their counts, adding people to
// leads (and the New in role signal), the one-time promotion of kept columns
// and directories written before these columns existed.

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");

let pg: LocalPg;
let schema: SchemaCache;
let duck: Duck;
let store: DirectoryStore;
let model: DirectoryModel;
let rpcs: ReturnType<typeof directoryRpc>["rpc"];
let admin: string;
let ws: string;
let tmp: string;
let dsA: string;

const req = (method: string, path: string, body?: unknown): RestRequest => ({
  method, path, query: new URLSearchParams(), headers: { prefer: "return=representation" }, body, role: "authenticated", claims: { sub: admin, email: "owner@example.com" },
});
const rpc = async <T = unknown>(name: string, body: unknown = {}) => {
  const r = await handleRest(pg, () => schema, req("POST", `rpc/${name}`, body), rpcs);
  if (r.status >= 400) throw new Error(`${name}: ${JSON.stringify(r.body)}`);
  return r.body as T;
};
const helpers = () => ({ job: { attempts: 1, max_attempts: 3 } });
const people = async <T = Record<string, unknown>>(where: string) => {
  const c = await model.connect();
  try {
    return await rows<T>(c, `select * from ${store.visibleSql()} where ${where} order by id`);
  } finally {
    c.closeSync();
  }
};

type Person = { id: number; full_name: string; job_title: string; seniority: string; department: string; city: string | null; state: string | null; country: string | null; job_start_date: string | null };
type Result = { total: number; people: Person[]; facets: Record<string, { value: string; count: number }[]> };
const search = (person: Record<string, unknown>, facets: string[] = []) => rpc<Result>("climbos_directory_search", { ws, person, facets, limit: 100 });
const names = (r: Result) => r.people.map((p) => p.full_name).sort();

const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
const excel = (d: Date) => String(Math.round((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(1899, 11, 30)) / 86_400_000));
const monthYear = (d: Date) => `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const HEAD = "first_name,last_name,email,title,person_seniority,person_functions,organization_name,organization_primary_domain,person_location_city,person_location_state,person_location_country,person_location_geojson,job_start_date";
const csv = (lines: string[][]) => [HEAD, ...lines.map((l) => l.map((v) => (/[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(","))].join("\n");
const ROWS_A = (): string[][] => [
  ["Ann", "Ash", "ann@acme.io", "CTO", "c_suite", "['engineering']", "Acme", "acme.io", "Austin", "TX", "United States", "30.27, -97.74", iso(daysAgo(40))],
  ["Bob", "Birch", "bob@beta.co", "VP Sales", "vp", "['sales']", "Beta", "beta.co", "", "", "", "-74.0060, 40.7128", "Jun 2017"],
  ["Cat", "Cedar", "cat@gamma.ca", "Software Engineer", "entry", "['engineering']", "Gamma", "gamma.ca", "Toronto", "ON", "Canada", "NULL", "2019"],
  ["Dan", "Dale", "dan@delta.com", "Marketing Manager", "manager", "marketing", "Delta", "delta.com", "Denver", "CO", "US", "garbage", "2031-01-01"],
  ["Eve", "Elm", "eve@epsilon.com", "Account Executive", "senior", "sales", "Epsilon", "epsilon.com", "Round Rock", "TX", "US", '{"type":"Point","coordinates":[-97.9,30.5]}', "1940-05-01"],
  ["Fay", "Fir", "fay@zeta.com", "Head of People", "head", "human_resources", "Zeta", "zeta.com", "Boston", "MA", "US", "-71.06, 42.36", excel(daysAgo(200))],
  ["Gil", "Gum", "gil@eta.com", "CEO", "c_suite", "", "Eta", "eta.com", "", "", "", "2.35, 48.86", "2015-03"],
  ["Hal", "Hazel", "hal@theta.com", "Director of Finance", "director", "finance", "Theta", "theta.com", "Chicago", "IL", "US", "-87.63, 41.88", monthYear(daysAgo(730))],
];

async function importFile(name: string, lines: string[][], mapping?: (m: DirectoryMapping) => DirectoryMapping) {
  const f = join(tmp, `${name}.csv`);
  writeFileSync(f, csv(lines));
  const pv = await rpc<{ headers: string[]; sample: string[][] }>("climbos_directory_preview", { path: f });
  const suggested = suggestMapping(pv.headers, pv.sample).mapping;
  const { job_id } = await rpc<{ job_id: string }>("climbos_directory_import_local", { name, path: f, mapping: mapping ? mapping(suggested) : suggested, keep_blocked: true });
  const task = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(tmp, "storage"), log: { info: () => {}, warn: () => {} }, freeBytes: () => 1e12, model });
  await task({ directory_job_id: job_id }, helpers());
  const j = (await pg.db.query<{ status: string; dataset_id: string; result: Record<string, unknown> | null; progress: Record<string, unknown> }>("select status, dataset_id, result, progress from public.directory_jobs where id = $1", [job_id])).rows[0]!;
  expect(j.status).toBe("done");
  return j;
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "dir-jobstart-"));
  pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('owner@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  duck = await openDuck({ tempDir: join(tmp, "duck-tmp"), threads: 2, memoryLimit: "1GB" });
  store = new DirectoryStore(join(tmp, "directory"), duck);
  model = await DirectoryModel.open(store, pg.db);
  schema = await loadSchema(pg.db);
  ws = (await handleRest(pg, () => schema, req("POST", "rpc/create_workspace", { ws_name: "Roles", ws_slug: "roles" }))).body as string;
  rpcs = directoryRpc({ pg, store, model }).rpc;
  const j = await importFile("apollo-a", ROWS_A());
  dsA = j.dataset_id;
}, 180_000);

afterAll(async () => {
  await store?.settled();
  duck?.close();
  await pg?.close();
});

describe("the import", () => {
  it("suggests every Apollo column, and stores the job start date with its precision", async () => {
    const got = await people<{ email: string; job_start_date: string | null; seniority: string | null; department: string | null; geo: string | null }>("true");
    const by = new Map(got.map((p) => [p.email, p]));
    expect(by.get("ann@acme.io")).toMatchObject({ job_start_date: iso(daysAgo(40)), seniority: "c_suite", department: "engineering", geo: "30.27,-97.74" });
    expect(by.get("bob@beta.co")).toMatchObject({ job_start_date: "2017-06", geo: "40.71,-74.01" });
    expect(by.get("cat@gamma.ca")).toMatchObject({ job_start_date: "2019", geo: null, seniority: "entry" });
    // Future and pre-1950 dates and an unreadable location are left out.
    expect(by.get("dan@delta.com")).toMatchObject({ job_start_date: null, geo: null });
    expect(by.get("eve@epsilon.com")).toMatchObject({ job_start_date: null, geo: "30.5,-97.9" });
    expect(by.get("fay@zeta.com")!.job_start_date).toBe(iso(daysAgo(200)));
    expect(by.get("hal@theta.com")!.job_start_date).toBe(monthYear(daysAgo(730)).split("/").reverse().join("-"));
  });

  it("counts what it read and left out in the clean-up summary", async () => {
    const j = (await pg.db.query<{ result: { cleaned?: Record<string, number> } | null; progress: { cleaned?: Record<string, number> } }>(
      "select result, progress from public.directory_jobs where dataset_id = $1 and kind = 'directory_import'", [dsA])).rows[0]!;
    const cleaned = j.result?.cleaned ?? j.progress.cleaned ?? {};
    expect(cleaned.job_start_bad).toBe(2);
    expect(cleaned.geo_bad).toBe(1);
    expect(cleaned.place_geo).toBeGreaterThanOrEqual(2);
    expect(cleaned.job_start).toBeGreaterThanOrEqual(3);
  });

  it("fills a missing place from coordinates with its own, lower-trust source; blocks by the coordinates' country", async () => {
    const [bob] = await people<{ city: string; state: string; country: string; prov: Record<string, string | null>; src_tok: string }>("email = 'bob@beta.co'");
    expect(bob).toMatchObject({ city: "New York", state: "NY", country: "US" });
    expect(parseToken(bob!.prov.city)!.source).toBe(`geo:ds:${dsA}`);
    expect(parseToken(bob!.prov.country)!.source).toBe(`geo:ds:${dsA}`);
    // Gil's coordinates are in Paris: blocked like any other EU place, so never searchable.
    const [gil] = await people<{ country: string; region_blocked: boolean }>("email = 'gil@eta.com'");
    expect(gil).toMatchObject({ country: "FR", region_blocked: true });
    expect(names(await search({}))).not.toContain("Gil Gum");
  });

  it("shows the file's seniority and department over the title's", async () => {
    const r = await search({});
    expect(r.people.find((p) => p.full_name === "Cat Cedar")).toMatchObject({ seniority: "entry", department: "engineering" });
    expect(r.people.find((p) => p.full_name === "Ann Ash")).toMatchObject({ seniority: "c_suite", job_start_date: iso(daysAgo(40)) });
  });
});

describe("Time in role", () => {
  it("filters by preset and range, a year as 1 January and a month as its 1st, with counts", async () => {
    expect(names(await search({ timeInRole: { preset: "3m" } }))).toEqual(["Ann Ash"]);
    expect(names(await search({ timeInRole: { preset: "12m" } }))).toEqual(["Ann Ash", "Fay Fir"]);
    expect(names(await search({ timeInRole: { preset: "1-3y" } }))).toEqual(["Hal Hazel"]);
    expect(names(await search({ timeInRole: { preset: "3y+" } }))).toEqual(["Bob Birch", "Cat Cedar"]);
    expect(names(await search({ timeInRole: { from: "2019-01-01", to: "2019-01-01" } }))).toEqual(["Cat Cedar"]);
    expect(names(await search({ timeInRole: { from: "2017-06-01", to: "2017-06-01" } }))).toEqual(["Bob Birch"]);
    const r = await search({}, ["time_in_role"]);
    expect(Object.fromEntries(r.facets.time_in_role!.map((f) => [f.value, f.count]))).toEqual({ "3m": 1, "6m": 1, "12m": 2, "1-3y": 1, "3y+": 2 });
    // The counts leave out the Time in role filter itself but keep the others.
    const r2 = await search({ timeInRole: { preset: "3m" }, seniority: ["c_suite", "head"] }, ["time_in_role"]);
    expect(r2.total).toBe(1);
    expect(Object.fromEntries(r2.facets.time_in_role!.map((f) => [f.value, f.count]))).toEqual({ "3m": 1, "6m": 1, "12m": 2 });
  });
});

describe("distance", () => {
  it("finds people within a distance of a place, in km or miles", async () => {
    const austin = { lat: 30.27, lng: -97.74, label: "Austin, TX" };
    expect(names(await search({ near: { ...austin, km: 20 } }))).toEqual(["Ann Ash"]);
    expect(names(await search({ near: { ...austin, km: 25 * 1.609344, unit: "mi" } }))).toEqual(["Ann Ash", "Eve Elm"]);
    expect(names(await search({ near: { lat: 40.73, lng: -74.17, km: 25, label: "Newark, NJ" } }))).toEqual(["Bob Birch"]);
    // Nobody without coordinates, and nonsense is ignored rather than matching everyone.
    expect(names(await search({ near: { lat: 0, lng: -140, km: 100, label: "Pacific" } }))).toEqual([]);
    expect((await search({ near: { lat: 999, lng: 0, km: 5 } })).total).toBe((await search({})).total);
  });
});

describe("Which source wins", () => {
  it("newer wins at equal trust, then the more trusted dataset, then a verified edit", async () => {
    await importFile("apollo-b", [["Bob", "Birch", "bob@beta.co", "VP Sales", "vp", "['sales']", "Beta", "beta.co", "", "", "", "", "2020-01-01"]]);
    expect((await people<{ job_start_date: string }>("email = 'bob@beta.co'"))[0]!.job_start_date).toBe("2020-01-01");
    // The first dataset trusted more: its June 2017 comes back.
    const r = await rpc<{ job_id: string }>("climbos_directory_save_trust", { trust: { [`ds:${dsA}`]: 95 } });
    await makeLocalDirectoryRebuild({ db: pg.db, model, progressEveryMs: 5 })({ directory_job_id: r.job_id }, helpers());
    expect((await people<{ job_start_date: string }>("email = 'bob@beta.co'"))[0]!.job_start_date).toBe("2017-06");
    // A team edit (trust 90) loses to it; a verified edit wins.
    const [bob] = await people<{ id: number }>("email = 'bob@beta.co'");
    await rpc("climbos_directory_edit", { id: bob!.id, field: "job_start_date", value: "March 2018", verified: true });
    await model.applyPending();
    const [after] = await people<{ job_start_date: string; prov: Record<string, string | null> }>("email = 'bob@beta.co'");
    expect(after!.job_start_date).toBe("2018-03");
    expect(parseToken(after!.prov.job_start_date)).toMatchObject({ source: "edit", verified: true });
    await expect(rpc("climbos_directory_edit", { id: bob!.id, field: "job_start_date", value: "next year" })).rejects.toThrow(/isn't valid/);
  });
});

describe("adding people to leads", () => {
  it("copies the job start date and centre, and a new person in role becomes a New in role signal", async () => {
    const ann = (await search({ timeInRole: { preset: "3m" } })).people[0]!;
    await rpc("directory_add_to_leads", { ws, people: [ann.id] });
    const c = (await pg.db.query<{ id: string; job_start_date: string; geo_lat: string; geo_lng: string }>("select id, job_start_date, geo_lat, geo_lng from public.contacts where workspace_id = $1 and email = 'ann@acme.io'", [ws])).rows[0]!;
    expect(c).toMatchObject({ job_start_date: iso(daysAgo(40)) });
    expect(Number(c.geo_lat)).toBe(30.27);
    expect(Number(c.geo_lng)).toBe(-97.74);
    const sig = (await pg.db.query<{ kind: string; title: string; category: string; contact_id: string; event_at: string }>("select kind, title, category, contact_id, event_at from public.company_signals where workspace_id = $1", [ws])).rows;
    const d = daysAgo(40);
    expect(sig).toEqual([expect.objectContaining({ kind: "new_in_role", title: `Started as Chief Technology Officer in ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`, category: "leadership", contact_id: c.id })]);
  });
});

describe("kept columns promoted once", () => {
  it("promotes a job_start_date and geojson kept as extras into their fields, with a live bar", async () => {
    // A file imported as if before the targets existed: both columns kept as extras.
    await importFile("apollo-old", [
      ["Ivy", "Ivy", "ivy@iota.com", "COO", "c_suite", "", "Iota", "iota.com", "", "", "", "-122.42, 37.77; -122.35, 37.81", iso(daysAgo(20))],
      ["Jon", "June", "jon@kappa.com", "Engineer", "", "", "Kappa", "kappa.com", "Seattle", "WA", "US", "", "2016"],
    ], (m) => ({ ...m, "11": "extra", "12": "extra" }));
    expect((await people<{ job_start_date: string | null; extra: string }>("email = 'ivy@iota.com'"))[0]).toMatchObject({ job_start_date: null });
    const id = await queuePromoteExtras(pg.db, store.root, { dispatch: false });
    expect(id).toBeTruthy();
    await makeLocalPromoteExtras({ db: pg.db, model, progressEveryMs: 5 })({ directory_job_id: id! }, helpers());
    const j = (await pg.db.query<{ status: string; result: { jobStart: number; geo: number; places: number; keys: { job_start: string[]; geo: string[] } } }>("select status, result from public.directory_jobs where id = $1", [id])).rows[0]!;
    expect(j.status).toBe("done");
    expect(j.result.keys).toEqual({ job_start: ["job_start_date"], geo: ["person_location_geojson"] });
    expect(j.result.jobStart).toBe(2);
    expect(j.result.geo).toBe(1);
    const [ivy] = await people<{ job_start_date: string; geo: string; city: string; country: string; prov: Record<string, string | null> }>("email = 'ivy@iota.com'");
    expect(ivy).toMatchObject({ job_start_date: iso(daysAgo(20)), geo: "37.79,-122.38;37.77,-122.42,37.81,-122.35", city: "San Francisco", country: "US" });
    expect(parseToken(ivy!.prov.city)!.source).toMatch(/^geo:ds:/);
    expect(names(await search({ timeInRole: { preset: "3m" } }))).toEqual(["Ann Ash", "Ivy Ivy"]);
    // Once only.
    expect(promoteDone(store.root)).toBe(true);
    expect(await queuePromoteExtras(pg.db, store.root, { dispatch: false })).toBeNull();
  });
});

describe("a directory written before these columns", () => {
  it("still reads, searches and rebuilds through the schema stubs", async () => {
    // Rewrite the current files without the new columns (as 1.2.02 wrote them).
    const c = await model.connect();
    try {
      const drop = ["job_start_date", "seniority", "department", "geo"];
      const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith(".parquet") ? [join(d, e.name)] : []));
      const peopleFiles = walk(join(store.root, store.manifest.people!));
      for (const f of peopleFiles) {
        await c.run(`copy (select * exclude (${drop.join(", ")}), {${["email", "full_name", "title", "city", "country"].map((x) => `'${x}': prov.${x}`).join(", ")}} as prov from read_parquet(${lit(f)})) to ${lit(`${f}.old`)} (format parquet)`);
        renameSync(`${f}.old`, f);
      }
      const [n] = await rows<{ n: number }>(c, `select count(*) as n from ${store.visibleSql()} where job_start_date is null`);
      expect(n!.n).toBeGreaterThan(0);
    } finally {
      c.closeSync();
    }
    // Searches and filters still answer (nothing has a job start in the rewritten files until a rebuild).
    expect((await search({})).total).toBeGreaterThan(0);
    const id = (await pg.db.query<{ id: string }>(`insert into public.directory_jobs (kind, payload, progress) values ('directory_rebuild', '{"full": true}', '{}') returning id`)).rows[0]!.id;
    await makeLocalDirectoryRebuild({ db: pg.db, model, progressEveryMs: 5 })({ directory_job_id: id }, helpers());
    // Source rows kept the values: a rebuild brings them back.
    expect(names(await search({ timeInRole: { preset: "3m" } }))).toEqual(["Ann Ash", "Ivy Ivy"]);
  });
});
