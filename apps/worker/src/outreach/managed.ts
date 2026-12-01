// climbOS managed sending: the pool of sending mailboxes staff look after
// (Admin › Managed sending, docs/outreach.md "Managed sending"). The sending
// itself is the outreach engine's (engine.ts, inbound.ts): a pool mailbox lent
// to a workspace is an outreach_mailboxes row with source 'managed', sent over
// SMTP and read over IMAP (imap.ts). This file keeps the pool healthy:
//
// - runManagedHealth (every 30 minutes, with outreach_health): moves a pool
//   mailbox up a warm-up stage after a clean week with real volume, pauses one
//   whose bounces, opt-outs or complaints run high (packages/leads
//   warmupDecision), and records what the engine sees for the admin checklist
//   (unsubscribe links ready, mailboxes ready and in use).
// - runManagedCheck (Admin's "Check now", and daily): signs in to each pool
//   mailbox's SMTP and IMAP without sending anything, and checks each sending
//   domain's DNS (SPF, DKIM, DMARC, MX). Never sends an email.

import { checkDomain, type Resolver } from "@climbos/outreach";
import { warmupDecision } from "@climbos/leads/outreach";
import { open } from "../secrets";
import { ProviderError, ReconnectError } from "../tasks/own-mailbox";
import { keyOf, nowOf, unsubscribeOf, type EngineDeps } from "./deps";
import { imapClient, type ImapSecret } from "./imap";

type PoolStats = {
  id: string;
  address: string;
  warmup_stage: number;
  stage_changed_at: string;
  sent_7d: string;
  bounced_7d: string;
  opted_out_7d: string;
  complaints_7d: string;
};

export type ManagedHealthSummary = { checked: number; advanced: number; paused: number; linksReady: boolean };

export async function runManagedHealth(d: EngineDeps): Promise<ManagedHealthSummary> {
  const now = nowOf(d);
  const links = unsubscribeOf(d);
  const summary: ManagedHealthSummary = { checked: 0, advanced: 0, paused: 0, linksReady: Boolean(links) };
  const rows = await d.db.asService(
    async (q) =>
      (
        await q.query<PoolStats>(
          `select p.id, p.address, p.warmup_stage, p.stage_changed_at,
             (select count(*) from public.outreach_messages x where x.mailbox_id = m.id and x.direction = 'out' and x.kind in ('campaign', 'subsequence') and x.status = 'sent' and x.sent_at > $1::timestamptz - interval '7 days') as sent_7d,
             (select count(*) from public.outreach_messages x where x.mailbox_id = m.id and x.kind = 'bounce' and coalesce((x.bounce ->> 'hard')::boolean, true) and x.received_at > $1::timestamptz - interval '7 days') as bounced_7d,
             (select count(*) from public.outreach_items i where i.mailbox_id = m.id and i.status = 'opted_out' and i.updated_at > $1::timestamptz - interval '7 days') as opted_out_7d,
             (select count(*) from public.outreach_messages x where x.mailbox_id = m.id and x.kind = 'complaint' and x.received_at > $1::timestamptz - interval '7 days') as complaints_7d
           from public.outreach_pool_mailboxes p join public.outreach_mailboxes m on m.pool_mailbox_id = p.id
           where p.status = 'active'`,
          [now.toISOString()],
        )
      ).rows,
  );
  for (const r of rows) {
    summary.checked += 1;
    const complaints = Number(r.complaints_7d);
    // Complaints count as opt-outs here, and three in a week pause the mailbox whatever the volume.
    const decision =
      complaints >= 3
        ? { action: "pause" as const, reason: `${complaints} people marked its emails as spam in the last 7 days.` }
        : warmupDecision({ warmup_stage: r.warmup_stage, stage_changed_at: r.stage_changed_at, sent_7d: Number(r.sent_7d), bounced_7d: Number(r.bounced_7d), opted_out_7d: Number(r.opted_out_7d) + complaints, now });
    if (decision.action === "hold") continue;
    await d.db.asService(async (q) => {
      if (decision.action === "advance") {
        await q.query("update public.outreach_pool_mailboxes set warmup_stage = $2, stage_changed_at = $3, updated_at = now() where id = $1 and warmup_stage = $2 - 1", [r.id, decision.stage, now.toISOString()]);
        await q.query("select public.write_platform_audit(null, 'outreach.pool_mailbox_advanced', 'outreach_pool_mailbox', $1, jsonb_build_object('stage', $2::int))", [r.id, decision.stage]);
        summary.advanced += 1;
      } else {
        await q.query("update public.outreach_pool_mailboxes set status = 'paused', status_reason = $2, updated_at = now() where id = $1 and status = 'active'", [r.id, decision.reason.slice(0, 300)]);
        await q.query("select public.write_platform_audit(null, 'outreach.pool_mailbox_paused', 'outreach_pool_mailbox', $1, jsonb_build_object('reason', $2::text))", [r.id, decision.reason]);
        summary.paused += 1;
      }
    });
  }
  const pool = await d.db.asService(
    async (q) =>
      (
        await q.query<{ ready: string; in_use: string }>(
          `select count(*) filter (where p.status = 'active' and p.password_ciphertext is not null) as ready,
             count(*) filter (where exists (select 1 from public.outreach_mailboxes m where m.pool_mailbox_id = p.id)) as in_use
           from public.outreach_pool_mailboxes p`,
        )
      ).rows[0],
  );
  await d.db.asService((q) =>
    q.query("update public.outreach_managed_service set health = health || $1::jsonb, last_checked_at = $2 where id", [
      JSON.stringify({ links_ready: summary.linksReady, links_relay: Boolean(links?.relay), pool_ready: Number(pool?.ready ?? 0), pool_in_use: Number(pool?.in_use ?? 0), health_at: now.toISOString() }),
      now.toISOString(),
    ]),
  );
  return summary;
}

type PoolRow = { id: string; provider: "gmail" | "outlook"; address: string; password_ciphertext: string | null; smtp_host: string | null; smtp_port: number | null; imap_host: string | null; imap_port: number | null };

export type ManagedCheckSummary = { mailboxes: number; signedIn: number; refused: number; unreachable: number; domains: number };

/** Signs in to every pool mailbox (SMTP and IMAP, nothing sent) and checks each sending domain's DNS. */
export async function runManagedCheck(d: EngineDeps & { resolver?: Resolver }, opts: { only?: string } = {}): Promise<ManagedCheckSummary> {
  const now = nowOf(d);
  const key = keyOf(d);
  const s: ManagedCheckSummary = { mailboxes: 0, signedIn: 0, refused: 0, unreachable: 0, domains: 0 };
  const rows = await d.db.asService(
    async (q) =>
      (
        await q.query<PoolRow>(
          `select id, provider, address, password_ciphertext, smtp_host, smtp_port, imap_host, imap_port from public.outreach_pool_mailboxes
           where status <> 'retired' and ($1::uuid is null or id = $1::uuid) order by address limit 200`,
          [opts.only ?? null],
        )
      ).rows,
  );
  for (const p of rows) {
    s.mailboxes += 1;
    let connected = false;
    let error: string | null = null;
    if (!p.password_ciphertext) error = "No app password saved.";
    else if (!key) error = "This computer has no team key to open the password.";
    else {
      let secret: ImapSecret | null = null;
      try {
        secret = { password: open(p.password_ciphertext, key), ...(p.smtp_host ? { smtp_host: p.smtp_host } : {}), ...(p.smtp_port ? { smtp_port: p.smtp_port } : {}), ...(p.imap_host ? { imap_host: p.imap_host } : {}), ...(p.imap_port ? { imap_port: p.imap_port } : {}) };
      } catch {
        error = "The saved password was sealed with another team key. Enter it again.";
      }
      if (secret) {
        try {
          await imapClient(p.provider, p.address, secret, d.pool ?? {}).verify();
          connected = true;
        } catch (e) {
          error = e instanceof ReconnectError ? e.message : e instanceof ProviderError ? e.message : "Couldn't sign in.";
          if (e instanceof ReconnectError) s.refused += 1;
          else s.unreachable += 1;
        }
      }
    }
    if (connected) s.signedIn += 1;
    await d.db.asService((q) =>
      q.query("update public.outreach_pool_mailboxes set health = health || $2::jsonb, last_error = $3, last_synced_at = $4, updated_at = now() where id = $1", [
        p.id,
        JSON.stringify({ connected, checked_at: now.toISOString(), ...(error ? { error } : { error: null }) }),
        error,
        now.toISOString(),
      ]),
    );
  }
  // DNS per sending domain (the same checks as a team's own domains).
  const domains = new Map<string, Set<"gmail" | "outlook">>();
  for (const p of rows) {
    const domain = p.address.split("@")[1] ?? "";
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) continue;
    if (!domains.has(domain)) domains.set(domain, new Set());
    domains.get(domain)!.add(p.provider);
  }
  if (d.resolver) {
    for (const [domain, providers] of domains) {
      s.domains += 1;
      const checks = await checkDomain(d.resolver, { domain, providers: [...providers], tracking: null }).catch(() => []);
      const summary = Object.fromEntries(checks.map((c) => [c.key, c.status]));
      await d.db.asService((q) =>
        q.query("update public.outreach_pool_mailboxes set health = health || jsonb_build_object('dns', $2::jsonb, 'dns_at', $3::text) where split_part(address, '@', 2) = $1", [domain, JSON.stringify(summary), now.toISOString()]),
      );
    }
  }
  await d.db.asService((q) => q.query("update public.outreach_managed_service set health = health || jsonb_build_object('check_at', $1::text), last_checked_at = $1::timestamptz where id", [now.toISOString()]));
  return s;
}
