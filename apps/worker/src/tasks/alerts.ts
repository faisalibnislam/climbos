// Alerts and the daily digest (docs/intelligence-plan.md, step 4).
//
// intel_alerts (cron, hourly after intel_refresh): per workspace, everything new
// since the last run (intent_settings.alerts_checked_at): signals on monitored
// companies, companies newly High or Very High on intent, sharp jumps in the
// opportunity score, and new tender matches. packages/leads/src/intel/alerts.ts
// decides which become alerts (types on, strong enough, watched categories);
// public.record_intel_alerts() stores each event once (its event key), so a
// rerun or an overlapping run never alerts twice, and puts it on the bell of
// every member who keeps in-app alerts on.
//
// alert_digest (cron, hourly): each person whose digest hour it is gets one
// email a day with the alerts since their last digest, through the same sender
// as notification emails (Resend, NOTIFICATIONS_FROM_EMAIL, APP_URL: see
// notification-emails.ts); nothing is sent when there is nothing new. The day's
// slot is claimed before sending, so it goes out once.
//
// macOS notifications are shown by each Mac's engine for its signed-in person
// (apps/mac/src/engine/alert-notifier.ts), not here.

import {
  buildAlerts,
  cleanAlertRules,
  cleanBands,
  cleanMonitor,
  digestEmail,
  intentStreakStart,
  isBand,
  type AlertCandidates,
  type AlertDraft,
  type DigestItem,
  type IntentCandidate,
  type JumpCandidate,
  type SignalCandidate,
  type TenderCandidate,
} from "@climbos/leads/intel";
import type { Database, Queryable } from "../db";
import { stopping, type JobContext } from "./context";
import { notificationEmailDepsFromEnv } from "./notification-emails";

/** How far back the first run looks, and how old an event may be and still alert. */
export const FIRST_LOOK_BACK_HOURS = 24;
export const EVENT_MAX_AGE_DAYS = 60;
/**
 * Each run also looks this far back before the last cursor. A signal, score or tender match is
 * stamped when its transaction starts (detected_at, computed_at and matched_at default to now()),
 * so one committed after the last run, or synced in from another Mac, can carry a time before the
 * cursor. Event keys make the overlap safe: what already alerted is skipped, never repeated.
 */
export const CURSOR_OVERLAP_HOURS = 6;

type Settings = { monitor: unknown; alert_rules: unknown; keywords: string[] | null; watch: Record<string, unknown> | null; bands: unknown; alerts_checked_at: string | null };

/** The tracked-company test the scheduled checks use, for alerts too (rules then narrow or widen it). */
const MONITORED = `public.monitor_allows($1, c.id, (
  exists (select 1 from public.deals d where d.company_id = c.id and d.workspace_id = c.workspace_id and d.stage in ('lead', 'qualified', 'booked'))
  or exists (select 1 from public.lead_list_members m where m.company_id = c.id and m.workspace_id = c.workspace_id)
  or c.intent_score >= 30
  or coalesce(cs.opportunity, 0) >= 40))`;

/** Everything that could alert in one workspace between since and until. */
export async function gatherAlertCandidates(q: Queryable, ws: string, since: string, until: string, opts: { bandsRaw: unknown; today: string }): Promise<AlertCandidates> {
  const signals = (
    await q.query<{ id: string; company_id: string; name: string; kind: string; source: string | null; strength: number | null; confidence: number | null; relevance: number | null; title: string; reason: string | null; detail: Record<string, unknown> | null; at: string | null }>(
      `select s.id, s.company_id, c.name, s.kind, s.source, s.strength, s.confidence, s.relevance, s.title, s.reason, s.detail, coalesce(s.event_at, s.detected_at)::text as at
       from public.company_signals s
       join public.companies c on c.id = s.company_id and c.workspace_id = s.workspace_id
       left join public.company_scores cs on cs.company_id = c.id
       where s.workspace_id = $1 and s.status = 'active' and s.detected_at > $2 and s.detected_at <= $3
         and coalesce(s.event_at, s.detected_at) > $3::timestamptz - make_interval(days => $4)
         and not exists (select 1 from public.intel_alerts a where a.workspace_id = s.workspace_id and a.event_key = 'signal:' || s.id::text)
         -- The business profile's exclusions: never alerted on.
         and c.profile_excluded is null
         and ${MONITORED}
       order by s.detected_at
       limit 2000`,
      [ws, since, until, EVENT_MAX_AGE_DAYS],
    )
  ).rows.map(
    (r): SignalCandidate => ({ id: r.id, companyId: r.company_id, companyName: r.name, kind: r.kind, source: r.source, strength: r.strength, confidence: r.confidence, relevance: r.relevance, title: r.title, reason: r.reason, detail: r.detail, at: r.at }),
  );

  const scored = (
    await q.query<{ company_id: string; name: string; band: string | null; intent: number | null; opportunity: number | null }>(
      `select cs.company_id, c.name, cs.band, cs.intent, cs.opportunity
       from public.company_scores cs
       join public.companies c on c.id = cs.company_id and c.workspace_id = cs.workspace_id
       where cs.workspace_id = $1 and cs.computed_at > $2 and cs.computed_at <= $3 and c.profile_excluded is null and ${MONITORED}
       limit 5000`,
      [ws, since, until],
    )
  ).rows;
  const ids = scored.map((s) => s.company_id);
  const history = ids.length
    ? (
        await q.query<{ company_id: string; day: string; intent: number | null; opportunity: number | null }>(
          `select company_id, day::text, intent, opportunity from public.company_score_history
           where workspace_id = $1 and company_id = any($2::uuid[]) and day >= $3::date - 30 order by day`,
          [ws, ids, opts.today],
        )
      ).rows
    : [];
  const byCompany = new Map<string, typeof history>();
  for (const h of history) byCompany.set(h.company_id, [...(byCompany.get(h.company_id) ?? []), h]);
  const highFloor = cleanBands(opts.bandsRaw).high;
  const intent: IntentCandidate[] = [];
  const jumps: JumpCandidate[] = [];
  for (const s of scored) {
    const h = byCompany.get(s.company_id) ?? [];
    if (s.intent !== null && isBand(s.band) && (s.band === "high" || s.band === "very_high")) {
      const start = intentStreakStart(h, opts.today, s.intent, highFloor);
      if (start) intent.push({ companyId: s.company_id, companyName: s.name, band: s.band, intent: s.intent, streakStart: start });
    }
    if (s.opportunity !== null) {
      const weekAgo = new Date(Date.parse(opts.today) - 7 * 86_400_000).toISOString().slice(0, 10);
      const past = h.filter((x) => x.day < opts.today && x.opportunity !== null);
      const base = [...past].reverse().find((x) => x.day <= weekAgo) ?? past.find((x) => x.day > weekAgo);
      if (base && base.opportunity !== null) jumps.push({ companyId: s.company_id, companyName: s.name, from: base.opportunity, to: s.opportunity, fromDay: base.day, day: opts.today });
    }
  }
  const recentJumps = new Set(
    (await q.query<{ company_id: string }>("select company_id from public.intel_alerts where workspace_id = $1 and type = 'score_jump' and created_at > $2::timestamptz - interval '7 days' and company_id is not null", [ws, until])).rows.map((r) => r.company_id),
  );

  const tenders = (
    await q.query<{ tender_id: string; title: string; buyer: string | null; score: number; deadline_at: string | null; company_id: string | null; terms: string[] }>(
      `select m.tender_id, t.title, t.buyer, m.score, t.deadline_at::text, m.company_id, m.terms
       from public.tender_matches m join public.tenders t on t.id = m.tender_id
       where m.workspace_id = $1 and m.matched_at > $2 and m.matched_at <= $3 and m.status <> 'dismissed'
         and t.status in ('open', 'planned') and (t.deadline_at is null or t.deadline_at > $3)
         and not exists (select 1 from public.intel_alerts a where a.workspace_id = m.workspace_id and a.event_key = 'tender:' || m.tender_id::text)
       order by m.score desc limit 200`,
      [ws, since, until],
    )
  ).rows.map((r): TenderCandidate => ({ tenderId: r.tender_id, title: r.title, buyer: r.buyer, score: r.score, deadline: r.deadline_at, companyId: r.company_id, terms: r.terms ?? [] }));

  return { signals, intent, jumps, tenders, recentJumps };
}

/** One workspace: gather, decide, store, move the cursor. Returns how many alerts were new. */
export async function alertsForWorkspace(q: Queryable, ws: string): Promise<{ drafts: AlertDraft[]; created: number }> {
  const s = (
    await q.query<Settings & { now: string; today: string }>(
      `select s.monitor, s.alert_rules, s.keywords, s.watch, s.bands, s.alerts_checked_at::text, now()::text as now, (now() at time zone 'utc')::date::text as today
       from (select 1) one left join public.intent_settings s on s.workspace_id = $1`,
      [ws],
    )
  ).rows[0]!;
  const until = s.now;
  const since = s.alerts_checked_at
    ? new Date(Date.parse(s.alerts_checked_at) - CURSOR_OVERLAP_HOURS * 3_600_000).toISOString()
    : new Date(Date.parse(until) - FIRST_LOOK_BACK_HOURS * 3_600_000).toISOString();
  const candidates = await gatherAlertCandidates(q, ws, since, until, { bandsRaw: s.bands, today: s.today });
  const watchOff = new Set(Object.entries(s.watch ?? {}).filter(([, v]) => v === false).map(([k]) => k));
  const drafts = buildAlerts(candidates, { rules: cleanAlertRules(s.alert_rules), monitor: cleanMonitor(s.monitor), keywords: s.keywords ?? [], watchOff });
  let created = 0;
  for (let i = 0; i < drafts.length; i += 500) {
    created += Number((await q.query<{ n: number }>("select public.record_intel_alerts($1, $2::jsonb) as n", [ws, JSON.stringify(drafts.slice(i, i + 500))])).rows[0]?.n ?? 0);
  }
  await q.query(
    `insert into public.intent_settings (workspace_id, alerts_checked_at) values ($1, $2)
     on conflict (workspace_id) do update set alerts_checked_at = excluded.alerts_checked_at`,
    [ws, until],
  );
  return { drafts, created };
}

export function makeIntelAlerts(deps: { db: Database }) {
  return async (_payload: unknown, ctx: JobContext) => {
    const workspaces = await deps.db.asService(async (q) => (await q.query<{ id: string }>("select id from public.workspaces where suspended_at is null order by id")).rows);
    let created = 0;
    for (const { id } of workspaces) {
      if (stopping(ctx)) break;
      try {
        created += (await deps.db.asService((q) => alertsForWorkspace(q, id))).created;
      } catch (e) {
        ctx.log.warn("alerts failed", { workspace_id: id, error: e instanceof Error ? e.message.slice(0, 200) : "error" });
      }
    }
    if (created) ctx.log.info("alerts", { created });
  };
}

// ---------------------------------------------------------------------------
// The daily digest
// ---------------------------------------------------------------------------

export type AlertDigestDeps = { db: Database; apiKey?: string; from?: string; appUrl?: string; fetch?: typeof fetch };

export function makeAlertDigest(deps: AlertDigestDeps) {
  const doFetch = deps.fetch ?? fetch;
  return async (_payload: unknown, ctx: JobContext) => {
    if (!deps.apiKey || !deps.from || !deps.appUrl) return;
    const { now, due } = await deps.db.asService(async (q) => {
      const now = (await q.query<{ now: string }>("select now()::text as now")).rows[0]!.now;
      const due = (await q.query<{ user_id: string; email: string; name: string | null; day: string; since: string }>("select user_id, email, name, day::text, since::text from public.alert_digest_due($1)", [now])).rows;
      return { now, due };
    });
    let sent = 0;
    let empty = 0;
    for (const d of due) {
      if (stopping(ctx)) break;
      const items = await deps.db.asService(async (q) => {
        const claimed = (await q.query<{ ok: boolean }>("select public.claim_alert_digest($1, $2, $3, $4) as ok", [d.user_id, d.day, d.since, now])).rows[0]?.ok;
        if (!claimed) return null;
        return (await q.query<DigestItem>("select workspace_slug, workspace_name, type, level, title, body, link, created_at::text from public.alert_digest_items($1, $2, $3)", [d.user_id, d.since, now])).rows;
      });
      if (!items) continue;
      const email = digestEmail(items, { name: d.name, appUrl: deps.appUrl });
      if (!email) {
        empty += 1;
        await deps.db.asService((q) => q.query("update public.alert_digests set alert_count = 0 where user_id = $1 and day = $2", [d.user_id, d.day]));
        continue;
      }
      try {
        const res = await doFetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${deps.apiKey}`, "Content-Type": "application/json", "Idempotency-Key": `alert-digest-${d.user_id}-${d.day}` },
          body: JSON.stringify({ from: deps.from, to: [d.email], subject: email.subject, text: email.text }),
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) {
          sent += 1;
          await deps.db.asService((q) => q.query("update public.alert_digests set alert_count = $3, sent_at = now() where user_id = $1 and day = $2", [d.user_id, d.day, items.length]));
        } else ctx.log.warn("alert digest failed", { status: res.status });
      } catch {
        ctx.log.warn("alert digest failed", {});
      }
    }
    if (sent || empty) ctx.log.info("alert digests", { sent, empty });
  };
}

export const alertDigestDepsFromEnv = (env: NodeJS.ProcessEnv = process.env) => notificationEmailDepsFromEnv(env);
