// Journeys playbooks on the worker, end to end against the real migrations
// (PGlite): the playbook_run task with the database-backed services and a mock
// AI model, then the database functions they use (enrollment above 1,000
// people with suppressions, stop when booked) and undo. Nothing here reaches
// the network or sends an email.
import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { MockLanguageModelV4 } from "../packages/runs/src/testing-model";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { seal } from "../apps/worker/src/secrets";
import { makePlaybookRun } from "../apps/worker/src/tasks/playbook-run";
import { estimateRun, RECIPES, storedEstimate } from "../packages/runs/src";
import { planFacts } from "../packages/runs/src/testing";

const quiet = createLog({ level: "error", write: () => {} });
const KEY = randomBytes(32);
const svc = { role: "service_role" as const };
type Who = { userId?: string; role?: "service_role" };

let db: PGlite;
let owner: string;
let editor: string;
let ws: string;
let worker: Database;
let drafts = 0;

const q = <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const one = async <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) => (await q<T>(who, sql, args))[0] as T;
const n = async (sql: string, args: unknown[] = []) => Number((await one<{ n: number }>(svc, sql, args)).n);

/** Writes the journey email in the business's voice, keeping the placeholders. */
const model = new MockLanguageModelV4({
  provider: "mock",
  modelId: "mock-journeys",
  doGenerate: async () => {
    drafts++;
    const body = "Hi {{firstName}},\n\nThank you for choosing us. Everything you need is here: {{link}}\n\nIf you have a question, reply to this email and we'll help.\n\n{{business}}";
    return {
      content: [{ type: "text", text: JSON.stringify({ subject: "A note from {{business}}", body }) }],
      finishReason: { unified: "stop", raw: undefined },
      usage: { inputTokens: { total: 300, noCache: 300, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 120, text: 120, reasoning: 0 } },
      warnings: [],
    };
  },
});

const task = () =>
  makePlaybookRun({
    db: worker,
    serviceDeps: {
      leads: { find: async () => ({ companies: [], place: { name: "x", bbox: [0, 0, 1, 1] } }), attribution: "" },
      enrich: { paidCostCredits: 0, enrich: async () => { throw new Error("not used"); } },
      appUrl: "https://climbos.app",
      enrichGapMs: 0,
    },
    ai: { env: { CONNECTIONS_KEY: KEY.toString("base64") }, createModel: () => model },
  });

async function plan(key: string, params: unknown) {
  const recipe = RECIPES.get(key)!;
  const p = recipe.params.parse(params);
  const estimate = storedEstimate(estimateRun(recipe, p, planFacts()));
  return (await one<{ id: string }>({ userId: editor }, "select public.create_playbook_run($1, null, $2, $3, $4::jsonb, '[]', $5::jsonb) as id", [ws, key, recipe.title, JSON.stringify(p), JSON.stringify(estimate)])).id;
}

type RunRow = { status: string; error: string | null; reserved_credits: number; used_credits: number; state: { steps: { summary?: string; error?: string }[] } };
async function start(run: string) {
  const job = (await one<{ j: string }>({ userId: editor }, "select public.start_playbook_run($1) as j", [run])).j;
  await task()({ request_id: job, workspace_id: ws }, { log: quiet, attempts: 1, maxAttempts: 1 });
  return one<RunRow>(svc, "select status, error, reserved_credits, used_credits, state from public.playbook_runs where id = $1", [run]);
}

const contact = async (email: string, consent: string, over: { kind?: string; source?: string } = {}) =>
  (await one<{ id: string }>(svc, "insert into public.contacts (workspace_id, full_name, email, kind, consent, source) values ($1, $2, $3, $4, $5::public.consent_basis, $6::jsonb) returning id", [ws, email.split("@")[0], email, over.kind ?? "consumer", consent, JSON.stringify({ kind: over.source ?? "manual" })])).id;

beforeAll(async () => {
  db = await freshDatabase();
  worker = createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
  owner = await createUser(db, "owner@salon.example");
  editor = await createUser(db, "editor@salon.example");
  ws = (await one<{ id: string }>({ userId: owner }, "select public.create_workspace('Cut Above', 'cut') as id")).id;
  await joinTeam(db, editor, "member");
  await q(svc, "insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, 100, 'test', 'start')", [ws]);
  await q(svc, "update public.business_profiles set sender_name = 'Cut Above', postal_address = '1 High St, Leeds', website_url = 'https://cutabove.example', time_zone = 'Europe/London' where workspace_id = $1", [ws]);
  await q(svc, "insert into public.platform_secrets (provider, label, ciphertext, last4, active) values ('anthropic', 'Test', $1, 'test', true)", [seal("sk-ant-test-key-that-is-long", KEY)]);
});

describe("Journeys playbooks on the worker", () => {
  let welcomeRun: string;
  let journey: string;

  it("welcome-new-customers: drafts with AI, adds customers who can get emails, asks for one approval", async () => {
    await contact("ann@home.example", "customer");
    await contact("bo@home.example", "customer");
    await contact("cy@home.example", "none");
    const gone = await contact("gone@home.example", "customer");
    await q(svc, "insert into public.suppressions (workspace_id, value, reason) values ($1, 'gone@home.example', 'bounced')", [ws]);
    expect(gone).toBeTruthy();
    const counted = await one<{ r: { matched: number; eligible: number; blocked: { reason: string; count: number }[] } }>({ userId: editor }, "select public.journey_audience_count($1, $2::jsonb) as r", [ws, JSON.stringify({ sources: ["customers"], within_days: 14 })]);
    expect(counted.r).toMatchObject({ matched: 3, eligible: 2, blocked: [{ reason: "This address is on the suppression list (an earlier bounce or complaint).", count: 1 }] });

    welcomeRun = await plan("welcome-new-customers", { link: "https://cutabove.example", counts: counted.r });
    const r = await start(welcomeRun);
    expect(r.state.steps.map((s) => s.error ?? null)).toEqual([null, null, null]);
    expect(r.status).toBe("done");
    expect(r.state.steps.map((s) => s.summary)).toEqual([
      "Wrote “Welcome new customers” with 3 emails; it stays a draft until you approve it.",
      "Added 2 people to “Welcome new customers”; 1 can't get emails (mostly: the address is on the suppression list (an earlier bounce or complaint)).",
      "Sent “Welcome new customers” to Approvals. Nothing goes out until you approve it; you can change any email in Journeys first.",
    ]);
    expect(drafts).toBe(3);
    expect({ reserved: r.reserved_credits, used: r.used_credits }).toEqual({ reserved: 3, used: 3 });
    const j = await one<{ id: string; status: string; kind: string; link_url: string; postal_address: string; from_name: string; timezone: string; quiet_start: number }>(svc, "select id, status::text, kind, link_url, postal_address, from_name, timezone, quiet_start from public.journeys where workspace_id = $1", [ws]);
    journey = j.id;
    expect(j).toMatchObject({ status: "draft", kind: "welcome", link_url: "https://cutabove.example/", postal_address: "1 High St, Leeds", from_name: "Cut Above", timezone: "Europe/London", quiet_start: 21 });
    expect(await q(svc, "select subject, wait_hours from public.journey_steps where journey_id = $1 order by position", [journey])).toEqual([
      { subject: "A note from {{business}}", wait_hours: 0 },
      { subject: "A note from {{business}}", wait_hours: 72 },
      { subject: "A note from {{business}}", wait_hours: 96 },
    ]);
    expect(await n("select count(*)::integer as n from public.journey_enrollments where journey_id = $1 and playbook_run_id = $2", [journey, welcomeRun])).toBe(2);
    expect(await one(svc, "select a.kind, a.status from public.approvals a join public.journeys j on j.activation_approval_id = a.id where j.id = $1", [journey])).toEqual({ kind: "journey.activate", status: "pending" });
    expect(await q(svc, "select kind, ref from public.playbook_run_items where run_id = $1 order by id", [welcomeRun])).toEqual([
      { kind: "journey", ref: journey },
      { kind: "journey_enrollments", ref: journey },
    ]);
  });

  it("a weekly repeat adds new customers to the same journey and doesn't ask again", async () => {
    await contact("new@home.example", "customer");
    const recipe = RECIPES.get("welcome-new-customers")!;
    const run = await plan("welcome-new-customers", recipe.weekly!(recipe.params.parse({ link: "https://cutabove.example" })));
    const before = drafts;
    const r = await start(run);
    expect(r.status).toBe("done");
    expect(drafts).toBe(before);
    expect(r.state.steps.map((s) => s.summary)).toEqual([
      "Using your “Welcome new customers” journey.",
      "Added 1 person to “Welcome new customers”; 2 people were already in it; 1 can't get emails (mostly: the address is on the suppression list (an earlier bounce or complaint)).",
      "“Welcome new customers” still waits for approval in Approvals.",
    ]);
    expect(await n("select count(*)::integer as n from public.journeys where workspace_id = $1", [ws])).toBe(1);
    expect(r.used_credits).toBe(0);
    // Undoing the repeat removes only the person it added.
    await q({ userId: editor }, "select public.undo_playbook_run($1)", [run]);
    expect(await n("select count(*)::integer as n from public.journey_enrollments where journey_id = $1", [journey])).toBe(2);
    expect(await n("select count(*)::integer as n from public.journeys where workspace_id = $1", [ws])).toBe(1);
  });

  it("undo deletes the draft journey, its people and steps, and expires the waiting approval", async () => {
    const approval = (await one<{ a: string }>(svc, "select activation_approval_id as a from public.journeys where id = $1", [journey])).a;
    const r = await one<{ r: { undone: number; kept: number } }>({ userId: editor }, "select public.undo_playbook_run($1) as r", [welcomeRun]);
    expect(r.r).toEqual({ undone: 2, kept: 0 });
    expect(await n("select count(*)::integer as n from public.journeys where id = $1", [journey])).toBe(0);
    expect(await n("select count(*)::integer as n from public.journey_steps where journey_id = $1", [journey])).toBe(0);
    expect(await n("select count(*)::integer as n from public.journey_enrollments where journey_id = $1", [journey])).toBe(0);
    expect((await one<{ status: string }>(svc, "select status from public.approvals where id = $1", [approval])).status).toBe("expired");
  });

  it("remind-clients-to-rebook: imports the client list as customers and holds each client until they're due", async () => {
    const rows = [
      { full_name: "Due Dee", email: "due@clients.example", consent: "customer" },
      { full_name: "Later Lee", email: "later@clients.example", consent: "customer" },
      { full_name: "Ann", email: "ann@home.example", consent: "customer" },
    ];
    const batch = (
      await one<{ id: string }>(
        { userId: editor },
        "insert into public.lead_import_batches (workspace_id, kind, contact_kind, attested, attestation_text, data, rows_total, filename) values ($1, 'people', 'consumer', true, 'I have permission to contact these people.', $2::jsonb, 3, 'clients.csv') returning id",
        [ws, JSON.stringify(rows)],
      )
    ).id;
    const later = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
    const run = await plan("remind-clients-to-rebook", {
      link: "https://cutabove.example/book",
      everyDays: 42,
      file: { batchId: batch, filename: "clients.csv", rows: 3, columns: ["Name", "Email", "Last visit"] },
      dateColumn: "Last visit",
      dates: { "due@clients.example": "2026-01-05", "later@clients.example": later, "ann@home.example": "2026-02-01" },
    });
    const r = await start(run);
    expect(r.state.steps.map((s) => s.error ?? null)).toEqual([null, null, null, null]);
    expect(r.state.steps[0]!.summary).toBe("Imported 2 new people; 1 person was already in climbOS.");
    const j = (await one<{ id: string; stop: boolean }>(svc, "select id, stop_when_booked as stop from public.journeys where workspace_id = $1 and name = 'Time to book again'", [ws]));
    expect(j.stop).toBe(true);
    const people = await q<{ email: string; future: boolean }>(svc, "select c.email, e.next_send_at > now() + interval '1 day' as future from public.journey_enrollments e join public.contacts c on c.id = e.contact_id where e.journey_id = $1 order by c.email", [j.id]);
    expect(people).toEqual([
      { email: "ann@home.example", future: false },
      { email: "due@clients.example", future: false },
      { email: "later@clients.example", future: true },
    ]);
    // A client whose deal moves to Booked stops getting reminders.
    const due = (await one<{ id: string }>(svc, "select id from public.contacts where email = 'due@clients.example'")).id;
    await q(svc, "insert into public.deals (workspace_id, title, contact_id, stage) values ($1, 'Haircut', $2, 'booked')", [ws, due]);
    expect(await one(svc, "select state, state_reason from public.journey_enrollments where journey_id = $1 and contact_id = $2", [j.id, due])).toEqual({ state: "stopped", state_reason: "They booked." });
    // Undo removes the journey and the two people the import added (Ann was already there).
    await q({ userId: editor }, "select public.undo_playbook_run($1)", [run]);
    expect(await n("select count(*)::integer as n from public.journeys where id = $1", [j.id])).toBe(0);
    expect(await n("select count(*)::integer as n from public.contacts where email in ('due@clients.example', 'later@clients.example')")).toBe(0);
    expect(await n("select count(*)::integer as n from public.contacts where email = 'ann@home.example'")).toBe(1);
  });
});

describe("journey audiences in the database", () => {
  it("enrolls everyone eligible above 1,000 people, skipping suppressed and unconsented ones, with matching counts", async () => {
    await q(
      svc,
      `insert into public.contacts (workspace_id, email, kind, consent, source)
       select $1, 'bulk' || g || '@many.example', 'consumer', case when g % 10 = 0 then 'none' else 'customer' end::public.consent_basis, '{"kind":"csv"}'
       from generate_series(1, 1500) g`,
      [ws],
    );
    await q(svc, "insert into public.suppressions (workspace_id, value, reason) select $1, 'bulk' || g || '@many.example', 'unsubscribed' from generate_series(1, 1200, 4) g", [ws]);
    const j = (await one<{ id: string }>({ userId: editor }, "insert into public.journeys (workspace_id, name, kind, postal_address, created_by) values ($1, 'Bulk', 'custom', '1 High St', $2) returning id", [ws, editor])).id;
    await q({ userId: editor }, "insert into public.journey_steps (workspace_id, journey_id, subject, body) values ($1, $2, 'Hi', 'Hi {{firstName}}')", [ws, j]);
    const spec = JSON.stringify({ sources: ["all"], q: "@many.example" });
    const count = await one<{ r: { matched: number; eligible: number } }>({ userId: editor }, "select public.journey_audience_count($1, $2::jsonb, $3) as r", [ws, spec, j]);
    // 1,500 people; 150 never agreed; 300 suppressed (bulk1, 5, 9, … are all customers).
    expect(count.r).toMatchObject({ matched: 1500, eligible: 1050 });
    const r = await one<{ r: { added: number; blocked: number; already: number } }>({ userId: editor }, "select public.enroll_journey_audience($1, $2::jsonb) as r", [j, spec]);
    expect(r.r).toMatchObject({ added: 1050, blocked: 450, already: 0 });
    expect(await n("select count(*)::integer as n from public.journey_enrollments where journey_id = $1", [j])).toBe(1050);
    const again = await one<{ r: { added: number; already: number } }>({ userId: editor }, "select public.enroll_journey_audience($1, $2::jsonb) as r", [j, spec]);
    expect(again.r).toMatchObject({ added: 0, already: 1050 });
  });

  it("only people on the team enroll or count, and runs must be the workspace's own", async () => {
    const stranger = await createUser(db, "stranger@else.example");
    const j = (await one<{ id: string }>(svc, "select id from public.journeys where workspace_id = $1 and name = 'Bulk'", [ws])).id;
    await expect(q({ userId: stranger }, "select public.journey_audience_count($1, '{}'::jsonb)", [ws])).rejects.toThrow(/Workspace not found/);
    await expect(q({ userId: stranger }, "select public.enroll_journey_audience($1, '{}'::jsonb)", [j])).rejects.toThrow(/Journey not found/);
    // Once on the team (as an Admin) they can make a workspace of their own; its runs stay its own.
    await joinTeam(db, stranger, "admin");
    const other = (await one<{ id: string }>({ userId: stranger }, "select public.create_workspace('Else', 'else') as id")).id;
    const otherRun = (await one<{ id: string }>({ userId: stranger }, "select public.create_playbook_run($1, null, 'welcome-new-customers', 'Welcome', '{}'::jsonb, '[]', '{}'::jsonb) as id", [other])).id;
    await expect(q({ userId: editor }, "select public.enroll_journey_audience($1, '{}'::jsonb, $2)", [j, otherRun])).rejects.toThrow(/another workspace/);
  });

  it("undo pauses a journey that is already on and keeps it", async () => {
    await contact("live@home.example", "customer");
    const run = await plan("welcome-new-customers", { link: "https://cutabove.example", withinDays: 1 });
    const r = await start(run);
    expect(r.status).toBe("done");
    const j = (await one<{ id: string; a: string }>(svc, "select id, activation_approval_id as a from public.journeys where workspace_id = $1 and name = 'Welcome new customers'", [ws]));
    await q({ userId: owner }, "select public.decide_approval($1, true, null)", [j.a]);
    expect((await one<{ s: string }>(svc, "select status::text as s from public.journeys where id = $1", [j.id])).s).toBe("active");
    const u = await one<{ r: { undone: number; kept: number } }>({ userId: editor }, "select public.undo_playbook_run($1) as r", [run]);
    // The journey trigger keeps the active journey; the totals count it as kept.
    expect(u.r.kept).toBe(await n("select count(*)::integer as n from public.playbook_run_items where run_id = $1 and state = 'kept'", [run]));
    expect(u.r.kept).toBeGreaterThanOrEqual(1);
    expect(u.r.undone + u.r.kept).toBe(2);
    expect(await one(svc, "select status::text as status, paused_reason from public.journeys where id = $1", [j.id])).toEqual({ status: "paused", paused_reason: "The run that made it was undone." });
    expect(await one(svc, "select state, note from public.playbook_run_items where run_id = $1 and kind = 'journey'", [run])).toEqual({ state: "kept", note: "Paused it and stopped everyone in it. Emails already sent can't be unsent." });
  });
});
