// Campaigns skip removed companies (supabase/migrations/20261226501300_campaign_skip_removed.sql): people at a removed
// company are never enrolled, people already in a campaign are held (no more emails, counted as skipped, not an
// error), and restoring the company lets them carry on. The Mac engine's half is in
// apps/mac/src-tauri/src/tasks/outreach/send_tests.rs (a_held_person_gets_no_email).
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let member: string;
let ws: string;
let smile: string;
let bright: string;
let list: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const run = async <T = Record<string, unknown>>(userId: string, sql: string, params: unknown[] = []) => as(db, { userId }, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(userId: string, sql: string, params: unknown[] = []) => (await run<T>(userId, sql, params))[0]!;

// Each test starts a new campaign; earlier enrolments are cleared so the 90-day "already contacted" rule stays out of it.
const campaign = async (name: string) => {
  await svc("delete from public.outreach_items where workspace_id = $1", [ws]);
  return newCampaign(name);
};
const newCampaign = async (name: string) => (await one<{ id: string }>(member, "select public.create_outreach_campaign($1, $2) as id", [ws, name])).id;
const enroll = async (b: string) => (await one<{ r: Record<string, number> }>(member, "select public.add_outreach_people($1, $2::jsonb) as r", [b, JSON.stringify({ list_id: list })])).r;
const remove = (ids: string[]) => run(owner, "select * from public.remove_companies($1, $2::uuid[])", [ws, ids]);
const restore = (ids: string[]) => run(owner, "select public.restore_companies($1, $2::uuid[])", [ws, ids]);
const held = async (b: string) =>
  Object.fromEntries((await svc<{ email: string; held_reason: string | null }>("select email, held_reason from public.outreach_items where batch_id = $1", [b])).map((r) => [r.email, r.held_reason]));

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@acme.test");
  member = await createUser(db, "member@acme.test");
  ws = (await one<{ id: string }>(owner, "select public.create_workspace('Acme', 'acme') as id")).id;
  await joinTeam(db, member, "member");
  await svc("update public.business_profiles set sender_name = 'Ann at Acme', postal_address = '1 High Street, Leeds LS1 1AA' where workspace_id = $1", [ws]);
  smile = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, domain, website) values ($1, 'Smile Dental', 'smile.co.uk', 'https://smile.co.uk') returning id", [ws]))[0]!.id;
  bright = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, domain, website) values ($1, 'Bright Teeth', 'bright.co.uk', 'https://bright.co.uk') returning id", [ws]))[0]!.id;
  await svc(
    `insert into public.contacts (workspace_id, company_id, full_name, first_name, email, email_status, kind)
     values ($1, $2, 'Ann Smith', 'Ann', 'ann@smile.co.uk', 'valid', 'business'), ($1, $3, 'Bob Jones', 'Bob', 'bob@bright.co.uk', 'valid', 'business')`,
    [ws, smile, bright],
  );
  list = (await svc<{ id: string }>("insert into public.lead_lists (workspace_id, name, kind) values ($1, 'Dentists', 'static') returning id", [ws]))[0]!.id;
  await svc("insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $3), ($1, $4, $3)", [list, smile, ws, bright]);
});

describe("enrolling people", () => {
  it("leaves out people at a removed company, says how many, and takes them again once it's restored", async () => {
    await remove([bright]);
    const first = await campaign("While Bright is removed");
    expect(await enroll(first)).toEqual({ added: 1, skipped: 1, company_removed: 1 });
    expect(Object.keys(await held(first))).toEqual(["ann@smile.co.uk"]);

    await restore([bright]);
    const second = await newCampaign("After the restore");
    await svc("delete from public.outreach_items where batch_id = $1", [first]);
    expect(await enroll(second)).toEqual({ added: 2, skipped: 0 });
  });
});

describe("people without a company", () => {
  it("are enrolled from a people list, and never held for a removed company", async () => {
    const solo = (await svc<{ id: string }>("insert into public.contacts (workspace_id, full_name, first_name, email, email_status, kind) values ($1, 'Sam Solo', 'Sam', 'sam@solo.co.uk', 'valid', 'business') returning id", [ws]))[0]!.id;
    const ann = (await svc<{ id: string }>("select id from public.contacts where email = 'ann@smile.co.uk'"))[0]!.id;
    const people = (await svc<{ id: string }>("insert into public.lead_lists (workspace_id, name, kind, entity) values ($1, 'Picked people', 'static', 'people') returning id", [ws]))[0]!.id;
    await svc("insert into public.lead_list_people (list_id, contact_id, workspace_id) values ($1, $2, $3), ($1, $4, $3)", [people, solo, ws, ann]);
    const b = await campaign("People list");
    const r = (await one<{ r: Record<string, number> }>(member, "select public.add_outreach_people($1, $2::jsonb) as r", [b, JSON.stringify({ list_id: people })])).r;
    expect(r).toEqual({ added: 2, skipped: 0 });
    expect(await svc("select email, company_id from public.outreach_items where batch_id = $1 order by email", [b])).toEqual([
      { email: "ann@smile.co.uk", company_id: smile },
      { email: "sam@solo.co.uk", company_id: null },
    ]);
    // Picked by hand too.
    const c = await campaign("Picked");
    expect((await one<{ r: Record<string, number> }>(member, "select public.add_outreach_people($1, $2::jsonb) as r", [c, JSON.stringify({ contact_ids: [solo] })])).r).toEqual({ added: 1, skipped: 0 });
    await remove([smile]);
    expect((await held(c))["sam@solo.co.uk"]).toBeNull();
    await restore([smile]);
  });
});

describe("people already in a campaign", () => {
  it("are held while their company is removed, count as skipped, and carry on when it's restored", async () => {
    const b = await campaign("Running");
    await enroll(b);
    await svc("update public.outreach_items set status = 'emailed', steps_sent = 1 where batch_id = $1 and email = 'bob@bright.co.uk'", [b]);

    await remove([smile, bright]);
    expect(await held(b)).toEqual({ "ann@smile.co.uk": "company_removed", "bob@bright.co.uk": "company_removed" });
    // Nothing else about them changes: still queued or mid-sequence, not an error.
    expect(await svc("select email, status from public.outreach_items where batch_id = $1 order by email", [b])).toEqual([
      { email: "ann@smile.co.uk", status: "queued" },
      { email: "bob@bright.co.uk", status: "emailed" },
    ]);
    const totals = (await one<{ a: { totals: Record<string, number> } }>(member, "select public.outreach_campaign_analytics($1) as a", [b])).a.totals;
    expect(totals).toMatchObject({ people: 2, skipped: 2, company_removed: 2 });

    await restore([smile]);
    expect(await held(b)).toEqual({ "ann@smile.co.uk": null, "bob@bright.co.uk": "company_removed" });
    await restore([bright]);
    expect(await held(b)).toEqual({ "ann@smile.co.uk": null, "bob@bright.co.uk": null });
  });

  it("stay held while the person's other company is still removed", async () => {
    const b = await campaign("Moved");
    await enroll(b);
    // Ann moved to Bright after she was enrolled from Smile.
    await svc("update public.contacts set company_id = $1 where email = 'ann@smile.co.uk'", [bright]);
    await remove([smile, bright]);
    await restore([smile]);
    expect((await held(b))["ann@smile.co.uk"]).toBe("company_removed");
    await restore([bright]);
    expect((await held(b))["ann@smile.co.uk"]).toBeNull();
    await svc("update public.contacts set company_id = $1 where email = 'ann@smile.co.uk'", [smile]);
  });

  it("finished people are left alone", async () => {
    const b = await campaign("Finished");
    await enroll(b);
    await svc("update public.outreach_items set status = 'replied' where batch_id = $1", [b]);
    await remove([smile]);
    expect((await held(b))["ann@smile.co.uk"]).toBeNull();
    await restore([smile]);
  });
});
