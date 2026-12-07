import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { compare, compute, ltvWindow, METRIC_PACKS, METRICS, series, type BusinessModel, type Grain } from "@climbos/metrics";
import { Banner, ButtonLink, Card, DataTable, Disclosure, EmptyState, InfoTip, PageBody, PageHeader, PageSkeleton, Pill, Section, SegmentedLinks, Stat, StatGrid, Tooltip, type Column } from "@/components/ui";
import { IconCoins } from "@/components/icons";
import { CHART, ChartLegend, LineChart } from "@/components/charts";
import { createClient } from "@/lib/supabase/server";
import { must } from "@/lib/supabase/must";
import { workspaceBySlug } from "@/lib/workspaces";
import {
  formatChange,
  formatMoney,
  formatValue,
  isCommerceProvider,
  isoDay,
  loadFacts,
  LTV_METRICS,
  preferCommerce,
  PROVIDER_LABELS,
  shiftDay,
  type CommerceSettings,
} from "@/lib/money";
import { SyncControls } from "./connect-form";
import { ConnectSources } from "./connect-sources";
import { commerceAvailability } from "@/lib/commerce-connect";
import { StoreComingSoon } from "@/components/store-coming-soon";
import { formatDateTime } from "@/lib/format";
import { needsText, plainNote } from "./plain-words";
import { RevenueSection } from "./revenue-section";
import type { RevenueReport } from "@/lib/revenue";

// The owner connects no store (2026-12-07: Google only, the pipeline is the source of truth for revenue), so the Mac
// app shows no store sections or store "coming soon" messages: Revenue from won deals, then the website's numbers.
const IN_MAC_APP = process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1";

export const metadata: Metadata = { title: "Money" };
// A first sync of a large store pulls up to a year of orders.
export const maxDuration = 300;

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ period?: string; connected?: string; error?: string; provider?: string }> };

const CONNECT_ERRORS: Record<string, string> = {
  expired: "The approval took too long or was opened twice. Try again.",
  cancelled: "Connecting was cancelled.",
  permission: "Only people on the team can connect sources.",
  unavailable: "That connection isn't available right now. Try again later.",
  "shopify-address": "Use your store's myshopify.com address, like yourstore.myshopify.com.",
  "woo-address": "Enter your store's address, like yourstore.com. It must open over https.",
  "woo-no-keys": "Your store approved climbOS but didn't hand over access. Try again; if it keeps happening, check the store can reach climbos.app.",
  failed: "We couldn't finish connecting. Try again.",
};

export default function Money(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton tiles={4} rows={0} title="Money" label="Loading orders and revenue" />}>
      <MoneyContent {...props} />
    </Suspense>
  );
}

const PERIODS = [30, 90, 365] as const;
const GRAIN: Record<(typeof PERIODS)[number], Grain> = { 30: "day", 90: "week", 365: "week" };
const MODELS = new Set<string>(Object.keys(METRIC_PACKS));

async function MoneyContent({ params, searchParams }: Props) {
  const { slug } = await params;
  const sp = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const period = PERIODS.find((p) => String(p) === sp.period) ?? 30;
  const canEdit = ws.role !== "viewer";
  const connectError = Object.hasOwn(CONNECT_ERRORS, String(sp.error)) ? CONNECT_ERRORS[String(sp.error)] : undefined;
  const justConnected = isCommerceProvider(String(sp.connected)) ? PROVIDER_LABELS[String(sp.connected) as keyof typeof PROVIDER_LABELS] : undefined;

  const to = shiftDay(isoDay(new Date()), -1);
  const current = { from: shiftDay(to, -(period - 1)), to };
  const previous = { from: shiftDay(current.from, -period), to: shiftDay(current.from, -1) };
  // Just the two periods compared, plus 12 months of the few facts LTV reads
  // (for both periods' LTV windows), instead of a year of everything.
  const since = previous.from;
  const longSince = ltvWindow(previous.to).from;

  const supabase = await createClient();
  const [connsRes, profileRes, rawFacts, revenueRes] = await Promise.all([
    supabase.from("connections").select("id, provider, account_label, settings, status, last_synced_at, last_error").eq("workspace_id", ws.id).order("created_at"),
    supabase.from("business_profiles").select("business_model").eq("workspace_id", ws.id).maybeSingle(),
    loadFacts(supabase, ws.id, since, { until: to, long: { since: longSince, metrics: LTV_METRICS } }),
    supabase.rpc("revenue_report", { ws: ws.id, months: 12 }),
  ]);
  // Revenue from won deals (migration 20261228700100). A database without the function yet (the frozen web app's)
  // leaves the section out; anything else is said.
  const revenueMissing = revenueRes.error && (revenueRes.error.code === "PGRST202" || revenueRes.error.code === "42883");
  const revenue = (revenueRes.error ? null : revenueRes.data) as RevenueReport | null;
  const conns = must(connsRes, "connections") ?? [];
  const profile = must(profileRes, "business profile");
  const commerce = conns.filter((c) => isCommerceProvider(c.provider));
  const available = commerceAvailability();
  const storeReady = !IN_MAC_APP && (available.shopify || available.woocommerce || available.stripe);
  const { facts, dropped } = preferCommerce(rawFacts);
  const hasCommerceFacts = rawFacts.some((f) => isCommerceProvider(f.source));
  const model = (profile?.business_model && MODELS.has(profile.business_model) ? profile.business_model : "other") as BusinessModel;
  const pack = METRIC_PACKS[model];

  const currencies = [...new Set(commerce.map((c) => (c.settings as CommerceSettings).currency).filter((c): c is string => !!c))];
  const currency = currencies[0] ?? null;
  const fmt = (v: number) => formatMoney(v, currency, true);

  const honesty: string[] = [];
  if (currencies.length > 1) honesty.push(`Your sources report in ${currencies.join(" and ")}. climbOS doesn't convert currencies, so money totals here add them together as they are.`);
  for (const d of dropped) honesty.push(`Ignored ${d.replace("google", "Google Analytics")}, because a store or Stripe reports it directly.`);
  for (const c of commerce) {
    const s = (c.settings as CommerceSettings).sync;
    const name = PROVIDER_LABELS[c.provider as keyof typeof PROVIDER_LABELS];
    if (!s) continue;
    if (s.partial) honesty.push(`${name}: the last sync stopped early because the store is large. Sync again to pull the rest.`);
    if (s.otherCurrencies.length) honesty.push(`${name}: orders in ${s.otherCurrencies.join(", ")} are left out; only ${currency ?? "the main currency"} is counted.`);
    if (s.cogsEstimated) honesty.push(`${name}: some products have no cost price, so their cost is estimated at 40% of the selling price. Add costs in your store for real margins.`);
  }
  if (hasCommerceFacts) honesty.push("climbOS reads 12 months of orders, so a customer whose last order before that was longer ago counts as new.");

  // Only the numbers that have data get a tile; the first four are the headline.
  const results = pack.map((id) => ({ id, def: METRICS[id], res: compute(id, facts, current), cmp: compare(id, facts, current, previous) }));
  const shown = results.filter((r) => r.res.value !== null);
  const headline = shown.slice(0, 4);
  const more = shown.slice(4);
  const missing = results.filter((r) => r.res.value === null);
  const missingFacts = [...new Set(missing.flatMap((r) => r.res.missing))];
  const periodName = period === 365 ? "12 months" : `${period} days`;
  const delta = (r: (typeof results)[number]) =>
    r.cmp.change === null ? undefined : { label: formatChange(r.cmp.change), tone: (r.cmp.better === null ? "neutral" : r.cmp.better ? "good" : "bad") as "good" | "bad" | "neutral" };

  const sources =
    !storeReady && !commerce.length ? null : (
      <Section card flush title={commerce.length ? "Sources" : "Connect your store or payments"} description={commerce.length ? undefined : "climbOS only reads. It never changes anything in your store, and you can disconnect at any time."}>
        <div className="flex flex-col divide-y divide-line">
          {commerce.map((c) => {
            const st = c.settings as CommerceSettings;
            return (
              <div key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
                <span className="grid size-9 shrink-0 place-items-center rounded-control border border-line bg-surface-2 text-fg-3"><IconCoins /></span>
                <div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
                  <p className="flex flex-wrap items-center gap-2 text-ui font-medium">
                    {PROVIDER_LABELS[c.provider as keyof typeof PROVIDER_LABELS]}, {c.account_label}
                    <Pill tone={c.status === "connected" ? "good" : "bad"}>{c.status === "connected" ? "Connected" : "Needs attention"}</Pill>
                  </p>
                  <p className="text-meta text-fg-2">
                    {st.sync ? `Synced ${formatDateTime(st.sync.at)}: ${st.sync.orders.toLocaleString("en-GB")} orders, ${st.sync.products.toLocaleString("en-GB")} products.` : "Not synced yet."}
                  </p>
                  {c.status !== "connected" && c.last_error ? <p className="text-meta text-red">{c.last_error}</p> : null}
                </div>
                {canEdit ? <SyncControls slug={slug} id={c.id} canSync={c.status !== "revoked"} primary={!st.sync} /> : null}
              </div>
            );
          })}
          <div className="p-4">
            {canEdit ? (
              <ConnectSources slug={slug} available={available} />
            ) : (
              <p className="text-ui text-fg-2">{commerce.length ? "Anyone on the team can connect or sync sources." : "Nothing is connected yet. Ask someone on the team to connect your store."}</p>
            )}
          </div>
        </div>
      </Section>
    );

  return (
    <>
      <PageHeader
        title="Money"
        description={IN_MAC_APP ? "Revenue from the deals you win, and your website's numbers." : "Sales, margins and products from your store."}
        actions={
          facts.length ? (
            <SegmentedLinks
              aria-label="Period"
              items={PERIODS.map((p) => ({ href: `/app/${slug}/money?period=${p}`, label: p === 365 ? "12 months" : `${p} days`, active: p === period }))}
            />
          ) : null
        }
      />
      <PageBody width="dashboard">
        {connectError ? <Banner tone="bad">{connectError}</Banner> : null}
        {justConnected ? <Banner tone="good">{justConnected} is connected. Sync it to read the last 12 months.</Banner> : null}
        {revenue ? <RevenueSection slug={slug} report={revenue} /> : revenueRes.error && !revenueMissing ? <Banner tone="bad">We couldn&apos;t load revenue from your pipeline. Try again.</Banner> : null}

        {!storeReady && !commerce.length && !facts.length ? (
          IN_MAC_APP ? null : <StoreComingSoon />
        ) : !facts.length ? (
          <>
            {commerce.length ? (
              <Card>
                <EmptyState icon={<IconCoins />} title="No money numbers yet" body="Sync your store below. climbOS reads the last 12 months of orders, products and customers." />
              </Card>
            ) : null}
            {sources}
          </>
        ) : (
          <>
            <Section title={IN_MAC_APP && !commerce.length ? "Website numbers" : `${labelFor(model, true)} numbers`} description={`Last ${periodName}, against the ${periodName} before.`}>
              <StatGrid count={headline.length}>
                {headline.map((r) => (
                  <Stat
                    key={r.id}
                    label={
                      <Tooltip content={r.def.description}>
                        <span>{r.def.label}</span>
                      </Tooltip>
                    }
                    value={formatValue(r.res.value, r.def.unit, currency, true)}
                    delta={delta(r)}
                  />
                ))}
              </StatGrid>
              {more.length ? (
                <DataTable
                  caption="More numbers"
                  rows={more}
                  rowKey={(r) => r.id}
                  columns={[
                    { key: "metric", header: "Number", cell: (r) => <Tooltip content={r.def.description}><span className="font-medium">{r.def.label}</span></Tooltip> },
                    { key: "value", header: `Last ${periodName}`, align: "right", cell: (r) => <span className="tnum">{formatValue(r.res.value, r.def.unit, currency, true)}</span> },
                    { key: "before", header: "Before", align: "right", priority: 2, cell: (r) => (r.cmp.previous === null ? null : <span className="tnum">{formatValue(r.cmp.previous, r.def.unit, currency, true)}</span>) },
                    { key: "change", header: "Change", align: "right", cell: (r) => { const d = delta(r); return d ? <Pill tone={d.tone}>{d.label}</Pill> : null; } },
                  ]}
                />
              ) : null}
              {missing.length && (!IN_MAC_APP || commerce.length) ? (
                <Banner tone="neutral">
                  {storeReady || commerce.length
                    ? `${missing.length} more number${missing.length === 1 ? "" : "s"}, such as ${missing.slice(0, 2).map((r) => r.def.label.toLowerCase()).join(" and ")}, show once climbOS has ${needsText(missingFacts).replace(/^Needs /, "")}.`
                    : "Store connections are coming soon. They add sales, margins and repeat buying here."}
                </Banner>
              ) : null}
            </Section>

            {/* Without a store nothing reports sales, so there's no chart to show yet. */}
            {commerce.length || (!IN_MAC_APP && facts.some((f) => f.metric === "revenue" && f.value !== 0)) ? (
              <RevenueChart facts={facts} current={current} previous={previous} grain={GRAIN[period]} format={fmt} />
            ) : null}

            {commerce.map((c) => {
              const st = c.settings as CommerceSettings;
              return st.insights ? <Insights key={c.id} name={PROVIDER_LABELS[c.provider as keyof typeof PROVIDER_LABELS]} s={st} /> : null;
            })}

            <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="text-ui font-medium">Where is this heading?</p>
                <p className="text-meta text-fg-2">Forecast revenue, orders or visits, and try what-if changes.</p>
              </div>
              <ButtonLink href={`/app/${slug}/forecast`} variant="secondary">Open Forecast</ButtonLink>
            </Card>

            {sources}

            <Disclosure summary={<span className="text-ui font-medium">How these numbers are worked out</span>} className="rounded-card border border-line p-4" panelClassName="pt-2">
              <ul className="flex list-disc flex-col gap-1 pl-4 text-meta text-fg-2">
                {[...honesty, ...packNotes(pack, facts, current)].map((n) => <li key={n}>{n}</li>)}
              </ul>
            </Disclosure>
          </>
        )}
      </PageBody>
    </>
  );
}

function labelFor(model: BusinessModel, title = false): string {
  const l: Record<BusinessModel, string> = {
    ecommerce: "online store",
    local_services: "local or service business",
    agency: "agency",
    saas: "software or subscription business",
    b2b: "B2B business",
    other: "business",
  };
  const s = l[model];
  return title ? s[0]!.toUpperCase() + s.slice(1) : s;
}

/** Every distinct note and gap from the pack's metrics, said once. */
function packNotes(pack: (keyof typeof METRICS)[], facts: Parameters<typeof compute>[1], range: { from: string; to: string }): string[] {
  const notes = new Set<string>();
  for (const id of pack) {
    const r = compute(id, facts, range);
    for (const n of r.notes) {
      const plain = plainNote(n);
      if (plain) notes.add(`${METRICS[id].label}: ${plain}`);
    }
    if (r.value === null && r.missing.length) notes.add(`${METRICS[id].label}: ${needsText(r.missing).toLowerCase()}, which nothing connected reports yet.`);
  }
  return [...notes];
}

function RevenueChart({ facts, current, previous, grain, format }: { facts: Parameters<typeof compute>[1]; current: { from: string; to: string }; previous: { from: string; to: string }; grain: Grain; format: (v: number) => string }) {
  const cur = series("revenue", facts, current, grain);
  const prev = series("revenue", facts, previous, grain);
  const total = compute("revenue", facts, current).value;
  return (
    <Section
      card
      title={`Revenue by ${grain}`}
      description={total !== null && total !== 0 ? `${format(total)} in this period.` : undefined}
      actions={
        <ChartLegend
          items={[
            { label: "This period", colour: CHART.line },
            { label: "Period before", colour: CHART.comparison, kind: "dashed" },
          ]}
        />
      }
    >
      <LineChart
        periods={cur.map((p) => p.period)}
        values={cur.map((p) => p.value)}
        previous={prev.slice(-cur.length).map((p) => p.value)}
        format={format}
        integer
        grain={grain === "week" ? "week" : grain === "month" ? "month" : "day"}
        label="Revenue over time, this period against the one before"
        empty="No sales in this period yet."
      />
    </Section>
  );
}

function ProductTable<R>({ title, empty, rows, columns }: { title: string; empty: string; rows: R[]; columns: Column<R>[] }) {
  return (
    <Section title={title}>
      <DataTable caption={title} rows={rows} rowKey={(r) => String((r as { title?: string }).title ?? JSON.stringify(r))} columns={columns} empty={<p className="px-4 py-6 text-center text-ui text-fg-2">{empty}</p>} />
    </Section>
  );
}

function Insights({ name, s }: { name: string; s: CommerceSettings }) {
  const i = s.insights!;
  const cur = i.currency ?? s.currency ?? null;
  const pct = (v: number | null) => (v === null ? null : `${Math.round(v * 100)}%`);
  const days = s.insightsWindow ? Math.round((Date.parse(s.insightsWindow.to) - Date.parse(s.insightsWindow.from)) / 86_400_000) + 1 : 90;
  const facts = [
    { label: "Average order", value: i.aov === null ? null : formatMoney(i.aov, cur) },
    { label: "Repeat buyers", value: pct(i.repeatRate) },
    ...(s.sync?.repeatCustomers != null ? [{ label: "Customers with 2 or more orders", value: pct(s.sync.repeatCustomers) }] : []),
  ];
  const num = (v: string | null) => (v === null ? null : <span className="tnum">{v}</span>);
  return (
    <Section title={`${name} products`} description={`Last ${days} days, as of the last sync.`}>
      <StatGrid count={facts.length}>
        {facts.map((f) => <Stat key={f.label} label={f.label} value={f.value ?? "-"} />)}
      </StatGrid>
      <div className="grid gap-section lg:grid-cols-2">
        <ProductTable
          title="Top products"
          empty="No sales in this window."
          rows={i.bestSellers}
          columns={[
            { key: "p", header: "Product", cell: (p) => <span className="line-clamp-2">{p.title}</span> },
            { key: "u", header: "Units", align: "right", priority: 2, cell: (p) => num(p.units.toLocaleString("en-GB")) },
            { key: "r", header: "Revenue", align: "right", cell: (p) => num(formatMoney(p.revenue, cur)) },
            { key: "m", header: "Margin", align: "right", cell: (p) => num(pct(p.margin)) },
          ]}
        />
        <ProductTable
          title="Lowest margins"
          empty="No sales in this window."
          rows={i.marginByProduct}
          columns={[
            { key: "p", header: "Product", cell: (p) => <span className="line-clamp-2">{p.title}</span> },
            { key: "r", header: "Revenue", align: "right", priority: 2, cell: (p) => num(formatMoney(p.revenue, cur)) },
            { key: "g", header: "Gross profit", align: "right", cell: (p) => num(p.grossProfit === null ? null : formatMoney(p.grossProfit, cur)) },
            { key: "m", header: "Margin", align: "right", cell: (p) => num(pct(p.marginPct)) },
          ]}
        />
        <ProductTable
          title="Bought together"
          empty="No two products were bought together in 3 or more orders yet."
          rows={i.boughtTogether}
          columns={[
            { key: "p", header: "Pair", cell: (p) => <span className="line-clamp-2">{p.titleA} and {p.titleB}</span> },
            { key: "o", header: "Orders", align: "right", cell: (p) => num(String(p.orders)) },
            {
              key: "l",
              header: (
                <span className="inline-flex items-center gap-1">
                  Lift <InfoTip label="What lift means">How much more often the two sell together than chance would suggest.</InfoTip>
                </span>
              ),
              align: "right",
              cell: (p) => num(`${p.lift.toFixed(1)}x`),
            },
          ]}
        />
        <ProductTable
          title="Slow movers"
          empty="Every active product sold in the last 30 days."
          rows={i.slowMovers}
          columns={[
            { key: "p", header: "Product", cell: (p) => <span className="line-clamp-2">{p.title}</span> },
            { key: "d", header: "Days since sale", align: "right", cell: (p) => (p.daysSinceLastSale === null ? "Never sold" : num(String(p.daysSinceLastSale))) },
            { key: "s", header: "Stock", align: "right", priority: 2, cell: (p) => num(p.inventory === null ? null : p.inventory.toLocaleString("en-GB")) },
          ]}
        />
        <ProductTable
          title="Refund rate"
          empty="No refunds in this window."
          rows={i.refundsByProduct}
          columns={[
            { key: "p", header: "Product", cell: (p) => <span className="line-clamp-2">{p.title}</span> },
            {
              key: "r",
              header: (
                <span className="inline-flex items-center gap-1">
                  Orders refunded <InfoTip label="How refunds count">Refunds are per order, so a refund counts against every product in it.</InfoTip>
                </span>
              ),
              align: "right",
              cell: (p) => num(pct(p.refundRate)),
            },
          ]}
        />
        {i.notes.length ? (
          <Section card title="Notes">
            <ul className="flex list-disc flex-col gap-1 pl-4 text-meta text-fg-2">{i.notes.map((n) => <li key={n}>{n}</li>)}</ul>
          </Section>
        ) : null}
      </div>
    </Section>
  );
}
