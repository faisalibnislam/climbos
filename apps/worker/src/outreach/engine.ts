// climbOS outreach engine: sending.
//
// Design (adapted from Warmbly's sending engine, Apache-2.0, see NOTICE):
// - outreach_tick (cron, every minute) finds mailboxes with work that are due
//   (next_send_at passed), orders them fairly across workspaces, and queues
//   one outreach_send job per mailbox on that mailbox's own queue
//   (outreach_mb:<id>), keyed so a mailbox never has two waiting. That is the
//   back-pressure: a slow provider only slows its own mailbox.
// - outreach_send sends at most one email: a reply the owner clicked Send on,
//   else a due follow-up from this mailbox, else a due follow-on (subsequence)
//   email, else the next first email from the campaign this mailbox served
//   least recently. It then sets next_send_at to the minimum gap plus a random
//   extra, or to the next opening of the sending window.
// - Exactly once: the outgoing outreach_messages row is inserted with a unique
//   idempotency_key ("<item>:<step>") and the item is claimed (send_token)
//   before the provider is called. A refusal before sending frees both; any
//   other failure leaves them, so the email is never sent again by itself
//   until a person checks the Sent folder (resolve_outreach_send).
// - Nothing cold goes out unless the campaign's approval still matches
//   (outreach_approval_matches), the workspace and campaign aren't paused,
//   the address was checked (Reacher), the pre-send checks pass, and the
//   mailbox's, campaign's and provider's daily limits have room.

import {
  autoPauseReason,
  blocks,
  decideWinner,
  healthScore,
  hostFromMx,
  inWindow,
  isTimeZone,
  jitterOpen,
  localParts,
  mailboxCap,
  nextOpenAll,
  nextSendAfter,
  nextWindowOpen,
  pickCampaign,
  pickLead,
  pickVariant,
  preSendChecks,
  providerBudget,
  renderEmail,
  resolveSettings,
  startOfLocalDay,
  fairOrder,
  warmupCeiling,
  warmupProgress,
  type CampaignSettings,
  type CampaignStep,
  type LeadCandidate,
  type RecipientHost,
  type SendWindow,
  type VariantKey,
  type VariantState,
} from "@climbos/outreach";
import { openPixel, rewriteLinks, textToHtml } from "@climbos/outreach/tracking";
import { unsubscribeToken } from "@climbos/journeys";
import type { OutreachVars, PersonalMessage } from "@climbos/leads/outreach";
import { randomUUID } from "@climbos/platform/crypto";
import type { Queryable } from "../db";
import { ProviderError, ReconnectError, RejectedError } from "../tasks/own-mailbox";
import { loadMailbox, MAILBOX_COLUMNS, NotReady, nowOf, openClient, randOf, trackingOf, unsubscribeOf, type EngineDeps, type MailboxRow } from "./deps";
import { buildMime, newMessageId } from "./mime";
import type { MailClient } from "./providers";

export const SEND_QUEUE = (mailboxId: string) => `outreach_mb:${mailboxId}`;
export const UNCONFIRMED_AFTER_MINUTES = 15;
const IDLE_RECHECK_MINUTES = 15;
const SYNC_EVERY_MINUTES = 3;

const errorText = (e: unknown) => (e instanceof Error ? e.message : "Unknown error").slice(0, 500);

/** graphile_worker.add_job through SQL (the worker's own database). */
async function defaultEnqueue(d: EngineDeps, task: string, payload: Record<string, unknown>, o: { queue: string; jobKey: string; runAt?: Date }) {
  await d.db.asService((q) =>
    q.query("select graphile_worker.add_job(identifier => $1, payload => $2::json, queue_name => $3, run_at => $4, max_attempts => 1, job_key => $5, job_key_mode => 'preserve_run_at')", [
      task,
      JSON.stringify(payload),
      o.queue,
      (o.runAt ?? new Date()).toISOString(),
      o.jobKey,
    ]),
  );
}

const enqueueOf = (d: EngineDeps) => d.enqueue ?? ((t: string, p: Record<string, unknown>, o: { queue: string; jobKey: string; runAt?: Date }) => defaultEnqueue(d, t, p, o));

// ---------------------------------------------------------------------------
// The tick
// ---------------------------------------------------------------------------

export type TickSummary = { queuedSends: number; queuedSyncs: number; unconfirmed: number; reminders: number };

/** Every minute: surface unconfirmed sends, wake snoozed threads, and queue each due mailbox's next job, fairly. */
export async function runOutreachTick(d: EngineDeps, opts: { limit?: number } = {}): Promise<TickSummary> {
  const now = nowOf(d);
  const summary: TickSummary = { queuedSends: 0, queuedSyncs: 0, unconfirmed: await surfaceUnconfirmed(d), reminders: await wakeThreads(d) };
  const due = await d.db.asService(async (q) =>
    (
      await q.query<{ id: string; workspace_id: string; due: string }>(
        `select m.id, m.workspace_id, coalesce(m.next_send_at, m.created_at) as due
         from public.outreach_mailboxes m
         where m.status <> 'error' and (m.connection_id is not null or m.pool_mailbox_id is not null) and 'send' = any (m.capabilities)
           and (
             exists (select 1 from public.outreach_messages r where r.mailbox_id = m.id and r.status = 'queued' and r.direction = 'out')
             or (m.status = 'active' and (m.next_send_at is null or m.next_send_at <= $1)
                 and not coalesce((select s.paused from public.outreach_settings s where s.workspace_id = m.workspace_id), false)
                 and exists (
                   select 1 from public.outreach_batches b
                   where b.engine = 'v2' and b.status in ('approved', 'sending') and b.paused_at is null and m.id = any (b.mailbox_ids)
                     and exists (select 1 from public.outreach_items i where i.batch_id = b.id and i.send_token is null and (
                       (i.status = 'queued' and (i.send_after is null or i.send_after <= $1))
                       or (i.status = 'emailed' and (i.mailbox_id = m.id or i.mailbox_id is null) and i.next_send_at <= $1)
                       or (i.sub_next_at <= $1 and i.mailbox_id = m.id))))))
         order by due
         limit 2000`,
        [now.toISOString()],
      )
    ).rows,
  );
  const enqueue = enqueueOf(d);
  for (const m of fairOrder(due.map((r) => ({ mailboxId: r.id, workspaceId: r.workspace_id, dueAt: new Date(r.due).getTime() })), opts.limit ?? 300)) {
    await enqueue("outreach_send", { mailbox_id: m.mailboxId }, { queue: SEND_QUEUE(m.mailboxId), jobKey: `outreach_send:${m.mailboxId}` });
    summary.queuedSends += 1;
  }
  const syncs = await d.db.asService(async (q) =>
    (
      await q.query<{ id: string }>(
        `select m.id from public.outreach_mailboxes m
         where m.status <> 'error' and (m.connection_id is not null or m.pool_mailbox_id is not null) and 'read' = any (m.capabilities)
           and (m.last_synced_at is null or m.last_synced_at < $1::timestamptz - make_interval(mins => $2))
         order by m.last_synced_at nulls first limit 500`,
        [now.toISOString(), SYNC_EVERY_MINUTES],
      )
    ).rows,
  );
  for (const s of syncs) {
    await enqueue("outreach_sync", { mailbox_id: s.id }, { queue: SEND_QUEUE(s.id), jobKey: `outreach_sync:${s.id}` });
    summary.queuedSyncs += 1;
  }
  return summary;
}

/** Sends a run left mid-way: after 15 minutes they become "unknown" and a person is asked to check the Sent folder. */
async function surfaceUnconfirmed(d: EngineDeps): Promise<number> {
  return d.db.asService(async (q) => {
    const { rows } = await q.query<{ id: string; item_id: string | null; batch_id: string | null; workspace_id: string; to_address: string | null }>(
      `update public.outreach_messages set status = 'unknown', error = coalesce(error, 'climbOS couldn''t confirm this email went out.'), updated_at = now()
       where status = 'sending' and created_at < now() - make_interval(mins => $1)
       returning id, item_id, batch_id, workspace_id, to_address`,
      [UNCONFIRMED_AFTER_MINUTES],
    );
    for (const r of rows) {
      if (r.item_id) await q.query("update public.outreach_items set outcome = 'check_sent_folder', updated_at = now() where id = $1 and send_token is not null", [r.item_id]);
      if (r.batch_id)
        await q.query("update public.outreach_batches set last_error = $2 where id = $1", [
          r.batch_id,
          `climbOS couldn't confirm whether its email to ${r.to_address ?? "someone"} went out, so it won't send it again by itself. Check your mailbox's Sent folder.`,
        ]);
    }
    return rows.length;
  });
}

/** Snoozed threads come back unread; reminders become notifications. */
async function wakeThreads(d: EngineDeps): Promise<number> {
  return d.db.asService(async (q) => {
    await q.query("update public.outreach_threads set snoozed_until = null, unread = true, updated_at = now() where snoozed_until is not null and snoozed_until <= now()");
    const { rows } = await q.query<{ id: string; workspace_id: string; counterpart_name: string | null; counterpart: string | null; subject: string | null }>(
      "update public.outreach_threads set remind_at = null, unread = true, updated_at = now() where remind_at is not null and remind_at <= now() returning id, workspace_id, counterpart_name, counterpart, subject",
    );
    for (const t of rows) {
      await q.query("select public.notify($1, 'outreach.reminder', $2, $3, public.workspace_path($1, $4), 'editors')", [
        t.workspace_id,
        `Reminder: ${t.counterpart_name ?? t.counterpart ?? "a conversation"}`.slice(0, 200),
        (t.subject ?? "").slice(0, 300),
        `outreach/unibox?thread=${t.id}`,
      ]);
    }
    return rows.length;
  });
}

// ---------------------------------------------------------------------------
// One send
// ---------------------------------------------------------------------------

export type SendOutcome =
  | { kind: "sent"; what: "reply" | "follow_up" | "subsequence" | "first"; messageId: string }
  | { kind: "idle"; why: string }
  | { kind: "held"; why: string }
  | { kind: "reconnect" };

type Sender = { senderName: string; postalAddress: string; timeZone: string | null };

async function senderOf(q: Queryable, ws: string): Promise<Sender> {
  const r = (await q.query<{ sender_name: string | null; postal_address: string | null; time_zone: string | null }>("select sender_name, postal_address, time_zone from public.outreach_sender($1)", [ws])).rows[0];
  return { senderName: r?.sender_name ?? "", postalAddress: r?.postal_address ?? "", timeZone: r?.time_zone ?? null };
}

const mailboxWindow = (m: MailboxRow, fallbackTz: string | null): SendWindow => ({
  days: m.send_days,
  startMinute: m.send_start_minute,
  endMinute: m.send_end_minute,
  timeZone: isTimeZone(m.time_zone) ? m.time_zone : fallbackTz,
});

async function setNext(d: EngineDeps, m: MailboxRow, at: Date | null, sent: boolean) {
  await d.db.asService((q) =>
    q.query(`update public.outreach_mailboxes set next_send_at = $2, last_sent_at = case when $3 then now() else last_sent_at end, updated_at = now() where id = $1`, [m.id, at ? at.toISOString() : null, sent]),
  );
}

/** Emails this mailbox sent since the start of its local day: cold (first emails, follow-ups, follow-ons) and everything. */
async function todayCounts(q: Queryable, m: MailboxRow, since: Date): Promise<{ cold: number; all: number }> {
  const r = (
    await q.query<{ cold: string; all: string }>(
      `select count(*) filter (where kind in ('campaign', 'subsequence')) as cold, count(*) as all
       from public.outreach_messages where mailbox_id = $1 and direction = 'out' and status in ('sending', 'sent', 'unknown') and created_at >= $2`,
      [m.id, since.toISOString()],
    )
  ).rows[0];
  const warm = (await q.query<{ n: string }>("select count(*) as n from public.outreach_warmup_sends where sender_id = $1 and created_at >= $2", [m.id, since.toISOString()])).rows[0];
  return { cold: Number(r?.cold ?? 0), all: Number(r?.all ?? 0) + Number(warm?.n ?? 0) };
}

/** The mailbox's next job: one email at most. */
export async function sendNext(d: EngineDeps, mailboxId: string): Promise<SendOutcome> {
  const now = nowOf(d);
  const m = await d.db.asService((q) => loadMailbox(q, mailboxId));
  if (!m || m.status === "error" || !(m.connection_id || m.pool_mailbox_id)) return { kind: "idle", why: "mailbox not usable" };
  let client: MailClient | null = null;
  const getClient = async () => (client ??= await openClient(d, m));
  try {
    // 1. A reply the owner clicked Send on goes first, whatever the hour.
    const reply = await sendQueuedReply(d, m, getClient);
    if (reply) return reply;
    if (m.status !== "active") return { kind: "idle", why: "paused" };
    if (m.next_send_at && new Date(m.next_send_at).getTime() > now.getTime()) return { kind: "idle", why: "not due" };

    const sender = await d.db.asService((q) => senderOf(q, m.workspace_id));
    const paused = await d.db.asService(async (q) => (await q.query<{ paused: boolean }>("select paused from public.outreach_settings where workspace_id = $1", [m.workspace_id])).rows[0]?.paused === true);
    if (paused) return { kind: "held", why: "Outreach is paused for this workspace." };
    if (!sender.postalAddress.trim()) return hold(d, m, "Sending is waiting for your business's postal address: every email has to show it. Add it in Business profile.");
    const unsubscribe = unsubscribeOf(d);
    if (!unsubscribe) return { kind: "held", why: "Sending is waiting while climbOS finishes setting up unsubscribe links." };

    const win = mailboxWindow(m, sender.timeZone);
    if (!inWindow(now, win)) {
      const open = nextWindowOpen(now, win);
      await setNext(d, m, open ? jitterOpen(open, randOf(d)) : new Date(now.getTime() + 86_400_000), false);
      return { kind: "idle", why: "outside sending hours" };
    }
    const dayStart = startOfLocalDay(now, win.timeZone);
    const counts = await d.db.asService((q) => todayCounts(q, m, dayStart));
    const warm = warmupGate(m, now);
    const limits = await d.db.asService((q) => sendingLimits(q, m, dayStart));
    const cap = Math.min(
      mailboxCap({ dailyLimit: m.daily_limit, platformMax: limits.platformMax, band: (m.health?.band as "healthy") ?? "healthy", warmupCeiling: warm }),
      limits.poolCap ?? Number.POSITIVE_INFINITY,
    );
    if (counts.cold >= cap || counts.all >= providerBudget(m.provider) || limits.domainSent >= limits.domainMax) {
      const tomorrow = nextWindowOpen(new Date(dayStart.getTime() + 86_400_000 + 3_600_000), win);
      await setNext(d, m, tomorrow ? jitterOpen(tomorrow, randOf(d)) : null, false);
      return { kind: "idle", why: "daily limit reached" };
    }

    const ctx: SendContext = { d, m, now, sender, unsubscribe, getClient };
    const out = (await sendFollowUp(ctx)) ?? (await sendSubsequence(ctx)) ?? (await sendFirst(ctx));
    if (out?.kind === "sent") {
      await setNext(d, m, nextSendAfter(now, { minGapMinutes: m.min_gap_minutes, randomGapMinutes: m.random_gap_minutes }, randOf(d)), true);
      return out;
    }
    await setNext(d, m, new Date(now.getTime() + IDLE_RECHECK_MINUTES * 60_000), false);
    return out ?? { kind: "idle", why: "nothing due" };
  } catch (e) {
    if (e instanceof ReconnectError) return { kind: "reconnect" };
    if (e instanceof NotReady) {
      // A pool mailbox that can't send now (switched off, paused by staff): look again in a while, not every minute.
      if (m.source === "managed") await setNext(d, m, new Date(now.getTime() + IDLE_RECHECK_MINUTES * 60_000), false);
      return { kind: "held", why: e.message };
    }
    if (e instanceof ProviderError) {
      d.log?.warn("mailbox provider error; trying again later", { status: e.status, mailbox_id: m.id });
      await d.db.asService((q) => q.query("update public.outreach_mailboxes set sync_error = $2, next_send_at = $3 where id = $1", [m.id, errorText(e), new Date(now.getTime() + (e.status === 429 ? 30 : 5) * 60_000).toISOString()]));
      return { kind: "held", why: errorText(e) };
    }
    throw e;
  }
}

type Limits = { platformMax: number; poolCap: number | null; domainMax: number; domainSent: number };

/**
 * The limits beyond the mailbox's own: the platform's per-mailbox maximum, a
 * climbOS pool mailbox's cap (staff cap and warm-up stage), and the sending
 * domain's cold emails today across all its mailboxes (free-mail domains are
 * shared by everyone, so only the mailbox limits apply there).
 */
async function sendingLimits(q: Queryable, m: MailboxRow, since: Date): Promise<Limits> {
  const domain = m.address.split("@")[1] ?? "";
  const r = (
    await q.query<{ platform_max: number; pool_cap: number | null; domain_max: number; domain_sent: string; free_mail: boolean }>(
      `select public.outreach_mailbox_daily_max() as platform_max,
         (select public.outreach_pool_cap(p) from public.outreach_pool_mailboxes p where p.id = $1::uuid) as pool_cap,
         public.outreach_domain_daily_max() as domain_max,
         public.is_free_mail('x@' || $2::text) as free_mail,
         (select count(*) from public.outreach_messages x join public.outreach_mailboxes b on b.id = x.mailbox_id
          where split_part(b.address, '@', 2) = $2::text and x.direction = 'out' and x.kind in ('campaign', 'subsequence')
            and x.status in ('sending', 'sent', 'unknown') and x.created_at >= $3::timestamptz) as domain_sent`,
      [m.pool_mailbox_id, domain, since.toISOString()],
    )
  ).rows[0]!;
  return {
    platformMax: Number(r.platform_max ?? 50),
    poolCap: m.source === "managed" ? Number(r.pool_cap ?? 0) : null,
    domainMax: r.free_mail ? Number.POSITIVE_INFINITY : Number(r.domain_max ?? 150),
    domainSent: r.free_mail ? 0 : Number(r.domain_sent ?? 0),
  };
}

/** While a mailbox is warming up (and warm-up is on), campaigns may only send a little (null when no ceiling applies). */
function warmupGate(m: MailboxRow, now: Date): number | null {
  if (!m.warmup_enabled || !m.warmup_started_at) return null;
  const p = warmupProgress(new Date(m.warmup_started_at), now, m.warmup_slow);
  if (p.ready) return null;
  return warmupCeiling(p.day, 0, m.daily_limit);
}

async function hold(d: EngineDeps, m: MailboxRow, why: string): Promise<SendOutcome> {
  await d.db.asService((q) =>
    q.query("update public.outreach_batches set last_error = $2 where engine = 'v2' and status in ('approved', 'sending') and $1 = any (mailbox_ids) and last_error is distinct from $2", [m.id, why]),
  );
  return { kind: "held", why };
}

type SendContext = {
  d: EngineDeps;
  m: MailboxRow;
  now: Date;
  sender: Sender;
  unsubscribe: { secret: string; appUrl: string };
  getClient: () => Promise<MailClient>;
};

type CampaignRow = {
  id: string;
  workspace_id: string;
  steps: CampaignStep[];
  settings: CampaignSettings;
  sender_snapshot: Record<string, { sender_name?: string; signature?: string | null }> | null;
  variant_state: VariantState;
  approved_at: string | null;
};

type ItemRow = {
  id: string;
  batch_id: string;
  contact_id: string;
  company_id: string | null;
  email: string;
  vars: OutreachVars;
  message: PersonalMessage | null;
  status: string;
  steps_sent: number;
  next_send_at: string | null;
  thread_ref: string | null;
  message_ids: string[];
  extra_threads: { message_id: string; thread_ref: string | null }[];
  mailbox_id: string | null;
  variants: string[];
  recipient_tz: string | null;
  sub_label: string | null;
  sub_sent: number;
  email_status: string | null;
};

const ITEM_COLUMNS = `i.id, i.batch_id, i.contact_id, i.company_id, i.email, i.vars, i.message, i.status, i.steps_sent, i.next_send_at, i.thread_ref, i.message_ids,
  i.extra_threads, i.mailbox_id, i.variants, i.recipient_tz, i.sub_label, i.sub_sent, c.email_status`;

const CAMPAIGN_COLUMNS = "b.id, b.workspace_id, b.steps, b.settings, b.sender_snapshot, b.variant_state, b.approved_at";

async function approvalMatches(q: Queryable, batchId: string): Promise<boolean> {
  return (await q.query<{ ok: boolean }>("select public.outreach_approval_matches($1) as ok", [batchId])).rows[0]?.ok === true;
}

/** The recipient's working hours for this campaign: their own zone when known (and the campaign wants it), else the campaign's. */
function recipientWindow(c: CampaignRow, it: Pick<ItemRow, "recipient_tz">, fallbackTz: string | null): SendWindow {
  const s = resolveSettings(c.settings, fallbackTz);
  const tz = s.window.recipientTime && isTimeZone(it.recipient_tz) ? it.recipient_tz : s.window.timeZone;
  return { days: s.window.days, startMinute: s.window.startMinute, endMinute: s.window.endMinute, timeZone: tz };
}

async function sendFollowUp(ctx: SendContext): Promise<SendOutcome | null> {
  const { d, m, now } = ctx;
  const due = await d.db.asService(async (q) =>
    (
      await q.query<ItemRow & { c: CampaignRow }>(
        `select ${ITEM_COLUMNS}, to_jsonb(b.*) as c
         from public.outreach_items i
         join public.outreach_batches b on b.id = i.batch_id
         left join public.contacts c on c.id = i.contact_id
         where b.engine = 'v2' and b.status in ('approved', 'sending') and b.paused_at is null and $1 = any (b.mailbox_ids)
           and i.status = 'emailed' and (i.mailbox_id = $1 or i.mailbox_id is null) and i.next_send_at <= $2 and i.send_token is null
         order by i.next_send_at limit 20`,
        [m.id, now.toISOString()],
      )
    ).rows,
  );
  for (const it of due) {
    const c = it.c;
    if (it.steps_sent >= c.steps.length) {
      await d.db.asService((q) => markItem(q, c.workspace_id, it.id, "finished", "no_reply"));
      continue;
    }
    const stop = await d.db.asService(async (q) => (await q.query<{ r: string | null }>("select public.outreach_item_stop_reason(i) as r from public.outreach_items i where i.id = $1", [it.id])).rows[0]?.r ?? null);
    if (stop) {
      await d.db.asService((q) => markItem(q, c.workspace_id, it.id, "stopped", stop));
      continue;
    }
    const win = recipientWindow(c, it, ctx.sender.timeZone);
    if (!inWindow(now, win)) {
      const next = nextOpenAll(now, [win]);
      await d.db.asService((q) => q.query("update public.outreach_items set next_send_at = $2 where id = $1 and send_token is null", [it.id, (next ?? new Date(now.getTime() + 86_400_000)).toISOString()]));
      continue;
    }
    if (!(await d.db.asService((q) => approvalMatches(q, c.id)))) {
      await d.db.asService((q) => q.query("update public.outreach_batches set last_error = $2 where id = $1", [c.id, HOLD_MESSAGE]));
      continue;
    }
    const out = await sendStep(ctx, c, it, it.steps_sent, "campaign");
    if (out) return out;
  }
  return null;
}

const HOLD_MESSAGE = "The approval no longer matches this campaign (did the sender details change?). Cancel it and build a new one.";

async function sendSubsequence(ctx: SendContext): Promise<SendOutcome | null> {
  const { d, m, now } = ctx;
  const due = await d.db.asService(async (q) =>
    (
      await q.query<ItemRow & { c: CampaignRow }>(
        `select ${ITEM_COLUMNS}, to_jsonb(b.*) as c
         from public.outreach_items i
         join public.outreach_batches b on b.id = i.batch_id
         left join public.contacts c on c.id = i.contact_id
         where b.engine = 'v2' and b.status in ('approved', 'sending', 'done') and b.paused_at is null
           and i.mailbox_id = $1 and i.sub_next_at <= $2 and i.send_token is null and i.sub_label is not null
         order by i.sub_next_at limit 10`,
        [m.id, now.toISOString()],
      )
    ).rows,
  );
  for (const it of due) {
    const c = it.c;
    const sub = resolveSettings(c.settings, null).subsequences.find((s) => s.label === it.sub_label);
    const step = sub?.steps[it.sub_sent];
    const stop = await d.db.asService(async (q) => (await q.query<{ r: string | null }>("select public.outreach_item_stop_reason(i) as r from public.outreach_items i where i.id = $1", [it.id])).rows[0]?.r ?? null);
    if (!sub || !step || stop || !(await d.db.asService((q) => approvalMatches(q, c.id)))) {
      await d.db.asService((q) => q.query("update public.outreach_items set sub_next_at = null where id = $1", [it.id]));
      continue;
    }
    const win = recipientWindow(c, it, ctx.sender.timeZone);
    if (!inWindow(now, win)) {
      const next = nextOpenAll(now, [win]);
      await d.db.asService((q) => q.query("update public.outreach_items set sub_next_at = $2 where id = $1", [it.id, (next ?? new Date(now.getTime() + 86_400_000)).toISOString()]));
      continue;
    }
    const out = await sendStep(ctx, c, it, it.sub_sent, "subsequence", { subject: step.subject ?? null, body: step.body });
    if (out) return out;
  }
  return null;
}

async function sendFirst(ctx: SendContext): Promise<SendOutcome | null> {
  const { d, m, now } = ctx;
  const campaigns = await d.db.asService(async (q) =>
    (
      await q.query<CampaignRow & { last_sent: string | null }>(
        `select ${CAMPAIGN_COLUMNS},
           (select max(x.created_at) from public.outreach_messages x where x.batch_id = b.id and x.mailbox_id = $1 and x.kind = 'campaign' and x.step = 0) as last_sent
         from public.outreach_batches b
         where b.engine = 'v2' and b.status in ('approved', 'sending') and b.paused_at is null and $1 = any (b.mailbox_ids)
           and exists (select 1 from public.outreach_items i where i.batch_id = b.id and i.status = 'queued' and i.send_token is null and (i.send_after is null or i.send_after <= $2))
         order by b.approved_at limit 50`,
        [m.id, now.toISOString()],
      )
    ).rows,
  );
  const turns = [];
  for (const c of campaigns) {
    const s = resolveSettings(c.settings, ctx.sender.timeZone);
    let remaining = Number.POSITIVE_INFINITY;
    if (s.dailyLimit !== null) {
      const since = startOfLocalDay(now, s.window.timeZone);
      const n = await d.db.asService(async (q) => Number((await q.query<{ n: string }>("select count(*) as n from public.outreach_messages where batch_id = $1 and kind = 'campaign' and step = 0 and status <> 'failed' and created_at >= $2", [c.id, since.toISOString()])).rows[0]?.n ?? 0));
      remaining = s.dailyLimit - n;
    }
    turns.push({ id: c.id, lastSentAt: c.last_sent ? new Date(c.last_sent).getTime() : null, remainingToday: remaining, approvedAt: c.approved_at ? new Date(c.approved_at).getTime() : 0 });
  }
  const tried = new Set<string>();
  for (let attempt = 0; attempt < 3; attempt++) {
    const turn = pickCampaign(turns.filter((t) => !tried.has(t.id)));
    if (!turn) return null;
    tried.add(turn.id);
    const c = campaigns.find((x) => x.id === turn.id)!;
    if (!(await d.db.asService((q) => approvalMatches(q, c.id)))) {
      await d.db.asService((q) => q.query("update public.outreach_batches set last_error = $2 where id = $1", [c.id, HOLD_MESSAGE]));
      continue;
    }
    const s = resolveSettings(c.settings, ctx.sender.timeZone);
    const cands = await d.db.asService(async (q) =>
      (
        await q.query<ItemRow>(
          `select ${ITEM_COLUMNS} from public.outreach_items i left join public.contacts c on c.id = i.contact_id
           where i.batch_id = $1 and i.status = 'queued' and i.send_token is null and (i.send_after is null or i.send_after <= $2)
           order by i.created_at, i.id limit 25`,
          [c.id, now.toISOString()],
        )
      ).rows,
    );
    const open = cands.filter((it) => inWindow(now, recipientWindow(c, it, ctx.sender.timeZone)));
    if (!open.length) continue;
    const leads: LeadCandidate[] = [];
    for (const [i, it] of open.entries()) {
      const domain = it.email.split("@")[1] ?? "";
      leads.push({ id: it.id, domain, host: s.providerMatching ? await hostOf(d, domain) : null, order: i });
    }
    const lastDomain = await d.db.asService(async (q) => (await q.query<{ to_address: string | null }>("select to_address from public.outreach_messages where mailbox_id = $1 and direction = 'out' order by created_at desc limit 1", [m.id])).rows[0]?.to_address?.split("@")[1] ?? null);
    // Up to a few leads: one that fails its address check or pre-send checks is skipped, and the next tried.
    const order = [...leads];
    for (let k = 0; k < 5 && order.length; k++) {
      const pick = pickLead(order, { provider: m.provider, lastDomain }, s.providerMatching)!;
      order.splice(order.indexOf(pick), 1);
      const it = open.find((x) => x.id === pick.id)!;
      // Unsubscribed, suppressed (this workspace's list or the platform's), consent withdrawn or erased since approval: never emailed.
      const stop = await d.db.asService(async (q) => (await q.query<{ r: string | null }>("select public.outreach_item_stop_reason(i) as r from public.outreach_items i where i.id = $1", [it.id])).rows[0]?.r ?? null);
      if (stop) {
        await d.db.asService((q) => markItem(q, c.workspace_id, it.id, "skipped", stop));
        continue;
      }
      if (!(await addressOk(d, c, it, s.allowRisky))) continue;
      const out = await sendStep(ctx, c, it, 0, "campaign");
      if (out) return out;
    }
  }
  return null;
}

const hostCache = new Map<string, { host: RecipientHost; until: number }>();

async function hostOf(d: EngineDeps, domain: string): Promise<RecipientHost> {
  if (!d.mx || !domain) return null;
  const c = hostCache.get(domain);
  if (c && c.until > Date.now()) return c.host;
  let host: RecipientHost = null;
  try {
    host = hostFromMx(await d.mx(domain));
  } catch {
    host = null;
  }
  hostCache.set(domain, { host, until: Date.now() + 86_400_000 });
  return host;
}

/** Addresses are checked before the first email: valid always, risky only when the campaign allows it, invalid never. */
async function addressOk(d: EngineDeps, c: CampaignRow, it: ItemRow, allowRisky: boolean): Promise<boolean> {
  let status = it.email_status ?? "unverified";
  if (status !== "valid" && status !== "risky" && status !== "invalid") {
    if (!d.verify) {
      await d.db.asService((q) => markItem(q, c.workspace_id, it.id, "skipped", "not_verified"));
      return false;
    }
    try {
      status = await d.verify(it.email);
    } catch {
      return false;
    }
    await d.db.asService((q) =>
      q.query("update public.contacts set email_status = $3 where id = $1 and workspace_id = $2 and lower(email) = $4", [it.contact_id, c.workspace_id, status === "unknown" ? "unverified" : status, it.email]).then(() =>
        q.query("update public.outreach_items set verified_at = now() where id = $1", [it.id]),
      ),
    );
  }
  if (status === "valid" || (status === "risky" && allowRisky)) return true;
  await d.db.asService((q) => markItem(q, c.workspace_id, it.id, "skipped", status === "invalid" ? "address_invalid" : status === "risky" ? "address_risky" : "not_verified"));
  return false;
}

/**
 * Renders, checks, claims and sends one email. Returns null when this person
 * was skipped or is busy (the caller tries the next), or the outcome.
 */
async function sendStep(ctx: SendContext, c: CampaignRow, it: ItemRow, step: number, kind: "campaign" | "subsequence", sub?: { subject: string | null; body: string }): Promise<SendOutcome | null> {
  const { d, m, now, sender } = ctx;
  const ws = c.workspace_id;
  const s = resolveSettings(c.settings, sender.timeZone);
  const snap = c.sender_snapshot?.[m.id];
  const unsubscribeUrl = `${ctx.unsubscribe.appUrl.replace(/\/+$/, "")}/u/${unsubscribeToken(ctx.unsubscribe.secret, ws, it.contact_id)}`;
  const footer = { senderName: sender.senderName, postalAddress: sender.postalAddress };
  let variant: VariantKey = "A";
  let subject: string;
  let text: string;
  let threaded: boolean;
  if (kind === "campaign") {
    const st = c.steps[step]!;
    variant = it.message && step === 0 ? "A" : pickVariant(st, `${it.id}:${step}`, c.variant_state?.[String(step)] ?? undefined);
    const r = renderEmail({ steps: c.steps, message: it.message, step, variant, vars: it.vars ?? {}, footer, signature: snap?.signature ?? null, seed: it.id, unsubscribeUrl });
    if ("missing" in r) {
      await d.db.asService((q) => markItem(q, ws, it.id, step === 0 ? "skipped" : "stopped", `missing_${r.missing[0]}`));
      return null;
    }
    ({ subject, body: text, threaded } = r);
  } else {
    // A follow-on email after a labelled reply: in the same thread, "Re:" the first subject unless it has its own.
    const first = renderEmail({ steps: c.steps, message: it.message, step: 0, variant: (it.variants[0] as VariantKey) ?? "A", vars: it.vars ?? {}, footer, seed: it.id });
    const r = renderEmail({
      steps: [{ subject: sub!.subject || ("missing" in first ? "" : `Re: ${first.subject.replace(/^re:\s*/i, "")}`), body: sub!.body }],
      step: 0,
      variant: "A",
      vars: { ...(it.vars ?? {}), notice: undefined } as OutreachVars,
      footer,
      signature: snap?.signature ?? null,
      seed: `${it.id}:sub`,
      unsubscribeUrl,
    });
    if ("missing" in r) {
      await d.db.asService((q) => q.query("update public.outreach_items set sub_next_at = null where id = $1", [it.id]));
      return null;
    }
    subject = r.subject;
    text = r.body;
    threaded = true;
  }
  const checks = preSendChecks({ subject, body: text, first: kind === "campaign" && step === 0, postalAddress: sender.postalAddress, unsubscribeUrl });
  const blocked = blocks(checks);
  if (blocked.length) {
    if (kind === "campaign") await d.db.asService((q) => markItem(q, ws, it.id, step === 0 ? "skipped" : "stopped", `check_${blocked[0]!.code}`));
    else await d.db.asService((q) => q.query("update public.outreach_items set sub_next_at = null where id = $1", [it.id]));
    return null;
  }

  const extra = Array.isArray(it.extra_threads) ? it.extra_threads : [];
  const mainIds = (it.message_ids ?? []).filter((x) => !extra.some((e) => e.message_id === x));
  const references = threaded ? mainIds : [];
  const rfc = newMessageId(m.address, kind === "campaign" ? `climbos.${it.id}.${step}` : `climbos.${it.id}.s${step}`);
  const idem = kind === "campaign" ? `${it.id}:${step}` : `${it.id}:sub:${it.sub_label}:${step}`;
  const tracking = trackingOf(d);
  let html: string | null = null;
  if (tracking && s.trackClicks) {
    // Tracked links to the team's own websites carry a click id, so the site script can tie the visit to this person once they consent (docs/site-intent.md).
    const siteDomains = (
      await d.db.asService((q) => q.query<{ d: string }>("select distinct unnest(domains) as d from public.workspace_sites where workspace_id = $1 and removed_at is null", [ws]))
    ).rows.map((r) => r.d);
    text = rewriteLinks(text, { secret: tracking.secret, messageId: rfc, base: tracking.base, keep: (u) => u === unsubscribeUrl, siteDomains });
  }
  if (tracking && s.trackOpens) html = `${textToHtml(text)}${openPixel({ secret: tracking.secret, messageId: rfc, base: tracking.base })}`;

  // Claim: the item (send_token) and the message row (unique idempotency key), together.
  const token = randomUUID();
  const claim = await d.db.asService(async (q) => {
    const held = await q.query<{ id: string }>(
      `update public.outreach_items i set send_token = $2, send_started_at = now(), send_step = $3, updated_at = now()
       where i.id = (select o.id from public.outreach_items o where o.id = $1 and o.send_token is null
                     and (($4 = 'campaign' and o.steps_sent = $3 and o.status = $5) or ($4 = 'subsequence' and o.sub_sent = $3))
                     for update skip locked)
       returning i.id`,
      [it.id, token, step, kind, step === 0 ? "queued" : "emailed"],
    );
    if (!held.rows.length) return null;
    const thread = await ensureThread(q, ws, m, it, c.id, subject);
    const msg = await q.query<{ id: string }>(
      `insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, batch_id, item_id, contact_id, direction, kind, step, variant, status,
         idempotency_key, rfc_message_id, in_reply_to, references_ids, from_address, from_name, to_address, subject, body_text, snippet)
       values ($1, $2, $3, $4, $5, $6, 'out', $7, $8, $9, 'sending', $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
       on conflict (idempotency_key) do nothing returning id`,
      [ws, m.id, thread, c.id, it.id, it.contact_id, kind, step, kind === "campaign" ? variant : null, idem, rfc, references.at(-1) ?? null, references,
       m.address, snap?.sender_name ?? sender.senderName, it.email, subject.slice(0, 400), text.slice(0, 20000), text.slice(0, 300)],
    );
    if (!msg.rows.length) {
      // Sent (or being sent) before: never again.
      await q.query("update public.outreach_items set send_token = null, send_started_at = null, send_step = null where id = $1 and send_token = $2", [it.id, token]);
      return null;
    }
    return { messageId: msg.rows[0]!.id, threadId: thread };
  });
  if (!claim) return null;

  let sent: Awaited<ReturnType<MailClient["send"]>>;
  try {
    const raw = await buildMime({ fromName: snap?.sender_name ?? sender.senderName, fromAddress: m.address, to: it.email, subject, text, html, messageId: rfc, inReplyTo: references.at(-1) ?? null, references, unsubscribeUrl });
    const client = await ctx.getClient();
    sent = await client.send(raw, { threadId: threaded ? it.thread_ref : null, rfcMessageId: rfc });
  } catch (e) {
    const refused = e instanceof ReconnectError || e instanceof RejectedError || (e instanceof ProviderError && e.status >= 400 && e.status < 500 && e.status !== 408) || e instanceof NotReady || (e instanceof Error && e.message === "Not an email address.");
    await d.db.asService(async (q) => {
      if (refused) {
        await q.query("delete from public.outreach_messages where id = $1 and status = 'sending'", [claim.messageId]);
        await q.query("update public.outreach_items set send_token = null, send_started_at = null, send_step = null where id = $1 and send_token = $2", [it.id, token]);
      } else {
        await q.query("update public.outreach_messages set status = 'unknown', error = $2, updated_at = now() where id = $1", [claim.messageId, errorText(e)]);
        await q.query("update public.outreach_items set outcome = 'check_sent_folder' where id = $1", [it.id]);
        await q.query("update public.outreach_batches set last_error = $2 where id = $1", [c.id, `climbOS couldn't confirm whether its email to ${it.email} went out, so it won't send it again by itself. Check your mailbox's Sent folder.`]);
      }
    });
    if (e instanceof RejectedError || (e instanceof Error && e.message === "Not an email address.")) {
      if (kind === "campaign") await d.db.asService((q) => markItem(q, ws, it.id, step === 0 ? "skipped" : "stopped", "rejected_by_mailbox"));
      return null;
    }
    throw e;
  }

  await d.db.asService(async (q) => {
    await q.query("update public.outreach_messages set status = 'sent', sent_at = $2, provider_message_id = $3, provider_thread_id = $4, rfc_message_id = $5, updated_at = now() where id = $1", [
      claim.messageId,
      now.toISOString(),
      sent.providerMessageId,
      sent.providerThreadId,
      sent.rfcMessageId.slice(0, 500),
    ]);
    await q.query("update public.outreach_threads set provider_thread_id = coalesce(provider_thread_id, $2), last_message_at = $3, message_count = message_count + 1, updated_at = now() where id = $1", [claim.threadId, threaded ? sent.providerThreadId : null, now.toISOString()]);
    if (kind === "campaign") {
      const steps = JSON.stringify(c.steps);
      const { rows } = await q.query<{ id: string }>(
        `update public.outreach_items set status = 'emailed', pushed_at = coalesce(pushed_at, $3), emailed_at = coalesce(emailed_at, $3), steps_sent = $4 + 1,
           next_send_at = public.outreach_next_send_at($3::timestamptz, $5::jsonb, $4 + 1),
           thread_ref = case when $6 then coalesce(thread_ref, $7) else thread_ref end,
           extra_threads = case when $6 then extra_threads else extra_threads || jsonb_build_array(jsonb_build_object('message_id', $8::text, 'thread_ref', $7::text)) end,
           message_ids = array_append(message_ids, $8), sent_from = $9, mailbox_id = $10, variants = array_append(variants, $11),
           checked_at = now(), send_token = null, send_started_at = null, send_step = null, outcome = null, updated_at = now()
         where id = $1 and workspace_id = $2 and send_token = $12 returning id`,
        [it.id, ws, now.toISOString(), step, steps, threaded, sent.providerThreadId, sent.rfcMessageId.slice(0, 500), m.address, m.id, variant, token],
      );
      if (rows.length && step === 0) {
        await q.query("update public.contacts set outreach_status = 'emailed', outreach_at = now() where id = $1 and workspace_id = $2", [it.contact_id, ws]);
        await q.query("insert into public.activities (workspace_id, contact_id, company_id, kind, title, details) values ($1, $2, $3, 'outreach.emailed', 'Outreach email sent', $4::jsonb)", [
          ws,
          it.contact_id,
          it.company_id,
          JSON.stringify({ batch_id: c.id, item_id: it.id, from: m.address, variant }),
        ]);
      }
      await q.query("update public.outreach_batches set status = 'sending', started_at = coalesce(started_at, now()), last_error = null where id = $1 and status in ('approved', 'sending')", [c.id]);
    } else {
      const sub = resolveSettings(c.settings, null).subsequences.find((x) => x.label === it.sub_label);
      const nextStep = sub?.steps[step + 1];
      await q.query(
        `update public.outreach_items set sub_sent = $3 + 1, sub_next_at = $4, message_ids = case when cardinality(message_ids) < 5 then array_append(message_ids, $5) else message_ids end,
           send_token = null, send_started_at = null, send_step = null, updated_at = now()
         where id = $1 and workspace_id = $2 and send_token = $6`,
        [it.id, ws, step, nextStep ? new Date(now.getTime() + nextStep.delay_days * 86_400_000).toISOString() : null, sent.rfcMessageId.slice(0, 500), token],
      );
    }
  });
  return { kind: "sent", what: kind === "subsequence" ? "subsequence" : step === 0 ? "first" : "follow_up", messageId: claim.messageId };
}

/** The Unibox conversation for one person in one campaign (made at the first email). */
async function ensureThread(q: Queryable, ws: string, m: MailboxRow, it: ItemRow, batchId: string, subject: string): Promise<string> {
  const existing = (await q.query<{ id: string }>("select id from public.outreach_threads where item_id = $1 order by created_at limit 1", [it.id])).rows[0];
  if (existing) return existing.id;
  const v = it.vars ?? {};
  const name = (v.full_name || [v.first_name, v.last_name].filter(Boolean).join(" ")) ?? null;
  return (
    await q.query<{ id: string }>(
      `insert into public.outreach_threads (workspace_id, mailbox_id, contact_id, batch_id, item_id, provider_thread_id, subject, counterpart, counterpart_name, last_message_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now()) returning id`,
      [ws, m.id, it.contact_id, batchId, it.id, it.thread_ref, subject.slice(0, 400), it.email, name || null],
    )
  ).rows[0]!.id;
}

const ACTIVITY: Record<string, string> = {
  replied: "Replied to outreach",
  opted_out: "Asked to stop outreach emails",
  bounced: "Outreach email bounced",
  finished: "No reply to outreach",
  stopped: "Outreach stopped",
};

/**
 * Ends (or moves) one person's outreach and records what it means: an
 * activity, contacts.outreach_status, a suppression for an opt-out, the
 * address marked invalid for a hard bounce. False when nothing changed.
 */
export async function markItem(q: Queryable, ws: string, itemId: string, status: "replied" | "opted_out" | "bounced" | "finished" | "stopped" | "skipped", outcome: string | null, excerpt?: string | null): Promise<boolean> {
  const { rows } = await q.query<{ contact_id: string; company_id: string | null; batch_id: string; email: string }>(
    `update public.outreach_items set status = $3, outcome = coalesce($4, outcome),
       replied_at = case when $3 = 'replied' then coalesce(replied_at, now()) else replied_at end,
       reply_excerpt = coalesce(left($5, 600), reply_excerpt),
       finished_at = coalesce(finished_at, now()), next_send_at = null,
       sub_next_at = case when $3 in ('opted_out', 'bounced', 'stopped') then null else sub_next_at end, updated_at = now()
     where id = $1 and workspace_id = $2 and status <> $3 and status not in ('opted_out', 'bounced', 'finished', 'stopped', 'skipped')
       and ($3 <> 'replied' or status <> 'replied')
     returning contact_id, company_id, batch_id, email`,
    [itemId, ws, status, outcome ? outcome.slice(0, 60) : null, excerpt ?? null],
  );
  const it = rows[0];
  if (!it) return false;
  if (status === "skipped") return true;
  await q.query("update public.contacts set outreach_status = $3, outreach_at = now() where id = $1 and workspace_id = $2", [it.contact_id, ws, status]);
  const title = ACTIVITY[status];
  if (title)
    await q.query("insert into public.activities (workspace_id, contact_id, company_id, kind, title, details) values ($1, $2, $3, $4, $5, $6::jsonb)", [
      ws,
      it.contact_id,
      it.company_id,
      `outreach.${status}`,
      title,
      JSON.stringify({ batch_id: it.batch_id, item_id: itemId, outcome, excerpt: excerpt ? excerpt.slice(0, 300) : undefined }),
    ]);
  if (status === "opted_out") {
    await q.query("insert into public.suppressions (workspace_id, value, reason) values ($1, $2, 'asked to stop (outreach reply)') on conflict (workspace_id, value) do nothing", [ws, it.email]);
    await q.query("update public.contacts set unsubscribed_at = coalesce(unsubscribed_at, now()) where id = $1 and workspace_id = $2", [it.contact_id, ws]);
  }
  if (status === "bounced") await q.query("update public.contacts set email_status = 'invalid' where id = $1 and workspace_id = $2", [it.contact_id, ws]);
  return true;
}

// ---------------------------------------------------------------------------
// Replies the owner sends from the Unibox
// ---------------------------------------------------------------------------

async function sendQueuedReply(d: EngineDeps, m: MailboxRow, getClient: () => Promise<MailClient>): Promise<SendOutcome | null> {
  const r = await d.db.asService(async (q) =>
    (
      await q.query<{ id: string; thread_id: string; subject: string; body_text: string; to_address: string; in_reply_to: string | null; references_ids: string[]; provider_thread_id: string | null; from_name: string | null; rfc_message_id: string }>(
        `update public.outreach_messages x set status = 'sending', updated_at = now()
         where x.id = (select y.id from public.outreach_messages y where y.mailbox_id = $1 and y.status = 'queued' and y.direction = 'out' order by y.created_at limit 1 for update skip locked)
         returning x.id, x.thread_id, x.subject, x.body_text, x.to_address, x.in_reply_to, x.references_ids, x.provider_thread_id, x.from_name, x.rfc_message_id`,
        [m.id],
      )
    ).rows[0],
  );
  if (!r) return null;
  try {
    const raw = await buildMime({ fromName: r.from_name ?? m.sender_name ?? m.address, fromAddress: m.address, to: r.to_address, subject: r.subject, text: r.body_text, messageId: r.rfc_message_id, inReplyTo: r.in_reply_to, references: r.references_ids });
    const sent = await (await getClient()).send(raw, { threadId: r.provider_thread_id, rfcMessageId: r.rfc_message_id });
    await d.db.asService(async (q) => {
      await q.query("update public.outreach_messages set status = 'sent', sent_at = now(), provider_message_id = $2, provider_thread_id = coalesce($3, provider_thread_id), rfc_message_id = $4, updated_at = now() where id = $1", [
        r.id,
        sent.providerMessageId,
        sent.providerThreadId,
        sent.rfcMessageId.slice(0, 500),
      ]);
      await q.query("update public.outreach_threads set last_message_at = now(), message_count = message_count + 1, draft_body = null, draft_source = null, draft_at = null, updated_at = now() where id = $1", [r.thread_id]);
    });
    return { kind: "sent", what: "reply", messageId: r.id };
  } catch (e) {
    const refused = e instanceof ReconnectError || e instanceof RejectedError || e instanceof NotReady || (e instanceof ProviderError && e.status >= 400 && e.status < 500 && e.status !== 408);
    await d.db.asService((q) =>
      q.query("update public.outreach_messages set status = $2, error = $3, updated_at = now() where id = $1", [
        r.id,
        refused ? "failed" : "unknown",
        refused ? "The mailbox didn't send this reply. Try again." : "climbOS couldn't confirm this reply went out. Check your Sent folder before sending it again.",
      ]),
    );
    if (e instanceof RejectedError) return { kind: "idle", why: "reply refused" };
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Health, automatic pauses and A/B winners (every 30 minutes)
// ---------------------------------------------------------------------------

export async function runOutreachHealth(d: EngineDeps): Promise<{ checked: number; paused: number; winners: number }> {
  const now = nowOf(d);
  const out = { checked: 0, paused: 0, winners: 0 };
  const boxes = await d.db.asService(async (q) => (await q.query<MailboxRow>(`select ${MAILBOX_COLUMNS} from public.outreach_mailboxes m order by m.updated_at limit 2000`)).rows);
  for (const m of boxes) {
    const stats = await d.db.asService(async (q) =>
      (
        await q.query<{ sent: string; bounces: string; opt_outs: string; replies: string; complaints: string; w_delivered: string; w_spam: string; dns: Record<string, string> | null }>(
          `select
             (select count(*) from public.outreach_messages x where x.mailbox_id = $1 and x.direction = 'out' and x.kind in ('campaign', 'subsequence') and x.status = 'sent' and x.sent_at > $2::timestamptz - interval '7 days') as sent,
             (select count(*) from public.outreach_messages x where x.mailbox_id = $1 and x.direction = 'in' and x.kind = 'bounce' and coalesce((x.bounce ->> 'hard')::boolean, false) and x.received_at > $2::timestamptz - interval '7 days') as bounces,
             (select count(*) from public.outreach_items i where i.mailbox_id = $1 and i.status = 'opted_out' and i.updated_at > $2::timestamptz - interval '7 days') as opt_outs,
             (select count(*) from public.outreach_messages x where x.mailbox_id = $1 and x.direction = 'in' and x.kind = 'reply' and x.received_at > $2::timestamptz - interval '7 days') as replies,
             ((select count(*) from public.outreach_threads t where t.mailbox_id = $1 and t.label = 'unsubscribe' and t.label_source = 'rule' and t.snippet ~* '(spam|harass|report you|gdpr|lawyer)' and t.last_inbound_at > $2::timestamptz - interval '7 days')
              + (select count(*) from public.outreach_messages x where x.mailbox_id = $1 and x.kind = 'complaint' and x.received_at > $2::timestamptz - interval '7 days')) as complaints,
             coalesce((select count(*) from public.outreach_warmup_sends w where w.sender_id = $1 and w.placement in ('inbox', 'spam', 'promotions') and w.created_at > $2::timestamptz - interval '14 days'), 0) as w_delivered,
             coalesce((select count(*) from public.outreach_warmup_sends w where w.sender_id = $1 and w.placement = 'spam' and w.created_at > $2::timestamptz - interval '14 days'), 0) as w_spam,
             (select d.checks_summary from public.outreach_domains d where d.workspace_id = $3 and d.domain = split_part($4, '@', 2)) as dns`,
          [m.id, now.toISOString(), m.workspace_id, m.address],
        )
      ).rows[0]!,
    );
    const dns = stats.dns ? { spf: stats.dns.spf !== "fail", dkim: stats.dns.dkim !== "fail", dmarc: stats.dns.dmarc !== "fail", mx: stats.dns.mx !== "fail" } : null;
    const input = {
      sent7d: Number(stats.sent),
      hardBounces7d: Number(stats.bounces),
      complaints7d: Number(stats.complaints),
      optOuts7d: Number(stats.opt_outs),
      replies7d: Number(stats.replies),
      warmup: { delivered: Number(stats.w_delivered), spam: Number(stats.w_spam) },
      dns,
      blocklisted: (m.health?.blocklisted as boolean | undefined) === true,
      needsSignIn: m.status === "error",
    };
    const h = healthScore(input);
    const reason = m.status === "active" ? autoPauseReason(input) : null;
    await d.db.asService(async (q) => {
      await q.query("update public.outreach_mailboxes set health_score = $2, health = health || $3::jsonb, updated_at = now() where id = $1", [m.id, h.score, JSON.stringify({ band: h.band, parts: h.parts, at: now.toISOString(), sent_7d: input.sent7d, bounces_7d: input.hardBounces7d, complaints_7d: input.complaints7d })]);
      if (reason) {
        const { rows } = await q.query("update public.outreach_mailboxes set status = 'paused', auto_paused = true, status_reason = $2 where id = $1 and status = 'active' returning id", [m.id, reason]);
        if (rows.length) {
          out.paused += 1;
          await q.query("select public.notify($1, 'outreach.mailbox_paused', $2, $3, public.workspace_path($1, 'outreach/mailboxes'), 'owners')", [m.workspace_id, `${m.address} was paused`, reason.slice(0, 300)]);
        }
      }
    });
    out.checked += 1;
  }
  out.winners = await pickWinners(d, now);
  return out;
}

/** Locks in an A/B winner per step once the statistics say so (campaign setting auto_winner). */
async function pickWinners(d: EngineDeps, now: Date): Promise<number> {
  let n = 0;
  const campaigns = await d.db.asService(async (q) => (await q.query<CampaignRow>(`select ${CAMPAIGN_COLUMNS} from public.outreach_batches b where b.engine = 'v2' and b.status in ('approved', 'sending')`)).rows);
  for (const c of campaigns) {
    const s = resolveSettings(c.settings, null);
    if (!s.autoWinner.enabled) continue;
    for (const [i, step] of c.steps.entries()) {
      if (!step.variants?.length || c.variant_state?.[String(i)]?.winner) continue;
      const rows = await d.db.asService(async (q) =>
        (
          await q.query<{ variant: string; sent: string; replies: string; positive: string; first_at: string }>(
            `select x.variant, count(*) as sent,
               count(*) filter (where exists (select 1 from public.outreach_messages r where r.thread_id = x.thread_id and r.direction = 'in' and r.kind = 'reply' and r.received_at > x.sent_at)) as replies,
               count(*) filter (where exists (select 1 from public.outreach_threads t where t.id = x.thread_id and t.label in ('interested', 'meeting_booked'))) as positive,
               min(x.sent_at) as first_at
             from public.outreach_messages x where x.batch_id = $1 and x.kind = 'campaign' and x.step = $2 and x.status = 'sent' and x.variant is not null
             group by x.variant`,
            [c.id, i],
          )
        ).rows,
      );
      if (rows.length < 2) continue;
      const first = Math.min(...rows.map((r) => new Date(r.first_at).getTime()));
      const decision = decideWinner(
        rows.map((r) => ({ key: r.variant as VariantKey, sent: Number(r.sent), replies: Number(r.replies), positive: Number(r.positive) })),
        { metric: s.autoWinner.metric, minSample: s.autoWinner.minSample, daysRunning: Math.floor((now.getTime() - first) / 86_400_000) },
      );
      if (decision.status === "winner") {
        await d.db.asService((q) => q.query("update public.outreach_batches set variant_state = variant_state || jsonb_build_object($2::text, jsonb_build_object('winner', $3::text, 'at', $4::text)) where id = $1", [c.id, String(i), decision.key, now.toISOString()]));
        n += 1;
      }
    }
  }
  return n;
}

export { localParts };
