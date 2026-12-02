import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statfsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import type { DuckDBConnection } from "./duck";
import type { DirectoryMapping } from "@climbos/leads/directory";
import { freeFloor, lit, parseBytes, partitionedCopy, rows, runWithProgress, WORKING_SPACE_HINT } from "./duck";
import { CLEAN_RULE_KEYS, cleanupSummary } from "@climbos/leads/clean";
import { freeMailFromDefinition, normaliseChunk, planColumns, prepareLookups, rejectReasonSql } from "./normalise";
import type { DbConnections } from "./databases";
import { openSource, SourceError, type Chunk, type OpenedSource, type SourceCursor, type SourceKind, type SourcePayload } from "./sources";
import { dirBytes, PEOPLE_COLUMN_LIST, type DirectoryStore } from "./store";
import { datasetSource, EMAILS_TYPE, MERGE_FIELDS, PROV_TYPE, mergeGroupSql, rankMacros, recordCandidates, token as makeToken, tokStruct } from "./model";
import { KEY_MACROS } from "./keys";
import { mergedPeopleSql, NOT_KEPT_FILE, type DirectoryModel } from "./merged";
import type { WorkingSpace, WorkPlace } from "./working-space";
import { boostLog, stepTime } from "../compute/boost";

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

/** A job task; `queue_name` is the lane it was claimed from (lanes.ts), when a runner gave it. */
export type ImportTask = (payload: unknown, helpers: { job: { attempts: number; max_attempts: number; queue_name?: string | null }; abortSignal?: AbortSignal }) => Promise<void>;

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
  /** The merged-record layers (Plan 10.17): source rows, indexes, companies, duplicates, links. */
  model?: DirectoryModel | null;
  /** Saved live-database connections (passwords in the Keychain). */
  connections?: DbConnections;
  /** After an import is done (the AI clean-up queues its pass for the dataset); a failure here never fails the import. */
  onDone?: (datasetId: string, jobId: string) => Promise<unknown>;
  /** The working space for big imports (another drive), checked before each job; without it, work stays in the Directory's folder. */
  workingSpace?: WorkingSpace;
  /** Tests: smaller thresholds for "very large file" (HUGE_IMPORT_ROWS, HUGE_IMPORT_BYTES). */
  huge?: { rows: number; bytes: number };
};

/**
 * A file this big keeps no separate copy of its original rows (the owner, 2026-12-02): more than 10M rows, or more than
 * 5 GB. The dataset says "Source rows not kept (very large file)"; rebuilds use its people's merged records instead
 * (DirectoryModel.sourcesSql), and merges of its people can't be undone from the merge log.
 */
export const HUGE_IMPORT_ROWS = 10_000_000;
export const HUGE_IMPORT_BYTES = 5e9;
export const isHugeImport = (rows: number, bytes: number, maxRows = HUGE_IMPORT_ROWS, maxBytes = HUGE_IMPORT_BYTES) => rows > maxRows || bytes > maxBytes;

type Checkpoint = {
  phase: "read" | "dedupe" | "write" | "finish";
  chunk: number;
  cursor: SourceCursor;
  /** Rows (including unreadable ones) read before the next chunk. */
  rows_before: number;
  /** When this import's rows were stamped (their provenance), fixed at the first merge so a resume gives the same tokens. */
  token_at?: number;
  /** The first id given to new people. */
  new_from?: number;
  /** The layers after the import (indexes, companies, duplicates, links) are done. */
  after_done?: boolean;
  /** Where this import's work files are (a working space on another drive, or the Directory's folder), kept for a resume. */
  work_root?: string;
  /** A very large file: its source rows aren't kept (HUGE_IMPORT_ROWS). */
  huge?: boolean;
};

type Counts = {
  rows_read: number;
  inserted: number;
  merged: number;
  blocked: number;
  invalid: number;
  suppressed: number;
  /** What the clean-up rules changed, per rule (packages/leads/src/clean CLEAN_RULES), plus throwaway_email and test_data rejects. */
  cleaned: Record<string, number>;
};

type JobRow = { id: string; dataset_id: string | null; payload: Record<string, unknown>; progress: Record<string, unknown>; attempts: number };
type DatasetRow = { id: string; name?: string; file_path: string | null; file_bytes: number | null; mapping: DirectoryMapping; headers: string[]; keep_blocked: boolean };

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
  // 64 MB: two chunks are in flight at once (one read, one normalised), so this keeps the memory of one 128 MB chunk.
  const chunkBytes = deps.chunkBytes ?? 64 * 1024 * 1024;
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
      await db.query<DatasetRow>("select id, name, file_path, file_bytes, mapping, headers, keep_blocked from public.directory_datasets where id = $1", [job.dataset_id])
    ).rows[0];

    const store = deps.store;
    const prev = job.progress ?? {};
    const cp: Checkpoint = (prev.checkpoint as Checkpoint | undefined) ?? { phase: "read", chunk: 0, cursor: {}, rows_before: 0 };
    // Work files on the working space for big imports when it's usable (checked now), else in the Directory's folder; a
    // resume keeps the place it started in while that is still there.
    const place: WorkPlace =
      cp.work_root && existsSync(cp.work_root)
        ? { root: cp.work_root, onWorkingSpace: cp.work_root !== store.root, note: null }
        : (deps.workingSpace?.place() ?? { root: store.root, onWorkingSpace: false, note: null });
    cp.work_root = place.root;
    const work = join(place.root, "imports", job.id);
    mkdirSync(work, { recursive: true });
    if (place.onWorkingSpace) store.duck.setSpillRoot(join(place.root, "spill"));
    // The watchdog keeps the last 10 GB free on this folder's disk as on the Directory's.
    store.duck.watchDir(work);
    const counts: Counts = {
      rows_read: n0(prev.rows_read),
      inserted: n0(prev.inserted),
      merged: n0(prev.merged),
      blocked: n0(prev.blocked),
      invalid: n0(prev.invalid),
      suppressed: n0(prev.suppressed),
      cleaned: Object.fromEntries(Object.entries((prev.cleaned as Record<string, unknown> | undefined) ?? {}).map(([k, v]) => [k, n0(v)])),
    };
    const history: string[] = Array.isArray(prev.history) ? (prev.history as string[]).slice(-8) : [];
    const p = {
      stage: STAGES[cp.phase] as string,
      detail: "Starting",
      percent: 0,
      bytes_read: n0(prev.bytes_read),
      bytes_total: n0(prev.bytes_total) || null,
      note: place.note ?? undefined,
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

    // How long each step took and with which limits, for climbOS's log (compute/boost.ts): the owner reads these to
    // see what boost gains, e.g. "[directory] import X: merging people found more than once 1.2M rows in 4m12s (boost: ...)".
    const clock = stepTime();
    const whole = stepTime();
    const logStep = (what: string, n?: number) => boostLog(`[directory] import ${dsRow?.name ?? job.id}: ${clock.done(what, n)}`);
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
      // The field-rule macros (model.ts), with the owner's trust ranking when the model is there.
      if (deps.model) await deps.model.loadTrust();
      else await store.duck.define("model", rankMacros({}, freeMailFromDefinition(def)) + KEY_MACROS);

      // ---------------------------------------------------------------- 1. read
      if (cp.phase === "read") {
        stage("read", "Checking free disk space", 0);
        // The owner's rule: no limit while importing, only the last 10 GB of each disk stays free (the import dialog
        // warns up front when the disks look short; the watchdog in duck.ts stops a step at the floor).
        const free = Math.min(deps.freeBytes?.() ?? freeDisk(store.root), freeDisk(work));
        if (free < freeFloor() && cp.chunk === 0) throw new Permanent(`Not enough disk space: ${size(free)} is free, and climbOS always leaves ${size(freeFloor())} free. ${WORKING_SPACE_HINT}`);
        // Chunks written before an interruption but not checkpointed are redone.
        for (const f of readdirSync(work)) {
          const m = /^(?:stage|prej|src)-(\d+)\./.exec(f);
          if (m && Number(m[1]) >= cp.chunk) rmSync(join(work, f), { force: true });
        }
        const headers = (dsRow.headers ?? []).map(String);
        const plan = planColumns(dsRow.mapping ?? {}, headers);
        const width = Math.max(headers.length, 1);
        const colsDef = `{${Array.from({ length: width }, (_, i) => `'c${i}': 'VARCHAR'`).join(", ")}}`;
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
          stage("read", parts.join(" · "), (doneBytes / Math.max(1, sourceBytes)) * 60);
        };
        readDetail();
        const progressTimer = setInterval(readDetail, every);
        try {
          // Two chunks at a time on two connections: while one connection normalises chunk k, the other reads
          // chunk k+1 (a chunk alone keeps only part of DuckDB's threads busy; a multi-line CSV is read on one).
          // Chunk k+1's place in the file needs only chunk k's row count, known as soon as chunk k is read; the
          // counts and the checkpoint still move in file order, once a chunk's results are on disk.
          // Normalising a chunk is one wide query: each DuckDB thread on it holds about 250 MB of working rows,
          // whatever the chunk's size (measured on a 9-column CSV). Under a small cap fewer threads and one lane;
          // at 488 MB, 8 threads on two lanes ran out of memory on any file over about 200,000 rows.
          const par = readParallelism(store.duck.memoryLimit, store.duck.threads);
          // A ceiling the boost never goes above (duck.ts limitThreads); released when the read ends.
          const unlimit = par.threads < store.duck.threads ? await store.duck.limitThreads(par.threads) : null;
          const second = par.lanes > 1 ? await store.duck.connect() : null;
          // (preserve_insertion_order is a global setting, set above: rows keep their place in the file.)
          const lanes: DuckDBConnection[] = second ? [conn, second] : [conn];
          const busy: Promise<unknown>[] = lanes.map(() => Promise.resolve());
          let geoLock: Promise<unknown> = Promise.resolve();
          let rowsBefore: Promise<number> = Promise.resolve(cp.rows_before);
          let inOrder: Promise<void> = Promise.resolve();
          let failed: unknown = null;
          let nextIndex = cp.chunk;
          try {
          for await (const chunk of oneAhead(chunks)) {
            check();
            if (failed) throw failed;
            const index = nextIndex++;
            const lane = index % lanes.length;
            const lc = lanes[lane]!;
            // That connection's previous chunk must be finished first (at most two chunks in flight).
            await busy[lane]!.catch(() => {});
            if (failed) throw failed;
            const pad = String(index).padStart(6, "0");
            const header = chunk.header && kind === "csv";
            const opts = (parallel: boolean) =>
              [
                `header = ${header}`,
                `delim = ${lit(kind === "csv" ? delimiter : ",")}`,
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
                `encoding = ${lit(kind === "csv" ? encoding : "utf-8")}`,
              ].join(", ");
            const load = async (parallel: boolean) => {
              if (chunk.format === "parquet") {
                // JSON and Parquet chunks: the columns already split out; unreadable JSON lines are rejects.
                const cols = Array.from({ length: width }, (_, i) => `c${i}`).join(", ");
                await lc.run(`create or replace temp table raw as select ${cols} from read_parquet(${lit(chunk.file)}) where ok`);
                await lc.run(
                  `create or replace temp table rej as select (file_row_number + 1)::bigint as line, 'UNREADABLE' as error_type,
                     'not valid JSON' as error_message, line as csv_line from read_parquet(${lit(chunk.file)}, file_row_number = true) where not ok`,
                );
                return;
              }
              await lc.run(`create or replace temp table raw as select * from read_csv(${lit(chunk.file)}, ${opts(parallel)})`);
            };
            const before = rowsBefore;
            // 1. Read the chunk; its row count gives the next chunk its place in the file.
            const loaded = (async () => {
              await lc.run("drop table if exists rej; drop table if exists rej_scan");
              try {
                await load(chunk.parallel);
              } catch (e) {
                if (!chunk.parallel || !/parallel/i.test(String((e as Error).message))) throw e;
                await load(false);
              }
              const [cnt] = await rows<{ n: number; bad: number }>(
                lc,
                `select (select count(*) from raw) as n, (select count(*) from rej where error_type not in ('MISSING COLUMNS', 'TOO MANY COLUMNS')) as bad`,
              );
              return { n: cnt!.n, bad: cnt!.bad, before: await before };
            })();
            rowsBefore = loaded.then((x) => x.before + x.n + x.bad);
            // 2. Normalise it into its staging file.
            const done = loaded.then(async ({ before: rb, bad }) => {
              await lc.run(`create or replace temp view rawv as select (${rb} + rowid)::bigint as ord, * from raw`);
              // The lookups (normaliseChunk fills them) are shared by both connections: one writer at a time.
              const g = geoLock.then(() => normaliseChunk(lc, "rawv", plan));
              geoLock = g.catch(() => {});
              const people = await g;
              // Row groups of 20,000: the writer holds a row group per thread in memory (122,880 rows of every column by default).
              await lc.run(`copy (${people}) to ${lit(join(work, `stage-${pad}.parquet`))} (format parquet, compression zstd, row_group_size 20000)`);
              const stageFile = lit(join(work, `stage-${pad}.parquet`));
              const [st] = await rows<{ n: number; invalid: number; suppressed: number }>(
                lc,
                `select count(*) as n, count(*) filter (where reason is not null and reason <> 'suppressed') as invalid,
                   count(*) filter (where reason = 'suppressed') as suppressed from read_parquet(${stageFile})`,
              );
              // What the clean-up changed in this chunk (a bit per rule), and the rows it refused as throwaway or test data.
              const [cl] = await rows<Record<string, number>>(
                lc,
                `select ${CLEAN_RULE_KEYS.map((k, i) => `sum((cleaned >> ${i}) & 1) as ${k}`).join(", ")},
                   count(*) filter (where reason = 'throwaway_email') as throwaway_email, count(*) filter (where reason = 'test_data') as test_data
                 from read_parquet(${stageFile})`,
              );
              // Lines DuckDB couldn't read at all (padded short rows are kept and checked like any row).
              if (bad) {
                await lc.run(
                  `copy (select ${rb} + line - ${header ? 1 : 0} as row, 'Couldn''t read this row: ' || error_message as reason, left(csv_line, 500) as line
                     from rej where error_type not in ('MISSING COLUMNS', 'TOO MANY COLUMNS')) to ${lit(join(work, `prej-${pad}.parquet`))} (format parquet)`,
                );
              }
              await lc.run("drop view if exists rawv; drop table if exists raw");
              rmSync(chunk.file, { force: true });
              return { st: st!, bad, cl: cl ?? {} };
            });
            // 3. In file order: counts, checkpoint, progress.
            const prev = inOrder;
            inOrder = done.then(async ({ st, bad, cl }) => {
              await prev;
              for (const [ck, cn] of Object.entries(cl)) if (Number(cn)) counts.cleaned[ck] = (counts.cleaned[ck] ?? 0) + Number(cn);
              counts.rows_read += st.n + bad;
              counts.invalid += st.invalid + bad;
              counts.suppressed += st.suppressed;
              if (unit === "bytes") p.bytes_read = chunk.bytesDone;
              cp.chunk = index + 1;
              cp.cursor = chunk.next;
              cp.rows_before += st.n + bad;
              readDetail();
              // The checkpoint only moves once the chunk's results are on disk.
              lastWrite = lastWrite.then(() => save()).catch(() => {});
              await lastWrite;
            });
            inOrder.catch((e: unknown) => (failed ??= e));
            busy[lane] = inOrder;
          }
          await inOrder;
          check();
          } finally {
            await Promise.allSettled(busy);
            second?.closeSync();
            await unlimit?.();
          }
        } finally {
          clearInterval(progressTimer);
        }
        check();
        if (counts.rows_read === 0) throw new Permanent(EMPTY[kind] ?? "That table has no rows.");
        if (!fromDb) p.bytes_read = sourceBytes;
        logStep("reading and cleaning", counts.rows_read);
        history.push(`Read ${short(counts.rows_read)} rows (${short(counts.invalid)} unusable, ${short(counts.suppressed)} suppressed)`);
        const tidy = cleanupSummary(counts.cleaned);
        if (tidy) history.push(`Clean-up: ${tidy}`);
        cp.phase = "dedupe";
        await save();
      }

      // ------------------------------------------------- 2 and 3. dedupe, write
      if ((cp.phase === "dedupe" || cp.phase === "write") && store.manifest.applied_jobs.includes(job.id)) cp.phase = "finish";
      // The last chunk's tables hold about a chunk of text in memory: free it before the merge needs the room.
      await conn.run("drop view if exists rawv; drop table if exists raw; drop table if exists rej; drop table if exists rej_scan");
      if (cp.phase === "dedupe" || cp.phase === "write") {
        stage("dedupe", store.locked ? "Waiting for another change to the directory to finish" : "Starting", 60);
        await store.withLock(async () => {
          check();
          // Not counting the wait for the lock.
          clock.restart();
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
          const halt = () => stopped || !!helpers.abortSignal?.aborted;
          if (cp.phase === "dedupe") {
            cp.token_at = Date.now();
            cp.new_from = store.manifest.next_id;
          }
          cp.token_at ??= Date.now();
          cp.new_from ??= store.manifest.next_id;
          const plan = mergeSql(store, staged, dsRow.id, dsRow.keep_blocked, {
            token: makeToken({ source: datasetSource(dsRow.id), at: cp.token_at }),
            keyMapFile: join(work, "keymap.parquet"),
            next: cp.new_from,
          });
          if (cp.phase === "dedupe") {
            const fresh = short(counts.rows_read - counts.invalid - counts.suppressed);
            // Which stored person each new email or LinkedIn profile belongs to (the key indexes, when built).
            const idx = deps.model?.indexes.ready ? { email: deps.model.indexes.fullRelation("email"), social: deps.model.indexes.fullRelation("social") } : null;
            const onMap = phaseTimer("dedupe", `Looking up ${fresh} new rows in the ${idx ? "key indexes" : "directory"}`, 60, 1);
            await runWithProgress(conn, plan.keyMap(idx), (q) => void onMap(q), { everyMs: every, shouldStop: halt });
            check();
            const freshRows = counts.rows_read - counts.invalid - counts.suppressed;
            logStep("looking up new rows' keys", freshRows);
            rmSync(merged, { recursive: true, force: true });
            rmSync(join(work, "dups"), { recursive: true, force: true });
            mkdirSync(merged, { recursive: true });
            const onKeys = phaseTimer("dedupe", `Finding people already in the directory or listed twice: ${fresh} new rows, ${short(existing)} people stored`, 61, 2);
            await runWithProgress(conn, plan.findDups, (q) => void onKeys(q), { everyMs: every, shouldStop: halt });
            check();
            logStep("finding people already stored or listed twice", freshRows);
            const [{ n: dupKeys, r: dupRows }] = (await rows<{ n: number; r: number }>(conn, "select count(*) as n, coalesce(sum(n), 0) as r from dup_keys")) as [
              { n: number; r: number },
            ];
            const onSingles = phaseTimer("dedupe", `Copying people found once (${short(dupKeys)} found more than once are merged next)`, 63, 3);
            // In batches of about 2M rows (stored people by id, new ones by place in the file), so memory stays bounded at any size.
            const [range] = await rows<{ hi_id: number | null; hi_ord: number | null }>(
              conn,
              `select (select max(id) from ${store.peopleSql()}) as hi_id, (select max(ord) from read_parquet(${lit(staged)})) as hi_ord`,
            );
            const SPAN = 2_000_000;
            const jobs: [kind: "stored" | "new", lo: number][] = [];
            for (let lo = 0; lo <= (range!.hi_id ?? -1); lo += SPAN) jobs.push(["stored", lo]);
            for (let lo = 0; lo <= (range!.hi_ord ?? -1); lo += SPAN) jobs.push(["new", lo]);
            for (let i = 0; i < jobs.length; i++) {
              const [kind, lo] = jobs[i]!;
              const out = join(merged, `single-${kind}-${i}.parquet`);
              const sql = kind === "stored" ? plan.singlesStored(out, lo, lo + SPAN - 1) : plan.singlesNew(out, lo, lo + SPAN - 1);
              await runWithProgress(conn, sql, (q) => void onSingles({ percent: ((i + (q.percent ?? 0) / 100) / jobs.length) * 100 }), { everyMs: every, shouldStop: halt });
              check();
            }
            logStep("copying people found once", existing + freshRows);
            if (dupKeys > 0) {
              // People found more than once are merged in buckets of about 100k, so memory stays within the cap at any size (a 2 GB cap on a 16 GB Mac),
              // and of at most about 250,000 of their rows at 2 GB, fewer under a smaller cap: a person's rows are merged as lists, which don't
              // spill (1,000 addresses on 100 rows each ran out of memory at 488 MB in one bucket).
              const rowsPerBucket = Math.max(20_000, Math.floor((250_000 * parseBytes(store.duck.memoryLimit)) / 2 ** 31));
              const buckets = Math.max(1, Math.ceil(dupKeys / 100_000), Math.ceil(dupRows / rowsPerBucket));
              const onSplit = phaseTimer("dedupe", `Sorting ${short(dupKeys)} people found more than once into ${buckets} batches`, 66, 2);
              await partitionedCopy(conn, {
                select: plan.splitDupsSelect(buckets),
                col: "bucket",
                n: buckets,
                out: join(work, "dups"),
                tmp: join(work, "dups-split"),
                options: "format parquet, compression zstd, row_group_size 20000",
                threads: store.duck.threads,
                run: (sql) => runWithProgress(conn, sql, (q) => void onSplit(q), { everyMs: every, shouldStop: halt }),
              });
              check();
              logStep(`sorting people found more than once into ${buckets} batches`, dupRows);
              const dirs = readdirSync(join(work, "dups"));
              const t2 = Date.now();
              for (let i = 0; i < dirs.length; i++) {
                await runWithProgress(conn, plan.mergeBucket(join(work, "dups", dirs[i]!, "*.parquet"), join(merged, `dup-${i}.parquet`)), () => {}, { everyMs: every, shouldStop: halt });
                check();
                const remain = ((Date.now() - t2) / (i + 1)) * (dirs.length - i - 1);
                stage("dedupe", [`Merging people found more than once: batch ${i + 1} of ${dirs.length}`, left(remain)].filter(Boolean).join(" · "), 68 + ((i + 1) / dirs.length) * 4);
              }
              rmSync(join(work, "dups"), { recursive: true, force: true });
              logStep("merging people found more than once", dupRows);
            }
            // Kept as a file for the source rows (the write step may run after a restart).
            await conn.run(`copy (select g from dup_keys) to ${lit(join(work, "dupkeys.parquet"))} (format parquet)`);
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
            // People already stored that this file added to, for the layers after the import.
            await conn.run(`copy (select id from read_parquet(${lit(join(merged, "*.parquet"))}, union_by_name = true) where existed and new_rows > 0 and keep_row) to ${lit(join(work, "touched.parquet"))} (format parquet)`);
            cp.phase = "write";
            await save();
          }
          const dir = store.nextVersionDir();
          const people = short(existing + counts.inserted);
          cp.huge ??= isHugeImport(counts.rows_read, sourceBytes, deps.huge?.rows, deps.huge?.bytes);
          if (deps.model && cp.huge) {
            // A very large file: no separate copy of its rows (it doubled the import's disk and temporary space).
            deps.model.markSourceNotKept(dsRow.id, { rows: counts.rows_read, bytes: sourceBytes, job: job.id });
            if (!history.some((h) => h.startsWith("Source rows not kept")))
              history.push(`Source rows not kept (very large file: ${short(counts.rows_read)} rows, ${size(sourceBytes)}): rebuilds use these people's merged records, and merges of them can't be undone from the merge log`);
          } else if (deps.model) {
            const onSrc = phaseTimer("write", "Keeping this file's rows as source rows (never changed)", 72, 1);
            // Without people found more than once there's no duplicates file: an empty one keeps the query simple.
            if (!readdirSync(merged).some((f) => f.startsWith("dup-")))
              await conn.run(`copy (select null::varchar as g, null::bigint as id, null::bigint as new_rows, null::boolean as keep_row where false) to ${lit(join(merged, "dup-none.parquet"))} (format parquet)`);
            if (!existsSync(join(work, "dupkeys.parquet")))
              await conn.run(`copy (select distinct g from read_parquet(${lit(join(merged, "dup-*.parquet"))}, union_by_name = true) where g is not null) to ${lit(join(work, "dupkeys.parquet"))} (format parquet)`);
            await deps.model.writeSourceRows(conn, plan.sourceRows(merged, join(work, "dupkeys.parquet"), cp.token_at), dsRow.id, job.id, (sql) =>
              runWithProgress(conn, sql, (q) => void onSrc(q), { everyMs: every, shouldStop: halt }),
            );
            check();
            logStep("keeping this file's rows as source rows", counts.rows_read);
          }
          const onWrite = phaseTimer("write", `Writing ${people} people, split by country`, 73, 4);
          const t1 = Date.now();
          await store.writeVersion(
            conn,
            `(select * from read_parquet(${lit(join(merged, "*.parquet"))}, union_by_name = true) where keep_row)`,
            dir,
            (sql) => runWithProgress(conn, sql, (q) => void onWrite(q), { everyMs: every, shouldStop: () => stopped || !!helpers.abortSignal?.aborted }),
            (done, total) => {
              check();
              const remain = ((Date.now() - t1) / done) * (total - done);
              stage("write", [`Sorting ${people} people by id: file ${done} of ${total}`, left(remain)].filter(Boolean).join(" · "), 77 + (done / total) * 5);
            },
          );
          check();
          logStep("writing the directory", existing + counts.inserted);
          stage("write", "Switching searches to the new version", 82);
          await store.switchTo(conn, dir, { applied_jobs: [...store.manifest.applied_jobs, job.id].slice(-50) });
          // Erasures that arrived while this ran are applied to the new files now.
          if (store.manifest.pending_erase.length) await store.purgeErased();
        });
        history.push(`Wrote the directory (${size(store.manifest.bytes)})`);
        cp.phase = "finish";
        await save();
      }

      // ---------------------------------------------------------------- 4. finish
      stage("finish", "Saving the rejects file", 84);
      const rejects = join(store.root, "rejects", `${dsRow.id}.csv`);
      const stagedFiles = readdirSync(work).filter((f) => f.startsWith("stage-"));
      const parseFiles = readdirSync(work).filter((f) => f.startsWith("prej-"));
      if (stagedFiles.length || parseFiles.length) {
        const parts: string[] = [];
        if (stagedFiles.length)
          parts.push(`select ord + 1 as row, ${rejectReasonSql("reason")} as reason,
              coalesce(raw_email, '') as email, coalesce(raw_linkedin, '') as linkedin, coalesce(full_name, '') as name, coalesce(company_name, '') as company, '' as line
            from read_parquet(${lit(join(work, "stage-*.parquet"))}) where reason is not null`);
        if (parseFiles.length)
          parts.push(`select row, reason, '' as email, '' as linkedin, '' as name, '' as company, line from read_parquet(${lit(join(work, "prej-*.parquet"))})`);
        await c.run(`copy (select * from (${parts.join(" union all ")}) order by row) to ${lit(rejects)} (header, delimiter ',')`);
        const [r] = await rows<{ n: number }>(c, `select count(*) as n from read_csv(${lit(rejects)}, header = true, all_varchar = true)`);
        if (r!.n === 0) rmSync(rejects, { force: true });
        else p.note = `${short(r!.n)} rejected rows listed in ${rejects}`;
      }
      logStep("switching searches to the new version and saving the rejects file");
      if (deps.model && !cp.after_done) {
        // Its own connections from here: with this one closed, DuckDB's process can restart between steps.
        c?.closeSync();
        c = null;
        // Indexes, companies, duplicates under other keys, linked workspace contacts (Plan 10.17).
        const t3 = Date.now();
        const r = await deps.model.afterImport({
          newFrom: cp.new_from ?? store.manifest.next_id,
          touchedFile: join(work, "touched.parquet"),
          onProgress: (detail, part) => {
            const secs = Math.round((Date.now() - t3) / 1000);
            stage("finish", `${detail}${secs >= 5 ? ` · ${secs} s so far` : ""}`, 85 + (part / 100) * 14);
          },
          shouldStop: () => stopped || !!helpers.abortSignal?.aborted,
        });
        logStep("indexes, companies, duplicates under other keys and the search table");
        history.push(`${short(r.autoMerged)} found under other keys and merged, ${short(r.review)} to review`);
        cp.after_done = true;
        await save();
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
      boostLog(`[directory] import ${dsRow.name ?? job.id}: done, ${whole.done(`${short(counts.inserted)} new and ${short(counts.merged)} merged from`, counts.rows_read)}`);
      deps.log.info("directory import done", { job: job.id, ...counts, bytes: dirBytes(join(store.root, store.manifest.people ?? "")) });
      if (deps.onDone) await deps.onDone(dsRow.id, job.id).catch((e: unknown) => deps.log.warn("after-import step failed", { job: job.id, error: String(e) }));
    } catch (e) {
      clearInterval(tick);
      await lastWrite;
      const raw = e instanceof Error ? e.message : String(e);
      // Out of memory or disk (put plainly by duck.ts): say at which step.
      const step = p.detail.replace(/ · .*$/, "");
      const message = /^(Out of memory|Not enough disk space)/.test(raw) && step ? `${step}: ${raw}` : raw;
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
      // A failed attempt is cleaned up and the next one (or Retry) reads the whole file again from the start (the owner,
      // 2026-12-02), unless this import's people are already in (then only the steps after carry on).
      const applied = store.manifest.applied_jobs.includes(job.id);
      if (!applied) cleanUpAttempt(store, deps.model ?? null, job.id, dsRow?.id ?? null, work);
      const progress = applied
        ? snapshot()
        : { stage: final ? "Failed" : "Waiting to try again", detail: final ? message : `Starting again from the first row: ${message}`, percent: 0, history, note: p.note, at: new Date().toISOString() };
      await db.query(
        `update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb,
           finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'`,
        [job.id, final ? "failed" : "queued", message, JSON.stringify(progress)],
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
      store.duck.watchDir(work, false);
      if (place.onWorkingSpace) store.duck.setSpillRoot(null);
    }
  };
}

/**
 * Before another attempt: removes what a failed one left (its staging folder, a half-written source rows file or
 * not-kept mark of this job, a people version it was writing), so the next attempt starts from a clean slate.
 */
export function cleanUpAttempt(store: DirectoryStore, model: DirectoryModel | null, jobId: string, datasetId: string | null, work: string): void {
  rmSync(work, { recursive: true, force: true });
  if (model && datasetId) {
    const dir = join(model.sourceRoot, `ds=${datasetId}`);
    for (const f of [`${jobId}.parquet`, `${jobId}.parquet.tmp`]) rmSync(join(dir, f), { force: true });
    const mark = join(dir, NOT_KEPT_FILE);
    try {
      if ((JSON.parse(readFileSync(mark, "utf8")) as { job?: string }).job === jobId) rmSync(mark, { force: true });
    } catch {
      // No mark.
    }
  }
  const next = store.nextVersionDir();
  if (next !== store.manifest.people) rmSync(join(store.root, next), { recursive: true, force: true });
}

const EMPTY: Partial<Record<SourceKind, string>> = {
  csv: "The file has no rows under its header.",
  xlsx: "That sheet has no rows under its header row.",
  json: "This JSON file has no records.",
  parquet: "This Parquet file has no rows.",
  postgres: "That table or query returned no rows.",
  mysql: "That table or query returned no rows.",
};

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

/**
 * DuckDB threads and connections (lanes) for reading and normalising chunks under the heavy cap `cap`: about 250 MB
 * per thread after 300 MB for the lookups and the chunk itself; two lanes from four threads.
 */
export function readParallelism(cap: string, threads: number): { threads: number; lanes: number } {
  const t = Math.max(1, Math.min(threads, Math.floor((parseBytes(cap) - 300 * 1024 ** 2) / (250 * 1024 ** 2))));
  return { threads: t, lanes: t >= 4 ? 2 : 1 };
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
  "linkedin_url", "city", "state", "country", "job_start_date", "seniority", "department", "geo",
] as const;
/** Staged columns a merge field is read from when they differ: the merged record keeps only what a seniority or department column said. */
const STAGED: Partial<Record<(typeof FIELDS)[number], string>> = { seniority: "seniority_column", department: "department_column" };
/** Places filled from coordinates get their own, lower-ranked source ("geo:ds:<id>", model.ts DEFAULT_TRUST.from_geo). */
const GEO_PLACES = ["city", "state", "country"] as const;

/**
 * Merges the staged rows with the current directory by the field rules of
 * Plan 10.17 (model.ts): one person per email (per LinkedIn profile when
 * there is no email), and a new row whose email or LinkedIn profile already
 * belongs to someone stored, as their address or one of their other
 * addresses, goes to that person (found through the key indexes, `keyMap`).
 * For each field the best value wins: verified, then the more trusted
 * source, then the newer, then the earlier row of the file; every field keeps
 * its provenance token. Blocked stays blocked; every dataset is kept in
 * dataset_ids. With keep_blocked off, blocked people who aren't stored
 * already are counted and left out, and blocked rows only mark people
 * already stored as blocked.
 *
 * In steps, so memory stays within the cap at any size:
 *   findDups    the groups that occur more than once (new rows listed twice,
 *               or matching someone stored); only keys are hashed
 *   singles     everyone else, copied through untouched
 *   splitDups   the rows of people found more than once, split into buckets
 *   mergeBucket one bucket merged field by field
 * New people get id next_id + their row's place in the file, so ids follow
 * the file without a sort. The output keeps helper columns (g, existed,
 * new_rows, new_blocked, keep_row) for the counts and the source rows.
 */
export function mergeSql(
  store: DirectoryStore,
  staged: string,
  datasetId: string,
  keepBlocked: boolean,
  opts: { token: string; keyMapFile: string; next?: number },
) {
  const ds = lit(datasetId);
  const next = opts.next ?? store.manifest.next_id;
  const erased = store.manifest.pending_erase;
  const notErased = erased.length ? `and (email is null or email not in (${erased.map(lit).join(", ")}))` : "";
  const hide = (col: string) => (keepBlocked ? col : `case when not region_blocked then ${col} end`);
  const key = "case when email is not null then 'e:' || email else 'l:' || linkedin_url end";
  const tok = lit(opts.token);
  const ex = `(select 'i:' || id as g, * from ${store.peopleSql()} where true ${notErased})`;
  const nw0 = `(select ${key} as k, email, ${FIELDS.map((f) => `${hide(STAGED[f] ?? f)} as ${f}`).join(", ")}, coalesce(domain_from_email, false) as domain_from_email,
      ${GEO_PLACES.map((p) => `coalesce(place_from_geo.${p}, false) as ${p}_geo`).join(", ")}, region_blocked, ${hide("extra")} as extra, ord
    from read_parquet(${lit(staged)}) where reason is null)`;
  const nw = `(select coalesce('i:' || m.id, n.k) as g, n.* from ${nw0} n left join read_parquet(${lit(opts.keyMapFile)}) m on m.k = n.k)`;
  // A company domain taken from the email address gets its own, lower-ranked source ("email:ds:<id>").
  const geoTok = lit(`geo:${opts.token}`);
  const tk = tokStruct(tok, (f) => (f === "email_status" ? null : f), {
    company_domain: `case when domain_from_email then ${lit(`email:${opts.token}`)} else ${tok} end`,
    ...Object.fromEntries(GEO_PLACES.map((p) => [p, `case when ${p}_geo then ${geoTok} else ${tok} end`])),
  });
  const sparseTk = `{${MERGE_FIELDS.map((f) => `'${f}': ${
    f === "company_domain"
      ? `case when domain_from_email and company_domain is not null then ${lit(`email:${opts.token}`)} end`
      : (GEO_PLACES as readonly string[]).includes(f)
        ? `case when ${f}_geo and ${f} is not null then ${geoTok} end`
        : "null::varchar"
  }`).join(", ")}}::${PROV_TYPE}`;
  const now = "now()::timestamp";
  // Small row groups: each writing thread buffers one in memory, outside DuckDB's cap, and these rows are wide.
  const copyTo = (sql: string, out: string, extra = "") => `copy (${sql}) to ${lit(out)} (format parquet, compression zstd, row_group_size 20000${extra})`;
  return {
    /** Which stored person each new key belongs to: from the key indexes, or (before they are built) the people themselves. */
    keyMap: (indexRel: { email: string; social: string } | null) =>
      copyTo(
        `with nk as (select distinct ${key} as k from read_parquet(${lit(staged)}) where reason is null),
         src as (${
           indexRel
             ? `select 'e:' || k as k, id from ${indexRel.email} union all
                select 'l:https://www.linkedin.com/in/' || split_part(k, 'linkedin.com/in/', 2), id from ${indexRel.social} where starts_with(k, 'linkedin.com/in/')`
             : `select 'e:' || email as k, id from ${ex} where email is not null union all
                select 'e:' || unnest(other_emails), id from ${ex} where other_emails is not null union all
                select 'l:' || linkedin_url, id from ${ex} where linkedin_url is not null`
         })
         select nk.k, min(src.id) as id from nk join src on src.k = nk.k
         where src.id in (select id from ${ex}) group by nk.k`,
        opts.keyMapFile,
      ),
    findDups: `
create or replace temp table dup_keys as
with nk as (select g, count(*) as n from ${nw} group by g)
select g, n from nk where n > 1 or starts_with(g, 'i:')`,
    /** People stored and not in this file (unchanged), ids lo..hi; then new people listed once, rows lo..hi (batches bound the memory). */
    singlesStored: (out: string, lo: number, hi: number) =>
      copyTo(
        `select id, email, ${FIELDS.join(", ")}, region_blocked, email_status, extra, dataset_ids, created_at, updated_at, prov, src_tok, other_emails, other_phones, merged_ids, emails,
  g, true as existed, 0::bigint as new_rows, false as new_blocked, true as keep_row
from ${ex} e where e.id between ${lo} and ${hi} and e.g not in (select g from dup_keys)`,
        out,
      ),
    singlesNew: (out: string, lo: number, hi: number) =>
      copyTo(
        `select ${next} + ord as id,
  -- A role inbox (info@, sales@...) is kept among the addresses but never as the person's own.
  case when email_kind(email) = 'role' then null else email end as email,
  ${FIELDS.map((f) => (f === "email_domain" ? "case when email_kind(email) = 'role' then null else email_domain end as email_domain" : f)).join(", ")},
  region_blocked, 'unverified' as email_status, coalesce(extra, '{}') as extra,
  [${ds}] as dataset_ids, ${now} as created_at, ${now} as updated_at,
  -- One source for everything (src_tok); prov only where it differs: a company domain taken from the email.
  ${sparseTk} as prov, ${tok} as src_tok,
  case when email_kind(email) = 'role' then [email] end as other_emails, null::varchar[] as other_phones, null::bigint[] as merged_ids,
  case when email_kind(email) = 'role' then [{'email': email, 'kind': 'role', 'source': ${tok}, 'status': 'unverified'}]::${EMAILS_TYPE} end as emails,
  g, false as existed, 1::bigint as new_rows, region_blocked as new_blocked, ${keepBlocked ? "true" : "not region_blocked"} as keep_row
from ${nw} n where n.ord between ${lo} and ${hi} and n.g not in (select g from dup_keys)`,
        out,
      ),
    /** The rows of people found more than once, with their bucket (written out by partitionedCopy). */
    splitDupsSelect: (buckets: number) =>
        `select *, hash(g) % ${buckets} as bucket from (
  select *, null::boolean as used from ${recordCandidates(`(select e.* from ${ex} e semi join dup_keys d on d.g = e.g)`, "g")}
  union all by name
  select n.g, n.ord + 1 as sk, 'row' as src, null::bigint as id, n.email, ${MERGE_FIELDS.filter((f) => f !== "email" && f !== "email_status").map((f) => `n.${f}`).join(", ")},
    null::varchar as email_status, ${tk} as tk, n.region_blocked, n.extra,
    case when ${keepBlocked ? "true" : "not n.region_blocked"} then [${ds}] else []::varchar[] end as dataset_ids,
    null::varchar[] as other_emails, null::varchar[] as other_phones, null::bigint[] as merged_ids, ${now} as created_at, ${now} as updated_at,
    ${keepBlocked ? "true" : "not n.region_blocked"} as used
  from ${nw} n semi join dup_keys d on d.g = n.g)`,
    mergeBucket: (files: string, out: string) =>
      copyTo(
        `select *, existed or ${keepBlocked ? "true" : "not new_blocked"} as keep_row from (${mergedPeopleSql(
          mergeGroupSql(`(select * from read_parquet(${lit(files)}, hive_partitioning = false))`, {
            extra: [
              ["bool_or(src = 'record')", "existed"],
              ["count(*) filter (where src = 'row')", "new_rows"],
              ["coalesce(bool_or(src = 'row' and region_blocked), false)", "new_blocked"],
            ],
          }),
          `${next} + first_row - 1`,
          ["g", "existed", "new_rows", "new_blocked"],
        )})`,
        out,
      ),
    /** The source rows of this file: each row as read, with the person it went to (people kept only). */
    /**
     * The source rows of this file: each row as read, with the person it went to (people kept only). A person listed
     * once has id next_id + their row's place (as singlesNew gives it), so only rows of people found more than once
     * are looked up, among the merged duplicates (a join over every new row's key took memory that grew with the file).
     */
    sourceRows: (mergedDir: string, dupKeysFile: string, importedAtMs: number) => {
      const cols = `${ds} as dataset_id, n.ord + 1 as row, epoch_ms(${importedAtMs}::bigint) as imported_at,
         n.email, ${MERGE_FIELDS.filter((f) => f !== "email" && f !== "email_status").map((f) => `n.${f}`).join(", ")}, null::varchar as email_status,
         ${tok} as tok, ${sparseTk} as tk, n.region_blocked, n.extra`;
      // One pass over the file's rows: a person found more than once takes the merged person's id, everyone else
      // next_id + their place (two passes, each joining every row to the stored keys again, doubled the work).
      return `(select coalesce(m.id, ${next} + n.ord) as person_id, ${cols} from ${nw} n
         left join (select g, id from read_parquet(${lit(join(mergedDir, "dup-*.parquet"))}, union_by_name = true) where new_rows > 0 and keep_row) m on m.g = n.g
         left join (select distinct g from read_parquet(${lit(dupKeysFile)})) d on d.g = n.g
         where m.id is not null or (d.g is null ${keepBlocked ? "" : "and not n.region_blocked"}))`;
    },
  };
}

export const IMPORT_PEOPLE_COLUMNS = PEOPLE_COLUMN_LIST;
