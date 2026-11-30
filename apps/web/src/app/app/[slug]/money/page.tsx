import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { notFound } from "next/navigation";
import { compare, compute, ltvWindow, METRIC_PACKS, METRICS, series, type BusinessModel, type Grain } from "@climbos/metrics";
import { ButtonLink, Card, EmptyState, Eyebrow, Pill, Tooltip } from "@/components/ui";
import { IconArrowRight, IconCoins } from "@/components/icons";
import { LineChart } from "@/components/charts";
import { createClient } from "@/lib/supabase/server";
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
import { PageHeader, PageSkeleton } from "../page-header";
import { SyncControls } from "./connect-form";
import { ConnectSources } from "./connect-sources";
import { commerceAvailability } from "@/lib/commerce-connect";
import { StoreComingSoon } from "@/components/store-coming-soon";
import { formatDateTime } from "@/lib/format";
import { needsText, plainNote } from "./plain-words";

export const metadata: Metadata = { title: "Money" };
// A first sync of a large store pulls up to a year of orders.
export const maxDuration = 300;

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ period?: string; connected?: string; error?: string; provider?: string }> };

const CONNECT_ERRORS: Record<string, string> = {
  expired: "The approval took too long or was opened twice. Try again.",
  cancelled: "Connecting was cancelled.",
  permission: "Only owners and editors can connect sources.",
  unavailable: "That connection isn't available right now. Try again later.",
  "shopify-address": "Use your store's myshopify.com address, like yourstore.myshopify.com.",
  "woo-address": "Enter your store's address, like yourstore.com. It must open over https.",
  "woo-no-keys": "Your store approved climbOS but didn't hand over access. Try again; if it keeps happening, check the store can reach climbos.app.",
  failed: "We couldn't finish connecting. Try again.",
};

export default function Money(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton />}>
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
  const [{ data: conns }, { data: profile }, rawFacts] = await Promise.all([
    supabase.from("connections").select("id, provider, account_label, settings, status, last_synced_at, last_error").eq("workspace_id", ws.id).order("created_at"),
    supabase.from("business_profiles").select("business_model").eq("workspace_id", ws.id).maybeSingle(),
    loadFacts(supabase, ws.id, since, { until: to, long: { since: longSince, metrics: LTV_METRICS } }),
  ]);
  const commerce = (conns ?? []).filter((c) => isCommerceProvider(c.provider));
  const available = commerceAvailability();
  const storeReady = available.shopify || available.woocommerce || available.stripe;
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

  return (
    <>
      <PageHeader
        title="Money"
        subtitle="Sales, margins and products from your store or payments, read-only."
        actions={
          <nav aria-label="Period" className="flex gap-0.5 rounded-md border border-line-2 bg-surface-2 p-0.5">
            {PERIODS.map((p) => (
              <Link
                key={p}
                href={`/app/${slug}/money?period=${p}`}
                aria-current={p === period ? "page" : undefined}
                className={`flex h-7 items-center rounded-[5px] px-2.5 text-[13px] font-medium ${p === period ? "bg-surface text-fg shadow-xs" : "text-fg-2 hover:bg-hover hover:text-fg"}`}
              >
                {p === 365 ? "12 months" : `${p} days`}
              </Link>
            ))}
          </nav>
        }
      />
      <div className="flex flex-col gap-6 p-6">
        {connectError ? <p role="alert" className="rounded-md bg-red-soft px-3 py-2 text-[13px] text-red">{connectError}</p> : null}
        {justConnected ? <p className="rounded-md bg-lime-soft px-3 py-2 text-[13px] text-sage">{justConnected} connected. Now sync the last 12 months.</p> : null}
        {!storeReady && !commerce.length ? (
          <StoreComingSoon />
        ) : (
          <Card className="flex flex-col divide-y divide-line">
            {commerce.map((c) => {
              const s = c.settings as CommerceSettings;
              return (
                <div key={c.id} className="flex flex-wrap items-center gap-4 p-4">
                  <span className="grid size-9 place-items-center rounded-md border border-line bg-surface-2"><IconCoins /></span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium">{PROVIDER_LABELS[c.provider as keyof typeof PROVIDER_LABELS]} · {c.account_label}</p>
                    <p className="text-xs text-fg-3">
                      {s.sync
                        ? `Synced ${formatDateTime(s.sync.at)} · ${s.sync.orders.toLocaleString("en-GB")} orders, ${s.sync.products.toLocaleString("en-GB")} products, ${s.sync.customers.toLocaleString("en-GB")} customers${s.currency ? ` · ${s.currency}` : ""}`
                        : "Not synced yet"}
                    </p>
                    {c.status !== "connected" && c.last_error ? <p className="mt-1 text-xs text-red">{c.last_error}</p> : null}
                  </div>
                  <Pill tone={c.status === "connected" ? "good" : "bad"}>{c.status === "connected" ? "Connected" : "Needs attention"}</Pill>
                  {canEdit ? <SyncControls slug={slug} id={c.id} canSync={c.status !== "revoked"} /> : null}
                </div>
              );
            })}
            <div className="p-4">
              {canEdit ? (
                <ConnectSources slug={slug} available={available} />
              ) : (
                <p className="text-xs text-fg-3">{commerce.length ? "Only owners and editors can connect or sync sources." : "No store or Stripe account is connected yet. Ask an owner or editor to connect one."}</p>
              )}
            </div>
          </Card>
        )}

        {!facts.length ? (
          !storeReady && !commerce.length ? null : (
            <EmptyState
              icon={<IconCoins />}
              title="No money numbers yet"
              body="Connect your store or payments above, then sync. climbOS reads the last 12 months of orders, products and customers and never changes anything."
            />
          )
        ) : (
          <>
            <section className="flex flex-col gap-3">
              <Eyebrow>{labelFor(model, true)} numbers · last {period === 365 ? "12 months" : `${period} days`} vs the {period === 365 ? "12 months" : `${period} days`} before</Eyebrow>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {pack.map((id) => {
                  const def = METRICS[id];
                  const res = compute(id, facts, current);
                  const cmp = compare(id, facts, current, previous);
                  return (
                    <Card key={id} interactive className="flex flex-col gap-2 p-4">
                      <div className="flex items-center justify-between gap-2">
                        <Tooltip content={def.description}>
                          <span className="text-xs text-fg-3">{def.label}</span>
                        </Tooltip>
                        {cmp.change !== null ? <Pill tone={cmp.better === null ? "neutral" : cmp.better ? "good" : "bad"}>{formatChange(cmp.change)}</Pill> : null}
                      </div>
                      <span className={`figure text-[26px] leading-none ${res.value === null ? "text-fg-3" : ""}`}>{formatValue(res.value, def.unit, currency, true)}</span>
                      {res.value === null ? (
                        <p className="text-xs text-fg-3">{needsText(res.missing)}</p>
                      ) : firstNote(res.notes) ? (
                        <p className="text-xs text-fg-3">{firstNote(res.notes)}</p>
                      ) : cmp.previous !== null ? (
                        <p className="text-xs text-fg-3">Was {formatValue(cmp.previous, def.unit, currency, true)}</p>
                      ) : null}
                    </Card>
                  );
                })}
              </div>
            </section>

            <RevenueChart facts={facts} current={current} previous={previous} grain={GRAIN[period]} format={fmt} />

            {commerce.map((c) => {
              const s = c.settings as CommerceSettings;
              return s.insights ? <Insights key={c.id} name={PROVIDER_LABELS[c.provider as keyof typeof PROVIDER_LABELS]} s={s} /> : null;
            })}

            <Card className="flex flex-col gap-2 p-4">
              <h2 className="text-[13px] font-medium">How these numbers are worked out</h2>
              <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-fg-2">
                {[...honesty, ...packNotes(pack, facts, current)].map((n) => <li key={n}>{n}</li>)}
              </ul>
            </Card>

            <Card interactive className="flex items-center justify-between gap-3 p-4">
              <div>
                <p className="text-[13px] font-medium">Where is this heading?</p>
                <p className="text-xs text-fg-3">Forecast revenue, orders or visits, and try what-if scenarios.</p>
              </div>
              <ButtonLink href={`/app/${slug}/forecast`} variant="secondary">Forecast <IconArrowRight /></ButtonLink>
            </Card>
          </>
        )}
      </div>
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

const firstNote = (notes: string[]) => notes.map(plainNote).find((n): n is string => !!n) ?? null;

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
  if (!cur.some((p) => p.value !== null)) return null;
  const total = compute("revenue", facts, current).value;
  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[13px] font-medium">Revenue by {grain}</h2>
        <span className="flex items-center gap-3 text-xs text-fg-3">
          <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded bg-leaf" />This period{total !== null ? ` · ${format(total)}` : ""}</span>
          <span className="flex items-center gap-1.5"><span className="w-4 border-t border-dashed border-fg-3" />Period before</span>
        </span>
      </div>
      <LineChart
        periods={cur.map((p) => p.period)}
        values={cur.map((p) => p.value ?? 0)}
        previous={prev.slice(-cur.length).map((p) => p.value)}
        format={format}
        label="Revenue over time"
      />
    </Card>
  );
}

function Table({ title, empty, head, rows }: { title: string; empty: string; head: string[]; rows: ReactNode[][] }) {
  return (
    <Card className="flex flex-col p-4">
      <h3 className="mb-2 text-[13px] font-medium">{title}</h3>
      {rows.length ? (
        <table className="w-full text-left text-xs">
          <thead className="text-fg-3">
            <tr>{head.map((h, i) => <th key={h} className={`pb-1.5 font-normal ${i ? "text-right" : ""}`}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-t border-line hover:bg-hover">
                {r.map((c, j) => <td key={j} className={`py-1.5 ${j ? "figure text-right" : "max-w-56 truncate pr-2"}`}>{c}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-xs text-fg-3">{empty}</p>
      )}
    </Card>
  );
}

function Insights({ name, s }: { name: string; s: CommerceSettings }) {
  const i = s.insights!;
  const cur = i.currency ?? s.currency ?? null;
  const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);
  const days = s.insightsWindow ? Math.round((Date.parse(s.insightsWindow.to) - Date.parse(s.insightsWindow.from)) / 86_400_000) + 1 : 90;
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Eyebrow>{name} products · last {days} days, as of the last sync</Eyebrow>
        <span className="flex gap-3 text-xs text-fg-3">
          <span>Average order <span className="figure text-fg">{i.aov === null ? "—" : formatMoney(i.aov, cur)}</span></span>
          <span>Repeat buyers <span className="figure text-fg">{pct(i.repeatRate)}</span></span>
          {s.sync?.repeatCustomers != null ? <span>Customers with 2+ orders <span className="figure text-fg">{pct(s.sync.repeatCustomers)}</span></span> : null}
        </span>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <Table
          title="Top products"
          empty="No sales in this window."
          head={["Product", "Units", "Revenue", "Margin"]}
          rows={i.bestSellers.map((p) => [p.title, p.units.toLocaleString("en-GB"), formatMoney(p.revenue, cur), pct(p.margin)])}
        />
        <Table
          title="Lowest margins"
          empty="No sales in this window."
          head={["Product", "Revenue", "Gross profit", "Margin"]}
          rows={i.marginByProduct.map((p) => [p.title, formatMoney(p.revenue, cur), p.grossProfit === null ? "—" : formatMoney(p.grossProfit, cur), pct(p.marginPct)])}
        />
        <Table
          title="Bought together"
          empty="No pair of products was bought together in 3 or more orders yet."
          head={["Pair", "Orders", "Lift"]}
          rows={i.boughtTogether.map((p) => [`${p.titleA} + ${p.titleB}`, String(p.orders), `${p.lift.toFixed(1)}x`])}
        />
        <Table
          title="Slow movers"
          empty="Every active product sold in the last 30 days."
          head={["Product", "Days since sale", "Stock"]}
          rows={i.slowMovers.map((p) => [p.title, p.daysSinceLastSale === null ? "Never sold" : String(p.daysSinceLastSale), p.inventory === null ? "—" : p.inventory.toLocaleString("en-GB")])}
        />
        <Table
          title="Refund rate"
          empty="No refunds in this window."
          head={["Product", "Orders refunded"]}
          rows={i.refundsByProduct.map((p) => [p.title, pct(p.refundRate)])}
        />
        {i.notes.length ? (
          <Card className="flex flex-col gap-2 p-4">
            <h3 className="text-[13px] font-medium">Notes</h3>
            <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-fg-2">{i.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            <p className="text-xs text-fg-3">Lift shows how much more often two products sell together than chance would suggest. Refunds are per order, so a refund counts against every product in it.</p>
          </Card>
        ) : null}
      </div>
    </section>
  );
}
