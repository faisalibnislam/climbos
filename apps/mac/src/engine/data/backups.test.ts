import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { handleRest, RestError, type RestRequest, type RpcOverride } from "../local-supabase/rest";
import { loadSchema, type SchemaCache } from "../local-supabase/schema";
import { makeLocalDirectoryDelete } from "../directory/delete-job";
import { findLeftovers, measureDisk } from "../directory/disk";
import { openDuck, rows, type Duck } from "../directory/duck";
import { makeLocalDirectoryImport, type ImportTask } from "../directory/import";
import { LOCAL_DIRECTORY_SQL } from "../directory/index";
import { DirectoryModel, NOT_KEPT_FILE } from "../directory/merged";
import { directoryRpc } from "../directory/rpc";
import { DirectoryStore } from "../directory/store";
import { WorkingSpace } from "../directory/working-space";
import { DRIVE_FOLDER, durableFiles, macBackupRoot, readSnapshotFiles, roomChecker, verifyFiles } from "./backup-files";
import { listBackups, readTestResult, type BackupManifest } from "./backups";
import { runHousekeeping } from "./housekeeping";
import { openLocalData, type LocalData } from "./index";

// Backups of the whole Directory (the owner, 2026-12-02: "we need to fix it"): a very large dataset imported without
// its source rows comes back with a restore, counts and searches identical; the second backup copies only new files
// and pruning keeps shared ones; a damaged file is caught; the working space drive with its fallback to the Mac; the
// 10 GB floor; the weekly test restore and its alert; and the disk card's accounting.

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");

let tmp: string;
let pg: LocalPg;
let schema: SchemaCache;
let duck: Duck;
let store: DirectoryStore;
let model: DirectoryModel;
let ws: WorkingSpace;
let rpcs: Map<string, RpcOverride>;
let data: LocalData;
let admin: string;
let workspace: string;
let importTask: ImportTask;
let drive: string;
let n = 0;
const notified: { title: string; body: string }[] = [];
/** Free space each test pretends a disk has (by folder prefix); the real free space otherwise. */
const fakeFree = new Map<string, number>();
let busyReason: string | null = null;

const freeFor = (dir: string) => {
  for (const [prefix, bytes] of fakeFree) if (dir.startsWith(prefix)) return bytes;
  return 1e13;
};

const req = (path: string, body?: unknown): RestRequest => ({ method: "POST", path, query: new URLSearchParams(), headers: {}, body, role: "authenticated", claims: { sub: admin, email: "owner@example.com" } });
async function call(name: string, body: unknown = {}) {
  try {
    return await handleRest(pg, () => schema, req(`rpc/${name}`, body), new Map([...rpcs, ...data.rpc]));
  } catch (e) {
    if (e instanceof RestError) return { status: e.status, body: { message: e.message } };
    throw e;
  }
}
async function rpc<T = Record<string, unknown>>(name: string, body: unknown = {}): Promise<T> {
  const r = await call(name, body);
  if (r.status >= 400) throw new Error(`${name}: ${JSON.stringify(r.body)}`);
  return r.body as T;
}
type JobRow = { kind: string; status: string; error: string | null; result: { detail?: string; result?: Record<string, unknown> } | null; progress: Record<string, unknown> };
const job = async (id: string) => (await pg.db.query<JobRow>("select kind, status, error, result, progress from public.directory_jobs where id = $1", [id])).rows[0]!;
const helpers = { job: { attempts: 1, max_attempts: 1 } };
async function run(id: string): Promise<JobRow> {
  const { kind } = await job(id);
  const task =
    kind === "directory_import" ? importTask : kind === "directory_delete" ? makeLocalDirectoryDelete({ pg, store, log: { info: () => {}, warn: () => {} } }) : (data.tasks as Record<string, ImportTask>)[kind]!;
  await duck.heavy(() => task({ directory_job_id: id }, helpers));
  return job(id);
}
async function backup(): Promise<{ row: JobRow; m: BackupManifest }> {
  const { job_id } = await rpc<{ job_id: string }>("climbos_data_backup_now");
  const row = await run(job_id);
  expect(row.status, String(row.error)).toBe("done");
  return { row, m: listBackups(tmp, store.root)[0]! };
}
async function importLines(name: string, lines: string[]): Promise<string> {
  const f = join(tmp, `in-${++n}.csv`);
  writeFileSync(f, lines.join("\n"));
  const pv = await rpc<{ headers: string[] }>("climbos_directory_preview", { path: f });
  const r = await rpc<{ job_id: string; dataset_id: string }>("climbos_directory_import_local", { name, path: f, mapping: guessDirectoryMapping(pv.headers), keep_blocked: true });
  const j = await run(r.job_id);
  expect(j.status, String(j.error)).toBe("done");
  return r.dataset_id;
}
const q = async <T = Record<string, unknown>>(sql: string) => {
  const c = await model.connect();
  try {
    return await rows<T>(c, sql.replaceAll("$people", store.visibleSql()));
  } finally {
    c.closeSync();
  }
};
type Person = { id: number; email: string; full_name: string; title: string | null; phone: string | null; dataset_ids: string[] };
const everyone = () => q<Person>("select id, email, full_name, title, phone, list_sort(dataset_ids) as dataset_ids from $people order by id");
const search = async (body: Record<string, unknown>) => {
  const r = await rpc<{ total: number; people: { full_name: string; email_masked?: string }[] }>("climbos_directory_search", { ws: workspace, limit: 100, ...body });
  return { total: r.total, names: r.people.map((p) => p.full_name).sort() };
};
const datasetsNow = async () => (await pg.db.query<{ name: string }>("select name from public.directory_datasets order by name")).rows.map((r) => r.name);

let small: string; // kept source rows
let big: string; // very large: source rows not kept

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "dir-backups-"));
  pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('owner@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  const owner = await pg.db.query("select 1 from public.team_members where user_id = $1", [admin]);
  if (!owner.rows.length) await pg.db.query("insert into public.team_members (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  duck = await openDuck({ tempDir: join(tmp, "directory", "tmp"), threads: 2, memoryLimit: "1GB", watchDirs: [join(tmp, "directory")] });
  store = new DirectoryStore(join(tmp, "directory"), duck);
  model = await DirectoryModel.open(store, pg.db);
  ws = new WorkingSpace(store.root);
  schema = await loadSchema(pg.db);
  rpcs = directoryRpc({ pg, store, model, workingSpace: ws }).rpc;
  // "Very large" from 4 rows here (HUGE_IMPORT_ROWS, 10M, in the app): no source rows kept.
  importTask = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(tmp, "storage"), log: { info: () => {}, warn: () => {} }, progressEveryMs: 10, freeBytes: () => 1e12, model, workingSpace: ws, huge: { rows: 4, bytes: 1e12 } });
  data = await openLocalData({
    pg,
    directory: { duck, store, model, rpc: rpcs, importTask, deleteTask: makeLocalDirectoryDelete({ pg, store, log: { info: () => {}, warn: () => {} } }), connections: undefined as never, tasks: {}, close: async () => {} },
    dataDir: tmp,
    log: { info: () => {}, warn: () => {} },
    progressEveryMs: 10,
    syncEveryMs: 0,
    notify: async (x) => void notified.push(x),
    mayRunBackground: async () => busyReason,
    freeBytes: freeFor,
  });
  workspace = (await handleRest(pg, () => schema, req("rpc/create_workspace", { ws_name: "Team", ws_slug: "team" }))).body as string;
  drive = join(tmp, "drive");
  mkdirSync(drive, { recursive: true });
  ws.set(drive);
  small = await importLines("Small list", ["Email,Name,Title,Company,Domain,City,Country", "ann@acme.com,Ann Ode,CTO,Acme,acme.com,Austin,US", "bo@acme.com,Bo Ray,VP Sales,Acme,acme.com,Austin,US", "kim.lo@huge.com,Kim Lo,,Huge,huge.com,Austin,US"]);
  big = await importLines("Huge list", [
    "Email,Name,Title,Company,Domain,Phone,City,Country",
    "kim.lo@huge.com,Kim Lo,CEO,Huge,huge.com,+1 512 555 0101,Austin,US",
    "ray.mo@huge.com,Ray Mo,CTO,Huge,huge.com,,Austin,US",
    "lee.vu@huge.com,Lee Vu,COO,Huge,huge.com,,Austin,US",
    "sam.ok@huge.com,Sam Ok,CFO,Huge,huge.com,,Austin,US",
    "ann@acme.com,Ann Ode,Chief Technology Officer,Acme,acme.com,+1 512 555 0199,Austin,US",
    "zed.qi@huge.com,Zed Qi,Engineer,Huge,huge.com,,Austin,US",
  ]);
}, 180_000);

afterAll(async () => {
  data?.close();
  await model?.stop().catch(() => {});
  await store?.settled();
  duck?.close();
  await pg?.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("a backup restores every dataset", () => {
  let snap: BackupManifest;
  let before: Person[];
  let searches: Record<string, { total: number; names: string[] }>;

  it("holds the whole Directory on the working space drive, with the very large dataset marked", async () => {
    expect(existsSync(join(store.root, "source", `ds=${big}`, NOT_KEPT_FILE))).toBe(true);
    before = await everyone();
    expect(before.length).toBe(7);
    searches = { all: await search({}), huge: await search({ q: "huge" }), cto: await search({ q: "cto" }) };
    expect(searches.huge!.total).toBeGreaterThan(0);
    const { row, m } = await backup();
    snap = m;
    expect(m.format).toBe(2);
    expect(m.location).toMatchObject({ kind: "drive", root: join(drive, DRIVE_FOLDER) });
    expect(row.result?.detail).toMatch(/Snapshot of 7 people, 2 datasets \(1 very large, without source rows\) and 8 tables on the working space drive/);
    expect(row.result?.detail).toMatch(/Keeping the last 7/);
    expect(m.datasets.find((d) => d.id === big)).toMatchObject({ name: "Huge list", source_rows_kept: false, people: 6 });
    expect(m.datasets.find((d) => d.id === small)).toMatchObject({ source_rows_kept: true, people: 3 });
    expect(m.counts).toMatchObject({ people: 7, per_dataset: { [big]: 6, [small]: 3 } });
    expect(m.sample!.length).toBe(7);
    // Merged people, source rows (with the not-kept mark), indexes, the search table: all in it, every one checksummed.
    const files = readSnapshotFiles(m.location!.root, m.id)!;
    const paths = files.files.map((f) => f.path);
    expect(paths).toContain("manifest.json");
    expect(paths.some((p) => p.startsWith(`${store.manifest.people}/`))).toBe(true);
    expect(paths).toContain(`source/ds=${big}/${NOT_KEPT_FILE}`);
    expect(paths.some((p) => p.startsWith("index/"))).toBe(true);
    expect(paths.some((p) => p.startsWith("search/"))).toBe(true);
    expect(paths.some((p) => p.startsWith("tmp/") || p.startsWith("imports/") || p.includes(".schema"))).toBe(false);
    expect(files.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256))).toBe(true);
    expect(Object.keys(files.tables)).toContain("directory_applied");
    expect(await verifyFiles(m.location!.root, files, m.id)).toEqual([]);
    // Nothing of the backup stays in the Directory's folder or on the Mac.
    expect(readdirSync(join(store.root, "tmp")).filter((x) => x.startsWith("backup-"))).toEqual([]);
    expect(existsSync(join(macBackupRoot(tmp), m.id))).toBe(false);
  }, 120_000);

  it("brings the very large dataset back with a whole restore: counts and searches identical", async () => {
    // Afterwards the very large dataset is deleted and another arrives.
    const del = await rpc<{ job_id: string }>("admin_directory_delete_dataset", { dataset_in: big });
    expect((await run(del.job_id)).status).toBe("done");
    await importLines("Later list", ["Email,Name,Title", "new.one@later.com,New One,Analyst"]);
    expect((await everyone()).some((p) => p.email === "ray.mo@huge.com")).toBe(false);
    // One dataset alone can't come back without its source rows: the preview says why, the restore refuses.
    const one = await call("climbos_data_backup_preview", { backup_id: snap.id, dataset_id: big });
    expect(one.status).toBe(400);
    expect(JSON.stringify(one.body)).toMatch(/kept no source rows .*Restore the whole directory/);
    expect((await call("climbos_data_backup_restore", { backup_id: snap.id, dataset_id: big })).status).toBe(400);
    const pv = await rpc<{ not_kept: string[]; datasets_back: string[]; datasets_removed: string[] }>("climbos_data_backup_preview", { backup_id: snap.id });
    expect(pv).toMatchObject({ not_kept: ["Huge list"], datasets_back: ["Huge list"], datasets_removed: ["Later list"] });
    const { job_id } = await rpc<{ job_id: string }>("climbos_data_backup_restore", { backup_id: snap.id });
    const r = await run(job_id);
    expect(r.status, String(r.error)).toBe("done");
    expect(r.result?.detail).toMatch(/Every dataset came back \(2, 1 of them very large, without source rows\)/);
    expect(await everyone()).toEqual(before);
    expect(store.manifest.totals.people).toBe(7);
    expect(await datasetsNow()).toEqual(["Huge list", "Small list"]);
    expect(existsSync(join(store.root, "source", `ds=${big}`, NOT_KEPT_FILE))).toBe(true);
    expect({ all: await search({}), huge: await search({ q: "huge" }), cto: await search({ q: "cto" }) }).toEqual(searches);
    // The restore's own copies are gone, and the Directory carries on: a rebuild keeps the very large dataset's people.
    expect(readdirSync(store.root).filter((x) => x.startsWith("restore-aside-"))).toEqual([]);
    await model.rebuild({ onProgress: () => {} });
    expect(await everyone()).toEqual(before);
  }, 180_000);

  it("keeps people erased or suppressed since out of the restored files", async () => {
    // An erasure scrubs the backup too (with its checksums and counts brought up to date).
    const r0 = await rpc<{ layers: Record<string, number> }>("admin_directory_erase", { email_in: "zed.qi@huge.com" });
    await store.settled();
    expect(r0.layers.backups).toBeGreaterThan(0);
    const scrubbed = listBackups(tmp, store.root).find((b) => b.id === snap.id)!;
    expect(scrubbed.counts).toMatchObject({ people: 6, per_dataset: { [big]: 5 } });
    expect(await verifyFiles(scrubbed.location!.root, readSnapshotFiles(scrubbed.location!.root, snap.id)!, snap.id)).toEqual([]);
    // Someone suppressed after the backup was taken stays out of a restore of it.
    await rpc("climbos_data_suppression_add", { value: "sam.ok@huge.com", reason: "Asked not to be contacted" });
    const r = await run((await rpc<{ job_id: string }>("climbos_data_backup_restore", { backup_id: snap.id })).job_id);
    expect(r.status, String(r.error)).toBe("done");
    expect(r.result?.detail).toMatch(/: 5 people in the directory now\..* 1 person erased or suppressed since stay out/);
    const emails = (await everyone()).map((p) => p.email);
    expect(emails).not.toContain("zed.qi@huge.com");
    expect(emails).not.toContain("sam.ok@huge.com");
    expect(emails.length).toBe(5);
    expect(store.manifest.totals.people).toBe(5);
  }, 180_000);
});

describe("incremental backups", () => {
  it("copies only new files the second time, and pruning keeps files kept snapshots share", async () => {
    await rpc("climbos_data_backup_settings", { keep: 2 });
    const first = await backup();
    const again = await backup();
    // Nothing changed: no file copied again.
    expect(again.row.result?.result).toMatchObject({ written_bytes: 0, new_files: 0 });
    expect(again.m.stats!.reused_files).toBe(again.m.stats!.files);
    // A small import: only the files it changed are new.
    await importLines("Tiny list", ["Email,Name", "tiny@one.com,Tiny One"]);
    const third = await backup();
    const s = third.m.stats!;
    expect(s.new_files).toBeGreaterThan(0);
    expect(s.reused_files).toBeGreaterThan(0);
    expect(s.written_bytes).toBeLessThan(third.m.bytes);
    // Keep 2: the first snapshot goes; the files the kept ones use stay, files only it used go.
    const kept = listBackups(tmp, store.root);
    expect(kept.map((b) => b.id)).toEqual([third.m.id, again.m.id]);
    expect(kept.map((b) => b.id)).not.toContain(first.m.id);
    const root = third.m.location!.root;
    for (const b of kept) expect(await verifyFiles(root, readSnapshotFiles(root, b.id)!, b.id)).toEqual([]);
    const used = new Set(kept.flatMap((b) => readSnapshotFiles(root, b.id)!.files.map((f) => f.obj)));
    const pool = readdirSync(join(root, "files"), { recursive: true }).map(String).filter((f) => f.includes(".") || f.length > 3);
    expect(pool.map((f) => `files/${f}`).filter((f) => statSync(join(root, f)).isFile()).every((f) => used.has(f))).toBe(true);
    await rpc("climbos_data_backup_settings", { keep: 7 });
  }, 240_000);
});

describe("checksums", () => {
  it("catch a damaged file: the test restore fails and alerts Owners and Admins, a restore refuses and leaves the Directory", async () => {
    const b = listBackups(tmp, store.root)[0]!;
    const root = b.location!.root;
    const entry = readSnapshotFiles(root, b.id)!.files.find((f) => f.path.startsWith(`${b.directory.people}/`) && f.path.endsWith(".parquet"))!;
    const obj = join(root, entry.obj);
    const original = readFileSync(obj);
    const bad = Buffer.from(original);
    const mid = Math.floor(bad.length / 2);
    bad[mid] = bad[mid]! ^ 0xff;
    // Damaged on the backup's disk (a new file: on the same disk the shared file is a hard link to the live one).
    const replace = (bytes: Buffer) => {
      writeFileSync(`${obj}.x`, bytes);
      renameSync(`${obj}.x`, obj);
    };
    replace(bad);
    notified.length = 0;
    const t = await run((await rpc<{ job_id: string }>("climbos_data_backup_test")).job_id);
    expect(t.status).toBe("failed");
    expect(t.error).toMatch(/Test restore failed: .* doesn't match its checksum/);
    expect(readTestResult(tmp)).toMatchObject({ ok: false, backup_id: b.id });
    expect(notified[0]?.title).toMatch(/weekly test restore .* failed/);
    const bell = (await pg.db.query<{ title: string; link: string }>("select title, link from public.notifications where user_id = $1 and kind = 'data_backup' order by created_at desc", [admin])).rows;
    expect(bell[0]).toMatchObject({ title: expect.stringMatching(/test restore .* failed/), link: "/admin/data/backups" });
    // The scratch copy is gone.
    expect(readdirSync(root).filter((x) => x.startsWith("test-restore-"))).toEqual([]);
    const people = await everyone();
    const r = await run((await rpc<{ job_id: string }>("climbos_data_backup_restore", { backup_id: b.id })).job_id);
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/doesn't match its checksum \(.*\): the backup is damaged\. The Directory was left as it was/);
    expect(await everyone()).toEqual(people);
    expect(readdirSync(store.root).filter((x) => x.startsWith("restore-aside-"))).toEqual([]);
    replace(original);
  }, 180_000);

  it("stop a copy that doesn't read back the same (and a disk going below its floor)", () => {
    const room = roomChecker("/x", () => 10.5e9, 10e9);
    expect(() => room(1e8)).not.toThrow();
    expect(() => room(1e9)).toThrow(/has 10\.5 GB free and keeps its last 10 GB free; the backup needed 1\.0 GB more/);
  });
});

describe("the weekly test restore", () => {
  it("restores the newest backup into a scratch folder on its drive, compares it, and shows the result", async () => {
    const t = await run((await rpc<{ job_id: string }>("climbos_data_backup_test")).job_id);
    expect(t.status, String(t.error)).toBe("done");
    expect(t.result?.detail).toMatch(/^Test restore OK: .* restored \d+ people, \d+ companies and \d datasets .*every checksum right/);
    const res = readTestResult(tmp)!;
    expect(res).toMatchObject({ ok: true, backup_id: listBackups(tmp, store.root)[0]!.id });
    expect(res.checks.sample).toBeGreaterThan(0);
    const page = await rpc<{ test: { ok: boolean }; location: { kind: string; root: string } }>("climbos_data_backups");
    expect(page.test.ok).toBe(true);
    expect(page.location).toMatchObject({ kind: "drive", root: join(drive, DRIVE_FOLDER) });
  }, 120_000);

  it("is queued weekly by housekeeping only when the Mac is idle and plugged in and nothing else waits, and yields when someone comes back", async () => {
    const week = new Date(Date.now() + 8 * 86_400_000);
    await pg.db.query("update public.directory_jobs set created_at = now() - interval '2 days' where kind = 'data_backup_test'");
    // Finishes what housekeeping queued, dated "a week later" so it doesn't queue them again.
    const settle = () => pg.db.query("update public.directory_jobs set status = 'done', created_at = $1::timestamptz where status in ('queued', 'running') and kind <> 'data_backup_test'", [week.toISOString()]);
    busyReason = "Someone is using the Mac.";
    expect(await runHousekeeping({ pg, store, dataDir: tmp, now: () => week, mayRunBackground: async () => busyReason })).not.toContain("data_backup_test");
    // Other Directory work waiting (the nightly backup it just queued): not yet either.
    busyReason = null;
    expect(await runHousekeeping({ pg, store, dataDir: tmp, now: () => week, mayRunBackground: async () => busyReason })).not.toContain("data_backup_test");
    await settle();
    const queued = await runHousekeeping({ pg, store, dataDir: tmp, now: () => week, mayRunBackground: async () => busyReason });
    expect(queued).toContain("data_backup_test");
    const id = (await pg.db.query<{ id: string }>("select id from public.directory_jobs where kind = 'data_backup_test' and status = 'queued'")).rows[0]!.id;
    // Someone starts using the Mac while it runs: it stops, cleans up, and doesn't count as a test.
    const before = readTestResult(tmp)!.at;
    busyReason = "Someone is using the Mac.";
    const t = await run(id);
    expect(t.status).toBe("done");
    expect(t.result?.detail).toMatch(/Test restore paused: Someone is using the Mac\. It tries again when the Mac is idle and plugged in/);
    expect(readTestResult(tmp)!.at).toBe(before);
    busyReason = null;
    // Paused, so the next hour tries again.
    await settle();
    expect(await runHousekeeping({ pg, store, dataDir: tmp, now: () => week, mayRunBackground: async () => busyReason })).toContain("data_backup_test");
    await pg.db.query("update public.directory_jobs set status = 'done' where kind = 'data_backup_test' and status = 'queued'");
  }, 120_000);
});

describe("where backups go", () => {
  it("falls back to this Mac when the working space drive is unplugged, saying so", async () => {
    const gone = join(tmp, "unplugged");
    mkdirSync(gone, { recursive: true });
    ws.set(gone);
    rmSync(gone, { recursive: true, force: true });
    const { row, m } = await backup();
    expect(m.location).toMatchObject({ kind: "mac", root: macBackupRoot(tmp) });
    expect(row.result?.detail).toMatch(/on this Mac: .*isn't there \(is the drive plugged in\?\)\. This backup went to this Mac instead\./);
    // On the Mac's own disk, Parquet files are hard links: almost nothing is written.
    expect(m.stats!.linked_bytes).toBeGreaterThan(0);
    ws.set(drive);
  }, 120_000);

  it("falls back to this Mac when the drive is short of its 10 GB floor, and skips with an alert when both are", async () => {
    fakeFree.set(drive, 10.01e9);
    const { row, m } = await backup();
    expect(m.location?.kind).toBe("mac");
    expect(row.result?.detail).toMatch(/The working space drive didn't have room .*This backup went to this Mac instead/);
    fakeFree.set(tmp, 9e9);
    notified.length = 0;
    const count = listBackups(tmp, store.root).length;
    const { job_id } = await rpc<{ job_id: string }>("climbos_data_backup_now");
    const r = await run(job_id);
    expect(r.status).toBe("done");
    expect(r.result?.detail).toMatch(/^Backup skipped\. Not enough disk space for a backup: the working space drive .* this Mac has 9\.0 GB free .*plus its last 10\.0 GB/);
    expect(listBackups(tmp, store.root).length).toBe(count);
    expect(notified[0]?.title).toMatch(/backup was skipped: not enough disk space/);
    fakeFree.clear();
  }, 120_000);
});

describe("disk accounting", () => {
  it("shows backups as their own line with where they live, and Clean up never deletes a kept backup", async () => {
    const report = measureDisk(store, model, { datasets: [small, big], jobs: [], weights: new Map() });
    expect(report.backups).not.toBeNull();
    expect(report.backups!.roots.map((r) => r.kind).sort()).toEqual(["drive", "mac"]);
    expect(report.backups!.bytes).toBeGreaterThan(0);
    expect(report.backups!.next).toMatchObject({ kind: "drive", root: join(drive, DRIVE_FOLDER) });
    // Backups aren't in the Directory's total or its leftovers.
    expect(report.leftovers.some((l) => l.path.includes("backups"))).toBe(false);
    // A stopped backup's frozen links and a stale scratch folder: only the frozen links are leftovers (in tmp/).
    const stale = join(store.root, "tmp", "backup-00000000-0000-0000-0000-000000000000");
    mkdirSync(stale, { recursive: true });
    writeFileSync(join(stale, "x.parquet"), "x");
    const old = new Date(Date.now() - 3600_000);
    utimesSync(stale, old, old);
    const left = findLeftovers(store.root, { jobs: [], currentPeople: store.manifest.people });
    expect(left.map((l) => l.path)).toContain(stale);
    expect(left.some((l) => l.path.includes(DRIVE_FOLDER) || l.path.startsWith(macBackupRoot(tmp)))).toBe(false);
    const before = listBackups(tmp, store.root);
    const c = await run((await rpc<{ job_id: string }>("climbos_data_clear_temp")).job_id);
    expect(c.status).toBe("done");
    const after = listBackups(tmp, store.root);
    expect(after.map((b) => b.id)).toEqual(before.map((b) => b.id));
    for (const b of after.filter((x) => x.format === 2)) expect(await verifyFiles(b.location!.root, readSnapshotFiles(b.location!.root, b.id)!, b.id)).toEqual([]);
    // Admin › Data › Storage counts them once.
    const storage = await rpc<{ layers: { key: string; bytes: number; note?: string }[] }>("climbos_data_storage");
    expect(storage.layers.find((l) => l.key === "backups")).toMatchObject({ bytes: report.backups!.bytes, note: expect.stringMatching(/kept on the working space drive and this Mac|kept on this Mac and the working space drive/) });
  }, 120_000);

  it("leaves out work files and a stopped backup's incoming copies", () => {
    const f = durableFiles(store.root, store.manifest).map((x) => x.rel);
    expect(f.some((p) => p.startsWith("tmp/") || p.startsWith("rejects/") || p === "working-space.json" || p.endsWith(".tmp"))).toBe(false);
    appendFileSync(join(store.root, "manifest.json.tmp"), "{}");
    expect(durableFiles(store.root, store.manifest).some((x) => x.rel === "manifest.json.tmp")).toBe(false);
    rmSync(join(store.root, "manifest.json.tmp"));
  });
});
