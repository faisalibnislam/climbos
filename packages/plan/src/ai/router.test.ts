import { generateText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { CloudLimitError, DEFAULT_CLOUD_CHAIN, chainOrder, classifyCloudError, parseCloudChain, type CloudBudget, type CloudProvider } from "./cloud";
import { LOCAL_AI_GATE, type GateResults, type ModelResult } from "./local/approvals";
import { checkLocalAnswer, languageOf } from "./local/checks";
import { LOCAL_FEATURES } from "./local/features";
import { LocalLanguageModel, toMessages, type LocalGenerated } from "./local/model";
import { aiTaskNeeds, jobTierNeed } from "./local/needs";
import type { AiRouteEvent, LocalAiPort } from "./local/port";
import { routeAi, type LocalRuntime, type Route } from "./local/route";
import { DEFAULT_MODELS, type Provider } from "./models";
import { MODEL_PRICES, costOf, priceOf } from "./prices";
import { NO_CLOUD_MESSAGE, runAiWith, type AiKeyChoice, type AiRunPorts, type RunOutcome } from "./run";

// ---------------------------------------------------------------------------
// Fakes: the accounting as start_ai_run and finish_ai_run do it (cost 2, local free).
// ---------------------------------------------------------------------------

type Run = { id: string; provider: string; model: string; credits: number; refunded: number; status: string; ownKey: boolean };

function ledger() {
  const runs: Run[] = [];
  const ports: Pick<AiRunPorts, "start" | "finish"> = {
    async start(r) {
      const run: Run = { id: `run-${runs.length + 1}`, provider: r.provider, model: r.model, credits: r.provider === "local" ? 0 : 2, refunded: 0, status: "running", ownKey: r.ownKey };
      runs.push(run);
      return { runId: run.id };
    },
    async finish(a) {
      const r = runs.find((x) => x.id === a.run)!;
      r.status = a.ok ? "succeeded" : "failed";
      if (!a.ok) r.refunded = a.failure_in === "provider_error" && a.input_tokens_in + a.output_tokens_in === 0 ? r.credits : r.credits - Math.ceil(r.credits / 2);
      return r.refunded;
    },
  };
  // Credits charged to the workspace (own-key runs are free).
  const charged = () => runs.filter((r) => !r.ownKey).reduce((n, r) => n + r.credits - r.refunded, 0);
  return { runs, ports, charged };
}

const usage = (i: number, o: number) => ({ inputTokens: { total: i, noCache: i, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: o, text: o, reasoning: 0 } });

/** A cloud model that answers `text`, or throws `error`. */
function cloudModel(text: string | null, error?: unknown) {
  return new MockLanguageModelV4({
    doGenerate: async () => {
      if (error) throw error;
      return { content: [{ type: "text", text: text ?? "" }], finishReason: { unified: "stop", raw: "stop" }, usage: usage(1000, 200), warnings: [] };
    },
  });
}

const apiError = (statusCode: number, message = "error") => Object.assign(new Error(message), { name: "AI_APICallError", statusCode });

/** The feature call: one generateText, its answer checked (an answer containing "BAD" fails the feature's checks). */
const call = async (model: Parameters<Parameters<typeof runAiWith>[1]["call"]>[0]): Promise<RunOutcome<{ text: string }>> => {
  try {
    const r = await generateText({ model, prompt: "Write one sentence about the bakery's new opening hours for the owner." });
    const u = { inputTokens: r.usage.inputTokens ?? 0, outputTokens: r.usage.outputTokens ?? 0 };
    if (r.text.includes("BAD")) return { ok: false, reason: "invented a number", usage: u, failure: "rejected" };
    return { ok: true, output: { text: r.text }, usage: u };
  } catch (e) {
    return { ok: false, reason: `call failed: ${e instanceof Error ? e.message : String(e)}`, usage: { inputTokens: 0, outputTokens: 0 }, failure: "provider_error" };
  }
};

const messages = { off: "AI is off.", unavailable: "Unavailable.", notSaved: "Not saved.", failure: (own: boolean, pe: boolean, refunded: number) => `Failed (provider error ${pe}, refunded ${refunded}).` };

function localPort(route: Route, answer: Partial<LocalGenerated> | Error = {}): LocalAiPort & { events: AiRouteEvent[] } {
  const events: AiRouteEvent[] = [];
  return {
    events,
    route: async () => route,
    tier: async () => "32gb",
    record: async (e) => void events.push(e),
    model: (name) =>
      new LocalLanguageModel(name, async () => {
        if (answer instanceof Error) throw answer;
        return { text: "The bakery now opens at seven.", promptTokens: 40, tokens: 9, cut: false, firstTokenMs: 300, ms: 700, ...answer };
      }),
  };
}

function cloudPorts(providers: { provider: Provider; model: MockLanguageModelV4; kind?: "own" | "included"; key?: string | null }[], extra: Partial<AiRunPorts> = {}) {
  const l = ledger();
  const events: AiRouteEvent[] = [];
  const ports: AiRunPorts = {
    ...l.ports,
    access: async () => null,
    chain: async () => providers.map((p) => ({ kind: p.kind ?? "included", provider: p.provider })),
    apiKey: async (c: AiKeyChoice) => {
      const p = providers.find((x) => x.provider === c.provider)!;
      return p.key === undefined ? "test-key" : p.key;
    },
    createModel: (o) => providers.find((p) => p.provider === o.provider)!.model,
    record: async (e) => void events.push(e),
    local: null,
    budget: null,
    ...extra,
  };
  return { ports, events, runs: l.runs, charged: l.charged };
}

const run = (ports: AiRunPorts, feature = "plan_explain") => runAiWith(ports, { feature, target: null, tier: "rewrite", call, messages });

describe("AI router: local first", () => {
  it("answers locally for free and records the local run", async () => {
    const local = localPort({ route: "local", model: "qwen3.5-4b", why: "smallest that passed" });
    const c = cloudPorts([{ provider: "anthropic", model: cloudModel("cloud") }], { local, record: undefined });
    const r = await run(c.ports);
    expect(r).toMatchObject({ ok: true, output: { text: "The bakery now opens at seven." } });
    expect(c.runs).toHaveLength(1);
    expect(c.runs[0]).toMatchObject({ provider: "local", model: "qwen3.5-4b", credits: 0, status: "succeeded" });
    expect(c.charged()).toBe(0);
    expect(local.events.map((e) => e.kind)).toEqual(["local"]);
  });

  it("falls back to the cloud when the local answer fails the feature's checks, logging why", async () => {
    const local = localPort({ route: "local", model: "qwen3-1.7b", why: "" }, { text: "BAD answer" });
    const cloud = cloudModel("Opening hours changed.");
    const c = cloudPorts([{ provider: "anthropic", model: cloud }], { local, record: undefined });
    const r = await run(c.ports);
    expect(r.ok).toBe(true);
    expect(c.runs.map((x) => [x.provider, x.status])).toEqual([["local", "failed"], ["anthropic", "succeeded"]]);
    expect(c.charged()).toBe(2);
    const fb = local.events.find((e) => e.kind === "fallback")!;
    expect(fb).toMatchObject({ reason: "local_failed_checks", tier: "32gb" });
    expect(fb.detail).toContain("invented a number");
  });

  it("falls back when the router's own checks fail (a refusal), and when the local model errors", async () => {
    const refusal = localPort({ route: "local", model: "m", why: "" }, { text: "I'm sorry, but I cannot help with that request." });
    const c1 = cloudPorts([{ provider: "anthropic", model: cloudModel("ok") }], { local: refusal, record: undefined });
    expect((await run(c1.ports)).ok).toBe(true);
    expect(refusal.events.find((e) => e.kind === "fallback")?.reason).toBe("local_failed_checks");

    const broken = localPort({ route: "local", model: "m", why: "" }, new Error("Not enough free memory to load the language model"));
    const c2 = cloudPorts([{ provider: "anthropic", model: cloudModel("ok") }], { local: broken, record: undefined });
    expect((await run(c2.ports)).ok).toBe(true);
    expect(broken.events.find((e) => e.kind === "fallback")?.reason).toBe("local_error");
  });

  it("goes to the cloud with the route's reason when no local model may run it", async () => {
    for (const reason of ["not_approved", "no_capable_model", "not_installed", "paused"] as const) {
      const local = localPort({ route: "cloud", reason, detail: "why" });
      const c = cloudPorts([{ provider: "openai", model: cloudModel("ok") }], { local, record: undefined });
      expect((await run(c.ports)).ok).toBe(true);
      expect(c.runs.map((x) => x.provider)).toEqual(["openai"]);
      expect(local.events.find((e) => e.kind === "fallback")?.reason).toBe(reason);
    }
  });

  it("features without a local policy go straight to the cloud", async () => {
    const local = localPort({ route: "local", model: "m", why: "" });
    const c = cloudPorts([{ provider: "anthropic", model: cloudModel("ok") }], { local, record: undefined });
    expect((await run(c.ports, "something_else")).ok).toBe(true);
    expect(c.runs.map((x) => x.provider)).toEqual(["anthropic"]);
  });
});

describe("AI router: the cloud chain", () => {
  it("tries providers in order and skips one without a key", async () => {
    const c = cloudPorts([
      { provider: "anthropic", model: cloudModel("a"), key: null },
      { provider: "openai", model: cloudModel("from openai") },
      { provider: "google", model: cloudModel("g") },
    ]);
    const r = await run(c.ports);
    expect(r).toMatchObject({ ok: true, output: { text: "from openai" } });
    expect(c.events.map((e) => [e.provider, e.outcome, e.reason])).toEqual([
      ["anthropic", "skipped", "no_key"],
      ["openai", "succeeded", null],
    ]);
  });

  it("falls through on auth, quota, rate-limit, server and timeout errors, refunding the failed attempts", async () => {
    for (const err of [apiError(401), apiError(429, "rate limited"), apiError(429, "quota exceeded"), apiError(503), Object.assign(new Error("Request timed out"), { name: "TimeoutError" })]) {
      const c = cloudPorts([
        { provider: "anthropic", model: cloudModel(null, err) },
        { provider: "google", model: cloudModel("from gemini") },
      ]);
      const r = await run(c.ports);
      expect(r).toMatchObject({ ok: true, output: { text: "from gemini" } });
      expect(c.runs.map((x) => [x.provider, x.status, x.credits - x.refunded])).toEqual([
        ["anthropic", "failed", 0],
        ["google", "succeeded", 2],
      ]);
      expect(c.charged()).toBe(2);
    }
  });

  it("does not fall through on a refusal or an answer that fails the checks", async () => {
    const refused = cloudPorts([
      { provider: "anthropic", model: cloudModel(null, apiError(400, "The request was refused by the safety system")) },
      { provider: "openai", model: cloudModel("x") },
    ]);
    expect((await run(refused.ports)).ok).toBe(false);
    expect(refused.runs.map((x) => x.provider)).toEqual(["anthropic"]);

    const rejected = cloudPorts([
      { provider: "anthropic", model: cloudModel("BAD") },
      { provider: "openai", model: cloudModel("fine") },
    ]);
    const r = await run(rejected.ports);
    expect(r.ok).toBe(false);
    expect(rejected.runs.map((x) => x.provider)).toEqual(["anthropic"]);
    // An answer that failed the checks keeps half its cost, as today.
    expect(rejected.charged()).toBe(1);
  });

  it("an empty chain says no cloud AI is set up", async () => {
    const local = localPort({ route: "cloud", reason: "not_approved", detail: "" });
    const c = cloudPorts([], { local, record: undefined });
    expect(await run(c.ports)).toEqual({ ok: false, error: NO_CLOUD_MESSAGE });
    expect(c.runs).toHaveLength(0);
    // Where there are no local models at all (the hosted web app), the old "off" message stays.
    const web = cloudPorts([]);
    expect(await run(web.ports)).toEqual({ ok: false, error: "AI is off." });
  });

  it("own-key attempts are free but still counted in the attempt log", async () => {
    const c = cloudPorts([{ provider: "anthropic", model: cloudModel("ok"), kind: "own" }]);
    expect((await run(c.ports)).ok).toBe(true);
    expect(c.charged()).toBe(0);
    expect(c.events[0]).toMatchObject({ provider: "anthropic", outcome: "succeeded" });
    expect(c.events[0]!.costUsd).toBeGreaterThan(0);
  });
});

describe("AI router: spending limits", () => {
  function budget(limits: Partial<Record<CloudProvider | "total", number>>) {
    const spent: Record<string, number> = {};
    const held: Record<string, number> = {};
    const log: string[] = [];
    let n = 0;
    const b: CloudBudget = {
      async reserve(provider, usd) {
        const total = Object.values(spent).reduce((a, x) => a + x, 0) + Object.values(held).reduce((a, x) => a + x, 0);
        if (limits.total !== undefined && total + usd > limits.total) throw new CloudLimitError("Cloud AI limit reached for December: $10 of $10. Raise it in Admin › Local AI models.", "total");
        const mine = (spent[provider] ?? 0) + (held[provider] ?? 0);
        if (limits[provider] !== undefined && mine + usd > limits[provider]!) throw new CloudLimitError(`${provider} limit reached`, "provider");
        const id = `${provider}-${++n}`;
        held[provider] = (held[provider] ?? 0) + usd;
        log.push(`reserve ${provider}`);
        return { id, usd };
      },
      async settle(h, usd) {
        const p = h.id.split("-")[0]!;
        held[p]! -= h.usd;
        spent[p] = (spent[p] ?? 0) + usd;
        log.push(`settle ${p}`);
      },
      async release(h) {
        const p = h.id.split("-")[0]!;
        held[p]! -= h.usd;
        log.push(`release ${p}`);
      },
    };
    return { b, spent, held, log };
  }

  it("reserves before each call, settles from the reported usage and releases on failure", async () => {
    const { b, spent, held, log } = budget({ total: 10 });
    const c = cloudPorts([{ provider: "anthropic", model: cloudModel(null, apiError(500)) }, { provider: "openai", model: cloudModel("ok") }], { budget: b });
    expect((await run(c.ports)).ok).toBe(true);
    expect(log).toEqual(["reserve anthropic", "release anthropic", "reserve openai", "settle openai"]);
    expect(held.anthropic).toBeCloseTo(0);
    // 1,000 tokens in and 200 out at gpt-5.4-mini's price (rewrite tier).
    expect(spent.openai).toBeCloseTo(costOf(priceOf("openai", "gpt-5.4-mini"), 1000, 200));
    expect(c.events.find((e) => e.provider === "openai")!.costUsd).toBeCloseTo(spent.openai!);
  });

  it("skips a provider over its own limit and tries the next", async () => {
    const { b } = budget({ anthropic: 0, total: 10 });
    const c = cloudPorts([{ provider: "anthropic", model: cloudModel("a") }, { provider: "google", model: cloudModel("from gemini") }], { budget: b });
    expect(await run(c.ports)).toMatchObject({ ok: true, output: { text: "from gemini" } });
    expect(c.events[0]).toMatchObject({ provider: "anthropic", reason: "provider_limit" });
    expect(c.charged()).toBe(2);
  });

  it("stops the cloud at the total limit with the owner's message", async () => {
    const { b } = budget({ total: 0 });
    const c = cloudPorts([{ provider: "anthropic", model: cloudModel("a") }, { provider: "openai", model: cloudModel("b") }], { budget: b });
    const r = await run(c.ports);
    expect(r).toEqual({ ok: false, error: "Cloud AI limit reached for December: $10 of $10. Raise it in Admin › Local AI models." });
    expect(c.runs.map((x) => x.provider)).toEqual(["anthropic"]);
    expect(c.charged()).toBe(0);
  });

  it("refuses the cloud call when there is no budget to hold from (no relay)", async () => {
    const offline: CloudBudget = {
      reserve: async () => {
        throw new CloudLimitError("climbOS couldn't reach the team's budget, so it didn't call a cloud AI. It answers locally or waits until this Mac is back online.", "no_budget");
      },
      settle: async () => undefined,
      release: async () => undefined,
    };
    const c = cloudPorts([{ provider: "anthropic", model: cloudModel("a") }, { provider: "openai", model: cloudModel("b") }], { budget: offline });
    const r = await run(c.ports);
    expect(r.ok).toBe(false);
    expect(c.runs).toHaveLength(1);
  });
});

describe("route choice", () => {
  const m = (tier: ModelResult["tier"], bytes: number, score: number, totalMs: number, approved = true): ModelResult => ({
    tier,
    bytes,
    params: 0,
    activeParams: 0,
    examples: 10,
    passRate: 1,
    score,
    firstTokenMs: 300,
    totalMs,
    tokensPerSecond: 30,
    memoryMb: 1,
    approved,
    why: "",
  });
  const gate: GateResults = {
    ...LOCAL_AI_GATE,
    features: {
      plan_explain: { baseline: "fixture", baselineScore: 1, models: { small: m("16gb", 1e9, 0.82, 4000), mid: m("24gb", 5e9, 0.9, 6000), big: m("32gb", 20e9, 0.91, 3000), weak: m("16gb", 5e8, 0.4, 900, false) } },
      advisor_ask: { baseline: "fixture", baselineScore: 1, models: { big: m("32gb", 20e9, 0.9, 3000) } },
    },
  };
  const rt = (over: Partial<LocalRuntime> = {}): LocalRuntime => ({ tier: "32gb", paused: null, installed: ["small", "mid", "big", "weak"], loaded: null, ...over });

  it("Balanced picks the smallest approved model, even on a big Mac", () => {
    expect(routeAi({ feature: "plan_explain", mode: "balanced", runtime: rt(), gate })).toMatchObject({ route: "local", model: "small" });
  });
  it("Faster picks the quickest approved model; Higher quality moves up only for a meaningful gain", () => {
    expect(routeAi({ feature: "plan_explain", mode: "faster", runtime: rt(), gate })).toMatchObject({ model: "big" });
    // mid scores 0.08 more than small (meaningful); big only 0.01 more than mid.
    expect(routeAi({ feature: "plan_explain", mode: "quality", runtime: rt(), gate })).toMatchObject({ model: "mid" });
  });
  it("reuses an approved model that is already loaded instead of swapping", () => {
    expect(routeAi({ feature: "plan_explain", mode: "balanced", runtime: rt({ loaded: "mid" }), gate })).toMatchObject({ route: "local", model: "mid" });
    expect(routeAi({ feature: "plan_explain", mode: "balanced", runtime: rt({ loaded: "weak" }), gate })).toMatchObject({ model: "small" });
  });
  it("the memory tier is a ceiling, and weaker Macs fall back with the need logged", () => {
    expect(routeAi({ feature: "advisor_ask", mode: "balanced", runtime: rt({ tier: "16gb" }), gate })).toMatchObject({ route: "cloud", reason: "no_capable_model", needTier: "32gb" });
    expect(routeAi({ feature: "advisor_ask", mode: "balanced", runtime: rt({ tier: "16gb" }), gate, handoff: { available: () => true } })).toMatchObject({ route: "handoff", needTier: "32gb" });
  });
  it("not approved, not installed and paused each say why", () => {
    expect(routeAi({ feature: "outreach_label", mode: "balanced", runtime: rt(), gate })).toMatchObject({ route: "cloud", reason: "not_approved" });
    expect(routeAi({ feature: "plan_explain", mode: "balanced", runtime: rt({ installed: [] }), gate })).toMatchObject({ route: "cloud", reason: "not_installed" });
    expect(routeAi({ feature: "plan_explain", mode: "balanced", runtime: rt({ paused: "On battery at 12%" }), gate })).toMatchObject({ route: "cloud", reason: "paused", detail: "On battery at 12%" });
  });
  it("task needs give each AI job its tier", () => {
    const needs = aiTaskNeeds(gate);
    expect(needs.plan_explain).toEqual({ tier: "16gb", model: "small", kind: "interactive" });
    expect(needs.advisor_ask.tier).toBe("32gb");
    expect(needs.outreach_label.tier).toBeNull();
    expect(jobTierNeed("outreach_sync", gate)).toBeNull();
  });
});

describe("local model and checks", () => {
  it("shows the schema to the model and constrains the answer to it", async () => {
    let seen: { messages: { role: string; content: string }[]; schema?: Record<string, unknown> } | null = null;
    const model = new LocalLanguageModel("m", async (req) => {
      seen = req;
      return { text: '{"label":"out_of_office"}', promptTokens: 30, tokens: 8, cut: false, firstTokenMs: 200, ms: 400 };
    });
    const r = await model.doGenerate({
      prompt: [
        { role: "system", content: "Label replies." },
        { role: "user", content: [{ type: "text", text: "I'm away until Monday." }] },
      ],
      responseFormat: { type: "json", schema: { $schema: "http://json-schema.org/draft-07/schema#", type: "object", properties: { label: { type: "string", description: "The reply's kind" } } } },
      maxOutputTokens: 50,
    });
    expect(seen!.schema).toEqual({ type: "object", properties: { label: { type: "string", description: "The reply's kind" } } });
    expect(seen!.messages[0]!.content).toContain("The reply's kind");
    expect(r.content[0]).toEqual({ type: "text", text: '{"label":"out_of_office"}' });
    expect(model.calls[0]).toMatchObject({ firstTokenMs: 200, tokens: 8 });
    expect(toMessages({ prompt: [{ role: "user", content: [{ type: "text", text: "Hi" }] }] })).toEqual([{ role: "user", content: "Hi" }]);
  });

  it("checks length, refusals and language", () => {
    expect(checkLocalAnswer("outreach_label", { label: "x".repeat(500) }, "")).toMatchObject({ ok: false, check: "length" });
    expect(checkLocalAnswer("plan_explain", { summary: "As an AI language model, I can't know your sales." }, "")).toMatchObject({ ok: false, check: "refusal" });
    const en = "Write a short note for the owner of the bakery about the new opening hours and what that means for the customers in the morning.";
    const de = "Die Bäckerei hat jetzt am Morgen früher geöffnet, und die Kunden können das Brot schon um sieben Uhr abholen, wenn sie es wollen.";
    expect(languageOf(en)).toBe("en");
    expect(languageOf(de)).toBe("de");
    expect(checkLocalAnswer("plan_explain", { summary: de }, en)).toMatchObject({ ok: false, check: "language" });
    expect(checkLocalAnswer("plan_explain", { summary: "Opens at seven." }, en)).toEqual({ ok: true });
  });
});

describe("chain settings, errors and prices", () => {
  it("repairs a stored chain and orders by it", () => {
    expect(parseCloudChain(null)).toEqual(DEFAULT_CLOUD_CHAIN);
    expect(parseCloudChain({ order: ["google", "bogus", "google"], off: ["openai"] })).toEqual({ order: ["google", "anthropic", "openai"], off: ["openai"] });
    expect(chainOrder({ order: ["google", "anthropic", "openai"], off: ["openai"] }, (p) => p !== "anthropic")).toEqual(["google"]);
  });

  it("classifies provider errors", () => {
    expect(classifyCloudError(apiError(401))).toBe("auth");
    expect(classifyCloudError(apiError(429, "Rate limit"))).toBe("rate_limit");
    expect(classifyCloudError(apiError(429, "You exceeded your current quota"))).toBe("quota");
    expect(classifyCloudError(apiError(529))).toBe("server");
    expect(classifyCloudError(new CloudLimitError("x", "provider"))).toBe("provider_limit");
    expect(classifyCloudError(new CloudLimitError("x", "total"))).toBe("total_limit");
    expect(classifyCloudError(apiError(400, "blocked by content policy"))).toBe("refusal");
  });

  it("every default model has a price", () => {
    for (const [provider, tiers] of Object.entries(DEFAULT_MODELS)) {
      for (const id of Object.values(tiers)) expect(MODEL_PRICES[provider as Provider][id], `${provider}/${id}`).toBeDefined();
    }
    // Haiku's long-prompt price applies above 100,000 tokens.
    expect(costOf(priceOf("anthropic", "claude-haiku-5-5"), 200_000, 0)).toBeCloseTo(0.1);
  });

  it("every AI feature has a local policy", () => {
    expect(Object.keys(LOCAL_FEATURES)).toHaveLength(14);
  });
});
