import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Card } from "@/components/ui";
import { aiStatus } from "@/lib/ai";
import { loadProfile, logoUrl, timeZoneOptions } from "@/lib/business-profile";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { SettingsHeader, SettingsSkeleton } from "../section";
import { ProfileForm } from "./profile-form";
import { OffersEditor, type OfferValues } from "./offers-editor";
import { ProfileSuggestions, ProfileV2Editor, RerankStatus, type SuggestionRow } from "./profile-v2";
import { cleanProfile, isProfileField } from "@climbos/leads/business-profile";
import { BILLING_HIDDEN } from "@/lib/billing-hidden";

export const metadata: Metadata = { title: "Business profile" };

export default function Settings({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <SettingsContent params={params} />
    </Suspense>
  );
}

async function SettingsContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [data, ai, offersRes, v2, suggestionsRes, jobsRes] = await Promise.all([
    loadProfile(supabase, ws.id),
    aiStatus(supabase, ws.id),
    supabase.from("workspace_offers").select("id, name, problems, industries, signals, buyer_titles, price_band").eq("workspace_id", ws.id).is("archived_at", null).order("position").order("created_at"),
    supabase.from("business_profiles").select("profile").eq("workspace_id", ws.id).maybeSingle(),
    supabase
      .from("business_profile_suggestions")
      .select("id, field, value, source_url, source_snippet, method, confidence")
      .eq("workspace_id", ws.id)
      .eq("status", "pending")
      .order("confidence", { ascending: false })
      .limit(120),
    supabase.from("job_requests").select("id, kind").eq("workspace_id", ws.id).in("kind", ["profile_suggest", "profile_rerank"]).in("status", ["queued", "running"]).order("created_at", { ascending: false }).limit(4),
  ]);
  const offers = (offersRes.data ?? []) as OfferValues[];
  const profileV2 = cleanProfile(v2.data?.profile ?? {});
  const suggestions = ((suggestionsRes.data ?? []) as SuggestionRow[]).filter((s) => s.field === "offers" || isProfileField(s.field));
  const jobs = (jobsRes.data ?? []) as { id: string; kind: string }[];
  const readOnly = ws.role === "viewer";
  const logo = data?.logo_path ? logoUrl(data.logo_path) : null;

  return (
    <>
      <SettingsHeader
        title="Business profile"
        subtitle="The first thing climbOS reads. The more specific, the better the plan."
      />
      <div className="p-6">
        <ProfileForm
          slug={slug}
          readOnly={ws.role === "viewer"}
          timeZones={timeZoneOptions()}
          canRename={ws.role === "owner"}
          workspaceId={ws.id}
          logo={data?.logo_path && logo ? { path: data.logo_path, url: logo } : null}
          colors={data?.brand_colors ?? []}
          initial={{
            business_name: ws.name,
            website: data?.website_url ?? "",
            business_model: data?.business_model ?? "",
            offerings: data?.offerings ?? "",
            customers: data?.customers ?? "",
            locations: (data?.locations ?? []).join(", "),
            channels: (data?.channels ?? []).join(", "),
            goal: data?.goal ?? "",
            sender_name: data?.sender_name ?? "",
            postal_address: data?.postal_address ?? "",
            time_zone: data?.time_zone ?? "",
            booking_url: data?.booking_url ?? "",
          }}
          defaultSenderName={ws.name}
        />
        <div className="mt-6 flex flex-col gap-4">
          <RerankStatus slug={slug} initialId={jobs.find((j) => j.kind === "profile_rerank")?.id ?? null} />
          <ProfileSuggestions slug={slug} suggestions={suggestions} hasWebsite={!!data?.website_url} readOnly={readOnly} runningId={jobs.find((j) => j.kind === "profile_suggest")?.id ?? null} />
          <ProfileV2Editor slug={slug} profile={profileV2} readOnly={readOnly} />
        </div>
        <div className="mt-6">
          <OffersEditor slug={slug} offers={offers} readOnly={readOnly} />
        </div>
        <Card className="mt-6 flex max-w-2xl flex-col gap-1 p-4">
          <h2 className="text-ui font-medium">AI</h2>
          <p className="text-xs text-fg-2">
            {ai.access.kind === "own"
              ? BILLING_HIDDEN
                ? `AI runs on your own ${ai.access.label} key.`
                : `AI runs on your own ${ai.access.label} key, so it uses no credits.`
              : ai.access.kind === "included"
                ? BILLING_HIDDEN
                  ? "AI is included."
                  : "AI is included and paid with credits. Each button shows its cost before it runs."
                : "AI features are coming soon for your workspace."}{" "}
            {/* The Mac app shows no credit counts (lib/billing-hidden.ts). */}
            {ai.access.kind === "off" || BILLING_HIDDEN
              ? null
              : `Today: ${ai.usedToday.toLocaleString("en-GB")} of ${ai.cap.toLocaleString("en-GB")} credits' worth used · ${ai.balance.toLocaleString("en-GB")} credits left.`}
          </p>
        </Card>
      </div>
    </>
  );
}

