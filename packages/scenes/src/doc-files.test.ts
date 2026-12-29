import { describe, expect, it } from "vitest";
import { DOCX, PDF, PPTX, type Doc, type Subject } from "@climbos/engine";
import { docFacts, docOf, firstLine, scene, textsOf, type SceneFile } from "./index.ts";
import { png } from "./pictures.fixture.ts";

const json = (name: string, from: string, v: unknown): SceneFile => ({ name, mime: "application/json", from, bytes: new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v)) });
const pic = (name: string, from: string, bytes = png(40, 30)): SceneFile => ({ name, mime: "image/png", from, bytes });
const SVG = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
const subject = (type: Subject["type"], name = "", mime = "", over: Partial<Subject> = {}): Subject => ({ type, title: "Spring offer", fields: {}, files: name ? [{ asset: "a", name, mime, bytes: 100 }] as unknown as Subject["files"] : [], ...over });
const DOC: Doc = { sheets: [{ title: "Hello", blocks: [{ t: "h", text: "Hello", level: 1 }, { t: "pic", name: "pic-1.png", alt: "A van" }] }, { title: "Prices", blocks: [{ t: "table", rows: [["Plan", "Price"], ["Small", "$4,800"]] }] }], total: 2, embedded: 1, hidden: 0 };

describe("a document's words, as the runner hands them over", () => {
  it("reads a document and keeps a picture only when it came and is one", () => {
    expect(docOf([json("doc.json", "a.pptx", DOC), pic("pic-1.png", "a.pptx")], "a.pptx")).toEqual(DOC);
    for (const files of [[], [pic("pic-1.png", "a.pptx", SVG)], [pic("pic-1.png", "b.pptx")], [pic("pic-1.png", "a.pptx", new Uint8Array(0))]]) {
      const doc = docOf([json("doc.json", "a.pptx", DOC), ...files], "a.pptx")!;
      expect(doc.hidden).toBe(1);
      expect(doc.sheets[0]!.blocks).toEqual([{ t: "h", text: "Hello", level: 1 }, { t: "p", text: "Picture not shown" }]);
    }
  });
  it("hands on that a page was shortened and what stands in its headers and footers, and shows neither", () => {
    const files = [json("doc.json", "a.docx", { ...DOC, trimmed: true, edges: "ada@larkfield.example" }), pic("pic-1.png", "a.docx")], offer = subject("proposal", "a.docx", DOCX);
    expect(docFacts(offer, files)).toMatchObject({ trimmed: true, edges: "ada@larkfield.example" });
    const { html, files: more } = scene(offer, files, "desktop");
    expect([html, ...[...more.values()].map((f) => new TextDecoder().decode(f.bytes))].join("")).not.toContain("ada@");
    const plain = docFacts(offer, [json("doc.json", "a.docx", { ...DOC, edges: 7 })])!;
    expect([plain.trimmed, "edges" in plain]).toEqual([undefined, false]);
  });
  it("gives nothing for a document it can't read, or another file's", () => {
    for (const bad of ["not json", "null", "[]", "{}", "[".repeat(200_000), { sheets: [] }]) expect(docOf([json("doc.json", "a.pptx", bad)], "a.pptx")).toBeNull();
    expect(docOf([json("doc.json", "a.pptx", DOC)], "b.pptx")).toBeNull();
    expect(docOf([], "a.pptx")).toBeNull();
  });
  it("reads each page's text, whole or not at all", () => {
    const good = [{ text: "One", smallest: 0.02 }, { text: "", smallest: null }];
    expect(textsOf([json("text.json", "a.pdf", good)], "a.pdf")).toEqual(good);
    for (const bad of ["not json", {}, [{ text: 1, smallest: null }], [{ text: "a" }], [{ text: "a", smallest: "b" }], [null]]) expect(textsOf([json("text.json", "a.pdf", bad)], "a.pdf")).toEqual([]);
    expect(textsOf([json("text.json", "a.pdf", good)], "b.pdf")).toEqual([]);
    const cut = textsOf([json("text.json", "a.pdf", [{ text: "👩‍👩‍👧".repeat(5000), smallest: null }])], "a.pdf")[0]!.text;
    expect([...new Intl.Segmenter("en").segment(cut)].length).toBeLessThanOrEqual(4000);
    expect(cut.isWellFormed()).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(40_000);
  });
  it("names a page after its first line with words", () => {
    expect(firstLine("\n  \n  Our   plan \nMore")).toBe("Our plan");
    expect(firstLine("x".repeat(200))).toHaveLength(60);
    expect(firstLine(" \n ")).toBe("");
  });
});

describe("what the free checks are told about a document", () => {
  const page = (n: number, over: Partial<SceneFile> = {}) => ({ ...pic(`page-${n}.png`, "a.pdf"), ...over });
  const pdf = (n: number, texts: unknown, over: (n: number) => Partial<SceneFile> = () => ({})) => [...Array.from({ length: n }, (_, i) => page(i + 1, over(i + 1))), ...(texts ? [json("text.json", "a.pdf", texts)] : [])];
  const five = (text: string) => Array.from({ length: 5 }, () => ({ text, smallest: text ? 0.03 : null }));
  const deck = subject("deck", "a.pdf", PDF);

  it("tells a scanned PDF from one with words", () => {
    expect(docFacts(deck, pdf(5, five("")))).toMatchObject({ drawn: true, total: 5, shown: 5, scanned: true });
    const read = docFacts(deck, pdf(5, five("Our plan\nfor the next year")))!;
    expect(read.scanned).toBe(false);
    expect(read.sheets[4]).toEqual({ title: "Our plan", words: 6, text: "Our plan\nfor the next year", smallest: 0.03 });
    // Without the words' file nobody knows, so nothing is said about it.
    expect(docFacts(deck, pdf(5, null))!.scanned).toBe(false);
  });
  it("counts the pages of a long PDF and says which were drawn", () => {
    const long = pdf(44, null, (n) => (n > 30 ? { bytes: new Uint8Array(0) } : {})), late = pdf(5, null, (n) => (n > 2 ? { bytes: new Uint8Array(0), late: true } : {}));
    expect(docFacts(deck, long)).toMatchObject({ total: 44, shown: 30 });
    expect(docFacts(deck, long)!.sheets).toHaveLength(30);
    expect(docFacts(deck, late)).toMatchObject({ total: 5, shown: 2 });
    expect(docFacts(deck, [])).toBeNull();
    expect(docFacts(deck, pdf(3, null, () => ({ bytes: new Uint8Array(0) })))).toBeNull();
  });
  it("keeps the place of a page that wasn't drawn, so the ones after it keep their numbers", () => {
    const facts = docFacts(deck, pdf(4, [1, 2, 3, 4].map((n) => ({ text: `Slide ${n}`, smallest: 0.03 })), (n) => (n === 2 || n === 4 ? { bytes: new Uint8Array(0), late: true } : {})))!;
    expect(facts).toMatchObject({ total: 4, shown: 2 });
    expect(facts.sheets.map((s) => [s.text, s.words])).toEqual([["Slide 1", 2], ["", 0], ["Slide 3", 2]]);
  });
  it("reads a PowerPoint or Word file's words, leaving out what climbOS wrote", () => {
    const facts = docFacts(subject("deck", "a.pptx", PPTX), [json("doc.json", "a.pptx", { ...DOC, total: 44 })])!;
    expect(facts).toMatchObject({ drawn: false, total: 44, shown: 2, scanned: false, embedded: 1, hidden: 1 });
    expect(facts.sheets[0]).toEqual({ title: "Hello", words: 1, text: "Hello", smallest: null });
    expect(facts.sheets[1]!.text).toContain("$4,800");
    expect(docFacts(subject("proposal", "a.docx", DOCX), [])).toBeNull();
  });
  it("reads pasted text and an uploaded picture", () => {
    expect(docFacts(subject("proposal", "", "", { text: "# Offer\n\nWe build it for $4,800." }), [])).toMatchObject({ drawn: false, total: 1, shown: 1, sheets: [{ title: "Offer", words: 6 }] });
    expect(docFacts(subject("proposal"), [])).toBeNull();
    expect(docFacts(subject("proposal", "", "", { text: "\u200b\n\n\u2060" }), [])).toBeNull();
    const one = subject("onePager", "a.png", "image/png"), file: SceneFile = { name: "a.png", mime: "image/png", bytes: png(40, 30) };
    expect(docFacts(one, [file])).toMatchObject({ drawn: true, total: 1, shown: 1, scanned: true });
    expect(docFacts(one, [{ ...file, bytes: SVG }])).toBeNull();
    // A tall picture is shown, so its checks are made.
    expect(docFacts(one, [{ ...file, bytes: png(1000, 9000) }])).toMatchObject({ shown: 1 });
  });
  it("has nothing to say about anything else", () => {
    for (const type of ["page", "newsletter", "searchAd", "socialAd", "jobPost", "pressRelease"] as const) expect(docFacts(subject(type, "", "", { text: "Words" }), []), type).toBeNull();
  });
});

describe("a file's words said again for one reader", () => {
  const HELD: Doc = { sheets: [{ title: "For [Name]", blocks: [{ t: "h", text: "For [Name]", level: 1 }, { t: "p", text: "Dear [Name]" }, { t: "pic", name: "gone.png", alt: "" }] }, { title: "[Name] pays", blocks: [{ t: "table", rows: [["Who", "[Name]"]] }] }], total: 2, embedded: 0, hidden: 0 };
  const say = (t: string) => t.replaceAll("[Name]", `<b>Ann</b> & "Co" ${"longer ".repeat(400)}`);
  const pages = (s: ReturnType<typeof scene>) => [s.html, ...[...s.files.values()].filter((f) => f.mime === "text/html").map((f) => new TextDecoder().decode(f.bytes))].join("\n");
  for (const [type, name, mime] of [["deck", "a.pptx", PPTX], ["proposal", "a.docx", DOCX]] as const) it(`${name}: on every page, in the list and in what the checks read, escaped and never cut`, () => {
    const files = [json("doc.json", name, HELD)], it = subject(type, name, mime), mine = pages(scene(it, files, "phone", undefined, undefined, { say }));
    expect(mine).not.toContain("[Name]");
    expect(mine).not.toContain("<b>Ann</b>");
    expect(mine).toContain("Dear &lt;b&gt;Ann&lt;/b&gt; &amp; &quot;Co&quot;");
    expect(mine.split("Dear ")[1]!.split("</p>")[0]!.match(/longer/g)).toHaveLength(400);
    expect(mine).toContain("This picture couldn’t be shown.");
    expect(docFacts(it, files, say)).toMatchObject({ total: 2, shown: 2, hidden: 1, sheets: [{ text: expect.stringContaining('Dear <b>Ann</b> & "Co"') }, {}] });
    // Without a reader's own words it is drawn as it always was.
    expect(pages(scene(it, files, "phone", undefined, undefined, { day: "2027-03-08" }))).toBe(pages(scene(it, files, "phone")));
  });
});
