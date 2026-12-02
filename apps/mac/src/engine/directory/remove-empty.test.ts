import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import { FAILED_IMPORT_KEEP_MS, removeFailedImports } from "./remove-empty";
import { openKit, type Kit } from "./testkit";

// Datasets with nothing in the Directory (failed or stopped imports) go at once: Delete, several at a time,
// "Remove failed imports", stopping an import that added nothing, and housekeeping after 7 days. Their temporary
// files go too; datasets with people still go through the directory_delete job.

let kit: Kit;
let full: string;

const csv = (name: string, lines: string[]) => {
  const f = join(kit.tmp, `${name}.csv`);
  writeFileSync(f, ["email,name", ...lines].join("\n"));
  return f;
};

async function importCsv(name: string, lines: string[]) {
  const { job_id, dataset_id } = await kit.rpc<{ job_id: string; dataset_id: string }>("climbos_directory_import_local", { name, path: csv(name, lines), mapping: guessDirectoryMapping(["email", "name"]) });
  await kit.importTask({ directory_job_id: job_id }, kit.helpers());
  return dataset_id;
}

/** An import that failed before adding anything, with a staging folder and a rejects file left behind. */
async function failedImport(name: string, daysAgo = 0) {
  const { job_id, dataset_id } = await kit.rpc<{ job_id: string; dataset_id: string }>("climbos_directory_import_local", { name, path: csv(name, ["x@f.io,X"]), mapping: guessDirectoryMapping(["email", "name"]) });
  await kit.pg.db.query("update public.directory_jobs set status = 'failed', error = 'Stopped by staff.', finished_at = now() where id = $1", [job_id]);
  await kit.pg.db.query(`update public.directory_datasets set status = 'failed', error = 'Import stopped by staff.', updated_at = now() - ($2 || ' days')::interval where id = $1`, [dataset_id, String(daysAgo)]);
  mkdirSync(join(kit.store.root, "imports", job_id), { recursive: true });
  writeFileSync(join(kit.store.root, "imports", job_id, "stage-0.parquet"), "x");
  mkdirSync(join(kit.store.root, "rejects"), { recursive: true });
  writeFileSync(join(kit.store.root, "rejects", `${dataset_id}.csv`), "x");
  return { dataset: dataset_id, job: job_id };
}

const exists = async (id: string) => (await kit.pg.db.query("select 1 from public.directory_datasets where id = $1", [id])).rows.length > 0;

beforeAll(async () => {
  kit = await openKit();
  full = await importCsv("Full", Array.from({ length: 20 }, (_, i) => `p${i}@full.io,P ${i}`));
}, 120_000);

afterAll(() => kit?.close());

describe("removing datasets with nothing in the Directory", () => {
  it("Delete removes a failed import at once, with its temporary files, and audits it", async () => {
    const f = await failedImport("Failed one");
    const r = await kit.rpc<{ removed?: boolean; queued: boolean; job_id: string | null }>("admin_directory_delete_dataset", { dataset_in: f.dataset });
    expect(r).toMatchObject({ removed: true, queued: false, job_id: null });
    expect(await exists(f.dataset)).toBe(false);
    expect(existsSync(join(kit.store.root, "imports", f.job))).toBe(false);
    expect(existsSync(join(kit.store.root, "rejects", `${f.dataset}.csv`))).toBe(false);
    const audit = (await kit.pg.db.query<{ details: { at_once: boolean; reason: string } }>("select details from public.audit_log where target_id = $1 and action = 'admin.directory_dataset_deleted'", [f.dataset])).rows[0];
    expect(audit?.details).toMatchObject({ at_once: true, reason: "delete" });
  });

  it("a delete stuck in the queue behind a long job finishes at once", async () => {
    const f = await failedImport("Stuck");
    // Queued as before this change: a directory_delete job waiting its turn.
    await kit.pg.db.query("insert into public.directory_jobs (kind, dataset_id, payload, progress) values ('directory_delete', $1, '{}'::jsonb, '{}'::jsonb)", [f.dataset]);
    const r = await kit.rpc<{ removed?: boolean }>("admin_directory_delete_dataset", { dataset_in: f.dataset });
    expect(r.removed).toBe(true);
    expect(await exists(f.dataset)).toBe(false);
  });

  it("a dataset with people still goes through the delete job", async () => {
    const r = await kit.rpc<{ removed?: boolean; queued: boolean; job_id: string }>("admin_directory_delete_dataset", { dataset_in: full });
    expect(r).toMatchObject({ queued: true });
    expect(r.removed).toBeUndefined();
    await kit.pg.db.query("delete from public.directory_jobs where id = $1", [r.job_id]);
  });

  it("several at once: empty ones go, ones with people are queued", async () => {
    const f = await failedImport("Bulk empty");
    const r = await kit.rpc<{ removed: number; queued: number; skipped: unknown[] }>("climbos_directory_delete_datasets", { ids: [f.dataset, full] });
    expect(r).toEqual({ removed: 1, queued: 1, skipped: [] });
    expect(await exists(f.dataset)).toBe(false);
    await kit.pg.db.query("delete from public.directory_jobs where dataset_id = $1 and kind = 'directory_delete'", [full]);
  });

  it("Remove failed imports takes every failed import with nothing in the Directory, and nothing else", async () => {
    const one = await failedImport("Failed A");
    const two = await failedImport("Failed B");
    const r = await kit.rpc<{ removed: number; names: string[] }>("climbos_directory_remove_failed_imports", {});
    expect(r.names.sort()).toEqual(["Failed A", "Failed B"]);
    expect(await exists(one.dataset)).toBe(false);
    expect(await exists(two.dataset)).toBe(false);
    expect(await exists(full)).toBe(true);
  });

  it("stopping an import that hasn't added anything removes it instead of leaving it failed", async () => {
    const { job_id, dataset_id } = await kit.rpc<{ job_id: string; dataset_id: string }>("climbos_directory_import_local", { name: "Stop me", path: csv("Stop me", ["s@s.io,S"]), mapping: guessDirectoryMapping(["email", "name"]) });
    await kit.rpc("admin_directory_stop_job", { job_in: job_id });
    expect(await exists(dataset_id)).toBe(false);
  });

  it("housekeeping removes failed imports a week after they failed, not before", async () => {
    const old = await failedImport("Old failure", 8);
    const fresh = await failedImport("Fresh failure", 1);
    const removed = await removeFailedImports({ pg: kit.pg, store: kit.store }, { by: null, reason: "housekeeping", before: new Date(Date.now() - FAILED_IMPORT_KEEP_MS) });
    expect(removed).toEqual(["Old failure"]);
    expect(await exists(old.dataset)).toBe(false);
    expect(await exists(fresh.dataset)).toBe(true);
  });

  it("only the owner can remove", async () => {
    const other = "00000000-0000-4000-8000-0000000000aa";
    expect((await kit.call("climbos_directory_remove_failed_imports", {}, other)).status).toBeGreaterThanOrEqual(400);
    expect((await kit.call("climbos_directory_delete_datasets", { ids: [full] }, other)).status).toBeGreaterThanOrEqual(400);
  });
});
