// Parity fixtures for the pages and money areas of @climbos/runs (runs-pages.json) and their part of the scenario
// world: testing-pages.ts's landing pages, website, feedback quotes and store, under the seed's `pm` key.

import { actionFor } from "../../../../../packages/runs/src/actions/index";
import { fieldAdvice, siteBrief } from "../../../../../packages/runs/src/actions/pages-briefs";
import { applyChange, isSafeHref, mainHref, pageButtons, parsePrices, parseTiers, puckProblems, quoteName, type PageChange } from "../../../../../packages/runs/src/actions/pages-puck";
import { beforeAfter, bundlePrice, money, orderStats, pairsOf, reaching, suggestThreshold, summarizeStore } from "../../../../../packages/runs/src/actions/money-math";
import { parseParams } from "../../../../../packages/runs/src/engine";
import { recipeFor } from "../../../../../packages/runs/src/recipes/index";
import type { CommerceService, FeedbackQuote, LandingPage, OrderLite, PuckData, SiteAuditSummary, SitePageElements, StoreSummary } from "../../../../../packages/runs/src/types";
import { NOW, RUNS_FUNCTIONS, scenario, type Fake, type ScenarioInput, type Seed } from "./index";

/** Block ids transforms make at random ("Pricing-1a2b3c4d") read the same on both sides. */
const BLOCK_ID = /\b(Hero|Features|Testimonial|Pricing|Faq|CallToAction|Image|Text|Columns|LeadForm|Livoform)-[0-9a-f]{8}\b/g;
export const maskBlockIds = (v: unknown): unknown => JSON.parse(JSON.stringify(v ?? null).replace(BLOCK_ID, "$1-********"));

type PmSeed = {
  landing?: LandingPage[];
  refuse?: Record<string, string>;
  audit?: SiteAuditSummary | null;
  site?: SitePageElements[];
  quotes?: FeedbackQuote[];
  store?: StoreSummary | null;
  orders?: OrderLite[];
  ordersProblem?: string | null;
};

/** Sets f.pm from the seed's `pm`, and reads orders against the scenarios' clock. */
export function seedPages(f: Fake, s: Seed): void {
  const pm = (s.pm ?? {}) as PmSeed;
  for (const p of pm.landing ?? []) f.pm.landing.set(p.id, structuredClone(p));
  for (const [k, v] of Object.entries(pm.refuse ?? {})) f.pm.refuse.set(k, v);
  if (pm.audit !== undefined) f.pm.audit = pm.audit;
  for (const p of pm.site ?? []) f.pm.site.set(p.url, p);
  if (pm.quotes) f.pm.quotes = pm.quotes;
  if (pm.store !== undefined) f.pm.store = pm.store;
  if (pm.orders) f.pm.orders = pm.orders;
  if (pm.ordersProblem !== undefined) f.pm.ordersProblem = pm.ordersProblem;
  const w = f.pm;
  const commerce: CommerceService = {
    store: async () => w.store,
    orders: async (days) => {
      if (!w.store) return { ok: false, reason: "No store is connected." };
      if (w.ordersProblem) return { ok: false, reason: w.ordersProblem };
      const since = NOW - days * 86_400_000;
      return { ok: true, orders: w.orders.filter((o) => Date.parse(o.createdAt) >= since), partial: false };
    },
  };
  f.services.commerce = commerce;
}

export function snapshotPages(f: Fake, out: Record<string, unknown>): void {
  out.pm = {
    landing: [...f.pm.landing.values()],
    drafts: [...f.pm.drafts.entries()].map(([id, d]) => ({ id, pageId: d.pageId, previous: d.previous })),
    approvals: f.pm.approvals,
    inspected: f.pm.inspected,
  };
}

const orError = (fn: () => unknown) => {
  try {
    return fn();
  } catch (e) {
    return { error: (e as Error).message };
  }
};

export const FUNCTIONS: Record<string, (input: never) => unknown> = {
  steps: (i: { playbook: string; params: unknown }) => RUNS_FUNCTIONS.steps!(i as never),
  // Rust writes approval only when it's true (what playbook_runs.estimate stores).
  estimate: (i: { action: string; params: unknown }) => {
    const e = RUNS_FUNCTIONS.estimate!(i as never) as Record<string, unknown>;
    if (e && e.approval === false) delete e.approval;
    return e;
  },
  scenario: async (i: ScenarioInput) => maskBlockIds(await scenario(i)),
  recipeParams: (i: { playbook: string; params: unknown }) => orError(() => parseParams(recipeFor(i.playbook)!, i.params)),
  actionParams: (i: { action: string; params: unknown }) => {
    const r = actionFor(i.action).params.safeParse(i.params);
    return r.success ? r.data : { error: r.error.issues[0]?.message ?? "invalid" };
  },
  puckProblems: (d: unknown) => puckProblems(d),
  applyChange: (i: { data: PuckData; change: PageChange }) => maskBlockIds(applyChange(i.data, i.change)),
  parseTiers: (t: string) => parseTiers(t),
  parsePrices: (t: string) => parsePrices(t),
  isSafeHref: (hs: string[]) => hs.map(isSafeHref),
  mainHref: (d: PuckData) => mainHref(d),
  pageButtons: (d: PuckData) => pageButtons(d),
  quoteName: (xs: (string | null)[]) => xs.map(quoteName),
  siteBrief: (i: { pages: SitePageElements[]; change: PageChange }) => siteBrief(i.pages, i.change),
  fieldAdvice: (i: { field: { name: string; label: string; type: string }; change: PageChange & { kind: "form" } }) => fieldAdvice(i.field, i.change),
  orderStats: (o: OrderLite[]) => orderStats(o),
  pairsOf: (o: OrderLite[]) => pairsOf(o),
  reaching: (i: { orders: OrderLite[]; threshold: number; currency: string | null }) => reaching(i.orders, i.threshold, i.currency),
  beforeAfter: (i: { orders: OrderLite[]; day: string }) => beforeAfter(i.orders, i.day),
  suggestThreshold: (xs: (number | null)[]) => xs.map(suggestThreshold),
  bundlePrice: (i: { priceA: number; priceB: number; pct: number }) => bundlePrice(i, i.pct),
  money: (xs: [number | null, string | null][]) => xs.map(([n, c]) => money(n, c)),
  summarizeStore: (i: { c: Parameters<typeof summarizeStore>[0]; totals: Parameters<typeof summarizeStore>[1] }) => summarizeStore(i.c, i.totals),
};
