import { expect, test } from "vitest";
import { plainPage } from "./plain-page";

test("work in progress moves without a script, says nothing to a screen reader, and stands still when asked to", async () => {
  const on = await plainPage("Your audit has started", "<p>Soon.</p>", { from: "Larkfield", color: "#e8480f", working: true }).text(), off = await plainPage("Start your audit", "<p>Go.</p>").text();
  expect(on).toContain("<div class=w aria-hidden=true>");
  expect(on).toContain("--c:#e8480f");
  expect(on).toMatch(/@media\(prefers-reduced-motion:reduce\)\{[^}]*animation:none/);
  expect(on).not.toContain("<script");
  expect(off).not.toContain("class=w");
  expect(off).not.toContain("@keyframes");
});
