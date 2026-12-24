import { describe, expect, it } from "vitest";
import type { Subject } from "@climbos/engine";
import { scene } from "./index.ts";
import { jpeg, png as picture } from "./pictures.fixture.ts";

const subject = (over: Partial<Subject> = {}): Subject => ({ type: "page", title: "A page", files: [], fields: {}, ...over });
const pdf = { name: "a.pdf", mime: "application/pdf", size: 1, asset: "x" };
const png = (n: number, from = "a.pdf") => ({ name: `page-${n}.png`, from, mime: "image/png", bytes: new Uint8Array([n]) });
const photo = { name: "photo one.png", mime: "image/png", size: 1, asset: "p" };

describe("page scene", () => {
  it("shows pasted text as text, never as markup", () => {
    const s = scene(subject({ text: "Hello <script>alert(1)</script>\n\nSecond" }), [], "desktop");
    expect(s.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(s.html).not.toContain("<script");
    expect(s.html.match(/<p dir="auto">/g)?.length).toBe(2);
  });
  it("shows page images in order", () => {
    const s = scene(subject({ files: [pdf] }), [png(1), png(2), png(3)], "desktop");
    const srcs = [...s.html.matchAll(/<img decoding="sync" src="([^"]+)"/g)].map((m) => m[1]);
    expect(srcs).toEqual(["/f/page-1.png", "/f/page-2.png", "/f/page-3.png"]);
    expect([...s.files.keys()]).toEqual(["/f/page-1.png", "/f/page-2.png", "/f/page-3.png"]);
  });
  it("stops at 30 pages and says so", () => {
    const s = scene(subject({ files: [pdf] }), Array.from({ length: 40 }, (_, i) => png(i + 1)), "desktop");
    expect(s.html.match(/<img /g)?.length).toBe(30);
    expect(s.html).toContain("Pages 31 to 40 aren't shown.");
    expect(s.files.size).toBe(30);
  });
  it("shows a plain block for a missing file", () => {
    const s = scene(subject({ files: [{ name: "gone.pdf", mime: "application/pdf", size: 1, asset: "x" }] }), [], "desktop");
    expect(s.html).toContain("This file is missing");
  });
  it("phone scene fits the viewport", () => {
    const s = scene(subject({ text: "Hi" }), [png(1)], "phone");
    expect(s.html).toContain('<meta name="viewport" content="width=device-width">');
    const widths = [...s.html.matchAll(/(?<!max-)width:\s*(\d+)px/g)].map((m) => Number(m[1]));
    expect(widths.every((w) => w <= 390)).toBe(true);
    expect(s.html).not.toContain("<script");
  });
  it("decides missing per file", () => {
    const s = scene(subject({ files: [pdf, photo] }), [{ name: "photo one.png", mime: "image/png", bytes: picture(640, 480) }], "desktop");
    expect(s.html).toContain("This file is missing: a.pdf");
    expect(s.html).not.toContain("missing: photo");
  });
  it("draws an uploaded image under its own name", () => {
    const s = scene(subject({ files: [photo] }), [{ name: "photo one.png", mime: "image/png", bytes: picture(640, 480) }], "desktop");
    expect(s.html).toContain('<img decoding="sync" src="/f/i/photo%20one.png"');
    expect(s.files.has("/f/i/photo%20one.png")).toBe(true);
  });
  const uploads = (...all: Uint8Array[]) => scene(subject({ files: all.map((_, i) => ({ ...photo, name: `p${i + 1}.png` })) }), all.map((bytes, i) => ({ name: `p${i + 1}.png`, mime: "image/png", bytes })), "desktop");
  it("never serves an uploaded file that is no picture, and says so", () => {
    const text = (s: string) => new TextEncoder().encode(s);
    for (const bad of [text("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"), text("<!doctype html><script>alert(1)</script>"), new Uint8Array(0)]) {
      const s = uploads(bad);
      expect(s.html).toContain("Picture not shown: p1.png");
      expect(s.html).not.toContain("This file is missing");
      expect(s.html).not.toContain("<img ");
      expect(s.files.size).toBe(0);
    }
  });
  it("serves a JPEG saved as .png as the JPEG it is", () => {
    const s = uploads(jpeg(300, 200));
    expect(s.files.get("/f/i/p1.png")?.mime).toBe("image/jpeg");
  });
  it("shows a tall screenshot and a phone's largest photo, but nothing past that", () => {
    for (const [w, h] of [[1280, 30_000], [8064, 6048], [8000, 8000]] as const) expect(uploads(picture(w, h)).files.size, `${w}x${h}`).toBe(1);
    for (const [w, h] of [[30_001, 100], [8001, 8000], [30_000, 30_000]] as const) {
      expect(uploads(picture(w, h)).files.size, `${w}x${h}`).toBe(0);
      expect(uploads(picture(w, h)).html).toContain("Picture not shown: p1.png");
    }
  });
  it("shows pictures up to 128 million pixels together, and skips only the ones that don't fit", () => {
    const why = "The pictures on this page are too large to show all of them.", big = picture(8000, 8000);
    const full = uploads(big, big);
    expect(full.files.size).toBe(2);
    expect(full.html).not.toContain(why);
    const s = uploads(big, picture(8000, 7999), picture(100, 100), big, picture(10, 10));
    expect([...s.files.keys()]).toEqual(["/f/i/p1.png", "/f/i/p2.png", "/f/i/p5.png"]);
    for (const n of [3, 4]) expect(s.html).toContain(`Picture not shown: p${n}.png`);
    expect(s.html.split(why)).toHaveLength(2);
  });
  it("counts a PDF's pages towards that, and still shows every page", () => {
    const pages = Array.from({ length: 12 }, (_, i) => ({ ...png(i + 1), bytes: picture(1280, 10_240) }));
    const s = scene(subject({ files: [pdf, photo] }), [...pages, { name: "photo one.png", mime: "image/png", bytes: picture(10, 10) }], "desktop");
    expect(s.html.match(/<img /g)?.length).toBe(12);
    expect(s.html).toContain("Picture not shown: photo one.png");
  });
  it("shows a pdf with no pages as missing beside a good image", () => {
    const s = scene(subject({ files: [pdf, photo] }), [{ name: "photo one.png", mime: "image/png", bytes: picture(640, 480) }], "desktop");
    expect(s.html.match(/<img /g)?.length).toBe(1);
    expect(s.html).toContain("This file is missing: a.pdf");
  });
  it("an uploaded picture named like a PDF page never takes that page's place", () => {
    const named = { name: "page-1.png", mime: "image/png", size: 1, asset: "p" }, own = { name: "page-1.png", mime: "image/png", bytes: picture(640, 480) };
    const s = scene(subject({ files: [pdf, named] }), [png(1), own], "desktop");
    expect([...s.files.entries()].map(([path, f]) => [path, f.bytes[0]])).toEqual([["/f/page-1.png", 1], ["/f/i/page-1.png", 137]]);
  });
  it("says which pages and files the time ran out for", () => {
    const late = (n: number) => ({ ...png(n), bytes: new Uint8Array(0), late: true });
    const s = scene(subject({ files: [pdf, photo] }), [png(1), png(2), late(3), late(4), { name: "photo one.png", mime: "image/png", bytes: new Uint8Array(0), late: true }], "desktop");
    expect(s.html.match(/<img /g)?.length).toBe(2);
    expect(s.html).toContain("Pages 3 to 4 of a.pdf took too long to draw and aren't shown.");
    expect(s.html).toContain("This file took too long to open: photo one.png");
    expect(s.html).not.toContain("This file is missing");
    const one = scene(subject({ files: [pdf] }), [png(1), late(2)], "desktop");
    expect(one.html).toContain("Page 2 of a.pdf took too long to draw and isn't shown.");
  });
  it("a long PDF cut by time: late pages up to the 30, the rest past the limit", () => {
    const late = (n: number) => ({ ...png(n), bytes: new Uint8Array(0), late: true }), over = (n: number) => ({ ...png(n), bytes: new Uint8Array(0) });
    const all = [...[1, 2].map((n) => png(n)), ...Array.from({ length: 28 }, (_, i) => late(i + 3)), ...[31, 32, 33].map(over)];
    const s = scene(subject({ files: [pdf] }), all, "desktop");
    expect(s.html.match(/<img /g)?.length).toBe(2);
    expect(s.html).toContain("Pages 3 to 30 of a.pdf took too long to draw and aren't shown.");
    expect(s.html).toContain("Pages 31 to 33 aren't shown.");
  });
  it("escapes title and file names", () => {
    const s = scene(subject({ title: "<b>x</b>", files: [{ ...pdf, name: "<i>.pdf" }] }), [], "desktop");
    expect(s.html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(s.html).toContain("missing: &lt;i&gt;.pdf");
    expect(s.html).not.toContain("<b>x");
  });
  it("has no heading for an empty title", () => {
    expect(scene(subject({ title: "  " }), [], "desktop").html).not.toContain("<h1>");
  });
});
