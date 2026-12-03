import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { formatMoney, majorToMinor } from "@climbos/ads";
import { pauseCampaign } from "@/app/ads-actions";
import { ButtonLink, DataTable, EmptyState, PageBody, Pill, Section, type Column } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { IconChart, IconCheck, IconPlus } from "@/components/icons";
import { must, mustCount, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PLATFORM_SHORT, STATUS, type CampaignStatus } from "@/lib/ads";
import { PageHeader, PageSkeleton } from "../page-header";
import { SpendBar } from "./spend";

export const metadata: Metadata = { title: "Ads" };

export default function Ads(props: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} title="Ads" label="Loading your ads and spend" />}>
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
  pause_requested_at: string | null;
  pause_reason: string | null;
  last_error: string | null;
  ad_accounts: { platform: "meta" | "google"; name: string } | null;
};

type Totals = { campaign_id: string; spend: number; clicks: number; conversions: number; revenue: number };

const isoDaysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const monthStart = () => new Date().toISOString().slice(0, 8) + "01";
const count = (n: number) => Math.round(n).toLocaleString("en-GB");

async function AdsContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [campaignsRes, capRes, accountsRes, totalsRes, monthRes] = await Promise.all([
    supabase
      .from("ad_campaign_drafts")
      .select("id, name, status, currency, daily_budget_minor, lifetime_cap_minor, spent_minor, pause_requested_at, pause_reason, last_error, ad_accounts(platform, name)")
      .eq("workspace_id", ws.id)
      .order("created_at", { ascending: false }),
    supabase.from("ad_spend_caps").select("monthly_cap_minor, currency").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("ad_accounts").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id),
    // Each campaign's last 28 days, summed in the database (ad_campaign_totals), past the 1,000-row cap.
    supabase.rpc("ad_campaign_totals", { ws: ws.id, since: isoDaysAgo(27) }),
    // At most 31 days x 2 sources of the account-level spend.
    supabase.from("daily_facts").select("value").eq("workspace_id", ws.id).eq("metric", "ad_spend").eq("dimension", "").in("source", ["meta_ads", "google_ads"]).gte("date", monthStart()),
  ]);
  const rows = mustRows(campaignsRes, "campaigns") as unknown as CampaignRow[];
  const cap = must(capRes, "the monthly limit", null);
  const accounts = mustCount(accountsRes, "ad accounts");
  const totals = new Map((must(totalsRes, "campaign results", []) as Totals[]).map((t) => [t.campaign_id, t]));
  const month = mustRows(monthRes, "this month's spend");
  const canEdit = ws.role !== "viewer";
  const monthlyCap = cap ? { minor: Number(cap.monthly_cap_minor), currency: String(cap.currency) } : null;
  const monthSpent = monthlyCap ? majorToMinor(month.reduce((n, r) => n + Number(r.value), 0), monthlyCap.currency) : 0;
  const ready = !!monthlyCap && accounts > 0;
  const accountsHref = `/app/${slug}/ads/accounts`;

  const columns: Column<CampaignRow>[] = [
    {
      key: "campaign",
      header: "Campaign",
      cell: (c) => (
        <span className="flex min-w-0 flex-col">
          <Link href={`/app/${slug}/ads/${c.id}`} className="font-medium hover:underline">
            {c.name}
          </Link>
          <span className="text-meta font-normal text-fg-2">
            {c.ad_accounts ? `${PLATFORM_SHORT[c.ad_accounts.platform]}, ` : ""}
            {formatMoney(c.daily_budget_minor, c.currency)} a day
          </span>
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "w-48",
      cell: (c) => (
        <span className="flex flex-col items-start gap-1">
          <Pill tone={STATUS[c.status].tone}>{c.pause_requested_at ? "Pausing" : STATUS[c.status].label}</Pill>
          {c.last_error ? (
            <span className="line-clamp-2 text-meta text-red">{c.last_error}</span>
          ) : c.status === "paused" && c.pause_reason ? (
            <span className="line-clamp-2 text-meta text-fg-2">{c.pause_reason}</span>
          ) : null}
        </span>
      ),
    },
    { key: "spend", header: "Spent of its limit", width: "w-52", priority: 2, cell: (c) => <SpendBar spent={c.spent_minor} cap={c.lifetime_cap_minor} currency={c.currency} /> },
    { key: "clicks", header: "Clicks, 28 days", align: "right", width: "w-32", priority: 3, cell: (c) => (totals.has(c.id) ? count(Number(totals.get(c.id)!.clicks)) : null) },
    { key: "conversions", header: "Conversions", align: "right", width: "w-28", priority: 3, cell: (c) => (totals.has(c.id) ? count(Number(totals.get(c.id)!.conversions)) : null) },
    {
      key: "return",
      header: "Return",
      align: "right",
      width: "w-24",
      priority: 3,
      cell: (c) => {
        const t = totals.get(c.id);
        return t && Number(t.spend) > 0 && Number(t.revenue) > 0 ? `${(Number(t.revenue) / Number(t.spend)).toFixed(1)}×` : null;
      },
    },
  ];

  return (
    <>
      <PageHeader
        title="Ads"
        description="Meta and Google campaigns on your own ad accounts. You approve every budget."
        actions={
          ready ? (
            <>
              <ButtonLink href={accountsHref} variant="secondary">
                Ad accounts
              </ButtonLink>
              {canEdit && rows.length ? (
                <ButtonLink href={`/app/${slug}/ads/new`}>
                  <IconPlus /> New campaign
                </ButtonLink>
              ) : null}
            </>
          ) : null
        }
      />
      <PageBody>
        {!ready ? (
          <SetupChecklist capSet={!!monthlyCap} connected={accounts > 0} href={accountsHref} canEdit={canEdit} />
        ) : (
          <>
            <Section card title="This month" description="You set a monthly limit; nothing spends past it." actions={canEdit ? <ButtonLink href={`${accountsHref}#limit`} variant="ghost" size="sm">Change limit</ButtonLink> : null}>
              <div className="max-w-md">
                <SpendBar spent={monthSpent} cap={monthlyCap!.minor} currency={monthlyCap!.currency} label="This month's ad spend against your monthly limit" />
              </div>
            </Section>
            <DataTable
              caption="Ad campaigns"
              columns={columns}
              rows={rows}
              rowKey={(c) => c.id}
              count={rows.length ? `${rows.length} ${rows.length === 1 ? "campaign" : "campaigns"}` : undefined}
              actions={
                canEdit
                  ? (c) =>
                      (c.status === "live" || c.status === "approved") && !c.pause_requested_at ? (
                        <form action={pauseCampaign}>
                          <input type="hidden" name="slug" value={slug} />
                          <input type="hidden" name="id" value={c.id} />
                          <SubmitButton variant="ghost" size="sm">
                            Pause
                          </SubmitButton>
                        </form>
                      ) : null
                  : undefined
              }
              empty={
                <EmptyState
                  icon={<IconChart />}
                  title="No campaigns yet"
                  body="Build a campaign, then approve its exact budget, limit and dates before it runs."
                  action={canEdit ? <ButtonLink href={`/app/${slug}/ads/new`}>New campaign</ButtonLink> : null}
                />
              }
            />
          </>
        )}
      </PageBody>
    </>
  );
}

/** First run: two steps before any campaign can launch. The next step to do is the one primary button. */
function SetupChecklist({ capSet, connected, href, canEdit }: { capSet: boolean; connected: boolean; href: string; canEdit: boolean }) {
  const steps = [
    { done: capSet, title: "Set your monthly limit", body: "The most you'll spend on ads in a month. Nothing spends past it.", cta: "Set your limit", href: `${href}#limit` },
    { done: connected, title: "Connect an ad account", body: "Your own Meta or Google ad account. Spend goes on that account.", cta: "Connect an account", href: `${href}#connect` },
  ];
  const next = steps.findIndex((s) => !s.done);
  return (
    <Section card flush title="Get ready to run ads" description="Two steps, then you can build your first campaign." className="max-w-form">
      <ol className="flex flex-col border-t border-line">
        {steps.map((s, i) => (
          <li key={s.title} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 last:border-0">
            <span
              aria-hidden="true"
              className={`grid size-6 shrink-0 place-items-center rounded-full text-caption ${s.done ? "bg-lime-soft text-sage" : "border border-line-3 text-fg-2"}`}
            >
              {s.done ? <IconCheck width={12} height={12} /> : i + 1}
            </span>
            <div className="flex min-w-0 flex-1 basis-56 flex-col">
              <p className="text-ui font-medium">
                {s.title}
                {s.done ? <span className="sr-only"> (done)</span> : null}
              </p>
              <p className="text-meta text-fg-2">{s.body}</p>
            </div>
            {canEdit && !s.done ? (
              <ButtonLink href={s.href} variant={i === next ? "primary" : "secondary"} size="sm">
                {s.cta}
              </ButtonLink>
            ) : s.done ? (
              <Pill tone="good">Done</Pill>
            ) : null}
          </li>
        ))}
      </ol>
      {!canEdit ? <p className="px-4 pb-3 text-meta text-fg-2">Only people on the team can do these.</p> : null}
    </Section>
  );
}
