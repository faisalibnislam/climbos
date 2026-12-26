import { expect, test } from "vitest";
import { alike, likeliest, twins } from "./alike";

const p = (title: string, area = "navigation") => ({ key: title, title, area });
test("the same problem in other words is alike, whatever comes and goes at a word's end", () => {
  const a = p("App Store button leads to a dead page");
  for (const b of ["App Store button leads to a missing page", "App Store buttons lead to an error page", "App Store link opens an error page"]) expect(alike(a, p(b)), b).toBeGreaterThan(0.45);
  expect(alike(a, p("Paid plans don't say what you get", "pricing"))).toBeLessThan(0.1);
});
test("two problems that only share small words aren't", () => { expect(alike(p("The menu is hard to read on a phone"), p("The price is hard to find on a page"))).toBeLessThan(0.45); });
test("names every one that sounds like another, and doesn't try with hundreds", () => {
  const a = p("App Store button leads to a dead page"), b = p("App Store link opens an error page"), c = p("Hero says only 'notes'");
  expect([...twins([a, b, c])]).toEqual([a.key, b.key]);
  expect(twins(Array.from({ length: 400 }, (_, n) => ({ ...a, key: String(n) }))).size).toBe(0);
});
test("the likeliest come first, and the problem itself isn't offered", () => {
  const a = p("App Store button leads to a dead page"), all = [p("Hero says only 'notes'", "clarity"), a, p("App Store link opens an error page"), p("App Store button leads to a missing page")];
  expect(likeliest(a, all).map((x) => x.title)).toEqual(["App Store button leads to a missing page", "App Store link opens an error page", "Hero says only 'notes'"]);
});
