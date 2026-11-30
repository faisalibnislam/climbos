import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { handleRest, RestError, type RestRequest } from "../local-supabase/rest";
import { loadSchema, type SchemaCache } from "../local-supabase/schema";
import { DbConnections, type Connector } from "./databases";
import { makeLocalDirectoryDelete } from "./delete-job";
import { openDuck, rows, type Duck } from "./duck";
import { makeLocalDirectoryImport, type ImportTask } from "./import";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { directoryRpcOverrides } from "./rpc";
import { memorySecrets } from "./secrets";
import { DirectoryStore } from "./store";

// A Mac-app Directory for tests: PGlite with every migration, DuckDB, the
// RPC overrides, the import and delete jobs, and saved database connections
// with an in-memory secret store and a connector the test chooses.

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");

export type Kit = Awaited<ReturnType<typeof openKit>>;

export async function openKit(opts: { connector?: Connector; chunkBytes?: number } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "dirkit-"));
  const pg: LocalPg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  const schema: SchemaCache = await loadSchema(pg.db);
  const admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('owner@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  const duck: Duck = await openDuck({ tempDir: join(tmp, "duck-tmp"), threads: 2, memoryLimit: "1GB", child: process.env.DUCK_CHILD === "1" });
  const store = new DirectoryStore(join(tmp, "directory"), duck);
  const secrets = memorySecrets();
  const connections = new DbConnections(join(tmp, "directory", "connections.json"), secrets, opts.connector);
  const overrides = directoryRpcOverrides({ pg, store, connections });
  const log = { info: () => {}, warn: () => {} };
  const importTask: ImportTask = makeLocalDirectoryImport({
    db: pg.db,
    store,
    storageRoot: join(tmp, "storage"),
    log,
    chunkBytes: opts.chunkBytes ?? 400,
    progressEveryMs: 10,
    freeBytes: () => 1e12,
    connections,
  });
  const deleteTask = makeLocalDirectoryDelete({ pg, store, log, progressEveryMs: 10 });

  const req = (method: string, path: string, body?: unknown, sub = admin): RestRequest => ({
    method,
    path,
    query: new URLSearchParams(),
    headers: {},
    body,
    role: "authenticated",
    claims: { sub, email: "owner@example.com" },
  });
  /** An RPC as the browser sees it: errors come back as a status and message. */
  const call = async (name: string, body: unknown = {}, sub = admin): Promise<{ status: number; body: unknown }> => {
    try {
      return await handleRest(pg, () => schema, req("POST", `rpc/${name}`, body, sub), overrides);
    } catch (e) {
      if (e instanceof RestError) return { status: e.status, body: { code: e.code, message: e.message } };
      throw e;
    }
  };
  const rpc = async <T = unknown>(name: string, body: unknown = {}) => {
    const r = await call(name, body);
    if (r.status >= 400) throw new Error(`${name}: ${JSON.stringify(r.body)}`);
    return r.body as T;
  };
  const job = async (id: string) =>
    (await pg.db.query<{ status: string; progress: Record<string, unknown>; error: string | null; dataset_id: string | null; payload: Record<string, unknown>; result: Record<string, unknown> | null }>(
      "select status, progress, error, dataset_id, payload, result from public.directory_jobs where id = $1",
      [id],
    )).rows[0]!;
  const parquet = async <T = Record<string, unknown>>(sql: string): Promise<T[]> => {
    const c = await duck.connect();
    try {
      return await rows<T>(c, sql.replace("$people", store.peopleSql()));
    } finally {
      c.closeSync();
    }
  };
  const helpers = (signal?: AbortSignal) => ({ job: { attempts: 1, max_attempts: 3 }, abortSignal: signal });
  /** Runs `task` until the job's checkpoint passes `until`, then quits climbOS (aborts); returns the paused job. */
  const interrupt = async (task: ImportTask, jobId: string, until: (p: Record<string, unknown>) => boolean) => {
    const stop = new AbortController();
    const watch = setInterval(() => void job(jobId).then((j) => until(j.progress) && stop.abort()), 1);
    try {
      await task({ directory_job_id: jobId }, helpers(stop.signal));
    } catch (e) {
      if (!/carries on/.test(String((e as Error).message))) throw e;
    } finally {
      clearInterval(watch);
    }
    return job(jobId);
  };
  /** Watches a job's progress while `run` runs. */
  const watching = async (jobId: string, run: () => Promise<void>) => {
    const seen: Record<string, unknown>[] = [];
    const watch = setInterval(() => void job(jobId).then((j) => seen.push(j.progress)), 2);
    try {
      await run();
    } finally {
      clearInterval(watch);
    }
    return seen;
  };
  const close = async () => {
    await store.settled();
    duck.close();
    await pg.close();
  };
  return { tmp, pg, duck, store, secrets, connections, overrides, importTask, deleteTask, admin, call, rpc, job, parquet, helpers, interrupt, watching, close };
}
