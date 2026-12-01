// The engine's team budget client (budget.ts) against the relay's ledger
// (apps/relay/src/budget.ts on node:sqlite, behind a fake fetch): paid calls
// reserve and settle, two Macs share one cap, offline and teamless Macs are
// refused with a clear message and never call the provider, and settles that
// couldn't be delivered are sent later.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { BudgetCore, type BudgetAction } from "../../../../relay/src/budget";
import type { SqlLike } from "../../../../relay/src/site";
import { BudgetRefused, paidCall } from "../../../../worker/src/team-budget";
import type { Team } from "../sync/team-core";
import { RelayBudget } from "./budget";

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

const team = (deviceId: string): Team => ({ teamId: "team-1", teamKey: Buffer.alloc(32, 7).toString("base64"), deviceId, connectionsKey: "c", unsubscribeSecret: "u" });

/** A relay with one team's ledger; `down` makes it unreachable. */
function relay() {
  const core = new BudgetCore(sqlite());
  const state = { down: false, calls: [] as string[] };
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    if (state.down) throw new TypeError("fetch failed");
    const action = String(url).split("/").pop() as BudgetAction;
    state.calls.push(action);
    expect(String(init?.headers && (init.headers as Record<string, string>).authorization)).toMatch(/^Bearer .{32,}/);
    return core.manage(action, JSON.parse(String(init?.body ?? "{}")));
  }) as typeof fetch;
  return { core, state, fetchImpl };
}

const client = (r: ReturnType<typeof relay>, deviceId: string | null, cap = 5) =>
  new RelayBudget({ team: () => (deviceId ? team(deviceId) : null), relayUrl: () => "https://relay.test", capOf: async () => ({ cap, unit: "credits", setAt: 1 }), fetchImpl: r.fetchImpl });

describe("team budget client", () => {
  it("reserves before a paid call and settles what it cost", async () => {
    const r = relay();
    const mac = client(r, "aaaaaaaa00000001");
    let called = 0;
    const out = await paidCall("hunter", 1, async () => (called++, { credits: 0.5 }), (x) => x.credits, mac);
    expect(out.credits).toBe(0.5);
    expect(called).toBe(1);
    expect(r.state.calls).toEqual(["budget_reserve", "budget_settle"]);
    expect(await mac.status()).toEqual([expect.objectContaining({ provider: "hunter", spent: 0.5, held: 0, cap: 5 })]);
    // A call that throws is released; a free answer too.
    await expect(paidCall("hunter", 1, async () => Promise.reject(new Error("boom")), () => 1, mac)).rejects.toThrow("boom");
    await paidCall("hunter", 1, async () => ({ credits: 0 }), (x) => x.credits, mac);
    expect(await mac.status()).toEqual([expect.objectContaining({ spent: 0.5, held: 0 })]);
  });

  it("two Macs share one cap and neither spends past it", async () => {
    const r = relay();
    const a = client(r, "aaaaaaaa00000001", 3);
    const b = client(r, "bbbbbbbb00000002", 3);
    let calls = 0;
    const one = (mac: RelayBudget) => paidCall("hunter", 1, async () => (calls++, { credits: 1 }), (x) => x.credits, mac).then(() => "ok", (e: unknown) => (e instanceof BudgetRefused ? e.reason : "error"));
    const results = await Promise.all([one(a), one(b), one(a), one(b), one(a), one(b)]);
    expect(results.filter((x) => x === "ok")).toHaveLength(3);
    expect(results.filter((x) => x === "cap_reached")).toHaveLength(3);
    expect(calls).toBe(3);
    expect(a.lastRefusal?.message ?? b.lastRefusal?.message).toMatch(/budget for this month is used up/);
  });

  it("refuses with a clear message offline or without a team, and never calls the provider", async () => {
    const r = relay();
    r.state.down = true;
    let called = 0;
    const mac = client(r, "aaaaaaaa00000001");
    const e = await paidCall("dataforseo", 0.06, async () => (called++, { costUsd: 0.05 }), (x) => x.costUsd, mac).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(BudgetRefused);
    expect((e as BudgetRefused).reason).toBe("offline");
    expect((e as Error).message).toMatch(/couldn't reach the team's budget.*didn't call DataForSEO.*Nothing was spent/);
    const lone = client(relay(), null);
    await expect(paidCall("hunter", 1, async () => (called++, { credits: 1 }), (x) => x.credits, lone)).rejects.toThrow(/isn't in a team yet/);
    expect(called).toBe(0);
  });

  it("keeps a settle the relay didn't get and sends it later; the hold counts in full meanwhile", async () => {
    const r = relay();
    const mac = client(r, "aaaaaaaa00000001");
    const res = await mac.reserve("hunter", 2);
    r.state.down = true;
    await mac.settle(res, 0.5);
    expect(mac.pending).toBe(1);
    r.state.down = false;
    expect(await mac.status()).toEqual([expect.objectContaining({ held: 2, spent: 0 })]);
    await mac.retryUndelivered();
    expect(mac.pending).toBe(0);
    expect(await mac.status()).toEqual([expect.objectContaining({ held: 0, spent: 0.5 })]);
  });
});
