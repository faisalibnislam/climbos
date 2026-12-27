// The pictures of New test's quick looks, ideas and shelves: kept while the page is open, and why one was refused.
import { beforeEach, describe, expect, test, vi } from "vitest";

const pictures = vi.hoisted(() => ({ read: vi.fn(async (f: File, side: number) => { if (f.name.includes("bad")) throw new Error("This picture can’t be opened, so try another one."); return { blob: new Blob([f.name]), width: side, height: 300 }; }), pages: vi.fn(async () => [1, 2, 3].map((n) => ({ blob: new Blob([`page ${n}`]), width: 900, height: 1200 }))) }));
vi.mock("./picture", () => ({ readPicture: pictures.read }));
vi.mock("./pdf-pictures", () => ({ pdfPictures: pictures.pages }));
const { addPictures, backFrom, dropPictures, keptOf, newPictures, picturesOf, removePicture } = await import("./ideas");
const file = (name: string, type = "image/png") => new File(["x"], name, { type });
let key = "";
beforeEach(() => { key = newPictures(); });

describe("the pictures of one version", () => {
  test("are made small as the form asks, in the order they were added", async () => {
    await addPictures(key, "own", [file("a.png"), file("b.png")], { side: 640, most: 6 });
    expect(picturesOf(key).at.own!.map((p) => [p.name, p.width])).toEqual([["a.png", 640], ["b.png", 640]]);
    removePicture(key, "own", 0);
    expect(picturesOf(key).at.own!.map((p) => p.name)).toEqual(["b.png"]);
  });
  test("one takes the place of the other where only one fits, and more than fit are refused with the reason", async () => {
    await addPictures(key, "own", [file("a.png")], { side: 640, most: 1 });
    await addPictures(key, "own", [file("b.png")], { side: 640, most: 1 });
    expect(picturesOf(key).at.own!.map((p) => p.name)).toEqual(["b.png"]);
    await addPictures(key, "close", [file("1.png"), file("2.png"), file("3.png")], { side: 900, most: 2 });
    expect([picturesOf(key).at.close!.length, picturesOf(key).refused?.close]).toEqual([2, "Up to 2 pictures fit here, so the rest was left out."]);
  });
  test("a file that can't be opened says so where it was added, and what was there stays", async () => {
    await addPictures(key, "own", [file("a.png")], { side: 640, most: 1 });
    await addPictures(key, "own", [file("bad.png")], { side: 640, most: 1 });
    expect([picturesOf(key).at.own!.length, picturesOf(key).refused, picturesOf(key).opening]).toEqual([1, { own: "This picture can’t be opened, so try another one." }, undefined]);
    await addPictures(key, "own", [file("c.png")], { side: 640, most: 1 });
    expect(picturesOf(key).refused?.own).toBeUndefined();
  });
  test("a PDF gives its pages, where one may be added", async () => {
    await addPictures(key, "own", [file("prices.pdf", "application/pdf")], { side: 1200, most: 6, pdf: true });
    expect(picturesOf(key).at.own!.map((p) => p.name)).toEqual(["prices.pdf, page 1", "prices.pdf, page 2", "prices.pdf, page 3"]);
    expect(pictures.pages).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ side: 1200, most: 3 + 3 }));
  });
  test("one that was dropped meanwhile stays gone", async () => {
    const going = addPictures(key, "own", [file("a.png")], { side: 640, most: 1 });
    dropPictures(key);
    await going;
    expect(picturesOf(key).at).toEqual({});
  });
  test("are kept with their places and come back as they were", async () => {
    await addPictures(key, "own", [file("a.png")], { side: 640, most: 1 });
    await addPictures(key, "r1", [file("rival.png")], { side: 900, most: 1 });
    const kept = keptOf(key)!, again = newPictures(backFrom(kept));
    expect(Object.fromEntries(Object.entries(picturesOf(again).at).map(([k, all]) => [k, all.map((p) => p.name)]))).toEqual({ own: ["a.png"], r1: ["rival.png"] });
    expect(keptOf(newPictures())).toBeUndefined();
  });
});
