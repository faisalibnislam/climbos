// A campaign's test send to yourself (supabase/migrations/20261225200200_campaign_test_send.sql): who may ask, what
// has to be ready first, five a day, and the job request it leaves for the Mac engine (which sends it only to the
// requester's own address: apps/mac/src-tauri/src/tasks/outreach/send.rs send_test).
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let member: string;
let stranger: string;
let ws: string;
let batch: string;
let mailbox: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const ask = (userId: string, b = batch) => as(db, { userId }, async (tx) => (await tx.query<{ id: string }>("select public.request_outreach_test_send($1) as id", [b])).rows[0]!.id);
const refused = async (userId: string, b = batch) => {
  try {
    await ask(userId, b);
  } catch (e) {
    return (e as Error).message;
  }
  return null;
};
const finish = (id: string) => svc("update public.job_requests set status = 'done', result = '{}'::jsonb where id = $1", [id]);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@acme.test");
  member = await createUser(db, "member@acme.test");
  stranger = await createUser(db, "stranger@else.test");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Acme', 'acme') as id")).rows[0]!.id);
  await joinTeam(db, member, "member");
  batch = (
    await svc<{ id: string }>(
      `insert into public.outreach_batches (workspace_id, name, engine, steps) values ($1, 'Spring', 'v2', '[{"subject": "Hi {{first_name}}", "body": "Hello {{first_name}}"}]'::jsonb) returning id`,
      [ws],
    )
  )[0]!.id;
});

describe("request_outreach_test_send", () => {
  it("says what's missing before a test can go", async () => {
    expect(await refused(stranger)).toBe("Campaign not found.");
    expect(await refused(owner)).toMatch(/postal address/);
    await svc("insert into public.business_profiles (workspace_id, sender_name, postal_address) values ($1, 'Ada', '1 Main St') on conflict (workspace_id) do update set postal_address = excluded.postal_address, sender_name = excluded.sender_name", [ws]);
    expect(await refused(owner)).toBe("Add people first: the test is written for the first person in the campaign.");
    const contact = (await svc<{ id: string }>("insert into public.contacts (workspace_id, full_name, email) values ($1, 'Bob', 'bob@buyer.test') returning id", [ws]))[0]!.id;
    await svc("insert into public.outreach_items (workspace_id, batch_id, contact_id, email, vars) values ($1, $2, $3, 'bob@buyer.test', '{\"first_name\": \"Bob\"}')", [ws, batch, contact]);
    expect(await refused(owner)).toMatch(/^Connect a mailbox to send from first/);
    mailbox = (await svc<{ id: string }>("insert into public.outreach_mailboxes (workspace_id, provider, address, status, capabilities) values ($1, 'gmail', 'ada@acme.test', 'paused', array['send', 'read']) returning id", [ws]))[0]!.id;
    expect(await refused(owner)).toMatch(/resume a paused one/);
    await svc("update public.outreach_mailboxes set status = 'active' where id = $1", [mailbox]);
  });

  it("leaves a job request for the engine, one at a time, five a day per person", async () => {
    const id = await ask(member);
    const [row] = await svc<{ kind: string; payload: unknown; requested_by: string }>("select kind, payload, requested_by from public.job_requests where id = $1", [id]);
    expect(row).toEqual({ kind: "outreach_test_send", payload: { batch_id: batch }, requested_by: member });
    expect(await refused(owner)).toBe("A test is already on its way.");
    await finish(id);
    for (let i = 0; i < 4; i++) await finish(await ask(member));
    expect(await refused(member)).toBe("You can send five tests a day for each campaign. Try again tomorrow.");
    // Someone else on the team still can.
    await finish(await ask(owner));
  });

  it("is told when the test went out, with a link to the campaign", async () => {
    const id = await ask(owner);
    await svc("update public.job_requests set status = 'running' where id = $1", [id]);
    await svc("update public.job_requests set status = 'done', result = $2::jsonb where id = $1", [id, JSON.stringify({ message: "Sent to owner@acme.test from ada@acme.test, written for bob@buyer.test." })]);
    const notes = await as(db, { userId: owner }, async (tx) => (await tx.query<{ title: string; body: string; link: string }>("select title, body, link from public.notifications where kind = 'job.done' order by created_at desc limit 1")).rows);
    expect(notes).toEqual([{ title: "Test email sent to you", body: "Sent to owner@acme.test from ada@acme.test, written for bob@buyer.test.", link: `/app/acme/outreach/campaigns/${batch}` }]);
  });

  it("keeps the engine's address lookup to the service role", async () => {
    expect((await svc<{ e: string }>("select public.outreach_test_recipient($1) as e", [owner]))[0]!.e).toBe("owner@acme.test");
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.outreach_test_recipient($1)", [owner]))).rejects.toThrow(/permission denied/);
  });
});
