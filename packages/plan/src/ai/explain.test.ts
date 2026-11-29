import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { buildPlan, validatePlan, type Plan } from "../index";
import { NOW, localAudit, localProfile, localSpeed } from "../test/fixtures";
import { DEFAULT_MODELS, checkRewrite, createModel, explainPlan, numbersIn, type Explanation } from "./index";

const plan: Plan = buildPlan({ audit: localAudit, profile: localProfile, pageSpeed: localSpeed, now: NOW });

function mockReturning(text: string) {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text }],
      finishReason: { unified: "stop", raw: undefined },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 10, text: 10, reasoning: 0 },
      },
      warnings: [],
    }),
  });
}

/** A well-behaved rewrite: same figures, every evidence ref echoed back. */
function goodExplanation(): Explanation {
  return {
    intro: `We looked at 12 pages on brightplumbing.example and picked ${plan.items.length} things to do. The first is your Google Business Profile.`,
    items: plan.items.map((i) => ({
      key: i.key,
      why: i.why.replace("we checked", "we looked at"),
      evidenceRefs: i.evidence.map((e) => e.ref),
    })),
  };
}

describe("explainPlan", () => {
  it("uses rewrites that keep the facts, and leaves numbers and evidence alone", async () => {
    const model = mockReturning(JSON.stringify(goodExplanation()));
    const result = await explainPlan(plan, localProfile, model);
    expect(result.rejected).toEqual([]);
    expect(result.usedAi).toBe(true);
    expect(result.accepted).toContain("summary");
    expect(result.plan.summary).toContain("We looked at 12 pages");
    expect(result.plan.items[1]?.why).toContain("we looked at");
    result.plan.items.forEach((item, n) => {
      const before = plan.items[n]!;
      expect({ ...item, why: before.why }).toEqual(before);
    });
    expect(validatePlan(result.plan, localAudit, { pageSpeed: localSpeed, profile: localProfile }).ok).toBe(true);
    // The model saw the plan, and no network was used.
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("rejects a rewrite that invents a number and keeps the template text", async () => {
    const out = goodExplanation();
    const target = out.items.find((i) => i.key === "seo-titles-descriptions")!;
    target.why = "7 of the 12 pages we checked have weak titles. Fixing them usually brings 35% more clicks.";
    const result = await explainPlan(plan, localProfile, mockReturning(JSON.stringify(out)));
    const original = plan.items.find((i) => i.key === "seo-titles-descriptions")!;
    expect(result.plan.items.find((i) => i.key === "seo-titles-descriptions")!.why).toBe(original.why);
    const rejection = result.rejected.find((r) => r.target === "seo-titles-descriptions");
    expect(rejection?.reasons.join()).toContain("adds numbers not in the input: 35");
    expect(result.accepted).toContain("seo-broken-pages");
  });

  it("rejects an intro with new numbers or multipliers", async () => {
    for (const intro of [
      "We checked 12 pages and found 8 things. Customers are 70% more likely to call.",
      `We checked 12 pages and found ${plan.items.length} things. This could double your calls.`,
    ]) {
      const result = await explainPlan(plan, localProfile, mockReturning(JSON.stringify({ ...goodExplanation(), intro })));
      expect(result.plan.summary).toBe(plan.summary);
      expect(result.rejected.some((r) => r.target === "summary")).toBe(true);
    }
  });

  it("rejects rewrites that drop evidence or cited figures", async () => {
    const out = goodExplanation();
    const broken = out.items.find((i) => i.key === "seo-broken-pages")!;
    broken.evidenceRefs = ["broken-page"];
    const speed = out.items.find((i) => i.key === "cro-page-speed")!;
    speed.why = "Your site is slow on phones, which costs you visitors.";
    const result = await explainPlan(plan, localProfile, mockReturning(JSON.stringify(out)));
    const reasons = Object.fromEntries(result.rejected.map((r) => [r.target, r.reasons.join("; ")]));
    expect(reasons["seo-broken-pages"]).toContain("drops evidence: broken-internal-link");
    expect(reasons["cro-page-speed"]).toContain("drops figures from the original");
  });

  it("ignores keys that aren't in the plan", async () => {
    const out = goodExplanation();
    out.items.push({ key: "seo-made-up", why: "Do something.", evidenceRefs: [] });
    const result = await explainPlan(plan, localProfile, mockReturning(JSON.stringify(out)));
    expect(result.plan.items.map((i) => i.key)).toEqual(plan.items.map((i) => i.key));
    expect(result.rejected).toEqual([{ target: "seo-made-up", reasons: ["not an item in the plan"] }]);
  });

  it("falls back to the template plan when the model fails or returns junk", async () => {
    const failing = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("offline");
      },
    });
    for (const model of [failing, mockReturning("not json"), mockReturning(JSON.stringify({ intro: 3 }))]) {
      const result = await explainPlan(plan, localProfile, model, { maxRetries: 0 });
      expect(result.usedAi).toBe(false);
      expect(result.plan).toEqual(plan);
      expect(result.rejected[0]?.target).toBe("model");
    }
  });
});

describe("checkRewrite and numbersIn", () => {
  it("normalises digits and spelled-out numbers", () => {
    expect([...numbersIn("1,200 visits, 2.50 seconds, seven pages")].sort()).toEqual(["1200", "2.5", "7"]);
  });

  it("rejects hype", () => {
    expect(checkRewrite({ text: "This will skyrocket your sales.", original: "", allowedSource: "", maxChars: 200 })).toEqual([
      'uses hype ("skyrocket")',
    ]);
  });
});

describe("createModel", () => {
  it("builds each provider's model with the cheap default, without calling it", () => {
    for (const provider of ["anthropic", "openai", "google"] as const) {
      const model = createModel({ provider, apiKey: "test-key" });
      expect(typeof model === "object" && model.modelId).toBe(DEFAULT_MODELS[provider].rewrite);
    }
    const custom = createModel({ provider: "anthropic", apiKey: "test-key", model: "claude-sonnet-5" });
    expect(typeof custom === "object" && custom.modelId).toBe("claude-sonnet-5");
    expect(() => createModel({ provider: "openai", apiKey: " " })).toThrow();
  });
});
