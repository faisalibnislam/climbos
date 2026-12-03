// Outreach: batches, the owner's approval and row-level security
// (supabase/migrations/20261129231000_outreach.sql and
// 20261129270000_outreach_managed.sql), the admin console's managed-sending
// functions, and the openoutreach_sync worker task against a fake bridge and
// a fake mailbox. Nothing here reaches a real bridge, mailbox or provider.
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { seal } from "../apps/worker/src/secrets";
import type { JobContext } from "../apps/worker/src/tasks/context";
import {
  makeOpenOutreachSync,
  runManaged,
  runOwnMailbox,
  type Bridge,
  type BridgeHealth,
  type OpenOutreachDeps,
  type PoolBox,
  type PushBody,
  type StopLead,
} from "../apps/worker/src/tasks/openoutreach-sync";
import { ProviderError, ReconnectError, stableMessageId, type MailProvider, type OutgoingMail, type ThreadMessage } from "../apps/worker/src/tasks/own-mailbox";
import type { BridgeLead } from "../packages/leads/src/outreach";

const quiet = createLog({ level: "error", write: () => {} });
const ctx: JobContext = { log: quiet, attempts: 1, maxAttempts: 5 };
const KEY = randomBytes(32);
const KEY_B64 = KEY.toString("base64");
const UNSUB = { secret: "u".repeat(40), appUrl: "https://climbos.app" };
// A Wednesday, 10:00 UTC: inside the sending window.
const WEDNESDAY = new Date("2026-12-02T10:00:00Z");

let db: PGlite;
let owner: string;
let editor: string;
let viewer: string;
let stranger: string;
let staffOwner: string;
let staffSupport: string;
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

async function person(email: string, extra: Record<string, unknown> = {}, workspace = ws, co = company) {
  const cols = { workspace_id: workspace, company_id: co, full_name: "Ann Smith", first_name: "Ann", email, email_status: "valid", kind: "business", ...extra };
  const keys = Object.keys(cols);
  return (
    await one<{ id: string }>(
      svc,
      `insert into public.contacts (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
      Object.values(cols),
    )
  ).id;
}

async function setFooter(name: string | null, address: string | null, workspace = ws) {
  await run(svc, "update public.business_profiles set sender_name = $2, postal_address = $3 where workspace_id = $1", [workspace, name, address]);
}

async function enableManaged(boxes = 1) {
  // Managed sending is off by platform default (pending legal review); these tests switch it on.
  await run(svc, "insert into public.platform_settings (key, value) values ('outreach_managed_enabled', 'true'::jsonb) on conflict (key) do update set value = excluded.value");
  await run(svc, "update public.outreach_managed_service set enabled = true, bridge_ciphertext = $1 where id", [
    seal(JSON.stringify({ url: "http://climbos-outreach.internal:8080", token: "t".repeat(40) }), KEY),
  ]);
  for (let n = 1; n <= boxes; n++) {
    await run(svc, "insert into public.outreach_pool_mailboxes (address, password_ciphertext, daily_cap, warmup_stage) values ($1, $2, 30, 2)", [
      `box${n}@send.climbos.app`,
      seal(`app-password-${n}`, KEY),
    ]);
  }
}

async function connectGmail(address = "ann@acme.co.uk") {
  await run({ userId: owner }, "select public.save_outreach_mailbox($1, 'gmail', $2, $3, $4)", [ws, address, ["https://www.googleapis.com/auth/gmail.send"], seal("refresh-token", KEY)]);
}

async function readyToRequest(channel: "managed" | "gmail" = "managed") {
  await run({ userId: owner }, "insert into public.outreach_settings (workspace_id, daily_limit) values ($1, 2)", [ws]);
  await setFooter("Ann at Acme", "1 High Street, Leeds LS1 1AA");
  if (channel === "managed") await enableManaged();
  else await connectGmail();
}

async function draftBatch(verified = true, workspace = ws, lst = list, who = editor) {
  const id = (await one<{ id: string }>({ userId: who }, "select public.create_outreach_batch($1, 'Leeds dentists', $2, $3) as id", [workspace, lst, verified])).id;
  // These tests cover the legacy engine (batches made before 20261130260000_outreach_engine.sql, and managed sending).
  await db.query("update public.outreach_batches set engine = 'legacy' where id = $1", [id]);
  await run({ userId: who }, "update public.outreach_batches set steps = $2::jsonb where id = $1", [id, STEPS]);
  return id;
}

async function approvedBatch(channel: "managed" | "gmail" = "managed") {
  await readyToRequest(channel);
  const id = await draftBatch();
  const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [id])).id;
  await run({ userId: owner }, "select public.decide_approval($1, true)", [appr]);
  return id;
}

const batch = (id: string) =>
  one<{ status: string; approval_id: string | null; approved_hash: string | null; last_error: string | null; channel: string | null; sender_address: string | null }>(
    svc,
    "select * from public.outreach_batches where id = $1",
    [id],
  );
const items = (id: string) =>
  run<{ id: string; email: string; status: string; outcome: string | null; contact_id: string; sent_from: string | null; steps_sent: number; message_ids: string[]; thread_ref: string | null }>(
    svc,
    "select * from public.outreach_items where batch_id = $1 order by email",
    [id],
  );

beforeEach(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@example.com");
  editor = await createUser(db, "editor@example.com");
  viewer = await createUser(db, "viewer@example.com");
  stranger = await createUser(db, "stranger@example.com");
  staffOwner = await createUser(db, "staff@climbos.app");
  staffSupport = await createUser(db, "support@climbos.app");
  // Team roles (20261201060000): staff are the team's Owner and an Admin, the
  // workspace owner an Admin, the editor and "viewer" Members.
  await joinTeam(db, staffOwner, "owner");
  await joinTeam(db, staffSupport, "admin");
  await joinTeam(db, owner, "admin");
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
    const loose = await draftBatch(false);
    expect((await items(loose)).map((i) => i.email)).toEqual(["unverified@smile.co.uk"]);
    const vars = (await one<{ vars: Record<string, string> }>(svc, "select vars from public.outreach_items where batch_id = $1", [strict])).vars;
    expect(vars).toMatchObject({ first_name: "Ann", company: "Smile Dental", city: "Leeds" });
  });

  it("keeps batches and people to members, and their status to functions", async () => {
    await person("ann@smile.co.uk");
    // No viewers any more (team roles): someone off the team can't build one; every Member can.
    await expect(one({ userId: stranger }, "select public.create_outreach_batch($1, 'x', $2)", [ws, list])).rejects.toThrow(/Only owners and editors|not found/i);
    const id = await draftBatch();
    expect(await run({ userId: viewer }, "select id from public.outreach_items where batch_id = $1", [id])).toHaveLength(1);
    expect(await run({ userId: stranger }, "select id from public.outreach_batches")).toHaveLength(0);
    await expect(run({ userId: editor }, "update public.outreach_batches set status = 'approved' where id = $1", [id])).rejects.toThrow(/permission denied/);
    await expect(run({ userId: editor }, "update public.outreach_batches set channel = 'gmail' where id = $1", [id])).rejects.toThrow(/permission denied/);
    await expect(run({ userId: editor }, "update public.outreach_items set status = 'emailed'")).rejects.toThrow(/permission denied/);
  });

  it("lets only owners change outreach settings", async () => {
    await expect(run({ userId: editor }, "insert into public.outreach_settings (workspace_id, daily_limit) values ($1, 50)", [ws])).rejects.toThrow(/row-level security/);
    await run({ userId: owner }, "insert into public.outreach_settings (workspace_id, daily_limit) values ($1, 5)", [ws]);
    expect(await run({ userId: editor }, "update public.outreach_settings set daily_limit = 100 where workspace_id = $1 returning 1", [ws])).toHaveLength(0);
  });
});

describe("approval", () => {
  beforeEach(async () => {
    await person("ann@smile.co.uk");
    await person("bob@smile.co.uk", { first_name: null, full_name: "Bob" });
  });

  it("needs steps, a postal address in the business profile and a way to send", async () => {
    const id = (await one<{ id: string }>({ userId: editor }, "select public.create_outreach_batch($1, 'B', $2) as id", [ws, list])).id;
    // These tests cover the legacy engine (batches made before 20261130260000_outreach_engine.sql, and managed sending).
    await db.query("update public.outreach_batches set engine = 'legacy' where id = $1", [id]);
    await expect(one({ userId: editor }, "select public.request_outreach_approval($1)", [id])).rejects.toThrow(/Write the first email/);
    await run({ userId: editor }, "update public.outreach_batches set steps = $2::jsonb where id = $1", [id, STEPS]);
    await expect(one({ userId: editor }, "select public.request_outreach_approval($1)", [id])).rejects.toThrow(/postal address in Business profile/);
    await setFooter(null, "1 High Street, Leeds");
    await expect(one({ userId: editor }, "select public.request_outreach_approval($1)", [id])).rejects.toThrow(/Connect Gmail or Outlook/);
    // Managed sending switched on but with no mailbox in the pool is still unavailable.
    await run(svc, "update public.outreach_managed_service set enabled = true, bridge_ciphertext = 'x' where id");
    await expect(one({ userId: editor }, "select public.request_outreach_approval($1)", [id])).rejects.toThrow(/Connect Gmail or Outlook/);
    await run(svc, "insert into public.outreach_pool_mailboxes (address, password_ciphertext) values ('box@send.climbos.app', 'x')");
    // On since the legal sign-off (20261206100000); staff can still switch it off, and then it's unavailable.
    expect((await one<{ e: boolean }>(svc, "select public.outreach_managed_enabled() as e")).e).toBe(true);
    await run(svc, "update public.platform_settings set value = 'false' where key = 'outreach_managed_enabled'");
    await expect(one({ userId: editor }, "select public.request_outreach_approval($1)", [id])).rejects.toThrow(/Connect Gmail or Outlook/);
    await run(svc, "update public.platform_settings set value = 'true' where key = 'outreach_managed_enabled'");
    const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [id])).id;
    const a = await one<{ summary: string; payload: { channel: string; sender_name: string } }>(svc, "select summary, payload from public.approvals where id = $1", [appr]);
    // No sender name in the profile: the workspace name is used.
    expect(a.summary).toMatch(/through climbOS managed sending, shown as "Acme via climbOS"/);
    expect(a.payload).toMatchObject({ channel: "managed", sender_name: "Acme" });
    expect((await batch(id)).channel).toBe("managed");
  });

  it("pins the list, templates and channel, and only an Owner or Admin can approve", async () => {
    await readyToRequest();
    const id = await draftBatch();
    const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [id])).id;
    const a = await one<{ kind: string; payload: { people: number }; payload_hash: string; summary: string }>(svc, "select * from public.approvals where id = $1", [appr]);
    expect(a.kind).toBe("outreach.email");
    expect(a.payload.people).toBe(2);
    expect(a.summary).toMatch(/At most 2 new people a day/);
    expect(a.summary).toMatch(/Ann at Acme via climbOS/);
    expect(a.payload_hash).toBe((await one<{ h: string }>(svc, "select public.outreach_batch_hash($1) as h", [id])).h);

    await expect(run({ userId: editor }, "select public.decide_approval($1, true)", [appr])).rejects.toThrow(/Only an Owner or Admin can approve/);
    await run({ userId: owner }, "select public.decide_approval($1, true)", [appr]);
    expect((await batch(id)).status).toBe("approved");
    expect((await one<{ ok: boolean }>(svc, "select public.outreach_approval_matches($1) as ok", [id])).ok).toBe(true);
    await expect(run(svc, "update public.outreach_batches set steps = '[]' where id = $1", [id])).rejects.toThrow(/was approved/);
  });

  it("sends from the owner's own mailbox when one is connected, and only the owner connects it", async () => {
    await run({ userId: owner }, "insert into public.outreach_settings (workspace_id, daily_limit) values ($1, 2)", [ws]);
    await setFooter("Ann at Acme", "1 High Street, Leeds LS1 1AA");
    await enableManaged();
    await expect(run({ userId: editor }, "select public.save_outreach_mailbox($1, 'gmail', 'ed@acme.co.uk', '{}', 'sealed')", [ws])).rejects.toThrow(/Only the workspace owner can connect/);
    await expect(run({ userId: owner }, "select public.save_outreach_mailbox($1, 'yahoo', 'ann@acme.co.uk', '{}', 'sealed')", [ws])).rejects.toThrow(/Unknown mailbox provider/);

    const id = await draftBatch();
    const first = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [id])).id;
    // Connecting a mailbox changes who the mail is from: the waiting request expires.
    await connectGmail("Ann@Acme.co.uk");
    expect((await one<{ status: string }>(svc, "select status from public.approvals where id = $1", [first])).status).toBe("expired");
    expect(await one(svc, "select provider, external_id, status from public.connections where workspace_id = $1", [ws])).toMatchObject({
      provider: "gmail",
      external_id: "ann@acme.co.uk",
      status: "connected",
    });

    const second = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [id])).id;
    const a = await one<{ summary: string; payload: { channel: string; sender_address: string } }>(svc, "select summary, payload from public.approvals where id = $1", [second]);
    expect(a.summary).toMatch(/from ann@acme\.co\.uk \(Gmail\)/);
    expect(a.payload).toMatchObject({ channel: "gmail", sender_address: "ann@acme.co.uk" });
    expect(await one({ userId: viewer }, "select public.outreach_sending($1) as s", [ws])).toMatchObject({ s: { mode: "own", provider: "gmail", address: "ann@acme.co.uk", has_postal_address: true } });

    // Switching to Outlook replaces Gmail; disconnecting goes back to managed sending.
    await run({ userId: owner }, "select public.save_outreach_mailbox($1, 'outlook', 'ann@acme.co.uk', '{}', 'sealed')", [ws]);
    expect(await run(svc, "select provider from public.connections where workspace_id = $1", [ws])).toEqual([{ provider: "outlook" }]);
    await expect(run({ userId: editor }, "select public.disconnect_outreach_mailbox($1)", [ws])).rejects.toThrow(/Only the workspace owner/);
    await run({ userId: owner }, "select public.disconnect_outreach_mailbox($1)", [ws]);
    expect(await one({ userId: owner }, "select public.outreach_sending($1) as s", [ws])).toMatchObject({ s: { mode: "managed", provider: null } });
    await expect(one({ userId: stranger }, "select public.outreach_sending($1)", [ws])).rejects.toThrow(/Workspace not found/);
  });

  it("expires a waiting request when the batch or the business profile's footer changes", async () => {
    await readyToRequest();
    const id = await draftBatch();
    const first = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [id])).id;
    await run({ userId: editor }, "update public.outreach_batches set name = 'Renamed' where id = $1", [id]);
    expect((await one<{ status: string }>(svc, "select status from public.approvals where id = $1", [first])).status).toBe("expired");

    const second = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [id])).id;
    await setFooter("Ann at Acme", "2 Low Road, York");
    expect((await one<{ status: string }>(svc, "select status from public.approvals where id = $1", [second])).status).toBe("expired");

    // With no sender name in the profile, renaming the workspace changes the footer too.
    await setFooter(null, "2 Low Road, York");
    const third = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [id])).id;
    await run(svc, "update public.workspaces set name = 'Acme Dental' where id = $1", [ws]);
    expect((await one<{ status: string }>(svc, "select status from public.approvals where id = $1", [third])).status).toBe("expired");
  });

  it("stops matching when the footer changes after approval, and drops platform-suppressed people", async () => {
    const id = await approvedBatch();
    await setFooter("Someone else", "1 High Street, Leeds LS1 1AA");
    expect((await one<{ ok: boolean }>(svc, "select public.outreach_approval_matches($1) as ok", [id])).ok).toBe(false);

    await run(svc, "insert into public.outreach_platform_suppressions (value, source) values ('smile.co.uk', 'admin')");
    const other = (await one<{ id: string }>({ userId: editor }, "insert into public.lead_lists (workspace_id, name, kind) values ($1, 'More', 'static') returning id", [ws])).id;
    const co2 = (await one<{ id: string }>({ userId: editor }, "insert into public.companies (workspace_id, name) values ($1, 'Bright Teeth') returning id", [ws])).id;
    await run({ userId: editor }, "insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $3), ($4, $5, $3)", [other, co2, ws, other, company]);
    await person("cy@bright.co.uk", {}, ws, co2);
    await run(svc, "update public.outreach_items set status = 'skipped' where batch_id = $1", [id]);
    const b2 = (await one<{ id: string }>({ userId: editor }, "select public.create_outreach_batch($1, 'More', $2) as id", [ws, other])).id;
    // These tests cover the legacy engine (batches made before 20261130260000_outreach_engine.sql, and managed sending).
    await db.query("update public.outreach_batches set engine = 'legacy' where id = $1", [b2]);
    await run({ userId: editor }, "update public.outreach_batches set steps = $2::jsonb where id = $1", [b2, STEPS]);
    await one({ userId: editor }, "select public.request_outreach_approval($1)", [b2]);
    expect((await items(b2)).map((i) => i.email)).toEqual(["cy@bright.co.uk"]);
  });

  it("bounds the daily limit by the platform maximum", async () => {
    await run({ userId: owner }, "insert into public.outreach_settings (workspace_id, daily_limit) values ($1, 80)", [ws]);
    expect((await one<{ n: number }>(svc, "select public.outreach_daily_limit($1) as n", [ws])).n).toBe(80);
    await run({ userId: staffOwner }, "select public.admin_set_outreach_limits(5, 25)");
    expect((await one<{ n: number }>(svc, "select public.outreach_daily_limit($1) as n", [ws])).n).toBe(25);
    await run(svc, "delete from public.outreach_settings where workspace_id = $1", [ws]);
    expect((await one<{ n: number }>(svc, "select public.outreach_daily_limit($1) as n", [ws])).n).toBe(5);
  });
});

describe("admin console", () => {
  it("is for Owners and Admins only; Members can't look or configure", async () => {
    // Team roles: Members (the editor here) have no Admin area; Admins configure everything.
    for (const fn of [
      "select public.admin_outreach_overview()",
      "select public.admin_add_platform_suppression('spam.example')",
      "select public.admin_outreach_check_now()",
      "select public.admin_set_outreach_service(true, 'sealed', 'host')",
      "select public.admin_save_pool_mailbox(null, 'a@b.co', null, 'sealed', null, null, null, null, 20, 1, 'active')",
    ]) {
      await expect(run({ userId: editor }, fn)).rejects.toThrow(/Only an Owner or Admin/);
    }
    await run({ userId: staffSupport }, "select public.admin_add_platform_suppression('Spam.Example', 'complaint')");
    await expect(run({ userId: staffSupport }, "select public.admin_add_platform_suppression('not a value')")).rejects.toThrow(/email address or a domain/);
    // Nothing checks the queue without Graphile's schema here.
    expect((await one<{ ok: boolean }>({ userId: staffSupport }, "select public.admin_outreach_check_now() as ok")).ok).toBe(false);

    // Switching on without a bridge stays off.
    await run({ userId: staffOwner }, "select public.admin_set_outreach_service(true)");
    expect((await one<{ enabled: boolean }>(svc, "select enabled from public.outreach_managed_service where id")).enabled).toBe(false);
    await run({ userId: staffOwner }, "select public.admin_set_outreach_service(true, 'sealed-bridge', 'climbos-outreach.internal')");
    const mid = (await one<{ id: string }>({ userId: staffOwner }, "select public.admin_save_pool_mailbox(null, 'Box@Send.climbOS.app', 'climbOS', 'sealed-pw', null, null, null, null, 20, 1, 'active') as id")).id;
    await expect(
      run({ userId: staffOwner }, "select public.admin_save_pool_mailbox(null, 'box@send.climbos.app', null, 'x', null, null, null, null, 20, 1, 'active')"),
    ).rejects.toThrow(/already in the pool/);
    await expect(run({ userId: staffOwner }, "select public.admin_save_pool_mailbox(null, 'c@d.co', null, null, null, null, null, null, 20, 1, 'active')")).rejects.toThrow(/app password/);

    // Managed sending is on (legal sign-off, 20261206100000); switched off it is unavailable.
    await run({ userId: staffOwner }, "select public.admin_set_setting('outreach_managed_enabled', 'false')");
    const off = (await one<{ o: { service: { available: boolean } } }>({ userId: staffSupport }, "select public.admin_outreach_overview() as o")).o;
    expect(off.service.available).toBe(false);
    await expect(run({ userId: staffOwner }, "select public.admin_set_setting('outreach_managed_enabled', '\"yes\"')")).rejects.toThrow(/true or false/);
    await run({ userId: staffOwner }, "select public.admin_set_setting('outreach_managed_enabled', 'true')");
    const o = (await one<{ o: Record<string, unknown> }>({ userId: staffSupport }, "select public.admin_outreach_overview() as o")).o;
    expect(o).toMatchObject({
      service: { enabled: true, configured: true, bridge_label: "climbos-outreach.internal", available: true },
      limits: { default: 10, max: 100 },
      mailboxes: [{ address: "box@send.climbos.app", has_password: true, connected: false, daily_cap: 20, warmup_stage: 1, status: "active" }],
      usage: { platform_suppressions: 1 },
    });
    expect(JSON.stringify(o)).not.toMatch(/sealed/);

    // A new password moves the credentials version; a stage change restarts the stage clock.
    await run(svc, "update public.outreach_pool_mailboxes set bridge_version = 1, stage_changed_at = now() - interval '9 days' where id = $1", [mid]);
    await run({ userId: staffOwner }, "select public.admin_save_pool_mailbox($1, null, 'climbOS', null, null, null, null, null, 25, 2, 'active')", [mid]);
    let m = await one<{ credentials_version: number; warmup_stage: number; stage_age: number }>(svc, "select credentials_version, warmup_stage, extract(day from now() - stage_changed_at)::int as stage_age from public.outreach_pool_mailboxes where id = $1", [mid]);
    expect(m).toMatchObject({ credentials_version: 1, warmup_stage: 2, stage_age: 0 });
    await run({ userId: staffOwner }, "select public.admin_save_pool_mailbox($1, null, null, 'new-sealed', null, null, null, null, 25, 2, 'paused')", [mid]);
    m = await one(svc, "select credentials_version from public.outreach_pool_mailboxes where id = $1", [mid]);
    expect(m.credentials_version).toBe(2);
    await expect(run({ userId: staffOwner }, "select public.admin_set_outreach_limits(50, 20)")).rejects.toThrow(/default can't be above/);

    await expect(run({ userId: editor }, "select public.admin_remove_platform_suppression('spam.example')")).rejects.toThrow(/Only an Owner or Admin/);
    // An Admin may remove it too (Admins do everything in the Admin area but change the Owner).
    await run({ userId: staffSupport }, "select public.admin_remove_platform_suppression('spam.example')");
    const audit = await run<{ action: string }>(svc, "select action from public.audit_log where platform and action like 'admin.%outreach%' or action like 'admin.pool%' or action like 'admin.platform_supp%' order by created_at");
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining(["admin.outreach_service_changed", "admin.pool_mailbox_added", "admin.pool_mailbox_changed", "admin.platform_suppression_added", "admin.platform_suppression_removed"]),
    );
    // The tables themselves are closed to everyone but the service role.
    await expect(run({ userId: staffOwner }, "select * from public.outreach_pool_mailboxes")).rejects.toThrow(/permission denied/);
    await expect(run({ userId: owner }, "select * from public.outreach_managed_service")).rejects.toThrow(/permission denied/);
  });
});

// ---------------------------------------------------------------------------
// Worker: managed sending
// ---------------------------------------------------------------------------

function fakeBridge(opts: { ready?: boolean; results?: (ids: string[]) => BridgeLead[]; health?: Partial<BridgeHealth> } = {}) {
  const calls: string[] = [];
  const pushed: { ws: string; batch: string; body: PushBody }[] = [];
  const stopped: StopLead[] = [];
  const pools: PoolBox[][] = [];
  const bridge: Bridge = {
    async health() {
      calls.push("health");
      return { ok: true, ready: opts.ready !== false, message: opts.ready === false ? "No pool mailbox is connected yet." : null, mailboxes: [], patches: { capacity: true, display_name: true }, ...opts.health };
    },
    async setMailboxes(boxes) {
      calls.push(`pool:${boxes.length}`);
      pools.push(boxes);
      return { mailboxes: boxes.map((b) => ({ address: b.address, connected: true, error: null })) };
    },
    async push(w, b, body) {
      calls.push(`push:${body.leads.length}`);
      pushed.push({ ws: w, batch: b, body });
      return { stored: body.leads.map((l) => l.lead_id), suppressed: [], skipped: [] };
    },
    async stop(_w, leads) {
      calls.push(`stop:${leads.length}`);
      stopped.push(...leads);
      return { stopped: leads.length };
    },
    async send() {
      calls.push("send");
      return { opened: 1 };
    },
    async results(_w, ids) {
      calls.push(`results:${ids.length}`);
      return opts.results ? opts.results(ids) : [];
    },
    async hold(w) {
      calls.push(`hold:${w}`);
      return { held: true };
    },
    async release(w) {
      calls.push(`release:${w}`);
      return { held: false };
    },
  };
  return { bridge, calls, pushed, stopped, pools };
}

const deps = (extra: Partial<OpenOutreachDeps> = {}): OpenOutreachDeps => ({ db: workerDb(), connectionsKey: KEY_B64, unsubscribe: UNSUB, now: () => WEDNESDAY, ...extra });
const managed = (bridge: Bridge, extra: Partial<OpenOutreachDeps> = {}) => runManaged(deps({ bridge: () => bridge, ...extra }), quiet);

describe("managed sending", () => {
  beforeEach(async () => {
    for (const e of ["ann@smile.co.uk", "bob@smile.co.uk", "cy@smile.co.uk"]) await person(e, { first_name: e.slice(0, 3) });
  });

  it("does nothing when the platform hasn't set it up, and says why on a check", async () => {
    expect(await managed(fakeBridge().bridge)).toEqual({ kind: "not_configured" });
    const id = (await one<{ id: string }>({ userId: editor }, "select public.enqueue_job($1, 'openoutreach_sync', '{}') as id", [ws])).id;
    await makeOpenOutreachSync(deps())({ request_id: id, workspace_id: ws }, ctx);
    expect(await one(svc, "select status, error from public.job_requests where id = $1", [id])).toMatchObject({ status: "failed", error: expect.stringMatching(/isn't set up/) });
  });

  it("hands the pool over once, then pushes approved people within the daily limit with the exact emails", async () => {
    const id = await approvedBatch();
    const f = fakeBridge();
    const r = await managed(f.bridge);
    expect(r).toMatchObject({ kind: "ok", summary: { ready: true, pushed: 2, boxes: 1 } });
    expect(f.calls).toEqual(["health", "pool:1", "push:2", "send", "results:2"]);
    // Stage 2 caps the box at 10 a day; the password goes over only until the bridge has the box.
    expect(f.pools[0]).toEqual([{ address: "box1@send.climbos.app", cap: 10, password: "app-password-1" }]);
    const p = f.pushed[0]!;
    expect(p.ws).toBe(ws);
    expect(p.batch).toBe(id);
    expect(p.body.from_name).toBe("Ann at Acme via climbOS");
    expect(p.body.follow_up_days).toEqual([3]);
    const lead = p.body.leads[0]!;
    expect(lead.climbos_subject).toBe("Quick question for Smile Dental");
    expect(lead.climbos_bodies[0]).toMatch(new RegExp(`^Hi ${lead.first_name},`));
    expect(lead.climbos_bodies[0]).toMatch(/,\n\nWe help clinics like yours fill gaps in the diary\.\n\n--\nAnn at Acme\n1 High Street, Leeds LS1 1AA\n\nI found your work address through a business directory\. Ann at Acme keeps it only to contact you about this; reply "stop" and you won't hear from us again\.\n\nNot interested\? Unsubscribe here and you won't hear from us again: https:\/\/climbos\.app\/u\//);
    expect((await items(id)).map((i) => i.status).sort()).toEqual(["pushed", "pushed", "queued"]);
    expect((await batch(id)).status).toBe("sending");
    expect(await one(svc, "select bridge_version, credentials_version from public.outreach_pool_mailboxes")).toEqual({ bridge_version: 1, credentials_version: 1 });

    // Daily limit is 2 and two still wait for a first email: nothing more today. The bridge has the box now.
    const again = fakeBridge({ health: { mailboxes: [{ address: "box1@send.climbos.app", cap: 10, sent_today: 0 }] } });
    await managed(again.bridge);
    expect(again.calls).toEqual(["health", "pool:1", "send", "results:2"]);
    expect(again.pools[0]).toEqual([{ address: "box1@send.climbos.app", cap: 10 }]);
    const s = await one<{ health: { ready: boolean; patches: Record<string, boolean> }; last_error: string | null }>(svc, "select health, last_error from public.outreach_managed_service where id");
    expect(s).toMatchObject({ last_error: null, health: { ready: true, patches: { capacity: true } } });
    expect(JSON.stringify(s)).not.toMatch(/t{40}/);
  });

  it("records results per workspace: replies notify the team, opt-outs and bounces go on the platform list", async () => {
    const id = await approvedBatch();
    await managed(fakeBridge().bridge);
    const [a, b] = (await items(id)).filter((i) => i.status === "pushed");
    const f = fakeBridge({
      results: () => [
        { lead_id: a!.id, state: "Emailed", emailed_at: "2026-11-29T10:00:00Z", replied_at: "2026-11-29T12:00:00Z", reply_excerpt: "Sounds good, call me", mailbox: "box1@send.climbos.app" },
        { lead_id: b!.id, state: "Completed", outcome: "undeliverable", emailed_at: "2026-11-29T10:05:00Z", mailbox: "box1@send.climbos.app" },
      ],
    });
    expect(await managed(f.bridge)).toMatchObject({ kind: "ok", summary: { updated: 2 } });
    const byId = Object.fromEntries((await items(id)).map((i) => [i.id, i]));
    expect(byId[a!.id]).toMatchObject({ status: "replied", sent_from: "box1@send.climbos.app" });
    expect(byId[b!.id]).toMatchObject({ status: "bounced", outcome: "undeliverable" });
    const notes = await run<{ user_id: string; kind: string; title: string; link: string }>(svc, "select user_id, kind, title, link from public.notifications where kind = 'outreach.replied'");
    // Replies notify the whole team (team roles: everyone works in every workspace).
    expect(notes.map((n) => n.user_id).sort()).toEqual([staffOwner, staffSupport, owner, editor, viewer].sort());
    expect(notes[0]!.link).toBe(`/app/acme/outreach/campaigns/${id}`);
    expect(await run(svc, "select value, source from public.outreach_platform_suppressions")).toEqual([{ value: b!.email, source: "bounce" }]);
  });

  it("stops cancelled and suppressed people, permanently only for the platform list", async () => {
    const id = await approvedBatch();
    await managed(fakeBridge().bridge);
    const [a, b] = (await items(id)).filter((i) => i.status === "pushed");
    await run(svc, "insert into public.suppressions (workspace_id, value) values ($1, $2)", [ws, a!.email]);
    await run(svc, "insert into public.outreach_platform_suppressions (value) values ($1)", [b!.email]);
    const f = fakeBridge();
    await managed(f.bridge);
    expect(f.stopped.map((s) => [s.email, s.suppress]).sort()).toEqual([
      [a!.email, false],
      [b!.email, true],
    ].sort());

    await run({ userId: editor }, "select public.cancel_outreach_batch($1)", [id]);
    expect((await items(id)).map((i) => [i.status, i.outcome]).sort()).toEqual([
      ["skipped", "cancelled"],
      ["stopped", "suppressed"],
      ["stopped", "suppressed"],
    ]);
  });

  it("holds a batch whose approval no longer matches, and never mails one address for two businesses", async () => {
    const id = await approvedBatch();
    await setFooter("Ann at Acme", "9 New Street, Leeds");
    const g = fakeBridge();
    expect(await managed(g.bridge)).toMatchObject({ kind: "ok", summary: { pushed: 0, held: [id] } });
    expect(g.calls).toEqual(["health", "pool:1"]);
    expect((await batch(id)).last_error).toMatch(/no longer matches/);

    // Another workspace pushed ann@ through managed sending last week: she is skipped here.
    await joinTeam(db, stranger, "admin");
    const ws2 = (await one<{ id: string }>({ userId: stranger }, "select public.create_workspace('Other', 'other') as id")).id;
    const co2 = (await one<{ id: string }>(svc, "insert into public.companies (workspace_id, name) values ($1, 'Smile') returning id", [ws2])).id;
    const list2 = (await one<{ id: string }>(svc, "insert into public.lead_lists (workspace_id, name, kind) values ($1, 'L', 'static') returning id", [ws2])).id;
    await run(svc, "insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $3)", [list2, co2, ws2]);
    await person("ann@smile.co.uk", {}, ws2, co2);
    const other = await draftBatch(true, ws2, list2, stranger);
    await run(svc, "update public.outreach_batches set channel = 'managed' where id = $1", [other]);
    await run(svc, "update public.outreach_items set status = 'emailed', pushed_at = now() - interval '7 days' where batch_id = $1", [other]);

    await setFooter("Ann at Acme", "1 High Street, Leeds LS1 1AA");
    const h = fakeBridge();
    await managed(h.bridge);
    expect(h.pushed[0]!.body.leads.map((l) => l.email).sort()).toEqual(["bob@smile.co.uk", "cy@smile.co.uk"]);
    expect((await items(id)).find((i) => i.email === "ann@smile.co.uk")).toMatchObject({ status: "skipped", outcome: "contacted_recently" });
  });

  it("only checks health while not ready, switched off or paused, and records an unreachable bridge", async () => {
    await approvedBatch();
    const f = fakeBridge({ ready: false });
    expect(await managed(f.bridge)).toMatchObject({ kind: "ok", summary: { ready: false, pushed: 0 } });
    expect(f.calls).toEqual(["health", "pool:1"]);
    expect((await one<{ last_error: string }>(svc, "select last_error from public.outreach_managed_service where id")).last_error).toMatch(/No pool mailbox/);

    await run(svc, "update public.outreach_settings set paused = true where workspace_id = $1", [ws]);
    const g = fakeBridge();
    await managed(g.bridge);
    expect(g.calls).toEqual(["health", "pool:1"]);

    const broken: Bridge = { ...fakeBridge().bridge, health: async () => Promise.reject(new Error("connect ECONNREFUSED")) };
    expect(await managed(broken)).toMatchObject({ kind: "unreachable" });
    expect((await one<{ last_error: string }>(svc, "select last_error from public.outreach_managed_service where id")).last_error).toMatch(/ECONNREFUSED/);
  });

  it("moves a clean mailbox up a warm-up stage and pauses one that bounces", async () => {
    await enableManaged(2);
    await run(svc, "update public.outreach_pool_mailboxes set stage_changed_at = $1::timestamptz - interval '8 days'", [WEDNESDAY.toISOString()]);
    const id = (await one<{ id: string }>({ userId: editor }, "select public.create_outreach_batch($1, 'x', $2) as id", [ws, list])).id;
    // These tests cover the legacy engine (batches made before 20261130260000_outreach_engine.sql, and managed sending).
    await db.query("update public.outreach_batches set engine = 'legacy' where id = $1", [id]);
    const item = (await items(id))[0]!;
    // Fake a week of history on each box: 40 clean sends on box1, 30 with 3 bounces on box2.
    for (const [box, sent, bounced] of [["box1@send.climbos.app", 40, 0], ["box2@send.climbos.app", 30, 3]] as const) {
      for (let n = 0; n < sent; n++) {
        const c = await person(`p${n}-${box}`);
        await run(svc, "insert into public.outreach_items (workspace_id, batch_id, contact_id, email, status, sent_from, emailed_at) values ($1, $2, $3, $4, $5, $6, $7::timestamptz - interval '1 day')", [
          ws,
          id,
          c,
          `p${n}-${box}`,
          n < bounced ? "bounced" : "finished",
          box,
          WEDNESDAY.toISOString(),
        ]);
      }
    }
    expect(item).toBeDefined();
    const f = fakeBridge();
    await runManaged(deps({ bridge: () => f.bridge }), quiet, { checkOnly: true });
    const rows = await run<{ address: string; warmup_stage: number; status: string; status_reason: string | null }>(svc, "select address, warmup_stage, status, status_reason from public.outreach_pool_mailboxes order by address");
    expect(rows[0]).toMatchObject({ address: "box1@send.climbos.app", warmup_stage: 3, status: "active" });
    expect(rows[1]).toMatchObject({ address: "box2@send.climbos.app", status: "paused", status_reason: expect.stringMatching(/Bounces were 10%/) });
    expect(f.pools[0]).toEqual([
      { address: "box1@send.climbos.app", cap: 20, password: "app-password-1" },
      { address: "box2@send.climbos.app", cap: 0, password: "app-password-2" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Worker: own mailbox (Gmail, Outlook)
// ---------------------------------------------------------------------------

function fakeMailbox(address = "ann@acme.co.uk") {
  const sent: { mail: OutgoingMail; threadRef: string | null }[] = [];
  const threads = new Map<string, ThreadMessage[]>();
  let n = 0;
  const provider: MailProvider = {
    provider: "gmail",
    address,
    async send(mail, threadRef) {
      sent.push({ mail, threadRef });
      n += 1;
      return { messageId: mail.messageId, threadRef: threadRef ?? `thread-${n}` };
    },
    async thread(threadRef) {
      return threadRef ? { threadRef, messages: threads.get(threadRef) ?? [{ from: `Ann <${address}>`, date: null }] } : null;
    },
  };
  return { provider, sent, threads };
}

const own = (mb: ReturnType<typeof fakeMailbox>, extra: Partial<OpenOutreachDeps> = {}) =>
  runOwnMailbox(deps({ mailbox: () => mb.provider, refresh: async () => ({ accessToken: "access" }), ...extra }), ws, quiet);

describe("own mailbox", () => {
  beforeEach(async () => {
    for (const e of ["ann@smile.co.uk", "bob@smile.co.uk"]) await person(e, { first_name: e.slice(0, 3) });
  });

  it("sends the opener from the owner's mailbox, then the follow-up in the same thread", async () => {
    const id = await approvedBatch("gmail");
    expect((await batch(id)).channel).toBe("gmail");
    const mb = fakeMailbox();
    expect(await own(mb)).toMatchObject({ kind: "ok", summary: { provider: "gmail", sent: 1 } });
    // Daily limit 2 over a working day: one this run, the next one later.
    expect(mb.sent).toHaveLength(1);
    const first = mb.sent[0]!.mail;
    expect(first).toMatchObject({ fromName: "Ann at Acme", fromAddress: "ann@acme.co.uk", subject: "Quick question for Smile Dental", references: [] });
    // The opener says where the address was found and how to object (migration 20261129320000).
    expect(first.body).toMatch(/--\nAnn at Acme\n1 High Street, Leeds LS1 1AA\n\nI found your work address .*reply "stop".*\n\nNot interested\?/);
    expect(first.unsubscribeUrl).toMatch(/^https:\/\/climbos\.app\/u\//);
    const emailed = (await items(id)).find((i) => i.status === "emailed")!;
    expect(emailed).toMatchObject({ steps_sent: 1, thread_ref: "thread-1", sent_from: "ann@acme.co.uk", message_ids: [first.messageId] });

    // Three working days later the follow-up goes in the same thread, as a reply to the opener.
    await run(svc, "update public.outreach_items set next_send_at = now() - interval '1 minute' where id = $1", [emailed.id]);
    await own(mb);
    const follow = mb.sent.find((s) => s.mail.references.length)!;
    expect(follow.threadRef).toBe("thread-1");
    expect(follow.mail).toMatchObject({ subject: "Re: Quick question for Smile Dental", references: [first.messageId] });
    expect(follow.mail.to).toBe(emailed.email);
    expect(follow.mail.body).toMatch(new RegExp(`^Hi ${emailed.email.slice(0, 3)}, just checking this reached you\\.`));
    expect((await items(id)).find((i) => i.id === emailed.id)).toMatchObject({ steps_sent: 2 });

    // After the last step and five quiet working days, they're finished.
    await run(svc, "update public.outreach_items set next_send_at = now() - interval '1 minute' where id = $1", [emailed.id]);
    await own(mb);
    expect((await items(id)).find((i) => i.id === emailed.id)).toMatchObject({ status: "finished", outcome: "no_reply" });
  });

  it("stops at a reply or a bounce, and ignores out-of-office replies", async () => {
    const id = await approvedBatch("gmail");
    await run(svc, "update public.outreach_settings set daily_limit = 10 where workspace_id = $1", [ws]);
    const mb = fakeMailbox();
    await own(mb);
    await own(mb);
    const [a, b] = await items(id);
    expect([a!.status, b!.status]).toEqual(["emailed", "emailed"]);
    mb.threads.set(a!.thread_ref!, [
      { from: "Ann <ann@acme.co.uk>", date: "2026-12-02T10:00:00Z" },
      { from: "Ann Smith <ann@smile.co.uk>", date: "2026-12-02T11:00:00Z", subject: "Automatic reply: away", autoSubmitted: "auto-replied" },
    ]);
    mb.threads.set(b!.thread_ref!, [{ from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", date: "2026-12-02T10:01:00Z", subject: "Delivery Status Notification (Failure)" }]);
    await run(svc, "update public.outreach_items set checked_at = null where batch_id = $1", [id]);
    await own(mb);
    expect((await items(id)).map((i) => i.status)).toEqual(["emailed", "bounced"]);
    expect((await one<{ email_status: string }>(svc, "select email_status from public.contacts where id = $1", [b!.contact_id])).email_status).toBe("invalid");
    // A bounce from someone's own mailbox stays with that workspace.
    expect(await run(svc, "select * from public.outreach_platform_suppressions")).toHaveLength(0);

    mb.threads.set(a!.thread_ref!, [{ from: "Ann <ann@acme.co.uk>", date: null }, { from: "Ann Smith <ann@smile.co.uk>", date: "2026-12-02T12:00:00Z", subject: "Re: Quick question" }]);
    await run(svc, "update public.outreach_items set checked_at = null, next_send_at = now() - interval '1 minute' where batch_id = $1", [id]);
    const before = mb.sent.length;
    await own(mb);
    expect((await items(id))[0]).toMatchObject({ status: "replied" });
    expect(mb.sent).toHaveLength(before);
  });

  it("sends nothing outside working hours, while paused, without unsubscribe links, or after the person unsubscribed", async () => {
    await approvedBatch("gmail");
    const mb = fakeMailbox();
    await own(mb, { now: () => new Date("2026-12-05T10:00:00Z") }); // Saturday
    await own(mb, { now: () => new Date("2026-12-02T19:30:00Z") }); // evening
    await own(mb, { unsubscribe: null });
    await run(svc, "update public.contacts set unsubscribed_at = now() where email = 'ann@smile.co.uk'");
    await run(svc, "update public.outreach_settings set paused = true where workspace_id = $1", [ws]);
    await own(mb);
    expect(mb.sent).toHaveLength(0);
    await run(svc, "update public.outreach_settings set paused = false where workspace_id = $1", [ws]);
    await own(mb);
    expect(mb.sent.map((s) => s.mail.to)).toEqual(["bob@smile.co.uk"]);
  });

  it("asks the owner to reconnect when the mailbox refuses the sign-in, and holds batches", async () => {
    const id = await approvedBatch("gmail");
    const mb = fakeMailbox();
    const r = await own(mb, { refresh: async () => Promise.reject(new ReconnectError("invalid_grant")) });
    expect(r).toMatchObject({ kind: "reconnect" });
    expect(await one(svc, "select status, last_error from public.connections where workspace_id = $1", [ws])).toMatchObject({ status: "error", last_error: expect.stringMatching(/Reconnect/) });
    // 'owners' notifications reach the team's Owner and Admins.
    expect((await run<{ user_id: string }>(svc, "select user_id from public.notifications where kind = 'outreach.reconnect'")).map((r) => r.user_id).sort()).toEqual(
      [staffOwner, staffSupport, owner].sort(),
    );
    expect((await batch(id)).last_error).toMatch(/Reconnect/);
    expect(await one({ userId: owner }, "select public.outreach_sending($1) as s", [ws])).toMatchObject({ s: { mode: "own", needs_reconnect: true } });

    // A workspace may now connect more mailboxes: the first one stays, and the
    // legacy batch still goes out only from the mailbox it was approved for.
    await run({ userId: owner }, "select public.save_outreach_mailbox($1, 'gmail', 'other@acme.co.uk', '{}', $2)", [ws, seal("rt", KEY)]);
    expect(await run(svc, "select external_id from public.connections where workspace_id = $1 order by external_id", [ws])).toEqual([{ external_id: "ann@acme.co.uk" }, { external_id: "other@acme.co.uk" }]);
    const again = fakeMailbox("ann@acme.co.uk");
    await own(again);
    expect(again.sent.length).toBeGreaterThan(0);
    expect(again.sent.every((s) => s.mail.fromAddress === "ann@acme.co.uk")).toBe(true);
  });

  it("re-seals a rotated Microsoft refresh token", async () => {
    await approvedBatch("gmail");
    const before = (await one<{ secret_ciphertext: string }>(svc, "select secret_ciphertext from public.connections where workspace_id = $1", [ws])).secret_ciphertext;
    await own(fakeMailbox(), { refresh: async () => ({ accessToken: "a", refreshToken: "rotated" }) });
    const after = (await one<{ secret_ciphertext: string }>(svc, "select secret_ciphertext from public.connections where workspace_id = $1", [ws])).secret_ciphertext;
    expect(after).not.toBe(before);
  });
});

// ---------------------------------------------------------------------------
// Worker safety (supabase/migrations/20261129300000_worker_safety.sql)
// ---------------------------------------------------------------------------

describe("outreach safety", () => {
  beforeEach(async () => {
    for (const e of ["ann@smile.co.uk", "bob@smile.co.uk"]) await person(e, { first_name: e.slice(0, 3) });
  });

  const sending = (id: string) =>
    run<{ id: string; email: string; status: string; outcome: string | null; send_token: string | null; send_step: number | null }>(
      svc,
      "select id, email, status, outcome, send_token, send_step from public.outreach_items where batch_id = $1 order by email",
      [id],
    );

  it("never sends again an email it couldn't confirm, until a person says it didn't go out", async () => {
    const id = await approvedBatch("gmail");
    await run(svc, "update public.outreach_settings set daily_limit = 10 where workspace_id = $1", [ws]);
    const mb = fakeMailbox();
    // The provider never answers: nobody knows whether the email left.
    const timeout: MailProvider = { ...mb.provider, send: async () => Promise.reject(new ProviderError("Couldn't reach the mailbox (TimeoutError).", 0)) };
    await own({ ...mb, provider: timeout });
    const stuck = (await sending(id)).find((i) => i.send_token)!;
    expect(stuck).toMatchObject({ status: "queued", outcome: "check_sent_folder", send_step: 0 });
    expect((await batch(id)).last_error).toMatch(/couldn't confirm whether its email to .* went out.*Sent folder/);

    // Later runs send to the other person, never to this one.
    for (let n = 0; n < 3; n++) await own(mb);
    expect(mb.sent.map((s) => s.mail.to)).not.toContain(stuck.email);
    expect(mb.sent.length).toBeGreaterThan(0);

    // Only editors and owners settle it; "not sent" lets it go again, with the same Message-ID for that step.
    await expect(run({ userId: stranger }, "select public.resolve_outreach_send($1, false)", [stuck.id])).rejects.toThrow(/Only owners and editors|not found/i);
    await run({ userId: editor }, "select public.resolve_outreach_send($1, false)", [stuck.id]);
    await own(mb);
    const again = mb.sent.find((s) => s.mail.to === stuck.email)!;
    expect(again.mail.messageId).toBe(stableMessageId("ann@acme.co.uk", stuck.id, 0));
    expect((await sending(id)).find((i) => i.id === stuck.id)).toMatchObject({ status: "emailed", send_token: null });
  });

  it("releases a send the provider refused before sending, and marks a confirmed one sent", async () => {
    const id = await approvedBatch("gmail");
    const mb = fakeMailbox();
    const limited: MailProvider = { ...mb.provider, send: async () => Promise.reject(new ProviderError("The mailbox answered 429.", 429)) };
    await own({ ...mb, provider: limited });
    expect((await sending(id)).every((i) => i.send_token === null && i.status === "queued")).toBe(true);
    await own(mb);
    expect(mb.sent).toHaveLength(1);

    // An item a person confirms was sent moves on to its next step.
    const timeout: MailProvider = { ...mb.provider, send: async () => Promise.reject(new ProviderError("The mailbox answered 503.", 503)) };
    await run(svc, "update public.outreach_settings set daily_limit = 10 where workspace_id = $1", [ws]);
    await own({ ...mb, provider: timeout });
    const stuck = (await sending(id)).find((i) => i.send_token)!;
    await run({ userId: owner }, "select public.resolve_outreach_send($1, true)", [stuck.id]);
    expect(await one(svc, "select status, steps_sent, send_token, outcome, next_send_at > now() as later from public.outreach_items where id = $1", [stuck.id])).toMatchObject({
      status: "emailed",
      steps_sent: 1,
      send_token: null,
      outcome: null,
      later: true,
    });
  });

  it("surfaces a send left mid-way by a run that died", async () => {
    const id = await approvedBatch("gmail");
    const [a] = await items(id);
    await run(svc, "update public.outreach_items set send_token = gen_random_uuid(), send_started_at = now() - interval '1 hour', send_step = 0 where id = $1", [a!.id]);
    const mb = fakeMailbox();
    await own(mb);
    expect(mb.sent.map((s) => s.mail.to)).not.toContain(a!.email);
    expect((await sending(id)).find((i) => i.id === a!.id)).toMatchObject({ outcome: "check_sent_folder" });
    expect((await batch(id)).last_error).toMatch(/Sent folder/);
  });

  it("holds follow-ups too while the postal address is missing", async () => {
    const id = await approvedBatch("gmail");
    const mb = fakeMailbox();
    await own(mb);
    expect(mb.sent).toHaveLength(1);
    const emailed = (await items(id)).find((i) => i.status === "emailed")!;
    await run(svc, "update public.outreach_items set next_send_at = now() - interval '1 minute' where id = $1", [emailed.id]);
    await setFooter("Ann at Acme", null);
    const r = await own(mb);
    expect(r).toMatchObject({ kind: "ok", summary: { waiting: expect.stringMatching(/postal address/) } });
    expect(mb.sent).toHaveLength(1);
  });

  it("holds a paused workspace at the bridge once, lifts it when switched back on, and stops people whose approval changed", async () => {
    const id = await approvedBatch();
    await managed(fakeBridge().bridge);
    expect((await items(id)).filter((i) => i.status === "pushed")).toHaveLength(2);

    await run(svc, "update public.outreach_settings set paused = true where workspace_id = $1", [ws]);
    const f = fakeBridge();
    await managed(f.bridge);
    expect(f.calls).toContain(`hold:${ws}`);
    expect(f.pushed).toHaveLength(0);
    const g = fakeBridge();
    await managed(g.bridge);
    expect(g.calls.filter((c) => c.startsWith("hold"))).toEqual([]);

    await run(svc, "update public.outreach_settings set paused = false where workspace_id = $1", [ws]);
    const h = fakeBridge();
    await managed(h.bridge);
    expect(h.calls).toContain(`release:${ws}`);
    expect(await run(svc, "select * from public.outreach_bridge_holds")).toEqual([]);

    // The footer changed after approval: people already with the bridge are stopped there too.
    await setFooter("Ann at Acme", "9 New Street, Leeds");
    const k = fakeBridge();
    await managed(k.bridge);
    expect(k.stopped).toHaveLength(2);
    expect((await items(id)).filter((i) => i.status === "stopped").map((i) => i.outcome)).toEqual(["approval_changed", "approval_changed"]);
  });
});
