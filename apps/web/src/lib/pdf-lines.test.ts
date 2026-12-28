// Putting a PDF's lines together: what is one paragraph, and what only stands above or below every page.
import { expect, test } from "vitest";
import { slow } from "../../../../packages/engine/test/speed";
import { linesOn, pdfText, type PdfLine } from "./pdf-lines";

/** A line of 10-point type at a place on the page, each letter 5 wide. */
const line = (text: string, y: number, x = 50, size = 10): PdfLine => ({ text, x, end: x + text.length * 5, y, size });
const full = (start: string, y: number, x = 50) => line(start.padEnd((300 - x) / 5, " words"), y, x);

const body = (from: number) => ["rain", "and", "more", "of", "it", "still", "fell", "there"].map((w, i) => full(w, from - i * 12));

test("bits on one line are one line, and a stamp across the page isn't text", () => {
  const bit = (str: string, x: number, y: number, more = {}) => ({ str, width: str.length * 5, transform: [10, 0, 0, 10, x, y], hasEOL: false, ...more });
  expect(linesOn([bit("The ", 50, 700), bit("rain", 70, 700), bit("1", 90, 704, { transform: [6, 0, 0, 6, 90, 704] }), bit("came.", 50, 688), bit("DRAFT", 100, 300, { transform: [30, 30, -30, 30, 100, 300] })]).map((l) => [l.text, l.tilted])).toEqual([["The rain1", undefined], ["came.", undefined], ["DRAFT", true]]);
  // Arabic runs from the right, so a line starts where it is furthest right.
  expect(linesOn([bit("جاء المطر", 200, 700, { dir: "rtl" })])[0]).toMatchObject({ x: -245, end: -200 });
});
test("a paragraph goes on over the page, without running heads and page numbers", () => {
  const pages = [1, 2, 3, 4].map((n) => [line("THE LATE VAN", 780), full(["Ada", "Tom", "Eve", "Sam"][n - 1]!, 700), full("and", 688), full("then", 676), line(String(n + 6), 20, 150)]);
  const text = pdfText(pages);
  expect(text).not.toMatch(/LATE VAN|\d\d|\b7\b/);
  expect(text).not.toContain("\n");
  expect(text).toMatch(/^Ada .* Tom .* Eve .* Sam /);
});
test("chapters that each start a page keep their headings, also where the same words run above the pages after", () => {
  const pages = [1, 2, 3].flatMap((n) => [[line(`Chapter ${n}`, 700, 120, 16), ...body(650)], ...[0, 1, 2].map(() => [line(`Chapter ${n}`, 780), ...body(700)])]);
  expect(pdfText(pages).match(/Chapter \d/g)).toEqual(["Chapter 1", "Chapter 2", "Chapter 3"]);
  // A chapter that is only a number stays too, as it isn't the number of its page.
  expect(pdfText([1, 2, 3].flatMap((n) => [[line(String(n), 700, 150), ...body(650)], body(700)])).match(/\d/g)).toEqual(["1", "2", "3"]);
});
test("a new paragraph starts after a gap, at an indent, and where a line had room for more", () => {
  expect(pdfText([[full("one", 700), full("two", 688), full("three", 660), full("four", 648), full("five", 636, 65), full("six", 624), line("the end.", 612), full("Seven", 600), full("eight", 588)]]).split("\n\n").map((p) => p.split(" ")[0])).toEqual(["one", "three", "five", "Seven"]);
});
test("a word parted at the end of a line is one again, and a name with a hyphen keeps it", () => {
  const text = pdfText([[line("a very long line that ends in the extraordi-", 700), line("nary weather, as did the one of dear Anne-", 688), line("Marie", 676)]]);
  expect(text).toBe("a very long line that ends in the extraordinary weather, as did the one of dear Anne-Marie");
});
test("Chinese lines are put together without spaces", () => {
  expect(pdfText([[line("下雨了，她在等着那辆", 700), line("总是迟到的车。", 688)]])).toBe("下雨了，她在等着那辆总是迟到的车。");
  expect(pdfText([])).toBe("");
});

/** A page on a grid of lines 12 apart, as scripts and typed books are. An empty string is an empty line. */
const page = (lines: string[], top = 700, x = 50) => lines.flatMap((t, i) => (t ? [line(t, top - i * 12, x)] : []));
const ACTS = ["He turns the key.", "The rain gets louder.", "Nobody moves.", "A van goes by.", "She pours the tea.", "The light goes out.", "He finds a candle.", "They both laugh."];
const has = (text: string, word: string) => text.split(word).length - 1;

test("who speaks and where a scene is stay, though they stand at the same height on every page", () => {
  const text = pdfText(ACTS.map((a, n) => page(["INT. KITCHEN - DAY", "MAYA", "Say that again.", "", a, "", ACTS[(n + 3) % 8]!, "", "JAMES", "No."])));
  expect([has(text, "INT. KITCHEN - DAY"), has(text, "MAYA"), has(text, "JAMES"), has(text, "No.")]).toEqual([8, 8, 8, 8]);
});
test("a chapter's heading at the top of each page stays, set apart or not", () => {
  for (const gap of [1, 3, 6]) for (const name of ["Chapter", "Day", "Kapitel"]) expect(has(pdfText(ACTS.map((a, n) => page([`${name} ${n + 1}`, ...new Array<string>(gap).fill(""), ...ACTS, a]))), name)).toBe(8);
});
test("a line set far apart stays when most pages have another one there", () => {
  const text = pdfText(ACTS.map((a, n) => page([n < 3 ? "Dear Ada," : a, "", "", "", "", ...ACTS])));
  expect(has(text, "Dear Ada,")).toBe(3);
});
test("two lines above every page go, and so do those that change with the page's number, but not on a page where something else stands there", () => {
  const pages = ACTS.map((a, n) => [line(n % 2 ? "ADA LARK" : "THE LATE VAN", 780), line(`Lark / VAN / ${n + 5}`, 768), ...page([...ACTS, a]), line(`- ${n + 5} -`, 30, 150)]);
  pages.push([line("A letter found later", 780), ...page(ACTS)]);
  const text = pdfText(pages);
  expect(text).not.toMatch(/LATE VAN|LARK|Lark|- \d/);
  expect(text).toContain("A letter found later");
});
test("letters that lean a little, as in a scan with its words under it, are read; a stamp across every page isn't", () => {
  const bit = (str: string, x: number, y: number, a: number, b: number) => ({ str, width: str.length * 5, transform: [a, b, -b, a, x, y], hasEOL: true });
  const text = pdfText(ACTS.map((a) => linesOn([bit(a, 50, 700, 10, 0.3), bit("DRAFT", 100, 300, 30, 30), bit("and more words", 50, 688, 10, -0.3)])));
  for (const a of ACTS) expect(text).toContain(a);
  expect(text).not.toContain("DRAFT");
  // One that is on a single page may be part of the work.
  expect(pdfText([linesOn([bit("Rain fell.", 50, 700, 10, 0), bit("SOLD OUT", 100, 300, 20, 20)])])).toContain("SOLD OUT");
});
/** A book as printers set it: a chapter starts lower on its page without a head, left pages carry the book's title and right ones the chapter. */
const printedBook = (chapters: number, long: number, name = (n: number) => `Chapter ${n}`, top = name) => Array.from({ length: chapters * long }, (_, i) => {
  const n = Math.floor(i / long) + 1, first = i % long === 0;
  return [...(first ? [line(top(n), 660, 120, 16)] : [line(i % 2 ? "THE LATE VAN" : name(n), 760)]), ...page(ACTS.map((a, k) => `${a} ${n}${"abcdefgh"[k]}`), first ? 620 : 720)];
});
test("a book of short chapters has each chapter's heading once, and its own title never", () => {
  for (const long of [3, 4, 5, 6, 7]) {
    const text = pdfText(printedBook(8, long));
    expect(text.match(/Chapter \d/g), `${long} pages each`).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => `Chapter ${n}`));
    expect(text, `${long} pages each`).not.toContain("LATE VAN");
    expect(has(text, "He turns the key.")).toBe(8 * long);
  }
  // The head can write the number in another way than the heading does.
  expect(pdfText(printedBook(8, 6, undefined, (n) => `CHAPTER ${["ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN", "EIGHT"][n - 1]}`))).not.toMatch(/Chapter \d/);
});
test("a chapter whose number comes again in the next part keeps its heading, and so does one that only the head names", () => {
  const parts = [1, 2, 3, 1, 2, 3].flatMap((n) => [[line(`Chapter ${n}`, 760), ...page(ACTS)], page(ACTS, 720)]);
  expect(pdfText(parts).match(/Chapter \d/g)).toEqual([1, 2, 3, 1, 2, 3].map((n) => `Chapter ${n}`));
  const heads = [1, 2, 3].flatMap((n) => Array.from({ length: 4 }, () => [line(`Chapter ${n}`, 760), ...page(ACTS)]));
  expect(pdfText(heads).match(/Chapter \d/g)).toEqual([1, 2, 3].map((n) => `Chapter ${n}`));
});
test("a page's own number and the marks of a scene that goes on leave a script, however near the text they stand", () => {
  const near = ACTS.map((a, n) => page([`${n + 2}.`, "CONTINUED:", "MAYA", a, "", "JAMES", "Forty two.", "", "MAYA", "42", "", "(CONTINUED)"])), text = pdfText(near);
  expect([has(text, "MAYA"), has(text, "JAMES"), has(text, "CONTINUED"), has(text, "42")]).toEqual([16, 8, 0, 8]);
  expect(text).not.toMatch(/\d\./);
  expect(pdfText(ACTS.map((a, n) => page([`${n + 7}   CONTINUED: (${n + 2})   ${n + 7}`, a, "", ...ACTS])))).not.toContain("CONTINUED");
  // Inside a page the word is one of the text's own, and a number that isn't the page's stays.
  expect(pdfText([page(["Rain.", "", "It said", "", "CONTINUED", "", "on the door.", "", "Sun."])])).toContain("CONTINUED");
  expect(has(pdfText(ACTS.map((a, n) => page([String([7, 3, 90, 14, 2, 61, 5, 33][n]), a, "", ...ACTS]))).replace(/\D+/g, " "), "33")).toBe(1);
});
test("a page number beside the first line is taken off it, and any other number there stays", () => {
  const bit = (str: string, x: number, y: number, hasEOL = false) => ({ str, width: str.length * 5, transform: [10, 0, 0, 10, x, y], hasEOL });
  const pages = (beside: (n: number) => string, left = false) => ACTS.map((a, n) => linesOn([...(left ? [bit(beside(n), 20, 700), bit(" ", 30, 700)] : []), bit(n % 2 ? "JAMES" : "MAYA", 150, 700, left), ...(left ? [] : [bit(" ", 180, 700), bit(beside(n), 400 - beside(n).length * 5, 700, true)]), ...ACTS.map((b, k) => bit(k ? b : a, 50, 688 - k * 12, true))]));
  for (const left of [false, true]) {
    const text = pdfText(pages((n) => `${n + 3}.`, left));
    expect(text).not.toMatch(/\d/);
    expect([has(text, "JAMES"), has(text, "MAYA")]).toEqual([4, 4]);
  }
  for (const [n, kept] of [["7", "61"], ["3", "14"]].entries()) expect(pdfText(pages((i) => String([7, 3, 90, 14, 2, 61, 5, 33][i]), n > 0))).toContain(kept[1]!);
  // On two pages of eight it isn't a column of page numbers.
  expect(has(pdfText(pages((n) => (n < 2 ? `${n + 3}.` : "x"))), "3.")).toBe(1);
});
test("a long PDF is put together in good time", () => {
  for (const said of ["Rain fell on the valley and nobody said a word", "extraordi-", "雨很大雨很大雨很大", "x", ").).).).).)."]) {
    const pages = (letters: number) => Array.from({ length: Math.ceil(letters / said.length / 40) }, () => Array.from({ length: 40 }, (_, i) => line(said, 700 - i * 12)));
    expect(slow((n) => { const all = pages(n); return () => pdfText(all); }, { letters: 1_500_000, fine: 2000 }), said).toBeNull();
  }
  const bits = (letters: number) => Array.from({ length: letters / 5 }, (_, i) => ({ str: "rain ", width: 5, transform: [10, 0, 0, 10, i, 700] }));
  expect(slow((n) => { const all = bits(n); return () => linesOn(all); }, { letters: 1_500_000, fine: 2000 })).toBeNull();
}, 60_000);
