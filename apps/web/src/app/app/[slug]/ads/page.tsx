import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { campaignDimension, formatMoney, majorToMinor } from "@climbos/ads";
import { pauseCampaign } from "@/app/ads-actions";
import { ButtonLink, Card, EmptyState, Pill } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { IconChart, IconPlus, IconTarget } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PLATFORM_SHORT, STATUS, type CampaignStatus } from "@/lib/ads";
import { PageHeader, PageSkeleton } from "../page-header";
import { SpendBar } from "./spend";

export const metadata: Metadata = { title: "Ads" };

export default function Ads(props: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <AdsContent {...props} />
    </Suspense>
  );
}

type CampaignRow = {
  id: string;
  name: string;
  status: CampaignStatus;
  currency: string;
  daily_budget_minor: number;
  lifetime_cap_minor: number;
  spent_minor: number;
  platform_campaign_id: string | null;
  pause_requested_at: string | null;
  pause_reason: string | null;
  last_error: string | null;
  end_at: string;
  ad_accounts: { platform: "meta" | "google"; name: string } | null;
};

type FactRow = { metric: string; dimension: string; value: number; source: string };

const isoDaysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const monthStart = () => new Date().toISOString().slice(0, 8) + "01";

async function AdsContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: campaigns }, { data: cap }, { data: accounts }, { data: facts }, { data: month }] = await Promise.all([
    supabase
      .from("ad_campaign_drafts")
      .select("id, name, status, currency, daily_budget_minor, lifetime_cap_minor, spent_minor, platform_campaign_id, pause_requested_at, pause_reason, last_error, end_at, ad_accounts(platform, name)")
      .eq("workspace_id", ws.id)
      .order("created_at", { ascending: false }),
    supabase.from("ad_spend_caps").select("monthly_cap_minor, currency").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("ad_accounts").select("id").eq("workspace_id", ws.id),
    supabase
      .from("daily_facts")
      .select("metric, dimension, value, source")
      .eq("workspace_id", ws.id)
      .in("source", ["meta_ads", "google_ads"])
      .like("dimension", "campaign:%")
      .gte("date", isoDaysAgo(28)),
    supabase.from("daily_facts").select("value").eq("workspace_id", ws.id).eq("metric", "ad_spend").eq("dimension", "").in("source", ["meta_ads", "google_ads"]).gte("date", monthStart()),
  ]);
  const rows = (campaigns ?? []) as unknown as CampaignRow[];
  const canEdit = ws.role !== "viewer";
  const monthlyCap = cap ? { minor: Number(cap.monthly_cap_minor), currency: String(cap.currency) } : null;
  const monthSpent = monthlyCap ? majorToMinor((month ?? []).reduce((n, r) => n + Number(r.value), 0), monthlyCap.currency) : 0;

  const byDim = new Map<string, Record<string, number>>();
  for (const f of (facts ?? []) as FactRow[]) {
    const m = byDim.get(f.dimension) ?? {};
    m[f.metric] = (m[f.metric] ?? 0) + Number(f.value);
    byDim.set(f.dimension, m);
  }

  return (
    <>
      <PageHeader
        title="Ads"
        subtitle="Meta and Google campaigns that spend only what the owner approved, on your own ad accounts."
        actions={
          <div className="flex gap-2">
            <ButtonLink href={`/app/${slug}/ads/accounts`} variant="secondary">Ad accounts and cap</ButtonLink>
            {canEdit && accounts?.length ? (
              <ButtonLink href={`/app/${slug}/ads/new`}>
                <IconPlus /> New campaign
              </ButtonLink>
            ) : null}
          </div>
        }
      />
      <div className="flex flex-col gap-6 p-6">
        <Card className="flex flex-wrap items-center gap-6 p-4">
          <div className="flex flex-col gap-0.5">
            <p className="text-xs font-medium text-fg-3">This month</p>
            <p className="text-[13px]">{monthlyCap ? "Ad spend against your monthly cap" : "No monthly cap yet. Nothing can launch until the owner sets one."}</p>
          </div>
          {monthlyCap ? <SpendBar spent={monthSpent} cap={monthlyCap.minor} currency={monthlyCap.currency} label="This month's ad spend against the monthly cap" /> : (
            <ButtonLink href={`/app/${slug}/ads/accounts`} variant="secondary" size="sm">Set the cap</ButtonLink>
          )}
        </Card>

        {!accounts?.length ? (
          <EmptyState
            icon={<IconTarget />}
            title="Add an ad account first"
            body="Add your Meta or Google ad account, set a monthly cap, then build a campaign. climbOS never pays for ads: spend goes on your own account."
            action={<ButtonLink href={`/app/${slug}/ads/accounts`}>Add an ad account</ButtonLink>}
          />
        ) : !rows.length ? (
          <EmptyState icon={<IconChart />} title="No campaigns yet" body="Build a campaign, then ask the owner to approve its exact budget, cap and dates." />
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-[13px]">
              <thead className="text-left text-xs text-fg-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 font-medium">Campaign</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 font-medium">Spend vs approved cap</th>
                  <th className="px-4 py-2 font-medium">Last 28 days</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => {
                  const st = STATUS[c.status];
                  const r = c.platform_campaign_id ? byDim.get(campaignDimension(c.platform_campaign_id)) : undefined;
                  const spend28 = r?.ad_spend ?? 0;
                  const roas = spend28 > 0 && r?.revenue ? r.revenue / spend28 : null;
                  return (
                    <tr key={c.id} className="border-b border-line last:border-0 hover:bg-hover/50">
                      <td className="px-4 py-3">
                        <Link href={`/app/${slug}/ads/${c.id}`} className="font-medium hover:underline">{c.name}</Link>
                        <p className="text-xs text-fg-3">
                          {c.ad_accounts ? `${PLATFORM_SHORT[c.ad_accounts.platform]} · ${c.ad_accounts.name}` : ""} · {formatMoney(c.daily_budget_minor, c.currency)}/day
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-col gap-1">
                          <Pill tone={st.tone}>{c.pause_requested_at ? "Pausing…" : st.label}</Pill>
                          {c.last_error ? <span className="text-xs text-red">{c.last_error.slice(0, 80)}</span> : c.status === "paused" && c.pause_reason ? <span className="text-xs text-fg-3">{c.pause_reason.slice(0, 80)}</span> : null}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <SpendBar spent={c.spent_minor} cap={c.lifetime_cap_minor} currency={c.currency} />
                      </td>
                      <td className="px-4 py-3 text-xs text-fg-2">
                        {r ? (
                          <>
                            {Math.round(r.clicks ?? 0).toLocaleString("en-GB")} clicks · {(r.conversions ?? 0).toLocaleString("en-GB")} conversions
                            {roas != null ? ` · ${roas.toFixed(1)}× return` : ""}
                          </>
                        ) : (
                          <span className="text-fg-3">No results yet</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {canEdit && (c.status === "live" || c.status === "approved") && !c.pause_requested_at ? (
                          <form action={pauseCampaign}>
                            <input type="hidden" name="slug" value={slug} />
                            <input type="hidden" name="id" value={c.id} />
                            <SubmitButton variant="secondary" size="sm">Pause</SubmitButton>
                          </form>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        )}
      </div>
    </>
  );
}
