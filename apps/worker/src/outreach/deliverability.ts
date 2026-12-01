// climbOS outreach engine: deliverability. DNS checks for every sending
// domain, blocklists staff switched on, DMARC aggregate reports, and inbox
// placement tests through staff seed mailboxes.

import {
  blocklistQuery,
  checkDomain,
  parseDmarcReport,
  readBlocklistAnswer,
  summariseDmarc,
  type BlocklistConfig,
  type DomainCheck,
  type Resolver,
} from "@climbos/outreach";
import { promises as dns } from "@climbos/platform/dns";
import { gunzipSync, inflateRawSync } from "@climbos/platform/zlib";
import { parseMail } from "@climbos/platform/mail";
import { open } from "../secrets";
import { keyOf, loadMailbox, nowOf, openClient, type EngineDeps } from "./deps";
import { buildMime, newMessageId } from "./mime";
import { loadSeed, seedClient } from "./warmup";

export const nodeResolver: Resolver = {
  txt: async (name) => (await dns.resolveTxt(name)).map((chunks) => chunks.join("")),
  mx: (name) => dns.resolveMx(name),
  cname: (name) => dns.resolveCname(name),
};

export type DeliverabilityDeps = EngineDeps & {
  resolver?: Resolver;
  /** A-record lookups for blocklists (null: no answer). */
  lookupA?: (name: string) => Promise<string[] | null>;
  /** The CNAME target customers point their tracking subdomain at. */
  trackingTarget?: string | null;
};

const lookupA = async (name: string) => {
  try {
    return await dns.resolve4(name);
  } catch (e) {
    return ["ENOTFOUND", "ENODATA"].includes((e as { code?: string }).code ?? "") ? null : ["127.255.255.255"];
  }
};

/** Runs every check for one workspace's sending domains. Notifies owners about new failures. */
export async function checkWorkspaceDomains(d: DeliverabilityDeps, ws: string): Promise<{ domains: number; failing: number }> {
  const now = nowOf(d);
  const domains = await d.db.asService(async (q) =>
    (
      await q.query<{ domain: string; providers: string[]; tracking_host: string | null; previous: Record<string, string> | null }>(
        `select split_part(m.address, '@', 2) as domain, array_agg(distinct m.provider) as providers,
           (select o.tracking_host from public.outreach_domains o where o.workspace_id = $1 and o.domain = split_part(m.address, '@', 2)) as tracking_host,
           (select o.checks_summary from public.outreach_domains o where o.workspace_id = $1 and o.domain = split_part(m.address, '@', 2)) as previous
         from public.outreach_mailboxes m where m.workspace_id = $1 group by 1`,
        [ws],
      )
    ).rows,
  );
  const lists = await d.db.asService(async (q) => ((await q.query<{ value: BlocklistConfig[] }>("select value from public.platform_settings where key = 'outreach_dnsbl_lists'")).rows[0]?.value ?? []).filter((l) => l.enabled));
  const dqsKey = await d.db.asService(async (q) => {
    const sealed = (await q.query<{ ciphertext: string }>("select ciphertext from public.platform_secrets where provider = 'spamhaus_dqs' and active order by coalesce(rotated_at, created_at) desc limit 1")).rows[0]?.ciphertext;
    const key = keyOf(d);
    if (!sealed || !key) return null;
    try {
      return open(sealed, key);
    } catch {
      return null;
    }
  });
  let failing = 0;
  for (const dm of domains) {
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(dm.domain)) continue;
    const target = d.trackingTarget ?? process.env.OUTREACH_TRACKING_CNAME?.trim() ?? null;
    const checks: DomainCheck[] = await checkDomain(d.resolver ?? nodeResolver, {
      domain: dm.domain,
      providers: dm.providers.filter((p): p is "gmail" | "outlook" => p === "gmail" || p === "outlook"),
      tracking: dm.tracking_host && target ? { host: dm.tracking_host, target } : null,
    });
    const summary = Object.fromEntries(checks.map((c) => [c.key, c.status]));
    // Google and Microsoft send from shared servers, so only domain lists say anything about this sender.
    const blocklists: { id: string; name: string; target: string; result: string; removal_url: string | null }[] = [];
    for (const l of lists.filter((x) => x.kind === "domain")) {
      for (const t of [dm.domain, ...(dm.tracking_host ? [dm.tracking_host] : [])]) {
        const name = blocklistQuery(t, l, dqsKey);
        if (!name) continue;
        const result = readBlocklistAnswer(await (d.lookupA ?? lookupA)(name));
        blocklists.push({ id: l.id, name: l.name, target: t, result, removal_url: l.removal_url ?? null });
      }
    }
    const listed = blocklists.some((b) => b.result === "listed");
    await d.db.asService(async (q) => {
      await q.query(
        `insert into public.outreach_domains (workspace_id, domain, providers, checks, checks_summary, blocklists, checked_at, tracking_verified_at)
         values ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7, case when $8 then $7::timestamptz end)
         on conflict (workspace_id, domain) do update set providers = excluded.providers, checks = excluded.checks, checks_summary = excluded.checks_summary,
           blocklists = excluded.blocklists, checked_at = excluded.checked_at,
           tracking_verified_at = case when $8 then coalesce(outreach_domains.tracking_verified_at, excluded.checked_at) else null end`,
        [ws, dm.domain, dm.providers, JSON.stringify(checks), JSON.stringify(summary), JSON.stringify(blocklists), now.toISOString(), summary.tracking === "pass"],
      );
      await q.query("update public.outreach_mailboxes set health = health || jsonb_build_object('blocklisted', $3::boolean) where workspace_id = $1 and split_part(address, '@', 2) = $2", [ws, dm.domain, listed]);
      const newlyFailing = checks.filter((c) => c.status === "fail" && dm.previous?.[c.key] !== "fail");
      if (newlyFailing.length || (listed && !(dm.previous as Record<string, unknown> | null)?.listed)) {
        failing += 1;
        await q.query("select public.notify($1, 'outreach.deliverability', $2, $3, public.workspace_path($1, 'outreach/deliverability'), 'owners')", [
          ws,
          `${dm.domain} needs attention`,
          listed ? `${dm.domain} is on a blocklist. See what to do.` : `${newlyFailing.map((c) => c.name).join(", ")}: ${newlyFailing[0]!.detail}`.slice(0, 300),
        ]);
      }
      if (listed) await q.query("update public.outreach_domains set checks_summary = checks_summary || '{\"listed\": true}'::jsonb where workspace_id = $1 and domain = $2", [ws, dm.domain]);
    });
  }
  return { domains: domains.length, failing };
}

// ---------------------------------------------------------------------------
// DMARC aggregate reports
// ---------------------------------------------------------------------------

/** The XML inside a report attachment: gzip, zip (deflate or stored) or plain XML. */
export function unpackReport(name: string, data: Buffer): string | null {
  try {
    if (data[0] === 0x1f && data[1] === 0x8b) return gunzipSync(data, { maxOutputLength: 20_000_000 }).toString("utf8");
    if (data.readUInt32LE(0) === 0x04034b50) {
      const method = data.readUInt16LE(8);
      const size = data.readUInt32LE(18);
      const nameLen = data.readUInt16LE(26);
      const extra = data.readUInt16LE(28);
      const start = 30 + nameLen + extra;
      const body = data.subarray(start, size ? start + size : undefined);
      if (method === 0) return body.toString("utf8");
      if (method === 8) return inflateRawSync(body, { maxOutputLength: 20_000_000 }).toString("utf8");
      return null;
    }
    const text = data.toString("utf8");
    return /<feedback[\s>]/.test(text) || /\.xml$/i.test(name) ? text : null;
  } catch {
    return null;
  }
}

/** Reads new reports from staff's DMARC report mailbox and files them under the workspaces that send from each domain. */
export async function ingestDmarc(d: EngineDeps): Promise<number> {
  const seeds = await d.db.asService(async (q) => (await q.query<{ id: string; sync_cursor: string | null; created_at: string }>("select id, sync_cursor, created_at from public.outreach_seed_mailboxes where status = 'active' and 'dmarc' = any (purposes) and auth = 'oauth'")).rows);
  let n = 0;
  for (const s of seeds) {
    const seed = await d.db.asService((q) => loadSeed(q, s.id));
    if (!seed) continue;
    const client = await seedClient(d, seed);
    const changes = await client.changes(s.sync_cursor, new Date(s.created_at));
    for (const ref of changes.refs.slice(0, 200)) {
      const raw = await client.fetchRaw(ref.providerMessageId);
      if (!raw) continue;
      const mail = await parseMail(raw);
      for (const a of mail.attachments ?? []) {
        const xml = unpackReport(a.filename ?? "", Buffer.from(a.content.buffer, a.content.byteOffset, a.content.byteLength));
        const r = xml ? parseDmarcReport(xml) : null;
        if (!r) continue;
        const sum = summariseDmarc([r]);
        n += await d.db.asService(async (q) =>
          (
            await q.query(
              `insert into public.outreach_dmarc_reports (workspace_id, domain, org_name, report_id, begin_at, end_at, policy, messages, aligned, failed, quarantined, rejected, sources)
               select o.workspace_id, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12 from public.outreach_domains o where o.domain = $1
               on conflict (workspace_id, domain, org_name, report_id) do nothing returning id`,
              [r.domain, r.orgName, r.reportId, r.begin.toISOString(), r.end.toISOString(), r.policy, sum.messages, sum.aligned, sum.failed, sum.quarantined, sum.rejected, sum.sources],
            )
          ).rows.length,
        );
      }
    }
    await d.db.asService((q) => q.query("update public.outreach_seed_mailboxes set sync_cursor = $2, last_checked_at = now() where id = $1", [s.id, changes.cursor.slice(0, 4000)]));
  }
  return n;
}

// ---------------------------------------------------------------------------
// Inbox placement tests
// ---------------------------------------------------------------------------

const PLACEMENT_WAIT_MINUTES = 30;

/** Sends one test copy from the mailbox to every active placement seed, one at a time. */
export async function sendPlacementTest(d: EngineDeps, testId: string): Promise<{ sent: number }> {
  const t = await d.db.asService(async (q) => (await q.query<{ id: string; workspace_id: string; mailbox_id: string; status: string }>("select id, workspace_id, mailbox_id, status from public.outreach_placement_tests where id = $1", [testId])).rows[0]);
  if (!t || t.status !== "queued") return { sent: 0 };
  const m = await d.db.asService((q) => loadMailbox(q, t.mailbox_id));
  if (!m) return { sent: 0 };
  await d.db.asService((q) => q.query("update public.outreach_placement_tests set status = 'sending' where id = $1", [t.id]));
  const seeds = await d.db.asService(async (q) => (await q.query<{ id: string; provider: "gmail" | "outlook" | "yahoo"; address: string }>("select id, provider, address from public.outreach_seed_mailboxes where status = 'active' and 'placement' = any (purposes) order by provider, address")).rows);
  // The campaign's own first email when there is one (what really goes out), else a plain note.
  const sample = await d.db.asService(async (q) =>
    (await q.query<{ subject: string; body_text: string }>("select subject, body_text from public.outreach_messages where mailbox_id = $1 and kind = 'campaign' and step = 0 and status = 'sent' order by created_at desc limit 1", [m.id])).rows[0],
  );
  const client = await openClient(d, m);
  let sent = 0;
  for (const s of seeds) {
    const rfc = newMessageId(m.address);
    await d.db.asService((q) => q.query("insert into public.outreach_placement_results (test_id, workspace_id, seed_id, provider, rfc_message_id, status) values ($1, $2, $3, $4, $5, 'sending')", [t.id, t.workspace_id, s.id, s.provider, rfc]));
    try {
      const raw = await buildMime({
        fromName: m.sender_name ?? m.address,
        fromAddress: m.address,
        to: s.address,
        subject: sample?.subject ?? "Quick question",
        text: sample?.body_text ?? "Hi,\n\nI wanted to ask you a quick question about your week. Do you have a minute on Thursday?\n\nThanks",
        messageId: rfc,
      });
      await client.send(raw, { rfcMessageId: rfc });
      await d.db.asService((q) => q.query("update public.outreach_placement_results set status = 'sent', sent_at = now() where rfc_message_id = $1", [rfc]));
      sent += 1;
    } catch {
      await d.db.asService((q) => q.query("update public.outreach_placement_results set status = 'failed' where rfc_message_id = $1", [rfc]));
    }
  }
  await d.db.asService((q) => q.query("update public.outreach_placement_tests set status = $2, error = $3 where id = $1", [t.id, sent ? "checking" : "failed", sent ? null : "No test email could be sent."]));
  return { sent };
}

/** Looks up where each copy landed; after 30 minutes a copy that hasn't arrived counts as missing. */
export async function checkPlacementTests(d: EngineDeps): Promise<number> {
  const now = nowOf(d);
  const rows = await d.db.asService(async (q) =>
    (await q.query<{ id: string; test_id: string; seed_id: string | null; rfc_message_id: string; sent_at: string }>("select r.id, r.test_id, r.seed_id, r.rfc_message_id, r.sent_at from public.outreach_placement_results r join public.outreach_placement_tests t on t.id = r.test_id where t.status = 'checking' and r.status = 'sent' and r.placement is null limit 200")).rows,
  );
  let n = 0;
  for (const r of rows) {
    const seed = r.seed_id ? await d.db.asService((q) => loadSeed(q, r.seed_id!)) : null;
    let placement: string | null = null;
    if (seed) {
      try {
        const found = await (await seedClient(d, seed)).findByRfcId(r.rfc_message_id);
        placement = found?.folder ?? null;
      } catch {
        placement = null;
      }
    }
    if (!placement && now.getTime() - new Date(r.sent_at).getTime() > PLACEMENT_WAIT_MINUTES * 60_000) placement = "missing";
    if (placement) {
      await d.db.asService((q) => q.query("update public.outreach_placement_results set placement = $2, checked_at = now() where id = $1", [r.id, placement]));
      n += 1;
    }
  }
  await d.db.asService((q) =>
    q.query(
      `update public.outreach_placement_tests t set status = 'done', finished_at = now(), summary = (
         select jsonb_build_object(
           'inbox', count(*) filter (where r.placement = 'inbox'), 'promotions', count(*) filter (where r.placement = 'promotions'),
           'spam', count(*) filter (where r.placement = 'spam'), 'missing', count(*) filter (where r.placement in ('missing', 'other')),
           'by_provider', (select jsonb_object_agg(p.provider, p.counts) from (
             select r2.provider, jsonb_build_object('inbox', count(*) filter (where r2.placement = 'inbox'), 'promotions', count(*) filter (where r2.placement = 'promotions'),
               'spam', count(*) filter (where r2.placement = 'spam'), 'missing', count(*) filter (where r2.placement in ('missing', 'other'))) as counts
             from public.outreach_placement_results r2 where r2.test_id = t.id and r2.status = 'sent' group by r2.provider) p))
         from public.outreach_placement_results r where r.test_id = t.id and r.status = 'sent')
       where t.status = 'checking' and not exists (select 1 from public.outreach_placement_results r where r.test_id = t.id and r.status = 'sent' and r.placement is null)`,
    ),
  );
  return n;
}
