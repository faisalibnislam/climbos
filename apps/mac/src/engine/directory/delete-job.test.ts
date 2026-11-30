import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import { openKit, type Kit } from "./testkit";

// Deleting a dataset in the Mac app runs as a directory_delete job on the
// local queue: progress with stage, detail, percent and time left; resumes
// after climbOS quits; staff can stop it; the same rule as the SQL function.

let kit: Kit;
let a: string;
let b: string;

async function importCsv(name: string, lines: string[]) {
  const f = join(kit.tmp, `${name}.csv`);
  writeFileSync(f, ["email,name", ...lines].join("\n"));
  const { job_id, dataset_id } = await kit.rpc<{ job_id: string; dataset_id: string }>("climbos_directory_import_local", { name, path: f, mapping: guessDirectoryMapping(["email", "name"]) });
  await kit.importTask({ directory_job_id: job_id }, kit.helpers());
  expect((await kit.job(job_id)).status).toBe("done");
  return dataset_id;
}

beforeAll(async () => {
  kit = await openKit();
  // A: 200 people, 50 of them also in B.
  a = await importCsv("Dataset A", Array.from({ length: 200 }, (_, i) => `a${i}@del.io,A ${i}`));
  b = await importCsv("Dataset B", Array.from({ length: 50 }, (_, i) => `a${i}@del.io,B ${i}`));
}, 120_000);

afterAll(() => kit?.close());

const versions = () => readdirSync(join(kit.store.root, "people"));

describe("deleting a dataset", () => {
  let jobId: string;

  it("queues a job instead of rewriting the directory in the request (once per dataset)", async () => {
    const r = await kit.rpc<{ job_id: string; queued: boolean; people_removed: number }>("admin_directory_delete_dataset", { dataset_in: a });
    expect(r).toMatchObject({ queued: true, people_removed: 0 });
    jobId = r.job_id;
    const again = await kit.rpc<{ job_id: string }>("admin_directory_delete_dataset", { dataset_in: a });
    expect(again.job_id).toBe(jobId);
    const j = await kit.job(jobId);
    expect(j).toMatchObject({ status: "queued", dataset_id: a, payload: { dataset_id: a, dataset_name: "Dataset A" } });
    expect(j.progress.stage).toBe("Waiting to start");
    // Nothing changed yet.
    expect(kit.store.manifest.totals.people).toBe(200);
    expect(await kit.rpc<{ kind: string }[]>("climbos_directory_jobs")).toEqual(expect.arrayContaining([expect.objectContaining({ id: jobId, kind: "directory_delete" })]));
  });

  it("pauses when climbOS quits mid-rewrite, leaving the directory as it was", async () => {
    const before = versions();
    const stop = new AbortController();
    const withLock = kit.store.withLock.bind(kit.store);
    // Quit just as the rewrite starts.
    kit.store.withLock = (fn) => {
      stop.abort();
      return withLock(fn);
    };
    try {
      await expect(kit.deleteTask({ directory_job_id: jobId }, kit.helpers(stop.signal))).rejects.toThrow(/carries on/);
    } finally {
      kit.store.withLock = withLock;
    }
    const j = await kit.job(jobId);
    expect(j.status).toBe("queued");
    expect(j.progress).toMatchObject({ stage: "Paused", people_removed: 150, people_kept: 50, checkpoint: { phase: "write" } });
    expect(versions()).toEqual(before);
    expect(kit.store.manifest.totals.people).toBe(200);
  });

  it("carries on at the next launch with a live bar, then removes the dataset", async () => {
    // Slows the rewrite down enough for the bar to be seen mid-way (a 300M directory takes minutes).
    const writeVersion = kit.store.writeVersion.bind(kit.store);
    kit.store.writeVersion = async (...args) => {
      await new Promise((r) => setTimeout(r, 80));
      return writeVersion(...args);
    };
    const seen = await kit.watching(jobId, () => kit.deleteTask({ directory_job_id: jobId }, kit.helpers())).finally(() => (kit.store.writeVersion = writeVersion));
    const j = await kit.job(jobId);
    expect(j.error).toBeNull();
    expect(j.status).toBe("done");
    expect(j.dataset_id).toBeNull();
    expect(j.result).toMatchObject({ people_removed: 150, people_kept: 50, stage: "Done", percent: 100 });
    expect(seen.map((p) => p.stage)).toEqual(expect.arrayContaining(["Writing Parquet"]));
    expect(seen.some((p) => p.stage === "Writing Parquet" && /Writing 50 people without Dataset A/.test(String(p.detail)))).toBe(true);
    const pct = seen.map((p) => Number(p.percent)).filter(Number.isFinite);
    expect(pct.some((x) => x > 0 && x < 100)).toBe(true);
    expect(j.result!.history).toEqual(expect.arrayContaining(["Counting people", "Writing Parquet", "Finishing"]));
    // People only in A are gone; people also in B stay, with B alone in their provenance.
    expect(kit.store.manifest.totals.people).toBe(50);
    expect(await kit.parquet(`select count(*) as n from $people where list_contains(dataset_ids, '${a}')`)).toEqual([{ n: 0 }]);
    expect(await kit.parquet(`select count(*) as n from $people where dataset_ids = ['${b}']`)).toEqual([{ n: 50 }]);
    expect((await kit.pg.db.query("select 1 from public.directory_datasets where id = $1", [a])).rows).toHaveLength(0);
    expect(existsSync(join(kit.store.root, "rejects", `${a}.csv`))).toBe(false);
    const audit = await kit.pg.db.query<{ action: string; actor_id: string | null }>("select action, actor_id from public.audit_log where target_id = $1 order by created_at", [a]);
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(["admin.directory_dataset_delete_started", "admin.directory_dataset_deleted"]));
    expect(audit.rows.every((r) => r.actor_id === kit.admin)).toBe(true);
    expect(versions()).toHaveLength(1);
  });

  it("can be stopped by staff, keeping the dataset and the directory as they were", async () => {
    const { job_id } = await kit.rpc<{ job_id: string }>("admin_directory_delete_dataset", { dataset_in: b });
    const withLock = kit.store.withLock.bind(kit.store);
    kit.store.withLock = async (fn) => {
      await kit.rpc("admin_directory_stop_job", { job_in: job_id });
      return withLock(fn);
    };
    try {
      await kit.deleteTask({ directory_job_id: job_id }, kit.helpers());
    } finally {
      kit.store.withLock = withLock;
    }
    const j = await kit.job(job_id);
    expect(j).toMatchObject({ status: "failed", error: "Stopped by staff." });
    expect((await kit.pg.db.query("select 1 from public.directory_datasets where id = $1", [b])).rows).toHaveLength(1);
    expect(kit.store.manifest.totals.people).toBe(50);
    expect(versions()).toHaveLength(1);
  });

  it("refuses while the dataset is importing, and only platform owners may delete", async () => {
    const f = join(kit.tmp, "slow.csv");
    writeFileSync(f, "email\nx@y.io\n");
    const { dataset_id } = await kit.rpc<{ dataset_id: string }>("climbos_directory_import_local", { name: "Importing", path: f, mapping: { "0": "email" } });
    const r = await kit.call("admin_directory_delete_dataset", { dataset_in: dataset_id });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toMatch(/importing/);
    const stranger = (await kit.pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('x@example.com', '{}') returning id")).rows[0]!.id;
    expect((await kit.call("admin_directory_delete_dataset", { dataset_in: b }, stranger)).status).toBeGreaterThanOrEqual(400);
  });
});

describe("deleting the last dataset", () => {
  it("leaves an empty directory", async () => {
    const { job_id } = await kit.rpc<{ job_id: string }>("admin_directory_delete_dataset", { dataset_in: b });
    await kit.deleteTask({ directory_job_id: job_id }, kit.helpers());
    expect((await kit.job(job_id)).result).toMatchObject({ people_removed: 50, people_kept: 0 });
    expect(kit.store.manifest).toMatchObject({ people: null, totals: { people: 0 } });
    expect(versions()).toEqual([]);
    expect(await kit.parquet("select count(*) as n from $people")).toEqual([{ n: 0 }]);
  });
});
