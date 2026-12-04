// Campaign basics (supabase/migrations/20261226401100_campaign_basics.sql) and ⌘K over campaigns, conversations and
// mailboxes (20261226401200_search_outreach.sql).
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let member: string;
let stranger: string;
let ws: string;
let mailbox: string;
let spring: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const run = async <T = Record<string, unknown>>(userId: string, sql: string, params: unknown[] = []) => as(db, { userId }, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(userId: string, sql: string, params: unknown[] = []) => (await run<T>(userId, sql, params))[0]!;
const err = async (userId: string, sql: string, params: unknown[] = []) => {
  try {
    await run(userId, sql, params);
  } catch (e) {
    return (e as Error).message;
  }
  return null;
};

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@acme.test");
  member = await createUser(db, "member@acme.test");
  stranger = await createUser(db, "stranger@else.test");
  ws = (await one<{ id: string }>(owner, "select public.create_workspace('Acme', 'acme') as id")).id;
  await joinTeam(db, member, "member");
  mailbox = (await svc<{ id: string }>("insert into public.outreach_mailboxes (workspace_id, provider, address, sender_name, status, capabilities) values ($1, 'gmail', 'ada@acme.test', 'Ada Lovelace', 'active', array['send', 'read']) returning id", [ws]))[0]!.id;
  spring = (
    await svc<{ id: string }>(
      `insert into public.outreach_batches (workspace_id, name, engine, steps, settings, mailbox_ids) values ($1, 'Spring dentists', 'v2', '[{"subject": "Hi {{first_name}}", "body": "Hello"}]'::jsonb, '{"daily_limit": 20}'::jsonb, $2) returning id`,
      [ws, [mailbox]],
    )
  )[0]!.id;
  const contact = (await svc<{ id: string }>("insert into public.contacts (workspace_id, full_name, email) values ($1, 'Bob', 'bob@buyer.test') returning id", [ws]))[0]!.id;
  await svc("insert into public.outreach_items (workspace_id, batch_id, contact_id, email) values ($1, $2, $3, 'bob@buyer.test')", [ws, spring, contact]);
});

describe("duplicate_outreach_campaign", () => {
  it("copies the sequence, settings and mailboxes into a draft called '… copy', without the people", async () => {
    const id = (await one<{ id: string }>(member, "select public.duplicate_outreach_campaign($1) as id", [spring])).id;
    const copy = await one(member, "select name, status::text, steps, settings, mailbox_ids, archived_at from public.outreach_batches where id = $1", [id]);
    expect(copy).toEqual({ name: "Spring dentists copy", status: "draft", steps: [{ subject: "Hi {{first_name}}", body: "Hello" }], settings: { daily_limit: 20 }, mailbox_ids: [mailbox], archived_at: null });
    expect(await one(member, "select count(*)::int as n from public.outreach_items where batch_id = $1", [id])).toEqual({ n: 0 });
    expect(await err(stranger, "select public.duplicate_outreach_campaign($1)", [spring])).toBe("Campaign not found.");
  });
});

describe("delete_outreach_campaign_draft", () => {
  it("deletes a draft that never sent and refuses anything else", async () => {
    const draft = (await one<{ id: string }>(member, "select public.create_outreach_campaign($1, 'Scratch') as id", [ws])).id;
    await run(member, "select public.delete_outreach_campaign_draft($1)", [draft]);
    expect(await svc("select 1 from public.outreach_batches where id = $1", [draft])).toEqual([]);
    await svc("update public.outreach_batches set status = 'sending', approved_at = now(), started_at = now() where id = $1", [spring]);
    expect(await err(owner, "select public.delete_outreach_campaign_draft($1)", [spring])).toBe("Only a draft that never sent can be deleted. Archive this campaign instead.");
  });
});

describe("set_outreach_campaign_archived", () => {
  it("archives a live campaign by pausing it, keeps it paused, and brings it back", async () => {
    expect((await one<{ r: { paused: boolean } }>(member, "select public.set_outreach_campaign_archived($1, true) as r", [spring])).r).toEqual({ paused: true });
    expect(await one(member, "select archived_at is not null as archived, paused_at is not null as paused from public.outreach_batches where id = $1", [spring])).toEqual({ archived: true, paused: true });
    expect(await err(member, "select public.set_outreach_campaign_paused($1, false)", [spring])).toBe("Bring the campaign back from the archive before resuming it.");
    expect((await one<{ r: { paused: boolean } }>(member, "select public.set_outreach_campaign_archived($1, false) as r", [spring])).r).toEqual({ paused: false });
    await run(member, "select public.set_outreach_campaign_paused($1, false)", [spring]);
    expect(await one(member, "select archived_at, paused_at from public.outreach_batches where id = $1", [spring])).toEqual({ archived_at: null, paused_at: null });
    expect(await err(stranger, "select public.set_outreach_campaign_archived($1, true)", [spring])).toBe("Campaign not found.");
  });
});

describe("search_workspace: campaigns, conversations and mailboxes", () => {
  type Hit = { kind: string; id: string; title: string; subtitle: string | null; parent_id: string | null };
  const search = (who: string, term: string) => run<Hit>(who, "select * from public.search_workspace($1, $2)", [ws, term]);

  it("finds a campaign by name, saying when it's archived", async () => {
    // Newest first.
    expect((await search(member, "spring")).filter((h) => h.kind === "campaign")).toEqual([
      expect.objectContaining({ title: "Spring dentists copy", subtitle: "Draft" }),
      expect.objectContaining({ id: spring, title: "Spring dentists", subtitle: "Sending" }),
    ]);
    await run(member, "select public.set_outreach_campaign_archived($1, true)", [spring]);
    expect((await search(member, "spring dentists")).find((h) => h.id === spring)).toMatchObject({ subtitle: "Archived" });
  });

  it("finds a conversation by sender or subject, with its person", async () => {
    const contact = (await svc<{ id: string }>("select id from public.contacts where email = 'bob@buyer.test'"))[0]!.id;
    const thread = (await svc<{ id: string }>("insert into public.outreach_threads (workspace_id, mailbox_id, subject, counterpart, counterpart_name, last_inbound_at) values ($1, $2, 'Quote for implants', 'bob@buyer.test', 'Bob Buyer', now()) returning id", [ws, mailbox]))[0]!.id;
    expect((await search(member, "implants")).filter((h) => h.kind === "thread")).toEqual([{ kind: "thread", id: thread, title: "Bob Buyer", subtitle: "Quote for implants", parent_id: contact, rank: 1 }]);
    expect((await search(member, "bob buyer")).some((h) => h.kind === "thread" && h.id === thread)).toBe(true);
  });

  it("finds a mailbox by address or sender name, and nothing for strangers", async () => {
    expect((await search(member, "lovelace")).filter((h) => h.kind === "mailbox")).toEqual([expect.objectContaining({ id: mailbox, title: "ada@acme.test", subtitle: "Ada Lovelace" })]);
    expect(await search(stranger, "ada")).toEqual([]);
  });
});
