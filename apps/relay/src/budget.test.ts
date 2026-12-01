// The team budget ledger (budget.ts) on node:sqlite in place of a Durable
// Object's storage: reserve, settle and release; caps from the newest
// settings; the monthly reset; holds that run out count as spent until
// settled; retries get the same answer; and many Macs reserving at once never
// spend past the cap.
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { SqlLike } from "./site";
import { BUDGET_LIMITS, BudgetCore, monthOf, type BudgetAction } from "./budget";

function sqlite(): SqlLike {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query: string, ...bindings: unknown[]) {
      const st = db.prepare(query);
      const rows = /^\s*select/i.test(query) ? (st.all(...(bindings as never[])) as Record<string, unknown>[]) : (st.run(...(bindings as never[])), []);
      return { toArray: () => rows as never[] };
    },
  };
}

const token = () => randomBytes(16).toString("hex");
const MAC_A = "aaaaaaaa11111111";
const MAC_B = "bbbbbbbb22222222";

type Out = { granted?: boolean; reason?: string; token?: string; ok?: boolean; cap?: number; spent?: number; held?: number; remaining?: number; month?: string; providers?: { provider: string; spent: number; held: number; remaining: number; cap: number }[] };

function ledger(now: () => number = Date.now) {
  const core = new BudgetCore(sqlite(), now);
  const call = async (action: BudgetAction, body: unknown): Promise<Out & { status: number }> => {
    const r = core.manage(action, body);
    return { status: r.status, ...((await r.json()) as Out) };
  };
  const hunterCap = (cap: number, setAt = 1) => ({ cap, unit: "credits", setAt });
  return { core, call, hunterCap };
}

describe("budget ledger", () => {
  it("reserves within the cap, settles the actual cost and releases what wasn't used", async () => {
    const { call, hunterCap } = ledger();
    const t1 = token();
    const r1 = await call("budget_reserve", { provider: "hunter", amount: 1, token: t1, device: MAC_A, cap: hunterCap(3) });
    expect(r1).toMatchObject({ status: 200, granted: true, token: t1, cap: 3, spent: 0, held: 1, remaining: 2 });
    expect(await call("budget_settle", { token: t1, actual: 0.5 })).toMatchObject({ ok: true, spent: 0.5, held: 0, remaining: 2.5 });
    const t2 = token();
    await call("budget_reserve", { provider: "hunter", amount: 2, token: t2, device: MAC_B, cap: hunterCap(3) });
    expect(await call("budget_release", { token: t2 })).toMatchObject({ ok: true, spent: 0.5, held: 0, remaining: 2.5 });
    // Past the cap: refused, with what's left.
    expect(await call("budget_reserve", { provider: "hunter", amount: 3, token: token(), device: MAC_A, cap: hunterCap(3) })).toMatchObject({ granted: false, reason: "cap_reached", remaining: 2.5 });
    // A provider without a cap is never granted.
    expect(await call("budget_reserve", { provider: "pdl", amount: 1, token: token(), device: MAC_A })).toMatchObject({ granted: false, reason: "no_cap" });
    // Bad input.
    expect((await call("budget_reserve", { provider: "Hunter!", amount: 1, token: token(), device: MAC_A })).status).toBe(400);
    expect((await call("budget_reserve", { provider: "hunter", amount: -1, token: token(), device: MAC_A })).status).toBe(400);
    expect((await call("budget_settle", { token: token(), actual: 1 })).status).toBe(404);
  });

  it("keeps the cap from the newest settings, whichever Mac sends it", async () => {
    const { call } = ledger();
    await call("budget_caps", { caps: [{ provider: "dataforseo", cap: 10, unit: "usd", setAt: 2000 }] });
    // An older Mac that hasn't synced the change yet doesn't put the old cap back.
    await call("budget_reserve", { provider: "dataforseo", amount: 0.06, token: token(), device: MAC_B, cap: { cap: 50, unit: "usd", setAt: 1000 } });
    expect((await call("budget_status", {})).providers).toEqual([expect.objectContaining({ provider: "dataforseo", cap: 10, held: 0.06 })]);
    await call("budget_caps", { caps: [{ provider: "dataforseo", cap: 25, unit: "usd", setAt: 3000 }] });
    expect((await call("budget_status", {})).providers![0]!.cap).toBe(25);
  });

  it("answers a retried reservation or settle the same way, without counting it twice", async () => {
    const { call, hunterCap } = ledger();
    const t = token();
    const body = { provider: "hunter", amount: 1, token: t, device: MAC_A, cap: hunterCap(5) };
    await call("budget_reserve", body);
    expect(await call("budget_reserve", body)).toMatchObject({ granted: true, held: 1 });
    await call("budget_settle", { token: t, actual: 1 });
    await call("budget_settle", { token: t, actual: 1 });
    expect((await call("budget_status", {})).providers![0]).toMatchObject({ spent: 1, held: 0 });
  });

  it("counts a hold that ran out as spent, and a late settle corrects it", async () => {
    let now = Date.UTC(2026, 11, 10);
    const { call, hunterCap } = ledger(() => now);
    const t = token();
    await call("budget_reserve", { provider: "hunter", amount: 2, token: t, device: MAC_A, cap: hunterCap(5) });
    now += BUDGET_LIMITS.holdMs + 1;
    expect((await call("budget_status", {})).providers![0]).toMatchObject({ spent: 2, held: 0, remaining: 3 });
    expect(await call("budget_settle", { token: t, actual: 0.5 })).toMatchObject({ spent: 0.5, remaining: 4.5 });
  });

  it("starts each month afresh", async () => {
    let now = Date.UTC(2026, 10, 30, 23, 0);
    const { call, hunterCap } = ledger(() => now);
    const t = token();
    await call("budget_reserve", { provider: "hunter", amount: 5, token: t, device: MAC_A, cap: hunterCap(5) });
    await call("budget_settle", { token: t, actual: 5 });
    expect(await call("budget_reserve", { provider: "hunter", amount: 1, token: token(), device: MAC_A, cap: hunterCap(5) })).toMatchObject({ granted: false, reason: "cap_reached" });
    now = Date.UTC(2026, 11, 1, 0, 1);
    expect(await call("budget_reserve", { provider: "hunter", amount: 1, token: token(), device: MAC_A, cap: hunterCap(5) })).toMatchObject({ granted: true, spent: 0, month: monthOf(now) });
  });

  it("never lets Macs reserving at once spend past the cap", async () => {
    const { call, hunterCap } = ledger();
    const macs = Array.from({ length: 8 }, (_, i) => `${String(i).repeat(8)}cafe0000`);
    const jitter = () => new Promise((r) => setTimeout(r, Math.random() * 3));
    let spentByMacs = 0;
    // 8 Macs × 40 calls of 0.5 credits against a 50-credit cap; each settles a random actual cost or releases.
    await Promise.all(
      macs.map(async (device) => {
        for (let i = 0; i < 40; i++) {
          await jitter();
          const t = token();
          const r = await call("budget_reserve", { provider: "hunter", amount: 0.5, token: t, device, cap: hunterCap(50) });
          if (!r.granted) continue;
          await jitter();
          if (Math.random() < 0.2) await call("budget_release", { token: t });
          else {
            const actual = Math.random() < 0.5 ? 0.5 : 0;
            spentByMacs += actual;
            await call("budget_settle", { token: t, actual });
          }
        }
      }),
    );
    const s = (await call("budget_status", {})).providers![0]!;
    expect(s.held).toBe(0);
    expect(s.spent).toBeCloseTo(spentByMacs, 6);
    expect(s.spent).toBeLessThanOrEqual(50);
    // And reservations alone (nothing settled) stop exactly at the cap.
    const { call: call2 } = ledger();
    const answers = await Promise.all(Array.from({ length: 300 }, (_, i) => jitter().then(() => call2("budget_reserve", { provider: "hunter", amount: 0.5, token: token(), device: macs[i % 8], cap: hunterCap(50) }))));
    expect(answers.filter((a) => a.granted)).toHaveLength(100);
  });
});
