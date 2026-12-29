// @vitest-environment happy-dom
// The blanks of a Word file, a deck and a PDF, found in the browser that adds it: the same ones the test server finds.
import { blanksIn } from "@climbos/engine";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { docx, item, para, pdf, pptx, shape, slide, wp, wtable } from "../../../runner/test/office-files";
import { linesOf, linesWithBlanks } from "./file-lines";

(window as unknown as { happyDOM: { settings: { handleDisabledFileLoadingAsSuccess: boolean } } }).happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;
beforeEach(() => { vi.stubGlobal("fetch", () => Promise.reject(new Error("blocked"))); vi.stubGlobal("Worker", undefined); });
afterEach(() => vi.unstubAllGlobals());
const read = (bytes: Uint8Array, name: string) => linesOf(new File([bytes as BlobPart], name));
const runs = (...bits: string[]) => `<w:p>${bits.map((t) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r><w:proofErr w:type="spellEnd"/>`).join("")}</w:p>`;
const bits = (...all: string[]) => `<a:p>${all.map((t) => `<a:r><a:t>${t}</a:t></a:r>`).join("")}</a:p>`;

test("a Word file: blanks in several runs, in a table and in a list, and only lines that have one", async () => {
  const file = docx(wp("Our offer") + runs("Dear [Com", "pany Na", "me],") + wtable([["For", "{{first_name}}"]]) + item("We help [Client Name] grow") + wp("[Case study] How we did it") + `<w:p><w:del><w:r><w:delText>{{gone}}</w:delText></w:r></w:del></w:p>`);
  expect(await read(file, "a.docx")).toEqual(["Dear [Company Name],", "{{first_name}}", "We help [Client Name] grow"]);
  expect(await read(docx(wp("Our offer, see [1]")), "a.docx")).toEqual([]);
});
test("a deck: slides in the order they are shown, without hidden ones and footers", async () => {
  const file = pptx([{ xml: slide(shape(bits("Vans for {{", "company}}"), "title")) }, { xml: slide(shape(para("Hi {{secret}}")), ' show="0"') }, { xml: slide(shape(para("Dear [Full Name]")) + shape(para("Page for {{footer_name}}"), "ftr")) }]);
  expect(await read(file, "a.pptx")).toEqual(["Vans for {{company}}", "Dear [Full Name]"]);
});
test("a PDF with words, and files only the test server can say something of", async () => {
  expect(blanksIn((await read(pdf([[["Dear [Full Name], this is our offer to you", 20]]]), "a.pdf"))!.join("\n")).map((b) => b.raw)).toEqual(["[Full Name]"]);
  for (const bad of [new TextEncoder().encode("no file"), pptx([], []).slice(0, 60)]) expect(await read(bad, "a.docx")).toBeNull();
});
test("a long file is held to a few lines, each short and with its blank", () => {
  const long = linesWithBlanks([...Array.from({ length: 60 }, (_, i) => `Line ${i} for [Client Name]`), "x"]), one = linesWithBlanks([`${"word ".repeat(300)}for [Client Name] ${"word ".repeat(300)}`])[0]!;
  expect(long).toHaveLength(40);
  expect(one.length).toBeLessThanOrEqual(500);
  expect(one).toContain("for [Client Name]");
});
test("a line that ends a letter comes along, so the name under it is known for the sender's", () => {
  expect(linesWithBlanks(["Our offer", "Dear [Full Name],", "It is good.", "Kind regards,", "[Name]"])).toEqual(["Dear [Full Name],", "Kind regards,", "[Name]"]);
});
