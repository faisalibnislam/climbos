import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import { makeExportTask } from "../data/exports";
import { queueDataJob } from "../data/jobs";
import { trashInUse } from "../data/trash";
import { JobRunnerCore, type Task } from "../jobs-core";
import { makeLocalDirectoryDelete } from "./delete-job";
import { openDuck, rows } from "./duck";
import type { ImportTask } from "./import";
import { HEAVY_QUEUE, LIGHT_DELETE_MAX_PEOPLE, LIGHT_QUEUE, laneLogged, rerouteLightJobs } from "./lanes";
import { openKit, type Kit } from "./testkit";

// Small jobs beside long ones (owner, 2026-12-02): quick Directory and Admin › Data jobs go on the light lane
// ('directory_light') and run beside one long job on 'directory'; each lane still runs one job at a time. A light
// delete waits for the long job's switch at the Directory's lock (saying so), checks the disk first, and DuckDB's
// one memory cap covers both jobs.

let kit: Kit;
let a: string;
let b: string;
const logged: { msg: string; meta?: object }[] = [];
const log = { info: (msg: string, meta?: object) => logged.push({ msg, meta }), warn: (msg: string, meta?: object) => logged.push({ msg, meta }) };
const light = (signal?: AbortSignal) => ({ job: { attempts: 1, max_attempts: 3, queue_name: LIGHT_QUEUE }, abortSignal: signal });

async function importCsv(name: string, lines: string[]) {
  const f = join(kit.tmp, `${name}.csv`);
  writeFileSync(f, ["email,name", ...lines].join("\n"));
  const { job_id, dataset_id } = await kit.rpc<{ job_id: string; dataset_id: string }>("climbos_directory_import_local", { name, path: f, mapping: guessDirectoryMapping(["email", "name"]) });
  await kit.importTask({ directory_job_id: job_id }, kit.helpers());
  expect((await kit.job(job_id)).status).toBe("done");
  return dataset_id;
}

const until = async (check: () => Promise<boolean> | boolean, ms = 15_000) => {
  const t0 = Date.now();
  while (!(await check())) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** A job row of `kind` (not dispatched), and the lane public.directory_job_queue gives it. */
async function laneOf(kind: string, opts: { dataset?: string | null; payload?: object; status?: string } = {}): Promise<string> {
  const id = (
    await kit.pg.db.query<{ id: string }>("insert into public.directory_jobs (kind, dataset_id, payload, status) values ($1, $2, $3::jsonb, $4) returning id", [
      kind,
      opts.dataset ?? null,
      JSON.stringify(opts.payload ?? {}),
      opts.status ?? "queued",
    ])
  ).rows[0]!.id;
  const q = (await kit.pg.db.query<{ q: string }>("select public.directory_job_queue($1) as q", [id])).rows[0]!.q;
  await kit.pg.db.query("delete from public.directory_jobs where id = $1", [id]);
  return q;
}

/** The runner's tasks take any helpers; these take the runner's. */
const asTasks = (t: Record<string, ImportTask>) => t as unknown as Record<string, Task>;

const clearQueue = () => kit.pg.db.query("delete from graphile_worker.local_jobs");

// The free-space floor is 10 GB on every disk; these tests mustn't depend on how full this Mac's disk is.
const floorWas = process.env.CLIMBOS_DUCK_FREE_FLOOR;

beforeAll(async () => {
  process.env.CLIMBOS_DUCK_FREE_FLOOR = "1MB";
  kit = await openKit();
  // A: 200 people, 50 of them also in B.
  a = await importCsv("Lane A", Array.from({ length: 200 }, (_, i) => `a${i}@lane.io,A ${i}`));
  b = await importCsv("Lane B", Array.from({ length: 50 }, (_, i) => `a${i}@lane.io,B ${i}`));
  await clearQueue();
}, 120_000);

afterAll(async () => {
  await kit?.close();
  if (floorWas === undefined) delete process.env.CLIMBOS_DUCK_FREE_FLOOR;
  else process.env.CLIMBOS_DUCK_FREE_FLOOR = floorWas;
});

describe("which lane a job goes on", () => {
  it("puts quick bookkeeping on the light lane and long work on the one-at-a-time lane", async () => {
    for (const k of ["data_clear_temp", "data_empty_trash", "data_retention"]) expect(await laneOf(k)).toBe(LIGHT_QUEUE);
    for (const k of ["directory_import", "directory_ai_clean", "directory_rebuild", "directory_enrich", "directory_bulk_decide", "directory_unmerge", "directory_promote_extras", "directory_company_import"])
      expect(await laneOf(k, { dataset: k === "directory_import" ? a : null })).toBe(HEAVY_QUEUE);
    for (const k of ["data_reimport", "data_reclean", "data_trash", "data_restore", "data_backup", "data_backup_restore", "data_backup_test", "data_compact", "data_licence_remove"])
      expect(await laneOf(k)).toBe(HEAVY_QUEUE);
  });

  it("deletes: small ready datasets are light; big ones, unfinished ones and busy ones stay in order", async () => {
    expect(await laneOf("directory_delete", { dataset: a })).toBe(LIGHT_QUEUE);
    expect(await laneOf("directory_delete")).toBe(HEAVY_QUEUE);
    // Over the size rule.
    await kit.pg.db.query("update public.directory_datasets set rows_imported = $2 where id = $1", [a, LIGHT_DELETE_MAX_PEOPLE + 1]);
    expect(await laneOf("directory_delete", { dataset: a })).toBe(HEAVY_QUEUE);
    await kit.pg.db.query("update public.directory_datasets set rows_imported = 200 where id = $1", [a]);
    // Still importing, or failed: its counts may not show its people yet.
    await kit.pg.db.query("update public.directory_datasets set status = 'failed' where id = $1", [a]);
    expect(await laneOf("directory_delete", { dataset: a })).toBe(HEAVY_QUEUE);
    await kit.pg.db.query("update public.directory_datasets set status = 'ready' where id = $1", [a]);
    // Another job for the same dataset is waiting (its AI clean-up): after it, in order.
    const other = (await kit.pg.db.query<{ id: string }>("insert into public.directory_jobs (kind, dataset_id, status) values ('directory_ai_clean', $1, 'queued') returning id", [a])).rows[0]!.id;
    expect(await laneOf("directory_delete", { dataset: a })).toBe(HEAVY_QUEUE);
    await kit.pg.db.query("delete from public.directory_jobs where id = $1", [other]);
  });

  it("exports: light when they can hold only a few people", async () => {
    expect(await laneOf("data_export", { payload: { filters: { dataset_id: a } } })).toBe(LIGHT_QUEUE);
    expect(await laneOf("data_export", { payload: { filters: {} } })).toBe(LIGHT_QUEUE);
    await kit.pg.db.query("update public.directory_datasets set rows_imported = $2 where id = $1", [b, LIGHT_DELETE_MAX_PEOPLE]);
    // The whole Directory may now be big; dataset A alone is still small.
    expect(await laneOf("data_export", { payload: { filters: {} } })).toBe(HEAVY_QUEUE);
    expect(await laneOf("data_export", { payload: { filters: { dataset_id: a } } })).toBe(LIGHT_QUEUE);
    expect(await laneOf("data_export", { payload: { filters: { dataset_id: "not-a-uuid" } } })).toBe(HEAVY_QUEUE);
    await kit.pg.db.query("update public.directory_datasets set rows_imported = 0 where id = $1", [b]);
  });

  it("dispatch queues each job on its lane, and jobs waiting from before move over at launch", async () => {
    const { job_id } = await kit.rpc<{ job_id: string }>("admin_directory_delete_dataset", { dataset_in: a });
    const q = await kit.pg.db.query<{ queue_name: string }>("select queue_name from graphile_worker.local_jobs where payload ->> 'directory_job_id' = $1", [job_id]);
    expect(q.rows).toEqual([{ queue_name: LIGHT_QUEUE }]);
    // As an older climbOS queued it: on 'directory', behind a long job.
    await kit.pg.db.query("update graphile_worker.local_jobs set queue_name = $1", [HEAVY_QUEUE]);
    // One already started stays where it is.
    const started = (await kit.pg.db.query<{ id: string }>("insert into public.directory_jobs (kind, status) values ('data_clear_temp', 'running') returning id")).rows[0]!.id;
    await kit.pg.db.query("select graphile_worker.add_job('data_clear_temp', json_build_object('directory_job_id', $1::text), 'directory')", [started]);
    await kit.pg.db.query("update graphile_worker.local_jobs set locked_at = now() where payload ->> 'directory_job_id' = $1", [started]);
    // A long one stays too.
    const long = (await kit.pg.db.query<{ id: string }>("insert into public.directory_jobs (kind) values ('directory_rebuild') returning id")).rows[0]!.id;
    await kit.pg.db.query("select public.dispatch_directory_job($1)", [long]);
    logged.length = 0;
    expect(await rerouteLightJobs(kit.pg.db, log)).toBe(1);
    expect(logged[0]?.msg).toMatch(/moved to the light lane/);
    const all = (await kit.pg.db.query<{ id: string; queue_name: string }>("select payload ->> 'directory_job_id' as id, queue_name from graphile_worker.local_jobs")).rows;
    expect(Object.fromEntries(all.map((r) => [r.id, r.queue_name]))).toEqual({ [job_id]: LIGHT_QUEUE, [started]: HEAVY_QUEUE, [long]: HEAVY_QUEUE });
    await kit.pg.db.query("delete from public.directory_jobs where id = any($1::uuid[])", [[job_id, started, long]]);
    await clearQueue();
  });
});

describe("running beside a long job", () => {
  it("a light job runs while a long one runs; two long ones still run one at a time", async () => {
    const spans: Record<string, [number, number]> = {};
    const holds: Record<string, () => void> = {};
    const hold =
      (name: string): ImportTask =>
      async (payload) => {
        const id = (payload as { directory_job_id: string }).directory_job_id;
        await kit.pg.db.query("update public.directory_jobs set status = 'running', started_at = now() where id = $1", [id]);
        spans[name] = [Date.now(), 0];
        await new Promise<void>((r) => (holds[name] = r));
        spans[name]![1] = Date.now();
        await kit.pg.db.query("update public.directory_jobs set status = 'done' where id = $1", [id]);
      };
    const quick: ImportTask = async (payload) => {
      const id = (payload as { directory_job_id: string }).directory_job_id;
      spans.light = [Date.now(), Date.now()];
      await kit.pg.db.query("update public.directory_jobs set status = 'done' where id = $1", [id]);
    };
    const deps = { db: kit.pg.db, log };
    const runner = new JobRunnerCore(
      kit.pg.db,
      asTasks({ directory_rebuild: laneLogged("directory_rebuild", hold("rebuild"), deps), data_compact: laneLogged("data_compact", hold("compact"), deps), data_clear_temp: laneLogged("data_clear_temp", quick, deps) }),
      { info: () => {}, warn: () => {}, error: () => {} },
      { concurrency: 4 },
    );
    const add = async (kind: string) => {
      const id = (await kit.pg.db.query<{ id: string }>("insert into public.directory_jobs (kind) values ($1) returning id", [kind])).rows[0]!.id;
      await kit.pg.db.query("select public.dispatch_directory_job($1)", [id]);
      return id;
    };
    logged.length = 0;
    await runner.start();
    try {
      await add("directory_rebuild");
      await until(() => !!holds.rebuild);
      await add("data_compact");
      await add("data_clear_temp");
      // The light job ran while the rebuild was still running...
      await until(() => !!spans.light);
      expect(spans.rebuild![1]).toBe(0);
      expect(logged.find((l) => l.msg === "light job started beside a long one")?.meta).toMatchObject({ kind: "data_clear_temp", beside: [expect.stringMatching(/^directory_rebuild /)] });
      // ...but the compaction waits for it.
      await new Promise((r) => setTimeout(r, 300));
      expect(holds.compact).toBeUndefined();
      holds.rebuild!();
      await until(() => !!holds.compact);
      holds.compact!();
      await until(() => spans.compact?.[1] !== 0 && spans.compact?.[1] !== undefined);
      expect(spans.compact![0]).toBeGreaterThanOrEqual(spans.rebuild![1]);
    } finally {
      for (const h of Object.values(holds)) h();
      await runner.stop(500);
      await clearQueue();
    }
  });

  it("a small delete beside an import waits for the Directory's lock at its switch, saying so, then finishes", async () => {
    // The long job: an import in its dedupe-and-write step, which holds the Directory's lock.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const importing: ImportTask = async (payload) => {
      const id = (payload as { directory_job_id: string }).directory_job_id;
      await kit.pg.db.query("update public.directory_jobs set status = 'running', started_at = now() where id = $1", [id]);
      await kit.store.withLock(() => held);
      await kit.pg.db.query("update public.directory_jobs set status = 'done' where id = $1", [id]);
    };
    const deps = { db: kit.pg.db, log };
    const runner = new JobRunnerCore(kit.pg.db, asTasks({ directory_rebuild: laneLogged("directory_rebuild", importing, deps), directory_delete: laneLogged("directory_delete", kit.deleteTask, deps) }), { info: () => {}, warn: () => {}, error: () => {} });
    const long = (await kit.pg.db.query<{ id: string }>("insert into public.directory_jobs (kind) values ('directory_rebuild') returning id")).rows[0]!.id;
    await kit.pg.db.query("select public.dispatch_directory_job($1)", [long]);
    await runner.start();
    try {
      await until(() => kit.store.locked);
      const before = kit.store.manifest.version;
      logged.length = 0;
      const { job_id } = await kit.rpc<{ job_id: string }>("admin_directory_delete_dataset", { dataset_in: a });
      // It started (on the light lane) and counted, and now waits at the lock with its progress saying so.
      await until(async () => (await kit.job(job_id)).progress.stage === "Writing Parquet");
      await new Promise((r) => setTimeout(r, 100));
      const waiting = await kit.job(job_id);
      expect(waiting.status).toBe("running");
      expect(waiting.progress).toMatchObject({ stage: "Writing Parquet", detail: "Waiting for another change to the directory to finish", people_removed: 150, people_kept: 50 });
      expect(kit.store.manifest.version).toBe(before);
      expect(kit.store.manifest.totals.people).toBe(200);
      expect(logged.some((l) => l.msg === "light job started beside a long one" && (l.meta as { kind: string }).kind === "directory_delete")).toBe(true);
      release();
      await until(async () => (await kit.job(job_id)).status === "done");
      expect(kit.store.manifest.totals.people).toBe(50);
      expect(await kit.parquet(`select count(*) as n from $people where list_contains(dataset_ids, '${a}')`)).toEqual([{ n: 0 }]);
    } finally {
      release();
      await runner.stop(500);
      await clearQueue();
    }
  });

  it("a real import and a small delete at the same time both finish, with the Directory right", async () => {
    // B (50 people, now only in B) goes while C (30 new people) comes in.
    const f = join(kit.tmp, "Lane C.csv");
    writeFileSync(f, ["email,name", ...Array.from({ length: 30 }, (_, i) => `c${i}@lane.io,C ${i}`)].join("\n"));
    const imp = await kit.rpc<{ job_id: string; dataset_id: string }>("climbos_directory_import_local", { name: "Lane C", path: f, mapping: guessDirectoryMapping(["email", "name"]) });
    const del = await kit.rpc<{ job_id: string }>("admin_directory_delete_dataset", { dataset_in: b });
    const lanes = await kit.pg.db.query<{ id: string; queue_name: string }>("select payload ->> 'directory_job_id' as id, queue_name from graphile_worker.local_jobs");
    expect(Object.fromEntries(lanes.rows.map((r) => [r.id, r.queue_name]))).toMatchObject({ [imp.job_id]: HEAVY_QUEUE, [del.job_id]: LIGHT_QUEUE });
    await Promise.all([kit.importTask({ directory_job_id: imp.job_id }, kit.helpers()), kit.deleteTask({ directory_job_id: del.job_id }, light())]);
    expect((await kit.job(imp.job_id)).status).toBe("done");
    expect((await kit.job(del.job_id)).status).toBe("done");
    expect(kit.store.manifest.totals.people).toBe(30);
    expect(await kit.parquet("select count(*) as n from $people where email like 'c%@lane.io'")).toEqual([{ n: 30 }]);
    expect(await kit.parquet(`select count(*) as n from $people where list_contains(dataset_ids, '${b}')`)).toEqual([{ n: 0 }]);
    await clearQueue();
  });
});

describe("guards", () => {
  it("a light delete waits for disk space while another job runs, and carries on when there's room", async () => {
    const d = await importCsv("Lane D", Array.from({ length: 10 }, (_, i) => `d${i}@lane.io,D ${i}`));
    await clearQueue();
    let free = 0;
    const task = makeLocalDirectoryDelete({ pg: kit.pg, store: kit.store, log, progressEveryMs: 10, freeBytes: () => free, roomCheckMs: 20 });
    const other = (await kit.pg.db.query<{ id: string }>("insert into public.directory_jobs (kind, status) values ('directory_ai_clean', 'running') returning id")).rows[0]!.id;
    const { job_id } = await kit.rpc<{ job_id: string }>("admin_directory_delete_dataset", { dataset_in: d });
    const people = kit.store.manifest.totals.people;
    const run = task({ directory_job_id: job_id }, light());
    await until(async () => /Waiting for disk space/.test(String((await kit.job(job_id)).progress.detail)));
    expect(kit.store.manifest.totals.people).toBe(people);
    expect(String((await kit.job(job_id)).progress.detail)).toMatch(/carries on when the other job finishes or frees space/);
    free = 1e15;
    await run;
    expect((await kit.job(job_id)).status).toBe("done");
    expect(kit.store.manifest.totals.people).toBe(people - 10);
    await kit.pg.db.query("delete from public.directory_jobs where id = $1", [other]);
  });

  it("with no other job running it doesn't wait (DuckDB's watchdog keeps the floor, as before)", async () => {
    const e = await importCsv("Lane E", Array.from({ length: 5 }, (_, i) => `e${i}@lane.io,E ${i}`));
    await clearQueue();
    const task = makeLocalDirectoryDelete({ pg: kit.pg, store: kit.store, log, progressEveryMs: 10, freeBytes: () => 0, roomCheckMs: 20 });
    const { job_id } = await kit.rpc<{ job_id: string }>("admin_directory_delete_dataset", { dataset_in: e });
    await task({ directory_job_id: job_id }, light());
    expect((await kit.job(job_id)).status).toBe("done");
  });

  it("a light export holds the lock while it reads, so a switch can't remove files under it", async () => {
    let release!: () => void;
    const held = kit.store.withLock(() => new Promise<void>((r) => (release = r)));
    const dataDir = mkdtempSync(join(tmpdir(), "lane-export-"));
    const { jobId } = await queueDataJob(kit.pg, { kind: "data_export", userId: kit.admin, payload: { filters: {}, format: "csv", name: "Lane", key: "lane-1" }, detail: "Exporting" });
    const lane = await kit.pg.db.query<{ queue_name: string }>("select queue_name from graphile_worker.local_jobs where payload ->> 'directory_job_id' = $1", [jobId]);
    expect(lane.rows).toEqual([{ queue_name: LIGHT_QUEUE }]);
    const run = makeExportTask({ pg: kit.pg, log, store: kit.store, dataDir, progressEveryMs: 10 })({ directory_job_id: jobId }, light());
    await until(async () => (await kit.job(jobId)).progress.detail === "Waiting for another change to the directory to finish");
    release();
    await held;
    await run;
    const j = await kit.job(jobId);
    expect(j.status).toBe("done");
    const out = String((j.result!.result as { path: string }).path);
    expect(existsSync(out)).toBe(true);
    expect(readFileSync(out, "utf8")).toMatch(/c0@lane\.io/);
    await clearQueue();
  });

  it("emptying the trash and retention leave entries a trash or restore job is using", async () => {
    const restoring = (await kit.pg.db.query<{ id: string }>("insert into public.directory_jobs (kind, status, payload) values ('data_restore', 'queued', '{\"trash_id\": \"t-restore\"}') returning id")).rows[0]!.id;
    const saving = (await kit.pg.db.query<{ id: string }>("insert into public.directory_jobs (kind, status) values ('data_trash', 'running') returning id")).rows[0]!.id;
    const done = (await kit.pg.db.query<{ id: string }>("insert into public.directory_jobs (kind, status, payload) values ('data_restore', 'done', '{\"trash_id\": \"t-old\"}') returning id")).rows[0]!.id;
    expect([...(await trashInUse(kit.pg, "00000000-0000-0000-0000-000000000000"))].sort()).toEqual([saving, "t-restore"].sort());
    await kit.pg.db.query("delete from public.directory_jobs where id = any($1::uuid[])", [[restoring, saving, done]]);
  });

  it("two heavy jobs at once share DuckDB's one heavy cap; the everyday cap comes back after both", async () => {
    const duck = await openDuck({ tempDir: join(kit.tmp, "lane-duck"), threads: 1, memoryLimit: "2GB", everydayLimit: "256MB" });
    const cap = async () => {
      const c = await duck.connect();
      try {
        return (await rows<{ m: string }>(c, "select current_setting('memory_limit') as m"))[0]!.m;
      } finally {
        c.closeSync();
      }
    };
    try {
      const everyday = await cap();
      let endFirst!: () => void;
      let endSecond!: () => void;
      const first = duck.heavy(() => new Promise<void>((r) => (endFirst = r)));
      await until(() => !!endFirst);
      const heavy = await cap();
      expect(heavy).not.toBe(everyday);
      const second = duck.heavy(() => new Promise<void>((r) => (endSecond = r)));
      await until(() => !!endSecond);
      // Two jobs: still the one heavy cap for the whole database, not two.
      expect(await cap()).toBe(heavy);
      endFirst();
      await first;
      expect(await cap()).toBe(heavy);
      endSecond();
      await second;
      expect(await cap()).toBe(everyday);
    } finally {
      duck.close();
    }
  });
});
