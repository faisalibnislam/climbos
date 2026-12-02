import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import { BLOCKED_COUNTRIES } from "@climbos/leads/directory";
import { lit, rows } from "../directory/duck";
import { connectionLabel, ENGINE_LABEL, listTables, type DbConnections } from "../directory/databases";
import { freeMailFromDefinition } from "../directory/normalise";
import type { DirectoryStore } from "../directory/store";
import type { LocalPg } from "../local-supabase/pg";
import { RestError, type RpcCaller, type RpcOverride } from "../local-supabase/rest";
import { backupUse } from "./backup-files";
import { backupSetting, listBackups, readBackup, readTestResult, restorePreview } from "./backups";
import { cleanFilters, exportsRoot, listExports } from "./exports";
import { isDb, lastSource } from "./imports";
import { audit, DATA_JOB_TITLES, queueDataJob, type DataJobKind } from "./jobs";
import { dataRole, requireDataManager } from "./permissions";
import { eraseLayers, licences, logErasure, maskEmail, retentionSettings, sha, type ErasureCounts } from "./privacy";
import type { DirectoryModel } from "../directory/merged";
import { datasetSourceFiles, syncRuns } from "./runs";
import { compactBlocked, layers, parquetFiles } from "./storage";
import { deleteImpact, listTrash, loadSuppressions, readTrash, TRASH_DAYS } from "./trash";

// Admin › Data's calls (docs/Plan.md 10.20), answered by the engine through
// the local Supabase stand-in's RPC override seam. All are climbos_data_*
// (the website has none of them); each checks the caller with
// requireDataManager() first (permissions.ts) and audits what it changes.
// Anything slower than a moment runs as a data job (jobs.ts) and comes back
// as { job_id } for the page's progress bar.

export type DataRpcDeps = {
  pg: LocalPg;
  store: DirectoryStore;
  model: DirectoryModel;
  dataDir: string;
  pgDir?: string | null;
  connections?: DbConnections;
  /** Where "Save to Downloads" puts files (tests use a temp folder). */
  downloadsDir?: string;
  /** Shows a file in Finder (tests: nothing). */
  reveal?: (path: string) => void;
  /** This Mac's name as its device record has it (Admin › Devices), for Storage's offline-copy status. */
  deviceName?: () => string | Promise<string>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max = 200): string | null => {
  if (v === null || v === undefined) return null;
  const t = String(v).trim();
  return t ? t.slice(0, max) : null;
};
const uuid = (v: unknown, what = "dataset") => {
  if (typeof v !== "string" || !UUID.test(v)) throw new RestError(400, "22023", `Choose a ${what}.`);
  return v;
};
const bad = (msg: string) => new RestError(400, "22023", msg);
const EMAIL = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/;
const SUPP_VALUE = (v: string) => v.length >= 3 && v.length <= 320 && !/\s/.test(v) && (v.includes("@") || v.includes("."));

export function revealInFinder(path: string): void {
  if (process.platform === "darwin") execFile("open", ["-R", path], () => {});
}

export function dataRpcOverrides(deps: DataRpcDeps): Map<string, RpcOverride> {
  const { pg, store, dataDir } = deps;
  const db = pg.db;
  const manager = (caller: RpcCaller, owner = false) => requireDataManager(pg, caller, { owner });
  const duckRows = async <T>(sql: string, prep?: (c: import("../directory/duck").DuckDBConnection) => Promise<void>) => {
    const c = await store.duck.connect();
    try {
      await prep?.(c);
      return await rows<T>(c, sql);
    } finally {
      c.closeSync();
    }
  };
  const dataset = async (id: string) => {
    const d = (await db.query<{ id: string; name: string; status: string; source: string | null }>("select id, name, status, source from public.directory_datasets where id = $1", [id])).rows[0];
    if (!d) throw new RestError(404, "P0002", "Dataset not found.");
    return d;
  };
  const busy = async (id: string) =>
    (await db.query("select 1 from public.directory_jobs where dataset_id = $1 and kind in ('directory_import', 'directory_delete', 'data_reimport', 'data_reclean', 'data_trash') and status in ('queued', 'running')", [id])).rows.length > 0;

  const saveCopy = (from: string, name: string) => {
    const dir = deps.downloadsDir ?? join(homedir(), "Downloads");
    mkdirSync(dir, { recursive: true });
    const ext = extname(name);
    const stem = name.slice(0, name.length - ext.length).replace(/[/\\:]+/g, " ").slice(0, 100);
    let to = join(dir, `${stem}${ext}`);
    for (let i = 2; existsSync(to) && i < 1000; i++) to = join(dir, `${stem} (${i})${ext}`);
    copyFileSync(from, to);
    (deps.reveal ?? revealInFinder)(to);
    return to;
  };

  // ------------------------------------------------------------ overview
  let healthCache: { key: string; value: Record<string, number> } | null = null;
  const health = async (): Promise<Record<string, number>> => {
    const key = `${store.manifest.version}:${store.manifest.updated_at}`;
    if (healthCache?.key === key) return healthCache.value;
    if (!store.manifest.people) return { people: 0, companies: 0, with_email: 0, with_work_email: 0, verified: 0, invalid: 0, region_blocked: 0, suppressed: 0, unverified: 0, risky: 0, stale: 0 };
    const def = (await db.query<{ d: string }>("select pg_get_functiondef('public.is_free_mail(text)'::regprocedure) as d")).rows[0]?.d ?? "";
    const free = freeMailFromDefinition(def);
    const [h] = await duckRows<Record<string, number>>(
      `select count(*) as people, count(distinct coalesce(company_domain, lower(company_name))) as companies, count(email) as with_email,
         count(*) filter (where email is not null and coalesce(email_domain, '') not in (select d from fm)) as with_work_email,
         count(*) filter (where email_status = 'valid') as verified, count(*) filter (where email_status = 'unverified') as unverified,
         count(*) filter (where email_status = 'risky') as risky, count(*) filter (where email_status = 'invalid') as invalid,
         count(*) filter (where region_blocked) as region_blocked,
         count(*) filter (where updated_at < now()::timestamp - interval 24 month) as stale,
         count(*) filter (where email in (select value from supp) or coalesce(email_domain, '') in (select value from supp)) as suppressed
       from ${store.visibleSql()}`,
      async (c) => {
        await loadSuppressions(c, pg);
        await c.run("create or replace temp table fm (d varchar)");
        if (free.length) await c.run(`insert into fm values ${free.map((d) => `(${lit(d)})`).join(",")}`);
      },
    );
    healthCache = { key, value: h! };
    return h!;
  };

  const dataJobs = async () =>
    (
      await db.query<{ id: string; kind: string; dataset_id: string | null; status: string; progress: Record<string, unknown>; error: string | null; started_at: string | null; finished_at: string | null; created_at: string; result: unknown }>(
        `select j.id, j.kind, j.dataset_id, j.status, j.progress, j.error, j.started_at::text, j.finished_at::text, j.created_at::text, j.result, d.name as dataset_name
           from public.directory_jobs j left join public.directory_datasets d on d.id = j.dataset_id
          where j.status in ('queued', 'running') or j.finished_at > now() - interval '30 seconds' order by j.created_at desc limit 20`,
      )
    ).rows.map((j) => ({ ...j, title: DATA_JOB_TITLES[j.kind as DataJobKind] ?? JOB_TITLES[j.kind] ?? j.kind }));

  const overview: RpcOverride = async (_a, caller) => {
    const me = await manager(caller);
    const m = store.manifest;
    const h = await health();
    const pgRow = (
      await db.query<{ datasets: number; rejected: number; duplicates: number; last_import: string | null }>(
        `select (select count(*)::int from public.directory_datasets) as datasets,
           (select coalesce(sum(rows_invalid), 0)::int from public.directory_datasets) as rejected,
           (select count(*)::int from public.directory_match_candidates where status = 'open' and record_type = 'person') as duplicates,
           (select max(finished_at)::text from public.directory_jobs where kind in ('directory_import', 'data_reimport', 'data_reclean') and status = 'done') as last_import`,
      )
    ).rows[0]!;
    let lastSync: string | null = null;
    try {
      lastSync = (await db.query<{ at: string | null }>("select max(at)::text as at from climbos_sync.seen")).rows[0]?.at ?? null;
    } catch {
      lastSync = null;
    }
    const backups = listBackups(dataDir, store.root);
    const disk = layers(store, deps.model, dataDir, deps.pgDir ?? null);
    return {
      role: me.role,
      totals: { people: m.totals.people, companies: h.companies ?? 0, imports: pgRow.datasets, disk: disk.reduce((s, l) => s + l.bytes, 0) },
      disk,
      last: { import: pgRow.last_import, sync: lastSync, backup: backups[0]?.created_at ?? null },
      health: { ...h, rejected: pgRow.rejected, duplicates: pgRow.duplicates },
      jobs: (await dataJobs()).filter((j) => j.status === "queued" || j.status === "running"),
      trash: listTrash(store).length,
    };
  };

  const jobs: RpcOverride = async (_a, caller) => {
    await manager(caller);
    return dataJobs();
  };

  const stopJob: RpcOverride = async (a, caller) => {
    const me = await manager(caller);
    const id = uuid(a.job_id, "job");
    const r = await db.query<{ kind: string; dataset_id: string | null }>(
      "update public.directory_jobs set status = 'failed', error = 'Stopped by staff.', finished_at = now(), updated_at = now() where id = $1 and status in ('queued', 'running') returning kind, dataset_id",
      [id],
    );
    const j = r.rows[0];
    if (!j) throw new RestError(404, "P0002", "That job has already finished.");
    if (j.kind === "directory_import") await db.query("update public.directory_datasets set status = 'failed', error = 'Import stopped by staff.', updated_at = now() where id = $1 and status = 'importing'", [j.dataset_id]);
    await audit(pg, me.userId, "admin.data_job_stopped", "directory_job", id, { kind: j.kind });
    return { ok: true };
  };

  // ------------------------------------------------------------ imports
  const imports: RpcOverride = async (_a, caller) => {
    const me = await manager(caller);
    await syncRuns(db, store);
    const ds = (
      await db.query<Record<string, unknown> & { id: string }>(
        `select d.id, d.name, d.source, d.licence, d.filename, d.file_bytes, d.status, d.error, d.keep_blocked, d.rows_read, d.rows_imported, d.rows_merged,
           d.rows_blocked, d.rows_invalid, d.rows_suppressed, d.created_at::text, d.imported_at::text, p.email as created_by_email,
           m.notes, m.refresh_schedule, m.refresh_last_at::text, m.refresh_last_ok, m.refresh_last_result,
           l.ends_on::text as licence_ends_on,
           (select row_to_json(j) from (select id, kind, status, payload, started_at::text, finished_at::text, error from public.directory_jobs
              where dataset_id = d.id and kind in ('directory_import', 'data_reimport', 'data_reclean', 'data_restore') order by created_at desc limit 1) j) as last_job,
           (select coalesce(json_agg(r order by r.version desc), '[]') from (select version, kind, file_name, file_path, file_bytes, file_mtime::text, fingerprint, rows_total, counts, cleanup, status,
              started_at::text, finished_at::text, (select email from public.profiles where id = x.imported_by) as imported_by_email from public.data_import_runs x where x.dataset_id = d.id) r) as runs,
           exists (select 1 from public.directory_jobs j where j.dataset_id = d.id and j.status in ('queued', 'running')) as busy
         from public.directory_datasets d
         left join public.profiles p on p.id = d.created_by
         left join public.data_dataset_meta m on m.dataset_id = d.id
         left join public.data_licences l on l.source = d.source
         order by d.created_at desc`,
      )
    ).rows;
    const out = ds.map((d) => {
      const job = d.last_job as { payload?: Record<string, unknown> } | null;
      const src = ((job?.payload?.source ?? job?.payload ?? {}) as Record<string, unknown>) ?? {};
      const conn = typeof src.connection_id === "string" ? deps.connections?.get(src.connection_id) : null;
      return {
        ...d,
        type: String(src.format ?? (d.filename ? String(d.filename).split(".").pop() : "csv")),
        path: typeof src.local_path === "string" ? src.local_path : conn ? `${ENGINE_LABEL[conn.engine]} · ${connectionLabel(conn)}` : null,
        connection_id: typeof src.connection_id === "string" ? src.connection_id : null,
        has_source_rows: datasetSourceFiles(deps.model, d.id).length > 0,
        has_rejects: existsSync(join(store.root, "rejects", `${d.id}.csv`)),
      };
    });
    return { role: me.role, datasets: out, trash: listTrash(store), connections: (deps.connections?.list() ?? []).map((c) => ({ ...c, label: `${ENGINE_LABEL[c.engine]} · ${connectionLabel(c)}` })) };
  };

  const updateDataset: RpcOverride = async (a, caller) => {
    const me = await manager(caller);
    const id = uuid(a.dataset_id);
    const d = await dataset(id);
    const changes: Record<string, unknown> = {};
    if (a.name !== undefined) {
      const name = str(a.name, 120);
      if (!name) throw bad("Give the dataset a name.");
      await db.query("update public.directory_datasets set name = $2, updated_at = now() where id = $1", [id, name]);
      changes.name = name;
    }
    if (a.notes !== undefined || a.refresh_schedule !== undefined) {
      const notes = a.notes === undefined ? undefined : str(a.notes, 4000);
      const sched = a.refresh_schedule === undefined ? undefined : a.refresh_schedule === null || a.refresh_schedule === "" ? null : String(a.refresh_schedule);
      if (sched !== undefined && sched !== null && !["daily", "weekly", "monthly"].includes(sched)) throw bad("Choose daily, weekly or monthly.");
      if (sched) {
        const src = await lastSource(db, id);
        if (!src || !isDb(src)) throw bad("Only datasets imported from a database can refresh on a schedule.");
      }
      await db.query(
        `insert into public.data_dataset_meta (dataset_id, notes, refresh_schedule, updated_by, updated_at) values ($1, $2, $3, $4, now())
         on conflict (dataset_id) do update set notes = case when $5 then excluded.notes else data_dataset_meta.notes end,
           refresh_schedule = case when $6 then excluded.refresh_schedule else data_dataset_meta.refresh_schedule end, updated_by = $4, updated_at = now()`,
        [id, notes ?? null, sched ?? null, me.userId, notes !== undefined, sched !== undefined],
      );
      if (notes !== undefined) changes.notes = notes ? "changed" : "cleared";
      if (sched !== undefined) changes.refresh_schedule = sched;
    }
    await audit(pg, me.userId, "admin.data_dataset_changed", "directory_dataset", id, { name: d.name, ...changes });
    return { ok: true };
  };

  const reimport: RpcOverride = async (a, caller) => {
    const me = await manager(caller);
    const id = uuid(a.dataset_id);
    const d = await dataset(id);
    if (await busy(id)) throw bad("This dataset is busy with another job. Wait for it to finish.");
    let source = await lastSource(db, id);
    const path = str(a.path, 4096);
    if (path) {
      const full = path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
      if (!full.startsWith("/") || !existsSync(full)) throw bad("There's no file at that path.");
      source = { ...(source && !isDb(source) ? source : { format: (extname(full).slice(1) || "csv") as never }), local_path: full };
    }
    if (!source) throw bad("This dataset was uploaded, so there's no file to read again. Choose the file.");
    const refresh = a.refresh === true && isDb(source);
    const { jobId } = await queueDataJob(pg, {
      kind: "data_reimport",
      userId: me.userId,
      datasetId: id,
      payload: { dataset_id: id, source, refresh, force: a.force === true },
      detail: `${refresh ? "Refreshing" : "Re-importing"} ${d.name}`,
      audit: { action: refresh ? "admin.data_refresh_started" : "admin.data_reimport_started", targetType: "directory_dataset", details: { name: d.name, path: source.local_path ?? null } },
    });
    return { job_id: jobId };
  };

  const reclean: RpcOverride = async (a, caller) => {
    const me = await manager(caller);
    const id = uuid(a.dataset_id);
    const d = await dataset(id);
    if (await busy(id)) throw bad("This dataset is busy with another job. Wait for it to finish.");
    const { jobId } = await queueDataJob(pg, {
      kind: "data_reclean",
      userId: me.userId,
      datasetId: id,
      payload: { dataset_id: id },
      detail: `Cleaning ${d.name} again with the current rules`,
      audit: { action: "admin.data_reclean_started", targetType: "directory_dataset", details: { name: d.name } },
    });
    return { job_id: jobId };
  };

  const deletePreview: RpcOverride = async (a, caller) => {
    await manager(caller);
    const id = uuid(a.dataset_id);
    const d = await dataset(id);
    return { name: d.name, ...(await deleteImpact(store, id)), trash_days: TRASH_DAYS };
  };

  const trashDataset: RpcOverride = async (a, caller) => {
    const me = await manager(caller);
    const id = uuid(a.dataset_id);
    const d = await dataset(id);
    if (await busy(id)) throw bad("This dataset is busy with another job. Wait for it to finish.");
    const { jobId } = await queueDataJob(pg, {
      kind: "data_trash",
      userId: me.userId,
      datasetId: id,
      payload: { dataset_id: id, trash_id: crypto.randomUUID() },
      detail: `Moving ${d.name} to the trash`,
      audit: { action: "admin.data_trash_started", targetType: "directory_dataset", details: { name: d.name } },
    });
    return { job_id: jobId };
  };

  const restore: RpcOverride = async (a, caller) => {
    const me = await manager(caller);
    const id = uuid(a.trash_id, "trash entry");
    const e = readTrash(store, id);
    if (!e) throw new RestError(404, "P0002", "That's no longer in the trash.");
    const { jobId } = await queueDataJob(pg, {
      kind: "data_restore",
      userId: me.userId,
      payload: { trash_id: id, key: id },
      detail: `Restoring ${e.name}`,
      audit: { action: "admin.data_restore_started", targetType: "directory_dataset", targetId: e.dataset_id, details: { name: e.name } },
    });
    return { job_id: jobId };
  };

  const emptyTrash: RpcOverride = async (_a, caller) => {
    const me = await manager(caller, true);
    const { jobId } = await queueDataJob(pg, {
      kind: "data_empty_trash",
      userId: me.userId,
      payload: { all: true, key: "all" },
      detail: "Emptying the trash",
      audit: { action: "admin.data_empty_trash_started", targetType: "data_trash", details: { entries: listTrash(store).length } },
    });
    return { job_id: jobId };
  };

  const saveFile: RpcOverride = async (a, caller) => {
    const me = await manager(caller);
    const kind = String(a.kind ?? "");
    if (kind === "rejects") {
      const id = uuid(a.dataset_id);
      const d = await dataset(id);
      const f = join(store.root, "rejects", `${id}.csv`);
      if (!existsSync(f)) throw bad("This dataset has no rejected rows.");
      const to = saveCopy(f, `${d.name} rejects.csv`);
      await audit(pg, me.userId, "admin.data_rejects_downloaded", "directory_dataset", id, { name: d.name });
      return { path: to };
    }
    if (kind === "export") {
      const file = basename(String(a.file ?? ""));
      const f = join(exportsRoot(dataDir), file);
      if (!file || !existsSync(f)) throw bad("That export isn't on this Mac any more.");
      const to = saveCopy(f, file);
      await audit(pg, me.userId, "admin.data_export_downloaded", "data_export", null, { file });
      return { path: to };
    }
    throw bad("Choose a file.");
  };

  // ------------------------------------------------------------ database connections
  const connectionsList: RpcOverride = async (_a, caller) => {
    await manager(caller);
    const datasets = (await db.query<{ id: string; name: string; refresh_schedule: string | null; refresh_last_at: string | null; refresh_last_ok: boolean | null; refresh_last_result: string | null }>(
      `select d.id, d.name, m.refresh_schedule, m.refresh_last_at::text, m.refresh_last_ok, m.refresh_last_result
         from public.directory_datasets d left join public.data_dataset_meta m on m.dataset_id = d.id`,
    )).rows;
    const byConn = new Map<string, unknown[]>();
    for (const d of datasets) {
      const src = await lastSource(db, d.id);
      if (src && isDb(src) && src.connection_id) byConn.set(src.connection_id, [...(byConn.get(src.connection_id) ?? []), { ...d, what: src.query ? "Custom query" : (src.db_table?.name ?? src.table ?? null) }]);
    }
    return (deps.connections?.list() ?? []).map((c) => ({ ...c, label: `${ENGINE_LABEL[c.engine]} · ${connectionLabel(c)}`, datasets: byConn.get(c.id) ?? [] }));
  };

  const connectionTest: RpcOverride = async (a, caller) => {
    const me = await manager(caller);
    const id = str(a.connection_id, 60);
    const info = id ? deps.connections?.get(id) : null;
    if (!info || !deps.connections) throw new RestError(404, "P0002", "That connection isn't saved on this Mac.");
    const t0 = Date.now();
    try {
      const client = await deps.connections.open(info);
      try {
        const tables = await listTables(client);
        await audit(pg, me.userId, "admin.data_connection_tested", "directory_connection", id, { ok: true });
        return { ok: true, ms: Date.now() - t0, tables: tables.length };
      } finally {
        await client.close().catch(() => {});
      }
    } catch (e) {
      return { ok: false, ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) };
    }
  };

  // ------------------------------------------------------------ privacy
  const suppressions: RpcOverride = async (a, caller) => {
    await manager(caller);
    const q = str(a.q, 200)?.toLowerCase() ?? null;
    const limit = Math.max(1, Math.min(500, Number(a.limit) || 100));
    const r = await db.query(
      `select s.value, s.reason, s.source, s.created_at::text, w.name as workspace_name, p.email as created_by_email
         from public.outreach_platform_suppressions s left join public.workspaces w on w.id = s.workspace_id left join public.profiles p on p.id = s.created_by
        where $1::text is null or s.value like '%' || $1 || '%' or lower(coalesce(s.reason, '')) like '%' || $1 || '%'
        order by s.created_at desc limit $2`,
      [q, limit],
    );
    const total = (await db.query<{ n: number }>("select count(*)::int as n from public.outreach_platform_suppressions")).rows[0]!.n;
    return { total, rows: r.rows };
  };

  const addSuppressions = async (values: string[], reason: string | null, userId: string) => {
    const clean = [...new Set(values.map((v) => v.trim().toLowerCase().replace(/^mailto:/, "")).filter(Boolean))];
    const ok = clean.filter(SUPP_VALUE);
    let added = 0;
    for (let i = 0; i < ok.length; i += 5000) {
      const r = await db.query(
        `insert into public.outreach_platform_suppressions (value, reason, source, created_by) select v, $2, 'admin', $3 from unnest($1::text[]) v on conflict (value) do nothing`,
        [ok.slice(i, i + 5000), reason, userId],
      );
      added += r.affectedRows ?? 0;
    }
    return { added, already: ok.length - added, invalid: clean.length - ok.length };
  };

  const suppressionAdd: RpcOverride = async (a, caller) => {
    const me = await manager(caller);
    const v = str(a.value, 320)?.toLowerCase() ?? "";
    if (!SUPP_VALUE(v)) throw bad("Enter an email address or a domain.");
    const r = await addSuppressions([v], str(a.reason, 200), me.userId);
    await audit(pg, me.userId, "admin.platform_suppression_added", "outreach_platform_suppression", v, { reason: str(a.reason, 200), via: "data" });
    return r;
  };

  const suppressionImport: RpcOverride = async (a, caller) => {
    const me = await manager(caller);
    let text = typeof a.text === "string" ? a.text : "";
    const path = str(a.path, 4096);
    if (path) {
      const full = path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
      if (!full.startsWith("/") || !existsSync(full)) throw bad("There's no file at that path.");
      text = readFileSync(full, "utf8");
    }
    if (text.length > 50_000_000) throw bad("That list is too big for one import (50 MB at most). Split it.");
    // One address or domain per line, or the first column of a CSV (a header line is skipped as invalid).
    const values = text.split(/\r?\n/).map((l) => l.split(/[,;\t]/)[0]!.replace(/^"|"$/g, ""));
    const r = await addSuppressions(values, str(a.reason, 200) ?? "Imported list", me.userId);
    await audit(pg, me.userId, "admin.data_suppressions_imported", "outreach_platform_suppression", null, { ...r, file: path ? basename(path) : null });
    return r;
  };

  const suppressionExport: RpcOverride = async (_a, caller) => {
    const me = await manager(caller);
    const r = await db.query<{ value: string; reason: string | null; source: string; created_at: string }>("select value, reason, source, created_at::text from public.outreach_platform_suppressions order by value");
    const q = (s: string | null) => (s === null ? "" : /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const tmp = join(store.root, "tmp", `suppressions-${Date.now()}.csv`);
    mkdirSync(join(store.root, "tmp"), { recursive: true });
    writeFileSync(tmp, ["value,reason,source,added", ...r.rows.map((x) => [x.value, x.reason, x.source, x.created_at].map(q).join(","))].join("\n") + "\n");
    const to = saveCopy(tmp, `climbOS suppression list ${new Date().toISOString().slice(0, 10)}.csv`);
    await audit(pg, me.userId, "admin.data_suppressions_exported", "outreach_platform_suppression", null, { rows: r.rows.length });
    return { path: to, rows: r.rows.length };
  };

  const suppressionRemove: RpcOverride = async (a, caller) => {
    const me = await manager(caller);
    const v = str(a.value, 320)?.toLowerCase() ?? "";
    const reason = str(a.reason, 500);
    if (!reason) throw bad("Say why it comes off the list.");
    const r = await db.query("delete from public.outreach_platform_suppressions where value = $1", [v]);
    if (!r.affectedRows) throw new RestError(404, "P0002", "That isn't on the list.");
    await audit(pg, me.userId, "admin.platform_suppression_removed", "outreach_platform_suppression", v, { reason, via: "data" });
    return { ok: true };
  };

  const erasures: RpcOverride = async (_a, caller) => {
    await manager(caller);
    return (
      await db.query(
        `select e.id, e.email_masked, e.requested_by, e.requested_at::text, e.note, e.removed, e.handled_at::text, p.email as handled_by_email
           from public.data_erasure_requests e left join public.profiles p on p.id = e.handled_by order by e.handled_at desc limit 200`,
      )
    ).rows;
  };

  const licenceList: RpcOverride = async (_a, caller) => {
    await manager(caller);
    return licences(db);
  };

  const licenceSave: RpcOverride = async (a, caller) => {
    const me = await manager(caller);
    const source = str(a.source, 2000);
    if (!source) throw bad("Choose a source.");
    const ends = a.ends_on === null || a.ends_on === "" || a.ends_on === undefined ? null : String(a.ends_on);
    if (ends !== null && !/^\d{4}-\d{2}-\d{2}$/.test(ends)) throw bad("Choose the date the licence ends.");
    await db.query(
      `insert into public.data_licences (source, licence, ends_on, remove_on_expiry, updated_by, updated_at) values ($1, $2, $3::date, $4, $5, now())
       on conflict (source) do update set licence = excluded.licence, ends_on = excluded.ends_on, remove_on_expiry = excluded.remove_on_expiry,
         reminded_at = case when data_licences.ends_on is distinct from excluded.ends_on then null else data_licences.reminded_at end,
         expired_at = case when data_licences.ends_on is distinct from excluded.ends_on then null else data_licences.expired_at end,
         updated_by = excluded.updated_by, updated_at = now()`,
      [source, str(a.licence, 2000), ends, a.remove_on_expiry === true, me.userId],
    );
    await audit(pg, me.userId, "admin.data_licence_changed", "data_licence", source.slice(0, 200), { ends_on: ends, remove_on_expiry: a.remove_on_expiry === true });
    return { ok: true };
  };

  const retention: RpcOverride = async (_a, caller) => {
    await manager(caller);
    return retentionSettings(db);
  };

  const retentionSave: RpcOverride = async (a, caller) => {
    const me = await manager(caller);
    const set = async (key: string, v: unknown) => {
      const n = Math.round(Number(v));
      if (!Number.isFinite(n) || n < 1 || n > 3650) throw bad("Choose between 1 and 3,650 days.");
      await db.query("insert into public.platform_settings (key, value, updated_by, updated_at) values ($1, $2::jsonb, $3, now()) on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()", [key, JSON.stringify(n), me.userId]);
      await audit(pg, me.userId, "admin.data_retention_changed", "platform_setting", key, { days: n });
    };
    if (a.rejects_days !== undefined) await set("data_rejects_keep_days", a.rejects_days);
    if (a.job_logs_days !== undefined) await set("data_job_logs_keep_days", a.job_logs_days);
    return retentionSettings(db);
  };

  const retentionRun: RpcOverride = async (_a, caller) => {
    const me = await manager(caller);
    return { job_id: (await queueDataJob(pg, { kind: "data_retention", userId: me.userId, detail: "Applying retention rules", audit: { action: "admin.data_retention_started", targetType: "data_retention" } })).jobId };
  };

  const regions: RpcOverride = async (_a, caller) => {
    await manager(caller);
    const ds = (await db.query<{ name: string; keep_blocked: boolean; rows_blocked: number }>("select name, keep_blocked, rows_blocked from public.directory_datasets order by name")).rows;
    return { blocked_countries: [...BLOCKED_COUNTRIES].sort(), region_blocked_people: store.manifest.totals.blocked, datasets: ds, rule: "Anyone with an EU, EEA, UK or Swiss signal (country, phone code, email or website country domain) is blocked: never shown, added or contacted." };
  };

  const auditLog: RpcOverride = async (a, caller) => {
    await manager(caller);
    const q = str(a.q, 100)?.toLowerCase() ?? null;
    const before = Number(a.before) > 0 ? Math.floor(Number(a.before)) : null;
    return (
      await db.query(
        `select l.id, l.created_at::text, l.action, l.target_type, l.target_id, l.details, p.email as actor_email
           from public.audit_log l left join public.profiles p on p.id = l.actor_id
          where l.platform and (l.action like 'admin.directory\\_%' or l.action like 'admin.data\\_%' or l.action like 'admin.platform\\_suppression\\_%')
            and ($1::text is null or l.action like '%' || $1 || '%' or lower(coalesce(p.email, '')) like '%' || $1 || '%' or lower(coalesce(l.target_id, '')) like '%' || $1 || '%')
            and ($2::bigint is null or l.id < $2)
          order by l.id desc limit 100`,
        [q, before],
      )
    ).rows;
  };

  // ------------------------------------------------------------ backups and exports
  const backups: RpcOverride = async (_a, caller) => {
    const me = await manager(caller);
    const use = backupUse(dataDir, store.root);
    return {
      role: me.role,
      // Without each snapshot's sample (the test restore's): the page needs dates, sizes, places and datasets.
      backups: listBackups(dataDir, store.root).map(({ sample: _s, ...b }) => b),
      // Where the next backup goes, what backups take now, and the last weekly test restore.
      location: { ...use.next, bytes: use.bytes, snapshots: use.snapshots, note: use.note ?? use.next.note },
      test: readTestResult(dataDir),
      settings: { keep: await backupSetting(db, "data_backups_keep"), nightly: await backupSetting(db, "data_backups_nightly") },
      exports: listExports(dataDir),
      datasets: (await db.query("select id, name from public.directory_datasets order by name")).rows,
      countries: (await duckRows<{ country: string; n: number }>(`select country, count(*) as n from ${store.visibleSql()} where not region_blocked and country is not null group by 1 order by 2 desc limit 60`)) ?? [],
    };
  };

  const backupNow: RpcOverride = async (_a, caller) => {
    const me = await manager(caller);
    return { job_id: (await queueDataJob(pg, { kind: "data_backup", userId: me.userId, payload: { kind: "manual" }, detail: "Taking a snapshot of the directory", audit: { action: "admin.data_backup_started", targetType: "data_backup" } })).jobId };
  };

  /** "Test restore now": the weekly check, on demand (it doesn't wait for the Mac to be idle). */
  const backupTest: RpcOverride = async (_a, caller) => {
    const me = await manager(caller);
    if (!listBackups(dataDir, store.root).some((b) => b.format === 2)) throw bad("There's no backup of the whole Directory to test yet. Back up now first.");
    return { job_id: (await queueDataJob(pg, { kind: "data_backup_test", userId: me.userId, payload: { kind: "manual", key: "manual" }, detail: "Restoring the newest backup into a scratch folder to check it", audit: { action: "admin.data_backup_test_started", targetType: "data_backup" } })).jobId };
  };

  const backupSettings: RpcOverride = async (a, caller) => {
    const me = await manager(caller);
    if (a.keep !== undefined) {
      const n = Math.round(Number(a.keep));
      if (!Number.isFinite(n) || n < 1 || n > 100) throw bad("Keep between 1 and 100 snapshots.");
      await db.query("insert into public.platform_settings (key, value, updated_by, updated_at) values ('data_backups_keep', $1::jsonb, $2, now()) on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()", [JSON.stringify(n), me.userId]);
    }
    if (a.nightly !== undefined)
      await db.query("insert into public.platform_settings (key, value, updated_by, updated_at) values ('data_backups_nightly', $1::jsonb, $2, now()) on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()", [JSON.stringify(a.nightly === true), me.userId]);
    await audit(pg, me.userId, "admin.data_backup_settings_changed", "platform_setting", "data_backups", { keep: a.keep, nightly: a.nightly });
    return { keep: await backupSetting(db, "data_backups_keep"), nightly: await backupSetting(db, "data_backups_nightly") };
  };

  const backupPreview: RpcOverride = async (a, caller) => {
    await manager(caller);
    const id = str(a.backup_id, 40) ?? "";
    if (!readBackup(dataDir, id, store.root)) throw new RestError(404, "P0002", "That snapshot isn't on this Mac or its working space drive any more.");
    const ds = a.dataset_id ? uuid(a.dataset_id) : null;
    try {
      return await restorePreview({ pg, store, dataDir }, id, ds);
    } catch (e) {
      throw bad(e instanceof Error ? e.message : String(e));
    }
  };

  const backupRestore: RpcOverride = async (a, caller) => {
    const ds = a.dataset_id ? uuid(a.dataset_id) : null;
    // Restoring everything replaces the whole team's directory: the Owner only.
    const me = await manager(caller, !ds);
    const id = str(a.backup_id, 40) ?? "";
    const b = readBackup(dataDir, id, store.root);
    if (!b) throw new RestError(404, "P0002", "That snapshot isn't on this Mac or its working space drive any more.");
    if (ds && b.datasets.some((d) => d.id === ds && d.source_rows_kept === false))
      throw bad("This dataset kept no source rows (a very large file), so it comes back only when the whole directory is restored from this backup.");
    if (ds && (await busy(ds))) throw bad("This dataset is busy with another job. Wait for it to finish.");
    const { jobId } = await queueDataJob(pg, {
      kind: "data_backup_restore",
      userId: me.userId,
      payload: { backup_id: id, dataset_id: ds, key: `${id}:${ds ?? "all"}` },
      detail: ds ? "Restoring one dataset from a snapshot" : "Restoring the directory from a snapshot",
      audit: { action: "admin.data_backup_restore_started", targetType: "data_backup", targetId: id, details: { dataset_id: ds } },
    });
    return { job_id: jobId };
  };

  const exportStart: RpcOverride = async (a, caller) => {
    const me = await manager(caller);
    const filters = cleanFilters(a.filters);
    const format = a.format === "parquet" ? "parquet" : "csv";
    const name = str(a.name, 60) ?? "People";
    const { jobId } = await queueDataJob(pg, {
      kind: "data_export",
      userId: me.userId,
      payload: { filters, format, name, key: crypto.randomUUID() },
      detail: `Exporting ${name} as ${format === "csv" ? "CSV" : "Parquet"}`,
      audit: { action: "admin.data_export_started", targetType: "data_export", details: { filters, format, name } },
    });
    return { job_id: jobId };
  };

  // ------------------------------------------------------------ storage
  const storage: RpcOverride = async (_a, caller) => {
    const me = await manager(caller);
    const m = store.manifest;
    return {
      role: me.role,
      layers: layers(store, deps.model, dataDir, deps.pgDir ?? null),
      directory: { version: m.version, people: m.totals.people, bytes: m.bytes, files: m.people ? parquetFiles(join(store.root, m.people)) : 0, updated_at: m.updated_at },
      // The engine doesn't learn other Macs' copies yet (Plan 10.17's "Keep everything on this Mac"): this Mac only.
      devices: [{ name: (await deps.deviceName?.()) ?? "This Mac", this_device: true, full_copy: !!m.people, version: m.version, people: m.totals.people, bytes: m.bytes, updated_at: m.updated_at }],
    };
  };

  const compact: RpcOverride = async (_a, caller) => {
    const me = await manager(caller);
    const blocked = await compactBlocked(pg);
    if (blocked) throw bad(blocked);
    const waiting = await db.query("select 1 from public.directory_jobs where kind = 'data_compact' and status in ('queued', 'running')");
    if (waiting.rows.length) throw bad("The Directory is already being compacted.");
    return { job_id: (await queueDataJob(pg, { kind: "data_compact", userId: me.userId, detail: "Compacting the directory's Parquet files", audit: { action: "admin.data_compact_started", targetType: "data_storage" } })).jobId };
  };

  const clearTemp: RpcOverride = async (_a, caller) => {
    const me = await manager(caller);
    return { job_id: (await queueDataJob(pg, { kind: "data_clear_temp", userId: me.userId, detail: "Clearing temporary files", audit: { action: "admin.data_clear_temp_started", targetType: "data_storage" } })).jobId };
  };

  const role: RpcOverride = async (_a, caller) => ({ role: await dataRole(pg, caller) });

  return new Map<string, RpcOverride>([
    ["climbos_data_role", role],
    ["climbos_data_overview", overview],
    ["climbos_data_jobs", jobs],
    ["climbos_data_stop_job", stopJob],
    ["climbos_data_imports", imports],
    ["climbos_data_dataset_update", updateDataset],
    ["climbos_data_reimport", reimport],
    ["climbos_data_reclean", reclean],
    ["climbos_data_delete_preview", deletePreview],
    ["climbos_data_trash_dataset", trashDataset],
    ["climbos_data_restore", restore],
    ["climbos_data_empty_trash", emptyTrash],
    ["climbos_data_save_file", saveFile],
    ["climbos_data_connections", connectionsList],
    ["climbos_data_connection_test", connectionTest],
    ["climbos_data_suppressions", suppressions],
    ["climbos_data_suppression_add", suppressionAdd],
    ["climbos_data_suppression_import", suppressionImport],
    ["climbos_data_suppression_export", suppressionExport],
    ["climbos_data_suppression_remove", suppressionRemove],
    ["climbos_data_erasures", erasures],
    ["climbos_data_licences", licenceList],
    ["climbos_data_licence_save", licenceSave],
    ["climbos_data_retention", retention],
    ["climbos_data_retention_save", retentionSave],
    ["climbos_data_retention_run", retentionRun],
    ["climbos_data_regions", regions],
    ["climbos_data_audit", auditLog],
    ["climbos_data_backups", backups],
    ["climbos_data_backup_now", backupNow],
    ["climbos_data_backup_test", backupTest],
    ["climbos_data_backup_settings", backupSettings],
    ["climbos_data_backup_preview", backupPreview],
    ["climbos_data_backup_restore", backupRestore],
    ["climbos_data_export", exportStart],
    ["climbos_data_storage", storage],
    ["climbos_data_compact", compact],
    ["climbos_data_clear_temp", clearTemp],
  ]);
}

const JOB_TITLES: Record<string, string> = { directory_import: "Importing", directory_delete: "Deleting a dataset", directory_enrich: "Enriching" };

/**
 * Wraps the Directory's erase (admin_directory_erase, and climbos_data_erase
 * with who asked) so an erasure also removes the person from every other
 * layer on this Mac and is logged with proof counts per layer.
 */
export function erasureOverrides(deps: DataRpcDeps, original: RpcOverride): Map<string, RpcOverride> {
  const { pg, store, dataDir } = deps;
  const run = async (a: Record<string, unknown>, caller: RpcCaller, who: { by: string | null; at: string | null; note: string | null }) => {
    const me = await requireDataManager(pg, caller);
    const email = String(a.email_in ?? a.email ?? "").trim().toLowerCase();
    if (!EMAIL.test(email) || email.length > 254) throw bad("Enter the person's email address.");
    // What the Directory's own erasure is about to remove from its layers (it removes; these are the proof counts).
    const copiesBefore = (await pg.db.query<{ n: number }>("select count(*)::int as n from public.directory_people where email = $1", [email])).rows[0]!.n;
    const changesBefore = (await pg.db.query<{ n: number }>("select count(*)::int as n from public.directory_changes where record_type = 'person' and record_key = $1", [`e:${email}`])).rows[0]!.n;
    const c = await deps.model.connect();
    let sourceBefore = 0;
    try {
      sourceBefore = Number((await rows<{ n: number }>(c, `select count(*) as n from ${deps.model.sourcesSql()} where email = ${lit(email)}`))[0]?.n ?? 0);
    } finally {
      c.closeSync();
    }
    const base = (await original({ email_in: email }, caller)) as { removed: number; suppressed: boolean };
    const layersRemoved = await eraseLayers(store, dataDir, email);
    const removed: ErasureCounts = { directory: base.removed, database_copies: copiesBefore, source_rows: sourceBefore, change_rows: changesBefore, ...layersRemoved };
    const id = await logErasure(pg, { email, requestedBy: who.by, requestedAt: who.at, note: who.note, removed, handledBy: me.userId });
    await audit(pg, me.userId, "admin.data_erasure_logged", "data_erasure_request", id, { email: sha(email), ...removed });
    return { ...base, removed: base.removed, layers: removed, request_id: id, email_masked: maskEmail(email) };
  };
  return new Map<string, RpcOverride>([
    ["admin_directory_erase", (a, caller) => run(a, caller, { by: null, at: null, note: null })],
    [
      "climbos_data_erase",
      (a, caller) => {
        const at = a.requested_at ? String(a.requested_at) : null;
        if (at && !/^\d{4}-\d{2}-\d{2}/.test(at)) throw bad("Choose when they asked.");
        return run(a, caller, { by: str(a.requested_by, 300), at, note: str(a.note, 2000) });
      },
    ],
  ]);
}
