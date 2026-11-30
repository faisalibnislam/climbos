import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DuckDBConnection } from "@duckdb/node-api";
import { lit, rows, runWithProgress } from "../directory/duck";
import { left, short } from "../directory/import";
import { dirBytes, PEOPLE_COLUMN_LIST, type DirectoryStore } from "../directory/store";
import type { LocalPg } from "../local-supabase/pg";
import { audit, makeDataTask, Permanent, type DataJobContext, type DataJobDeps } from "./jobs";
import { personKey, PERSON_KEY, recordRun, sourceDir } from "./source-rows";

// The 30-day trash (docs/Plan.md 10.20). Deleting a dataset from Admin › Data
// first keeps a copy in <directory>/trash/<id>/ (the people it was part of
// as they were, its source rows, its rejects file and its database rows),
// then runs the existing directory_delete job. Restoring puts its people
// back (people still in the directory get the dataset back in their
// provenance; people removed with it come back with their ids) unless they
// were erased or suppressed since. Entries go after 30 days (the daily
// housekeeping empties them); Owners can empty the trash early.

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

/** Loads the platform suppression list into the temp table supp(value) for filtering restored people. */
export async function loadSuppressions(c: DuckDBConnection, pg: LocalPg): Promise<void> {
  const values = (await pg.db.query<{ value: string }>("select value from public.outreach_platform_suppressions")).rows.map((r) => r.value);
  await c.run("create or replace temp table supp (value varchar primary key)");
  for (let i = 0; i < values.length; i += 5000) {
    const part = values.slice(i, i + 5000);
    if (part.length) await c.run(`insert or ignore into supp values ${part.map((v) => `(${lit(v)})`).join(",")}`);
  }
}

/** People in `saved` who may come back: not erased (pending) and not on the suppression list (needs loadSuppressions). */
export function allowedSql(store: DirectoryStore, saved: string): string {
  const erased = store.manifest.pending_erase;
  return `(select * from ${saved} s where (s.email is null or (s.email not in (select value from supp) and coalesce(s.email_domain, '') not in (select value from supp)))
    ${erased.length ? `and (s.email is null or s.email not in (${erased.map(lit).join(", ")}))` : ""})`;
}

/**
 * The directory with `saved` people merged back as members of `datasetId`:
 * people in `base` with the same key get the dataset back in their
 * provenance; the others are added as they were (their ids are never reused).
 */
export function mergeBackSql(base: string, saved: string, datasetId: string): string {
  const ds = lit(datasetId);
  return `(select b.* replace (case when ${personKey("b")} in (select ${PERSON_KEY} from ${saved}) and not list_contains(b.dataset_ids, ${ds})
        then list_append(b.dataset_ids, ${ds}) else b.dataset_ids end as dataset_ids)
      from ${base} b
    union all by name
    select ${PEOPLE_COLUMN_LIST} from ${saved} s where ${personKey("s")} not in (select ${PERSON_KEY} from ${base}))`;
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
  else {
    const old = store.manifest.people;
    store.saveManifest({ version: store.manifest.version + 1, people: null, totals: { people: 0, available: 0, blocked: 0, invalid_email: 0, enriched: 0, with_phone: 0, with_linkedin: 0 }, bytes: 0, applied_jobs: applied });
    rmSync(join(store.root, dir), { recursive: true, force: true });
    if (old) rmSync(join(store.root, old), { recursive: true, force: true });
  }
  if (store.manifest.pending_erase.length) await store.purgeErased();
}

export type TrashDeps = DataJobDeps & { store: DirectoryStore };

/** data_trash: keeps a copy of the dataset in the trash, then queues the existing directory_delete job. */
export function makeTrashTask(deps: TrashDeps) {
  return makeDataTask(deps, "data_trash", async (ctx) => {
    const { store, pg } = deps;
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
      mkdirSync(dir, { recursive: true });
      ctx.stage("Saving a copy to the trash", `Copying the people in ${ds.name}`, 2);
      const c = await store.duck.connect();
      let counts = { people: 0, only_here: 0, shared: 0 };
      try {
        await store.withLock(async () => {
          const ids = lit(datasetId);
          const onCopy = ctx.timer("Saving a copy to the trash", `Copying the people in ${ds.name} as they are now`, 2, 60);
          await runWithProgress(c, `copy (select * from ${store.peopleSql()} where list_contains(dataset_ids, ${ids})) to ${lit(join(dir, "people.parquet"))} (format parquet, compression zstd)`, onCopy, {
            everyMs: ctx.every,
            shouldStop: ctx.halt,
          });
          const [n] = await rows<{ people: number; only_here: number; shared: number }>(
            c,
            `select count(*) as people, count(*) filter (where dataset_ids = [${ids}]) as only_here, count(*) filter (where dataset_ids <> [${ids}]) as shared from read_parquet(${lit(join(dir, "people.parquet"))})`,
          );
          counts = n!;
        });
      } finally {
        c.closeSync();
      }
      ctx.check();
      ctx.stage("Saving a copy to the trash", "Keeping its source rows and rejects", 65);
      const src = sourceDir(store, datasetId);
      if (existsSync(src)) cpSync(src, join(dir, "sources"), { recursive: true });
      const rejects = join(store.root, "rejects", `${datasetId}.csv`);
      if (existsSync(rejects)) cpSync(rejects, join(dir, "rejects.csv"));
      const now = new Date();
      writeEntry(store, {
        id: trashId,
        dataset_id: datasetId,
        name: ds.name,
        dataset: ds,
        meta,
        ...counts,
        bytes: dirBytes(dir),
        deleted_by: ctx.job.requested_by,
        deleted_at: now.toISOString(),
        purge_after: new Date(now.getTime() + TRASH_DAYS * 86_400_000).toISOString(),
        delete_job_id: null,
        status: "saving",
      });
      ctx.result.people = counts.people;
      ctx.result.only_here = counts.only_here;
      ctx.result.shared = counts.shared;
      cp.phase = "delete";
      await ctx.save();
    }
    // The existing delete job removes the people (only-here ones go, shared ones lose the dataset) and the dataset row.
    const entry = readTrash(store, trashId);
    if (!entry) throw new Permanent("The trash copy is missing.");
    ctx.stage("Removing from the directory", "Starting the deletion", 90);
    // This job keeps its row when the dataset goes (directory_jobs.dataset_id cascades).
    await db.query("update public.directory_jobs set dataset_id = null where id = $1", [ctx.job.id]);
    if (!entry.delete_job_id) {
      const exists = (await db.query("select 1 from public.directory_datasets where id = $1", [datasetId])).rows.length > 0;
      if (exists) {
        const job = await pg.as("service_role", { sub: ctx.job.requested_by ?? undefined }, async (tx) => {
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
        entry.delete_job_id = job;
      }
    }
    entry.status = "trashed";
    writeEntry(store, entry);
    // Its source rows are kept in the trash now; the live copy goes with the dataset.
    rmSync(sourceDir(store, datasetId), { recursive: true, force: true });
    await audit(pg, ctx.job.requested_by, "admin.data_dataset_trashed", "directory_dataset", datasetId, { name: entry.name, people: entry.people, only_here: entry.only_here, shared: entry.shared, delete_job_id: entry.delete_job_id });
    return `${entry.name} is in the trash for ${TRASH_DAYS} days. ${short(entry.only_here)} people found only there are being removed; ${short(entry.shared)} stay.`;
  });
}

/** data_restore: puts a trashed dataset back. */
export function makeRestoreTask(deps: TrashDeps) {
  return makeDataTask(deps, "data_restore", async (ctx) => {
    const { store, pg } = deps;
    const db = pg.db;
    const trashId = String(ctx.job.payload.trash_id ?? "");
    const entry = readTrash(store, trashId);
    if (!entry) throw new Permanent("That's no longer in the trash.");
    const dir = entryDir(store, trashId);
    const cp = ctx.checkpoint as { phase?: string };
    cp.phase ??= "people";
    // The deletion must be finished first (or never have started).
    const pending = entry.delete_job_id
      ? (await db.query<{ status: string }>("select status from public.directory_jobs where id = $1", [entry.delete_job_id])).rows[0]?.status
      : undefined;
    if (pending === "queued" || pending === "running") throw new Error("The deletion is still running; the restore starts when it ends.");
    const stillThere = (await db.query("select 1 from public.directory_datasets where id = $1", [entry.dataset_id])).rows.length > 0;
    if (cp.phase === "people") {
      if (!stillThere && !store.manifest.applied_jobs.includes(ctx.job.id) && existsSync(join(dir, "people.parquet"))) {
        ctx.stage("Putting people back", store.locked ? "Waiting for another change to the directory to finish" : `Bringing back ${short(entry.people)} people`, 5);
        const c = await store.duck.connect();
        try {
          await loadSuppressions(c, pg);
          await store.withLock(async () => {
            ctx.check();
            await c.run("set preserve_insertion_order = false");
            const saved = allowedSql(store, `read_parquet(${lit(join(dir, "people.parquet"))})`);
            const [n] = await rows<{ back: number; held: number }>(
              c,
              `select (select count(*) from ${saved}) as back, (select count(*) from read_parquet(${lit(join(dir, "people.parquet"))})) - (select count(*) from ${saved}) as held`,
            );
            ctx.result.people_back = n!.back;
            ctx.result.people_held_back = n!.held;
            await writeAndSwitch(ctx, c, store, mergeBackSql(store.peopleSql(), saved, entry.dataset_id), { stage: "Putting people back", what: `Writing the directory with ${entry.name} back`, from: 5, span: 80 });
          });
        } finally {
          c.closeSync();
        }
      }
      cp.phase = "rows";
      await ctx.save();
    }
    ctx.stage("Restoring the dataset", "Putting its database rows and source rows back", 90);
    await pg.as("service_role", { sub: ctx.job.requested_by ?? undefined }, async (tx) => {
      if (!stillThere) {
        await tx.query("insert into public.directory_datasets select * from jsonb_populate_record(null::public.directory_datasets, $1::jsonb) on conflict (id) do nothing", [
          JSON.stringify({ ...entry.dataset, status: "ready", error: null, file_path: null }),
        ]);
      }
      if (entry.meta)
        await tx.query("insert into public.data_dataset_meta select * from jsonb_populate_record(null::public.data_dataset_meta, $1::jsonb) on conflict (dataset_id) do nothing", [JSON.stringify(entry.meta)]);
    });
    if (existsSync(join(dir, "sources")) && !existsSync(sourceDir(store, entry.dataset_id))) {
      mkdirSync(join(store.root, "sources"), { recursive: true });
      cpSync(join(dir, "sources"), sourceDir(store, entry.dataset_id), { recursive: true });
    }
    const rejects = join(store.root, "rejects", `${entry.dataset_id}.csv`);
    if (existsSync(join(dir, "rejects.csv")) && !existsSync(rejects)) cpSync(join(dir, "rejects.csv"), rejects);
    await recordRun(db, {
      datasetId: entry.dataset_id,
      kind: "restore",
      jobId: ctx.job.id,
      rowsTotal: Number(entry.dataset.rows_read ?? 0),
      counts: { added: Number(ctx.result.people_back ?? 0), held_back: Number(ctx.result.people_held_back ?? 0) },
      importedBy: ctx.job.requested_by,
      startedAt: ctx.job.started_at,
    });
    await audit(pg, ctx.job.requested_by, "admin.data_dataset_restored", "directory_dataset", entry.dataset_id, { name: entry.name, trash_id: trashId, ...ctx.result });
    rmSync(dir, { recursive: true, force: true });
    const held = Number(ctx.result.people_held_back ?? 0);
    return `${entry.name} is back: ${short(Number(ctx.result.people_back ?? 0))} people${held ? `, ${short(held)} left out because they were erased or suppressed since` : ""}.`;
  });
}

/** data_empty_trash: removes entries past their 30 days (or all of them, Owners only). */
export function makeEmptyTrashTask(deps: TrashDeps) {
  return makeDataTask(deps, "data_empty_trash", async (ctx) => {
    const all = ctx.job.payload.all === true;
    const now = Date.now();
    const due = listTrash(deps.store).filter((e) => all || Date.parse(e.purge_after) <= now);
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
