// Ask climbOS (migration 20261129370000): answers are saved only from a finished
// advisor run of the same workspace and member, once; members read their own
// workspace's questions; editors set a recommendation's status.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let viewer: string;
let stranger: string;
let ws: string;
let otherWs: string;

const one = async <T>(tx: Transaction, sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows[0];

const rec = (over: Record<string, unknown> = {}) => ({
  title: "Speed up the booking page on phones",
  why: "Phone visits fell while desktop held steady.",
  steps: ["Open Growth plan and run an audit.", "Fix the slowest page first."],
  impact: "high",
  effort: "small",
  module: "plan",
  playbook_key: "fix-slow-mobile-page",
  evidence: [{ label: "Website visits", detail: "120 in the last 7 days, down 20% from 150" }],
  needs_approval: false,
  ...over,
});

async function run(workspace: string, actor: string, feature = "advisor_ask", status = "succeeded") {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.ai_runs (workspace_id, feature, provider, model, credits, status, created_by, finished_at)
     values ($1, $2, 'anthropic', 'test-model', 5, $3, $4, case when $3 = 'running' then null else now() end) returning id`,
    [workspace, feature, status, actor],
  );
  return rows[0].id;
}

const save = (userId: string, args: unknown[]) =>
  as(db, { userId }, async (tx) =>
    (await one<{ id: string }>(tx, "select public.save_advisor_answer($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8::jsonb) as id", args)).id,
  );

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@clinic.example");
  viewer = await createUser(db, "viewer@clinic.example");
  stranger = await createUser(db, "stranger@other.example");
  ws = await as(db, { userId: owner }, async (tx) => (await one<{ id: string }>(tx, "select public.create_workspace('Clinic', 'clinic') as id")).id);
  // One team: an Admin owns a second workspace, "viewer" is a Member (no
  // read-only role any more), and the stranger isn't on the team.
  const otherAdmin = await createUser(db, "admin@clinic.example");
  await joinTeam(db, otherAdmin, "admin");
  await joinTeam(db, viewer, "member");
  otherWs = await as(db, { userId: otherAdmin }, async (tx) => (await one<{ id: string }>(tx, "select public.create_workspace('Other', 'other') as id")).id);
});

describe("ask climbOS", () => {
  it("prices the two advisor features", async () => {
    const r = await db.query<{ a: number; b: number }>("select public.ai_feature_cost('advisor_ask') as a, public.ai_feature_cost('advisor_refine') as b");
    expect(r.rows[0]).toEqual({ a: 5, b: 1 });
  });

  it("saves a checked answer once, from the member's own finished run", async () => {
    const r1 = await run(ws, owner);
    const q = await save(owner, [ws, r1, "New-patient bookings are down", "conversion", JSON.stringify(["Do most bookings come from phones?"]), JSON.stringify([rec(), rec({ title: "Follow up enquiries that didn't book", needs_approval: true, module: "journeys" })]), null, "[]"]);
    const saved = await db.query<{ position: number; status: string; needs_approval: boolean }>(
      "select position, status, needs_approval from public.advisor_recommendations where question_id = $1 order by position",
      [q],
    );
    expect(saved.rows).toEqual([
      { position: 1, status: "new", needs_approval: false },
      { position: 2, status: "new", needs_approval: true },
    ]);
    await expect(save(owner, [ws, r1, "Again", null, "[]", JSON.stringify([rec()]), null, "[]"])).rejects.toThrow(/already saved/);
  });

  it("refuses runs that aren't finished, aren't advisor runs, or belong to someone else", async () => {
    const running = await run(ws, owner, "advisor_ask", "running");
    await expect(save(owner, [ws, running, "Question here", null, "[]", JSON.stringify([rec()]), null, "[]"])).rejects.toThrow(/finished climbOS run/);
    const brief = await run(ws, owner, "strategist_brief");
    await expect(save(owner, [ws, brief, "Question here", null, "[]", JSON.stringify([rec()]), null, "[]"])).rejects.toThrow(/finished climbOS run/);
    const foreign = await run(otherWs, stranger);
    await expect(save(owner, [ws, foreign, "Question here", null, "[]", JSON.stringify([rec()]), null, "[]"])).rejects.toThrow(/finished climbOS run/);
    await expect(save(stranger, [ws, await run(ws, stranger), "Question here", null, "[]", JSON.stringify([rec()]), null, "[]"])).rejects.toThrow(/owners and editors/);
  });

  it("lets Members ask too, and keeps people off the team out", async () => {
    const r = await run(ws, viewer);
    expect(await save(viewer, [ws, r, "Question here", null, "[]", JSON.stringify([rec()]), null, "[]"])).toBeTruthy();
    const rows = await as(db, { userId: viewer }, async (tx) => (await tx.query("select id from public.advisor_questions")).rows);
    expect(rows.length).toBe(2);
    const strangerRows = await as(db, { userId: stranger }, async (tx) => (await tx.query("select id from public.advisor_recommendations")).rows);
    expect(strangerRows.length).toBe(0);
  });

  it("checks the recommendations' shape", async () => {
    await expect(save(owner, [ws, await run(ws, owner), "Question here", null, "[]", "[]", null, "[]"])).rejects.toThrow(/one to five/);
    await expect(save(owner, [ws, await run(ws, owner), "Question here", null, "[]", JSON.stringify([rec({ impact: "huge" })]), null, "[]"])).rejects.toThrow();
    await expect(save(owner, [ws, await run(ws, owner), "Question here", "sales", "[]", JSON.stringify([rec()]), null, "[]"])).rejects.toThrow();
  });

  it("links a refinement to its question", async () => {
    const parent = (await db.query<{ id: string }>("select id from public.advisor_questions where workspace_id = $1 limit 1", [ws])).rows[0].id;
    const q = await save(owner, [ws, await run(ws, owner, "advisor_refine"), "New-patient bookings are down", "conversion", "[]", JSON.stringify([rec()]), parent, JSON.stringify(["Yes, most come from phones"])]);
    const row = await db.query<{ parent_id: string }>("select parent_id from public.advisor_questions where id = $1", [q]);
    expect(row.rows[0].parent_id).toBe(parent);
  });

  it("people on the team set status; strangers can't", async () => {
    const id = (await db.query<{ id: string }>("select id from public.advisor_recommendations where workspace_id = $1 order by created_at limit 1", [ws])).rows[0].id;
    await as(db, { userId: owner }, (tx) => tx.query("select public.set_advisor_status($1, 'planned')", [id]));
    const st = await db.query<{ status: string }>("select status from public.advisor_recommendations where id = $1", [id]);
    expect(st.rows[0].status).toBe("planned");
    await as(db, { userId: viewer }, (tx) => tx.query("select public.set_advisor_status($1, 'done')", [id]));
    expect((await db.query<{ status: string }>("select status from public.advisor_recommendations where id = $1", [id])).rows[0].status).toBe("done");
    await expect(as(db, { userId: stranger }, (tx) => tx.query("select public.set_advisor_status($1, 'done')", [id]))).rejects.toThrow(/not found/);
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.set_advisor_status($1, 'archived')", [id]))).rejects.toThrow(/Choose/);
  });

  it("members can't write the tables directly", async () => {
    await expect(as(db, { userId: owner }, (tx) => tx.query("update public.advisor_recommendations set status = 'done'"))).rejects.toThrow(/permission/);
    await expect(as(db, { userId: owner }, (tx) => tx.query("insert into public.advisor_questions (workspace_id, question) values ($1, 'hello')", [ws]))).rejects.toThrow(/permission/);
  });
});
