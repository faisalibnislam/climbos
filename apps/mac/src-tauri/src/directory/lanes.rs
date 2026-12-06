//! Two lanes for the Directory's and Admin › Data's jobs (src/engine/directory/lanes.ts; owner, 2026-12-02: "Small jobs
//! alongside long ones").
//!
//! Every job in public.directory_jobs used to go on one queue, 'directory', and ran one at a time, so a Directory AI
//! clean-up that ran for 10 hours kept a small delete "Deleting" for 10 hours. Now each job goes on one of two queues,
//! each still one job at a time (the job runner never runs two jobs of one queue together):
//!
//!   directory        long or heavy work: imports, re-imports, rebuilds, the AI clean-up, enrichment, compaction,
//!                    backups and restores, big deletes and exports, and a licence's removal.
//!   directory_light  quick or bookkeeping work, which may run beside one long job: see light_rules().
//!
//! What keeps two jobs at once safe: every change to the Directory's files is made inside DirectoryStore::with_lock;
//! a delete goes on the light lane only when no other job for its dataset is queued or running; both jobs share
//! DuckDB's one heavy cap; the 10 GB floor is kept on every disk, and a light delete beside another job first checks
//! that its new people version fits above the floor (delete_job.rs); clearing leftovers skips files of queued or
//! running jobs.
//!
//! The web database keeps its one queue; this SQL replaces public.dispatch_directory_job on the Mac only, every time
//! the Directory opens (jobs.rs adds it with add_local_sql).

use serde_json::{json, Value};

use super::merged::ModelLog;
use super::pg::Pg;
use super::types::{en_gb, JobCtx, Task};

pub const HEAVY_QUEUE: &str = "directory";
pub const LIGHT_QUEUE: &str = "directory_light";

/// A delete is light when its dataset has at most this many people (rows_imported + rows_merged).
pub const LIGHT_DELETE_MAX_PEOPLE: i64 = 1_000_000;
/// An export is light when it can't hold more than this many people (its dataset's, or the whole Directory's).
pub const LIGHT_EXPORT_MAX_PEOPLE: i64 = 1_000_000;

/// Kinds that always go on the light lane: they only remove leftovers or keep records, and never rewrite the Directory.
pub const ALWAYS_LIGHT: [&str; 3] = ["data_clear_temp", "data_empty_trash", "data_retention"];

/// Each kind's lane, in plain words (Admin › Directory's help text). Kinds not listed are long.
pub fn light_rules() -> Vec<(&'static str, String)> {
    vec![
        ("data_clear_temp", "always: it skips every queued or running job's files".into()),
        ("data_empty_trash", "always: it skips entries a queued or running trash or restore job is using".into()),
        ("data_retention", "always: old rejects files, finished job logs and expired trash (not entries being restored)".into()),
        (
            "directory_delete",
            format!("when the dataset is ready, has at most {} people and no other job for it is queued or running", en_gb(LIGHT_DELETE_MAX_PEOPLE as f64)),
        ),
        ("data_export", format!("when it can hold at most {} people (one small dataset, or a small Directory)", en_gb(LIGHT_EXPORT_MAX_PEOPLE as f64))),
        ("data_dir_export", format!("when the whole Directory has at most {} people", en_gb(LIGHT_EXPORT_MAX_PEOPLE as f64))),
    ]
}

/// The lanes' SQL: directory_job_queue (which lane a job goes on), dispatch_directory_job on that lane, and
/// directory_reroute_light_jobs (jobs queued before the light lane existed move over).
pub fn lanes_sql() -> String {
    let always = ALWAYS_LIGHT.iter().map(|k| format!("'{k}'")).collect::<Vec<_>>().join(", ");
    format!(
        r#"
-- Which queue a Directory or Admin › Data job goes on (directory/lanes.rs): '{LIGHT_QUEUE}' for quick work that may
-- run beside one long job, '{HEAVY_QUEUE}' (one at a time) for the rest.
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
    return '{HEAVY_QUEUE}';
  end if;
  if r.kind in ({always}) then
    return '{LIGHT_QUEUE}';
  end if;
  if r.kind = 'directory_delete' then
    if r.dataset_id is null then
      return '{HEAVY_QUEUE}';
    end if;
    -- Another job on the same dataset (its import, a re-import, its clean-up): after it, in order.
    if exists (select 1 from public.directory_jobs o where o.dataset_id = r.dataset_id and o.id <> r.id and o.status in ('queued', 'running')) then
      return '{HEAVY_QUEUE}';
    end if;
    select * into d from public.directory_datasets where id = r.dataset_id;
    -- A dataset still importing or one that failed may have people its counts don't show yet: long lane.
    if d.id is null or d.status <> 'ready' or d.rows_imported::bigint + d.rows_merged::bigint > {LIGHT_DELETE_MAX_PEOPLE} then
      return '{HEAVY_QUEUE}';
    end if;
    return '{LIGHT_QUEUE}';
  end if;
  if r.kind in ('data_export', 'data_dir_export') then
    ds := r.payload -> 'filters' ->> 'dataset_id';
    if ds ~ '^[0-9a-fA-F]{{8}}-[0-9a-fA-F]{{4}}-[0-9a-fA-F]{{4}}-[0-9a-fA-F]{{4}}-[0-9a-fA-F]{{12}}$' then
      select coalesce(sum(x.rows_imported::bigint + x.rows_merged::bigint), 0) into people from public.directory_datasets x where x.id = ds::uuid;
    else
      -- The whole Directory: no more people than every dataset ever added.
      select coalesce(sum(x.rows_imported::bigint + x.rows_merged::bigint), 0) into people from public.directory_datasets x;
    end if;
    if people <= {LIGHT_EXPORT_MAX_PEOPLE} then
      return '{LIGHT_QUEUE}';
    end if;
  end if;
  return '{HEAVY_QUEUE}';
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
    update graphile_worker.local_jobs l set queue_name = '{LIGHT_QUEUE}', updated_at = now()
     where l.queue_name = '{HEAVY_QUEUE}' and l.locked_at is null
       and public.directory_job_queue(case when (l.payload ->> 'directory_job_id') ~ '^[0-9a-fA-F-]{{36}}$' then (l.payload ->> 'directory_job_id')::uuid end) = '{LIGHT_QUEUE}'
  $q$;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.directory_job_queue(uuid) from public, anon, authenticated;
revoke all on function public.directory_reroute_light_jobs() from public, anon, authenticated;
grant execute on function public.directory_job_queue(uuid) to service_role;
"#
    )
}

/// Moves waiting jobs that qualify onto the light lane (once when the Directory opens); logs how many.
pub fn reroute_light_jobs(pg: &Pg, log: &ModelLog) -> Result<i64, String> {
    let n = pg.value("select public.directory_reroute_light_jobs() as n", &[], "n").map_err(|e| e.message)?.as_i64().unwrap_or(0);
    if n > 0 {
        log("info", "waiting Directory jobs moved to the light lane, beside long ones", &json!({ "jobs": n }));
    }
    Ok(n)
}

/// Wraps a Directory or Admin › Data task: when it runs on the light lane while another Directory job is running, the
/// log says so, with what it runs beside.
pub fn lane_logged(kind: &str, task: Task, pg: Pg, log: ModelLog) -> Task {
    let kind = kind.to_string();
    std::sync::Arc::new(move |payload: &Value, ctx: &JobCtx| {
        if ctx.queue_name.as_deref() == Some(LIGHT_QUEUE) {
            let id = payload.get("directory_job_id").and_then(Value::as_str).map(str::to_string);
            let beside = pg
                .query(
                    "select id::text as id, kind from public.directory_jobs where status = 'running' and id::text is distinct from $1 order by started_at",
                    &[id.clone().map(Value::String).unwrap_or(Value::Null)],
                )
                .unwrap_or_default();
            if !beside.is_empty() {
                let list: Vec<String> = beside.iter().map(|b| format!("{} {}", super::local::text(&b["kind"]), super::local::text(&b["id"]))).collect();
                log("info", "light job started beside a long one", &json!({ "kind": kind, "job": id, "beside": list }));
            }
        }
        task(payload, ctx)
    })
}

/// lane_logged on every task of a list (tasks never queued as Directory jobs never run on the light lane: unaffected).
pub fn lane_logged_all(tasks: Vec<(String, Task)>, pg: &Pg, log: &ModelLog) -> Vec<(String, Task)> {
    tasks.into_iter().map(|(k, t)| (k.clone(), lane_logged(&k, t, pg.clone(), log.clone()))).collect()
}
