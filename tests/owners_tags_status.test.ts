// Owners, tags and lead status (supabase/migrations/20261226600000_owners_tags_status.sql): an owner on companies,
// people, deals and conversations with one bell notification per assignment, a workspace's tags on companies and
// people, a lead status a person picks (and climbOS only suggests forwards), history, the filters behind the pages
// and "all matching", the Trash, exports, merges and campaigns skipping Not a fit.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let member: string;
let stranger: string;
let ws: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const run = async <T = Record<string, unknown>>(userId: string, sql: string, params: unknown[] = []) => as(db, { userId }, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(userId: string, sql: string, params: unknown[] = []) => (await run<T>(userId, sql, params))[0]!;

const company = async (name: string) => (await svc<{ id: string }>("select id from public.companies where workspace_id = $1 and name = $2", [ws, name]))[0]!.id;
const person = async (name: string) => (await svc<{ id: string }>("select id from public.contacts where workspace_id = $1 and full_name = $2", [ws, name]))[0]!.id;
const companies = async (who: string, f: Record<string, unknown>) =>
  (await run<{ name: string }>(who, "select name from public.company_search($1, $2::jsonb, 'name', null, 100, 0, null)", [ws, JSON.stringify(f)])).map((r) => r.name);
const people = async (who: string, f: Record<string, unknown>, q: string | null = null) =>
  (await run<{ full_name: string }>(who, "select full_name from public.contact_search($1, $2, 'name', null, 100, $3::jsonb)", [ws, q, JSON.stringify(f)])).map((r) => r.full_name);
const setOwner = (who: string, kind: string, ids: string[] | null, ownerId: string | null, extra: { f?: unknown; q?: string; all?: boolean } = {}) =>
  one<{ r: { changed: number; total: number } }>(who, "select public.set_record_owner($1, $2, $3::uuid[], $4, $5::jsonb, $6, $7) as r", [
    ws,
    kind,
    ids,
    ownerId,
    extra.f === undefined ? null : JSON.stringify(extra.f),
    extra.q ?? null,
    extra.all ?? false,
  ]).then((x) => x.r);
const setStatus = (who: string, kind: string, ids: string[] | null, status: string, extra: { f?: unknown; all?: boolean } = {}) =>
  one<{ r: { changed: number; total: number } }>(who, "select public.set_lead_status($1, $2, $3, $4::uuid[], $5::jsonb, null, $6) as r", [ws, kind, status, ids, extra.f === undefined ? null : JSON.stringify(extra.f), extra.all ?? false]).then((x) => x.r);
const tag = async (who: string, name: string, color = "neutral") => (await one<{ id: string }>(who, "select (public.create_tag($1, $2, $3)).id as id", [ws, name, color])).id;
const tagRecords = (who: string, kind: string, tags: string[], add: boolean, ids: string[] | null, extra: { f?: unknown; all?: boolean } = {}) =>
  one<{ r: { changed: number; total: number } }>(who, "select public.tag_records($1, $2, $3::uuid[], $4, $5::uuid[], $6::jsonb, null, $7) as r", [ws, kind, tags, add, ids, extra.f === undefined ? null : JSON.stringify(extra.f), extra.all ?? false]).then((x) => x.r);
const bell = async (userId: string) => (await svc<{ title: string; link: string }>("select title, link from public.notifications where user_id = $1 and kind = 'assigned' order by created_at", [userId])).map((n) => [n.title, n.link]);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@acme.test", "Olive Owner");
  member = await createUser(db, "member@acme.test", "Mo Member");
  stranger = await createUser(db, "x@elsewhere.test");
  ws = (await one<{ id: string }>(owner, "select public.create_workspace('Acme', 'acme') as id")).id;
  await joinTeam(db, member, "member");
  await svc("update public.business_profiles set sender_name = 'Ann at Acme', postal_address = '1 High Street, Leeds LS1 1AA' where workspace_id = $1", [ws]);
});

beforeEach(async () => {
  await svc("delete from public.outreach_items where workspace_id = $1", [ws]);
  await svc("delete from public.notifications where workspace_id = $1", [ws]);
  await svc("delete from public.trash_items where workspace_id = $1", [ws]);
  await svc("delete from public.deals where workspace_id = $1", [ws]);
  await svc("delete from public.activities where workspace_id = $1", [ws]);
  await svc("delete from public.contacts where workspace_id = $1", [ws]);
  await svc("delete from public.companies where workspace_id = $1", [ws]);
  await svc("delete from public.tags where workspace_id = $1", [ws]);
  await svc("insert into public.companies (workspace_id, name, domain, website) values ($1, 'Alpha', 'alpha.test', 'https://alpha.test'), ($1, 'Bravo', 'bravo.test', 'https://bravo.test'), ($1, 'Charlie', null, null)", [ws]);
  await svc(
    `insert into public.contacts (workspace_id, company_id, full_name, first_name, email, email_status, kind)
     values ($1, (select id from public.companies where workspace_id = $1 and name = 'Alpha'), 'Ann Alpha', 'Ann', 'ann@alpha.test', 'valid', 'business'),
            ($1, (select id from public.companies where workspace_id = $1 and name = 'Bravo'), 'Bob Bravo', 'Bob', 'bob@bravo.test', 'valid', 'business'),
            ($1, null, 'Sam Solo', 'Sam', 'sam@solo.test', 'valid', 'business')`,
    [ws],
  );
});

describe("owner", () => {
  it("assigns ticked companies, writes history, and tells the new owner once", async () => {
    const [a, b] = [await company("Alpha"), await company("Bravo")];
    expect(await setOwner(owner, "company", [a, b], member)).toEqual({ changed: 2, total: 2 });
    expect(await bell(member)).toEqual([["Olive Owner assigned you 2 companies", "/app/acme/leads/companies?owner=me"]]);
    // Again: nothing changes, nobody is told.
    expect(await setOwner(owner, "company", [a], member)).toEqual({ changed: 0, total: 1 });
    expect((await bell(member)).length).toBe(1);
    // Taking it yourself sends nothing.
    await setOwner(member, "company", [a], member);
    await setOwner(member, "company", [a], null);
    expect((await bell(member)).length).toBe(1);
    const history = await svc<{ kind: string; title: string; actor_id: string }>("select kind, title, actor_id from public.activities where company_id = $1 order by id", [a]);
    expect(history).toEqual([
      { kind: "owner.changed", title: "Owner: Mo Member", actor_id: owner },
      { kind: "owner.changed", title: "Owner removed (was Mo Member)", actor_id: member },
    ]);
  });

  it("one record links to it; people, deals and conversations too", async () => {
    const ann = await person("Ann Alpha");
    await setOwner(owner, "person", [ann], member);
    const deal = (await svc<{ id: string }>("insert into public.deals (workspace_id, title) values ($1, 'Big one') returning id", [ws]))[0]!.id;
    await setOwner(owner, "deal", [deal], member);
    expect(await bell(member)).toEqual([
      ["Olive Owner assigned you Ann Alpha", `/app/acme/leads/contacts/${ann}`],
      ["Olive Owner assigned you Big one", `/app/acme/leads/pipeline/${deal}`],
    ]);
    expect((await svc("select title from public.activities where deal_id = $1", [deal])).map((r) => r.title)).toEqual(["Owner: Mo Member"]);
    // The pipeline filters by owner and returns it.
    await svc("insert into public.deals (workspace_id, title) values ($1, 'Small one')", [ws]);
    const mine = await run<{ title: string; assignee: string | null }>(member, "select title, assignee from public.pipeline_board($1, 50, 90, null, 'me')", [ws]);
    expect(mine).toEqual([{ title: "Big one", assignee: member }]);
    expect((await run(member, "select title from public.pipeline_board($1, 50, 90, null, 'none')", [ws])).map((r) => r.title)).toEqual(["Small one"]);
    expect((await run<{ deals: string }>(owner, "select deals from public.pipeline_totals($1, 90, $2)", [ws, member])).map((r) => Number(r.deals))).toEqual([1]);
  });

  it("all matching follows the filters; only teammates can own, only the team can assign", async () => {
    await setOwner(owner, "company", null, owner, { f: { q: "a" }, all: true }); // Alpha, Bravo, Charlie all have an "a"
    expect(await companies(owner, { owner: "me" })).toEqual(["Alpha", "Bravo", "Charlie"]);
    await setOwner(owner, "company", null, member, { f: { q: "br" }, all: true });
    expect(await companies(owner, { owner: member })).toEqual(["Bravo"]);
    expect(await companies(member, { owner: "me" })).toEqual(["Bravo"]);
    await setOwner(owner, "company", [await company("Charlie")], null);
    expect(await companies(owner, { owner: "none" })).toEqual(["Charlie"]);
    // People: search text and filters, as the page has them.
    await setOwner(owner, "person", null, member, { q: "solo", f: {}, all: true });
    expect(await people(owner, { owner: member })).toEqual(["Sam Solo"]);
    await expect(setOwner(owner, "company", [await company("Alpha")], stranger)).rejects.toThrow(/someone on the team/);
    await expect(setOwner(stranger, "company", [await company("Alpha")], null)).rejects.toThrow(/Workspace not found/);
    // Straight through row-level security too.
    await expect(run(member, "update public.companies set assignee = $1 where name = 'Alpha'", [stranger])).rejects.toThrow(/someone on the team/);
  });

  it("conversations get an owner and an 'Assigned to me' link", async () => {
    const mb = (await svc<{ id: string }>("insert into public.outreach_mailboxes (workspace_id, provider, address, status, capabilities) values ($1, 'gmail', 'me@acme.test', 'active', array['send', 'read']) returning id", [ws]))[0]!.id;
    const t = (await svc<{ id: string }>("insert into public.outreach_threads (workspace_id, mailbox_id, counterpart, counterpart_name, subject) values ($1, $2, 'ann@alpha.test', 'Ann Alpha', 'Hello') returning id", [ws, mb]))[0]!.id;
    expect(await setOwner(owner, "thread", [t], member)).toEqual({ changed: 1, total: 1 });
    expect(await bell(member)).toEqual([["Olive Owner assigned you Ann Alpha", `/app/acme/outreach/unibox?thread=${t}`]]);
    expect((await svc("select assignee from public.outreach_threads where id = $1", [t]))[0]!.assignee).toBe(member);
  });
});

describe("lead status", () => {
  it("a person picks it; history; filters; it beats every suggestion", async () => {
    const [a, ann] = [await company("Alpha"), await person("Ann Alpha")];
    expect((await svc("select lead_status, lead_status_manual from public.companies where id = $1", [a]))[0]).toEqual({ lead_status: "new", lead_status_manual: false });
    await setStatus(member, "company", [a], "customer");
    await setStatus(member, "person", [ann], "meeting");
    expect(await companies(owner, { status: "customer" })).toEqual(["Alpha"]);
    expect(await companies(owner, { status: "new,customer" })).toEqual(["Alpha", "Bravo", "Charlie"]);
    expect(await people(owner, { status: "meeting" })).toEqual(["Ann Alpha"]);
    expect((await svc("select title from public.activities where contact_id = $1", [ann])).map((r) => r.title)).toEqual(["Lead status: Meeting booked"]);
    // An email and a reply later: still what the person picked.
    const b = (await one<{ id: string }>(member, "select public.create_outreach_campaign($1, 'Hi') as id", [ws])).id;
    await svc("insert into public.outreach_items (workspace_id, batch_id, contact_id, company_id, email, emailed_at, replied_at) values ($1, $2, $3, $4, 'ann@alpha.test', now(), now())", [ws, b, ann, a]);
    expect((await svc("select lead_status from public.contacts where id = $1", [ann]))[0]!.lead_status).toBe("meeting");
    expect((await svc("select lead_status from public.companies where id = $1", [a]))[0]!.lead_status).toBe("customer");
    await expect(setStatus(member, "company", [a], "hot")).rejects.toThrow(/Unknown lead status/);
  });

  it("suggests Contacted on the first email and Replied on a reply, forwards only, for the person and their company", async () => {
    const [bo, bob] = [await company("Bravo"), await person("Bob Bravo")];
    const b = (await one<{ id: string }>(member, "select public.create_outreach_campaign($1, 'Hi') as id", [ws])).id;
    const item = (await svc<{ id: string }>("insert into public.outreach_items (workspace_id, batch_id, contact_id, company_id, email) values ($1, $2, $3, $4, 'bob@bravo.test') returning id", [ws, b, bob, bo]))[0]!.id;
    const status = async () => [(await svc("select lead_status from public.contacts where id = $1", [bob]))[0]!.lead_status, (await svc("select lead_status from public.companies where id = $1", [bo]))[0]!.lead_status];
    expect(await status()).toEqual(["new", "new"]);
    await svc("update public.outreach_items set emailed_at = now() where id = $1", [item]);
    expect(await status()).toEqual(["contacted", "contacted"]);
    await svc("update public.outreach_items set replied_at = now() where id = $1", [item]);
    expect(await status()).toEqual(["replied", "replied"]);
    // Never back.
    await svc("update public.outreach_items set emailed_at = now() + interval '1 minute' where id = $1", [item]);
    expect(await status()).toEqual(["replied", "replied"]);
    const h = await svc<{ title: string; actor_id: string | null }>("select title, actor_id from public.activities where contact_id = $1 and kind = 'status.changed' order by id", [bob]);
    expect(h).toEqual([
      { title: "Lead status: Contacted (set by climbOS)", actor_id: null },
      { title: "Lead status: Replied (set by climbOS)", actor_id: null },
    ]);
    // A direct edit (companies allow one through row-level security) is the person's own choice.
    await run(member, "update public.companies set lead_status = 'new' where id = $1", [bo]);
    expect((await svc("select lead_status, lead_status_manual from public.companies where id = $1", [bo]))[0]).toEqual({ lead_status: "new", lead_status_manual: true });
    // People are changed only through set_lead_status.
    await expect(run(member, "update public.contacts set lead_status = 'new' where id = $1", [bob])).rejects.toThrow(/permission denied/);
  });

  it("Not a fit: never enrolled (and said why), held mid-campaign, let go when it changes back", async () => {
    const [ann, bo] = [await person("Ann Alpha"), await company("Bravo")];
    await setStatus(owner, "person", [ann], "not_a_fit");
    await setStatus(owner, "company", [bo], "not_a_fit");
    const b = (await one<{ id: string }>(member, "select public.create_outreach_campaign($1, 'Hi') as id", [ws])).id;
    const all = [ann, await person("Bob Bravo"), await person("Sam Solo")];
    const r = (await one<{ r: Record<string, number> }>(member, "select public.add_outreach_people($1, $2::jsonb) as r", [b, JSON.stringify({ contact_ids: all })])).r;
    expect(r).toEqual({ added: 1, skipped: 2, not_a_fit: 2 });

    // Sam is in; marking him Not a fit holds him, and back to New lets him go on.
    const sam = await person("Sam Solo");
    await setStatus(owner, "person", [sam], "not_a_fit");
    expect((await svc("select held_reason from public.outreach_items where contact_id = $1", [sam]))[0]!.held_reason).toBe("not_a_fit");
    const analytics = (await one<{ r: Record<string, unknown> }>(owner, "select public.outreach_campaign_analytics($1) as r", [b])).r;
    expect(JSON.stringify(analytics)).toContain('"not_a_fit":1');
    await setStatus(owner, "person", [sam], "new");
    expect((await svc("select held_reason from public.outreach_items where contact_id = $1", [sam]))[0]!.held_reason).toBeNull();
  });
});

describe("tags", () => {
  it("one list per workspace: create inline (same name is the same tag), rename, recolour", async () => {
    const vip = await tag(member, "VIP", "green");
    expect(await tag(owner, "  vip ")).toBe(vip);
    const later = await tag(member, "Later");
    await expect(run(member, "select public.update_tag($1, 'vip')", [later])).rejects.toThrow(/already a tag called vip/);
    await run(member, "select public.update_tag($1, 'Next quarter', 'orange')", [later]);
    expect(await svc("select name, color from public.tags where id = $1", [later])).toEqual([{ name: "Next quarter", color: "orange" }]);
    await expect(run(member, "select public.create_tag($1, 'Blue', 'blue')", [ws])).rejects.toThrow(/tag colours/);
    await expect(run(stranger, "select public.create_tag($1, 'Nope')", [ws])).rejects.toThrow(/Only people on the team/);
    // Only through the functions.
    await expect(run(member, "insert into public.company_tags (company_id, tag_id, workspace_id) values ($1, $2, $3)", [await company("Alpha"), vip, ws])).rejects.toThrow();
  });

  it("adds and takes off, ticked or all matching; filters any or all", async () => {
    const [vip, later] = [await tag(member, "VIP"), await tag(member, "Later")];
    const [a, b, c] = [await company("Alpha"), await company("Bravo"), await company("Charlie")];
    expect(await tagRecords(member, "company", [vip], true, [a, b])).toEqual({ changed: 2, total: 2 });
    expect(await tagRecords(member, "company", [later], true, null, { f: { q: "o" }, all: true })).toEqual({ changed: 1, total: 1 }); // Bravo
    expect(await companies(owner, { tags: vip })).toEqual(["Alpha", "Bravo"]);
    expect(await companies(owner, { tags: `${vip},${later}` })).toEqual(["Alpha", "Bravo"]);
    expect(await companies(owner, { tags: `${vip},${later}`, tag_mode: "all" })).toEqual(["Bravo"]);
    expect(await tagRecords(member, "company", [vip], false, [a, c])).toEqual({ changed: 1, total: 2 });
    expect(await companies(owner, { tags: vip })).toEqual(["Bravo"]);
    // People.
    await tagRecords(member, "person", [vip], true, [await person("Sam Solo")]);
    expect(await people(owner, { tags: vip })).toEqual(["Sam Solo"]);
    expect(await people(owner, { tags: vip, owner: "none", status: "new" })).toEqual(["Sam Solo"]);
  });

  it("deleting a tag goes to the Trash and Undo puts it back on everything", async () => {
    const vip = await tag(member, "VIP", "red");
    await tagRecords(member, "company", [vip], true, [await company("Alpha"), await company("Bravo")]);
    await tagRecords(member, "person", [vip], true, [await person("Ann Alpha")]);
    const t = await one<{ trashed: number; item: string; label: string }>(member, "select * from public.trash_put($1, 'tag', $2::text[])", [ws, [vip]]);
    expect([t.trashed, t.label]).toEqual([1, "VIP"]);
    expect(await svc("select 1 from public.company_tags where tag_id = $1", [vip])).toEqual([]);
    await run(member, "select * from public.trash_restore($1, $2)", [ws, t.item]);
    expect(await svc("select name, color from public.tags where id = $1", [vip])).toEqual([{ name: "VIP", color: "red" }]);
    expect(await companies(owner, { tags: vip })).toEqual(["Alpha", "Bravo"]);
    expect(await people(owner, { tags: vip })).toEqual(["Ann Alpha"]);
  });
});

describe("with the rest of climbOS", () => {
  it("a company or person in the Trash comes back with its owner, status and tags", async () => {
    const vip = await tag(member, "VIP");
    const [a, ann] = [await company("Alpha"), await person("Ann Alpha")];
    await setOwner(owner, "company", [a], member);
    await setStatus(owner, "company", [a], "customer");
    await tagRecords(member, "company", [vip], true, [a]);
    await setOwner(owner, "person", [ann], member);
    await tagRecords(member, "person", [vip], true, [ann]);
    const tc = await one<{ item: string }>(owner, "select * from public.trash_companies($1, $2::uuid[])", [ws, [a]]);
    const tp = await one<{ item: string }>(owner, "select * from public.trash_people($1, $2::uuid[])", [ws, [ann]]);
    await run(owner, "select * from public.trash_restore($1, $2)", [ws, tp.item]);
    await run(owner, "select * from public.trash_restore($1, $2)", [ws, tc.item]);
    expect(await svc("select assignee, lead_status, lead_status_manual from public.companies where id = $1", [a])).toEqual([{ assignee: member, lead_status: "customer", lead_status_manual: true }]);
    expect(await svc("select assignee, company_id from public.contacts where id = $1", [ann])).toEqual([{ assignee: member, company_id: a }]);
    expect(await companies(owner, { tags: vip })).toEqual(["Alpha"]);
    expect(await people(owner, { tags: vip })).toEqual(["Ann Alpha"]);
    // Putting it back isn't a change: no extra history.
    expect((await svc("select count(*)::int as n from public.activities where company_id = $1 and kind like '%.changed'", [a]))[0]!.n).toBe(2);
  });

  it("exports carry the owner and status, filtered by them", async () => {
    const a = await company("Alpha");
    await setOwner(owner, "company", [a], member);
    await setStatus(owner, "company", [a], "contacted");
    const rows = await run<{ name: string; assignee: string; lead_status: string }>(owner, "select name, assignee, lead_status from public.companies_export($1, $2::jsonb)", [ws, JSON.stringify({ owner: member })]);
    expect(rows).toEqual([{ name: "Alpha", assignee: member, lead_status: "contacted" }]);
    const ann = await person("Ann Alpha");
    await setStatus(owner, "person", [ann], "replied");
    const ppl = await run<{ full_name: string; lead_status: string }>(owner, "select full_name, lead_status from public.people_export($1, null, null, $2::jsonb, true)", [ws, JSON.stringify({ status: "replied" })]);
    expect(ppl).toEqual([{ full_name: "Ann Alpha", lead_status: "replied" }]);
  });

  it("a merge keeps both records' tags and an owner", async () => {
    const [vip, later] = [await tag(member, "VIP"), await tag(member, "Later")];
    const [a, b] = [await company("Alpha"), await company("Bravo")];
    await tagRecords(member, "company", [vip], true, [a]);
    await tagRecords(member, "company", [later, vip], true, [b]);
    await setOwner(owner, "company", [b], member);
    await run(owner, "select public.merge_companies($1, $2::uuid[])", [a, [b]]);
    expect((await svc<{ name: string }>("select t.name from public.company_tags x join public.tags t on t.id = x.tag_id where x.company_id = $1 order by t.name", [a])).map((r) => r.name)).toEqual(["Later", "VIP"]);
    expect((await svc("select assignee from public.companies where id = $1", [a]))[0]!.assignee).toBe(member);
  });

  it("the people filter counts agree with the page", async () => {
    await svc("update public.contacts set job_start_date = '2020-01' where workspace_id = $1", [ws]);
    await setOwner(owner, "person", [await person("Ann Alpha")], member);
    const counts = (await one<{ r: { time_in_role: Record<string, number> } }>(owner, "select public.contact_filter_counts($1, null, $2::jsonb) as r", [ws, JSON.stringify({ owner: member })])).r;
    expect(Object.values(counts.time_in_role).reduce((s, n) => s + n, 0)).toBe(1);
  });
});
