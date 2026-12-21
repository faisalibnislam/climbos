// A page's title, as a browser tab would show it.
import { expect, test } from "vitest";
import { titleOf } from "../src/index.ts";

test("reads the page's own title in one line", () => {
  expect(titleOf("<head><title>\n Emergency  plumber &amp; heating </title></head><body>Hi</body>")).toBe("Emergency plumber & heating");
  expect(titleOf("<svg><title>A tap</title></svg><title>Plumbers</title><title>Second</title>")).toBe("Plumbers");
  expect(titleOf("<p>No title</p>")).toBe("");
  expect(titleOf("<title>a <b>c</title>")).toBe("a <b>c");
});
test("a page of unfinished titles is read quickly", () => {
  const began = Date.now();
  titleOf("<title".repeat(300_000));
  titleOf("<title>".repeat(250_000));
  expect(Date.now() - began).toBeLessThan(3000);
});
