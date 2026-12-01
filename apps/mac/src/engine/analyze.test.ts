// Planner statistics on PGlite (analyze.ts): never analyzed tables and tables that changed a lot get
// analyzed; quiet ones are left alone.
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeStale } from "./analyze";

let db: PGlite;
// Statistics counters reach pg_stat_user_tables when a backend flushes them (at most once a second); force it.
const flush = async () => {
  await db.query("select pg_stat_force_next_flush()");
  await db.query("select 1");
};
const run = async () => {
  await flush();
  return analyzeStale(db as never, { yieldEach: async () => undefined });
};
const stats = async (t: string) =>
  (await db.query<{ analyzed: boolean; changed: number }>("select last_analyze is not null as analyzed, n_mod_since_analyze::int as changed from pg_stat_user_tables where relname = $1", [t])).rows[0]!;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create schema app;
    create table app."Fixture Big" (id int primary key, v text);
    create table public.fixture_quiet (id int primary key);
    create table public.fixture_empty (id int primary key);
    insert into app."Fixture Big" select g, 'v' || g from generate_series(1, 5000) g;
    insert into public.fixture_quiet select g from generate_series(1, 100) g;
  `);
});
afterAll(async () => db.close());

describe("analyzeStale", () => {
  it("analyzes tables that never were (PGlite has no autovacuum), then only those that changed a lot", async () => {
    // PGlite never analyzes by itself.
    await flush();
    expect((await stats("Fixture Big")).analyzed).toBe(false);
    const first = await run();
    expect(first.tables).toEqual(expect.arrayContaining(['app."Fixture Big"', "public.fixture_quiet"]));
    expect(first.tables).not.toContain("public.fixture_empty");
    expect((await stats("Fixture Big")).analyzed).toBe(true);
    expect((await run()).tables).toEqual([]);
    // A few changes don't; more than 50 + 10% do.
    await db.exec(`update app."Fixture Big" set v = 'x' where id <= 20`);
    expect((await run()).tables).toEqual([]);
    await db.exec(`update app."Fixture Big" set v = 'y' where id <= 1000`);
    expect((await run()).tables).toEqual(['app."Fixture Big"']);
  });
});
