// climbOS outreach engine: replies, bounces and automatic replies.
//
// outreach_sync reads each mailbox incrementally (Gmail history, Graph delta
// queries; cheap: only what arrived since the last cursor) and keeps only
// mail that belongs to outreach: replies to an email climbOS sent (matched by
// Message-ID, In-Reply-To and References, then by the provider's thread) and
// delivery reports about one. Everything else in the mailbox is skipped and
// never stored. Warm-up mail is recognised by the Message-ID climbOS minted and
// handed to the warm-up module, so it never reaches the Unibox.

import {
  DRAFT_FOR,
  BUILT_IN_LABELS,
  detectAutoReply,
  draftPrompt,
  draftProblem,
  looksLikeBounce,
  parseBounce,
  replyText,
  resolveSettings,
  ruleLabel,
  type CampaignSettings,
} from "@climbos/outreach";
import type { Queryable } from "../db";
import { ProviderError, ReconnectError } from "../tasks/own-mailbox";
import { loadMailbox, NotReady, nowOf, openClient, type EngineDeps, type MailboxRow } from "./deps";
import { markItem } from "./engine";
import { parseMime, type Inbound } from "./mime";
import type { MailClient, MessageRef } from "./providers";
import { onWarmupMail } from "./warmup";

export type SyncSummary = { fetched: number; replies: number; autoReplies: number; bounces: number; complaints: number; warmup: number; skipped: number };

const MAX_PER_SYNC = 200;

export async function syncMailbox(d: EngineDeps, mailboxId: string): Promise<SyncSummary> {
  const s: SyncSummary = { fetched: 0, replies: 0, autoReplies: 0, bounces: 0, complaints: 0, warmup: 0, skipped: 0 };
  const m = await d.db.asService((q) => loadMailbox(q, mailboxId));
  if (!m || m.status === "error" || !(m.connection_id || m.pool_mailbox_id) || !m.capabilities.includes("read")) return s;
  const now = nowOf(d);
  let client: MailClient;
  try {
    client = await openClient(d, m);
    const since = new Date(m.last_synced_at ?? m.created_at);
    const changes = await client.changes(m.sync_cursor, since);
    for (const ref of changes.refs.slice(0, MAX_PER_SYNC)) {
      const seen = await d.db.asService(async (q) => (await q.query("select 1 from public.outreach_messages where mailbox_id = $1 and provider_message_id = $2", [m.id, ref.providerMessageId])).rows.length > 0);
      if (seen) continue;
      const raw = await client.fetchRaw(ref.providerMessageId);
      if (!raw) continue;
      s.fetched += 1;
      const mail = await parseMime(raw);
      const r = await handleInbound(d, m, ref, mail, client);
      s[r] += 1;
    }
    await d.db.asService((q) =>
      q.query("update public.outreach_mailboxes set sync_cursor = $2, last_synced_at = $3, sync_error = null, updated_at = now() where id = $1", [m.id, changes.cursor.slice(0, 4000), now.toISOString()]),
    );
  } catch (e) {
    if (e instanceof ReconnectError || e instanceof NotReady) return s;
    if (e instanceof ProviderError) {
      await d.db.asService((q) => q.query("update public.outreach_mailboxes set sync_error = $2, last_synced_at = $3 where id = $1", [m.id, e.message.slice(0, 500), now.toISOString()]));
      return s;
    }
    throw e;
  }
  return s;
}

type Match = { threadId: string; itemId: string | null; batchId: string | null; contactId: string | null; outId: string | null; counterpart: string | null };

/** The outreach thread an incoming message belongs to, if any. */
async function matchThread(q: Queryable, m: MailboxRow, ref: MessageRef, mail: Inbound, rfcIds: string[]): Promise<Match | null> {
  const ids = rfcIds.filter(Boolean).slice(0, 60);
  if (ids.length) {
    const r = (
      await q.query<{ thread_id: string; item_id: string | null; batch_id: string | null; contact_id: string | null; id: string; to_address: string | null }>(
        `select x.thread_id, x.item_id, x.batch_id, x.contact_id, x.id, x.to_address from public.outreach_messages x
         where x.workspace_id = $1 and x.direction = 'out' and x.rfc_message_id = any ($2::text[]) and x.thread_id is not null
         order by x.created_at desc limit 1`,
        [m.workspace_id, ids],
      )
    ).rows[0];
    if (r) return { threadId: r.thread_id, itemId: r.item_id, batchId: r.batch_id, contactId: r.contact_id, outId: r.id, counterpart: r.to_address };
    // Legacy batches kept their Message-IDs on the item.
    const legacy = (await q.query<{ id: string; batch_id: string; contact_id: string; email: string }>("select id, batch_id, contact_id, email from public.outreach_items where workspace_id = $1 and message_ids && $2::text[] limit 1", [m.workspace_id, ids])).rows[0];
    if (legacy) {
      const t = (await q.query<{ id: string }>("select id from public.outreach_threads where item_id = $1 limit 1", [legacy.id])).rows[0];
      const threadId =
        t?.id ??
        (
          await q.query<{ id: string }>(
            "insert into public.outreach_threads (workspace_id, mailbox_id, contact_id, batch_id, item_id, provider_thread_id, subject, counterpart) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id",
            [m.workspace_id, m.id, legacy.contact_id, legacy.batch_id, legacy.id, ref.providerThreadId, mail.subject.slice(0, 400), legacy.email],
          )
        ).rows[0]!.id;
      return { threadId, itemId: legacy.id, batchId: legacy.batch_id, contactId: legacy.contact_id, outId: null, counterpart: legacy.email };
    }
  }
  if (ref.providerThreadId) {
    const t = (await q.query<{ id: string; item_id: string | null; batch_id: string | null; contact_id: string | null; counterpart: string | null }>("select id, item_id, batch_id, contact_id, counterpart from public.outreach_threads where mailbox_id = $1 and provider_thread_id = $2", [m.id, ref.providerThreadId])).rows[0];
    if (t) return { threadId: t.id, itemId: t.item_id, batchId: t.batch_id, contactId: t.contact_id, outId: null, counterpart: t.counterpart };
  }
  return null;
}

/** Handles one incoming message. Returns what it was. */
export async function handleInbound(d: EngineDeps, m: MailboxRow, ref: MessageRef, mail: Inbound, client: MailClient): Promise<keyof SyncSummary> {
  if (mail.from === m.address) return "skipped";
  if (await onWarmupMail(d, m, ref, mail, client)) return "warmup";

  // A feedback-loop report: the recipient marked our email as spam. They never hear from this
  // workspace again (and, from a climbOS pool mailbox, from any workspace), and it counts towards the pause.
  if (mail.feedback) {
    const match = await d.db.asService(async (q) => {
      const byId = mail.returnedMessageId ? await matchThread(q, m, ref, mail, [mail.returnedMessageId]) : null;
      if (byId) return byId;
      const rcpt = mail.feedback?.recipient;
      if (!rcpt) return null;
      const r = (
        await q.query<{ thread_id: string; item_id: string | null; batch_id: string | null; contact_id: string | null; id: string }>(
          "select thread_id, item_id, batch_id, contact_id, id from public.outreach_messages where mailbox_id = $1 and direction = 'out' and lower(to_address) = $2 and thread_id is not null order by created_at desc limit 1",
          [m.id, rcpt],
        )
      ).rows[0];
      return r ? { threadId: r.thread_id, itemId: r.item_id, batchId: r.batch_id, contactId: r.contact_id, outId: r.id, counterpart: rcpt } : null;
    });
    if (!match) return "skipped";
    const fresh = await d.db.asService(async (q) => {
      const ins = await q.query<{ id: string }>(
        `insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, batch_id, item_id, contact_id, direction, kind, status, rfc_message_id,
           provider_message_id, provider_thread_id, from_address, to_address, subject, snippet, received_at)
         values ($1, $2, $3, $4, $5, $6, 'in', 'complaint', 'received', $7, $8, $9, $10, $11, $12, $13, $14)
         on conflict (mailbox_id, provider_message_id) do nothing returning id`,
        [m.workspace_id, m.id, match.threadId, match.batchId, match.itemId, match.contactId, mail.rfcMessageId?.slice(0, 500) ?? null, ref.providerMessageId, ref.providerThreadId,
         mail.from.slice(0, 320), m.address, mail.subject.slice(0, 400), `Marked as spam (${mail.feedback!.type})`.slice(0, 300), (mail.date ?? nowOf(d)).toISOString()],
      );
      if (!ins.rows.length) return false;
      if (match.itemId) await markItem(q, m.workspace_id, match.itemId, "opted_out", "complaint");
      const to = match.counterpart?.toLowerCase();
      if (to) await q.query("insert into public.suppressions (workspace_id, value, reason) values ($1, $2, 'marked an outreach email as spam') on conflict (workspace_id, value) do nothing", [m.workspace_id, to]);
      // From a climbOS pool mailbox: no workspace emails them through the pool again.
      if (to && m.source === "managed")
        await q.query("insert into public.outreach_platform_suppressions (value, reason, source, workspace_id) values ($1, 'marked an email as spam', 'opt_out', $2) on conflict (value) do nothing", [to, m.workspace_id]);
      return true;
    });
    if (fresh)
      await d.db.asService((q) =>
        q.query("select public.notify($1, 'outreach.complaint', $2, $3, public.workspace_path($1, $4), 'owners')", [
          m.workspace_id,
          `${match.counterpart ?? "Someone"} marked your email as spam`,
          "climbOS stopped all email to them. Several of these pause the mailbox to protect it.",
          `outreach/unibox?thread=${match.threadId}`,
        ]),
      );
    return fresh ? "complaints" : "skipped";
  }

  if (looksLikeBounce(mail.from, mail.subject, mail.contentType)) {
    const b = parseBounce(mail.deliveryStatus ?? mail.text);
    const match = await d.db.asService(async (q) => {
      const byId = mail.returnedMessageId ? await matchThread(q, m, ref, mail, [mail.returnedMessageId]) : null;
      if (byId) return byId;
      if (!b.recipient) return null;
      const r = (
        await q.query<{ thread_id: string; item_id: string | null; batch_id: string | null; contact_id: string | null; id: string }>(
          "select thread_id, item_id, batch_id, contact_id, id from public.outreach_messages where mailbox_id = $1 and direction = 'out' and lower(to_address) = $2 and thread_id is not null order by created_at desc limit 1",
          [m.id, b.recipient],
        )
      ).rows[0];
      return r ? { threadId: r.thread_id, itemId: r.item_id, batchId: r.batch_id, contactId: r.contact_id, outId: r.id, counterpart: b.recipient } : null;
    });
    if (!match) return "skipped";
    await d.db.asService(async (q) => {
      const ins = await q.query<{ id: string }>(
        `insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, batch_id, item_id, contact_id, direction, kind, status, rfc_message_id,
           provider_message_id, provider_thread_id, from_address, to_address, subject, snippet, bounce, received_at)
         values ($1, $2, $3, $4, $5, $6, 'in', 'bounce', 'received', $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15)
         on conflict (mailbox_id, provider_message_id) do nothing returning id`,
        [m.workspace_id, m.id, match.threadId, match.batchId, match.itemId, match.contactId, mail.rfcMessageId?.slice(0, 500) ?? null, ref.providerMessageId, ref.providerThreadId, mail.from.slice(0, 320), m.address, mail.subject.slice(0, 400), (b.diagnostic ?? mail.subject).slice(0, 300), JSON.stringify(b), (mail.date ?? new Date()).toISOString()],
      );
      if (ins.rows.length && b.hard && match.itemId) await markItem(q, m.workspace_id, match.itemId, "bounced", `bounced_${b.status ?? "hard"}`.slice(0, 60));
    });
    return "bounces";
  }

  const match = await d.db.asService((q) => matchThread(q, m, ref, mail, [...(mail.inReplyTo ? [mail.inReplyTo] : []), ...mail.references]));
  if (!match) return "skipped";
  const auto = detectAutoReply(mail.headers, mail.subject, mail.from, mail.text);
  const text = replyText(mail.text);
  const kind = auto.auto ? "auto_reply" : "reply";
  const now = nowOf(d);
  const stored = await d.db.asService(async (q) => {
    const ins = await q.query<{ id: string }>(
      `insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, batch_id, item_id, contact_id, direction, kind, status, rfc_message_id,
         in_reply_to, references_ids, provider_message_id, provider_thread_id, from_address, from_name, to_address, subject, body_text, snippet, received_at)
       values ($1, $2, $3, $4, $5, $6, 'in', $7, 'received', $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
       on conflict (mailbox_id, provider_message_id) do nothing returning id`,
      [m.workspace_id, m.id, match.threadId, match.batchId, match.itemId, match.contactId, kind, mail.rfcMessageId?.slice(0, 500) ?? null, mail.inReplyTo?.slice(0, 500) ?? null,
       mail.references.slice(-50).map((r) => r.slice(0, 500)), ref.providerMessageId, ref.providerThreadId, mail.from.slice(0, 320), mail.fromName?.slice(0, 200) ?? null, m.address,
       mail.subject.slice(0, 400), text.slice(0, 20000), text.replace(/\s+/g, " ").slice(0, 300), (mail.date ?? now).toISOString()],
    );
    if (!ins.rows.length) return false;
    await q.query(
      `update public.outreach_threads set last_inbound_at = $2, last_message_at = greatest(coalesce(last_message_at, $2), $2), message_count = message_count + 1,
         unread = true, archived_at = null, snippet = $3, provider_thread_id = coalesce(provider_thread_id, $4), counterpart_name = coalesce(counterpart_name, $5), updated_at = now()
       where id = $1`,
      [match.threadId, (mail.date ?? now).toISOString(), text.replace(/\s+/g, " ").slice(0, 300), ref.providerThreadId, mail.fromName?.slice(0, 200) ?? null],
    );
    return true;
  });
  if (!stored) return "skipped";

  const campaign = match.batchId
    ? await d.db.asService(async (q) => (await q.query<{ settings: CampaignSettings; engine: string; created_by: string | null }>("select settings, engine, created_by from public.outreach_batches where id = $1", [match.batchId])).rows[0] ?? null)
    : null;
  const s = resolveSettings(campaign?.settings ?? {}, null);

  // What the reply means for the sequence.
  if (match.itemId) {
    await d.db.asService(async (q) => {
      if (auto.auto) {
        if (s.stopOnAutoReply && !auto.bulk) await markItem(q, m.workspace_id, match.itemId!, "stopped", "auto_reply");
        return;
      }
      if (s.stopOnReply || campaign?.engine !== "v2") await markItem(q, m.workspace_id, match.itemId!, "replied", null, text.slice(0, 600));
      if (s.stopCompanyOnReply && campaign?.engine === "v2" && match.counterpart) await stopCompany(q, m.workspace_id, match.itemId!, match.counterpart);
    });
  }

  // The label: rules first (opt-outs, legal threats, away replies), then AI.
  const rule = ruleLabel(text, auto);
  if (rule) {
    await d.db.asService((q) => q.query("select public.apply_outreach_label($1, $2, 'rule')", [match.threadId, rule.label]));
    if (rule.why === "escalation")
      await d.db.asService((q) =>
        q.query("select public.notify($1, 'outreach.complaint', $2, $3, public.workspace_path($1, $4), 'owners')", [
          m.workspace_id,
          `${mail.fromName ?? mail.from} complained about your email`,
          "climbOS stopped all email to them. Read their reply and decide whether to answer.",
          `outreach/unibox?thread=${match.threadId}`,
        ]),
      );
    return auto.auto ? "autoReplies" : "replies";
  }
  if (auto.auto) return "autoReplies";
  if (!d.ai) return "replies";
  const actor = await d.db.asService((q) => aiActor(q, m.workspace_id, campaign?.created_by ?? null));
  if (!actor) return "replies";
  const custom = await d.db.asService(async (q) => (await q.query<{ key: string; name: string }>("select key, name from public.outreach_labels where workspace_id = $1", [m.workspace_id])).rows);
  const labels = [...BUILT_IN_LABELS.map((l) => ({ key: l.key, meaning: l.meaning })), ...custom.map((c) => ({ key: c.key, meaning: c.name }))];
  const labelled = await d.ai.label({ workspaceId: m.workspace_id, actor, threadId: match.threadId, reply: text, labels });
  if (!labelled.ok) return "replies";
  await d.db.asService((q) => q.query("select public.apply_outreach_label($1, $2, 'ai')", [match.threadId, labelled.value]));

  // A drafted answer, for the owner to edit and send. Never sent by itself.
  if (DRAFT_FOR.has(labelled.value)) await draftAnswer(d, m, match.threadId, labelled.value, actor, text, mail.fromName);
  return "replies";
}

/** Someone at a company replied: nobody else there gets more of this workspace's campaigns. */
async function stopCompany(q: Queryable, ws: string, itemId: string, counterpart: string) {
  const domain = counterpart.split("@")[1]?.toLowerCase();
  if (!domain) return;
  const free = (await q.query<{ free: boolean }>("select public.is_free_mail($1) as free", [counterpart])).rows[0]?.free;
  if (free) return;
  const { rows } = await q.query<{ id: string; status: string }>(
    `select i.id, i.status from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id
     where i.workspace_id = $1 and i.id <> $2 and b.engine = 'v2' and b.status in ('draft', 'pending', 'approved', 'sending')
       and i.status in ('queued', 'emailed') and split_part(i.email, '@', 2) = $3
       and coalesce((b.settings ->> 'stop_company_on_reply')::boolean, true)`,
    [ws, itemId, domain],
  );
  for (const r of rows) await markItem(q, ws, r.id, r.status === "queued" ? "skipped" : "stopped", "company_replied");
}

/** Who an automatic AI run is recorded against: the campaign's creator if still an owner or editor, else an owner. */
async function aiActor(q: Queryable, ws: string, preferred: string | null): Promise<string | null> {
  return (
    (
      await q.query<{ user_id: string }>(
        "select user_id from public.workspace_members where workspace_id = $1 and role in ('owner', 'editor') order by (user_id = $2) desc, (role = 'owner') desc limit 1",
        [ws, preferred],
      )
    ).rows[0]?.user_id ?? null
  );
}

async function draftAnswer(d: EngineDeps, m: MailboxRow, threadId: string, label: string, actor: string, reply: string, name: string | null) {
  const ctx = await d.db.asService(async (q) => {
    const t = (await q.query<{ draft_source: string | null }>("select draft_source from public.outreach_threads where id = $1", [threadId])).rows[0];
    if (t?.draft_source === "person") return null;
    const history = (await q.query<{ direction: string; body_text: string | null }>("select direction, body_text from public.outreach_messages where thread_id = $1 and kind in ('campaign', 'subsequence', 'reply') order by created_at", [threadId])).rows;
    const sender = (await q.query<{ sender_name: string | null }>("select sender_name from public.outreach_sender($1)", [m.workspace_id])).rows[0];
    const business = (await q.query<{ name: string }>("select name from public.workspaces where id = $1", [m.workspace_id])).rows[0];
    return { history, senderName: m.sender_name ?? sender?.sender_name ?? business?.name ?? "", business: business?.name ?? "" };
  });
  if (!ctx || !d.ai) return;
  const context = {
    label,
    reply,
    history: ctx.history.slice(0, -1).map((h) => ({ from: h.direction === "out" ? ("us" as const) : ("them" as const), text: (h.body_text ?? "").split(/\n--\n/)[0] ?? "" })),
    senderName: ctx.senderName,
    business: ctx.business,
    recipientName: name,
    bookingUrl: null,
  };
  const r = await d.ai.draft({ workspaceId: m.workspace_id, actor, threadId, context });
  if (!r.ok) return;
  const problem = draftProblem(r.value, context, draftPrompt(context).maxWords);
  if (problem) return;
  await d.db.asService((q) =>
    q.query("update public.outreach_threads set draft_body = $2, draft_source = 'ai', draft_at = now() where id = $1 and draft_source is distinct from 'person'", [threadId, r.value.slice(0, 10000)]),
  );
}
