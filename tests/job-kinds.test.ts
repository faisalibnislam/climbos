import { describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { DIRECTORY_REQUEST_KINDS, MIGRATION_JOB_KINDS, SEARCH_SQL } from "../apps/mac/src/engine/directory/search";
import { freshDatabase } from "./db";

async function kinds(db: PGlite): Promise<string[]> {
  const r = await db.query<{ def: string }>(
    "select pg_get_constraintdef(c.oid) as def from pg_constraint c where c.conname = 'job_requests_kind_check'",
  );
  const def = r.rows[0]!.def;
  const out = new Set<string>();
  for (const m of def.matchAll(/'([a-z_]+)'/g)) out.add(m[1]!);
  const arr = /'\{([a-z_,]*)\}'/.exec(def);
  if (arr) for (const k of arr[1]!.split(",")) if (k) out.add(k);
  return [...out].sort();
}

describe("job_requests kinds in the Mac app", () => {
  it("MIGRATION_JOB_KINDS covers every kind the migrations allow (add new kinds to it)", async () => {
    const db = await freshDatabase();
    const fresh = await kinds(db);
    expect(fresh.filter((k) => !(MIGRATION_JOB_KINDS as readonly string[]).includes(k))).toEqual([]);
  }, 120_000);

  it("the directory's rebuild keeps every kind and adds its own, run after run", async () => {
    const db = await freshDatabase();
    await db.exec(SEARCH_SQL);
    await db.exec(SEARCH_SQL);
    expect(await kinds(db)).toEqual([...MIGRATION_JOB_KINDS, ...DIRECTORY_REQUEST_KINDS].sort());
  }, 120_000);

  it("repairs a database the old rebuild damaged (only its own kind left)", async () => {
    const db = await freshDatabase();
    await db.exec(`alter table public.job_requests drop constraint job_requests_kind_check;
      alter table public.job_requests add constraint job_requests_kind_check check (kind = any ('{directory_add_matching}'::text[]))`);
    await db.exec(SEARCH_SQL);
    expect(await kinds(db)).toEqual([...MIGRATION_JOB_KINDS, ...DIRECTORY_REQUEST_KINDS].sort());
  }, 120_000);
});
