// climbOS managed sending end to end on PGlite (docs/outreach.md "Managed
// sending"): the switch-on migration, staff's pool, lending pool mailboxes to
// a workspace, sending approved campaigns over SMTP with the footer and
// one-click unsubscribe, pool and domain limits, replies and feedback-loop
// complaints over IMAP, suppression across workspaces, staff pauses, refused
// passwords, the switch, warm-up stages and pauses, the sign-in and DNS
// check, unsubscribes pulled from the relay, the audit log and the admin
// checklist. SMTP and IMAP are in-memory stand-ins handed to the real
// imapClient (apps/worker/src/outreach/imap.ts), so nothing leaves this computer.
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { unsubscribeToken } from "../packages/messaging/src/tokens";
import { applyMigrations, as, createUser, freshDatabase, joinTeam } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { seal } from "../apps/worker/src/secrets";
import type { EngineDeps } from "../apps/worker/src/outreach/deps";
import { runOutreachTick, sendNext } from "../apps/worker/src/outreach/engine";
import { syncMailbox } from "../apps/worker/src/outreach/inbound";
import { buildMime } from "../apps/worker/src/outreach/mime";
import type { ImapLike, ImapOptions, SmtpOptions } from "../apps/worker/src/outreach/imap";
import { runManagedCheck, runManagedHealth } from "../apps/worker/src/outreach/managed";
import { runUnsubscribePull } from "../apps/worker/src/tasks/outreach-unsubscribes";

const KEY = randomBytes(32);
const UNSUB = { secret: "u".repeat(40), appUrl: "https://sync.example/o/abcdef123456", relay: true };
const svc = { role: "service_role" as const };

let db: PGlite;
let owner: string;
let editor: string;
let ws: string;
let company: string;

const run = <T = Record<string, unknown>>(who: { userId?: string; role?: "service_role" }, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const one = async <T = Record<string, unknown>>(who: { userId?: string; role?: "service_role" }, sql: string, args: unknown[] = []) => (await run<T>(who, sql, args))[0] as T;
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));

// ---------------------------------------------------------------------------
// In-memory mail servers: SMTP takes messages, IMAP serves folders by UID.
// ---------------------------------------------------------------------------

type Box = { uidValidity: number; next: number; msgs: Map<number, Buffer> };

class MailServers {
  passwords = new Map<string, string>();
  boxes = new Map<string, Map<string, Box>>();
  sent: { from: string; to: string[]; raw: string; host: string; port: number; secure: boolean }[] = [];
  verified: string[] = [];
  n = 0;

  folders(address: string) {
    if (!this.boxes.has(address)) this.boxes.set(address, new Map([["INBOX", { uidValidity: 7, next: 1, msgs: new Map() }], ["[Gmail]/Spam", { uidValidity: 7, next: 1, msgs: new Map() }]]));
    return this.boxes.get(address)!;
  }

  deliver(address: string, raw: Buffer, folder = "INBOX") {
    const f = this.folders(address).get(folder)!;
    f.msgs.set(f.next, raw);
    f.next += 1;
  }

  private check(user: string, pass: string) {
    if (this.passwords.get(user) !== pass) throw Object.assign(new Error("Invalid login: 535 Authentication failed"), { code: "EAUTH", responseCode: 535 });
  }

  smtp = (o: SmtpOptions) => ({
    sendMail: async (m: { envelope: { from: string; to: string[] }; raw: Buffer }) => {
      this.check(o.auth.user, o.auth.pass);
      this.sent.push({ from: m.envelope.from, to: m.envelope.to, raw: m.raw.toString("utf8"), host: o.host, port: o.port, secure: o.secure });
      return { accepted: m.envelope.to };
    },
    verify: async () => {
      this.check(o.auth.user, o.auth.pass);
      this.verified.push(`smtp:${o.auth.user}`);
      return true;
    },
    close: () => undefined,
  });

  imap = (o: ImapOptions): ImapLike => {
    const servers = this;
    let current: string | null = null;
    const box = () => servers.folders(o.auth.user).get(current ?? "INBOX")!;
    return {
      async connect() {
        if (servers.passwords.get(o.auth.user) !== o.auth.pass) throw Object.assign(new Error("Authentication failed."), { authenticationFailed: true });
      },
      async logout() {},
      async getMailboxLock(path: string) {
        if (!servers.folders(o.auth.user).has(path)) throw new Error("No such folder");
        current = path;
        return { release: () => undefined };
      },
      get mailbox() {
        return current ? { path: current, uidValidity: BigInt(box().uidValidity), uidNext: box().next } : false;
      },
      async list() {
        return [{ path: "INBOX" }, { path: "[Gmail]/Spam", specialUse: "\\Junk" }];
      },
      async search(q: Record<string, unknown>) {
        const uids = [...box().msgs.keys()];
        if (typeof q.uid === "string") {
          const from = Number(q.uid.split(":")[0]);
          const hit = uids.filter((u) => u >= from);
          // A real server answers "N:*" with the newest message even when it is older than N.
          return hit.length ? hit : uids.slice(-1);
        }
        const id = (q.header as { "message-id"?: string } | undefined)?.["message-id"];
        return uids.filter((u) => box().msgs.get(u)!.toString("utf8").includes(id ?? "\u0000"));
      },
      async fetchOne(seq: string) {
        const raw = box().msgs.get(Number(seq));
        return raw ? { source: raw } : false;
      },
      async messageFlagsAdd() {
        return true;
      },
      async messageMove() {
        return true;
      },
    };
  };
}

let servers: MailServers;

const deps = (extra: Partial<EngineDeps> = {}): EngineDeps => ({
  db: workerDb(),
  connectionsKey: KEY.toString("base64"),
  unsubscribe: () => UNSUB,
  tracking: null,
  pool: { smtp: servers.smtp, imap: servers.imap },
  verify: async (email) => (email.startsWith("bad") ? "invalid" : "valid"),
  mx: async () => ["aspmx.l.google.com"],
  ai: null,
  rand: () => 0.5,
  enqueue: async () => undefined,
  ...extra,
});

async function person(email: string) {
  return (
    await one<{ id: string }>(
      svc,
      "insert into public.contacts (workspace_id, company_id, full_name, first_name, email, email_status, kind) values ($1, $2, $3, $4, $5, 'valid', 'business') returning id",
      [ws, company, `${email.split("@")[0]} Smith`, email.split("@")[0], email],
    )
  ).id;
}

/** Staff add a pool mailbox (Admin › Managed sending). */
async function poolMailbox(address: string, opts: { cap?: number; stage?: number; password?: string; smtp?: string } = {}) {
  const password = opts.password ?? `pw-${address}`;
  servers.passwords.set(address, password);
  return (
    await one<{ id: string }>(
      { userId: owner },
      "select public.admin_save_pool_mailbox(null, $1, 'climbOS', $2, $3, $4, $5, 993, $6, $7, 'active') as id",
      [address, seal(password, KEY), opts.smtp ?? "smtp.gmail.com", opts.smtp?.includes("office365") ? 587 : 465, opts.smtp?.includes("office365") ? "outlook.office365.com" : "imap.gmail.com", opts.cap ?? 30, opts.stage ?? 3],
    )
  ).id;
}

/** The owner lends free pool mailboxes to the workspace; they send at any hour (tests run whenever CI does). */
async function useManaged(n = 1) {
  await run({ userId: owner }, "select public.use_managed_mailboxes($1, $2)", [ws, n]);
  const ids = (await run<{ id: string }>(svc, "select id from public.outreach_mailboxes where workspace_id = $1 and source = 'managed' order by address", [ws])).map((r) => r.id);
  for (const id of ids) {
    await run({ userId: owner }, "select public.update_outreach_mailbox($1, $2::jsonb)", [id, JSON.stringify({ send_days: [1, 2, 3, 4, 5, 6, 7], send_start_minute: 0, send_end_minute: 1440, min_gap_minutes: 1, random_gap_minutes: 0 })]);
    // The first sync sets the IMAP cursor: mail from before it is never read.
    await syncMailbox(deps(), id);
  }
  return ids;
}

const ALWAYS = { schedule: { days: [1, 2, 3, 4, 5, 6, 7], start_minute: 0, end_minute: 1440 } };
const STEPS = [{ subject: "Quick question for {{company|your team}}", body: "Hi {{first_name|there}},\n\nWe help clinics like yours fill gaps in the diary." }, { body: "Hi {{first_name|there}}, just checking this reached you.", delay_days: 3 }];

async function campaign() {
  const id = (await one<{ id: string }>({ userId: editor }, "select public.create_outreach_campaign($1, 'Leeds dentists') as id", [ws])).id;
  await run({ userId: editor }, "update public.outreach_batches set steps = $2::jsonb, settings = $3::jsonb where id = $1", [id, JSON.stringify(STEPS), JSON.stringify(ALWAYS)]);
  await run({ userId: editor }, "select public.add_outreach_people($1, $2::jsonb)", [id, JSON.stringify({ company_ids: [company] })]);
  return id;
}

async function approve(batch: string) {
  const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_outreach_approval($1) as id", [batch])).id;
  await run({ userId: owner }, "select public.decide_approval($1, true)", [appr]);
  return appr;
}

const due = (mailbox: string) => run(svc, "update public.outreach_mailboxes set next_send_at = null where id = $1", [mailbox]);
const item = (email: string) => one<{ id: string; status: string; outcome: string | null; steps_sent: number }>(svc, "select id, status, outcome, steps_sent from public.outreach_items where email = $1", [email]);

beforeEach(async () => {
  servers = new MailServers();
  db = await freshDatabase();
  owner = await createUser(db, "owner@example.com");
  editor = await createUser(db, "editor@example.com");
  // The owner runs the team's Admin area too (the local app's staff are the team's Owner and Admins).
  await joinTeam(db, owner, "owner");
  ws = (await one<{ id: string }>({ userId: owner }, "select public.create_workspace('Acme', 'acme') as id")).id;
  await run(svc, "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')", [ws, editor]);
  await run(svc, "update public.business_profiles set sender_name = 'Ann at Acme', postal_address = '1 High Street, Leeds LS1 1AA' where workspace_id = $1", [ws]);
  company = (await one<{ id: string }>({ userId: editor }, "insert into public.companies (workspace_id, name, website, city, domain) values ($1, 'Smile Dental', 'https://smile.co.uk', 'Leeds', 'smile.co.uk') returning id", [ws])).id;
});

// ---------------------------------------------------------------------------

describe("switching it on", () => {
  it("flips a stored false to true, and staff can still switch it off", async () => {
    const old = await freshDatabase({ before: "20261206100000" });
    expect((await old.query<{ v: unknown }>("select value as v from public.platform_settings where key = 'outreach_managed_enabled'")).rows[0]!.v).toBe(false);
    await applyMigrations(old, "20261206100000");
    expect((await old.query<{ v: unknown; e: boolean }>("select value as v, public.outreach_managed_enabled() as e from public.platform_settings where key = 'outreach_managed_enabled'")).rows[0]).toEqual({ v: true, e: true });
    // Missing counts as on; a stored false is off.
    await old.query("delete from public.platform_settings where key = 'outreach_managed_enabled'");
    expect((await old.query<{ e: boolean }>("select public.outreach_managed_enabled() as e")).rows[0]!.e).toBe(true);
    expect((await old.query<{ v: unknown }>("select value as v from public.platform_settings where key = 'outreach_domain_daily_max'")).rows[0]!.v).toBe(150);
    await old.close();
  });
});

describe("the pool and lending", () => {
  it("lends free pool mailboxes to a workspace (Owners), one workspace at a time, and returns them when removed", async () => {
    const p = await poolMailbox("box@send.example.com", { cap: 30, stage: 2 });
    await poolMailbox("box2@send.example.com", { smtp: "smtp.office365.com" });
    expect((await one<{ provider: string }>(svc, "select provider from public.outreach_pool_mailboxes where address = 'box2@send.example.com'")).provider).toBe("outlook");
    expect((await one<{ o: unknown }>({ userId: editor }, "select public.outreach_managed_options($1) as o", [ws])).o).toEqual({ enabled: true, free: 2, free_per_day: 30, in_use: 0, can_use: false });
    await expect(run({ userId: editor }, "select public.use_managed_mailboxes($1, 1)", [ws])).rejects.toThrow(/Only the workspace owner/);
    await expect(run({ userId: owner }, "select public.use_managed_mailboxes($1, 0)", [ws])).rejects.toThrow(/1 to 20/);
    expect((await one<{ n: number }>({ userId: owner }, "select public.use_managed_mailboxes($1, 1) as n", [ws])).n).toBe(1);
    // The more warmed-up one first (stage 3 beats stage 2).
    const m = await one<{ id: string; source: string; provider: string; address: string; daily_limit: number; capabilities: string[]; connection_id: string | null; pool_mailbox_id: string }>(
      { userId: editor },
      "select id, source, provider, address, daily_limit, capabilities, connection_id, pool_mailbox_id from public.outreach_mailboxes where workspace_id = $1",
      [ws],
    );
    expect(m).toMatchObject({ source: "managed", provider: "outlook", address: "box2@send.example.com", daily_limit: 20, capabilities: ["send", "read", "modify"], connection_id: null });
    expect((await one<{ n: number }>({ userId: owner }, "select public.use_managed_mailboxes($1, 5) as n", [ws])).n).toBe(1);
    await expect(run({ userId: owner }, "select public.use_managed_mailboxes($1, 1)", [ws])).rejects.toThrow(/No climbOS sending mailbox is free/);
    // Another workspace can't have one that's in use.
    const other = (await one<{ id: string }>({ userId: owner }, "select public.create_workspace('Other', 'other') as id")).id;
    await expect(run({ userId: owner }, "select public.use_managed_mailboxes($1, 1)", [other])).rejects.toThrow(/No climbOS sending mailbox is free/);
    expect(await run(svc, "select action from public.audit_log where action = 'outreach.managed_mailbox_added'")).toHaveLength(2);
    // Removing it returns it to the pool.
    const first = (await one<{ id: string }>(svc, "select id from public.outreach_mailboxes where pool_mailbox_id = $1", [p])).id;
    await run({ userId: owner }, "select public.remove_outreach_mailbox($1)", [first]);
    expect((await one<{ n: number }>({ userId: owner }, "select public.use_managed_mailboxes($1, 1) as n", [other])).n).toBe(1);
    // Switched off: nothing can be lent.
    await run({ userId: owner }, "select public.admin_set_setting('outreach_managed_enabled', 'false')");
    await expect(run({ userId: owner }, "select public.use_managed_mailboxes($1, 1)", [ws])).rejects.toThrow(/switched off/);
  });

  it("passes staff pauses, retirements, caps and stages on to the workspace's mailbox", async () => {
    const p = await poolMailbox("box@send.example.com", { cap: 30, stage: 5 });
    const [m] = await useManaged();
    const save = (status: string, cap = 30, stage = 5) =>
      run({ userId: owner }, "select public.admin_save_pool_mailbox($1, null, 'climbOS', null, 'smtp.gmail.com', 465, 'imap.gmail.com', 993, $2, $3, $4)", [p, cap, stage, status]);
    await save("paused");
    expect(await one(svc, "select status, auto_paused, status_reason from public.outreach_mailboxes where id = $1", [m])).toEqual({ status: "paused", auto_paused: true, status_reason: "climbOS paused this sending mailbox: Changed by staff." });
    await save("active");
    expect(await one(svc, "select status, auto_paused from public.outreach_mailboxes where id = $1", [m])).toEqual({ status: "active", auto_paused: false });
    // A person's own pause is theirs: staff resuming the pool mailbox doesn't undo it.
    await run({ userId: owner }, "select public.update_outreach_mailbox($1, '{\"status\": \"paused\"}')", [m]);
    await save("paused");
    await save("active");
    expect((await one<{ status: string }>(svc, "select status from public.outreach_mailboxes where id = $1", [m])).status).toBe("paused");
    await run({ userId: owner }, "select public.update_outreach_mailbox($1, '{\"status\": \"active\"}')", [m]);
    // A lower cap or an earlier stage lowers the daily limit.
    await save("active", 30, 1);
    expect((await one<{ daily_limit: number }>(svc, "select daily_limit from public.outreach_mailboxes where id = $1", [m])).daily_limit).toBe(5);
    await save("retired", 30, 1);
    expect((await one<{ status_reason: string }>(svc, "select status_reason from public.outreach_mailboxes where id = $1", [m])).status_reason).toMatch(/retired/);
  });
});

describe("sending", () => {
  it("sends only approved campaigns, over SMTP, with the footer and one-click unsubscribe, and audits every send", async () => {
    await poolMailbox("box@send.example.com");
    const [m] = await useManaged();
    await person("ann@smile.co.uk");
    const c = await campaign();
    // Not approved: nothing goes out, however often the engine looks.
    await runOutreachTick(deps());
    expect((await sendNext(deps(), m!)).kind).not.toBe("sent");
    expect(servers.sent).toHaveLength(0);

    const appr = await approve(c);
    const pinned = await one<{ mailbox_ids: string[] }>(svc, "select mailbox_ids from public.outreach_batches where id = $1", [c]);
    expect(pinned.mailbox_ids).toEqual([m]);
    await due(m!);
    expect(await sendNext(deps(), m!)).toMatchObject({ kind: "sent", what: "first" });
    expect(servers.sent).toHaveLength(1);
    const s = servers.sent[0]!;
    expect(s).toMatchObject({ from: "box@send.example.com", to: ["ann@smile.co.uk"], host: "smtp.gmail.com", port: 465, secure: true });
    expect(s.raw).toMatch(/^From: Ann at Acme <box@send\.example\.com>/m);
    const head = s.raw.split("\r\n\r\n")[0]!.replace(/\r\n[ \t]+/g, " ");
    expect(head).toMatch(/^List-Unsubscribe: <https:\/\/sync\.example\/o\/abcdef123456\/u\/v1\./m);
    expect(head).toMatch(/^List-Unsubscribe-Post: List-Unsubscribe=One-Click/m);
    expect(s.raw).toMatch(/1 High Street, Leeds LS1 1AA/);
    expect(await item("ann@smile.co.uk")).toMatchObject({ status: "emailed", steps_sent: 1 });
    const audit = await one<{ details: Record<string, unknown> }>(svc, "select details from public.audit_log where action = 'outreach.email_sent'");
    expect(audit.details).toMatchObject({ channel: "managed", from: "box@send.example.com", campaign_id: c, approval_id: appr, kind: "campaign", step: 0 });
    // The approval itself is in the log too.
    expect(await run(svc, "select 1 from public.audit_log where action = 'approval.approved' and target_id = $1", [appr])).toHaveLength(1);
  });

  it("holds sending without working unsubscribe links, while managed sending is off, and while the pool mailbox can't be used", async () => {
    const p = await poolMailbox("box@send.example.com");
    const [m] = await useManaged();
    await person("ann@smile.co.uk");
    await approve(await campaign());
    expect(await sendNext(deps({ unsubscribe: () => null }), m!)).toMatchObject({ kind: "held", why: expect.stringMatching(/unsubscribe links/) });
    await run(svc, "update public.platform_settings set value = 'false' where key = 'outreach_managed_enabled'");
    await due(m!);
    expect(await sendNext(deps(), m!)).toMatchObject({ kind: "held", why: "climbOS managed sending is switched off." });
    // It looks again later, not every minute.
    expect((await one<{ later: boolean }>(svc, "select next_send_at > now() as later from public.outreach_mailboxes where id = $1", [m])).later).toBe(true);
    await run(svc, "update public.platform_settings set value = 'true' where key = 'outreach_managed_enabled'");
    // A refused password pauses the pool mailbox for staff (and so the workspace's), and tells the Admins.
    servers.passwords.set("box@send.example.com", "changed");
    await due(m!);
    expect((await sendNext(deps(), m!)).kind).toBe("reconnect");
    expect(await one(svc, "select status, status_reason from public.outreach_pool_mailboxes where id = $1", [p])).toEqual({ status: "paused", status_reason: "The mail server refused its password." });
    expect(await one(svc, "select status, auto_paused from public.outreach_mailboxes where id = $1", [m])).toEqual({ status: "paused", auto_paused: true });
    expect(await one(svc, "select title from public.notifications where kind = 'outreach.reconnect'")).toMatchObject({ title: "climbOS sending mailbox box@send.example.com needs its password again" });
    // The refused attempt was never recorded as sent, so the email can go once the password is fixed.
    expect(servers.sent).toHaveLength(0);
    expect(await item("ann@smile.co.uk")).toMatchObject({ status: "queued" });
  });

  it("checks suppression lists at send time, not only when people were added", async () => {
    await poolMailbox("box@send.example.com");
    const [m] = await useManaged();
    await person("ann@smile.co.uk");
    await person("bob@smile.co.uk");
    await approve(await campaign());
    // After approval: the platform list and the workspace list.
    await run(svc, "insert into public.outreach_platform_suppressions (value, reason) values ('ann@smile.co.uk', 'test')");
    await run(svc, "insert into public.suppressions (workspace_id, value, reason) values ($1, 'bob@smile.co.uk', 'test')", [ws]);
    await due(m!);
    await sendNext(deps(), m!);
    expect(servers.sent).toHaveLength(0);
    expect(await item("ann@smile.co.uk")).toMatchObject({ status: "skipped", outcome: "suppressed" });
    expect(await item("bob@smile.co.uk")).toMatchObject({ status: "skipped", outcome: "suppressed" });
  });

  it("keeps to the pool mailbox's cap and to the sending domain's daily limit across mailboxes", async () => {
    const p = await poolMailbox("a@send.example.com", { cap: 30, stage: 5 });
    await poolMailbox("b@send.example.com", { cap: 30, stage: 5 });
    const [a, b] = await useManaged(2);
    for (const e of ["ann", "bob", "cat", "dan"]) await person(`${e}@smile.co.uk`);
    await approve(await campaign());
    // The pool cap wins over the mailbox's own limit.
    await run(svc, "update public.outreach_pool_mailboxes set daily_cap = 1 where id = $1", [p]);
    await due(a!);
    expect((await sendNext(deps(), a!)).kind).toBe("sent");
    await due(a!);
    expect(await sendNext(deps(), a!)).toMatchObject({ kind: "idle", why: "daily limit reached" });
    // Two cold emails a day for the whole domain: the second mailbox sends one more, then stops.
    await run(svc, "update public.platform_settings set value = '2' where key = 'outreach_domain_daily_max'");
    await due(b!);
    expect((await sendNext(deps(), b!)).kind).toBe("sent");
    await due(b!);
    expect(await sendNext(deps(), b!)).toMatchObject({ kind: "idle", why: "daily limit reached" });
    expect(servers.sent).toHaveLength(2);
  });
});

describe("replies, bounces and complaints over IMAP", () => {
  it("reads replies by UID into the thread, and a spam complaint stops the person everywhere and counts towards the pause", async () => {
    await poolMailbox("box@send.example.com");
    const [m] = await useManaged();
    await person("ann@smile.co.uk");
    await person("bob@brightsmile.co.uk");
    await approve(await campaign());
    for (let i = 0; i < 2; i++) {
      await due(m!);
      expect((await sendNext(deps(), m!)).kind).toBe("sent");
    }
    const idOf = (to: string) => /^Message-ID:\s*(<[^>]+>)/im.exec(servers.sent.find((x) => x.to[0] === to)!.raw)![1]!;
    // Mail from before the cursor and unrelated mail are never stored.
    servers.deliver("box@send.example.com", await buildMime({ fromName: "", fromAddress: "news@other.example", to: "box@send.example.com", subject: "Newsletter", text: "Hello", messageId: "<n1@other.example>" }));
    servers.deliver(
      "box@send.example.com",
      await buildMime({ fromName: "Ann", fromAddress: "ann@smile.co.uk", to: "box@send.example.com", subject: "Re: Quick question", text: "Yes, tell me more.", messageId: "<r1@smile.co.uk>", inReplyTo: idOf("ann@smile.co.uk"), references: [idOf("ann@smile.co.uk")] }),
    );
    const arf = [
      "From: fbl@isp.example",
      "To: box@send.example.com",
      "Subject: Complaint about message",
      "Message-ID: <arf1@isp.example>",
      "MIME-Version: 1.0",
      'Content-Type: multipart/report; report-type=feedback-report; boundary="b1"',
      "",
      "--b1",
      "Content-Type: text/plain",
      "",
      "This is an email abuse report.",
      "--b1",
      "Content-Type: message/feedback-report",
      "",
      "Feedback-Type: abuse",
      "User-Agent: Test/1.0",
      "Version: 1",
      "Original-Rcpt-To: <bob@brightsmile.co.uk>",
      "",
      "--b1",
      "Content-Type: text/rfc822-headers",
      "",
      `Message-ID: ${idOf("bob@brightsmile.co.uk")}`,
      "From: Ann at Acme <box@send.example.com>",
      "",
      "--b1--",
      "",
    ].join("\r\n");
    servers.deliver("box@send.example.com", Buffer.from(arf), "[Gmail]/Spam");
    const s = await syncMailbox(deps(), m!);
    expect(s).toMatchObject({ fetched: 3, replies: 1, complaints: 1, skipped: 1 });
    expect(await item("ann@smile.co.uk")).toMatchObject({ status: "replied" });
    expect(await item("bob@brightsmile.co.uk")).toMatchObject({ status: "opted_out", outcome: "complaint" });
    expect(await run(svc, "select value from public.suppressions where value = 'bob@brightsmile.co.uk'")).toHaveLength(1);
    // From a climbOS pool mailbox, the platform list too: no workspace emails them again through the pool.
    expect(await one(svc, "select source, workspace_id from public.outreach_platform_suppressions where value = 'bob@brightsmile.co.uk'")).toEqual({ source: "opt_out", workspace_id: ws });
    expect(await one(svc, "select kind, snippet from public.outreach_messages where kind = 'complaint'")).toEqual({ kind: "complaint", snippet: "Marked as spam (abuse)" });
    expect(await run(svc, "select 1 from public.notifications where kind = 'outreach.complaint'")).toHaveLength(1);
    // Read once: a second sync fetches nothing new.
    expect(await syncMailbox(deps(), m!)).toMatchObject({ fetched: 0 });
  });
});

describe("pool health", () => {
  it("moves a clean pool mailbox up a stage after a week, pauses one with too many bounces, and records what the engine sees", async () => {
    const good = await poolMailbox("good@send.example.com", { stage: 1 });
    const bad = await poolMailbox("bad@send.example.com", { stage: 3 });
    await useManaged(2);
    const mailboxOf = async (pool: string) => (await one<{ id: string }>(svc, "select id from public.outreach_mailboxes where pool_mailbox_id = $1", [pool])).id;
    const gm = await mailboxOf(good);
    const bm = await mailboxOf(bad);
    const thread = async (mailbox: string) => (await one<{ id: string }>(svc, "insert into public.outreach_threads (workspace_id, mailbox_id, subject) values ($1, $2, 'x') returning id", [ws, mailbox])).id;
    const sent = async (mailbox: string, n: number) => {
      const t = await thread(mailbox);
      for (let i = 0; i < n; i++)
        await run(svc, "insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, direction, kind, status, sent_at, to_address) values ($1, $2, $3, 'out', 'campaign', 'sent', now() - interval '1 day', $4)", [ws, mailbox, t, `p${i}@x.example`]);
      return t;
    };
    await sent(gm!, 25);
    await run(svc, "update public.outreach_pool_mailboxes set stage_changed_at = now() - interval '8 days' where id = $1", [good]);
    const t = await sent(bm!, 25);
    for (let i = 0; i < 3; i++)
      await run(svc, "insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, direction, kind, status, received_at, bounce, provider_message_id) values ($1, $2, $3, 'in', 'bounce', 'received', now(), '{\"hard\": true}', $4)", [ws, bm, t, `b${i}`]);
    expect(await runManagedHealth(deps())).toEqual({ checked: 2, advanced: 1, paused: 1, linksReady: true });
    expect(await one(svc, "select warmup_stage from public.outreach_pool_mailboxes where id = $1", [good])).toEqual({ warmup_stage: 2 });
    expect(await one(svc, "select status, status_reason from public.outreach_pool_mailboxes where id = $1", [bad])).toEqual({ status: "paused", status_reason: "Bounces were 12% of sends in the last 7 days." });
    expect(await one(svc, "select status, auto_paused from public.outreach_mailboxes where id = $1", [bm])).toEqual({ status: "paused", auto_paused: true });
    expect((await one<{ health: Record<string, unknown> }>(svc, "select health from public.outreach_managed_service where id")).health).toMatchObject({ links_ready: true, links_relay: true, pool_ready: 1, pool_in_use: 2 });
  });

  it("signs in to every pool mailbox and checks DNS without sending anything", async () => {
    await poolMailbox("ok@send.example.com");
    const broken = await poolMailbox("broken@send.example.com");
    servers.passwords.set("broken@send.example.com", "rotated");
    const resolver = {
      txt: async (name: string) => (name === "send.example.com" ? ["v=spf1 include:_spf.google.com ~all"] : name === "_dmarc.send.example.com" ? ["v=DMARC1; p=none"] : []),
      mx: async () => [{ exchange: "aspmx.l.google.com", priority: 1 }],
      cname: async () => [],
    };
    const s = await runManagedCheck({ ...deps(), resolver });
    expect(s).toEqual({ mailboxes: 2, signedIn: 1, refused: 1, unreachable: 0, domains: 1 });
    expect(servers.sent).toHaveLength(0);
    expect(servers.verified).toEqual(["smtp:ok@send.example.com"]);
    const b = await one<{ health: { connected: boolean; error: string; dns: Record<string, string> }; last_error: string }>(svc, "select health, last_error from public.outreach_pool_mailboxes where id = $1", [broken]);
    expect(b.health).toMatchObject({ connected: false, error: "The mail server refused the password (SMTP)." });
    expect(Object.keys(b.health.dns)).toEqual(expect.arrayContaining(["spf", "dmarc", "mx"]));
  });
});

describe("unsubscribes through the relay", () => {
  it("applies signed tokens, drops forged ones, stops open outreach and acknowledges the batch", async () => {
    await poolMailbox("box@send.example.com");
    const [m] = await useManaged();
    const ann = await person("ann@smile.co.uk");
    const bob = await person("bob@smile.co.uk");
    await approve(await campaign());
    await due(m!);
    await sendNext(deps(), m!);
    const sentTo = servers.sent[0]!.to[0]!;
    const emailed = sentTo === "ann@smile.co.uk" ? ann : bob;
    const waiting = emailed === ann ? bob : ann;
    const acked: number[] = [];
    const queue = [
      { id: 1, token: unsubscribeToken(UNSUB.secret, ws, emailed), at: 1 },
      { id: 2, token: unsubscribeToken("f".repeat(40), ws, waiting), at: 2 },
      { id: 3, token: unsubscribeToken(UNSUB.secret, ws, waiting), at: 3 },
    ];
    const relay = { pull: async () => ({ items: acked.length ? [] : queue, more: false }), ack: async (upTo: number) => void acked.push(upTo) };
    expect(await runUnsubscribePull(workerDb(), relay, UNSUB.secret)).toEqual({ applied: 2, invalid: 1, batches: 1 });
    expect(acked).toEqual([3]);
    expect(await run(svc, "select id from public.contacts where unsubscribed_at is not null order by id")).toHaveLength(2);
    // Stopped the moment the contact is unsubscribed, as with the web app's link.
    expect(await item(sentTo)).toMatchObject({ status: "stopped", outcome: "unsubscribed" });
    // Emailed from a pool mailbox: on the platform list as well.
    expect(await run(svc, "select 1 from public.outreach_platform_suppressions where value = $1", [sentTo])).toHaveLength(1);
    const other = sentTo === "ann@smile.co.uk" ? "bob@smile.co.uk" : "ann@smile.co.uk";
    expect(await item(other)).toMatchObject({ status: "skipped", outcome: "unsubscribed" });
  });
});

describe("admin checklist", () => {
  it("shows staff the switch, the pool, who uses each mailbox and what the engine last saw; members can't look", async () => {
    await poolMailbox("box@send.example.com", { cap: 30, stage: 2 });
    await useManaged();
    await runManagedHealth(deps());
    const o = (await one<{ o: Record<string, unknown> }>({ userId: owner }, "select public.admin_managed_sending() as o")).o;
    expect(o).toMatchObject({
      enabled: true,
      available: true,
      domain_daily_max: 150,
      reacher: false,
      seeds: 0,
      engine: { links_ready: true, pool_ready: 1, pool_in_use: 1 },
      mailboxes: [{ address: "box@send.example.com", domain: "send.example.com", provider: "gmail", has_password: true, cap: 10, workspace: { name: "Acme", has_postal_address: true } }],
    });
    expect(JSON.stringify(o)).not.toMatch(/pw-box|password_ciphertext/);
    await expect(run({ userId: editor }, "select public.admin_managed_sending()")).rejects.toThrow(/Owner or Admin/);
  });
});
