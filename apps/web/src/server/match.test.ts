// The matching pass of an audience test with a stand-in for Claude: nothing here reaches Anthropic.
import { describe, expect, test } from "vitest";
import type { Brain, Finding, Request, Run } from "@climbos/engine";
import { looseFindings, MATCH_MODEL, matchFindings, type Loose } from "./match";

const brain = (answers: object[], seen: Request[] = []): Brain => ({
  async send(request) { seen.push(request); return { content: [{ type: "text", text: JSON.stringify(answers.shift()) }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: request.model }; },
});
const signal = new AbortController().signal;
const finding = (id: string, title: string, problem?: string): Finding => ({ id, title, area: "pricing", severity: "high", detail: "", recommendation: "", effort: "small", visitors: ["V01"], evidence: [], ...(problem ? { problem } : {}) });
const run = (findings: Finding[]) => ({ analysis: { findings } }) as unknown as Run;
const loose: Loose[] = [
  { key: "a/F1", audience: 0, title: "Prices are hidden", detail: "", area: "pricing" },
  { key: "a/F2", audience: 0, title: "Menu is small", detail: "", area: "navigation" },
  { key: "b/F1", audience: 1, title: "No price on the plans page", detail: "", area: "pricing" },
  { key: "b/F2", audience: 1, title: "Tiny menu", detail: "", area: "navigation" },
];

describe("matching findings across audiences", () => {
  test("only findings without a shared problem key are sent", () => {
    const parts = [{ uuid: "a", run: run([finding("F1", "Prices", "price"), finding("F2", "Menu")]) }, { uuid: "b", run: run([finding("F1", "Price", "price"), finding("F2", "Logo")]) }];
    expect(looseFindings(parts).map((l) => l.key)).toEqual(["a/F2", "b/F2"]);
  });
  test("asks Haiku once and keeps groups of different audiences, each finding once", async () => {
    const seen: Request[] = [];
    const groups = await matchFindings(brain([{ same: [{ ids: ["F1", "F3"] }, { ids: ["F2", "F1", "F4"] }, { ids: ["F2", "F2"] }, { ids: ["F9", "F4"] }] }], seen), loose, signal);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.model).toBe(MATCH_MODEL);
    // F1 is used already in the second group, and a group needs two audiences.
    expect(groups).toEqual([["a/F1", "b/F1"], ["a/F2", "b/F2"]]);
  });
  test("asks nothing when only one audience has findings to match", async () => {
    const seen: Request[] = [];
    expect(await matchFindings(brain([], seen), loose.filter((l) => l.audience === 0), signal)).toEqual([]);
    expect(seen).toEqual([]);
  });
  test("an unreadable answer is an error, not an empty result", async () => {
    await expect(matchFindings(brain([{ nope: true }]), loose, signal)).rejects.toThrow("couldn’t be read");
  });
});
