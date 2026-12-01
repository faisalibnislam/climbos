import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installDataSql } from "../data/index";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { MODEL_SQL } from "./model";

// Regression (2026-12-01, the 1.1.00 start-up "hang"): every launch sets
// directory_jobs_kind_check again. It used to list only the Directory's own
// kinds, so once Admin › Data's scheduled data_retention job had written a
// row, the next launch failed with "check constraint … is violated by some
// row" before the engine's server started, and the window sat on "Starting".

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");

let pg: LocalPg;

/** What main.ts runs on every launch, in its order: the Directory (index.ts, then merged.ts), then Admin › Data. */
async function launchSchema() {
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  await pg.db.exec(MODEL_SQL);
  await installDataSql(pg);
}

const insertJob = (kind: string) => pg.db.query("insert into public.directory_jobs (kind, status) values ($1, 'done')", [kind]);

beforeAll(async () => {
  pg = await openLocalPg(null, MIGRATIONS);
  await launchSchema();
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

describe("directory_jobs kinds across launches", () => {
  it("opens again after Admin › Data's jobs have run", async () => {
    await insertJob("data_retention");
    await insertJob("data_backup");
    await insertJob("directory_rebuild");
    // The next launch.
    await expect(launchSchema()).resolves.toBeUndefined();
    await expect(launchSchema()).resolves.toBeUndefined();
    const kinds = (await pg.db.query<{ kind: string }>("select kind from public.directory_jobs order by kind")).rows.map((r) => r.kind);
    expect(kinds).toEqual(["data_backup", "data_retention", "directory_rebuild"]);
  });

  it("still refuses kinds nobody runs", async () => {
    await expect(insertJob("worker_anything")).rejects.toThrow(/directory_jobs_kind_check/);
    await expect(insertJob("data_")).rejects.toThrow(/directory_jobs_kind_check/);
  });
});
