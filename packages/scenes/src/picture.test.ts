import { describe, expect, it } from "vitest";
import { pictureSize, shown, typed } from "./picture.ts";
import { gif, jpeg, png, webp, webpLossless, webpExtended } from "./pictures.fixture.ts";

describe("a picture's own header", () => {
  it("gives the size of a PNG, JPEG, GIF and each kind of WebP", () => {
    expect(pictureSize(png(640, 480), "image/png")).toEqual({ width: 640, height: 480 });
    expect(pictureSize(jpeg(300, 200), "image/jpeg")).toEqual({ width: 300, height: 200 });
    expect(pictureSize(gif(16, 9), "image/gif")).toEqual({ width: 16, height: 9 });
    expect(pictureSize(webp(120, 80), "image/webp")).toEqual({ width: 120, height: 80 });
    expect(pictureSize(webpLossless(121, 81), "image/webp")).toEqual({ width: 121, height: 81 });
    expect(pictureSize(webpExtended(5000, 3000), "image/webp")).toEqual({ width: 5000, height: 3000 });
  });
  it("goes by the bytes, whatever type the file claims", () => {
    expect(pictureSize(png(10, 20), "image/jpeg")).toEqual({ width: 10, height: 20 });
    expect(pictureSize(jpeg(10, 20), "image/gif")).toEqual({ width: 10, height: 20 });
    for (const claim of ["constructor", "__proto__", "toString", "", "image/svg+xml"]) expect(pictureSize(png(10, 20), claim)).toEqual({ width: 10, height: 20 });
    expect(typed({ name: "a.png", mime: "image/png", bytes: jpeg(10, 20) })).toMatchObject({ name: "a.png", mime: "image/jpeg" });
    const page = { mime: "text/html", bytes: new TextEncoder().encode("<html>") };
    expect(typed(page)).toBe(page);
  });
  it("takes another limit when it is given one", () => {
    const big = { side: 30_000, pixels: 64_000_000 };
    expect(pictureSize(png(8064, 6048), "image/png")).toBeNull();
    expect(pictureSize(png(8064, 6048), "image/png", big)).toEqual({ width: 8064, height: 6048 });
    expect(shown({ bytes: png(8000, 8000), mime: "image/png" })).toBe(false);
    expect(shown({ bytes: png(8000, 8000), mime: "image/png" }, big)).toBe(true);
  });
  it("refuses bytes that are no picture, whatever they claim", () => {
    const svg = new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`);
    const html = new TextEncoder().encode("<!doctype html><script>alert(1)</script>");
    expect(pictureSize(svg, "image/png")).toBeNull();
    expect(pictureSize(html, "image/jpeg")).toBeNull();
    for (const claim of ["constructor", "__proto__", "image/svg+xml"]) expect(pictureSize(svg, claim)).toBeNull();
    expect(pictureSize(new Uint8Array([137, 80, 78, 71]), "image/png")).toBeNull();
    expect(pictureSize(new Uint8Array([255, 216, 255]), "image/jpeg")).toBeNull();
  });
  it("refuses a picture absurdly large, or with no size", () => {
    expect(pictureSize(png(8001, 10), "image/png")).toBeNull();
    expect(pictureSize(png(10, 8001), "image/png")).toBeNull();
    expect(pictureSize(png(7000, 7000), "image/png")).toBeNull();
    expect(pictureSize(png(0, 10), "image/png")).toBeNull();
    expect(pictureSize(gif(65535, 65535), "image/gif")).toBeNull();
    expect(pictureSize(png(8000, 5000), "image/png")).toEqual({ width: 8000, height: 5000 });
  });
});
