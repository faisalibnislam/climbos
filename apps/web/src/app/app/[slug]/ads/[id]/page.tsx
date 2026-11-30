import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { OBJECTIVE_LABELS, formatMoney, type Audience, type Creative, type Objective } from "@climbos/ads";
import { deleteCampaign, pauseCampaign } from "@/app/ads-actions";
import { Banner, DataTable, DetailsList, PageBody, Pill, Section, type Column } from "@/components/ui";
import { must, mustRows } from "@/lib/must";
import { SubmitButton } from "@/components/submit-button";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { formatDateTime } from "@/lib/format";
import { PLATFORM_LABEL, STATUS, type AccountOption, type CampaignInput, type CampaignStatus } from "@/lib/ads";
import { PageHeader, PageSkeleton } from "../../page-header";
import { CampaignBuilder } from "../campaign-builder";
import { LaunchHoldCard } from "./launch-hold";
import { BudgetForm, ResumeForm } from "../forms";
import { SpendBar } from "../spend";

export const metadata: Metadata = { title: "Ad campaign" };

type Props = { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ requested?: string }> };

export default function Campaign(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <CampaignContent {...props} />
    </Suspense>
  );
}

type Row = {
  id: string;
  ad_account_id: string;
  name: string;
  objective: Objective;
  audience: Audience;
  creatives: Creative[];
  landing_url: string | null;
  url_tags: string | null;
  currency: string;
  daily_budget_minor: number;
  lifetime_cap_minor: number;
  start_at: string;
  end_at: string;
  special_categories: Record<string, "yes" | "no"> | null;
  status: CampaignStatus;
  approval_id: string | null;
  budget_approval_id: string | null;
  platform_campaign_id: string | null;
  platform_budget_minor: number | null;
  spent_minor: number;
  spend_synced_at: string | null;
  pause_requested_at: string | null;
  pause_reason: string | null;
  last_error: string | null;
  launch_hold: string | null;
  last_dry_run: { at: string; note: string; calls: { method: string; url: string; body: unknown }[] } | null;
};

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Day = { day: string; spend: number; impressions: number; clicks: number; conversions: number; revenue: number };

async function CampaignContent({ params, searchParams }: Props) {
  const { slug, id } = await params;
  const sp = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws || !UUID.test(id)) notFound();
  const supabase = await createClient();
  // One round: the campaign, the accounts, the limit and its last 14 days of results (ad_campaign_days).
  const [campaignRes, accountsRes, capRes, daysRes] = await Promise.all([
    supabase.from("ad_campaign_drafts").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("ad_accounts").select("id, platform, name, currency, external_account_id, status").eq("workspace_id", ws.id).order("created_at"),
    supabase.from("ad_spend_caps").select("monthly_cap_minor, currency").eq("workspace_id", ws.id).maybeSingle(),
    supabase.rpc("ad_campaign_days", { campaign: id, days: 14 }),
  ]);
  const data = must(campaignRes, "this campaign", null);
  if (!data) notFound();
  const c = data as Row;
  const accounts = mustRows(accountsRes, "ad accounts") as AccountOption[];
  const cap = must(capRes, "the monthly limit", null);
  const days = (must(daysRes, "campaign results", []) as Day[]).map((d) => ({ ...d, day: String(d.day) }));
  const account = accounts.find((a) => a.id === c.ad_account_id);
  const canEdit = ws.role !== "viewer";
  const st = STATUS[c.status];
  const monthlyCap = cap ? { minor: Number(cap.monthly_cap_minor), currency: String(cap.currency) } : null;
  const editable = canEdit && (c.status === "draft" || c.status === "pending" || c.status === "approved");
  const launched = c.status === "live" || c.status === "paused" || c.status === "ended";
  const minor = (v: number) => formatMoney(Math.round(Number(v) * 100), c.currency);
  const n = (v: number) => Math.round(Number(v)).toLocaleString("en-GB");

  const dayColumns: Column<Day>[] = [
    { key: "day", header: "Day", cell: (d) => day(d.day) },
    { key: "spend", header: "Spend", align: "right", cell: (d) => minor(d.spend) },
    { key: "impressions", header: "Impressions", align: "right", priority: 3, cell: (d) => n(d.impressions) },
    { key: "clicks", header: "Clicks", align: "right", cell: (d) => n(d.clicks) },
    { key: "conversions", header: "Conversions", align: "right", priority: 2, cell: (d) => n(d.conversions) },
    { key: "revenue", header: "Revenue", align: "right", priority: 2, cell: (d) => minor(d.revenue) },
  ];

  const initial: CampaignInput = {
    id: c.id,
    adAccountId: c.ad_account_id,
    name: c.name,
    objective: c.objective,
    audience: c.audience,
    creatives: c.creatives,
    landingUrl: c.landing_url ?? "",
    urlTags: c.url_tags ?? "",
    dailyBudgetMinor: c.daily_budget_minor,
    lifetimeCapMinor: c.lifetime_cap_minor,
    startAt: c.start_at,
    endAt: c.end_at,
  };

  return (
    <>
      <PageHeader
        breadcrumb={[{ label: "Ads", href: `/app/${slug}/ads` }]}
        title={c.name}
        tags={<Pill tone={st.tone}>{c.pause_requested_at ? "Pausing" : st.label}</Pill>}
        description={`${account ? PLATFORM_LABEL[account.platform] : "Ad"} campaign for ${OBJECTIVE_LABELS[c.objective].toLowerCase()}, ${day(c.start_at)} to ${day(c.end_at)}`}
      />
      <PageBody width="dashboard">
        {sp.requested || c.status === "pending" ? (
          <Banner tone="info" action={<Link href={`/app/${slug}/approvals`} className="text-ui font-medium underline underline-offset-2">Open Approvals</Link>}>
            Waiting for approval. Nothing runs or spends until this exact budget, limit, dates, audience and ads are approved. Editing it cancels the request.
          </Banner>
        ) : null}
        {c.launch_hold ? (
          <LaunchHoldCard slug={slug} id={c.id} isOwner={ws.role === "owner"} canStartFresh={c.status === "draft" || c.status === "pending" || c.status === "approved"} />
        ) : null}
        {c.last_error && c.last_error !== c.launch_hold ? <Banner tone="bad">{c.last_error}</Banner> : null}
        {c.last_dry_run ? (
          <Banner tone="neutral">This ad account isn&apos;t connected, so the launch was a practice run and nothing was spent. Connect it in Ad accounts to launch for real.</Banner>
        ) : null}

        {launched || c.status === "approved" ? (
          <Section card title="Spend" description={`${formatMoney(c.daily_budget_minor, c.currency)} a day${c.platform_budget_minor != null && c.platform_budget_minor !== c.daily_budget_minor ? `, updating the platform from ${formatMoney(c.platform_budget_minor, c.currency)}` : ""}`}>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex min-w-0 flex-col gap-1">
                {c.spend_synced_at ? <p className="text-meta text-fg-2">Last synced {formatDateTime(c.spend_synced_at)}</p> : null}
                {c.status === "paused" && c.pause_reason ? <p className="text-meta text-fg-2">Paused: {c.pause_reason}</p> : null}
              </div>
              <SpendBar spent={c.spent_minor} cap={c.lifetime_cap_minor} currency={c.currency} />
            </div>
            {canEdit ? (
              <div className="flex flex-wrap items-end gap-4">
                {(c.status === "live" || c.status === "approved") && !c.pause_requested_at ? (
                  <form action={pauseCampaign}>
                    <input type="hidden" name="slug" value={slug} />
                    <input type="hidden" name="id" value={c.id} />
                    <SubmitButton variant="danger">Pause now</SubmitButton>
                  </form>
                ) : null}
                {c.status === "paused" ? <ResumeForm slug={slug} id={c.id} /> : null}
                {c.status === "live" || c.status === "paused" ? (
                  <BudgetForm slug={slug} id={c.id} currency={c.currency} daily={c.daily_budget_minor} cap={c.lifetime_cap_minor} />
                ) : null}
              </div>
            ) : null}
            {c.budget_approval_id ? <p className="text-meta text-amber">A budget increase is waiting in Approvals.</p> : null}
          </Section>
        ) : null}

        {launched ? (
          <Section title="Last 14 days">
            <DataTable
              caption="Results by day"
              columns={dayColumns}
              rows={days}
              rowKey={(d) => d.day}
              empty={<p className="px-4 py-8 text-center text-ui text-fg-2">No results yet. climbOS syncs results every hour once the ad account is connected.</p>}
            />
          </Section>
        ) : null}

        {editable && accounts.length ? (
          <CampaignBuilder slug={slug} accounts={accounts.filter((a) => a.status === "active" || a.id === c.ad_account_id)} monthlyCap={monthlyCap} initial={initial} specialCategories={c.special_categories ?? undefined} />
        ) : launched ? (
          <Section card title="What was approved" description="A launched campaign can't be edited. Pause it and build a new one to change the ads or audience.">
            <DetailsList
              items={[
                { label: "Countries", value: c.audience.countries.join(", ") },
                { label: "Ages", value: `${c.audience.ageMin ?? 18} to ${c.audience.ageMax ?? 65}` },
                ...c.creatives.map((cr, i) => ({ label: `Ad ${i + 1}`, value: cr.headlines.join(", ") })),
              ]}
            />
          </Section>
        ) : null}

        {canEdit && (c.status === "draft" || c.status === "pending") ? (
          <form action={deleteCampaign} className="self-start">
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="id" value={c.id} />
            <SubmitButton variant="ghost" size="sm">
              Delete draft
            </SubmitButton>
          </form>
        ) : null}
      </PageBody>
    </>
  );
}
