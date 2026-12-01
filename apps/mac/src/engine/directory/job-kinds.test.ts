import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { SEARCH_SQL } from "./search";

// SEARCH_SQL adds the Mac-only directory_add_matching job kind to
// job_requests_kind_check. It must keep every kind the migrations allow.

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");
let pg: LocalPg;

const kinds = async () => {
  const def = (await pg.db.query<{ d: string }>("select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'job_requests_kind_check'")).rows[0]!.d;
  return def;
};

beforeAll(async () => {
  pg = await openLocalPg(null, MIGRATIONS);
}, 60_000);

afterAll(async () => {
  await pg.close();
});

describe("the job kinds on a Mac", () => {
  it("keeps the migrations' kinds and adds directory_add_matching, every launch", async () => {
    await pg.db.exec(SEARCH_SQL);
    await pg.db.exec(SEARCH_SQL);
    const def = await kinds();
    for (const k of ["site_audit", "enrich_company", "lead_search", "funding_search", "directory_add_matching"]) expect(def).toContain(k);
  });

  it("puts back the kinds enqueue_job accepts on a database an earlier launch narrowed", async () => {
    await pg.db.exec("alter table public.job_requests drop constraint job_requests_kind_check; alter table public.job_requests add constraint job_requests_kind_check check (kind = any ('{directory_add_matching}'::text[]))");
    await pg.db.exec(SEARCH_SQL);
    const def = await kinds();
    for (const k of ["site_audit", "enrich_company", "lead_search", "funding_search", "directory_add_matching"]) expect(def).toContain(k);
  });
});
