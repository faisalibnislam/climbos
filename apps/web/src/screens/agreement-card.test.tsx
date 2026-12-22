// Real results on a report, on a project and in Admin: the right measures, sides by name, and no promise about real people.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { KindWords, wordsOf } from "@/lib/test-types";

const answers: Record<string, unknown> = {}, asked: string[] = [];
vi.mock("server-only", () => ({}));
vi.mock("@/lib/call", () => ({
  useData: (fn: string, args: unknown) => { if (args) asked.push(fn); return { data: args ? answers[fn] : undefined, error: undefined }; },
  useAct: () => ({ busy: false, error: null, act: async () => true }), call: async () => null, refresh: () => {},
}));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "member", me: { staff: true } }) }));
// A closed menu draws only its choice, so the test's menu lists them all.
vi.mock("@/ui/kit", async (original) => ({ ...(await original<object>()), Select: ({ label, options, title }: { label: string; options: (string | number)[]; title: (o: never) => string }) => <ul aria-label={label}>{options.map((o) => <li key={o}>{title(o as never)}</li>)}</ul> }));

const { RealResults } = await import("./real-results"), { AgreementCard } = await import("./agreement-card"), { ModelAgreement } = await import("./admin");
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
/** Everything rendered here goes through this: simulated people are never sold as a forecast. */
const shown = (el: React.ReactElement) => {
  const s = text(renderToStaticMarkup(el)), rest = s.replaceAll("don’t predict", "").replaceAll("isn’t a forecast", "");
  expect(rest).not.toMatch(/predict|forecast|accura/i);
  return s;
};
const outcome = (o: object) => ({ id: "o1", measure: "clickRate", value: 3, winnerSide: null, note: "", at: 1, by: "u1", mine: true, ...o });
const report = (o: object = {}) => ({ outcomes: [], grade: 70, pair: null, side: null, canRemoveAny: false, subject: "searchAd", signals: { people: 10, clicked: 4, acted: 0 }, sides: 0, ...o });
const results = (type: "searchAd" | "newsletter" | "socialPost" | "profile" | null, pair: string | null = null) => shown(<KindWords.Provider value={wordsOf({ subject: type ? ({ type, title: "", files: [], fields: {} } as never) : undefined })}><RealResults uuid="r1" pair={pair} /></KindWords.Provider>);
beforeEach(() => { for (const k of Object.keys(answers)) delete answers[k]; asked.length = 0; });

describe("real results on a report", () => {
  test("a search ad offers its own measures", () => {
    answers["outcomes.forRun"] = report();
    const s = results("searchAd");
    expect(s).toContain("Click-through rate");
    expect(s).not.toContain("Open rate");
    expect(s).not.toContain("Which side won");
  });
  test("a post offers its engagement rate, and a profile names no rate", () => {
    answers["outcomes.forRun"] = report({ subject: "socialPost", signals: { people: 10, clicked: 2, engaged: 3, acted: 0 }, outcomes: [outcome({ measure: "engagementRate" })] });
    const s = results("socialPost");
    expect(s).toContain("Engagement rate: 3% In this test, 3 of 10 viewers liked, commented or shared.");
    expect(s).not.toContain("Open rate");
    answers["outcomes.forRun"] = report({ subject: "profile", signals: { people: 10, acted: 0 } });
    expect(results("profile")).toContain("Add what happened once the real thing ran. ");
    expect(results("profile")).not.toContain("such as");
  });
  test("the simulated share stands under each real rate", () => {
    answers["outcomes.forRun"] = report({ outcomes: [outcome({ note: "October" })] });
    expect(results("searchAd")).toContain("Click-through rate: 3% In this test, 4 of 10 searchers clicked the ad. October");
  });
  test("a test from before the counts were kept says why it shows none", () => {
    answers["outcomes.forRun"] = report({ signals: null, outcomes: [outcome({})] });
    expect(results("searchAd")).toContain("this test finished before climbOS started keeping them.");
  });
  test("a comparison offers its sides by name, and names the winner", () => {
    answers["outcomes.forRun"] = report({ subject: "newsletter", pair: "p1", side: 0, sides: 3, outcomes: [outcome({ measure: "winner", value: null, winnerSide: 2 })] });
    answers["runs.list"] = [0, 1, 2].map((side) => ({ pair: "p1", side, host: "a.example", title: `Line ${side}`, subject: "newsletter", relation: "versions" }));
    const s = results("newsletter", "p1");
    expect(s).toContain("Which side won");
    expect(s).toContain("Original Option A Option B");
    expect(s).toContain("Option B won");
  });
  test("a list cut short is no proof that a side was deleted: the comparison is asked for", () => {
    answers["outcomes.forRun"] = report({ pair: "p1", side: 0, sides: 2 });
    answers["runs.list"] = [{ pair: "p1", side: 0, host: "a.example", title: null, subject: null, relation: "competitor", more: true }];
    expect(results("searchAd", "p1")).toContain("Looking for results");
    expect(asked).toContain("runs.pair");
  });
  test("waits for the names, and offers no winner when only one side is left", () => {
    answers["outcomes.forRun"] = report({ pair: "p1", side: 0, sides: 2 });
    expect(results("searchAd", "p1")).toContain("Looking for results");
    answers["runs.list"] = [{ pair: "p1", side: 0, host: "a.example", title: null, subject: null, relation: "competitor" }];
    expect(results("searchAd", "p1")).not.toContain("Which side won");
  });
  test("the page of an ad-to-page test shows its number and says it isn't counted", () => {
    answers["outcomes.forRun"] = report({ subject: "website", pair: "p1", side: 1, sides: 0, signals: { people: 4, acted: 2 }, outcomes: [outcome({ measure: "conversionRate" })] });
    const s = results(null, "p1");
    expect(s).toContain("In this test, 2 of 4 visitors said they would act now.");
    expect(s).toContain("isn’t counted");
    expect(s).not.toContain("Which side won");
    expect(asked).not.toContain("runs.list");
    answers["outcomes.forRun"] = report({ pair: "p1", side: 0, sides: 0 });
    expect(results("searchAd", "p1")).not.toContain("isn’t counted");
  });
});

describe("how often climbOS pointed the same way", () => {
  const card = () => shown(<AgreementCard team={"t1" as never} />);
  test("says what to add while there is too little", () => {
    answers["outcomes.byType"] = []; answers["outcomes.score"] = null;
    expect(card()).toContain("Add real results to 5 tests of one type to see this.");
  });
  test("one row for each type and rate, then the winners", () => {
    answers["outcomes.byType"] = [{ subject: "newsletter", measure: "openRate", results: 5, pairs: 9, agreed: 7 }, { subject: "searchAd", measure: "clickRate", results: 6, pairs: 15, agreed: 10 }];
    answers["outcomes.score"] = { pairs: 5, agreed: 3 };
    const s = card();
    expect(s).toContain("Newsletters, open rate 7 of 9 pairs of tests, from 5 tests with real results");
    expect(s).toContain("Search ads, click-through rate 10 of 15 pairs");
    expect(s).toContain("Which side won 3 of 5 comparisons");
    expect(s).not.toContain("Add real results");
    expect(s).toContain("Two tests make a pair when both their real results and their simulated shares differ. This isn’t a forecast.");
  });
  test("enough results with nothing to compare says what is missing", () => {
    answers["outcomes.byType"] = [{ subject: "searchAd", measure: "clickRate", results: 5, pairs: 0, agreed: 0 }]; answers["outcomes.score"] = null;
    const s = card();
    expect(s).toContain("Nothing to compare yet. This needs 5 newer tests of one type whose results differ.");
    expect(s).not.toMatch(/0 of 0|Add real results/);
  });
});

describe("the model row in Admin", () => {
  test("names the model that agreed most, by type", () => {
    answers["outcomes.models"] = [{ subject: "searchAd", model: "claude-opus-5-5", results: 5, pairs: 10, agreed: 8 }, { subject: "searchAd", model: "claude-haiku-5-5", results: 5, pairs: 10, agreed: 4 }, { subject: "page", model: "claude-haiku-5-5", results: 5, pairs: 0, agreed: 0 }];
    const s = shown(<ModelAgreement />);
    expect(s).toMatch(/Search ads (Claude )?Opus 5\.5, 8 of 10 pairs/);
    expect(s).toContain("Pages Not enough real results yet.");
    expect(s).not.toContain("NaN");
  });
  test("an unknown model keeps its own id, and no data says so", () => {
    answers["outcomes.models"] = [{ subject: "page", model: "claude-new-9", results: 5, pairs: 2, agreed: 1 }];
    expect(shown(<ModelAgreement />)).toContain("claude-new-9, 1 of 2 pairs, too few pairs to compare models");
    answers["outcomes.models"] = [];
    expect(shown(<ModelAgreement />)).toContain("Not enough real results yet.");
  });
});
