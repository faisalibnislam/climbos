import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DuckDBConnection } from "./duck";
import type { LocalPg } from "../local-supabase/pg";
import { freeBytes, freeFloor, lit, rows, runWithProgress } from "./duck";
import { LIGHT_QUEUE } from "./lanes";
import { left, short, size, type ImportLog, type ImportTask } from "./import";
import type { DirectoryStore } from "./store";

// Deleting a dataset in the Mac app (docs/Plan.md 10.14): a background job
// on the local queue instead of rewriting the directory inside the request.
// The same rule as public.admin_directory_delete_dataset(): people found only
// in the dataset go; people also in other datasets stay, without it in their
// provenance. Steps, each resumable after climbOS quits:
//   1. Counting people   how many go and how many stay
//   2. Writing Parquet   the directory's next version without the dataset, then switch to it
//   3. Finishing         the database's copies, the dataset row, its rejects file, the audit log
// Progress (stage, detail, percent, time left) goes to directory_jobs.progress about every 0.5 s.
// A small delete runs on the light lane, beside a long job (lanes.ts): it waits for the long job's switch at the
// Directory's lock, and before writing checks that the new version fits above the free-space floor, waiting (and
// saying so) while it doesn't and another job is running, so it never pushes that job into the floor.

export const DELETE_STAGES = ["Counting people", "Writing Parquet", "Finishing"];

type Phase = "count" | "write" | "finish";
type JobRow = { id: string; dataset_id: string | null; payload: { dataset_id?: string; dataset_name?: string }; progress: Record<string, unknown>; requested_by: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class Stopped extends Error {}
class Paused extends Error {}

const EMPTY_TOTALS = { people: 0, available: 0, blocked: 0, invalid_email: 0, enriched: 0, with_phone: 0, with_linkedin: 0 };

function hasParquet(dir: string): boolean {
  try {
    return readdirSync(dir, { recursive: true }).some((f) => String(f).endsWith(".parquet"));
  } catch {
    return false;
  }
}

const n0 = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

export function makeLocalDirectoryDelete(deps: {
  pg: LocalPg;
  store: DirectoryStore;
  log: ImportLog;
  progressEveryMs?: number;
  /** Free space of the disk holding a folder (tests simulate a full disk). */
  freeBytes?: (dir: string) => number;
  /** How often a light delete waiting for disk space looks again (default 5 s). */
  roomCheckMs?: number;
}): ImportTask {
  const every = deps.progressEveryMs ?? 500;
  const free = deps.freeBytes ?? freeBytes;
  return async (payload, helpers) => {
    const id = (payload as { directory_job_id?: unknown } | null)?.directory_job_id;
    if (typeof id !== "string" || !UUID.test(id)) return;
    const db = deps.pg.db;
    const job = (
      await db.query<JobRow>(
        `update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = 'directory_delete' and status in ('queued', 'running')
          returning id, dataset_id, payload, progress, requested_by`,
        [id],
      )
    ).rows[0];
    if (!job) return;
    const store = deps.store;
    const datasetId = job.payload.dataset_id ?? job.dataset_id ?? "";
    const name = job.payload.dataset_name ?? "the dataset";
    const prev = job.progress ?? {};
    const cp = {
      phase: ((prev.checkpoint as { phase?: Phase } | undefined)?.phase ?? "count") as Phase,
      /** The merged records that had values from the dataset were recomputed from their other sources (Plan 10.17). */
      recomputed: (prev.checkpoint as { recomputed?: boolean } | undefined)?.recomputed === true,
    };
    const counts = { people_removed: n0(prev.people_removed), people_kept: n0(prev.people_kept) };
    const history: string[] = Array.isArray(prev.history) ? (prev.history as string[]).slice(-8) : [];
    const STAGE: Record<Phase, string> = { count: DELETE_STAGES[0]!, write: DELETE_STAGES[1]!, finish: DELETE_STAGES[2]! };
    const p = { stage: STAGE[cp.phase], detail: "Starting", percent: 0 };
    let stopped = false;
    let lastWrite = Promise.resolve();
    let newDir: string | null = null;

    const snapshot = () => ({ ...counts, ...p, history, checkpoint: cp, at: new Date().toISOString() });
    const save = async () => {
      const r = await db.query<{ status: string }>("update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1 returning status", [job.id, JSON.stringify(snapshot())]);
      if (r.rows[0]?.status !== "running") stopped = true;
    };
    const tick = setInterval(() => {
      lastWrite = lastWrite.then(save).catch(() => {});
    }, every);
    const stage = (phase: Phase, detail: string, percent: number) => {
      if (p.stage !== STAGE[phase]) {
        if (!history.includes(p.stage)) history.push(p.stage);
        p.stage = STAGE[phase];
      }
      p.detail = detail;
      p.percent = Math.max(0, Math.min(100, Math.round(percent * 10) / 10));
    };
    const halt = () => stopped || !!helpers.abortSignal?.aborted;
    const check = () => {
      if (stopped) throw new Stopped("Stopped by staff.");
      if (helpers.abortSignal?.aborted) throw new Paused("climbOS is closing.");
    };
    const timer = (phase: Phase, what: string, from: number, span: number) => {
      const t0 = Date.now();
      return (q: { percent: number | null }) => {
        const pct = q.percent ?? 0;
        const remain = pct > 3 ? ((Date.now() - t0) / pct) * (100 - pct) : NaN;
        stage(phase, [what, `${Math.round(pct)}%`, left(remain)].filter(Boolean).join(" · "), from + (pct / 100) * span);
      };
    };

    // Beside a long job: no DuckDB connection is held while waiting (for room or for the lock), so the long job's
    // DuckDB can still restart between its steps (duck.relieve only does that with no connection open).
    const light = helpers.job.queue_name === LIGHT_QUEUE;
    const db0 = { c: null as DuckDBConnection | null };
    const open = async () => (db0.c ??= await store.duck.connect());
    const release = () => {
      db0.c?.closeSync();
      db0.c = null;
    };
    /** Light lane: waits until the new version fits above the floor, or until no other job is running. */
    const waitForRoom = async () => {
      for (;;) {
        // The new version, its sort and its spill files (a few times a country's share): half again the Directory.
        const need = Math.ceil(store.manifest.bytes * 1.5) + 1e9;
        const have = free(store.root) - freeFloor();
        if (have >= need) return;
        const others = (await db.query<{ n: number }>("select count(*)::integer as n from public.directory_jobs where status = 'running' and id <> $1", [job.id])).rows[0]?.n ?? 0;
        // Nothing to wait for: as before, DuckDB's watchdog keeps the floor and stops the write if it gets there.
        if (!others) return;
        stage(
          "write",
          `Waiting for disk space: writing the directory again needs about ${size(need)} beyond the last ${size(freeFloor())} climbOS keeps free, and ${size(Math.max(0, have))} is there. It carries on when the other job finishes or frees space.`,
          10,
        );
        await save();
        check();
        await new Promise((r) => setTimeout(r, deps.roomCheckMs ?? 5000));
        check();
      }
    };
    try {
      const ds = lit(datasetId);
      // ---------------------------------------------------------------- 1. count
      if (cp.phase === "count") {
        const conn = await open();
        const people = short(store.manifest.totals.people);
        const onCount = timer("count", `Checking ${people} people for ${name}`, 0, 10);
        onCount({ percent: 0 });
        await runWithProgress(
          conn,
          `create or replace temp table del_counts as select count(*) filter (where dataset_ids = [${ds}]) as removed,
             count(*) filter (where list_contains(dataset_ids, ${ds}) and dataset_ids <> [${ds}]) as kept from ${store.peopleSql()}`,
          onCount,
          { everyMs: every, shouldStop: halt },
        );
        check();
        const [n] = await rows<{ removed: number; kept: number }>(conn, "select removed, kept from del_counts");
        counts.people_removed = n?.removed ?? 0;
        counts.people_kept = n?.kept ?? 0;
        history.push(`${short(counts.people_removed)} people to remove, ${short(counts.people_kept)} also in other datasets`);
        cp.phase = counts.people_removed || counts.people_kept ? "write" : "finish";
        await save();
      }

      // ---------------------------------------------------------------- 2. write
      if (cp.phase === "write" && store.manifest.applied_jobs.includes(job.id)) cp.phase = "finish";
      if (cp.phase === "write") {
        if (light) {
          release();
          await waitForRoom();
        }
        stage("write", store.locked ? "Waiting for another change to the directory to finish" : "Starting", 10);
        await store.withLock(async () => {
          // Staff may have stopped it while it waited for the lock.
          await save();
          check();
          const conn = await open();
          await conn.run("set preserve_insertion_order = false");
          const keep = short(Math.max(0, store.manifest.totals.people - counts.people_removed));
          const dir = store.nextVersionDir();
          newDir = dir;
          const onWrite = timer("write", `Writing ${keep} people without ${name}`, 10, 60);
          onWrite({ percent: 0 });
          const t1 = Date.now();
          await store.writeVersion(
            conn,
            `(select * replace (list_filter(dataset_ids, x -> x <> ${ds}) as dataset_ids,
                case when list_contains(dataset_ids, ${ds}) then now()::timestamp else updated_at end as updated_at)
              from ${store.peopleSql()} where dataset_ids <> [${ds}])`,
            dir,
            (sql) => runWithProgress(conn, sql, onWrite, { everyMs: every, shouldStop: halt }),
            (done, total) => {
              check();
              const remain = ((Date.now() - t1) / done) * (total - done);
              stage("write", [`Sorting ${keep} people by id: file ${done} of ${total}`, left(remain)].filter(Boolean).join(" · "), 70 + (done / total) * 20);
            },
          );
          await save();
          check();
          stage("write", "Switching searches to the new version", 92);
          const applied = [...store.manifest.applied_jobs, job.id].slice(-50);
          if (hasParquet(join(store.root, dir))) await store.switchTo(conn, dir, { applied_jobs: applied });
          else {
            // Nobody is left: the directory becomes empty.
            const old = store.manifest.people;
            store.saveManifest({ version: store.manifest.version + 1, people: null, totals: { ...EMPTY_TOTALS }, bytes: 0, applied_jobs: applied });
            rmSync(join(store.root, dir), { recursive: true, force: true });
            if (old) rmSync(join(store.root, old), { recursive: true, force: true });
          }
          newDir = null;
          if (store.manifest.pending_erase.length) await store.purgeErased();
        });
        history.push(`Wrote the directory (${size(store.manifest.bytes)})`);
        cp.phase = "finish";
        await save();
      }

      // ---------------------------------------------------------------- 3. finish
      if (store.onDatasetDeleted && !cp.recomputed) {
        // Merged people who had a value from this dataset get it again from their other sources (merged.ts).
        stage("finish", store.locked ? "Waiting for another change to the directory to finish" : "Recomputing merged records that had values from this dataset", 93);
        await store.withLock(() => store.onDatasetDeleted!(datasetId));
        cp.recomputed = true;
        await save();
      }
      stage("finish", "Removing the dataset", 96);
      await deps.pg.as("service_role", { sub: job.requested_by ?? undefined }, async (tx) => {
        // The job keeps its row (and its result) when the dataset goes.
        await tx.query("update public.directory_jobs set dataset_id = null, updated_at = now() where id = $1", [job.id]);
        // People copied into the database when added to leads follow the same rule.
        await tx.query("delete from public.directory_people p where p.dataset_ids = array[$1::uuid]", [datasetId]);
        await tx.query("update public.directory_people p set dataset_ids = array_remove(p.dataset_ids, $1::uuid), updated_at = now() where $1::uuid = any (p.dataset_ids)", [datasetId]);
        await tx.query("delete from public.directory_datasets where id = $1", [datasetId]);
        await tx.query("select public.write_platform_audit(null, 'admin.directory_dataset_deleted', 'directory_dataset', $1, $2::jsonb)", [
          datasetId,
          JSON.stringify({ name, ...counts, job_id: job.id }),
        ]);
      });
      rmSync(join(store.root, "rejects", `${datasetId}.csv`), { force: true });
      clearInterval(tick);
      await lastWrite;
      if (!history.includes(STAGE.finish)) history.push(STAGE.finish);
      p.stage = "Done";
      p.detail = `${short(counts.people_removed)} people removed, ${short(counts.people_kept)} also in other datasets kept`;
      p.percent = 100;
      const final = { ...snapshot(), checkpoint: undefined };
      await db.query(
        `update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, error = null, finished_at = now(), updated_at = now()
          where id = $1 and status = 'running'`,
        [job.id, JSON.stringify(final)],
      );
      deps.log.info("directory dataset deleted", { job: job.id, dataset: datasetId, ...counts });
    } catch (e) {
      clearInterval(tick);
      await lastWrite;
      if (newDir) rmSync(join(store.root, newDir), { recursive: true, force: true });
      const message = e instanceof Error ? e.message : String(e);
      if (e instanceof Stopped || (stopped && /interrupt/i.test(message))) return;
      if (e instanceof Paused || helpers.abortSignal?.aborted) {
        p.stage = "Paused";
        p.detail = "climbOS closed. The deletion carries on when climbOS opens again.";
        await db.query("update public.directory_jobs set status = 'queued', progress = $2::jsonb, updated_at = now() where id = $1 and status = 'running'", [job.id, JSON.stringify(snapshot())]);
        throw new Error("Paused while climbOS closes; it carries on at the next launch.");
      }
      const final = helpers.job.attempts >= helpers.job.max_attempts;
      deps.log.warn("directory dataset delete failed", { job: job.id, final, error: message });
      await db.query(
        `update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb,
           finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'`,
        [job.id, final ? "failed" : "queued", message, JSON.stringify(snapshot())],
      );
      if (!final) throw e;
    } finally {
      clearInterval(tick);
      release();
    }
  };
}
