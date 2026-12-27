// The parts of a report's overview that stand side by side.
import { expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as E.Run, one = run.analysis!.findings[0]!;
it("with more than eight problems, the line about the rest stays under the list, and the grid beside both", () => {
  const many: E.Run = { ...run, analysis: { ...run.analysis!, findings: Array.from({ length: 11 }, (_, i) => ({ ...one, id: `F${i}`, title: `Problem ${i}` })) } };
  const html = E.overview(many), two = html.slice(html.indexOf("<div class=rf-two>"));
  // Two parts, not three: the list with its line, and the grid.
  expect(two).toMatch(/^<div class=rf-two><div><ol class=rf-list>.*?<\/ol><p class=rf-note>3 smaller problems more under Findings\.<\/p><\/div><div><div class=rf-grid>/s);
});
