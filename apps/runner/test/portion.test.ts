// What one browser may have the runner read and hold, counted without a browser.
import { expect, test } from "vitest";
import { PastPortion, Portion, type Turn } from "../src/portion.ts";

const most = { document: 20, held: 30, page: 40, atOnce: 2, inside: 5 }, soon = () => new Promise((go) => setTimeout(go, 5));
const start = () => { const end = new AbortController(); return { end, p: new Portion(end.signal, most) }; };
/** Whether a turn has come. */
const come = async (t: Promise<Turn>) => await Promise.race([t.then(() => true), soon().then(() => false)]);

test("what is inside a page waits for the page, and then for each other", async () => {
  const { p } = start(), main = await p.turn(true), parts = [p.turn(false), p.turn(false), p.turn(false)];
  expect(main.took(20)).toBe(true); expect(await come(parts[0]!)).toBe(false);
  main.over();
  expect(await Promise.all(parts.map(come))).toEqual([true, true, false]);
  (await parts[0]!).over(); (await parts[0]!).over();
  expect(await come(parts[2]!)).toBe(true);
  expect(await come(p.turn(false))).toBe(false);
});
test("there is no room for more than the most held at once, nor for more than one page may send in all", async () => {
  const { p } = start(); (await p.turn(true)).over();
  const [a, b] = await Promise.all([p.turn(false), p.turn(false)]);
  expect([a.took(19), b.took(11), b.took(1)]).toEqual([true, true, false]);
  a.over(); b.over();
  const c = await p.turn(false); expect(c.took(9)).toBe(true); expect(c.took(1)).toBe(false); c.over();
  await expect(p.turn(false)).rejects.toBeInstanceOf(PastPortion);
  // The next page has its own.
  const next = await p.turn(true); expect(next.took(20)).toBe(true); next.over();
  expect((await p.turn(false)).took(20)).toBe(true);
});
test("no more than so many are inside one page", async () => {
  const { p } = start(); (await p.turn(true)).over();
  for (let n = 0; n < 5; n++) (await p.turn(false)).over();
  await expect(p.turn(false)).rejects.toBeInstanceOf(PastPortion);
});
test("the next page gives up what was read for the last one, and waits until there is room for its whole limit", async () => {
  const { p } = start(); (await p.turn(true)).over();
  const part = await p.turn(false), waiting = [p.turn(false), p.turn(false)].map((t) => t.catch((e: Error) => e.message)); part.took(15);
  const next = p.turn(true);
  expect(part.signal.aborted).toBe(true); expect(await come(next)).toBe(false);
  part.over();
  expect((await next).took(20)).toBe(true); (await next).over();
  expect((await waiting[1])).toBe("The visit went on to another page.");
});
test("a page given up before it came keeps nothing from the parts of the next", async () => {
  const { p } = start(), first = await p.turn(true), second = await p.turn(true);
  first.over(); const part = p.turn(false); expect(await come(part)).toBe(false);
  second.over(); expect(await come(part)).toBe(true);
});
test("the end of the visit ends every wait", async () => {
  const { p, end } = start(), main = await p.turn(true), part = p.turn(false);
  end.abort(new Error("Over")); await expect(part).rejects.toThrow("Over"); expect(main.signal.aborted).toBe(true);
  await expect(p.turn(true)).rejects.toThrow("Over");
});
