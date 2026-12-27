// Putting a PDF's lines together: what is one paragraph, and what only stands above or below every page.
import { expect, test } from "vitest";
import { linesOn, pdfText, type PdfLine } from "./pdf-lines";

/** A line of 10-point type at a place on the page, each letter 5 wide. */
const line = (text: string, y: number, x = 50, size = 10): PdfLine => ({ text, x, end: x + text.length * 5, y, size });
const full = (start: string, y: number, x = 50) => line(start.padEnd((300 - x) / 5, " words"), y, x);

test("bits on one line are one line, and a stamp across the page isn't text", () => {
  const bit = (str: string, x: number, y: number, more = {}) => ({ str, width: str.length * 5, transform: [10, 0, 0, 10, x, y], hasEOL: false, ...more });
  expect(linesOn([bit("The ", 50, 700), bit("rain", 70, 700), bit("1", 90, 704, { transform: [6, 0, 0, 6, 90, 704] }), bit("came.", 50, 688), bit("DRAFT", 100, 300, { transform: [30, 30, -30, 30, 100, 300] })]).map((l) => l.text)).toEqual(["The rain1", "came."]);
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
  const pages = [1, 2, 3].flatMap((n) => [[line(`Chapter ${n}`, 700, 120, 16), full("rain", 650), full("and", 638)], ...[0, 1, 2].map(() => [line(`Chapter ${n}`, 780), full("more", 700), full("still", 688)])]);
  expect(pdfText(pages).match(/Chapter \d/g)).toEqual(["Chapter 1", "Chapter 2", "Chapter 3"]);
  // A chapter that is only a number stays too, as it isn't the number of its page.
  expect(pdfText([1, 2, 3].flatMap((n) => [[line(String(n), 700, 150), full("rain", 650), full("and", 638)], [full("more", 700), full("still", 688)]])).match(/\d/g)).toEqual(["1", "2", "3"]);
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
