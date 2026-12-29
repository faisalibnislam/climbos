// The file a saved copy of a website is kept in, and the pages a visitor of it is served.
import { describe, expect, it, test } from "vitest";
import { copyScene, NOTHING, packCopy, readCopy, SCENE_URL, type SavedCopy } from "./index.ts";

const text = (s: string) => new TextEncoder().encode(s), said = (b?: Uint8Array) => new TextDecoder().decode(b);
const copy = (o: Partial<SavedCopy> = {}): SavedCopy => ({
  url: "https://www.shop.example/", at: "2026-12-29T10:00:00Z", pages: [{ urls: ["https://www.shop.example/"], title: "Shop" }, { urls: ["https://www.shop.example/products/mug", "https://www.shop.example/mug"], title: "Mug" }], gone: ["https://www.shop.example/cart"],
  files: [{ path: "/d/0", mime: "text/html", bytes: text("<p>wide home") }, { path: "/m/0", mime: "text/html", bytes: text("<p>narrow home") }, { path: "/d/1", mime: "text/html", bytes: text("<p>wide mug") }, { path: "/m/1", mime: "text/html", bytes: text("<p>narrow mug") }, { path: "/f/1.css", mime: "text/css", bytes: text("p{}") }], ...o,
});

describe("the file", () => {
  it("comes back as it went in", () => { expect(readCopy(packCopy(copy()))).toEqual(copy()); });
  test.each<[string, Uint8Array]>([
    ["something else", text("hello there, this is no copy")], ["one that was cut short", packCopy(copy()).slice(0, -3)], ["one with more behind it", new Uint8Array([...packCopy(copy()), 1])],
    ["a script among its files", packCopy(copy({ files: [...copy().files, { path: "/f/2.js", mime: "text/javascript", bytes: text("alert(1)") }] }))],
    ["a path of another kind", packCopy(copy({ files: [...copy().files, { path: "/p/1", mime: "text/html", bytes: text("x") }] }))],
    ["a page without its own file", packCopy(copy({ files: copy().files.slice(1) }))], ["no page at all", packCopy(copy({ pages: [], files: [] }))],
    ["an address that is no website", packCopy(copy({ pages: [{ urls: ["javascript:alert(1)"], title: "x" }, copy().pages[1]!] }))],
  ])("refuses %s", (_, bytes) => { expect(() => readCopy(bytes)).toThrow("saved copy couldn’t be read"); });
});

describe("the pages", () => {
  const wide = copyScene(copy(), "desktop"), narrow = copyScene(copy(), "phone"), { at, to, none } = wide.copy!, here = (path: string) => new URL(path, SCENE_URL).href;
  it("are those of the visitor's own kind of screen", () => {
    expect([wide.html, narrow.html]).toEqual(["<p>wide home", "<p>narrow home"]);
    expect([said(wide.files.get("/p/1")?.bytes), said(narrow.files.get("/p/1")?.bytes)]).toEqual(["<p>wide mug", "<p>narrow mug"]);
    expect([...wide.files.keys()]).toEqual(["/p/0", "/p/1", "/f/1.css"]);
  });
  it("go by the website's own addresses", () => {
    expect(to("http://shop.example")).toBe(SCENE_URL);
    expect(to("https://shop.example/mug?utm_source=x")).toBe(here("/p/1"));
    expect(to("https://shop.example/cart")).toBeNull();
    expect(at(SCENE_URL)).toEqual({ url: "https://www.shop.example/" });
    expect(at(here("/p/1#sizes"))).toEqual({ url: "https://www.shop.example/products/mug#sizes" });
  });
  it("take a press on what doesn't answer for none", () => { expect(at(here(`/p/1${NOTHING}`))).toEqual({ url: "https://www.shop.example/products/mug" }); });
  it("have a neutral name for it, and know the one the first copies used", () => {
    expect(NOTHING).not.toMatch(/climbos/i);
    expect(at(here("/p/1#climbos-nothing-here"))).toEqual({ url: "https://www.shop.example/products/mug" });
  });
  it("say which page isn't there", () => {
    expect(at(here("/gone/0"))).toEqual({ url: "https://www.shop.example/cart", absent: true });
    expect(at(here("/gone/0?q=mug"))).toEqual({ url: "https://www.shop.example/cart", absent: true });
    expect(at(here("/gone/77"))).toEqual({ url: "https://www.shop.example/", absent: true });
    expect(said(none.bytes)).toContain("This page isn’t in the saved copy");
  });
});
