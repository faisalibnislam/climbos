// What one browser may have the runner read and hold, counted without a browser.
import { expect, test } from "vitest";
import { PastPortion, Portion, type Turn } from "../src/portion.ts";

const most = { document: 20, held: 30, page: 40, atOnce: 2, inside: 5, files: 50, filesAtOnce: 3 }, soon = () => new Promise((go) => setTimeout(go, 5));
const start = () => { const end = new AbortController(); return { end, p: new Portion(end.signal, most) }; };
/** Whether a turn has come. */
const come = async (t: Promise<Turn>) => await Promise.race([t.then(() => true), soon().then(() => false)]);

test("what is inside a page waits for the page, and then for each other", async () => {
  const { p } = start(), main = await p.turn("page"), parts = [p.turn("inside"), p.turn("inside"), p.turn("inside")];
  expect(main.took(20)).toBe(true); expect(await come(parts[0]!)).toBe(false);
  main.over();
  expect(await Promise.all(parts.map(come))).toEqual([true, true, false]);
  (await parts[0]!).over(); (await parts[0]!).over();
  expect(await come(parts[2]!)).toBe(true);
  expect(await come(p.turn("inside"))).toBe(false);
});
test("there is no room for more than the most held at once, nor for more than one page may send in all", async () => {
  const { p } = start(); (await p.turn("page")).over();
  const [a, b] = await Promise.all([p.turn("inside"), p.turn("inside")]);
  expect([a.took(19), b.took(11), b.took(1)]).toEqual([true, true, false]);
  a.over(); b.over();
  const c = await p.turn("inside"); expect(c.took(9)).toBe(true); expect(c.took(1)).toBe(false); c.over();
  await expect(p.turn("inside")).rejects.toBeInstanceOf(PastPortion);
  // The next page has its own.
  const next = await p.turn("page"); expect(next.took(20)).toBe(true); next.over();
  expect((await p.turn("inside")).took(20)).toBe(true);
});
test("no more than so many are inside one page", async () => {
  const { p } = start(); (await p.turn("page")).over();
  for (let n = 0; n < 5; n++) (await p.turn("inside")).over();
  await expect(p.turn("inside")).rejects.toBeInstanceOf(PastPortion);
});
test("the next page gives up what was read for the last one, and waits until there is room for its whole limit", async () => {
  const { p } = start(); (await p.turn("page")).over();
  const part = await p.turn("inside"), waiting = [p.turn("inside"), p.turn("inside")].map((t) => t.catch((e: Error) => e.message)); part.took(15);
  const next = p.turn("page");
  expect(part.signal.aborted).toBe(true); expect(await come(next)).toBe(false);
  part.over();
  expect((await next).took(20)).toBe(true); (await next).over();
  expect((await waiting[1])).toBe("The visit went on to another page.");
});
test("a page given up before it came keeps nothing from the parts of the next", async () => {
  const { p } = start(), first = await p.turn("page"), second = await p.turn("page");
  first.over(); const part = p.turn("inside"); expect(await come(part)).toBe(false);
  second.over(); expect(await come(part)).toBe(true);
});
test("the end of the visit ends every wait", async () => {
  const { p, end } = start(), main = await p.turn("page"), part = p.turn("inside");
  end.abort(new Error("Over")); await expect(part).rejects.toThrow("Over"); expect(main.signal.aborted).toBe(true);
  await expect(p.turn("page")).rejects.toThrow("Over");
});
test("files come more at once, have a total of their own, and start only while a whole page would still find room", async () => {
  const { p } = start(), main = await p.turn("page"), files = [p.turn("file"), p.turn("file"), p.turn("file"), p.turn("file")];
  expect(await come(files[0]!)).toBe(false); main.over();
  expect(await Promise.all(files.map(come))).toEqual([true, true, true, false]);
  const [a, b, c] = await Promise.all(files.slice(0, 3)); expect([a!.took(12), b!.took(3)]).toEqual([true, true]);
  c!.over(); expect(await come(files[3]!)).toBe(false); // more is held than a page leaves over
  a!.over(); expect(await come(files[3]!)).toBe(true);
  expect(b!.took(19)).toBe(true); b!.over(); (await files[3]!).took(17); (await files[3]!).over();
  await expect(p.turn("file")).rejects.toBeInstanceOf(PastPortion);
  // They took nothing from what the pages inside may send.
  expect((await p.turn("inside")).took(20)).toBe(true);
});
test("what is asked for once more is held once", async () => {
  const { p } = start(), main = await p.turn("page"); main.took(20); main.again(); expect(main.took(20)).toBe(true); main.over();
  expect(await come(p.turn("page"))).toBe(true);
});
