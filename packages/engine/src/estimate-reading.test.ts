// What a work read together costs: one reader brings each part to Claude, and the others find it in its cache.
import { expect, test } from "vitest";
import type { ModelUse } from "./claude.ts";
import { dollars, estimateJob, estimateReading, priceOf, READING, textSize, type ReadPart } from "./prices.ts";

const on = (id: string) => Object.fromEntries(["people", "prepare", "situations", "visitors", "report", "check", "questions", "translate"].map((j) => [j, id])) as ModelUse;
const opus = on("claude-opus-5-6"), text = (n: number, bytes: number, stills = 0): ReadPart[] => Array.from({ length: n }, () => ({ bytes, stills }));
const of = (use: ModelUse, readers: number, parts: ReadPart[], steps = parts.length, looks = false) => estimateReading(use, readers, parts, { steps, looks });

test("the second reader finds in the cache what the first one brought", () => {
  const p = priceOf("claude-opus-5-6"), part = 35_000, parts = text(1, part), one = of(opus, 1, parts).dollars, two = of(opus, 2, parts).dollars, tokens = part / READING.bytes;
  // Nobody else pays for bringing the text: the difference is a cached reading at the part and one at the closing questions, with their own words.
  const others = 2 * (tokens + READING.brief) * p.cacheRead / 1e6, fresh = tokens * p.input * 1.25 / 1e6;
  expect(two - one).toBeGreaterThan(others);
  expect(two - one).toBeLessThan(others + 0.06);
  expect(one - (two - one)).toBeGreaterThan(fresh);
});
test("it grows by the same with each reader, so a page can work it out from two amounts", () => {
  for (const use of [opus, on("claude-haiku-5-5")]) {
    const parts = text(45, 11_500), [a, b, c, d] = [1, 2, 3, 25].map((n) => of(use, n, parts).dollars) as [number, number, number, number];
    expect(c - b).toBeCloseTo(b - a, 9); expect(d).toBeCloseTo(a + 24 * (b - a), 8);
  }
});
test("reading stops at the steps that are likely, and only so many requests are counted", () => {
  const parts = text(45, 8000);
  expect(of(opus, 10, parts, 23)).toEqual(of(opus, 10, parts.slice(0, 23)));
  expect(of(opus, 10, parts, 99)).toEqual(of(opus, 10, parts));
  // Every part and the closing questions, and the first look when there is one.
  expect([of(opus, 10, parts, 23).requests, of(opus, 10, parts, 23, true).requests]).toEqual([240, 250]);
  expect(of(opus, 10, parts, 23, true).dollars).toBeGreaterThan(of(opus, 10, parts, 23).dollars);
});
test("a long book is counted by its letters, at the 2.5 to a token that Anthropic gives, and other scripts by their bytes", () => {
  const line = "The lorry left the yard before anyone was awake and nobody asked where it went. ", tokens = (t: string) => textSize(t) / READING.bytes;
  expect(tokens(line.repeat(5000)) / (line.length * 5000 / 2.5)).toBeCloseTo(1, 4);
  // 555,000 words are about a million tokens, so 150,000 are about 270,000. Counted too low, a test of a whole novel would end at its limit.
  const book = line.repeat(150_000 / 15);
  expect(tokens(book)).toBeGreaterThan(270_000);
  // A Chinese or Bengali letter is three bytes, and close to a token of its own.
  for (const t of ["我们在图书馆看书，天下着雨。", "বৃষ্টি পড়ছে আর আমরা পড়ছি।"]) expect(tokens(t)).toBeCloseTo(new TextEncoder().encode(t).length / 3.5, 5);
  expect(textSize("")).toBe(0);
});
test("a still counts as a picture, for whoever brings it and for everyone after", () => {
  const plain = of(opus, 10, text(20, 2000)).dollars, seen = of(opus, 10, text(20, 2000, 3)).dollars, p = priceOf("claude-opus-5-6");
  const all = 60 * READING.still, least = (all * p.input * 1.25 + 9 * all * p.cacheRead) / 1e6;
  expect(seen - plain).toBeGreaterThan(least);
});
test("Haiku costs more once a request is long, as its price says", () => {
  const long = { input: 0, output: 0, cacheRead: 100_001, cacheWrite: 0 }, haiku = on("claude-haiku-5-5"), each = (parts: ReadPart[]) => of(haiku, 2, parts).dollars - of(haiku, 1, parts).dollars;
  expect(dollars("claude-haiku-5-5", long)).toBeCloseTo(0.005, 4);
  // Twice the parts are about four times the reading. Past the bound it is far more.
  expect(each(text(40, 12_000)) / each(text(20, 12_000))).toBeGreaterThan(5);
});
test("a chat app's own plan costs nothing", () => { expect(of(on("chat/Claude"), 10, text(5, 4000)).dollars).toBe(0); });
test("a text without parts is only the work around it", () => { expect(of(opus, 10, []).dollars).toBeGreaterThan(0); expect(of(opus, 10, []).requests).toBe(10); });
test("what only one of them gets is paid in full by each, and what they share once", () => {
  const cost = (n: number, part: ReadPart) => of(opus, n, [part]).dollars, shared = { bytes: 7000 }, alone = { bytes: 0, own: 7000 };
  expect(cost(1, alone)).toBeCloseTo(cost(1, shared), 9);
  expect(cost(10, alone) - cost(1, alone)).toBeGreaterThan(cost(10, shared) - cost(1, shared));
  expect(cost(10, { ...shared, own: 0 })).toBe(cost(10, shared));
});
test("nobody pays for reasons to come that nobody writes", () => {
  const parts = text(1, 100), whole = estimateReading(opus, 10, parts, { steps: 1 }), blind = estimateReading(opus, 10, parts, { steps: 1, blind: true });
  expect(whole.dollars - blind.dollars).toBeCloseTo(estimateJob("situations", opus, 10), 9);
  expect(blind.requests).toBe(whole.requests);
});
