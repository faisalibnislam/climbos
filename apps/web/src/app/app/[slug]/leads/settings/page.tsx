import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { SCORE_BONUS, SCORE_WEIGHTS, SEARCH_PURPOSES, SEARCH_PURPOSE_LABEL } from "@climbos/leads";
import { Banner, PageBody, Section } from "@/components/ui";
import { must } from "@/lib/must";
import { RescoreButton } from "../companies/enrich-button";
import { createClient } from "@/lib/supabase/server";
import { paidLookupsAvailable } from "@/app/leads-enrich-actions";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { LeadSettingsForm } from "./settings-form";
import { IntentSettingsSection } from "../intent/intent-settings";
import { ScoringSettingsSection } from "../intel/scoring-settings";
import { TopicsSection } from "../intel/topics-settings";
import { MonitoringSection } from "../intel/monitoring-settings";
import { LookalikeSection } from "../companies/lookalike-settings";
import { LeadsSettingsNav } from "./settings-nav";

export const metadata: Metadata = { title: "Lead scoring" };
export const maxDuration = 60;

const FACTOR_TEXT: Record<keyof typeof SCORE_WEIGHTS, string> = {
  category: "Their category matches one you sell to",
  location: "They are in one of your locations",
  size: "Team size is in your range (employees from open registries, else people on their site)",
  tech: "They use the tools you look for",
  email: "A verified work email (about half for an unverified one)",
  phone: "A published phone number",
  website: "A website we could read",
};

export default function LeadSettings({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} rows={4} />}>
      <Content params={params} />
    </Suspense>
  );
}

async function Content({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [settingsRes, spentRes, searchRes, paidAvailable] = await Promise.all([
    supabase
      .from("lead_settings")
      .select("target_categories, target_locations, target_tech, min_people, max_people, allow_paid_lookups, monthly_paid_cap_credits, enrich_phone")
      .eq("workspace_id", ws.id)
      .maybeSingle(),
    supabase.rpc("enrichment_paid_this_month", { ws: ws.id }),
    supabase.rpc("web_search_usage_month", { ws: ws.id }),
    paidLookupsAvailable(),
  ]);
  const usage = (searchRes.data ?? null) as { cap: number; used: number; by_purpose: Record<string, number>; phone_cost_credits?: number } | null;
  const searches = usage
    ? {
        cap: Number(usage.cap),
        used: Number(usage.used),
        byPurpose: SEARCH_PURPOSES.filter((p) => usage.by_purpose?.[p]).map((p) => ({ label: SEARCH_PURPOSE_LABEL[p], count: Number(usage.by_purpose[p]) })),
      }
    : null;
  const s = must(settingsRes, "lead scoring");
  const spent = must(spentRes, "paid lookups this month", 0);
  const canEdit = ws.role !== "viewer";
  // Weights, decay profiles and bands: the Owner and Admins only (the database refuses anyone else).
  const canAdmin = ws.teamRole === "owner" || ws.teamRole === "admin";
  const join = (v: string[] | null | undefined) => (v ?? []).join(", ");

  return (
    <PageBody width="dashboard">
      <LeadsSettingsNav nav={[{ id: "leads-settings-scoring", label: "Lead scoring" }, { id: "leads-settings-lookalikes", label: "Similar customers" }, { id: "leads-settings-signals", label: "Buying signals" }, { id: "leads-settings-opportunities", label: "Opportunities" }, { id: "leads-settings-monitoring", label: "Monitoring and alerts" }, { id: "leads-settings-topics", label: "Topics" }]}>
      <div id="leads-settings-scoring" data-settings-section data-keywords="Lead scoring fit score targets categories locations tools size paid lookups phone credits web searches" className="scroll-mt-28">
        <Section
          title="Lead scoring"
          description="What a good lead looks like for you. Every company gets a score from 0 to 100, with the reasons."
          actions={canEdit ? <RescoreButton slug={slug} /> : null}
        >
          <div className="grid gap-section lg:grid-cols-[minmax(0,1fr)_320px]">
            {canEdit ? (
              <LeadSettingsForm
                slug={slug}
                isOwner={ws.role === "owner"}
                paidAvailable={paidAvailable}
                paidSpent={Number(spent ?? 0)}
                phoneCost={Number(usage?.phone_cost_credits ?? 10)}
                searches={searches}
                values={{
                  categories: join(s?.target_categories),
                  locations: join(s?.target_locations),
                  tech: join(s?.target_tech),
                  minPeople: s?.min_people?.toString() ?? "",
                  maxPeople: s?.max_people?.toString() ?? "",
                  allowPaid: !!s?.allow_paid_lookups,
                  cap: String(s?.monthly_paid_cap_credits ?? 0),
                  enrichPhone: !!s?.enrich_phone,
                }}
              />
            ) : (
              <Banner>Only people on the team can change lead scoring.</Banner>
            )}
            <Section title="How the score adds up" card className="self-start">
              <ul className="flex flex-col gap-1.5">
                {(Object.keys(SCORE_WEIGHTS) as (keyof typeof SCORE_WEIGHTS)[]).map((k) => (
                  <li key={k} className="flex gap-2 text-meta">
                    <span className="tnum w-8 shrink-0 text-right text-fg">{SCORE_WEIGHTS[k]}</span>
                    <span className="text-fg-2">{FACTOR_TEXT[k]}</span>
                  </li>
                ))}
                <li className="flex gap-2 text-meta">
                  <span className="tnum w-8 shrink-0 text-right text-fg">+{SCORE_BONUS.hiring}</span>
                  <span className="text-fg-2">Bonus: open roles on their public job board (the score still tops out at 100)</span>
                </li>
                <li className="flex gap-2 text-meta">
                  <span className="tnum w-8 shrink-0 text-right text-fg">+{SCORE_BONUS.lookalike}</span>
                  <span className="text-fg-2">Optional bonus: their website reads like your example customers&apos; (below)</span>
                </li>
              </ul>
              <p className="text-meta text-fg-2">Factors without targets give everyone half their points, so they don&apos;t change the order.</p>
            </Section>
          </div>
        </Section>
      </div>
      <div id="leads-settings-lookalikes" data-settings-section data-keywords="Similar customers look-alikes example customers won deals" className="scroll-mt-28">
        <div className="mb-section border-t border-line" />
        <Suspense fallback={null}>
          <LookalikeSection slug={slug} workspaceId={ws.id} canEdit={canEdit} />
        </Suspense>
      </div>
      <div id="leads-settings-signals" data-settings-section data-keywords="Buying signals intent strength watches words keywords suggest need" className="scroll-mt-28">
        <div className="mb-section border-t border-line" />
        <Suspense fallback={null}>
          <IntentSettingsSection slug={slug} workspaceId={ws.id} canEdit={canEdit} canAdmin={canAdmin} />
        </Suspense>
      </div>
      <div id="leads-settings-opportunities" data-settings-section data-keywords="Opportunities opportunity weights fades decay bands explain AI" className="scroll-mt-28">
        <div className="mb-section border-t border-line" />
        <Suspense fallback={null}>
          <ScoringSettingsSection slug={slug} workspaceId={ws.id} canAdmin={canAdmin} />
        </Suspense>
      </div>
      <div id="leads-settings-monitoring" data-settings-section data-keywords="Monitoring and alerts alerts monitoring checks companies industries technologies versions competitors keywords how often" className="scroll-mt-28">
        <div className="mb-section border-t border-line" />
        <Suspense fallback={null}>
          <MonitoringSection slug={slug} workspaceId={ws.id} canAdmin={canAdmin} />
        </Suspense>
      </div>
      <div id="leads-settings-topics" data-settings-section data-keywords="Topics topics categories" className="scroll-mt-28">
        <div className="mb-section border-t border-line" />
        <Suspense fallback={null}>
          <TopicsSection slug={slug} workspaceId={ws.id} canEdit={canEdit} />
        </Suspense>
      </div>
      </LeadsSettingsNav>
    </PageBody>
  );
}
