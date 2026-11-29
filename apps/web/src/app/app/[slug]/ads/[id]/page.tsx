import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { OBJECTIVE_LABELS, campaignDimension, formatMoney, type Audience, type Creative, type Objective } from "@climbos/ads";
import { deleteCampaign, pauseCampaign } from "@/app/ads-actions";
import { Button, ButtonLink, Card, Pill } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PLATFORM_LABEL, STATUS, type AccountOption, type CampaignInput, type CampaignStatus } from "@/lib/ads";
import { PageHeader, PageSkeleton } from "../../page-header";
import { CampaignBuilder } from "../campaign-builder";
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
  last_dry_run: { at: string; note: string; calls: { method: string; url: string; body: unknown }[] } | null;
};

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

async function CampaignContent({ params, searchParams }: Props) {
  const { slug, id } = await params;
  const sp = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws || !/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  const { data } = await supabase.from("ad_campaign_drafts").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!data) notFound();
  const c = data as Row;
  const [{ data: accounts }, { data: cap }, { data: facts }] = await Promise.all([
    supabase.from("ad_accounts").select("id, platform, name, currency, external_account_id, status").eq("workspace_id", ws.id).order("created_at"),
    supabase.from("ad_spend_caps").select("monthly_cap_minor, currency").eq("workspace_id", ws.id).maybeSingle(),
    c.platform_campaign_id
      ? supabase.from("daily_facts").select("date, metric, value").eq("workspace_id", ws.id).eq("dimension", campaignDimension(c.platform_campaign_id)).in("source", ["meta_ads", "google_ads"]).order("date", { ascending: false }).limit(300)
      : Promise.resolve({ data: [] as { date: string; metric: string; value: number }[] }),
  ]);
  const account = (accounts ?? []).find((a) => a.id === c.ad_account_id) as AccountOption | undefined;
  const canEdit = ws.role !== "viewer";
  const st = STATUS[c.status];
  const monthlyCap = cap ? { minor: Number(cap.monthly_cap_minor), currency: String(cap.currency) } : null;
  const editable = canEdit && (c.status === "draft" || c.status === "pending" || c.status === "approved");
  const launched = c.status === "live" || c.status === "paused" || c.status === "ended";

  const byDate = new Map<string, Record<string, number>>();
  for (const f of facts ?? []) {
    const m = byDate.get(f.date) ?? {};
    m[f.metric] = Number(f.value);
    byDate.set(f.date, m);
  }
  const days = [...byDate.entries()].slice(0, 14);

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
        title={c.name}
        subtitle={`${account ? PLATFORM_LABEL[account.platform] : "Ad"} campaign · ${OBJECTIVE_LABELS[c.objective]} · ${day(c.start_at)} to ${day(c.end_at)}`}
        actions={
          <div className="flex items-center gap-2">
            <Pill tone={st.tone}>{c.pause_requested_at ? "Pausing…" : st.label}</Pill>
            <ButtonLink href={`/app/${slug}/ads`} variant="secondary">Back to ads</ButtonLink>
          </div>
        }
      />
      <div className="flex flex-col gap-6 p-6">
        {sp.requested || c.status === "pending" ? (
          <Card className="p-4 text-[13px]">
            Waiting for the owner in <Link className="underline" href={`/app/${slug}/approvals`}>Approvals</Link>. Nothing runs and nothing is spent until they approve this exact
            budget, cap, dates, audience and ads. Editing it cancels the request.
          </Card>
        ) : null}
        {c.last_error ? <Card className="p-4 text-[13px] text-red">{c.last_error}</Card> : null}

        {launched || c.status === "approved" ? (
          <Card className="flex flex-col gap-4 p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex flex-col gap-1">
                <h2 className="text-[15px]">Spend</h2>
                <p className="text-xs text-fg-3">
                  {formatMoney(c.daily_budget_minor, c.currency)} a day
                  {c.platform_budget_minor != null && c.platform_budget_minor !== c.daily_budget_minor ? ` (platform still at ${formatMoney(c.platform_budget_minor, c.currency)}, updating)` : ""}
                  {c.spend_synced_at ? ` · synced ${new Date(c.spend_synced_at).toLocaleString("en-GB")}` : ""}
                </p>
                {c.status === "paused" && c.pause_reason ? <p className="text-xs text-fg-2">Paused: {c.pause_reason}</p> : null}
              </div>
              <SpendBar spent={c.spent_minor} cap={c.lifetime_cap_minor} currency={c.currency} />
            </div>
            {canEdit ? (
              <div className="flex flex-wrap items-end gap-4">
                {(c.status === "live" || c.status === "approved") && !c.pause_requested_at ? (
                  <form action={pauseCampaign}>
                    <input type="hidden" name="slug" value={slug} />
                    <input type="hidden" name="id" value={c.id} />
                    <Button type="submit" variant="danger">Pause now</Button>
                  </form>
                ) : null}
                {c.status === "paused" ? <ResumeForm slug={slug} id={c.id} /> : null}
                {c.status === "live" || c.status === "paused" ? (
                  <BudgetForm slug={slug} id={c.id} currency={c.currency} daily={c.daily_budget_minor} cap={c.lifetime_cap_minor} />
                ) : null}
              </div>
            ) : null}
            {c.budget_approval_id ? <p className="text-xs text-amber">A budget increase is waiting for the owner in Approvals.</p> : null}
          </Card>
        ) : null}

        {c.last_dry_run ? (
          <Card className="flex flex-col gap-2 p-5">
            <h2 className="text-[15px]">Dry run</h2>
            <p className="text-[13px] text-fg-2">{c.last_dry_run.note}</p>
            <details className="text-xs">
              <summary className="cursor-pointer text-fg-2">The {c.last_dry_run.calls.length} calls climbOS would make</summary>
              <ol className="mt-2 flex flex-col gap-2">
                {c.last_dry_run.calls.map((call, i) => (
                  <li key={i} className="rounded-md bg-surface-2 p-2">
                    <p className="font-mono">{call.method} {call.url.replace(/^https:\/\/[^/]+/, "")}</p>
                    <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-fg-3">{JSON.stringify(call.body, null, 2)}</pre>
                  </li>
                ))}
              </ol>
            </details>
          </Card>
        ) : null}

        {days.length ? (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-[13px]">
              <thead className="text-left text-xs text-fg-3">
                <tr className="border-b border-line">
                  {["Day", "Spend", "Impressions", "Clicks", "Conversions", "Revenue"].map((h) => (
                    <th key={h} className="px-4 py-2 font-medium">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {days.map(([d, m]) => (
                  <tr key={d} className="border-b border-line last:border-0">
                    <td className="px-4 py-2">{day(d)}</td>
                    <td className="px-4 py-2">{formatMoney(Math.round((m.ad_spend ?? 0) * 100), c.currency)}</td>
                    <td className="px-4 py-2">{Math.round(m.impressions ?? 0).toLocaleString("en-GB")}</td>
                    <td className="px-4 py-2">{Math.round(m.clicks ?? 0).toLocaleString("en-GB")}</td>
                    <td className="px-4 py-2">{(m.conversions ?? 0).toLocaleString("en-GB")}</td>
                    <td className="px-4 py-2">{formatMoney(Math.round((m.revenue ?? 0) * 100), c.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : launched ? (
          <Card className="p-4 text-[13px] text-fg-3">No results yet. climbOS syncs results every hour once the ad account is connected.</Card>
        ) : null}

        {editable && accounts?.length ? (
          <CampaignBuilder slug={slug} accounts={(accounts as AccountOption[]).filter((a) => a.status === "active" || a.id === c.ad_account_id)} monthlyCap={monthlyCap} initial={initial} />
        ) : launched ? (
          <Card className="flex flex-col gap-2 p-5 text-[13px]">
            <h2 className="text-[15px]">What was approved</h2>
            <p className="text-fg-2">Countries: {c.audience.countries.join(", ")} · ages {c.audience.ageMin ?? 18}–{c.audience.ageMax ?? 65}</p>
            {c.creatives.map((cr, i) => (
              <p key={i} className="text-fg-2">Ad {i + 1}: {cr.headlines.join(" · ")}</p>
            ))}
            <p className="text-fg-3">A launched campaign can&apos;t be edited. Pause it and build a new one to change the ads or audience.</p>
          </Card>
        ) : null}

        {canEdit && (c.status === "draft" || c.status === "pending") ? (
          <form action={deleteCampaign} className="self-start">
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="id" value={c.id} />
            <Button type="submit" variant="ghost" size="sm">Delete draft</Button>
          </form>
        ) : null}
      </div>
    </>
  );
}
