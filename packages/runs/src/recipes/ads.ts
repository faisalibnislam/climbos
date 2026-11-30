// Recipe for cap-ad-spend-while-testing: the owner sets a monthly cap from
// what their accounts really spend, climbOS's guard alerts are switched on,
// and a brief covers the limits only the ad platforms can set.

import { z } from "zod";
import { AD_CURRENCIES, budgetMinor, money, suggestCap } from "../actions/ads";
import { cleanText, count, oneOf } from "../schemas";
import type { AdsOverview } from "../content-types";
import type { InputSpec } from "../types";
import { defineRecipe } from "./define";

const capParams = z.object({
  /** The owner sets this in the preview (whole cents); never filled in for them. */
  cap: budgetMinor(),
  currency: oneOf(AD_CURRENCIES, "USD"),
  alerts: oneOf(["on", "off"] as const, "on"),
  // What the accounts looked like when planned, for the preview.
  accounts: count(0, 100, 0),
  accountNames: z.unknown().optional().transform((v) => (Array.isArray(v) ? v.map((x) => cleanText(x, 80)).filter(Boolean).slice(0, 5) : [])),
  monthSpent: count(0, 2_000_000_000, 0),
  last30: count(0, 2_000_000_000, 0),
  existing: z.unknown().optional().transform((v) => (typeof v === "number" && v > 0 ? Math.round(v) : null)),
  liveCampaigns: count(0, 1000, 0),
});
export type CapParams = z.output<typeof capParams>;

/** The facts the preview shows, in the cap's currency. */
export function capFacts(o: AdsOverview | null, currency?: string) {
  const accounts = o?.accounts ?? [];
  const cur = (currency ?? o?.cap?.currency ?? accounts[0]?.currency ?? "USD") as (typeof AD_CURRENCIES)[number];
  const same = accounts.filter((a) => a.currency === cur);
  return {
    currency: (AD_CURRENCIES as readonly string[]).includes(cur) ? cur : "USD",
    accounts: accounts.length,
    accountNames: accounts.map((a) => a.name),
    monthSpent: same.reduce((n, a) => n + a.monthSpentMinor, 0),
    last30: same.reduce((n, a) => n + a.last30Minor, 0),
    existing: o?.cap && o.cap.currency === cur ? o.cap.minor : null,
    liveCampaigns: o?.live.count ?? 0,
  };
}

export const capAdSpendWhileTesting = defineRecipe<CapParams>({
  key: "cap-ad-spend-while-testing",
  title: "Set a spending cap before you scale ads",
  params: capParams,
  async defaults({ data }) {
    const o = data.ads ? await data.ads.overview() : null;
    return capParams.parse({ ...capFacts(o), cap: null, alerts: "on" });
  },
  async refresh(p, { data }) {
    const o = data.ads ? await data.ads.overview() : null;
    return { ...p, ...capFacts(o, p.currency), currency: p.currency };
  },
  inputs(p, facts) {
    const suggestion = suggestCap(p.last30, p.existing);
    const seen = [
      p.accounts ? `${p.accountNames.join(", ") || `${p.accounts} accounts`}: ${money(p.monthSpent, p.currency)} spent this month, ${money(p.last30, p.currency)} in the last 30 days.` : "",
      p.existing ? `Your cap now: ${money(p.existing, p.currency)} a month.` : "No cap yet, so no climbOS campaign can launch.",
      `A testing cap of about ${money(suggestion, p.currency)} a month would be a safe start.`,
    ].filter(Boolean);
    const specs: InputSpec[] = [
      {
        key: "cap",
        kind: "budget",
        label: "Monthly ad cap",
        help: `${seen.join(" ")} Only the workspace owner can set or raise it.`,
        currency: p.currency,
        min: 1,
        max: 20_000_000,
        required: true,
      },
      { key: "currency", kind: "choice", label: "Currency", help: "Use the currency your ad account bills in.", options: AD_CURRENCIES.map((c) => ({ value: c, label: c })) },
      {
        key: "alerts",
        kind: "choice",
        label: "Alerts",
        options: [
          { value: "on", label: "Tell me when the guard pauses an ad", detail: "Email and push" },
          { value: "off", label: "Leave my alerts as they are" },
        ],
      },
    ];
    const anyAds = facts.connections.meta_ads === "connected" || facts.connections.google_ads === "connected";
    if (!p.accounts && !anyAds) {
      specs.push({ key: "adAccount", kind: "connection", label: "Connect Meta or Google Ads", help: "climbOS reads what the account spends. It never pays for ads: spend stays on your own account.", providers: ["meta_ads", "google_ads"], required: true });
    }
    return specs;
  },
  steps: (p) => [
    { id: "cap", action: "ads.set_cap", params: { cap: p.cap, currency: p.currency } },
    { id: "alerts", action: "ads.alerts", params: { on: p.alerts } },
    { id: "limits", action: "ads.platform_limits", params: {} },
  ],
});

export const adsRecipes = [capAdSpendWhileTesting];
