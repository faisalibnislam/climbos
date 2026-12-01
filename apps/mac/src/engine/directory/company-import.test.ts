// People Data Labs' free company dataset into the Directory (1.1.02): the size first, a resumable
// download, gzip unpacking, companies keyed like every Directory company, the link not kept, a
// 7-Zip archive refused, and deleting the dataset removing its companies. The CSV is hand-written
// in PDL's documented columns (fixtures/README.md); no network: a fake server answers ranges.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { handleRest, type RestRequest } from "../local-supabase/rest";
import { loadSchema, type SchemaCache } from "../local-supabase/schema";
import { makeLocalCompanyImport, pdlCheck, sniff } from "./company-import";
import { openDuck, rows, type Duck } from "./duck";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { DirectoryModel } from "./merged";
import { directoryRpcOverrides } from "./rpc";
import { DirectoryStore } from "./store";

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");
const URL_GZ = "https://download.example/pdl/companies.csv.gz?token=secret-fixture";

let pg: LocalPg;
let schema: SchemaCache;
let duck: Duck;
let store: DirectoryStore;
let model: DirectoryModel;
let admin: string;
let tmp: string;
let overrides: ReturnType<typeof directoryRpcOverrides>;

const req = (path: string, body?: unknown): RestRequest => ({ method: "POST", path, query: new URLSearchParams(), headers: {}, body, role: "authenticated", claims: { sub: admin, email: "owner@example.com" } });
const rpc = async <T = unknown>(name: string, body: unknown = {}) => {
  const r = await handleRest(pg, () => schema, req(`rpc/${name}`, body), overrides);
  return { status: r.status, body: r.body as T };
};

/** A server for one file that answers HEAD and byte ranges; `cut` ends the first full download early. */
function server(file: Buffer, opts: { cutFirstAt?: number } = {}) {
  const calls: { method: string; range: string | null }[] = [];
  let cut = opts.cutFirstAt;
  const f = (async (_url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const range = headers.get("range");
    calls.push({ method: init?.method ?? "GET", range });
    const common = { "accept-ranges": "bytes", "content-type": "application/gzip" };
    if (init?.method === "HEAD") return new Response(null, { status: 200, headers: { ...common, "content-length": String(file.length) } });
    const from = range ? Number(range.match(/bytes=(\d+)-/)?.[1] ?? 0) : 0;
    let body = file.subarray(from);
    if (cut !== undefined) {
      body = body.subarray(0, cut);
      cut = undefined;
    }
    return new Response(body, {
      status: range ? 206 : 200,
      headers: { ...common, "content-length": String(file.length - from), ...(range ? { "content-range": `bytes ${from}-${file.length - 1}/${file.length}` } : {}) },
    });
  }) as typeof fetch;
  return { fetch: f, calls };
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "dir-pdl-"));
  pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('owner@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  duck = await openDuck({ tempDir: join(tmp, "duck-tmp"), threads: 2, memoryLimit: "1GB" });
  store = new DirectoryStore(join(tmp, "directory"), duck);
  model = await DirectoryModel.open(store, pg.db);
  schema = await loadSchema(pg.db);
  overrides = directoryRpcOverrides({ pg, store, model });
}, 120_000);

afterAll(async () => {
  await store?.settled();
  duck?.close();
  await pg?.close();
});

describe("People Data Labs' company dataset", () => {
  const csv = readFileSync(join(__dirname, "fixtures", "pdl-companies.handwritten.csv"));
  const gz = gzipSync(csv);

  it("tells the size before downloading, and refuses links that aren't https", async () => {
    const s = server(gz);
    expect(await pdlCheck(URL_GZ, { fetch: s.fetch, checkUrl: async () => {} })).toEqual({ bytes: gz.length, filename: "companies.csv.gz", resumable: true });
    await expect(pdlCheck("http://download.example/x", { fetch: s.fetch, checkUrl: async () => {} })).rejects.toThrow(/https/);
    expect(s.calls).toEqual([{ method: "HEAD", range: null }]);
  });

  it("downloads (carrying on after a cut), unpacks, and adds the companies keyed like the Directory's own", async () => {
    const started = await rpc<{ job_id: string; dataset_id: string }>("climbos_directory_pdl_import", { url: URL_GZ, bytes: gz.length });
    expect(started.status).toBe(200);
    const { job_id, dataset_id } = started.body;
    const s = server(gz, { cutFirstAt: 20 });
    const task = makeLocalCompanyImport({ db: pg.db, store, model, log: { info: () => {}, warn: () => {} }, fetch: s.fetch, checkUrl: async () => {}, progressEveryMs: 10 });
    // The first try is cut short: it's queued again, and the next try asks for the rest only.
    await expect(task({ directory_job_id: job_id }, { job: { attempts: 1, max_attempts: 3 } })).rejects.toThrow(/ended early/);
    await task({ directory_job_id: job_id }, { job: { attempts: 2, max_attempts: 3 } });
    expect(s.calls.map((c) => c.range)).toEqual([null, "bytes=20-"]);
    const job = (await pg.db.query<{ status: string; error: string | null; payload: Record<string, unknown>; progress: { companies: number } }>("select status, error, payload, progress from public.directory_jobs where id = $1", [job_id])).rows[0]!;
    expect(job.error).toBeNull();
    expect(job.status).toBe("done");
    expect(job.payload.url).toBeUndefined();
    expect(JSON.stringify(job)).not.toContain("secret-fixture");
    expect(job.progress.companies).toBe(3);
    const ds = (await pg.db.query<{ status: string; licence: string; rows_imported: number }>("select status, licence, rows_imported from public.directory_datasets where id = $1", [dataset_id])).rows[0]!;
    expect(ds).toMatchObject({ status: "ready", rows_imported: 3, licence: expect.stringMatching(/CC BY 4\.0/) });
    const c = await model.connect();
    try {
      const companies = await rows<Record<string, unknown>>(c, `select key, name, domain, website, city, country, employees, founded, linkedin_url, people from ${model.companies.sql()} order by key`);
      expect(companies).toEqual([
        expect.objectContaining({ key: "d:acmeanalytics.example", name: "acme analytics", website: "https://acmeanalytics.example", city: "london", country: "GB", employees: "11-50", founded: "2015", linkedin_url: "https://www.linkedin.com/company/acme-analytics", people: 0 }),
        expect.objectContaining({ key: "d:brightline.example", country: "US", founded: "2009" }),
        expect.objectContaining({ key: "n:no website|GB|leeds", domain: null }),
      ]);
    } finally {
      c.closeSync();
    }
    // Deleting the dataset removes its companies.
    await model.datasetDeleted(dataset_id);
    const c2 = await model.connect();
    try {
      expect(await rows(c2, `select key from ${model.companies.sql()}`)).toEqual([]);
    } finally {
      c2.closeSync();
    }
  }, 60_000);

  it("refuses a 7-Zip archive with what to do instead", async () => {
    const f = join(tmp, "x.7z");
    writeFileSync(f, Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4]));
    expect(sniff(f)).toBe("7z");
    const file = readFileSync(f);
    const started = await rpc<{ job_id: string }>("climbos_directory_pdl_import", { url: "https://download.example/pdl.7z" });
    const task = makeLocalCompanyImport({ db: pg.db, store, model, log: { info: () => {}, warn: () => {} }, fetch: server(file).fetch, checkUrl: async () => {}, progressEveryMs: 10 });
    await task({ directory_job_id: started.body.job_id }, { job: { attempts: 1, max_attempts: 3 } });
    const job = (await pg.db.query<{ status: string; error: string }>("select status, error from public.directory_jobs where id = $1", [started.body.job_id])).rows[0]!;
    expect(job).toMatchObject({ status: "failed", error: expect.stringMatching(/7-Zip/) });
  });
});
