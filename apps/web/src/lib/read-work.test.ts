// @vitest-environment happy-dom
// Reading a person's novel, script or article in their own browser: the words come out in order, and a file that is made to do harm does none.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { countWords } from "@climbos/engine";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { part, zipOf, type ZipEntry } from "../../../../packages/scenes/src/zip.fixture";
import { readWork } from "./read-work";

const bytesOf = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures/works", name)));
const file = (body: Uint8Array | string, name: string) => new File([body as BlobPart], name);
const work = (name: string) => readWork(file(bytesOf(name), name));
const why = async (body: Uint8Array | string, name: string) => await readWork(file(body, name)).then(() => "It was read", (e: Error) => e.message);
// This pretend browser would try a frame or a style sheet of any document; real ones never do for a parsed one, which is looked at in them.
(window as unknown as { happyDOM: { settings: { handleDisabledFileLoadingAsSuccess: boolean } } }).happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;
/** Nothing a file names may be asked for. */
const asked = vi.fn();
beforeEach(() => { asked.mockReset(); for (const name of ["fetch", "XMLHttpRequest", "Image", "WebSocket", "EventSource"]) vi.stubGlobal(name, class { constructor(...a: unknown[]) { asked(name, ...a); throw new Error("blocked"); } }); vi.stubGlobal("fetch", (...a: unknown[]) => { asked("fetch", ...a); return Promise.reject(new Error("blocked")); }); vi.stubGlobal("Worker", undefined); document.body.innerHTML = "<p>The page</p>"; });
afterEach(() => { expect(asked).not.toHaveBeenCalled(); expect(document.body.innerHTML).toBe("<p>The page</p>"); expect((globalThis as { ran?: unknown }).ran).toBeUndefined(); vi.unstubAllGlobals(); });

const STORY = "The Late Van\n\nChapter 1\n\nThe rain came early that year. Ada put the kettle on and waited for the van.\n\n“You’re late,” she said — and he was.\n\nChapter 2\n\nHe took off his hat. 下雨了。 বৃষ্টি এল।";

const CONTAINER = part("META-INF/container.xml", `<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
const opf = (items: string, spine: string, toc = "") => part("OEBPS/book.opf", `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest>${items}</manifest><spine${toc}>${spine}</spine></package>`);
const item = (id: string, href: string, more = "", type = "application/xhtml+xml") => `<item id="${id}" href="${href}" media-type="${type}"${more}/>`, ref = (id: string, more = "") => `<itemref idref="${id}"${more}/>`;
const xhtml = (name: string, body: string, head = "<title/>") => part(`OEBPS/${name}`, `<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd"><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head>${head}</head><body>${body}</body></html>`);
const epub = (...parts: ZipEntry[]) => zipOf([part("mimetype", "application/epub+zip", { deflate: false }), CONTAINER, ...parts]);
const BOOK = [
  opf(item("nav", "nav.xhtml", ` properties="nav"`) + item("cover", "cover.xhtml") + item("two", "text/two%20b.xhtml") + item("one", "text/one.xhtml") + item("extra", "extra.xhtml") + item("css", "a.css", "", "text/css"), ref("cover") + ref("nav") + ref("one") + ref("two") + ref("extra", ` linear="no"`)),
  xhtml("cover.xhtml", `<img src="cover.jpg" alt="A van"/>`),
  xhtml("nav.xhtml", `<nav epub:type="toc"><ol><li><a href="cover.xhtml">Cover</a></li><li><a href="text/one.xhtml">The Kettle</a></li><li><a href="text/two%20b.xhtml#start">The Van</a></li></ol></nav>`),
  xhtml("text/two b.xhtml", `<a id="start"/><p>He took off<br/>his hat.</p><table><tr><td>Tea</td><td>Milk</td></tr></table>`),
  xhtml("text/one.xhtml", `<h1>1</h1><div><p>The rain came&nbsp;early  that\n year &amp; stayed.</p>“You’re <em>la</em>te.”<hr/><p>Then the van.</p></div>`),
  xhtml("extra.xhtml", "<p>Not part of the book.</p>"),
];

describe("files people have", () => {
  test("plain text, Markdown, Word and pasted text give the same words in order", async () => {
    for (const got of [await work("story.txt"), await work("story.docx"), await readWork(`\uFEFF${STORY.replaceAll("\n", "\r\n")}  \n`)]) {
      expect(got.text).toBe(STORY);
      expect(got.sections.map((s) => s.title)).toEqual(["Opening", "Chapter 1", "Chapter 2"]);
      expect(got.sections.map((s) => s.text).join("")).toBe(got.text);
    }
    const tea = await readWork(file(bytesOf("article.md"), "article.md"), { form: "article" });
    expect(tea.text.startsWith("# How to brew tea\n\nHot water")).toBe(true);
    expect(tea.sections.map((s) => s.title)).toEqual(["How to brew tea", "The leaves", "The water"]);
  });
  test("a text file is read whatever its letters are saved as", async () => {
    const wide = (s: string, big: boolean) => { const b = new Uint8Array(s.length * 2 + 2), v = new DataView(b.buffer); v.setUint16(0, 0xfeff, !big); [...s].forEach((c, i) => v.setUint16(2 + i * 2, c.charCodeAt(0), !big)); return b; };
    for (const body of [wide("Café, she said.", false), wide("Café, she said.", true), new Uint8Array([...Buffer.from("Café, she said.", "latin1")])]) expect((await readWork(file(body, "a.txt"))).text).toBe("Café, she said.");
  });
  test("a Word file's headings start its parts, and what isn't on the page is left out", async () => {
    const p = (text: string, style = "", run = "") => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r>${run}<w:t>${text}</w:t></w:r></w:p>`;
    const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`;
    const docx = zipOf([part("[Content_Types].xml"), part("word/styles.xml", `<w:styles ${W}><w:style w:styleId="berschrift1"><w:name w:val="heading 1"/></w:style><w:style w:styleId="Mine"><w:name w:val="Mine"/><w:basedOn w:val="berschrift1"/></w:style><w:style w:styleId="Verzeichnis1"><w:name w:val="toc 1"/></w:style></w:styles>`),
      part("word/document.xml", `<w:document ${W}><w:body>${p("The Late Van", "Title")}${p("The Kettle ... 3", "Verzeichnis1")}${p("The Kettle", "berschrift1")}${p("Rain.")}<w:p/>${p("secret", "", "<w:rPr><w:vanish/></w:rPr>")}<w:p><w:r><w:t>One</w:t><w:br/><w:t>two</w:t><w:tab/><w:t>three</w:t></w:r><w:del><w:r><w:delText>gone</w:delText></w:r></w:del><w:ins><w:r><w:t> four</w:t></w:r></w:ins><w:r><w:instrText>PAGE</w:instrText></w:r></w:p>${p("The Van", "Mine")}<w:tbl><w:tr><w:tc>${p("Tea")}</w:tc><w:tc>${p("Milk")}${p("Sugar")}</w:tc></w:tr></w:tbl><w:sdt><w:sdtContent>${p("The end.")}</w:sdtContent></w:sdt><w:sectPr/></w:body></w:document>`)]);
    expect(await readWork(file(docx, "a.docx"))).toEqual({ text: "The Late Van\n\nThe Kettle\n\nRain.\n\nOne\ntwo three four\n\nThe Van\n\nTea\n\nMilk\n\nSugar\n\nThe end.", sections: [
      { title: "Opening", text: "The Late Van\n\n" }, { title: "The Kettle", text: "The Kettle\n\nRain.\n\nOne\ntwo three four\n\n" }, { title: "The Van", text: "The Van\n\nTea\n\nMilk\n\nSugar\n\nThe end." }] });
  });
  test("a Fountain script loses its author's notes, and its scenes are found", async () => {
    const { text, sections } = await work("script.fountain");
    expect(text).toContain("ADA\nYou’re late.");
    for (const left of ["props team", "older ending", "EXT. SEA", "explains himself"]) expect(text).not.toContain(left);
    expect(sections.map((s) => s.title)).toEqual(["Opening", "INT. KITCHEN - DAY", "THE YARD, LATER"]);
  });
  test("a Final Draft script gives its scenes, without notes or the writer's address", async () => {
    const { text, sections } = await work("script.fdx");
    expect(text).toBe("FADE IN:\n\nINT. KITCHEN - DAY\n\nAda waits by the kettle.\n\nADA\n(not turning round)\nYou’re late.\n\nEXT. YARD - NIGHT\n\nTOM\nI know & I’m sorry.\n\nADA\nDon’t be.");
    expect(sections.map((s) => s.title)).toEqual(["Opening", "INT. KITCHEN - DAY", "EXT. YARD - NIGHT"]);
  });
  test("an EPUB is read in the order of its spine, with its own names for the chapters", async () => {
    const got = await readWork(file(epub(...BOOK), "van.epub"));
    expect(got.text).toBe("1\n\nThe rain came\u00a0early that year & stayed.\n\n“You’re late.”\n\n* * *\n\nThen the van.\n\nHe took off\nhis hat.\n\nTea\n\nMilk");
    expect(got.sections.map((s) => s.title)).toEqual(["The Kettle", "The Van"]);
    expect(got.sections[1]!.text.startsWith("He took off")).toBe(true);
  });
  test("an older EPUB has its names in a file of its own, and one without names is parted by its headings", async () => {
    const files = [xhtml("a.xhtml", "<p>Rain.</p>"), xhtml("b.xhtml", "<p>Sun.</p>")], items = item("a", "a.xhtml") + item("b", "b.xhtml"), spine = ref("a") + ref("b");
    const ncx = part("OEBPS/toc.ncx", `<?xml version="1.0"?><!DOCTYPE ncx PUBLIC "-//NISO//DTD ncx 2005-1//EN" "http://www.daisy.org/z3986/2005/ncx-2005-1.dtd"><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap><navPoint><navLabel><text>Wet</text></navLabel><content src="a.xhtml"/></navPoint><navPoint><navLabel><text>Dry</text></navLabel><content src="b.xhtml"/></navPoint></navMap></ncx>`);
    expect((await readWork(file(epub(opf(items + item("ncx", "toc.ncx", "", "application/x-dtbncx+xml"), spine, ` toc="ncx"`), ncx, ...files), "a.epub"))).sections.map((s) => s.title)).toEqual(["Wet", "Dry"]);
    expect((await readWork(file(epub(opf(items, spine), xhtml("a.xhtml", "<h2>First</h2><p>Rain.</p>"), xhtml("b.xhtml", "<h2>Second</h2><p>Sun.</p>")), "a.epub"))).sections.map((s) => s.title)).toEqual(["First", "Second"]);
  });
  test("a PDF gives its words in order, its lines put together and without running heads or page numbers", async () => {
    const share: number[] = [], { text, sections } = await readWork(file(bytesOf("book.pdf"), "book.pdf"), { progress: (n) => share.push(n) });
    expect(sections.map((s) => s.title)).toEqual(["Chapter 1", "Chapter 2"]);
    const all = text.split("\n\n");
    expect(all.slice(0, 2)).toEqual(["Chapter 1", "The rain came early that year, and it stayed. Nobody in the valley had seen the like of it. Ada put the kettle on and waited for the van, which was late, as it was on every other day of that long and extraordinarily unremarkable winter. He took off his hat and said nothing at all. The rain came early that year, and it stayed. Nobody in the valley had seen the like of it."]);
    expect(text).not.toMatch(/-|\d (?!$)/m);
    expect(text).not.toContain("THE LATE VAN");
    expect(text.match(/unremarkable winter/g)).toHaveLength(26);
    expect(countWords(text)).toBeGreaterThan(1200);
    expect(text.endsWith("That was the end of chapter 2.")).toBe(true);
    expect(share.at(-1)).toBe(1);
    expect(share).toEqual([...share].sort((a, b) => a - b));
  });
  test("an older Chinese, Japanese or Korean PDF is read with the character maps the web app keeps, and only those", async () => {
    const maps: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => { const name = /^http:\/\/localhost:3000\/pdfjs\/cmaps\/([\w-]+\.bcmap)$/.exec(url)?.[1]; if (!name) { asked(url); throw new Error("blocked"); } maps.push(name); return new Response(new Uint8Array(readFileSync(join(import.meta.dirname, "../../public/pdfjs/cmaps", name)))); });
    const { text, sections } = await work("older-asian.pdf");
    expect(text).toBe("第一章 雨\n\n下雨了，她在等着那辆总是迟到的车。\n\n第二章\n\n雨が降って、彼女は遅れたバンを待っていた。\n\n비가 와서 그녀는 늦은 차를 기다렸다.");
    expect(sections.map((s) => s.title)).toEqual(["第一章 雨", "第二章"]);
    expect([...new Set(maps)].sort()).toEqual(["90ms-RKSJ-H.bcmap", "Adobe-GB1-UCS2.bcmap", "Adobe-Japan1-UCS2.bcmap", "Adobe-Korea1-UCS2.bcmap", "GBK-EUC-H.bcmap", "KSCms-UHC-H.bcmap"]);
    // No other PDF asks for any.
    maps.length = 0;
    for (const name of ["book.pdf", "script.pdf", "plain.pdf"]) await work(name);
    expect(maps).toEqual([]);
  });
  test("words whose character map didn't come are never left out without a word", async () => {
    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
    expect(await why(bytesOf("older-asian.pdf"), "a.pdf")).toBe("The letters of this PDF couldn’t be loaded, so check your connection and add it again.");
  });
  test("the character maps are those of the pdf.js in use", () => {
    const own = join(import.meta.dirname, "../../public/pdfjs/cmaps"), theirs = join(dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "cmaps");
    expect(readdirSync(own).sort()).toEqual(readdirSync(theirs).sort());
    for (const name of readdirSync(theirs)) expect(readFileSync(join(own, name)).equals(readFileSync(join(theirs, name))), name).toBe(true);
  });
  test("a worker that can't be made, or breaks, leaves the PDF to the page", async () => {
    let ended = 0;
    vi.stubGlobal("Worker", class { fail?: () => void; addEventListener(type: string, f: () => void) { if (type === "error") setTimeout(f, 20); } removeEventListener() {} postMessage() {} terminate() { ended++; } });
    expect((await work("script.pdf")).text).toContain("ADA\nYou’re late");
    await vi.waitFor(() => expect(ended).toBe(1));
    vi.stubGlobal("Worker", class { constructor() { throw new Error("blocked"); } });
    expect((await work("script.pdf")).text).toContain("ADA\nYou’re late");
  });
  test("a script saved as a PDF keeps who says what, and its scenes", async () => {
    const { text, sections } = await work("script.pdf");
    expect(text).toBe("INT. KITCHEN - DAY\n\nAda waits by the kettle. It has been on for longer than any kettle should be.\n\nADA\nYou’re late, and the tea is cold.\n\nEXT. YARD - NIGHT\n\nRain.");
    expect(sections.map((s) => s.title)).toEqual(["INT. KITCHEN - DAY", "EXT. YARD - NIGHT"]);
  });
});

describe("files that can't be read, each with one sentence on what to do", () => {
  const UNKNOWN = "This kind of file can’t be read here, so use Word, PDF, EPUB, Final Draft, Fountain, Markdown or plain text.";
  const DAMAGED = "This file is damaged or didn’t arrive whole, so save it again and add the new copy.", BIG = "This file is too large inside to open safely, so save it as a PDF or paste the text.";
  const NOTHING = "There are no words in this file, so choose another one or paste the text.", LOCKED = "This file has a password, so save it without one and add it again.";
  const LETTERS = "This text has over 1,500,000 letters, which is more than a test takes, so use a shorter part of it.";
  const PDF_LOCKED = `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n3 0 obj\n<< /Filter /Standard /V 1 /R 2 /P -4 /O <${"41".repeat(32)}> /U <${"42".repeat(32)}> >>\nendobj\ntrailer\n<< /Size 4 /Root 1 0 R /Encrypt 3 0 R /ID [<${"43".repeat(16)}> <${"43".repeat(16)}>] >>\n%%EOF`;

  test("a scan, a password, a size and a length", async () => {
    expect(await why(bytesOf("scan.pdf"), "scan.pdf")).toBe("This PDF is a scan without any text in it, so add the Word file or paste the text.");
    expect(await why(PDF_LOCKED, "a.pdf")).toBe(LOCKED);
    const ole = new Uint8Array(4096); ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(await why(ole, "a.doc")).toBe("This is an older kind of Word file, so save it as .docx or PDF and add that.");
    [..."EncryptedPackage"].forEach((c, i) => { ole[1024 + i * 2] = c.charCodeAt(0); });
    expect(await why(ole, "a.docx")).toBe(LOCKED);
    expect(await why(zipOf([part("[Content_Types].xml"), part("word/document.xml", "<x/>", { locked: true })]), "a.docx")).toBe(LOCKED);
    const read = vi.fn(), huge = { name: "a.txt", size: 25 * 1024 * 1024 + 1, arrayBuffer: read } as unknown as File;
    await expect(readWork(huge)).rejects.toThrow("This file is over 25 MB, so save it without its pictures or paste the text.");
    expect(read).not.toHaveBeenCalled();
    expect(await why("rain ".repeat(150_400), "a.txt")).toBe("This text has about 150,400 words and a test takes up to 150,000, so use a shorter part of it.");
    expect(await why("a".repeat(1_500_001), "a.txt")).toBe(LETTERS);
    await expect(readWork("a".repeat(4_000_000))).rejects.toThrow(LETTERS);
    expect(await why(`<FinalDraft><Content><Paragraph><Text>${"a".repeat(1_500_001)}</Text></Paragraph></Content></FinalDraft>`, "a.fdx")).toBe(LETTERS);
    // The marks around the words of a file don't count.
    expect((await readWork(file(`<FinalDraft><Content>${`<Paragraph Type="Action"><Text Style="Bold" Font="Courier Final Draft">Rain.</Text></Paragraph>`.repeat(20_000)}</Content></FinalDraft>`, "a.fdx"))).text.length).toBeLessThan(200_000);
    expect((await readWork("a".repeat(1_500_000))).text).toHaveLength(1_500_000);
    expect((await readWork("rain ".repeat(150_000))).sections).toHaveLength(1);
  }, 30_000);
  test("a file of another kind, a broken one, and one without words", async () => {
    for (const [body, name] of [["{\\rtf1 Rain}", "a.rtf"], ["<!DOCTYPE html><p>Rain", "a.html"], ["a\0b\0c", "a.bin"], [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]), "a.txt"], [zipOf([part("ppt/presentation.xml")]), "a.pptx"], [zipOf([part("a.txt", "Rain")]), "a.epub"]] as const) expect(await why(body, name)).toBe(UNKNOWN);
    const docx = zipOf([part("[Content_Types].xml"), part("word/document.xml", `<w:document xmlns:w="w"><w:body/></w:document>`)]);
    for (const [body, name] of [[docx.slice(0, -30), "a.docx"], [zipOf([part("[Content_Types].xml"), part("word/document.xml", "<w:p>")]), "a.docx"], ["%PDF-1.7 and nothing more", "a.pdf"], ["<FinalDraft><Content>", "a.fdx"], [epub(part("OEBPS/other.opf")), "a.epub"]] as const) expect(await why(body, name)).toBe(DAMAGED);
    for (const [body, name] of [["", "a.txt"], [" \n\u200b", "a.md"], ["—", "a.txt"], [docx, "a.docx"], [epub(opf(item("c", "c.xhtml"), ref("c")), xhtml("c.xhtml", `<img src="c.jpg"/>`)), "a.epub"]] as const) expect(await why(body, name)).toBe(NOTHING);
    await expect(readWork(" ")).rejects.toThrow("There are no words in this text yet, so paste the work or add its file.");
  });
  test("a book with copy protection, though not one that only hides its fonts", async () => {
    const lock = (how: string) => part("META-INF/encryption.xml", `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptedData xmlns="http://www.w3.org/2001/04/xmlenc#"><EncryptionMethod Algorithm="${how}"/></EncryptedData></encryption>`);
    expect(await why(epub(...BOOK, lock("http://www.w3.org/2001/04/xmlenc#aes256-cbc")), "a.epub")).toBe("This book is copy-protected, so add the author’s own file or paste the text.");
    expect(await why(epub(...BOOK, lock("http://www.idpf.org/2008/embedding")), "a.epub")).toBe("It was read");
  });
  test("a file that unpacks to more than it says, or to more than anyone needs", async () => {
    const word = (text: string, over: Partial<ZipEntry> = {}) => zipOf([part("[Content_Types].xml"), part("word/document.xml", text, over)]);
    const bomb = `<w:document>${" ".repeat(30 * 1024 * 1024)}</w:document>`;
    expect(await why(word(bomb), "a.docx")).toBe(BIG);
    expect(await why(word(bomb, { size: 100 }), "a.docx")).toBe(BIG);
    expect(await why(zipOf([part("[Content_Types].xml"), part("word/document.xml"), part("word/media/a.png", "x", { size: 201 * 1024 * 1024 })]), "a.docx")).toBe(BIG);
    expect(await why(epub(...BOOK, part("OEBPS/a.jpg", "x", { size: 201 * 1024 * 1024 })), "a.epub")).toBe(BIG);
  });
  test("XML that defines words of its own is never opened", async () => {
    const evil = `<!DOCTYPE x [<!ENTITY a "ha"><!ENTITY b "&a;&a;&a;&a;">]>`;
    expect(await why(zipOf([part("[Content_Types].xml"), part("word/document.xml", `${evil}<w:document/>`)]), "a.docx")).toBe(DAMAGED);
    expect(await why(`${evil}<FinalDraft><Content><Paragraph><Text>&b;</Text></Paragraph></Content></FinalDraft>`, "a.fdx")).toBe(DAMAGED);
  });
});

test("an EPUB with a script, an outside picture and names that climb out of it loads nothing and stays inside", async () => {
  const bad = `<script>globalThis.ran = 1</script><script src="http://evil.example/a.js"/><style>@import url(http://evil.example/a.css);</style><p onclick="globalThis.ran = 1">Rain.</p><img src="http://evil.example/a.png" onerror="globalThis.ran = 1"/><iframe src="http://evil.example/"></iframe><svg onload="globalThis.ran = 1"><text>drawn</text></svg><object data="http://evil.example/o">Object</object><link rel="stylesheet" href="http://evil.example/b.css"/><p>Sun.</p>`;
  const items = item("a", "a.xhtml") + item("up", "../../../etc/passwd") + item("far", "http://evil.example/b.xhtml") + item("root", "//evil.example/c.xhtml") + item("odd", "%E0%A4%A") + item("code", "javascript:alert(1)");
  const got = await readWork(file(epub(opf(items, ["a", "up", "far", "root", "odd", "code", "none"].map((id) => ref(id)).join("")), xhtml("a.xhtml", bad, `<title/><base href="http://evil.example/"/><script>globalThis.ran = 1</script>`)), "a.epub"));
  expect(got.text).toBe("Rain.\n\nSun.");
  // A name in the zip itself that leads out of it refuses the whole file, as for Word files.
  expect(await why(epub(...BOOK, part("../../evil.xhtml", "<p>Out</p>")), "a.epub")).toMatch(/^This file is damaged/);
});
