// The first look: the made-up others, where the tested one stands in each order, and how a title is set. The drawing itself is looked at in a browser.
import neighbors from "@climbos/engine/shared/neighbors.json";
import { KINDS, MEDIA_FORMS, WORK_FORMS } from "@climbos/engine";
import { describe, expect, test } from "vitest";
import { genresOf, lookOf, ordersOf, othersFor, OTHERS, wrapped, type Neighbors } from "./first-look";
import { isMedia, kindOfMedia, metAs, typedOf, type MediaKind } from "./media-words";
import { formOf, isWriting, kindOfWork, ORDERS, type WritingType } from "./writing-words";

const all = neighbors as Neighbors, FORMS = Object.entries(WORK_FORMS).flatMap(([type, forms]) => forms.map((form) => [type as WritingType, form] as const));
const HEARD = Object.entries(MEDIA_FORMS).flatMap(([type, forms]) => forms.map((form) => [type as MediaKind, form] as const)), EVERY = [...FORMS, ...HEARD].map(([, f]) => f);

describe("the made-up others", () => {
  test("there are 14 or more in each genre a form offers, each with one line of its own", () => {
    for (const form of EVERY) for (const g of genresOf(form)) expect([form, g.title, (all[g.id] ?? []).length >= 14]).toEqual([form, g.title, true]);
    // Nothing is kept that no form shows.
    expect(Object.keys(all).sort()).toEqual([...new Set(EVERY.flatMap((f) => genresOf(f).map((g) => g.id)))].sort());
  });
  test("each is said once, fits its place, and names no maker", () => {
    const every = Object.values(all).flat(), titles = every.map((n) => n.title.toLowerCase());
    expect(new Set(titles).size).toBe(titles.length); expect(new Set(every.map((n) => n.line)).size).toBe(every.length);
    for (const n of every) expect([n.title, n.title.length <= 60 && n.line.length > 0 && n.line.length <= 70, /\bby [A-Z]\w+ [A-Z]|[™®@]|https?:/.test(`${n.title} | ${n.line}`)]).toEqual([n.title, true, false]);
  });
  test("seven are shown, the same ones each time, and never one called what is tested", () => {
    const some = othersFor(all, "novel", "Romance", 7, "Salt Road");
    expect(some).toHaveLength(OTHERS); expect(othersFor(all, "novel", "Romance", 7, "Salt Road")).toEqual(some);
    for (const n of some) expect(all["book/romance"]).toContainEqual(n);
    expect(othersFor(all, "novel", "Romance", 7, ` ${some[0]!.title.toUpperCase()} `).map((n) => n.title)).not.toContain(some[0]!.title);
    // Another team meets others, and a genre nobody chose has some too.
    expect(othersFor(all, "novel", "Romance", 8, "")).not.toEqual(some);
    expect(othersFor(all, "novel", undefined, 7, "")).toHaveLength(OTHERS);
  });
});
describe("the orders", () => {
  test("six, with the tested one in a different place each time and everyone else around it", () => {
    for (let seed = 0; seed < 50; seed++) {
      const orders = ordersOf(seed), places = orders.map((o) => o.indexOf(0) + 1);
      expect(orders).toHaveLength(ORDERS); expect(new Set(places).size).toBe(ORDERS);
      for (const o of orders) expect([...o].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
      // Both rows of a table have it, so where people look first doesn't decide.
      expect(places.filter((p) => p <= 4)).toHaveLength(3);
      // The others move too.
      expect(new Set(orders.map((o) => o.indexOf(1))).size).toBeGreaterThan(3);
    }
  });
});
test("a form has a first look exactly when its readers are asked about one", () => {
  for (const [type, form] of FORMS) expect([form, lookOf(form) !== null]).toEqual([form, Boolean(kindOfWork(type, form).reads!.first)]);
  for (const [type, form] of HEARD) expect([form, lookOf(form) !== null]).toEqual([form, Boolean(kindOfMedia(type, form).reads!.first)]);
  // A short starts by itself, and nobody picks an ad.
  expect([lookOf("youtube"), lookOf("short"), lookOf("vocals"), lookOf("episode"), lookOf("chapter"), lookOf("jingle")]).toEqual(["videos", null, "songs", "episodes", "books", null]);
  expect([lookOf("novel"), lookOf("stage"), lookOf("video"), lookOf("podcast"), lookOf("post"), lookOf("ad")]).toEqual(["books", "posters", "videos", "episodes", "headlines", null]);
});
test("types and forms are told apart", () => {
  expect([isWriting("story"), isWriting("page"), isWriting("toString"), isWriting(undefined)]).toEqual([true, false, false, false]);
  expect([formOf({ type: "story", fields: { form: "children" } }), formOf({ type: "script", fields: { form: "novel" } }), formOf({ type: "article" })]).toEqual(["children", "film", "article"]);
  for (const [type] of FORMS) expect(KINDS[type]!.reads).toBeDefined();
});

test("what stands on something heard is what people would pick it by, and only what its form asks for is kept", () => {
  expect(typedOf("vocals", { artist: " Ana\nReyes ", genre: "A party", line: "never shown", brand: "x", words: "9" })).toEqual({ artist: "Ana Reyes", genre: "A party" });
  expect(typedOf("short", { line: "x", genre: "y" })).toEqual({});
  expect([metAs("vocals", "Kitchen Light", { artist: "Ana Reyes" }), metAs("chapter", "Chapter 1", { book: "Salt Road", line: "Two sisters" }), metAs("chapter", "Chapter 1", {}), metAs("episode", "The night bakers", { show: "Up Early" }), metAs("youtube", "Five dinners", { line: "One pan" })])
    .toEqual([{ title: "Kitchen Light", line: "Ana Reyes" }, { title: "Salt Road", line: "Two sisters" }, { title: "Chapter 1", line: "" }, { title: "The night bakers", line: "Up Early" }, { title: "Five dinners", line: "One pan" }]);
  expect([isMedia("song"), isMedia("story"), isMedia("toString"), isMedia(undefined)]).toEqual([true, false, false, false]);
});

describe("a title in its place", () => {
  const wide = (s: string) => [...s].length * 10;
  test("breaks between words, and says when it was cut", () => {
    expect(wrapped(wide, "The Lodger at Pennick Lock", 120, 4)).toEqual({ lines: ["The Lodger", "at Pennick", "Lock"], whole: true, broken: false });
    const cut = wrapped(wide, "The Lodger at Pennick Lock", 120, 2);
    expect([cut.lines.length, cut.whole, cut.lines[1]!.endsWith("…"), wide(cut.lines[1]!) <= 120]).toEqual([2, false, true, true]);
  });
  test("a word wider than the place, or a language without spaces, breaks between characters and never inside one", () => {
    expect(wrapped(wide, "Donaudampfschifffahrt", 100, 9)).toEqual({ lines: ["Donaudampf", "schifffahr", "t"], whole: true, broken: true });
    const zh = wrapped(wide, "盐路上的两姐妹和一辆卡车", 50, 9);
    expect([zh.lines.join(""), zh.whole && !zh.broken, zh.lines.every((l) => wide(l) <= 50)]).toEqual(["盐路上的两姐妹和一辆卡车", true, true]);
    for (const l of wrapped(wide, "👩‍👩‍👧‍👦👩‍👩‍👧‍👦👩‍👩‍👧‍👦", 70, 9).lines) expect(l.replaceAll("👩‍👩‍👧‍👦", "")).toBe("");
    expect(wrapped(wide, "", 50, 2)).toEqual({ lines: [], whole: true, broken: false });
  });
});
