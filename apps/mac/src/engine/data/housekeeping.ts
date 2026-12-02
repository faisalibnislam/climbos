import type { DirectoryStore } from "../directory/store";
import type { LocalPg } from "../local-supabase/pg";
import { backupSetting, listBackups, testRestoreDue } from "./backups";
import { lastSource } from "./imports";
import { queueDataJob } from "./jobs";
import { sendLicenceReminders } from "./privacy";
import { syncRuns } from "./runs";
import { listTrash } from "./trash";
import { FAILED_IMPORT_KEEP_MS, removeFailedImports } from "../directory/remove-empty";

// Admin › Data's scheduled work, every hour on the team's sending Mac (the
// crontab only runs there, docs/Plan.md 10.8): licence reminders and removal
// on expiry, the trash's 30 days, retention, the nightly backup, the weekly test restore of the newest backup,
// scheduled database refreshes, the merge log's 30 days of undo, and failed imports with nothing in the Directory
// after 7 days (removed at once: remove-empty.ts). Each piece of work is queued as its own
// data job, so it shows its own progress bar.

export const HOUSEKEEPING_CRON = "17 * * * * data_housekeeping ?max=1&jobKey=data_housekeeping";

const DAY = 86_400_000;
const EVERY: Record<string, number> = { daily: DAY, weekly: 7 * DAY, monthly: 30 * DAY };

export type HousekeepingDeps = {
  pg: LocalPg;
  store: DirectoryStore;
  dataDir: string;
  now?: () => Date;
  /** Why background work should wait now (the Mac in use or on battery), or null (backups.ts, the weekly test restore). */
  mayRunBackground?: () => Promise<string | null>;
};

export async function runHousekeeping(deps: HousekeepingDeps): Promise<string[]> {
  const { pg, store, dataDir } = deps;
  const now = deps.now?.() ?? new Date();
  const queued: string[] = [];
  const q = async (kind: Parameters<typeof queueDataJob>[1]["kind"], detail: string, extra: { datasetId?: string; payload?: Record<string, unknown> } = {}) => {
    const r = await queueDataJob(pg, { kind, userId: null, detail, datasetId: extra.datasetId ?? null, payload: extra.payload });
    if (r.queued) queued.push(kind);
  };

  await syncRuns(pg.db, store);
  await sendLicenceReminders(pg, now);
  // Merges can be undone for 30 days (the merge log): after that the log entry stays and what undo needed goes.
  await pg.db.query("select public.purge_merge_snapshots()").catch(() => {});
  // A Directory bulk merge's item list reopens its "already one record" pairs when it's undone: kept for as long.
  await pg.db
    .query(
      `delete from climbos_local.directory_bulk_items i using public.directory_jobs j
       where j.id = i.job_id and j.kind in ('directory_bulk_decide', 'directory_unmerge') and j.created_at < $1::timestamptz`,
      [new Date(now.getTime() - 30 * DAY).toISOString()],
    )
    .catch(() => {});
  const ended = (
    await pg.db.query<{ source: string }>(
      "select source from public.data_licences where remove_on_expiry and expired_at is null and ends_on is not null and ends_on < $1::date",
      [now.toISOString().slice(0, 10)],
    )
  ).rows;
  for (const l of ended) await q("data_licence_remove", `Removing data from ${l.source.slice(0, 60)}: its licence ended`, { payload: { source: l.source, key: l.source.slice(0, 200) } });

  // Failed imports that added nothing, a week after they failed (owner, 2026-12-02).
  await removeFailedImports({ pg, store }, { by: null, reason: "housekeeping", before: new Date(now.getTime() - FAILED_IMPORT_KEEP_MS) }).catch(() => []);

  if (listTrash(store).some((e) => Date.parse(e.purge_after) <= now.getTime())) await q("data_empty_trash", "Removing datasets that were in the trash for 30 days", { payload: { key: "expired" } });

  const recent = async (kind: string, ms: number) =>
    (await pg.db.query("select 1 from public.directory_jobs where kind = $1 and created_at > $2::timestamptz limit 1", [kind, new Date(now.getTime() - ms).toISOString()])).rows.length > 0;
  if (!(await recent("data_retention", 20 * 3600_000))) await q("data_retention", "Daily retention rules");

  if ((await backupSetting(pg.db, "data_backups_nightly")) && now.getHours() >= 2) {
    const last = listBackups(dataDir, store.root)[0];
    if ((!last || now.getTime() - Date.parse(last.created_at) > 20 * 3600_000) && !(await recent("data_backup", 20 * 3600_000)))
      await q("data_backup", "Nightly snapshot of the directory", { payload: { kind: "nightly" } });
  }

  // The weekly test restore: background work, so only when nothing else waits on the Directory's queue (the owner's own
  // imports and the nightly backup go first) and the Mac is idle and plugged in.
  // A run that paused because the Mac was in use tries again the next hour; one that ran waits a day at least.
  const testedLately =
    (
      await pg.db.query(
        "select 1 from public.directory_jobs where kind = 'data_backup_test' and created_at > $1::timestamptz and not coalesce((result -> 'result' ->> 'paused')::boolean, false) limit 1",
        [new Date(now.getTime() - 20 * 3600_000).toISOString()],
      )
    ).rows.length > 0;
  if (testRestoreDue(dataDir, store.root, now) && !testedLately) {
    const busy = (await pg.db.query("select 1 from public.directory_jobs where status in ('queued', 'running') limit 1")).rows.length > 0;
    const why = busy ? "busy" : ((await deps.mayRunBackground?.().catch(() => "unknown")) ?? null);
    if (!why) await q("data_backup_test", "Weekly test restore of the newest backup", { payload: { kind: "weekly", key: "weekly" } });
  }

  const scheduled = (
    await pg.db.query<{ dataset_id: string; refresh_schedule: string; refresh_last_at: string | null; name: string }>(
      `select m.dataset_id, m.refresh_schedule, m.refresh_last_at::text, d.name from public.data_dataset_meta m
         join public.directory_datasets d on d.id = m.dataset_id where m.refresh_schedule is not null and d.status = 'ready'`,
    )
  ).rows;
  for (const s of scheduled) {
    const due = !s.refresh_last_at || now.getTime() - Date.parse(s.refresh_last_at) >= (EVERY[s.refresh_schedule] ?? DAY) - 3600_000;
    if (!due) continue;
    const source = await lastSource(pg.db, s.dataset_id);
    if (!source) continue;
    await q("data_reimport", `Scheduled ${s.refresh_schedule} refresh of ${s.name}`, { datasetId: s.dataset_id, payload: { dataset_id: s.dataset_id, source, refresh: true } });
  }
  return queued;
}

export function makeHousekeepingTask(deps: HousekeepingDeps) {
  return async () => {
    await runHousekeeping(deps);
  };
}
