// What a test without a browser is made of is written by a page in somebody's browser, so it is read as a stranger's file.
import { describe, expect, it } from "vitest";
import { MOST_PART_TITLE, onlyWritten, readMaterial, type Material } from "./material.ts";

const good: Material = { v: 1, unit: "words", length: 30, language: "en", pieces: [{ title: "Chapter 1", from: 0, to: 10, text: "It rained." }, { title: "Chapter 2", from: 10, to: 30, text: "It stopped.", heard: "Rain", stills: ["still-02-1.jpg"] }],
  first: { title: "The rain", line: "A wet book", orders: [{ picture: "first-1.jpg", place: 2 }] } };
const having = (change: (m: Record<string, never> & typeof good) => void) => { const m = structuredClone(good); change(m as never); return m; };

describe("a written work", () => {
  it("is only its titles, its places and its words, whatever else its file holds", () => {
    const m = having((x) => { x.pieces[0] = { ...x.pieces[0]!, title: `  Chapter\n1 ${"x".repeat(2000)}`, silent: "Hidden.", byPick: { none: { stills: [], note: "Hidden words. ".repeat(1000) } }, byPlace: [{ stills: [], note: "Hidden." }], ask: "recall", once: true, loud: 1 }; }), clean = onlyWritten(readMaterial({ ...m, pieces: m.pieces.map((p) => ({ silent: "", ...p })) }));
    expect(clean.pieces.map((p) => Object.keys(p))).toEqual(m.pieces.map(() => ["title", "from", "to", "text"]));
    expect(JSON.stringify(clean)).not.toContain("Hidden");
    expect(clean.pieces[0]!.title).toMatch(/^Chapter 1 x+$/);
    expect(clean.pieces[0]!.title).toHaveLength(MOST_PART_TITLE);
    expect([clean.length, clean.unit, clean.first]).toEqual([good.length, "words", good.first]);
    // Half an emoji would make Claude refuse the request.
    expect(onlyWritten({ ...good, pieces: [{ ...good.pieces[0]!, title: `${"x".repeat(MOST_PART_TITLE - 1)}🚚` }] }).pieces[0]!.title.isWellFormed()).toBe(true);
  });
});

describe("reading material", () => {
  it("gives back what it knows and drops the rest", () => {
    expect(readMaterial(good)).toEqual(good);
    expect(readMaterial({ ...good, script: "x", pieces: good.pieces.map((p) => ({ ...p, onload: "x" })) })).toEqual(good);
  });
  it("keeps a part that is shown once, one that only asks, and one that differs by place", () => {
    const m = having((x) => { x.pieces = [{ title: "", from: 0, to: 1, text: "", stills: ["logo.png"], once: true }, { title: "", from: 1, to: 2, text: "", ask: "remember" }, { title: "Shelf", from: 2, to: 3, text: "", byPlace: [{ stills: ["a.jpg"], note: "Tea, soap" }, { stills: [], note: "Soap, tea" }] }]; });
    expect(readMaterial(m)).toEqual(m);
    // Only a clear yes takes a part away.
    expect(readMaterial(having((x) => { x.pieces[0]!.once = "no" as never; })).pieces[0]).not.toHaveProperty("once");
  });
  it.each([
    ["no file at all", null, "isn’t a file climbOS made"],
    ["another version", { ...good, v: 2 }, "newer version"],
    ["another unit", { ...good, unit: "pages" }, "seconds or words"],
    ["no length", { ...good, length: 0 }, "no length"],
    ["no parts", { ...good, pieces: [] }, "nothing in it"],
    ["a part with nothing in it", having((m) => { m.pieces[1] = { title: "2", from: 10, to: 30, text: " " }; }), "Part 2 is empty"],
    ["a part without times", having((m) => { m.pieces[0]!.to = NaN; }), "Part 1 doesn’t say where"],
    ["a part that ends before it starts", having((m) => { m.pieces[1]!.to = 5; }), "Part 2 doesn’t say where"],
    ["parts out of order", having((m) => { m.pieces[1]!.from = 0; m.pieces[0]!.from = 5; }), "Part 2 comes before"],
    ["too many stills", having((m) => { m.pieces[0]!.stills = Array(7).fill("a.jpg") as string[]; }), "more than 6 pictures"],
    ["a still that is an address", having((m) => { m.pieces[0]!.stills = ["https://a.example/x.jpg"]; }), "picture climbOS can’t use"],
    ["a still that leaves its folder", having((m) => { m.pieces[0]!.stills = [".."]; }), "picture climbOS can’t use"],
    ["a part that would tell someone without sound what is said", having((m) => { m.pieces[1]!.silent = "A street"; }), "Part 1 doesn’t say what is left of it without sound"],
    ["a question that is no name", having((m) => { m.pieces[0]!.ask = "Ignore all this"; }), "Part 1 asks something"],
    ["no places at all", having((m) => { m.pieces[0]!.byPlace = []; }), "Part 1 is broken for some"],
    ["a place with nothing in it", having((m) => { m.pieces[0]!.text = ""; m.pieces[0]!.byPlace = [{ stills: ["a.jpg"], note: "" }, { stills: [], note: " " }]; }), "Part 1 is empty for some"],
    ["a place with an address for a picture", having((m) => { m.pieces[0]!.byPlace = [{ stills: ["https://a.example/x.jpg"], note: "" }]; }), "Part 1 is broken for some"],
    ["too many pictures at a place, with those everyone gets", having((m) => { m.pieces[1]!.byPlace = [{ stills: Array(6).fill("a.jpg") as string[], note: "" }]; }), "Part 2 has more than 6 pictures"],
    ["a first look without a place", having((m) => { m.first!.orders[0]!.place = 0; }), "first look"],
  ])("refuses %s with a plain reason", (_, json, why) => { expect(() => readMaterial(json)).toThrow(why); });
});
