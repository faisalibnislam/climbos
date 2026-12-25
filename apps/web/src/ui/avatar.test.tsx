// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import { clear, draw } from "@/screens/dom.fixture";
import { TeamAvatar } from "./avatar";

afterEach(clear);
const loaded = async (w: number, h: number) => {
  await draw(<TeamAvatar name="Airly" logo="https://x.test/a.webp" />);
  const img = document.querySelector("img")!;
  Object.defineProperties(img, { naturalWidth: { value: w }, naturalHeight: { value: h } });
  await act(async () => { img.dispatchEvent(new Event("load")); });
  return { img: document.querySelector("img")!.className, box: document.querySelector("img")!.parentElement!.className };
};
test("a team's square picture fills its box to the edge", async () => {
  const { img, box } = await loaded(256, 256);
  expect(img).toContain("size-full object-cover"); expect(box).not.toMatch(/\bp-0\.5\b|\bborder\b/);
});
test("a wide logo is shown whole, not cut at its ends", async () => {
  const { img, box } = await loaded(800, 200);
  expect(img).toContain("object-contain"); expect(box).toMatch(/\bp-0\.5\b/);
});
