// Plans and credit packs: the one place their names, prices and credits live.
// The public pricing page and the billing page both read this module.
//
// PRICES AND CREDITS ARE PLACEHOLDERS until the owner sets them (docs/Plan.md,
// open question 2). The monthly credits must match the platform setting
// `monthly_credits` (seeded by supabase/migrations/20261129170000_billing.sql,
// editable in the admin console); src/lib/plans.test.ts checks the seed.
//
// Polar product ids come from the environment (see .env.example), never from
// the browser. This module is safe on the client: it has no secrets.

export type PlanId = "free" | "starter" | "growth" | "pro" | "agency";
export type PaidPlanId = Exclude<PlanId, "free">;

export type Plan = {
  id: PlanId;
  name: string;
  /** Placeholder monthly price in US dollars. */
  priceUsd: number;
  monthlyCredits: number;
  blurb: string;
  features: string[];
};

export const PLANS: Plan[] = [
  {
    id: "free",
    name: "Free",
    priceUsd: 0,
    monthlyCredits: 0,
    blurb: "Try the growth plan and the tools that need no paid data.",
    features: ["Every tool that needs no paid data", "Your growth plan and audit"],
  },
  {
    id: "starter",
    name: "Starter",
    priceUsd: 29,
    monthlyCredits: 1000,
    blurb: "For a business getting its marketing going.",
    features: ["AI included, paid with credits", "Top up credits any time"],
  },
  {
    id: "growth",
    name: "Growth",
    priceUsd: 79,
    monthlyCredits: 3000,
    blurb: "For a business growing every week.",
    features: ["Everything in Starter", "Three times the credits"],
  },
  {
    id: "pro",
    name: "Pro",
    priceUsd: 199,
    monthlyCredits: 10000,
    blurb: "For teams running several channels at once.",
    features: ["Everything in Growth", "Ten times the credits of Starter"],
  },
  {
    id: "agency",
    name: "Agency",
    priceUsd: 499,
    monthlyCredits: 30000,
    blurb: "For agencies working for many clients.",
    features: ["Everything in Pro", "The most credits each month"],
  },
];

export type TopupPack = { id: string; name: string; credits: number; priceUsd: number };

export const TOPUP_PACKS: TopupPack[] = [
  { id: "credits_1000", name: "1,000 credits", credits: 1000, priceUsd: 10 },
  { id: "credits_5000", name: "5,000 credits", credits: 5000, priceUsd: 45 },
  { id: "credits_20000", name: "20,000 credits", credits: 20000, priceUsd: 160 },
];

export const PRICES_ARE_PLACEHOLDERS = true;

export function planById(id: string | null | undefined): Plan | undefined {
  return PLANS.find((p) => p.id === id);
}

export function packById(id: string | null | undefined): TopupPack | undefined {
  return TOPUP_PACKS.find((p) => p.id === id);
}

export function isPaidPlan(id: string): id is PaidPlanId {
  return id !== "free" && PLANS.some((p) => p.id === id);
}

/** The monthly_credits platform setting these plans imply. */
export function monthlyCreditsSetting(): Record<PlanId, number> {
  return Object.fromEntries(PLANS.map((p) => [p.id, p.monthlyCredits])) as Record<PlanId, number>;
}

export function formatUsd(n: number): string {
  return n === 0 ? "$0" : `$${n.toLocaleString("en-US")}`;
}

export function formatCredits(n: number): string {
  return n.toLocaleString("en-US");
}
