// Outgoing webhooks for more events (supabase/migrations/20261227200400_more_webhooks.sql, gap G28): person added,
// reply labelled, meeting booked, campaign started and finished, task completed, lead status changed.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let ws: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await svc<T>(sql, params))[0]!;
const events = async () => {
  const rows = await svc<{ event_type: string; data: Record<string, unknown> }>("select event_type, payload -> 'data' as data from public.webhook_deliveries where workspace_id = $1 order by created_at, event_type", [ws]);
  await svc("delete from public.webhook_deliveries where workspace_id = $1", [ws]);
  return rows;
};

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@acme.test");
  ws = (await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Acme', 'acme') as id")).rows))[0]!.id;
  await svc("insert into public.webhook_endpoints (workspace_id, url, secret, events) values ($1, 'https://hooks.example.com/x', $2, array['*'])", [ws, `whsec_${"a".repeat(44)}`]);
});

describe("more webhook events", () => {
  it("are accepted by the endpoint's event list", async () => {
    expect((await one<{ ok: boolean }>("select public.valid_webhook_events(array['task.completed', 'lead.status_changed', 'outreach.campaign_finished']) as ok")).ok).toBe(true);
  });

  it("fire for campaigns: person added, started, reply labelled, meeting booked, finished", async () => {
    const mailbox = (await one<{ id: string }>("insert into public.outreach_mailboxes (workspace_id, provider, address, status, capabilities) values ($1, 'gmail', 'ada@acme.test', 'active', array['send', 'read']) returning id", [ws])).id;
    const contact = (await one<{ id: string }>("insert into public.contacts (workspace_id, full_name, email, kind) values ($1, 'Bob', 'bob@smile.test', 'business') returning id", [ws])).id;
    await events();
    const batch = (await one<{ id: string }>("insert into public.outreach_batches (workspace_id, name, steps, engine, settings) values ($1, 'Dentists', '[]', 'v2', '{}') returning id", [ws])).id;
    const item = (await one<{ id: string }>("insert into public.outreach_items (workspace_id, batch_id, contact_id, email) values ($1, $2, $3, 'bob@smile.test') returning id", [ws, batch, contact])).id;
    expect(await events()).toEqual([{ event_type: "outreach.person_added", data: { campaign_id: batch, contact_id: contact, email: "bob@smile.test", waiting_for_approval: false } }]);

    await svc("update public.outreach_batches set status = 'pending' where id = $1", [batch]);
    await svc("update public.outreach_batches set status = 'approved', approved_at = now() where id = $1", [batch]);
    expect((await events()).map((e) => [e.event_type, e.data.people])).toEqual([["outreach.campaign_started", 1]]);

    const thread = (await one<{ id: string }>("insert into public.outreach_threads (workspace_id, mailbox_id, contact_id, batch_id, item_id, counterpart) values ($1, $2, $3, $4, $5, 'bob@smile.test') returning id", [ws, mailbox, contact, batch, item])).id;
    await svc("update public.outreach_threads set label = 'meeting_booked', label_source = 'ai' where id = $1", [thread]);
    expect((await events()).map((e) => [e.event_type, e.data.label ?? null])).toEqual([
      ["outreach.meeting_booked", null],
      ["outreach.reply_labelled", "meeting_booked"],
    ]);

    await svc("update public.outreach_items set status = 'emailed' where id = $1", [item]);
    await events();
    await svc("update public.outreach_items set status = 'replied' where id = $1", [item]);
    expect(await events()).toEqual([{ event_type: "outreach.campaign_finished", data: { campaign_id: batch, name: "Dentists", people: 1, replied: 1 } }]);
  });

  it("fire when a task is done and when a lead status changes", async () => {
    const contact = (await one<{ id: string }>("insert into public.contacts (workspace_id, full_name, email, kind) values ($1, 'Cy', 'cy@smile.test', 'business') returning id", [ws])).id;
    const task = (await one<{ id: string }>("insert into public.tasks (workspace_id, title, contact_id, created_by) values ($1, 'Call Cy', $2, $3) returning id", [ws, contact, owner])).id;
    await events();
    await svc("update public.tasks set status = 'done', done_at = now(), done_by = $2 where id = $1", [task, owner]);
    expect((await events()).map((e) => [e.event_type, e.data.title, e.data.done_by])).toEqual([["task.completed", "Call Cy", owner]]);

    await svc("update public.contacts set lead_status = 'not_a_fit' where id = $1", [contact]);
    const got = await events();
    expect(got.find((e) => e.event_type === "lead.status_changed")?.data).toMatchObject({ kind: "person", contact_id: contact, status: "not_a_fit" });
  });
});
