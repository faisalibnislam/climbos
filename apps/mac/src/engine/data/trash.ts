import { basename, join } from "node:path";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { DuckDBConnection } from "../directory/duck";
import { lit, rows, runWithProgress } from "../directory/duck";
import { left, short } from "../directory/import";
import type { DirectoryModel } from "../directory/merged";
import { dirBytes, type DirectoryStore } from "../directory/store";
import type { LocalPg } from "../local-supabase/pg";
import { audit, makeDataTask, Permanent, type DataJobContext, type DataJobDeps } from "./jobs";
import { datasetSourceDir, datasetSourceFiles, recordRun } from "./runs";

// The 30-day trash (docs/Plan.md 10.20). Deleting a dataset from Admin › Data
// first keeps a copy of its source rows (the merged-records layer's, see
// directory/merged.ts), its rejects file and its database rows in
// <directory>/trash/<id>/, then runs the Directory's own directory_delete
// job (which recomputes every merged person that had a value from it).
// Restoring puts the source rows back and recomputes the people they belong
// to, so merged records and provenance come back exactly as the rules make
// them; anyone erased or suppressed since stays out, and a person who came
// back under the same email or LinkedIn profile in the meantime takes the
// rows (no duplicate). Entries go after 30 days; Owners can empty the trash
// early.

export const TRASH_DAYS = 30;

export type TrashEntry = {
  id: string;
  dataset_id: string;
  name: string;
  /** The directory_datasets row as it was. */
  dataset: Record<string, unknown>;
  meta: Record<string, unknown> | null;
  people: number;
  only_here: number;
  shared: number;
  rows: number;
  bytes: number;
  deleted_by: string | null;
  deleted_at: string;
  purge_after: string;
  delete_job_id: string | null;
  status: "saving" | "trashed";
};

export const trashRoot = (store: DirectoryStore) => join(store.root, "trash");
const entryDir = (store: DirectoryStore, id: string) => join(trashRoot(store), id);

export function listTrash(store: DirectoryStore): TrashEntry[] {
  const root = trashRoot(store);
  if (!existsSync(root)) return [];
  const out: TrashEntry[] = [];
  for (const id of readdirSync(root)) {
    const f = join(root, id, "entry.json");
    if (!existsSync(f)) continue;
    try {
      out.push(JSON.parse(readFileSync(f, "utf8")) as TrashEntry);
    } catch {
      // A half-written entry: the job that writes it finishes or redoes it.
    }
  }
  return out.sort((a, b) => b.deleted_at.localeCompare(a.deleted_at));
}

export function readTrash(store: DirectoryStore, id: string): TrashEntry | null {
  const f = join(entryDir(store, id), "entry.json");
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as TrashEntry) : null;
}

function writeEntry(store: DirectoryStore, e: TrashEntry): void {
  const f = join(entryDir(store, e.id), "entry.json");
  writeFileSync(`${f}.tmp`, JSON.stringify(e, null, 2));
  renameSync(`${f}.tmp`, f);
}

/** How deleting a dataset changes the directory: people only in it go, people also in other datasets stay. */
export async function deleteImpact(store: DirectoryStore, datasetId: string): Promise<{ only_here: number; shared: number }> {
  const c = await store.duck.connect();
  try {
    const ds = lit(datasetId);
    const [n] = await rows<{ only_here: number; shared: number }>(
      c,
      `select count(*) filter (where dataset_ids = [${ds}]) as only_here, count(*) filter (where list_contains(dataset_ids, ${ds}) and dataset_ids <> [${ds}]) as shared from ${store.visibleSql()}`,
    );
    return { only_here: n?.only_here ?? 0, shared: n?.shared ?? 0 };
  } finally {
    c.closeSync();
  }
}

/** Loads the platform suppression list into the temp table supp(value) for filtering people and rows coming back. */
export async function loadSuppressions(c: DuckDBConnection, pg: LocalPg): Promise<void> {
  const values = (await pg.db.query<{ value: string }>("select value from public.outreach_platform_suppressions")).rows.map((r) => r.value);
  await c.run("create or replace temp table supp (value varchar primary key)");
  for (let i = 0; i < values.length; i += 5000) {
    const part = values.slice(i, i + 5000);
    if (part.length) await c.run(`insert or ignore into supp values ${part.map((v) => `(${lit(v)})`).join(",")}`);
  }
}

/** A filter for rows (with `email`) that may come back: not erased and not suppressed (needs loadSuppressions). */
export function allowedWhere(store: DirectoryStore, alias = "s"): string {
  const erased = store.manifest.pending_erase;
  return `(${alias}.email is null or (${alias}.email not in (select value from supp) and split_part(${alias}.email, '@', 2) not in (select value from supp)
    ${erased.length ? `and ${alias}.email not in (${erased.map(lit).join(", ")})` : ""}))`;
}

/**
 * Puts saved source rows (files of SOURCE_COLUMNS) back as the dataset's
 * source rows and recomputes their people. Rows of erased or suppressed
 * people stay out; a row whose person was removed but who is back under the
 * same email or LinkedIn profile goes to that person. Call inside the lock.
 */
export async function putSourceRowsBack(
  ctx: DataJobContext,
  c: DuckDBConnection,
  deps: { pg: LocalPg; store: DirectoryStore; model: DirectoryModel },
  o: { datasetId: string; files: string[]; tag: string; stage: string; from: number; span: number },
): Promise<{ rows: number; held: number; people: number }> {
  const { store, model } = deps;
  if (!o.files.length) return { rows: 0, held: 0, people: 0 };
  await loadSuppressions(c, deps.pg);
  const vis = store.visibleSql();
  const saved = `read_parquet([${o.files.map(lit).join(", ")}], union_by_name = true, hive_partitioning = false)`;
  const dir = datasetSourceDir(model, o.datasetId);
  mkdirSync(dir, { recursive: true });
  const out = join(dir, `${o.tag}.parquet`);
  ctx.stage(o.stage, "Putting the source rows back", o.from);
  await c.run(
    `copy (select s.* replace (coalesce(e.id, l.id, s.person_id) as person_id) from ${saved} s
       left join (select email, min(id) as id from ${vis} where email is not null group by email) e on e.email = s.email
       left join (select linkedin_url, min(id) as id from ${vis} where linkedin_url is not null group by linkedin_url) l on s.email is null and l.linkedin_url = s.linkedin_url
       where s.dataset_id = ${lit(o.datasetId)} and ${allowedWhere(store, "s")})
     to ${lit(`${out}.tmp`)} (format parquet, compression zstd, row_group_size 100000)`,
  );
  renameSync(`${out}.tmp`, out);
  const [n] = await rows<{ rows: number; all_rows: number }>(
    c,
    `select (select count(*) from read_parquet(${lit(out)})) as rows, (select count(*) from ${saved} where dataset_id = ${lit(o.datasetId)}) as all_rows`,
  );
  if (!n!.rows) rmSync(out, { force: true });
  const ids = n!.rows ? (await rows<{ id: number }>(c, `select distinct person_id as id from read_parquet(${lit(out)}) where person_id is not null`)).map((r) => Number(r.id)) : [];
  const t0 = Date.now();
  for (let i = 0; i < ids.length; i += 50_000) {
    ctx.check();
    await model.recompute(c, ids.slice(i, i + 50_000));
    const done = Math.min(ids.length, i + 50_000);
    ctx.stage(o.stage, [`Recomputing ${short(done)} of ${short(ids.length)} people`, left(((Date.now() - t0) / done) * (ids.length - done))].filter(Boolean).join(" · "), o.from + (done / ids.length) * o.span);
  }
  return { rows: n!.rows, held: n!.all_rows - n!.rows, people: ids.length };
}

/** Writes `relation` as the directory's next version and switches to it (under the lock); an empty result empties the directory. */
export async function writeAndSwitch(
  ctx: DataJobContext,
  c: DuckDBConnection,
  store: DirectoryStore,
  relation: string,
  o: { stage: string; what: string; from: number; span: number },
): Promise<void> {
  const { stage, what, from, span } = o;
  const dir = store.nextVersionDir();
  const onWrite = ctx.timer(stage, what, from, span * 0.8);
  const t1 = Date.now();
  await store.writeVersion(
    c,
    relation,
    dir,
    (sql) => runWithProgress(c, sql, onWrite, { everyMs: ctx.every, shouldStop: ctx.halt }),
    (done, total) => {
      ctx.check();
      ctx.stage(stage, [`Sorting people by id: file ${done} of ${total}`, left(((Date.now() - t1) / done) * (total - done))].filter(Boolean).join(" · "), from + span * (0.8 + (done / total) * 0.15));
    },
  );
  ctx.check();
  const applied = [...store.manifest.applied_jobs, ctx.job.id].slice(-50);
  let any = false;
  try {
    any = readdirSync(join(store.root, dir), { recursive: true }).some((f) => String(f).endsWith(".parquet"));
  } catch {
    any = false;
  }
  if (any) await store.switchTo(c, dir, { applied_jobs: applied });
  else rmSync(join(store.root, dir), { recursive: true, force: true });
  if (store.manifest.pending_erase.length) await store.purgeErased();
}

export type TrashDeps = DataJobDeps & { store: DirectoryStore; model: DirectoryModel };

/**
 * Trash entries a queued or running trash or restore job is writing or reading. Emptying the trash, retention and a
 * licence's removal run on the light lane beside such jobs (directory/lanes.ts), so they leave these alone.
 */
export async function trashInUse(pg: LocalPg, selfId: string): Promise<Set<string>> {
  const r = await pg.db.query<{ id: string }>(
    `select coalesce(payload ->> 'trash_id', case when kind = 'data_trash' then id::text end) as id from public.directory_jobs
      where kind in ('data_trash', 'data_restore') and status in ('queued', 'running') and id <> $1`,
    [selfId],
  );
  return new Set(r.rows.map((x) => x.id).filter((x): x is string => !!x));
}

/** data_trash: keeps a copy of the dataset in the trash, then queues the existing directory_delete job. */
export function makeTrashTask(deps: TrashDeps) {
  return makeDataTask(deps, "data_trash", async (ctx) => {
    const { store, pg, model } = deps;
    const db = pg.db;
    const datasetId = String(ctx.job.payload.dataset_id ?? ctx.job.dataset_id ?? "");
    const trashId = String(ctx.job.payload.trash_id ?? ctx.job.id);
    const dir = entryDir(store, trashId);
    const cp = ctx.checkpoint as { phase?: string };
    cp.phase ??= "save";
    if (cp.phase === "save") {
      const ds = (await db.query<Record<string, unknown> & { name: string }>("select * from public.directory_datasets where id = $1", [datasetId])).rows[0];
      if (!ds) throw new Permanent("This dataset was already deleted.");
      const running = await db.query("select 1 from public.directory_jobs where dataset_id = $1 and kind in ('directory_import', 'data_reimport', 'data_reclean') and status in ('queued', 'running')", [datasetId]);
      if (running.rows.length) throw new Permanent("This dataset is importing. Stop the import first.");
      const meta = (await db.query<Record<string, unknown>>("select * from public.data_dataset_meta where dataset_id = $1", [datasetId])).rows[0] ?? null;
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(join(dir, "source"), { recursive: true });
      ctx.stage("Saving a copy to the trash", `Copying the source rows of ${ds.name}`, 2);
      const impact = await deleteImpact(store, datasetId);
      const c = await store.duck.connect();
      let counted = { rows: 0, people: 0 };
      try {
        await store.withLock(async () => {
          const files = datasetSourceFiles(model, datasetId);
          let i = 0;
          for (const f of files) {
            ctx.check();
            const onCopy = ctx.timer("Saving a copy to the trash", `Copying source file ${++i} of ${files.length}`, 2 + ((i - 1) / files.length) * 60, 60 / files.length);
            await runWithProgress(c, `copy (select * from read_parquet(${lit(f)}) where dataset_id = ${lit(datasetId)}) to ${lit(join(dir, "source", `${i}-${basename(f)}`))} (format parquet, compression zstd)`, onCopy, {
              everyMs: ctx.every,
              shouldStop: ctx.halt,
            });
          }
          if (files.length) {
            const [n] = await rows<{ rows: number; people: number }>(c, `select count(*) as rows, count(distinct person_id) as people from read_parquet(${lit(join(dir, "source", "*.parquet"))})`);
            counted = n!;
          }
        });
      } finally {
        c.closeSync();
      }
      ctx.check();
      ctx.stage("Saving a copy to the trash", "Keeping its rejects", 65);
      const rejects = join(store.root, "rejects", `${datasetId}.csv`);
      if (existsSync(rejects)) cpSync(rejects, join(dir, "rejects.csv"));
      const now = new Date();
      writeEntry(store, {
        id: trashId,
        dataset_id: datasetId,
        name: ds.name,
        dataset: ds,
        meta,
        people: counted.people,
        rows: counted.rows,
        ...impact,
        bytes: dirBytes(dir),
        deleted_by: ctx.job.requested_by,
        deleted_at: now.toISOString(),
        purge_after: new Date(now.getTime() + TRASH_DAYS * 86_400_000).toISOString(),
        delete_job_id: null,
        status: "saving",
      });
      Object.assign(ctx.result, impact, { rows: counted.rows });
      cp.phase = "delete";
      await ctx.save();
    }
    // The Directory's delete job removes the dataset: its people only there go, merged people are recomputed without it.
    const entry = readTrash(store, trashId);
    if (!entry) throw new Permanent("The trash copy is missing.");
    ctx.stage("Removing from the directory", "Starting the deletion", 90);
    // This job keeps its row when the dataset goes (directory_jobs.dataset_id cascades).
    await db.query("update public.directory_jobs set dataset_id = null where id = $1", [ctx.job.id]);
    if (!entry.delete_job_id && (await db.query("select 1 from public.directory_datasets where id = $1", [datasetId])).rows.length) {
      entry.delete_job_id = await pg.as("service_role", { sub: ctx.job.requested_by ?? undefined }, async (tx) => {
        const already = (await tx.query<{ id: string }>("select id from public.directory_jobs where dataset_id = $1 and kind = 'directory_delete' and status in ('queued', 'running')", [datasetId])).rows[0];
        if (already) return already.id;
        const id = (
          await tx.query<{ id: string }>(
            `insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress) values ('directory_delete', $1, $2, $3::jsonb, $4::jsonb) returning id`,
            [datasetId, ctx.job.requested_by, JSON.stringify({ dataset_id: datasetId, dataset_name: entry.name }), JSON.stringify({ stage: "Waiting to start", detail: `Deleting ${entry.name}`, percent: 0 })],
          )
        ).rows[0]!.id;
        await tx.query("select public.dispatch_directory_job($1::uuid)", [id]);
        return id;
      });
    }
    entry.status = "trashed";
    writeEntry(store, entry);
    await audit(pg, ctx.job.requested_by, "admin.data_dataset_trashed", "directory_dataset", datasetId, { name: entry.name, people: entry.people, only_here: entry.only_here, shared: entry.shared, delete_job_id: entry.delete_job_id });
    return `${entry.name} is in the trash for ${TRASH_DAYS} days. ${short(entry.only_here)} people found only there are being removed; ${short(entry.shared)} stay.`;
  });
}

/** data_restore: puts a trashed dataset back. */
export function makeRestoreTask(deps: TrashDeps) {
  return makeDataTask(deps, "data_restore", async (ctx) => {
    const { store, pg, model } = deps;
    const db = pg.db;
    const trashId = String(ctx.job.payload.trash_id ?? "");
    const entry = readTrash(store, trashId);
    if (!entry) throw new Permanent("That's no longer in the trash.");
    const dir = entryDir(store, trashId);
    const cp = ctx.checkpoint as { phase?: string };
    // The deletion must have finished first (or never started).
    const pending = entry.delete_job_id ? (await db.query<{ status: string }>("select status from public.directory_jobs where id = $1", [entry.delete_job_id])).rows[0]?.status : undefined;
    if (pending === "queued" || pending === "running") throw new Error("The deletion is still running; the restore starts when it ends.");
    if (!cp.phase) {
      cp.phase = (await db.query("select 1 from public.directory_datasets where id = $1", [entry.dataset_id])).rows.length ? "done_already" : "row";
      await ctx.save();
    }
    if (cp.phase === "row") {
      ctx.stage("Restoring the dataset", "Putting its database rows back", 3);
      await pg.as("service_role", { sub: ctx.job.requested_by ?? undefined }, async (tx) => {
        await tx.query("insert into public.directory_datasets select * from jsonb_populate_record(null::public.directory_datasets, $1::jsonb) on conflict (id) do nothing", [
          JSON.stringify({ ...entry.dataset, status: "ready", error: null, file_path: null }),
        ]);
        if (entry.meta)
          await tx.query("insert into public.data_dataset_meta select * from jsonb_populate_record(null::public.data_dataset_meta, $1::jsonb) on conflict (dataset_id) do nothing", [JSON.stringify(entry.meta)]);
      });
      cp.phase = "people";
      await ctx.save();
    }
    if (cp.phase === "people") {
      ctx.stage("Putting people back", store.locked ? "Waiting for another change to the directory to finish" : `${short(entry.rows)} source rows of ${short(entry.people)} people`, 5);
      const c = await model.connect();
      try {
        const r = await store.withLock(async () => {
          ctx.check();
          const files = existsSync(join(dir, "source")) ? readdirSync(join(dir, "source")).filter((f) => f.endsWith(".parquet")).map((f) => join(dir, "source", f)) : [];
          return putSourceRowsBack(ctx, c, deps, { datasetId: entry.dataset_id, files, tag: `restore-${ctx.job.id}`, stage: "Putting people back", from: 10, span: 80 });
        });
        ctx.result.people_back = r.people;
        ctx.result.rows_held_back = r.held;
      } finally {
        c.closeSync();
      }
      cp.phase = "finish";
      await ctx.save();
    }
    ctx.stage("Restoring the dataset", "Its rejects file and history", 95);
    const rejects = join(store.root, "rejects", `${entry.dataset_id}.csv`);
    if (existsSync(join(dir, "rejects.csv")) && !existsSync(rejects)) cpSync(join(dir, "rejects.csv"), rejects);
    if (cp.phase !== "done_already")
      await recordRun(db, {
        datasetId: entry.dataset_id,
        kind: "restore",
        jobId: ctx.job.id,
        rowsTotal: entry.rows,
        counts: { added: Number(ctx.result.people_back ?? 0), held_back: Number(ctx.result.rows_held_back ?? 0) },
        importedBy: ctx.job.requested_by,
        startedAt: ctx.job.started_at,
      });
    await audit(pg, ctx.job.requested_by, "admin.data_dataset_restored", "directory_dataset", entry.dataset_id, { name: entry.name, trash_id: trashId, ...ctx.result });
    rmSync(dir, { recursive: true, force: true });
    const held = Number(ctx.result.rows_held_back ?? 0);
    return `${entry.name} is back: ${short(Number(ctx.result.people_back ?? 0))} people${held ? `, ${short(held)} rows left out because they were erased or suppressed since` : ""}.`;
  });
}

/** data_empty_trash: removes entries past their 30 days (or all of them, Owners only). */
export function makeEmptyTrashTask(deps: TrashDeps) {
  return makeDataTask(deps, "data_empty_trash", async (ctx) => {
    const all = ctx.job.payload.all === true;
    const now = Date.now();
    const busy = await trashInUse(deps.pg, ctx.job.id);
    const due = listTrash(deps.store).filter((e) => (all || Date.parse(e.purge_after) <= now) && !busy.has(e.id));
    let i = 0;
    let bytes = 0;
    for (const e of due) {
      ctx.check();
      ctx.stage("Emptying the trash", `Removing ${e.name} (${i + 1} of ${due.length})`, (i / Math.max(1, due.length)) * 100);
      bytes += e.bytes;
      rmSync(entryDir(deps.store, e.id), { recursive: true, force: true });
      await audit(deps.pg, ctx.job.requested_by, "admin.data_trash_emptied", "directory_dataset", e.dataset_id, { name: e.name, early: all && Date.parse(e.purge_after) > now });
      i++;
    }
    ctx.result.removed = due.length;
    ctx.result.bytes = bytes;
    return due.length ? `Removed ${due.length} dataset${due.length === 1 ? "" : "s"} from the trash for good.` : "Nothing was due to leave the trash.";
  });
}
