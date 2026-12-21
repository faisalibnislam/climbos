// A finding moved to "Check with people" keeps its detail, with the reason under it.
import { expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Run } from "@climbos/engine";

vi.mock("./useful-vote", () => ({ UsefulVote: () => null }));
const { Unsure } = await import("./report");

const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const f = { ...example.run.analysis!.findings[0]!, id: "U1", title: "Odd button", detail: "The button looked like text.", shownWhy: "No quote and screen back this up." };
const run: Run = { ...example.run, analysis: { ...example.run.analysis!, unsure: [f] } };

test("an unsure finding shows its detail and the reason beneath it, in a valid list", () => {
  const out = renderToStaticMarkup(<Unsure run={run} id="abc" />);
  expect(out).toContain("The button looked like text.");
  expect(out.indexOf("The button looked like text.")).toBeLessThan(out.indexOf("No quote and screen back this up."));
  expect(out).not.toContain("<li><ul");
  expect(out).not.toMatch(/<li[^>]*><ul/);
});
