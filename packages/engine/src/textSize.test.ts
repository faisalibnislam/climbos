// Text that is too small to read, as the browser measured it and as a report says it.
import { expect, test } from "vitest";
import { judge, type Measured } from "./index.ts";

const page = (x: Partial<Measured> = {}): Measured => ({ url: "https://shop.example/", title: "Shop", lang: "en", description: "d", viewport: "width=device-width", robots: "", h1: 1, skipped: false, headings: 1, images: 0, noAlt: 0, noAltExamples: [], controls: 0, unnamed: 0, unnamedExamples: [], fields: 0, unlabeled: 0, unlabeledExamples: [],
  textChecked: 1, lowContrast: 0, contrastExamples: [], small: 0, smallExamples: [], places: [], overflow: 0, ttfb: 0.1, dom: 1, load: 1, fcp: 1, requests: 1, bytes: 1, insecure: 0, ogTitle: true, canonical: true, ...x }) as unknown as Measured;
const said = (desktop: Partial<Measured>, phone: Partial<Measured> = {}) => judge([page(desktop)], [page(phone)], { tested: 0, broken: [], unclear: 0 }, []).find((c) => c.id === "textSize");
const none = { letters: 1000, tinyLetters: 0, tinyLabels: 0, tinyLeast: 0, tinyExamples: [] };

test("a footer in 10 pixels is a warning that names the size and the place", () => {
  const c = said({ ...none, tinyLetters: 36, tinyLeast: 10, tinyExamples: ["10 px: “NAVIGATE” in the footer"] }, none)!;
  expect([c.result, c.area, c.detail, c.examples]).toEqual(["warning", "accessibility", "Some text is as small as 10 pixels. Under 12 is hard to read for many people.", ["10 px: “NAVIGATE” in the footer"]]);
});
test("menu words under 10 pixels on a phone, or much small text, fail", () => {
  expect(said(none, { ...none, tinyLetters: 22, tinyLabels: 5, tinyLeast: 9, tinyExamples: ["9 px: “Home” in the menu"] })).toMatchObject({ result: "fail", detail: expect.stringContaining("9 pixels"), examples: ["9 px: “Home” in the menu"] });
  expect(said({ ...none, tinyLetters: 300, tinyLeast: 11 })!.result).toBe("fail");
});
test("text of 12 pixels and more passes, and a page measured by an older version says nothing", () => {
  expect(said(none, none)).toMatchObject({ result: "pass", detail: "No text is under 12 pixels.", examples: [] }); expect(said({})).toBeUndefined();
});
