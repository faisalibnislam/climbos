// The Understand pages' SQL (20261201011000): experiment totals that don't
// stop at the API's 1,000-row cap, fact_totals past 1,000 rows (Measure), and
// the Customer insights snapshot with its stale flag.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let viewer: string; // A Member (viewers became Members, 20261201060000).
let rival: string;
let outsider: string;
let ws: string;
let rivalWs: string;

const VARIATIONS = JSON.stringify([
  { key: "control", name: "Current page", weight: 0.5 },
  { key: "v1", name: "Shorter form", weight: 0.5 },
]);

const q = async <T>(user: string, sql: string, params: unknown[] = []) => as(db, { userId: user }, async (tx) => (await tx.query<T>(sql, params)).rows);
const svc = (sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, (tx) => tx.query(sql, params));

/** A running experiment that started `daysAgo` days ago. */
async function running(daysAgo: number): Promise<string> {
  const [{ id }] = await q<{ id: string }>(
    owner,
    `insert into public.experiments (workspace_id, name, hypothesis, metric_name, variations, planned_units_per_variation)
     values ($1, 'Shorter quote form', 'If we cut the form to three fields, more visitors will ask for a quote.', 'Quote requests', $2, 2000) returning id`,
    [ws, VARIATIONS],
  );
  const [{ a }] = await q<{ a: string }>(owner, "select public.request_experiment_start($1) as a", [id]);
  await q(owner, "select public.decide_approval($1, true)", [a]);
  // Backdate the start (as the database owner, past the setup lock) so a long run can be recorded.
  await db.transaction(async (tx) => {
    await tx.exec("set local session_replication_role = replica");
    await tx.query(`update public.experiments set started_at = now() - make_interval(days => $2) where id = $1`, [id, daysAgo]);
  });
  return id;
}

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  viewer = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  // Not on the team: sees and changes nothing.
  outsider = await createUser(db, "x@example.com");
  ws = (await q<{ id: string }>(owner, "select public.create_workspace('Acme','acme') as id"))[0]!.id;
  await joinTeam(db, rival, "admin");
  rivalWs = (await q<{ id: string }>(rival, "select public.create_workspace('Rival','rival') as id"))[0]!.id;
  await joinTeam(db, viewer, "member");
});

describe("experiment_totals", () => {
  it("sums every day of a long experiment, past 1,000 rows", async () => {
    const id = await running(700);
    // 650 days x 2 versions = 1,300 rows; the oldest days must count too.
    await q(
      owner,
      `insert into public.experiment_results (workspace_id, experiment_id, day, variation_key, units, conversions, sum, sum_squares)
       select $1, $2, current_date - d, v, 10 + (d % 3), case when v = 'v1' then 2 else 1 end, 5, 7
       from generate_series(0, 649) d, unnest(array['control', 'v1']) v`,
      [ws, id],
    );
    const totals = await q<{ variation_key: string; units: number; conversions: string; sum: string; sum_squares: string; days: number }>(
      viewer,
      "select * from public.experiment_totals($1)",
      [id],
    );
    // 650 days: 10 + (d % 3) averages to 11 exactly over 648 days, plus d = 648 (10) and 649 (11).
    const units = 648 * 11 + 10 + 11;
    expect(totals).toEqual([
      { variation_key: "control", units, conversions: "650", sum: "3250", sum_squares: "4550", days: 650 },
      { variation_key: "v1", units, conversions: "1300", sum: "3250", sum_squares: "4550", days: 650 },
    ]);

    const list = await q<{ experiment_id: string; variation_key: string; units: number }>(viewer, "select * from public.experiment_unit_totals($1)", [ws]);
    expect(list.filter((r) => r.experiment_id === id)).toEqual([
      { experiment_id: id, variation_key: "control", units },
      { experiment_id: id, variation_key: "v1", units },
    ]);
  });

  it("shows people outside the team nothing", async () => {
    const id = await running(5);
    await q(owner, "insert into public.experiment_results (workspace_id, experiment_id, day, variation_key, units) values ($1, $2, current_date, 'control', 10)", [ws, id]);
    expect(await q(outsider, "select * from public.experiment_totals($1)", [id])).toEqual([]);
    expect(await q(outsider, "select * from public.experiment_unit_totals($1)", [ws])).toEqual([]);
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select * from public.experiment_totals($1)", [id]))).rejects.toThrow(/permission denied/);
  });
});

describe("fact_totals past 1,000 rows", () => {
  it("returns the newest days of a busy workspace (Measure)", async () => {
    // 60 days x 20 metrics = 1,200 rows, more than one API page.
    await svc(
      `insert into public.daily_facts (workspace_id, date, metric, dimension, value, source)
       select $1, current_date - d, 'metric_' || chr(96 + m), '', d + m, 'google'
       from generate_series(0, 59) d, generate_series(1, 20) m`,
      [ws],
    );
    const [{ f }] = await q<{ f: [string, string, string, string, number][] }>(
      viewer,
      "select public.fact_totals($1, current_date - 59) as f",
      [ws],
    );
    expect(f).toHaveLength(1200);
    const today = new Date().toISOString().slice(0, 10);
    expect(f.at(-1)![0]).toBe(today);
  });
});

describe("feedback_snapshots", () => {
  const add = (user: string, workspace: string, text: string) =>
    q(user, "select public.import_feedback($1, $2::jsonb) as n", [workspace, JSON.stringify([{ source: "review", text }])]);
  const snapshot = (user: string, workspace = ws) =>
    q<{ stale: boolean; stale_since: string | null; rows: number; computed_by: string; fingerprint: string | null }>(
      user,
      "select stale, stale_since, rows, computed_by, fingerprint from public.feedback_snapshots where workspace_id = $1",
      [workspace],
    );
  const save = (user: string, workspace = ws, rows = 1) =>
    q(
      user,
      `insert into public.feedback_snapshots (workspace_id, computed_at, stale, rows, fingerprint, data) values ($1, now(), false, $2, 'abc', '{"themes": []}')
       on conflict (workspace_id) do update set computed_at = excluded.computed_at, stale = excluded.stale, rows = excluded.rows, fingerprint = excluded.fingerprint, data = excluded.data`,
      [workspace, rows],
    );

  it("lets the team save and read it, and keeps people outside the team out", async () => {
    await save(owner);
    expect(await snapshot(viewer)).toEqual([{ stale: false, stale_since: null, rows: 1, computed_by: owner, fingerprint: "abc" }]);
    expect(await snapshot(outsider)).toEqual([]);
    // Members work in every workspace.
    await save(viewer);
    expect((await snapshot(owner))[0]).toMatchObject({ computed_by: viewer });
    await save(owner);
    await expect(save(outsider)).rejects.toThrow(/row-level security/);
    await expect(q(owner, "update public.feedback_snapshots set workspace_id = $2 where workspace_id = $1", [ws, rivalWs])).rejects.toThrow(/row-level security|move between workspaces/);
    await expect(q(owner, "delete from public.feedback_snapshots where workspace_id = $1", [ws])).rejects.toThrow(/permission denied/);
  });

  it("goes stale when feedback is added, edited or deleted, and a rebuild clears it", async () => {
    await save(owner, ws, 1);
    await add(owner, ws, "Lovely coffee, slow delivery");
    const [after] = await snapshot(owner);
    expect(after).toMatchObject({ stale: true });
    expect(after!.stale_since).not.toBeNull();

    await save(owner, ws, 2);
    expect((await snapshot(owner))[0]).toMatchObject({ stale: false, stale_since: null, rows: 2 });

    // Writing the analysis back (sentiment and themes) doesn't make it stale.
    const [{ id }] = await q<{ id: string }>(owner, "select id from public.feedback where workspace_id = $1 limit 1", [ws]);
    await q(owner, "select public.set_feedback_analysis($1, $2::jsonb)", [ws, JSON.stringify([{ id, sentiment: 0.4, themes: ["coffee"] }])]);
    expect((await snapshot(owner))[0]).toMatchObject({ stale: false });

    await q(owner, "update public.feedback set text = 'Lovely coffee' where id = $1", [id]);
    expect((await snapshot(owner))[0]).toMatchObject({ stale: true });
    await save(owner);
    await q(owner, "delete from public.feedback where id = $1", [id]);
    expect((await snapshot(owner))[0]).toMatchObject({ stale: true });

    // Another workspace's feedback leaves this snapshot alone.
    await save(owner);
    await add(rival, rivalWs, "Great service");
    expect((await snapshot(owner))[0]).toMatchObject({ stale: false });
  });
});
