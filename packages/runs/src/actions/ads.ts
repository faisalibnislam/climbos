// Ads actions: a monthly spend cap the owner sets, the guard's alerts, and a
// brief for the limits climbOS can't set itself.
//
// set_ad_spend_cap applies its own rules: the workspace owner sets or raises
// the cap; an editor may only lower it. A cap only limits spending, so it
// needs no approval. Launches and budget rises still go through Approvals
// (request_ad_campaign_launch, request_ad_budget_change), and the ads_guard
// task pauses climbOS campaigns that could pass the cap.

import { z } from "zod";
import { SECONDS } from "../limits";
import { oneOf } from "../schemas";
import type { FixBrief } from "../types";
import { defineAction, joined, plural } from "./define";

export const AD_CURRENCIES = ["USD", "GBP", "EUR", "CAD", "AUD", "NZD"] as const;
export type AdCurrency = (typeof AD_CURRENCIES)[number];

/** Whole minor units (cents) at most this (the database's own limit). */
export const MAX_CAP_MINOR = 2_000_000_000;

/** A budget in minor units, or null when the owner hasn't set one. */
export const budgetMinor = () =>
  z.unknown().optional().transform((v): number | null => {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v.replace(/[, ]/g, "")) : NaN;
    if (!Number.isFinite(n) || n < 100) return null;
    return Math.min(MAX_CAP_MINOR, Math.round(n));
  });

/** "$1,250.00". */
export function money(minor: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: 2 }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
}

/** A cap to suggest while testing: about the last 30 days' spend, rounded up to a round number, never more than an existing cap. */
export function suggestCap(last30Minor: number, existing: number | null): number {
  const base = last30Minor > 0 ? last30Minor : 30_000;
  const step = base >= 500_000 ? 50_000 : base >= 100_000 ? 10_000 : 5_000;
  const rounded = Math.ceil(base / step) * step;
  return existing ? Math.min(existing, rounded) : rounded;
}

export const setCap = defineAction({
  key: "ads.set_cap",
  title: "Set the workspace's monthly ad spend cap (an Owner or Admin sets or raises it; Members may only lower it)",
  params: z.object({ cap: budgetMinor(), currency: oneOf(AD_CURRENCIES, "USD") }),
  estimate: (p) => ({
    credits: 0,
    aiCredits: 0,
    seconds: SECONDS.write,
    text: p.cap ? `Set your monthly ad cap to ${money(p.cap, p.currency)}: climbOS pauses its campaigns before they pass it` : "Set your monthly ad cap (you choose the amount)",
  }),
  async run(p, ctx) {
    if (!p.cap) throw new Error("Set the monthly cap first.");
    const before = await ctx.services.ads.overview();
    const inCurrency = before.accounts.filter((a) => a.currency === p.currency);
    const other = before.accounts.filter((a) => a.currency !== p.currency);
    const { previous } = await ctx.services.ads.setCap(p.cap, p.currency);
    await ctx.record({
      kind: "ad_spend_cap",
      ref: ctx.run.workspaceId,
      label: `Monthly ad cap: ${money(p.cap, p.currency)}`,
      link: "ads",
      undo: { previous: previous?.minor ?? null, previous_currency: previous?.currency ?? null, set: p.cap, currency: p.currency },
    });
    const spent = inCurrency.reduce((n, a) => n + a.monthSpentMinor, 0);
    const daily = before.live.dailyMinor[p.currency] ?? 0;
    const notes = [
      previous ? `It was ${money(previous.minor, previous.currency)}.` : "There was no cap before, so no climbOS campaign could launch.",
      inCurrency.length ? `Spent so far this month: ${money(spent, p.currency)}.` : "",
      spent >= p.cap ? "That's already at the cap, so the guard pauses climbOS campaigns until next month." : "",
      before.live.count ? `${plural(before.live.count, "live campaign spends", "live campaigns spend")} up to ${money(daily, p.currency)} a day.` : "",
      other.length ? `${joined(other.map((a) => a.name))} ${other.length === 1 ? "bills" : "bill"} in another currency, so ${other.length === 1 ? "it" : "they"} can't launch under this cap.` : "",
      before.spendUnknown ? `Spend couldn't be read lately (${before.spendUnknown}), so new launches wait until it can.` : "",
    ].filter(Boolean);
    return { output: { cap: p.cap, currency: p.currency, previous }, summary: `Set your monthly ad cap to ${money(p.cap, p.currency)}. ${notes.join(" ")}`.trim() };
  },
});

export const alerts = defineAction({
  key: "ads.alerts",
  title: "Turn on the ad guard's alerts (email and push) for the person running this",
  params: z.object({ on: oneOf(["on", "off"] as const, "on") }),
  estimate: (p) => ({ credits: 0, aiCredits: 0, seconds: SECONDS.write, text: p.on === "on" ? "Tell you by email and push when the guard pauses an ad or spend can't be checked" : "Leave your ad alerts as they are" }),
  async run(p, ctx) {
    if (p.on !== "on") return { output: { changed: false }, summary: "Left your ad alerts as they are." };
    const now = await ctx.services.ads.alerts();
    if (now.email && now.push) return { output: { changed: false }, summary: "Your ad alerts were already on: the guard checks every 10 minutes and tells you when it pauses an ad." };
    await ctx.services.ads.setAlerts({ email: true, push: true });
    await ctx.record({ kind: "notification_pref", ref: ctx.run.startedBy, label: "Ad alerts: email and push on", link: "settings", undo: { category: "ads", email: now.email, push: now.push, user: ctx.run.startedBy } });
    return { output: { changed: true }, summary: "Turned on your ad alerts by email and push: the guard checks every 10 minutes and tells you when it pauses an ad." };
  },
});

/** What climbOS's guard can't do: limits inside the ad platforms themselves, for whoever manages the accounts. */
export function platformBrief(platforms: readonly ("meta" | "google")[], cap: number, currency: string): FixBrief | null {
  const items: FixBrief["items"] = [];
  if (platforms.includes("meta")) {
    items.push({
      what: `Set an account spending limit of ${money(cap, currency)} or less`,
      where: "Meta Ads Manager: Billing and payments, Payment settings, Account spending limit",
      why: "climbOS pauses only the campaigns it launched. This limit stops every campaign in the account, including ones made in Meta directly.",
    });
  }
  if (platforms.includes("google")) {
    items.push({
      what: "Keep each campaign's daily budget at what you're happy to spend while testing",
      where: "Google Ads: Campaigns, Budget column",
      why: "Most Google Ads accounts have no account-wide limit. climbOS counts all of the account's spend against your cap, but only pauses its own campaigns.",
    });
  }
  return items.length ? { kind: "fix", title: "Limits to set in your ad accounts", summary: "climbOS can't change settings outside its own campaigns. Whoever manages your ad accounts can set these in a few minutes.", items } : null;
}

export const platformLimits = defineAction({
  key: "ads.platform_limits",
  title: "A brief for the limits to set inside the ad accounts themselves",
  params: z.object({}),
  estimate: () => ({ credits: 0, aiCredits: 0, seconds: SECONDS.write, text: "Write the limits to set inside Meta and Google too, for whoever manages them" }),
  async run(_p, ctx) {
    const o = await ctx.services.ads.overview();
    const platforms = [...new Set(o.accounts.map((a) => a.platform))];
    if (!o.cap || !platforms.length) return { output: { briefs: 0 }, summary: o.accounts.length ? "No cap to match." : "No ad account in Ads yet: pick yours under Ads, Accounts after connecting." };
    const brief = platformBrief(platforms, o.cap.minor, o.cap.currency);
    if (!brief) return { output: { briefs: 0 }, summary: "Nothing to set outside climbOS." };
    await ctx.record({ kind: "fix_brief", ref: ctx.run.id, label: brief.title });
    return { output: { briefs: 1 }, summary: `Wrote what to set in ${joined(platforms.map((x) => (x === "meta" ? "Meta" : "Google Ads")))} as well.`, briefs: [brief] };
  },
});

export const adsActions = [setCap, alerts, platformLimits];
