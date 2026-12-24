// Starting a deck, proposal, one-pager, press release or job post test: every refusal comes before anything is paid, a file is known by its bytes,
// and the one paid call can't stop a start. Nothing here reaches the cloud, Claude, DNS or the internet.
import { quickLimit } from "@/lib/doc-words";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DOCX, isDocument, PPTX, personas, readJob, type OtherJob, type Persona, type Run } from "@climbos/engine";
import { boardOf, SCENE_URL } from "@climbos/scenes";
import { png } from "../../../../packages/scenes/src/pictures.fixture";
import { part, zipOf, type ZipEntry } from "../../../../packages/scenes/src/zip.fixture";

vi.mock("server-only", () => ({}));
vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }));
vi.mock("./cloud", () => ({
  CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } },
  cloud: vi.fn(), env: () => "https://runner.test",
}));
const board = vi.hoisted(() => vi.fn());
vi.mock("./board", () => ({ SECONDS: 27, writtenBoard: board }));
const { DOLLAR } = await import("@climbos/cloud/money");
const { LOW_LIMIT_BOARD, OTHER_BOARD, prepare, prepareAudiences, retest, startAudiences, startTest, subjectOf } = await import("./tests");
const { sheetsIn } = await import("./doc-start");
const { writingCost } = await import("@/lib/ad-limits");
const { costsOf } = await import("@/lib/costs");
const { MIN_LIMIT } = await import("@/lib/subject-lines");
const { cloud, CloudError } = await import("./cloud");

type Input = Parameters<typeof prepare>[1];
type Asked = NonNullable<Input["subject"]>;
type Who = Parameters<typeof prepare>[0];
const NO_DOCS = "This Mac’s climbOS app can’t play document tests yet. Update it, or run the test on climbOS servers.";
const NO_SCREEN_READER = "This Mac’s climbOS app can’t play people who use a screen reader yet. Update it, or run the test on climbOS servers.";
const POINTS = "Give up to three things to remember, each in one line.", BOTH = "Upload the file or paste the text, not both.";
const MODEL = "claude-haiku-5-5", PDF = "application/pdf";
const who = { token: "t", team: "team1" as never };
const start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 5, parallel: 2 }, use: { visitors: MODEL, report: MODEL, prepare: MODEL, situations: MODEL, check: MODEL }, models: false } as unknown as Parameters<typeof prepare>[2];
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);

const uploads = new Map<string, { name: string; mime: string; bytes: Uint8Array }>();
const put = (id: string, bytes: Uint8Array, mime: string, name = id) => { uploads.set(id, { name, mime, bytes }); return id; };
const bytes = (s: string) => new TextEncoder().encode(s);
const pdf = (pages = 3) => bytes(`%PDF-1.7\n1 0 obj <</Type /Pages /Count ${pages}>> endobj\n${"2 0 obj <</Type /Page>> endobj\n".repeat(pages)}`);
const pptx = (slides = 3, more: ZipEntry[] = []) => zipOf([part("[Content_Types].xml"), part("ppt/presentation.xml"), ...Array.from({ length: slides }, (_, i) => part(`ppt/slides/slide${i + 1}.xml`)), ...more]);
const docx = (more: ZipEntry[] = []) => zipOf([part("[Content_Types].xml"), part("word/document.xml"), ...more]);
const OLE = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Array(600).fill(0)]);

const web = vi.fn<(url: string) => Promise<Response>>();
const calls: { name: string; args: Record<string, unknown> }[] = [];
const called = (name: string) => calls.filter((c) => c.name === name);
let ready: { go: boolean; page: string | null }, sets: { id: string; name: string; people: string }[], stored: unknown;

beforeEach(() => {
  calls.length = 0; uploads.clear(); ready = { go: true, page: null }; sets = []; stored = null;
  board.mockReset(); board.mockResolvedValue(null);
  web.mockReset(); web.mockImplementation(async () => { throw new Error("Not asked in tests"); });
  vi.stubGlobal("fetch", async (url: string | URL) => {
    const id = /^https:\/\/files\.invalid\/(.+)$/.exec(String(url))?.[1];
    return id ? new Response(uploads.get(id)!.bytes as BodyInit) : await web(String(url));
  });
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "runs.sets") return sets;
    if (name === "models.ofTeam") return { team: "team1", use: start.use };
    if (name === "assets.info") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u ? [{ id, name: u.name, mime: u.mime, size: u.bytes.byteLength }] : []; });
    if (name === "assets.sources") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u ? [{ id, mime: u.mime, url: `https://files.invalid/${id}` }] : []; });
    if (name === "runs.ready") return ready;
    if (name === "runs.get" && stored) return stored;
    if (name === "runs.keepPage" || name === "runs.release") return null;
    if (name === "runs.create") return { uuid: args.uuid, status: "queued" };
    if (name === "studies.create") return { study: args.uuid, runs: (args.tests as { uuid: string }[]).map((t) => t.uuid) };
    throw new Error(`Not reached in tests: ${name}`);
  }) as never);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const doc = (type: string, subject: Partial<Asked> = {}, more: Record<string, unknown> = {}): Input => ({ url: "https://www.larkfield.example/about", subject: { type, title: "Spring plan", ...subject }, ...more }) as Input;
const deckOf = (file: Uint8Array, mime = PPTX, name = "deck.pptx") => doc("deck", { files: [put("f1", file, mime, name)] });
const TEXT = "Run the front desk of our clinic for four dentists. ".repeat(16).trim();
const job = (fields: Record<string, string> = {}, subject: Partial<Asked> = {}, more: Record<string, unknown> = {}) => doc("jobPost", { title: "Dental receptionist", text: TEXT, fields: { company: "Larkfield Dental", ...fields }, ...subject }, more);
const posts = (n = 7): string => JSON.stringify(Array.from({ length: n }, (_, i): OtherJob => ({ title: `Front desk assistant ${i}`, company: `Pellowick Rooms ${i}`, place: "Leeds", pay: "", where: "site", summary: "", body: `${"People here plan their own work and help each other out when it gets busy. ".repeat(8)}We are number ${i}.` })));
const go = async (input: Input, w: Who = who) => await prepare(w, input, start);
/** Nothing was made, asked of Claude or opened outside. */
const refuses = async (input: Input, said: string, w: Record<string, unknown> = {}) => {
  calls.length = 0; board.mockClear();
  expect(await failure(startTest({ ...who, source: "web", ...w } as never, input, start))).toBe(said);
  expect([called("runs.create"), board.mock.calls, web.mock.calls]).toEqual([[], [], []]);
};
const setupSent = () => (JSON.parse(String(called("runs.create")[0]!.args.body)) as Run).setup;

describe("a deck, a proposal and a one-pager", () => {
  test("start from a file or from text, on the scene, with a seed and the brand", async () => {
    const { setup, host } = await go({ ...deckOf(pptx()), subject: { ...deckOf(pptx()).subject!, fields: { sender: " Larkfield  Dental ", points: "- Open late\n\nNew price" } } });
    expect(setup.subject).toMatchObject({ type: "deck", title: "Spring plan", files: [{ name: "deck.pptx", mime: PPTX, asset: "f1" }], fields: { sender: "Larkfield Dental", brand: "larkfield.example" } });
    expect(setup.subject!.fields.seed).toMatch(/^[0-9a-f]{8}$/);
    expect([setup.url, setup.mode, setup.devices, host, setup.spendLimit]).toEqual([SCENE_URL, "motivation", "mixed", "larkfield.example", 20]);
    for (const [type, mime, file] of [["deck", PDF, pdf()], ["proposal", DOCX, docx()], ["proposal", PDF, pdf()], ["onePager", DOCX, docx()], ["onePager", "image/png", png(800, 1100)]] as const)
      expect((await go(doc(type, { files: [put("f2", file, mime)] }))).setup.subject!.type).toBe(type);
    expect((await go(doc("onePager", { text: "# Open late\nWe are.", fields: { form: "caseStudy" } }))).setup.subject).toMatchObject({ text: "# Open late\nWe are.", files: [], fields: { form: "caseStudy" } });
    expect(board).not.toHaveBeenCalled();
  });
  test("each refusal, in order, and nothing is made", async () => {
    const f = (id = "one") => put(id, pdf(), PDF, `${id}.pdf`);
    await refuses(doc("deck", { text: "Slides" }), "Upload the deck as a PDF or a PowerPoint file.");
    await refuses(doc("deck", { link: "https://larkfield.example/deck.pdf" }), "Upload the deck as a PDF or a PowerPoint file.");
    await refuses(doc("deck", { files: [f()], text: "Slides" }), "A deck is its file. Leave out the text.");
    for (const type of ["proposal", "onePager"]) {
      await refuses(doc(type, { files: [f()], text: "Words" }), BOTH);
      await refuses(doc(type, { text: "\u200b \u200b" }), "Add a file or paste the text.");
      await refuses(doc(type, { files: [f(), f("two")] }), "A document test takes one file.");
      await refuses(doc(type, { text: "Words", link: "https://larkfield.example/a.pdf" }), "A document test can’t open a link. Leave it out.");
    }
    await refuses(doc("proposal", { text: "a ".repeat(50_001) }), "The text is over 100,000 characters.");
    await refuses(doc("onePager", { text: "Words", fields: { form: "poster" } }), "Choose what kind of document it is.");
    await refuses(doc("onePager", { text: "Words", fields: { points: "a\nb\nc\nd" } }), POINTS);
    await refuses(doc("onePager", { text: "Words", fields: { points: "x".repeat(201) } }), POINTS);
    await refuses(doc("proposal", { text: "Words", fields: { board: "[]" } }), "A proposal test can’t use board. Use sender, form, points or seed.");
    await refuses(doc("proposal", { files: ["elsewhere"] }), "One of those files isn’t available. Upload it again.");
  });
  test("shows only its own kinds of file: no video, CSV or email, and no Word file for a deck", async () => {
    const { notShown } = await import("@/lib/test-types");
    for (const [type, mimes] of [["deck", ["video/mp4", "text/csv", "message/rfc822", "text/plain", "image/png", DOCX]], ["proposal", ["video/mp4", "text/csv", "message/rfc822", "image/png", PPTX]], ["onePager", ["video/mp4", "text/csv", "message/rfc822", "text/html", PPTX]]] as const)
      for (const mime of mimes) await refuses(doc(type, { files: [put("x", pdf(), mime)] }), notShown(type));
    expect(called("assets.sources")).toEqual([]);
  });
  test("a file is what its bytes say, whatever it is called", async () => {
    const not = "deck.pptx isn’t a file climbOS can read here. Upload a PDF, or a .pptx saved from PowerPoint, Keynote or Google Slides.";
    await refuses(deckOf(bytes("<html><body>Hello</body></html>")), not);
    await refuses(deckOf(zipOf([part("notes.txt", "hi")])), not);
    await refuses(deckOf(docx()), not);
    await refuses(deckOf(OLE), "deck.pptx is an older PowerPoint or Word file, or it has a password. Save it as .pptx, .docx or PDF without a password.");
    await refuses(deckOf(pptx(2, [part("ppt/vbaProject.bin")])), "deck.pptx contains macros. Save it without them, or export a PDF.");
    await refuses(deckOf(pptx(2, [part("ppt/slides/slide9.xml", "<x/>", { locked: true })])), "deck.pptx has a password. Save it without one, or export a PDF.");
    await refuses(deckOf(pptx(2, [part("ppt/slides/slide9.xml", "<x/>", { size: 4 * 1024 ** 3 - 2 })])), "deck.pptx is too large inside to open safely. Export it as a PDF.");
    await refuses(deckOf(pptx().slice(0, 200)), "deck.pptx is damaged or didn’t upload completely. Save it again, or export a PDF.");
    await refuses(deckOf(pptx(), PDF, "deck.pdf"), "deck.pdf isn’t a PDF climbOS can read.");
    await refuses(doc("onePager", { files: [put("p", bytes("<svg/>"), "image/png", "p.png")] }), "p.png isn’t a picture climbOS can show. Use a PNG, JPEG, WebP or GIF of up to 8,000 pixels a side.");
  });
  test("the answer says when only the first 30 are shown, before anyone visits", async () => {
    const said = async (input: Input) => (await startTest({ ...who, source: "web" }, input, start)).note;
    expect(await said(deckOf(pptx(31)))).toBe("It has 31 slides. People see only the first 30.");
    expect(await said(deckOf(pptx(30)))).toBeUndefined();
    expect(await said(doc("proposal", { text: "word ".repeat(19_000) }))).toMatch(/^It has \d\d pages\. People see only the first 30\.$/);
    expect(await said(doc("proposal", { text: "Short." }))).toBeUndefined();
    expect(await said(doc("proposal", { files: [put("w", docx(), DOCX)] }))).toBe("If it has more than 30 pages, people see only the first 30.");
    expect([sheetsIn(pdf(12), PDF), sheetsIn(pdf(44), PDF), sheetsIn(bytes("%PDF-1.7 <</Type /ObjStm>>"), PDF), sheetsIn(png(9, 9), "image/png")]).toEqual([12, null, null, 1]);
  });
  test("slides their owner hid aren't counted, as nobody is shown them", async () => {
    const slide = (n: number, root: string, over: Partial<ZipEntry> = {}) => part(`ppt/slides/slide${n}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:sld xmlns:a="a" xmlns:p="p" ${root}><p:cSld show="0">${Array.from({ length: 900 }, (_, i) => `<a:t>Van ${(i * 7919) % 9973} left at ${(i * 104729) % 86399}</a:t>`).join("")}</p:cSld></p:sld>`, over);
    const deck = (hidden: number, shown: number) => pptx(0, [...Array.from({ length: shown }, (_, i) => slide(i + 1, 'showMasterSp="0"')), ...Array.from({ length: hidden }, (_, i) => slide(shown + i + 1, i % 2 ? 'show="0"' : 'show="false"'))]);
    const said = async (file: Uint8Array) => (await startTest({ ...who, source: "web" }, deckOf(file), start)).note;
    expect(await said(deck(6, 28))).toBeUndefined();
    expect(await said(deck(6, 34))).toBe("It has 34 slides. People see only the first 30.");
    // Stored without packing, and one whose packed bytes are rubbish, which counts as shown.
    expect(sheetsIn(pptx(0, [slide(1, 'show="0"', { deflate: false }), slide(2, 'show="0"', { deflate: false, method: 8 }), slide(3, 'show="1"')]), PPTX)).toBe(2);
    // One that grows a thousandfold isn't unpacked, so it counts as shown.
    expect(sheetsIn(pptx(0, [part("ppt/slides/slide1.xml", `<p:sld show="0">${" ".repeat(50 * 1024 * 1024)}</p:sld>`)]), PPTX)).toBe(1);
  });
  test("no task, blind when asked, and what the sender hopes for stays out of people's reasons", async () => {
    const input = doc("onePager", { text: "Words", fields: { points: "Open late" } });
    for (const type of ["proposal", "onePager", "jobPost", "pressRelease"]) await refuses(doc(type, { text: "Words" }, { mode: "task", task: "Buy" }), "A document test has no task. Choose blind or motivation.");
    expect((await go({ ...input, mode: "blind" })).setup.mode).toBe("blind");
    const { setup } = await go(input);
    expect([setup.mode, setup.task, setup.situations]).toEqual(["motivation", "", undefined]);
    expect(setup.subject!.fields.points).toBe("Open late");
    expect(JSON.stringify({ ...setup, subject: undefined })).not.toContain("Open late");
  });
});

describe("a job post", () => {
  test("each refusal comes before the paid call, in order", async () => {
    const file = put("j", pdf(), PDF);
    await refuses(job({}, { files: [file] }), "A job post is its text. Leave out files and links.");
    await refuses(job({}, { title: " " }), "Type the job’s title.");
    await refuses(job({}, { title: "Cook", text: "" }), "Paste the job post’s text.");
    await refuses(job({}, { text: "a".repeat(20_001) }), "The text is over 20,000 characters.");
    await refuses(job({ company: "" }), "Type the company’s name.");
    await refuses(job({ where: "moon" }), "Choose one of the listed options.");
    await refuses(job({ hours: "night" }), "Choose one of the listed options.");
    await refuses(job({ wanted: "é".repeat(301) }), "Describe who should apply in 300 characters or fewer.");
    await refuses(job({ boardBy: "written" }), "A job post test can’t use boardBy. Use company, place, pay, where, hours, term, wanted, seed or boardOf.");
    await refuses(job({}, {}, { panel: "p1", confirm: true }), "A panel test uses the panel alone.");
    await refuses(job({}, {}, { mode: "task", task: "Apply" }), "A document test has no task. Choose blind or motivation.");
    await refuses(job({}, {}, { set: "nobody" }), "That group of visitors doesn’t exist.");
    expect(called("runs.ready")).toEqual([]);
  });
  test("asks once for the other posts, after the backend's yes, and keeps them", async () => {
    board.mockImplementation(async () => { expect(called("runs.ready")).toHaveLength(1); return posts(); });
    await startTest({ ...who, source: "web" }, job({ wanted: "Someone calm", term: "receptionist", where: "site" }), start);
    expect(board).toHaveBeenCalledTimes(1);
    expect(board.mock.calls[0]!.slice(1, 4)).toMatchObject([MODEL, { company: "Larkfield Dental", term: "receptionist" }, { company: "Larkfield Dental", host: "larkfield.example" }]);
    const setup = setupSent();
    expect(setup.subject!.fields).toMatchObject({ boardBy: "written", board: posts(), wanted: "Someone calm" });
    expect(boardOf(setup.subject!).written).toBe(true);
    expect(JSON.stringify({ ...setup, subject: undefined })).not.toContain("calm");
    expect(called("runs.keepPage")).toHaveLength(1);
    // What the call can cost comes off the limit first.
    expect(setup.spendLimit).toBe(Math.floor((20 - writingCost("jobPost", { costs: costsOf(start.use) })) * 100) / 100);
    expect(writingCost("jobPost", { costs: costsOf(start.use) })).toBeGreaterThan(writingCost("searchAd", { costs: costsOf(start.use) }));
    expect(writingCost("deck", { costs: costsOf(start.use) })).toBe(0);
  });
  test.each([["nothing", async () => null], ["a failure", async () => { throw new Error("no"); }], ["too few", async () => posts(3)]])("%s from Claude leaves the built-in posts, and it starts", async (_, answer) => {
    board.mockImplementation(answer);
    const { setup } = await go(job());
    expect(setup.subject!.fields).toMatchObject({ boardBy: "bank" });
    expect(setup.subject!.fields).not.toHaveProperty("board");
  });
  test("an answer that never comes is given up on in 27 seconds", async () => {
    vi.useFakeTimers();
    board.mockImplementation(() => new Promise(() => {}));
    const made = go(job());
    await vi.advanceTimersByTimeAsync(27_000);
    expect((await made).setup.subject!.fields.boardBy).toBe("bank");
  });
  test("posts that can't be kept in time don't hold up the start", async () => {
    vi.useFakeTimers();
    board.mockResolvedValue(posts());
    const usual = vi.mocked(cloud).getMockImplementation()!;
    vi.mocked(cloud).mockImplementation((async (name: string, args: never) => (name === "runs.keepPage" ? await new Promise(() => {}) : await usual(name as never, args))) as never);
    const made = startTest({ ...who, source: "web" }, job(), start);
    await vi.advanceTimersByTimeAsync(3000);
    await made;
    expect(setupSent().subject!.fields.boardBy).toBe("written");
  });
  test("a refused start waits for a slow save, so trying again uses the posts it paid for", async () => {
    vi.useFakeTimers();
    board.mockResolvedValue(posts());
    const usual = vi.mocked(cloud).getMockImplementation()!;
    let locked = false, refuse = true;
    vi.mocked(cloud).mockImplementation((async (name: string, args: { page: string }) => {
      if (name === "runs.keepPage") { await new Promise((done) => setTimeout(done, 5000)); ready.page = args.page; return null; }
      if (name === "runs.ready") { if (locked) throw new CloudError("slow_down", "Starting."); locked = true; }
      if (name === "runs.release") locked = false;
      if (name === "runs.create" && refuse) { refuse = false; throw new CloudError("credit", "No credit."); }
      return await usual(name as never, args as never);
    }) as never);
    const start1 = () => startTest({ ...who, source: "web" }, job(), start), first = failure(start1());
    await vi.advanceTimersByTimeAsync(3500);
    expect(await failure(start1())).toBe("Starting.");
    await vi.advanceTimersByTimeAsync(2000);
    expect(await first).toBe("No credit.");
    await start1();
    expect(board).toHaveBeenCalledTimes(1);
    expect(setupSent().subject!.fields.boardBy).toBe("written");
  });
  test("a limit too low for the writing call says that the built-in posts are used, and why", async () => {
    const low = { spendLimit: MIN_LIMIT }, ids = [undefined, "r1"];
    for (const boardOf of ids) {
      const said = (await prepare(who, job(boardOf ? { boardOf } : {}, {}, low), start)).note;
      expect(said).toBe(boardOf ? `${OTHER_BOARD} ${LOW_LIMIT_BOARD}` : LOW_LIMIT_BOARD);
    }
    expect(board).not.toHaveBeenCalled();
    // Posts that are there already need no call, and a chat app never makes one.
    stored = { body: JSON.stringify({ setup: { subject: { type: "jobPost", title: "Clinic receptionist", text: TEXT, files: [], fields: { company: "Larkfield Dental", term: "front desk", board: posts() } } } }) };
    expect((await prepare(who, job({ boardOf: "r1" }, {}, low), start)).note).toBeUndefined();
    expect((await prepare({ ...who, place: "mac", chat: "Claude Desktop", macDocs: true }, job({}, {}, low), start)).note).toBeUndefined();
    expect((await go(job())).note).toBeUndefined();
  });
  test("a chat app's test never asks Claude, and has its whole limit", async () => {
    const { setup } = await go(job(), { ...who, place: "mac", chat: "Claude Desktop", macDocs: true });
    expect(board).not.toHaveBeenCalled();
    expect([setup.subject!.fields.boardBy, setup.spendLimit]).toEqual(["bank", 20]);
  });
  test("the same start tried again uses the posts it paid for, and one that was made asks for none", async () => {
    ready.page = JSON.stringify({ term: readJob({ type: "jobPost", title: "Dental receptionist", files: [], fields: { company: "Larkfield Dental" } }).term, board: posts() });
    await startTest({ ...who, source: "web" }, job(), start);
    expect(setupSent()).toMatchObject({ spendLimit: 20, subject: { fields: { boardBy: "written" } } });
    ready = { go: false, page: null };
    await startTest({ ...who, source: "web" }, job(), start);
    expect(board).not.toHaveBeenCalled();
  });
  test("`boardOf` shows an earlier test's posts again, with its search and places, for free", async () => {
    const before = (fields: Record<string, string>, type = "jobPost") => ({ body: JSON.stringify({ setup: { subject: { type, title: "Clinic receptionist", text: TEXT, files: [], fields: { company: "Larkfield Dental", term: "front desk", seed: "0a1b2c3d", ...fields } } } }) });
    stored = before({ board: posts(), boardBy: "written" });
    const got = await go(job({ boardOf: "r1" }));
    expect(got.setup.subject!.fields).toMatchObject({ term: "front desk", seed: "0a1b2c3d", board: posts(), boardBy: "written" });
    expect(got.setup.subject!.fields).not.toHaveProperty("boardOf");
    expect(got.note).toBeUndefined();
    stored = before({ boardBy: "bank" });
    expect((await go(job({ boardOf: "r1", seed: "ffffffff" }))).setup.subject!.fields).toMatchObject({ term: "front desk", seed: "ffffffff", boardBy: "bank" });
    expect(board).not.toHaveBeenCalled();
    for (const [other, fields] of [[before({}, "deck"), {}], [before({}), { term: "nurse" }], [null, {}]] as const) {
      stored = other;
      expect((await go(job({ boardOf: "r1", ...fields }))).note).toBe(OTHER_BOARD);
    }
    expect(board).toHaveBeenCalledTimes(3);
  });
  test("audiences share one set of posts and one charge", async () => {
    board.mockResolvedValue(posts());
    const ids = (await import("@climbos/engine")).builtIn.slice(0, 2).map((b) => b.id), parts = await prepareAudiences(who, job(), start, ids);
    expect(board).toHaveBeenCalledTimes(1);
    expect(new Set(parts.map((p) => JSON.stringify(p.setup.subject))).size).toBe(1);
    expect(parts[0]!.setup.spendLimit * 2).toBeLessThanOrEqual(20 - writingCost("jobPost", { costs: costsOf(start.use) }));
  });
  test("posts kept from an earlier try give the audiences the whole limit back", async () => {
    const term = readJob({ type: "jobPost", title: "Dental receptionist", files: [], fields: { company: "Larkfield Dental" } }).term;
    const gate = { page: JSON.stringify({ term, board: posts() }), ready: async () => true, keep: async () => {} };
    const ids = (await import("@climbos/engine")).builtIn.slice(0, 2).map((b) => b.id), parts = await prepareAudiences(who, job(), start, ids, gate);
    expect(board).not.toHaveBeenCalled();
    expect(parts.map((p) => [p.setup.spendLimit, p.limit, p.setup.subject!.fields.boardBy])).toEqual(ids.map(() => [10, 10 * DOLLAR, "written"]));
  });
  test("a deck's audiences are each told that only the first 30 are shown", async () => {
    const ids = (await import("@climbos/engine")).builtIn.slice(0, 2).map((b) => b.id), parts = await prepareAudiences(who, deckOf(pptx(31)), start, ids);
    expect(parts.map((p) => p.note)).toEqual(ids.map(() => "It has 31 slides. People see only the first 30."));
  });
});

describe("a press release", () => {
  const release = (subject: Partial<Asked> = {}) => doc("pressRelease", { title: "Larkfield opens late", text: "We open late.", fields: { fromAddress: "news@larkfield.example" }, ...subject });
  test("starts through the email path, from text", async () => {
    expect((await go(release())).setup).toMatchObject({ mode: "motivation", subject: { type: "pressRelease", title: "Larkfield opens late", fields: { fromAddress: "news@larkfield.example", brand: "larkfield.example" } } });
    await refuses(release({ fields: {} }), "Type the address this email is sent from.");
    await refuses(release({ fields: { fromAddress: "news@larkfield" } }), "Type the Sent from address as name@example.com.");
  });
  test("keeps who an .eml is from, and what was typed wins", async () => {
    const eml = put("e", bytes("From: Larkfield News <news@larkfield.example>\r\nTo: a@b.example\r\nSubject: We open late\r\nContent-Type: text/plain\r\n\r\nWe open late."), "message/rfc822", "r.eml");
    const read = async (type: string, fields = {}) => (await subjectOf(who, doc(type, { title: undefined, files: [eml], fields })))!;
    expect(await read("pressRelease")).toMatchObject({ title: "We open late", fields: { fromName: "Larkfield News", fromAddress: "news@larkfield.example" } });
    expect((await read("pressRelease", { fromName: "Press desk" })).fields.fromName).toBe("Press desk");
    expect((await read("coldEmail")).fields).not.toHaveProperty("fromName");
  });
});

describe("where it plays", () => {
  const MAC = { place: "mac" as const }, blind: Persona = { ...personas[0]!, id: "b1", need: "screenReader" };
  const all = () => [deckOf(pptx()), doc("proposal", { text: "Words" }), doc("onePager", { text: "Words" }), job(), doc("pressRelease", { text: "Words", fields: { fromAddress: "a@larkfield.example" } })];
  test("a Mac or a chat app needs the Mac app's word on documents, for a new test, audiences and a chat app", async () => {
    for (const input of all()) {
      expect(isDocument(input.subject!.type)).toBe(true);
      for (const w of [MAC, { ...MAC, chat: "Claude Desktop" }, { ...MAC, macPages: true, macEmails: true, macAds: true, macSocial: true }]) await refuses(input, NO_DOCS, w);
      expect((await go(input, { ...who, ...MAC, macDocs: true })).setup.subject!.type).toBe(input.subject!.type);
      const ids = (await import("@climbos/engine")).builtIn.slice(0, 2).map((b) => b.id);
      expect(await failure(startAudiences({ ...who, ...MAC, chat: "Claude Desktop", source: "web" }, input, start, ids))).toBe(NO_DOCS);
    }
  });
  test("and on people who use a screen reader, in any test", async () => {
    sets = [{ id: "s1", name: "Blind readers", people: JSON.stringify([blind]) }];
    for (const input of [{ url: "https://larkfield.example" } as Input, doc("proposal", { text: "Words" }), job()]) {
      await refuses({ ...input, set: "s1" }, NO_SCREEN_READER, { ...MAC, macDocs: true });
      expect((await go({ ...input, set: "s1" }, { ...who, ...MAC, macDocs: true, macScreenReader: true })).setup.personas[0]!.need).toBe("screenReader");
      expect((await go({ ...input, set: "s1" })).setup.personas).toHaveLength(1);
    }
  });
  test("no document is retested as it was, and a job post is only tested anew", async () => {
    const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run }, finding = example.run.analysis!.findings[0]!.id;
    const said = async (type: string, by: object) => {
      stored = { status: "finished", host: "larkfield.example", place: "mac", limit: DOLLAR, body: JSON.stringify({ ...example.run, setup: { ...example.run.setup, signedIn: false, subject: { type, title: "Plan", files: [], fields: {} } }, visits: [] }), visits: example.run.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) };
      return await failure(retest({ ...who, source: "web" }, "r1", finding, by));
    };
    for (const [type, noun] of [["deck", "deck"], ["proposal", "proposal"], ["onePager", "one-pager"], ["pressRelease", "press release"]]) expect(await said(type!, { macDocs: true })).toBe(`This would test the old ${noun} again, so change it and start a new test of the new version.`);
    expect(await said("jobPost", { macDocs: true })).toBe("A job post’s findings are checked with a new test.");
  });
  test("the assistant and a chat app's job carry both on, with a document's fields", async () => {
    const { startInputOf, startWho } = await import("./assistant"), { readInput } = await import("./chat-jobs"), both = { macDocs: true, macScreenReader: true };
    expect(startWho({ token: "t", team: "team1", chat: "Claude Desktop", ...both } as never)).toMatchObject(both);
    expect(readInput({ kind: "assistant", chat: "c1", page: "/app", ...both })).toMatchObject(both);
    expect(readInput({ kind: "assistant", chat: "c1", page: "/app" })).not.toHaveProperty("macDocs");
    const asked = startInputOf({ website: "larkfield.example", mode: "motivation", subject: { type: "jobPost", title: "Cook", text: "Cook lunch. ".repeat(9), company: "Larkfield", where: "site", search: "chef", wanted: "Calm" } });
    expect((await go(asked)).setup.subject!.fields).toMatchObject({ company: "Larkfield", where: "site", term: "chef", wanted: "Calm" });
    // A new version among an earlier test's other posts.
    expect(startInputOf({ website: "larkfield.example", mode: "motivation", subject: { type: "jobPost", title: "Cook", text: "Cook lunch.", company: "Larkfield", same_posts_as: "r1" } }).subject!.fields).toEqual({ company: "Larkfield", boardOf: "r1" });
  });
  test("a quick deck or proposal asks at 1,200 credits, other quick checks at 600, and never above the team's own limit", async () => {
    const text = "Plan the move. ".repeat(20), quick = (subject: object, from = start) => prepare(who, { url: "larkfield.example", mode: "motivation", quick: true, subject } as Input, from).then((p) => p.setup.spendLimit);
    const low = { ...start, defaults: { ...start.defaults, spendLimit: 3 * DOLLAR } };
    expect(await quick({ type: "proposal", title: "Plan", text })).toBe(12);
    expect(await quick({ type: "page", title: "News", text })).toBe(6);
    expect(await quick({ type: "proposal", title: "Plan", text }, low)).toBe(3);
    expect([quickLimit("deck"), quickLimit("onePager"), quickLimit()]).toEqual([12, 6, 6]);
    const { summary } = await import("./assistant"), w = { token: "t", team: "team1", signal: new AbortController().signal } as never;
    vi.mocked(cloud).mockImplementation((async (name: string) => (name === "teams.get" ? start : [])) as never);
    const card = async (type: string) => await summary(w, "start_test", { website: "larkfield.example", mode: "motivation", quick: true, subject: { type, title: "Plan", text: "Short." } });
    expect(await card("proposal")).toContain("it stops at 1,200 credits"); expect(await card("pressRelease")).toContain("it stops at 600 credits");
  });
  test("the assistant's card says before the yes that the end isn't shown, and counts the writing", async () => {
    const { summary } = await import("./assistant"), w = { token: "t", team: "team1", signal: new AbortController().signal } as never;
    vi.mocked(cloud).mockImplementation((async (name: string) => (name === "teams.get" ? { ...start, use: { ...start.use, prepare: "claude-opus-5-6" } } : [])) as never);
    const card = async (subject: object) => await summary(w, "start_test", { website: "larkfield.example", mode: "motivation", subject });
    expect(await card({ type: "proposal", title: "Plan", text: "word ".repeat(19_000) })).toMatch(/It has \d\d pages\. People see only the first 30\.$/);
    expect(await card({ type: "proposal", title: "Plan", text: "Short." })).toMatch(/it stops at 2,000 credits\.$/);
    const cost = (s: string) => Number(/About ([\d,]+) credit/.exec(s)![1]!.replace(",", ""));
    expect(cost(await card({ type: "jobPost", title: "Cook", text: "Cook." }))).toBeGreaterThan(cost(await card({ type: "pressRelease", title: "Cook", text: "Cook." })));
  });
  test("the assistant's card never says more at most than the limit, and says when it is likely to pause", async () => {
    const { summary } = await import("./assistant"), { jobs } = await import("@climbos/engine"), w = { token: "t", team: "team1", signal: new AbortController().signal } as never;
    const use = Object.fromEntries(jobs.map((j) => [j.id, "claude-opus-5-5"])) as never, PAUSES = "With this limit it is likely to pause and ask before it is done.";
    vi.mocked(cloud).mockImplementation((async (name: string) => (name === "teams.get" ? { ...start, use } : [])) as never);
    const card = async (credits_limit: number, more = {}) => await summary(w, "start_test", { website: "larkfield.example", mode: "blind", visitors: 20, credits_limit, ...more });
    const cost = (s: string) => Number(/About ([\d,]+) credit/.exec(s)![1]!.replace(",", "")), most = (s: string) => Number(/([\d,]+) credits at most/.exec(s)?.[1]!.replace(",", "") ?? NaN);
    const free = await card(50_000), likely = cost(free);
    expect(most(free)).toBeGreaterThan(likely);
    expect(free).not.toContain(PAUSES);
    const between = await card(likely + 60);
    expect(most(between)).toBe(likely + 60);
    expect(between).not.toContain(PAUSES);
    const low = await card(100);
    expect(low).toContain(PAUSES);
    expect(low).not.toContain("at most");
    // Each of two websites has the limit to itself.
    expect(await card(100, { compare_with: "acme.example" })).toContain("it stops at 100 credits for each website, 200 credits in all.");
    // Rounded to 50, an amount could read as one above the limit. A limit past what a start takes is shown as the one it gets.
    const near = likely + 63, card2 = await card(near), said = near.toLocaleString("en-US");
    expect(card2).toContain(`${said} credits at most; it stops at ${said} credits.`);
    expect(await card(90_000)).toContain("it stops at 50,000 credits.");
    const pair = await card(likely + 60, { compare_with: "acme.example" }), all = Number(/, ([\d,]+) credits in all/.exec(pair)![1]!.replace(",", ""));
    expect(most(pair)).toBeLessThanOrEqual(all);
  });
  test("the assistant's card and each side's share follow how long a visit of the kind is", async () => {
    const { summary } = await import("./assistant"), { sideCost } = await import("./tests"), { jobs } = await import("@climbos/engine"), { siteCost } = await import("@/lib/more-cost"), { rounded } = await import("@/lib/format"), w = { token: "t", team: "team1", signal: new AbortController().signal } as never;
    const use = Object.fromEntries(jobs.map((j) => [j.id, "claude-opus-5-5"])) as never;
    vi.mocked(cloud).mockImplementation((async (name: string) => (name === "teams.get" ? { ...start, use } : [])) as never);
    const cost = async (subject?: object) => Number(/About ([\d,]+) credit/.exec(await summary(w, "start_test", { website: "larkfield.example", mode: "motivation", visitors: 7, ...(subject ? { subject } : {}) }))![1]!.replace(",", ""));
    const [site, deck, one] = [await cost(), await cost({ type: "deck", title: "Plan" }), await cost({ type: "onePager", title: "Plan", text: "Plan." })];
    expect(site).toBe(rounded(siteCost(costsOf(use), 7)));
    expect(deck).toBe(rounded(siteCost(costsOf(use), 7, { steps: 40 })));
    expect(one).toBeLessThan(site);
    expect(sideCost({ use, pays: "credit" }, 7, { subject: { type: "deck" } })).toBe(siteCost(costsOf(use), 7, { steps: 40 }));
    expect(sideCost({ use, pays: "key" }, 7, {})).toBe(siteCost(costsOf(use), 7));
  });
});

test("a link to a Word or PowerPoint file is refused for a Page test before it is opened", async () => {
  const shown = "A Page test can show PDFs, pictures and pasted text. Upload one of those instead.";
  for (const link of ["https://larkfield.example/plan.docx", "larkfield.example/a%20b.PPTX?dl=1", "https://larkfield.example/old.doc"]) await refuses(doc("page", { link }), shown);
});
test("the backend's refusal is told as it is, and nothing was asked of Claude", async () => {
  vi.mocked(cloud).mockImplementation((async (name: string) => { if (name === "runs.ready") throw new CloudError("no_credit", "The team has no credit."); return []; }) as never);
  expect(await failure(startTest({ ...who, source: "web" }, job(), start))).toBe("The team has no credit.");
  expect(board).not.toHaveBeenCalled();
});
