// PowerPoint and Word files unpacked inside a sealed WebKit, and the words behind a PDF's pages.
import { DOCX, PPTX, type Doc, type DocBlock, type Subject } from "@climbos/engine";
import { docFacts, scene } from "@climbos/scenes";
import sharp from "sharp";
import { webkit, type Browser } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { officeParts, UNREAD_DOC } from "../src/office.ts";
import { pdfPages, subjectFiles } from "../src/subject.ts";
import { bullet, docx, grid, heading, item, para, part, pdf, photo, pptx, shape, slide, styles, wp, wphoto, wtable, zipOf } from "./office-files.ts";

let engine: Browser;
beforeAll(async () => { engine = await webkit.launch(); });
afterAll(async () => { await engine.close(); });
afterEach(() => { vi.restoreAllMocks(); });

const PNG = new Uint8Array(await sharp({ create: { width: 60, height: 40, channels: 3, background: "#0a7" } }).png().toBuffer());
const SVG = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
const title = (text: string) => shape(para(text), "title");
const media = (name: string, bytes = PNG) => ({ name, bytes });
/** Every request the sealed page makes, by address. */
function watched(): { engine: Browser; asked: string[]; contexts: () => number } {
  const asked: string[] = [];
  let contexts = 0;
  const own = Object.assign(Object.create(engine) as Browser, { newContext: async (o: never) => { contexts++; const c = await engine.newContext(o); c.on("request", (r) => asked.push(r.url())); return c; } });
  return { engine: own, asked, contexts: () => contexts };
}
const nobody = new Proxy({}, { get: (_, key) => { throw new Error(`The browser was used: ${String(key)}`); } }) as Browser;
const blocks = (doc: Doc) => doc.sheets.flatMap((s) => s.blocks);
const words = (doc: Doc) => JSON.stringify(doc.sheets);

describe("a PowerPoint file", () => {
  test("gives its slides in the order they are shown, with their titles, lists, tables and pictures", async () => {
    const { engine, asked, contexts } = watched();
    const { doc, pictures } = await officeParts(pptx([
      { xml: slide(shape(para("Vans on time"), "ctrTitle") + shape(para("A plan for Larkfield"), "subTitle") + shape(para("3"), "sldNum")) },
      { xml: slide(shape(bullet("Fewer late vans") + bullet("One bill") + para("From May", ` lvl="1"/>`)) + title("What you get") + photo("rId2", "A green van")), rels: [["rId2", "../media/image1.png"]] },
      { xml: slide(title("Price") + grid([["Plan", "Price"], ["Small", "$4,800"]])) },
    ], [media("ppt/media/image1.png")]), "a.pptx", engine);
    expect(doc.sheets.map((s) => s.title)).toEqual(["Vans on time", "What you get", "Price"]);
    expect(doc.sheets[0]!.blocks).toEqual([{ t: "h", level: 1, text: "Vans on time" }, { t: "p", text: "A plan for Larkfield" }]);
    expect(doc.sheets[1]!.blocks).toEqual([{ t: "h", level: 1, text: "What you get" }, { t: "li", text: "Fewer late vans" }, { t: "li", text: "One bill" }, { t: "li", text: "From May" }, { t: "pic", name: "pic-1.png", alt: "A green van" }]);
    expect(doc.sheets[2]!.blocks[1]).toEqual({ t: "table", rows: [["Plan", "Price"], ["Small", "$4,800"]] });
    expect(doc).toMatchObject({ total: 3, embedded: 0, hidden: 0 });
    expect(pictures).toEqual([{ name: "pic-1.png", mime: "image/png", bytes: PNG }]);
    // Nothing but the empty page and the file itself, in a browser window of its own.
    expect(asked).toEqual(["https://office.climbos.invalid/", "https://office.climbos.invalid/file"]);
    expect(contexts()).toBe(1);
  });

  test("shows the first 30 slides and counts them all, but not the ones its owner hid", async () => {
    const slides = Array.from({ length: 34 }, (_, i) => ({ xml: slide(title(`Slide no ${i + 1}`), i === 1 ? ` show="0"` : "") }));
    const { doc } = await officeParts(pptx(slides), "a.pptx", engine);
    expect(doc.sheets).toHaveLength(30);
    expect(doc.sheets.slice(0, 2).map((s) => s.title)).toEqual(["Slide no 1", "Slide no 3"]);
    expect(doc.total).toBe(33);
  });

  test("cuts off a part that unpacks to more than it says, and still reads the other slides", async () => {
    const bomb = `${slide(title("Bomb")).replace("</p:sld>", "")}${" ".repeat(50 * 1024 * 1024)}</p:sld>`;
    const { doc } = await officeParts(pptx([{ xml: slide(title("One")) }, { xml: bomb, over: { size: 1024 } }, { xml: slide(title("Three")) }]), "a.pptx", engine);
    // Its place is kept, so the slide after it isn't called the second.
    expect(doc.sheets).toEqual([{ title: "One", blocks: [{ t: "h", level: 1, text: "One" }] }, { title: "", blocks: [] }, { title: "Three", blocks: [{ t: "h", level: 1, text: "Three" }] }]);
  });

  test("skips a part that declares entities, whatever its letters are stored as", async () => {
    const lol = slide(title("&boom;")).replace("<p:sld ", `<!DOCTYPE p [<!ENTITY boom "BOOM"><!ENTITY out SYSTEM "https://outside.example/x">]><p:sld `);
    const wide = new Uint8Array(Buffer.from(`\ufeff${lol.replace("UTF-8", "UTF-16")}`, "utf16le"));
    const { engine, asked } = watched();
    const { doc } = await officeParts(pptx([{ xml: lol }, { xml: lol, over: { bytes: wide } }, { xml: slide(title("Fine")) }]), "a.pptx", engine);
    expect(doc.sheets.map((s) => s.title)).toEqual(["", "", "Fine"]);
    expect(words(doc)).not.toContain("BOOM");
    expect(asked).toHaveLength(2);
  });

  test("never unpacks an SVG, an outside picture or a drawing, and says so where they were", async () => {
    const huge = Buffer.from(PNG); huge.writeUInt32BE(30_000, 16);
    const file = pptx([{ xml: slide(title("Pictures") + ["rId1", "rId2", "rId3", "rId4", "rId5"].map((id) => photo(id)).join("") + `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="9" name="c"/></p:nvGraphicFramePr><a:graphic><a:graphicData uri="chart"><c:chart xmlns:c="c" r:id="rId9"/></a:graphicData></a:graphic></p:graphicFrame>`), rels: [["rId1", "../media/a.svg"], ["rId2", "https://outside.example/a.png", true], ["rId3", "../media/b.png"], ["rId4", "../media/c.png"], ["rId5", "../media/good.png"], ["rId9", "../charts/chart1.xml"]] }],
      [media("ppt/media/a.svg", SVG), media("ppt/media/b.png", SVG), media("ppt/media/c.png", new Uint8Array(huge)), media("ppt/media/good.png"), part("ppt/charts/chart1.xml")]);
    const { engine, asked } = watched(), { doc, pictures } = await officeParts(file, "a.pptx", engine);
    expect(asked).toHaveLength(2);
    expect(pictures).toHaveLength(1);
    const subject: Subject = { type: "deck", title: "Deck", files: [{ name: "a.pptx", mime: PPTX, size: 1, asset: "a" }], fields: {} };
    const files = await subjectFiles(subject, async () => file, { engine });
    expect(docFacts(subject, files)).toMatchObject({ hidden: 5, shown: 1 });
    expect(blocks(doc).filter((b) => b.t === "pic")).toHaveLength(6);
  });

  test("opens no browser for a file that may not be opened", async () => {
    const good = [{ xml: slide(title("One")) }], old = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Array(600).fill(0)]);
    const files = [pptx(good, [part("ppt/vbaProject.bin")]), zipOf([part("notes.txt", "Hello")]), old, new TextEncoder().encode("<!doctype html><script>alert(1)</script>"), pptx(good).slice(0, 700), pptx([{ xml: slide(""), over: { locked: true } }]), new Uint8Array(0)];
    for (const file of files) await expect(officeParts(file, "a.pptx", nobody)).rejects.toThrow(UNREAD_DOC);
  });

  test("can't be read when its main part can't, and ends in time when the unpacking never answers", async () => {
    await expect(officeParts(zipOf([part("ppt/presentation.xml", "<p:presentation")]), "a.pptx", engine)).rejects.toThrow(UNREAD_DOC);
    const stuck = Object.assign(Object.create(engine) as Browser, { newContext: async (o: never) => { const c = await engine.newContext(o), open = c.newPage.bind(c); c.newPage = async () => Object.assign(await open(), { evaluate: () => new Promise<never>(() => {}) }); return c; } });
    const before = engine.contexts().length, from = Date.now();
    await expect(officeParts(pptx([{ xml: slide(title("One")) }]), "a.pptx", stuck, { until: from + 1500 })).rejects.toThrow(UNREAD_DOC);
    expect(Date.now() - from).toBeLessThan(6000);
    expect(engine.contexts()).toHaveLength(before);
    // A window that fell over read nothing more, so the slides it didn't get to aren't taken for empty ones.
    const fallen = Object.assign(Object.create(engine) as Browser, { newContext: async (o: never) => { const c = await engine.newContext(o), open = c.newPage.bind(c); c.newPage = async () => { const p = await open(), run = p.evaluate.bind(p) as (s: unknown) => Promise<unknown>; let n = 0; return Object.assign(p, { evaluate: async (s: unknown) => { if (++n > 8) { (p as unknown as { emit(e: string, p: unknown): void }).emit("crash", p); throw new Error("Page crashed"); } return await run(s); } }); }; return c; } });
    await expect(officeParts(pptx(Array.from({ length: 5 }, (_, i) => ({ xml: slide(title(`No ${i}`)) }))), "a.pptx", fallen)).rejects.toThrow(UNREAD_DOC);
    // A test that is stopped leaves at once, with its own reason.
    const stop = new AbortController(), going = officeParts(pptx([{ xml: slide(title("One")) }]), "a.pptx", stuck, { signal: stop.signal });
    setTimeout(() => stop.abort(new Error("Stopped by the owner")), 300);
    await expect(going).rejects.toThrow("Stopped by the owner");
  });

  test("shows hostile words as they were typed", async () => {
    const bad = "&lt;script&gt;alert(1)&lt;/script&gt;";
    const { doc } = await officeParts(pptx([{ xml: slide(title(bad) + shape(`<a:p><a:r><a:rPr><a:hlinkClick r:id="rId1"/></a:rPr><a:t>Press me</a:t></a:r><a:br/><a:r><a:t>مرحبا 👩‍👩‍👧</a:t></a:r></a:p>`)), rels: [["rId1", "javascript:alert(1)", true]] }]), "a.pptx", engine);
    expect(blocks(doc)).toEqual([{ t: "h", level: 1, text: "<script>alert(1)</script>" }, { t: "p", text: "Press me\nمرحبا 👩‍👩‍👧" }]);
    expect(words(doc)).not.toContain("javascript:");
  });
});

describe("a Word file", () => {
  test("gives headings, lists, tables, pictures and a link's words without its address", async () => {
    const link = `<w:p><w:r><w:t xml:space="preserve">Read </w:t></w:r><w:hyperlink r:id="rId5"><w:r><w:t>our terms</w:t></w:r></w:hyperlink></w:p>`;
    const { doc, pictures } = await officeParts(docx(heading("Our offer", "Title") + wp("We move it for you.") + link + heading("Price", "Heading2") + wtable([["Plan", "Price"], ["Small", "$4,800"]]) + item("Pay monthly") + wphoto("rId6", "A van"), [["rId5", "https://larkfield.example/terms", true], ["rId6", "media/image1.png"]], [media("word/media/image1.png")], "document2"), "a.docx", engine);
    expect(blocks(doc)).toEqual([
      { t: "h", level: 1, text: "Our offer" }, { t: "p", text: "We move it for you." }, { t: "p", text: "Read our terms" }, { t: "h", level: 2, text: "Price" },
      { t: "table", rows: [["Plan", "Price"], ["Small", "$4,800"]] }, { t: "li", text: "Pay monthly" }, { t: "pic", name: "pic-1.png", alt: "A van" },
    ]);
    expect(doc.sheets[0]!.title).toBe("Our offer");
    expect(words(doc)).not.toContain("larkfield.example");
    expect(pictures).toHaveLength(1);
  });

  test("knows a heading and a list by their style's name in any language, and leaves out what was deleted or hidden", async () => {
    const list = styles(`<w:style w:type="paragraph" w:styleId="berschrift1"><w:name w:val="heading 1"/></w:style><w:style w:type="paragraph" w:styleId="Eigen"><w:name w:val="Eigen"/><w:basedOn w:val="berschrift1"/></w:style><w:style w:type="paragraph" w:styleId="Punkt"><w:name w:val="List Bullet"/><w:pPr><w:numPr><w:numId w:val="3"/></w:numPr></w:pPr></w:style>`);
    const body = heading("Angebot", "berschrift1") + heading("Preis", "Eigen") + heading("Jeden Monat", "Punkt") + `<w:p><w:del><w:r><w:delText>gone</w:delText></w:r></w:del><w:moveFrom><w:r><w:t>moved</w:t></w:r></w:moveFrom><w:r><w:rPr><w:vanish/></w:rPr><w:t>secret</w:t></w:r><w:ins><w:r><w:t>Kept</w:t></w:r></w:ins></w:p><w:sdt><w:sdtContent>${wp("Inside")}</w:sdtContent></w:sdt>`
      + `<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><w:txbxContent>${wp("In a box")}</w:txbxContent></w:drawing></mc:Choice><mc:Fallback><w:pict><w:txbxContent>${wp("In a box")}</w:txbxContent></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>`;
    const { doc } = await officeParts(docx(body, [], [list]), "a.docx", engine);
    expect(blocks(doc)).toEqual([{ t: "h", level: 1, text: "Angebot" }, { t: "h", level: 1, text: "Preis" }, { t: "li", text: "Jeden Monat" }, { t: "p", text: "Kept" }, { t: "p", text: "Inside" }, { t: "p", text: "In a box" }] satisfies DocBlock[]);
  });

  test("turns 20,000 words into pages, shows 30 and counts the rest", async () => {
    const { doc } = await officeParts(docx(Array.from({ length: 200 }, (_, i) => wp(`Part ${i} ${"word ".repeat(98)}`)).join("")), "a.docx", engine);
    expect(doc.sheets).toHaveLength(30);
    expect(doc.total).toBeGreaterThanOrEqual(44);
    const long = await officeParts(docx(wtable(Array.from({ length: 500 }, (_, i) => [`Row ${i}`, "x"])) + wp("a".repeat(50_000))), "a.docx", engine);
    expect((blocks(long.doc)[0] as { rows: string[][] }).rows).toHaveLength(40);
    expect(blocks(long.doc).filter((b) => b.t === "p").reduce((n, b) => n + (b as { text: string }).text.length, 0)).toBe(50_000);
  });

  test("plays only as the kind it is: a document's file is checked again when the test runs", async () => {
    const proposal: Subject = { type: "proposal", title: "Offer", files: [{ name: "a.docx", mime: DOCX, size: 1, asset: "a" }], fields: {} };
    const files = await subjectFiles(proposal, async () => docx(heading("Offer") + wp("We build it.")), { engine });
    expect(files.map((f) => [f.name, f.from])).toEqual([["doc.json", "a.docx"]]);
    expect(scene(proposal, files, "desktop").html).toContain("We build it.");
    // A PowerPoint file named .docx, one with nothing in it, and one that never came.
    for (const bytes of [pptx([{ xml: slide(title("One")) }]), docx(""), null]) await expect(subjectFiles(proposal, async () => bytes, { engine })).rejects.toThrow(UNREAD_DOC);
    await expect(subjectFiles(proposal, async () => docx(wp("Hello")), { engine, until: Date.now() - 1 })).rejects.toThrow(UNREAD_DOC);
  });
});

describe("the words behind a PDF's pages", () => {
  const page: [string, number][] = [["Our plan for the next year", 40], ["We fix late vans with one bill", 12], ["7", 6]];
  test("come with each page and the size of its smallest line of five words", async () => {
    const { pages, texts, total } = await pdfPages(pdf([page, [["Hello", 30]], []]), 30, engine);
    expect([pages.length, texts.length, total]).toEqual([3, 3, 3]);
    expect(texts[0]!.text).toContain("Our plan for the next year\nWe fix late vans");
    // The page number is smaller, but nobody has to read it.
    expect(texts[0]!.smallest).toBeCloseTo(12 / 792, 3);
    expect(texts[1]).toEqual({ text: "Hello", smallest: null });
    expect(texts[2]).toEqual({ text: "", smallest: null });
  });
  test("are held to 4,000 characters", async () => {
    const [text] = (await pdfPages(pdf([Array.from({ length: 5 }, (): [string, number] => ["word ".repeat(200), 1])]), 30, engine)).texts;
    expect(text!.text.length).toBeLessThanOrEqual(4000);
    expect(text!.text.length).toBeGreaterThan(3900);
  });
  test("a PDF that only forbids printing plays, and one that needs a password to open doesn't", async () => {
    const deck: Subject = { type: "deck", title: "Deck", files: [{ name: "a.pdf", mime: "application/pdf", size: 1, asset: "a" }], fields: {} };
    const open = await subjectFiles(deck, async () => pdf([[["We fix late vans with one bill", 30]]], ""), { engine });
    expect(docFacts(deck, open)).toMatchObject({ total: 1, shown: 1, sheets: [{ text: "We fix late vans with one bill" }] });
    await expect(subjectFiles(deck, async () => pdf([[["We fix late vans with one bill", 30]]], "larkfield"), { engine })).rejects.toThrow(UNREAD_DOC);
  });
  test("a deck's 45 pages play the first 30 and say so, with the words as text.json", async () => {
    const deck: Subject = { type: "deck", title: "Deck", files: [{ name: "a.pdf", mime: "application/pdf", size: 1, asset: "a" }], fields: {} };
    const files = await subjectFiles(deck, async () => pdf(Array.from({ length: 45 }, (_, i) => [[`Slide ${i + 1} says one thing here`, 30]])), { engine });
    expect(files.filter((f) => f.name.startsWith("page-"))).toHaveLength(45);
    expect(docFacts(deck, files)).toMatchObject({ total: 45, shown: 30, scanned: false });
    expect(new TextDecoder().decode(scene(deck, files, "desktop").files.get("/s/30")!.bytes)).toContain("Slides 31 to 45 aren’t shown.");
    await expect(subjectFiles(deck, async () => new TextEncoder().encode("<!doctype html>%PD"), { engine })).rejects.toThrow(UNREAD_DOC);
    await expect(subjectFiles(deck, async () => new TextEncoder().encode("%PDF-1.4\nnot really"), { engine })).rejects.toThrow(UNREAD_DOC);
  }, 60_000);
});
