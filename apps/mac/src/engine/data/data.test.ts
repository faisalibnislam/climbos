import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import { makeLocalDirectoryImport, type ImportTask } from "../directory/import";
import { openKit, type Kit } from "../directory/testkit";
import { handleRest, RestError } from "../local-supabase/rest";
import { loadSchema, type SchemaCache } from "../local-supabase/schema";
import { DirectoryModel } from "../directory/merged";
import { directoryRpc } from "../directory/rpc";
import { openLocalData, type LocalData } from "./index";
import { runHousekeeping } from "./housekeeping";
import { listTrash } from "./trash";
import { datasetSourceFiles } from "./runs";

// Admin › Data in the Mac app (docs/Plan.md 10.20), end to end on PGlite
// (every migration) and DuckDB: source rows kept at import, re-import by
// row hash (added, changed, removed), re-clean, the delete impact preview,
// trash + restore + expiry, suppression import/export, licence reminders and
// removal on expiry, retention, backup + restore, exports, erasure across
// layers, and the permission helper.

let kit: Kit;
let data: LocalData;
let model: DirectoryModel;
let overrides: Map<string, import("../local-supabase/rest").RpcOverride>;
let schema: SchemaCache;
let importTask: ImportTask;
let downloads: string;
let a: string; // dataset A
let b: string; // dataset B (shares people with A)
let member: string;
let teamAdmin: string;

const HEADERS = ["email", "name", "title"];
const csv = (name: string, lines: string[]) => {
  const f = join(kit.tmp, `${name}.csv`);
  writeFileSync(f, [HEADERS.join(","), ...lines].join("\n") + "\n");
  return f;
};

async function call(name: string, body: unknown = {}, sub = kit.admin): Promise<{ status: number; body: unknown }> {
  const all = new Map([...overrides, ...data.rpc]);
  try {
    return await handleRest(kit.pg, () => schema, { method: "POST", path: `rpc/${name}`, query: new URLSearchParams(), headers: {}, body, role: "authenticated", claims: { sub, email: "x@example.com" } }, all);
  } catch (e) {
    if (e instanceof RestError) return { status: e.status, body: { code: e.code, message: e.message } };
    throw e;
  }
}
async function rpc<T = Record<string, unknown>>(name: string, body: unknown = {}, sub = kit.admin): Promise<T> {
  const r = await call(name, body, sub);
  if (r.status >= 400) throw new Error(`${name}: ${JSON.stringify(r.body)}`);
  return r.body as T;
}
/** Runs a queued job to the end with the task for its kind. */
async function run(jobId: string) {
  const kind = (await kit.job(jobId)) && (await kit.pg.db.query<{ kind: string }>("select kind from public.directory_jobs where id = $1", [jobId])).rows[0]!.kind;
  const task = kind === "directory_delete" ? kit.deleteTask : kind === "directory_import" ? importTask : (data.tasks as Record<string, ImportTask>)[kind]!;
  await task({ directory_job_id: jobId }, kit.helpers());
  return kit.job(jobId);
}
/** Runs every queued directory job (oldest first), as the 'directory' queue does. */
async function drain() {
  for (;;) {
    const next = (await kit.pg.db.query<{ id: string }>("select id from public.directory_jobs where status = 'queued' order by created_at limit 1")).rows[0];
    if (!next) return;
    const j = await run(next.id);
    if (j.status === "queued") throw new Error(`job ${next.id} still queued: ${j.error}`);
  }
}
async function importCsv(name: string, file: string, source = "Test source") {
  const { job_id, dataset_id } = await rpc<{ job_id: string; dataset_id: string }>("climbos_directory_import_local", { name, path: file, mapping: guessDirectoryMapping(HEADERS), source });
  const j = await run(job_id);
  expect(j.status, String(j.error)).toBe("done");
  return dataset_id;
}
const people = (where = "true") => kit.parquet<{ id: number; email: string; title: string | null; dataset_ids: string[] }>(`select id, email, title, dataset_ids from $people where ${where} order by id`);

beforeAll(async () => {
  kit = await openKit();
  model = await DirectoryModel.open(kit.store, kit.pg.db);
  importTask = makeLocalDirectoryImport({ db: kit.pg.db, store: kit.store, storageRoot: join(kit.tmp, "storage"), log: { info: () => {}, warn: () => {} }, chunkBytes: 400, progressEveryMs: 10, freeBytes: () => 1e12, connections: kit.connections, model });
  overrides = directoryRpc({ pg: kit.pg, store: kit.store, model, connections: kit.connections }).rpc;
  downloads = join(kit.tmp, "Downloads");
  data = await openLocalData({
    pg: kit.pg,
    directory: { duck: kit.duck, store: kit.store, model, rpc: overrides, importTask, deleteTask: kit.deleteTask, connections: kit.connections, tasks: {}, close: async () => {} },
    dataDir: kit.tmp,
    log: { info: () => {}, warn: () => {} },
    downloadsDir: downloads,
    reveal: () => {},
    deviceName: async () => "Studio Mac",
    progressEveryMs: 10,
    chunkBytes: 400,
    syncEveryMs: 0,
  });
  schema = await loadSchema(kit.pg.db);
  member = (await kit.pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('member@example.com', '{}') returning id")).rows[0]!.id;
  teamAdmin = (await kit.pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('admin@example.com', '{}') returning id")).rows[0]!.id;
  // Team roles: the kit's user is the Owner; one Admin and one Member.
  await kit.pg.db.query("insert into public.team_members (user_id, role, added_by) values ($1, 'admin', $3), ($2, 'member', $3)", [teamAdmin, member, kit.admin]);
  // A: 30 people (a0..a29); B: 10 of them (a0..a9) plus b0..b4.
  a = await importCsv("Dataset A", csv("a-v1", Array.from({ length: 30 }, (_, i) => `a${i}@data.io,A ${i},Engineer`)));
  b = await importCsv("Dataset B", csv("b-v1", [...Array.from({ length: 10 }, (_, i) => `a${i}@data.io,B ${i},`), ...Array.from({ length: 5 }, (_, i) => `b${i}@data.io,B only ${i},Sales`)]), "Other source");
}, 180_000);

afterAll(async () => {
  data?.close();
  await model?.stop().catch(() => {});
  await kit?.close();
});

describe("permissions", () => {
  it("lets the Owner and Admins in (team roles), keeps Members out, and keeps the Owner-only actions for the Owner", async () => {
    expect((await call("climbos_data_overview", {}, member)).status).toBe(403);
    expect((await call("climbos_data_imports", {}, member)).status).toBe(403);
    expect((await call("climbos_data_export", { format: "csv" }, member)).status).toBe(403);
    expect((await rpc<{ role: string }>("climbos_data_role", {}, member)).role).toBeNull();
    expect((await rpc<{ role: string }>("climbos_data_overview", {}, teamAdmin)).role).toBe("admin");
    expect((await call("climbos_data_empty_trash", {}, teamAdmin)).status).toBe(403);
    expect((await call("climbos_data_backup_restore", { backup_id: "2026-01-01T00-00-00-000Z" }, teamAdmin)).status).toBe(403);
    expect((await rpc<{ role: string }>("climbos_data_overview")).role).toBe("owner");
  });
});

describe("import history", () => {
  it("records each import with its file's fingerprint; its rows are the merged-records layer's source rows", async () => {
    expect(datasetSourceFiles(model, a).length).toBeGreaterThan(0);
    const list = await rpc<{ datasets: { id: string; has_source_rows: boolean; path: string; type: string; runs: unknown[] }[] }>("climbos_data_imports");
    expect(list.datasets.find((d) => d.id === a)).toMatchObject({ has_source_rows: true, type: "csv", path: join(kit.tmp, "a-v1.csv") });
    const run = (await kit.pg.db.query<{ version: number; fingerprint: string; counts: Record<string, number>; file_name: string; imported_by: string }>("select * from public.data_import_runs where dataset_id = $1", [a])).rows;
    expect(run).toHaveLength(1);
    expect(run[0]).toMatchObject({ version: 1, file_name: "a-v1.csv", imported_by: kit.admin, counts: { read: 30, added: 30 } });
    expect(run[0]!.fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("shows totals and health on the overview", async () => {
    const o = await rpc<{ totals: { people: number; imports: number; companies: number }; health: Record<string, number>; disk: { key: string; bytes: number }[] }>("climbos_data_overview");
    expect(o.totals).toMatchObject({ people: 35, imports: 2 });
    expect(o.health).toMatchObject({ people: 35, with_email: 35, with_work_email: 35, unverified: 35, stale: 0 });
    // Possible duplicates waiting for review come from the merged-records layer's matching.
    const open = (await kit.pg.db.query<{ n: number }>("select count(*)::int as n from public.directory_match_candidates where status = 'open' and record_type = 'person'")).rows[0]!.n;
    expect(o.health.duplicates).toBe(open);
    expect(o.disk.find((l) => l.key === "sources")!.bytes).toBeGreaterThan(0);
  });
});

describe("re-import by row hash", () => {
  it("does nothing when the file is unchanged", async () => {
    const { job_id } = await rpc<{ job_id: string }>("climbos_data_reimport", { dataset_id: a });
    const j = await run(job_id);
    expect(j.status).toBe("done");
    expect(j.progress.detail).toMatch(/No changes/);
    expect((await kit.pg.db.query("select 1 from public.data_import_runs where dataset_id = $1", [a])).rows).toHaveLength(1);
  });

  it("applies only added, changed and removed rows as the next version", async () => {
    const before = await people();
    const id5 = before.find((p) => p.email === "a5@data.io")!.id;
    const id20 = before.find((p) => p.email === "a20@data.io")!.id;
    // v2: a0 removed (also in B), a29 removed (only here), a20's title changed, two new people.
    const lines = Array.from({ length: 30 }, (_, i) => `a${i}@data.io,A ${i},${i === 20 ? "Director" : "Engineer"}`).filter((_, i) => i !== 0 && i !== 29);
    writeFileSync(join(kit.tmp, "a-v1.csv"), [HEADERS.join(","), ...lines, "new1@data.io,New 1,CTO", "new2@data.io,New 2,CFO"].join("\n") + "\n");
    const { job_id } = await rpc<{ job_id: string }>("climbos_data_reimport", { dataset_id: a });
    const seen = await kit.watching(job_id, async () => void (await run(job_id)));
    const j = await kit.job(job_id);
    expect(j.status, String(j.error)).toBe("done");
    expect(seen.some((p) => p.stage === "Reading rows" && typeof p.percent === "number")).toBe(true);
    expect(j.result).toMatchObject({ result: { rows_added: 2, rows_changed: 1, rows_removed: 2, rows_unchanged: 27, people_added: 2, people_removed: 1 } });
    const after = await people();
    expect(after).toHaveLength(36);
    expect(after.find((p) => p.email === "a29@data.io")).toBeUndefined();
    expect(after.find((p) => p.email === "a0@data.io")!.dataset_ids).toEqual([b]);
    const a20 = after.find((p) => p.email === "a20@data.io")!;
    expect(a20).toMatchObject({ id: id20, title: "Director" });
    expect(after.find((p) => p.email === "a5@data.io")!.id).toBe(id5);
    expect(after.filter((p) => p.email.startsWith("new")).map((p) => p.dataset_ids)).toEqual([[a], [a]]);
    const runs = (await kit.pg.db.query<{ version: number; kind: string; counts: Record<string, number> }>("select version, kind, counts from public.data_import_runs where dataset_id = $1 order by version", [a])).rows;
    expect(runs.map((r) => [r.version, r.kind])).toEqual([[1, "import"], [2, "reimport"]]);
    expect(runs[1]!.counts).toMatchObject({ rows_added: 2, rows_changed: 1, rows_removed: 2, unchanged: 27, added: 2, removed: 1 });
  });

  it("re-cleans a dataset from its stored rows, keeping everyone's id", async () => {
    const before = await people(`list_contains(dataset_ids, '${a}')`);
    const { job_id } = await rpc<{ job_id: string }>("climbos_data_reclean", { dataset_id: a });
    const j = await run(job_id);
    expect(j.status, String(j.error)).toBe("done");
    const after = await people(`list_contains(dataset_ids, '${a}')`);
    expect(after.map((p) => [p.id, p.email, p.title])).toEqual(before.map((p) => [p.id, p.email, p.title]));
    expect((await kit.pg.db.query<{ kind: string }>("select kind from public.data_import_runs where dataset_id = $1 order by version desc limit 1", [a])).rows[0]!.kind).toBe("reclean");
  });
});

describe("delete with impact preview, trash and restore", () => {
  let trashJob: string;

  it("previews who goes and who stays", async () => {
    expect(await rpc("climbos_data_delete_preview", { dataset_id: b })).toMatchObject({ name: "Dataset B", only_here: 6, shared: 9, trash_days: 30 });
  });

  it("moves a dataset to the trash, then the existing delete job removes it", async () => {
    const before = await people();
    ({ job_id: trashJob } = await rpc<{ job_id: string }>("climbos_data_trash_dataset", { dataset_id: b }));
    await drain();
    expect((await kit.job(trashJob)).status).toBe("done");
    expect((await kit.pg.db.query("select 1 from public.directory_datasets where id = $1", [b])).rows).toHaveLength(0);
    const after = await people();
    expect(after).toHaveLength(before.length - 6);
    expect(after.every((p) => !p.dataset_ids.includes(b))).toBe(true);
    const t = listTrash(kit.store);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ dataset_id: b, name: "Dataset B", people: 15, rows: 15, only_here: 6, shared: 9, status: "trashed" });
  });

  it("restores it with the same ids, leaving out people erased since", async () => {
    const before = await people();
    // b1 is erased while B is in the trash: it must not come back.
    const er = await rpc<{ layers: Record<string, number> }>("climbos_data_erase", { email: "b1@data.io", requested_by: "b1 by email", requested_at: "2026-11-29" });
    expect(er.layers.trash).toBeGreaterThan(0);
    const { job_id } = await rpc<{ job_id: string }>("climbos_data_restore", { trash_id: listTrash(kit.store)[0]!.id });
    const j = await run(job_id);
    expect(j.status, String(j.error)).toBe("done");
    expect((await kit.pg.db.query("select name from public.directory_datasets where id = $1", [b])).rows).toEqual([{ name: "Dataset B" }]);
    const after = await people();
    expect(after).toHaveLength(before.length + 5);
    expect(after.find((p) => p.email === "b1@data.io")).toBeUndefined();
    expect(after.find((p) => p.email === "a5@data.io")!.dataset_ids.sort()).toEqual([a, b].sort());
    expect(listTrash(kit.store)).toHaveLength(0);
    expect(datasetSourceFiles(model, b).length).toBeGreaterThan(0);
  });

  it("drops what undoing a merge needed once its 30 days are over, keeping the merge log entry", async () => {
    const ws = (await kit.pg.db.query<{ id: string }>("insert into public.workspaces (name, slug, created_by) values ('Undo', 'undo-hk', (select id from auth.users limit 1)) returning id")).rows[0]!.id;
    const log = (
      await kit.pg.db.query<{ id: string }>(
        "insert into public.merge_log (workspace_id, kind, keep_id, keep_name, merged_ids, snapshot, merged_at, undo_until) values ($1, 'companies', gen_random_uuid(), 'Kept', array[gen_random_uuid()], '{}'::jsonb, now() - interval '31 days', now() - interval '1 day') returning id",
        [ws],
      )
    ).rows[0]!.id;
    // A Directory bulk merge 31 days old: its item list goes too.
    const job = (await kit.pg.db.query<{ id: string }>("insert into public.directory_jobs (kind, status, created_at) values ('directory_bulk_decide', 'done', now() - interval '31 days') returning id")).rows[0]!.id;
    await kit.pg.db.query("insert into climbos_local.directory_bulk_items (job_id, candidate_id, outcome) values ($1, gen_random_uuid(), 'merged')", [job]);
    await runHousekeeping({ pg: kit.pg, store: kit.store, dataDir: kit.tmp });
    expect((await kit.pg.db.query("select keep_name, snapshot from public.merge_log where id = $1", [log])).rows).toEqual([{ keep_name: "Kept", snapshot: null }]);
    expect((await kit.pg.db.query("select 1 from climbos_local.directory_bulk_items where job_id = $1", [job])).rows).toEqual([]);
    await kit.pg.db.query("delete from public.directory_jobs where id = $1", [job]);
  });

  it("empties trash entries after 30 days", async () => {
    const extra = await importCsv("Dataset C", csv("c", ["c0@data.io,C 0,", "c1@data.io,C 1,"]));
    await rpc("climbos_data_trash_dataset", { dataset_id: extra });
    await drain();
    const entry = listTrash(kit.store)[0]!;
    // Not due yet: housekeeping leaves it.
    expect(await runHousekeeping({ pg: kit.pg, store: kit.store, dataDir: kit.tmp, now: () => new Date(Date.now()) })).not.toContain("data_empty_trash");
    const later = new Date(Date.parse(entry.purge_after) + 1000);
    expect(await runHousekeeping({ pg: kit.pg, store: kit.store, dataDir: kit.tmp, now: () => later })).toContain("data_empty_trash");
    // The job checks the real clock: move the entry's date back instead of waiting 30 days.
    const f = join(kit.store.root, "trash", entry.id, "entry.json");
    writeFileSync(f, JSON.stringify({ ...entry, purge_after: new Date(Date.now() - 1000).toISOString() }));
    await drain();
    expect(listTrash(kit.store)).toHaveLength(0);
  });
});

describe("privacy", () => {
  it("imports, lists and exports the suppression list, and removes with a reason", async () => {
    const r = await rpc<{ added: number; already: number; invalid: number }>("climbos_data_suppression_import", { text: "email\nOne@Spam.io\none@spam.io\nbad value\nspam-domain.com\n" });
    expect(r).toEqual({ added: 2, already: 0, invalid: 2 });
    const list = await rpc<{ total: number; rows: { value: string; source: string }[] }>("climbos_data_suppressions", { q: "spam" });
    expect(list.rows.map((x) => x.value).sort()).toEqual(["one@spam.io", "spam-domain.com"]);
    const out = await rpc<{ path: string; rows: number }>("climbos_data_suppression_export");
    expect(out.path.startsWith(downloads)).toBe(true);
    expect(readFileSync(out.path, "utf8")).toMatch(/one@spam\.io/);
    expect((await call("climbos_data_suppression_remove", { value: "spam-domain.com" })).status).toBe(400);
    await rpc("climbos_data_suppression_remove", { value: "spam-domain.com", reason: "Added by mistake" });
    const audit = await rpc<{ action: string; details: Record<string, unknown> }[]>("climbos_data_audit", { q: "suppression" });
    expect(audit.find((x) => x.action === "admin.platform_suppression_removed")!.details).toMatchObject({ reason: "Added by mistake" });
  });

  it("logs erasures with proof counts per layer", async () => {
    const log = await rpc<{ email_masked: string; requested_by: string; removed: Record<string, number> }[]>("climbos_data_erasures");
    expect(log[0]).toMatchObject({ email_masked: "b•••@data.io", requested_by: "b1 by email" });
    expect(Object.keys(log[0]!.removed).sort()).toEqual(["backups", "change_rows", "database_copies", "directory", "exports", "rejects", "source_rows", "trash"]);
    // The existing Admin › Directory erase goes through the same wrapper.
    const r = await rpc<{ layers: Record<string, number> }>("admin_directory_erase", { email_in: "a3@data.io" });
    expect(r.layers.directory).toBe(1);
    expect(r.layers.source_rows).toBeGreaterThanOrEqual(2);
    expect((await rpc<unknown[]>("climbos_data_erasures")).length).toBe(2);
  });

  it("reminds Owners and Admins 14 days before a licence ends, and removes the data when it ends", async () => {
    const ws = (await kit.pg.db.query<{ id: string }>("insert into public.workspaces (name, slug, created_by) values ('Team', 'team', $1) returning id", [kit.admin])).rows[0]!.id;
    await kit.pg.db.query("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')", [ws, kit.admin]);
    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    await rpc("climbos_data_licence_save", { source: "Other source", licence: "Paid list, 1 year", ends_on: soon, remove_on_expiry: true });
    await runHousekeeping({ pg: kit.pg, store: kit.store, dataDir: kit.tmp });
    const n = (await kit.pg.db.query<{ title: string; link: string }>("select title, link from public.notifications where user_id = $1 and kind = 'data_licence'", [kit.admin])).rows;
    expect(n).toHaveLength(1);
    expect(n[0]!.title).toMatch(/Other source ends in 10 days/);
    // One each for the Owner and the Admin (not the Member), and only once.
    const who = async () => (await kit.pg.db.query<{ user_id: string }>("select user_id from public.notifications where kind = 'data_licence' order by user_id")).rows.map((r) => r.user_id);
    expect(await who()).toEqual([kit.admin, teamAdmin].sort());
    await runHousekeeping({ pg: kit.pg, store: kit.store, dataDir: kit.tmp });
    expect(await who()).toEqual([kit.admin, teamAdmin].sort());
    const lic = await rpc<{ source: string; days_left: number; datasets: number }[]>("climbos_data_licences");
    expect(lic.find((l) => l.source === "Other source")).toMatchObject({ days_left: 10, datasets: 1 });
    // Ten days on, the licence has ended: B is deleted.
    const queued = await runHousekeeping({ pg: kit.pg, store: kit.store, dataDir: kit.tmp, now: () => new Date(Date.now() + 11 * 86_400_000) });
    expect(queued).toContain("data_licence_remove");
    await drain();
    expect((await kit.pg.db.query("select 1 from public.directory_datasets where source = 'Other source'")).rows).toHaveLength(0);
    expect((await kit.pg.db.query<{ expired_at: string | null }>("select expired_at from public.data_licences where source = 'Other source'")).rows[0]!.expired_at).not.toBeNull();
  });

  it("applies retention to old rejects files and old job logs", async () => {
    await rpc("climbos_data_retention_save", { rejects_days: 30, job_logs_days: 60 });
    const rej = join(kit.store.root, "rejects", "old.csv");
    writeFileSync(rej, "row,reason\n");
    const old = new Date(Date.now() - 40 * 86_400_000);
    utimesSync(rej, old, old);
    const keep = join(kit.store.root, "rejects", "new.csv");
    writeFileSync(keep, "row,reason\n");
    await kit.pg.db.query("insert into public.directory_jobs (kind, status, payload, finished_at) values ('data_compact', 'done', '{}', now() - interval '90 days')");
    const { job_id } = await rpc<{ job_id: string }>("climbos_data_retention_run");
    const j = await run(job_id);
    expect(j.status).toBe("done");
    expect(existsSync(rej)).toBe(false);
    expect(existsSync(keep)).toBe(true);
    expect(j.result).toMatchObject({ result: { rejects_files: 1, job_logs: 1 } });
  });
});

describe("backups and exports", () => {
  it("takes a snapshot and restores the whole directory and one dataset to it", async () => {
    // Housekeeping may have taken nightly snapshots already; only the last 2 are kept.
    await rpc("climbos_data_backup_settings", { keep: 2 });
    const { job_id } = await rpc<{ job_id: string }>("climbos_data_backup_now");
    expect((await run(job_id)).status).toBe("done");
    const list = await rpc<{ backups: { id: string; kind: string; directory: { totals: { people: number } }; tables: Record<string, number> }[] }>("climbos_data_backups");
    expect(list.backups.length).toBeLessThanOrEqual(2);
    expect(list.backups[0]!.kind).toBe("manual");
    const snap = list.backups[0]!;
    const atSnap = await people();
    expect(snap.directory.totals.people).toBe(atSnap.length);
    expect(snap.tables.directory_datasets).toBe(1);
    // Afterwards: a new dataset arrives and A changes.
    const d = await importCsv("Dataset D", csv("d", ["d0@data.io,D 0,", "a5@data.io,A 5 in D,"]));
    writeFileSync(join(kit.tmp, "a-v1.csv"), [HEADERS.join(","), "a1@data.io,A 1,Engineer"].join("\n") + "\n");
    await run((await rpc<{ job_id: string }>("climbos_data_reimport", { dataset_id: a })).job_id);
    expect((await people(`list_contains(dataset_ids, '${a}')`)).length).toBe(1);
    // One dataset back: A as it was, D untouched.
    const pv = await rpc<{ dataset: { people_now: number; people_then: number }; datasets_removed: string[] }>("climbos_data_backup_preview", { backup_id: snap.id, dataset_id: a });
    expect(pv.dataset).toMatchObject({ people_now: 1, people_then: atSnap.filter((p) => p.dataset_ids.includes(a)).length });
    expect(pv.datasets_removed).toEqual(["Dataset D"]);
    expect((await run((await rpc<{ job_id: string }>("climbos_data_backup_restore", { backup_id: snap.id, dataset_id: a })).job_id)).status).toBe("done");
    expect((await people(`list_contains(dataset_ids, '${a}')`)).length).toBe(atSnap.filter((p) => p.dataset_ids.includes(a)).length);
    expect((await people(`list_contains(dataset_ids, '${d}')`)).length).toBe(2);
    // The whole directory back: D goes.
    expect((await run((await rpc<{ job_id: string }>("climbos_data_backup_restore", { backup_id: snap.id })).job_id)).status).toBe("done");
    const after = await people();
    expect(after.map((p) => p.id)).toEqual(atSnap.map((p) => p.id));
    expect((await kit.pg.db.query("select name from public.directory_datasets order by name")).rows).toEqual([{ name: "Dataset A" }]);
  });

  it("exports filtered people to CSV and Parquet as a job, never the suppressed, and logs it", async () => {
    await rpc("climbos_data_suppression_add", { value: "a7@data.io", reason: "Asked not to be contacted" });
    const { job_id } = await rpc<{ job_id: string }>("climbos_data_export", { filters: { dataset_id: a, has_email: true }, format: "csv", name: "Dataset A people" });
    const j = await run(job_id);
    expect(j.status, String(j.error)).toBe("done");
    const path = (j.result as { result: { path: string; people: number } }).result.path;
    const text = readFileSync(path, "utf8");
    const expected = (await people(`list_contains(dataset_ids, '${a}')`)).filter((p) => p.email !== "a7@data.io").length;
    expect(text.trim().split("\n")).toHaveLength(expected + 1);
    expect(text).not.toMatch(/a7@data\.io/);
    const pq = await run((await rpc<{ job_id: string }>("climbos_data_export", { filters: { countries: ["US"] }, format: "parquet", name: "US" })).job_id);
    expect(pq.status).toBe("done");
    const saved = await rpc<{ path: string }>("climbos_data_save_file", { kind: "export", file: path.split("/").pop() });
    expect(existsSync(saved.path)).toBe(true);
    const audit = await rpc<{ action: string; details: Record<string, unknown> }[]>("climbos_data_audit", { q: "export" });
    expect(audit.find((x) => x.action === "admin.data_exported" && x.details.format === "csv")!.details).toMatchObject({ format: "csv", people: expected, filters: { dataset_id: a, has_email: true } });
  });
});

describe("storage", () => {
  const old = (p: string) => {
    const t = new Date(Date.now() - 60 * 60_000);
    utimesSync(p, t, t);
  };
  const stage = (job: string, bytes = 1000) => {
    const dir = join(kit.store.root, "imports", job);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "stage-000000.parquet"), "x".repeat(bytes));
    old(dir);
    return dir;
  };

  it("shows disk per layer, compacts and clears temporary files", async () => {
    stage("00000000-0000-0000-0000-000000000000");
    const s = await rpc<{ layers: { key: string; bytes: number }[]; devices: { name: string; this_device: boolean }[] }>("climbos_data_storage");
    expect(s.layers.map((l) => l.key)).toEqual(["directory", "sources", "indexes", "companies", "staging", "trash", "backups", "rejects", "exports", "database"]);
    expect(s.devices).toEqual([expect.objectContaining({ name: "Studio Mac", this_device: true })]);
    const before = await people();
    expect((await run((await rpc<{ job_id: string }>("climbos_data_compact")).job_id)).status).toBe("done");
    expect((await people()).map((p) => p.id)).toEqual(before.map((p) => p.id));
    const c = await run((await rpc<{ job_id: string }>("climbos_data_clear_temp")).job_id);
    expect(c.status).toBe("done");
    expect(readdirSync(join(kit.store.root, "imports"))).not.toContain("00000000-0000-0000-0000-000000000000");
    expect(Number((c.result as { result: { bytes: number } }).result.bytes)).toBeGreaterThanOrEqual(1000);
  });

  type Disk = {
    total: number;
    free: number | null;
    categories: Record<string, number>;
    datasets: { id: string; bytes: number; people: number; search: number; shared: number; rejects: number; leftovers: number; share: number }[];
    leftovers: { kind: string; bytes: number; job_id: string | null; dataset_id: string | null }[];
    leftover_bytes: number;
  };

  let c1: string;
  let d1: string;

  it("measures the Directory: the categories and the datasets both add up to the total, people in two datasets split between them", async () => {
    // C: 6 people; D: 3 of them and 2 of its own. C weighs 3 + 3/2, D 2 + 3/2.
    c1 = await importCsv("Disk C", csv("disk-c", Array.from({ length: 6 }, (_, i) => `c${i}@disk.io,C ${i},Engineer`)));
    d1 = await importCsv("Disk D", csv("disk-d", [...Array.from({ length: 3 }, (_, i) => `c${i}@disk.io,C ${i},`), "d0@disk.io,D 0,Sales", "d1@disk.io,D 1,Sales"]));
    const d = await rpc<Disk>("climbos_directory_disk", { refresh: true });
    expect(d.total).toBeGreaterThan(0);
    expect(Object.values(d.categories).reduce((x, y) => x + y, 0)).toBe(d.total);
    expect(d.datasets.reduce((x, y) => x + y.bytes, 0)).toBe(d.total);
    for (const ds of d.datasets) expect(ds.people + ds.search + ds.shared + ds.rejects + ds.leftovers).toBe(ds.bytes);
    expect(d.free).toBeGreaterThan(0);
    const share = (id: string) => d.datasets.find((x) => x.id === id)!.share;
    expect(share(c1) / share(d1)).toBeCloseTo(4.5 / 3.5, 5);
  });

  it("finds leftovers of failed and stopped imports but never a running import's files, and Clean up removes only those", async () => {
    const running = (await kit.pg.db.query<{ id: string }>("insert into public.directory_jobs (kind, dataset_id, status, payload) values ('directory_import', $1, 'running', '{}') returning id::text", [c1])).rows[0]!.id;
    const failed = (await kit.pg.db.query<{ id: string }>("insert into public.directory_jobs (kind, dataset_id, status, payload, finished_at) values ('directory_import', $1, 'failed', '{}', now()) returning id::text", [d1])).rows[0]!.id;
    const live = stage(running, 2000);
    stage(failed, 3000);
    const d = await rpc<Disk>("climbos_directory_disk", { refresh: true });
    expect(d.leftovers.map((l) => l.job_id)).toContain(failed);
    expect(d.leftovers.map((l) => l.job_id)).not.toContain(running);
    expect(d.leftovers.find((l) => l.job_id === failed)).toMatchObject({ kind: "import", dataset_id: d1, bytes: 3000 });
    expect(d.datasets.find((x) => x.id === d1)!.leftovers).toBe(3000);
    // While a job runs, old people versions and work files aren't leftovers yet (that job may be writing them).
    const version = join(kit.store.root, "people", "v999");
    mkdirSync(version, { recursive: true });
    writeFileSync(join(version, "part.parquet"), "x".repeat(500));
    old(version);
    expect((await rpc<Disk>("climbos_directory_disk", { refresh: true })).leftovers.map((l) => l.kind)).not.toContain("version");

    const c = await run((await rpc<{ job_id: string }>("climbos_data_clear_temp")).job_id);
    expect(c.status).toBe("done");
    expect(existsSync(live)).toBe(true);
    expect(readdirSync(join(kit.store.root, "imports"))).not.toContain(failed);
    expect(existsSync(version)).toBe(true);

    await kit.pg.db.query("update public.directory_jobs set status = 'failed', finished_at = now() where id = $1", [running]);
    const after = await rpc<Disk>("climbos_directory_disk", { refresh: true });
    expect(after.leftovers.map((l) => l.kind).sort()).toEqual(["import", "version"]);
    expect((await run((await rpc<{ job_id: string }>("climbos_data_clear_temp")).job_id)).status).toBe("done");
    expect(existsSync(live)).toBe(false);
    expect(existsSync(version)).toBe(false);
    expect((await rpc<Disk>("climbos_directory_disk", { refresh: true })).leftover_bytes).toBe(0);
  });

  it("removes a dataset's rejected rows file", async () => {
    const ds = await importCsv("With rejects", csv("rejects", ["ok@data.io,Ok Row,", "not-an-email,Bad Row,"]));
    const file = join(kit.store.root, "rejects", `${ds}.csv`);
    expect(existsSync(file)).toBe(true);
    const r = await rpc<{ removed: boolean; bytes: number }>("climbos_directory_remove_rejects", { dataset_id: ds });
    expect(r.removed).toBe(true);
    expect(r.bytes).toBeGreaterThan(0);
    expect(existsSync(file)).toBe(false);
    expect((await rpc<Disk>("climbos_directory_disk", { refresh: true })).datasets.find((x) => x.id === ds)!.rejects).toBe(0);
  });

  it("compaction gives space back with the same people, refuses while an import runs, and starts again after a quit", async () => {
    // Space to give back: an erased person waits in the files, and the deltas stack up.
    await rpc("admin_directory_erase", { email_in: "c5@disk.io" });
    const c0 = (await people("email = 'c0@disk.io'"))[0]!;
    await rpc("climbos_directory_edit", { id: c0.id, field: "title", value: "Chief Compactor" });
    await model.applyPending();
    expect(kit.store.manifest.delta?.length).toBeGreaterThan(0);
    const before = (await people()).filter((p) => p.email !== "c5@disk.io");
    expect(before.find((p) => p.id === c0.id)!.title).toBe("Chief Compactor");

    const busy = (await kit.pg.db.query<{ id: string }>("insert into public.directory_jobs (kind, dataset_id, status, payload) values ('directory_import', $1, 'running', '{}') returning id::text", [c1])).rows[0]!.id;
    const refused = await call("climbos_data_compact");
    expect(refused.status).toBe(400);
    expect((refused.body as { message: string }).message).toBe("An import is running. Compact the Directory when it has finished.");
    await kit.pg.db.query("update public.directory_jobs set status = 'failed', finished_at = now() where id = $1", [busy]);

    const { job_id } = await rpc<{ job_id: string }>("climbos_data_compact");
    // climbOS quits while it waits: the job stays to run again, then finishes.
    const quit = new AbortController();
    quit.abort();
    await expect(data.tasks.data_compact({ directory_job_id: job_id }, kit.helpers(quit.signal))).rejects.toThrow(/Paused/);
    expect((await kit.job(job_id)).status).not.toBe("done");
    const j = await run(job_id);
    expect(j.status).toBe("done");
    const res = (j.result as { result: { bytes_before: number; bytes_after: number } }).result;
    expect(res.bytes_after).toBeLessThan(res.bytes_before);
    expect(await people()).toEqual(before);
    expect(kit.store.manifest.delta ?? []).toEqual([]);
  });
});
