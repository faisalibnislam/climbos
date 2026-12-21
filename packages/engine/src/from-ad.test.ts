// The landing page of an ad-to-page test, read on its own, says where its visitors came from. Every other report is unchanged.
import { expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { FROM_AD, reportHtml, type Run } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as Run;
test("says its visitors came from the ad, whatever parts the link shows", () => {
  for (const o of [{}, { parts: ["technical"] as const }, { pdf: true }]) expect(reportHtml(run, { ...o, fromAd: true })).toContain(FROM_AD);
  expect(FROM_AD).toMatch(/came from an ad/);
});
test("any other report has no such line", () => {
  expect(reportHtml(run)).not.toContain("came from an ad");
  expect(reportHtml(run, { fromAd: false })).toBe(reportHtml(run));
});
