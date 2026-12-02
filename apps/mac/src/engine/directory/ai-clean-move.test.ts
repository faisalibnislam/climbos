import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { applyChanges, changesSince, installSync, myVector } from "../sync/store";
import { makeLocalDirectoryAiClean } from "./ai-clean/job";
import { freshMove, machineRowsLeft, moveToCache, queueAiCleanMove } from "./ai-clean/move";
import { AI_CLEAN_SQL } from "./ai-clean/schema";
import { lit, openDuck, rows, type Duck } from "./duck";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { DirectoryModel } from "./merged";
import { DirectoryStore } from "./store";

// The one-time move of the AI clean-up's machine results out of Postgres into
// the Parquet value cache (ai-clean/move.ts): in batches, resumable, nothing sent
// to teammates as deletes, people's decisions left where they are, the sync log's
// copies cleared with each origin's newest entry kept, the table shrunk, and the
// apply step reading the cache afterwards.

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");
const N = 12_000;
const TABLE = "public.directory_clean_values";

let pg: LocalPg;
let teammate: LocalPg;
let duck: Duck;
let store: DirectoryStore;
let model: DirectoryModel;
let admin: string;
let tmp: string;

const count = async (db: PGlite, sql: string, params: unknown[] = []) => Number((await db.query<{ n: number }>(sql, params)).rows[0]!.n);
const machineInPg = () => count(pg.db, `select count(*)::int as n from ${TABLE} where status in ('auto', 'review', 'none')`);
const cached = async (where = "true") => {
  const c = await model.connect();
  try {
    return await rows<Record<string, unknown>>(c, `select * from ${model.clean.cache.sql()} where ${where}`);
  } finally {
    c.closeSync();
  }
};
async function pull(from: PGlite, to: PGlite): Promise<number> {
  let n = 0;
  for (;;) {
    const { changes, more } = await changesSince(from, await myVector(to), 2000);
    n += await applyChanges(to, changes);
    if (!more) return n;
  }
}
const runJob = async (id: string, signal?: AbortSignal) =>
  makeLocalDirectoryAiClean({ db: pg.db, model, progressEveryMs: 10 })({ directory_job_id: id }, { job: { attempts: 1, max_attempts: 3 }, abortSignal: signal });

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "dir-aiclean-move-"));
  pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('owner@example.com', '{}') returning id")).rows[0]!.id;
  duck = await openDuck({ tempDir: join(tmp, "duck-tmp"), threads: 2, memoryLimit: "1GB" });
  store = new DirectoryStore(join(tmp, "directory"), duck);
  model = await DirectoryModel.open(store, pg.db);
  await installSync(pg.db, "mac-a");
  // What 1.2.06 left: every value the pass worked on as a synced row (each write also a sync change and version).
  await pg.db.query(
    `insert into ${TABLE} (field, value_key, value, suggestion, cleaned_by, confidence, model, pipeline, stage, status, rows_seen, run_id, batch)
     select f, 'v' || lpad(i::text, 6, '0'), 'Value ' || i,
            case f when 'title' then '{"seniority":"head","department":"sales"}'::jsonb when 'industry' then '{"industry":"software"}'::jsonb
                   when 'place' then '{"city":"Austin","state":"TX","country":"US"}'::jsonb else '{"name":"Acme"}'::jsonb end,
            'rule', 0.9, 'rules@1', 'r1|e5:-|gl:-|qw:-', 3, (array['auto', 'auto', 'auto', 'review', 'none'])[1 + i % 5], 1 + i % 7, '00000000-0000-4000-8000-0000000000aa', 1
       from generate_series(1, ${N}) i, lateral (select (array['title', 'industry', 'place', 'company'])[1 + i % 4] as f) x`,
  );
  // People's decisions: these stay.
  await pg.db.query(
    `insert into ${TABLE} (field, value_key, value, suggestion, cleaned_by, confidence, model, pipeline, stage, status, rows_seen, decided_by, decided_at)
     values ('title', 'd1', 'Jefa de ventas', '{"seniority":"head","department":"sales"}', 'e5', 0.95, 'e5', 'r1', 3, 'accepted', 4, $1, now()),
            ('title', 'd2', 'Barista', '{"seniority":"staff","department":"sales"}', 'e5', 0.94, 'e5', 'r1', 3, 'rejected', 2, $1, now()),
            ('place', 'd3', 'Springfield', '{"city":"Springfield","state":"IL","country":"US"}', 'rule', 0.9, 'rules@1', 'r1', 3, 'undone', 1, $1, now())`,
    [admin],
  );
  // A teammate's Mac had everything already.
  teammate = await openLocalPg(null, MIGRATIONS);
  await teammate.db.exec(AI_CLEAN_SQL);
  await installSync(teammate.db, "mac-b");
  await pull(pg.db, teammate.db);
}, 180_000);

afterAll(async () => {
  await store?.settled();
  duck?.close();
  await pg?.close();
  await teammate?.close();
});

describe("moving the clean-up's values out of Postgres", () => {
  const progress = freshMove();
  let vectorBefore: Record<string, string> = {};

  it("starts with every value in Postgres and in the sync log", async () => {
    vectorBefore = await myVector(pg.db);
    expect(await machineInPg()).toBe(N);
    expect(await count(pg.db, `select count(*)::int as n from climbos_sync.changes where tbl = '${TABLE}'`)).toBe(N + 3);
    expect(await count(teammate.db, `select count(*)::int as n from ${TABLE}`)).toBe(N + 3);
    expect(await machineRowsLeft(pg.db)).toBe(true);
  });

  it("moves in batches and carries on from where it stopped", async () => {
    let flushes = 0;
    const deps = {
      db: pg.db,
      cache: model.clean.cache,
      connect: () => model.connect(),
      progress,
      save: async () => void flushes++,
      onStage: () => {},
      pageRows: 500,
      flushRows: 2_000,
      logRows: 1_000,
    };
    // Stopped after the first file of 2,000 values.
    expect(await moveToCache({ ...deps, stop: () => flushes >= 1 })).toBe(false);
    const movedFirst = N - (await machineInPg());
    expect(movedFirst).toBeGreaterThanOrEqual(2_000);
    expect(movedFirst).toBeLessThan(N);
    expect((await cached()).length).toBeGreaterThanOrEqual(movedFirst);
    expect(progress.after).not.toBeNull();
    // Carries on from its saved key.
    expect(await moveToCache({ ...deps, stop: () => false })).toBe(true);
    expect(progress.step).toBe("done");
    expect(await machineInPg()).toBe(0);
  });

  it("keeps every value with its status and suggestion, and leaves people's decisions in Postgres", async () => {
    const all = await cached();
    expect(all).toHaveLength(N);
    const byStatus = Object.fromEntries(["auto", "review", "none"].map((s) => [s, all.filter((r) => r.status === s).length]));
    expect(byStatus).toEqual({ auto: (N * 3) / 5, review: N / 5, none: N / 5 });
    const v7 = all.find((r) => r.value_key === "v000007")!;
    expect(v7).toMatchObject({ field: "company", value: "Value 7", status: "auto", rows_seen: 1, run_id: "00000000-0000-4000-8000-0000000000aa", batch: 1, stage: 3 });
    expect(JSON.parse(String(v7.suggestion))).toEqual({ name: "Acme" });
    expect(Number(v7.status_at)).toBeGreaterThan(0);
    expect((await pg.db.query<{ value_key: string; status: string }>(`select value_key, status from ${TABLE} order by value_key`)).rows).toEqual([
      { value_key: "d1", status: "accepted" },
      { value_key: "d2", status: "rejected" },
      { value_key: "d3", status: "undone" },
    ]);
  });

  it("clears the sync log's copies (keeping decisions and each origin's newest entry) and sends teammates no deletes", async () => {
    expect(progress.log_deleted).toBe(N);
    expect(await count(pg.db, `select count(*)::int as n from climbos_sync.changes where tbl = '${TABLE}'`)).toBe(3);
    expect(await count(pg.db, `select count(*)::int as n from climbos_sync.changes where tbl = '${TABLE}' and op = 'delete'`)).toBe(0);
    expect(await count(pg.db, `select count(*)::int as n from climbos_sync.versions where tbl = '${TABLE}'`)).toBe(3);
    expect(await myVector(pg.db)).toEqual(vectorBefore);
    // The teammate pulls: nothing to apply, its copies stay (its own climbOS moves them the same way).
    expect(await pull(pg.db, teammate.db)).toBe(0);
    expect(await count(teammate.db, `select count(*)::int as n from ${TABLE}`)).toBe(N + 3);
  });

  it("the apply step reads the cache: searches get every applied value and the accepted decision", async () => {
    const id = (await pg.db.query<{ id: string }>("insert into public.directory_jobs (kind, payload, progress) values ('directory_ai_clean', '{\"mode\":\"apply\"}', '{}') returning id")).rows[0]!.id;
    await runJob(id);
    expect((await pg.db.query<{ status: string }>("select status from public.directory_jobs where id = $1", [id])).rows[0]!.status).toBe("done");
    const ov = model.clean.sql()!;
    const c = await model.connect();
    try {
      const titles = await rows<{ key: string; seniority: string }>(c, `select key, seniority from ${ov.title} order by key`);
      // Auto titles (every 5th value of each field is review, every 5th none) plus the accepted d1; not the rejected d2.
      const autoTitles = (await cached("field = 'title' and status = 'auto'")).length;
      expect(titles).toHaveLength(autoTitles + 1);
      expect(titles.find((t) => t.key === "d1")).toEqual({ key: "d1", seniority: "head" });
      expect(titles.find((t) => t.key === "d2")).toBeUndefined();
      // The undone place stays out.
      expect((await rows(c, `select * from ${ov.place} where key = 'd3'`)).length).toBe(0);
    } finally {
      c.closeSync();
    }
  });

  it("a bulk decision is one synced row, and reaches the teammate", async () => {
    await pg.db.query("insert into public.directory_clean_scopes (kind, field, decided_by) values ('undo', 'industry', $1)", [admin]);
    const n = await pull(pg.db, teammate.db);
    expect(n).toBe(1);
    expect(await count(teammate.db, "select count(*)::int as n from public.directory_clean_scopes where kind = 'undo' and field = 'industry'")).toBe(1);
  });

  it("values a teammate's older climbOS syncs in are moved by the next job", async () => {
    // Mac C (an older climbOS) worked out a value: it arrives as a machine row.
    await applyChanges(pg.db, [
      {
        hlc: "9999999999999-0000-mac-c",
        origin: "mac-c",
        tbl: TABLE,
        pk: { field: "title", value_key: "from-c" },
        op: "upsert",
        row: { field: "title", value_key: "from-c", value: "Jefe de compras", suggestion: { seniority: "head", department: "procurement" }, context: {}, cleaned_by: "rule", confidence: 0.95, model: "rules@1", pipeline: "r1|e5:-|gl:-|qw:-", stage: 3, status: "auto", reason: "", rows_seen: 3, first_dataset: null, run_id: null, batch: 1, decided_by: null, decided_at: null, updated_at: new Date().toISOString() },
      },
    ]);
    expect(await machineInPg()).toBe(1);
    const id = (await queueAiCleanMove(pg.db, { dispatch: false }))!;
    expect(id).toBeTruthy();
    await runJob(id);
    const job = (await pg.db.query<{ status: string; progress: { move?: { moved: number; step: string } } }>("select status, progress from public.directory_jobs where id = $1", [id])).rows[0]!;
    expect(job.status).toBe("done");
    expect(job.progress.move).toMatchObject({ moved: 1, step: "done" });
    expect(await machineInPg()).toBe(0);
    expect((await cached(`value_key = ${lit("from-c")}`))[0]).toMatchObject({ status: "auto", rows_seen: 3 });
    // Nothing left: no job queued at the next start.
    expect(await queueAiCleanMove(pg.db, { dispatch: false })).toBeNull();
  });

  it("a quit during the move pauses the job and the next launch carries on", async () => {
    await pg.db.query(
      `insert into ${TABLE} (field, value_key, value, suggestion, cleaned_by, confidence, model, pipeline, stage, status, rows_seen)
       select 'industry', 'q' || lpad(i::text, 6, '0'), 'More ' || i, '{"industry":"retail"}', 'rule', 0.9, 'rules@1', 'r1', 3, 'auto', 1 from generate_series(1, 300) i`,
    );
    const id = (await queueAiCleanMove(pg.db, { dispatch: false }))!;
    const quit = new AbortController();
    quit.abort();
    await expect(runJob(id, quit.signal)).rejects.toThrow(/carries on/);
    expect((await pg.db.query<{ status: string }>("select status from public.directory_jobs where id = $1", [id])).rows[0]!.status).toBe("queued");
    await runJob(id);
    expect((await pg.db.query<{ status: string }>("select status from public.directory_jobs where id = $1", [id])).rows[0]!.status).toBe("done");
    expect(await machineInPg()).toBe(0);
    expect((await cached("value_key like 'q%'")).length).toBe(300);
  });
});
