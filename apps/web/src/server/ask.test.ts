// Smart search with a stand-in for Claude: nothing here reaches Anthropic.
import { describe, expect, test } from "vitest";
import type { Brain, Request } from "@climbos/engine";
import { plan, rank, SEARCH_MODEL, type Candidate } from "./ask";

const brain = (answers: object[], seen: Request[] = []): Brain => ({
  async send(request) { seen.push(request); return { content: [{ type: "text", text: JSON.stringify(answers.shift()) }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: request.model }; },
});
const signal = new AbortController().signal;
const found: Candidate[] = [
  { id: "r1", type: "reports", title: "Prices scare people off", detail: "", host: "shop.com", date: 0, score: 52, href: "/app/tests/a" },
  { id: "v2", type: "visitors", title: "Mia Hart", detail: "Left: too expensive", host: "shop.com", date: 0, score: null, href: "/app/tests/a?tab=visitors&visitor=V01&step=1" },
];

describe("smart search", () => {
  test("turns a question into filters with Haiku, leaving out what wasn't asked", async () => {
    const seen: Request[] = [];
    const p = await plan(brain([{ types: ["visitors"], hosts: ["https://www.Shop.com/pricing"], terms: ["price", "expensive"], min_score: -1, max_score: -1, max_technical: -1, severities: [], leave_reasons: ["too_expensive"], days: 30 }], seen), "visitors who left because of price", "2026-12-21", signal);
    expect(seen[0]!.model).toBe(SEARCH_MODEL);
    expect(p).toEqual({ types: ["visitors"], hosts: ["www.shop.com"], terms: ["price", "expensive"], minScore: undefined, maxScore: undefined, maxTechnical: undefined, severities: [], leave: ["too_expensive"], days: 30 });
  });
  test("keeps only real candidates, once each, with their links", async () => {
    const r = await rank(brain([{ summary: "Mia left over price.", picks: [{ id: "v2", reason: "Left because it cost too much" }, { id: "x9", reason: "made up" }, { id: "v2", reason: "again" }] }]), "price", found, signal);
    expect(r.picks).toEqual([{ ...found[1], reason: "Left because it cost too much" }]);
  });
  test("says which candidates come from a competitor's site, and keeps the mark on a pick", async () => {
    const seen: Request[] = [], r = await rank(brain([{ summary: "Theirs.", picks: [{ id: "r1", reason: "Prices" }] }], seen), "price", [{ ...found[0]!, competitor: true }, found[1]!], signal);
    expect(JSON.stringify(seen[0]!.messages).match(/shop\.com \(a competitor’s site\)/g)).toHaveLength(1);
    expect(r.picks[0]!.competitor).toBe(true);
  });
  test("asks Claude nothing when there is nothing to rank", async () => {
    const seen: Request[] = [];
    expect((await rank(brain([], seen), "price", [], signal)).picks).toEqual([]);
    expect(seen).toEqual([]);
  });
  test("an unreadable answer is an error, not an empty result", async () => {
    await expect(plan(brain([{ nope: true }]), "x", "2026-12-21", signal)).rejects.toThrow("couldn’t be read");
  });
});
