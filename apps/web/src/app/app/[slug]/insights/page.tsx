import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { notFound } from "next/navigation";
import { analyseFeedback, plainSummary, SEGMENTS, type FeedbackAnalysis, type Segment } from "@climbos/insights";
import { deleteFeedback } from "@/app/insights-actions";
import { Button, ButtonLink, Card, EmptyState, Eyebrow, Pill } from "@/components/ui";
import { IconArrowRight, IconChat, IconCoins, IconTrend, IconUsers, IconX } from "@/components/icons";
import { ANALYSIS_ROWS, isFeedbackSource, monthLabel, percent, sentimentScore, sentimentTone, SOURCE_LABELS, type CustomerSnapshot } from "@/lib/insights";
import { formatMoney, isCommerceProvider, isoDay, PROVIDER_LABELS } from "@/lib/money";
import type { ThemesOutput } from "@/app/ai-actions";
import { aiStatus, fingerprint, latestRun } from "@/lib/ai";
import { createClient } from "@/lib/supabase/server";
import { selectAll } from "@/lib/supabase/paginate";
import { workspaceBySlug } from "@/lib/workspaces";
import { AiButton } from "../ai-button";
import { commerceAvailability } from "@/lib/commerce-connect";
import { StoreComingSoon } from "@/components/store-coming-soon";
import { PageHeader, PageSkeleton } from "../page-header";
import { SentimentBars, Sparkline } from "./charts";
import { AddFeedbackForm, BuildSegmentsForm, ImportFeedbackForm } from "./forms";
import { LivoformCard } from "../polish-cards";

export const metadata: Metadata = { title: "Customer insights" };
// Building segments pulls up to a year of orders from the store.
export const maxDuration = 300;

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ tab?: string; livoform?: string }> };

export default function Insights(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton />}>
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
        subtitle="Themes and sentiment from what customers tell you, and segments from how they buy."
        actions={
          <nav aria-label="View" className="flex gap-0.5 rounded-md border border-line-2 bg-surface-2 p-0.5">
            {TABS.map((t) => (
              <Link
                key={t.id}
                href={`/app/${slug}/insights${t.id === "feedback" ? "" : `?tab=${t.id}`}`}
                aria-current={t.id === tab ? "page" : undefined}
                className={`flex h-7 items-center rounded-[5px] px-2.5 text-[13px] font-medium ${t.id === tab ? "bg-surface text-fg shadow-xs" : "text-fg-2 hover:bg-hover hover:text-fg"}`}
              >
                {t.label}
              </Link>
            ))}
          </nav>
        }
      />
      <div className="flex flex-col gap-6 p-6">
        {tab === "feedback" ? <LivoformCard slug={slug} workspaceId={ws.id} canEdit={canEdit} back="insights" notice={sp.livoform} /> : null}
        {tab === "feedback" ? <FeedbackView slug={slug} workspaceId={ws.id} canEdit={canEdit} /> : <CustomersView slug={slug} workspaceId={ws.id} canEdit={canEdit} />}
      </div>
    </>
  );
}

type FeedbackRow = { id: string; source: string; author: string | null; rating: number | string | null; text: string; created_at: string; sentiment: number | string | null; themes: string[] };

async function FeedbackView({ slug, workspaceId, canEdit }: { slug: string; workspaceId: string; canEdit: boolean }) {
  const supabase = await createClient();
  const now = new Date();
  const today = isoDay(now);
  const from = `${isoDay(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1)))}T00:00:00Z`;
  // Paged: a single request stops at the API's 1,000-row cap.
  const rows = (await selectAll(
    (start, end) =>
      supabase
        .from("feedback")
        .select("id, source, author, rating, text, created_at, sentiment, themes")
        .eq("workspace_id", workspaceId)
        .gte("created_at", from)
        .order("created_at", { ascending: false })
        .order("id")
        .range(start, end),
    { max: ANALYSIS_ROWS },
  )) as FeedbackRow[];
  const analysis = analyseFeedback(
    rows.map((r) => ({ id: r.id, text: r.text, rating: r.rating === null ? null : Number(r.rating), createdAt: r.created_at, source: r.source })),
    { range: { from, to: now.toISOString() } },
  );
  const themeLabel = new Map(analysis.themes.map((t) => [t.key, t.label]));

  const forms = canEdit ? (
    <Card className="grid gap-6 p-4 lg:grid-cols-2 lg:divide-x lg:divide-line">
      <AddFeedbackForm slug={slug} today={today} />
      <div className="lg:pl-6"><ImportFeedbackForm slug={slug} /></div>
    </Card>
  ) : null;

  if (!rows.length) {
    return (
      <>
        {forms}
        <EmptyState
          icon={<IconChat />}
          title="No feedback yet"
          body={canEdit
            ? "Add what customers say, or paste a CSV of reviews, survey answers or support tickets. climbOS finds the themes, how people feel about each and what's coming up more often, without sending anything to an AI."
            : "Owners and editors can add reviews, survey answers and support messages here. climbOS then shows the themes and how customers feel about each."}
        />
      </>
    );
  }

  const s = analysis.sentiment;
  const summary = plainSummary(analysis.themes, { total: s.count, averageSentiment: s.average, rising: analysis.rising });
  const capped = rows.length >= ANALYSIS_ROWS;
  // An AI summary is shown only while the feedback it was written from is unchanged.
  const [ai, aiSummary] = await Promise.all([
    canEdit ? aiStatus(supabase, workspaceId) : null,
    analysis.themes.length ? latestRun<ThemesOutput>(supabase, workspaceId, "insights_themes", fingerprint(rows.map((r) => r.id))) : null,
  ]);

  return (
    <>
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Feedback, last 12 months" value={s.count.toLocaleString("en-GB")} note={capped ? `Newest ${ANALYSIS_ROWS.toLocaleString("en-GB")} analysed` : undefined} />
        <Stat label="Average sentiment" value={sentimentScore(s.average)} note="From −100 (all negative) to +100" tone={sentimentTone(s.average)} />
        <Stat label="Positive" value={percent(s.count ? s.positive / s.count : null)} note={`${s.positive.toLocaleString("en-GB")} pieces`} />
        <Stat label="Negative" value={percent(s.count ? s.negative / s.count : null)} note={`${s.negative.toLocaleString("en-GB")} pieces`} />
      </section>

      {summary || aiSummary ? (
        <Card className="flex flex-col gap-1.5 p-4">
          <Eyebrow>In short</Eyebrow>
          <p className="text-[13px] leading-relaxed">{aiSummary?.output.text ?? summary}</p>
          {aiSummary ? <p className="text-[11px] text-fg-3">Summarised by AI from the themes below. Only their numbers are used.</p> : null}
          {ai && analysis.themes.length && !aiSummary ? (
            <div className="pt-1"><AiButton slug={slug} feature="insights_themes" mode={ai.access.kind} pendingLabel="Summarising…" /></div>
          ) : null}
        </Card>
      ) : null}

      <Card className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-[13px] font-medium">Sentiment by month</h2>
          <span className="flex items-center gap-3 text-xs text-fg-3">
            <Legend colour="var(--leaf)">Positive</Legend>
            <Legend colour="color-mix(in oklab, var(--fg-3) 35%, transparent)">Neutral</Legend>
            <Legend colour="color-mix(in oklab, var(--red) 75%, transparent)">Negative</Legend>
          </span>
        </div>
        <SentimentBars points={analysis.bySentiment} />
      </Card>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section className="flex flex-col gap-3">
          <Eyebrow>Top themes · with what customers said</Eyebrow>
          {analysis.themes.length ? (
            <div className="grid gap-3 lg:grid-cols-2">
              {analysis.themes.map((t) => (
                <ThemeCard key={t.key} theme={t} trend={analysis.trend[t.key]?.map((p) => p.count) ?? []} />
              ))}
            </div>
          ) : (
            <Card className="p-4">
              <p className="text-[13px] text-fg-2">No theme comes up in two or more pieces of feedback yet. Themes appear once customers mention the same thing more than once.</p>
            </Card>
          )}
        </section>

        <section className="flex flex-col gap-3">
          <Eyebrow>Coming up more often · last 30 days vs the 90 before</Eyebrow>
          <Card className="flex flex-col divide-y divide-line">
            {analysis.rising.length ? (
              analysis.rising.map((r) => (
                <div key={r.key} className="flex items-center gap-3 p-3">
                  <span className="grid size-7 shrink-0 place-items-center rounded-md border border-line bg-surface-2 text-fg-3"><IconTrend /></span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium">{r.label}</p>
                    <p className="text-xs text-fg-3">
                      {r.recent} recent mention{r.recent === 1 ? "" : "s"} ({percent(r.recentShare)}){r.isNew ? ", none before" : `, was ${percent(r.baselineShare)}`}
                    </p>
                  </div>
                  <Pill tone={r.isNew ? "info" : "warn"}>{r.isNew ? "New" : `${r.lift.toFixed(1)}×`}</Pill>
                </div>
              ))
            ) : (
              <p className="p-4 text-xs text-fg-3">Nothing stands out as rising. A topic shows here when it has 2+ mentions in the last 30 days and comes up at least 1.5 times as often as before.</p>
            )}
          </Card>

          <Card className="flex flex-col gap-2 p-4">
            <h3 className="text-[13px] font-medium">How this is worked out</h3>
            <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-fg-2">
              <li>Sentiment uses the AFINN-165 word list plus a few shop and service words, flips words after “not” or “never”, and blends in star ratings. It reads English; sarcasm and other languages will be missed.</li>
              <li>Themes are phrases that come up in two or more pieces of feedback, ranked by TF-IDF. Each theme’s sentiment comes from the sentences that mention it.</li>
              <li>Nothing is sent to an AI service.</li>
            </ul>
          </Card>
        </section>
      </div>

      {forms}

      <section className="flex flex-col gap-3">
        <Eyebrow>Latest feedback</Eyebrow>
        <Card className="flex flex-col divide-y divide-line">
          {rows.slice(0, 25).map((r) => {
            const item = analysis.items.find((i) => i.id === r.id);
            const value = item?.sentiment ?? (r.sentiment === null ? null : Number(r.sentiment));
            return (
              <div key={r.id} className="flex items-start gap-3 p-3 hover:bg-hover">
                <div className="min-w-0 flex-1">
                  <p className="whitespace-pre-line text-[13px]">{r.text.length > 600 ? `${r.text.slice(0, 599)}…` : r.text}</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-fg-3">
                    <Pill tone={sentimentTone(value)}>{sentimentScore(value)}</Pill>
                    <span>{isFeedbackSource(r.source) ? SOURCE_LABELS[r.source] : r.source}</span>
                    {r.rating !== null ? <span>· {Number(r.rating)}★</span> : null}
                    {r.author ? <span>· {r.author}</span> : null}
                    <span>· {new Date(r.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}</span>
                    {(item?.themes ?? []).map((k) => <Pill key={k}>{themeLabel.get(k) ?? k}</Pill>)}
                  </div>
                </div>
                {canEdit ? (
                  <form action={deleteFeedback}>
                    <input type="hidden" name="slug" value={slug} />
                    <input type="hidden" name="id" value={r.id} />
                    <Button type="submit" variant="ghost" size="sm" aria-label="Delete this feedback" title="Delete"><IconX /></Button>
                  </form>
                ) : null}
              </div>
            );
          })}
          {rows.length > 25 ? <p className="p-3 text-xs text-fg-3">Showing the newest 25 of {rows.length.toLocaleString("en-GB")}.</p> : null}
        </Card>
      </section>
    </>
  );
}

function Stat({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "good" | "bad" | "neutral" }) {
  return (
    <Card interactive className="flex flex-col gap-2 p-4">
      <span className="text-xs text-fg-3">{label}</span>
      <span className={`figure text-[26px] leading-none ${tone === "good" ? "text-sage" : tone === "bad" ? "text-red" : ""}`}>{value}</span>
      {note ? <p className="text-xs text-fg-3">{note}</p> : null}
    </Card>
  );
}

function Legend({ colour, children }: { colour: string; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="size-2 rounded-[2px]" style={{ background: colour }} />
      {children}
    </span>
  );
}

function ThemeCard({ theme: t, trend }: { theme: FeedbackAnalysis["themes"][number]; trend: number[] }) {
  return (
    <Card interactive className="flex flex-col gap-3 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-[15px] first-letter:uppercase">{t.label}</h3>
          <p className="text-xs text-fg-3">
            {t.count} mention{t.count === 1 ? "" : "s"} · {percent(t.share)} of feedback · {t.positive} positive, {t.negative} negative
          </p>
        </div>
        <Pill tone={sentimentTone(t.sentiment)}>{sentimentScore(t.sentiment)}</Pill>
      </div>
      <div className="flex h-1.5 overflow-hidden rounded-full bg-hover" aria-hidden="true">
        <span className="bg-leaf" style={{ width: `${(t.positive / t.count) * 100}%` }} />
        <span className="bg-red opacity-75" style={{ width: `${(t.negative / t.count) * 100}%`, marginLeft: "auto" }} />
      </div>
      <ul className="flex flex-col gap-2">
        {t.quotes.map((q) => (
          <li key={q.id} className="border-l-2 pl-2.5 text-[13px] text-fg-2" style={{ borderColor: q.sentiment >= 0.05 ? "var(--leaf)" : q.sentiment <= -0.05 ? "var(--red)" : "var(--line-3)" }}>
            “{q.text}”
            <span className="block text-xs text-fg-3">
              {q.source && isFeedbackSource(q.source) ? SOURCE_LABELS[q.source] : "Feedback"} · {new Date(q.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}
            </span>
          </li>
        ))}
      </ul>
      {trend.length > 1 ? (
        <div className="flex items-center justify-between gap-2 text-xs text-fg-3">
          <span>Mentions per month</span>
          <Sparkline values={trend} label={`Mentions of ${t.label} per month: ${trend.join(", ")}`} />
        </div>
      ) : null}
    </Card>
  );
}

type SnapshotRow = { connection_id: string; computed_at: string; data: CustomerSnapshot };

async function CustomersView({ slug, workspaceId, canEdit }: { slug: string; workspaceId: string; canEdit: boolean }) {
  const supabase = await createClient();
  const [{ data: conns }, { data: snaps }] = await Promise.all([
    supabase.from("connections").select("id, provider, account_label, status").eq("workspace_id", workspaceId).order("created_at"),
    supabase.from("customer_snapshots").select("connection_id, computed_at, data").eq("workspace_id", workspaceId),
  ]);
  const stores = (conns ?? []).filter((c) => isCommerceProvider(c.provider));
  if (!stores.length) {
    const avail = commerceAvailability();
    if (!avail.shopify && !avail.woocommerce && !avail.stripe) return <StoreComingSoon />;
    return (
      <EmptyState
        icon={<IconUsers />}
        title="Customer segments need a store"
        body="Customer groups and repeat buying are worked out from orders, so they need your store or payments connected. Connect it on Money, then come back here."
        action={<ButtonLink href={`/app/${slug}/money`} variant="secondary">Go to Money <IconArrowRight /></ButtonLink>}
      />
    );
  }
  const bySnap = new Map(((snaps ?? []) as SnapshotRow[]).map((s) => [s.connection_id, s]));

  return (
    <>
      {stores.map((c) => {
        const snap = bySnap.get(c.id);
        const name = PROVIDER_LABELS[c.provider as keyof typeof PROVIDER_LABELS];
        return (
          <section key={c.id} className="flex flex-col gap-4">
            <Card className="flex flex-wrap items-center gap-4 p-4">
              <span className="grid size-9 place-items-center rounded-md border border-line bg-surface-2"><IconCoins /></span>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium">{name} · {c.account_label}</p>
                <p className="text-xs text-fg-3">
                  {snap
                    ? `Built ${new Date(snap.computed_at).toLocaleString("en-GB", { timeZone: "UTC" })} UTC from ${snap.data.orders.toLocaleString("en-GB")} orders and ${snap.data.customers.toLocaleString("en-GB")} customers${snap.data.currency ? ` · ${snap.data.currency}` : ""}`
                    : "No segments yet. Building them reads the last 12 months of orders, read-only; the orders aren't stored."}
                </p>
              </div>
              {canEdit ? <BuildSegmentsForm slug={slug} id={c.id} rebuild={!!snap} /> : <p className="text-xs text-fg-3">Only owners and editors can build segments.</p>}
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
      <EmptyState icon={<IconUsers />} title="No customers to segment" body="No paid orders from known customers in the last 12 months. Guest orders without an email or customer id can't be grouped." />
    );
  }
  const champions = s.segments.find((x) => x.segment === "champions");
  const atRisk = s.segments.filter((x) => x.segment === "at_risk" || x.segment === "cant_lose").reduce((t, x) => t + x.customers, 0);
  const notes = [
    "climbOS reads 12 months of orders, so a customer whose earlier orders are older than that counts as new, and their first month here is the cohort they're in.",
    "Scores: recency and spend are ranked into fifths of your customers; frequency is 1, 2, 3, 4–5 or 6+ orders. Segments combine recency with the average of frequency and spend.",
    "Spend is order totals without tax, less refunds. Pending, cancelled and fully refunded orders don't count.",
    s.customers < 20 ? "With under 20 customers the fifths are coarse, so treat the segments as a rough guide." : "",
    s.partial ? "The store is large, so this snapshot only read part of the year's orders." : "",
    s.skipped.currency ? `${s.skipped.currency.toLocaleString("en-GB")} orders in other currencies are left out; only ${s.currency ?? "the main currency"} is counted.` : "",
    s.skipped.anonymous ? `${s.skipped.anonymous.toLocaleString("en-GB")} guest orders had no email or customer id and are left out.` : "",
  ].filter(Boolean);

  return (
    <>
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Customers, last 12 months" value={s.customers.toLocaleString("en-GB")} note={`${s.orders.toLocaleString("en-GB")} orders`} />
        <Stat label="Bought more than once" value={percent(s.repeatRate)} />
        <Stat label="Champions" value={(champions?.customers ?? 0).toLocaleString("en-GB")} note={champions?.customers ? `${percent(champions.revenueShare)} of spend` : undefined} tone="good" />
        <Stat label="At risk or can't lose" value={atRisk.toLocaleString("en-GB")} note="Good customers gone quiet" tone={atRisk ? "bad" : "neutral"} />
      </section>

      <Card className="flex flex-col p-4">
        <h2 className="mb-2 text-[13px] font-medium">Segments</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-xs">
            <thead className="text-fg-3">
              <tr>
                {["Segment", "Customers", "Share", "Spend", "Share of spend", "Orders each", "Days since order"].map((h, i) => (
                  <th key={h} className={`pb-1.5 font-normal ${i ? "text-right" : ""}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {segments.map((x) => (
                <tr key={x.segment} className="border-t border-line align-top hover:bg-hover">
                  <td className="py-2 pr-3">
                    <p className="text-[13px] font-medium">{SEGMENTS[x.segment].label}</p>
                    <p className="text-fg-3">{SEGMENTS[x.segment].description} {SEGMENTS[x.segment].action}</p>
                  </td>
                  <td className="figure py-2 text-right">{x.customers.toLocaleString("en-GB")}</td>
                  <td className="figure py-2 text-right">{percent(x.share)}</td>
                  <td className="figure py-2 text-right">{money(x.revenue)}</td>
                  <td className="figure py-2 text-right">{percent(x.revenueShare)}</td>
                  <td className="figure py-2 text-right">{x.averageOrders.toFixed(1)}</td>
                  <td className="figure py-2 text-right">{Math.round(x.averageRecencyDays)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <section className="flex flex-col gap-3">
        <Eyebrow>Biggest spenders in each segment</Eyebrow>
        <div className="grid gap-3 lg:grid-cols-2">
          {segments.map((x) => {
            const top = s.top[x.segment as Segment] ?? [];
            return top.length ? (
              <Card key={x.segment} className="p-4">
                <details>
                  <summary className="cursor-pointer text-[13px] font-medium">{SEGMENTS[x.segment].label} <span className="font-normal text-fg-3">· top {top.length}</span></summary>
                  <table className="mt-2 w-full text-left text-xs">
                    <thead className="text-fg-3">
                      <tr><th className="pb-1 font-normal">Customer</th><th className="pb-1 text-right font-normal">Orders</th><th className="pb-1 text-right font-normal">Spend</th><th className="pb-1 text-right font-normal">Last order</th></tr>
                    </thead>
                    <tbody>
                      {top.map((c) => (
                        <tr key={c.key} className="border-t border-line">
                          <td className="max-w-52 truncate py-1 pr-2">{c.key}</td>
                          <td className="figure py-1 text-right">{c.orders}</td>
                          <td className="figure py-1 text-right">{money(c.revenue)}</td>
                          <td className="figure py-1 text-right">{new Date(c.lastOrderAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              </Card>
            ) : null;
          })}
        </div>
      </section>

      <Cohorts s={s} />

      <Card className="flex flex-col gap-2 p-4">
        <h2 className="text-[13px] font-medium">How these numbers are worked out</h2>
        <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-fg-2">{notes.map((n) => <li key={n}>{n}</li>)}</ul>
      </Card>
    </>
  );
}

function Cohorts({ s }: { s: CustomerSnapshot }) {
  const t = s.cohorts;
  if (!t.rows.length) return null;
  const width = t.months;
  return (
    <Card className="flex flex-col gap-3 p-4">
      <div>
        <h2 className="text-[13px] font-medium">Cohort retention</h2>
        <p className="text-xs text-fg-3">
          Customers grouped by the month of their first order; each cell is the share who ordered again that many months later. {monthLabel(t.partialMonth)} is still under way.
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] border-separate border-spacing-0.5 text-center text-xs">
          <thead className="text-fg-3">
            <tr>
              <th className="pb-1 pr-2 text-left font-normal">First order</th>
              <th className="pb-1 pr-2 text-right font-normal">Customers</th>
              {Array.from({ length: width }, (_, k) => <th key={k} className="pb-1 font-normal">{k === 0 ? "Month 0" : `+${k}`}</th>)}
            </tr>
          </thead>
          <tbody>
            {t.rows.map((r) => (
              <tr key={r.cohort}>
                <td className="pr-2 text-left">{monthLabel(r.cohort)}</td>
                <td className="figure pr-2 text-right">{r.size.toLocaleString("en-GB")}</td>
                {Array.from({ length: width }, (_, k) => <Cell key={k} rate={r.size ? r.rates[k] : undefined} n={r.retained[k]} />)}
              </tr>
            ))}
            <tr>
              <td className="pr-2 pt-1 text-left font-medium">Average</td>
              <td />
              {t.average.map((v, k) => <Cell key={k} rate={v ?? undefined} />)}
            </tr>
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Cell({ rate, n }: { rate: number | undefined; n?: number }) {
  if (rate === undefined) return <td className="h-7 rounded-sm" />;
  const strength = Math.round(12 + rate * 88);
  return (
    <td
      className="figure h-7 min-w-11 rounded-sm px-1"
      style={{ background: `color-mix(in oklab, var(--leaf) ${rate > 0 ? strength : 0}%, var(--surface-2))`, color: rate >= 0.6 ? "var(--lime-ink)" : undefined }}
      title={n === undefined ? undefined : `${n.toLocaleString("en-GB")} customers`}
    >
      {percent(rate)}
    </td>
  );
}
