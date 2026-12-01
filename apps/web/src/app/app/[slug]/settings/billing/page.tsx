import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Card } from "@/components/ui";
import { polarConfigured, productMap } from "@/lib/polar";
import {
  PLANS,
  TOPUP_PACKS,
  formatCredits,
  formatUsd,
  planById,
} from "@/lib/plans";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { BILLING_HIDDEN } from "@/lib/billing-hidden";
import { SettingsHeader, SettingsSkeleton, Tag } from "../section";
import { CheckoutButton, PortalButton } from "./billing-buttons";

export const metadata: Metadata = { title: "Billing" };

type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default function Billing(props: Props) {
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <BillingContent {...props} />
    </Suspense>
  );
}

const statusLabel: Record<
  string,
  { label: string; tone: "good" | "warn" | "bad" | "neutral" | "info" }
> = {
  active: { label: "Active", tone: "good" },
  trialing: { label: "Trial", tone: "info" },
  past_due: { label: "Payment overdue", tone: "warn" },
  unpaid: { label: "Unpaid", tone: "bad" },
  incomplete: { label: "Waiting for payment", tone: "warn" },
  incomplete_expired: { label: "Expired", tone: "neutral" },
  canceled: { label: "Cancelled", tone: "neutral" },
};

function reasonLabel(reason: string): string {
  switch (reason) {
    case "plan.monthly":
      return "Monthly plan credits";
    case "topup":
      return "Credit top-up";
    case "admin.grant":
      return "Added by climbOS support";
    case "admin.remove":
      return "Removed by climbOS support";
    default:
      return reason
        .replace(/[._]/g, " ")
        .replace(/^\w/, (c) => c.toUpperCase());
  }
}

const day = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      })
    : null;

async function BillingContent({ params, searchParams }: Props) {
  // The Mac app has no billing (lib/billing-hidden.ts): the page isn't there.
  if (BILLING_HIDDEN) notFound();
  const { slug } = await params;
  const sp = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();

  const [wsRow, subRow, balanceRes, ledgerRes, customerRow, products] =
    await Promise.all([
      supabase
        .from("workspaces")
        .select("plan, plan_free_until")
        .eq("id", ws.id)
        .maybeSingle(),
      supabase
        .from("subscriptions")
        .select(
          "plan, status, current_period_end, cancel_at_period_end, cancel_at, ended_at",
        )
        .eq("workspace_id", ws.id)
        .order("current_period_start", { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle(),
      supabase.rpc("credit_balance", { ws: ws.id }),
      supabase
        .from("credit_ledger")
        .select("id, delta, reason, created_at")
        .eq("workspace_id", ws.id)
        .order("id", { ascending: false })
        .limit(20),
      supabase
        .from("billing_customers")
        .select("polar_customer_id")
        .eq("workspace_id", ws.id)
        .maybeSingle(),
      productMap(),
    ]);

  const planId = (wsRow.data?.plan as string | undefined) ?? ws.plan;
  const plan = planById(planId);
  const freeUntil =
    (wsRow.data?.plan_free_until as string | null | undefined) ?? null;
  const sub = subRow.data as {
    plan: string;
    status: string;
    current_period_end: string | null;
    cancel_at_period_end: boolean;
    cancel_at: string | null;
    ended_at: string | null;
  } | null;
  const balance = Number(balanceRes.data ?? 0);
  const ledger = (ledgerRes.data ?? []) as {
    id: number;
    delta: number;
    reason: string;
    created_at: string;
  }[];
  const isOwner = ws.role === "owner";
  const configured = polarConfigured();
  const canAct = isOwner && configured;
  const liveSub =
    sub &&
    !sub.ended_at &&
    ["active", "trialing", "past_due", "unpaid", "incomplete"].includes(
      sub.status,
    );
  const status = sub ? statusLabel[sub.status] : undefined;

  return (
    <>
      <SettingsHeader
        title="Billing & credits"
        subtitle="Your plan, your credits and how you pay."
      />
      <div className="flex flex-col gap-6 p-6">
        {sp.checkout === "done" ? (
          <p
            role="status"
            className="rounded-md bg-lime-soft px-3 py-2 text-[13px] text-sage"
          >
            Thanks, your payment went through. Your plan and credits update here
            within a minute.
          </p>
        ) : null}
        {!configured ? (
          <p className="rounded-md bg-hover px-3 py-2 text-[13px] text-fg-2">
            The climbOS team sets your plan and credits for now. Need more
            credits or a different plan? Ask us and we&apos;ll change it.
          </p>
        ) : null}
        {!isOwner && configured ? (
          <p className="text-[13px] text-fg-2">
            Only workspace owners can change the plan or buy credits.
          </p>
        ) : null}

        <div className="grid gap-4 md:grid-cols-2">
          <Card className="flex flex-col gap-3 p-4">
            <p className="text-xs font-medium text-fg-2">Current plan</p>
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xl tracking-tight">{plan?.name ?? planId}</p>
              {status && liveSub ? (
                <Tag tone={status.tone}>{status.label}</Tag>
              ) : null}
            </div>
            <p className="text-[13px] text-fg-2">
              {plan
                ? `${formatCredits(plan.monthlyCredits)} credits included each month.`
                : null}
              {liveSub && sub?.cancel_at_period_end
                ? ` Cancelled: stays on ${plan?.name ?? sub.plan} until ${day(sub.cancel_at ?? sub.current_period_end)}.`
                : liveSub && sub?.current_period_end
                  ? ` Renews ${day(sub.current_period_end)}.`
                  : null}
              {!liveSub && freeUntil && new Date(freeUntil) > new Date()
                ? ` Free until ${day(freeUntil)}.`
                : null}
            </p>
            {isOwner && (customerRow.data || liveSub) ? (
              <div>
                <PortalButton slug={slug} disabled={!canAct} />
              </div>
            ) : null}
          </Card>
          <Card className="flex flex-col gap-3 p-4">
            <p className="text-xs font-medium text-fg-2">Credits</p>
            <p className="text-xl tabular-nums tracking-tight">
              {formatCredits(balance)}
            </p>
            <p className="text-[13px] text-fg-2">
              Credits pay for AI work and paid data, such as keyword data and
              verified emails. Unused credits carry over.
            </p>
          </Card>
        </div>

        {configured ? (
          <>
            <section className="flex flex-col gap-3">
              <h2 className="text-[15px]">Plans</h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {PLANS.filter((p) => p.id !== "free").map((p) => {
                  const current = p.id === planId;
                  const available = Boolean(
                    products.plans[p.id as keyof typeof products.plans],
                  );
                  return (
                    <Card
                      key={p.id}
                      className={`flex flex-col gap-3 p-4 ${current ? "border-leaf" : ""}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[13px] font-medium">{p.name}</p>
                        {current ? <Tag tone="good">Current</Tag> : null}
                      </div>
                      <p className="text-lg tabular-nums">
                        {formatUsd(p.priceUsd)}
                        <span className="text-xs text-fg-2"> a month</span>
                      </p>
                      <p className="text-xs text-fg-2">
                        {formatCredits(p.monthlyCredits)} credits a month
                      </p>
                      {isOwner && !current ? (
                        liveSub ? (
                          <p className="mt-auto text-xs text-fg-2">
                            Switch plans from Manage subscription.
                          </p>
                        ) : (
                          <div className="mt-auto">
                            <CheckoutButton
                              slug={slug}
                              kind="plan"
                              item={p.id}
                              disabled={!canAct || !available}
                            >
                              {available || !configured
                                ? `Choose ${p.name}`
                                : "Not available yet"}
                            </CheckoutButton>
                          </div>
                        )
                      ) : null}
                    </Card>
                  );
                })}
              </div>
            </section>

            <section className="flex flex-col gap-3">
              <h2 className="text-[15px]">Top up credits</h2>
              <div className="grid gap-3 sm:grid-cols-3">
                {TOPUP_PACKS.map((pack) => {
                  const available = Boolean(products.topups[pack.id]);
                  return (
                    <Card key={pack.id} className="flex flex-col gap-3 p-4">
                      <p className="text-[13px] font-medium">{pack.name}</p>
                      <p className="text-lg tabular-nums">
                        {formatUsd(pack.priceUsd)}
                      </p>
                      {isOwner ? (
                        <CheckoutButton
                          slug={slug}
                          kind="pack"
                          item={pack.id}
                          variant="secondary"
                          disabled={!canAct || !available}
                        >
                          {available || !configured
                            ? "Buy"
                            : "Not available yet"}
                        </CheckoutButton>
                      ) : null}
                    </Card>
                  );
                })}
              </div>
              <p className="text-xs text-fg-2">
                Prices are placeholders while we finalise them, and may change
                before launch. Any sales tax or VAT is added at checkout.
              </p>
            </section>
          </>
        ) : null}

        <section className="flex flex-col gap-3">
          <h2 className="text-[15px]">Recent credit activity</h2>
          <Card className="overflow-hidden">
            {ledger.length === 0 ? (
              <p className="px-4 py-6 text-[13px] text-fg-2">
                No credit activity yet.
              </p>
            ) : (
              <ul>
                {ledger.map((row) => (
                  <li
                    key={row.id}
                    className="flex items-center gap-3 border-b border-line px-4 py-2.5 last:border-0 hover:bg-hover"
                  >
                    <p className="min-w-0 flex-1 truncate text-[13px]">
                      {reasonLabel(row.reason)}
                    </p>
                    <p className="text-xs text-fg-2">{day(row.created_at)}</p>
                    <p
                      className={`w-20 text-right text-[13px] tabular-nums ${row.delta > 0 ? "text-sage" : "text-fg-2"}`}
                    >
                      {row.delta > 0 ? "+" : "−"}
                      {formatCredits(Math.abs(row.delta))}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>
      </div>
    </>
  );
}
