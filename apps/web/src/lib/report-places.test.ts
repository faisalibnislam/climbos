// A report's tabs: none is ever empty, older addresses still lead somewhere, and a comment finds the words it is about.
import { expect, test } from "vitest";
import raw from "@climbos/engine/shared/examples.json" with { type: "json" };
import { completed, reportPieces, type Run } from "@climbos/engine";
import { quoteTab, sectionTab, tabAsked, tabsOf } from "./report-places";

const run = (raw as unknown as { run: Run }).run, pieces = reportPieces(run), tabs = tabsOf(run, pieces), names = (r: Run) => tabsOf(r, reportPieces(r)).map((t) => t.title);
test("a website's report has six tabs, with how many problems and people", () => {
  expect(names(run)).toEqual(["Summary", "Problems", "People", "Pages", "Grade", "Compare"]);
  expect(tabs.find((t) => t.id === "findings")!.count).toBe(run.analysis!.findings.length); expect(tabs.find((t) => t.id === "visitors")!.count).toBe(completed(run).length);
});
test("a tab with nothing in it isn't there", () => {
  expect(names({ ...run, setup: { ...run.setup, quick: true } })).toEqual(["Summary", "People"]);
  const bare = { ...run, analysis: null, audit: null } as unknown as Run; expect(names(bare)).not.toContain("Pages");
});
test("addresses from before lead to where the part is now", () => {
  expect(tabAsked("groups", tabs)).toEqual({ tab: "visitors", show: "groups" }); expect(tabAsked("technical", tabs)).toEqual({ tab: "grade", show: null });
  expect(tabAsked("findings", tabs).tab).toBe("findings"); expect(tabAsked("nonsense", tabs).tab).toBe("overview"); expect(tabAsked(null, tabs).tab).toBe("overview");
});
test("a comment made on the long overview finds its words where they stand now", () => {
  expect(quoteTab("What moved the grade", "overview", run, pieces, tabs)).toBe("grade"); expect(quoteTab("Why they left", "overview", run, pieces, tabs)).toBe("visitors");
  expect(quoteTab(run.analysis!.headline, "overview", run, pieces, tabs)).toBe("overview"); expect(quoteTab(run.analysis!.findings[0]!.recommendation, "overview", run, pieces, tabs)).toBe("findings");
  expect(quoteTab("words that are nowhere", "technical", run, pieces, tabs)).toBe("grade");
});
test("a link to a section says which tab it is in", () => { expect(sectionTab("mood-on-each-page", pieces)).toBe("pages"); expect(sectionTab("nowhere", pieces)).toBeNull(); });
