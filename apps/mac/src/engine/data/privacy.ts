import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import type { DuckDBConnection } from "../directory/duck";
import { lit, rows } from "../directory/duck";
import type { DirectoryStore } from "../directory/store";
import type { LocalPg } from "../local-supabase/pg";
import { dirname } from "node:path";
import { readSnapshotFiles, reachableRoots, refreshChecksums, relPath, snapshotIds, SNAPSHOT_ID } from "./backup-files";
import { recountSnapshot } from "./backups";
import { exportsRoot } from "./exports";
import { audit, makeDataTask, type DataJobDeps } from "./jobs";
import { listTrash, trashInUse, trashRoot, TRASH_DAYS } from "./trash";

// Privacy and compliance (docs/Plan.md 10.7, 10.17, 10.20): erasure across
// every layer on this Mac with proof counts, licences per source with an end
// date (a reminder 14 days before, optional removal when it ends), and
// retention rules.

export const sha = (s: string) => `sha256:${createHash("sha256").update(s, "utf8").digest("hex")}`;
export const maskEmail = (e: string) => (e.indexOf("@") < 1 ? "•••" : `${e[0]}•••@${e.split("@")[1]}`);

export type ErasureCounts = {
  directory: number;
  database_copies: number;
  source_rows: number;
  change_rows: number;
  trash: number;
  backups: number;
  rejects: number;
  exports: number;
};

function filesUnder(dir: string, test: (f: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .map(String)
    .filter(test)
    .map((f) => join(dir, f))
    .filter((f) => statSync(f).isFile());
}

/** Rewrites a Parquet file without the rows matching `match` (columns of the file); returns how many went. */
async function scrubParquet(c: DuckDBConnection, file: string, match: string): Promise<number> {
  const [n] = await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(file)}, hive_partitioning = false) where ${match}`).catch(() => [{ n: 0 }]);
  if (!n?.n) return 0;
  // A new file replaces the old one, so a hard-linked copy elsewhere (a backup) is scrubbed on its own.
  await c.run(`copy (select * from read_parquet(${lit(file)}, hive_partitioning = false) where not (${match})) to ${lit(`${file}.tmp`)} (format parquet, compression zstd, row_group_size 100000)`);
  renameSync(`${file}.tmp`, file);
  return n.n;
}

/** Removes the address from every layer on this Mac outside the live directory; returns counts per layer. */
/**
 * Removes the address from the layers on this Mac that the Directory's own
 * erasure (DirectoryModel.purge: merged people, source rows, key indexes,
 * companies, change rows, links) doesn't reach: the trash, backups, rejects
 * files and exports. Returns counts per layer.
 */
export async function eraseLayers(store: DirectoryStore, dataDir: string, email: string): Promise<{ trash: number; backups: number; rejects: number; exports: number }> {
  const counts = { trash: 0, backups: 0, rejects: 0, exports: 0 };
  const e = lit(email);
  const people = `(email = ${e})`;
  const c = await store.duck.connect();
  try {
    for (const f of filesUnder(trashRoot(store), (x) => x.endsWith(".parquet"))) counts.trash += await scrubParquet(c, f, people);
    // Backups on this Mac and on the working space drive when it's plugged in (one on an unplugged drive is scrubbed
    // by the next erasure while it's plugged in, and a restore keeps erased people out in any case: backups.ts keepOut).
    for (const { root: broot } of reachableRoots(dataDir, store.root)) {
      const objs = new Set<string>();
      const tables: { id: string; table: string }[] = [];
      // A rewritten table or shared file gets its new checksum in the snapshots using it (format 2).
      const noteTable = (f: string) => {
        const id = relPath(broot, f).split("/")[0] ?? "";
        if (SNAPSHOT_ID.test(id)) tables.push({ id, table: relPath(dirname(f), f).replace(/\.ndjson$/, "") });
      };
      for (const f of filesUnder(broot, (x) => x.endsWith(".parquet") && !x.includes("test-restore-"))) {
        const n = await scrubParquet(c, f, people);
        counts.backups += n;
        if (n && relPath(broot, f).startsWith("files/")) objs.add(relPath(broot, f));
      }
      // Their change rows inside snapshots.
      for (const f of filesUnder(broot, (x) => x.endsWith("directory_changes.ndjson"))) {
        const lines = readFileSync(f, "utf8").split("\n").filter(Boolean);
        const keep = lines.filter((l) => (JSON.parse(l) as { record_key?: string }).record_key !== `e:${email}`);
        if (keep.length !== lines.length) {
          counts.backups += lines.length - keep.length;
          writeFileSync(f, keep.join("\n") + (keep.length ? "\n" : ""));
          noteTable(f);
        }
      }
      // The database copies inside snapshots (people added to leads).
      for (const f of filesUnder(broot, (x) => x.endsWith("directory_people.ndjson"))) {
        const lines = readFileSync(f, "utf8").split("\n").filter(Boolean);
        const keep = lines.filter((l) => (JSON.parse(l) as { email?: string }).email !== email);
        if (keep.length !== lines.length) {
          counts.backups += lines.length - keep.length;
          writeFileSync(f, keep.join("\n") + (keep.length ? "\n" : ""));
          noteTable(f);
        }
      }
      if (objs.size || tables.length) await refreshChecksums(broot, objs, tables);
      // Their counts too, so the weekly test restore compares with what's there now.
      for (const id of objs.size ? snapshotIds(broot) : [])
        if (readSnapshotFiles(broot, id)?.files.some((e) => objs.has(e.obj))) await recountSnapshot(store.duck, broot, id, store.root);
    }
    for (const f of filesUnder(join(store.root, "rejects"), (x) => x.endsWith(".csv")).concat(filesUnder(trashRoot(store), (x) => x.endsWith("rejects.csv")))) {
      const [n] = await rows<{ n: number }>(c, `select count(*) as n from read_csv(${lit(f)}, header = true, all_varchar = true) where lower(trim(email)) = ${e}`).catch(() => [{ n: 0 }]);
      if (!n?.n) continue;
      await c.run(`copy (select * from read_csv(${lit(f)}, header = true, all_varchar = true) where lower(trim(coalesce(email, ''))) <> ${e}) to ${lit(`${f}.tmp`)} (header, delimiter ',')`);
      renameSync(`${f}.tmp`, f);
      counts.rejects += n.n;
    }
    for (const f of filesUnder(exportsRoot(dataDir), (x) => /\.(csv|parquet)$/.test(x))) {
      if (f.endsWith(".parquet")) counts.exports += await scrubParquet(c, f, people);
      else {
        const [n] = await rows<{ n: number }>(c, `select count(*) as n from read_csv(${lit(f)}, header = true, all_varchar = true) where email = ${e}`).catch(() => [{ n: 0 }]);
        if (!n?.n) continue;
        await c.run(`copy (select * from read_csv(${lit(f)}, header = true, all_varchar = true) where coalesce(email, '') <> ${e}) to ${lit(`${f}.tmp`)} (header, delimiter ',')`);
        renameSync(`${f}.tmp`, f);
        counts.exports += n.n;
      }
    }
  } finally {
    c.closeSync();
  }
  return counts;
}

/** Logs an erasure request with its proof counts. */
export async function logErasure(
  pg: LocalPg,
  r: { email: string; requestedBy: string | null; requestedAt: string | null; note: string | null; removed: ErasureCounts; handledBy: string | null },
): Promise<string> {
  return (
    await pg.db.query<{ id: string }>(
      `insert into public.data_erasure_requests (email_hash, email_masked, requested_by, requested_at, note, removed, handled_by)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7) returning id`,
      [sha(r.email), maskEmail(r.email), r.requestedBy?.slice(0, 300) ?? null, r.requestedAt, r.note?.slice(0, 2000) ?? null, JSON.stringify(r.removed), r.handledBy],
    )
  ).rows[0]!.id;
}

// ---------------------------------------------------------------- licences

export type LicenceRow = { source: string; licence: string | null; ends_on: string | null; remove_on_expiry: boolean; reminded_at: string | null; expired_at: string | null };

/** Sources with their datasets and licence (one row per distinct directory_datasets.source, plus licences for sources no dataset has now). */
export async function licences(db: PGlite) {
  return (
    await db.query<LicenceRow & { datasets: number; dataset_names: string[]; days_left: number | null }>(
      `with s as (select source, count(*)::int as datasets, array_agg(name order by name) as dataset_names from public.directory_datasets where source is not null group by source)
       select coalesce(s.source, l.source) as source, coalesce(l.licence, (select d.licence from public.directory_datasets d where d.source = s.source and d.licence is not null limit 1)) as licence,
         l.ends_on::text, coalesce(l.remove_on_expiry, false) as remove_on_expiry, l.reminded_at::text, l.expired_at::text,
         coalesce(s.datasets, 0) as datasets, coalesce(s.dataset_names, '{}') as dataset_names,
         (l.ends_on - current_date)::int as days_left
       from s full join public.data_licences l on l.source = s.source
       order by l.ends_on nulls last, 1`,
    )
  ).rows;
}

/** Sends the 14-day reminders that are due (to every Owner and Admin, in a workspace they belong to); returns how many sources. */
export async function sendLicenceReminders(pg: LocalPg, today = new Date()): Promise<number> {
  const due = (
    await pg.db.query<{ source: string; ends_on: string; days: number; datasets: number }>(
      `select l.source, l.ends_on::text, (l.ends_on - $1::date)::int as days,
         (select count(*)::int from public.directory_datasets d where d.source = l.source) as datasets
       from public.data_licences l where l.ends_on is not null and l.reminded_at is null and l.ends_on - $1::date <= 14 and l.expired_at is null`,
      [today.toISOString().slice(0, 10)],
    )
  ).rows;
  for (const d of due) {
    const when = d.days < 0 ? "has ended" : d.days === 0 ? "ends today" : `ends in ${d.days} day${d.days === 1 ? "" : "s"}`;
    await pg.db.query(
      `select public.notify(m.workspace_id, 'data_licence', $1, $2, '/admin/data/privacy', 'user', a.user_id)
       from public.team_members a
       join lateral (select workspace_id from public.workspace_members wm where wm.user_id = a.user_id order by wm.created_at limit 1) m on true
       where a.role in ('owner', 'admin') and not public.is_user_suspended(a.user_id)`,
      [`The licence for ${d.source.slice(0, 80)} ${when}`, `${d.datasets} dataset${d.datasets === 1 ? "" : "s"} from this source. Renew it, or remove the data in Admin › Data › Privacy.`],
    );
    await pg.db.query("update public.data_licences set reminded_at = now() where source = $1", [d.source]);
    await audit(pg, null, "admin.data_licence_reminder", "data_licence", d.source.slice(0, 200), { ends_on: d.ends_on, datasets: d.datasets });
  }
  return due.length;
}

/** data_licence_remove: deletes every dataset from a source whose licence ended (the existing delete job), and its trash copies. */
export function makeLicenceRemoveTask(deps: DataJobDeps & { store: DirectoryStore }) {
  return makeDataTask(deps, "data_licence_remove", async (ctx) => {
    const { pg, store } = deps;
    const source = String(ctx.job.payload.source ?? "");
    const ds = (await pg.db.query<{ id: string; name: string }>("select id, name from public.directory_datasets where source = $1", [source])).rows;
    let i = 0;
    for (const d of ds) {
      ctx.check();
      ctx.stage("Removing datasets", `Queueing the deletion of ${d.name} (${++i} of ${ds.length})`, (i / Math.max(1, ds.length)) * 80);
      await pg.as("service_role", { sub: ctx.job.requested_by ?? undefined }, async (tx) => {
        const already = (await tx.query("select 1 from public.directory_jobs where dataset_id = $1 and kind = 'directory_delete' and status in ('queued', 'running')", [d.id])).rows.length;
        if (already) return;
        const id = (
          await tx.query<{ id: string }>(
            `insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress) values ('directory_delete', $1, $2, $3::jsonb, $4::jsonb) returning id`,
            [d.id, ctx.job.requested_by, JSON.stringify({ dataset_id: d.id, dataset_name: d.name }), JSON.stringify({ stage: "Waiting to start", detail: `Deleting ${d.name}: its licence ended`, percent: 0 })],
          )
        ).rows[0]!.id;
        await tx.query("select public.dispatch_directory_job($1::uuid)", [id]);
      });
    }
    ctx.stage("Removing datasets", "Removing trash copies from this source", 90);
    let trashed = 0;
    for (const e of listTrash(store)) {
      if (e.dataset.source === source) {
        rmSync(join(trashRoot(store), e.id), { recursive: true, force: true });
        trashed++;
      }
    }
    await pg.db.query("update public.data_licences set expired_at = now() where source = $1", [source]);
    await audit(pg, ctx.job.requested_by, "admin.data_licence_expired_removed", "data_licence", source.slice(0, 200), { datasets: ds.map((d) => d.name), trash_removed: trashed });
    ctx.result.datasets = ds.length;
    ctx.result.trash_removed = trashed;
    return `${ds.length} dataset${ds.length === 1 ? "" : "s"} from ${source.slice(0, 60)} ${ds.length === 1 ? "is" : "are"} being deleted; ${trashed} trash cop${trashed === 1 ? "y" : "ies"} removed. Snapshots keep them until they rotate out.`;
  });
}

// ---------------------------------------------------------------- retention

export async function retentionSettings(db: PGlite): Promise<{ rejects_days: number; job_logs_days: number; trash_days: number }> {
  const r = (await db.query<{ key: string; value: unknown }>("select key, value from public.platform_settings where key in ('data_rejects_keep_days', 'data_job_logs_keep_days')")).rows;
  const get = (k: string, d: number) => Math.max(1, Math.min(3650, Number(r.find((x) => x.key === k)?.value ?? d) || d));
  return { rejects_days: get("data_rejects_keep_days", 90), job_logs_days: get("data_job_logs_keep_days", 90), trash_days: TRASH_DAYS };
}

/** data_retention: rejects files older than N days, finished job logs older than N days, trash older than 30 days. */
export function makeRetentionTask(deps: DataJobDeps & { store: DirectoryStore }) {
  return makeDataTask(deps, "data_retention", async (ctx) => {
    const { pg, store } = deps;
    const s = await retentionSettings(pg.db);
    const now = Date.now();
    ctx.stage("Applying retention rules", `Rejects files older than ${s.rejects_days} days`, 10);
    let rejects = 0;
    for (const f of filesUnder(join(store.root, "rejects"), (x) => x.endsWith(".csv"))) {
      if (now - statSync(f).mtimeMs > s.rejects_days * 86_400_000) {
        rmSync(f, { force: true });
        rejects++;
      }
    }
    ctx.stage("Applying retention rules", `Job logs older than ${s.job_logs_days} days`, 40);
    const jobs = await pg.db.query(
      "delete from public.directory_jobs where status in ('done', 'failed') and finished_at < now() - make_interval(days => $1) and id <> $2",
      [s.job_logs_days, ctx.job.id],
    );
    ctx.stage("Applying retention rules", `Trash older than ${s.trash_days} days`, 70);
    let trash = 0;
    // On the light lane beside other jobs: an entry someone is putting back (or still saving) stays.
    const busy = await trashInUse(pg, ctx.job.id);
    for (const e of listTrash(store)) {
      if (Date.parse(e.purge_after) <= now && !busy.has(e.id)) {
        rmSync(join(trashRoot(store), e.id), { recursive: true, force: true });
        trash++;
      }
    }
    Object.assign(ctx.result, { rejects_files: rejects, job_logs: jobs.affectedRows ?? 0, trash });
    await audit(pg, ctx.job.requested_by, "admin.data_retention_applied", "data_retention", null, ctx.result);
    return `Removed ${rejects} rejects file${rejects === 1 ? "" : "s"}, ${jobs.affectedRows ?? 0} job log${jobs.affectedRows === 1 ? "" : "s"} and ${trash} trash entr${trash === 1 ? "y" : "ies"}.`;
  });
}
