import { describe, expect, it } from "vitest";
import { DECK, isLarger, PDF, PPTX, sheetOf, type Device, type Subject } from "@climbos/engine";
import { scene, type Scene, type SceneFile } from "./index.ts";
import { json, page, pages, PIC, sound, titleOf } from "./sheet.fixture.ts";
import { png } from "./pictures.fixture.ts";

const ONLY = "Shown without its design: words and pictures only.";
const subject = (name: string, mime: string): Subject => ({ type: "deck", title: "Larkfield deck", fields: {}, files: [{ asset: "a", name, mime, bytes: 100 }] as unknown as Subject["files"] });
const pdf = (n: number, over: (n: number) => Partial<SceneFile> = () => ({}), texts?: { text: string; smallest: number | null }[]): SceneFile[] => [
  ...Array.from({ length: n }, (_, i): SceneFile => ({ name: `page-${i + 1}.png`, mime: "image/png", from: "a.pdf", bytes: png(1280, 720), ...over(i + 1) })),
  json("text.json", "a.pdf", texts ?? Array.from({ length: n }, (_, i) => ({ text: `\nPart ${i + 1}\nWe fix “leaks” & more`, smallest: 0.03 }))),
];
const drawn = (files: SceneFile[], device: Device = "desktop") => scene(subject("a.pdf", PDF), files, device);
const deck = (sheets: unknown[], more: object = {}, files: SceneFile[] = [], device: Device = "desktop") => scene(subject("a.pptx", PPTX), [json("doc.json", "a.pptx", { sheets, ...more }), ...files], device);
const main = (html: string) => /<main[^>]*>([\s\S]*)<\/main>/.exec(html)![1]!;
const nav = (html: string) => /<nav aria-label="Slides">([\s\S]*)<\/nav>/.exec(html)![1]!;
const link = (html: string, words: string) => new RegExp(`<a [^>]*href="([^"]+)"[^>]*>${words}</a>`).exec(html)?.[1];
/** The pages at normal size. */
const plain = (s: Scene) => pages(s).filter((p) => !p.includes("/larger"));
const slides = (s: Scene) => pages(s).filter((p) => sheetOf(p) !== null);

describe("a PDF deck", () => {
  const s = drawn(pdf(3));
  it("has a page for each slide, the list and the end", () => {
    expect(plain(s).sort()).toEqual(["/", "/all", "/end", "/s/2", "/s/3"]);
    sound(s);
  });
  it("names each slide by its number and first line, and gives a screen reader its words", () => {
    expect(titleOf(page(s, "/s/2"))).toBe("Slide 2 of 3: Part 2");
    const alt = / alt="([^"]*)"/.exec(main(page(s, "/s/2")))![1]!;
    expect(alt).toContain("Part 2\nWe fix “leaks” &amp; more");
    expect(main(page(s, "/s/2")).match(/<img /g)).toHaveLength(1);
  });
  it("moves one slide each way with one link", () => {
    const way = (p: string) => { const n = nav(page(s, p)); return [link(n, "Previous"), link(n, "Next"), link(n, "All slides")]; };
    expect(way("/")).toEqual([undefined, "/s/2", DECK.all]);
    expect(way("/s/2")).toEqual(["/", "/s/3", DECK.all]);
    expect(way("/s/3")).toEqual(["/s/2", DECK.end, DECK.all]);
    expect(nav(page(s, "/s/2"))).toContain("Slide 2 of 3");
  });
  it("lists every slide with its title, and the end leads back", () => {
    const list = page(s, DECK.all);
    expect([...main(list).matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual(["/", "/s/2", "/s/3"]);
    expect(main(list)).toContain("Part 3");
    expect(titleOf(list)).toBe("All slides");
    // The list has a page of its own and is never beside a slide.
    for (const p of slides(s)) expect(page(s, p)).not.toContain("<aside");
    expect(page(s, DECK.end)).toContain("End of the deck");
    expect(link(page(s, DECK.end), "Back to the first slide")).toBe("/");
  });
  it("says nothing about its design, and is the same page on a phone", () => {
    for (const p of pages(s)) expect(page(s, p)).not.toContain(ONLY);
    sound(drawn(pdf(3), "phone"));
  });
  it("says when a slide has no words, came too late or is no picture, and never leaves it blank", () => {
    const some = drawn(pdf(4, (n) => (n === 3 ? { bytes: PIC.svg } : n === 4 ? { bytes: new Uint8Array(0), late: true } : {}), [{ text: "One", smallest: 0.1 }, { text: " ", smallest: null }]));
    expect(page(some, "/s/2")).toContain(`alt="Slide 2, a picture with no text behind it"`);
    expect(titleOf(page(some, "/s/2"))).toBe("Slide 2 of 4");
    expect(main(page(some, "/s/3"))).toContain("This slide couldn’t be shown.");
    expect(main(page(some, "/s/4"))).toContain("This page took too long to draw.");
    expect(main(page(some, "/s/4"))).toContain("a fault of this study");
    sound(some);
  });
  it("shows the first 30 of a long one and says so on the last", () => {
    const long = drawn(pdf(44, (n) => (n > 30 ? { bytes: new Uint8Array(0) } : {})));
    expect(slides(long).filter((p) => !isLarger(p))).toHaveLength(30);
    expect(titleOf(page(long, "/s/30"))).toBe("Slide 30 of 30: Part 30");
    expect(page(long, "/s/30")).toContain("Slides 31 to 44 aren’t shown.");
    expect(page(long, "/s/29")).not.toContain("aren’t shown");
    expect(page(drawn(pdf(31, (n) => (n > 30 ? { bytes: new Uint8Array(0) } : {}))), "/s/30")).toContain("Slide 31 isn’t shown.");
  });
  it("opens a slide larger on a phone or a zoomed screen, with Next still one link away", () => {
    for (const device of ["phone", "desktop"] as const) {
      const s = drawn(pdf(3), device), at = page(s, "/s/2"), to = link(nav(at), "Larger")!;
      expect(to).toBe("/s/2/larger");
      expect(link(nav(s.html), "Larger")).toBe("/larger");
      const big = page(s, to);
      expect(titleOf(big)).toBe("Slide 2 of 3: Part 2, larger");
      expect([link(nav(big), "Back to normal size"), link(nav(big), "Next"), link(nav(big), "Next part")]).toEqual(["/s/2", "/s/3/larger", undefined]);
      expect(link(nav(page(s, "/s/3/larger")), "Next")).toBe(DECK.end);
      // The same picture twice: its left half, then its right.
      expect([...main(big).matchAll(/<p class="half">([^<]+)<\/p>/g)].map((m) => m[1])).toEqual(["Left half", "Right half"]);
      expect(main(big).match(/src="\/f\/d\/2"/g)).toHaveLength(2);
      sound(s);
    }
    // A computer at its normal size shows slides large enough already.
    expect(drawn(pdf(3)).html).toMatch(/\.zoomed\{display:none\}[\s\S]*@media\(max-width:1000px\)\{\.zoomed\{display:inline-block\}\}/);
    expect(nav(drawn(pdf(3), "phone").html)).not.toContain("zoomed");
    expect(nav(drawn(pdf(3)).html)).toContain(`class="zoomed">Larger`);
    // Nothing to enlarge on one that wasn't drawn, so the one before leads to it at its normal size.
    const late = drawn(pdf(2, (n) => (n === 2 ? { bytes: new Uint8Array(0), late: true } : {})), "phone");
    expect(page(late, "/s/2")).not.toContain("Larger");
    expect(link(nav(page(late, "/larger")), "Next")).toBe("/s/2");
  });
  it("throws when nothing could be read", () => {
    for (const files of [[], pdf(3, () => ({ bytes: new Uint8Array(0), late: true })), [{ name: "a.pdf", mime: PDF, bytes: new Uint8Array(0), late: true }]]) expect(() => drawn(files)).toThrow(/^unread$/);
  });
});

describe("a PowerPoint deck", () => {
  const p = (text: string) => ({ t: "p", text });
  it("shows its words and pictures, and says on every slide that the design is missing", () => {
    const s = deck([{ title: "Our plan", blocks: [p("One"), { t: "li", text: "a" }, { t: "li", text: "b" }, { t: "pic", name: "pic-1.png", alt: "A van" }] }, { title: "Prices", blocks: [{ t: "h", text: "Prices", level: 1 }, { t: "table", rows: [["Plan", "Price"], ["Small", "$48"]] }] }], {}, [{ name: "pic-1.png", mime: "image/png", from: "a.pptx", bytes: png(40, 30) }]);
    for (const at of slides(s)) expect(page(s, at), at).toContain(ONLY);
    const first = main(page(s, "/"));
    expect(first).toContain(`<h2 dir="auto">Our plan</h2>`);
    expect(first).toMatch(/<ul dir="auto"><li>a<\/li><li>b<\/li><\/ul>/);
    expect(first).toMatch(/<img decoding="sync" src="\/f\/d\/[^"]+" alt="A van"/);
    // A title that is among the slide's words already isn't said twice.
    expect(main(page(s, "/s/2")).match(/Prices/g)).toHaveLength(1);
    expect(main(page(s, "/s/2"))).toMatch(/<th scope="col" dir="auto">Plan<\/th>[\s\S]*<td dir="auto">\$48<\/td>/);
    sound(s);
  });
  it("shows hostile words as typed, with nothing to run or click", () => {
    const s = deck([{ title: `"><img src=x onerror=alert(1)>`, blocks: [p("<script>alert(1)</script>"), p("javascript:alert(1) https://evil.example"), p("שלום עולם \u202e gnp"), p("W".repeat(1900)), { t: "table", rows: Array.from({ length: 500 }, () => Array(20).fill("<b>x</b>")) }, { t: "pic", name: "../../x.png", alt: `" onload="x` }] }], {}, [], "phone");
    const html = page(s, "/");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(main(html)).not.toMatch(/<a |<script|<b>/);
    expect(main(html)).toContain(`<p dir="auto">שלום`);
    expect(html).toMatch(/\.wide\{[^}]*overflow-x:auto/);
    expect(main(html)).toMatch(/<div class="wide"[^>]*><table dir="ltr">/);
    expect(main(html)).toContain("Tables are shown up to 40 rows and 8 columns.");
    expect(main(html)).toContain("This picture couldn’t be shown. That is a fault of this study, not of the deck.");
    expect(pages(s).some((p) => p.includes("larger"))).toBe(false);
    sound(s, true);
  });
  it("shows the first 30 of 44 and says so", () => {
    const s = deck(Array.from({ length: 44 }, (_, i) => ({ title: `T${i + 1}`, blocks: [p("words")] })));
    expect(slides(s)).toHaveLength(30);
    expect(page(s, "/s/30")).toContain("Slides 31 to 44 aren’t shown.");
  });
  it("runs a right-to-left table from the right", () => {
    const s = deck([{ title: "", blocks: [{ t: "table", rows: [["12 שם", "Price"], ["דנה", "$48"]] }, { t: "table", rows: [["Name", "שם"]] }] }]);
    expect([...s.html.matchAll(/<table[^>]*>/g)].map((m) => m[0])).toEqual([`<table dir="rtl">`, `<table dir="ltr">`]);
  });
  it("says when one slide holds nothing, and throws when all do", () => {
    const s = deck([{ title: "", blocks: [p("One")] }, { title: "", blocks: [] }]);
    expect(main(page(s, "/s/2"))).toContain("Nothing on this slide could be shown.");
    for (const none of [[{ title: "", blocks: [] }], [{ title: "", blocks: [{ t: "pic", name: "x.png", alt: "Van" }] }], [{ title: "\u200b", blocks: [p("\u200b \u2060")] }]]) expect(() => deck(none)).toThrow(/^unread$/);
    expect(() => scene(subject("a.pptx", PPTX), [json("doc.json", "a.pptx", "not json")], "desktop")).toThrow(/^unread$/);
    expect(() => scene({ ...subject("a.pptx", PPTX), files: [] }, [], "desktop")).toThrow(/^unread$/);
  });
});
