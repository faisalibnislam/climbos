import { describe, expect, it } from "vitest";
import { LOCAL_AI_GATE, type LocalGenerated } from "../../../../../packages/plan/src/ai";
import type { GateCase } from "../../../../../packages/plan/quality/cases";
import { GateStopped, runLlmGate } from "./gate-run";

const answer = (text: string): LocalGenerated => ({ text, promptTokens: 10, tokens: 5, cut: false, loadMs: 0, firstTokenMs: 200, tokensPerSecond: 40, ms: 300, peakMemory: 3 * 2 ** 30 });

/** Cases that call the model once through generateText-free paths: the case asks the model directly. */
function cases(): GateCase[] {
  const mk = (feature: GateCase["feature"], id: string, good: boolean): GateCase => ({
    feature,
    id,
    async run(model) {
      // The LocalLanguageModel records each call's timings; one call is enough here.
      await (model as unknown as { doGenerate(o: unknown): Promise<unknown> }).doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "Label this reply." }] }] });
      const usage = { inputTokens: 10, outputTokens: 5 } as never;
      return good ? { ok: true as const, output: { label: "interested" }, usage } : { ok: false as const, reason: "invalid label", usage };
    },
    score: () => 0.9,
    referenceAnswer: () => "interested",
  });
  return [mk("outreach_label", "a", true), mk("outreach_label", "b", true), mk("outreach_first_line", "c", false)];
}

describe("the AI gate on this Mac", () => {
  it("runs each case through the model, waits while the Mac is busy, and returns each feature's verdict", async () => {
    const calls: unknown[] = [];
    let waits = 0;
    const steps: string[] = [];
    const out = await runLlmGate({
      name: "qwen3.7-3b",
      tier: "16gb",
      bytes: 2.1e9,
      params: 3,
      activeParams: 3,
      bar: LOCAL_AI_GATE.bar,
      cases: cases(),
      generate: async (req) => {
        calls.push(req);
        return answer("interested");
      },
      ready: async () => void waits++,
      progress: (done, total, what) => steps.push(`${done}/${total} ${what}`),
    });
    // A warm-up load, then one call per case.
    expect(calls).toHaveLength(4);
    expect(waits).toBe(4);
    expect(steps[0]).toBe("0/4 Loading qwen3.7-3b");
    expect(steps.at(-1)).toBe("4/4 Done");
    expect(out.outreach_label).toMatchObject({ approved: true, passRate: 1, score: 0.9, examples: 2, tier: "16gb", bytes: 2.1e9, memoryMb: 3072 });
    expect(out.outreach_first_line).toMatchObject({ approved: false, passRate: 0 });
    expect(out.outreach_first_line!.why).toMatch(/passed 0% of checks/);
  });

  it("stops between cases when asked", async () => {
    let n = 0;
    await expect(
      runLlmGate({ name: "m", tier: "16gb", bytes: 1, params: 1, activeParams: 1, bar: LOCAL_AI_GATE.bar, cases: cases(), generate: async () => answer("ok"), stopped: () => ++n > 1 }),
    ).rejects.toBeInstanceOf(GateStopped);
  });
});
