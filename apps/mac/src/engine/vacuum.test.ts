// Dead rows on PGlite (vacuum.ts): tables past autovacuum's threshold get vacuumed at a quiet time, one
// statement per table, within a budget; the space comes back (or is reused) and the event loop isn't held long.
// CLIMBOS_VACUUM_PERF=1 runs a bigger churn (job queue, signals, website visits) and prints the numbers.
import { PGlite } from "@electric-sql/pglite";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startAnalyzer } from "./analyze";
import { DEAD_TABLES_SQL, vacuumDead, vacuumDue } from "./vacuum";

let db: PGlite;
// Statistics counters reach pg_stat_user_tables when a backend flushes them; force it.
const flush = async () => {
  await db.query("select pg_stat_force_next_flush()");
  await db.query("select 1");
};
const size = async (t: string) => Number((await db.query<{ b: number }>("select pg_total_relation_size($1::regclass)::float8 as b", [t])).rows[0]!.b);
const dead = async (t: string) => Number((await db.query<{ n: number }>("select n_dead_tup::float8 as n from pg_stat_user_tables where relid = $1::regclass", [t])).rows[0]!.n);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create schema app;
    create table app."Fixture Queue" (id bigserial primary key, kind text not null, payload jsonb not null, done boolean not null default false);
    create table public.fixture_quiet (id int primary key, v text);
    insert into public.fixture_quiet select g, 'v' || g from generate_series(1, 2000) g;
  `);
});
afterAll(async () => db.close());

describe("vacuumDead", () => {
  it("vacuums a table past 50 + 20% dead rows, gives back emptied pages and leaves quiet tables alone", async () => {
    await db.exec(`insert into app."Fixture Queue" (kind, payload) select 'job', jsonb_build_object('n', g, 'pad', repeat('x', 200)) from generate_series(1, 20000) g`);
    // Done jobs are deleted (the queue's churn); a few rows of the quiet table change.
    await db.exec(`delete from app."Fixture Queue" where id > 2000`);
    await db.exec(`update public.fixture_quiet set v = 'w' where id <= 10`);
    await flush();
    expect(await vacuumDue(db as never)).toBe(true);
    const before = await size('app."Fixture Queue"');
    const r = await vacuumDead(db as never, { yieldEach: async () => undefined });
    expect(r.tables.map((t) => t.name)).toEqual(['app."Fixture Queue"']);
    expect(r.tables[0]!.dead).toBeGreaterThanOrEqual(18000);
    const after = await size('app."Fixture Queue"');
    expect(after).toBeLessThan(before * 0.3);
    expect(r.freedBytes).toBe(before - after);
    await flush();
    expect(await dead('app."Fixture Queue"')).toBe(0);
    expect(await vacuumDue(db as never)).toBe(false);
  });

  it("lets a churning table reuse its space instead of growing", async () => {
    await db.exec(`create table public.fixture_churn (id bigserial primary key, payload text not null)`);
    await db.exec(`insert into public.fixture_churn (payload) select repeat('y', 300) from generate_series(1, 5000)`);
    const cycle = async (vacuum: boolean) => {
      // Half the rows replaced (the oldest, as a queue or a pruned history): their pages hold dead rows a vacuum makes reusable.
      await db.exec(`delete from public.fixture_churn where id in (select id from public.fixture_churn order by id limit 2500)`);
      if (vacuum) {
        await flush();
        await vacuumDead(db as never, { minDead: 100, yieldEach: async () => undefined });
      }
      await db.exec(`insert into public.fixture_churn (payload) select repeat('y', 300) from generate_series(1, 2500)`);
    };
    const start = await size("public.fixture_churn");
    for (let i = 0; i < 4; i++) await cycle(true);
    const withVacuum = await size("public.fixture_churn");
    for (let i = 0; i < 4; i++) await cycle(false);
    const without = await size("public.fixture_churn");
    // Vacuumed, the dead rows' space is reused and the table grows little; without, every cycle adds about half again.
    expect(without - withVacuum).toBeGreaterThan(3 * (withVacuum - start));
  });

  it("stops starting tables once its budget is used, and when the engine stops", async () => {
    await db.exec(`
      create table public.fixture_a (id int primary key); create table public.fixture_b (id int primary key);
      insert into public.fixture_a select g from generate_series(1, 3000) g; insert into public.fixture_b select g from generate_series(1, 3000) g;
      delete from public.fixture_a; delete from public.fixture_b;
    `);
    await flush();
    const r = await vacuumDead(db as never, { budgetMs: -1, yieldEach: async () => undefined });
    expect(r.tables).toEqual([]);
    expect(r.left).toBeGreaterThanOrEqual(2);
    const s = await vacuumDead(db as never, { stopped: () => true, yieldEach: async () => undefined });
    expect(s.tables).toEqual([]);
    const all = await vacuumDead(db as never, { yieldEach: async () => undefined });
    expect(all.tables.map((t) => t.name).sort()).toEqual(expect.arrayContaining(["public.fixture_a", "public.fixture_b"]));
  });

  it("picks tables from the statistics, not a list (quoted names included)", () => {
    expect(DEAD_TABLES_SQL).toContain("pg_stat_user_tables");
    expect(DEAD_TABLES_SQL).toContain("format('%I.%I'");
  });
});

describe("startAnalyzer's vacuum", () => {
  it("vacuums in a round only when the engine is quiet", async () => {
    await db.exec(`create table public.fixture_round (id int primary key); insert into public.fixture_round select g from generate_series(1, 4000) g; delete from public.fixture_round;`);
    await flush();
    const logs: string[] = [];
    let quiet = false;
    let rounds = 0;
    const waitRound = (n: number) =>
      new Promise<void>((resolve) => {
        const t = setInterval(() => {
          if (rounds >= n) {
            clearInterval(t);
            resolve();
          }
        }, 5);
      });
    let stopped = false;
    const stop = startAnalyzer({
      db: db as never,
      log: (m) => logs.push(m),
      stopped: () => stopped,
      firstMs: 0,
      everyMs: 10,
      quiet: async () => quiet,
      onRound: () => (rounds += 1),
    });
    await waitRound(1);
    expect(logs.some((l) => l.startsWith("vacuumed"))).toBe(false);
    quiet = true;
    await waitRound(rounds + 2);
    stopped = true;
    stop();
    expect(logs.find((l) => l.startsWith("vacuumed"))).toMatch(/^vacuumed \d+ tables? in \d+ ms \(longest \d+ ms, [\d.]+ MB given back/);
  });
});

describe.runIf(process.env.CLIMBOS_VACUUM_PERF === "1")("vacuum probe (bigger churn)", () => {
  it("frees space and holds the event loop briefly", async () => {
    const p = new PGlite();
    await p.exec(`
      create table public.job_requests (id bigserial primary key, kind text, payload jsonb, status text, created_at timestamptz default now());
      create table public.company_signals (id bigserial primary key, company int, kind text, title text, detail jsonb, relevance real);
      create table public.site_page_views (id bigserial primary key, visitor int, day date, path text, views int);
      create index on public.company_signals (company); create index on public.site_page_views (visitor, day);
      insert into public.company_signals (company, kind, title, detail) select g % 5000, 'news', 'Fixture headline ' || g, jsonb_build_object('pad', repeat('s', 150)) from generate_series(1, 20000) g;
      insert into public.site_page_views (visitor, day, path, views) select g % 3000, current_date - (g % 60), '/fixture/' || (g % 50), 1 from generate_series(1, 60000) g;
    `);
    // A week of queue churn: 60,000 jobs queued and deleted when done; signals rescored; old visits pruned.
    for (let i = 0; i < 6; i++) {
      await p.exec(`insert into public.job_requests (kind, payload, status) select 'intel_refresh', jsonb_build_object('pad', repeat('j', 200)), 'done' from generate_series(1, 10000)`);
      await p.exec(`delete from public.job_requests where status = 'done'`);
    }
    await p.exec(`update public.company_signals set relevance = 0.5, detail = detail || '{"topic_by":"rules"}'`);
    await p.exec(`delete from public.site_page_views where day < current_date - 30`);
    await p.query("select pg_stat_force_next_flush()");
    await p.query("select 1");
    const dbBefore = Number((await p.query<{ b: number }>("select pg_database_size(current_database())::float8 as b")).rows[0]!.b);
    const h = monitorEventLoopDelay({ resolution: 5 });
    h.enable();
    const r = await vacuumDead(p as never, { budgetMs: 60_000 });
    h.disable();
    const dbAfter = Number((await p.query<{ b: number }>("select pg_database_size(current_database())::float8 as b")).rows[0]!.b);
    console.log(
      JSON.stringify({ tables: r.tables, totalMs: r.ms, longestMs: r.maxMs, freedMB: +(r.freedBytes / 1_048_576).toFixed(1), dbBeforeMB: +(dbBefore / 1_048_576).toFixed(1), dbAfterMB: +(dbAfter / 1_048_576).toFixed(1), eventLoopMaxDelayMs: Math.round(h.max / 1e6) }),
    );
    expect(r.freedBytes).toBeGreaterThan(0);
    await p.close();
  }, 300_000);
});
