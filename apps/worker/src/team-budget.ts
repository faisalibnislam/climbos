// The team budget for paid providers (docs/local-compute-plan.md, "3. Budget
// ledger"), as the paid adapters see it. On the Mac app the engine sets a
// client for the relay's ledger (apps/mac/src/engine/compute/budget.ts): every
// paid call first reserves from the team's monthly cap, then settles what the
// provider charged, so no two Macs can overspend together. Without the relay
// the call is refused with a clear message: nothing is ever spent without a
// reservation. The hosted worker sets no client and calls as before.
//
// The per-Mac monthly caps in intel_provider_spend stay as a second guard.

import type { Queryable } from "./db";

export type PaidProvider = "hunter" | "dataforseo";

/** Each provider's cap setting (platform_settings, synced between Macs), its unit and default. */
export const PAID_PROVIDERS: Record<PaidProvider, { label: string; setting: string; unit: "credits" | "usd"; fallback: number }> = {
  hunter: { label: "Hunter", setting: "hunter_monthly_cap_credits", unit: "credits", fallback: 50 },
  dataforseo: { label: "DataForSEO", setting: "dataforseo_monthly_cap_usd", unit: "usd", fallback: 10 },
};

export type BudgetRefusal = "no_team" | "offline" | "cap_reached" | "no_cap" | "busy";

/** A paid call that didn't happen, and why, in words for the person. */
export class BudgetRefused extends Error {
  constructor(
    message: string,
    readonly reason: BudgetRefusal,
    readonly provider: PaidProvider,
  ) {
    super(message);
    this.name = "BudgetRefused";
  }
}

export type Reservation = { token: string; provider: PaidProvider; amount: number };

export interface TeamBudget {
  /** Holds `amount` of the provider's monthly cap for one call; throws BudgetRefused when it can't. */
  reserve(provider: PaidProvider, amount: number): Promise<Reservation>;
  /** What the call cost. Never throws (a settle that can't be delivered is retried; the hold counts in full meanwhile). */
  settle(r: Reservation, actual: number): Promise<void>;
  /** The call didn't go ahead, or cost nothing. Never throws. */
  release(r: Reservation): Promise<void>;
  /** This month's budget per provider as the ledger has it (provider units), or null when it can't be reached. Used by manual runs' estimates. */
  status?(): Promise<{ provider: string; cap: number; remaining: number }[] | null>;
}

let current: TeamBudget | null = null;

/** Set by the Mac engine when it starts its jobs; null (the hosted worker) leaves paid calls as they were. */
export function setTeamBudget(b: TeamBudget | null): void {
  current = b;
}

export function teamBudget(): TeamBudget | null {
  return current;
}

/**
 * Runs one paid call under a reservation of `estimate`, then settles what `costOf` says it cost.
 * A call that throws is released: providers charge only for answers (as the local spend records only
 * answers). Without a team budget the call just runs.
 */
export async function paidCall<T>(provider: PaidProvider, estimate: number, run: () => Promise<T>, costOf: (result: T) => number, budget: TeamBudget | null = current): Promise<T> {
  if (!budget) return run();
  const r = await budget.reserve(provider, estimate);
  let result: T;
  try {
    result = await run();
  } catch (e) {
    await budget.release(r);
    throw e;
  }
  const cost = costOf(result);
  if (cost > 0) await budget.settle(r, cost);
  else await budget.release(r);
  return result;
}

/** The cap a Mac sends with each reservation: the team setting's value and when it was set (the newest wins in the relay). */
export async function teamCap(q: Queryable, provider: PaidProvider): Promise<{ cap: number; unit: string; setAt: number }> {
  const p = PAID_PROVIDERS[provider];
  const r = (
    await q.query<{ n: string | null; at: string | null }>(
      "select (s.value #>> '{}')::numeric::text as n, (extract(epoch from s.updated_at) * 1000)::bigint::text as at from public.platform_settings s where s.key = $1 and jsonb_typeof(s.value) = 'number'",
      [p.setting],
    )
  ).rows[0];
  const n = Number(r?.n);
  // As numberSetting reads it (whole units, never negative), so the team cap and the local one agree.
  return { cap: r && Number.isFinite(n) && n >= 0 ? Math.floor(n) : p.fallback, unit: p.unit, setAt: Number(r?.at ?? 0) };
}
