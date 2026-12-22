import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { isOle, isPdf, MOST_PACKED_PICTURE, MOST_PART, MOST_PARTS, officeInfo, officeRefusal, wanted, zipParts } from "./office.ts";
import { png } from "./pictures.fixture.ts";
import { part, zipOf, type ZipEntry } from "./zip.fixture.ts";

const text = (s: string) => new TextEncoder().encode(s);
const DECK = [part("[Content_Types].xml"), part("ppt/presentation.xml"), part("ppt/_rels/presentation.xml.rels"), ...[1, 2, 3].flatMap((n) => [part(`ppt/slides/slide${n}.xml`), part(`ppt/slides/_rels/slide${n}.xml.rels`)])];
const WORD = [part("[Content_Types].xml"), part("word/document.xml"), part("word/_rels/document.xml.rels"), part("word/styles.xml"), part("word/numbering.xml")];
const OLE = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Array<number>(600).fill(0)]);
const deck = (...more: ZipEntry[]) => zipOf([...DECK, ...more]);
const refusal = (bytes: Uint8Array, want: "pptx" | "docx" | "any" = "any") => officeRefusal(bytes, "Q3 deck.pptx", want);
/** The zip with some bytes changed. */
const changed = (zip: Uint8Array, change: (v: DataView, end: number, row: number) => void) => {
  const copy = zip.slice(), v = new DataView(copy.buffer), end = copy.length - 22;
  change(v, end, v.getUint32(end + 16, true));
  return copy;
};

const OLDER = "Q3 deck.pptx is an older PowerPoint or Word file, or it has a password. Save it as .pptx, .docx or PDF without a password.";
const UNKNOWN = "Q3 deck.pptx isn’t a file climbOS can read here. Upload a PDF, or a .pptx or .docx saved from PowerPoint, Keynote, Google Slides, Word or Google Docs.";
const MACROS = "Q3 deck.pptx contains macros. Save it without them, or export a PDF.";
const LARGE = "Q3 deck.pptx is too large inside to open safely. Export it as a PDF.";
const PASSWORD = "Q3 deck.pptx has a password. Save it without one, or export a PDF.";
const DAMAGED = "Q3 deck.pptx is damaged or didn’t upload completely. Save it again, or export a PDF.";

describe("what a file is, by its own bytes", () => {
  it("knows a PDF, also after a little junk, and never takes a zip or an old Office file for one", () => {
    expect(isPdf(text("%PDF-1.7\n"))).toBe(true);
    expect(isPdf(text("0123456789%PDF-1.7\n"))).toBe(true);
    expect(isPdf(text(" ".repeat(1100) + "%PDF-1.7\n"))).toBe(false);
    expect(isPdf(deck())).toBe(false);
    expect(isPdf(zipOf([part("a.txt", "%PDF-1.7", { deflate: false })]))).toBe(false);
    for (const b of [new Uint8Array(0), text("%PDF"), text("<html>")]) expect(isPdf(b)).toBe(false);
  });
  it("knows an old or password-protected Office file", () => {
    expect(isOle(OLE)).toBe(true);
    expect(isOle(OLE.subarray(0, 7))).toBe(false);
    expect(isOle(deck())).toBe(false);
  });
});

describe("a zip's directory", () => {
  it("lists its parts, each with the place its packed bytes start", () => {
    const zip = zipOf([part("a.xml", "hello ".repeat(50)), part("b.txt", "as it is", { deflate: false })]), [a, b] = zipParts(zip)!;
    expect(a).toMatchObject({ name: "a.xml", method: 8, size: 300, locked: false });
    expect(inflateRawSync(zip.subarray(a!.at, a!.at + a!.packed)).toString()).toBe("hello ".repeat(50));
    expect(new TextDecoder().decode(zip.subarray(b!.at, b!.at + b!.packed))).toBe("as it is");
  });
  it("refuses a name that points outside, an address, a hidden end or the same name twice", () => {
    for (const name of ["../evil", "ppt/../../evil", "/etc/passwd", "ppt\\slides\\slide1.xml", "ppt/a\0.png", "..", "ppt/..", ""]) expect(zipParts(deck(part(name))), JSON.stringify(name)).toBeNull();
    expect(zipParts(deck(part("ppt/slides/slide1.xml", "another")))).toBeNull();
    expect(zipParts(deck(part("PPT/slides/SLIDE1.xml", "another")))).toBeNull();
  });
  it("takes a name with dots in it, and a file padded with zeros", () => {
    expect(zipParts(deck(part("ppt/media/photo..final.png")))!.at(-1)!.name).toBe("ppt/media/photo..final.png");
    const zip = deck(), padded = new Uint8Array(zip.length + 700);
    padded.set(zip);
    expect(zipParts(padded)).toEqual(zipParts(zip));
    padded[zip.length + 300] = 1;
    expect(zipParts(padded)).toBeNull();
  });
  it("refuses a zip64 marker, several disks and more than the most parts", () => {
    expect(zipParts(deck())).not.toBeNull();
    for (const change of [
      (v: DataView, end: number) => { v.setUint16(end + 8, 0xffff, true); v.setUint16(end + 10, 0xffff, true); },
      (v: DataView, end: number) => v.setUint32(end + 16, 0xffffffff, true),
      (v: DataView, _end: number, row: number) => v.setUint32(row + 20, 0xffffffff, true),
      (v: DataView, _end: number, row: number) => v.setUint32(row + 24, 0xffffffff, true),
      (v: DataView, _end: number, row: number) => v.setUint32(row + 42, 0xffffffff, true),
      (v: DataView, end: number) => v.setUint16(end + 4, 1, true),
    ]) expect(zipParts(changed(deck(), change))).toBeNull();
    const many = (n: number) => zipOf(Array.from({ length: n }, (_, i) => part(`x/${i}`, "", { deflate: false })));
    expect(zipParts(many(MOST_PARTS))).toHaveLength(MOST_PARTS);
    expect(zipParts(many(MOST_PARTS + 1))).toBeNull();
  });
  it("refuses a directory that lies about where things are", () => {
    for (const [why, change] of Object.entries({
      "past the file": (v: DataView, end: number) => v.setUint32(end + 16, end + 5000, true),
      "longer than it is": (v: DataView, end: number) => v.setUint32(end + 12, v.getUint32(end + 12, true) + 1, true),
      "a part left out": (v: DataView, end: number) => { const n = v.getUint16(end + 10, true) - 1; v.setUint16(end + 8, n, true); v.setUint16(end + 10, n, true); },
      "a part past the directory": (v: DataView, _end: number, row: number) => v.setUint32(row + 20, 0x7fffffff, true),
      "a part that isn't there": (v: DataView, _end: number, row: number) => v.setUint32(row + 42, 3, true),
      "another name in the file": (v: DataView) => v.setUint8(30, 0x5f),
    } satisfies Record<string, (v: DataView, end: number, row: number) => void>)) {
      expect(zipParts(changed(deck(), change)), why).toBeNull();
      expect(refusal(changed(deck(), change)), why).toBe(DAMAGED);
    }
  });
  it("refuses two parts that share the same bytes, as a zip bomb's do", () => {
    // Both rows name the first part's bytes, so a few kilobytes would unpack over and over.
    const zip = zipOf([part("ppt/presentation.xml", "a".repeat(5000)), part("ppt/presentation.xmk", "b")]);
    const bomb = changed(zip, (v, _end, row) => {
      const second = row + 46 + 20;
      v.setUint32(second + 20, v.getUint32(row + 20, true), true); v.setUint32(second + 42, 0, true); v.setUint8(second + 46 + 19, 0x6c);
      v.setUint8(row + 46 + 19, 0x6b); v.setUint8(30 + 19, 0x6c);
    });
    expect(zipParts(bomb)).toBeNull();
    // Every way to change a byte of a good file ends in an answer, never in an error.
    const good = deck();
    for (let i = 0; i < good.length; i++) for (const to of [0, 0xff]) { const b = good.slice(); b[i] = to; expect(() => { officeInfo(b); refusal(b); }).not.toThrow(); }
    for (let n = 0; n < good.length; n += 7) expect(zipParts(good.subarray(0, n))).toBeNull();
  });
  it("reads a zip with a comment, and one that sits inside a larger buffer", () => {
    const zip = deck(), noted = new Uint8Array([...zip, ...text("made by hand")]);
    new DataView(noted.buffer).setUint16(zip.length - 2, 12, true);
    expect(zipParts(noted)).toHaveLength(DECK.length);
    const room = new Uint8Array(zip.length + 20);
    room.set(zip, 10);
    expect(zipParts(room.subarray(10, 10 + zip.length))).toEqual(zipParts(zip));
  });
});

describe("what an Office file holds", () => {
  it("tells a deck from a Word file", () => {
    expect(officeInfo(deck())).toMatchObject({ kind: "pptx", sheets: 3, parts: DECK.length, macros: false, embedded: 0, locked: false });
    expect(officeInfo(zipOf(WORD))).toMatchObject({ kind: "docx", sheets: 0 });
    expect(officeInfo(zipOf([...DECK, ...WORD.slice(1)]))).toBeNull();
    expect(officeInfo(zipOf([part("notes.txt")]))).toBeNull();
  });
  it("takes the names Word for the web gives its parts, and one main part only", () => {
    const web = [part("[Content_Types].xml"), part("word/document2.xml"), part("word/_rels/document2.xml.rels"), part("word/styles2.xml"), part("word/numbering2.xml")];
    expect(officeInfo(zipOf(web))).toMatchObject({ kind: "docx", main: "word/document2.xml" });
    expect(officeInfo(zipOf(WORD))!.main).toBe("word/document.xml");
    expect(officeInfo(deck())!.main).toBe("ppt/presentation.xml");
    expect(refusal(zipOf(web), "docx")).toBeNull();
    // Another part's links aren't the document's.
    expect(wanted(zipParts(zipOf([...web, part("word/_rels/document.xml.rels"), part("word/_rels/document3.xml.rels")]))!, "docx").map((p) => p.name)).toEqual(web.map((e) => e.name));
    for (const two of [[...web, part("word/document.xml")], [...web, part("word/document3.xml")], [...web, ...DECK.slice(1)]]) { expect(officeInfo(zipOf(two))).toBeNull(); expect(refusal(zipOf(two))).toBe(UNKNOWN); }
  });
  it("finds macros and embedded files whatever the case of their names", () => {
    for (const name of ["ppt/vbaProject.bin", "ppt/VBAPROJECT.BIN", "ppt/vbaData.xml"]) expect(officeInfo(deck(part(name)))!.macros, name).toBe(true);
    expect(officeInfo(deck(part("ppt/embeddings/"), part("ppt/embeddings/sheet.xlsx"), part("ppt/x/oleObject1.bin")))!.embedded).toBe(2);
  });
  it("gives the runner the parts it may unpack and no others", () => {
    const no = ["ppt/notesSlides/notesSlide1.xml", "ppt/comments/comment1.xml", "ppt/media/image1.emf", "ppt/media/image2.svg", "ppt/media/video.mp4", "ppt/embeddings/sheet.xlsx", "ppt/vbaProject.bin", "customXml/item1.xml", "ppt/slides/slide1.xml.bak", "x/ppt/slides/slide1.xml", "word/document.xml.zip", "word/media/a.png"];
    const zip = zipOf([...DECK, ...no.map((n) => part(n)), part("ppt/media/image3.PNG"), part("ppt/media/image4.jpeg"), { name: "ppt/media/huge.png", bytes: new Uint8Array(MOST_PACKED_PICTURE + 1) }]);
    expect(wanted(zipParts(zip)!, "pptx").map((p) => p.name)).toEqual([...DECK.map((e) => e.name), "ppt/media/image3.PNG", "ppt/media/image4.jpeg"]);
    expect(wanted(zipParts(zipOf([...WORD, part("word/media/a.webp"), part("word/footer1.xml"), part("word/header12.xml"), part("word/footnotes.xml"), part("word/comments.xml"), part("ppt/media/b.png")]))!, "docx").map((p) => p.name)).toEqual([...WORD.map((e) => e.name), "word/media/a.webp", "word/footer1.xml", "word/header12.xml"]);
  });
});

describe("why a file is refused", () => {
  it("lets ordinary files in, also one with a spreadsheet inside", () => {
    expect(refusal(deck(part("ppt/embeddings/sheet.xlsx")), "pptx")).toBeNull();
    expect(refusal(zipOf(WORD), "docx")).toBeNull();
    expect(refusal(zipOf(WORD))).toBeNull();
  });
  it("says what is wrong and what to do", () => {
    expect(refusal(OLE)).toBe(OLDER);
    for (const [why, bytes] of Object.entries({ page: text("<html><body>Hi</body></html>"), picture: png(10, 10), empty: new Uint8Array(0), "another zip": zipOf([part("notes.txt")]), "a path outside": deck(part("../evil")) })) expect(refusal(bytes), why).toBe(UNKNOWN);
    expect(refusal(deck().subarray(0, 900))).toBe(DAMAGED);
    expect(refusal(deck(part("ppt/vbaProject.bin")))).toBe(MACROS);
    expect(refusal(deck(part("ppt/slides/slide9.xml", "x", { locked: true })))).toBe(PASSWORD);
  });
  it("names only the files that would do when the other kind was sent", () => {
    expect(refusal(zipOf(WORD), "pptx")).toBe("Q3 deck.pptx isn’t a file climbOS can read here. Upload a PDF, or a .pptx saved from PowerPoint, Keynote or Google Slides.");
    expect(refusal(deck(), "docx")).toBe("Q3 deck.pptx isn’t a file climbOS can read here. Upload a PDF, or a .docx saved from Word or Google Docs.");
  });
  it("refuses what is too large inside, by what the directory says", () => {
    for (const size of [2 ** 32 - 2, MOST_PART + 1]) expect(refusal(deck(part("ppt/slides/slide9.xml", "x", { size }))), String(size)).toBe(LARGE);
    // Many parts, each small enough.
    expect(refusal(deck(...Array.from({ length: 11 }, (_, i) => part(`ppt/other/${i}`, "x", { size: MOST_PART }))))).toBe(LARGE);
    expect(refusal(zipOf(Array.from({ length: 50_000 }, (_, i) => part(`x/${i}`, "", { deflate: false }))))).toBe(LARGE);
  });
  it("asks for a small file with zip64 records to be saved again", () => {
    for (const change of [
      (v: DataView, end: number) => { v.setUint16(end + 8, 0xffff, true); v.setUint16(end + 10, 0xffff, true); },
      (v: DataView, end: number) => v.setUint32(end + 16, 0xffffffff, true),
      (v: DataView, _end: number, row: number) => { v.setUint32(row + 20, 0xffffffff, true); v.setUint32(row + 24, 0xffffffff, true); v.setUint32(row + 42, 0xffffffff, true); },
    ]) expect(refusal(changed(deck(), change))).toBe("Q3 deck.pptx is saved in a way climbOS can’t open. Save it again, or export a PDF.");
  });
  it("refuses a slide packed in a way nothing here unpacks, or whose sizes can't both be true", () => {
    expect(refusal(deck(part("ppt/slides/slide9.xml", "x", { method: 14 })))).toBe(DAMAGED);
    expect(refusal(deck(part("ppt/slides/slide9.xml", "x", { deflate: false, size: 5 })))).toBe(DAMAGED);
  });
  it("cuts a very long name", () => {
    expect(officeRefusal(text("x"), "n".repeat(500), "any")!.startsWith("n".repeat(60) + " isn’t")).toBe(true);
  });
});
