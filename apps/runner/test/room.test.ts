// Visits that hold huge pictures take turns on the whole machine, so that two such tests at once don't use up its memory. Ordinary visits never wait.
import { expect, test } from "vitest";
import { heaviness, room } from "../src/room.ts";
import sharp from "sharp";

const soon = () => new Promise((r) => setTimeout(r, 5));
/** Asks for a place and says whether it was given. */
const ask = (r: ReturnType<typeof room>, size: number, signal?: AbortSignal) => {
  const state = { in: false, free: () => {}, error: null as unknown };
  void r(size, signal).then((free) => { state.in = true; state.free = free; }, (e: unknown) => { state.error = e; });
  return state;
};

test("huge visits wait until there is room, in the order they came, and one larger than all the room goes alone", async () => {
  const r = room(100), a = ask(r, 60), b = ask(r, 60), c = ask(r, 30), d = ask(r, 500);
  await soon();
  // c would fit beside a, but it came after b.
  expect([a.in, b.in, c.in, d.in]).toEqual([true, false, false, false]);
  a.free(); await soon();
  expect([b.in, c.in, d.in]).toEqual([true, true, false]);
  b.free(); await soon();
  expect(d.in).toBe(false);
  c.free(); await soon();
  expect(d.in).toBe(true);
});

test("giving a place back twice frees it once, and an ordinary visit never waits", async () => {
  const r = room(100), a = ask(r, 100), b = ask(r, 100), c = ask(r, 100), small = ask(r, 0);
  await soon();
  expect([a.in, b.in, small.in]).toEqual([true, false, true]);
  a.free(); a.free(); await soon();
  expect([b.in, c.in]).toEqual([true, false]);
});

test("a test that stops leaves the line, and the next in line goes on", async () => {
  const r = room(100), a = ask(r, 80), stop = new AbortController(), b = ask(r, 80, stop.signal), c = ask(r, 20);
  await soon();
  stop.abort(new Error("stopped")); await soon();
  expect((b.error as Error).message).toBe("stopped");
  expect([b.in, c.in]).toEqual([false, true]);
  a.free(); const late = ask(r, 10, stop.signal); await soon();
  expect(late.in).toBe(false);
});

test("only a scene with a lot of picture in it is heavy", async () => {
  const of = async (width: number, height: number) => ({ name: "a.png", mime: "image/png", bytes: new Uint8Array(await sharp({ create: { width, height, channels: 3, background: "#07c" } }).png().toBuffer()) });
  const scene = async (...sizes: [number, number][]) => ({ html: "", files: new Map(await Promise.all(sizes.map(async (s, i) => [String(i), await of(...s)] as const))) });
  expect(heaviness(await scene([1080, 1080], [1280, 4000]))).toBe(0);
  expect(heaviness(await scene([2560, 10_000]))).toBe(25_600_000);
  expect(heaviness(await scene([2560, 5000], [2560, 5000]))).toBe(25_600_000);
});
