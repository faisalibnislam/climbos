// How amounts read, and that an estimate is what the backend would charge: Claude's price and the servers' part, twice.
import { charge, SERVER } from "@climbos/cloud/money";
import { estimate, estimateText, type ModelUse } from "@climbos/engine";
import { expect, test } from "vitest";
import { pageCost, writingCost } from "./ad-limits";
import { about, credits, limitSaid, mostSaid, used } from "./format";
import { costsOf, textCost } from "./costs";
import { confirmCost, siteCost, testCost } from "./more-cost";

const opus = "claude-opus-5-6", use = { people: opus, prepare: opus, situations: opus, visitors: opus, report: opus, check: opus, questions: opus, translate: opus } as ModelUse;
test("a balance is rounded down and what was used is rounded up, so neither ever reads too well", () => {
  expect([0, 9999, 10_000, 19_999, 123_456_789].map(credits)).toEqual(["0 credits", "0 credits", "1 credit", "1 credit", "12,345 credits"]);
  expect([0, 1, 9999, 10_000, 10_001, 3_008_000].map(used)).toEqual(["0 credits", "less than 1 credit", "less than 1 credit", "1 credit", "2 credits", "301 credits"]);
  expect([0.1, 1, 20, 0.29].map(limitSaid)).toEqual(["10 credits", "100 credits", "2,000 credits", "29 credits"]);
});
test("an estimate is a round number, since it is only a guess", () => {
  expect([0.004, 0.07, 0.62, 3.1, 28.37].map(about)).toEqual(["less than 1 credit", "about 7 credits", "about 65 credits", "about 310 credits", "about 2,850 credits"]);
});
test("a maximum is rounded up, and never past the limit", () => {
  expect([mostSaid(12.51), mostSaid(3.01), mostSaid(12.51, 12.6), mostSaid(12.51, 12.52), mostSaid(0)]).toEqual(["1,300 credits", "310 credits", "1,260 credits", "1,252 credits", "1 credit"]);
});
test("one request costs in the estimate what it is charged", () => {
  expect(textCost(opus, 4000, 300) * 1e6).toBeCloseTo(charge(estimateText(opus, 4000, 300) * 1e6), 0);
});
test("a test's estimate counts the servers for each step of each visitor", () => {
  const plain = estimate(use, 10, { steps: 12 });
  expect(siteCost(costsOf(use), 10, { steps: 12 })).toBeCloseTo(2 * (plain + (10 * 12 + 4) * (SERVER / 1e6)), 6);
  expect(testCost(costsOf(use), 10).most).toBeGreaterThanOrEqual(testCost(costsOf(use), 10).likely);
  expect(confirmCost(costsOf(use))).toBeLessThan(testCost(costsOf(use), 10).likely);
});
test("a page gets the finished amounts: neither a model nor a price is in them", () => {
  const said = JSON.stringify(costsOf(use));
  expect(said).not.toMatch(/claude|opus|input|output/i);
  expect([pageCost({ costs: costsOf(use) }), writingCost("jobPost", { costs: costsOf(use) })]).toEqual([textCost(opus, 6000, 4000), textCost(opus, 6000, 6000)]);
});
test("a team that hasn't chosen a model for every job still gets amounts", () => { expect(costsOf({ visitors: opus }).base).toBeGreaterThan(0); });
