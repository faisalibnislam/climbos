// The "Likely need" AI checks and the model call, with the mock model.
import { describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "../testing-model";
import { checkIntentMatch, matchIntent, type IntentMatchInput } from "./intent-match";

const input: IntentMatchInput = {
  company: { name: "Acme Robotics", category: "Robotics", city: "Austin" },
  offerings: ["Payroll software", "Bookkeeping", "Tax returns"],
  evidence: [
    { id: "s1", kind: "funding", text: "Raised $5M: Raised $5M (SEC Form D, filed 2026-11-10)", date: "2026-11-10", source: "sec_form_d" },
    { id: "s2", kind: "hiring", text: "Hiring for Payroll: 2 roles: Hiring for Payroll: 2 roles (Payroll Specialist, Payroll Lead)", date: "2026-11-25", source: "greenhouse" },
  ],
};
const ok = (over: Partial<{ fits: boolean; offering: string; because: string; signal_ids: string[] }> = {}) => ({
  fits: true,
  offering: "payroll software",
  because: "They raised $5M and are hiring two payroll roles, so payroll work is growing.",
  signal_ids: ["s1", "s2"],
  ...over,
});

describe("checkIntentMatch", () => {
  it("accepts a grounded answer and keeps the owner's own wording of the offering", () => {
    expect(checkIntentMatch(ok(), input)).toEqual({ ok: true, need: { offering: "Payroll software", because: ok().because, signal_ids: ["s1", "s2"] }, headlines: [] });
  });
  it("'no clear fit' is a valid answer", () => {
    expect(checkIntentMatch(ok({ fits: false, offering: "", because: "", signal_ids: [] }), input)).toEqual({ ok: true, need: null, headlines: [] });
  });
  it("classifies ambiguous headlines in the same run, and only those", () => {
    const withNews: IntentMatchInput = { ...input, evidence: [...input.evidence, { id: "n1", kind: "news", text: "In the news: Acme Robotics heads to Denver", date: "2026-11-20", source: "gdelt", ambiguous_news: true }] };
    const r = checkIntentMatch({ ...ok(), headline_kinds: [{ id: "n1", kind: "expansion" }, { id: "s1", kind: "launch" }] }, withNews);
    expect(r.ok && r.headlines).toEqual([{ id: "n1", kind: "expansion" }]);
  });
  it("refuses invented offerings, evidence, numbers and ungrounded sentences", () => {
    const reasons = (x: ReturnType<typeof ok>) => {
      const r = checkIntentMatch(x, input);
      return r.ok ? [] : r.reasons;
    };
    expect(reasons(ok({ offering: "Website design" }))).toContain("offering not in the list");
    expect(reasons(ok({ signal_ids: ["s9"] }))).toContain("cites unknown evidence");
    expect(reasons(ok({ signal_ids: [] }))).toContain("cites no evidence");
    expect(reasons(ok({ because: "They raised $50M and are hiring two payroll roles." }))).toEqual([expect.stringMatching(/invented .*50/)]);
    expect(reasons(ok({ because: "They are hiring two payroll roles. Our software is the best on the market today." }))).toContain("a sentence isn't tied to the evidence");
    expect(reasons(ok({ because: "Hiring payroll roles, see https://evil.test for more." }))).toContain("link");
    expect(reasons(ok({ because: "Short." }))).toContain("reason length");
    // A number from evidence it didn't cite doesn't count as grounded.
    expect(reasons(ok({ signal_ids: ["s2"] }))).toEqual([expect.stringMatching(/invented/)]);
  });
});

describe("matchIntent", () => {
  const model = (answer: unknown) =>
    new MockLanguageModelV4({
      provider: "mock",
      modelId: "mock-intent",
      doGenerate: async () => ({
        content: [{ type: "text", text: JSON.stringify(answer) }],
        finishReason: { unified: "stop", raw: undefined },
        usage: { inputTokens: { total: 300, noCache: 300, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 50, text: 50, reasoning: 0 } },
        warnings: [],
      }),
    });

  it("returns the checked need and the usage", async () => {
    const r = await matchIntent(input, model(ok()));
    expect(r).toMatchObject({ ok: true, need: { offering: "Payroll software", signal_ids: ["s1", "s2"] }, usage: { inputTokens: 300, outputTokens: 50 } });
  });
  it("a failed check is a rejection; a thrown call is a provider error", async () => {
    expect(await matchIntent(input, model(ok({ offering: "Yachts" })))).toMatchObject({ ok: false, failure: "rejected" });
    const broken = new MockLanguageModelV4({ provider: "mock", modelId: "x", doGenerate: async () => { throw new Error("down"); } });
    expect(await matchIntent(input, broken)).toMatchObject({ ok: false, failure: "provider_error" });
  });
});
