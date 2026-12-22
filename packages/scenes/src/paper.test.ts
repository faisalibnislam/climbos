import { describe, expect, it } from "vitest";
import { DOCX, PAPER, PDF, type Device, type Subject } from "@climbos/engine";
import { scene, type SceneFile } from "./index.ts";
import { json, page, pages, PIC, sound, titleOf } from "./sheet.fixture.ts";
import { png } from "./pictures.fixture.ts";

const subject = (over: Partial<Subject> = {}): Subject => ({ type: "proposal", title: "Larkfield offer", fields: {}, files: [], ...over });
const file = (name: string, mime: string) => ({ files: [{ asset: "a", name, mime, bytes: 100 }] as unknown as Subject["files"] });
const nav = (html: string) => /<nav aria-label="Pages">([\s\S]*)<\/nav>/.exec(html)![1]!;
const link = (html: string, words: string) => new RegExp(`<a [^>]*href="([^"]+)"[^>]*>${words}</a>`).exec(html)?.[1];
const side = (html: string) => /<aside aria-label="Contents">([\s\S]*?)<\/aside>/.exec(html)?.[1];
const long = "# The offer\n\n" + Array.from({ length: 100 }, (_, i) => `Sentence ${i} has exactly nine more words in it here.`).join("\n\n");
const draw = (s: Subject, files: SceneFile[] = [], device: Device = "desktop") => scene(s, files, device);
const rtlPdf = (text: string): [Subject, SceneFile[], Device] => [subject(file("a.pdf", PDF)), [{ name: "page-1.png", mime: "image/png", from: "a.pdf", bytes: png(1280, 720) }, json("text.json", "a.pdf", [{ text, smallest: null }])], "phone"];

describe("pasted text", () => {
  const s = draw(subject({ text: long }));
  it("is parted into pages with a contents list", () => {
    expect(pages(s).sort()).toEqual(["/", "/contents", "/p/2", "/p/3"]);
    expect(page(s, PAPER.contents).match(/<li>/g)).toHaveLength(3);
    expect(titleOf(page(s, "/"))).toBe("Page 1 of 3: The offer");
    expect(titleOf(page(s, "/p/2"))).toMatch(/^Page 2 of 3: ./);
    sound(s);
  });
  it("moves one page each way, and ends without a page of its own", () => {
    const way = (p: string) => { const n = nav(page(s, p)); return [link(n, "Previous page"), link(n, "Next page"), link(n, "Contents")]; };
    expect(way("/")).toEqual([undefined, "/p/2", PAPER.contents]);
    expect(way("/p/2")).toEqual(["/", "/p/3", PAPER.contents]);
    expect(way("/p/3")).toEqual(["/p/2", undefined, PAPER.contents]);
  });
  it("shows the contents beside each page on a computer only, and marks the page it is on", () => {
    expect(side(page(s, "/p/2"))!.match(/<a /g)).toHaveLength(3);
    expect(side(page(s, "/p/2"))).toMatch(/<a href="\/p\/2" aria-current="page"/);
    const phone = draw(subject({ text: long }), [], "phone");
    for (const p of pages(phone)) expect(side(page(phone, p)), p).toBeUndefined();
    sound(phone);
  });
  it("keeps line breaks and right-to-left words, and shows tags as typed", () => {
    const html = draw(subject({ text: "Anna\nLarkfield\n\nשלום עולם\n\n<script>alert(1)</script>" })).html;
    expect(html).toContain(`<p dir="auto">Anna\nLarkfield</p>`);
    expect(html).toContain(`<p dir="auto">שלום עולם</p>`);
    expect(html).toContain("&lt;script&gt;");
    // The first words name the page, and aren't made a heading on it.
    expect(html).not.toContain("<h2");
    expect(html).not.toContain("Shown without its design");
  });
});

describe("an uploaded document", () => {
  it("shows one picture as one page", () => {
    const one = subject({ type: "onePager", ...file("a.png", "image/png") }), s = draw(one, [{ name: "a.png", mime: "image/png", bytes: png(800, 1100) }]);
    expect(pages(s)).toEqual(["/", "/larger", "/larger/2"]);
    expect(titleOf(s.html)).toBe("Page 1 of 1");
    expect(s.html).not.toContain("Next page");
    expect(s.html).toContain(`alt="Page 1, a picture with no text behind it"`);
    sound(s);
    expect(() => draw(one, [{ name: "a.png", mime: "image/png", bytes: PIC.svg }])).toThrow(/^unread$/);
    expect(() => draw(one)).toThrow(/^unread$/);
  });
  it("shows a PDF as drawn and a Word file without its design", () => {
    const pdf = draw(subject(file("a.pdf", PDF)), [...[1, 2].map((n) => ({ name: `page-${n}.png`, mime: "image/png", from: "a.pdf", bytes: png(1280, 1656) })), json("text.json", "a.pdf", [{ text: "Offer", smallest: 0.02 }, { text: "Price: $4,800", smallest: 0.02 }])]);
    expect(titleOf(page(pdf, "/p/2"))).toBe("Page 2 of 2: Price: $4,800");
    expect(pdf.html).not.toContain("Shown without its design");
    sound(pdf);
    const word = draw(subject(file("a.docx", DOCX)), [json("doc.json", "a.docx", { sheets: Array.from({ length: 30 }, (_, i) => ({ title: `T${i}`, blocks: [{ t: "h", text: `T${i}`, level: 1 }, { t: "h", text: "Under", level: 3 }] })), total: 44 })]);
    expect(word.html).toContain("Shown without its design: words and pictures only.");
    expect(word.html).toContain(`<h2 dir="auto">T0</h2><h4 dir="auto">Under</h4>`);
    expect(page(word, "/p/30")).toContain("Pages 31 to 44 aren’t shown.");
    sound(word);
  });
  it("starts a larger right-to-left page with its right half", () => {
    const say = (html: string) => [...html.matchAll(/<p class="half">(\w+) half/g)].map((m) => m[1]), words = (text: string) => page(draw(...rtlPdf(text)), "/larger");
    expect(say(words("هذا عرض السعر"))).toEqual(["Right", "Left"]);
    expect(say(words("12. The offer"))).toEqual(["Left", "Right"]);
    // The words go with the half that is read first.
    expect(words("هذا عرض السعر")).toMatch(/Right half.*alt="هذا عرض السعر".*Left half.*alt="The left half of the same picture"/);
  });
  it("opens a page larger on a phone, in parts read from top to bottom", () => {
    const s = draw(subject(file("a.pdf", PDF)), [1, 2].map((n) => ({ name: `page-${n}.png`, mime: "image/png", from: "a.pdf", bytes: png(1280, 1810) })), "phone");
    expect(pages(s).filter((p) => p.includes("larger"))).toEqual(["/larger", "/larger/2", "/p/2/larger", "/p/2/larger/2"]);
    const one = page(s, "/larger"), two = page(s, "/larger/2");
    expect([titleOf(one), titleOf(two)]).toEqual(["Page 1 of 2, larger", "Page 1 of 2, larger"]);
    expect(nav(one)).toContain("Page 1 of 2, part 1 of 2");
    expect([link(nav(one), "Next part"), link(nav(one), "Next page"), link(nav(one), "Back to normal size")]).toEqual(["/larger/2", "/p/2/larger", "/"]);
    expect([link(nav(two), "Previous part"), link(nav(two), "Next part"), link(nav(two), "Next page")]).toEqual(["/larger", undefined, "/p/2/larger"]);
    // The first part starts at the top, the last ends at the bottom, and they overlap, so no line is lost between them.
    const spans = [one, two].map((h) => { const [, ratio, top] = /aspect-ratio:1\/([\d.]+)"><img [^>]*margin:-?([\d.]+)% /.exec(h)!; return [Number(top) / 100, Number(top) / 100 + Number(ratio)]; });
    expect(spans[0]![0]).toBe(0);
    expect(spans[1]![0]).toBeLessThan(spans[0]![1]!);
    expect(spans[1]![1]).toBeCloseTo((1810 / 1280) * 1.85, 2);
    sound(s);
    expect(nav(draw(subject({ text: long }), [], "phone").html)).not.toContain("Larger");
  });
  it("throws when there is nothing to read", () => {
    for (const s of [subject(), subject({ text: " \n " }), subject({ text: "\u200b\u2060\n\n\u00ad \u3164" }), subject(file("a.docx", DOCX)), subject({ text: "Words", ...file("a.pdf", PDF) })]) expect(() => draw(s)).toThrow(/^unread$/);
  });
});
