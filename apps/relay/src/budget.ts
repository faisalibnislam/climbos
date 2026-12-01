// The team's budget ledger for paid providers (docs/local-compute-plan.md,
// "3. Budget ledger"): one monthly cap per provider that any of the team's
// Macs can spend. A Mac reserves before a paid call, settles the actual cost
// afterwards and releases what it didn't use, so no two Macs can overspend
// together. It lives in the team's Durable Object, which runs one request at
// a time; every method here is synchronous SQL, so a reservation is atomic.
//
// The caps come from the team's settings on the Macs (platform_settings, which
// sync between them); each reservation carries the cap the Mac knows with its
// settings' time, and the newest one wins here.
//
// Amounts are whatever unit the provider bills in (dollars for DataForSEO,
// credits for Hunter), stored as integer millionths so sums never drift.
// A hold that runs out before it is settled counts as spent in full: a Mac
// that spent and then lost its connection never leaves the team under-counted.
// A late settle corrects it to the actual cost.
//
// Plain code over a SQLite-shaped interface, so it runs in the Worker and in
// tests on node:sqlite.

import type { SqlLike } from "./site";

export const BUDGET_LIMITS = {
  /** A reservation is held this long; after that it counts as spent until settled. */
  holdMs: 15 * 60_000,
  /** Open reservations per team at most. */
  openHolds: 2_000,
  /** Settled and released reservations are kept this long (for status and late settles). */
  keepHoldsMs: 40 * 86_400_000,
  /** Largest single amount or cap (in the provider's unit). */
  maxAmount: 1_000_000,
} as const;

export type BudgetAction = "budget_reserve" | "budget_settle" | "budget_release" | "budget_caps" | "budget_status";

const PROVIDER = /^[a-z][a-z0-9_]{1,31}$/;
const UNIT = /^[a-z_]{2,16}$/;
const TOKEN = /^[a-f0-9]{32}$/;
const DEVICE = /^[a-f0-9]{8,64}$/;
const MICRO = 1_000_000;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const toMicros = (n: unknown): number | null => {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0 || v > BUDGET_LIMITS.maxAmount) return null;
  return Math.round(v * MICRO);
};
const fromMicros = (n: number) => Math.round(n) / MICRO;

/** The month a time falls in, UTC ("2026-12"): spend resets when it changes. */
export const monthOf = (ms: number) => new Date(ms).toISOString().slice(0, 7);

type CapIn = { provider?: unknown; cap?: unknown; unit?: unknown; setAt?: unknown };
type Hold = { token: string; provider: string; month: string; amount: number; state: string; actual: number | null; expires_at: number };

export type ProviderBudget = { provider: string; unit: string; cap: number; spent: number; held: number; remaining: number; month: string };

export class BudgetCore {
  private ready = false;

  constructor(
    private readonly sql: SqlLike,
    private readonly now: () => number = Date.now,
  ) {}

  private init() {
    if (this.ready) return;
    this.sql.exec(`create table if not exists budget_caps (provider text primary key, cap integer not null, unit text not null, set_at integer not null)`);
    this.sql.exec(`create table if not exists budget_spend (provider text not null, month text not null, spent integer not null default 0, calls integer not null default 0, primary key (provider, month))`);
    this.sql.exec(`create table if not exists budget_holds (
      token text primary key, provider text not null, month text not null, amount integer not null,
      device text not null, created_at integer not null, expires_at integer not null,
      state text not null check (state in ('held', 'lapsed', 'settled', 'released')), actual integer)`);
    this.sql.exec(`create index if not exists budget_holds_open on budget_holds (state, expires_at)`);
    this.ready = true;
  }

  manage(action: BudgetAction, input: unknown): Response {
    this.init();
    const body = (input ?? {}) as Record<string, unknown>;
    this.lapse();
    switch (action) {
      case "budget_caps": {
        const caps = Array.isArray(body.caps) ? (body.caps as CapIn[]) : null;
        if (!caps || caps.length > 50) return json(400, { error: "Send 0 to 50 caps" });
        for (const c of caps) if (!this.setCap(c)) return json(400, { error: "Bad cap" });
        return json(200, { providers: this.status() });
      }
      case "budget_status":
        return json(200, { providers: this.status(), month: monthOf(this.now()) });
      case "budget_reserve":
        return this.reserve(body);
      case "budget_settle":
        return this.settle(body);
      case "budget_release":
        return this.release(body);
    }
  }

  /** Keeps the newer of the stored cap and this one (by the settings' time). False when it's malformed. */
  private setCap(c: CapIn): boolean {
    const provider = String(c.provider ?? "");
    const unit = String(c.unit ?? "");
    const cap = toMicros(c.cap);
    const setAt = Number(c.setAt);
    if (!PROVIDER.test(provider) || !UNIT.test(unit) || cap === null || !Number.isFinite(setAt) || setAt < 0) return false;
    this.sql.exec(
      `insert into budget_caps (provider, cap, unit, set_at) values (?, ?, ?, ?)
       on conflict (provider) do update set cap = excluded.cap, unit = excluded.unit, set_at = excluded.set_at where excluded.set_at > budget_caps.set_at`,
      provider,
      cap,
      unit,
      Math.floor(setAt),
    );
    return true;
  }

  /** Holds that ran out unsettled count as spent in full (state 'lapsed'); old closed holds go. */
  private lapse() {
    const now = this.now();
    const due = this.sql.exec<Hold>("select token, provider, month, amount from budget_holds where state = 'held' and expires_at < ?", now).toArray();
    for (const h of due) {
      this.sql.exec("update budget_holds set state = 'lapsed' where token = ?", h.token);
      this.addSpend(h.provider, h.month, h.amount, 0);
    }
    this.sql.exec("delete from budget_holds where state in ('settled', 'released') and created_at < ?", now - BUDGET_LIMITS.keepHoldsMs);
    this.sql.exec("delete from budget_spend where month < ?", monthOf(now - 400 * 86_400_000));
  }

  private addSpend(provider: string, month: string, micros: number, calls: number) {
    this.sql.exec(
      `insert into budget_spend (provider, month, spent, calls) values (?, ?, ?, ?)
       on conflict (provider, month) do update set spent = max(0, budget_spend.spent + excluded.spent), calls = budget_spend.calls + excluded.calls`,
      provider,
      month,
      micros,
      calls,
    );
  }

  private budget(provider: string): ProviderBudget | null {
    const cap = this.sql.exec<{ cap: number; unit: string }>("select cap, unit from budget_caps where provider = ?", provider).toArray()[0];
    if (!cap) return null;
    const month = monthOf(this.now());
    const spent = this.sql.exec<{ spent: number }>("select spent from budget_spend where provider = ? and month = ?", provider, month).toArray()[0]?.spent ?? 0;
    const held = this.sql.exec<{ n: number | null }>("select sum(amount) as n from budget_holds where provider = ? and month = ? and state = 'held'", provider, month).toArray()[0]?.n ?? 0;
    return { provider, unit: cap.unit, cap: fromMicros(cap.cap), spent: fromMicros(spent), held: fromMicros(held), remaining: fromMicros(Math.max(0, cap.cap - spent - held)), month };
  }

  status(): ProviderBudget[] {
    return this.sql
      .exec<{ provider: string }>("select provider from budget_caps order by provider")
      .toArray()
      .map((r) => this.budget(r.provider)!)
      .filter(Boolean);
  }

  private reserve(body: Record<string, unknown>): Response {
    const provider = String(body.provider ?? "");
    const token = String(body.token ?? "");
    const device = String(body.device ?? "");
    const amount = toMicros(body.amount);
    if (!PROVIDER.test(provider) || !TOKEN.test(token) || !DEVICE.test(device) || amount === null || amount === 0) return json(400, { error: "Bad reservation" });
    if (body.cap !== undefined && !this.setCap({ ...(body.cap as CapIn), provider })) return json(400, { error: "Bad cap" });
    // A retry of the same reservation (the Mac didn't hear the answer) gets the same answer.
    const again = this.sql.exec<Hold>("select * from budget_holds where token = ?", token).toArray()[0];
    if (again) {
      if (again.provider !== provider) return json(409, { error: "That token is in use" });
      return json(200, { granted: again.state === "held", token, expiresAt: again.expires_at, ...this.budget(provider) });
    }
    const b = this.budget(provider);
    if (!b) return json(200, { granted: false, reason: "no_cap", provider });
    const open = this.sql.exec<{ n: number }>("select count(*) as n from budget_holds where state = 'held'").toArray()[0]?.n ?? 0;
    if (open >= BUDGET_LIMITS.openHolds) return json(200, { granted: false, reason: "too_many_open", ...b });
    if (amount > Math.round(b.remaining * MICRO)) return json(200, { granted: false, reason: "cap_reached", ...b });
    const now = this.now();
    const expiresAt = now + BUDGET_LIMITS.holdMs;
    this.sql.exec(
      "insert into budget_holds (token, provider, month, amount, device, created_at, expires_at, state) values (?, ?, ?, ?, ?, ?, ?, 'held')",
      token,
      provider,
      b.month,
      amount,
      device,
      now,
      expiresAt,
    );
    return json(200, { granted: true, token, expiresAt, ...this.budget(provider) });
  }

  private settle(body: Record<string, unknown>): Response {
    const token = String(body.token ?? "");
    const actual = toMicros(body.actual);
    if (!TOKEN.test(token) || actual === null) return json(400, { error: "Bad settle" });
    const h = this.sql.exec<Hold>("select * from budget_holds where token = ?", token).toArray()[0];
    if (!h) return json(404, { error: "No such reservation" });
    if (h.state === "held") {
      this.sql.exec("update budget_holds set state = 'settled', actual = ? where token = ?", actual, token);
      this.addSpend(h.provider, h.month, actual, 1);
    } else if (h.state === "lapsed") {
      // Counted in full when it ran out: correct it to what was spent.
      this.sql.exec("update budget_holds set state = 'settled', actual = ? where token = ?", actual, token);
      this.addSpend(h.provider, h.month, actual - h.amount, 1);
    } else if (h.state === "released") {
      // Released, then the call went ahead after all (it never should): count it.
      this.sql.exec("update budget_holds set state = 'settled', actual = ? where token = ?", actual, token);
      this.addSpend(h.provider, h.month, actual, 1);
    }
    // Settled already: the same answer (a retry).
    return json(200, { ok: true, ...this.budget(h.provider) });
  }

  private release(body: Record<string, unknown>): Response {
    const token = String(body.token ?? "");
    if (!TOKEN.test(token)) return json(400, { error: "Bad release" });
    const h = this.sql.exec<Hold>("select * from budget_holds where token = ?", token).toArray()[0];
    if (!h) return json(404, { error: "No such reservation" });
    if (h.state === "held") this.sql.exec("update budget_holds set state = 'released' where token = ?", token);
    else if (h.state === "lapsed") {
      this.sql.exec("update budget_holds set state = 'released' where token = ?", token);
      this.addSpend(h.provider, h.month, -h.amount, 0);
    }
    return json(200, { ok: true, ...this.budget(h.provider) });
  }
}
