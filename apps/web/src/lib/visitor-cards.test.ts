import { describe, expect, test } from "vitest";
import raw from "@climbos/engine/shared/examples.json" with { type: "json" };
import type { Run } from "@climbos/engine";
import { cardOf, cardsHtml } from "./visitor-cards";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as Run;

describe("visitor cards", () => {
  test("escape what came from the test and leave out gender and income", () => {
    const v = { ...run.visits[0]!, persona: { ...run.visits[0]!.persona, name: "<script>alert(1)</script>", gender: "Zorgender", income: "high" as const } };
    const html = cardsHtml([v], "Shop & Co");
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("Shop &amp; Co");
    expect(html).not.toContain("Zorgender");
    expect(html).not.toMatch(/income/i);
    expect(html).toContain("simulated by AI");
  });
  test("say what each visitor did and said", () => {
    const done = run.visits.find((v) => v.interview)!, c = cardOf(done);
    expect(c.did).toMatch(/^\d+ steps? on \d+ pages?\. Left: /);
    expect(c.traits).toHaveLength(10);
    expect(c.said.map(([k]) => k)).toContain("Best");
  });
});
