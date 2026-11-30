// Weights learned from a workspace's own won and lost deals: a simple,
// transparent ratio, so the settings page can say exactly why.
//
// For each closed deal, the kinds of signal its company showed in the 180
// days before it closed. For each kind:
//   win rate with it     p_k = (won_k + 1) / (deals_k + 2)      (Laplace smoothing)
//   win rate overall     p   = (won + 1) / (deals + 2)
//   lift                 p_k / p, pulled towards 1 when few deals had it
//                        (x deals_k / (deals_k + 5))
//   learned weight       default strength x lift, the lift clamped to 0.5..1.5
//                        and the weight to 0.05..1.
// Only with at least MIN_DEALS closed deals (some won, some lost), and only
// for kinds seen on at least MIN_KIND_DEALS of them; every other kind keeps
// its default. Safe in the browser.

import { DEFAULT_STRENGTH, clamp01, isSignalKind, type IntentWeights, type SignalKind } from "./kinds";

export const MIN_DEALS = 20;
export const MIN_EACH_OUTCOME = 3;
export const MIN_KIND_DEALS = 3;
export const LOOKBACK_DAYS = 180;
export const LIFT_RANGE: readonly [number, number] = [0.5, 1.5];
const SHRINK = 5;

export type ClosedDeal = { companyId: string; won: boolean; closedAt: string };
export type PastSignal = { companyId: string; kind: string; at: string };

export type LearnedWeights = {
  weights: IntentWeights;
  deals: number;
  won: number;
  lost: number;
  /** Per kind: deals that had it, of them won, and the lift used. */
  kinds: Partial<Record<SignalKind, { deals: number; won: number; lift: number }>>;
  at: string;
};

export type LearnOutcome = { ok: true; learned: LearnedWeights } | { ok: false; reason: string; deals: number };

const round2 = (n: number) => Math.round(n * 100) / 100;

export function learnWeights(deals: readonly ClosedDeal[], signals: readonly PastSignal[], now: Date): LearnOutcome {
  const closed = deals.filter((d) => Number.isFinite(Date.parse(d.closedAt)));
  const won = closed.filter((d) => d.won).length;
  const lost = closed.length - won;
  if (closed.length < MIN_DEALS) return { ok: false, reason: `Needs ${MIN_DEALS} won or lost deals; there are ${closed.length}.`, deals: closed.length };
  if (won < MIN_EACH_OUTCOME || lost < MIN_EACH_OUTCOME) {
    return { ok: false, reason: `Needs at least ${MIN_EACH_OUTCOME} won and ${MIN_EACH_OUTCOME} lost deals.`, deals: closed.length };
  }
  const byCompany = new Map<string, { kind: SignalKind; t: number }[]>();
  for (const s of signals) {
    const t = Date.parse(s.at);
    if (!isSignalKind(s.kind) || !Number.isFinite(t)) continue;
    byCompany.set(s.companyId, [...(byCompany.get(s.companyId) ?? []), { kind: s.kind, t }]);
  }
  const counts = new Map<SignalKind, { deals: number; won: number }>();
  for (const d of closed) {
    const end = Date.parse(d.closedAt);
    const start = end - LOOKBACK_DAYS * 86_400_000;
    const kinds = new Set((byCompany.get(d.companyId) ?? []).filter((s) => s.t >= start && s.t <= end).map((s) => s.kind));
    for (const k of kinds) {
      const c = counts.get(k) ?? { deals: 0, won: 0 };
      c.deals += 1;
      if (d.won) c.won += 1;
      counts.set(k, c);
    }
  }
  const base = (won + 1) / (closed.length + 2);
  const weights: IntentWeights = {};
  const kinds: LearnedWeights["kinds"] = {};
  for (const [k, c] of [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (c.deals < MIN_KIND_DEALS) continue;
    const raw = (c.won + 1) / (c.deals + 2) / base;
    const shrunk = 1 + (raw - 1) * (c.deals / (c.deals + SHRINK));
    const lift = round2(Math.min(LIFT_RANGE[1], Math.max(LIFT_RANGE[0], shrunk)));
    kinds[k] = { deals: c.deals, won: c.won, lift };
    weights[k] = round2(Math.max(0.05, clamp01(DEFAULT_STRENGTH[k] * lift)));
  }
  return { ok: true, learned: { weights, deals: closed.length, won, lost, kinds, at: now.toISOString() } };
}
