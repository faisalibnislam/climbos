// Cloud AI spending limits (cloud-budget.ts) against the relay's real ledger (apps/relay/src/budget.ts on
// node:sqlite behind a fake fetch): reserve, settle and release; two Macs share one limit; a provider's own limit;
// the total limit; the daily limit; no relay means no cloud call; warnings once a month. Plus the router's local
// queue (interactive first) and the Admin settings' refusal for Members.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { BudgetCore, type BudgetAction } from "../../../../relay/src/budget";
import type { SqlLike } from "../../../../relay/src/site";
import { CloudLimitError } from "../../../../../packages/plan/src/ai";
import type { Team } from "../sync/team-core";
import { RelayBudget } from "../compute/budget";
import { LlmQueue } from "./ai-local";
import { modelsApi } from "./api";
import { bucketsFor, crossed, relayCloudBudget, type SpendAlert } from "./cloud-budget";
import type { LocalModelsService } from "./service";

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

function relay() {
  const core = new BudgetCore(sqlite());
  const state = { down: false };
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    if (state.down) throw new TypeError("fetch failed");
    return core.manage(String(url).split("/").pop() as BudgetAction, JSON.parse(String(init?.body ?? "{}")));
  }) as typeof fetch;
  return { core, state, fetchImpl };
}

/** platform_settings as the limits read them. */
function settings(values: Record<string, number>) {
  return async (_sql: string, params?: unknown[]) => ({
    rows: Object.entries(values)
      .filter(([k]) => (params?.[0] as string[]).includes(k))
      .map(([key, n]) => ({ key, n, at: 1 })),
  });
}

function mac(r: ReturnType<typeof relay>, deviceId: string, limits: Record<string, number>, alerts: SpendAlert[] = [], sent = new Set<string>()) {
  const rb = new RelayBudget({ team: () => team(deviceId), relayUrl: () => "https://relay.test", capOf: async () => ({ cap: 0, unit: "usd", setAt: 0 }), fetchImpl: r.fetchImpl });
  return { rb, budget: relayCloudBudget({ relay: () => rb, query: settings(limits), alert: (a) => void alerts.push(a), sent }) };
}

const status = async (rb: RelayBudget) => Object.fromEntries(((await rb.status()) ?? []).map((b) => [b.provider, { spent: b.spent, held: b.held, cap: b.cap }]));

describe("cloud AI spending limits", () => {
  it("reserves the estimate, settles the reported cost and releases a failed call", async () => {
    const r = relay();
    const { rb, budget } = mac(r, "aaaaaaaa00000001", { ai_cloud_monthly_cap_usd: 10 });
    const h = await budget.reserve("anthropic", 0.05);
    expect((await status(rb)).ai_cloud).toEqual({ spent: 0, held: 0.05, cap: 10 });
    await budget.settle(h, 0.012);
    expect((await status(rb)).ai_cloud).toEqual({ spent: 0.012, held: 0, cap: 10 });
    const failed = await budget.reserve("openai", 0.2);
    await budget.release(failed);
    expect((await status(rb)).ai_cloud).toEqual({ spent: 0.012, held: 0, cap: 10 });
  });

  it("two Macs share one limit and can't overspend together", async () => {
    const r = relay();
    const a = mac(r, "aaaaaaaa00000001", { ai_cloud_monthly_cap_usd: 1 });
    const b = mac(r, "bbbbbbbb00000002", { ai_cloud_monthly_cap_usd: 1 });
    const tries = await Promise.allSettled([0, 1, 2, 3, 4, 5].map((i) => (i % 2 ? a : b).budget.reserve("anthropic", 0.3)));
    expect(tries.filter((t) => t.status === "fulfilled")).toHaveLength(3);
    const refused = tries.find((t) => t.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(CloudLimitError);
    expect((refused.reason as CloudLimitError).scope).toBe("total");
    expect((refused.reason as Error).message).toMatch(/^Cloud AI limit reached for \w+: \$0\.90 of \$1\. Raise it in Admin › Local AI models\.$/);
    expect((await status(a.rb)).ai_cloud!.held).toBeCloseTo(0.9);
  });

  it("a provider over its own limit is refused while the others still have the total", async () => {
    const r = relay();
    const { rb, budget } = mac(r, "aaaaaaaa00000001", { ai_cloud_monthly_cap_usd: 10, ai_anthropic_monthly_cap_usd: 0.1, ai_openai_monthly_cap_usd: 0 });
    await budget.settle(await budget.reserve("anthropic", 0.08), 0.08);
    const e = await budget.reserve("anthropic", 0.05).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CloudLimitError);
    expect((e as CloudLimitError).scope).toBe("provider");
    // OpenAI's 0 means no limit of its own: only the total applies.
    expect(bucketsFor("openai", { total: { cap: 10, setAt: 1 }, daily: null }).map((x) => x.bucket)).toEqual(["ai_cloud"]);
    await budget.reserve("openai", 0.05);
    // The refused call held nothing: the total's hold was let go.
    const s = await status(rb);
    expect(s.ai_cloud!.held).toBeCloseTo(0.05);
    expect(s.ai_anthropic).toEqual({ spent: 0.08, held: 0, cap: 0.1 });
  });

  it("a daily limit holds too", async () => {
    const r = relay();
    const { budget } = mac(r, "aaaaaaaa00000001", { ai_cloud_monthly_cap_usd: 10, ai_cloud_daily_cap_usd: 0.1 });
    await budget.reserve("google", 0.08);
    const e = (await budget.reserve("google", 0.05).catch((x: unknown) => x)) as CloudLimitError;
    expect(e.scope).toBe("daily");
    expect(e.message).toMatch(/^Today's cloud AI limit is reached/);
  });

  it("without the relay nothing is held, so the cloud call is refused", async () => {
    const r = relay();
    const { budget } = mac(r, "aaaaaaaa00000001", { ai_cloud_monthly_cap_usd: 10 });
    r.state.down = true;
    const e = (await budget.reserve("anthropic", 0.01).catch((x: unknown) => x)) as CloudLimitError;
    expect(e.scope).toBe("no_budget");
    const teamless = relayCloudBudget({ relay: () => null, query: settings({}) });
    expect(((await teamless.reserve("anthropic", 0.01).catch((x: unknown) => x)) as CloudLimitError).scope).toBe("no_budget");
  });

  it("warns Owners and Admins at 80% and 100% once a month", async () => {
    const r = relay();
    const alerts: SpendAlert[] = [];
    const { budget } = mac(r, "aaaaaaaa00000001", { ai_cloud_monthly_cap_usd: 1 }, alerts);
    await budget.settle(await budget.reserve("anthropic", 0.5), 0.5);
    expect(alerts).toEqual([]);
    await budget.settle(await budget.reserve("anthropic", 0.35), 0.35);
    expect(alerts.map((a) => a.level)).toEqual([80]);
    await budget.settle(await budget.reserve("anthropic", 0.1), 0.1);
    expect(alerts.map((a) => a.level)).toEqual([80]);
    await budget.settle(await budget.reserve("anthropic", 0.05), 0.05);
    expect(alerts.map((a) => a.level)).toEqual([80, 100]);
    expect(alerts[1]!.title).toBe("Cloud AI: the team's cloud AI limit is used up");
    // The same month never warns twice; a new month does.
    const sent = new Set<string>(["2026-12:ai_cloud:80"]);
    expect(crossed("ai_cloud", { cap: 1, spent: 0.9, month: "2026-12" }, sent)).toEqual([]);
    expect(crossed("ai_cloud", { cap: 1, spent: 0.9, month: "2027-01" }, sent).map((a) => a.level)).toEqual([80]);
  });
});

describe("the local model queue", () => {
  it("answers one at a time, a person waiting before background work", async () => {
    const q = new LlmQueue();
    const order: string[] = [];
    let release!: () => void;
    const first = q.run(false, () => new Promise<void>((r) => (release = () => (order.push("bg-1"), r()))));
    const bg = q.run(false, async () => void order.push("bg-2"));
    const person = q.run(true, async () => void order.push("person"));
    expect(q.queued).toBe(2);
    release();
    await Promise.all([first, bg, person]);
    expect(order).toEqual(["bg-1", "person", "bg-2"]);
  });
});

describe("Admin › Local AI models settings", () => {
  it("refuses Members and saves for Owners and Admins", async () => {
    const saved: unknown[] = [];
    const models = { view: async () => ({}) } as unknown as LocalModelsService;
    const ai = { view: async () => ({ mode: "balanced" }), save: async (b: unknown) => void saved.push(b) };
    const member = await modelsApi(models, "POST", "/__climbos/models/ai", { mode: "faster" }, { canManage: async () => false, ai });
    expect(member.status).toBe(403);
    expect(saved).toEqual([]);
    const admin = await modelsApi(models, "POST", "/__climbos/models/ai", { mode: "faster" }, { canManage: async () => true, ai });
    expect(admin.status).toBe(200);
    expect(saved).toEqual([{ mode: "faster" }]);
    const view = await modelsApi(models, "GET", "/__climbos/models", null, { canManage: async () => false, ai });
    expect(view.body).toMatchObject({ canManage: false, ai: { mode: "balanced" } });
  });
});
