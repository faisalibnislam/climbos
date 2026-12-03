// Make it happen (supabase/migrations/20261130180000_make_it_happen.sql): who
// may plan, start, answer, cancel and undo runs; credits reserved at Start,
// AI paid from the reservation and refunds; undo of every kind of thing a run
// makes; weekly repeats; checklists; one plan item per playbook; per-person
// outreach emails in Approvals; and the job kinds surviving the migration.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { seal } from "../apps/worker/src/secrets";
import { DRAFT_CREDITS, PLAN_CREDITS, TRANSITIONS } from "../packages/runs/src";

type Who = { userId?: string; role?: "service_role" };
const svc: Who = { role: "service_role" };
let db: PGlite;
let owner: string;
let editor: string;
let viewer: string; // A Member (viewers became Members, 20261201060000).
let stranger: string; // Not on the team.
let ws: string;
let otherWs: string;

const q = <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const one = async <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) => (await q<T>(who, sql, args))[0] as T;
const balance = async () => Number((await one<{ b: number }>(svc, "select coalesce(sum(delta), 0)::integer as b from public.credit_ledger where workspace_id = $1", [ws])).b);
const runRow = (id: string) => one<Record<string, unknown> & { status: string; reserved_credits: number; used_credits: number; refunded_credits: number }>(svc, "select * from public.playbook_runs where id = $1", [id]);

async function recommendation(key: string | null = "build-nearby-business-list", workspace = ws, created = "now()") {
  const qid = (await one<{ id: string }>(svc, `insert into public.advisor_questions (workspace_id, question, created_at) values ($1, 'We need more clients', ${created}) returning id`, [workspace])).id;
  return (
    await one<{ id: string }>(
      svc,
      "insert into public.advisor_recommendations (workspace_id, question_id, position, title, why, steps, impact, effort, module, playbook_key) values ($1, $2, 1, 'Build a list of nearby businesses', 'You need more clients.', '[\"Open Leads.\"]', 'high', 'medium', 'leads', $3) returning id",
      [workspace, qid, key],
    )
  ).id;
}

const create = (who: string, rec: string | null, estimate: object = { credits: 5, ai_credits: 5 }, opts: { checklist?: boolean; params?: object } = {}) =>
  one<{ id: string }>({ userId: who }, "select public.create_playbook_run($1, $2, 'build-nearby-business-list', 'Build a list of nearby businesses', $3::jsonb, '[]', $4::jsonb, $5) as id", [
    ws,
    rec,
    JSON.stringify(opts.params ?? { kinds: ["dentist"] }),
    JSON.stringify(estimate),
    opts.checklist ?? false,
  ]).then((r) => r.id);

const grant = (n: number, ref = randomBytes(4).toString("hex")) =>
  q(svc, "insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, $2, 'test credits', $3)", [ws, n, ref]);

/** A run that started and that the worker claimed. */
async function running(estimate = { credits: 5, ai_credits: 5 }, rec: string | null = null) {
  const id = await create(editor, rec, estimate);
  await q({ userId: editor }, "select public.start_playbook_run($1)", [id]);
  await q(svc, "update public.playbook_runs set status = 'running' where id = $1", [id]);
  return id;
}

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@clinic.example");
  editor = await createUser(db, "editor@clinic.example");
  viewer = await createUser(db, "viewer@clinic.example");
  stranger = await createUser(db, "stranger@other.example");
  ws = (await one<{ id: string }>({ userId: owner }, "select public.create_workspace('Clinic', 'clinic') as id")).id;
  otherWs = (await one<{ id: string }>({ userId: owner }, "select public.create_workspace('Other', 'other') as id")).id;
  await joinTeam(db, editor, "member");
  await joinTeam(db, viewer, "member");
  await grant(1000, "start");
});

describe("job kinds and costs", () => {
  it("keeps every existing job kind and adds playbook_run", async () => {
    const def = (await one<{ d: string }>(svc, "select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'job_requests_kind_check'")).d;
    for (const k of ["lead_search", "site_audit", "google_sync", "enrich_company", "bulk_enrich", "openoutreach_sync", "leads_import", "rescore_companies", "commerce_sync", "livoform_import", "funding_search", "playbook_run"]) {
      expect(def, k).toContain(k);
    }
    const dispatch = (await one<{ d: string }>(svc, "select pg_get_functiondef('public.dispatch_job_request(uuid)'::regprocedure) as d")).d;
    expect(dispatch).toContain("when r.kind in ('site_audit', 'playbook_run') then 1");
    expect(dispatch).toContain("'sec'");
    const enqueue = (await one<{ d: string }>(svc, "select pg_get_functiondef('public.enqueue_job(uuid, text, jsonb)'::regprocedure) as d")).d;
    expect(enqueue).toContain("'funding_search'");
    expect(enqueue).not.toContain("'playbook_run'");
  });

  it("prices planning and drafting like the package says", async () => {
    const r = await one<{ p: number; d: number }>(svc, "select public.ai_feature_cost('playbook_plan') as p, public.ai_feature_cost('playbook_draft') as d");
    expect(r).toEqual({ p: PLAN_CREDITS, d: DRAFT_CREDITS });
  });
});

describe("row-level security and who may do what", () => {
  it("members read runs, items and schedules; strangers see nothing; nobody writes directly", async () => {
    const id = await create(editor, null);
    expect(await q({ userId: viewer }, "select id from public.playbook_runs where id = $1", [id])).toHaveLength(1);
    expect(await q({ userId: stranger }, "select id from public.playbook_runs where id = $1", [id])).toHaveLength(0);
    await expect(q({ userId: editor }, "insert into public.playbook_runs (workspace_id, playbook_key, title) values ($1, 'x', 'Something')", [ws])).rejects.toThrow(/permission denied/);
    await expect(q({ userId: editor }, "update public.playbook_runs set reserved_credits = 0 where id = $1", [id])).rejects.toThrow(/permission denied/);
    await expect(q({ userId: editor }, "insert into public.playbook_run_items (workspace_id, run_id, kind, ref, label) values ($1, $2, 'note', 'x', 'x')", [ws, id])).rejects.toThrow(/permission denied/);
    await expect(q({ userId: owner }, "insert into public.playbook_schedules (workspace_id, playbook_key, title, params, next_run_at) values ($1, 'x', 'Something', '{}', now())", [ws])).rejects.toThrow(/permission denied/);
  });

  it("strangers can't plan, start or undo; every Member can plan", async () => {
    expect(await create(viewer, null)).toMatch(/[0-9a-f-]{36}/);
    const id = await create(editor, null);
    await expect(q({ userId: stranger }, "select public.start_playbook_run($1)", [id])).rejects.toThrow(/Run not found/);
    await expect(q({ userId: stranger }, "select public.undo_playbook_run($1)", [id])).rejects.toThrow(/Run not found/);
    await expect(q({ userId: stranger }, "select public.create_playbook_run($1, null, 'x', 'Something', '{}', '[]', '{}')", [ws])).rejects.toThrow(/Only people on the team/);
  });

  it("the worker's functions are for the service role only", async () => {
    for (const f of ["settle_playbook_run($1)", "finish_playbook_run($1, 'done', null)", "enqueue_playbook_job($1)", "start_playbook_ai_run($1, 'playbook_draft', null, 'anthropic', 'm', false)"]) {
      await expect(q({ userId: owner }, `select public.${f}`, ["00000000-0000-4000-8000-000000000001"]), f).rejects.toThrow(/permission denied/);
    }
    await expect(q({ userId: owner }, "select public.start_scheduled_playbook_runs(1)")).rejects.toThrow(/permission denied/);
  });
});

describe("planning and starting", () => {
  it("gives back the open run for a recommendation instead of a second one, and plans the recommendation", async () => {
    const rec = await recommendation();
    const a = await create(editor, rec);
    const b = await create(owner, rec);
    expect(b).toBe(a);
    expect((await one<{ status: string }>(svc, "select status from public.advisor_recommendations where id = $1", [rec])).status).toBe("planned");
    await expect(q({ userId: editor }, "select public.create_playbook_run($1, $2, 'x', 'Something', '{}', '[]', '{}')", [ws, await recommendation("build-nearby-business-list", otherWs)])).rejects.toThrow(/Recommendation not found/);
  });

  it("updates the plan only while it's a draft", async () => {
    const id = await create(editor, null);
    await q({ userId: editor }, "select public.update_playbook_run($1, $2::jsonb, '[\"kinds\"]', $3::jsonb)", [id, JSON.stringify({ kinds: ["vet"] }), JSON.stringify({ credits: 2, ai_credits: 2 })]);
    expect(await runRow(id)).toMatchObject({ params: { kinds: ["vet"] }, guessed: ["kinds"], estimate: { credits: 2 } });
    await q({ userId: editor }, "select public.start_playbook_run($1)", [id]);
    await expect(q({ userId: editor }, "select public.update_playbook_run($1, '{}', '[]', '{}')", [id])).rejects.toThrow(/has started/);
  });

  // climbOS for Mac has no plans or top-ups (20261222100000_ai_no_credits.sql): a run's reservation is its own cap on AI
  // use, and reserving, settling and cancelling leave public.credit_ledger alone.
  it("Start reserves the estimate as the run's AI cap without touching the ledger, queues one job request and can't start twice", async () => {
    const before = await balance();
    const id = await create(editor, null, { credits: 7, ai_credits: 7 });
    const job = (await one<{ j: string }>({ userId: editor }, "select public.start_playbook_run($1) as j", [id])).j;
    expect(await balance()).toBe(before);
    expect(await q(svc, "select id from public.credit_ledger where reference like $1", [`playbook_run:${id}:%`])).toHaveLength(0);
    expect(await runRow(id)).toMatchObject({ status: "queued", reserved_credits: 7, reservations: 1, started_by: editor, job_request_id: job });
    expect(await one(svc, "select kind, payload, requested_by, status from public.job_requests where id = $1", [job])).toEqual({ kind: "playbook_run", payload: { run_id: id }, requested_by: editor, status: "queued" });
    await expect(q({ userId: editor }, "select public.start_playbook_run($1)", [id])).rejects.toThrow(/already started/);
  });

  it("starts a run whose estimate is more than the ledger holds, reserving it (up to 100000) as the run's cap", async () => {
    const before = await balance();
    const id = await create(editor, null, { credits: 999999, ai_credits: 999999 });
    await q({ userId: editor }, "select public.start_playbook_run($1)", [id]);
    // playbook_reserve_amount still caps one reservation at 100000.
    expect(await runRow(id)).toMatchObject({ status: "queued", reserved_credits: 100000, reservations: 1 });
    expect(await balance()).toBe(before);
    await q({ userId: editor }, "select public.cancel_playbook_run($1)", [id]);
  });

  it("reserves no AI credits on the workspace's own key", async () => {
    const other = await createUser(db, "own@key.example");
    await joinTeam(db, other, "admin");
    const w = (await one<{ id: string }>({ userId: other }, "select public.create_workspace('Own key', 'own-key') as id")).id;
    await q(svc, "insert into public.connections (workspace_id, provider, status, secret_ciphertext) values ($1, 'ai_anthropic', 'connected', 'v1.x.y.z')", [w]);
    const id = (await one<{ id: string }>({ userId: other }, "select public.create_playbook_run($1, null, 'build-nearby-business-list', 'Own key run', '{}', '[]', $2::jsonb) as id", [w, JSON.stringify({ credits: 6, ai_credits: 4 })])).id;
    await q(svc, "insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, 5, 'test', 'own')", [w]);
    await q({ userId: other }, "select public.start_playbook_run($1)", [id]);
    expect((await runRow(id)).reserved_credits).toBe(2);
  });
});

describe("credits during and after a run", () => {
  const startAi = (run: string, own = false) => one<{ id: string }>(svc, "select public.start_playbook_ai_run($1, 'playbook_draft', 'c', 'anthropic', 'claude-sonnet-5-5', $2) as id", [run, own]).then((r) => r.id);
  const finishAi = (ai: string, ok: boolean, failure: string | null = null, tokens = 100) =>
    q(svc, "select public.finish_ai_run($1, $2, $3, $3, null, $4, $5)", [ai, ok, tokens, ok ? null : "bad", failure]);

  it("pays AI from the reservation, refunds failed calls into it and returns the rest at the end", async () => {
    const id = await running({ credits: 3, ai_credits: 3 });
    const before = await balance();
    const a = await startAi(id);
    await finishAi(a, true);
    const b = await startAi(id);
    await finishAi(b, false, "provider_error", 0);
    expect((await runRow(id)).used_credits).toBe(1);
    const c = await startAi(id);
    const d = await startAi(id);
    await expect(startAi(id)).rejects.toThrow(/reserved for this run are used up/);
    await finishAi(c, true);
    await finishAi(d, true);
    // The ledger didn't move during the run: no per-call charges, no per-call refunds.
    expect(await balance()).toBe(before);
    expect(await one(svc, "select feature, credits, playbook_run_id from public.ai_runs where id = $1", [a])).toEqual({ feature: "playbook_draft", credits: 1, playbook_run_id: id });
    await q(svc, "select public.finish_playbook_run($1, 'done', '{}'::jsonb)", [id]);
    expect(await runRow(id)).toMatchObject({ status: "done", used_credits: 3, refunded_credits: 0 });
    expect(await balance()).toBe(before);
  });

  it("records unused credits as refunded on the run when it does less or fails, once, without paying them into the ledger", async () => {
    const id = await running({ credits: 10, ai_credits: 10 });
    const before = await balance();
    await finishAi(await startAi(id), true);
    await q(svc, "select public.finish_playbook_run($1, 'failed', null, 'The website reader is down.')", [id]);
    expect(await balance()).toBe(before);
    expect(await runRow(id)).toMatchObject({ status: "failed", error: "The website reader is down.", used_credits: 1, refunded_credits: 9 });
    expect(Number((await one<{ n: number }>(svc, "select public.settle_playbook_run($1) as n", [id])).n)).toBe(0);
    expect((await runRow(id)).refunded_credits).toBe(9);
    expect(await balance()).toBe(before);
  });

  it("Try again reserves what's still needed and carries on", async () => {
    const id = await running({ credits: 4, ai_credits: 4 });
    await finishAi(await startAi(id), true);
    await q(svc, "select public.finish_playbook_run($1, 'failed', null, 'oops')", [id]);
    const before = await balance();
    await q({ userId: editor }, "select public.start_playbook_run($1)", [id]);
    expect(await balance()).toBe(before);
    expect(await runRow(id)).toMatchObject({ status: "queued", reservations: 2, reserved_credits: 7, used_credits: 1, refunded_credits: 3, error: null });
  });

  it("expired AI calls give their credits back to the reservation", async () => {
    const id = await running({ credits: 2, ai_credits: 2 });
    const ai = await startAi(id);
    await q(svc, "update public.ai_runs set created_at = now() - interval '1 hour' where id = $1", [ai]);
    await q(svc, "select public.expire_stuck_ai_runs(interval '15 minutes')");
    expect((await runRow(id)).used_credits).toBe(0);
  });

  it("AI calls need a running run started by someone still on the team", async () => {
    const id = await running();
    await q(svc, "update public.playbook_runs set status = 'needs_input' where id = $1", [id]);
    await expect(startAi(id)).rejects.toThrow(/isn't running/);
    await q(svc, "update public.playbook_runs set status = 'running' where id = $1", [id]);
    await q(svc, "delete from public.team_members where user_id = $1", [editor]);
    await expect(startAi(id)).rejects.toThrow(/Only people on the team can use AI/);
    await joinTeam(db, editor, "member");
  });
});

describe("the run state machine in the database", () => {
  it("finishing marks the recommendation done and tells the person who started it", async () => {
    const rec = await recommendation();
    const id = await running({ credits: 0, ai_credits: 0 }, rec);
    await q(svc, "select public.finish_playbook_run($1, 'done', $2::jsonb)", [id, JSON.stringify({ cursor: 4 })]);
    expect((await one<{ status: string }>(svc, "select status from public.advisor_recommendations where id = $1", [rec])).status).toBe("done");
    expect(await one(svc, "select title, link from public.notifications where user_id = $1 and kind = 'playbook.done' order by created_at desc limit 1", [editor])).toEqual({
      title: "Done: Build a list of nearby businesses",
      link: `/app/clinic/runs/${id}`,
    });
    await expect(q(svc, "select public.finish_playbook_run($1, 'running', null)", [id])).rejects.toThrow(/ends as/);
  });

  it("pauses for the owner and carries on with their answer", async () => {
    const id = await running({ credits: 0, ai_credits: 0 });
    await q(svc, "select public.finish_playbook_run($1, 'needs_input', $2::jsonb)", [id, JSON.stringify({ cursor: 1, answers: {}, waiting: { key: "partners", kind: "multi", label: "Which of these should be your partners?" } })]);
    expect((await runRow(id)).status).toBe("needs_input");
    await expect(q({ userId: editor }, "select public.answer_playbook_run($1, 'other', '[]')", [id])).rejects.toThrow(/isn't the question/);
    const job = (await one<{ j: string }>({ userId: editor }, "select public.answer_playbook_run($1, 'partners', '[\"d:acme.example\"]') as j", [id])).j;
    expect(job).toBeTruthy();
    expect(await runRow(id)).toMatchObject({ status: "queued", state: { cursor: 1, answers: { partners: ["d:acme.example"] }, waiting: null } });
    await expect(q({ userId: editor }, "select public.answer_playbook_run($1, 'partners', '[]')", [id])).rejects.toThrow(/isn't waiting/);
  });

  it("cancels unfinished runs, recording the unused reservation as refunded; a cancelled run meanwhile ignores the worker's finish", async () => {
    const id = await create(editor, null, { credits: 4, ai_credits: 4 });
    await q({ userId: editor }, "select public.start_playbook_run($1)", [id]);
    const before = await balance();
    await q({ userId: owner }, "select public.cancel_playbook_run($1)", [id]);
    expect(await balance()).toBe(before);
    expect(await runRow(id)).toMatchObject({ status: "cancelled", reserved_credits: 4, refunded_credits: 4 });
    await q(svc, "select public.finish_playbook_run($1, 'done', '{\"cursor\": 9}')", [id]);
    expect(await runRow(id)).toMatchObject({ status: "cancelled", state: { cursor: 9 } });
    await expect(q({ userId: owner }, "select public.cancel_playbook_run($1)", [id])).rejects.toThrow(/already finished/);
  });

  it("the package's transitions are the ones the functions allow", () => {
    expect(TRANSITIONS.draft).toEqual(["queued", "running", "cancelled"]);
    expect(TRANSITIONS.needs_input).toEqual(["queued", "cancelled"]);
    expect(TRANSITIONS.failed).toEqual(["queued", "undone"]);
  });
});

describe("checklists", () => {
  it("are ticked off step by step, then the run and recommendation are done; unticking reopens", async () => {
    const rec = await recommendation("fix-slowest-mobile-page");
    const id = await create(editor, rec, {}, { checklist: true, params: { steps: [{ text: "One", href: "plan" }, { text: "Two", href: "measure" }] } });
    expect(await one<{ j: string | null }>({ userId: editor }, "select public.start_playbook_run($1) as j", [id])).toEqual({ j: null });
    await q({ userId: editor }, "select public.tick_playbook_step($1, 0, true)", [id]);
    expect(await runRow(id)).toMatchObject({ status: "running", state: { checked: [true, false] } });
    await q({ userId: editor }, "select public.tick_playbook_step($1, 1, true)", [id]);
    expect((await runRow(id)).status).toBe("done");
    expect((await one<{ status: string }>(svc, "select status from public.advisor_recommendations where id = $1", [rec])).status).toBe("done");
    await q({ userId: editor }, "select public.tick_playbook_step($1, 1, false)", [id]);
    expect((await runRow(id)).status).toBe("running");
    expect((await one<{ status: string }>(svc, "select status from public.advisor_recommendations where id = $1", [rec])).status).toBe("planned");
    await expect(q({ userId: editor }, "select public.tick_playbook_step($1, 5, true)", [id])).rejects.toThrow(/No such step/);
    await expect(q({ userId: stranger }, "select public.tick_playbook_step($1, 0, true)", [id])).rejects.toThrow(/Run not found/);
  });
});

describe("undo", () => {
  async function made(run: string, kind: string, ref: string, extra: { undo?: object; reversible?: boolean } = {}) {
    await q(svc, "insert into public.playbook_run_items (workspace_id, run_id, kind, ref, label, undo, reversible) values ($1, $2, $3, $4, $5, $6::jsonb, $7)", [ws, run, kind, ref, `${kind} ${ref}`, JSON.stringify(extra.undo ?? {}), extra.reversible ?? true]);
  }

  it("keeps a person a journey has already emailed, and still removes one whose only journey message was skipped", async () => {
    const rec = await recommendation();
    const id = await running({ credits: 0, ai_credits: 0 }, rec);
    const emailed = (await one<{ id: string }>({ userId: editor }, "insert into public.contacts (workspace_id, full_name, email) values ($1, 'Bea', 'bea@made.example') returning id", [ws])).id;
    const skipped = (await one<{ id: string }>({ userId: editor }, "insert into public.contacts (workspace_id, full_name, email) values ($1, 'Cal', 'cal@made.example') returning id", [ws])).id;
    const receipt = (contact: string, to: string, status: string) =>
      q(svc, "insert into public.message_receipts (workspace_id, contact_id, channel, to_address, idempotency_key, status, reason) values ($1, $2, 'email', $3, $4, $5, $6)", [ws, contact, to, randomBytes(32).toString("hex"), status, status === "skipped" ? "No consent." : null]);
    await receipt(emailed, "bea@made.example", "sent");
    await receipt(skipped, "cal@made.example", "skipped");
    await made(id, "contact", emailed);
    await made(id, "contact", skipped);
    await q(svc, "select public.finish_playbook_run($1, 'done', '{}'::jsonb)", [id]);

    const r = await one<{ r: { undone: number; kept: number } }>({ userId: editor }, "select public.undo_playbook_run($1) as r", [id]);
    expect(r.r).toEqual({ undone: 1, kept: 1 });
    expect(await q(svc, "select 1 from public.contacts where id = $1", [emailed])).toHaveLength(1);
    expect(await q(svc, "select 1 from public.contacts where id = $1", [skipped])).toHaveLength(0);
    const note = await one<{ note: string; state: string }>(svc, "select note, state from public.playbook_run_items where run_id = $1 and ref = $2", [id, emailed]);
    expect(note).toEqual({ state: "kept", note: "Kept: a journey has already emailed them." });
  });

  it("removes lists, companies, people, cards, drafts, partners and codes; keeps what was sent, merged or used", async () => {
    const rec = await recommendation();
    const id = await running({ credits: 0, ai_credits: 0 }, rec);
    const co = (await one<{ id: string }>({ userId: editor }, "insert into public.companies (workspace_id, name) values ($1, 'Made Co') returning id", [ws])).id;
    const keepCo = (await one<{ id: string }>({ userId: editor }, "insert into public.companies (workspace_id, name) values ($1, 'Busy Co') returning id", [ws])).id;
    await q({ userId: editor }, "insert into public.deals (workspace_id, title, company_id) values ($1, 'Owner made this', $2)", [ws, keepCo]);
    const person = (await one<{ id: string }>({ userId: editor }, "insert into public.contacts (workspace_id, company_id, full_name, email) values ($1, $2, 'Ann', 'ann@made.example') returning id", [ws, co])).id;
    const list = (await one<{ id: string }>({ userId: editor }, "insert into public.lead_lists (workspace_id, name, kind) values ($1, 'Run list', 'static') returning id", [ws])).id;
    const old = (await one<{ id: string }>({ userId: editor }, "insert into public.lead_lists (workspace_id, name, kind) values ($1, 'Old list', 'static') returning id", [ws])).id;
    await q({ userId: editor }, "insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $3)", [old, keepCo, ws]);
    const deal = (await one<{ id: string }>({ userId: editor }, "insert into public.deals (workspace_id, title, company_id) values ($1, 'Run deal', $2) returning id", [ws, co])).id;
    const moved = (await one<{ id: string }>({ userId: editor }, "insert into public.deals (workspace_id, title, stage) values ($1, 'Stalled', 'lost') returning id", [ws])).id;
    const movedAgain = (await one<{ id: string }>({ userId: editor }, "insert into public.deals (workspace_id, title, stage) values ($1, 'Moved since', 'won') returning id", [ws])).id;
    const partner = (await one<{ id: string }>({ userId: editor }, "insert into public.partners (workspace_id, name, kind) values ($1, 'Partner', 'referrer') returning id", [ws])).id;
    const code = (await one<{ id: string }>({ userId: editor }, "insert into public.tracked_links (workspace_id, code, destination, partner_id) values ($1, $2, 'https://clinic.example', $3) returning id", [ws, `ref-${randomBytes(3).toString("hex")}`, partner])).id;
    const used = (await one<{ id: string }>({ userId: editor }, "insert into public.tracked_links (workspace_id, code, destination, clicks) values ($1, $2, 'https://clinic.example', 3) returning id", [ws, `ref-${randomBytes(3).toString("hex")}`])).id;
    const draftBatch = (await one<{ id: string }>(svc, "insert into public.outreach_batches (workspace_id, name, status, steps) values ($1, 'Drafts', 'draft', '[]') returning id", [ws])).id;
    const sentBatch = (await one<{ id: string }>(svc, "insert into public.outreach_batches (workspace_id, name, status, steps) values ($1, 'Sent', 'done', '[]') returning id", [ws])).id;

    for (const [kind, ref, extra] of [
      ["company", co, {}],
      ["company", keepCo, {}],
      ["contact", person, {}],
      ["list", list, {}],
      ["list_member", `${old}:${keepCo}`, {}],
      ["deal", deal, {}],
      ["deal_stage", moved, { undo: { previous: "qualified", to: "lost" } }],
      ["deal_stage", movedAgain, { undo: { previous: "lead", to: "lost" } }],
      ["partner", partner, {}],
      ["referral_link", code, {}],
      ["referral_link", used, {}],
      ["outreach_batch", draftBatch, {}],
      ["outreach_batch", sentBatch, {}],
      ["merge", co, { reversible: false }],
    ] as const) {
      await made(id, kind, ref, extra);
    }
    await q(svc, "select public.finish_playbook_run($1, 'done', '{}'::jsonb)", [id]);
    await expect(q({ userId: stranger }, "select public.undo_playbook_run($1)", [id])).rejects.toThrow(/Run not found/);

    const r = await one<{ r: { undone: number; kept: number } }>({ userId: editor }, "select public.undo_playbook_run($1) as r", [id]);
    expect(r.r).toEqual({ undone: 9, kept: 5 });
    const exists = async (table: string, rid: string) => (await q(svc, `select 1 from public.${table} where id = $1`, [rid])).length > 0;
    expect(await exists("companies", co)).toBe(false);
    expect(await exists("companies", keepCo)).toBe(true);
    expect(await exists("contacts", person)).toBe(false);
    expect(await exists("lead_lists", list)).toBe(false);
    expect(await q(svc, "select 1 from public.lead_list_members where list_id = $1", [old])).toHaveLength(0);
    expect(await exists("deals", deal)).toBe(false);
    expect((await one<{ stage: string }>(svc, "select stage::text from public.deals where id = $1", [moved])).stage).toBe("qualified");
    expect((await one<{ stage: string }>(svc, "select stage::text from public.deals where id = $1", [movedAgain])).stage).toBe("won");
    expect(await exists("partners", partner)).toBe(false);
    expect(await exists("tracked_links", code)).toBe(false);
    expect(await exists("tracked_links", used)).toBe(true);
    expect(await exists("outreach_batches", draftBatch)).toBe(false);
    expect(await exists("outreach_batches", sentBatch)).toBe(true);
    const kept = await q<{ kind: string; note: string }>(svc, "select kind, note from public.playbook_run_items where run_id = $1 and state = 'kept' order by id", [id]);
    expect(new Set(kept.map((k) => k.note))).toEqual(new Set(["Kept: it's in use on your pipeline or in outreach.", "The deal moved again since.", "Kept: someone already used this referral link.", "Already sent.", "Merges can't be undone."]));
    expect(new Set(kept.map((k) => k.kind))).toEqual(new Set(["company", "deal_stage", "referral_link", "outreach_batch", "merge"]));
    expect(await runRow(id)).toMatchObject({ status: "undone" });
    expect((await one<{ status: string }>(svc, "select status from public.advisor_recommendations where id = $1", [rec])).status).toBe("planned");
    await expect(q({ userId: editor }, "select public.undo_playbook_run($1)", [id])).rejects.toThrow(/Only a finished run/);
  });

  it("stops an approved batch instead of deleting it", async () => {
    const id = await running({ credits: 0, ai_credits: 0 });
    const b = (await one<{ id: string }>(svc, "insert into public.outreach_batches (workspace_id, name, status, steps) values ($1, 'Approved', 'approved', '[]') returning id", [ws])).id;
    await made(id, "outreach_batch", b);
    await q(svc, "select public.finish_playbook_run($1, 'done', '{}'::jsonb)", [id]);
    await q({ userId: owner }, "select public.undo_playbook_run($1)", [id]);
    expect((await one<{ status: string }>(svc, "select status::text from public.outreach_batches where id = $1", [b])).status).toBe("cancelled");
    expect((await one<{ note: string }>(svc, "select note from public.playbook_run_items where run_id = $1", [id])).note).toBe("Stopped sending. Emails already sent can't be unsent.");
  });
});

describe("weekly repeats", () => {
  beforeEach(async () => {
    await q(svc, "update public.playbook_schedules set status = 'stopped'");
  });

  async function doneRun() {
    const id = await running({ credits: 2, ai_credits: 2 });
    await q(svc, "select public.finish_playbook_run($1, 'done', '{}'::jsonb)", [id]);
    return id;
  }

  it("schedules a finished run, once, and starts it when due with its AI cap reserved and the ledger untouched", async () => {
    const id = await doneRun();
    const s = (await one<{ s: string }>({ userId: editor }, "select public.schedule_playbook_run($1, $2::jsonb) as s", [id, JSON.stringify({ kinds: ["dentist"], onlyNew: true })])).s;
    expect((await one<{ s: string }>({ userId: owner }, "select public.schedule_playbook_run($1, '{\"onlyNew\": true}') as s", [id])).s).toBe(s);
    const sched = await one<{ status: string; next_run_at: string; every_days: number }>(svc, "select status, next_run_at, every_days from public.playbook_schedules where id = $1", [s]);
    expect(sched.status).toBe("active");
    expect(Date.parse(sched.next_run_at) - Date.now()).toBeGreaterThan(6.9 * 86400_000);

    expect(Number((await one<{ n: number }>(svc, "select public.start_scheduled_playbook_runs(10) as n")).n)).toBe(0);
    await q(svc, "update public.playbook_schedules set next_run_at = now() - interval '1 minute' where id = $1", [s]);
    const before = await balance();
    expect(Number((await one<{ n: number }>(svc, "select public.start_scheduled_playbook_runs(10) as n")).n)).toBe(1);
    const next = await one<{ id: string; status: string; params: object; reserved_credits: number; schedule_id: string; job_request_id: string; started_by: string }>(svc, "select * from public.playbook_runs where schedule_id = $1 and id <> $2", [s, id]);
    expect(next).toMatchObject({ status: "queued", params: { onlyNew: true }, reserved_credits: 2, started_by: editor });
    expect(next.job_request_id).toBeTruthy();
    expect(await balance()).toBe(before);
    // Not twice while the last one is still going.
    await q(svc, "update public.playbook_schedules set next_run_at = now() - interval '1 minute' where id = $1", [s]);
    expect(Number((await one<{ n: number }>(svc, "select public.start_scheduled_playbook_runs(10) as n")).n)).toBe(0);
  });

  it("pauses, resumes and stops; a stopped repeat stays stopped", async () => {
    const id = await doneRun();
    const s = (await one<{ s: string }>({ userId: editor }, "select public.schedule_playbook_run($1, '{}') as s", [id])).s;
    await q({ userId: owner }, "select public.set_playbook_schedule($1, 'paused')", [s]);
    await q(svc, "update public.playbook_schedules set next_run_at = now() - interval '1 day' where id = $1", [s]);
    expect(Number((await one<{ n: number }>(svc, "select public.start_scheduled_playbook_runs(10) as n")).n)).toBe(0);
    await q({ userId: owner }, "select public.set_playbook_schedule($1, 'active')", [s]);
    expect(Date.parse((await one<{ t: string }>(svc, "select next_run_at as t from public.playbook_schedules where id = $1", [s])).t)).toBeGreaterThan(Date.now());
    await expect(q({ userId: stranger }, "select public.set_playbook_schedule($1, 'paused')", [s])).rejects.toThrow(/Schedule not found/);
    await q({ userId: editor }, "select public.set_playbook_schedule($1, 'stopped')", [s]);
    await expect(q({ userId: editor }, "select public.set_playbook_schedule($1, 'active')", [s])).rejects.toThrow(/was stopped/);
  });

  it("runs a week whose estimate is more than the ledger holds, and pauses when its creator has left the team", async () => {
    const id = await doneRun();
    const s = (await one<{ s: string }>({ userId: editor }, "select public.schedule_playbook_run($1, '{}') as s", [id])).s;
    await q(svc, "update public.playbook_schedules set next_run_at = now() - interval '1 minute', estimate = '{\"credits\": 999999, \"ai_credits\": 999999}' where id = $1", [s]);
    const before = await balance();
    expect(Number((await one<{ n: number }>(svc, "select public.start_scheduled_playbook_runs(10) as n")).n)).toBe(1);
    expect((await one<{ e: string | null }>(svc, "select last_error as e from public.playbook_schedules where id = $1", [s])).e).toBeNull();
    const week = await one<{ id: string; status: string; reserved_credits: number }>(svc, "select id, status, reserved_credits from public.playbook_runs where schedule_id = $1 and id <> $2", [s, id]);
    expect(week).toMatchObject({ status: "queued", reserved_credits: 100000 });
    expect(await balance()).toBe(before);
    await q(svc, "update public.playbook_runs set status = 'running' where id = $1", [week.id]);
    await q(svc, "select public.finish_playbook_run($1, 'done', '{}'::jsonb)", [week.id]);
    await q(svc, "update public.playbook_schedules set next_run_at = now() - interval '1 minute' where id = $1", [s]);
    await q(svc, "delete from public.team_members where user_id = $1", [editor]);
    await q(svc, "select public.start_scheduled_playbook_runs(10)");
    expect((await one<{ status: string; e: string }>(svc, "select status, last_error as e from public.playbook_schedules where id = $1", [s]))).toEqual({ status: "paused", e: "Paused: the person who set it up is no longer on the team." });
    await joinTeam(db, editor, "member");
  });

  it("undoing the run that set up a repeat stops it", async () => {
    const id = await doneRun();
    const s = (await one<{ s: string }>({ userId: editor }, "select public.schedule_playbook_run($1, '{}') as s", [id])).s;
    await q({ userId: editor }, "select public.undo_playbook_run($1)", [id]);
    expect((await one<{ status: string }>(svc, "select status from public.playbook_schedules where id = $1", [s])).status).toBe("stopped");
  });
});

describe("one plan item per playbook", () => {
  it("planning a newer recommendation replaces the older one and moves its runs", async () => {
    const older = await recommendation("partner-referrals");
    const run = await create(editor, older, { credits: 0, ai_credits: 0 });
    const newer = await recommendation("partner-referrals");
    await q({ userId: editor }, "select public.set_advisor_status($1, 'planned')", [newer]);
    const rows = await q<{ id: string; status: string; replaced_by: string | null }>(svc, "select id, status, replaced_by from public.advisor_recommendations where id = any($1::uuid[])", [[older, newer]]);
    expect(rows.find((r) => r.id === older)).toMatchObject({ status: "new", replaced_by: newer });
    expect(rows.find((r) => r.id === newer)).toMatchObject({ status: "planned", replaced_by: null });
    expect((await runRow(run)).recommendation_id).toBe(newer);
    // A different playbook isn't touched.
    const other = await recommendation("clear-stalled-deals");
    await q({ userId: editor }, "select public.set_advisor_status($1, 'planned')", [other]);
    expect((await one<{ status: string }>(svc, "select status from public.advisor_recommendations where id = $1", [newer])).status).toBe("planned");
  });

  it("the migration fixes duplicates already in plans, keeping the newest", async () => {
    const dir = join(__dirname, "..", "supabase", "migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    const fresh = await freshDatabase({ before: "20261130180000" });
    const u = (await fresh.query<{ id: string }>("insert into auth.users (email) values ('o@x.example') returning id")).rows[0]!.id;
    const w = (await fresh.query<{ id: string }>("insert into public.workspaces (name, slug, created_by) values ('W', 'w', $1) returning id", [u]).catch(async () => fresh.query<{ id: string }>("insert into public.workspaces (name, slug) values ('W', 'w') returning id"))).rows[0]!.id;
    const recs: string[] = [];
    for (const [i, key] of [[1, "partner-referrals"], [2, "partner-referrals"], [3, "clear-stalled-deals"]] as const) {
      const qid = (await fresh.query<{ id: string }>(`insert into public.advisor_questions (workspace_id, question, created_at) values ($1, 'We need more clients', now() - interval '${10 - i} days') returning id`, [w])).rows[0]!.id;
      recs.push(
        (await fresh.query<{ id: string }>("insert into public.advisor_recommendations (workspace_id, question_id, position, title, why, steps, impact, effort, module, playbook_key, status) values ($1, $2, 1, 'Ask partners', 'Why', '[\"Do it.\"]', 'high', 'small', 'partners', $3, 'planned') returning id", [w, qid, key])).rows[0]!.id,
      );
    }
    for (const f of files.filter((f) => f >= "20261130180000")) await fresh.exec(readFileSync(join(dir, f), "utf8"));
    const rows = (await fresh.query<{ id: string; status: string; replaced_by: string | null }>("select id, status, replaced_by from public.advisor_recommendations")).rows;
    expect(rows.find((r) => r.id === recs[0])).toMatchObject({ status: "new", replaced_by: recs[1] });
    expect(rows.find((r) => r.id === recs[1])).toMatchObject({ status: "planned", replaced_by: null });
    expect(rows.find((r) => r.id === recs[2])).toMatchObject({ status: "planned" });
    await fresh.close();
  });
});

describe("per-person emails in Approvals", () => {
  const KEY = randomBytes(32);
  let batch: string;
  let items: string[];

  beforeAll(async () => {
    await q(svc, "update public.business_profiles set sender_name = 'Ann at Clinic', postal_address = '1 High Street, Austin TX' where workspace_id = $1", [ws]);
    await q({ userId: owner }, "select public.save_outreach_mailbox($1, 'gmail', 'ann@clinic.example', '{}', $2)", [ws, seal("refresh-token", KEY)]);
  });

  beforeEach(async () => {
    const co = (await one<{ id: string }>({ userId: editor }, "insert into public.companies (workspace_id, name, website) values ($1, $2, 'https://smile.example') returning id", [ws, `Smile ${randomBytes(2).toString("hex")}`])).id;
    const list = (await one<{ id: string }>({ userId: editor }, "insert into public.lead_lists (workspace_id, name, kind) values ($1, $2, 'static') returning id", [ws, `List ${randomBytes(3).toString("hex")}`])).id;
    await q({ userId: editor }, "insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $3)", [list, co, ws]);
    for (const n of ["ann", "bob"]) {
      await q(svc, "insert into public.contacts (workspace_id, company_id, full_name, first_name, email, email_status, kind) values ($1, $2, $3, $3, $4, 'valid', 'business')", [ws, co, n, `${n}.${randomBytes(3).toString("hex")}@smile.example`]);
    }
    batch = (await one<{ id: string }>({ userId: editor }, "select public.create_outreach_batch($1, 'Personal', $2) as id", [ws, list])).id;
    await q({ userId: editor }, "update public.outreach_batches set steps = $2::jsonb where id = $1", [batch, JSON.stringify([{ subject: "Hello {{company}}", body: "Hi {{first_name|there}}" }])]);
    items = (await q<{ id: string }>(svc, "select id from public.outreach_items where batch_id = $1 order by email", [batch])).map((r) => r.id);
  });

  const hash = () => one<{ h: string }>(svc, "select public.outreach_batch_hash($1) as h", [batch]).then((r) => r.h);

  it("an item without its own email hashes as before; its own email and date are covered", async () => {
    const plain = await hash();
    await q({ userId: editor }, "select public.set_outreach_item_message($1, 'Your new booking page', 'Hi Ann, I saw Smile opened on Saturdays.')", [items[0]]);
    const personal = await hash();
    expect(personal).not.toBe(plain);
    await q({ userId: editor }, "select public.set_outreach_item_message($1, 'Your new booking page', 'Hi Ann, I saw Smile opened on Saturdays.', '2027-01-02T09:00:00Z')", [items[0]]);
    expect(await hash()).not.toBe(personal);
    expect(await one(svc, "select message, send_after from public.outreach_items where id = $1", [items[0]])).toMatchObject({ message: { subject: "Your new booking page", body: "Hi Ann, I saw Smile opened on Saturdays." } });
  });

  it("editing or removing one person while waiting renews the request; approved batches can't change", async () => {
    const first = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [batch])).id;
    await q({ userId: owner }, "select public.set_outreach_item_message($1, 'Edited', 'A better first line for Ann.')", [items[0]]);
    const second = (await one<{ id: string; status: string }>(svc, "select approval_id as id, status::text from public.outreach_batches where id = $1", [batch]));
    expect(second.status).toBe("pending");
    expect(second.id).not.toBe(first);
    expect((await one<{ status: string }>(svc, "select status::text from public.approvals where id = $1", [first])).status).toBe("expired");
    expect((await one<{ h: string }>(svc, "select payload_hash as h from public.approvals where id = $1", [second.id])).h).toBe(await hash());

    await q({ userId: editor }, "select public.remove_outreach_item($1)", [items[1]]);
    const third = await one<{ id: string; status: string }>(svc, "select approval_id as id, status::text from public.outreach_batches where id = $1", [batch]);
    expect(third.status).toBe("pending");
    expect(third.id).not.toBe(second.id);
    expect((await one<{ people: number }>(svc, "select (payload ->> 'people')::integer as people from public.approvals where id = $1", [third.id])).people).toBe(1);

    // A Member prepares the emails; only an Owner or Admin sends them out.
    await expect(q({ userId: editor }, "select public.decide_approval($1, true)", [third.id])).rejects.toThrow(/Only an Owner or Admin can approve/);
    await q({ userId: owner }, "select public.decide_approval($1, true)", [third.id]);
    expect((await one<{ ok: boolean }>(svc, "select public.outreach_approval_matches($1) as ok", [batch])).ok).toBe(true);
    await expect(q({ userId: owner }, "select public.set_outreach_item_message($1, 'Late', 'Too late')", [items[0]])).rejects.toThrow(/was approved/);
    await expect(q({ userId: owner }, "select public.remove_outreach_item($1)", [items[0]])).rejects.toThrow(/approved batch/);
    await expect(q(svc, "update public.outreach_items set message = '{\"subject\": \"x\", \"body\": \"y\"}' where id = $1", [items[0]])).rejects.toThrow(/was approved/);
  });

  it("checks the email and who's asking", async () => {
    await expect(q({ userId: stranger }, "select public.set_outreach_item_message($1, 'S', 'B')", [items[0]])).rejects.toThrow(/Email not found/);
    await expect(q({ userId: editor }, "select public.set_outreach_item_message($1, '', 'B')", [items[0]])).rejects.toThrow(/Write a subject/);
    await expect(q({ userId: editor }, "select public.set_outreach_item_message($1, 'S', $2)", [items[0], "x".repeat(5001)])).rejects.toThrow(/Write the email/);
    await expect(q({ userId: editor }, "select public.set_outreach_item_message($1, 'S', 'B', now() + interval '2 years')", [items[0]])).rejects.toThrow(/within the next year/);
  });
});
