import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let member: string;
let rival: string;
let outsider: string;
let ws: string;
let rivalWs: string;

const VARIATIONS = JSON.stringify([
  { key: "control", name: "Current page", weight: 0.5 },
  { key: "v1", name: "Shorter form", weight: 0.5 },
]);

async function draft(user = owner, workspace = ws, extra = ""): Promise<string> {
  return as(db, { userId: user }, async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `insert into public.experiments (workspace_id, name, hypothesis, metric_name, variations, planned_units_per_variation ${extra ? ", plan_item_id" : ""})
       values ($1, 'Shorter quote form', 'If we cut the form to three fields, more visitors will ask for a quote.', 'Quote requests', $2, 2000 ${extra ? ", $3" : ""}) returning id`,
      extra ? [workspace, VARIATIONS, extra] : [workspace, VARIATIONS],
    );
    return rows[0].id;
  });
}

const one = async <T>(user: string, sql: string, params: unknown[] = []) =>
  as(db, { userId: user }, async (tx) => (await tx.query<T>(sql, params)).rows[0]);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  member = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  // Not on the team: sees and changes nothing.
  outsider = await createUser(db, "x@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Acme','acme') as id")).rows[0].id);
  await joinTeam(db, rival, "admin");
  rivalWs = await as(db, { userId: rival }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Rival','rival') as id")).rows[0].id);
  await joinTeam(db, member, "member");
});

describe("experiments", () => {
  it("validates variations and keeps experiments inside the workspace", async () => {
    const id = await draft();
    expect((await one<{ status: string }>(member, "select status from public.experiments where id = $1", [id]))?.status).toBe("draft");
    expect(await one(outsider, "select * from public.experiments where id = $1", [id])).toBeUndefined();

    const bad = async (variations: unknown) =>
      as(db, { userId: owner }, (tx) =>
        tx.query("insert into public.experiments (workspace_id, name, hypothesis, metric_name, variations) values ($1, 'x', 'A long enough hypothesis.', 'm', $2)", [ws, JSON.stringify(variations)]),
      );
    await expect(bad([{ key: "a", name: "A", weight: 0.5 }, { key: "b", name: "B", weight: 0.3 }])).rejects.toThrow(/check constraint/);
    await expect(bad([{ key: "a", name: "A", weight: 1 }])).rejects.toThrow(/check constraint/);
    await expect(bad([{ key: "a", name: "A", weight: 0.5 }, { key: "a", name: "B", weight: 0.5 }])).rejects.toThrow(/check constraint/);
    await expect(bad([{ key: "A B", name: "A", weight: 0.5 }, { key: "b", name: "B", weight: 0.5 }])).rejects.toThrow(/check constraint/);

    await expect(as(db, { userId: outsider }, (tx) => tx.query("update public.experiments set name = 'v' where id = $1 returning id", [id])).then((r) => r.rows.length)).resolves.toBe(0);
    await expect(draft(outsider)).rejects.toThrow(/row-level security/);
    // Everyone on the team works in every workspace.
    expect(await draft(member)).toMatch(/[0-9a-f-]{36}/);
    expect(await draft(rival)).toMatch(/[0-9a-f-]{36}/);
  });

  it("can't be started or given results without an approval", async () => {
    const id = await draft();
    await expect(as(db, { userId: owner }, (tx) => tx.query("update public.experiments set status = 'running' where id = $1", [id]))).rejects.toThrow(/permission denied/);
    // Only the approval trigger starts experiments; people can't call it at all.
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.start_experiment($1)", [id]))).rejects.toThrow(/permission denied/);
    await expect(as(db, { role: "service_role" }, (tx) => tx.query("update public.experiments set status = 'running', started_at = now() where id = $1", [id]))).rejects.toThrow(/needs an approved request/);
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("insert into public.experiment_results (workspace_id, experiment_id, day, variation_key, units) values ($1, $2, current_date, 'control', 10)", [ws, id])),
    ).rejects.toThrow(/Start the experiment/);
  });

  it("starts when the request is approved, and a changed setup voids the request", async () => {
    const id = await draft();
    await expect(as(db, { userId: outsider }, (tx) => tx.query("select public.request_experiment_start($1)", [id]))).rejects.toThrow(/not found/);
    const first = (await one<{ a: string }>(owner, "select public.request_experiment_start($1) as a", [id]))!.a;
    expect((await one<{ a: string }>(owner, "select public.request_experiment_start($1) as a", [id]))!.a).toBe(first);
    const approval = await one<{ kind: string; status: string; payload: { experiment_id: string } }>(owner, "select kind, status, payload from public.approvals where id = $1", [first]);
    expect(approval).toMatchObject({ kind: "experiment.start", status: "pending", payload: { experiment_id: id } });

    // Editing the hypothesis after asking expires the request.
    await as(db, { userId: owner }, (tx) => tx.query("update public.experiments set hypothesis = 'If we cut the form to two fields, more visitors will ask.' where id = $1", [id]));
    expect((await one<{ status: string }>(owner, "select status from public.approvals where id = $1", [first]))!.status).toBe("expired");
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.decide_approval($1, true)", [first]))).rejects.toThrow(/already decided/);

    const second = (await one<{ a: string }>(owner, "select public.request_experiment_start($1) as a", [id]))!.a;
    expect(second).not.toBe(first);
    // Members ask; only an Owner or Admin approves.
    await expect(as(db, { userId: member }, (tx) => tx.query("select public.decide_approval($1, true)", [second]))).rejects.toThrow(/Only an Owner or Admin can approve/);
    await as(db, { userId: owner }, (tx) => tx.query("select public.decide_approval($1, true)", [second]));
    const e = await one<{ status: string; started_at: string | null }>(owner, "select status, started_at from public.experiments where id = $1", [id]);
    expect(e!.status).toBe("running");
    expect(e!.started_at).not.toBeNull();

    await expect(as(db, { userId: owner }, (tx) => tx.query("update public.experiments set variations = $2 where id = $1", [id, VARIATIONS.replace("Shorter form", "Other")]))).rejects.toThrow(/locked/);
    const actions = await as(db, { userId: owner }, async (tx) => (await tx.query<{ action: string }>("select action from public.audit_log where target_id = $1 order by created_at, id", [id])).rows.map((r) => r.action));
    expect(actions).toContain("experiment.started");
    expect(actions.filter((a) => a === "experiment.start_requested")).toHaveLength(2);
  });

  it("records daily results per variation and stops with a decision", async () => {
    const id = await draft();
    const aid = (await one<{ a: string }>(owner, "select public.request_experiment_start($1) as a", [id]))!.a;
    await as(db, { userId: owner }, (tx) => tx.query("select public.decide_approval($1, true)", [aid]));

    const upsert = (user: string, key: string, units: number, conversions: number) =>
      as(db, { userId: user }, (tx) =>
        tx.query(
          `insert into public.experiment_results (workspace_id, experiment_id, day, variation_key, units, conversions, sum, sum_squares)
           values ($1, $2, current_date, $3, $4, $5, $5, $5)
           on conflict (experiment_id, day, variation_key) do update set units = excluded.units, conversions = excluded.conversions, sum = excluded.sum, sum_squares = excluded.sum_squares`,
          [ws, id, key, units, conversions],
        ),
      );
    await upsert(owner, "control", 100, 5);
    await upsert(owner, "v1", 98, 8);
    await upsert(owner, "v1", 99, 9);
    const rows = await as(db, { userId: member }, async (tx) => (await tx.query<{ variation_key: string; units: number }>("select variation_key, units from public.experiment_results where experiment_id = $1 order by variation_key", [id])).rows);
    expect(rows).toEqual([{ variation_key: "control", units: 100 }, { variation_key: "v1", units: 99 }]);

    await expect(upsert(owner, "v9", 10, 1)).rejects.toThrow(/no variation "v9"/);
    await expect(upsert(owner, "control", 10, 11)).rejects.toThrow(/check constraint/);
    await expect(upsert(outsider, "control", 10, 1)).rejects.toThrow(/row-level security/);
    await expect(
      as(db, { userId: rival }, (tx) => tx.query("insert into public.experiment_results (workspace_id, experiment_id, day, variation_key, units) values ($1, $2, current_date, 'control', 10)", [rivalWs, id])),
    ).rejects.toThrow(/another workspace/);
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("insert into public.experiment_results (workspace_id, experiment_id, day, variation_key, units) values ($1, $2, current_date - 30, 'control', 10)", [ws, id])),
    ).rejects.toThrow(/between the start/);

    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.stop_experiment($1, 'ship', 'ok')", [id]))).rejects.toThrow(/Write down why/);
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.stop_experiment($1, 'celebrate', 'Because it won clearly.')", [id]))).rejects.toThrow(/Choose a decision/);
    await expect(as(db, { userId: outsider }, (tx) => tx.query("select public.stop_experiment($1, 'ship', 'Because it won clearly.')", [id]))).rejects.toThrow(/not found/);
    await as(db, { userId: owner }, (tx) => tx.query("select public.stop_experiment($1, 'inconclusive', 'Too little traffic to tell after three weeks.')", [id]));
    const e = await one<{ status: string; decision: string; ended_at: string }>(owner, "select status, decision, ended_at from public.experiments where id = $1", [id]);
    expect(e).toMatchObject({ status: "stopped", decision: "inconclusive" });
    await as(db, { userId: owner }, (tx) => tx.query("select public.stop_experiment($1, 'iterate', 'Trying a two-field version next.')", [id]));
    const revised = await one<{ decision: string; ended_at: string }>(owner, "select decision, ended_at from public.experiments where id = $1", [id]);
    expect(revised).toEqual({ decision: "iterate", ended_at: e!.ended_at });

    // Experiments that ran stay in the ledger; drafts can be deleted.
    const del = async (x: string) => as(db, { userId: owner }, async (tx) => (await tx.query("delete from public.experiments where id = $1 returning id", [x])).rows.length);
    expect(await del(id)).toBe(0);
    expect(await del(await draft())).toBe(1);
  });

  it("links to a plan item only in the same workspace", async () => {
    const item = await as(db, { role: "service_role" }, async (tx) => {
      const audit = (await tx.query<{ id: string }>("insert into public.site_audits (workspace_id, url, status) values ($1, 'https://rival.example', 'done') returning id", [rivalWs])).rows[0].id;
      return (
        await tx.query<{ id: string }>(
          `insert into public.plan_items (workspace_id, audit_id, key, module, title, why, evidence, effort, impact, confidence, rank)
           values ($1, $2, 'cta', 'site', 'Fix the CTA', 'Because', '[{"kind":"issue"}]', 'low', '{}', 'medium', 1) returning id`,
          [rivalWs, audit],
        )
      ).rows[0].id;
    });
    await expect(draft(owner, ws, item)).rejects.toThrow(/another workspace/);
    expect(await draft(rival, rivalWs, item)).toMatch(/[0-9a-f-]{36}/);
  });
});
