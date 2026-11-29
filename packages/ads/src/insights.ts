// Ad platform reports to climbOS daily facts.
//
// Each campaign day becomes facts with dimension "campaign:<platform id>":
//   ad_spend (major units of the account currency), impressions, clicks,
//   conversions and revenue (the platform's own attributed conversion value).
// ad_spend is also written as a workspace total (dimension "") so CAC and
// MER work; platform-attributed conversions and revenue are not, because the
// store and analytics already report the real totals and adding the
// platform's claims would count sales twice.
// The facts' source is the connection provider: "meta_ads" or "google_ads".

import { isObject } from "./http";
import { majorToMinor, microsToMinor, minorToMajor } from "./money";

export type AdFact = { date: string; metric: "ad_spend" | "impressions" | "clicks" | "conversions" | "revenue"; dimension: string; value: number };

export type CampaignDay = {
  date: string;
  campaignId: string;
  spendMinor: number;
  impressions: number;
  clicks: number;
  conversions: number;
  /** In major units of the account currency. */
  revenue: number;
};

export const campaignDimension = (campaignId: string) => `campaign:${campaignId}`;

const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Meta action types counted as conversions (and whose action_values count as
 * revenue): the grouped types, which cover website, app and on-Facebook
 * events. Channel types such as "offsite_conversion.fb_pixel_purchase" are
 * parts of them, so listing both would double count.
 * checked 2026-11-29 against https://developers.facebook.com/docs/marketing-api/reference/ads-action-stats
 * (omni_purchase "Purchases", lead "All offsite leads plus all On-Facebook
 * leads", omni_complete_registration "Registrations Completed").
 * verify: the page doesn't say whether the grouped types are de-duplicated
 * across channels; Meta's Ads Manager uses them as the de-duplicated totals.
 */
export const META_CONVERSION_ACTIONS = ["omni_purchase", "lead", "omni_complete_registration"];

/** Rows from GET /act_<id>/insights?level=campaign&time_increment=1. */
export function metaInsightRows(rows: unknown[], currency: string, conversionActions = META_CONVERSION_ACTIONS): CampaignDay[] {
  const out: CampaignDay[] = [];
  const pick = (list: unknown) =>
    Array.isArray(list)
      ? list.reduce((n: number, a) => (isObject(a) && conversionActions.includes(String(a.action_type)) ? n + num(a.value) : n), 0)
      : 0;
  for (const r of rows) {
    if (!isObject(r) || typeof r.date_start !== "string" || !DATE.test(r.date_start) || !r.campaign_id) continue;
    out.push({
      date: r.date_start,
      campaignId: String(r.campaign_id),
      spendMinor: majorToMinor(num(r.spend), currency),
      impressions: num(r.impressions),
      clicks: num(r.clicks),
      conversions: pick(r.actions),
      revenue: pick(r.action_values),
    });
  }
  return out;
}

/** Rows from googleAds:search (REST JSON is camelCase; int64 values arrive as strings). */
export function googleInsightRows(rows: unknown[], currency: string): CampaignDay[] {
  const out: CampaignDay[] = [];
  for (const r of rows) {
    if (!isObject(r) || !isObject(r.campaign) || !isObject(r.segments) || !isObject(r.metrics)) continue;
    const date = r.segments.date;
    if (typeof date !== "string" || !DATE.test(date) || !r.campaign.id) continue;
    out.push({
      date,
      campaignId: String(r.campaign.id),
      spendMinor: microsToMinor(num(r.metrics.costMicros), currency),
      impressions: num(r.metrics.impressions),
      clicks: num(r.metrics.clicks),
      conversions: num(r.metrics.conversions),
      revenue: num(r.metrics.conversionsValue),
    });
  }
  return out;
}

/** Campaign days to daily facts, adding the ad_spend total per date. */
export function campaignDaysToFacts(days: CampaignDay[], currency: string): AdFact[] {
  const facts: AdFact[] = [];
  const total = new Map<string, number>();
  const round = (n: number) => Math.round(n * 100) / 100;
  for (const d of days) {
    const dim = campaignDimension(d.campaignId);
    facts.push(
      { date: d.date, metric: "ad_spend", dimension: dim, value: minorToMajor(d.spendMinor, currency) },
      { date: d.date, metric: "impressions", dimension: dim, value: d.impressions },
      { date: d.date, metric: "clicks", dimension: dim, value: d.clicks },
      { date: d.date, metric: "conversions", dimension: dim, value: round(d.conversions) },
      { date: d.date, metric: "revenue", dimension: dim, value: round(d.revenue) },
    );
    total.set(d.date, (total.get(d.date) ?? 0) + d.spendMinor);
  }
  for (const [date, minor] of [...total].sort(([a], [b]) => a.localeCompare(b))) {
    facts.push({ date, metric: "ad_spend", dimension: "", value: minorToMajor(minor, currency) });
  }
  return facts;
}

/** Lifetime spend per campaign id, in minor units. */
export function spendByCampaign(days: CampaignDay[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const d of days) m.set(d.campaignId, (m.get(d.campaignId) ?? 0) + d.spendMinor);
  return m;
}
