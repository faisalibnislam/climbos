import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { handleRest, type RestRequest } from "../local-supabase/rest";
import { loadSchema, type SchemaCache } from "../local-supabase/schema";
import { findLeftovers } from "./disk";
import { openDuck, rows, type Duck } from "./duck";
import { HUGE_IMPORT_ROWS, makeLocalDirectoryImport, type ImportTask } from "./import";
import { importSpaceCheck } from "./import-space";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { DirectoryModel, NOT_KEPT_FILE } from "./merged";
import { directoryRpcOverrides } from "./rpc";
import { DirectoryStore } from "./store";
import { WorkingSpace } from "./working-space";

// Big imports and disk space (the owner, 2026-12-02): the working space on another drive (temporary and staging files
// there, the Directory on the Mac; back to the Mac when it's gone), a very large file keeping no copy of its source
// rows (rebuilds, deletes and undo still right about it), a failed attempt cleaned up and started again from the first
// row, the up-front space check, and leftovers on the working space.

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");

let tmp: string;
let pg: LocalPg;
let schema: SchemaCache;
let duck: Duck;
let store: DirectoryStore;
let model: DirectoryModel;
let ws: WorkingSpace;
let overrides: ReturnType<typeof directoryRpcOverrides>;
let admin: string;
let task: ImportTask;
let n = 0;

const req = (path: string, body?: unknown): RestRequest => ({ method: "POST", path, query: new URLSearchParams(), headers: {}, body, role: "authenticated", claims: { sub: admin, email: "owner@example.com" } });
const call = async (name: string, body: unknown = {}) => {
  try {
    return await handleRest(pg, () => schema, req(`rpc/${name}`, body), overrides);
  } catch (e) {
    return { status: 400, body: { message: e instanceof Error ? e.message : String(e) } };
  }
};
const rpc = async <T = unknown>(name: string, body: unknown = {}) => {
  const r = await call(name, body);
  if (r.status >= 400) throw new Error(JSON.stringify(r.body));
  return r.body as T;
};
const jobRow = async (id: string) =>
  (await pg.db.query<{ status: string; error: string | null; progress: Record<string, unknown> }>("select status, error, progress from public.directory_jobs where id = $1", [id])).rows[0]!;
const q = async <T = Record<string, unknown>>(sql: string) => {
  const c = await model.connect();
  try {
    return await rows<T>(c, sql.replaceAll("$people", store.visibleSql()));
  } finally {
    c.closeSync();
  }
};

/** Queues an import of these lines and returns its job and dataset (run it with run()). */
async function queue(lines: string[]): Promise<{ job: string; ds: string }> {
  const f = join(tmp, `set-${++n}.csv`);
  writeFileSync(f, lines.join("\n"));
  const pv = await rpc<{ headers: string[] }>("climbos_directory_preview", { path: f });
  const r = await rpc<{ job_id: string; dataset_id: string }>("climbos_directory_import_local", { name: `Set ${n}`, path: f, mapping: guessDirectoryMapping(pv.headers), keep_blocked: true });
  return { job: r.job_id, ds: r.dataset_id };
}
const run = (job: string, attempt = 1, max = 1) => duck.heavy(() => task({ directory_job_id: job }, { job: { attempts: attempt, max_attempts: max } }));

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "dir-import-space-"));
  pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('owner@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  duck = await openDuck({ tempDir: join(tmp, "directory", "tmp"), threads: 2, memoryLimit: "1GB", watchDirs: [join(tmp, "directory")] });
  store = new DirectoryStore(join(tmp, "directory"), duck);
  model = await DirectoryModel.open(store, pg.db);
  ws = new WorkingSpace(store.root);
  schema = await loadSchema(pg.db);
  overrides = directoryRpcOverrides({ pg, store, model, workingSpace: ws, pickFolder: async () => join(tmp, "picked") });
  // "Very large" from 4 rows here (HUGE_IMPORT_ROWS in the app).
  task = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(tmp, "storage"), log: { info: () => {}, warn: () => {} }, progressEveryMs: 10, freeBytes: () => 1e12, model, workingSpace: ws, huge: { rows: 4, bytes: 1e12 } });
}, 120_000);

afterAll(async () => {
  await model?.stop().catch(() => {});
  await store?.settled();
  duck?.close();
  await pg?.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("the working space for big imports", () => {
  it("is chosen with the folder chooser, kept per Mac, reset, and refuses a folder it can't use", async () => {
    mkdirSync(join(tmp, "picked"), { recursive: true });
    const v = await rpc<{ path: string; available: boolean; free: number; mac_path: string; floor: number }>("climbos_directory_set_working_space", { pick: true });
    expect(v).toMatchObject({ path: join(tmp, "picked"), available: true, mac_path: store.root, floor: 10e9 });
    expect(v.free).toBeGreaterThan(0);
    expect(existsSync(join(store.root, "working-space.json"))).toBe(true);
    expect((await call("climbos_directory_set_working_space", { path: join(tmp, "nowhere") })).body).toMatchObject({ message: expect.stringMatching(/isn't there/) });
    expect(await rpc("climbos_directory_set_working_space", { reset: true })).toMatchObject({ path: null });
  });

  it("takes an import's staging and spill files, and the Directory stays on the Mac", async () => {
    const space = join(tmp, "drive");
    mkdirSync(space, { recursive: true });
    ws.set(space);
    const { job } = await queue(["Email,Name,Company", "ann@ws.com,Ann Ode,Ws", "bo@ws.com,Bo Ray,Ws"]);
    await run(job);
    expect((await jobRow(job)).status).toBe("done");
    // The work folder was there (and is gone now the import is done); the people are in the Directory's own folder.
    expect(existsSync(join(space, "climbos-work", "imports"))).toBe(true);
    expect(existsSync(join(space, "climbos-work", "imports", job))).toBe(false);
    expect(readdirSync(join(store.root, "people")).length).toBeGreaterThan(0);
    expect(duck.spillRoot).toBe(join(store.root, "tmp"));
  }, 120_000);

  it("falls back to the Mac with a plain note when the drive is gone", async () => {
    const space = join(tmp, "unplugged");
    mkdirSync(space, { recursive: true });
    ws.set(space);
    rmSync(space, { recursive: true, force: true });
    expect(ws.view()).toMatchObject({ available: false, note: expect.stringMatching(/isn't there .*Big imports work on this Mac/) });
    const { job } = await queue(["Email,Name,Company", "cy@ws.com,Cy Lo,Ws"]);
    await run(job);
    const j = await jobRow(job);
    expect(j.status).toBe("done");
    expect(String(j.progress.note)).toMatch(/isn't there .*This import works on this Mac instead/);
    ws.set(null);
  }, 120_000);
});

describe("a very large file", () => {
  let big: string;
  let small: string;

  it("keeps no copy of its source rows, says so, and the dataset is marked", async () => {
    const a = await queue([
      "Email,Name,Title,Company,Website,City,Country",
      "kim.lo@huge.com,Kim Lo,CEO,Huge,huge.com,Austin,US",
      "klo@huge.com,Kim Lo,CEO,Huge,huge.com,Austin,US",
      "ray.mo@huge.com,Ray Mo,CTO,Huge,huge.com,Austin,US",
      "ann.ode@both.com,Ann Ode,Founder,Both,both.com,Austin,US",
      "lee.vu@huge.com,Lee Vu,COO,Huge,huge.com,Austin,US",
    ]);
    big = a.ds;
    await run(a.job);
    const j = await jobRow(a.job);
    expect(j.status).toBe("done");
    expect((j.progress.history as string[]).some((h) => h.startsWith("Source rows not kept (very large file"))).toBe(true);
    expect(existsSync(join(model.sourceRoot, `ds=${big}`, NOT_KEPT_FILE))).toBe(true);
    expect(readdirSync(join(model.sourceRoot, `ds=${big}`)).filter((f) => f.endsWith(".parquet"))).toEqual([]);
    const o = await rpc<{ datasets: { id: string; source_rows_kept: boolean }[] }>("admin_directory_overview");
    expect(o.datasets.find((d) => d.id === big)?.source_rows_kept).toBe(false);
    // A small file keeps its rows; Ann is in both, with her phone from the small one.
    const b = await queue(["Email,Name,Phone,Country", "ann.ode@both.com,Ann Ode,+1 512 555 0142,US"]);
    small = b.ds;
    await run(b.job);
    expect(readdirSync(join(model.sourceRoot, `ds=${small}`)).filter((f) => f.endsWith(".parquet")).length).toBe(1);
    expect(o.datasets.find((d) => d.id === small)?.source_rows_kept ?? true).toBe(true);
  }, 120_000);

  it("keeps its people and their fields through a full rebuild", async () => {
    const before = await q<{ email: string; title: string; phone: string | null; dataset_ids: string[] }>("select email, title, phone, dataset_ids from $people where email like '%@huge.com' or email like '%@both.com' order by email");
    expect(before.length).toBeGreaterThanOrEqual(4);
    await duck.heavy(() => model.rebuild({ mode: "full", onProgress: () => {} }));
    const after = await q<{ email: string; title: string; phone: string | null; dataset_ids: string[] }>("select email, title, phone, dataset_ids from $people where email like '%@huge.com' or email like '%@both.com' order by email");
    expect(after.map((p) => [p.email, p.title, p.phone])).toEqual(before.map((p) => [p.email, p.title, p.phone]));
    expect(after.find((p) => p.email === "ann.ode@both.com")?.dataset_ids.sort()).toEqual([big, small].sort());
  }, 120_000);

  it("deleting the small dataset takes only what it gave: Ann keeps her title from the very large file, loses the phone", async () => {
    await duck.heavy(() => store.deleteDataset(small));
    const ann = (await q<{ title: string; phone: string | null; dataset_ids: string[] }>("select title, phone, dataset_ids from $people where email = 'ann.ode@both.com'"))[0]!;
    expect(ann).toMatchObject({ title: "Founder", phone: null, dataset_ids: [big] });
    // People only in the very large file are all still there.
    expect(await q("select count(*)::int as n from $people where email like '%@huge.com'")).toEqual([{ n: 4 }]);
  }, 120_000);

  it("undo can't split merges of its people: the log and the dialog say why", async () => {
    const pair = (await pg.db.query<{ id: string }>("select id::text from public.directory_match_candidates where (a_key, b_key) in (('e:kim.lo@huge.com', 'e:klo@huge.com'), ('e:klo@huge.com', 'e:kim.lo@huge.com'))")).rows[0];
    expect(pair).toBeTruthy();
    const decided = await rpc<{ entry: string }>("climbos_directory_decide", { id: pair!.id, decision: "merge" });
    const entry = (await rpc<{ entries: { id: string; can_undo: boolean; undo_note?: string }[] }>("climbos_directory_merge_log", { lim: 50 })).entries.find((e) => e.id === decided.entry)!;
    expect(entry.can_undo).toBe(false);
    expect(entry.undo_note).toMatch(/Can't be undone: people from a very large import whose original rows climbOS didn't keep/);
    expect((await call("climbos_directory_unmerge", { entry: decided.entry, dry_run: true })).body).toMatchObject({ message: expect.stringMatching(/This can't be undone: it merged people from a very large import/) });
  }, 120_000);
});

describe("a failed attempt", () => {
  it("is cleaned up, and the next attempt reads the whole file again from the first row", async () => {
    const { job, ds } = await queue(["Email,Name,Company", "a1@retry.com,A One,Retry", "a2@retry.com,A Two,Retry", "a3@retry.com,A Three,Retry"]);
    // The first attempt fails while writing the people (after reading every row).
    const write = store.writeVersion.bind(store);
    let fail = true;
    store.writeVersion = (async (...args: Parameters<typeof store.writeVersion>) => {
      if (fail) {
        fail = false;
        throw new Error("disk hiccup");
      }
      return write(...args);
    }) as typeof store.writeVersion;
    await run(job, 1, 3).catch(() => {});
    let j = await jobRow(job);
    expect(j.status).toBe("queued");
    expect(j.progress.checkpoint).toBeUndefined();
    expect(String(j.progress.detail)).toMatch(/^Starting again from the first row: disk hiccup/);
    expect(existsSync(join(store.root, "imports", job))).toBe(false);
    expect(existsSync(join(model.sourceRoot, `ds=${ds}`, `${job}.parquet`))).toBe(false);
    await run(job, 2, 3);
    store.writeVersion = write;
    j = await jobRow(job);
    expect(j.status).toBe("done");
    expect(j.progress.rows_read).toBe(3);
    expect(await q("select count(*)::int as n from $people where email like '%@retry.com'")).toEqual([{ n: 3 }]);
  }, 120_000);
});

describe("the up-front space check", () => {
  it("adds the final data and the temporary files on one disk, splits them on two, warns when short, and flags very large files", () => {
    const root = tmp;
    const plenty = importSpaceCheck({ bytes: 1e9, rows: 1e6, directoryRoot: root, ws: null });
    expect(plenty).toMatchObject({ huge: false, temp_on: "mac" });
    const huge = importSpaceCheck({ bytes: 20.8e9, rows: 93_223_762, directoryRoot: root, ws: null });
    expect(huge.huge).toBe(true);
    expect(huge.message).toMatch(/This file is very large \(more than 10M rows or 5\.0 GB\): climbOS won't keep a separate copy of its original rows/);
    expect(HUGE_IMPORT_ROWS).toBe(10_000_000);
    const onDrive = importSpaceCheck({ bytes: 1e9, rows: 1e6, directoryRoot: root, ws: { path: "/Volumes/Big", available: true, free: 1e9, note: null, mac_path: root, mac_free: 1e12, floor: 10e9 } });
    expect(onDrive).toMatchObject({ temp_on: "working_space", working_space: "/Volumes/Big", short: true });
    expect(onDrive.message).toMatch(/The working space has 1\.0 GB free and keeps 10 GB: that looks short\. You can still start it/);
  });

  it("is in the file preview, for the dialog's check step", async () => {
    const f = join(tmp, "preview.csv");
    writeFileSync(f, ["Email,Name", ...Array.from({ length: 50 }, (_, i) => `p${i}@pv.com,P ${i}`)].join("\n"));
    const pv = await rpc<{ space: { rows: number; huge: boolean; message: string } }>("climbos_directory_preview", { path: f });
    expect(pv.space.rows).toBe(50);
    expect(pv.space.huge).toBe(false);
    expect(pv.space.message).toMatch(/^About .* more on this Mac when done/);
  });
});

describe("leftovers on the working space", () => {
  it("lists a failed import's staging folder and a dead engine's spill folder there, with their full paths", () => {
    const space = join(tmp, "leftover-drive");
    mkdirSync(join(space, "climbos-work", "imports", "11111111-1111-4111-8111-111111111111"), { recursive: true });
    writeFileSync(join(space, "climbos-work", "imports", "11111111-1111-4111-8111-111111111111", "stage-000000.parquet"), "x".repeat(1000));
    mkdirSync(join(space, "climbos-work", "spill", "p1-999999"), { recursive: true });
    ws.set(space);
    const found = findLeftovers(store.root, { jobs: [{ id: "11111111-1111-4111-8111-111111111111", kind: "directory_import", dataset_id: null, status: "failed" }], currentPeople: store.manifest.people, alive: () => false });
    expect(found.map((l) => [l.kind, l.path])).toEqual(
      expect.arrayContaining([
        ["import", join(space, "climbos-work", "imports", "11111111-1111-4111-8111-111111111111")],
        ["spill", join(space, "climbos-work", "spill", "p1-999999")],
      ]),
    );
    ws.set(null);
  });
});
