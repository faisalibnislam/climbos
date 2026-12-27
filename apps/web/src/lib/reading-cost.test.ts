// The credits shown before a novel, a script or an article is read: worked out on the server for the very text, so the page knows neither prices nor how a credit is made up.
import { inCredit } from "@climbos/cloud/money";
import { estimateReading, likelyVisit } from "@climbos/engine";
import { expect, test } from "vitest";
import { audienceShares } from "./ad-limits";
import { costsOf, readingOf } from "./costs";
import { meanReading, readingCost, roomFor, testCost } from "./more-cost";
import { allOn } from "./presets";

const use = allOn("claude-opus-5-6"), text = (parts: number, bytes: number) => Array.from({ length: parts }, () => ({ bytes })), novel = { type: "story" as const, form: "novel", looks: true };

test("two amounts give the cost for any number of readers, the same as the engine's own", () => {
  const parts = text(37, 13_600), r = readingOf(use, { ...novel, parts });
  for (const n of [1, 3, 10, 50]) { const e = estimateReading(use, n, parts, { steps: 45, looks: true }); expect(readingCost(r, n).likely).toBeCloseTo(inCredit(e.dollars, e.requests + 4), 8); }
  // Nobody reads more parts than there are, so a short work has nothing on top.
  expect(readingCost(r, 10).most).toBeCloseTo(readingCost(r, 10).likely, 8);
});
test("the likely steps are the kind's, and the most are its limit", () => {
  const steps = likelyVisit({ subject: { type: "script", fields: { form: "film" } } })!.steps, r = readingOf(use, { type: "script", form: "film", looks: true, parts: text(45, 9000) });
  expect(steps).toBe(40);
  const e = estimateReading(use, 10, text(45, 9000), { steps, looks: true });
  expect(readingCost(r, 10).likely).toBeCloseTo(inCredit(e.dollars, e.requests + 4), 8);
  expect(readingCost(r, 10).most).toBeGreaterThan(readingCost(r, 10).likely);
});
test("each form has its own limit on steps", () => {
  const e = estimateReading(use, 4, text(45, 3000), { steps: 24 });
  expect(readingCost(readingOf(use, { type: "story", form: "shortStory", parts: text(45, 3000) }), 4).most).toBeCloseTo(inCredit(e.dollars, e.requests + 4), 8);
});
test("a 90,000-word novel and a 1,200-word article with 10 readers", () => {
  const start = { ...allOn("claude-opus-5-5"), prepare: "claude-sonnet-5-5" }, credits = (r: ReturnType<typeof readingOf>) => Math.round(readingCost(r, 10).likely * 100);
  const book = credits(readingOf(start, { ...novel, parts: text(37, 13_600) })), piece = credits(readingOf(start, { type: "article", form: "article", looks: true, parts: text(4, 1700) }));
  expect(book).toBeGreaterThan(2000); expect(book).toBeLessThan(3500);
  expect(piece).toBeGreaterThan(150); expect(piece).toBeLessThan(400);
});
test("versions are counted by what each really is, and a test's cost and shares follow the work", () => {
  const a = readingOf(use, { ...novel, parts: text(4, 2000) }), b = readingOf(use, { ...novel, parts: text(20, 9000) }), mean = meanReading([a, b]), costs = costsOf(use);
  expect(2 * readingCost(mean, 7).likely).toBeCloseTo(readingCost(a, 7).likely + readingCost(b, 7).likely, 8);
  expect(testCost(costs, 7, { type: "story", form: "novel", reading: b })).toEqual(readingCost(b, 7));
  const [small, large] = audienceShares(costs, 40, [5, 25], { type: "story", reading: b }) as [number, number];
  expect(large / small).toBeCloseTo(readingCost(b, 25).likely / readingCost(b, 5).likely, 1);
});
test("the usual limit makes room for a long book, and stays under the most a test may spend", () => {
  expect(roomFor(26)).toBe(35); expect(roomFor(900)).toBe(500);
});
