// The landing page of an ad-to-page test, read on its own, says where its visitors came from. Every other report is unchanged.
import { expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { FROM_AD, reportHtml, slidesHtml, type Run } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as Run;
test("says its visitors came from the ad, whatever parts the link shows", () => {
  for (const o of [{}, { parts: ["technical"] as const }, { pdf: true }]) expect(reportHtml(run, { ...o, fromAd: true })).toContain(FROM_AD);
  expect(FROM_AD).toMatch(/came from an ad/);
});
test("so does the first slide of its deck, and of no other", () => {
  const deck = slidesHtml(run, { fromAd: true }), first = deck.slice(deck.indexOf('<section class="slide cover">'), deck.indexOf("</section>"));
  expect(first).toContain(FROM_AD);
  expect(slidesHtml(run)).not.toContain("came from an ad");
  expect(slidesHtml(run, { fromAd: false })).toBe(slidesHtml(run));
});
test("any other report has no such line", () => {
  expect(reportHtml(run)).not.toContain("came from an ad");
  expect(reportHtml(run, { fromAd: false })).toBe(reportHtml(run));
});
