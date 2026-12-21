// Asking the whole group with a stand-in for Claude: nothing here reaches Anthropic.
import { describe, expect, test } from "vitest";
import raw from "@climbos/engine/shared/examples.json" with { type: "json" };
import { completed, type Brain, type Request, type Run } from "@climbos/engine";
import { askEveryone, askLabel, AT_ONCE } from "./ask-all";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const example = (raw as any).run as Run;
const signal = new AbortController().signal;

describe("asking the whole group", () => {
  test("everyone who finished answers once, a few at a time, from their own visit only", async () => {
    // Distinctive gender and income, to see that neither reaches a prompt.
    const run: Run = { ...example, visits: example.visits.map((v) => ({ ...v, persona: { ...v.persona, gender: "Zorgender", income: "high" as const } })) };
    const seen: Request[] = [];
    let open = 0, most = 0;
    const brain: Brain = { async send(r) { seen.push(r); open++; most = Math.max(most, open); await new Promise((f) => setTimeout(f, 5)); open--; return { content: [{ type: "text", text: JSON.stringify({ answer: "The price." }) }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } };
    const before = [{ visit: completed(run)[0]!.id, question: "Earlier?", answer: "Yes." }];
    const out = await askEveryone(brain, "claude-haiku-5-5", run, before, "What almost made you leave?", signal);
    expect(out.map((x) => x.visit)).toEqual(completed(run).map((v) => v.id));
    expect(out.every((x) => "answer" in x && x.answer === "The price.")).toBe(true);
    expect(most).toBeLessThanOrEqual(AT_ONCE);
    const text = JSON.stringify(seen);
    expect(text).not.toContain("Zorgender");
    expect(text).not.toMatch(/income/i);
    expect(seen[0]!.messages.map((m) => m.content)).toEqual(["Earlier?", JSON.stringify({ answer: "Yes." }), "What almost made you leave?"]);
    expect(seen[1]!.messages).toHaveLength(1);
  });
  test("one failed answer doesn't lose the others", async () => {
    let n = 0;
    const brain: Brain = { async send(r) { if (n++ === 1) throw new Error("Claude is busy."); return { content: [{ type: "text", text: JSON.stringify({ answer: "Fine." }) }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } };
    const out = await askEveryone(brain, "m", example, [], "Why?", signal);
    expect(out.filter((x) => "error" in x)).toHaveLength(1);
    expect(out.filter((x) => "answer" in x)).toHaveLength(completed(example).length - 1);
  });
  test("the Spending line names how many were asked and the question", () => {
    expect(askLabel(12, "  What almost   made you leave? ")).toBe("Asked 12 visitors: What almost made you leave?");
    expect(askLabel(1, "x".repeat(200))).toMatch(/^Asked 1 visitor: x{79}…$/);
  });
});
