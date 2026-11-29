// Outreach through OpenOutreach: batches, the owner's approval, row-level
// security (supabase/migrations/20261129231000_outreach.sql) and the
// openoutreach_sync worker task against a fake bridge. Nothing here reaches a
// real OpenOutreach copy or a mailbox.
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { seal } from "../apps/worker/src/secrets";
import type { JobContext } from "../apps/worker/src/tasks/context";
import { makeOpenOutreachSync, syncWorkspace, type Bridge, type PushBody } from "../apps/worker/src/tasks/openoutreach-sync";
import type { BridgeLead } from "../packages/leads/src/outreach";

const quiet = createLog({ level: "error", write: () => {} });
const ctx: JobContext = { log: quiet, attempts: 1, maxAttempts: 5 };
const KEY = randomBytes(32);
const KEY_B64 = KEY.toString("base64");

let db: PGlite;
let owner: string;
let editor: string;
let viewer: string;
let stranger: string;
let ws: string;
let list: string;
let company: string;

const svc = { role: "service_role" as const };
const run = <T = Record<string, unknown>>(who: { userId?: string; role?: "service_role" }, sql: string, args: unknown[] = []) =>
  as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const one = async <T = Record<string, unknown>>(who: { userId?: string; role?: "service_role" }, sql: string, args: unknown[] = []) =>
  (await run<T>(who, sql, args))[0] as T;
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));

const STEPS = JSON.stringify([
  { subject: "Quick question for {{company|your team}}", body: "Hi {{first_name|there}},\n\nWe help clinics like yours fill gaps in the diary." },
  { body: "Hi {{first_name|there}}, just checking this reached you.", delay_days: 3 },
]);

async function person(email: string, extra: Record<string, unknown> = {}) {
  const cols = { workspace_id: ws, company_id: company, full_name: "Ann Smith", first_name: "Ann", email, email_status: "valid", kind: "business", ...extra };
  const keys = Object.keys(cols);
  return (
    await one<{ id: string }>(
      { userId: editor },
      `insert into public.contacts (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
      Object.values(cols),
    )
  ).id;
}

async function readyToRequest() {
  await run({ userId: owner }, "insert into public.outreach_settings (workspace_id, daily_limit, sender_name, postal_address) values ($1, 2, 'Ann at Acme', '1 High Street, Leeds LS1 1AA')", [ws]);
  await run(svc, "insert into public.connections (workspace_id, provider, external_id, account_label, secret_ciphertext) values ($1, 'openoutreach', 'bridge', 'Bridge', $2)", [
    ws,
    seal(JSON.stringify({ url: "http://climbos-oo-acme.internal:8080", token: "t".repeat(40) }), KEY),
  ]);
}

async function draftBatch(verified = true) {
  const id = (await one<{ id: string }>({ userId: editor }, "select public.create_outreach_batch($1, 'Leeds dentists', $2, $3) as id", [ws, list, verified])).id;
  await run({ userId: editor }, "update public.outreach_batches set steps = $2::jsonb where id = $1", [id, STEPS]);
  return id;
}

async function approvedBatch() {
  await readyToRequest();
  const id = await draftBatch();
  const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [id])).id;
  await run({ userId: owner }, "select public.decide_approval($1, true)", [appr]);
  return id;
}

const batch = (id: string) => one<{ status: string; approval_id: string | null; approved_hash: string | null; last_error: string | null }>(svc, "select * from public.outreach_batches where id = $1", [id]);
const items = (id: string) =>
  run<{ id: string; email: string; status: string; outcome: string | null; contact_id: string }>(svc, "select * from public.outreach_items where batch_id = $1 order by email", [id]);

beforeEach(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@example.com");
  editor = await createUser(db, "editor@example.com");
  viewer = await createUser(db, "viewer@example.com");
  stranger = await createUser(db, "stranger@example.com");
  ws = (await one<{ id: string }>({ userId: owner }, "select public.create_workspace('Acme', 'acme') as id")).id;
  await run(svc, "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'viewer')", [ws, editor, viewer]);
  company = (await one<{ id: string }>({ userId: editor }, "insert into public.companies (workspace_id, name, website, city) values ($1, 'Smile Dental', 'https://smile.co.uk', 'Leeds') returning id", [ws])).id;
  list = (await one<{ id: string }>({ userId: editor }, "insert into public.lead_lists (workspace_id, name, kind) values ($1, 'Dentists', 'static') returning id", [ws])).id;
  await run({ userId: editor }, "insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $3)", [list, company, ws]);
});

describe("building a batch", () => {
  it("takes only business contacts with a usable, unsuppressed email", async () => {
    await person("ann@smile.co.uk");
    await person("cons@smile.co.uk", { kind: "consumer" });
    await person("bad@smile.co.uk", { email_status: "invalid" });
    await person("unverified@smile.co.uk", { email_status: "unverified" });
    await person("gone@smile.co.uk", { unsubscribed_at: new Date().toISOString() });
    await person("blocked@smile.co.uk");
    await run({ userId: editor }, "insert into public.suppressions (workspace_id, value) values ($1, 'blocked@smile.co.uk')", [ws]);

    const strict = await draftBatch(true);
    expect((await items(strict)).map((i) => i.email)).toEqual(["ann@smile.co.uk"]);
    // Ann is now in a batch, so a second one only finds the unverified person.
    const loose = await draftBatch(false);
    expect((await items(loose)).map((i) => i.email)).toEqual(["unverified@smile.co.uk"]);
    const vars = (await one<{ vars: Record<string, string> }>(svc, "select vars from public.outreach_items where batch_id = $1", [strict])).vars;
    expect(vars).toMatchObject({ first_name: "Ann", company: "Smile Dental", city: "Leeds" });
  });

  it("says why when nobody qualifies, and viewers and strangers can't build or see batches", async () => {
    await expect(draftBatch()).rejects.toThrow(/No one on this list can be contacted/);
    await person("ann@smile.co.uk");
    await expect(one({ userId: viewer }, "select public.create_outreach_batch($1, 'x', $2)", [ws, list])).rejects.toThrow(/Only owners and editors/);
    await expect(one({ userId: stranger }, "select public.create_outreach_batch($1, 'x', $2)", [ws, list])).rejects.toThrow(/Only owners and editors/);
    const id = await draftBatch();
    expect(await run({ userId: viewer }, "select id from public.outreach_items where batch_id = $1", [id])).toHaveLength(1);
    expect(await run({ userId: stranger }, "select id from public.outreach_batches")).toHaveLength(0);
    expect(await run({ userId: stranger }, "select id from public.outreach_items")).toHaveLength(0);
    // People can't write items or batch status directly.
    await expect(run({ userId: editor }, "insert into public.outreach_items (workspace_id, batch_id, contact_id, email) select workspace_id, batch_id, contact_id, 'x@y.co' from public.outreach_items")).rejects.toThrow(/permission denied/);
    await expect(run({ userId: editor }, "update public.outreach_batches set status = 'approved' where id = $1", [id])).rejects.toThrow(/permission denied/);
    await expect(run({ userId: editor }, "update public.outreach_items set status = 'emailed'")).rejects.toThrow(/permission denied/);
  });

  it("lets only owners change outreach settings", async () => {
    await expect(run({ userId: editor }, "insert into public.outreach_settings (workspace_id, daily_limit) values ($1, 50)", [ws])).rejects.toThrow(/row-level security/);
    await run({ userId: owner }, "insert into public.outreach_settings (workspace_id, daily_limit) values ($1, 5)", [ws]);
    expect(await run({ userId: editor }, "update public.outreach_settings set daily_limit = 100 where workspace_id = $1 returning 1", [ws])).toHaveLength(0);
    await expect(run({ userId: owner }, "update public.outreach_settings set daily_limit = 101 where workspace_id = $1", [ws])).rejects.toThrow(/check constraint/);
  });
});

describe("approval", () => {
  beforeEach(async () => {
    await person("ann@smile.co.uk");
    await person("bob@smile.co.uk", { first_name: null, full_name: "Bob" });
  });

  it("needs steps, sender details and a connection first", async () => {
    const id = (await one<{ id: string }>({ userId: editor }, "select public.create_outreach_batch($1, 'B', $2) as id", [ws, list])).id;
    await expect(one({ userId: editor }, "select public.request_outreach_approval($1)", [id])).rejects.toThrow(/Write the first email/);
    await run({ userId: editor }, "update public.outreach_batches set steps = $2::jsonb where id = $1", [id, JSON.stringify([{ subject: "Hi", body: "x" }, { body: "y", delay_days: 0 }])]);
    await expect(one({ userId: editor }, "select public.request_outreach_approval($1)", [id])).rejects.toThrow(/1 to 30 working days/);
    await run({ userId: editor }, "update public.outreach_batches set steps = $2::jsonb where id = $1", [id, STEPS]);
    await expect(one({ userId: editor }, "select public.request_outreach_approval($1)", [id])).rejects.toThrow(/sender name and postal address/);
    await run({ userId: owner }, "insert into public.outreach_settings (workspace_id, sender_name, postal_address) values ($1, 'Ann', '1 High Street, Leeds')", [ws]);
    await expect(one({ userId: editor }, "select public.request_outreach_approval($1)", [id])).rejects.toThrow(/Connect your OpenOutreach/);
  });

  it("pins the list and templates, and only the owner can approve", async () => {
    await readyToRequest();
    const id = await draftBatch();
    const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [id])).id;
    const a = await one<{ kind: string; payload: { people: number }; payload_hash: string; summary: string }>(svc, "select * from public.approvals where id = $1", [appr]);
    expect(a.kind).toBe("outreach.email");
    expect(a.payload.people).toBe(2);
    expect(a.summary).toMatch(/At most 2 new people a day/);
    expect(a.payload_hash).toBe((await one<{ h: string }>(svc, "select public.outreach_batch_hash($1) as h", [id])).h);
    expect((await batch(id)).status).toBe("pending");

    await expect(run({ userId: editor }, "select public.decide_approval($1, true)", [appr])).rejects.toThrow(/Only the workspace owner can approve outreach/);
    await run({ userId: owner }, "select public.decide_approval($1, true)", [appr]);
    const b = await batch(id);
    expect(b.status).toBe("approved");
    expect((await one<{ ok: boolean }>(svc, "select public.outreach_approval_matches($1) as ok", [id])).ok).toBe(true);

    // Approved content is frozen.
    expect(await run({ userId: editor }, "update public.outreach_batches set steps = '[]' where id = $1 returning id", [id])).toHaveLength(0);
    await expect(run(svc, "update public.outreach_batches set steps = '[]' where id = $1", [id])).rejects.toThrow(/was approved/);
    await expect(run({ userId: editor }, "delete from public.outreach_items where batch_id = $1", [id])).resolves.toBeDefined();
    expect(await items(id)).toHaveLength(2);
    await expect(run({ userId: editor }, "delete from public.outreach_batches where id = $1 returning id", [id])).resolves.toHaveLength(0);
  });

  it("expires a waiting request when the batch or the footer changes", async () => {
    await readyToRequest();
    const id = await draftBatch();
    const first = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [id])).id;
    await run({ userId: editor }, "update public.outreach_batches set name = 'Renamed' where id = $1", [id]);
    expect((await one<{ status: string }>(svc, "select status from public.approvals where id = $1", [first])).status).toBe("expired");
    expect((await batch(id)).status).toBe("draft");

    const second = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [id])).id;
    await run({ userId: editor }, "delete from public.outreach_items where batch_id = $1 and email = 'bob@smile.co.uk'", [id]);
    expect((await one<{ status: string }>(svc, "select status from public.approvals where id = $1", [second])).status).toBe("expired");

    const third = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [id])).id;
    await run({ userId: owner }, "update public.outreach_settings set postal_address = '2 Low Road, York' where workspace_id = $1", [ws]);
    expect((await one<{ status: string }>(svc, "select status from public.approvals where id = $1", [third])).status).toBe("expired");
    await expect(run({ userId: owner }, "select public.decide_approval($1, true)", [third])).rejects.toThrow(/already decided/);
  });

  it("stops matching when the footer changes after approval, and a rejection returns to draft", async () => {
    const id = await approvedBatch();
    await run({ userId: owner }, "update public.outreach_settings set sender_name = 'Someone else' where workspace_id = $1", [ws]);
    expect((await one<{ ok: boolean }>(svc, "select public.outreach_approval_matches($1) as ok", [id])).ok).toBe(false);

    const other = (await one<{ id: string }>({ userId: editor }, "insert into public.lead_lists (workspace_id, name, kind) values ($1, 'More', 'static') returning id", [ws])).id;
    const co2 = (await one<{ id: string }>({ userId: editor }, "insert into public.companies (workspace_id, name) values ($1, 'Bright Teeth') returning id", [ws])).id;
    await run({ userId: editor }, "insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $3)", [other, co2, ws]);
    await run({ userId: editor }, "insert into public.contacts (workspace_id, company_id, email, email_status) values ($1, $2, 'cy@bright.co.uk', 'valid')", [ws, co2]);
    const b2 = (await one<{ id: string }>({ userId: editor }, "select public.create_outreach_batch($1, 'More', $2) as id", [ws, other])).id;
    await run({ userId: editor }, "update public.outreach_batches set steps = $2::jsonb where id = $1", [b2, STEPS]);
    const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [b2])).id;
    await run({ userId: editor }, "select public.decide_approval($1, false)", [appr]);
    expect((await batch(b2)).status).toBe("draft");
  });
});

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------

function fakeBridge(opts: { ready?: boolean; results?: (ids: string[]) => BridgeLead[] } = {}) {
  const calls: string[] = [];
  const pushed: PushBody[] = [];
  const stopped: string[] = [];
  const bridge: Bridge = {
    async health() {
      calls.push("health");
      return opts.ready === false ? { ok: true, ready: false, missing: ["OUTSEND_MAILBOX_ADDRESS"] } : { ok: true, ready: true, mailbox: "ann@acme.co.uk" };
    },
    async push(_batch, body) {
      calls.push(`push:${body.leads.length}`);
      pushed.push(body);
      return { stored: body.leads.map((l) => l.lead_id), suppressed: [], skipped: [] };
    },
    async stop(leads) {
      calls.push(`stop:${leads.length}`);
      stopped.push(...leads.map((l) => l.email));
      return { stopped: leads.length };
    },
    async send() {
      calls.push("send");
      return { opened: 1 };
    },
    async results(ids) {
      calls.push(`results:${ids.length}`);
      return opts.results ? opts.results(ids) : [];
    },
  };
  return { bridge, calls, pushed, stopped };
}

const sync = (bridge: Bridge) => syncWorkspace({ db: workerDb(), connectionsKey: KEY_B64, bridge: () => bridge }, ws, quiet);

describe("openoutreach_sync", () => {
  beforeEach(async () => {
    for (const e of ["ann@smile.co.uk", "bob@smile.co.uk", "cy@smile.co.uk"]) await person(e, { first_name: e.slice(0, 3) });
  });

  it("explains it isn't set up when the workspace has no connection", async () => {
    const id = (await one<{ id: string }>({ userId: editor }, "select public.enqueue_job($1, 'openoutreach_sync', '{}') as id", [ws])).id;
    await makeOpenOutreachSync({ db: workerDb(), connectionsKey: KEY_B64 })({ request_id: id, workspace_id: ws }, ctx);
    expect(await one(svc, "select status, error from public.job_requests where id = $1", [id])).toMatchObject({ status: "failed", error: expect.stringMatching(/isn't set up/) });
  });

  it("pushes approved people within the daily limit, with the exact rendered emails", async () => {
    const id = await approvedBatch();
    const f = fakeBridge();
    const r = await sync(f.bridge);
    expect(r).toMatchObject({ kind: "ok", summary: { ready: true, pushed: 2 } });
    expect(f.calls).toEqual(["health", "push:2", "send", "results:2"]);
    const lead = f.pushed[0]!.leads.find((l) => l.email === "ann@smile.co.uk")!;
    expect(f.pushed[0]!.follow_up_days).toEqual([3]);
    expect(lead.climbos_subject).toBe("Quick question for Smile Dental");
    expect(lead.climbos_bodies[0]).toBe("Hi ann,\n\nWe help clinics like yours fill gaps in the diary.\n\n--\nAnn at Acme\n1 High Street, Leeds LS1 1AA");
    expect(lead.climbos_bodies).toHaveLength(2);
    expect((await items(id)).map((i) => i.status).sort()).toEqual(["pushed", "pushed", "queued"]);
    expect((await batch(id)).status).toBe("sending");

    // Daily limit is 2 and two are still waiting for their first email: nothing more today.
    const again = fakeBridge();
    await sync(again.bridge);
    expect(again.calls).toEqual(["health", "send", "results:2"]);
    const conn = await one<{ status: string; settings: { health: { ready: boolean; mailbox: string } } }>(svc, "select status, settings from public.connections where workspace_id = $1", [ws]);
    expect(conn).toMatchObject({ status: "connected", settings: { health: { ready: true, mailbox: "ann@acme.co.uk" } } });
  });

  it("records results: emailed, replied, asked to stop, bounced", async () => {
    const id = await approvedBatch();
    await sync(fakeBridge().bridge);
    const [a, b] = (await items(id)).filter((i) => i.status === "pushed");
    const f = fakeBridge({
      results: () => [
        { lead_id: a!.id, state: "Emailed", emailed_at: "2026-11-29T10:00:00Z", replied_at: "2026-11-29T12:00:00Z", reply_excerpt: "Sounds good, call me" },
        { lead_id: b!.id, state: "Completed", outcome: "undeliverable", emailed_at: "2026-11-29T10:05:00Z" },
      ],
    });
    const r = await sync(f.bridge);
    expect(r).toMatchObject({ kind: "ok", summary: { updated: 2 } });
    const byId = Object.fromEntries((await items(id)).map((i) => [i.id, i]));
    expect(byId[a!.id]).toMatchObject({ status: "replied" });
    expect(byId[b!.id]).toMatchObject({ status: "bounced", outcome: "undeliverable" });
    const acts = await run<{ kind: string; contact_id: string }>(svc, "select kind, contact_id from public.activities where workspace_id = $1 and kind like 'outreach.%' order by kind", [ws]);
    expect(acts.map((x) => x.kind)).toEqual(["outreach.bounced", "outreach.replied"]);
    expect((await one<{ email_status: string; outreach_status: string }>(svc, "select email_status, outreach_status from public.contacts where id = $1", [b!.contact_id]))).toMatchObject({
      email_status: "invalid",
      outreach_status: "bounced",
    });

    // Next day: the third person is pushed. A worded "stop" from them suppresses them for the whole workspace.
    await run(svc, "update public.outreach_items set pushed_at = pushed_at - interval '1 day' where batch_id = $1", [id]);
    await sync(fakeBridge().bridge);
    const c = (await items(id)).find((i) => i.status === "pushed")!;
    await sync(fakeBridge({ results: () => [{ lead_id: c.id, state: "Emailed", replied_at: "2026-11-30T09:00:00Z", stop_requested: true, reply_excerpt: "Please stop" }] }).bridge);
    expect((await items(id)).find((i) => i.id === c.id)).toMatchObject({ status: "opted_out" });
    expect(await run(svc, "select value from public.suppressions where workspace_id = $1 and value = $2", [ws, c.email])).toHaveLength(1);
    expect((await batch(id)).status).toBe("done");
  });

  it("stops people when the batch is cancelled, and holds a batch whose approval no longer matches", async () => {
    const id = await approvedBatch();
    await sync(fakeBridge().bridge);
    await run({ userId: editor }, "select public.cancel_outreach_batch($1)", [id]);
    const f = fakeBridge();
    await sync(f.bridge);
    expect(f.calls).toContain("stop:2");
    expect((await items(id)).map((i) => [i.status, i.outcome]).sort()).toEqual([
      ["skipped", "cancelled"],
      ["stopped", "cancelled"],
      ["stopped", "cancelled"],
    ]);

    // A new batch, approved, then the owner changes the footer: nothing is pushed.
    await run(svc, "delete from public.outreach_batches where id = $1", [id]);
    await run(svc, "delete from public.outreach_settings where workspace_id = $1", [ws]);
    await run(svc, "delete from public.connections where workspace_id = $1", [ws]);
    const next = await approvedBatch();
    await run({ userId: owner }, "update public.outreach_settings set postal_address = '9 New Street, Leeds' where workspace_id = $1", [ws]);
    const g = fakeBridge();
    const r = await sync(g.bridge);
    expect(r).toMatchObject({ kind: "ok", summary: { pushed: 0, held: [next] } });
    expect(g.calls).toEqual(["health"]);
    expect((await batch(next)).last_error).toMatch(/no longer matches/);
  });

  it("does nothing but record health when the bridge isn't ready or outreach is paused", async () => {
    await approvedBatch();
    const f = fakeBridge({ ready: false });
    expect(await sync(f.bridge)).toMatchObject({ kind: "ok", summary: { ready: false, pushed: 0 } });
    expect(f.calls).toEqual(["health"]);
    expect((await one<{ last_error: string }>(svc, "select last_error from public.connections where workspace_id = $1", [ws])).last_error).toMatch(/OUTSEND_MAILBOX_ADDRESS/);

    await run({ userId: owner }, "update public.outreach_settings set paused = true where workspace_id = $1", [ws]);
    const g = fakeBridge();
    await sync(g.bridge);
    expect(g.calls).toEqual(["health"]);
  });

  it("records an unreachable bridge on the connection", async () => {
    await readyToRequest();
    const broken: Bridge = { ...fakeBridge().bridge, health: async () => Promise.reject(new Error("connect ECONNREFUSED")) };
    expect(await sync(broken)).toMatchObject({ kind: "unreachable" });
    expect(await one(svc, "select status, last_error from public.connections where workspace_id = $1", [ws])).toMatchObject({ status: "error", last_error: expect.stringMatching(/ECONNREFUSED/) });
  });
});
