// Reply labels act beyond Interested and Unsubscribe (supabase/migrations/20261227200200_reply_labels.sql, gap G23):
// Not interested stops the person, Wrong person stops them and makes a task to ask for the right contact (naming an
// address their reply points to), Not now stops them and makes a follow-up task in 60 days. A campaign's follow-on
// sequence for the label runs instead.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let ws: string;
let mailbox: string;
let n = 0;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await svc<T>(sql, params))[0]!;

/** A person mid-campaign with a reply in their conversation. */
async function conversation(reply: string, settings: Record<string, unknown> = {}) {
  n += 1;
  const contact = (await one<{ id: string }>("insert into public.contacts (workspace_id, full_name, email, kind, assignee) values ($1, $2, $3, 'business', $4) returning id", [ws, `Person ${n}`, `p${n}@smile.test`, owner])).id;
  const batch = (await one<{ id: string }>("insert into public.outreach_batches (workspace_id, name, steps, engine, settings, created_by) values ($1, 'Campaign', '[]', 'v2', $2::jsonb, $3) returning id", [ws, JSON.stringify(settings), owner])).id;
  const item = (await one<{ id: string }>("insert into public.outreach_items (workspace_id, batch_id, contact_id, email, status, steps_sent) values ($1, $2, $3, $4, 'emailed', 1) returning id", [ws, batch, contact, `p${n}@smile.test`])).id;
  const thread = (await one<{ id: string }>(
    "insert into public.outreach_threads (workspace_id, mailbox_id, contact_id, batch_id, item_id, subject, counterpart) values ($1, $2, $3, $4, $5, 'Quick question', $6) returning id",
    [ws, mailbox, contact, batch, item, `p${n}@smile.test`],
  )).id;
  await svc(
    "insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, batch_id, item_id, contact_id, direction, kind, status, from_address, body_text) values ($1, $2, $3, $4, $5, $6, 'in', 'reply', 'received', $7, $8)",
    [ws, mailbox, thread, batch, item, contact, `p${n}@smile.test`, reply],
  );
  return { contact, item, thread };
}

const label = (thread: string, l: string) => svc("select public.apply_outreach_label($1, $2, 'ai')", [thread, l]);
const item = (id: string) => one<{ status: string; outcome: string | null }>("select status, outcome from public.outreach_items where id = $1", [id]);
const tasks = (contact: string) =>
  svc<{ title: string; notes: string; days: number; assignee: string; source: string }>(
    "select title, notes, round(extract(epoch from due_at - now()) / 86400)::int as days, assignee, source from public.tasks where contact_id = $1",
    [contact],
  );

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@acme.test");
  ws = (await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Acme', 'acme') as id")).rows))[0]!.id;
  mailbox = (await one<{ id: string }>("insert into public.outreach_mailboxes (workspace_id, provider, address, status, capabilities) values ($1, 'gmail', 'ada@acme.test', 'active', array['send', 'read']) returning id", [ws])).id;
});

describe("reply labels", () => {
  it("Not interested stops the person and notes it on their timeline, without marking them Not a fit", async () => {
    const c = await conversation("No thanks, not for us.");
    await label(c.thread, "not_interested");
    expect(await item(c.item)).toEqual({ status: "stopped", outcome: "not_interested" });
    expect(await svc("select title from public.activities where contact_id = $1 and kind = 'outreach.not_interested'", [c.contact])).toEqual([{ title: "Not interested in your outreach" }]);
    expect((await one<{ lead_status: string }>("select lead_status from public.contacts where id = $1", [c.contact])).lead_status).not.toBe("not_a_fit");
    expect(await tasks(c.contact)).toEqual([]);
  });

  it("Wrong person stops them and makes a task to ask who to talk to, naming the address they gave", async () => {
    const c = await conversation("I'm not the right person. Try jane.doe@smile.test, she runs purchasing.");
    await label(c.thread, "wrong_person");
    expect(await item(c.item)).toEqual({ status: "stopped", outcome: "wrong_person" });
    const t = await tasks(c.contact);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ title: `Ask Person ${n} who to talk to instead`, days: 1, assignee: owner, source: "outreach" });
    expect(t[0]!.notes).toContain("jane.doe@smile.test");
    // The same label again makes no second task.
    await label(c.thread, "question");
    await label(c.thread, "wrong_person");
    expect(await tasks(c.contact)).toHaveLength(1);
  });

  it("Not now stops them and makes a follow-up task in 60 days", async () => {
    const c = await conversation("Not now, maybe next quarter.");
    await label(c.thread, "not_now");
    expect(await item(c.item)).toEqual({ status: "stopped", outcome: "not_now" });
    expect(await tasks(c.contact)).toMatchObject([{ title: `Follow up with Person ${n}`, days: 60 }]);
  });

  it("a follow-on sequence for the label runs instead", async () => {
    const c = await conversation("Not now.", { subsequences: [{ label: "not_now", steps: [{ body: "Checking back in.", delay_days: 30 }] }] });
    await label(c.thread, "not_now");
    expect((await item(c.item)).status).toBe("emailed");
    expect((await one<{ sub_label: string }>("select sub_label from public.outreach_items where id = $1", [c.item])).sub_label).toBe("not_now");
    expect(await tasks(c.contact)).toEqual([]);
  });
});
