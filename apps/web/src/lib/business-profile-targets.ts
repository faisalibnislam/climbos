// The workspace's targets from its own business profile, read in the web app
// and the desktop window (the same rules as apps/worker/src/business-profile.ts): the
// fit score's targets, Leads › Find's defaults, "why suggested" lines and
// smart search's default chips (feat/smart-search reads profileTargets too).

import { cache } from "react";
import { profileTargets, type ProfileTargets } from "@climbos/leads/business-profile";
import type { SupabaseClient } from "@supabase/supabase-js";

/** The server's or the window's client (the same queries under the person's row-level security). */
type Supabase = Pick<SupabaseClient, "from">;

type ProfileRow = { profile: unknown; offerings: string | null; customers: string | null; locations: string[] | null };
type LeadRow = { target_categories: string[] | null; target_locations: string[] | null; target_tech: string[] | null; min_people: number | null; max_people: number | null; lookalike_on?: boolean | null };
type OfferRow = { id: string; name: string; problems: string[]; industries: string[]; signals: string[]; buyer_titles: string[] };

/** Reads the targets with any client (lib/use-profile-targets.ts uses the browser's). */
export async function fetchProfileTargets(supabase: Supabase, workspaceId: string): Promise<ProfileTargets> {
  const [bp, lead, intent, offers, competitors] = await Promise.all([
    supabase.from("business_profiles").select("profile, offerings, customers, locations").eq("workspace_id", workspaceId).maybeSingle(),
    supabase.from("lead_settings").select("target_categories, target_locations, target_tech, min_people, max_people, lookalike_on").eq("workspace_id", workspaceId).maybeSingle(),
    supabase.from("intent_settings").select("keywords").eq("workspace_id", workspaceId).maybeSingle(),
    supabase.from("workspace_offers").select("id, name, problems, industries, signals, buyer_titles").eq("workspace_id", workspaceId).is("archived_at", null).order("position").order("created_at"),
    supabase.from("seo_competitors").select("domain").eq("workspace_id", workspaceId).order("created_at").limit(10),
  ]);
  const p = (bp.data ?? null) as ProfileRow | null;
  return profileTargets({
    profile: p?.profile ?? {},
    offers: ((offers.data ?? []) as OfferRow[]).map((o) => ({ id: o.id, name: o.name, problems: o.problems ?? [], industries: o.industries ?? [], signals: o.signals ?? [], buyerTitles: o.buyer_titles ?? [] })),
    legacy: p ? { offerings: p.offerings, customers: p.customers, locations: p.locations } : null,
    lead: (lead.data ?? null) as LeadRow | null,
    intentKeywords: ((intent.data as { keywords?: string[] } | null)?.keywords ?? []) as string[],
    seoCompetitors: ((competitors.data ?? []) as { domain: string }[]).map((c) => c.domain.replace(/^www\./, "").split(".")[0]!.replace(/-/g, " ")),
  });
}

/** Once per request (React's cache; once per navigation in the desktop window). */
export const loadProfileTargets = cache(fetchProfileTargets);
