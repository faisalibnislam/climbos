// What couldn't be measured is never said to be good: a graded check that passes closes a problem as fixed.
import { expect, test } from "vitest";
import { judge, type Measured } from "./index.ts";

const page = (x: Partial<Measured> = {}): Measured => ({ url: "https://shop.example/", title: "Shop", lang: "en", description: "d", viewport: "width=device-width", robots: "", h1: 1, headings: 1, images: 0, noAlt: 0, controls: 0, unnamed: 0, fields: 0, unlabeled: 0, textChecked: 1, lowContrast: 0, small: 0, requests: 3, insecure: 0, overflow: 0, bytes: 1_000_000, ttfb: 0.2, dom: 1, load: 1, fcp: 1, skipped: false, ogTitle: true, canonical: true, noAltExamples: [], unnamedExamples: [], unlabeledExamples: [], contrastExamples: [], smallExamples: [], ...x });
const speed = (x?: Partial<Measured>) => Object.fromEntries(judge([page(x)], [], { tested: 0, broken: [], unclear: 0 }, []).filter((c) => c.area === "speed").map((c) => [c.id, c]));

test("a page that weighs nothing wasn't weighed", () => {
  expect(speed({ bytes: 0 }).weight).toMatchObject({ result: "notChecked", detail: "The browser didn’t report it." });
  expect(speed().weight).toMatchObject({ result: "pass", detail: expect.stringContaining("At least 1.0 MB") });
});
test("on a site that is shown a key or a signature it is said why nothing was timed", () => {
  const got = speed({ fcp: 0, load: 0, untimed: true });
  expect(["fcp", "load", "lcp"].map((id) => got[id]!.result)).toEqual(["notChecked", "notChecked", "notChecked"]);
  expect(got.fcp!.detail).toContain("a key or a signature"); expect([got.ttfb!.result, got.weight!.result]).toEqual(["pass", "pass"]);
  expect(speed()).not.toHaveProperty("lcp");
});
