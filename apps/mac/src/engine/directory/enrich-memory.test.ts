import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import type { EmailCheck } from "@climbos/leads";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { handleRest, type RestRequest } from "../local-supabase/rest";
import { loadSchema, type SchemaCache } from "../local-supabase/schema";
import { defaultEverydayLimit, everydayLimitFor, openDuck, type Duck } from "./duck";
import { enrichSetupNote, makeLocalDirectoryEnrich, SETUP_LINK } from "./enrich";
import { makeLocalDirectoryImport } from "./import";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { DirectoryModel } from "./merged";
import { directoryRpcOverrides } from "./rpc";
import { DELTA_COMPACT_AT, DirectoryStore } from "./store";

// Directory enrichment under a small memory cap (bench-enrich.ts measures the full size): an Apollo-like dataset with
// many repeats and unusable rows, enriched per dataset and for the whole directory; resuming after a failure; Retry on
// a failed job; and the note that says why a run made no paid checks.

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");

let tmp: string;
let pg: LocalPg;
let schema: SchemaCache;
let duck: Duck;
let store: DirectoryStore;
let model: DirectoryModel;
let overrides: ReturnType<typeof directoryRpcOverrides>;
let admin: string;
let datasetId: string;

const req = (path: string, body?: unknown): RestRequest => ({ method: "POST", path, query: new URLSearchParams(), headers: {}, body, role: "authenticated", claims: { sub: admin, email: "owner@example.com" } });
const rpc = async <T = unknown>(name: string, body: unknown = {}) => {
  const r = await handleRest(pg, () => schema, req(`rpc/${name}`, body), overrides);
  if (r.status >= 400) throw new Error(JSON.stringify(r.body));
  return r.body as T;
};
const jobRow = async (id: string) =>
  (await pg.db.query<{ status: string; error: string | null; attempts: number; progress: Record<string, unknown> }>("select status, error, attempts, progress from public.directory_jobs where id = $1", [id])).rows[0]!;
const startEnrich = async (dataset: string | null, budget = 0) => {
  const id = await rpc<string>("admin_directory_start_enrich", { dataset_in: dataset, max_people_in: 250_000, linkedin_budget_in: budget, recheck_in: dataset === null });
  // The test runs the task itself (no worker queue here).
  await pg.db.query("update public.directory_jobs set status = 'queued' where id = $1", [id]);
  return id;
};
const valid = async (email: string): Promise<EmailCheck> => ({ email, status: "valid", reason: "", checks: { syntax: true, disposable: false, role: false, mx: true, mxHosts: [] } });

/** About 52% unusable rows (no email, no LinkedIn), then `people` people and repeats of them, with Apollo's wide columns. */
function apolloCsv(file: string, rows: number, people: number): void {
  const head = "First Name,Last Name,Title,Company,Email,Email Status,Seniority,First Phone,# Employees,Industry,Keywords,Person Linkedin Url,Website,City,State,Country,SEO Description,Technologies";
  const out = [head];
  let v = 0;
  for (let i = 0; i < rows; i++) {
    const bad = i % 25 < 13;
    const p = bad ? i : v < people ? v : (v * 7919) % people;
    if (!bad) v++;
    const co = p % 2000;
    const email = bad ? (i % 3 ? "" : "n/a") : `person.${p}@company${co}.com`;
    out.push(
      [`First${p % 50}`, `Last${p % 97}`, "VP Sales", `Company ${co}`, email, "Verified", "vp", `+1 512 ${String(2_000_000 + p).slice(0, 3)} ${String(2_000_000 + p).slice(3)}`, "45", "Computer Software",
        '"saas, b2b, crm, analytics, outbound, lead generation"', !bad && p % 3 === 0 ? `http://www.linkedin.com/in/first-last-${p}` : "", `http://www.company${co}.com`, "Austin", "Texas", "United States",
        '"Company software that helps sales teams find, contact and close more customers with less manual work."', '"Salesforce, HubSpot, Slack, AWS"'].join(","),
    );
  }
  writeFileSync(file, out.join("\n"));
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "dir-enrich-mem-"));
  pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('owner@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  // Imports get the heavy cap; enrichment below runs under the everyday one, 160 MB (the 1.2.02 statement that picked
  // a batch ran out of memory here on the first batch of the whole directory).
  duck = await openDuck({ tempDir: join(tmp, "duck-tmp"), threads: 4, memoryLimit: "2GB", everydayLimit: "160MB" });
  store = new DirectoryStore(join(tmp, "directory"), duck);
  model = await DirectoryModel.open(store, pg.db);
  schema = await loadSchema(pg.db);
  overrides = directoryRpcOverrides({ pg, store, model });
  const csv = join(tmp, "apollo.csv");
  apolloCsv(csv, 40_000, 8_000);
  const pv = await rpc<{ headers: string[] }>("climbos_directory_preview", { path: csv });
  const started = await rpc<{ job_id: string; dataset_id: string }>("climbos_directory_import_local", { name: "Apollo-like", path: csv, mapping: guessDirectoryMapping(pv.headers) });
  datasetId = started.dataset_id;
  const task = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(tmp, "storage"), log: { info: () => {}, warn: () => {} }, freeBytes: () => 1e12, model });
  await duck.heavy(() => task({ directory_job_id: started.job_id }, { job: { attempts: 1, max_attempts: 1 } }));
  expect((await jobRow(started.job_id)).status).toBe("done");
}, 240_000);

afterAll(async () => {
  await model?.stop().catch(() => {});
  await store?.settled();
  duck?.close();
  await pg?.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("enrichment under a small memory cap", () => {
  it("enriches a dataset in batches of 500 (paid checks on) and the whole directory, and keeps the delta files few", async () => {
    // Batches of 500, as when Reacher or a search key paces the run: 16 change batches, so the deltas are folded.
    const enrich = makeLocalDirectoryEnrich({ db: pg.db, model, checkEmail: valid, reacher: null, searchService: async () => null, progressEveryMs: 50, batchSize: 500 });
    const ds = await startEnrich(datasetId);
    const t = Date.now();
    await enrich({ directory_job_id: ds }, { job: { attempts: 1, max_attempts: 1 } });
    const j = await jobRow(ds);
    expect(j.error).toBeNull();
    expect(j.status).toBe("done");
    expect(j.progress.processed).toBe(8_000);
    expect((store.manifest.delta ?? []).length).toBeLessThan(DELTA_COMPACT_AT);
    // The whole directory, everyone checked again (recheck), in batches of 5,000 (free checks only).
    const all = await startEnrich(null);
    await makeLocalDirectoryEnrich({ db: pg.db, model, checkEmail: valid, reacher: null, searchService: async () => null, progressEveryMs: 50 })({ directory_job_id: all }, { job: { attempts: 1, max_attempts: 1 } });
    const a = await jobRow(all);
    expect(a.error).toBeNull();
    expect(a.status).toBe("done");
    expect(a.progress.processed).toBe(8_000);
    console.log(`enrich at 160 MB: 8,000 people twice in ${Date.now() - t} ms; ${(store.manifest.delta ?? []).length} delta files`);
    expect(readdirSync(join(tmp, "directory", "delta")).length).toBeLessThan(DELTA_COMPACT_AT);
    // Every person once in the merged records (the folded deltas lose nobody and double nobody).
    const c = await model.connect();
    try {
      const r = await c.runAndReadAll(`select count(*) as n, count(distinct id) as d, count(*) filter (where email_status = 'valid') as v from ${store.visibleSql()}`);
      const [row] = r.getRowObjectsJS() as { n: bigint; d: bigint; v: bigint }[];
      expect(Number(row!.n)).toBe(Number(row!.d));
      expect(Number(row!.v)).toBe(8_000);
    } finally {
      c.closeSync();
    }
  }, 240_000);

  it("carries on after the last saved batch when a run fails, and Retry queues a failed job with its progress", async () => {
    const checked: string[] = [];
    let failAfter = 1_200;
    const flaky = async (email: string) => {
      if (checked.length >= failAfter) throw new Error("Out of memory: simulated");
      checked.push(email);
      return valid(email);
    };
    const enrich = makeLocalDirectoryEnrich({ db: pg.db, model, checkEmail: flaky, reacher: null, searchService: async () => null, progressEveryMs: 50, batchSize: 500, concurrency: 1 });
    const id = await startEnrich(datasetId);
    await pg.db.query("update public.directory_jobs set payload = payload || '{\"recheck\": true}'::jsonb where id = $1", [id]);
    // The only attempt fails in the third batch: two batches (1,000 people) are saved.
    await enrich({ directory_job_id: id }, { job: { attempts: 1, max_attempts: 1 } }).catch(() => {});
    let j = await jobRow(id);
    expect(j.status).toBe("failed");
    expect(j.progress.processed).toBe(1_000);
    const lastId = Number(j.progress.last_id);
    expect(lastId).toBeGreaterThan(0);
    // Retry: queued again, fresh attempts, progress kept.
    expect(await rpc("climbos_directory_retry_job", { job_in: id })).toMatchObject({ queued: true });
    j = await jobRow(id);
    expect(j).toMatchObject({ status: "queued", attempts: 0, error: null });
    expect(j.progress.last_id).toBe(lastId);
    await expect(rpc("climbos_directory_retry_job", { job_in: id })).rejects.toThrow(/Only a failed job/);
    // The retried run starts after the last saved batch: the 200 people of the failed batch again, nobody before.
    failAfter = Infinity;
    const before = checked.length;
    await enrich({ directory_job_id: id }, { job: { attempts: 1, max_attempts: 3 } });
    j = await jobRow(id);
    expect(j.status).toBe("done");
    expect(j.progress.processed).toBe(8_000);
    expect(checked.length - before).toBe(8_000 - 1_000);
  }, 240_000);

  it("says why a run made no paid checks, with the link to Admin › API keys", async () => {
    const id = await startEnrich(datasetId, 25);
    await makeLocalDirectoryEnrich({ db: pg.db, model, checkEmail: valid, reacher: null, searchService: async () => null, progressEveryMs: 50 })({ directory_job_id: id }, { job: { attempts: 1, max_attempts: 1 } });
    const j = await jobRow(id);
    expect(j.progress.note).toMatch(/No LinkedIn lookups: add a web search key/);
    expect(j.progress.note).toMatch(/Mailbox checks are off: add the Reacher key/);
    expect(j.progress.setup_link).toBe(SETUP_LINK);
    expect(enrichSetupNote({ budget: 0, search: true, reacher: true })).toBe("No LinkedIn lookups: this run's search budget was 0.");
    expect(enrichSetupNote({ budget: 10, search: true, reacher: true })).toBeUndefined();
    expect(enrichSetupNote({ budget: 0, search: false, reacher: true })).toMatch(/budget was 0, and no web search key/);
  }, 120_000);
});

describe("the everyday cap", () => {
  it("is 512 MB up to 16 GB of memory and 1 GB from 24 GB, at least 1 GB at 20M people, never above the heavy cap", () => {
    const gb = 1024 ** 3;
    expect(defaultEverydayLimit(16 * gb)).toBe("512MB");
    expect(defaultEverydayLimit(32 * gb)).toBe("1GB");
    expect(everydayLimitFor(1_000, "2GB", 16 * gb)).toBe("512MB");
    expect(everydayLimitFor(25_000_000, "2GB", 16 * gb)).toBe("1GB");
    expect(everydayLimitFor(1_000, "4GB", 32 * gb)).toBe("1GB");
    expect(everydayLimitFor(1_000, "512MB", 32 * gb)).toBe("512MB");
  });
});
