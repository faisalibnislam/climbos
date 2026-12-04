// Unibox basics (supabase/migrations/20261226100000_unibox_basics.sql): search, bulk actions, new emails and drafts,
// forwards, attachments, the Owner/Admin send rule, and conversations recorded against the person.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let admin: string;
let member: string;
let stranger: string;
let ws: string;
let mailbox: string;
let ann: string;
let thread: string;
let inbound: string;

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
const b64 = (s: string) => Buffer.from(s).toString("base64");
const key = () => crypto.randomUUID();

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@acme.test");
  admin = await createUser(db, "admin@acme.test");
  member = await createUser(db, "member@acme.test");
  stranger = await createUser(db, "stranger@else.test");
  ws = (await one<{ id: string }>(owner, "select public.create_workspace('Acme', 'acme') as id")).id;
  await joinTeam(db, admin, "admin");
  await joinTeam(db, member, "member");
  mailbox = (await svc<{ id: string }>("insert into public.outreach_mailboxes (workspace_id, provider, address, status, capabilities, signature) values ($1, 'gmail', 'ada@acme.test', 'active', array['send', 'read'], 'Ada') returning id", [ws]))[0]!.id;
  const company = (await svc<{ id: string }>("insert into public.companies (workspace_id, name) values ($1, 'Smile Dental') returning id", [ws]))[0]!.id;
  ann = (await svc<{ id: string }>("insert into public.contacts (workspace_id, full_name, email, company_id) values ($1, 'Ann Smith', 'ann@smile.test', $2) returning id", [ws, company]))[0]!.id;
  // A conversation the engine stored before it knew Ann (no contact), with her reply.
  thread = (await svc<{ id: string }>("insert into public.outreach_threads (workspace_id, mailbox_id, subject, counterpart, counterpart_name, last_inbound_at, snippet) values ($1, $2, 'Pricing', 'ANN@smile.test', 'Ann Smith', now(), 'Sounds good') returning id", [ws, mailbox]))[0]!.id;
  inbound = (await svc<{ id: string }>(
    "insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, direction, kind, status, from_address, from_name, to_address, subject, body_text, snippet, rfc_message_id, received_at) values ($1, $2, $3, 'in', 'reply', 'received', 'ann@smile.test', 'Ann Smith', 'ada@acme.test', 'Re: Pricing', 'Tuesday works. The quote is attached.', 'Tuesday works.', '<r1@smile.test>', now()) returning id",
    [ws, mailbox, thread],
  ))[0]!.id;
  await svc("insert into public.outreach_attachments (workspace_id, message_id, thread_id, file_name, mime, bytes, data) values ($1, $2, $3, 'quote.pdf', 'application/pdf', 5, decode('JVBERi0=', 'base64'))", [ws, inbound, thread]);
});

describe("conversations on the person", () => {
  it("links threads and their messages to the person with the counterpart's address", async () => {
    expect(await one(owner, "select contact_id from public.outreach_threads where id = $1", [thread])).toEqual({ contact_id: ann });
    expect(await one(owner, "select contact_id from public.outreach_messages where id = $1", [inbound])).toEqual({ contact_id: ann });
  });

  it("lists the person's emails for the person page, only to the team", async () => {
    const rows = await run<{ direction: string; kind: string; subject: string; attachments: number; mailbox_address: string }>(member, "select * from public.contact_email_history($1)", [ann]);
    expect(rows).toEqual([expect.objectContaining({ direction: "in", kind: "reply", subject: "Re: Pricing", attachments: 1, mailbox_address: "ada@acme.test" })]);
    expect(await run(stranger, "select * from public.contact_email_history($1)", [ann])).toEqual([]);
  });
});

describe("search and bulk actions", () => {
  it("finds conversations by sender, subject and message text", async () => {
    const find = async (q: string) => (await run<{ id: string }>(member, "select public.outreach_thread_search($1, $2) as id", [ws, q])).map((r) => r.id);
    expect(await find("smile")).toEqual([thread]);
    expect(await find("pricing")).toEqual([thread]);
    expect(await find("quote is attached")).toEqual([thread]);
    expect(await find("50%")).toEqual([]);
    expect(await run(stranger, "select public.outreach_thread_search($1, 'ann')", [ws])).toEqual([]);
  });

  it("marks, archives and labels many conversations through the single-thread checks", async () => {
    const other = (await svc<{ id: string }>("insert into public.outreach_threads (workspace_id, mailbox_id, counterpart, last_inbound_at, unread) values ($1, $2, 'bo@b.test', now(), true) returning id", [ws, mailbox]))[0]!.id;
    expect(await one(member, "select public.bulk_update_outreach_threads($1, '{\"unread\": false}') as n", [[thread, other]])).toEqual({ n: 2 });
    expect(await run(owner, "select unread from public.outreach_threads where id = any($1) order by id", [[thread, other]])).toEqual([{ unread: false }, { unread: false }]);
    expect(await one(member, "select public.bulk_label_outreach_threads($1, 'interested') as n", [[thread, other]])).toEqual({ n: 2 });
    expect(await one(member, "select public.bulk_update_outreach_threads($1, '{\"archived\": true}') as n", [[other]])).toEqual({ n: 1 });
    expect(await one(owner, "select archived_at is not null as a from public.outreach_threads where id = $1", [other])).toEqual({ a: true });
    expect(await err(stranger, "select public.bulk_update_outreach_threads($1, '{\"unread\": true}')", [[thread]])).toBe("Conversation not found.");
    expect(await err(member, "select public.bulk_update_outreach_threads($1, '{\"deleted\": true}')", [[thread]])).toBe("Unknown change: deleted.");
  });
});

describe("attachments", () => {
  it("keeps a file for the email being written, viewable by the team, removable until it goes", async () => {
    const id = (await one<{ id: string }>(member, "select public.add_outreach_attachment($1, null, '../../etc/notes.txt', 'text/plain', $2) as id", [ws, b64("hello")])).id;
    expect(await one(member, "select file_name, mime, bytes, message_id from public.outreach_attachments where id = $1", [id])).toEqual({ file_name: "notes.txt", mime: "text/plain", bytes: 5, message_id: null });
    expect(await one(owner, "select * from public.outreach_attachment_file($1)", [id])).toEqual({ file_name: "notes.txt", mime: "text/plain", data_b64: b64("hello") });
    // Someone else's waiting file isn't theirs to take off.
    expect(await err(owner, "select public.remove_outreach_attachment($1)", [id])).toBe("File not found.");
    await run(member, "select public.remove_outreach_attachment($1)", [id]);
    expect(await svc("select 1 from public.outreach_attachments where id = $1", [id])).toEqual([]);
  });

  it("refuses empty, oversized and outside files", async () => {
    expect(await err(member, "select public.add_outreach_attachment($1, null, 'a.txt', 'text/plain', '')", [ws])).toBe("a.txt is empty.");
    expect(await err(stranger, "select public.add_outreach_attachment($1, null, 'a.txt', 'text/plain', $2)", [ws, b64("x")])).toBe("Only people on the team can attach files.");
    const big = Buffer.alloc(10_000_001, 1).toString("base64");
    expect(await err(member, "select public.add_outreach_attachment($1, null, 'big.bin', 'application/octet-stream', $2)", [ws, big])).toBe("Attach files up to 10 MB. big.bin is larger.");
    expect(await err(owner, "select * from public.outreach_attachment_file($1)", [crypto.randomUUID()])).toBe("File not found.");
  });
});

describe("new emails", () => {
  it("lets Members save a draft and only an Owner or Admin send it, once", async () => {
    const draft = (await one<{ id: string }>(member, "select public.save_outreach_new_draft($1, null, $2, 'ann@smile.test', 'Next steps', 'Hi Ann,') as id", [ws, mailbox])).id;
    const file = (await one<{ id: string }>(member, "select public.add_outreach_attachment($1, $2, 'plan.txt', 'text/plain', $3) as id", [ws, draft, b64("plan")])).id;
    expect(await one(owner, "select started_here, contact_id, draft_body from public.outreach_threads where id = $1", [draft])).toEqual({ started_here: true, contact_id: ann, draft_body: "Hi Ann," });
    let counts = (await one<{ c: { drafts: number; sent: number } }>(member, "select public.outreach_unibox_counts($1) as c", [ws])).c;
    expect(counts).toMatchObject({ drafts: 1, sent: 0 });
    const k = key();
    expect(await err(member, "select public.send_outreach_email($1, $2, 'ann@smile.test', 'Next steps', 'Hi Ann,', $3, $4, $5)", [ws, mailbox, k, [file], draft])).toMatch(/^Only an Owner or Admin can send email/);
    const sent = (await one<{ r: { thread: string; message: string } }>(admin, "select public.send_outreach_email($1, $2, 'ann@smile.test', 'Next steps', 'Hi Ann,', $3, $4, $5) as r", [ws, mailbox, k, [file], draft])).r;
    expect(sent.thread).toBe(draft);
    // A double click: the same email.
    expect((await one<{ r: { message: string } }>(admin, "select public.send_outreach_email($1, $2, 'ann@smile.test', 'Next steps', 'Hi Ann,', $3, $4, $5) as r", [ws, mailbox, k, [file], draft])).r.message).toBe(sent.message);
    const m = await one(owner, "select kind, status, to_address, subject, body_text, contact_id, in_reply_to from public.outreach_messages where id = $1", [sent.message]);
    expect(m).toEqual({ kind: "new", status: "queued", to_address: "ann@smile.test", subject: "Next steps", body_text: "Hi Ann,\n\nAda", contact_id: ann, in_reply_to: null });
    expect(await one(owner, "select message_id from public.outreach_attachments where id = $1", [file])).toEqual({ message_id: sent.message });
    expect(await err(member, "select public.remove_outreach_attachment($1)", [file])).toBe("This file went with an email, so it stays.");
    counts = (await one<{ c: { drafts: number; sent: number } }>(member, "select public.outreach_unibox_counts($1) as c", [ws])).c;
    expect(counts).toMatchObject({ drafts: 0, sent: 1 });
    expect(await err(member, "select public.discard_outreach_new_draft($1)", [draft])).toBe("This email already went, so it stays.");
  });

  it("checks the mailbox, the address and the do-not-contact list", async () => {
    expect(await err(owner, "select public.send_outreach_email($1, $2, 'not an address', 'Hi', 'Hello', $3)", [ws, mailbox, key()])).toBe("Enter one email address to send to.");
    await svc("insert into public.suppressions (workspace_id, value, reason) values ($1, 'gone@x.test', 'asked')", [ws]);
    expect(await err(owner, "select public.send_outreach_email($1, $2, 'gone@x.test', 'Hi', 'Hello', $3)", [ws, mailbox, key()])).toBe("gone@x.test asked not to be emailed.");
    expect(await err(owner, "select public.send_outreach_email($1, $2, 'new@x.test', '', 'Hello', $3)", [ws, mailbox, key()])).toBe("Add a subject (under 400 characters).");
    const readOnly = (await svc<{ id: string }>("insert into public.outreach_mailboxes (workspace_id, provider, address, status, capabilities) values ($1, 'gmail', 'read@acme.test', 'active', array['read']) returning id", [ws]))[0]!.id;
    expect(await err(owner, "select public.send_outreach_email($1, $2, 'new@x.test', 'Hi', 'Hello', $3)", [ws, readOnly, key()])).toMatch(/can't send email/);
  });

  it("sends a Member's draft from the conversation as a new email, not a reply", async () => {
    const draft = (await one<{ id: string }>(member, "select public.save_outreach_new_draft($1, null, $2, 'cy@corp.test', 'Hello Cy', '') as id", [ws, mailbox])).id;
    const id = (await one<{ id: string }>(owner, "select public.send_outreach_reply($1, 'Hi Cy', $2) as id", [draft, key()])).id;
    expect(await one(owner, "select kind, subject from public.outreach_messages where id = $1", [id])).toEqual({ kind: "new", subject: "Hello Cy" });
    const gone = (await one<{ id: string }>(member, "select public.save_outreach_new_draft($1, null, $2, '', '', '') as id", [ws, mailbox])).id;
    await run(member, "select public.discard_outreach_new_draft($1)", [gone]);
    expect(await svc("select 1 from public.outreach_threads where id = $1", [gone])).toEqual([]);
  });
});

describe("replies and forwards", () => {
  it("replies with files from the composer", async () => {
    const file = (await one<{ id: string }>(member, "select public.add_outreach_attachment($1, $2, 'deck.txt', 'text/plain', $3) as id", [ws, thread, b64("deck")])).id;
    const id = (await one<{ id: string }>(owner, "select public.send_outreach_reply($1, 'See attached', $2, $3) as id", [thread, key(), [file]])).id;
    expect(await one(owner, "select kind, subject, in_reply_to from public.outreach_messages where id = $1", [id])).toEqual({ kind: "reply", subject: "Re: Pricing", in_reply_to: "<r1@smile.test>" });
    expect(await one(owner, "select count(*)::int as n from public.outreach_attachments where message_id = $1", [id])).toEqual({ n: 1 });
  });

  it("forwards a message with its files to a colleague, Owners and Admins only", async () => {
    const k = key();
    expect(await err(member, "select public.forward_outreach_message($1, 'boss@acme.test', 'FYI', $2)", [inbound, k])).toBe("Only an Owner or Admin can forward email.");
    const r = (await one<{ r: { thread: string; message: string } }>(owner, "select public.forward_outreach_message($1, 'boss@acme.test', 'FYI', $2) as r", [inbound, k])).r;
    const m = await one<{ kind: string; subject: string; body_text: string; to_address: string }>(owner, "select kind, subject, body_text, to_address from public.outreach_messages where id = $1", [r.message]);
    expect(m).toMatchObject({ kind: "forward", subject: "Fwd: Re: Pricing", to_address: "boss@acme.test" });
    expect(m.body_text).toMatch(/^FYI\n\n---------- Forwarded message ---------\nFrom: Ann Smith <ann@smile.test>\n/);
    expect(m.body_text).toContain("Tuesday works. The quote is attached.");
    expect(await run(owner, "select file_name, bytes from public.outreach_attachments where message_id = $1", [r.message])).toEqual([{ file_name: "quote.pdf", bytes: 5 }]);
    expect(await one(owner, "select started_here, counterpart from public.outreach_threads where id = $1", [r.thread])).toEqual({ started_here: true, counterpart: "boss@acme.test" });
  });
});
