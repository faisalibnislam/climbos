import type { PGlite } from "@electric-sql/pglite";
import type { ImportLog, ImportTask } from "./import";

// Two lanes for the Directory's and Admin › Data's jobs (owner, 2026-12-02: "Small jobs alongside long ones").
//
// Every job in public.directory_jobs used to go on one graphile queue, 'directory', and ran one at a time, so a
// Directory AI clean-up that ran for 10 hours kept a small delete "Deleting" for 10 hours. Now each job goes on one
// of two queues, each still one job at a time (jobs-core.ts never runs two jobs of one queue together):
//
//   directory        long or heavy work: imports, re-imports, rebuilds, the AI clean-up, enrichment, compaction,
//                    backups and restores, big deletes and exports, and a licence's removal (it must remove every
//                    trash copy of the source, so it stays in order with restores from the trash).
//   directory_light  quick or bookkeeping work, which may now run beside one long job: see LIGHT_RULES.
//
// What keeps two jobs at once safe:
// - Files: every change to the Directory's files (a switch to a new people version, deltas, indexes) is made inside
//   DirectoryStore.withLock, which reads the people again when it gets the lock. A light delete waits there for the
//   long job's switch (and the long job for the delete's), with "Waiting for another change to the directory to
//   finish" in its progress. Change rows and erasures already change the Directory this way beside any job.
// - Same dataset: a delete goes on the light lane only when no other job for its dataset is queued or running (its
//   import, a re-import, its clean-up); otherwise it waits behind them on the long lane, as before.
// - Memory: both jobs use the one DuckDB database, whose memory cap is a single setting for the whole database
//   (duck.ts: the heavy cap while any heavy job runs, else the everyday one), so together they never get more than
//   the heavy cap; a light job adds no second cap.
// - Disk: DuckDB's watchdog keeps the 10 GB floor on every disk the Directory writes to, for both jobs. A light
//   delete beside another job also checks first that its new people version fits above the floor, and waits (saying
//   so) until it does or the other job ends, so it never pushes a long import into the floor (delete-job.ts).
// - Leftovers: clearing temporary files skips every queued or running job's files and leaves work files and old
//   versions alone while any job runs (disk.ts findLeftovers); emptying the trash and retention skip trash entries
//   a queued or running trash or restore job is using (data/trash.ts trashInUse).
//
// The web database keeps its one queue (supabase/migrations/20261130140000_directory.sql); this file's SQL replaces
// public.dispatch_directory_job on the Mac only, at every launch (LOCAL_DIRECTORY_SQL in index.ts).

export const HEAVY_QUEUE = "directory";
export const LIGHT_QUEUE = "directory_light";

/** A delete is light when its dataset has at most this many people (rows_imported + rows_merged). */
export const LIGHT_DELETE_MAX_PEOPLE = 1_000_000;
/** An export is light when it can't hold more than this many people (its dataset's, or the whole Directory's). */
export const LIGHT_EXPORT_MAX_PEOPLE = 1_000_000;

/** Kinds that always go on the light lane: they only remove leftovers or keep records, and never rewrite the Directory. */
export const ALWAYS_LIGHT = ["data_clear_temp", "data_empty_trash", "data_retention"] as const;

/** Each kind's lane, in plain words (Admin › Directory's help text and HANDOFF.md). Kinds not listed are long. */
export const LIGHT_RULES: Record<string, string> = {
  data_clear_temp: "always: it skips every queued or running job's files",
  data_empty_trash: "always: it skips entries a queued or running trash or restore job is using",
  data_retention: "always: old rejects files, finished job logs and expired trash (not entries being restored)",
  directory_delete: `when the dataset is ready, has at most ${LIGHT_DELETE_MAX_PEOPLE.toLocaleString("en-GB")} people and no other job for it is queued or running`,
  data_export: `when it can hold at most ${LIGHT_EXPORT_MAX_PEOPLE.toLocaleString("en-GB")} people (one small dataset, or a small Directory)`,
};

export const LANES_SQL = `
-- Which queue a Directory or Admin › Data job goes on (directory/lanes.ts): 'directory_light' for quick work that may
-- run beside one long job, 'directory' (one at a time) for the rest.
create or replace function public.directory_job_queue(job_id uuid)
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  r public.directory_jobs;
  d public.directory_datasets;
  ds text;
  people bigint;
begin
  select * into r from public.directory_jobs where id = job_id;
  if r.id is null then
    return '${HEAVY_QUEUE}';
  end if;
  if r.kind in (${ALWAYS_LIGHT.map((k) => `'${k}'`).join(", ")}) then
    return '${LIGHT_QUEUE}';
  end if;
  if r.kind = 'directory_delete' then
    if r.dataset_id is null then
      return '${HEAVY_QUEUE}';
    end if;
    -- Another job on the same dataset (its import, a re-import, its clean-up): after it, in order.
    if exists (select 1 from public.directory_jobs o where o.dataset_id = r.dataset_id and o.id <> r.id and o.status in ('queued', 'running')) then
      return '${HEAVY_QUEUE}';
    end if;
    select * into d from public.directory_datasets where id = r.dataset_id;
    -- A dataset still importing or one that failed may have people its counts don't show yet: long lane.
    if d.id is null or d.status <> 'ready' or d.rows_imported::bigint + d.rows_merged::bigint > ${LIGHT_DELETE_MAX_PEOPLE} then
      return '${HEAVY_QUEUE}';
    end if;
    return '${LIGHT_QUEUE}';
  end if;
  if r.kind = 'data_export' then
    ds := r.payload -> 'filters' ->> 'dataset_id';
    if ds ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      select coalesce(sum(x.rows_imported::bigint + x.rows_merged::bigint), 0) into people from public.directory_datasets x where x.id = ds::uuid;
    else
      -- The whole Directory: no more people than every dataset ever added.
      select coalesce(sum(x.rows_imported::bigint + x.rows_merged::bigint), 0) into people from public.directory_datasets x;
    end if;
    if people <= ${LIGHT_EXPORT_MAX_PEOPLE} then
      return '${LIGHT_QUEUE}';
    end if;
  end if;
  return '${HEAVY_QUEUE}';
end;
$$;

-- As in the migration, but on the job's own lane (directory_job_queue) instead of the one 'directory' queue.
create or replace function public.dispatch_directory_job(job_id uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  r public.directory_jobs;
begin
  select * into r from public.directory_jobs where id = job_id for update;
  if r.id is null or r.status <> 'queued' or r.enqueued_at is not null then
    return false;
  end if;
  if not exists (select 1 from pg_catalog.pg_namespace where nspname = 'graphile_worker') then
    return false;
  end if;
  -- Two queues, each one job at a time: long work on 'directory', quick work on 'directory_light' beside it.
  execute 'select graphile_worker.add_job(identifier => $1, payload => $2, queue_name => $3, max_attempts => $4, job_key => $5)'
    using r.kind, json_build_object('directory_job_id', r.id), public.directory_job_queue(r.id), 3, 'directory_job:' || r.id::text;
  update public.directory_jobs set enqueued_at = now(), updated_at = now() where id = r.id;
  return true;
end;
$$;

-- Jobs queued before the light lane existed (still waiting on 'directory', not started) move to it when they qualify.
create or replace function public.directory_reroute_light_jobs()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer := 0;
begin
  if to_regclass('graphile_worker.local_jobs') is null then
    return 0;
  end if;
  execute $q$
    update graphile_worker.local_jobs l set queue_name = '${LIGHT_QUEUE}', updated_at = now()
     where l.queue_name = '${HEAVY_QUEUE}' and l.locked_at is null
       and public.directory_job_queue(case when (l.payload ->> 'directory_job_id') ~ '^[0-9a-fA-F-]{36}$' then (l.payload ->> 'directory_job_id')::uuid end) = '${LIGHT_QUEUE}'
  $q$;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.directory_job_queue(uuid) from public, anon, authenticated;
revoke all on function public.directory_reroute_light_jobs() from public, anon, authenticated;
grant execute on function public.directory_job_queue(uuid) to service_role;
`;

/** Moves waiting jobs that qualify onto the light lane (once at launch); logs how many. */
export async function rerouteLightJobs(db: PGlite, log: ImportLog): Promise<number> {
  const n = (await db.query<{ n: number }>("select public.directory_reroute_light_jobs() as n")).rows[0]?.n ?? 0;
  if (n) log.info("waiting Directory jobs moved to the light lane, beside long ones", { jobs: n });
  return n;
}

/**
 * Wraps a Directory or Admin › Data task: when it runs on the light lane while another Directory job is running, the
 * engine's log (stderr) says so, with what it runs beside.
 */
export function laneLogged(kind: string, task: ImportTask, deps: { db: PGlite; log: ImportLog }): ImportTask {
  return async (payload, helpers) => {
    if (helpers?.job?.queue_name === LIGHT_QUEUE) {
      const id = (payload as { directory_job_id?: unknown } | null)?.directory_job_id;
      const beside = await deps.db
        .query<{ id: string; kind: string }>("select id::text, kind from public.directory_jobs where status = 'running' and id::text is distinct from $1 order by started_at", [typeof id === "string" ? id : null])
        .then((r) => r.rows)
        .catch(() => []);
      if (beside.length) deps.log.info("light job started beside a long one", { kind, job: id, beside: beside.map((b) => `${b.kind} ${b.id}`) });
    }
    return task(payload, helpers);
  };
}

/** laneLogged on every task of a list (tasks never queued as Directory jobs never run on the light lane: unaffected). */
export function laneLoggedAll<T extends Record<string, unknown>>(tasks: T, deps: { db: PGlite; log: ImportLog }): T {
  return Object.fromEntries(Object.entries(tasks).map(([k, t]) => [k, typeof t === "function" ? laneLogged(k, t as ImportTask, deps) : t])) as T;
}
