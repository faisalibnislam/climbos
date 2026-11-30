import { existsSync, mkdirSync, readdirSync, rmSync, statfsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import type { DuckDBConnection } from "@duckdb/node-api";
import type { DirectoryMapping } from "@climbos/leads/directory";
import { lit, rows, runWithProgress } from "./duck";
import { fillGeo, freeMailFromDefinition, normaliseSql, planColumns, prepareLookups } from "./normalise";
import type { DbConnections } from "./databases";
import { openSource, SourceError, type Chunk, type OpenedSource, type SourceCursor, type SourceKind, type SourcePayload } from "./sources";
import { dirBytes, PEOPLE_COLUMN_LIST, type DirectoryStore } from "./store";

// The Mac app's directory_import job (docs/Plan.md 10.14): the same
// directory_jobs row and dataset as the web worker's import, but the file is
// read where it is on this computer (or from local storage for an upload),
// a chunk at a time through DuckDB, into the Parquet directory instead of
// Postgres. Steps, each resumable from its checkpoint:
//   1. Reading rows: chunk -> normalise -> staging Parquet (+ rejects)
//   2. Removing duplicates: staging + the current directory -> merged.parquet
//   3. Writing Parquet: merged -> the directory's next version, then switch to it
//   4. Finishing: rejects file, dataset counts, clean-up
// Progress goes to directory_jobs.progress about every 0.5 s.

export type ImportTask = (payload: unknown, helpers: { job: { attempts: number; max_attempts: number }; abortSignal?: AbortSignal }) => Promise<void>;

export type ImportLog = { info(msg: string, meta?: object): void; warn(msg: string, meta?: object): void };

export type ImportDeps = {
  db: PGlite;
  store: DirectoryStore;
  /** Where LocalStorage keeps buckets (uploads land in <storageRoot>/directory-imports/...). */
  storageRoot: string;
  log: ImportLog;
  chunkBytes?: number;
  progressEveryMs?: number;
  /** Free bytes on the data disk (tests). */
  freeBytes?: () => number;
  /** Saved live-database connections (passwords in the Keychain). */
  connections?: DbConnections;
  /** Admin › Data keeps each dataset's rows as they arrived (data/source-rows.ts). */
  hooks?: ImportHooks;
};

/** Optional steps another module adds to an import; both must be safe to run twice (a resumed job repeats them). */
export type ImportHooks = {
  /** After a chunk is read into `view` (columns ord, c0..c<width-1>): may write `file` (a src-<n>.parquet in the job's work folder). */
  onChunk?: (c: DuckDBConnection, chunk: { view: string; width: number; file: string }) => Promise<void>;
  /** Before the work folder goes: the job's work folder (src-*.parquet, stage-*.parquet), its file and counts. */
  onFinish?: (c: DuckDBConnection, done: ImportFinished) => Promise<void>;
};

export type ImportFinished = {
  jobId: string;
  datasetId: string;
  work: string;
  /** The file read (null for a live database). */
  source: string | null;
  payload: SourcePayload;
  requestedBy: string | null;
  startedAt: string | null;
  counts: { rows_read: number; inserted: number; merged: number; blocked: number; invalid: number; suppressed: number; rejected: number };
};

type Checkpoint = {
  phase: "read" | "dedupe" | "write" | "finish";
  chunk: number;
  cursor: SourceCursor;
  /** Rows (including unreadable ones) read before the next chunk. */
  rows_before: number;
};

type Counts = { rows_read: number; inserted: number; merged: number; blocked: number; invalid: number; suppressed: number };

type JobRow = { id: string; dataset_id: string | null; payload: Record<string, unknown>; progress: Record<string, unknown>; attempts: number };
type DatasetRow = { id: string; file_path: string | null; file_bytes: number | null; mapping: DirectoryMapping; headers: string[]; keep_blocked: boolean };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class Stopped extends Error {}
class Paused extends Error {}
class Permanent extends Error {}

const n0 = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

export function short(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}k`;
  return n.toLocaleString("en-GB");
}
export function size(b: number): string {
  if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`;
  if (b >= 1e6) return `${Math.round(b / 1e6)} MB`;
  return `${Math.max(1, Math.round(b / 1e3))} kB`;
}
export function left(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return `about ${Math.max(5, Math.ceil(s / 5) * 5)} s left`;
  if (s < 3600) return `about ${Math.round(s / 60)} min left`;
  return `about ${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min left`;
}

const STAGES = { read: "Reading rows", dedupe: "Removing duplicates", write: "Writing Parquet", finish: "Finishing" } as const;

export function makeLocalDirectoryImport(deps: ImportDeps): ImportTask {
  const chunkBytes = deps.chunkBytes ?? 128 * 1024 * 1024;
  const every = deps.progressEveryMs ?? 500;

  return async (payload, helpers) => {
    const id = (payload as { directory_job_id?: unknown } | null)?.directory_job_id;
    if (typeof id !== "string" || !UUID.test(id)) return;
    const db = deps.db;
    const claimed = await db.query<JobRow>(
      `update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
        where id = $1 and kind = 'directory_import' and status in ('queued', 'running')
        returning id, dataset_id, payload, progress, attempts`,
      [id],
    );
    const job = claimed.rows[0];
    if (!job) return;
    const dsRow = (
      await db.query<DatasetRow>("select id, file_path, file_bytes, mapping, headers, keep_blocked from public.directory_datasets where id = $1", [job.dataset_id])
    ).rows[0];

    const store = deps.store;
    const work = join(store.root, "imports", job.id);
    mkdirSync(work, { recursive: true });
    const prev = job.progress ?? {};
    const cp: Checkpoint = (prev.checkpoint as Checkpoint | undefined) ?? { phase: "read", chunk: 0, cursor: {}, rows_before: 0 };
    const counts: Counts = {
      rows_read: n0(prev.rows_read),
      inserted: n0(prev.inserted),
      merged: n0(prev.merged),
      blocked: n0(prev.blocked),
      invalid: n0(prev.invalid),
      suppressed: n0(prev.suppressed),
    };
    const history: string[] = Array.isArray(prev.history) ? (prev.history as string[]).slice(-8) : [];
    const p = {
      stage: STAGES[cp.phase] as string,
      detail: "Starting",
      percent: 0,
      bytes_read: n0(prev.bytes_read),
      bytes_total: n0(prev.bytes_total) || null,
      note: undefined as string | undefined,
    };
    let stopped = false;
    let lastWrite = Promise.resolve();

    const snapshot = () => ({ ...counts, ...p, history, checkpoint: cp, at: new Date().toISOString() });
    const save = async (checkStatus = true) => {
      const r = await db.query<{ status: string }>(
        `update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1 returning status`,
        [job.id, JSON.stringify(snapshot())],
      );
      if (dsRow)
        await db.query(
          `update public.directory_datasets set rows_read = $2, rows_imported = $3, rows_merged = $4, rows_blocked = $5,
             rows_invalid = $6, rows_suppressed = $7, updated_at = now() where id = $1`,
          [dsRow.id, counts.rows_read, counts.inserted, counts.merged, counts.blocked, counts.invalid, counts.suppressed],
        );
      if (checkStatus && r.rows[0]?.status !== "running") stopped = true;
    };
    const tick = setInterval(() => {
      lastWrite = lastWrite.then(() => save()).catch(() => {});
    }, every);
    const stage = (phase: Checkpoint["phase"], detail: string, percent: number) => {
      const name = STAGES[phase];
      if (p.stage !== name) {
        if (!history.includes(p.stage)) history.push(p.stage);
        p.stage = name;
      }
      p.detail = detail;
      p.percent = Math.max(0, Math.min(100, Math.round(percent * 10) / 10));
    };
    const check = () => {
      if (stopped) throw new Stopped("Stopped by staff.");
      if (helpers.abortSignal?.aborted) throw new Paused("climbOS is closing.");
    };

    let c: DuckDBConnection | null = null;
    let opened: OpenedSource | null = null;
    try {
      if (!dsRow) throw new Permanent("This dataset was deleted.");
      const payload = (job.payload ?? {}) as SourcePayload;
      const local = typeof payload.local_path === "string" ? payload.local_path : null;
      const kind = (payload.format ?? "csv") as SourceKind;
      const fromDb = kind === "postgres" || kind === "mysql";
      const source = fromDb ? null : (local ?? (dsRow.file_path ? join(deps.storageRoot, "directory-imports", dsRow.file_path) : null));
      if (!fromDb && (!source || !existsSync(source))) throw new Permanent(local ? `The file isn't there any more: ${local}` : "The dataset has no file to import. Upload it again.");
      const encoding = payload.encoding ?? "utf-8";
      const delimiter = typeof payload.delimiter === "string" ? payload.delimiter : ",";
      // A database's size is its estimated rows (about 300 bytes each for the disk check).
      const sourceBytes = source ? (statSync(source).isDirectory() ? dirBytes(source) : statSync(source).size) : Math.max(0, Number(payload.rows_estimate ?? 0)) * 300;
      p.bytes_total = fromDb ? null : sourceBytes;

      c = await store.duck.connect();
      const conn = c;
      await conn.run(`set preserve_insertion_order = true`);
      const def = (await db.query<{ d: string }>("select pg_get_functiondef('public.is_free_mail(text)'::regprocedure) as d")).rows[0]?.d ?? "";
      const supps = (await db.query<{ value: string }>("select value from public.outreach_platform_suppressions")).rows.map((r) => r.value);
      await prepareLookups(conn, freeMailFromDefinition(def), supps);

      // ---------------------------------------------------------------- 1. read
      if (cp.phase === "read") {
        stage("read", "Checking free disk space", 0);
        const free = deps.freeBytes?.() ?? freeDisk(store.root);
        const need = Math.round(sourceBytes * 0.6 + store.manifest.bytes * 2 + 2e9);
        if (free < need && cp.chunk === 0) throw new Permanent(`Not enough free disk space: this import needs about ${size(need)} and ${size(free)} is free.`);
        // Chunks written before an interruption but not checkpointed are redone.
        for (const f of readdirSync(work)) {
          const m = /^(?:stage|prej|src)-(\d+)\./.exec(f);
          if (m && Number(m[1]) >= cp.chunk) rmSync(join(work, f), { force: true });
        }
        const headers = (dsRow.headers ?? []).map(String);
        const plan = planColumns(dsRow.mapping ?? {}, headers);
        const width = Math.max(headers.length, 1);
        // Between chunks, how far the source reader has got (bytes, a note on what's slow, rows when it counts them).
        const live = { bytes: 0, note: "", rows: 0 };
        if (fromDb) stage("read", `Connecting to the database`, 0);
        opened = await openSource(source, payload, { duck: store.duck, connections: deps.connections }, {
          work,
          cursor: cp.cursor,
          width,
          chunkBytes,
          firstIndex: cp.chunk,
          signal: helpers.abortSignal,
          onBytes: (n, note, rowsTaken) => {
            live.bytes = n;
            live.note = note ?? "";
            if (rowsTaken !== undefined) live.rows = rowsTaken;
          },
        });
        const chunks: AsyncGenerator<Chunk & { columns?: string[] }> = opened.chunks;
        const unit = opened.unit;
        const total = opened.total;
        const t0 = Date.now();
        const startBytes = p.bytes_read;
        const startRows = counts.rows_read;
        const readDetail = () => {
          const secs = Math.max(0.001, (Date.now() - t0) / 1000);
          const rowsRate = counts.rows_read > startRows ? (counts.rows_read - startRows) / secs : 0;
          if (unit === "rows") {
            // A live database: progress in rows, against its own estimate when it has one.
            const parts = [
              `${short(counts.rows_read)}${total ? ` of ~${short(total)}` : ""} rows`,
              rowsRate ? `${short(Math.round(rowsRate))} rows/s` : "",
              total && rowsRate ? left(((total - counts.rows_read) / rowsRate) * 1000) : "",
              secs > 5 && rowsRate < 5000 ? "the database is sending rows slowly" : !total ? "the database doesn't say how many rows there are" : "",
            ].filter(Boolean);
            const frac = total ? Math.min(0.99, counts.rows_read / total) : 1 - Math.exp(-counts.rows_read / 1e6);
            stage("read", parts.join(" · "), frac * 70);
            return;
          }
          const doneBytes = Math.max(p.bytes_read, live.bytes);
          const rate = (doneBytes - startBytes) / secs;
          if (total === null) {
            // pg_restore's plain SQL: its size isn't known ahead, so the bar estimates about 4x the archive.
            const parts = [
              `${short(counts.rows_read)} rows`,
              `${size(doneBytes)} of SQL from pg_restore`,
              rate > 0 ? `${size(rate)}/s` : "",
              rowsRate ? `${short(Math.round(rowsRate))} rows/s` : "",
              "pg_restore doesn't say how much is left",
            ].filter(Boolean);
            stage("read", parts.join(" · "), Math.min(0.99, 1 - Math.exp(-doneBytes / Math.max(1, sourceBytes * 4))) * 70);
            return;
          }
          // The file's own count when it has one (Excel's used range, Parquet, a JSON or SQLite estimate), else rows per byte so far.
          const rowsPerByte = p.bytes_read > 0 ? counts.rows_read / p.bytes_read : 0;
          const est = Number(payload.rows_estimate) > 0 ? Number(payload.rows_estimate) : rowsPerByte ? Math.round(rowsPerByte * sourceBytes) : 0;
          const remaining = rate > 0 ? ((sourceBytes - doneBytes) / rate) * 1000 : NaN;
          const parts = [
            `${short(Math.max(counts.rows_read, live.rows))}${est ? ` of ~${short(est)}` : ""} rows`,
            `${size(doneBytes)} of ${size(sourceBytes)}`,
            rate > 0 ? `${size(rate)}/s` : "",
            rowsRate ? `${short(Math.round(rowsRate))} rows/s` : "",
            left(remaining),
            live.note,
            rate > 0 && rate < 20e6 && secs > 5 && !live.note ? "reading the file is the slow part" : "",
          ].filter(Boolean);
          stage("read", parts.join(" · "), (doneBytes / Math.max(1, sourceBytes)) * 70);
        };
        readDetail();
        const progressTimer = setInterval(readDetail, every);
        try {
          for await (const chunk of oneAhead(chunks)) {
            check();
            const k = cp.chunk;
            const pad = String(k).padStart(6, "0");
            const header = chunk.header && kind === "csv";
            await loadChunk(conn, chunk, { kind, delimiter, encoding, width });
            await conn.run(`create or replace temp view rawv as select (${cp.rows_before} + rowid)::bigint as ord, * from raw`);
            // The rows as they arrived, kept per dataset for re-imports and re-cleaning (data/source-rows.ts).
            await deps.hooks?.onChunk?.(conn, { view: "rawv", width, file: join(work, `src-${pad}.parquet`) });
            await fillGeo(conn, "raw", plan);
            await conn.run(`copy (${normaliseSql("rawv", plan)}) to ${lit(join(work, `stage-${pad}.parquet`))} (format parquet, compression zstd)`);
            const [st] = await rows<{ n: number; invalid: number; suppressed: number }>(
              conn,
              `select count(*) as n, count(*) filter (where reason in ('invalid_email', 'no_key')) as invalid,
                 count(*) filter (where reason = 'suppressed') as suppressed from read_parquet(${lit(join(work, `stage-${pad}.parquet`))})`,
            );
            // Lines DuckDB couldn't read at all (padded short rows are kept and checked like any row).
            const [pr] = await rows<{ n: number }>(
              conn,
              `select count(*) as n from rej where error_type not in ('MISSING COLUMNS', 'TOO MANY COLUMNS')`,
            );
            if (pr!.n) {
              await conn.run(
                `copy (select ${cp.rows_before} + line - ${header ? 1 : 0} as row, 'Couldn''t read this row: ' || error_message as reason, left(csv_line, 500) as line
                   from rej where error_type not in ('MISSING COLUMNS', 'TOO MANY COLUMNS')) to ${lit(join(work, `prej-${pad}.parquet`))} (format parquet)`,
              );
            }
            rmSync(chunk.file, { force: true });
            counts.rows_read += st!.n + pr!.n;
            counts.invalid += st!.invalid + pr!.n;
            counts.suppressed += st!.suppressed;
            if (unit === "bytes") p.bytes_read = chunk.bytesDone;
            cp.chunk = k + 1;
            cp.cursor = chunk.next;
            cp.rows_before += st!.n + pr!.n;
            readDetail();
            // The checkpoint only moves once the chunk's results are on disk.
            lastWrite = lastWrite.then(() => save()).catch(() => {});
            await lastWrite;
            check();
          }
        } finally {
          clearInterval(progressTimer);
        }
        check();
        if (counts.rows_read === 0) throw new Permanent(EMPTY[kind] ?? "That table has no rows.");
        if (!fromDb) p.bytes_read = sourceBytes;
        history.push(`Read ${short(counts.rows_read)} rows (${short(counts.invalid)} unusable, ${short(counts.suppressed)} suppressed)`);
        cp.phase = "dedupe";
        await save();
      }

      // ------------------------------------------------- 2 and 3. dedupe, write
      if ((cp.phase === "dedupe" || cp.phase === "write") && store.manifest.applied_jobs.includes(job.id)) cp.phase = "finish";
      if (cp.phase === "dedupe" || cp.phase === "write") {
        stage("dedupe", store.locked ? "Waiting for another change to the directory to finish" : "Starting", 70);
        await store.withLock(async () => {
          check();
          // Order only matters while reading a chunk (rowid = place in the file); from here every step says its own order.
          await conn.run("set preserve_insertion_order = false");
          const staged = join(work, "stage-*.parquet");
          const merged = join(work, "merged");
          const existing = store.manifest.totals.people;
          const spill = async () => {
            const [t] = await rows<{ b: number | null }>(conn, "select sum(size) as b from duckdb_temporary_files()").catch(() => [{ b: 0 }]);
            return t?.b ? ` · using ${size(t.b)} of temporary disk space (memory capped at ${store.duck.memoryLimit})` : "";
          };
          const phaseTimer = (phase: "dedupe" | "write", what: string, from: number, span: number) => {
            const t0 = Date.now();
            return async (q: { percent: number | null }) => {
              const pct = q.percent ?? 0;
              const elapsed = Date.now() - t0;
              const remain = pct > 3 ? (elapsed / pct) * (100 - pct) : NaN;
              stage(phase, [what, `${Math.round(pct)}%`, left(remain)].filter(Boolean).join(" · ") + (await spill()), from + (pct / 100) * span);
            };
          };
          if (cp.phase === "dedupe") {
            const fresh = short(counts.rows_read - counts.invalid - counts.suppressed);
            const plan = mergeSql(store, staged, dsRow.id, dsRow.keep_blocked);
            const halt = () => stopped || !!helpers.abortSignal?.aborted;
            rmSync(merged, { recursive: true, force: true });
            rmSync(join(work, "dups"), { recursive: true, force: true });
            mkdirSync(merged, { recursive: true });
            const onKeys = phaseTimer("dedupe", `Finding people already in the directory or listed twice: ${fresh} new rows, ${short(existing)} people stored`, 70, 4);
            await runWithProgress(conn, plan.findDups, (q) => void onKeys(q), { everyMs: every, shouldStop: halt });
            check();
            const [{ n: dupKeys }] = (await rows<{ n: number }>(conn, "select count(*) as n from dup_keys")) as [{ n: number }];
            const onSingles = phaseTimer("dedupe", `Copying people found once (${short(dupKeys)} found more than once are merged next)`, 74, 4);
            await runWithProgress(conn, plan.singles(join(merged, "single.parquet")), (q) => void onSingles(q), { everyMs: every, shouldStop: halt });
            check();
            if (dupKeys > 0) {
              // People found more than once are merged in buckets of about 300k, so memory stays within the cap at any size.
              const buckets = Math.max(1, Math.ceil(dupKeys / 300_000));
              const onSplit = phaseTimer("dedupe", `Sorting ${short(dupKeys)} people found more than once into ${buckets} batches`, 78, 2);
              await runWithProgress(conn, plan.splitDups(join(work, "dups"), buckets), (q) => void onSplit(q), { everyMs: every, shouldStop: halt });
              check();
              const dirs = readdirSync(join(work, "dups"));
              const t2 = Date.now();
              for (let i = 0; i < dirs.length; i++) {
                await runWithProgress(conn, plan.mergeBucket(join(work, "dups", dirs[i]!, "*.parquet"), join(merged, `dup-${i}.parquet`)), () => {}, { everyMs: every, shouldStop: halt });
                check();
                const remain = ((Date.now() - t2) / (i + 1)) * (dirs.length - i - 1);
                stage("dedupe", [`Merging people found more than once: batch ${i + 1} of ${dirs.length}`, left(remain)].filter(Boolean).join(" · "), 80 + ((i + 1) / dirs.length) * 5);
              }
              rmSync(join(work, "dups"), { recursive: true, force: true });
            }
            await conn.run("drop table if exists dup_keys");
            check();
            const [m] = await rows<{ inserted: number; merged: number; blocked: number }>(
              conn,
              `select count(*) filter (where not existed and keep_row) as inserted,
                 coalesce(sum(new_rows) filter (where keep_row), 0) - count(*) filter (where not existed and keep_row) as merged,
                 count(*) filter (where new_rows > 0 and new_blocked) as blocked
               from read_parquet(${lit(join(merged, "*.parquet"))})`,
            );
            counts.inserted = m!.inserted;
            counts.merged = m!.merged;
            counts.blocked = m!.blocked;
            history.push(`${short(counts.inserted)} new people, ${short(counts.merged)} duplicates merged`);
            cp.phase = "write";
            await save();
          }
          const dir = store.nextVersionDir();
          const people = short(existing + counts.inserted);
          const onWrite = phaseTimer("write", `Writing ${people} people, split by country`, 85, 6);
          const t1 = Date.now();
          await store.writeVersion(
            conn,
            `(select * from read_parquet(${lit(join(merged, "*.parquet"))}, union_by_name = true) where keep_row)`,
            dir,
            (sql) => runWithProgress(conn, sql, (q) => void onWrite(q), { everyMs: every, shouldStop: () => stopped || !!helpers.abortSignal?.aborted }),
            (done, total) => {
              check();
              const remain = ((Date.now() - t1) / done) * (total - done);
              stage("write", [`Sorting ${people} people by id: file ${done} of ${total}`, left(remain)].filter(Boolean).join(" · "), 91 + (done / total) * 6);
            },
          );
          check();
          stage("write", "Switching searches to the new version", 97);
          await store.switchTo(conn, dir, { applied_jobs: [...store.manifest.applied_jobs, job.id].slice(-50) });
          // Erasures that arrived while this ran are applied to the new files now.
          if (store.manifest.pending_erase.length) await store.purgeErased();
        });
        history.push(`Wrote the directory (${size(store.manifest.bytes)})`);
        cp.phase = "finish";
        await save();
      }

      // ---------------------------------------------------------------- 4. finish
      stage("finish", "Saving the rejects file", 98);
      const rejects = join(store.root, "rejects", `${dsRow.id}.csv`);
      const stagedFiles = readdirSync(work).filter((f) => f.startsWith("stage-"));
      const parseFiles = readdirSync(work).filter((f) => f.startsWith("prej-"));
      if (stagedFiles.length || parseFiles.length) {
        const parts: string[] = [];
        if (stagedFiles.length)
          parts.push(`select ord + 1 as row, case reason when 'invalid_email' then 'The email address isn''t valid.' when 'no_key' then 'No email address or LinkedIn profile.'
              else 'On the suppression list (nothing kept)' end as reason,
              coalesce(raw_email, '') as email, coalesce(raw_linkedin, '') as linkedin, coalesce(full_name, '') as name, coalesce(company_name, '') as company, '' as line
            from read_parquet(${lit(join(work, "stage-*.parquet"))}) where reason is not null`);
        if (parseFiles.length)
          parts.push(`select row, reason, '' as email, '' as linkedin, '' as name, '' as company, line from read_parquet(${lit(join(work, "prej-*.parquet"))})`);
        await c.run(`copy (select * from (${parts.join(" union all ")}) order by row) to ${lit(rejects)} (header, delimiter ',')`);
        const [r] = await rows<{ n: number }>(c, `select count(*) as n from read_csv(${lit(rejects)}, header = true, all_varchar = true)`);
        if (r!.n === 0) rmSync(rejects, { force: true });
        else p.note = `${short(r!.n)} rejected rows listed in ${rejects}`;
      }
      if (deps.hooks?.onFinish) {
        stage("finish", "Keeping the rows for re-imports", 98.5);
        const meta = (await db.query<{ requested_by: string | null; started_at: string | null }>("select requested_by, started_at::text from public.directory_jobs where id = $1", [job.id])).rows[0];
        const rejected = existsSync(rejects) ? n0((await rows<{ n: number }>(c, `select count(*) as n from read_csv(${lit(rejects)}, header = true, all_varchar = true)`))[0]?.n) : 0;
        await deps.hooks.onFinish(c, {
          jobId: job.id,
          datasetId: dsRow.id,
          work,
          source,
          payload: (job.payload ?? {}) as SourcePayload,
          requestedBy: meta?.requested_by ?? null,
          startedAt: meta?.started_at ?? null,
          counts: { ...counts, rejected },
        });
      }
      stage("finish", "Updating the dataset", 99);
      await db.query(
        `update public.directory_datasets set status = 'ready', error = null, file_path = null, imported_at = now(),
           rows_read = $2, rows_imported = $3, rows_merged = $4, rows_blocked = $5, rows_invalid = $6, rows_suppressed = $7, updated_at = now()
         where id = $1`,
        [dsRow.id, counts.rows_read, counts.inserted, counts.merged, counts.blocked, counts.invalid, counts.suppressed],
      );
      // An upload's copy only takes space now; a file chosen on this computer stays where it is.
      if (!local && dsRow.file_path && source) rmSync(source, { force: true }), rmSync(`${source}.__meta`, { force: true });
      clearInterval(tick);
      await lastWrite;
      if (!history.includes(STAGES.finish)) history.push(STAGES.finish);
      p.stage = "Done";
      p.detail = `${short(counts.inserted)} new people, ${short(counts.merged)} merged, ${short(counts.blocked)} region-blocked, ${short(counts.invalid)} unusable`;
      p.percent = 100;
      const final = { ...snapshot(), checkpoint: undefined };
      await db.query(
        `update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, error = null, finished_at = now(), updated_at = now()
          where id = $1 and status = 'running'`,
        [job.id, JSON.stringify(final)],
      );
      rmSync(work, { recursive: true, force: true });
      deps.log.info("directory import done", { job: job.id, ...counts, bytes: dirBytes(join(store.root, store.manifest.people ?? "")) });
    } catch (e) {
      clearInterval(tick);
      await lastWrite;
      const message = e instanceof Error ? e.message : String(e);
      if (e instanceof Stopped || (stopped && /interrupt/i.test(message))) {
        // Staff stopped it (the row already says so): drop the work files.
        rmSync(work, { recursive: true, force: true });
        return;
      }
      if (e instanceof Paused || helpers.abortSignal?.aborted) {
        p.stage = "Paused";
        p.detail = `climbOS closed. It carries on from ${short(counts.rows_read)} rows when climbOS opens again.`;
        await db.query(`update public.directory_jobs set status = 'queued', progress = $2::jsonb, updated_at = now() where id = $1 and status = 'running'`, [
          job.id,
          JSON.stringify(snapshot()),
        ]);
        throw new Error("Paused while climbOS closes; it carries on at the next launch.");
      }
      const final = e instanceof Permanent || (e instanceof SourceError && e.permanent) || helpers.job.attempts >= helpers.job.max_attempts;
      deps.log.warn("directory import failed", { job: job.id, final, error: message });
      await db.query(
        `update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb,
           finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'`,
        [job.id, final ? "failed" : "queued", message, JSON.stringify(snapshot())],
      );
      if (final) {
        await db.query("update public.directory_datasets set status = 'failed', error = left($2, 1000), updated_at = now() where id = $1 and status = 'importing'", [
          job.dataset_id,
          message,
        ]);
        rmSync(work, { recursive: true, force: true });
        return;
      }
      throw e;
    } finally {
      clearInterval(tick);
      await opened?.close();
      c?.closeSync();
    }
  };
}

const EMPTY: Partial<Record<SourceKind, string>> = {
  csv: "The file has no rows under its header.",
  xlsx: "That sheet has no rows under its header row.",
  json: "This JSON file has no records.",
  parquet: "This Parquet file has no rows.",
  postgres: "That table or query returned no rows.",
  mysql: "That table or query returned no rows.",
};

/**
 * Loads one chunk into the temp table `raw` (columns c0..c<width-1>, all
 * text) and the lines DuckDB couldn't read into `rej`. CSV chunks are read
 * with fixed columns and no guessing; JSON and Parquet chunks arrive with
 * their columns split out already.
 */
export async function loadChunk(
  conn: DuckDBConnection,
  chunk: Chunk,
  o: { kind: SourceKind; delimiter: string; encoding: string; width: number },
): Promise<void> {
  const header = chunk.header && o.kind === "csv";
  const colsDef = `{${Array.from({ length: o.width }, (_, i) => `'c${i}': 'VARCHAR'`).join(", ")}}`;
  const opts = (parallel: boolean) =>
    [
      `header = ${header}`,
      `delim = ${lit(o.kind === "csv" ? o.delimiter : ",")}`,
      `quote = '"'`,
      `escape = '"'`,
      `auto_detect = false`,
      `columns = ${colsDef}`,
      `null_padding = true`,
      `strict_mode = false`,
      `ignore_errors = true`,
      `store_rejects = true`,
      `rejects_table = 'rej'`,
      `rejects_scan = 'rej_scan'`,
      `max_line_size = 10000000`,
      `parallel = ${parallel}`,
      `encoding = ${lit(o.kind === "csv" ? o.encoding : "utf-8")}`,
    ].join(", ");
  const load = async (parallel: boolean) => {
    if (chunk.format === "parquet") {
      // JSON and Parquet chunks: the columns already split out; unreadable JSON lines are rejects.
      const cols = Array.from({ length: o.width }, (_, i) => `c${i}`).join(", ");
      await conn.run(`create or replace temp table raw as select ${cols} from read_parquet(${lit(chunk.file)}) where ok`);
      await conn.run(
        `create or replace temp table rej as select (file_row_number + 1)::bigint as line, 'UNREADABLE' as error_type,
           'not valid JSON' as error_message, line as csv_line from read_parquet(${lit(chunk.file)}, file_row_number = true) where not ok`,
      );
      return;
    }
    await conn.run(`create or replace temp table raw as select * from read_csv(${lit(chunk.file)}, ${opts(parallel)})`);
  };
  await conn.run("drop table if exists rej; drop table if exists rej_scan");
  try {
    await load(chunk.parallel);
  } catch (e) {
    if (!chunk.parallel || !/parallel/i.test(String((e as Error).message))) throw e;
    await load(false);
  }
}

/** Reads the next chunk from the source while DuckDB works on this one. */
export async function* oneAhead<T>(gen: AsyncGenerator<T>): AsyncGenerator<T> {
  let next = gen.next();
  try {
    for (;;) {
      const r = await next;
      if (r.done) return;
      next = gen.next();
      // An error in the read-ahead surfaces when it's awaited, not as an unhandled rejection.
      next.catch(() => {});
      yield r.value;
    }
  } finally {
    await gen.return(undefined).catch(() => {});
  }
}

function freeDisk(dir: string): number {
  try {
    const s = statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

const FIELDS = [
  "email_domain", "full_name", "first_name", "last_name", "title", "company_name", "company_domain", "website", "phone",
  "linkedin_url", "city", "state", "country",
] as const;

/**
 * Merges the staged rows with the current directory, as
 * public.directory_import_rows() does row by row: one person per email (per
 * LinkedIn profile when there is no email); what is stored wins and new rows
 * fill the gaps, in file order; blocked stays blocked; every dataset is kept
 * in dataset_ids. With keep_blocked off, blocked people who aren't stored
 * already are counted and left out, and blocked rows only mark people
 * already stored as blocked.
 *
 * In steps, so memory stays within the cap at any size:
 *   findDups   the keys that occur more than once (new rows listed twice, or
 *              matching someone stored); only keys are hashed
 *   singles    everyone else, copied through untouched
 *   splitDups  the rows of people found more than once, split into buckets by key
 *   mergeBucket one bucket merged field by field
 * New people get id next_id + their row's place in the file, so ids follow
 * the file without a sort. The output keeps helper columns (existed,
 * new_rows, new_blocked, keep_row) for the counts.
 */
export function mergeSql(store: DirectoryStore, staged: string, datasetId: string, keepBlocked: boolean) {
  const ds = lit(datasetId);
  const next = store.manifest.next_id;
  const erased = store.manifest.pending_erase;
  const notErased = erased.length ? `and (email is null or email not in (${erased.map(lit).join(", ")}))` : "";
  const hide = (col: string) => (keepBlocked ? col : `case when not region_blocked then ${col} end`);
  const agg = (col: string) => `arg_min(${col}, sk) filter (where ${col} is not null) as ${col}`;
  const key = "case when email is not null then 'e:' || email else 'l:' || linkedin_url end";
  const ex = `(select ${key} as k, id, email, ${FIELDS.join(", ")}, region_blocked, email_status, extra, dataset_ids, created_at, updated_at
    from ${store.peopleSql()} where true ${notErased})`;
  const nw = `(select ${key} as k, email, ${FIELDS.map((f) => `${hide(f)} as ${f}`).join(", ")}, region_blocked, ${hide("extra")} as extra, ord
    from read_parquet(${lit(staged)}) where reason is null)`;
  const now = "now()::timestamp";
  const copyTo = (sql: string, out: string, extra = "") => `copy (${sql}) to ${lit(out)} (format parquet, compression zstd${extra})`;
  return {
    findDups: `
create or replace temp table dup_keys as
with nk as (select k, count(*) as n from ${nw} group by k)
select k from nk where n > 1
union
select nk.k from nk semi join ${ex} e on e.k = nk.k`,
    singles: (out: string) =>
      copyTo(
        `-- People stored once and not in this file: unchanged.
select id, email, ${FIELDS.join(", ")}, region_blocked, email_status, extra, dataset_ids, created_at, updated_at,
  true as existed, 0::bigint as new_rows, false as new_blocked, true as keep_row
from ${ex} e anti join dup_keys d on d.k = e.k
union all by name
-- New people listed once.
select ${next} + ord as id, email, ${FIELDS.join(", ")}, region_blocked, 'unverified' as email_status, coalesce(extra, '{}') as extra,
  [${ds}] as dataset_ids, ${now} as created_at, ${now} as updated_at,
  false as existed, 1::bigint as new_rows, region_blocked as new_blocked, ${keepBlocked ? "true" : "not region_blocked"} as keep_row
from ${nw} n anti join dup_keys d on d.k = n.k`,
        out,
      ),
    splitDups: (dir: string, buckets: number) =>
      copyTo(
        `select *, hash(k) % ${buckets} as bucket from (
  select e.*, 0 as prio, e.id as ord from ${ex} e semi join dup_keys d on d.k = e.k
  union all by name
  select n.*, 1 as prio, null::bigint as id, null::varchar as email_status, null::varchar[] as dataset_ids,
    null::timestamp as created_at, null::timestamp as updated_at
  from ${nw} n semi join dup_keys d on d.k = n.k)`,
        dir,
        ", partition_by (bucket)",
      ),
    mergeBucket: (files: string, out: string) =>
      copyTo(
        `select coalesce(old_id, ${next} + first_new) as id, email, ${FIELDS.join(", ")}, region_blocked,
  coalesce(email_status, 'unverified') as email_status,
  case when strlen(extra_all) <= 4000 then extra_all else coalesce(extras[1], '{}') end as extra,
  case when not existed then [${ds}]
    when new_used > 0 and not list_contains(old_ds, ${ds}) and len(old_ds) < 100 then list_append(old_ds, ${ds})
    else old_ds end as dataset_ids,
  coalesce(old_created, ${now}) as created_at,
  case when new_used > 0 or old_updated is null then ${now} else old_updated end as updated_at,
  existed, new_rows, new_blocked, existed or ${keepBlocked ? "true" : "not new_blocked"} as keep_row
from (
  select g.*, case when len(extras) is null or len(extras) = 0 then '{}' when len(extras) = 1 then extras[1]
      else list_reduce(extras, (a, x) -> json_merge_patch(x, a)::varchar) end as extra_all
  from (
    select k, min(id) as old_id, ${agg("email")}, ${FIELDS.map(agg).join(", ")},
      bool_or(region_blocked) as region_blocked,
      bool_or(prio = 0) as existed,
      coalesce(bool_or(prio = 1 and region_blocked), false) as new_blocked,
      count(*) filter (where prio = 1) as new_rows,
      count(*) filter (where prio = 1 and ${keepBlocked ? "true" : "not region_blocked"}) as new_used,
      min(ord) filter (where prio = 1) as first_new,
      arg_min(email_status, sk) filter (where prio = 0) as email_status,
      arg_min(dataset_ids, sk) filter (where prio = 0) as old_ds,
      arg_min(created_at, sk) filter (where prio = 0) as old_created,
      arg_min(updated_at, sk) filter (where prio = 0) as old_updated,
      list(extra order by sk) filter (where extra is not null and extra <> '{}') as extras
    from (select *, prio::bigint * 1000000000000000 + ord as sk from read_parquet(${lit(files)}, hive_partitioning = false))
    group by k
  ) g
)`,
        out,
      ),
  };
}

export const IMPORT_PEOPLE_COLUMNS = PEOPLE_COLUMN_LIST;
