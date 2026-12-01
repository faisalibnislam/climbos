import { BudgetRefused, PAID_PROVIDERS, type PaidProvider, type Reservation, type TeamBudget } from "../../../../worker/src/team-budget";
import { hex, randomBytes, relayToken, teamTag, type Team } from "../sync/team-core";

// The engine's client for the team budget ledger in the relay (apps/relay/src/budget.ts,
// docs/local-compute-plan.md "3. Budget ledger"). The paid adapters reach it through
// worker/src/team-budget.ts (setTeamBudget): reserve before a paid call, settle after.
//
// Never spends without a reservation: no team, or the relay out of reach, and the call is
// refused with a message saying so. A settle or release that can't be delivered is kept and
// retried; until it arrives the relay counts the hold as spent in full, so the team is never
// under-counted. Plain fetch and Web Crypto, so the background window can use it too.

export type CapOf = (provider: PaidProvider) => Promise<{ cap: number; unit: string; setAt: number }>;

export type ProviderBudget = { provider: string; unit: string; cap: number; spent: number; held: number; remaining: number; month: string };

type Out = { granted?: boolean; reason?: string; remaining?: number; unit?: string; providers?: ProviderBudget[]; error?: string };

const fmt = (n: number, unit: string | undefined) => (unit === "usd" ? `$${n.toFixed(2)}` : `${Math.round(n * 100) / 100} ${unit ?? "credits"}`);

export class RelayBudget implements TeamBudget {
  /** The last paid call refused here, for Admin › Devices and the logs. */
  lastRefusal: { provider: PaidProvider; message: string; at: number } | null = null;
  private undelivered: { action: "budget_settle" | "budget_release"; body: Record<string, unknown> }[] = [];

  constructor(
    readonly deps: {
      team: () => Team | null;
      relayUrl: () => string;
      capOf: CapOf;
      fetchImpl?: typeof fetch;
      log?: (message: string) => void;
      timeoutMs?: number;
    },
  ) {}

  /** One relay call (also used by reserveBucket). */
  async call(action: string, body: unknown): Promise<Out & { cap?: number; spent?: number; held?: number; month?: string }> {
    const team = this.deps.team();
    if (!team) throw new Error("No team");
    const res = await (this.deps.fetchImpl ?? fetch)(`${this.deps.relayUrl().replace(/\/$/, "")}/v1/teams/${await teamTag(team.teamId)}/${action}`, {
      method: "POST",
      headers: { authorization: `Bearer ${await relayToken(team)}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.deps.timeoutMs ?? 10_000),
    });
    const out = (await res.json().catch(() => ({}))) as Out;
    if (!res.ok) throw new Error(out.error ?? `climbOS cloud answered ${res.status}`);
    return out;
  }

  private refuse(provider: PaidProvider, message: string, reason: ConstructorParameters<typeof BudgetRefused>[1]): never {
    this.lastRefusal = { provider, message, at: Date.now() };
    this.deps.log?.(`${PAID_PROVIDERS[provider].label}: ${message}`);
    throw new BudgetRefused(message, reason, provider);
  }

  async reserve(provider: PaidProvider, amount: number): Promise<Reservation> {
    const label = PAID_PROVIDERS[provider].label;
    const team = this.deps.team();
    if (!team) this.refuse(provider, `This Mac isn't in a team yet, so climbOS can't check the team's ${label} budget. Nothing was spent.`, "no_team");
    await this.retryUndelivered();
    const cap = await this.deps.capOf(provider);
    const token = hex(randomBytes(16));
    let out: Out;
    try {
      out = await this.call("budget_reserve", { provider, amount, token, device: team.deviceId, cap });
    } catch {
      this.refuse(provider, `climbOS couldn't reach the team's budget in the climbOS cloud, so it didn't call ${label} (a paid service). Nothing was spent; it tries again when this Mac is back online.`, "offline");
    }
    if (out.granted) return { token, provider, amount };
    if (out.reason === "cap_reached") this.refuse(provider, `The team's ${label} budget for this month is used up (${fmt(out.remaining ?? 0, out.unit)} left). An Owner or Admin can raise it in Admin › Data sources.`, "cap_reached");
    if (out.reason === "no_cap") this.refuse(provider, `The team has no ${label} budget set yet, so nothing was called.`, "no_cap");
    this.refuse(provider, `The team's ${label} budget is busy with too many open calls; try again in a few minutes.`, "busy");
  }

  async settle(r: Reservation, actual: number): Promise<void> {
    await this.deliver("budget_settle", { token: r.token, actual: Math.max(0, actual) });
  }

  async release(r: Reservation): Promise<void> {
    await this.deliver("budget_release", { token: r.token });
  }

  /** Settles and releases waiting to reach the relay. */
  get pending(): number {
    return this.undelivered.length;
  }

  private async deliver(action: "budget_settle" | "budget_release", body: Record<string, unknown>): Promise<void> {
    try {
      await this.call(action, body);
    } catch (e) {
      // Kept for later (at most 1000); the relay counts the hold in full until then.
      if (this.undelivered.length < 1000) this.undelivered.push({ action, body });
      this.deps.log?.(`budget ${action.slice(7)} not delivered yet: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Sends what couldn't be delivered before (called before each reservation, and by the engine now and then). */
  async retryUndelivered(): Promise<void> {
    if (!this.undelivered.length) return;
    const waiting = this.undelivered;
    this.undelivered = [];
    for (const [i, u] of waiting.entries()) {
      try {
        await this.call(u.action, u.body);
      } catch {
        this.undelivered.push(...waiting.slice(i));
        return;
      }
    }
  }

  /** This month's budget per provider, as the relay has it (null when it can't be reached). */
  async status(): Promise<ProviderBudget[] | null> {
    if (!this.deps.team()) return null;
    try {
      return (await this.call("budget_status", {})).providers ?? [];
    } catch {
      return null;
    }
  }
}

/** What the relay says about one bucket after a reservation: granted or why not, and its month so far. */
export type BucketAnswer = { granted: boolean; token: string; reason: string | null; cap: number; spent: number; held: number; remaining: number; month: string | null };

/**
 * Holds `amount` (dollars) from a bucket of the team's ledger with the cap the Mac knows: the cloud AI limits
 * (apps/mac/src/engine/models/cloud-budget.ts) use buckets "ai_cloud", "ai_<provider>" and "ai_day_<yyyymmdd>".
 * Throws when the relay can't be reached; never spends anything itself.
 */
export async function reserveBucket(relay: RelayBudget, bucket: string, amount: number, cap: { cap: number; setAt: number }): Promise<BucketAnswer> {
  const r = relay;
  const team = r.deps.team();
  if (!team) throw new Error("No team");
  await r.retryUndelivered();
  const token = hex(randomBytes(16));
  const out = await r.call("budget_reserve", { provider: bucket, amount, token, device: team.deviceId, cap: { cap: cap.cap, unit: "usd", setAt: cap.setAt } });
  return { granted: Boolean(out.granted), token, reason: out.reason ?? null, cap: Number(out.cap ?? cap.cap), spent: Number(out.spent ?? 0), held: Number(out.held ?? 0), remaining: Number(out.remaining ?? 0), month: out.month ?? null };
}
