// climbOS outreach engine: warm-up, behind the platform switch
// outreach_warmup_enabled (off until the owner's legal review).
//
// - outreach_warmup_tick (every 5 minutes): for every opted-in mailbox whose
//   next warm-up email is due, and every warm-up reply that is due, queue an
//   outreach_warmup_send job on the sender's own queue.
// - outreach_warmup_send: picks a partner across the network
//   (packages/outreach pickPartner: other workspaces and providers first,
//   never the same domain, within daily caps), writes an ordinary email with
//   no links, and sends it. Replies go in the same thread.
// - When the recipient's reply sync sees a warm-up email (by the Message-ID
//   climbOS minted), it records where it landed, rescues it from spam, marks
//   it read and sometimes important, and schedules a reply. It never reaches
//   the Unibox. Seed mailboxes staff connect are read by findByRfcId.
// Nothing runs while the switch is off; warm-up mail already in mailboxes is
// still kept out of the Unibox.

import {
  engagementFor,
  localParts,
  pickPartner,
  rampToday,
  warmupEmail,
  warmupReply,
  type PoolMailbox,
} from "@climbos/outreach";
import { randomUUID } from "node:crypto";
import type { Queryable } from "../db";
import { open } from "../secrets";
import { ProviderError, ReconnectError, refreshAccessToken, RejectedError } from "../tasks/own-mailbox";
import { keyOf, loadMailbox, NotReady, nowOf, openClient, randOf, type EngineDeps, type MailboxRow } from "./deps";
import { SEND_QUEUE } from "./engine";
import { imapClient, type ImapSecret } from "./imap";
import { buildMime, newMessageId, type Inbound } from "./mime";
import { gmailClient, graphClient, type MailClient, type MessageRef } from "./providers";

export const SEED_QUEUE = (id: string) => `outreach_seed:${id}`;
const WARMUP_START_MINUTE = 8 * 60;
const WARMUP_END_MINUTE = 20 * 60;
const MISSING_AFTER_MINUTES = 120;

export async function warmupOn(d: EngineDeps): Promise<boolean> {
  return d.db.asService(async (q) => (await q.query<{ on: boolean }>("select public.outreach_platform_flag('outreach_warmup_enabled') as on")).rows[0]?.on === true);
}

const enqueueOf = (d: EngineDeps) =>
  d.enqueue ??
  ((task: string, payload: Record<string, unknown>, o: { queue: string; jobKey: string; runAt?: Date }) =>
    d.db.asService((q) =>
      q.query("select graphile_worker.add_job(identifier => $1, payload => $2::json, queue_name => $3, max_attempts => 1, job_key => $4, job_key_mode => 'preserve_run_at')", [task, JSON.stringify(payload), o.queue, o.jobKey]),
    ).then(() => undefined));

/** How many warm-up emails a mailbox sends today, and how many it may receive. */
function todayTarget(m: { id: string; warmup_started_at: string | null; warmup_target: number; warmup_slow: boolean }, now: Date, spamRecently: boolean): number {
  const day = m.warmup_started_at ? Math.max(0, Math.floor((now.getTime() - new Date(m.warmup_started_at).getTime()) / 86_400_000)) : 0;
  return rampToday({ day, target: m.warmup_target, slow: m.warmup_slow, spamRecently, seed: `${m.id}:${localParts(now, "UTC").ymd}` });
}

export type WarmupTick = { queued: number; replies: number; missing: number; off?: boolean };

export async function runWarmupTick(d: EngineDeps): Promise<WarmupTick> {
  const out: WarmupTick = { queued: 0, replies: 0, missing: 0 };
  if (!(await warmupOn(d))) return { ...out, off: true };
  const now = nowOf(d);
  const enqueue = enqueueOf(d);
  out.missing = await d.db.asService(async (q) =>
    (await q.query("update public.outreach_warmup_sends set placement = 'missing', checked_at = now() where status = 'sent' and placement is null and sent_at < $1::timestamptz - make_interval(mins => $2) returning id", [now.toISOString(), MISSING_AFTER_MINUTES])).rows.length,
  );
  const due = await d.db.asService(async (q) =>
    (
      await q.query<{ id: string; warmup_started_at: string | null; warmup_target: number; warmup_slow: boolean; sent_today: string; spam_recent: boolean }>(
        `select m.id, m.warmup_started_at, m.warmup_target, m.warmup_slow,
           (select count(*) from public.outreach_warmup_sends w where w.sender_id = m.id and w.parent_id is null and w.created_at >= date_trunc('day', $1::timestamptz)) as sent_today,
           exists (select 1 from public.outreach_warmup_sends w where w.sender_id = m.id and w.placement = 'spam' and w.created_at > $1::timestamptz - interval '48 hours') as spam_recent
         from public.outreach_mailboxes m
         where m.warmup_enabled and m.status <> 'error' and (m.connection_id is not null or m.pool_mailbox_id is not null) and 'modify' = any (m.capabilities)
           and (m.warmup_next_at is null or m.warmup_next_at <= $1)
         limit 1000`,
        [now.toISOString()],
      )
    ).rows,
  );
  const minute = localParts(now, "UTC").minute;
  for (const m of due) {
    if (minute < WARMUP_START_MINUTE || minute >= WARMUP_END_MINUTE) break;
    if (Number(m.sent_today) >= todayTarget(m, now, m.spam_recent)) continue;
    await enqueue("outreach_warmup_send", { mailbox_id: m.id }, { queue: SEND_QUEUE(m.id), jobKey: `outreach_warmup:${m.id}` });
    out.queued += 1;
  }
  const replies = await d.db.asService(async (q) =>
    (await q.query<{ id: string; recipient_id: string | null; recipient_seed_id: string | null }>("select id, recipient_id, recipient_seed_id from public.outreach_warmup_sends where reply_due_at <= $1 and replied_at is null and status = 'sent' limit 500", [now.toISOString()])).rows,
  );
  for (const r of replies) {
    const queue = r.recipient_id ? SEND_QUEUE(r.recipient_id) : SEED_QUEUE(r.recipient_seed_id!);
    await enqueue("outreach_warmup_send", { reply_of: r.id }, { queue, jobKey: `outreach_warmup_reply:${r.id}` });
    out.replies += 1;
  }
  return out;
}

type Party = { kind: "mailbox"; row: MailboxRow } | { kind: "seed"; id: string; provider: "gmail" | "outlook" | "yahoo"; address: string; auth: "oauth" | "imap"; secret: string; scopes: string[] };

async function seedClient(d: EngineDeps, s: Extract<Party, { kind: "seed" }>): Promise<MailClient> {
  if (d.seedClient) return d.seedClient({ id: s.id, provider: s.provider, address: s.address });
  const key = keyOf(d);
  if (!key) throw new NotReady("Seed mailboxes need CONNECTIONS_KEY.");
  const plain = open(s.secret, key);
  if (s.auth === "imap") return imapClient(s.provider, s.address, JSON.parse(plain) as ImapSecret);
  const provider = s.provider === "outlook" ? "outlook" : "gmail";
  const client =
    provider === "gmail"
      ? { clientId: process.env.GOOGLE_CLIENT_ID?.trim() ?? "", clientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "" }
      : { clientId: process.env.MICROSOFT_CLIENT_ID?.trim() ?? "", clientSecret: process.env.MICROSOFT_CLIENT_SECRET?.trim() ?? "" };
  const f = d.fetch ?? ((u: string, i: RequestInit) => fetch(u, i));
  const t = d.refresh ? await d.refresh(provider, plain, s.scopes) : await refreshAccessToken(provider, plain, client, f, s.scopes);
  return (provider === "gmail" ? gmailClient : graphClient)(t.accessToken, s.address, f);
}

async function loadSeed(q: Queryable, id: string): Promise<Extract<Party, { kind: "seed" }> | null> {
  const r = (await q.query<{ id: string; provider: "gmail" | "outlook" | "yahoo"; address: string; auth: "oauth" | "imap"; secret_ciphertext: string; scopes: string[] }>("select id, provider, address, auth, secret_ciphertext, scopes from public.outreach_seed_mailboxes where id = $1 and status = 'active'", [id])).rows[0];
  return r ? { kind: "seed", id: r.id, provider: r.provider, address: r.address, auth: r.auth, secret: r.secret_ciphertext, scopes: r.scopes } : null;
}

const firstName = (name: string | null, address: string) => (name?.trim() || address.split("@")[0]!.replace(/[._-]+/g, " ")).split(/\s+/)[0]!.replace(/^./, (c) => c.toUpperCase());

export type WarmupSendOutcome = { kind: "sent"; id: string } | { kind: "idle"; why: string };

/** One warm-up email: a new conversation from a mailbox, or a reply in one. */
export async function sendWarmup(d: EngineDeps, payload: { mailbox_id?: string; reply_of?: string }): Promise<WarmupSendOutcome> {
  if (!(await warmupOn(d))) return { kind: "idle", why: "warm-up is off" };
  const now = nowOf(d);
  const rand = randOf(d);
  if (payload.reply_of) return sendReply(d, payload.reply_of, now);
  const m = payload.mailbox_id ? await d.db.asService((q) => loadMailbox(q, payload.mailbox_id!)) : null;
  if (!m || !m.warmup_enabled || m.status === "error") return { kind: "idle", why: "not warming up" };

  // The network: opted-in mailboxes of every workspace, and staff's warm-up seeds.
  const pool = await d.db.asService(async (q) => {
    const boxes = (
      await q.query<{ id: string; workspace_id: string; address: string; provider: "gmail" | "outlook"; warmup_started_at: string | null; warmup_target: number; warmup_slow: boolean; received: string }>(
        `select m.id, m.workspace_id, m.address, m.provider, m.warmup_started_at, m.warmup_target, m.warmup_slow,
           (select count(*) from public.outreach_warmup_sends w where w.recipient_id = m.id and w.created_at >= date_trunc('day', $1::timestamptz)) as received
         from public.outreach_mailboxes m join public.workspaces ws on ws.id = m.workspace_id
         where m.warmup_enabled and m.status <> 'error' and 'modify' = any (m.capabilities) and public.workspace_is_active(ws.id)`,
        [now.toISOString()],
      )
    ).rows;
    const seeds = (
      await q.query<{ id: string; address: string; provider: "gmail" | "outlook" | "yahoo"; daily_cap: number; received: string }>(
        `select s.id, s.address, s.provider, s.daily_cap,
           (select count(*) from public.outreach_warmup_sends w where w.recipient_seed_id = s.id and w.created_at >= date_trunc('day', $1::timestamptz)) as received
         from public.outreach_seed_mailboxes s where s.status = 'active' and 'warmup' = any (s.purposes)`,
        [now.toISOString()],
      )
    ).rows;
    return [
      ...boxes.map((b): PoolMailbox => ({ id: b.id, workspaceId: b.workspace_id, domain: b.address.split("@")[1]!, provider: b.provider, receivedToday: Number(b.received), receiveCap: Math.max(5, Math.ceil(todayTarget(b, now, false) * 1.2)) })),
      ...seeds.map((s): PoolMailbox => ({ id: `seed:${s.id}`, workspaceId: null, domain: s.address.split("@")[1]!, provider: s.provider, receivedToday: Number(s.received), receiveCap: s.daily_cap })),
    ];
  });
  const history = await d.db.asService(async (q) => {
    const rows = (
      await q.query<{ rid: string; domain: string; recent: boolean; today: boolean }>(
        `select coalesce(w.recipient_id::text, 'seed:' || w.recipient_seed_id::text) as rid,
           split_part(coalesce(r.address, s.address), '@', 2) as domain,
           w.created_at > $2::timestamptz - interval '72 hours' as recent, w.created_at >= date_trunc('day', $2::timestamptz) as today
         from public.outreach_warmup_sends w
         left join public.outreach_mailboxes r on r.id = w.recipient_id
         left join public.outreach_seed_mailboxes s on s.id = w.recipient_seed_id
         where w.sender_id = $1 and w.parent_id is null and w.created_at > $2::timestamptz - interval '7 days'`,
        [m.id, now.toISOString()],
      )
    ).rows;
    const domainCounts7d = new Map<string, number>();
    for (const r of rows) domainCounts7d.set(r.domain, (domainCounts7d.get(r.domain) ?? 0) + 1);
    return { recentPairs: new Set(rows.filter((r) => r.recent).map((r) => `${m.id}>${r.rid}`)), domainCounts7d, usedToday: new Set(rows.filter((r) => r.today).map((r) => r.rid)) };
  });
  const me: PoolMailbox = { id: m.id, workspaceId: m.workspace_id, domain: m.address.split("@")[1]!, provider: m.provider, receivedToday: 0, receiveCap: 0 };
  const partner = pickPartner(me, pool, history, rand);
  // The next one, spread over the rest of the day.
  const left = Math.max(1, todayTarget(m, now, false) - 1);
  const minutesLeft = Math.max(30, WARMUP_END_MINUTE - localParts(now, "UTC").minute);
  const next = new Date(now.getTime() + (minutesLeft / left) * (0.55 + rand() * 0.9) * 60_000);
  await d.db.asService((q) => q.query("update public.outreach_mailboxes set warmup_next_at = $2 where id = $1", [m.id, next.toISOString()]));
  if (!partner) return { kind: "idle", why: "no partner" };

  const recipient = await d.db.asService(async (q) =>
    partner.id.startsWith("seed:")
      ? await loadSeed(q, partner.id.slice(5))
      : (() => q.query<{ address: string; sender_name: string | null; workspace_id: string }>("select address, sender_name, workspace_id from public.outreach_mailboxes where id = $1", [partner.id]).then((r) => r.rows[0] ?? null))(),
  );
  if (!recipient) return { kind: "idle", why: "partner gone" };
  const toAddress = "kind" in recipient ? recipient.address : recipient.address;
  const toName = "kind" in recipient ? null : recipient.sender_name;
  const seed = randomUUID();
  const email = warmupEmail(seed, { from: m.sender_name ?? firstName(null, m.address), to: firstName(toName, toAddress) });
  return deliver(d, {
    from: { kind: "mailbox", row: m },
    to: { address: toAddress, mailboxId: partner.id.startsWith("seed:") ? null : partner.id, seedId: partner.id.startsWith("seed:") ? partner.id.slice(5) : null, workspaceId: "kind" in recipient ? null : recipient.workspace_id },
    subject: email.subject,
    text: email.body,
    parent: null,
    now,
  });
}

async function sendReply(d: EngineDeps, parentId: string, now: Date): Promise<WarmupSendOutcome> {
  const p = await d.db.asService(async (q) =>
    (
      await q.query<{ id: string; conversation: string; sender_id: string | null; sender_seed_id: string | null; recipient_id: string | null; recipient_seed_id: string | null; sender_workspace_id: string | null; recipient_workspace_id: string | null; rfc_message_id: string; subject: string; recipient_thread_id: string | null; depth: number }>(
        `select w.id, w.conversation, w.sender_id, w.sender_seed_id, w.recipient_id, w.recipient_seed_id, w.sender_workspace_id, w.recipient_workspace_id,
           w.rfc_message_id, w.subject, w.recipient_thread_id, (select count(*) from public.outreach_warmup_sends x where x.conversation = w.conversation)::int as depth
         from public.outreach_warmup_sends w where w.id = $1 and w.replied_at is null`,
        [parentId],
      )
    ).rows[0],
  );
  if (!p) return { kind: "idle", why: "already replied" };
  await d.db.asService((q) => q.query("update public.outreach_warmup_sends set replied_at = now(), reply_due_at = null where id = $1", [p.id]));
  // The recipient answers the sender.
  const from: Party | null = p.recipient_id
    ? await d.db.asService(async (q) => {
        const row = await loadMailbox(q, p.recipient_id!);
        return row && row.warmup_enabled && row.status !== "error" ? ({ kind: "mailbox", row } as Party) : null;
      })
    : await d.db.asService((q) => loadSeed(q, p.recipient_seed_id!));
  if (!from) return { kind: "idle", why: "recipient gone" };
  const toAddress = await d.db.asService(async (q) =>
    p.sender_id
      ? (await q.query<{ address: string }>("select address from public.outreach_mailboxes where id = $1", [p.sender_id])).rows[0]?.address
      : (await q.query<{ address: string }>("select address from public.outreach_seed_mailboxes where id = $1", [p.sender_seed_id])).rows[0]?.address,
  );
  if (!toAddress) return { kind: "idle", why: "sender gone" };
  const fromName = from.kind === "mailbox" ? (from.row.sender_name ?? firstName(null, from.row.address)) : firstName(null, from.address);
  const r = warmupReply(p.id, p.subject, fromName);
  return deliver(d, {
    from,
    to: { address: toAddress, mailboxId: p.sender_id, seedId: p.sender_seed_id, workspaceId: p.sender_workspace_id },
    subject: r.subject,
    text: r.body,
    parent: { id: p.id, conversation: p.conversation, rfc: p.rfc_message_id, threadId: p.recipient_thread_id },
    now,
  });
}

async function deliver(
  d: EngineDeps,
  x: { from: Party; to: { address: string; mailboxId: string | null; seedId: string | null; workspaceId: string | null }; subject: string; text: string; parent: { id: string; conversation: string; rfc: string; threadId: string | null } | null; now: Date },
): Promise<WarmupSendOutcome> {
  const fromAddress = x.from.kind === "mailbox" ? x.from.row.address : x.from.address;
  const fromName = x.from.kind === "mailbox" ? (x.from.row.sender_name ?? firstName(null, fromAddress)) : firstName(null, fromAddress);
  const rfc = newMessageId(fromAddress);
  const id = await d.db.asService(async (q) =>
    (
      await q.query<{ id: string }>(
        `insert into public.outreach_warmup_sends (sender_id, sender_seed_id, recipient_id, recipient_seed_id, sender_workspace_id, recipient_workspace_id, conversation, parent_id, rfc_message_id, subject, status)
         values ($1, $2, $3, $4, $5, $6, coalesce($7::uuid, gen_random_uuid()), $8, $9, $10, 'sending') returning id`,
        [
          x.from.kind === "mailbox" ? x.from.row.id : null,
          x.from.kind === "seed" ? x.from.id : null,
          x.to.mailboxId,
          x.to.seedId,
          x.from.kind === "mailbox" ? x.from.row.workspace_id : null,
          x.to.workspaceId,
          x.parent?.conversation ?? null,
          x.parent?.id ?? null,
          rfc,
          x.subject.slice(0, 200),
        ],
      )
    ).rows[0]!.id,
  );
  try {
    const client = x.from.kind === "mailbox" ? await openClient(d, x.from.row) : await seedClient(d, x.from);
    const raw = await buildMime({ fromName, fromAddress, to: x.to.address, subject: x.subject, text: x.text, messageId: rfc, inReplyTo: x.parent?.rfc ?? null, references: x.parent ? [x.parent.rfc] : [] });
    const sent = await client.send(raw, { threadId: x.parent?.threadId ?? null, rfcMessageId: rfc });
    await d.db.asService((q) =>
      q.query("update public.outreach_warmup_sends set status = 'sent', sent_at = $2, provider_message_id = $3, provider_thread_id = $4, rfc_message_id = $5 where id = $1", [id, x.now.toISOString(), sent.providerMessageId, sent.providerThreadId, sent.rfcMessageId.slice(0, 500)]),
    );
    return { kind: "sent", id };
  } catch (e) {
    const refused = e instanceof ReconnectError || e instanceof RejectedError || e instanceof NotReady || (e instanceof ProviderError && e.status >= 400 && e.status < 500);
    await d.db.asService((q) => q.query("update public.outreach_warmup_sends set status = $2 where id = $1", [id, refused ? "failed" : "unknown"]));
    if (e instanceof ReconnectError || e instanceof NotReady) return { kind: "idle", why: (e as Error).message };
    throw e;
  }
}

/**
 * The recipient's side: a warm-up email (or reply) arrived. Records where it
 * landed, engages with it like a person and maybe schedules a reply. True
 * when the message is warm-up mail (so it stays out of the Unibox).
 */
export async function onWarmupMail(d: EngineDeps, m: MailboxRow, ref: MessageRef, mail: Inbound, client: MailClient): Promise<boolean> {
  const ids = [mail.rfcMessageId, mail.inReplyTo, ...mail.references].filter((x): x is string => Boolean(x));
  if (!ids.length) return false;
  const w = await d.db.asService(async (q) =>
    (await q.query<{ id: string; recipient_id: string | null; placement: string | null }>("select id, recipient_id, placement from public.outreach_warmup_sends where rfc_message_id = any ($1::text[]) order by (rfc_message_id = $2) desc limit 1", [ids, mail.rfcMessageId ?? ""])).rows[0],
  );
  if (!w) return false;
  if (w.recipient_id !== m.id || w.placement) return true;
  await engage(d, w.id, ref, client, m.warmup_enabled && (await warmupOn(d)));
  return true;
}

/** Engages with one warm-up email in the recipient's mailbox. */
async function engage(d: EngineDeps, sendId: string, ref: MessageRef, client: MailClient, active: boolean) {
  const now = nowOf(d);
  const inSpam = ref.folder === "spam";
  const e = engagementFor(sendId, { inSpam });
  if (active && !e.neglect) {
    try {
      await client.modify(ref.providerMessageId, { read: e.markRead, important: e.markImportant, toInbox: e.rescue });
    } catch {
      /* engagement is best effort */
    }
  }
  const depth = await d.db.asService(async (q) => (await q.query<{ n: number }>("select count(*)::int as n from public.outreach_warmup_sends where conversation = (select conversation from public.outreach_warmup_sends where id = $1)", [sendId])).rows[0]?.n ?? 1);
  const replyAt = active && e.reply && depth < 4 ? new Date(now.getTime() + (45 + Math.floor(randOf(d)() * 255)) * 60_000) : null;
  await d.db.asService((q) =>
    q.query(
      "update public.outreach_warmup_sends set placement = $2, rescued = $3, opened = $4, important = $5, reply_due_at = $6, recipient_message_id = $7, recipient_thread_id = $8, checked_at = now() where id = $1",
      [sendId, ref.folder, active && e.rescue && inSpam, active && e.markRead, active && e.markImportant, replyAt?.toISOString() ?? null, ref.providerMessageId.slice(0, 500), ref.providerThreadId?.slice(0, 500) ?? null],
    ),
  );
}

/** Seeds don't sync: every few minutes, warm-up emails sent to them are looked up by Message-ID. */
export async function checkSeedWarmup(d: EngineDeps): Promise<number> {
  const rows = await d.db.asService(async (q) =>
    (await q.query<{ id: string; recipient_seed_id: string; rfc_message_id: string }>("select id, recipient_seed_id, rfc_message_id from public.outreach_warmup_sends where recipient_seed_id is not null and status = 'sent' and placement is null order by sent_at limit 100")).rows,
  );
  let n = 0;
  const active = await warmupOn(d);
  for (const r of rows) {
    const seed = await d.db.asService((q) => loadSeed(q, r.recipient_seed_id));
    if (!seed) continue;
    try {
      const client = await seedClient(d, seed);
      const ref = await client.findByRfcId(r.rfc_message_id);
      if (!ref) continue;
      await engage(d, r.id, ref, client, active);
      n += 1;
    } catch {
      /* try again next time */
    }
  }
  return n;
}

export { seedClient, loadSeed };
