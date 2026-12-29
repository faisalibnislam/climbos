import { describe, expect, it } from "vitest";
import * as E from "./index.ts";
import type { Persona, Setup, Subject } from "./index.ts";

const EVIL = "<script>alert(1)</script>";
const subject = (type: Subject["type"], over: Partial<Subject> = {}): Subject => ({ type, title: "Larkfield", files: [], fields: {}, ...over });
const file = (mime: string, name = "a") => ({ name, mime, size: 1, asset: name });
const one = (blocks: unknown[]) => E.fitDoc({ sheets: [{ title: "One", blocks }], total: 1, embedded: 0, hidden: 0 });
const count = (d: E.Doc) => d.sheets.map((s) => s.blocks.reduce((n, b) => n + ("text" in b ? E.words(b.text) : 0), 0));

describe("sheets and words", () => {
  it("a path says which sheet it is", () => {
    expect(["/", "/s/12", "/p/3", "/all", "/end", "/contents", "/s/0", "/s/x", "/s/2/3", "/job/2"].map(E.sheetOf)).toEqual([1, 12, 3, null, null, null, null, null, null, null]);
  });
  it("words are counted as Intl.Segmenter does", () => {
    expect(E.words("Hello, wörld — 你好")).toBe(3);
    expect(E.words("")).toBe(0);
  });
  it("only PowerPoint and Word files are office files", () => {
    expect([E.PPTX, E.DOCX, E.PDF, "application/msword", "application/vnd.ms-powerpoint"].map(E.isOffice)).toEqual([true, true, false, false, false]);
  });
});

describe("fitDoc", () => {
  it("says when some of a page didn't fit, and keeps saying it", () => {
    const p = (n: number, text = "x") => Array.from({ length: n }, () => ({ t: "p", text }));
    expect([one(p(60))!.trimmed, one(p(61))!.trimmed]).toEqual([undefined, true]);
    expect([one(p(10, "word ".repeat(400)))!.trimmed, one(p(51, "word ".repeat(400)))!.trimmed]).toEqual([undefined, true]);
    expect([one([{ t: "p", text: "x".repeat(2000) }])!.trimmed, one([{ t: "p", text: "x".repeat(2001) }])!.trimmed]).toEqual([undefined, true]);
    expect([one([{ t: "table", rows: Array.from({ length: 40 }, () => ["a"]) }])!.trimmed, one([{ t: "table", rows: Array.from({ length: 41 }, () => ["a"]) }])!.trimmed]).toEqual([undefined, true]);
    expect(E.fitDoc(JSON.parse(JSON.stringify(one(p(61)))))!.trimmed).toBe(true);
    // Nobody misses blank rows, cells or spaces.
    const rows = (n: number, over: string[]) => one([{ t: "table", rows: [...Array.from({ length: n }, () => ["a"]), over] }])!.trimmed;
    expect([rows(40, ["", " \u200b"]), rows(40, ["", "b"])]).toEqual([undefined, true]);
    const cells = (last: string) => one([{ t: "table", rows: [[...Array.from({ length: 8 }, () => "a"), last]] }])!.trimmed;
    expect([cells(" "), cells("b")]).toEqual([undefined, true]);
    expect([one([{ t: "p", text: `${"x".repeat(1990)}${" ".repeat(400)}` }])!.trimmed, one([{ t: "p", text: `${"x".repeat(1990)}${" ".repeat(400)}y` }])!.trimmed]).toEqual([undefined, true]);
    expect(one([...p(60), { t: "p", text: " " }])!.trimmed).toBeUndefined();
    const pics = (n: number) => E.fitDoc({ sheets: [0, 1].map((k) => ({ title: "", blocks: Array.from({ length: n }, (_, i) => ({ t: "pic", name: `${k}-${i}`, alt: "" })) })), total: 2, embedded: 0, hidden: 0 })!;
    expect([pics(20).trimmed, pics(21).trimmed, pics(21).hidden]).toEqual([undefined, true, 2]);
    const edged = (edges: unknown) => E.fitDoc({ ...one(p(1)), edges });
    expect([edged("  Call us\u0000 ")!.edges, edged("é".repeat(5000))!.edges!.length, "edges" in edged("")!, "edges" in edged(["x"])!]).toEqual(["Call us", 4000, false, false]);
  });
  it("keeps words as typed, without control characters", () => {
    expect(one([{ t: "p", text: EVIL }, { t: "h", text: "A\u0000B\u0007", level: 2 }, { t: "li", text: "مرحبا 👋🏽" }])!.sheets[0]!.blocks).toEqual([{ t: "p", text: EVIL }, { t: "h", text: "AB", level: 2 }, { t: "li", text: "مرحبا 👋🏽" }]);
  });
  it("cuts to its limits by whole characters", () => {
    const table = one([{ t: "table", rows: Array.from({ length: 500 }, () => Array.from({ length: 20 }, () => "x")) }])!.sheets[0]!.blocks[0]!;
    expect(table.t === "table" && [table.rows.length, table.rows[0]!.length]).toEqual([40, 8]);
    const long = one([{ t: "p", text: "👋🏽".repeat(3000) }])!.sheets[0]!.blocks[0]!;
    expect(long).toEqual({ t: "p", text: "👋🏽".repeat(E.MOST_BLOCK_TEXT) });
    expect(one(Array.from({ length: 200 }, () => ({ t: "p", text: "x" })))!.sheets[0]!.blocks).toHaveLength(E.MOST_BLOCKS);
    const many = E.fitDoc({ sheets: Array.from({ length: 50 }, (_, i) => ({ title: `S${i}`, blocks: [] })) })!;
    expect([many.sheets.length, many.total]).toEqual([E.MOST_SHEETS, 50]);
    const wordy = E.fitDoc({ sheets: Array.from({ length: 30 }, () => ({ title: "", blocks: Array.from({ length: 5 }, () => ({ t: "p", text: "word ".repeat(390) })) })) })!;
    expect(count(wordy).reduce((a, b) => a + b)).toBe(E.MOST_DOC_WORDS);
  });
  it("counts the pictures it leaves out", () => {
    const pics = E.fitDoc({ sheets: [{ title: "", blocks: Array.from({ length: 45 }, (_, i) => ({ t: "pic", name: `pic-${i}.png`, alt: "" })) }], hidden: 2 })!;
    expect(pics.sheets[0]!.blocks).toHaveLength(E.MOST_DOC_PICTURES);
    expect(pics.hidden).toBe(7);
  });
  it("drops what it doesn't know, and never throws", () => {
    for (const raw of ["nonsense", null, undefined, 3, [], { sheets: 3 }, { sheets: [] }, { sheets: [3, "x"] }]) expect(E.fitDoc(raw)).toBeNull();
    expect(E.fitDoc({ sheets: [null, { title: 3, blocks: [{ t: "script", text: "x" }, { t: "p" }, { t: "h", text: "x", level: 9 }, { t: "table", rows: [1, ["a", 2]] }, 7] }], total: -4, embedded: "2", hidden: NaN }))
      .toEqual({ sheets: [{ title: "", blocks: [{ t: "h", text: "x", level: 3 }, { t: "table", rows: [["a", ""]] }] }], total: 2, embedded: 0, hidden: 0 });
  });
});

describe("pasted text", () => {
  it("reads headings, lists and paragraphs", () => {
    expect(E.textDoc("# Offer\r\n\r\nFirst line\nsecond line\n\n- one\n* two\n• three\n### Small\n#hashtag")).toEqual({
      sheets: [{ title: "Offer", blocks: [{ t: "h", text: "Offer", level: 1 }, { t: "p", text: "First line\nsecond line" }, { t: "li", text: "one" }, { t: "li", text: "two" }, { t: "li", text: "three" }, { t: "h", text: "Small", level: 3 }, { t: "p", text: "#hashtag" }] }], total: 1, embedded: 0, hidden: 0,
    });
    expect(E.textDoc("  \n ").sheets).toEqual([]);
  });
  it("starts a new page at 450 words, or at a heading after 250, and loses no word", () => {
    const text = Array.from({ length: 1000 }, (_, i) => `w${i}`).join(" "), doc = E.textDoc(text);
    expect(count(doc)).toEqual([450, 450, 100]);
    expect(doc.sheets.flatMap((s) => s.blocks.map((b) => ("text" in b ? b.text : ""))).join(" ")).toBe(text);
    expect(count(E.textDoc(`${"a ".repeat(260)}\n\n## Next\n\nMore`))).toEqual([260, 2]);
    expect(count(E.textDoc(`${"a ".repeat(100)}\n\n## Next\n\nMore`))).toEqual([102]);
    expect(E.textDoc(text).sheets[1]!.title.length).toBeLessThanOrEqual(60);
  });
  it("takes text with no spaces and very long text", () => {
    const started = Date.now(), solid = E.textDoc("x".repeat(100_000));
    expect(solid.sheets).toHaveLength(1);
    expect(solid.sheets[0]!.blocks.map((b) => ("text" in b ? b.text : "")).join("")).toHaveLength(100_000);
    const long = E.textDoc("word ".repeat(20_000));
    expect([long.sheets.length, long.total]).toEqual([30, 45]);
    expect(E.textDoc(Array.from({ length: 150 }, () => "- x").join("\n")).sheets.map((s) => s.blocks.length)).toEqual([60, 60, 30]);
    expect(Date.now() - started).toBeLessThan(5000);
  });
  it("what it makes is within the limits a file's words are held to", () => {
    for (const d of [E.textDoc("word ".repeat(20_000)), E.textDoc("x".repeat(50_000))]) expect(E.fitDoc(d)).toEqual(d);
  });
});

describe("reading a subject", () => {
  it("a document", () => {
    expect(E.readDoc(subject("deck", { files: [file("text/plain", "n"), file(E.PPTX, "d")], fields: { sender: " Ada  at\nLarkfield ", form: "x", seed: "s" } }))).toEqual({ file: file(E.PPTX, "d"), drawn: false, form: "onePager", sender: "Ada at Larkfield", points: [], seed: "s" });
    expect(E.readDoc(subject("onePager", { files: [file("image/png")], fields: { form: "caseStudy", points: "one\n\n- two\n three \nfour" } }))).toMatchObject({ drawn: true, form: "caseStudy", points: ["one", "two", "three"] });
    expect(E.readDoc(subject("deck", { files: [file(E.PDF)] })).drawn).toBe(true);
    expect(E.readDoc(subject("deck", { files: [file(E.DOCX)] })).file).toBeNull();
    expect(E.FORMS.map((f) => E.FORM_TITLES[f])).toEqual(["One-pager", "Case study", "Lead magnet"]);
  });
  it("a job post", () => {
    expect(E.readJob(subject("jobPost", { title: "Plumber", text: "Fix taps" }))).toEqual({ title: "Plumber", company: "", place: "", pay: "", where: "", hours: "", text: "Fix taps", term: "Plumber", wanted: "", seed: "" });
    // Nothing was searched for, so the job in the title stands in, without what employers put around it.
    for (const [title, term] of [["🚀 Senior plumber (m/w/d) – £40,000 a year | Larkfield", "Senior plumber"], ["Leeds – Cook", "Cook"], ["(£20k)", "(£20k)"], ["Dental surgery – Weekend rota", "Dental surgery – Weekend rota"]]) expect(E.readJob(subject("jobPost", { title, text: "Fix taps", fields: { company: "Larkfield", place: "Leeds" } })).term, title).toBe(term);
    expect(E.readJob(subject("jobPost", { title: "Plumber", fields: { company: "Larkfield", where: "hybrid", hours: "part", term: "plumbing jobs", wanted: "Anyone" } }))).toMatchObject({ company: "Larkfield", where: "hybrid", hours: "part", term: "plumbing jobs", wanted: "Anyone" });
    expect(E.readJob(subject("jobPost", { fields: { where: "moon", hours: "never" } }))).toMatchObject({ where: "", hours: "" });
  });
});

describe("a job post's place in the list", () => {
  const people = (n: number, id: string) => Array.from({ length: n }, (_, i) => ({ id: `${id}${i}` }) as Persona);
  const setup = { subject: subject("jobPost", { fields: { seed: "abc" } }), personas: people(10, "p"), confirm: { personas: people(5, "c") } } as Setup;
  const tally = (ids: string[]) => ids.reduce((n, id) => { n[E.boardPlace(setup, id) - 1]!++; return n; }, [0, 0, 0, 0, 0]);
  it("is shared out evenly, in the second group too", () => {
    expect(tally(setup.personas.map((p) => p.id))).toEqual([2, 2, 2, 2, 2]);
    expect(tally(setup.confirm!.personas.map((p) => p.id))).toEqual([1, 1, 1, 1, 1]);
  });
  it("is the first for someone it doesn't know", () => { expect(E.boardPlace(setup, "nobody")).toBe(1); });
});

describe("the blanks of a file", () => {
  const p = (text: string): E.DocBlock => ({ t: "p", text });
  it("a page never ends in the middle of one when the file is read whole", () => {
    // The 450th word is the first of the blank.
    const long = [p(`${"word ".repeat(449)}for [Company Name] and more`)], whole = E.sheetsOf(long, true);
    expect(JSON.stringify(E.sheetsOf([p(`${"word ".repeat(448)}for [Company Name] and more`)]))).not.toContain("[Company Name]");
    expect(whole).toHaveLength(2);
    for (const n of [446, 447, 448, 449, 450]) expect(JSON.stringify(E.sheetsOf([p(`${"word ".repeat(n)}for [Company Name] and more`)], true)), String(n)).toContain("[Company Name]");
  });
  it("a text without one is parted exactly as before", () => {
    const text: E.DocBlock[] = [{ t: "h", text: "Offer", level: 1 }, p(`${"Some words, and more. ".repeat(400)}\nNext line`), p("x".repeat(5000)), p("下雨了".repeat(900))];
    expect(E.sheetsOf(text, true)).toEqual(E.sheetsOf(text));
  });
  it("says every text again for one reader, and a page is called by its own first words", () => {
    const start = "A plan that runs all through the coming spring and for [Company Name] by us", blocks: E.DocBlock[] = [p(start), { t: "table", rows: [["For", "Dear [Name]"]] }, { t: "pic", name: "pic-1.png", alt: "The van of [Name]" }, { t: "li", text: "One" }];
    const doc: E.Doc = { sheets: [...E.sheetsOf(blocks), { title: "Hello [Name]", blocks: [] }], total: 9, embedded: 1, hidden: 0, edges: "[Name]" }, before = structuredClone(doc);
    const mine = E.sayDoc(doc, (t) => t.replaceAll("[Name]", "Ann Lee").replaceAll("[Company Name]", "Ann & Co"));
    // The title is the start of the first words, and had been cut in the middle of the blank.
    expect(doc.sheets[0]!.title).toMatch(/\[Com/);
    expect(mine.sheets[0]).toEqual({ title: "A plan that runs all through the coming spring and for Ann &", blocks: [p(start.replace("[Company Name]", "Ann & Co")), { t: "table", rows: [["For", "Dear Ann Lee"]] }, { t: "pic", name: "pic-1.png", alt: "The van of Ann Lee" }, { t: "li", text: "One" }] });
    expect(mine.sheets[1]!.title).toBe("Hello Ann Lee");
    expect(mine).toMatchObject({ total: 9, embedded: 1, edges: "[Name]" });
    expect(doc).toEqual(before);
    expect(E.blanksIn(E.docSays(doc)).map((b) => b.raw)).toEqual(["[Company Name]", "[Name]"]);
  });
  it("a deck is sent to one person like a proposal", () => { expect(["deck", "proposal", "onePager"].map(E.takesBlanks)).toEqual([true, true, true]); });
});
