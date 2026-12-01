// First-party website intent, database side (docs/site-intent.md). The Mac
// that holds the team's sending lease pulls each site's queued events from
// the relay (apps/mac/src/engine/site/), and this folds them in:
//
//   1. Aggregates, incrementally: visitors (first and last seen, sessions by
//      30-minute gaps, country), page views per visitor, day and page (views
//      and seconds), form submits and tagged clicks, and daily stats per site,
//      day and page kind. Anonymous page views sent before consent (where a
//      site isn't strict) only ever add to the daily stats.
//   2. Identification, only when a visitor identifies themselves: a form with
//      their email (matched to a person in Leads, or added as one when the
//      site allows it), or a climbOS click id from an outreach link. Their
//      earlier visits then attach to that person (and so their company).
//   3. Signals: each identified visitor's touched days (all their days after
//      they were just identified, or the bands changed) become engagement
//      signals, source "site", one per visitor, day and signal
//      (packages/leads/src/site/signals.ts), feeding step 1's scores through
//      company_signals as any evidence does. Unidentified visitors never do.
//
// Every batch is one transaction, and a site's pulled_upto moves in it, so a
// batch pulled twice (the ack lost) is folded in once.

import { companyDomainFromEmail } from "@climbos/leads";
import {
  cleanPageRules,
  cleanSiteBands,
  countSessions,
  foldEvents,
  parseRelayEvent,
  siteSignalKey,
  siteSignalPrefix,
  siteSignalsForVisitor,
  type RelayEvent,
  type SiteSignal,
  type VisitorAction,
  type VisitorDayView,
} from "@climbos/leads/site";
import type { Database, Queryable } from "../db";
import type { Log } from "../log";

export type SiteRow = {
  id: string;
  workspace_id: string;
  name: string;
  site_key: string;
  domains: string[];
  consent_mode: "banner" | "external";
  strict: boolean;
  page_rules: unknown;
  add_contacts: boolean;
  /** At most this many people added from forms a day (UTC), and today's counts (20261207101000_site_form_cap.sql). */
  form_contacts_daily_max: number;
  form_contacts_day: string | null;
  form_contacts_added: number;
  form_contacts_held: number;
  banner_text: string | null;
  policy_url: string | null;
  pulled_upto: string | number;
  relay_synced_at: string | null;
  updated_at: string;
  removed_at: string | null;
};

export const SITE_COLUMNS =
  "id, workspace_id, name, site_key, domains, consent_mode, strict, page_rules, add_contacts, form_contacts_daily_max, form_contacts_day::text as form_contacts_day, form_contacts_added, form_contacts_held, banner_text, policy_url, pulled_upto, relay_synced_at, updated_at, removed_at";

export type IngestResult = { events: number; upto: number; identified: number; contactsAdded: number; signals: number; /** Not added: the site's daily cap was reached. */ contactsHeld: number };

/** Today's form counts for a site (UTC day): reset when the stored day isn't today. */
type FormDay = { day: string; added: number; held: number; max: number; changed: boolean };
const formDayOf = (site: SiteRow, now: Date): FormDay => {
  const day = now.toISOString().slice(0, 10);
  const same = site.form_contacts_day === day;
  return { day, added: same ? site.form_contacts_added : 0, held: same ? site.form_contacts_held : 0, max: site.form_contacts_daily_max ?? 50, changed: false };
};

/** Folds one pulled batch into a site's aggregates and signals. Events at or below the site's pulled_upto are skipped. */
export async function ingestSiteEvents(db: Database, siteId: string, raw: readonly unknown[], now: Date = new Date()): Promise<IngestResult> {
  return db.asService(async (q) => {
    const site = (await q.query<SiteRow>(`select ${SITE_COLUMNS} from public.workspace_sites where id = $1 for update`, [siteId])).rows[0];
    if (!site) return { events: 0, upto: 0, identified: 0, contactsAdded: 0, signals: 0, contactsHeld: 0 };
    const done = Number(site.pulled_upto);
    const events = raw.map(parseRelayEvent).filter((e): e is RelayEvent => e !== null && e.id > done);
    const highest = raw.reduce<number>((m, e) => Math.max(m, Number((e as { id?: unknown } | null)?.id) || 0), done);
    const result: IngestResult = { events: events.length, upto: highest, identified: 0, contactsAdded: 0, signals: 0, contactsHeld: 0 };
    const formDay = formDayOf(site, now);
    const ws = site.workspace_id;
    const f = foldEvents(events, cleanPageRules(site.page_rules));

    // 1. Visitors and sessions.
    const touched = new Map<string, Set<string>>();
    if (f.visitors.length) {
      const known = new Map(
        (
          await q.query<{ visitor_id: string; last_seen_at: string }>("select visitor_id, last_seen_at from public.site_visitors where site_id = $1 and visitor_id = any($2::text[])", [
            site.id,
            f.visitors.map((v) => v.visitor),
          ])
        ).rows.map((r) => [r.visitor_id, Date.parse(r.last_seen_at)]),
      );
      const rows = f.visitors.map((v) => ({
        visitor_id: v.visitor,
        first_seen_at: new Date(Math.min(...v.times)).toISOString(),
        last_seen_at: new Date(Math.max(...v.times)).toISOString(),
        sessions: countSessions(v.times, known.get(v.visitor) ?? null),
        country: v.country,
      }));
      await q.query(
        `insert into public.site_visitors (site_id, visitor_id, workspace_id, first_seen_at, last_seen_at, sessions, country)
         select $1, r.visitor_id, $2, r.first_seen_at, r.last_seen_at, r.sessions, r.country
         from jsonb_to_recordset($3::jsonb) as r(visitor_id text, first_seen_at timestamptz, last_seen_at timestamptz, sessions integer, country text)
         on conflict (site_id, visitor_id) do update set
           first_seen_at = least(site_visitors.first_seen_at, excluded.first_seen_at),
           last_seen_at = greatest(site_visitors.last_seen_at, excluded.last_seen_at),
           sessions = site_visitors.sessions + excluded.sessions,
           country = coalesce(excluded.country, site_visitors.country)`,
        [site.id, ws, JSON.stringify(rows)],
      );
    }

    // 2. Page views per visitor, day and page (time on page goes to that day's row).
    if (f.views.length) {
      await q.query(
        `insert into public.site_page_views (site_id, visitor_id, day, path, workspace_id, page_kind, views, seconds, first_at, last_at, contact_id)
         select $1, r.visitor, r.day, r.path, $2, r.page_kind, r.views, r.seconds, r.first_at, r.last_at, v.contact_id
         from jsonb_to_recordset($3::jsonb) as r(visitor text, day date, path text, page_kind text, views integer, seconds integer, first_at timestamptz, last_at timestamptz)
         left join public.site_visitors v on v.site_id = $1 and v.visitor_id = r.visitor
         on conflict (site_id, visitor_id, day, path) do update set
           views = site_page_views.views + excluded.views,
           seconds = site_page_views.seconds + excluded.seconds,
           first_at = least(site_page_views.first_at, excluded.first_at),
           last_at = greatest(site_page_views.last_at, excluded.last_at),
           page_kind = excluded.page_kind,
           contact_id = coalesce(site_page_views.contact_id, excluded.contact_id)`,
        [site.id, ws, JSON.stringify(f.views)],
      );
      for (const v of f.views) touched.set(v.visitor, (touched.get(v.visitor) ?? new Set()).add(v.day));
    }

    // 3. Forms and tagged clicks (never what was typed: the form's name or the button's label).
    if (f.actions.length) {
      await q.query(
        `insert into public.site_actions (site_id, visitor_id, workspace_id, kind, path, page_kind, label, occurred_at, contact_id, relay_id)
         select $1, r.visitor, $2, r.kind, r.path, r.page_kind, r.label, r.at, v.contact_id, r.relay_id
         from jsonb_to_recordset($3::jsonb) as r(relay_id bigint, visitor text, kind text, path text, page_kind text, label text, at timestamptz)
         left join public.site_visitors v on v.site_id = $1 and v.visitor_id = r.visitor
         on conflict (site_id, relay_id) do nothing`,
        [site.id, ws, JSON.stringify(f.actions)],
      );
      for (const a of f.actions) touched.set(a.visitor, (touched.get(a.visitor) ?? new Set()).add(a.at.slice(0, 10)));
    }

    // 4. Anonymous page views before consent: counted per day and page kind, nothing else.
    if (f.anonymous.length) {
      await q.query(
        `insert into public.site_daily_stats (site_id, day, page_kind, workspace_id, anonymous_views)
         select $1, r.day, r.page_kind, $2, r.views from jsonb_to_recordset($3::jsonb) as r(day date, page_kind text, views integer)
         on conflict (site_id, day, page_kind) do update set anonymous_views = site_daily_stats.anonymous_views + excluded.anonymous_views`,
        [site.id, ws, JSON.stringify(f.anonymous)],
      );
    }

    // 5. Identification: a form with an email, or a click id from an outreach email.
    for (const id of f.identifications) {
      let contact: string | null = null;
      if (id.by === "click" && id.clickId) {
        contact =
          (
            await q.query<{ contact_id: string }>(
              `select m.contact_id from public.outreach_messages m
               where public.site_click_id(m.rfc_message_id) = $2 and m.direction = 'out' and m.rfc_message_id is not null
                 and m.workspace_id = $1 and m.contact_id is not null
               order by m.created_at desc limit 1`,
              [ws, id.clickId],
            )
          ).rows[0]?.contact_id ?? null;
        if (!contact) continue;
      } else if (id.by === "form" && id.email) {
        // Someone erased from Leads stays erased: a form (one still queued at the relay, or a later
        // one) neither adds them back nor keeps their email on the visitor.
        if (await wasErased(q, ws, id.email)) continue;
        contact = await contactForEmail(q, site, id.email, id.visitor, result, formDay);
      }
      const r = await q.query(
        `update public.site_visitors set
           contact_id = coalesce($3::uuid, contact_id),
           email = coalesce($4, email),
           identified_by = $5, identified_at = $6,
           backfill = backfill or ($3::uuid is not null and contact_id is distinct from $3::uuid)
         where site_id = $1 and visitor_id = $2
           and (contact_id is distinct from coalesce($3::uuid, contact_id) or email is distinct from coalesce($4, email))
         returning 1`,
        [site.id, id.visitor, contact, id.by === "form" ? id.email : null, id.by, id.at],
      );
      if (r.rows.length && contact) result.identified += 1;
    }

    // 6. Daily stats for the days this batch touched.
    const days = [...new Set(f.views.map((v) => v.day))];
    if (days.length) await refreshDailyStats(q, site.id, days);

    await q.query(
      `update public.workspace_sites set pulled_upto = greatest(pulled_upto, $2::bigint), last_pulled_at = $3,
         last_event_at = case when $4::timestamptz is null then last_event_at else greatest(coalesce(last_event_at, $4::timestamptz), $4::timestamptz) end
       where id = $1`,
      [site.id, highest, now.toISOString(), events.length ? new Date(Math.max(...events.map((e) => e.at))).toISOString() : null],
    );
    if (formDay.changed) {
      await q.query("update public.workspace_sites set form_contacts_day = $2::date, form_contacts_added = $3, form_contacts_held = $4 where id = $1", [
        site.id,
        formDay.day,
        formDay.added,
        formDay.held,
      ]);
    }

    // 7. Signals for identified visitors' touched days, and all days of those just identified.
    result.signals = await refreshSiteSignals(q, site, touched);
    return result;
  });
}

/** Whether this email belongs to someone erased from the workspace (erase_contact keeps only its hash, reason 'erased'). */
async function wasErased(q: Queryable, ws: string, email: string): Promise<boolean> {
  const r = await q.query(
    "select 1 from public.suppressions where workspace_id = $1 and reason = 'erased' and value = 'sha256:' || encode(sha256(convert_to(lower($2), 'UTF8')), 'hex') limit 1",
    [ws, email],
  );
  return r.rows.length > 0;
}

/**
 * The person a form's email belongs to: in Leads already, else added when the
 * site allows it (with their company when its domain is in Leads) and its
 * daily cap isn't reached. Past the cap the visitor keeps the email and is
 * linked when that person is added another way.
 */
async function contactForEmail(q: Queryable, site: SiteRow, email: string, visitor: string, result: IngestResult, formDay: FormDay): Promise<string | null> {
  const ws = site.workspace_id;
  const found = (await q.query<{ id: string }>("select id from public.contacts where workspace_id = $1 and lower(email) = $2 limit 1", [ws, email])).rows[0];
  if (found) return found.id;
  if (!site.add_contacts) return null;
  if (formDay.added >= formDay.max) {
    formDay.held += 1;
    formDay.changed = true;
    result.contactsHeld += 1;
    return null;
  }
  const domain = companyDomainFromEmail(email);
  const companies = domain ? (await q.query<{ id: string }>("select id from public.companies where workspace_id = $1 and domain = $2 limit 2", [ws, domain])).rows : [];
  const path = (await q.query<{ path: string }>("select path from public.site_actions where site_id = $1 and visitor_id = $2 and kind = 'form' order by occurred_at desc limit 1", [site.id, visitor])).rows[0]?.path ?? null;
  const added = await q.query<{ id: string }>(
    `insert into public.contacts (workspace_id, company_id, email, source)
     values ($1, $2, $3, $4::jsonb)
     on conflict (workspace_id, lower(email)) where email is not null do nothing
     returning id`,
    [ws, companies.length === 1 ? companies[0]!.id : null, email, JSON.stringify({ kind: "website_form", site: site.name, site_id: site.id, ...(path ? { path } : {}) })],
  );
  if (added.rows[0]) {
    result.contactsAdded += 1;
    formDay.added += 1;
    formDay.changed = true;
    return added.rows[0].id;
  }
  return (await q.query<{ id: string }>("select id from public.contacts where workspace_id = $1 and lower(email) = $2 limit 1", [ws, email])).rows[0]?.id ?? null;
}

async function refreshDailyStats(q: Queryable, siteId: string, days: string[]): Promise<void> {
  await q.query(
    `insert into public.site_daily_stats (site_id, day, page_kind, workspace_id, views, visitors, identified)
     select p.site_id, p.day, p.page_kind, min(p.workspace_id::text)::uuid, sum(p.views), count(distinct p.visitor_id), count(distinct p.visitor_id) filter (where p.contact_id is not null)
     from public.site_page_views p where p.site_id = $1 and p.day = any($2::date[])
     group by p.site_id, p.day, p.page_kind
     on conflict (site_id, day, page_kind) do update set views = excluded.views, visitors = excluded.visitors, identified = excluded.identified`,
    [siteId, days],
  );
}

/**
 * Links visitors whose email now belongs to a person in Leads (added after
 * they filled in the form), then writes signals for the visitors due: those
 * just identified or with changed bands (all their days), and `touched` ones
 * (those days only). Returns the signals written.
 */
export async function refreshSiteSignals(q: Queryable, site: SiteRow, touched: Map<string, Set<string>> = new Map()): Promise<number> {
  const ws = site.workspace_id;
  await q.query(
    `update public.site_visitors v set contact_id = c.id, backfill = true
     from public.contacts c
     where v.site_id = $1 and v.contact_id is null and v.email is not null and c.workspace_id = $2 and lower(c.email) = v.email`,
    [site.id, ws],
  );
  const backfill = (await q.query<{ visitor_id: string }>("select visitor_id from public.site_visitors where site_id = $1 and backfill", [site.id])).rows.map((r) => r.visitor_id);
  if (backfill.length) {
    // Their earlier visits attach to the person now.
    await q.query(
      `update public.site_page_views p set contact_id = v.contact_id from public.site_visitors v
       where p.site_id = $1 and v.site_id = p.site_id and v.visitor_id = p.visitor_id and v.backfill and p.contact_id is null and v.contact_id is not null`,
      [site.id],
    );
    await q.query(
      `update public.site_actions a set contact_id = v.contact_id from public.site_visitors v
       where a.site_id = $1 and v.site_id = a.site_id and v.visitor_id = a.visitor_id and v.backfill and a.contact_id is null and v.contact_id is not null`,
      [site.id],
    );
    const days = (await q.query<{ day: string }>("select distinct day::text as day from public.site_page_views where site_id = $1 and visitor_id = any($2::text[])", [site.id, backfill])).rows.map((r) => r.day);
    if (days.length) await refreshDailyStats(q, site.id, days);
  }
  const due = [...new Set([...backfill, ...touched.keys()])];
  if (!due.length) return 0;
  const people = new Map(
    (
      await q.query<{ visitor_id: string; contact_id: string; company_id: string | null }>(
        `select v.visitor_id, v.contact_id, c.company_id from public.site_visitors v join public.contacts c on c.id = v.contact_id
         where v.site_id = $1 and v.visitor_id = any($2::text[])`,
        [site.id, due],
      )
    ).rows.map((r) => [r.visitor_id, r]),
  );
  let written = 0;
  if (people.size) {
    const ids = [...people.keys()];
    const [viewsRes, actionsRes, settingsRes] = await Promise.all([
      q.query<VisitorDayView & { visitor_id: string }>(
        "select visitor_id, day::text as day, path, page_kind, views, seconds, last_at from public.site_page_views where site_id = $1 and visitor_id = any($2::text[])",
        [site.id, ids],
      ),
      q.query<VisitorAction & { visitor_id: string }>("select visitor_id, kind, path, page_kind, label, occurred_at from public.site_actions where site_id = $1 and visitor_id = any($2::text[])", [site.id, ids]),
      q.query<{ site_bands: unknown }>("select site_bands from public.intent_settings where workspace_id = $1", [ws]),
    ]);
    const bands = cleanSiteBands(settingsRes.rows[0]?.site_bands);
    const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));
    const domain = site.domains[0] ?? null;
    const rows: Record<string, unknown>[] = [];
    const keep = new Map<string, string[]>();
    for (const [visitor, who] of people) {
      const views = viewsRes.rows.filter((r) => r.visitor_id === visitor).map((r) => ({ ...r, last_at: iso(r.last_at) }));
      const actions = actionsRes.rows.filter((r) => r.visitor_id === visitor).map((r) => ({ ...r, occurred_at: iso(r.occurred_at) }));
      const all = backfill.includes(visitor);
      const derived = siteSignalsForVisitor(views, actions, { bands, ...(all ? {} : { only: touched.get(visitor) ?? new Set<string>() }) });
      if (all) keep.set(visitor, derived.map((s) => siteSignalKey(site.id, visitor, s.day, s.signal)));
      for (const s of derived) {
        rows.push({
          company_id: who.company_id,
          contact_id: who.contact_id,
          title: s.title.slice(0, 300),
          reason: s.title.slice(0, 200),
          detail: { event: "site", signal: s.signal, band: s.band, site_id: site.id, visitor_id: visitor, day: s.day, path: s.path, views: s.views, seconds: s.seconds, pages: s.pages },
          strength: s.strength,
          event_at: s.at,
          source_url: domain ? `https://${domain}${s.path}`.slice(0, 2000) : null,
          dedupe_key: siteSignalKey(site.id, visitor, s.day, s.signal as SiteSignal),
        });
      }
    }
    if (rows.length) {
      const out = await q.query(
        `insert into public.company_signals (workspace_id, company_id, contact_id, kind, title, detail, strength, event_at, source, source_url, reason, dedupe_key)
         select $1, r.company_id, r.contact_id, 'engagement', r.title, r.detail, r.strength, r.event_at, 'site', r.source_url, r.reason, r.dedupe_key
         from jsonb_to_recordset($2::jsonb) as r(company_id uuid, contact_id uuid, title text, detail jsonb, strength real, event_at timestamptz, source_url text, reason text, dedupe_key text)
         on conflict (workspace_id, kind, dedupe_key, coalesce(contact_id, company_id)) where dedupe_key is not null
         do update set title = excluded.title, detail = excluded.detail, strength = excluded.strength, event_at = excluded.event_at,
           reason = excluded.reason, company_id = excluded.company_id, source_url = excluded.source_url, last_seen_at = greatest(company_signals.last_seen_at, now())
         where company_signals.strength is distinct from excluded.strength or company_signals.event_at is distinct from excluded.event_at
           or company_signals.company_id is distinct from excluded.company_id or company_signals.detail is distinct from excluded.detail
         returning 1`,
        [ws, JSON.stringify(rows)],
      );
      written = out.rows.length;
    }
    // A full pass also drops this visitor's website signals that no longer hold (a band turned off).
    for (const [visitor, keys] of keep) {
      await q.query(
        `delete from public.company_signals where workspace_id = $1 and kind = 'engagement' and source = 'site'
           and dedupe_key like $2 and not (dedupe_key = any($3::text[]))`,
        [ws, `${siteSignalPrefix(site.id, visitor)}%`, keys],
      );
    }
  }
  if (backfill.length) await q.query("update public.site_visitors set backfill = false where site_id = $1 and visitor_id = any($2::text[])", [site.id, backfill]);
  return written;
}

// ---------------------------------------------------------------------------
// The round the Mac runs (with its relay client)
// ---------------------------------------------------------------------------

export type RelayStatus = {
  registered: boolean;
  queued: number;
  oldestAt: number | null;
  lastEventAt: number | null;
  accepted: number;
  rejected: Record<string, number>;
  lastRejectedOrigin: string | null;
};

/** The relay's site endpoints (apps/relay/src/site.ts), with the team's token. */
export interface SiteRelay {
  register(siteKey: string, config: { domains: string[]; consent: string; strict: boolean; bannerText: string | null; policyUrl: string | null }): Promise<void>;
  pull(siteKey: string, limit: number): Promise<{ events: unknown[]; more: boolean }>;
  ack(siteKey: string, upTo: number): Promise<void>;
  status(siteKey: string): Promise<RelayStatus>;
  remove(siteKey: string): Promise<void>;
}

export type SitePullSummary = { sites: number; registered: number; removed: number; events: number; identified: number; contactsAdded: number; contactsHeld: number; signals: number; errors: string[] };

/**
 * One round for every site: removed sites are taken off the relay, changed
 * ones registered again, then each site's queue is pulled in batches, folded
 * in and acknowledged (the relay deletes what was acknowledged). `only`
 * limits it to one site (Admin › Websites "Check now").
 */
export async function runSitePull(db: Database, relay: SiteRelay, log: Log, opts: { only?: string; batch?: number; maxBatches?: number } = {}): Promise<SitePullSummary> {
  const sum: SitePullSummary = { sites: 0, registered: 0, removed: 0, events: 0, identified: 0, contactsAdded: 0, contactsHeld: 0, signals: 0, errors: [] };
  const sites = await db.asService(async (q) => (await q.query<SiteRow>(`select ${SITE_COLUMNS} from public.workspace_sites ${opts.only ? "where id = $1" : ""} order by created_at`, opts.only ? [opts.only] : [])).rows);
  const note = (site: SiteRow, error: string | null) =>
    db.asService((q) => q.query("update public.workspace_sites set relay_error = $2 where id = $1 and relay_error is distinct from $2", [site.id, error ? error.slice(0, 300) : null]));
  for (const site of sites) {
    if (site.removed_at) {
      try {
        await relay.remove(site.site_key);
        await db.asService((q) => q.query("delete from public.workspace_sites where id = $1", [site.id]));
        sum.removed += 1;
      } catch (e) {
        sum.errors.push(`${site.name}: ${message(e)}`);
      }
      continue;
    }
    sum.sites += 1;
    try {
      if (!site.relay_synced_at || Date.parse(site.relay_synced_at) < Date.parse(site.updated_at)) {
        await relay.register(site.site_key, { domains: site.domains, consent: site.consent_mode, strict: site.strict, bannerText: site.banner_text, policyUrl: site.policy_url });
        await db.asService((q) => q.query("update public.workspace_sites set relay_synced_at = now(), relay_error = null where id = $1", [site.id]));
        sum.registered += 1;
      }
      for (let i = 0; i < (opts.maxBatches ?? 20); i++) {
        const { events, more } = await relay.pull(site.site_key, opts.batch ?? 500);
        if (!events.length) break;
        const r = await ingestSiteEvents(db, site.id, events);
        await relay.ack(site.site_key, r.upto);
        sum.events += r.events;
        sum.identified += r.identified;
        sum.contactsAdded += r.contactsAdded;
        sum.contactsHeld += r.contactsHeld;
        if (r.contactsHeld) log.warn("website forms: daily limit reached, people not added", { site: site.id, held: r.contactsHeld });
        sum.signals += r.signals;
        if (!more) break;
      }
      // Bands changed, or people added since their form: signals for those visitors.
      sum.signals += await db.asService((q) => refreshSiteSignals(q, site));
      await note(site, null);
    } catch (e) {
      const m = message(e);
      sum.errors.push(`${site.name}: ${m}`);
      await note(site, m).catch(() => undefined);
      log.warn("website events: round failed", { site: site.id, error: m });
    }
  }
  if (sum.events || sum.errors.length || sum.removed) log.info("website events", { ...sum, errors: sum.errors.length });
  return sum;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Daily: raw website rows past each site's retention (stats kept 400 days). */
export async function pruneSiteData(db: Database): Promise<Record<string, number>> {
  return db.asService(async (q) => (await q.query<{ r: Record<string, number> }>("select public.prune_site_data() as r")).rows[0]!.r);
}
