// Outreach sequences (supabase/migrations/20261130130000_outreach_sequences.sql):
// the schedule, what the owner's approval covers, automatic and manual stops,
// results per step, and the worker sending a sequence from a fake mailbox.
// Nothing here reaches a real mailbox or provider.
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { seal } from "../apps/worker/src/secrets";
import { runOwnMailbox, type OpenOutreachDeps } from "../apps/worker/src/tasks/openoutreach-sync";
import type { MailProvider, OutgoingMail, ThreadMessage } from "../apps/worker/src/tasks/own-mailbox";

const quiet = createLog({ level: "error", write: () => {} });
const KEY = randomBytes(32);
const UNSUB = { secret: "u".repeat(40), appUrl: "https://climbos.app" };
// A Wednesday, 10:00 UTC: inside the sending window.
const WEDNESDAY = new Date("2026-12-02T10:00:00Z");

let db: PGlite;
let owner: string;
let editor: string;
let viewer: string;
let ws: string;
let list: string;
let company: string;

const svc = { role: "service_role" as const };
const run = <T = Record<string, unknown>>(who: { userId?: string; role?: "service_role" }, sql: string, args: unknown[] = []) =>
  as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const one = async <T = Record<string, unknown>>(who: { userId?: string; role?: "service_role" }, sql: string, args: unknown[] = []) =>
  (await run<T>(who, sql, args))[0] as T;
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));

const SEQUENCE = [
  { subject: "Quick question for {{company|your team}}", body: "Hi {{first_name|there}},\n\nWe help clinics like yours fill gaps in the diary." },
  { body: "Hi {{first_name|there}}, just checking this reached you.", delay_days: 3 },
  { subject: "One idea for {{company|your team}}", body: "Last note from me, {{first_name|there}}.", delay_days: 2, business_days: false },
];

async function person(email: string, extra: Record<string, unknown> = {}) {
  const cols = { workspace_id: ws, company_id: company, full_name: "Ann Smith", first_name: email.slice(0, 3), email, email_status: "valid", kind: "business", ...extra };
  const keys = Object.keys(cols);
  return (
    await one<{ id: string }>(svc, `insert into public.contacts (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, Object.values(cols))
  ).id;
}

async function ready() {
  await run({ userId: owner }, "insert into public.outreach_settings (workspace_id, daily_limit) values ($1, 10)", [ws]);
  await run(svc, "update public.business_profiles set sender_name = 'Ann at Acme', postal_address = '1 High Street, Leeds LS1 1AA' where workspace_id = $1", [ws]);
  await run({ userId: owner }, "select public.save_outreach_mailbox($1, 'gmail', 'ann@acme.co.uk', '{}', $2)", [ws, seal("refresh-token", KEY)]);
}

async function draft(steps: unknown = SEQUENCE) {
  const id = (await one<{ id: string }>({ userId: editor }, "select public.create_outreach_batch($1, 'Leeds dentists', $2) as id", [ws, list])).id;
  // These tests cover the legacy engine (batches made before 20261130260000_outreach_engine.sql, and managed sending).
  await db.query("update public.outreach_batches set engine = 'legacy' where id = $1", [id]);
  await run({ userId: editor }, "update public.outreach_batches set steps = $2::jsonb where id = $1", [id, JSON.stringify(steps)]);
  return id;
}

async function approved(steps: unknown = SEQUENCE) {
  await ready();
  const id = await draft(steps);
  const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [id])).id;
  await run({ userId: owner }, "select public.decide_approval($1, true)", [appr]);
  return id;
}

type Item = { id: string; email: string; status: string; outcome: string | null; contact_id: string; steps_sent: number; next_send_at: string | null; thread_ref: string | null; message_ids: string[]; extra_threads: { message_id: string; thread_ref: string | null }[] };
const items = (id: string) => run<Item>(svc, "select * from public.outreach_items where batch_id = $1 order by email", [id]);
const item = async (id: string) => (await one<Item>(svc, "select * from public.outreach_items where id = $1", [id]));

/** Puts everyone in the batch part-way through: first email sent, the next one due later. */
const emailAll = (id: string) =>
  run(svc, "update public.outreach_items set status = 'emailed', steps_sent = 1, emailed_at = now(), pushed_at = now(), next_send_at = now() + interval '3 days' where batch_id = $1", [id]);

beforeEach(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@example.com");
  editor = await createUser(db, "editor@example.com");
  viewer = await createUser(db, "viewer@example.com");
  ws = (await one<{ id: string }>({ userId: owner }, "select public.create_workspace('Acme', 'acme') as id")).id;
  await run(svc, "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'viewer')", [ws, editor, viewer]);
  company = (await one<{ id: string }>({ userId: editor }, "insert into public.companies (workspace_id, name, website, city) values ($1, 'Smile Dental', 'https://smile.co.uk', 'Leeds') returning id", [ws])).id;
  list = (await one<{ id: string }>({ userId: editor }, "insert into public.lead_lists (workspace_id, name, kind) values ($1, 'Dentists', 'static') returning id", [ws])).id;
  await run({ userId: editor }, "insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $3)", [list, company, ws]);
  for (const e of ["ann@smile.co.uk", "bob@smile.co.uk"]) await person(e);
});

// ---------------------------------------------------------------------------
// Schedule and step rules
// ---------------------------------------------------------------------------

describe("schedule", () => {
  const next = async (from: string, steps: unknown, sent: number) =>
    (await one<{ at: string }>(svc, "select to_char(public.outreach_next_send_at($1::timestamptz, $2::jsonb, $3) at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI') as at", [from, JSON.stringify(steps), sent])).at;

  it("waits working days by default, calendar days when asked, and five working days after the last step", async () => {
    // Wednesday + 3 working days is Monday; + 3 calendar days is Saturday (the worker then waits for Monday's window).
    expect(await next("2026-12-02T10:00:00Z", SEQUENCE, 1)).toBe("2026-12-07T10:00");
    expect(await next("2026-12-02T10:00:00Z", [SEQUENCE[0], { ...SEQUENCE[1], business_days: false }], 1)).toBe("2026-12-05T10:00");
    expect(await next("2026-12-04T10:00:00Z", SEQUENCE, 2)).toBe("2026-12-06T10:00"); // step 3: 2 calendar days
    expect(await next("2026-12-02T10:00:00Z", SEQUENCE, 3)).toBe("2026-12-09T10:00"); // after the last: 5 working days
  });

  it("checks steps like the app does: five at most, one-line subjects, a wait of 1 to 30 days", async () => {
    const problem = async (steps: unknown) => (await one<{ p: string | null }>(svc, "select public.outreach_steps_problem($1::jsonb) as p", [JSON.stringify(steps)])).p;
    const f = { body: "again", delay_days: 2 };
    expect(await problem([SEQUENCE[0], f, f, f, f])).toBeNull();
    expect(await problem([SEQUENCE[0], f, f, f, f, f])).toMatch(/four follow-ups/);
    expect(await problem([SEQUENCE[0], { ...f, subject: "a\nb" }])).toMatch(/one line/);
    expect(await problem([SEQUENCE[0], { ...f, delay_days: 31 }])).toMatch(/1 to 30 days/);
    expect(await problem([SEQUENCE[0], { ...f, business_days: "yes" }])).toMatch(/not valid/);
    expect(await problem(SEQUENCE)).toBeNull();
    // The table takes five steps.
    await ready();
    const id = await draft([SEQUENCE[0], f, f, f, f]);
    expect((await one<{ n: number }>(svc, "select jsonb_array_length(steps) as n from public.outreach_batches where id = $1", [id])).n).toBe(5);
  });

  it("schedules a send a person confirmed by the step's own wait", async () => {
    const id = await approved();
    const [a] = await items(id);
    await run(svc, "update public.outreach_items set status = 'emailed', steps_sent = 1, send_token = gen_random_uuid(), send_step = 1, send_started_at = '2026-12-02T10:00:00Z' where id = $1", [a!.id]);
    await run({ userId: editor }, "select public.resolve_outreach_send($1, true)", [a!.id]);
    // Step 2 went out; step 3 waits 2 calendar days.
    expect(await one(svc, "select steps_sent, to_char(next_send_at at time zone 'UTC', 'YYYY-MM-DD') as d from public.outreach_items where id = $1", [a!.id])).toEqual({ steps_sent: 2, d: "2026-12-04" });
  });
});

// ---------------------------------------------------------------------------
// Approval
// ---------------------------------------------------------------------------

describe("approval", () => {
  it("covers every step's subject, wait and text, once for the whole sequence", async () => {
    await ready();
    const id = await draft();
    const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [id])).id;
    const a = await one<{ payload: { steps: unknown[] }; summary: string }>(svc, "select payload, summary from public.approvals where id = $1", [appr]);
    expect(a.payload.steps).toEqual(SEQUENCE);
    expect(a.summary).toMatch(/3 emails each at most/);

    // Changing a follow-up's wait type while the request waits withdraws it.
    const changed = [SEQUENCE[0], SEQUENCE[1], { ...SEQUENCE[2], business_days: true }];
    await run({ userId: editor }, "update public.outreach_batches set steps = $2::jsonb where id = $1", [id, JSON.stringify(changed)]);
    expect(await one(svc, "select status from public.approvals where id = $1", [appr])).toEqual({ status: "expired" });
    expect(await one(svc, "select status from public.outreach_batches where id = $1", [id])).toEqual({ status: "draft" });

    // Approved once, the sequence can't change: no follow-up can be added or edited.
    const appr2 = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [id])).id;
    await expect(run({ userId: editor }, "select public.decide_approval($1, true)", [appr2])).rejects.toThrow(/Only an Owner or Admin can approve/);
    await run({ userId: owner }, "select public.decide_approval($1, true)", [appr2]);
    expect(await one<{ ok: boolean }>(svc, "select public.outreach_approval_matches($1) as ok", [id])).toEqual({ ok: true });
    await expect(
      run(svc, "update public.outreach_batches set steps = steps || $2::jsonb where id = $1", [id, JSON.stringify([{ body: "One more", delay_days: 5 }])]),
    ).rejects.toThrow(/was approved/);
  });
});

// ---------------------------------------------------------------------------
// Stops
// ---------------------------------------------------------------------------

describe("stops", () => {
  const stopped = async (id: string) => Object.fromEntries((await items(id)).map((i) => [i.email, [i.status, i.outcome]]));

  it("stops people part-way through when they unsubscribe, are suppressed, or their address is marked invalid", async () => {
    const id = await approved();
    await emailAll(id);
    const [a, b] = await items(id);
    await run(svc, "update public.contacts set unsubscribed_at = now() where id = $1", [a!.contact_id]);
    expect(await stopped(id)).toMatchObject({ "ann@smile.co.uk": ["stopped", "unsubscribed"], "bob@smile.co.uk": ["emailed", null] });
    expect(await one(svc, "select outreach_status from public.contacts where id = $1", [a!.contact_id])).toEqual({ outreach_status: "stopped" });
    expect(await run(svc, "select kind, details ->> 'outcome' as outcome from public.activities where contact_id = $1 and kind = 'outreach.stopped'", [a!.contact_id])).toEqual([
      { kind: "outreach.stopped", outcome: "unsubscribed" },
    ]);
    expect((await item(b!.id)).next_send_at).not.toBeNull();

    // A domain on the do-not-contact list stops everyone there.
    await run(svc, "insert into public.suppressions (workspace_id, value, reason) values ($1, 'smile.co.uk', 'asked')", [ws]);
    expect(await stopped(id)).toMatchObject({ "bob@smile.co.uk": ["stopped", "suppressed"] });
    expect((await item(b!.id)).next_send_at).toBeNull();
  });

  it("stops on withdrawn consent, a changed or invalid address, or a contact that isn't a business any more", async () => {
    for (const e of ["cy@smile.co.uk", "dee@smile.co.uk"]) await person(e);
    const id = await approved();
    await emailAll(id);
    const byEmail = Object.fromEntries((await items(id)).map((i) => [i.email, i]));
    await run({ userId: editor }, "select public.set_contact_consent($1, 'none', 'They asked us not to email them')", [byEmail["ann@smile.co.uk"]!.contact_id]);
    await run(svc, "update public.contacts set email = 'bob@newjob.co.uk' where id = $1", [byEmail["bob@smile.co.uk"]!.contact_id]);
    await run(svc, "update public.contacts set email_status = 'invalid' where id = $1", [byEmail["cy@smile.co.uk"]!.contact_id]);
    await run(svc, "update public.contacts set kind = 'consumer' where id = $1", [byEmail["dee@smile.co.uk"]!.contact_id]);
    expect(await stopped(id)).toEqual({
      "ann@smile.co.uk": ["stopped", "consent_withdrawn"],
      "bob@smile.co.uk": ["stopped", "email_changed"],
      "cy@smile.co.uk": ["stopped", "email_invalid"],
      "dee@smile.co.uk": ["stopped", "not_business"],
    });
  });

  it("skips people not emailed yet, and leaves drafts and finished people alone", async () => {
    const id = await approved();
    const [a, b] = await items(id);
    await run(svc, "update public.outreach_items set status = 'replied', steps_sent = 1 where id = $1", [b!.id]);
    await run(svc, "insert into public.outreach_platform_suppressions (value, reason) values ('smile.co.uk', 'test')");
    expect(await stopped(id)).toEqual({ "ann@smile.co.uk": ["skipped", "suppressed"], "bob@smile.co.uk": ["replied", null] });
    expect(a).toBeDefined();

    // A draft batch keeps its people until it is sent for approval (which drops them then).
    await run(svc, "delete from public.outreach_platform_suppressions");
    await person("eve@smile.co.uk");
    const other = (await one<{ id: string }>({ userId: editor }, "select public.create_outreach_batch($1, 'Second', $2) as id", [ws, list])).id;
    // These tests cover the legacy engine (batches made before 20261130260000_outreach_engine.sql, and managed sending).
    await db.query("update public.outreach_batches set engine = 'legacy' where id = $1", [other]);
    const before = await items(other);
    await run(svc, "update public.contacts set email_status = 'invalid' where email = 'eve@smile.co.uk'");
    expect(await items(other)).toEqual(before);
  });

  it("lets owners and editors stop one person by hand", async () => {
    const id = await approved();
    await emailAll(id);
    const [a, b] = await items(id);
    // No viewers any more: someone off the team can't stop it.
    const outsider = await createUser(db, "outsider@example.com");
    await expect(run({ userId: outsider }, "select public.stop_outreach_item($1)", [a!.id])).rejects.toThrow(/Only owners and editors|not found/i);
    await run({ userId: editor }, "select public.stop_outreach_item($1)", [a!.id]);
    expect(await item(a!.id)).toMatchObject({ status: "stopped", outcome: "stopped_manually", next_send_at: null });
    // Stopping again changes nothing; the others carry on.
    await run({ userId: editor }, "select public.stop_outreach_item($1)", [a!.id]);
    expect((await item(b!.id)).status).toBe("emailed");
    expect(await run(svc, "select action from public.audit_log where target_id = $1 and action = 'outreach.person_stopped'", [a!.id])).toHaveLength(1);

    // Draft batches: remove the person instead.
    await person("fay@smile.co.uk");
    const other = await draft();
    const [d] = await items(other);
    await expect(run({ userId: editor }, "select public.stop_outreach_item($1)", [d!.id])).rejects.toThrow(/remove the person/);
  });

  it("counts results per step", async () => {
    for (const e of ["cy@smile.co.uk", "dee@smile.co.uk"]) await person(e);
    const id = await approved();
    const byEmail = Object.fromEntries((await items(id)).map((i) => [i.email, i.id]));
    const set = (email: string, status: string, sent: number) => run(svc, "update public.outreach_items set status = $2, steps_sent = $3 where id = $1", [byEmail[email], status, sent]);
    await set("ann@smile.co.uk", "replied", 1);
    await set("bob@smile.co.uk", "emailed", 2);
    await set("cy@smile.co.uk", "bounced", 2);
    // dee is still waiting for the first email.
    const stats = await one<{ s: Record<string, number>[] }>({ userId: viewer }, "select public.outreach_step_stats($1) as s", [id]);
    expect(stats.s).toEqual([
      { step: 1, sent: 3, waiting: 1, replied: 1, bounced: 0, opted_out: 0, stopped: 0, finished: 0 },
      { step: 2, sent: 2, waiting: 0, replied: 0, bounced: 1, opted_out: 0, stopped: 0, finished: 0 },
      { step: 3, sent: 0, waiting: 1, replied: 0, bounced: 0, opted_out: 0, stopped: 0, finished: 0 },
    ]);
    // Members of other workspaces see nothing.
    const stranger = await createUser(db, "stranger@example.com");
    expect((await one<{ s: unknown[] }>({ userId: stranger }, "select public.outreach_step_stats($1) as s", [id])).s).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Worker: a sequence from a fake mailbox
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

const deps = (mb: ReturnType<typeof fakeMailbox>, extra: Partial<OpenOutreachDeps> = {}): OpenOutreachDeps => ({
  db: workerDb(),
  connectionsKey: KEY.toString("base64"),
  unsubscribe: UNSUB,
  now: () => WEDNESDAY,
  mailbox: () => mb.provider,
  refresh: async () => ({ accessToken: "access" }),
  ...extra,
});
const send = (mb: ReturnType<typeof fakeMailbox>, extra: Partial<OpenOutreachDeps> = {}) => runOwnMailbox(deps(mb, extra), ws, quiet);
const due = (itemId: string) => run(svc, "update public.outreach_items set next_send_at = now() - interval '1 minute', checked_at = null where id = $1", [itemId]);

describe("worker", () => {
  it("sends each step from the same mailbox: follow-ups as replies in the thread, a new subject in its own thread", async () => {
    const id = await approved();
    const mb = fakeMailbox();
    await send(mb);
    const [a] = (await items(id)).filter((i) => i.status === "emailed");
    expect(a).toMatchObject({ steps_sent: 1, thread_ref: "thread-1" });
    // The opener's next step waits 3 working days: Wednesday → Monday.
    expect(new Date(a!.next_send_at!).toISOString()).toBe("2026-12-07T10:00:00.000Z");
    const first = mb.sent.find((s) => s.mail.to === a!.email)!.mail;

    // Step 2: "Re: <first subject>", in the first email's thread, replying to it.
    await due(a!.id);
    await send(mb);
    const second = mb.sent.filter((s) => s.mail.to === a!.email)[1]!;
    expect(second.threadRef).toBe("thread-1");
    expect(second.mail).toMatchObject({ subject: "Re: Quick question for Smile Dental", references: [first.messageId] });
    expect(second.mail.body).toMatch(/Not interested\? Unsubscribe here/);
    expect(second.mail.unsubscribeUrl).toMatch(/^https:\/\/climbos\.app\/u\//);
    const afterTwo = await item(a!.id);
    expect(afterTwo.steps_sent).toBe(2);
    // Step 3 waits 2 calendar days.
    expect(new Date(afterTwo.next_send_at!).toISOString()).toBe("2026-12-04T10:00:00.000Z");

    // Step 3 has its own subject: a new thread from the same mailbox, kept for reply checks.
    await due(a!.id);
    await send(mb);
    const third = mb.sent.filter((s) => s.mail.to === a!.email)[2]!;
    expect(third.threadRef).toBeNull();
    expect(third.mail).toMatchObject({ subject: "One idea for Smile Dental", references: [], fromAddress: "ann@acme.co.uk" });
    const afterThree = await item(a!.id);
    expect(afterThree).toMatchObject({ steps_sent: 3, thread_ref: "thread-1" });
    expect(afterThree.extra_threads).toEqual([{ message_id: third.mail.messageId, thread_ref: expect.stringMatching(/^thread-/) }]);

    // A reply in that new thread stops the sequence like any other.
    mb.threads.set(afterThree.extra_threads[0]!.thread_ref!, [
      { from: "Ann <ann@acme.co.uk>", date: null },
      { from: "Ann Smith <ann@smile.co.uk>", date: "2026-12-04T12:00:00Z", subject: "Re: One idea" },
    ]);
    await due(a!.id);
    const toAnn = () => mb.sent.filter((s) => s.mail.to === a!.email).length;
    const before = toAnn();
    await send(mb);
    expect(await item(a!.id)).toMatchObject({ status: "replied" });
    expect(toAnn()).toBe(before);
  });

  it("sends follow-ups only inside the sending window, and not to anyone stopped", async () => {
    const id = await approved();
    const mb = fakeMailbox();
    // The day's allowance is spread over the window: one first email a run here.
    await send(mb);
    await send(mb);
    const emailed = (await items(id)).filter((i) => i.status === "emailed");
    expect(emailed).toHaveLength(2);
    for (const i of emailed) await due(i.id);

    // Saturday and evenings: nothing goes out.
    await send(mb, { now: () => new Date("2026-12-05T10:00:00Z") });
    await send(mb, { now: () => new Date("2026-12-02T19:30:00Z") });
    expect(mb.sent).toHaveLength(2);

    // One person stopped by hand, the other's consent withdrawn: no follow-up for either.
    await run({ userId: editor }, "select public.stop_outreach_item($1)", [emailed[0]!.id]);
    await run({ userId: editor }, "select public.set_contact_consent($1, 'none', 'Objected by phone')", [emailed[1]!.contact_id]);
    await send(mb);
    expect(mb.sent).toHaveLength(2);
    expect((await items(id)).map((i) => i.outcome).sort()).toEqual(["consent_withdrawn", "stopped_manually"]);
  });

  it("catches a stop the triggers missed before sending a follow-up", async () => {
    const id = await approved();
    const mb = fakeMailbox();
    await send(mb);
    const [a] = (await items(id)).filter((i) => i.status === "emailed");
    // Written around the triggers (as a bulk repair would): the worker still stops them.
    await db.exec("alter table public.contacts disable trigger contacts_outreach_stop");
    await run(svc, "update public.contacts set unsubscribed_at = now() where id = $1", [a!.contact_id]);
    await db.exec("alter table public.contacts enable trigger contacts_outreach_stop");
    expect((await item(a!.id)).status).toBe("emailed");
    await due(a!.id);
    await send(mb);
    expect(mb.sent.filter((s) => s.mail.to === a!.email)).toHaveLength(1);
    expect(await item(a!.id)).toMatchObject({ status: "stopped", outcome: "unsubscribed" });
  });
});
