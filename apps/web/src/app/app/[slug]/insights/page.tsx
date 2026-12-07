import type { Metadata } from "next";
import { after } from "next/server";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { plainSummary, SEGMENTS, type Segment, type Theme } from "@climbos/insights";
import { deleteFeedback } from "@/app/insights-actions";
import { Banner, ButtonLink, Card, DataTable, Disclosure, EmptyState, PageBody, PageHeader, PageSkeleton, Pill, Section, SegmentedLinks, Stat, StatGrid, Tooltip } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { ChartLegend, CHART, Sparkline, StackedBarChart } from "@/components/charts";
import { IconArrowRight, IconChat, IconCoins, IconTrend, IconUsers, IconX } from "@/components/icons";
import { ANALYSIS_ROWS, isFeedbackSource, monthLabel, percent, sentimentScore, sentimentTone, SOURCE_LABELS, type CustomerSnapshot } from "@/lib/insights";
import { buildFeedbackSnapshot, needsRefresh, type FeedbackSnapshot } from "@/lib/feedback-snapshot";
import { loadAnalysedRows, readFeedbackSnapshot, refreshFeedbackSnapshot, saveFeedbackSnapshot } from "@/lib/feedback-snapshot-store";
import { formatMoney, isCommerceProvider, isoDay, PROVIDER_LABELS } from "@/lib/money";
import { formatDateTime } from "@/lib/format";
import type { ThemesOutput } from "@/app/ai-actions";
import { aiStatus, latestRun } from "@/lib/ai";
import { fingerprint } from "@/lib/sha256";
import { createClient } from "@/lib/supabase/server";
import { must } from "@/lib/supabase/must";
import { workspaceBySlug } from "@/lib/workspaces";
import { AiButton } from "../ai-button";
import { commerceAvailability } from "@/lib/commerce-connect";
import { StoreComingSoon } from "@/components/store-coming-soon";
import { BuildSegmentsForm, FeedbackInput } from "./forms";
import { LivoformCard } from "../polish-cards";
import { RefreshSoon } from "./refresh-soon";
import { GoogleBreakdowns, MeasureLink, type GoogleReport } from "../measure/breakdowns";

// In the Mac app no store connects (owner, 2026-12-07: Google only), so "What they do" shows what visitors do on the
// website, from Google's sync, instead of store-based customer groups.
const IN_MAC_APP = process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1";

export const metadata: Metadata = { title: "Customer insights" };
// Building segments pulls up to a year of orders from the store.
export const maxDuration = 300;

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ tab?: string; livoform?: string }> };

export default function Insights(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton tiles={4} title="Customer insights" label="Loading customer insights" />}>
      <InsightsContent {...props} />
    </Suspense>
  );
}

const TABS = [
  { id: "feedback", label: "What they say" },
  { id: "customers", label: "What they do" },
] as const;

async function InsightsContent({ params, searchParams }: Props) {
  const { slug } = await params;
  const sp = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const tab = sp.tab === "customers" ? "customers" : "feedback";
  const canEdit = ws.role !== "viewer";

  return (
    <>
      <PageHeader
        title="Customer insights"
        description="What customers say about you, and how they buy."
        actions={
          <SegmentedLinks
            aria-label="View"
            items={TABS.map((t) => ({ href: `/app/${slug}/insights${t.id === "feedback" ? "" : `?tab=${t.id}`}`, label: t.label, active: t.id === tab }))}
          />
        }
      />
      <PageBody width="dashboard">
        {tab === "feedback" ? (
          <FeedbackView slug={slug} workspaceId={ws.id} canEdit={canEdit} livoform={sp.livoform} />
        ) : (
          <CustomersView slug={slug} workspaceId={ws.id} canEdit={canEdit} />
        )}
      </PageBody>
    </>
  );
}

type FeedbackRow = { id: string; source: string; author: string | null; rating: number | string | null; text: string; created_at: string; sentiment: number | string | null; themes: string[] };

const LATEST = 25;

async function FeedbackView({ slug, workspaceId, canEdit, livoform }: { slug: string; workspaceId: string; canEdit: boolean; livoform?: string }) {
  const supabase = await createClient();
  const now = new Date();
  const today = isoDay(now);
  // One round: the saved analysis, the newest rows to list, and (for editors) AI access.
  const [saved, latest, ai] = await Promise.all([
    readFeedbackSnapshot(supabase, workspaceId),
    supabase
      .from("feedback")
      .select("id, source, author, rating, text, created_at, sentiment, themes", { count: "exact" })
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: false })
      .order("id")
      .limit(LATEST),
    canEdit ? aiStatus(supabase, workspaceId) : null,
  ]);
  const rows = must(latest, "latest feedback") as FeedbackRow[];
  const total = latest.count ?? rows.length;

  const input = canEdit ? (
    <>
      <Card className="p-4">
        <FeedbackInput slug={slug} today={today} />
      </Card>
      <LivoformCard slug={slug} workspaceId={workspaceId} canEdit={canEdit} back="insights" notice={livoform} />
    </>
  ) : null;

  if (!rows.length) {
    return (
      <>
        {input}
        <Card>
          <EmptyState
            icon={<IconChat />}
            title="No feedback yet"
            body={canEdit ? "Add a review or import a file above. climbOS then finds the themes and how people feel about each." : "Once someone on the team adds feedback, the themes and how customers feel about each show here."}
          />
        </Card>
      </>
    );
  }

  // The saved analysis; built here only when there is none yet (and saved after the response).
  let snapshot: FeedbackSnapshot;
  let analysed: number;
  let print: string | null;
  let fresh: Map<string, { sentiment: number; themes: string[] }> | null = null;
  if (saved) {
    snapshot = saved.data;
    analysed = saved.rows;
    print = saved.fingerprint;
    if (canEdit && needsRefresh(saved, now.getTime())) after(() => refreshFeedbackSnapshot(supabase, workspaceId).catch((e: unknown) => console.error("[insights] snapshot refresh failed", e instanceof Error ? e.message : e)));
  } else {
    const all = await loadAnalysedRows(supabase, workspaceId, now);
    const built = buildFeedbackSnapshot(all, now);
    snapshot = built.snapshot;
    analysed = all.length;
    print = all.length ? fingerprint(built.ids) : null;
    fresh = new Map(built.items.map((i) => [i.id, i]));
    if (canEdit) after(() => saveFeedbackSnapshot(supabase, workspaceId, all, now, built).then(() => undefined).catch((e: unknown) => console.error("[insights] snapshot save failed", e instanceof Error ? e.message : e)));
  }
  const updating = !!saved?.stale;
  const themeLabel = new Map(snapshot.themes.map((t) => [t.key, t.label]));
  const s = snapshot.sentiment;
  const summary = plainSummary(snapshot.themes, { total: s.count, averageSentiment: s.average, rising: snapshot.rising });
  // An AI summary is shown only while the feedback it was written from is unchanged.
  const aiSummary = snapshot.themes.length && print ? await latestRun<ThemesOutput>(supabase, workspaceId, "insights_themes", print) : null;

  return (
    <>
      {updating ? (
        <Banner tone="info">
          Updating the themes with your latest feedback.
          <RefreshSoon />
        </Banner>
      ) : null}

      <StatGrid count={4}>
        <Stat label="Feedback, last 12 months" value={s.count.toLocaleString("en-GB")} />
        <Stat
          label="Average feeling"
          value={sentimentScore(s.average)}
          delta={{ label: sentimentTone(s.average) === "good" ? "Mostly positive" : sentimentTone(s.average) === "bad" ? "Mostly negative" : "Mixed", tone: sentimentTone(s.average) }}
        />
        <Stat label="Positive" value={percent(s.count ? s.positive / s.count : null)} />
        <Stat label="Negative" value={percent(s.count ? s.negative / s.count : null)} />
      </StatGrid>
      {analysed >= ANALYSIS_ROWS ? <p className="-mt-3 text-meta text-fg-2">Worked out from the newest {ANALYSIS_ROWS.toLocaleString("en-GB")} pieces.</p> : null}

      {summary || aiSummary ? (
        <Section card title="In short">
          <p className="max-w-prose text-body">{aiSummary?.output.text ?? summary}</p>
          {aiSummary ? <p className="text-meta text-fg-2">Summarised by AI from the themes below, using only their numbers.</p> : null}
          {ai && snapshot.themes.length && !aiSummary ? <AiButton slug={slug} feature="insights_themes" mode={ai.access.kind} pendingLabel="Summarising…" /> : null}
        </Section>
      ) : null}

      <Section
        card
        title="Feeling by month"
        actions={
          <ChartLegend
            items={[
              { label: "Positive", colour: CHART.good, kind: "box" },
              { label: "Neutral", colour: CHART.neutral, kind: "box" },
              { label: "Negative", colour: CHART.bad, kind: "box" },
            ]}
          />
        }
      >
        <StackedBarChart
          label="Feedback by month, split by feeling"
          periods={snapshot.bySentiment.map((p) => p.period)}
          series={[
            { name: "Negative", colour: CHART.bad, values: snapshot.bySentiment.map((p) => p.negative) },
            { name: "Neutral", colour: CHART.neutral, values: snapshot.bySentiment.map((p) => p.neutral) },
            { name: "Positive", colour: CHART.good, values: snapshot.bySentiment.map((p) => p.positive) },
          ]}
          totalName="All feedback"
          empty="No feedback in the last 12 months."
        />
      </Section>

      <div className="grid gap-section xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Section title="Top themes" description="With what customers said about each.">
          {snapshot.themes.length ? (
            <div className="grid gap-3 lg:grid-cols-2">
              {snapshot.themes.map((t) => (
                <ThemeCard key={t.key} theme={t} trend={snapshot.trend[t.key]?.map((p) => p.count) ?? []} />
              ))}
            </div>
          ) : (
            <Card className="p-4">
              <p className="text-ui text-fg-2">Themes show once customers mention the same thing more than once.</p>
            </Card>
          )}
        </Section>

        <div className="flex flex-col gap-section">
          <Section title="Coming up more often" description="Last 30 days against the 90 before.">
            <Card className="flex flex-col divide-y divide-line">
              {snapshot.rising.length ? (
                snapshot.rising.map((r) => (
                  <div key={r.key} className="flex items-center gap-3 px-4 py-3">
                    <span className="grid size-7 shrink-0 place-items-center rounded-control border border-line bg-surface-2 text-fg-3"><IconTrend /></span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-ui font-medium">{r.label}</p>
                      <p className="text-meta text-fg-2">
                        {r.recent} recent mention{r.recent === 1 ? "" : "s"} ({percent(r.recentShare)}){r.isNew ? ", none before" : `, was ${percent(r.baselineShare)}`}
                      </p>
                    </div>
                    <Pill tone={r.isNew ? "info" : "warn"}>{r.isNew ? "New" : `${r.lift.toFixed(1)}×`}</Pill>
                  </div>
                ))
              ) : (
                <p className="px-4 py-3 text-ui text-fg-2">Nothing stands out as rising right now.</p>
              )}
            </Card>
          </Section>

          <Disclosure summary={<span className="text-ui font-medium">How this is worked out</span>} className="rounded-card border border-line p-4" panelClassName="pt-2">
            <ul className="flex list-disc flex-col gap-1 pl-4 text-meta text-fg-2">
              <li>Feelings come from a word list (AFINN-165 plus shop and service words), flip after “not” or “never”, and blend in star ratings. It reads English; sarcasm and other languages will be missed.</li>
              <li>Themes are phrases in two or more pieces of feedback, ranked by how distinctive they are. A theme’s feeling comes from the sentences that mention it.</li>
              <li>A topic counts as rising with 2 or more mentions in the last 30 days, at 1.5 times its earlier share or more.</li>
              <li>Nothing is sent to an AI service unless you ask for a summary.</li>
            </ul>
          </Disclosure>
        </div>
      </div>

      {input}

      <Section title="Latest feedback" description={total > LATEST ? `The newest ${LATEST} of ${total.toLocaleString("en-GB")}.` : undefined}>
        <Card className="flex flex-col divide-y divide-line">
          {rows.map((r) => {
            const item = fresh?.get(r.id);
            const value = item?.sentiment ?? (r.sentiment === null ? null : Number(r.sentiment));
            const themes = item?.themes ?? r.themes;
            return (
              <div key={r.id} className="flex items-start gap-3 px-4 py-3">
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <p className="whitespace-pre-line text-ui [overflow-wrap:anywhere]">{r.text.length > 600 ? `${r.text.slice(0, 599)}…` : r.text}</p>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-fg-2">
                    <Pill tone={sentimentTone(value)}>{sentimentScore(value)}</Pill>
                    <span>{isFeedbackSource(r.source) ? SOURCE_LABELS[r.source] : r.source}</span>
                    {r.rating !== null ? <span>{Number(r.rating)} of 5 stars</span> : null}
                    {r.author ? <span>{r.author}</span> : null}
                    <span>{new Date(r.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}</span>
                    {themes.map((k) => (themeLabel.has(k) ? <Pill key={k}>{themeLabel.get(k)}</Pill> : null))}
                  </div>
                </div>
                {canEdit ? (
                  <form action={deleteFeedback}>
                    <input type="hidden" name="slug" value={slug} />
                    <input type="hidden" name="id" value={r.id} />
                    <Tooltip content="Delete">
                      <SubmitButton variant="ghost" size="sm" aria-label="Delete this feedback" icon={<IconX />} />
                    </Tooltip>
                  </form>
                ) : null}
              </div>
            );
          })}
        </Card>
      </Section>
    </>
  );
}

function ThemeCard({ theme: t, trend }: { theme: Theme; trend: number[] }) {
  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="truncate text-section-title first-letter:uppercase">{t.label}</h3>
          <p className="text-meta text-fg-2">
            {t.count} mention{t.count === 1 ? "" : "s"}, {percent(t.share)} of feedback
          </p>
          <p className="text-meta text-fg-2">
            {t.positive} positive, {t.negative} negative
          </p>
        </div>
        <Pill tone={sentimentTone(t.sentiment)}>{sentimentScore(t.sentiment)}</Pill>
      </div>
      <div className="flex h-1.5 overflow-hidden rounded-full bg-hover" aria-hidden="true">
        <span style={{ width: `${(t.positive / t.count) * 100}%`, background: CHART.good }} />
        <span style={{ width: `${(t.negative / t.count) * 100}%`, marginLeft: "auto", background: CHART.bad }} />
      </div>
      <ul className="flex flex-col gap-2">
        {t.quotes.map((q) => (
          <li key={q.id} className="border-l-2 pl-2.5 text-ui text-fg-2" style={{ borderColor: q.sentiment >= 0.05 ? CHART.good : q.sentiment <= -0.05 ? CHART.bad : "var(--line-3)" }}>
            “{q.text}”
            <span className="block text-meta text-fg-2">
              {q.source && isFeedbackSource(q.source) ? SOURCE_LABELS[q.source] : "Feedback"}, {new Date(q.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}
            </span>
          </li>
        ))}
      </ul>
      {trend.length > 1 ? (
        <div className="flex items-center justify-between gap-2 text-meta text-fg-2">
          <span>Mentions a month</span>
          <Sparkline values={trend} label={`Mentions of ${t.label} a month: ${trend.join(", ")}`} className="h-6 w-24 shrink-0" />
        </div>
      ) : null}
    </Card>
  );
}

type SnapshotRow = { connection_id: string; computed_at: string; data: CustomerSnapshot };

async function CustomersView({ slug, workspaceId, canEdit }: { slug: string; workspaceId: string; canEdit: boolean }) {
  const supabase = await createClient();
  const [connsRes, snapsRes] = await Promise.all([
    supabase.from("connections").select("id, provider, account_label, status").eq("workspace_id", workspaceId).order("created_at"),
    supabase.from("customer_snapshots").select("connection_id, computed_at, data").eq("workspace_id", workspaceId),
  ]);
  const stores = (must(connsRes, "connections") ?? []).filter((c) => isCommerceProvider(c.provider));
  if (!stores.length && IN_MAC_APP) return <WebsiteBehaviour slug={slug} workspaceId={workspaceId} />;
  if (!stores.length) {
    const avail = commerceAvailability();
    if (!avail.shopify && !avail.woocommerce && !avail.stripe) return <StoreComingSoon />;
    return (
      <Card>
        <EmptyState
          icon={<IconUsers />}
          title="Customer groups need your store"
          body="Groups and repeat buying come from your orders. Connect your store or payments on Money first."
          action={<ButtonLink href={`/app/${slug}/money`}>Connect on Money <IconArrowRight /></ButtonLink>}
        />
      </Card>
    );
  }
  const bySnap = new Map(((must(snapsRes, "customer snapshots") ?? []) as SnapshotRow[]).map((s) => [s.connection_id, s]));

  return (
    <>
      {stores.map((c) => {
        const snap = bySnap.get(c.id);
        const name = PROVIDER_LABELS[c.provider as keyof typeof PROVIDER_LABELS];
        return (
          <section key={c.id} className="flex flex-col gap-section">
            <Card className="flex flex-wrap items-center gap-x-4 gap-y-3 p-4">
              <span className="grid size-9 shrink-0 place-items-center rounded-control border border-line bg-surface-2 text-fg-3"><IconCoins /></span>
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-ui font-medium">{name}, {c.account_label}</p>
                <p className="text-meta text-fg-2">
                  {snap
                    ? `Built ${formatDateTime(snap.computed_at)} from ${snap.data.orders.toLocaleString("en-GB")} orders and ${snap.data.customers.toLocaleString("en-GB")} customers.`
                    : "Reads the last 12 months of orders. The orders themselves aren't kept."}
                </p>
              </div>
              {canEdit ? <BuildSegmentsForm slug={slug} id={c.id} rebuild={!!snap} /> : <p className="text-meta text-fg-2">Only people on the team can build groups.</p>}
            </Card>
            {snap ? <Snapshot s={snap.data} /> : null}
          </section>
        );
      })}
    </>
  );
}

function Snapshot({ s }: { s: CustomerSnapshot }) {
  const money = (v: number) => formatMoney(v, s.currency, true);
  const segments = s.segments.filter((x) => x.customers > 0);
  if (!s.customers) {
    return (
      <Card>
        <EmptyState icon={<IconUsers />} title="No customers to group" body="No paid orders from known customers in the last 12 months. Guest orders without an email can't be grouped." />
      </Card>
    );
  }
  const champions = s.segments.find((x) => x.segment === "champions");
  const atRisk = s.segments.filter((x) => x.segment === "at_risk" || x.segment === "cant_lose").reduce((t, x) => t + x.customers, 0);
  const notes = [
    "climbOS reads 12 months of orders, so a customer whose earlier orders are older than that counts as new, and their first month here is their group.",
    "Recency and spend are ranked into fifths of your customers; frequency is 1, 2, 3, 4 to 5, or 6 or more orders. Groups combine recency with the average of frequency and spend.",
    "Spend is order totals without tax, less refunds. Pending, cancelled and fully refunded orders don't count.",
    s.customers < 20 ? "With under 20 customers the fifths are coarse, so treat the groups as a rough guide." : "",
    s.partial ? "The store is large, so this read only part of the year's orders." : "",
    s.skipped.currency ? `${s.skipped.currency.toLocaleString("en-GB")} orders in other currencies are left out; only ${s.currency ?? "the main currency"} counts.` : "",
    s.skipped.anonymous ? `${s.skipped.anonymous.toLocaleString("en-GB")} guest orders had no email or customer id and are left out.` : "",
  ].filter(Boolean);

  return (
    <>
      <StatGrid count={4}>
        <Stat label="Customers, last 12 months" value={s.customers.toLocaleString("en-GB")} />
        <Stat label="Bought more than once" value={percent(s.repeatRate)} />
        <Stat label="Champions" value={(champions?.customers ?? 0).toLocaleString("en-GB")} delta={champions?.customers ? { label: `${percent(champions.revenueShare)} of spend`, tone: "good" } : undefined} />
        <Stat label="At risk or can't lose" value={atRisk.toLocaleString("en-GB")} delta={atRisk ? { label: "Gone quiet", tone: "bad" } : undefined} />
      </StatGrid>

      <Section title="Groups">
        <DataTable
          caption="Customer groups"
          rows={segments}
          rowKey={(x) => x.segment}
          columns={[
            {
              key: "segment",
              header: "Group",
              cell: (x) => (
                <span className="flex flex-col gap-0.5">
                  <span className="font-medium">{SEGMENTS[x.segment].label}</span>
                  <span className="text-meta text-fg-2">{SEGMENTS[x.segment].description} {SEGMENTS[x.segment].action}</span>
                </span>
              ),
            },
            { key: "customers", header: "Customers", align: "right", cell: (x) => <span className="tnum">{x.customers.toLocaleString("en-GB")}</span> },
            { key: "share", header: "Share", align: "right", priority: 2, cell: (x) => <span className="tnum">{percent(x.share)}</span> },
            { key: "spend", header: "Spend", align: "right", cell: (x) => <span className="tnum">{money(x.revenue)}</span> },
            { key: "spendShare", header: "Share of spend", align: "right", priority: 3, cell: (x) => <span className="tnum">{percent(x.revenueShare)}</span> },
            { key: "orders", header: "Orders each", align: "right", priority: 2, cell: (x) => <span className="tnum">{x.averageOrders.toFixed(1)}</span> },
            { key: "recency", header: "Days since order", align: "right", priority: 3, cell: (x) => <span className="tnum">{Math.round(x.averageRecencyDays)}</span> },
          ]}
        />
      </Section>

      <Section title="Biggest spenders in each group">
        <div className="grid gap-3 lg:grid-cols-2">
          {segments.map((x) => {
            const top = s.top[x.segment as Segment] ?? [];
            return top.length ? (
              <Disclosure
                key={x.segment}
                className="rounded-card border border-line p-4"
                panelClassName="pt-2"
                summary={
                  <span className="text-ui font-medium">
                    {SEGMENTS[x.segment].label} <span className="font-normal text-fg-2">(top {top.length})</span>
                  </span>
                }
              >
                <table className="w-full text-left text-ui">
                  <thead className="text-meta text-fg-2">
                    <tr>
                      <th scope="col" className="pb-1 font-medium">Customer</th>
                      <th scope="col" className="pb-1 text-right font-medium">Orders</th>
                      <th scope="col" className="pb-1 text-right font-medium">Spend</th>
                      <th scope="col" className="pb-1 text-right font-medium">Last order</th>
                    </tr>
                  </thead>
                  <tbody>
                    {top.map((c) => (
                      <tr key={c.key} className="border-t border-line">
                        <td className="max-w-52 truncate py-1.5 pr-2">{c.key}</td>
                        <td className="tnum py-1.5 text-right">{c.orders}</td>
                        <td className="tnum py-1.5 text-right">{money(c.revenue)}</td>
                        <td className="tnum py-1.5 text-right">{new Date(c.lastOrderAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Disclosure>
            ) : null;
          })}
        </div>
      </Section>

      <Cohorts s={s} />

      <Disclosure summary={<span className="text-ui font-medium">How these numbers are worked out</span>} className="rounded-card border border-line p-4" panelClassName="pt-2">
        <ul className="flex list-disc flex-col gap-1 pl-4 text-meta text-fg-2">{notes.map((n) => <li key={n}>{n}</li>)}</ul>
      </Disclosure>
    </>
  );
}

function Cohorts({ s }: { s: CustomerSnapshot }) {
  const t = s.cohorts;
  if (!t.rows.length) return null;
  const width = t.months;
  return (
    <Section card title="Who came back" description={`Customers by the month of their first order, and the share who ordered again later. ${monthLabel(t.partialMonth)} isn't over yet.`}>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] border-separate border-spacing-0.5 text-center text-meta">
          <thead className="text-fg-2">
            <tr>
              <th scope="col" className="pb-1 pr-2 text-left font-medium">First order</th>
              <th scope="col" className="pb-1 pr-2 text-right font-medium">Customers</th>
              {Array.from({ length: width }, (_, k) => <th scope="col" key={k} className="pb-1 font-medium">{k === 0 ? "Month 0" : `+${k}`}</th>)}
            </tr>
          </thead>
          <tbody>
            {t.rows.map((r) => (
              <tr key={r.cohort}>
                <th scope="row" className="pr-2 text-left font-normal">{monthLabel(r.cohort)}</th>
                <td className="tnum pr-2 text-right">{r.size.toLocaleString("en-GB")}</td>
                {Array.from({ length: width }, (_, k) => <Cell key={k} rate={r.size ? r.rates[k] : undefined} n={r.retained[k]} />)}
              </tr>
            ))}
            <tr>
              <th scope="row" className="pr-2 pt-1 text-left font-medium">Average</th>
              <td />
              {t.average.map((v, k) => <Cell key={k} rate={v ?? undefined} />)}
            </tr>
          </tbody>
        </table>
      </div>
    </Section>
  );
}

function Cell({ rate, n }: { rate: number | undefined; n?: number }) {
  if (rate === undefined) return <td className="h-7 rounded-tiny" />;
  const strength = Math.round(12 + rate * 88);
  return (
    <td
      className="tnum h-7 min-w-11 rounded-tiny px-1"
      style={{ background: `color-mix(in oklab, var(--leaf) ${rate > 0 ? strength : 0}%, var(--surface-2))`, color: rate >= 0.6 ? "var(--lime-ink)" : undefined }}
    >
      <Tooltip content={n === undefined ? null : `${n.toLocaleString("en-GB")} customers`} className="block">
        <span className="block">{percent(rate)}</span>
      </Tooltip>
    </td>
  );
}

/** What visitors do on the website (Google's sync): where they come from, what they search for and visit. */
async function WebsiteBehaviour({ slug, workspaceId }: { slug: string; workspaceId: string }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("google_report", { ws: workspaceId, days: 28 });
  const report = (error ? null : data) as GoogleReport | null;
  if (!report || (!report.search && !report.analytics)) {
    return (
      <Card>
        <EmptyState
          icon={<IconUsers />}
          title="See what visitors do"
          body="Connect Google on Measure to see where visitors come from, what they search for and which pages they visit."
          action={<ButtonLink href={`/app/${slug}/measure`}>Open Measure <IconArrowRight /></ButtonLink>}
        />
      </Card>
    );
  }
  return (
    <>
      <GoogleBreakdowns report={report} />
      <MeasureLink slug={slug} />
    </>
  );
}
