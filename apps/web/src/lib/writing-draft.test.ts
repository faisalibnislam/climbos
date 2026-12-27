// The text of a novel, a script or an article on New test: how it is held and changed, why a start waits, and exactly what a start stores. Nothing here is uploaded.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { countWords, readMaterial, textSize } from "@climbos/engine";
import { MATERIAL } from "@climbos/cloud/uploads";
import { blank, type Draft, type DraftSubject } from "@/screens/app";
import { pickType } from "./pick-type";

const sent = vi.hoisted(() => ({ files: [] as File[], fail: false }));
vi.mock("./uploads", async (original) => ({ ...(await original<object>()), uploadAsset: async (_: string, { file }: { file: File }, mime: string, progress: (n: number) => void) => { if (sent.fail) throw new Error("The file didn’t arrive. Check the connection and try again."); progress(0.5); progress(1); sent.files.push(file); return `${mime === MATERIAL ? "work" : file.name}-${sent.files.length}`; } }));
const drawn = vi.hoisted(() => ({ asked: [] as unknown[][] }));
vi.mock("./first-look", async (original) => ({ ...(await original<object>()), drawLook: async (...a: unknown[]) => { drawn.asked.push(a); return Array.from({ length: 6 }, (_, i) => ({ file: new File(["x"], `first-${i + 1}.jpg`, { type: "image/jpeg" }), place: i + 1 })); }, readCover: async (f: File) => { if (f.type !== "image/png") throw new Error("Use a PNG, JPEG, WebP or GIF picture."); return new Blob(["cover"], { type: "image/jpeg" }); } }));
vi.stubGlobal("createImageBitmap", async () => ({ width: 2, height: 3, close() {} }));
const W = await import("./works"), D = await import("./writing-draft");

const line = "The lorry left the yard before anyone was awake and nobody asked where it went.";
const book = Array.from({ length: 4 }, (_, i) => `Chapter ${i + 1}\n\n${Array.from({ length: 12 }, () => `${line} ${line} ${line}`).join("\n\n")}`).join("\n\n");
const read = async (text: string, type: "story" | "article" = "story", form = "novel") => { const key = W.newWork(); W.typeWork(key, text, type, form, 0); await vi.waitFor(() => { const w = W.workOf(key); if (!w.ready && !w.refused) throw new Error("reading"); }, 5000); return key; };
const of = (work: string | undefined, part: Partial<DraftSubject> = {}, more: Partial<Draft> = {}): Draft => { const d = pickType(blank(), "story"); return { ...d, ...more, subject: { ...d.subject!, title: "Salt Road", work, ...part } }; };
const titles = (key: string) => W.workOf(key).ready!.sections.map((s) => s.title), whole = (key: string) => W.workOf(key).ready!.sections.map((s) => s.text).join("");
beforeEach(() => { sent.files.length = 0; sent.fail = false; drawn.asked.length = 0; });

describe("the parts", () => {
  test("are found, and can be renamed, joined and split without losing a word", async () => {
    const key = await read(book), words = countWords(whole(key));
    expect(titles(key)).toEqual(["Chapter 1", "Chapter 2", "Chapter 3", "Chapter 4"]);
    W.renamePart(key, 1, "The yard"); W.joinPart(key, 2);
    expect(titles(key)).toEqual(["Chapter 1", "The yard", "Chapter 3"]);
    const text = W.workOf(key).ready!.sections[2]!.text, places = W.splitsOf(text);
    expect(places.length).toBeGreaterThan(20);
    // Before the heading of the chapter that was joined, which gives the new part its name.
    const four = places.find((p) => p.says.startsWith("Chapter 4"))!;
    W.splitPart(key, 2, four.at);
    expect(titles(key)).toEqual(["Chapter 1", "The yard", "Chapter 3", "Chapter 4"]);
    W.splitPart(key, 0, W.splitsOf(W.workOf(key).ready!.sections[0]!.text)[2]!.at);
    expect(titles(key).slice(0, 2)).toEqual(["Chapter 1", "Chapter 1, continued"]);
    expect(countWords(whole(key))).toBe(words);
    W.findAgain(key);
    expect(titles(key)).toEqual(["Chapter 1", "Chapter 2", "Chapter 3", "Chapter 4"]);
    // The last one has nothing after it to join.
    W.joinPart(key, 3); expect(titles(key)).toHaveLength(4);
  });
  test("a text in one paragraph has no place to split", () => { expect(W.splitsOf(line)).toEqual([]); expect(W.splitsOf(`${line}\n${line}`)).toHaveLength(1); });
  test("only the newest reading counts, and taking a text away stops it", async () => {
    const key = W.newWork();
    void W.typeWork(key, book, "story", "novel", 0); W.typeWork(key, `${line}\n\n${line}`, "story", "novel", 0);
    await vi.waitFor(() => expect(W.workOf(key).ready).toBeDefined(), 5000); await new Promise((r) => setTimeout(r, 80));
    expect(countWords(whole(key))).toBe(30);
    W.typeWork(key, book, "story", "novel", 0); W.clearWork(key); await new Promise((r) => setTimeout(r, 80));
    expect(W.workOf(key)).toEqual({ name: "" });
  });
  test("a cover that can't be used leaves the one there was", async () => {
    const key = W.newWork(), png = new File(["x"], "a.png", { type: "image/png" });
    await W.addCover(key, png); expect(W.workOf(key).cover).toBeDefined();
    await W.addCover(key, new File(["x"], "a.txt", { type: "text/plain" }));
    expect([W.workOf(key).cover !== undefined, W.workOf(key).coverRefused]).toEqual([true, "Use a PNG, JPEG, WebP or GIF picture."]);
  });
  test("a browser that keeps nothing says so, and asks nothing else", async () => {
    expect(await W.keepWorks("a:b:story", [{ title: "", fields: {}, name: "" }])).toBe(false); expect(await W.keptWorks("a:b:story")).toBeNull();
  });
});
describe("why a start waits", () => {
  test("without a text, while it is read, when it was refused and when it is too long for its form", async () => {
    expect(D.writingWhy(of(undefined))).toBe("Add the text to test.");
    expect(D.writingWhy(blank())).toBeNull();
    const reading = W.newWork(); W.typeWork(reading, book, "story", "novel", 9999); expect(D.writingWhy(of(reading))).toBe("Reading the text."); W.dropWork(reading);
    const none = await read("*** ***"); expect(W.workOf(none).refused).toContain("There are no words in this text yet"); expect(D.writingWhy(of(none))).toBe("Add another file, or paste the text.");
    const key = await read(book); expect(D.writingWhy(of(key))).toBeNull(); expect(D.writingWhy(of(key, { title: "" }))).toBeNull();
    const long = await read(`${line}\n\n`.repeat(6100));
    expect(D.writingWhy(of(long))).toBeNull();
    expect(D.writingWhy(of(long, { fields: { form: "shortStory" } }))).toMatch(/^This story has about 9\d,\d+ words, so choose Novel/);
  }, 20_000);
  test("each version has its own text, and two alike are no comparison", async () => {
    const a = await read(book), b = await read(book), c = await read(`${book} More.`), v = (work?: string, title = "Salt Road"): DraftSubject => ({ type: "story", title, text: "", files: [], work });
    expect(D.writingWhy(of(a, {}, { versions: [v()] }))).toBe("Version B: Add the text to test.");
    expect(D.writingWhy(of(a, {}, { versions: [v(b)] }))).toBe("Versions A and B are the same. Change one of them.");
    expect(D.writingWhy(of(a, {}, { versions: [v(b, "The Yard")] }))).toBeNull();
    expect(D.writingWhy(of(a, {}, { versions: [v(c)] }))).toBeNull();
    // Another type's versions stay out of it.
    expect(D.versionsIn(of(a, {}, { versions: [{ ...v(b), type: "article" }] }))).toHaveLength(1);
  });
});
test("the estimate is asked for with lengths alone", async () => {
  const key = await read(book), asked = D.costAsked(of(key))!;
  expect([asked.type, asked.form, asked.looks, asked.works.length]).toEqual(["story", "novel", true, 1]);
  expect(asked.works[0]!.reduce((n, p) => n + p.bytes, 0)).toBeCloseTo(textSize(whole(key)), -2);
  expect(JSON.stringify(asked)).not.toContain("lorry");
  expect([D.costAsked(of(key, { title: "  " }))!.looks, D.costAsked(of(undefined))]).toEqual([false, null]);
  expect(D.wordsAbout(of(key, { fields: { line: "Two sisters.", genre: "Romance" } }).subject!)).toEqual(["Salt Road", "Two sisters.", "Romance", "novel"]);
});
describe("a start", () => {
  test("stores the text as one file with the pictures of the first look and the cover beside it", async () => {
    const key = await read(book), shares: number[] = [];
    await W.addCover(key, new File(["x"], "a.png", { type: "image/png" }));
    const d = of(key, { title: " Salt  Road ", fields: { line: "Two sisters,\none lorry.", genre: "Crime and thriller", form: "novel" } }), got = await D.sendWorks("t1" as never, d, (s) => shares.push(s));
    expect(sent.files.map((f) => [f.name, f.type])).toEqual([["material.json", MATERIAL], ...Array.from({ length: 6 }, (_, i) => [`first-${i + 1}.jpg`, "image/jpeg"]), ["cover.jpg", "image/jpeg"]]);
    const m = readMaterial(JSON.parse(await sent.files[0]!.text()));
    expect(m.pieces.map((p) => p.text).join("")).toBe(whole(key));
    expect([m.unit, m.length, m.pieces[0]!.title]).toEqual(["words", countWords(whole(key)), "First page"]);
    expect(m.first).toEqual({ title: "Salt Road", line: "Two sisters, one lorry.", orders: Array.from({ length: 6 }, (_, i) => ({ picture: `first-${i + 1}.jpg`, place: i + 1 })) });
    expect(got).toEqual({ url: "", quick: undefined, subject: { type: "story", title: "Salt Road", files: expect.arrayContaining(["work-1", "cover.jpg-8"]), fields: { form: "novel", line: "Two sisters, one lorry.", genre: "Crime and thriller", words: String(m.length) } } });
    expect([shares.at(-1), shares.every((s, i) => !i || s >= shares[i - 1]!)]).toEqual([1, true]);
    // Pressed again after another trouble, it sends nothing twice. A change is sent.
    await D.sendWorks("t1" as never, d, () => {}); expect(sent.files).toHaveLength(8);
    await D.sendWorks("t1" as never, { ...d, subject: { ...d.subject!, title: "The Yard" } }, () => {}); expect(sent.files).toHaveLength(16);
  });
  test("leaves the first look out without a title and for an ad", async () => {
    const key = await read(book), article = await read(`${line} ${line}`);
    await D.sendWorks("t1" as never, of(key, { title: " " }), () => {});
    expect([sent.files.length, drawn.asked.length, JSON.parse(await sent.files[0]!.text()).first]).toEqual([1, 0, undefined]);
    sent.files.length = 0;
    const d = pickType(blank(), "videoScript"), ad = { ...d, subject: { ...d.subject!, title: "Spring ad", work: article, fields: { form: "ad", line: "x", genre: "Romance" } } };
    const got = await D.sendWorks("t1" as never, ad, () => {});
    expect([sent.files.length, got.subject.fields]).toEqual([1, { form: "ad", words: "30" }]);
    expect(D.costAsked(ad)!.looks).toBe(false);
  });
  test("versions share the form and the genre, and are met among the same others", async () => {
    const a = await read(book), b = await read(`${book} More.`), d = of(a, { fields: { genre: "Romance" } }, { kind: "quick", versions: [{ type: "story", title: "The Yard", text: "", files: [], work: b, fields: { form: "children", genre: "x" } }] });
    const got = await D.sendWorks("t1" as never, d, () => {});
    expect([got.quick, got.versions!.length, got.versions![0]!.title, got.versions![0]!.fields.form, got.versions![0]!.fields.genre]).toEqual([true, 1, "The Yard", "novel", "Romance"]);
    expect(drawn.asked.map((x) => (x[2] as object))).toEqual([{ genre: "Romance", seed: D.seedOf("t1") }, { genre: "Romance", seed: D.seedOf("t1") }]);
  });
  test("a file that didn't arrive is said, and tried again", async () => {
    const d = of(await read(book)); sent.fail = true;
    await expect(D.sendWorks("t1" as never, d, () => {})).rejects.toThrow("The file didn’t arrive.");
    sent.fail = false; expect((await D.sendWorks("t1" as never, d, () => {})).subject.files).toHaveLength(7);
  });
});
test("Test again keeps what was typed and asks for the text", () => {
  expect(D.writingAgain({ type: "story", title: "Salt Road", files: [{ name: "material.json", mime: MATERIAL, size: 1, asset: "a" }], fields: { form: "children", line: "x", words: "900" } })).toEqual({ type: "story", title: "Salt Road", text: "", files: [], fields: { form: "children", line: "x" } });
});
