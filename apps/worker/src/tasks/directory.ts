// climbOS Directory jobs (supabase/migrations/20261130140000_directory.sql).
//
// directory_import: streams a dataset's CSV from the private Storage bucket,
// a piece at a time (the file is never held in memory), normalises each row
// (packages/leads/src/directory.ts) and hands public.directory_import_rows()
// 2,000 rows at a time. Each chunk and the job's progress are saved in one
// transaction, so a retry carries on after the last saved chunk.
//
// directory_enrich: checks people's emails (syntax, mail servers, throwaway
// services; Reacher when configured) and looks for LinkedIn profiles by web
// search within the budget staff set, in batches, with progress.
//
// Payload: { directory_job_id }, a directory_jobs row. Staff can stop a job
// from the console; the task notices before its next chunk.

import { loadPlaces } from "@climbos/leads/directory-fields";
import {
  checkEmail as defaultCheckEmail,
  findLinkedInProfile,
  nodeMxResolver,
  reacherClient,
  splitName,
  toDbStatus,
  webSearchFor,
  type EmailCheck,
  type MxRecord,
  type ReacherConfig,
  type ReacherVerdict,
  type WebSearch,
  type WebSearchService,
} from "@climbos/leads";
import { CsvStream, mergeRows, normaliseDirectoryRow, personKey, type DirectoryMapping, type DirectoryRow } from "@climbos/leads/directory";
import { isUuid, type Database, type Queryable } from "../db";
import { PermanentError, stopping, type JobContext } from "./context";
import { loadReacherConfig } from "../platform-keys";
import { searchFor } from "../search";
import type { SearchConfig } from "./enrich-company";

export const DIRECTORY_BUCKET = "directory-imports";

/** Opens a stored file for reading, a piece at a time. */
export type ReadFile = (path: string, signal?: AbortSignal) => Promise<AsyncIterable<Uint8Array>>;
export type DirectoryFiles = { readFile: ReadFile; removeFile?: (path: string) => Promise<void> };

/** The 'directory-imports' bucket through the Storage API, with the service key. */
export function storageFiles(st: { supabaseUrl: string; secretKey: string }, fetchImpl: typeof fetch = fetch): DirectoryFiles {
  const base = st.supabaseUrl.replace(/\/+$/, "");
  const headers = { apikey: st.secretKey, authorization: `Bearer ${st.secretKey}` };
  return {
    readFile: async (path, signal) => {
      const res = await fetchImpl(`${base}/storage/v1/object/${DIRECTORY_BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`, {
        headers,
        ...(signal ? { signal } : {}),
      });
      if (res.status === 400 || res.status === 404) throw new PermanentError("The uploaded file is gone. Upload it again.");
      if (!res.ok || !res.body) throw new Error(`The file couldn't be read from storage (${res.status}).`);
      return res.body as unknown as AsyncIterable<Uint8Array>;
    },
    removeFile: async (path) => {
      await fetchImpl(`${base}/storage/v1/object/${DIRECTORY_BUCKET}`, {
        method: "DELETE",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ prefixes: [path] }),
      });
    },
  };
}

// ---------------------------------------------------------------------------
// Running a directory_jobs row
// ---------------------------------------------------------------------------

type DirectoryJob = {
  id: string;
  kind: "directory_import" | "directory_enrich";
  dataset_id: string | null;
  payload: Record<string, unknown>;
  progress: Record<string, unknown>;
  attempts: number;
};

/** Staff stopped the job (or deleted its dataset): end quietly, the row already says so. */
class JobStopped extends Error {
  override name = "JobStopped";
}

/** Locks the job row and checks it is still running; throws JobStopped when it isn't. */
async function stillRunning(q: Queryable, id: string): Promise<void> {
  const { rows } = await q.query<{ status: string }>("select status from public.directory_jobs where id = $1 for update", [id]);
  if (rows[0]?.status !== "running") throw new JobStopped("The job was stopped.");
}

async function saveProgress(q: Queryable, id: string, progress: unknown): Promise<void> {
  await q.query("update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1", [id, JSON.stringify(progress)]);
}

export async function runDirectoryJob(
  db: Database,
  kind: DirectoryJob["kind"],
  payload: unknown,
  ctx: JobContext,
  work: (job: DirectoryJob) => Promise<unknown>,
  onFinalFailure?: (job: DirectoryJob, message: string) => Promise<void>,
): Promise<void> {
  const id = (payload as { directory_job_id?: unknown } | null)?.directory_job_id;
  if (!isUuid(id)) {
    ctx.log.error("job payload not valid", { kind });
    return;
  }
  const log = ctx.log.child({ kind, directory_job_id: id });
  const job = await db.asService(async (q) => {
    const { rows } = await q.query<DirectoryJob>(
      `update public.directory_jobs set status = 'running', attempts = attempts + 1,
         started_at = coalesce(started_at, now()), updated_at = now()
       where id = $1 and kind = $2 and status in ('queued', 'running')
       returning id, kind, dataset_id, payload, progress, attempts`,
      [id, kind],
    );
    return rows[0] ?? null;
  });
  if (!job) {
    log.warn("directory job missing or already finished; skipping");
    return;
  }
  const started = Date.now();
  try {
    const result = await work(job);
    await db.asService((q) =>
      q.query(
        `update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, error = null,
           finished_at = now(), updated_at = now() where id = $1 and status = 'running'`,
        [id, JSON.stringify(result ?? {})],
      ),
    );
    log.info("directory job done", { ms: Date.now() - started });
  } catch (e) {
    if (e instanceof JobStopped) {
      log.info("directory job stopped", { ms: Date.now() - started });
      return;
    }
    const permanent = e instanceof PermanentError;
    const final = permanent || ctx.attempts >= ctx.maxAttempts;
    const message = e instanceof Error ? e.message : "Unknown error";
    await db.asService((q) =>
      q.query(
        `update public.directory_jobs set status = $2, error = left($3, 1000),
           finished_at = case when $2 = 'failed' then now() end, updated_at = now()
         where id = $1 and status = 'running'`,
        [id, final ? "failed" : "queued", message],
      ),
    );
    if (final && onFinalFailure) await onFinalFailure(job, message).catch(() => {});
    log.warn("directory job failed", { ms: Date.now() - started, final, attempts: ctx.attempts, error: e });
    if (!permanent) throw e;
  }
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

export type DirectoryImportDeps = {
  db: Database;
  /** Null when the worker has no SUPABASE_URL and SUPABASE_SECRET_KEY. */
  files: DirectoryFiles | null;
  /** Rows per call to directory_import_rows(). */
  chunkRows?: number;
};

export type ImportProgress = {
  rows_read: number;
  inserted: number;
  merged: number;
  blocked: number;
  invalid: number;
  suppressed: number;
  bytes_read: number;
  bytes_total: number | null;
};

type ChunkResult = { inserted: number; merged: number; blocked: number; invalid: number; suppressed: number };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

export function makeDirectoryImport(deps: DirectoryImportDeps) {
  const chunkRows = Math.min(Math.max(deps.chunkRows ?? 2000, 1), 5000);
  return (payload: unknown, ctx: JobContext) =>
    runDirectoryJob(
      deps.db,
      "directory_import",
      payload,
      ctx,
      async (job) => {
        const ds = await deps.db.asService(async (q) => {
          const { rows } = await q.query<{ id: string; file_path: string | null; mapping: DirectoryMapping; keep_blocked: boolean; file_bytes: number | null }>(
            "select id, file_path, mapping, keep_blocked, file_bytes from public.directory_datasets where id = $1",
            [job.dataset_id],
          );
          return rows[0] ?? null;
        });
        if (!ds) throw new PermanentError("This dataset was deleted.");
        if (!ds.file_path) throw new PermanentError("The dataset has no file to import. Upload it again.");
        if (!deps.files) throw new PermanentError("The worker can't read uploads yet: set SUPABASE_URL and SUPABASE_SECRET_KEY on it.");

        // A retry carries on after the last saved chunk.
        const resume = num(job.progress.rows_read);
        const p: ImportProgress = {
          rows_read: resume,
          inserted: num(job.progress.inserted),
          merged: num(job.progress.merged),
          blocked: num(job.progress.blocked),
          invalid: num(job.progress.invalid),
          suppressed: num(job.progress.suppressed),
          bytes_read: 0,
          bytes_total: ds.file_bytes === null ? null : Number(ds.file_bytes),
        };
        const mapping = ds.mapping ?? {};
        // Coordinates are read against GeoNames' place list (directory-fields/places.ts), loaded only for such files.
        if (Object.values(mapping).some((t) => t === "geo" || t === "latitude" || t === "longitude")) await loadPlaces();
        const csv = new CsvStream();
        let headers: string[] | null = null;
        let seen = 0;
        let pending = new Map<string, DirectoryRow>();
        let pendingRows = 0;
        let pendingInvalid = 0;
        let pendingMerged = 0;

        const flush = async () => {
          if (!pendingRows) return;
          const rows = [...pending.values()];
          const counted = { rows: pendingRows, invalid: pendingInvalid, merged: pendingMerged };
          pending = new Map();
          pendingRows = 0;
          pendingInvalid = 0;
          pendingMerged = 0;
          await deps.db.asService(async (q) => {
            await stillRunning(q, job.id);
            let r: ChunkResult = { inserted: 0, merged: 0, blocked: 0, invalid: 0, suppressed: 0 };
            if (rows.length) {
              try {
                r = (await q.query<{ r: ChunkResult }>("select public.directory_import_rows($1, $2::jsonb, $3) as r", [ds.id, JSON.stringify(rows), ds.keep_blocked])).rows[0]!.r;
              } catch (e) {
                if ((e as { code?: string }).code === "P0002") throw new JobStopped("The dataset was deleted.");
                throw e;
              }
            }
            p.rows_read += counted.rows;
            p.inserted += r.inserted;
            p.merged += r.merged + counted.merged;
            p.blocked += r.blocked;
            p.invalid += r.invalid + counted.invalid;
            p.suppressed += r.suppressed;
            await saveProgress(q, job.id, p);
            await q.query(
              `update public.directory_datasets set rows_read = $2, rows_imported = $3, rows_merged = $4, rows_blocked = $5,
                 rows_invalid = $6, rows_suppressed = $7, updated_at = now() where id = $1`,
              [ds.id, p.rows_read, p.inserted, p.merged, p.blocked, p.invalid, p.suppressed],
            );
          });
        };

        const take = async (cells: string[]) => {
          if (!headers) {
            headers = cells;
            return;
          }
          seen++;
          if (seen <= resume) return;
          pendingRows++;
          const n = normaliseDirectoryRow(cells, mapping, headers);
          if (!n.ok) pendingInvalid++;
          else {
            const key = personKey(n.row);
            const had = pending.get(key);
            if (had) {
              pending.set(key, mergeRows(had, n.row));
              pendingMerged++;
            } else pending.set(key, n.row);
          }
          if (pendingRows >= chunkRows) {
            await flush();
            if (stopping(ctx)) throw new Error("The worker is shutting down; the import carries on from here on its next run.");
          }
        };

        const decoder = new TextDecoder("utf-8");
        const body = await deps.files.readFile(ds.file_path, ctx.signal);
        for await (const piece of body) {
          p.bytes_read += piece.byteLength;
          for (const row of csv.push(decoder.decode(piece, { stream: true }))) await take(row);
        }
        for (const row of csv.push(decoder.decode())) await take(row);
        for (const row of csv.end()) await take(row);
        await flush();
        if (!headers) throw new PermanentError("The file is empty.");

        await deps.db.asService(async (q) => {
          await stillRunning(q, job.id);
          await q.query(
            "update public.directory_datasets set status = 'ready', error = null, file_path = null, imported_at = now(), updated_at = now() where id = $1",
            [ds.id],
          );
        });
        // The people are in the directory now; the file only takes space. Best effort.
        await deps.files.removeFile?.(ds.file_path).catch((e: unknown) => ctx.log.warn("couldn't remove the imported file", { error: e }));
        ctx.log.info("directory import done", { rows: p.rows_read, inserted: p.inserted, merged: p.merged, blocked: p.blocked });
        return p;
      },
      async (job, message) => {
        await deps.db.asService((q) =>
          q.query("update public.directory_datasets set status = 'failed', error = left($2, 1000), updated_at = now() where id = $1 and status = 'importing'", [
            job.dataset_id,
            message,
          ]),
        );
      },
    );
}

// ---------------------------------------------------------------------------
// Enrichment
// ---------------------------------------------------------------------------

type MxCache = Map<string, Promise<MxRecord[] | null | false>>;

export type DirectoryEnrichDeps = {
  db: Database;
  checkEmail?: (email: string, mxCache: MxCache) => Promise<EmailCheck>;
  /** A mailbox check (Reacher), when one is set up. */
  reacher?: ((email: string) => Promise<ReacherVerdict>) | null;
  /** Reacher's address and secret (admin console, else environment), when `reacher` isn't given. */
  loadReacher?: (q: Queryable) => Promise<ReacherConfig | null>;
  /** The one web-search service (shared cache and meter; the Directory is platform work, so no workspace). */
  search?: (db: Database) => Promise<WebSearchService>;
  /** A single search key (tests and older callers), used when `search` isn't given. */
  loadSearch?: (q: Queryable) => Promise<SearchConfig | null>;
  webSearch?: (config: SearchConfig) => WebSearch;
  /** How long one run may take before it stops and reports what is left. */
  timeBudgetMs?: number;
  batchSize?: number;
  concurrency?: number;
  now?: () => number;
};

export type EnrichProgress = {
  processed: number;
  valid: number;
  risky: number;
  invalid: number;
  unverified: number;
  linkedin_found: number;
  searches_used: number;
  last_id: number;
  /** Everyone matching was checked. */
  finished: boolean;
  /** The run hit its time budget; start it again to carry on. */
  stopped_early: boolean;
  note?: string;
};

/** Reacher and web search from the admin console (else the environment), like the company enrichment. Secrets are never logged. */
export function directoryEnrichDepsFromEnv(env: NodeJS.ProcessEnv = process.env): Omit<DirectoryEnrichDeps, "db"> {
  return {
    loadReacher: (q) => loadReacherConfig(q, env),
    search: (db) => searchFor(db, env)(null),
  };
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(lanes);
  return out;
}

type Candidate = {
  id: number;
  email: string;
  full_name: string | null;
  first_name: string | null;
  last_name: string | null;
  company_name: string | null;
  company_domain: string | null;
  linkedin_url: string | null;
};

export function makeDirectoryEnrich(deps: DirectoryEnrichDeps) {
  const check = deps.checkEmail ?? ((email: string, mxCache: MxCache) => defaultCheckEmail(email, { resolveMx: nodeMxResolver, mxCache }));
  const now = deps.now ?? Date.now;
  const budgetMs = deps.timeBudgetMs ?? 25 * 60_000;
  const batchSize = Math.min(Math.max(deps.batchSize ?? 100, 1), 1000);
  const concurrency = Math.min(Math.max(deps.concurrency ?? 16, 1), 64);
  return (payload: unknown, ctx: JobContext) =>
    runDirectoryJob(deps.db, "directory_enrich", payload, ctx, async (job) => {
      const maxPeople = Math.min(Math.max(num(job.payload.max_people) || 2000, 1), 250_000);
      const budget = Math.min(num(job.payload.linkedin_budget), 10_000);
      const recheck = job.payload.recheck === true;
      const pr = job.progress;
      const p: EnrichProgress = {
        processed: num(pr.processed),
        valid: num(pr.valid),
        risky: num(pr.risky),
        invalid: num(pr.invalid),
        unverified: num(pr.unverified),
        linkedin_found: num(pr.linkedin_found),
        searches_used: num(pr.searches_used),
        last_id: num(pr.last_id),
        finished: false,
        stopped_early: false,
      };
      let search: WebSearch | null = null;
      if (budget > 0) {
        if (deps.search) {
          const service = await deps.search(deps.db);
          if (service.available) search = service.forPurpose("directory");
        } else {
          const config = deps.loadSearch ? await deps.db.asService((q) => deps.loadSearch!(q)) : null;
          if (config) search = (deps.webSearch ?? ((c: SearchConfig) => webSearchFor(c.provider, c.apiKey)))(config);
        }
        if (!search) p.note = "No web search key is set up (Admin › API keys), so LinkedIn lookups were skipped.";
      }
      const reacherSetup = deps.reacher === undefined && deps.loadReacher ? await deps.db.asService((q) => deps.loadReacher!(q)) : null;
      const reacher = deps.reacher !== undefined ? deps.reacher : reacherSetup ? reacherClient(reacherSetup) : null;
      const mxCache: MxCache = new Map();
      const started = now();

      while (p.processed < maxPeople) {
        if (stopping(ctx)) throw new Error("The worker is shutting down; the enrichment carries on from here on its next run.");
        if (now() - started > budgetMs) {
          p.stopped_early = true;
          break;
        }
        const limit = Math.min(batchSize, maxPeople - p.processed);
        const people = await deps.db.asService(async (q) =>
          (
            await q.query<Candidate>(
              `select id, email, full_name, first_name, last_name, company_name, company_domain, linkedin_url
               from public.directory_people
               where id > $1 and email is not null and not region_blocked
                 and ($2::uuid is null or $2::uuid = any (dataset_ids))
                 and ($3::boolean or enriched_at is null)
               order by id limit $4`,
              [p.last_id, job.dataset_id, recheck, limit],
            )
          ).rows,
        );
        if (!people.length) {
          p.finished = true;
          break;
        }
        if (mxCache.size > 50_000) mxCache.clear();
        const at = new Date(now()).toISOString();

        const results = await mapLimit(people, concurrency, async (person) => {
          const c = await check(person.email, mxCache);
          let status = toDbStatus(c.status);
          let source = "checks";
          if (reacher && (c.status === "valid" || c.status === "unknown")) {
            try {
              status = toDbStatus((await reacher(person.email)).status);
              source = "reacher";
            } catch {
              // The free checks stand.
            }
          }
          const enrichment: Record<string, unknown> = {
            email_check: { status, source, reason: c.reason.slice(0, 120), mx: c.checks.mx, disposable: c.checks.disposable, role: c.checks.role, at },
          };
          let linkedin: string | null = null;
          if (search && !person.linkedin_url && status !== "invalid" && p.searches_used < budget && (person.company_name || person.company_domain)) {
            const name = person.full_name ? splitName(person.full_name) : null;
            const first = person.first_name ?? name?.first ?? null;
            const last = person.last_name ?? name?.last ?? null;
            const fullName = person.full_name ?? [first, last].filter(Boolean).join(" ");
            if (first && fullName) {
              p.searches_used++;
              try {
                const match = await findLinkedInProfile({ fullName, first, last }, { name: person.company_name, domain: person.company_domain }, search);
                if (match) {
                  linkedin = match.url;
                  enrichment.linkedin_url = { source: "web_search", confidence: match.confidence, at };
                }
              } catch {
                // A failed search still counts against the budget.
              }
            }
          }
          return { id: person.id, email_status: status, linkedin_url: linkedin, enrichment };
        });

        await deps.db.asService(async (q) => {
          await stillRunning(q, job.id);
          await q.query(
            `update public.directory_people p set
               email_status = r.email_status,
               linkedin_url = coalesce(p.linkedin_url, r.linkedin_url),
               enrichment = case when octet_length((p.enrichment || r.enrichment)::text) <= 4000 then p.enrichment || r.enrichment else r.enrichment end,
               enriched_at = now(), updated_at = now()
             from jsonb_to_recordset($1::jsonb) as r(id bigint, email_status text, linkedin_url text, enrichment jsonb)
             where p.id = r.id`,
            [JSON.stringify(results)],
          );
          for (const r of results) {
            p[r.email_status]++;
            if (r.linkedin_url) p.linkedin_found++;
          }
          p.processed += results.length;
          p.last_id = Math.max(p.last_id, ...results.map((r) => Number(r.id)));
          await saveProgress(q, job.id, p);
        });
      }
      ctx.log.info("directory enrichment done", { processed: p.processed, finished: p.finished, searches: p.searches_used });
      return p;
    });
}
