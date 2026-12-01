// Self-test for the quality gate's labelled cases: every feature has at least
// three, ids are unique, and each case's hand-written reference answer passes
// the feature's real production checks and scores well on its own rubric.
// A mock model stands in; nothing calls a network API.

import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { LOCAL_FEATURES, type LocalAiFeature } from "../src/ai/local/features";
import { GATE_CASES } from "./cases";

/** A model that answers every call with `text`. */
const answering = (text: string) =>
  new MockLanguageModelV4({
    provider: "mock",
    modelId: "mock-reference",
    doGenerate: async () => ({
      content: [{ type: "text", text }],
      finishReason: { unified: "stop", raw: undefined },
      usage: { inputTokens: { total: 200, noCache: 200, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 60, text: 60, reasoning: 0 } },
      warnings: [],
    }),
  });

describe("gate cases", () => {
  it("covers every local AI feature with at least three cases, under unique ids", () => {
    const features = Object.keys(LOCAL_FEATURES) as LocalAiFeature[];
    const count = (f: LocalAiFeature) => GATE_CASES.filter((c) => c.feature === f).length;
    expect(Object.fromEntries(features.map((f) => [f, count(f) >= 3]))).toEqual(Object.fromEntries(features.map((f) => [f, true])));
    expect(new Set(GATE_CASES.map((c) => c.id)).size).toBe(GATE_CASES.length);
    expect(GATE_CASES.every((c) => features.includes(c.feature))).toBe(true);
  });

  it.each(GATE_CASES.map((c) => [c.id, c] as const))("%s: the reference answer passes the production call and scores well", async (_, c) => {
    const outcome = await c.run(answering(c.referenceAnswer()));
    if (!outcome.ok) throw new Error(`rejected: ${outcome.reason}`);
    expect(outcome.usage.inputTokens).toBe(200);
    expect(c.score(outcome.output)).toBeGreaterThan(0.5);
  });

  it("scores an empty or wrong answer low", async () => {
    for (const c of GATE_CASES) expect(c.score(null)).toBeLessThan(0.5);
  });
});
