// An approved campaign takes changes and new people (supabase/migrations/20261227200000_campaign_changes.sql, gap
// G7): edits and new people wait as a revision, the approved version keeps sending (its approval still matches), and
// only an Owner or Admin's approval of the revision makes them live.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let member: string;
let ws: string;
let list: string;
let extra: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const run = async <T = Record<string, unknown>>(userId: string, sql: string, params: unknown[] = []) => as(db, { userId }, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(userId: string, sql: string, params: unknown[] = []) => (await run<T>(userId, sql, params))[0]!;
const matches = async (b: string) => (await svc<{ ok: boolean }>("select public.outreach_approval_matches($1) as ok", [b]))[0]!.ok;
const batch = async (b: string) =>
  (await svc<{ name: string; steps: { subject?: string; body: string }[]; revision: Record<string, unknown> | null; revision_approval_id: string | null; status: string }>(
    "select name, steps, revision, revision_approval_id, status from public.outreach_batches where id = $1",
    [b],
  ))[0]!;
const waiting = async (b: string) => (await svc<{ email: string }>("select email from public.outreach_items where batch_id = $1 and pending_approval order by email", [b])).map((r) => r.email);

const STEPS = [{ subject: "Hello {{first_name|there}}", body: "Hi {{first_name|there}}, a quick question." }, { delay_days: 3, body: "Just following up." }];

async function approvedCampaign(name: string) {
  await svc("delete from public.outreach_batches where workspace_id = $1", [ws]);
  const b = (await one<{ id: string }>(member, "select public.create_outreach_campaign($1, $2) as id", [ws, name])).id;
  await run(member, "update public.outreach_batches set steps = $2::jsonb where id = $1", [b, JSON.stringify(STEPS)]);
  await run(member, "select public.add_outreach_people($1, $2::jsonb)", [b, JSON.stringify({ list_id: list })]);
  const appr = (await one<{ id: string }>(member, "select public.request_outreach_approval($1) as id", [b])).id;
  await run(owner, "select public.decide_approval($1, true)", [appr]);
  expect(await matches(b)).toBe(true);
  return b;
}

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@acme.test");
  member = await createUser(db, "member@acme.test");
  ws = (await one<{ id: string }>(owner, "select public.create_workspace('Acme', 'acme') as id")).id;
  await joinTeam(db, member, "member");
  await svc("update public.business_profiles set sender_name = 'Ann at Acme', postal_address = '1 High Street, Leeds LS1 1AA' where workspace_id = $1", [ws]);
  await svc("insert into public.outreach_mailboxes (workspace_id, provider, address, status, capabilities) values ($1, 'gmail', 'ada@acme.test', 'active', array['send', 'read'])", [ws]);
  const smile = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, domain, website) values ($1, 'Smile Dental', 'smile.co.uk', 'https://smile.co.uk') returning id", [ws]))[0]!.id;
  const bright = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, domain, website) values ($1, 'Bright Teeth', 'bright.co.uk', 'https://bright.co.uk') returning id", [ws]))[0]!.id;
  await svc(
    `insert into public.contacts (workspace_id, company_id, full_name, first_name, email, email_status, kind)
     values ($1, $2, 'Ann Smith', 'Ann', 'ann@smile.co.uk', 'valid', 'business')`,
    [ws, smile],
  );
  extra = (await svc<{ id: string }>(
    "insert into public.contacts (workspace_id, company_id, full_name, first_name, email, email_status, kind) values ($1, $2, 'Bob Jones', 'Bob', 'bob@bright.co.uk', 'valid', 'business') returning id",
    [ws, bright],
  ))[0]!.id;
  list = (await svc<{ id: string }>("insert into public.lead_lists (workspace_id, name, kind) values ($1, 'Dentists', 'static') returning id", [ws]))[0]!.id;
  await svc("insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $3)", [list, smile, ws]);
});

describe("new people in an approved campaign", () => {
  it("wait for approval, keep the approved campaign sending, and go live once an Owner or Admin approves", async () => {
    const b = await approvedCampaign("Dentists");
    const r = (await one<{ r: Record<string, number> }>(member, "select public.add_outreach_people($1, $2::jsonb) as r", [b, JSON.stringify({ contact_ids: [extra] })])).r;
    expect(r).toMatchObject({ added: 1 });
    expect(await waiting(b)).toEqual(["bob@bright.co.uk"]);
    // The approved version still matches, so the sender carries on with Ann.
    expect(await matches(b)).toBe(true);

    const appr = (await one<{ id: string }>(member, "select public.request_outreach_revision($1) as id", [b])).id;
    const a = await one<{ title: string; summary: string; payload: Record<string, unknown> }>(owner, "select title, summary, payload from public.approvals where id = $1", [appr]);
    expect(a.title).toBe("Change outreach: Dentists");
    expect(a.payload).toMatchObject({ revision: true, people: 1, changes: ["1 new person"] });

    // A Member can't approve it.
    await expect(run(member, "select public.decide_approval($1, true)", [appr])).rejects.toThrow(/Only an Owner or Admin/);
    await run(owner, "select public.decide_approval($1, true)", [appr]);
    expect(await waiting(b)).toEqual([]);
    expect(await matches(b)).toBe(true);
    expect((await batch(b)).revision_approval_id).toBeNull();
  });

  it("can be taken out or discarded before approval", async () => {
    const b = await approvedCampaign("Discard");
    await run(member, "select public.add_outreach_people($1, $2::jsonb)", [b, JSON.stringify({ contact_ids: [extra] })]);
    const item = (await svc<{ id: string }>("select id from public.outreach_items where batch_id = $1 and pending_approval", [b]))[0]!.id;
    await run(member, "select public.remove_outreach_item($1)", [item]);
    expect(await waiting(b)).toEqual([]);
    // Someone already approved can't be taken out this way.
    const ann = (await svc<{ id: string }>("select id from public.outreach_items where batch_id = $1", [b]))[0]!.id;
    await expect(run(member, "select public.remove_outreach_item($1)", [ann])).rejects.toThrow(/approved batch/);

    await run(member, "select public.add_outreach_people($1, $2::jsonb)", [b, JSON.stringify({ contact_ids: [extra] })]);
    await run(member, "select public.discard_outreach_revision($1)", [b]);
    expect(await waiting(b)).toEqual([]);
    await expect(run(member, "select public.request_outreach_revision($1)", [b])).rejects.toThrow(/Nothing has changed/);
  });
});

describe("edits to an approved campaign", () => {
  it("are saved as a revision, need approval, and change what sends only once approved", async () => {
    const b = await approvedCampaign("Copy fix");
    // A plain update is still refused once approved.
    expect(await run(member, "update public.outreach_batches set steps = '[]'::jsonb where id = $1 returning id", [b])).toEqual([]);

    const fixed = [{ ...STEPS[0], body: "Hi {{first_name|there}}, one quick question." }, STEPS[1]];
    await run(member, "select public.save_outreach_revision($1, $2::jsonb)", [b, JSON.stringify({ steps: fixed, name: "Copy fixed" })]);
    let row = await batch(b);
    expect(row.steps[0]!.body).toBe(STEPS[0]!.body);
    expect(row.revision).toMatchObject({ name: "Copy fixed" });
    expect(await matches(b)).toBe(true);

    // Bad steps are refused like in a draft.
    await expect(run(member, "select public.save_outreach_revision($1, $2::jsonb)", [b, JSON.stringify({ steps: [] })])).rejects.toThrow();

    const appr = (await one<{ id: string }>(member, "select public.request_outreach_revision($1) as id", [b])).id;
    // Editing again while it waits expires the request.
    await run(member, "select public.save_outreach_revision($1, $2::jsonb)", [b, JSON.stringify({ name: "Copy fixed again" })]);
    expect((await one<{ status: string }>(owner, "select status from public.approvals where id = $1", [appr])).status).toBe("expired");

    const again = (await one<{ id: string }>(member, "select public.request_outreach_revision($1) as id", [b])).id;
    await run(owner, "select public.decide_approval($1, true)", [again]);
    row = await batch(b);
    expect(row.name).toBe("Copy fixed again");
    expect(row.steps[0]!.body).toBe("Hi {{first_name|there}}, one quick question.");
    expect(row.revision).toBeNull();
    expect(row.status).toBe("approved");
    expect(await matches(b)).toBe(true);

    // Anything changed outside an approval still stops the campaign matching (the sender holds it).
    await svc("update public.business_profiles set postal_address = '2 Low Street, Leeds' where workspace_id = $1", [ws]);
    expect(await matches(b)).toBe(false);
    await svc("update public.business_profiles set postal_address = '1 High Street, Leeds LS1 1AA' where workspace_id = $1", [ws]);
    expect(await matches(b)).toBe(true);
  });

  it("are kept after a rejection, and a change back to the approved copy drops them", async () => {
    const b = await approvedCampaign("Rejected");
    await run(member, "select public.save_outreach_revision($1, $2::jsonb)", [b, JSON.stringify({ name: "Renamed" })]);
    const appr = (await one<{ id: string }>(member, "select public.request_outreach_revision($1) as id", [b])).id;
    await run(owner, "select public.decide_approval($1, false, 'Keep the old name')", [appr]);
    let row = await batch(b);
    expect(row.name).toBe("Rejected");
    expect(row.revision).toEqual({ name: "Renamed" });
    expect(row.revision_approval_id).toBeNull();
    await run(member, "select public.save_outreach_revision($1, $2::jsonb)", [b, JSON.stringify({ name: "Rejected" })]);
    row = await batch(b);
    expect(row.revision).toBeNull();
  });
});
