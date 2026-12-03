// The outreach engine end to end on PGlite, with fake Gmail and Graph
// mailboxes: connect many mailboxes, campaigns with variants, approval,
// exactly-once sending with rotation and spacing, replies (labels, drafts,
// the pipeline, the Unibox reply), opt-outs, bounces, company stops, warm-up
// behind its switch, placement tests, domain checks, analytics, RLS and job kinds.
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { seal } from "../apps/worker/src/secrets";
import { clearTokenCache, type EngineDeps } from "../apps/worker/src/outreach/deps";
import { runOutreachHealth, runOutreachTick, sendNext } from "../apps/worker/src/outreach/engine";
import { syncMailbox } from "../apps/worker/src/outreach/inbound";
import { buildMime } from "../apps/worker/src/outreach/mime";
import type { MailClient, MessageRef, SentRef } from "../apps/worker/src/outreach/providers";
import { checkSeedWarmup, runWarmupTick, sendWarmup } from "../apps/worker/src/outreach/warmup";
import { checkPlacementTests, checkWorkspaceDomains, sendPlacementTest } from "../apps/worker/src/outreach/deliverability";
import { personalise } from "../apps/worker/src/tasks/outreach";
import { ProviderError, RejectedError } from "../apps/worker/src/tasks/own-mailbox";
import type { OutreachAi } from "../apps/worker/src/outreach/ai";

const KEY = randomBytes(32);
const UNSUB = { secret: "u".repeat(40), appUrl: "https://climbos.app" };
const svc = { role: "service_role" as const };

let db: PGlite;
let owner: string;
let editor: string;
let viewer: string;
let stranger: string;
let ws: string;
let company: string;
let list: string;

const run = <T = Record<string, unknown>>(who: { userId?: string; role?: "service_role" }, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const one = async <T = Record<string, unknown>>(who: { userId?: string; role?: "service_role" }, sql: string, args: unknown[] = []) => (await run<T>(who, sql, args))[0] as T;
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));

// ---------------------------------------------------------------------------
// A fake mail world: every fake mailbox can send to the others.
// ---------------------------------------------------------------------------

type Stored = { id: string; threadId: string; raw: Buffer; folder: MessageRef["folder"]; rfc: string; to: string; from: string };

class FakeWorld {
  boxes = new Map<string, Stored[]>();
  sent: { from: string; raw: string; threadId: string | null; to: string; assigned?: string }[] = [];
  modified: { address: string; id: string; change: Record<string, boolean | undefined> }[] = [];
  fail: ((raw: string) => Error | null) | null = null;
  spamFor = new Set<string>();
  n = 0;

  deliver(to: string, raw: Buffer, threadId: string | null, from: string): Stored {
    this.n += 1;
    const rfc = /^Message-ID:\s*(<[^>]+>)/im.exec(raw.toString("utf8"))?.[1] ?? `<x${this.n}@fake>`;
    const s: Stored = { id: `m${this.n}`, threadId: threadId ?? `t${this.n}`, raw, folder: this.spamFor.has(to) ? "spam" : "inbox", rfc, to, from };
    if (!this.boxes.has(to)) this.boxes.set(to, []);
    this.boxes.get(to)!.push(s);
    return s;
  }

  /** Someone outside replies (or a mail server bounces). */
  async receive(to: string, mail: { from: string; fromName?: string; subject: string; text: string; inReplyTo?: string; headers?: Record<string, string>; threadId?: string }) {
    const raw = await buildMime({ fromName: mail.fromName ?? "", fromAddress: mail.from, to, subject: mail.subject, text: mail.text, messageId: `<r${++this.n}@${mail.from.split("@")[1]}>`, inReplyTo: mail.inReplyTo ?? null, references: mail.inReplyTo ? [mail.inReplyTo] : [], headers: mail.headers });
    return this.deliver(to, raw, mail.threadId ?? null, mail.from);
  }

  client(provider: "gmail" | "outlook" | "yahoo", address: string): MailClient {
    const world = this;
    return {
      provider,
      address,
      async send(raw, opts): Promise<SentRef> {
        const text = raw.toString("utf8");
        const err = world.fail?.(text);
        if (err) throw err;
        const to = /^To:\s*(.+)$/im.exec(text)?.[1]?.trim().toLowerCase() ?? "";
        const own = `${provider}-${++world.n}`;
        const thread = opts.threadId ?? `thread-${world.n}`;
        world.sent.push({ from: address, raw: text, threadId: opts.threadId ?? null, to, assigned: thread });
        if (world.boxes.has(to) || to.endsWith("@seed.example")) world.deliver(to, raw, null, address);
        return { providerMessageId: own, providerThreadId: provider === "outlook" ? `conv-${thread}` : thread, rfcMessageId: opts.rfcMessageId };
      },
      async changes(cursor) {
        const box = world.boxes.get(address) ?? [];
        const from = cursor ? Number(cursor) : box.length;
        return { refs: box.slice(from).map((s) => ({ providerMessageId: s.id, providerThreadId: s.threadId, folder: s.folder })), cursor: String(box.length) };
      },
      async fetchRaw(id) {
        return (world.boxes.get(address) ?? []).find((s) => s.id === id)?.raw ?? null;
      },
      async findByRfcId(rfc) {
        const s = (world.boxes.get(address) ?? []).find((x) => x.rfc === rfc);
        return s ? { providerMessageId: s.id, providerThreadId: s.threadId, folder: s.folder } : null;
      },
      async modify(id, change) {
        world.modified.push({ address, id, change });
        const s = (world.boxes.get(address) ?? []).find((x) => x.id === id);
        if (s && change.toInbox) s.folder = "inbox";
      },
    };
  }
}

let world: FakeWorld;
const labels: string[] = [];
const fakeAi: OutreachAi = {
  async label({ reply }) {
    const l = /pricing|call|demo/i.test(reply) ? "interested" : /later|next quarter/i.test(reply) ? "not_now" : "question";
    labels.push(l);
    return { ok: true, value: l };
  },
  async draft() {
    return { ok: true, value: "Hi Ann, thanks for getting back to me. Would Tuesday at 10 or Wednesday at 2 work for a short call?" };
  },
  async firstLine({ facts }) {
    return { ok: true, value: `I saw ${facts.company} has opened a second clinic in ${facts.city}.` };
  },
};

const enqueued: { task: string; payload: Record<string, unknown>; queue: string; jobKey: string }[] = [];
const deps = (extra: Partial<EngineDeps> = {}): EngineDeps => ({
  db: workerDb(),
  connectionsKey: KEY.toString("base64"),
  unsubscribe: UNSUB,
  tracking: null,
  refresh: async () => ({ accessToken: "access" }),
  client: (m) => world.client(m.provider, m.address),
  seedClient: (s) => world.client(s.provider, s.address),
  verify: async (email) => (email.startsWith("risky") ? "risky" : email.startsWith("bad") ? "invalid" : "valid"),
  mx: async (domain) => (domain.endsWith("outlookco.example") ? ["x.mail.protection.outlook.com"] : ["aspmx.l.google.com"]),
  ai: fakeAi,
  rand: () => 0.5,
  enqueue: async (task, payload, o) => {
    enqueued.push({ task, payload, queue: o.queue, jobKey: o.jobKey });
  },
  ...extra,
});

async function person(email: string, extra: Record<string, unknown> = {}, companyId = company) {
  const cols = { workspace_id: ws, company_id: companyId, full_name: `${email.split("@")[0]} Smith`, first_name: email.split("@")[0], email, email_status: "valid", kind: "business", ...extra };
  const keys = Object.keys(cols);
  return (await one<{ id: string }>(svc, `insert into public.contacts (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, Object.values(cols))).id;
}

/** A mailbox that can send at any hour (tests run whenever CI does). */
async function connect(provider: "gmail" | "outlook", address: string, scopes = provider === "gmail" ? ["https://www.googleapis.com/auth/gmail.modify"] : ["https://graph.microsoft.com/Mail.ReadWrite", "https://graph.microsoft.com/Mail.Send"], workspace = ws, who = owner) {
  await run({ userId: who }, "select public.save_outreach_mailbox($1, $2, $3, $4, $5)", [workspace, provider, address, scopes, seal("refresh", KEY)]);
  const id = (await one<{ id: string }>(svc, "select id from public.outreach_mailboxes where workspace_id = $1 and address = $2", [workspace, address])).id;
  await run({ userId: who }, "select public.update_outreach_mailbox($1, $2::jsonb)", [id, JSON.stringify({ send_days: [1, 2, 3, 4, 5, 6, 7], send_start_minute: 0, send_end_minute: 1440, min_gap_minutes: 1, random_gap_minutes: 0 })]);
  world.boxes.set(address, world.boxes.get(address) ?? []);
  // The first sync sets the mailbox's cursor: mail from before it is never read.
  await syncMailbox(deps(), id);
  return id;
}

const ALWAYS = { schedule: { days: [1, 2, 3, 4, 5, 6, 7], start_minute: 0, end_minute: 1440 } };
const STEPS = [
  { subject: "Quick question for {{company|your team}}", body: "Hi {{first_name|there}},\n\nWe help clinics like yours fill gaps in the diary.", variants: [{ key: "B", subject: "{{company}}: a fuller diary", body: "Hello {{first_name|there}}, a different opener." }] },
  { body: "Hi {{first_name|there}}, just checking this reached you.", delay_days: 3 },
];

async function campaign(name = "Leeds dentists", settings: Record<string, unknown> = ALWAYS, steps: unknown = STEPS) {
  const id = (await one<{ id: string }>({ userId: editor }, "select public.create_outreach_campaign($1, $2) as id", [ws, name])).id;
  await run({ userId: editor }, "update public.outreach_batches set steps = $2::jsonb, settings = $3::jsonb where id = $1", [id, JSON.stringify(steps), JSON.stringify(settings)]);
  return id;
}

async function approve(batch: string) {
  const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [batch])).id;
  await run({ userId: owner }, "select public.decide_approval($1, true)", [appr]);
  return appr;
}

const due = (mailbox: string) => run(svc, "update public.outreach_mailboxes set next_send_at = null where id = $1", [mailbox]);
type Item = { id: string; email: string; status: string; outcome: string | null; steps_sent: number; mailbox_id: string | null; variants: string[]; next_send_at: string | null; send_token: string | null };
const items = (b: string) => run<Item>(svc, "select * from public.outreach_items where batch_id = $1 order by email", [b]);

beforeEach(async () => {
  clearTokenCache();
  world = new FakeWorld();
  labels.length = 0;
  enqueued.length = 0;
  db = await freshDatabase();
  owner = await createUser(db, "owner@example.com");
  editor = await createUser(db, "editor@example.com");
  viewer = await createUser(db, "viewer@example.com");
  stranger = await createUser(db, "stranger@example.com");
  ws = (await one<{ id: string }>({ userId: owner }, "select public.create_workspace('Acme', 'acme') as id")).id;
  await run(svc, "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'viewer')", [ws, editor, viewer]);
  await run(svc, "update public.business_profiles set sender_name = 'Ann at Acme', postal_address = '1 High Street, Leeds LS1 1AA' where workspace_id = $1", [ws]);
  company = (await one<{ id: string }>({ userId: editor }, "insert into public.companies (workspace_id, name, website, city, domain) values ($1, 'Smile Dental', 'https://smile.co.uk', 'Leeds', 'smile.co.uk') returning id", [ws])).id;
  list = (await one<{ id: string }>({ userId: editor }, "insert into public.lead_lists (workspace_id, name, kind) values ($1, 'Dentists', 'static') returning id", [ws])).id;
  await run({ userId: editor }, "insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $3)", [list, company, ws]);
});

// ---------------------------------------------------------------------------

describe("mailboxes", () => {
  it("connects many mailboxes, reads what each sign-in allows, and keeps them to members", async () => {
    const a = await connect("gmail", "ann@acme.co.uk");
    const b = await connect("outlook", "ann@acme-mail.co.uk");
    await run({ userId: owner }, "select public.save_outreach_mailbox($1, 'gmail', 'old@acme.co.uk', $2, $3)", [ws, ["https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/gmail.metadata"], seal("r", KEY)]);
    const rows = await run<{ address: string; capabilities: string[]; daily_limit: number }>({ userId: viewer }, "select address, capabilities, daily_limit from public.outreach_mailboxes order by address");
    expect(rows).toEqual([
      { address: "ann@acme-mail.co.uk", capabilities: ["send", "read", "modify"], daily_limit: 30 },
      { address: "ann@acme.co.uk", capabilities: ["send", "read", "modify"], daily_limit: 30 },
      { address: "old@acme.co.uk", capabilities: ["send"], daily_limit: 30 },
    ]);
    expect(await run({ userId: stranger }, "select * from public.outreach_mailboxes")).toEqual([]);
    await expect(run({ userId: viewer }, "update public.outreach_mailboxes set daily_limit = 1")).rejects.toThrow(/permission denied/);
    // No viewers any more: someone off the team can't change it.
    await expect(run({ userId: stranger }, "select public.update_outreach_mailbox($1, '{\"daily_limit\": 20}')", [a])).rejects.toThrow(/Only people on the team|not found/i);
    await expect(run({ userId: editor }, "select public.update_outreach_mailbox($1, '{\"daily_limit\": 51}')", [a])).rejects.toThrow(/1 to 50 cold emails/);
    await run({ userId: editor }, "select public.update_outreach_mailbox($1, $2::jsonb)", [a, JSON.stringify({ daily_limit: 45, tags: ["warm", "uk"], sender_name: "Ann Smith", signature: "Ann Smith\nAcme", status: "paused" })]);
    expect(await one({ userId: viewer }, "select daily_limit, tags, sender_name, status, status_reason from public.outreach_mailboxes where id = $1", [a])).toEqual({ daily_limit: 45, tags: ["uk", "warm"], sender_name: "Ann Smith", status: "paused", status_reason: "Paused by you." });
    await expect(run({ userId: editor }, "select public.update_outreach_mailbox($1, '{\"time_zone\": \"Mars/Base\"}')", [a])).rejects.toThrow(/time zone/);
    await expect(run({ userId: editor }, "select public.remove_outreach_mailbox($1)", [b])).rejects.toThrow(/Only an Owner or Admin/);
    await run({ userId: owner }, "select public.remove_outreach_mailbox($1)", [b]);
    expect((await run(svc, "select * from public.connections where external_id = 'ann@acme-mail.co.uk'")).length).toBe(0);
  });

  it("asks for a new sign-in in plain words when the provider refuses, and tells the owner", async () => {
    const a = await connect("gmail", "ann@acme.co.uk");
    const { ReconnectError } = await import("../apps/worker/src/tasks/own-mailbox");
    clearTokenCache();
    await syncMailbox(deps({ refresh: async () => { throw new ReconnectError("revoked"); } }), a);
    expect(await one(svc, "select status, status_reason from public.outreach_mailboxes where id = $1", [a])).toEqual({ status: "error", status_reason: "Gmail needs you to sign in again." });
    expect(await one(svc, "select kind, title from public.notifications where kind = 'outreach.reconnect' limit 1")).toMatchObject({ title: "Sign in to ann@acme.co.uk again" });
    // Signing in again clears it and keeps the settings.
    await run({ userId: owner }, "select public.save_outreach_mailbox($1, 'gmail', 'ann@acme.co.uk', $2, $3)", [ws, ["https://www.googleapis.com/auth/gmail.modify"], seal("new", KEY)]);
    expect(await one(svc, "select status, status_reason, send_end_minute from public.outreach_mailboxes where id = $1", [a])).toEqual({ status: "active", status_reason: null, send_end_minute: 1440 });
  });
});

describe("campaigns and approval", () => {
  it("adds people by the same rules as batches, de-duplicates across campaigns, and pins mailboxes and senders at approval", async () => {
    for (const e of ["ann@smile.co.uk", "bob@smile.co.uk"]) await person(e);
    await person("carl@gmail.com");
    await person("dan@smile.co.uk", { email_status: "unverified" });
    await person("eve@smile.co.uk", { email_status: "invalid" });
    const sup = await person("fay@smile.co.uk");
    await run(svc, "insert into public.suppressions (workspace_id, value, reason) values ($1, 'fay@smile.co.uk', 'x')", [ws]);
    void sup;
    const a = await connect("gmail", "ann@acme.co.uk");
    const b = await connect("outlook", "ann@acme-mail.co.uk");
    const c1 = await campaign();
    expect(await one<{ r: unknown }>({ userId: editor }, "select public.add_outreach_people($1, $2::jsonb) as r", [c1, JSON.stringify({ list_id: list })])).toEqual({ r: { added: 2, skipped: 4 } });
    expect(await one<{ r: { added: number } }>({ userId: editor }, "select public.add_outreach_people($1, $2::jsonb, false) as r", [c1, JSON.stringify({ list_id: list })])).toEqual({ r: { added: 1, skipped: 5 } });
    // The same people can't be in a second campaign within 90 days.
    const c2 = await campaign("Second");
    expect(await one<{ r: { added: number } }>({ userId: editor }, "select public.add_outreach_people($1, $2::jsonb, false) as r", [c2, JSON.stringify({ company_ids: [company] })])).toMatchObject({ r: { added: 0 } });
    await expect(run({ userId: editor }, "update public.outreach_batches set settings = '{\"daily_limit\": 0}' where id = $1", [c1])).rejects.toThrow(/daily limit/);
    await expect(run({ userId: stranger }, "select public.add_outreach_people($1, '{}'::jsonb)", [c1])).rejects.toThrow(/Only people on the team|not found/i);

    await run({ userId: editor }, "select public.update_outreach_mailbox($1, $2::jsonb)", [a, JSON.stringify({ signature: "Ann Smith\nAcme" })]);
    const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [c1])).id;
    const ap = await one<{ summary: string; payload: { mailboxes: string[]; engine: string; senders: Record<string, { signature: string | null }> } }>(svc, "select summary, payload from public.approvals where id = $1", [appr]);
    expect(ap.payload).toMatchObject({ engine: "v2", mailboxes: ["ann@acme-mail.co.uk", "ann@acme.co.uk"] });
    expect(ap.payload.senders[a]?.signature).toBe("Ann Smith\nAcme");
    expect(ap.summary).toMatch(/^Email 3 business contacts from ann@acme-mail\.co\.uk, ann@acme\.co\.uk: 2 emails each at most \(1 other version tested\)/);
    await expect(run({ userId: editor }, "select public.decide_approval($1, true)", [appr])).rejects.toThrow(/Only an Owner or Admin can approve/);
    await run({ userId: owner }, "select public.decide_approval($1, true)", [appr]);
    const pinned = await one<{ status: string; mailbox_ids: string[] }>(svc, "select status::text, mailbox_ids from public.outreach_batches where id = $1", [c1]);
    expect({ ...pinned, mailbox_ids: [...pinned.mailbox_ids].sort() }).toEqual({ status: "approved", mailbox_ids: [b, a].sort() });
    // Editing a mailbox's signature afterwards changes nothing that was approved.
    await run({ userId: editor }, "select public.update_outreach_mailbox($1, $2::jsonb)", [a, JSON.stringify({ signature: "Changed" })]);
    expect((await one<{ ok: boolean }>(svc, "select public.outreach_approval_matches($1) as ok", [c1])).ok).toBe(true);
    expect(await run({ userId: editor }, "update public.outreach_batches set settings = '{}' where id = $1 returning id", [c1])).toEqual([]);
    await expect(run(svc, "update public.outreach_batches set settings = '{}' where id = $1", [c1])).rejects.toThrow(/was approved/);
  });

  it("needs a mailbox that can send", async () => {
    await person("ann@smile.co.uk");
    const c = await campaign();
    await run({ userId: editor }, "select public.add_outreach_people($1, $2::jsonb)", [c, JSON.stringify({ list_id: list })]);
    await expect(run({ userId: editor }, "select public.request_outreach_approval($1)", [c])).rejects.toThrow(/Connect a Gmail or Outlook mailbox/);
  });
});

describe("sending", () => {
  async function ready(people = ["ann@smile.co.uk", "bob@smile.co.uk"], settings: Record<string, unknown> = ALWAYS) {
    for (const e of people) await person(e);
    const a = await connect("gmail", "ann@acme.co.uk");
    const c = await campaign("Leeds dentists", settings);
    await run({ userId: editor }, "select public.add_outreach_people($1, $2::jsonb, false) as r", [c, JSON.stringify({ list_id: list })]);
    await approve(c);
    return { a, c };
  }

  it("queues due mailboxes, sends one email per job with the footer and one-click unsubscribe, then waits the gap", async () => {
    const { a, c } = await ready();
    const t = await runOutreachTick(deps());
    expect(t.queuedSends).toBe(1);
    expect(enqueued[0]).toMatchObject({ task: "outreach_send", queue: `outreach_mb:${a}`, jobKey: `outreach_send:${a}` });
    expect(await sendNext(deps(), a)).toMatchObject({ kind: "sent", what: "first" });
    expect(world.sent).toHaveLength(1);
    const raw = world.sent[0]!.raw;
    expect(raw).toMatch(/^List-Unsubscribe:\s+<https:\/\/climbos\.app\/u\/[^>]+>$/m);
    expect(raw).toMatch(/^List-Unsubscribe-Post: List-Unsubscribe=One-Click$/m);
    expect(raw).toMatch(/^From: Ann at Acme <ann@acme\.co\.uk>$/m);
    expect(raw).not.toMatch(/X-Mailer/i);
    // The gap: the mailbox isn't due again for a minute.
    expect(await sendNext(deps(), a)).toEqual({ kind: "idle", why: "not due" });
    await due(a);
    expect(await sendNext(deps(), a)).toMatchObject({ kind: "sent", what: "first" });
    const its = await items(c);
    expect(its.map((i) => [i.status, i.steps_sent, i.mailbox_id])).toEqual([["emailed", 1, a], ["emailed", 1, a]]);
    expect(its.every((i) => i.variants.length === 1 && ["A", "B"].includes(i.variants[0]!))).toBe(true);
    const msgs = await run<{ status: string; idempotency_key: string; kind: string; step: number }>(svc, "select status, idempotency_key, kind, step from public.outreach_messages where batch_id = $1 order by idempotency_key", [c]);
    expect(msgs.map((m) => [m.status, m.kind, m.step])).toEqual([["sent", "campaign", 0], ["sent", "campaign", 0]]);
    expect((await one<{ status: string }>(svc, "select status::text from public.outreach_batches where id = $1", [c])).status).toBe("sending");
    // Nothing left to send: the mailbox goes quiet.
    await due(a);
    expect(await sendNext(deps(), a)).toMatchObject({ kind: "idle" });
  });

  it("sends follow-ups from the same mailbox in the same thread, and rotates first emails across mailboxes", async () => {
    for (const e of ["ann@smile.co.uk", "bob@smile.co.uk"]) await person(e);
    const a = await connect("gmail", "ann@acme.co.uk");
    const b = await connect("outlook", "ann@acme-mail.co.uk");
    const c = await campaign();
    await run({ userId: editor }, "select public.add_outreach_people($1, $2::jsonb, false)", [c, JSON.stringify({ list_id: list })]);
    await approve(c);
    await sendNext(deps(), a);
    await sendNext(deps(), b);
    const its = await items(c);
    expect(new Set(its.map((i) => i.mailbox_id))).toEqual(new Set([a, b]));
    const ann = its.find((i) => i.mailbox_id === a)!;
    await run(svc, "update public.outreach_items set next_send_at = now() - interval '1 minute' where id = $1", [ann.id]);
    await due(a);
    await due(b);
    // B has nothing for Ann: her follow-up only goes from A.
    expect(await sendNext(deps(), b)).toMatchObject({ kind: "idle" });
    expect(await sendNext(deps(), a)).toMatchObject({ kind: "sent", what: "follow_up" });
    const follow = world.sent.at(-1)!;
    expect(follow.from).toBe("ann@acme.co.uk");
    expect(follow.threadId).toBe(world.sent.find((x) => x.to === follow.to)!.assigned);
    expect(follow.raw).toMatch(/^In-Reply-To: <climbos\./m);
    expect(follow.raw).toMatch(/^Subject: Re: /m);
  });

  it("never sends an email twice: a claimed or unconfirmed send waits for a person", async () => {
    const { a, c } = await ready(["ann@smile.co.uk"]);
    world.fail = () => new ProviderError("timeout", 0);
    await expect(sendNext(deps(), a)).resolves.toMatchObject({ kind: "held" });
    const [it] = await items(c);
    expect(it!.send_token).not.toBeNull();
    expect(await one(svc, "select status from public.outreach_messages where item_id = $1", [it!.id])).toEqual({ status: "unknown" });
    world.fail = null;
    await due(a);
    expect(await sendNext(deps(), a)).toMatchObject({ kind: "idle" });
    expect(world.sent).toHaveLength(0);
    // A person checked: it didn't go out. Now it may.
    await run({ userId: editor }, "select public.resolve_outreach_send($1, false)", [it!.id]);
    await due(a);
    expect(await sendNext(deps(), a)).toMatchObject({ kind: "sent" });
    expect(world.sent).toHaveLength(1);
    // And the unique key stops a second copy even if a claim were lost.
    await expect(run(svc, "insert into public.outreach_messages (workspace_id, mailbox_id, direction, kind, status, idempotency_key) values ($1, $2, 'out', 'campaign', 'sending', $3)", [ws, a, `${it!.id}:0`])).rejects.toThrow(/duplicate key/);
  });

  it("frees a send the provider refused before sending, and skips that person", async () => {
    const { a, c } = await ready(["ann@smile.co.uk", "bob@smile.co.uk"]);
    world.fail = (raw) => (raw.includes("To: ann@") ? new RejectedError("bad recipient") : null);
    expect(await sendNext(deps(), a)).toMatchObject({ kind: "sent" });
    await due(a);
    await sendNext(deps(), a);
    const its = await items(c);
    expect(its.map((i) => [i.email, i.status, i.outcome])).toEqual([["ann@smile.co.uk", "skipped", "rejected_by_mailbox"], ["bob@smile.co.uk", "emailed", null]]);
    expect(await run(svc, "select 1 from public.outreach_messages where item_id = $1", [its[0]!.id])).toEqual([]);
  });

  it("checks addresses first: valid always, risky only when allowed, invalid never", async () => {
    await person("risky@smile.co.uk", { email_status: "unverified" });
    await person("bad@smile.co.uk", { email_status: "unverified" });
    const { a, c } = await ready(["ann@smile.co.uk"]);
    for (let i = 0; i < 3; i++) {
      await due(a);
      await sendNext(deps(), a);
    }
    expect((await items(c)).map((i) => [i.email, i.status, i.outcome])).toEqual([
      ["ann@smile.co.uk", "emailed", null],
      // Marking the address invalid stops the person at once (the contacts trigger).
      ["bad@smile.co.uk", "skipped", "email_invalid"],
      ["risky@smile.co.uk", "skipped", "address_risky"],
    ]);
    expect(await one(svc, "select email_status from public.contacts where email = 'bad@smile.co.uk'")).toEqual({ email_status: "invalid" });
  });

  it("holds everything while paused (campaign, mailbox or workspace), outside hours, or past the daily limit", async () => {
    const { a, c } = await ready(["ann@smile.co.uk", "bob@smile.co.uk"]);
    await run({ userId: editor }, "select public.set_outreach_campaign_paused($1, true)", [c]);
    expect(await runOutreachTick(deps())).toMatchObject({ queuedSends: 0 });
    await run({ userId: editor }, "select public.set_outreach_campaign_paused($1, false)", [c]);
    await run({ userId: editor }, "select public.update_outreach_mailbox($1, '{\"daily_limit\": 1}')", [a]);
    expect(await sendNext(deps(), a)).toMatchObject({ kind: "sent" });
    await due(a);
    expect(await sendNext(deps(), a)).toEqual({ kind: "idle", why: "daily limit reached" });
    await run({ userId: editor }, "select public.update_outreach_mailbox($1, $2::jsonb)", [a, JSON.stringify({ daily_limit: 30, send_days: [1], send_start_minute: 0, send_end_minute: 1 })]);
    await due(a);
    expect(await sendNext(deps({ now: () => new Date("2026-12-02T12:00:00Z") }), a)).toEqual({ kind: "idle", why: "outside sending hours" });
    expect(world.sent).toHaveLength(1);
  });

  it("matches providers: Outlook mailboxes write to Microsoft-hosted recipients first", async () => {
    const other = (await one<{ id: string }>({ userId: editor }, "insert into public.companies (workspace_id, name, domain) values ($1, 'Office Co', 'outlookco.example') returning id", [ws])).id;
    await run({ userId: editor }, "insert into public.lead_list_members (list_id, company_id, workspace_id) values ($1, $2, $3)", [list, other, ws]);
    await person("zed@outlookco.example", {}, other);
    await person("ann@smile.co.uk");
    const b = await connect("outlook", "ann@acme-mail.co.uk");
    const c = await campaign();
    await run({ userId: editor }, "select public.add_outreach_people($1, $2::jsonb, false)", [c, JSON.stringify({ list_id: list })]);
    await approve(c);
    await sendNext(deps(), b);
    expect(world.sent[0]!.to).toBe("zed@outlookco.example");
  });
});

describe("replies, the Unibox and opt-outs", () => {
  async function sentTo(people: string[], settings: Record<string, unknown> = { ...ALWAYS, subsequences: [{ label: "interested", steps: [{ body: "Here's my calendar if easier.", delay_days: 2 }] }] }) {
    for (const e of people) await person(e);
    const a = await connect("gmail", "ann@acme.co.uk");
    const c = await campaign("Leeds dentists", settings);
    await run({ userId: editor }, "select public.add_outreach_people($1, $2::jsonb, false)", [c, JSON.stringify({ list_id: list })]);
    await approve(c);
    for (const _ of people) {
      await due(a);
      await sendNext(deps(), a);
    }
    return { a, c };
  }
  const rfcTo = (to: string) => /^Message-ID:\s*(<[^>]+>)/im.exec(world.sent.find((s) => s.to === to)!.raw)![1]!;
  const threadTo = (to: string) => world.sent.find((s) => s.to === to)!.assigned;

  it("matches a reply by Message-ID, stops the sequence, labels it, drafts an answer, opens a deal and notifies", async () => {
    const { a, c } = await sentTo(["ann@smile.co.uk", "bob@smile.co.uk"]);
    await run(svc, "insert into public.webhook_endpoints (workspace_id, url, events, secret) values ($1, 'https://hooks.example/x', array['*'], $2)", [ws, `whsec_${"a".repeat(44)}`]);
    // Unrelated mail is never stored.
    await world.receive("ann@acme.co.uk", { from: "news@shop.example", subject: "Sale!", text: "Big sale" });
    await world.receive("ann@acme.co.uk", { from: "ann@smile.co.uk", fromName: "Ann Smith", subject: "Re: hi", text: "Yes please, send me pricing and let's set up a call.\n\nOn Mon, someone wrote:\n> Hi", inReplyTo: rfcTo("ann@smile.co.uk") });
    const s = await syncMailbox(deps(), a);
    expect(s).toMatchObject({ fetched: 2, replies: 1, skipped: 1 });
    // Again: nothing twice.
    expect(await syncMailbox(deps(), a)).toMatchObject({ fetched: 0 });
    const t = await one<{ id: string; label: string; label_source: string; unread: boolean; draft_body: string; draft_source: string; snippet: string }>({ userId: viewer }, "select * from public.outreach_threads where counterpart = 'ann@smile.co.uk'");
    expect(t).toMatchObject({ label: "interested", label_source: "ai", unread: true, draft_source: "ai", snippet: "Yes please, send me pricing and let's set up a call." });
    expect(await one(svc, "select status from public.outreach_items where email = 'ann@smile.co.uk'")).toEqual({ status: "replied" });
    // Bob works at the same company: stopped too.
    expect(await one(svc, "select status, outcome from public.outreach_items where email = 'bob@smile.co.uk'")).toEqual({ status: "stopped", outcome: "company_replied" });
    expect(await one(svc, "select stage::text, source from public.deals where contact_id = (select id from public.contacts where email = 'ann@smile.co.uk')")).toEqual({ stage: "qualified", source: "outreach" });
    expect((await run<{ kind: string }>(svc, "select kind from public.notifications order by created_at")).map((n) => n.kind)).toEqual(expect.arrayContaining(["outreach.reply", "outreach.interested"]));
    expect((await run<{ event_type: string }>(svc, "select event_type from public.webhook_deliveries order by created_at")).map((e) => e.event_type)).toEqual(
      expect.arrayContaining(["outreach.reply_received", "outreach.lead_interested"]),
    );
    // The follow-on sequence for "Interested" starts.
    expect(await one(svc, "select sub_label, sub_sent from public.outreach_items where email = 'ann@smile.co.uk'")).toEqual({ sub_label: "interested", sub_sent: 0 });
    const counts = await one<{ c: { all: number; labels: Record<string, number> } }>({ userId: viewer }, "select public.outreach_unibox_counts($1) as c", [ws]);
    expect(counts.c).toMatchObject({ all: 1, labels: { interested: 1 } });

    // The owner edits climbOS's draft and sends it: once, from the same mailbox, in the thread.
    const key = "6a1f7a4e-5b52-4c58-9a2f-0d6e1b3c9f00";
    // Team roles: sending a reply leaves climbOS, so Members (editor, "viewer") save drafts and an Owner or Admin sends.
    await expect(run({ userId: viewer }, "select public.send_outreach_reply($1, 'x', $2)", [t.id, key])).rejects.toThrow(/Only an Owner or Admin can send replies/);
    await expect(run({ userId: editor }, "select public.send_outreach_reply($1, 'x', $2)", [t.id, key])).rejects.toThrow(/Only an Owner or Admin can send replies/);
    const m1 = (await one<{ id: string }>({ userId: owner }, "select public.send_outreach_reply($1, $2, $3) as id", [t.id, "Hi Ann, Tuesday at 10?", key])).id;
    const m2 = (await one<{ id: string }>({ userId: owner }, "select public.send_outreach_reply($1, $2, $3) as id", [t.id, "Hi Ann, Tuesday at 10?", key])).id;
    expect(m2).toBe(m1);
    expect(await sendNext(deps(), a)).toMatchObject({ kind: "sent", what: "reply" });
    const reply = world.sent.at(-1)!;
    expect(reply.to).toBe("ann@smile.co.uk");
    expect(reply.threadId).toBe(threadTo("ann@smile.co.uk"));
    expect(reply.raw).toMatch(/^Subject: Re: /m);
    expect(reply.raw).toMatch(/^In-Reply-To: <r\d+@smile\.co\.uk>$/m);
    expect(await one(svc, "select draft_body from public.outreach_threads where id = $1", [t.id])).toEqual({ draft_body: null });

    // A person's label wins over climbOS's from then on; Meeting booked moves the deal on.
    await run({ userId: editor }, "select public.set_outreach_thread_label($1, 'meeting_booked')", [t.id]);
    await run(svc, "select public.apply_outreach_label($1, 'question', 'ai')", [t.id]);
    expect(await one(svc, "select label, label_source from public.outreach_threads where id = $1", [t.id])).toEqual({ label: "meeting_booked", label_source: "person" });
    expect(await one(svc, "select stage::text from public.deals where source = 'outreach'")).toEqual({ stage: "booked" });

    // Snooze and reminders come back as unread and a notification.
    await run({ userId: editor }, "select public.update_outreach_thread($1, $2::jsonb)", [t.id, JSON.stringify({ unread: false, remind_at: new Date(Date.now() + 1000).toISOString() })]);
    await run(svc, "update public.outreach_threads set remind_at = now() - interval '1 second' where id = $1", [t.id]);
    expect((await runOutreachTick(deps())).reminders).toBe(1);
    expect(await one(svc, "select unread, remind_at from public.outreach_threads where id = $1", [t.id])).toEqual({ unread: true, remind_at: null });
    // Analytics see it all.
    const an = await one<{ a: { totals: Record<string, number>; steps: { variant: string; sent: number }[] } }>({ userId: viewer }, "select public.outreach_campaign_analytics($1) as a", [c]);
    expect(an.a.totals).toMatchObject({ people: 2, sent: 2, replies: 1, positive: 1, meetings: 1, opportunities: 1, opened: null });
  });

  it("a person's label beats climbOS's, clearing it included; an opt-out the rules find still applies", async () => {
    const { a, c } = await sentTo(["ann@smile.co.uk"]);
    await world.receive("ann@acme.co.uk", { from: "ann@smile.co.uk", subject: "Re: hi", text: "Thanks, I'll think about it.", inReplyTo: rfcTo("ann@smile.co.uk") });
    await syncMailbox(deps(), a);
    const t = await one<{ id: string }>(svc, "select id from public.outreach_threads");
    const label = () => one(svc, "select label, label_source from public.outreach_threads where id = $1", [t.id]);
    // A person clears the label: it stays cleared, whatever the AI or an away-reply rule says next.
    await run({ userId: editor }, "select public.set_outreach_thread_label($1, null)", [t.id]);
    expect(await label()).toEqual({ label: null, label_source: "person" });
    await run(svc, "select public.apply_outreach_label($1, 'interested', 'ai')", [t.id]);
    await run(svc, "select public.apply_outreach_label($1, 'out_of_office', 'rule')", [t.id]);
    expect(await label()).toEqual({ label: null, label_source: "person" });
    // A person's label stays too.
    await run({ userId: editor }, "select public.set_outreach_thread_label($1, 'not_now')", [t.id]);
    await run(svc, "select public.apply_outreach_label($1, 'interested', 'ai')", [t.id]);
    expect(await label()).toEqual({ label: "not_now", label_source: "person" });
    // But when they ask to be removed, the opt-out applies: label, suppression, no more email.
    await run(svc, "select public.apply_outreach_label($1, 'unsubscribe', 'rule')", [t.id]);
    expect(await label()).toEqual({ label: "unsubscribe", label_source: "rule" });
    expect(await one(svc, "select status from public.outreach_items where batch_id = $1", [c])).toEqual({ status: "opted_out" });
    expect(await one(svc, "select value from public.suppressions where workspace_id = $1", [ws])).toEqual({ value: "ann@smile.co.uk" });
  });

  it("honours an opt-out at once and everywhere", async () => {
    const { a, c } = await sentTo(["ann@smile.co.uk"]);
    // Ann is also queued in another (draft) campaign of a colleague... and must never get it.
    await world.receive("ann@acme.co.uk", { from: "ann@smile.co.uk", subject: "Re: hi", text: "Please remove me from your list.", inReplyTo: rfcTo("ann@smile.co.uk") });
    await syncMailbox(deps(), a);
    expect(labels).toEqual([]);
    expect(await one(svc, "select label, label_source from public.outreach_threads")).toEqual({ label: "unsubscribe", label_source: "rule" });
    expect(await one(svc, "select status from public.outreach_items where batch_id = $1", [c])).toEqual({ status: "opted_out" });
    expect(await one(svc, "select value from public.suppressions where workspace_id = $1", [ws])).toEqual({ value: "ann@smile.co.uk" });
    expect((await one<{ u: string | null }>(svc, "select unsubscribed_at as u from public.contacts where email = 'ann@smile.co.uk'")).u).not.toBeNull();
    const t = await one<{ id: string }>(svc, "select id from public.outreach_threads");
    await expect(run({ userId: owner }, "select public.send_outreach_reply($1, 'Sorry!', gen_random_uuid())", [t.id])).rejects.toThrow(/asked not to be emailed/);
    expect((await run<{ event_type: string }>(svc, "select event_type from public.webhook_deliveries")).length).toBe(0);
  });

  it("treats an out-of-office as automatic (no stop by default), and a bounce report as a bounce", async () => {
    const { a, c } = await sentTo(["ann@smile.co.uk", "bob@smile.co.uk"], { ...ALWAYS, stop_company_on_reply: false });
    await world.receive("ann@acme.co.uk", { from: "ann@smile.co.uk", subject: "Automatic reply: Quick question", text: "I'm out of the office until Monday.", inReplyTo: rfcTo("ann@smile.co.uk"), headers: { "Auto-Submitted": "auto-replied" } });
    await world.receive("ann@acme.co.uk", {
      from: "mailer-daemon@googlemail.com",
      fromName: "Mail Delivery Subsystem",
      subject: "Delivery Status Notification (Failure)",
      text: "Address not found\n\nYour message wasn't delivered to bob@smile.co.uk because the address couldn't be found.\n\n550 5.1.1 The email account that you tried to reach does not exist.",
    });
    const s = await syncMailbox(deps(), a);
    expect(s).toMatchObject({ autoReplies: 1, bounces: 1 });
    expect((await items(c)).map((i) => [i.email, i.status])).toEqual([["ann@smile.co.uk", "emailed"], ["bob@smile.co.uk", "bounced"]]);
    expect(await one(svc, "select label from public.outreach_threads where counterpart = 'ann@smile.co.uk'")).toEqual({ label: "out_of_office" });
    expect(await one(svc, "select email_status from public.contacts where email = 'bob@smile.co.uk'")).toEqual({ email_status: "invalid" });
    expect((await run<{ event_type: string }>(svc, "select event_type from public.webhook_deliveries")).length).toBe(0);
  });

  it("works the same from Outlook (Microsoft Graph)", async () => {
    await person("ann@smile.co.uk");
    const b = await connect("outlook", "ann@acme-mail.co.uk");
    const c = await campaign();
    await run({ userId: editor }, "select public.add_outreach_people($1, $2::jsonb, false)", [c, JSON.stringify({ list_id: list })]);
    await approve(c);
    await sendNext(deps(), b);
    expect(await one(svc, "select provider_thread_id from public.outreach_messages where batch_id = $1", [c])).toEqual({ provider_thread_id: "conv-thread-1" });
    await world.receive("ann@acme-mail.co.uk", { from: "ann@smile.co.uk", subject: "Re: hi", text: "Maybe next quarter.", inReplyTo: rfcTo("ann@smile.co.uk") });
    await syncMailbox(deps(), b);
    expect(await one(svc, "select label from public.outreach_threads")).toEqual({ label: "not_now" });
  });

  it("pauses a mailbox automatically when too many emails bounce, with a plain reason", async () => {
    const a = await connect("gmail", "ann@acme.co.uk");
    const t = (await one<{ id: string }>(svc, "insert into public.outreach_threads (workspace_id, mailbox_id) values ($1, $2) returning id", [ws, a])).id;
    for (let i = 0; i < 60; i++) {
      await run(svc, "insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, direction, kind, status, sent_at, idempotency_key) values ($1, $2, $3, 'out', 'campaign', 'sent', now(), $4)", [ws, a, t, `k${i}`]);
    }
    for (let i = 0; i < 5; i++) {
      await run(svc, "insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, direction, kind, status, received_at, bounce, provider_message_id) values ($1, $2, $3, 'in', 'bounce', 'received', now(), '{\"hard\": true}', $4)", [ws, a, t, `b${i}`]);
    }
    const h = await runOutreachHealth(deps());
    expect(h.paused).toBe(1);
    expect(await one(svc, "select status, auto_paused, status_reason, health_score < 80 as low from public.outreach_mailboxes where id = $1", [a])).toEqual({
      status: "paused",
      auto_paused: true,
      status_reason: "5 of the last 60 emails bounced (8%). Paused to protect your mailbox: check the list, then resume.",
      low: true,
    });
  });

  it("writes AI first lines into a draft campaign, which then show in every email", async () => {
    await person("ann@smile.co.uk");
    await connect("gmail", "ann@acme.co.uk");
    const c = await campaign("First lines", ALWAYS, [{ subject: "Hello", body: "{{first_line}}\n\nWould a quick call help?" }]);
    await run({ userId: editor }, "select public.add_outreach_people($1, $2::jsonb, false)", [c, JSON.stringify({ list_id: list })]);
    const r = await personalise(deps(), ws, c, editor, { report: () => undefined });
    expect(r).toEqual({ written: 1, failed: 0, total: 1 });
    expect(await one(svc, "select vars ->> 'first_line' as l from public.outreach_items where batch_id = $1", [c])).toEqual({ l: "I saw Smile Dental has opened a second clinic in Leeds." });
  });
});

describe("warm-up", () => {
  async function secondWorkspace() {
    const o2 = await createUser(db, "o2@example.com");
    await joinTeam(db, o2, "admin");
    const w2 = (await one<{ id: string }>({ userId: o2 }, "select public.create_workspace('Beta', 'beta') as id")).id;
    return { o2, w2 };
  }

  it("does nothing while the platform switch is off, and needs the owner's opt-in per mailbox", async () => {
    const a = await connect("gmail", "ann@acme.co.uk");
    await expect(run({ userId: owner }, "select public.set_outreach_warmup($1, true, $2)", [a, "x".repeat(60)])).rejects.toThrow(/isn't available yet/);
    expect(await runWarmupTick(deps())).toMatchObject({ off: true });
    const staff = await createUser(db, "staff@climbos.app");
    await run(svc, "insert into public.platform_admins (user_id, role) values ($1, 'owner')", [staff]);
    // The workspace's creator is the team's Owner here; a Member has no Admin area.
    await expect(run({ userId: editor }, "select public.admin_set_outreach_warmup(true)")).rejects.toThrow(/Only an Owner or Admin/);
    await run({ userId: staff }, "select public.admin_set_outreach_warmup(true)");
    await expect(run({ userId: editor }, "select public.set_outreach_warmup($1, true, $2)", [a, "x".repeat(60)])).rejects.toThrow(/Only an Owner or Admin/);
    await expect(run({ userId: owner }, "select public.set_outreach_warmup($1, true, 'ok')", [a])).rejects.toThrow(/agree to how warm-up works/);
    await run({ userId: owner }, "select public.set_outreach_warmup($1, true, $2)", [a, "I agree that climbOS sends and receives short warm-up emails from this mailbox."]);
    expect(await one(svc, "select warmup_enabled, warmup_opted_in_by = $2 as me, warmup_consent is not null as kept from public.outreach_mailboxes where id = $1", [a, owner])).toEqual({ warmup_enabled: true, me: true, kept: true });
  });

  it("pairs mailboxes across workspaces, rescues from spam, replies, and keeps it out of the Unibox", async () => {
    const staff = await createUser(db, "staff@climbos.app");
    await run(svc, "insert into public.platform_admins (user_id, role) values ($1, 'owner')", [staff]);
    await run({ userId: staff }, "select public.admin_set_outreach_warmup(true)");
    const a = await connect("gmail", "ann@acme.co.uk");
    const same = await connect("outlook", "sam@acme.co.uk");
    const { o2, w2 } = await secondWorkspace();
    await run(svc, "update public.business_profiles set sender_name = 'Bea', postal_address = '2 Low Road' where workspace_id = $1", [w2]);
    const b = await connect("outlook", "bea@beta.example", undefined, w2, o2);
    const consent = "I agree that climbOS sends and receives short warm-up emails from this mailbox.";
    for (const [m, who] of [[a, owner], [same, owner], [b, o2]] as const) await run({ userId: who }, "select public.set_outreach_warmup($1, true, $2)", [m, consent]);
    world.spamFor.add("bea@beta.example");
    const out = await sendWarmup(deps(), { mailbox_id: a });
    expect(out.kind).toBe("sent");
    // Never the same domain (sam@acme.co.uk): Bea in the other workspace.
    expect(world.sent[0]!.to).toBe("bea@beta.example");
    expect(world.sent[0]!.raw).not.toMatch(/https?:\/\//);
    await syncMailbox(deps(), b);
    const w = await one<{ placement: string; rescued: boolean; reply_due_at: string | null }>(svc, "select placement, rescued, reply_due_at from public.outreach_warmup_sends where sender_id = $1", [a]);
    expect(w.placement).toBe("spam");
    // Rescued from spam about 85% of the time (stable per email): whatever was decided was done.
    expect(world.modified.some((x) => x.address === "bea@beta.example" && x.change.toInbox)).toBe(w.rescued);
    expect(await run(svc, "select 1 from public.outreach_messages")).toEqual([]);
    expect(await run(svc, "select 1 from public.outreach_threads")).toEqual([]);
    // The stats a member sees: their own mailbox only.
    const st = await one<{ s: Record<string, number> }>({ userId: viewer }, "select public.outreach_warmup_stats($1) as s", [a]);
    expect(st.s).toMatchObject({ sent_14d: 1, spam_14d: 1, saved_14d: w.rescued ? 1 : 0 });
    // Team roles: everyone on the team sees every workspace's mailboxes; someone off the team sees none.
    await expect(run({ userId: stranger }, "select public.outreach_warmup_stats($1)", [b])).rejects.toThrow(/not found/);
    await expect(run({ userId: viewer }, "select * from public.outreach_warmup_sends")).rejects.toThrow(/permission denied/);
    // A reply goes back in the thread when due.
    await run(svc, "update public.outreach_warmup_sends set reply_due_at = now() - interval '1 minute' where sender_id = $1", [a]);
    expect((await runWarmupTick(deps())).replies).toBe(1);
    const parent = await one<{ id: string }>(svc, "select id from public.outreach_warmup_sends where sender_id = $1", [a]);
    expect(await sendWarmup(deps(), { reply_of: parent.id })).toMatchObject({ kind: "sent" });
    expect(world.sent.at(-1)!).toMatchObject({ from: "bea@beta.example", to: "ann@acme.co.uk" });
    expect(world.sent.at(-1)!.raw).toMatch(/^Subject: Re: /m);
    await syncMailbox(deps(), a);
    expect(await run(svc, "select 1 from public.outreach_threads")).toEqual([]);
    expect((await one<{ n: number }>(svc, "select count(*)::int as n from public.outreach_warmup_sends where placement = 'inbox'")).n).toBe(1);
  });

  it("uses staff seed mailboxes as partners and checks them by Message-ID", async () => {
    const staff = await createUser(db, "staff@climbos.app");
    await run(svc, "insert into public.platform_admins (user_id, role) values ($1, 'owner')", [staff]);
    await run({ userId: staff }, "select public.admin_set_outreach_warmup(true)");
    await run({ userId: staff }, "select public.admin_save_seed_mailbox('yahoo', 'seed1@seed.example', array['warmup', 'placement'], 'imap', $1)", [seal(JSON.stringify({ password: "x" }), KEY)]);
    const a = await connect("gmail", "ann@acme.co.uk");
    await run({ userId: owner }, "select public.set_outreach_warmup($1, true, $2)", [a, "I agree that climbOS sends and receives short warm-up emails from this mailbox."]);
    expect(await sendWarmup(deps(), { mailbox_id: a })).toMatchObject({ kind: "sent" });
    expect(world.sent[0]!.to).toBe("seed1@seed.example");
    expect(await checkSeedWarmup(deps())).toBe(1);
    expect(await one(svc, "select placement from public.outreach_warmup_sends")).toEqual({ placement: "inbox" });
    const ov = await one<{ o: { seeds: { address: string; received_today: number }[]; warmup_enabled: boolean } }>({ userId: staff }, "select public.admin_outreach_engine_overview() as o");
    expect(ov.o).toMatchObject({ warmup_enabled: true, seeds: [{ address: "seed1@seed.example", received_today: 1 }] });
    expect(JSON.stringify(ov.o)).not.toMatch(/secret|password/);
  });
});

describe("deliverability", () => {
  it("runs a placement test through the seeds and reports by provider", async () => {
    const staff = await createUser(db, "staff@climbos.app");
    await run(svc, "insert into public.platform_admins (user_id, role) values ($1, 'owner')", [staff]);
    const a = await connect("gmail", "ann@acme.co.uk");
    await expect(run({ userId: editor }, "select public.start_outreach_placement_test($1)", [a])).rejects.toThrow(/aren't available yet/);
    for (const [p, addr] of [["gmail", "g@seed.example"], ["outlook", "o@seed.example"], ["yahoo", "y@seed.example"]] as const) {
      await run({ userId: staff }, "select public.admin_save_seed_mailbox($1, $2, array['placement'], $3, $4)", [p, addr, p === "yahoo" ? "imap" : "oauth", seal("x", KEY)]);
    }
    world.spamFor.add("o@seed.example");
    const test = (await one<{ id: string }>({ userId: editor }, "select public.start_outreach_placement_test($1) as id", [a])).id;
    expect(await sendPlacementTest(deps(), test)).toEqual({ sent: 3 });
    await checkPlacementTests(deps());
    const t = await one<{ status: string; summary: { inbox: number; spam: number; by_provider: Record<string, { inbox: number; spam: number }> } }>({ userId: viewer }, "select status, summary from public.outreach_placement_tests where id = $1", [test]);
    expect(t.status).toBe("done");
    expect(t.summary).toMatchObject({ inbox: 2, spam: 1, by_provider: { gmail: { inbox: 1 }, outlook: { spam: 1 }, yahoo: { inbox: 1 } } });
    expect(await run<{ seed_id: string }>({ userId: viewer }, "select provider, placement from public.outreach_placement_results order by provider")).toEqual([
      { provider: "gmail", placement: "inbox" },
      { provider: "outlook", placement: "spam" },
      { provider: "yahoo", placement: "inbox" },
    ]);
  });

  it("checks each sending domain in plain words and records blocklist results only for lists staff switched on", async () => {
    await connect("gmail", "ann@acme.co.uk");
    const resolver = {
      txt: async (n: string) => (n === "acme.co.uk" ? ["v=spf1 include:_spf.google.com ~all"] : n === "_dmarc.acme.co.uk" ? [] : Promise.reject(Object.assign(new Error(), { code: "ENODATA" }))),
      mx: async () => [{ exchange: "aspmx.l.google.com", priority: 1 }],
      cname: async () => Promise.reject(Object.assign(new Error(), { code: "ENODATA" })),
    };
    const r = await checkWorkspaceDomains({ ...deps(), resolver, lookupA: async () => ["127.0.1.2"] }, ws);
    expect(r).toEqual({ domains: 1, failing: 1 });
    const d = await one<{ checks_summary: Record<string, string>; blocklists: unknown[] }>({ userId: viewer }, "select checks_summary, blocklists from public.outreach_domains where workspace_id = $1", [ws]);
    expect(d.checks_summary).toMatchObject({ mx: "pass", spf: "pass", dkim: "fail", dmarc: "fail" });
    // Spamhaus ships off: nothing was asked.
    expect(d.blocklists).toEqual([]);
    expect(await one(svc, "select title from public.notifications where kind = 'outreach.deliverability'")).toEqual({ title: "acme.co.uk needs attention" });
  });
});

describe("job kinds", () => {
  it("adds the outreach kinds and keeps every kind there was, and the sec queue", async () => {
    const def = (await one<{ d: string }>(svc, "select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'job_requests_kind_check'")).d;
    for (const k of ["lead_search", "site_audit", "google_sync", "enrich_company", "bulk_enrich", "openoutreach_sync", "leads_import", "rescore_companies", "commerce_sync", "livoform_import", "funding_search", "playbook_run", "outreach_domain_check", "outreach_placement_test", "outreach_personalise"]) {
      expect(def).toContain(k);
    }
    const fn = (await one<{ d: string }>(svc, "select pg_get_functiondef('public.dispatch_job_request(uuid)'::regprocedure) as d")).d;
    expect(fn).toMatch(/when r\.kind = 'funding_search' then 'sec'/);
    const id = (await one<{ id: string }>({ userId: editor }, "select public.run_outreach_domain_check($1) as id", [ws])).id;
    expect(await one(svc, "select kind from public.job_requests where id = $1", [id])).toEqual({ kind: "outreach_domain_check" });
  });
});
