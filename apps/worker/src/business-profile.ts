// The workspace's targets from its own business profile, for every worker
// path that suggests or ranks (packages/leads/src/business-profile/targets.ts):
// fit scores, signal relevance and triggers, opportunities, technology gaps,
// tenders, mentions, news and job boards. One read per call; the parts the
// profile leaves empty fall back to the older settings.

import { profileTargets, type ProfileTargets } from "@climbos/leads/business-profile";
import type { Offer } from "@climbos/leads/intel";
import type { Queryable } from "./db";

type Row = {
  profile: unknown;
  offerings: string | null;
  customers: string | null;
  locations: string[] | null;
  target_categories: string[] | null;
  target_locations: string[] | null;
  target_tech: string[] | null;
  min_people: number | null;
  max_people: number | null;
  lookalike_on: boolean | null;
  keywords: string[] | null;
  competitors: string[] | null;
};

type OfferRow = { id: string; name: string; problems: string[]; industries: string[]; signals: string[]; buyer_titles: string[] };

/** The team's offers (not archived), in their order. */
export async function loadOfferRows(q: Queryable, ws: string): Promise<Offer[]> {
  const { rows } = await q.query<OfferRow>(
    "select id, name, problems, industries, signals, buyer_titles from public.workspace_offers where workspace_id = $1 and archived_at is null order by position, created_at",
    [ws],
  );
  return rows.map((o) => ({ id: o.id, name: o.name, problems: o.problems, industries: o.industries, signals: o.signals, buyerTitles: o.buyer_titles }));
}

/** Competitor sites as names ("acme-routing.com" → "acme routing"). */
export const competitorName = (domain: string) => domain.replace(/^www\./, "").split(".")[0]!.replace(/-/g, " ");

export async function loadTargets(q: Queryable, ws: string): Promise<ProfileTargets> {
  const [row, offers] = await Promise.all([
    q.query<Row>(
      `select b.profile, b.offerings, b.customers, b.locations,
         l.target_categories, l.target_locations, l.target_tech, l.min_people, l.max_people, l.lookalike_on,
         s.keywords,
         (select array_agg(c.domain order by c.created_at) from (select domain, created_at from public.seo_competitors where workspace_id = $1 order by created_at limit 10) c) as competitors
       from (select 1) one
       left join public.business_profiles b on b.workspace_id = $1
       left join public.lead_settings l on l.workspace_id = $1
       left join public.intent_settings s on s.workspace_id = $1`,
      [ws],
    ),
    loadOfferRows(q, ws),
  ]);
  const r = row.rows[0];
  return profileTargets({
    profile: r?.profile ?? {},
    offers,
    legacy: r ? { offerings: r.offerings, customers: r.customers, locations: r.locations } : null,
    lead: r ? { target_categories: r.target_categories, target_locations: r.target_locations, target_tech: r.target_tech, min_people: r.min_people, max_people: r.max_people, lookalike_on: r.lookalike_on } : null,
    intentKeywords: r?.keywords ?? [],
    seoCompetitors: (r?.competitors ?? []).map(competitorName),
  });
}

/**
 * The company columns scoring and the exclusions read, for a select on public.companies c
 * (name, domain and the enrichment's industries for the exclusions and "why suggested";
 * tech_read_at so a missing tool is really missing).
 */
export const COMPANY_PROFILE_SQL = `c.name, c.domain,
  (select string_agg(x ->> 'name', ' · ') from jsonb_array_elements(case when jsonb_typeof(c.enrichment -> 'industries') = 'array' then c.enrichment -> 'industries' else '[]' end) x) as industry_text,
  c.tech_read_at is not null as tech_read`;

export type CompanyProfileCols = { name: string; domain: string | null; industry_text: string | null; tech_read: boolean };
