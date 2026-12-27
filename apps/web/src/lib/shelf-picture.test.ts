// The shelf as it is drawn: where each thing stands, that nobody is told apart by size or by what is missing, and how a picture is trimmed to its content. The drawing itself is looked at in a browser.
import { describe, expect, test } from "vitest";
import { readShelf, SHELF_FORMS, shelfOrders } from "@climbos/engine";
import { artOf } from "./first-look";
import { contentBox, clearedEdges, drawings, fitted, inPack, placesOf, scene, type Paint } from "./shelf-picture";

const shelf = (form: string, fields: Record<string, string> = {}) => readShelf({ type: "shelf", title: "Norrland", files: [], fields: { form, what: "oat drink", price: "£2.49", rating: "4.5", line: "From one valley", place: "0.6 miles", ...fields } });
/** Pixels of a picture: `at` gives red, green, blue and alpha of each. */
const pixels = (w: number, h: number, at: (x: number, y: number) => [number, number, number, number]) => { const d = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set(at(x, y), (y * w + x) * 4); return d; };
const WHITE: [number, number, number, number] = [255, 255, 255, 255], RED: [number, number, number, number] = [200, 30, 30, 255];

describe("where things stand", () => {
  test("every form has a place for two to six of them, inside the picture and never over each other, all as high as the next", () => {
    for (const form of SHELF_FORMS) for (let n = 2; n <= 6; n++) {
      const all = placesOf(form, n);
      expect(all).toHaveLength(n);
      expect(new Set(all.map((b) => Math.round(b.h))).size).toBe(1);
      for (const [i, a] of all.entries()) {
        expect([form, n, a.x >= 0 && a.y >= 0 && a.x + a.w <= 1200 && a.y + a.h <= 960]).toEqual([form, n, true]);
        for (const b of all.slice(i + 1)) expect([form, n, a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y]).toEqual([form, n, true]);
        // From left to right and from the top down, as the words beside the picture say.
        const before = all[i - 1];
        if (before) expect(a.y > before.y || (a.y === before.y && a.x > before.x)).toBe(true);
      }
    }
  });
  test("a picture stands in its place as high as the others, or as wide as the place when it is wide", () => {
    expect(fitted({ width: 100, height: 400 }, { x: 0, y: 0, w: 300, h: 300 })).toEqual({ x: 112.5, y: 0, w: 75, h: 300 });
    expect(fitted({ width: 900, height: 300 }, { x: 10, y: 0, w: 300, h: 300 })).toEqual({ x: 10, y: 200, w: 300, h: 100 });
  });
});

describe("a picture is trimmed to its content", () => {
  test("where its edge is one colour, or clear", () => {
    const pack = pixels(100, 100, (x, y) => (x >= 30 && x < 60 && y >= 10 && y < 90 ? RED : WHITE)), clear = pixels(100, 100, (x, y) => (x >= 30 && x < 60 && y >= 10 && y < 90 ? RED : [0, 0, 0, 0]));
    expect(contentBox(pack, 100, 100)).toEqual({ x: 30, y: 10, w: 30, h: 80 });
    expect(contentBox(clear, 100, 100)).toEqual({ x: 30, y: 10, w: 30, h: 80 });
  });
  test("and left as it is when it is a photo to its edge, or nothing but one colour", () => {
    expect(contentBox(pixels(40, 40, (x, y) => [x * 6, y * 6, 90, 255]), 40, 40)).toEqual({ x: 0, y: 0, w: 40, h: 40 });
    expect(contentBox(pixels(40, 40, () => WHITE), 40, 40)).toEqual({ x: 0, y: 0, w: 40, h: 40 });
  });
  test("the paper around it goes, and white inside it stays", () => {
    // A red ring with white in it, on white.
    const ring = pixels(60, 60, (x, y) => (x >= 10 && x < 50 && y >= 10 && y < 50 && !(x >= 20 && x < 40 && y >= 20 && y < 40) ? RED : WHITE)), out = clearedEdges(ring, 60, 60)!, alpha = (x: number, y: number) => out[(y * 60 + x) * 4 + 3];
    expect([alpha(0, 0), alpha(12, 12), alpha(30, 30)]).toEqual([0, 255, 255]);
    // A white pack on white would vanish with it, so then nothing is taken.
    expect(clearedEdges(pixels(60, 60, (x, y) => (x === 30 && y > 20 ? RED : WHITE)), 60, 60)).toBeNull();
    expect(clearedEdges(pixels(40, 40, (x, y) => [x * 6, y * 6, 90, 255]), 40, 40)).toBeNull();
  });
});

describe("the made-up ones", () => {
  test("differ in colours and in what is on them, and are drawn alike each time", () => {
    for (const form of SHELF_FORMS) { const s = shelf(form), all = Object.values(drawings(s)).map((x) => artOf(x)); expect(all).toHaveLength(6); expect([new Set(all.map((a) => a.colours)).size, new Set(all.map((a) => a.picture)).size]).toEqual([6, 6]); expect(drawings(shelf(form))).toEqual(drawings(s)); }
  });
});

/** A canvas that only remembers what was written on it. */
const paper = () => { const written: { text: string; x: number; y: number }[] = [], known: Record<string, unknown> = { measureText: (s: string) => ({ width: s.length * 8 }), fillText: (text: string, x: number, y: number) => written.push({ text, x, y }), createLinearGradient: () => ({ addColorStop: () => {} }) }; return { written, c: new Proxy(known, { get: (t, k: string) => t[k] ?? (() => {}), set: (t, k: string, v) => { if (typeof t[k] !== "function") t[k] = v; return true; } }) as unknown as CanvasRenderingContext2D }; };
describe("what stands in a pack", () => {
  test("food and drink, and nothing whose name only begins with one", () => {
    for (const what of ["oat drink", "a bag of coffee beans", "dark chocolate", "gluten-free crackers for kids", "protein bars", "Olive oil", "green tea with mint"]) expect([what, inPack(what)]).toEqual([what, true]);
    for (const what of ["a laptop stand", "coffee table", "a tea towel", "water bottle", "a pull-up bar", "bread maker", "a lamp for the kitchen", "", "wine glasses", "a bag"]) expect([what, inPack(what)]).toEqual([what, false]);
  });
  test("so on a results page a laptop stand has no carton with a name on it, and an oat drink has one", () => {
    const names = (what: string) => { const { c, written } = paper(), s = shelf("listing", { what, line: "" }); scene(c, s, s.things.map((thing) => ({ thing }))); return written.filter((w) => w.text.includes("Taviso")).length; };
    expect([names("a laptop stand"), names("oat drink")]).toEqual([1, 2]);
  });
});
describe("what is drawn", () => {
  test("each has its letter, name, price, and what else is known of it, in every order and every form", () => {
    for (const form of SHELF_FORMS) {
      const s = shelf(form);
      for (const order of shelfOrders(s.things.length)) {
        const { c, written } = paper(), here = order.map((n): Paint => ({ thing: s.things[n]! }));
        scene(c, s, here);
        const text = written.map((w) => w.text);
        for (const t of s.things) for (const said of [t.id, t.price!, ...(t.rating ? [t.rating] : []), ...(t.place ? [t.place] : [])]) expect([form, said, text.some((x) => x.includes(said))]).toEqual([form, said, true]);
        // The letters come in the order the words beside the picture give.
        const letters = written.filter((w) => /^[A-F]$/.test(w.text)).map((w) => w.text);
        expect(letters.slice(0, 6)).toEqual(order.map((n) => s.things[n]!.id));
      }
    }
  });
  test("nothing says which one is tested, and no shop, marketplace or map has a name", () => {
    for (const form of SHELF_FORMS) { const { c, written } = paper(), s = shelf(form); scene(c, s, s.things.map((thing) => ({ thing }))); expect(written.map((w) => w.text).join(" ")).not.toMatch(/yours|tested|amazon|google|ebay|etsy|yelp|apple|sponsored|\bad\b/i); }
  });
  test("what one of them lacks, none of them shows", () => {
    const { c, written } = paper(), s = shelf("listing", { price: "ask us", rating: "" });
    scene(c, s, s.things.map((thing) => ({ thing })));
    expect(written.map((w) => w.text).join(" ")).not.toMatch(/£|of 5|\d\.\d/);
  });
});
