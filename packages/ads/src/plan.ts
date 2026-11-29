// What a campaign is, independent of platform: the shape climbOS stores in
// ad_campaign_drafts and the clients turn into platform calls.

import type { AdPlatform } from "./http";
import type { Creative } from "./copy";

export const OBJECTIVES = ["traffic", "leads", "sales", "awareness"] as const;
export type Objective = (typeof OBJECTIVES)[number];

export const OBJECTIVE_LABELS: Record<Objective, string> = {
  traffic: "Website visits",
  leads: "Leads",
  sales: "Sales",
  awareness: "Awareness",
};

/** Objectives each platform supports in climbOS today (Google: Search campaigns only). */
export const PLATFORM_OBJECTIVES: Record<AdPlatform, readonly Objective[]> = {
  meta: OBJECTIVES,
  google: ["traffic", "leads", "sales"],
};

export type Audience = {
  /** ISO 3166-1 alpha-2, upper case. */
  countries: string[];
  ageMin?: number;
  ageMax?: number;
  /** Meta only. */
  genders?: ("male" | "female")[];
  /** Meta only: free-text interests are not sent; only ids from Meta's targeting search. */
  interests?: { id: string; name: string }[];
  /** Google only: search keywords. */
  keywords?: { text: string; match: "broad" | "phrase" | "exact" }[];
};

export type CampaignPlan = {
  name: string;
  objective: Objective;
  audience: Audience;
  creatives: Creative[];
  landingUrl: string;
  /** Query string added to the landing page (UTM tags), without "?". */
  urlTags?: string;
  dailyBudgetMinor: number;
  lifetimeCapMinor: number;
  currency: string;
  startAt: Date;
  endAt: Date;
};

export type AudienceIssue = { field: string; message: string };

/** Countries climbOS can target today, with Google's geo target constant ids. */
export const COUNTRIES: Record<string, { name: string; googleGeo: number }> = {
  US: { name: "United States", googleGeo: 2840 },
  GB: { name: "United Kingdom", googleGeo: 2826 },
  CA: { name: "Canada", googleGeo: 2124 },
  AU: { name: "Australia", googleGeo: 2036 },
  NZ: { name: "New Zealand", googleGeo: 2554 },
  IE: { name: "Ireland", googleGeo: 2372 },
};

export function validateAudience(platform: AdPlatform, a: Audience, objective: Objective): AudienceIssue[] {
  const out: AudienceIssue[] = [];
  if (!PLATFORM_OBJECTIVES[platform].includes(objective)) {
    out.push({ field: "objective", message: `${platform === "google" ? "Google Search" : "Meta"} campaigns can't aim for ${OBJECTIVE_LABELS[objective].toLowerCase()}.` });
  }
  if (!a.countries?.length) out.push({ field: "countries", message: "Pick at least one country." });
  for (const c of a.countries ?? []) if (!COUNTRIES[c]) out.push({ field: "countries", message: `${c} isn't a country climbOS can target yet.` });
  const min = a.ageMin ?? 18;
  const max = a.ageMax ?? 65;
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 18 || max > 65 || min > max) {
    out.push({ field: "age", message: "Ages must be from 18 to 65, youngest first." });
  }
  if (platform === "google") {
    const kws = (a.keywords ?? []).filter((k) => k.text.trim());
    if (!kws.length) out.push({ field: "keywords", message: "Add at least one search keyword." });
    if (kws.length > 50) out.push({ field: "keywords", message: "Use at most 50 keywords per campaign." });
    for (const k of kws) if (k.text.length > 80 || k.text.split(/\s+/).length > 10) out.push({ field: "keywords", message: `"${k.text.slice(0, 30)}" is too long (80 characters, 10 words).` });
  }
  return out;
}
