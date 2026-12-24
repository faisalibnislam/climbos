// What climbOS draws must never count against the thing under test. From the audit of 2026-12-24; the codes are its rows.
import { describe, expect, it } from "vitest";
import { BOARD, FEED_STYLES, KINDS, PPTX, SHELF, shownWhole, wholeIn, type Shown, type Subject, type SubjectFile } from "@climbos/engine";
import { boardScene, docFacts, pageChecks, scene, sheetsFor, type SceneFile } from "./index.ts";
import { jpeg, png } from "./pictures.fixture.ts";
import { json, page, pages } from "./sheet.fixture.ts";

const file = (name: string, mime = "image/png"): SubjectFile => ({ name, mime, size: 1, asset: name });
const subject = (type: Subject["type"], over: Partial<Subject> = {}): Subject => ({ type, title: "Larkfield", files: [], fields: {}, ...over });
const pic = (name: string, w = 1080, h = 1080): SceneFile => ({ name, mime: "image/png", bytes: png(w, h) });
const as = (turn: number): Shown => ({ headlines: [], descriptions: [], sitelinks: [], position: 1, turn });
const own = (html: string) => /<article class="post own">.*?<\/article>/s.exec(html)![0];
const frame = (at: number): SceneFile => ({ name: `frame-${at}.jpg`, mime: "image/jpeg", bytes: jpeg(960, 540), from: "v.mp4", at });

describe("a tested banner (A3)", () => {
  it("has the class the visitor engine looks for, and no other link does", () => {
    const s = scene(subject("banner", { files: [file("b.png")], fields: { sizes: "300x250", seed: "one" } }), [pic("b.png", 300, 250)], "desktop", undefined, as(0));
    expect(KINDS.banner!.own).toBe("a.own");
    expect(s.html.match(/<a class="own"[^>]*>/g)).toEqual(['<a class="own" href="/ad/own/1">']);
  });
});

describe("how long a video says it is (A7)", () => {
  const clip = (fields: Record<string, string> = {}) => scene(subject("youtube", { files: [file("t.png"), file("v.mp4", "video/mp4")], fields: { seconds: "30", seed: "one", ...fields } }), [pic("t.png", 1280, 720), ...[0, 1, 2, 3, 9].map(frame)], "desktop", undefined, undefined, { place: 2 });
  const longs = (html: string) => [...html.matchAll(/<span class="long">([^<]*)<\/span>/g)].map((m) => m[1]);
  it("is the length of the whole video when that was typed", () => {
    expect(longs(clip({ length: "12:30" }).html)[1]).toBe("12:30");
    expect(longs(clip({ length: "1:02:05" }).html)[1]).toBe("1:02:05");
  });
  it("is nothing otherwise, and then no other video says one either", () => {
    for (const fields of [{}, { length: "soon" }]) for (const p of ["/", SHELF.own, "/item/1"]) expect(longs(page(clip(fields as Record<string, string>), p))).toEqual([]);
  });
  it("and whoever watches on is told that this is all there is, on every video alike", () => {
    for (const p of [SHELF.watch, SHELF.sound, "/item/1/watch", "/item/1/watch/sound"]) expect(page(clip(), p)).toContain("Only the opening can be watched here.");
  });
});

describe("a link in the words of a post (A11)", () => {
  const TEXT = "Book at www.larkfield.example today", draw = (type: "socialAd" | "socialPost", feed: string) => own(scene(subject(type, { text: TEXT, files: [file("a.png")], fields: { feed, name: "Larkfield", seed: "one" } }), [pic("a.png")], "phone", undefined, as(0)).html);
  it("is only words in a photo or video feed, where such apps have none", () => {
    for (const feed of ["photo", "video"]) { const html = draw("socialPost", feed); expect([feed, html.includes("www.larkfield.example"), html.includes('href="/ad/own"')]).toEqual([feed, true, false]); }
  });
  it("opens in the others, and in an ad", () => {
    for (const feed of ["work", "short"]) expect(draw("socialPost", feed)).toContain('<a href="/ad/own" dir="auto">www.larkfield.example</a>');
    expect(draw("socialAd", "photo")).toContain('<a href="/ad/own" dir="auto">www.larkfield.example</a>');
  });
});

describe("a picture the check calls whole (A23)", () => {
  it("isn't cropped by the feed", () => {
    for (const feed of FEED_STYLES) {
      const html = scene(subject("socialPost", { files: [file("a.png")], fields: { feed, seed: "one" } }), [pic("a.png")], "phone", undefined, as(0)).html;
      if (feed === "video") { expect(html).toMatch(/\.stage \.media img\{[^}]*object-fit:contain/); continue; }
      const rules = [...html.matchAll(/\.media img\{([^}]*)\}/g)].map((m) => m[1]!).join(";"), least = [...rules.matchAll(/min-height:([\d.]+)cqw/g)].map((m) => Number(m[1])), most = [...rules.matchAll(/max-height:([\d.]+)cqw/g)].map((m) => Number(m[1]));
      expect([feed, least.length, most.length]).toEqual([feed, 1, 1]);
      const { narrowest, widest } = wholeIn(feed);
      expect(100 / most[0]!).toBeCloseTo(narrowest, 2);
      expect(100 / least[0]!).toBeCloseTo(widest, 2);
      for (const [w, h] of [[1080, 1440], [1080, 1080], [1080, 1920], [2400, 1000]] as [number, number][]) expect([feed, w, h, (h / w) * 100 <= most[0]! && (h / w) * 100 >= least[0]!]).toEqual([feed, w, h, shownWhole(feed, [w, h])]);
    }
  });
});

describe("charts and drawings nobody can see (D5)", () => {
  const deck = subject("deck", { files: [file("d.pptx", PPTX)] });
  const files = (blocks: unknown[], more: object = {}) => [json("doc.json", "d.pptx", { sheets: [{ title: "Sales", blocks }], total: 1, embedded: 1, hidden: 0, ...more })];
  it("the slide gives the real reason, and it is no fault of the study's", () => {
    const html = scene(deck, files([{ t: "pic", name: "chart-1", alt: "" }, { t: "pic", name: "drawing-2", alt: "" }, { t: "pic", name: "pic-3", alt: "" }]), "desktop").html;
    expect(html).toContain("There is a chart here. A PowerPoint or Word file is shown as its words, tables and pictures only.");
    expect(html).toContain("There is a drawing here. A PowerPoint or Word file is shown as its words, tables and pictures only.");
    expect(html.match(/That is a fault of this study/g)).toHaveLength(1);
  });
  it("they are counted apart from pictures in a format nobody can show", () => {
    const facts = docFacts(deck, files([{ t: "p", text: "Up" }, { t: "pic", name: "chart-1", alt: "" }, { t: "pic", name: "pic-3", alt: "" }], { lost: { charts: 1, drawings: 4 } }))!;
    expect(facts).toMatchObject({ hidden: 1, lost: { charts: 1, drawings: 4 } });
    expect(facts.sheets[0]!.text).toBe("Up");
  });
});

describe("a page test (D8)", () => {
  const draw = (over: Partial<Subject>) => scene(subject("page", { title: "flyer-final-v3.pdf", text: "Fresh words", ...over }), [], "desktop").html, body = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/, "");
  it("has no heading that nobody typed, not even for someone who hears the page", () => {
    for (const html of [draw({ fields: { named: "no" } }), draw({ title: " " })]) { expect(body(html)).not.toMatch(/<h1|flyer-final|Untitled/); expect(html).toContain("<title>Page</title>"); }
    expect(draw({ title: "Spring menu" })).toContain("<h1>Spring menu</h1>");
  });
  it("draws headings, lists and bold in pasted text, as a proposal does", () => {
    const text = "# Menu\n- Soup, **hot**\n- Bread\n\nFresh <b>daily</b>\nand **cheap**\n\n2 ** 3 ** 4", html = draw({ text, fields: { named: "no" } }), sheet = scene(subject("proposal", { text }), [], "desktop").html;
    for (const h of [html, sheet]) {
      expect(h).toContain('<h2 dir="auto">Menu</h2><ul dir="auto"><li>Soup, <b>hot</b></li><li>Bread</li></ul>');
      expect(h).toContain("Fresh &lt;b&gt;daily&lt;/b&gt;\nand <b>cheap</b>");
      expect(h).toContain("2 ** 3 ** 4");
    }
  });
  it("shows all of a long text", () => { const html = draw({ text: Array.from({ length: 900 }, (_, i) => `Paragraph ${i} ${"word ".repeat(30)}`).join("\n\n") }); expect(html).toContain("Paragraph 899 "); });
});

describe("a job post that doesn't say its hours (D16)", () => {
  const post = (fields: Record<string, string>) => boardScene(subject("jobPost", { title: "Baker", text: "Bake bread every day.", fields: { company: "Larkfield", ...fields } }), "desktop", 1);
  it("has none drawn on it, and isn't the only one without", () => {
    const s = post({});
    for (const p of [BOARD.own, "/job/1", "/job/2"]) expect(page(s, p)).not.toContain('class="hours"');
    expect(page(s, BOARD.own)).not.toMatch(/Full-time|On site/);
    expect(page(post({ hours: "part" }), BOARD.own)).toContain("Part-time");
    expect(page(post({ hours: "part" }), "/job/1")).toContain('class="hours"');
  });
});

describe("the pieces of a brand voice test (D21)", () => {
  const text = "=== Home ===\nHello\n=== Terms ===\nWhereas\n=== Email ===\nHi", mixed = subject("brandVoice", { text, fields: { order: "each" } });
  it("stand in the order of the reader's turn", () => {
    const order = (turn?: number, s = mixed) => sheetsFor(s, turn === undefined ? {} : { turn }).map((x) => x.title).join(" ");
    expect([order(0), order(1), order(3), order()]).toEqual(["Home Terms Email", "Terms Email Home", "Email Terms Home", "Home Terms Email"]);
    expect(order(1, subject("brandVoice", { text }))).toBe("Home Terms Email");
    expect(pages(scene(mixed, [], "desktop", undefined, undefined, { turn: 1 }))).toHaveLength(4);
  });
});

describe("how much of a page was shown (D22)", () => {
  const pdf = file("a.pdf", "application/pdf"), sheet = (n: number, over: Partial<SceneFile> = {}): SceneFile => ({ name: `page-${n}.png`, from: "a.pdf", mime: "image/png", bytes: new Uint8Array([n]), ...over });
  const checks = (files: SubjectFile[], given: SceneFile[]) => pageChecks(subject("page", { files, text: "Fresh words" }), given).map((c) => [c.id, c.result, c.detail, c.weight]);
  const empty = new Uint8Array(0);
  it("all of it", () => { for (const files of [[], [pdf]]) expect(checks(files, [sheet(1)])).toEqual([["cut", "pass", "All of it was shown.", 0], ["pictures", "pass", "No picture was left out.", 0]]); });
  it("only the first pages of a long PDF", () => {
    expect(checks([pdf], Array.from({ length: 44 }, (_, i) => sheet(i + 1, i < 30 ? {} : { bytes: empty })))[0]).toEqual(["cut", "warning", "Only the first 30 of 44 pages were shown.", 0]);
  });
  it("pages and files that couldn't be drawn", () => {
    const photo = file("p.png"), got = checks([pdf, photo, file("gone.png")], [sheet(1), sheet(2, { late: true, bytes: empty }), { name: "p.png", mime: "image/png", bytes: empty }]);
    expect(got[0]).toEqual(["cut", "warning", "Only 1 of 2 pages was shown.", 0]);
    expect(got[1]).toEqual(["pictures", "warning", "2 files couldn’t be shown: p.png and gone.png.", 0]);
  });
  it("the readers see the same", () => {
    expect(scene(subject("page", { files: [file("gone.png")] }), [], "desktop").html).toContain("This file is missing: gone.png");
  });
});
