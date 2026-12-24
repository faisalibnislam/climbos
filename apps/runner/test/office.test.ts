// PowerPoint and Word files unpacked inside a sealed WebKit, and the words behind a PDF's pages.
import { docChecks, DOCX, PPTX, type Doc, type DocBlock, type Subject } from "@climbos/engine";
import { docFacts, scene } from "@climbos/scenes";
import sharp from "sharp";
import { webkit, type Browser } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { officeParts, UNREAD_DOC } from "../src/office.ts";
import { LOCKED_PDF, pdfPages, subjectFiles, UNREAD_PDF } from "../src/subject.ts";
import { bullet, docx, grid, heading, item, para, part, pdf, photo, pptx, shape, slide, styles, wp, wphoto, wtable, rels, zipOf } from "./office-files.ts";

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
  test("nor the hidden ones after the 30th, which are never read whole", async () => {
    const off = [1, 30, 32, 40, 43], slides = Array.from({ length: 44 }, (_, i) => ({ xml: slide(title(`Slide no ${i + 1}`), off.includes(i) ? (i === 40 ? ` show="false"` : ` show="0"`) : ` showMasterSp="0"`) }));
    const { doc } = await officeParts(pptx(slides), "a.pptx", engine);
    expect([doc.sheets.length, doc.sheets.at(-1)!.title, doc.total]).toEqual([30, "Slide no 32", 39]);
    // A long slide, of which only the start is unpacked.
    const long = Array.from({ length: 900 }, (_, i) => para(`Van ${(i * 7919) % 9973} left at ${(i * 104729) % 86399}`)).join("");
    const far = await officeParts(pptx([...Array.from({ length: 30 }, () => ({ xml: slide(title("One")) })), { xml: slide(shape(long), ` show="0"`) }, { xml: slide(shape(long)) }]), "a.pptx", engine);
    expect(far.doc.total).toBe(31);
    // One that unpacks to 50 MB costs only its first bytes, and one that can't be unpacked counts as shown.
    const bomb = `${slide("", ` show="0"`).replace("</p:sld>", "")}${" ".repeat(50 * 1024 * 1024)}</p:sld>`;
    const odd = await officeParts(pptx([...Array.from({ length: 30 }, () => ({ xml: slide(title("One")) })), { xml: bomb, over: { size: 1024 } }, { xml: slide("", ` show="0"`), over: { deflate: false, method: 8 } }]), "a.pptx", engine);
    expect(odd.doc.total).toBe(31);
  }, 60_000);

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
    expect(docFacts(subject, files)).toMatchObject({ hidden: 4, lost: { charts: 1, drawings: 0 }, shown: 1 });
    expect(blocks(doc).filter((b) => b.t === "pic")).toHaveLength(6);
  });

  test("counts the charts and the drawings it can't show, and leaves out what is only the page's look (D5)", async () => {
    const geom = (form: string, ln = "") => `<p:spPr>${form === "free" ? "<a:custGeom/>" : `<a:prstGeom prst="${form}"/>`}${ln && `<a:ln>${ln}</a:ln>`}</p:spPr>`, tip = `<a:tailEnd type="triangle"/>`;
    const sp = (form: string, ln = "", said = "") => `<p:sp><p:nvSpPr><p:cNvPr id="7" name="s"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>${geom(form, ln)}<p:txBody><a:bodyPr/>${said ? para(said) : "<a:p/>"}</p:txBody></p:sp>`;
    const line = (form: string, ln = "") => `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="8" name="l"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>${geom(form, ln)}</p:cxnSp>`, group = (inside: string) => `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="6" name="g"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>${inside}</p:grpSp>`;
    const frame = (inside: string) => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="9" name="c"/></p:nvGraphicFramePr><a:graphic><a:graphicData uri="x">${inside}</a:graphicData></a:graphic></p:graphicFrame>`, chart = frame(`<c:chart xmlns:c="c" r:id="rId9"/>`), smart = frame(`<dgm:relIds xmlns:dgm="d" r:dm="rId8"/>`);
    const plan = slide(title("Plan") + chart + smart + sp("rightArrow") + line("straightConnector1", tip) + group(sp("free") + sp("free") + sp("ellipse")) + /* Only looks: */ sp("rect") + sp("roundRect") + line("line") + sp("ellipse", "", "Step one"));
    const { doc } = await officeParts(pptx([{ xml: plan }, { xml: slide(title("Sales") + chart) }, { xml: slide(title("End") + sp("rect")) }]), "a.pptx", engine);
    expect(doc.lost).toEqual({ charts: 2, drawings: 4 });
    expect(blocks(doc).flatMap((b) => (b.t === "pic" ? [b.name.replace(/\d+$/, "")] : []))).toEqual(["chart-", "drawing-", "chart-"]);
    expect(words(doc)).toContain("Step one");
    expect((await officeParts(pptx([{ xml: slide(title("Words")) }]), "a.pptx", engine)).doc).not.toHaveProperty("lost");
    const drawing = (inside: string) => `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="x"/><a:graphic><a:graphicData>${inside}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`, wsp = (form: string, ln = "") => `<wps:wsp xmlns:wps="s"><wps:spPr><a:prstGeom prst="${form}"/>${ln && `<a:ln>${ln}</a:ln>`}</wps:spPr></wps:wsp>`;
    const word = await officeParts(docx(wp("Our plan") + drawing(`<c:chart xmlns:c="c" r:id="rId4"/>`) + drawing(wsp("downArrow")) + drawing(wsp("rect")) + drawing(wsp("line", tip))), "a.docx", engine);
    expect(word.doc.lost).toEqual({ charts: 1, drawings: 2 });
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

// Small files made to grow. Each gets a browser of its own, as the point is that it lives on and that this process stays small.
describe("a file made to fill the memory", () => {
  const ORDER = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", LONG = "漢".repeat(250_000);
  /** Reads a file while the memory of this process is watched, then asks another page of the same browser whether it is still there. */
  async function grown(file: Uint8Array, name = "a.pptx") {
    const own = await webkit.launch();
    try {
      const other = await (await own.newContext()).newPage(), before = process.memoryUsage().rss;
      await other.setContent("<p>still here");
      let peak = before;
      const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 20);
      try {
        const read = await officeParts(file, name, own);
        peak = Math.max(peak, process.memoryUsage().rss);
        expect(await other.evaluate("document.body.innerText")).toBe("still here");
        return { ...read, megabytes: (peak - before) / 1e6 };
      } finally { clearInterval(timer); }
    } finally { await own.close(); }
  }
  test("1,000 pictures that point at one endless name cost next to nothing", async () => {
    const file = pptx([{ xml: slide(title("Vans") + Array.from({ length: 1000 }, () => photo("rId1")).join("")), rels: [["rId1", LONG]] }]);
    expect(file.length).toBeLessThan(5_000);
    const { doc, megabytes } = await grown(file);
    expect(megabytes).toBeLessThan(200);
    expect(doc.sheets[0]!.title).toBe("Vans");
    expect(doc.trimmed).toBe(true);
    expect(blocks(doc).filter((b) => b.t === "pic")).toHaveLength(40);
  }, 60_000);
  test("200,000 slides under one endless name are counted, not carried", async () => {
    const main = `<p:presentation xmlns:p="p" xmlns:r="${ORDER}"><p:sldIdLst>${'<p:sldId r:id="r"/>'.repeat(200_000)}</p:sldIdLst></p:presentation>`;
    const { doc, megabytes } = await grown(zipOf([part("ppt/presentation.xml", main), part("ppt/_rels/presentation.xml.rels", rels([["r", LONG]]))]));
    expect([doc.sheets.length, doc.total, doc.unread?.length]).toEqual([30, 200_000, 30]);
    expect(megabytes).toBeLessThan(200);
  }, 60_000);
  test("a picture's description is cut by whole characters, however many pictures share it", async () => {
    const family = "👩‍👩‍👧", many = `<p:sp><p:nvSpPr><p:cNvPr id="1" name="x" descr="${"漢".repeat(400_000)}"/><p:nvPr/></p:nvSpPr>${'<a:blip r:embed="q"/>'.repeat(1000)}</p:sp>`;
    const { doc, megabytes } = await grown(pptx([{ xml: slide(photo("rId1", family.repeat(3000))) }, { xml: slide(many) }, { xml: slide(title("After")) }]));
    expect(blocks(doc)[0]).toEqual({ t: "pic", name: "pic-1", alt: family.repeat(2000) });
    expect(doc.sheets[2]!.title).toBe("After");
    expect(megabytes).toBeLessThan(200);
  }, 60_000);
  test("an answer that would still be too long isn't sent, and its slide is left empty", async () => {
    const wide = grid(Array.from({ length: 40 }, () => Array.from({ length: 8 }, () => "漢".repeat(2000))));
    const { doc, megabytes } = await grown(pptx([{ xml: slide(wide.repeat(8)) }, { xml: slide(title("After")) }]));
    expect(doc.sheets).toEqual([{ title: "", blocks: [] }, { title: "After", blocks: [{ t: "h", level: 1, text: "After" }] }]);
    expect(doc.unread).toEqual([1]);
    expect(megabytes).toBeLessThan(200);
  }, 60_000);
  test("a Word paragraph of 200,000 pictures, in a table or not, ends early", async () => {
    const pics = `<w:p><w:r><w:t>Vans</w:t></w:r><w:r>${'<a:blip r:embed="r"/>'.repeat(200_000)}</w:r></w:p>`;
    for (const body of [pics, `<w:tbl><w:tr><w:tc>${pics}</w:tc><w:tc>${wp("b")}</w:tc></w:tr></w:tbl>`]) {
      const { doc, megabytes } = await grown(docx(body, [["r", LONG]]), "a.docx");
      expect(words(doc)).toContain("Vans");
      expect(doc.total).toBeGreaterThan(doc.sheets.length);
      expect(megabytes).toBeLessThan(200);
    }
  }, 90_000);
  test("a window, or a whole browser, that closes halfway throws instead of giving empty slides", async () => {
    const file = pptx(Array.from({ length: 5 }, (_, i) => ({ xml: slide(title(`No ${i}`)) })));
    for (const what of ["page", "context", "browser"] as const) {
      const own = await webkit.launch();
      const closing = Object.assign(Object.create(own) as Browser, { newContext: async (o: never) => {
        const c = await own.newContext(o), open = c.newPage.bind(c);
        c.newPage = async () => {
          const p = await open(), run = p.evaluate.bind(p) as (s: unknown) => Promise<unknown>;
          let n = 0;
          return Object.assign(p, { evaluate: async (s: unknown) => { if (++n === 9) await { page: p, context: c, browser: own }[what].close(); return await run(s); } });
        };
        return c;
      } });
      try { await expect(officeParts(file, "a.pptx", closing), what).rejects.toThrow(UNREAD_DOC); } finally { await own.close(); }
    }
  }, 60_000);
});

describe("a file with more than a test can show", () => {
  const trimmed = async (file: Uint8Array, name = "a.pptx") => (await officeParts(file, name, engine)).doc.trimmed;
  const lines = (n: number) => shape(Array.from({ length: n }, (_, i) => para(`Line ${i}`)).join(""));
  test("says so when a slide has over 60 pieces or a paragraph over 2,000 characters, and not before", async () => {
    expect(await trimmed(pptx([{ xml: slide(lines(60)) }]))).toBeUndefined();
    expect(await trimmed(pptx([{ xml: slide(lines(61)) }]))).toBe(true);
    expect(await trimmed(pptx([{ xml: slide(shape(para("é".repeat(2000)))) }]))).toBeUndefined();
    expect(await trimmed(pptx([{ xml: slide(shape(para("é".repeat(2001)))) }]))).toBe(true);
  });
  test("says so for a table's rows and cells", async () => {
    const rows = (n: number, cells = 2) => Array.from({ length: n }, () => Array.from({ length: cells }, () => "a"));
    expect([await trimmed(pptx([{ xml: slide(grid(rows(40, 8))) }])), await trimmed(pptx([{ xml: slide(grid(rows(41))) }])), await trimmed(pptx([{ xml: slide(grid(rows(2, 9))) }]))]).toEqual([undefined, true, true]);
    expect([await trimmed(docx(wtable(rows(40, 8))), "a.docx"), await trimmed(docx(wtable(rows(41))), "a.docx"), await trimmed(docx(wtable(rows(2, 9))), "a.docx")]).toEqual([undefined, true, true]);
    // The pages that are shown are whole. The long table is on one that isn't.
    expect(await trimmed(docx(Array.from({ length: 200 }, () => wp("a ".repeat(98))).join("") + wtable(rows(41))), "a.docx")).toBeUndefined();
  });
  test("names a slide that couldn't be read, apart from what was too long, all the way to the check", async () => {
    const bytes = pptx([{ xml: slide(title("One")) }, { xml: "<p:sld" }]), { doc } = await officeParts(bytes, "a.pptx", engine);
    expect([doc.unread, doc.trimmed, doc.sheets.length]).toEqual([[2], undefined, 2]);
    const deck: Subject = { type: "deck", title: "Deck", files: [{ name: "a.pptx", mime: PPTX, size: 1, asset: "a" }], fields: {} }, checks = docChecks(deck, docFacts(deck, await subjectFiles(deck, async () => bytes, { engine }))!);
    expect(checks.find((c) => c.id === "unread")?.detail).toBe("Slide 2 couldn’t be read, so people saw it empty.");
    expect(checks.some((c) => c.id === "trimmed")).toBe(false);
  });
  test("asks for a damaged picture to be uploaded again", async () => {
    const skim: Subject = { type: "onePager", title: "One", files: [{ name: "a.png", mime: "image/png", size: 1, asset: "a" }], fields: {} };
    for (const bytes of [new Uint8Array([137, 80, 78, 71]), null]) await expect(subjectFiles(skim, async () => bytes, { engine })).rejects.toThrow("This picture couldn’t be read. Upload it again and start a new test.");
  });
  test("carries it to the report, which then doesn't say that all of it was shown", async () => {
    const deck: Subject = { type: "deck", title: "Deck", files: [{ name: "a.pptx", mime: PPTX, size: 1, asset: "a" }], fields: {} };
    const files = await subjectFiles(deck, async () => pptx([{ xml: slide(title("Vans") + lines(80)) }]), { engine }), checks = docChecks(deck, docFacts(deck, files)!);
    expect(checks.find((c) => c.id === "trimmed")?.result).toBe("warning");
    expect(checks.find((c) => c.id === "cut")!.detail).not.toContain("All of it");
  });
});

describe("a Word file", () => {
  test("reads its page headers and footers for the next-step check, once each and apart from the pages", async () => {
    const edge = (name: string, body: string) => part(`word/${name}.xml`, `<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${body}</w:ftr>`);
    const file = docx(heading("Offer") + wp("We build it by hand."), [], [edge("footer1", wp("Larkfield Vans") + wp("ada@larkfield.example")), edge("footer2", wp("Larkfield Vans") + wp("ada@larkfield.example")), edge("header1", wp("Offer 12"))]);
    const { doc } = await officeParts(file, "a.docx", engine);
    expect(doc.edges).toBe("Larkfield Vans\nada@larkfield.example\nOffer 12");
    expect(words(doc)).not.toContain("ada@");
    const proposal: Subject = { type: "proposal", title: "Offer", files: [{ name: "a.docx", mime: DOCX, size: 1, asset: "a" }], fields: {} };
    const files = await subjectFiles(proposal, async () => file, { engine });
    expect(docChecks(proposal, docFacts(proposal, files)!).find((c) => c.id === "next")!.result).toBe("pass");
    expect((await officeParts(docx(wp("Hello")), "a.docx", engine)).doc).not.toHaveProperty("edges");
  });
  test("keeps the symbols Word writes by their number", async () => {
    const sym = (font: string, char: string) => `<w:r><w:sym w:font="${font}" w:char="${char}"/></w:r>`, line = (inside: string) => `<w:p><w:r><w:t xml:space="preserve">a </w:t></w:r>${inside}</w:p>`;
    const said = blocks((await officeParts(docx([sym("Wingdings", "F0E0"), sym("Wingdings", "F0FC"), sym("Symbol", "F061"), sym("Symbol", "F0B3"), sym("Webdings", "F0AA"), sym("Arial", "00A9"), sym("Arial", "zz")].map(line).join("")), "a.docx", engine)).doc).map((b) => (b as { text: string }).text);
    expect(said).toEqual(["a →", "a ✓", "a α", "a ≥", "a •", "a ©", "a"]);
  });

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
    await expect(subjectFiles(deck, async () => pdf([[["We fix late vans with one bill", 30]]], "larkfield"), { engine })).rejects.toThrow(LOCKED_PDF);
    expect(LOCKED_PDF).toBe("This PDF has a password. Save it without one and start a new test.");
  });
  test("a deck's 45 pages play the first 30 and say so, with the words as text.json", async () => {
    const deck: Subject = { type: "deck", title: "Deck", files: [{ name: "a.pdf", mime: "application/pdf", size: 1, asset: "a" }], fields: {} };
    const files = await subjectFiles(deck, async () => pdf(Array.from({ length: 45 }, (_, i) => [[`Slide ${i + 1} says one thing here`, 30]])), { engine });
    expect(files.filter((f) => f.name.startsWith("page-"))).toHaveLength(45);
    expect(docFacts(deck, files)).toMatchObject({ total: 45, shown: 30, scanned: false });
    expect(new TextDecoder().decode(scene(deck, files, "desktop").files.get("/s/30")!.bytes)).toContain("Slides 31 to 45 aren’t shown.");
    await expect(subjectFiles(deck, async () => new TextEncoder().encode("<!doctype html>%PD"), { engine })).rejects.toThrow(UNREAD_PDF);
    expect(UNREAD_PDF).toBe("This PDF couldn’t be read. Save it again and start a new test.");
    await expect(subjectFiles(deck, async () => new TextEncoder().encode("%PDF-1.4\nnot really"), { engine })).rejects.toThrow(UNREAD_PDF);
    await expect(subjectFiles(deck, async () => null, { engine })).rejects.toThrow(UNREAD_PDF);
    await expect(subjectFiles(deck, async () => pdf([[["Hello", 30]]]), { engine, until: Date.now() - 1 })).rejects.toThrow(UNREAD_PDF);
  }, 60_000);
});
