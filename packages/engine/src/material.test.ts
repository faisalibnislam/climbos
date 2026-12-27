// What a test without a browser is made of is written by a page in somebody's browser, so it is read as a stranger's file.
import { describe, expect, it } from "vitest";
import { readMaterial, type Material } from "./material.ts";

const good: Material = { v: 1, unit: "words", length: 30, language: "en", pieces: [{ title: "Chapter 1", from: 0, to: 10, text: "It rained." }, { title: "Chapter 2", from: 10, to: 30, text: "It stopped.", heard: "Rain", stills: ["still-02-1.jpg"] }],
  first: { title: "The rain", line: "A wet book", orders: [{ picture: "first-1.jpg", place: 2 }] } };
const having = (change: (m: Record<string, never> & typeof good) => void) => { const m = structuredClone(good); change(m as never); return m; };

describe("reading material", () => {
  it("gives back what it knows and drops the rest", () => {
    expect(readMaterial(good)).toEqual(good);
    expect(readMaterial({ ...good, script: "x", pieces: good.pieces.map((p) => ({ ...p, onload: "x" })) })).toEqual(good);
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
    ["a first look without a place", having((m) => { m.first!.orders[0]!.place = 0; }), "first look"],
  ])("refuses %s with a plain reason", (_, json, why) => { expect(() => readMaterial(json)).toThrow(why); });
});
