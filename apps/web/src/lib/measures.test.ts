import { describe, expect, test } from "vitest";
import type { SubjectType } from "@climbos/engine";
import { bestModels, measureName, measuresFor, nothingYet, simLine, simMissing } from "./measures";
import { namesOfSides } from "./side-names";
import { wordsOf } from "./test-types";

const words = (type: SubjectType) => wordsOf({ subject: { type, title: "", files: [], fields: {} } as never });

describe("the measures of each type", () => {
  test("only what that type can have", () => {
    expect(measuresFor("website", 0)).toEqual(["conversionRate", "other"]);
    expect(measuresFor("page", 1)).toEqual(["conversionRate", "other"]);
    expect(measuresFor("newsletter", 0)).toEqual(["openRate", "clickRate", "other"]);
    expect(measuresFor("coldEmail", 0)).toEqual(["openRate", "replyRate", "clickRate", "other"]);
    expect(measuresFor("searchAd", 0)).toEqual(["clickRate", "conversionRate", "other"]);
    expect(measuresFor("socialAd", 0)).toEqual(["clickRate", "engagementRate", "conversionRate", "other"]);
    expect(measuresFor("socialPost", 0)).toEqual(["engagementRate", "clickRate", "other"]);
    expect(measuresFor("banner", 0)).toEqual(["clickRate", "other"]);
    expect(measuresFor("profile", 0)).toEqual(["other"]);
    expect(measuresFor("prototype", 2)).toEqual(["winner", "other"]);
  });
  test("a press release has an email's, a job post is opened, and a document has none yet", () => {
    expect(measuresFor("pressRelease", 0)).toEqual(["openRate", "replyRate", "other"]);
    expect(measuresFor("jobPost", 0)).toEqual(["clickRate", "other"]);
    expect(measureName("clickRate", "jobPost")).toBe("Opened the post");
    for (const type of ["deck", "proposal", "onePager"] as const) { expect(measuresFor(type, 0)).toEqual(["other"]); expect(nothingYet(type, 0)).toBe("There is no number to enter for this type yet."); }
    expect(nothingYet("jobPost", 0)).toBe("Add what happened once the real thing ran, such as how many opened the post.");
    expect(nothingYet("pressRelease", 0)).toBe("Add what happened once the real thing ran, such as the open rate.");
    expect(nothingYet("website", 2)).toBe("Add what happened once the real thing ran, such as which side won.");
    expect(nothingYet("deck", 2)).toBe("Add what happened once the real thing ran, such as which side won.");
    expect(nothingYet("profile", 0)).toBe("Add what happened once the real thing ran.");
  });
  test("the newest types have an email's, an install rate, a click-through rate or none", () => {
    expect(measuresFor("sequence", 0)).toEqual(["openRate", "replyRate", "clickRate", "other"]);
    expect(measuresFor("productEmail", 0)).toEqual(["openRate", "clickRate", "other"]);
    expect(measuresFor("appListing", 0)).toEqual(["conversionRate", "other"]);
    expect(measuresFor("youtube", 0)).toEqual(["clickRate", "other"]);
    expect([measureName("conversionRate", "appListing"), measureName("clickRate", "youtube"), measureName("conversionRate", "website")]).toEqual(["Install rate", "Click-through rate", "Conversion rate"]);
    expect([nothingYet("appListing", 0), nothingYet("youtube", 0)]).toEqual(["install rate", "click-through rate"].map((r) => `Add what happened once the real thing ran, such as the ${r}.`));
    for (const type of ["aiAnswer", "brandVoice", "support"] as const) { expect(measuresFor(type, 0)).toEqual(["other"]); expect(nothingYet(type, 0)).toBe("There is no number to enter for this type yet."); }
  });
  test("a shelf, a quick look, an idea and a battle start with what people do there, and never with a conversion rate", () => {
    expect([measuresFor("shelf", 0), measuresFor("look", 0), measuresFor("idea", 0), measuresFor("website", 0, true)]).toEqual([["soldRate", "clickRate", "chosenRate", "other"], ["chosenRate", "clickRate", "other"], ["chosenRate", "soldRate", "other"], ["chosenRate", "soldRate", "other"]]);
    expect([measureName("soldRate", "shelf"), measureName("clickRate", "shelf"), measureName("chosenRate", "look")]).toEqual(["Sold", "Clicked", "Chosen by real people"]);
    expect(nothingYet("shelf", 0)).toBe("Add what happened once the real thing ran, such as how many bought it.");
    expect(nothingYet("website", 0, true)).toBe("Add what happened once the real thing ran, such as how many real people chose it.");
    // No share of people who “would act now” stands beside a sale.
    expect(simLine("soldRate", { people: 10, acted: 4 }, words("shelf"), "shelf")).toBeNull();
    expect(simMissing("soldRate", { people: 10, acted: 4 }, words("shelf"))).toBe("What the simulated shoppers did is counted at the top of this report.");
    expect(measuresFor("website", 0)).toEqual(["conversionRate", "other"]);
  });
  test("a winner comes first, and only with sides to choose between", () => {
    expect(measuresFor("searchAd", 3)[0]).toBe("winner");
    expect(measuresFor("newsletter", 2)).toEqual(["winner", "openRate", "clickRate", "other"]);
    expect(measuresFor("website", 1)).not.toContain("winner");
  });
  test("an ad's click rate has the name ads use", () => {
    expect(measureName("clickRate", "searchAd")).toBe("Click-through rate");
    expect(measureName("clickRate", "newsletter")).toBe("Click rate");
    expect(measureName("winner", "searchAd")).toBe("Which side won");
    expect(measureName("engagementRate", "socialPost")).toBe("Engagement rate");
    expect((["socialAd", "banner", "socialPost"] as const).map((t) => measureName("clickRate", t))).toEqual(["Click-through rate", "Click-through rate", "Click rate"]);
  });
});

describe("what the simulated people did, beside a real rate", () => {
  const ad = { people: 10, clicked: 4, acted: 0 }, mail = { people: 8, opened: 5, clicked: 2, replied: 1, acted: 3 };
  test("is one plain sentence", () => {
    expect(simLine("clickRate", ad, words("searchAd"))).toBe("In this test, 4 of 10 searchers clicked the ad.");
    expect(simLine("conversionRate", ad, words("searchAd"))).toBe("In this test, 0 of 10 searchers said they would act now.");
    expect(simLine("openRate", mail, words("newsletter"))).toMatch(/^In this test, 5 of 8 \w+ opened it\.$/);
    expect(simLine("clickRate", mail, words("newsletter"))).toMatch(/2 of 8 \w+ clicked a link\.$/);
    expect(simLine("replyRate", mail, words("coldEmail"))).toMatch(/1 of 8 \w+ replied\.$/);
    expect(simLine("clickRate", { ...ad, people: 1, clicked: 1 }, words("searchAd"))).toBe("In this test, 1 of 1 searcher clicked the ad.");
  });
  test("a feed and an article have their own words", () => {
    const feed = { people: 10, clicked: 2, engaged: 3, acted: 1 };
    for (const type of ["socialAd", "socialPost"] as const) {
      expect(simLine("engagementRate", feed, words(type))).toBe("In this test, 3 of 10 viewers liked, commented or shared.");
      expect(simLine("clickRate", feed, words(type))).toBe("In this test, 2 of 10 viewers tapped through.");
    }
    expect(simLine("clickRate", { people: 10, clicked: 2, acted: 1 }, words("banner"))).toBe("In this test, 2 of 10 readers clicked a banner.");
  });
  test("a job post was opened, not clicked", () => {
    expect(simLine("clickRate", { people: 10, clicked: 4, acted: 1 }, words("jobPost"))).toBe("In this test, 4 of 10 job seekers opened the post.");
  });
  test("a shelf and a sequence say what was counted", () => {
    const shelf = { people: 10, clicked: 4, acted: 2 };
    expect(simLine("conversionRate", shelf, words("appListing"), "appListing")).toBe("In this test, 2 of 10 shoppers pressed Get.");
    expect(simLine("clickRate", shelf, words("youtube"), "youtube")).toBe("In this test, 4 of 10 viewers opened the video.");
    expect(simLine("openRate", mail, words("sequence"), "sequence")).toBe("In this test, 5 of 8 readers opened the first email.");
    expect(simLine("clickRate", mail, words("sequence"), "sequence")).toBe("In this test, 2 of 8 readers clicked a link.");
  });
  test("is nothing without that count", () => {
    expect(simLine("openRate", ad, words("searchAd"))).toBeNull();
    expect(simLine("winner", ad, words("searchAd"))).toBeNull();
    expect(simLine("clickRate", null, words("searchAd"))).toBeNull();
    expect(simLine("clickRate", { people: 0, clicked: 0, acted: 0 }, words("searchAd"))).toBeNull();
  });
  test("and then says why", () => {
    expect(simMissing("clickRate", null, words("searchAd"))).toBe("No simulated number to show: this test finished before climbOS started keeping them.");
    expect(simMissing("clickRate", { people: 0, acted: 0 }, words("searchAd"))).toBe("No simulated number to show: no searchers finished this test.");
    expect(simMissing("clickRate", { people: 4, acted: 1 }, words("website"))).toBe("This kind of test has no simulated number to show beside it.");
  });
});

describe("what a comparison's sides are called", () => {
  const row = (side: number, more = {}) => ({ side, host: `site${side}.example`, title: null, subject: null, relation: "competitor" as const, ...more });
  test("competitors go by name, versions as the comparison names them", () => {
    expect(namesOfSides([row(1), row(0), row(2)])).toEqual(new Map([[0, "site0.example"], [1, "site1.example"], [2, "site2.example"]]));
    expect([...namesOfSides([0, 1, 2].map((n) => row(n, { relation: "versions", subject: "newsletter", title: `Line ${n}` }))).values()]).toEqual(["Original", "Option A", "Option B"]);
    expect([...namesOfSides([0, 1, 2].map((n) => row(n, { relation: "versions", subject: "searchAd" }))).values()]).toEqual(["Original", "Option A", "Option B"]);
    expect([...namesOfSides([0, 1].map((n) => row(n, { relation: "versions" }))).values()]).toEqual(["Version A", "Version B"]);
  });
  test("a deleted side doesn't rename the others", () => {
    expect(namesOfSides([row(0, { relation: "versions", subject: "newsletter" }), row(2, { relation: "versions", subject: "newsletter" })])).toEqual(new Map([[0, "Original"], [2, "Option B"]]));
    expect(namesOfSides([])).toEqual(new Map());
  });
});

describe("the model that agreed most often", () => {
  const g = (subject: string, model: string, pairs: number, agreed: number) => ({ subject, model, results: 5, pairs, agreed });
  test("has the largest share of pairs, and more pairs between equals", () => {
    expect(bestModels([g("searchAd", "a", 10, 8), g("searchAd", "b", 20, 9), g("page", "a", 5, 3), g("page", "b", 3, 3)])).toEqual([{ subject: "searchAd", best: g("searchAd", "a", 10, 8), most: g("searchAd", "b", 20, 9) }, { subject: "page", best: g("page", "a", 5, 3), most: g("page", "a", 5, 3) }]);
  });
  test("under 5 pairs no model is the best, and the one with the most pairs gives the count", () => {
    expect(bestModels([g("page", "a", 1, 1), g("page", "b", 4, 2)])).toEqual([{ subject: "page", best: null, most: g("page", "b", 4, 2) }]);
  });
  test("no pairs is no model, never a division by zero", () => {
    expect(bestModels([g("page", "a", 0, 0)])).toEqual([{ subject: "page", best: null, most: null }]);
    expect(bestModels([g("page", "a", 0, 0), g("page", "b", 3, 0)])).toEqual([{ subject: "page", best: null, most: g("page", "b", 3, 0) }]);
  });
});
