// Starting the types of phase 6: every refusal comes before anything is paid, support text with personal details is never kept, the one paid call can't stop a start
// and is never paid twice, and what the price shows follows the test. Nothing here reaches the cloud, Claude, DNS or the internet.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { estimate, estimateText, KINDS, MORE, personas, piecesOf, readExchanges, readSeries, type OtherItem, type Persona, type Run, type Subject, likelyVisit } from "@climbos/engine";
import { SCENE_URL, shelfOf } from "@climbos/scenes";
import { png } from "../../../../packages/scenes/src/pictures.fixture";
import { mp4 } from "../../../../packages/scenes/src/video.fixture";

vi.mock("server-only", () => ({}));
vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }));
vi.mock("./cloud", () => ({
  CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } },
  cloud: vi.fn(), env: () => "https://runner.test", site: () => "https://climbos.test",
}));
const shelf = vi.hoisted(() => vi.fn());
vi.mock("./shelf", () => ({ SECONDS: 27, writtenShelf: shelf }));
const { DOLLAR, inCredit } = await import("@climbos/cloud/money");
const { LOW_LIMIT_SHELF, OTHER_SHELF, prepare, prepareAudiences, retest, startTest, subjectVersions } = await import("./tests");
const { writingCost } = await import("@/lib/ad-limits");
const { siteCost, testCost } = await import("@/lib/more-cost"), { costsOf } = await import("@/lib/costs");
const { NO_MORE, NOT_IN_CHAT } = await import("@/lib/more-words");
const { NO_SUPPORT_HERE, run, startInputOf, summary } = await import("./assistant");
const { readInput } = await import("./chat-jobs");
const { custom } = await import("./actions");
const { cloud, CloudError } = await import("./cloud");

type Input = Parameters<typeof prepare>[1];
type Asked = NonNullable<Input["subject"]>;
const MODEL = "claude-haiku-5-5", NEED_PICTURES = "Upload the icon and at least one screenshot.", RULES = "Give up to 10 rules, each in one line.";
const who = { token: "t", team: "team1" as never }, MAC = { place: "mac" as const }, CHAT = { place: "mac" as const, chat: "Claude Desktop", macMore: true };
const use = { visitors: MODEL, report: MODEL, prepare: MODEL, situations: MODEL, check: MODEL } as never;
const start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 5, parallel: 2 }, use, models: false } as unknown as Parameters<typeof prepare>[2];
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);
const uploads = new Map<string, { name: string; mime: string; bytes: Uint8Array }>();
const bytes = (s: string) => new TextEncoder().encode(s);
const put = (id: string, b: Uint8Array = png(300, 300), mime = "image/png", name = `${id}.png`) => { uploads.set(id, { name, mime, bytes: b }); return id; };
const web = vi.fn<(url: string) => Promise<Response>>();
const calls: { name: string; args: Record<string, unknown> }[] = [];
const called = (name: string) => calls.filter((c) => c.name === name);
let ready: { go: boolean; page: string | null }, sets: { id: string; name: string; people: string }[], stored: unknown, create: () => void, pays: string;

beforeEach(() => {
  calls.length = 0; uploads.clear(); ready = { go: true, page: null }; sets = []; stored = null; create = () => {}; pays = "credit";
  shelf.mockReset(); shelf.mockResolvedValue(null);
  web.mockReset(); web.mockImplementation(async () => { throw new Error("Not asked in tests"); });
  vi.stubGlobal("fetch", async (url: string | URL) => {
    const id = /^https:\/\/files\.invalid\/(.+)$/.exec(String(url))?.[1];
    return id ? new Response(uploads.get(id)!.bytes as BodyInit) : await web(String(url));
  });
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "runs.sets") return sets;
    if (name === "teams.get") return { ...start, role: "member", pays };
    if (name === "models.ofTeam") return { team: "team1", use };
    if (name === "assets.info") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u ? [{ id, name: u.name, mime: u.mime, size: u.bytes.byteLength }] : []; });
    if (name === "assets.sources") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u ? [{ id, mime: u.mime, url: `https://files.invalid/${id}` }] : []; });
    if (name === "assets.uploadUrl") return "https://upload.invalid/";
    if (name === "assets.add") return `kept-${called("assets.add").length}`;
    if (name === "runs.ready") return ready;
    if (name === "runs.get" && stored) return stored;
    if (name === "runs.keepPage" || name === "runs.release") return null;
    if (name === "runs.create") { create(); return { uuid: args.uuid, status: "queued" }; }
    throw new Error(`Not reached in tests: ${name}`);
  }) as never);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const of = (type: string, subject: Partial<Asked> = {}, more: Record<string, unknown> = {}): Input => ({ url: "https://www.larkfield.example/about", subject: { type, ...subject }, ...more }) as Input;
const pictures = (n: number) => Array.from({ length: n }, (_, i) => put(`p${i}`));
const listing = (subject: Partial<Asked> = {}, more: Record<string, unknown> = {}) => of("appListing", { title: "Larkfield: Meals", text: "Plan a week of meals.", files: pictures(3), fields: { maker: "Larkfield Labs", category: "Food", term: "meal planner" }, ...subject }, more);
const video = (subject: Partial<Asked> = {}, more: Record<string, unknown> = {}) => of("youtube", { title: "Five dinners in an hour", files: [put("thumb", png(1280, 720))], fields: { channel: "Larkfield Kitchen", topic: "quick home cooking" }, ...subject }, more);
const answer = (subject: Partial<Asked> = {}, more: Record<string, unknown> = {}) => of("aiAnswer", { title: "Larkfield", fields: { category: "meal planning apps", rivals: "Pellowick\nTarnside" }, ...subject }, more);
const PIECES = "=== Home page ===\nWe plan your week.\n=== Welcome email ===\nHello and welcome.";
const voice = (subject: Partial<Asked> = {}, more: Record<string, unknown> = {}) => of("brandVoice", { text: PIECES, fields: { company: "Larkfield" }, ...subject }, more);
const exchange = (n: number, asked = "My box came late. What now?", reply = "We are sorry. A new box is on its way.") => `=== Exchange ${n} ===\n${asked}\n--- reply ---\n${reply}`;
const support = (n = 1, subject: Partial<Asked> = {}, more: Record<string, unknown> = {}) => of("support", { text: Array.from({ length: n }, (_, i) => exchange(i + 1)).join("\n"), fields: { company: "Larkfield" }, ...subject }, { count: 15, ...more });
const eml = (n: number, over: { subject?: string; from?: string; html?: string } = {}) => put(`e${n}`, bytes(`From: ${over.from ?? "Mia <mia@larkfield.example>"}\r\nTo: you@example.com\r\nSubject: ${over.subject ?? `Day ${n}`}\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${over.html ?? `<p>Letter ${n}</p>`}`), "message/rfc822", `mail-${n}.eml`);
const sequence = (n = 5, subject: Partial<Asked> = {}, more: Record<string, unknown> = {}) => of("sequence", { title: "Welcome", ...subject, files: subject.files ?? Array.from({ length: n }, (_, i) => eml(i + 1)) }, more);
const items = (n = 7) => JSON.stringify(Array.from({ length: n }, (_, i): OtherItem => ({ title: `Supper Slate ${i}`, by: `Pellowick Rooms ${i}`, line: "Dinner, sorted", category: "Food", body: "Choose dinners for the week and get one list to shop from. ".repeat(3).trim(), draw: "bowl", tone: 0 })));

const go = async (input: Input, w: object = {}) => await prepare({ ...who, ...w } as never, input, start);
const begin = async (input: Input, w: object = {}, s = start) => await startTest({ ...who, source: "web", ...w } as never, input, s);
const sent = () => (JSON.parse(String(called("runs.create")[0]!.args.body)) as Run).setup;
/** Nothing was made, kept, asked of Claude or opened outside. */
const refuses = async (input: Input, said: string, w: object = {}) => {
  calls.length = 0; shelf.mockClear();
  expect(await failure(begin(input, w))).toBe(said);
  expect([called("runs.ready"), called("runs.create"), called("assets.add"), shelf.mock.calls, web.mock.calls]).toEqual([[], [], [], [], []]);
};

describe("an app listing", () => {
  test("starts on the shelf with its pictures measured, its icon named and the others kept", async () => {
    shelf.mockResolvedValue(items());
    await begin(listing({ fields: { maker: " Larkfield  Labs ", category: "Food", term: "meal planner", price: "$2.99", icon: "p1" } }));
    const setup = sent();
    expect([setup.url, setup.mode]).toEqual([SCENE_URL, "motivation"]);
    expect(setup.subject).toMatchObject({ type: "appListing", title: "Larkfield: Meals", text: "Plan a week of meals.", fields: { maker: "Larkfield Labs", icon: "p1.png", sizes: "300x300,300x300,300x300", brand: "larkfield.example", shelf: items(), shelfBy: "written" } });
    expect(shelfOf(setup.subject!).written).toBe(true);
    expect((await go(listing())).setup.subject!.fields.icon).toBe("p0.png");
  });
  test("each refusal, in order", async () => {
    await refuses(listing({ title: " ", text: "", files: [] }), "Type the app’s name.");
    await refuses(listing({ text: "\u200b", files: [] }), "Paste the description.");
    await refuses(listing({ text: "é".repeat(4001), files: [] }), "The description is over 4,000 characters.");
    await refuses(listing({ files: [] }), NEED_PICTURES);
    await refuses(listing({ files: pictures(1) }), NEED_PICTURES);
    await refuses(listing({ files: pictures(10) }), "A listing takes one icon and up to 8 screenshots.");
    await refuses(listing({ files: [put("a"), put("clip", mp4(12), "video/mp4", "clip.mp4")] }), "An app listing test can show pictures (PNG, JPEG, WebP or GIF). Upload one of those instead.");
    await refuses(listing({ files: [put("a"), put("b", bytes("not a picture"))] }), "b.png isn’t a picture climbOS can show. Use a PNG, JPEG, WebP or GIF of up to 8,000 pixels a side.");
    await refuses(listing({ files: [put("a", bytes("<svg/>")), put("b")] }), "a.png isn’t a picture climbOS can show. Use a PNG, JPEG, WebP or GIF of up to 8,000 pixels a side.");
    await refuses(listing({ fields: { icon: "other.png" } }), "icon: name one of the uploaded pictures.");
    await refuses(listing({ fields: { shelf: "[]" } }), "An app listing test can’t use shelf. Use subtitle, maker, category, price, term, icon, seed or shelfOf.");
    await refuses(listing({}, { mode: "task", task: "Get it" }), "This test has no task. Choose blind or motivation.");
  });
  test("one paid call, after every check, with nothing of the listing's own but what the writer needs", async () => {
    await begin(listing());
    expect(shelf).toHaveBeenCalledTimes(1);
    expect(shelf.mock.calls[0]!.slice(1, 5)).toEqual([MODEL, "apps", { term: "meal planner", hasSubtitle: false, hasPrice: false }, { title: "Larkfield: Meals", by: "Larkfield Labs" }]);
    expect(sent().subject!.fields).toMatchObject({ shelfBy: "bank" });
    expect(sent().subject!.fields).not.toHaveProperty("shelf");
  });
  test("what was paid for is kept before the test is made, and a retry never pays again", async () => {
    shelf.mockResolvedValue(items());
    create = () => { throw new CloudError("offline", "No answer"); };
    expect(await failure(begin(listing()))).toBe("No answer");
    const order = calls.map((c) => c.name).filter((n) => ["runs.ready", "runs.keepPage", "runs.create"].includes(n));
    expect(order).toEqual(["runs.ready", "runs.keepPage", "runs.create", "runs.create"]);
    ready = { go: true, page: String(called("runs.keepPage")[0]!.args.page) }; create = () => {}; calls.length = 0;
    await begin(listing());
    expect(shelf).toHaveBeenCalledTimes(1);
    expect(sent().subject!.fields).toMatchObject({ shelf: items(), shelfBy: "written" });
    // One that came back but doesn't fit was paid for all the same, so a retry uses the built-in ones instead of paying again.
    shelf.mockResolvedValue(items(2)); ready = { go: true, page: null }; calls.length = 0;
    await begin(listing({ title: "Larkfield Two" }));
    expect([shelf.mock.calls.length, called("runs.keepPage").length, sent().subject!.fields.shelfBy]).toEqual([2, 1, "bank"]);
    ready = { go: true, page: String(called("runs.keepPage")[0]!.args.page) }; calls.length = 0;
    await begin(listing({ title: "Larkfield Two" }));
    expect([shelf.mock.calls.length, sent().subject!.fields.shelfBy]).toEqual([2, "bank"]);
    shelf.mockResolvedValue(items());
    // Kept for another search, so it isn't this test's.
    await begin(listing({ fields: { term: "budget" } }));
    expect(shelf).toHaveBeenCalledTimes(3);
    // The test is there already: nothing is written for it.
    ready = { go: false, page: null };
    await begin(listing());
    expect(shelf).toHaveBeenCalledTimes(3);
    // The backend is told what it takes to play it, so it can say no before anything is paid.
    expect(called("runs.ready").every((c) => JSON.stringify(c.args.needs) === '["appListing"]')).toBe(true);
  });
  test("one that never answers, or fails, leaves the built-in ones within 27 seconds", async () => {
    vi.useFakeTimers();
    shelf.mockImplementation(() => new Promise(() => {}));
    const made = begin(listing());
    await vi.advanceTimersByTimeAsync(27_100);
    await made;
    expect(sent().subject!.fields.shelfBy).toBe("bank");
    calls.length = 0; shelf.mockRejectedValue(new Error("Broken"));
    await begin(listing());
    expect(sent().subject!.fields.shelfBy).toBe("bank");
  });
  test("a chat app never pays, and a low limit writes nothing and says so", async () => {
    const { setup } = await go(listing(), CHAT);
    expect([setup.subject!.fields.shelfBy, setup.spendLimit]).toEqual(["bank", 20]);
    const low = await go(listing({}, { spendLimit: 0.1 }));
    expect([low.setup.subject!.fields.shelfBy, low.note, low.setup.spendLimit]).toEqual(["bank", LOW_LIMIT_SHELF, 0.1]);
    expect(shelf).not.toHaveBeenCalled();
    // What the call can cost comes off the limit first, and comes back when nothing was asked.
    shelf.mockResolvedValue(items());
    expect(writingCost("appListing", { costs: costsOf(start.use) })).toBeGreaterThan(0);
    expect((await go(listing({}, { spendLimit: 5 }))).setup.spendLimit).toBeLessThan(5);
  });
  test("shown again among an earlier test's others, for the same search", async () => {
    const before: Subject = { type: "appListing", title: "Old", files: [], fields: { term: "meal planner", seed: "0a1b2c3d", shelf: items() } };
    stored = { body: JSON.stringify({ setup: { subject: before } }), visits: [] };
    const again = await go(listing({ fields: { shelfOf: "r1" } }));
    expect(again.setup.subject!.fields).toMatchObject({ term: "meal planner", seed: "0a1b2c3d", shelf: items(), shelfBy: "written" });
    expect(again.setup.subject!.fields).not.toHaveProperty("shelfOf");
    expect(shelf).not.toHaveBeenCalled();
    expect((await go(listing({ fields: { shelfOf: "r1", term: "budget" } }))).note).toBe(OTHER_SHELF);
  });
  test("up to three versions share the people, the seed, the search and the others", async () => {
    shelf.mockResolvedValue(items());
    const { subject } = listing(), other = { ...subject!, title: "Larkfield: Dinners", fields: { maker: "Larkfield Labs" } };
    await begin(listing({}, { versions: [other, { ...other, text: "Another." }] }));
    const args = called("runs.create")[0]!.args as { body: string; other: { body: string; relation: string }; more: { body: string }[] };
    const all = [args.body, args.other.body, args.more[0]!.body].map((b) => (JSON.parse(b) as Run).setup);
    expect(args.other.relation).toBe("versions");
    for (const k of ["seed", "shelf", "term"]) expect(new Set(all.map((s) => s.subject!.fields[k])).size).toBe(1);
    expect(all[1]!.personas).toEqual(all[0]!.personas);
    expect(shelf).toHaveBeenCalledTimes(1);
    await refuses(listing({}, { versions: [subject] }), "Versions A and B are the same. Change one of them.");
  });
});

describe("a video", () => {
  test("starts with its thumbnail first and its length measured", async () => {
    const files = [put("clip", mp4(12), "video/mp4", "clip.mp4"), put("thumb", png(1280, 720))];
    const { setup } = await go(video({ files }));
    expect(setup.subject!.files.map((f) => f.asset)).toEqual(["thumb", "clip"]);
    expect(Number(setup.subject!.fields.seconds)).toBeGreaterThan(0);
    expect([setup.mode, setup.subject!.fields.shelfBy]).toEqual(["motivation", "bank"]);
  });
  test("each refusal, in order", async () => {
    const clip = (n: string) => put(n, mp4(12), "video/mp4", `${n}.mp4`), BOTH = "A video test takes one thumbnail and one video.";
    await refuses(video({ title: "", files: [] }), "Type the video’s title.");
    await refuses(video({ files: [] }), "Upload the thumbnail.");
    await refuses(video({ files: [clip("a")] }), "Upload the thumbnail.");
    await refuses(video({ files: [put("a"), put("b")] }), BOTH);
    await refuses(video({ files: [put("a"), clip("b"), clip("c")] }), BOTH);
    await refuses(video({ files: [put("a"), put("b", bytes("%PDF"), "application/pdf", "b.pdf")] }), "A video test can show one picture and one MP4 or MOV video. Upload one of those instead.");
    await refuses(video({ files: [put("a", bytes("grey"))] }), "a.png isn’t a picture climbOS can show. Use a PNG, JPEG, WebP or GIF of up to 8,000 pixels a side.");
    await refuses(video({ files: [put("a"), put("b", bytes("nothing"), "video/mp4", "b.mp4")] }), "b.mp4 couldn’t be read as a video. Use an MP4 or MOV. If it is one, export it again from a video app and upload the new file.");
  });
});

describe("an AI answer", () => {
  test("ten people start for a reason, with the brand, its site and rivals", async () => {
    await begin(answer({}, { count: 10, mode: "blind" }));
    expect(sent()).toMatchObject({ mode: "motivation", subject: { title: "Larkfield", files: [], fields: { category: "meal planning apps", rivals: "Pellowick\nTarnside", host: "larkfield.example" } } });
    expect(sent().personas).toHaveLength(10);
  });
  test("each refusal, in order", async () => {
    const CATEGORY = "Say what people would ask about, such as “project management software for small teams”.", MANY = "An AI answer test takes up to 10 people, because each question is a paid search.";
    await refuses(answer({ title: "", fields: {} }), "Type your brand’s name.");
    await refuses(answer({ fields: {} }), CATEGORY);
    await refuses(answer({ fields: { category: "x".repeat(121) } }), CATEGORY);
    await refuses(answer({ fields: { category: "apps", rivals: "a\nb\nc\nd\ne\nf" } }, { count: 11 }), "Name up to 5 competitors.");
    await refuses(answer({}, { count: 11 }), MANY);
    await refuses(answer({}, { count: 8, confirm: true }), MANY);
    await refuses(answer(), NOT_IN_CHAT, CHAT);
    await refuses(answer(), NOT_IN_CHAT, { ...CHAT, macMore: false });
    expect(await failure(prepareAudiences(who, answer({}, { count: 11 }), start, ["built-in", "us-professionals"]))).toBe(MANY);
  });
});

describe("a brand's voice", () => {
  test("keeps the pieces as they were typed, and the rules only in the subject", async () => {
    const { setup } = await go(voice({ fields: { company: "Larkfield", rules: "- Say you, never customers", never: "synergy" } }, { mode: "blind" }));
    expect(piecesOf(setup.subject!.text!)).toEqual([{ title: "Home page", text: "We plan your week." }, { title: "Welcome email", text: "Hello and welcome." }]);
    expect(setup.subject).toMatchObject({ title: "Larkfield", fields: { rules: "Say you, never customers", never: "synergy" } });
    const { subject: _, ...rest } = setup;
    expect(JSON.stringify(rest)).not.toMatch(/synergy|never customers/);
    expect([setup.mode, setup.situations]).toEqual(["blind", undefined]);
  });
  test("each refusal, in order", async () => {
    const piece = (n: number, text = "Words.") => `=== Piece ${n} ===\n${text}`;
    await refuses(voice({ text: "One piece only" }), "Add at least two pieces.");
    await refuses(voice({ text: `${PIECES.split("\n===")[0]}\n=== Empty ===\n\u200b` }), "Add at least two pieces.");
    await refuses(voice({ text: Array.from({ length: 9 }, (_, i) => piece(i)).join("\n") }), "A voice test takes up to 8 pieces.");
    await refuses(voice({ text: `${piece(1)}\n=== Terms ===\n${"a".repeat(6001)}` }), "“Terms” is over 6,000 characters. Paste a shorter part.");
    await refuses(voice({ fields: { rules: "Be kind\n".repeat(11) } }), RULES);
    await refuses(voice({ fields: { rules: "r".repeat(201) } }), RULES);
    await refuses(voice({ fields: { never: Array.from({ length: 31 }, (_, i) => `word${i}`).join("\n") } }), "Give up to 30 words to avoid.");
  });
});

describe("support replies", () => {
  test("start blind, whatever was asked, with every exchange whole", async () => {
    await begin(support(2, {}, { mode: "motivation", count: 6 }));
    expect(sent()).toMatchObject({ mode: "blind", subject: { title: "Larkfield", fields: { from: "person" } } });
    expect(readExchanges(sent().subject!.text!)).toEqual({ exchanges: Array(2).fill({ asked: "My box came late. What now?", reply: "We are sorry. A new box is on its way." }), broken: [] });
  });
  test("each refusal, in order", async () => {
    await refuses(support(1, { text: "Hello?" }), "Add at least one exchange: what the customer wrote and the reply.");
    await refuses(support(6), "A support test takes up to 5 exchanges.");
    await refuses(support(1, { text: `${exchange(1)}\n=== Exchange 2 ===\nWhere is my box?` }), "Exchange 2 is missing the reply.");
    await refuses(support(1, { text: exchange(1, "a ".repeat(2100)) }), "Exchange 1 is over 4,000 characters. Paste a shorter part.");
    await refuses(support(3, {}, { count: 8 }), "With 3 exchanges you need at least 9 people, so each reply is read by three.");
    await refuses(support(2, {}, { quick: true, count: undefined }), "With 2 exchanges you need at least 6 people, so each reply is read by three.");
    await refuses(support(1, { fields: { rules: "Be kind\n".repeat(11) } }), RULES);
  });
  test("personal details are refused in plain words, never quoted, stored or logged", async () => {
    const logs = (["log", "warn", "error", "info"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    const input = support(2, { text: `${exchange(1)}\n${exchange(2, "Write to ada@pellowick.example or call +44 20 7946 0958.")}` });
    await refuses(input, "Exchange 2 still has personal details in it. Take these out first: 1 email address, 1 phone number.");
    await refuses(support(1, { text: exchange(1, "Where is it?", "Sent to ada@pellowick.example.") }), "Exchange 1 still has personal details in it. Take these out first: 1 email address.");
    expect(JSON.stringify([calls, logs.map((l) => l.mock.calls)])).not.toContain("pellowick");
  });
  test("so are those in its title, company name, rules and words to avoid", async () => {
    const left = (where: string) => `${where} still has personal details in it. Take these out first: 1 email address.`, mail = "sarah@pellowick.example";
    await refuses(support(1, { title: `Replies to ${mail}` }), left("The title"));
    await refuses(support(1, { fields: { company: `Larkfield ${mail}` } }), left("The company name"));
    await refuses(support(1, { fields: { company: "Larkfield", rules: `Be kind\nWrite to ${mail}` } }), left("Rule 2"));
    await refuses(support(1, { fields: { company: "Larkfield", never: `ASAP\n${mail}` } }), left("Word 2 of the ones you never use"));
    await refuses(support(1, { title: "Card 4242 4242 4242 4242" }), "The title still has personal details in it. Take these out first: 1 card number.");
    await refuses(support(1, { title: "Order #48213-22" }), "The title still has personal details in it. Take these out first: 1 other number.");
    expect(await failure(begin(support(1, { title: "Refund Policy", fields: { company: "Larkfield", rules: "We say you, never customers.", never: "unfortunately\nASAP" } })))).toBeNull();
  });
  test("a finding is checked with a new test, since each customer reads another reply", async () => {
    const { setup } = await go(support(2));
    stored = { status: "finished", place: "cloud", host: "larkfield.example", limit: DOLLAR, body: JSON.stringify({ id: "r1", setup, visits: [], analysis: { findings: [{ id: "F1", title: "Cold", visitors: [] }] } }), visits: [] };
    expect(await failure(retest({ ...who, source: "web" }, "r1", "F1"))).toBe("A support reply’s findings are checked with a new test.");
  });
});

describe("emails", () => {
  test("a sequence of five starts with its five files, days and inbox", async () => {
    await begin(sequence(5, { fields: { gaps: "0, 1,3,3,10", inbox: "work" } }, { mode: "blind" }));
    const { subject, mode } = sent();
    expect(subject!.files.map((f) => f.name)).toEqual([1, 2, 3, 4, 5].map((n) => `mail-${n}.eml`));
    expect([readSeries(subject!).gaps, subject!.fields.inbox, subject!.fields.brand, mode]).toEqual([[0, 1, 3, 3, 10], "work", "larkfield.example", "blind"]);
    expect((await go(sequence(3, { title: "" }))).setup.subject).toMatchObject({ title: "Day 1", fields: { gaps: "0,2,4", inbox: "personal" } });
  });
  test("each refusal, in order", async () => {
    const COUNT = "A sequence has 3 to 7 emails.";
    await refuses(sequence(2), COUNT);
    await refuses(sequence(8), COUNT);
    await refuses(sequence(3, { fields: { inbox: "home" } }), "inbox: use personal or work.");
    for (const gaps of ["0,2", "1,2,3", "0,4,2", "0,x,2"]) await refuses(sequence(3, { fields: { gaps } }), "gaps: give the day each email arrives, starting at 0 and never going back, such as 0,2,4.");
    await refuses(sequence(3, { files: [eml(1), eml(2), put("x")] }), "A sequence is .eml or .html files. Upload each email as one of those.");
    await refuses(sequence(3, { files: [eml(1), put("h", bytes("<p>Hello</p>"), "text/html", "two.html"), eml(3)] }), "“two.html” has no subject line. Type one.");
    await refuses(sequence(3, { files: [eml(1), put("e2", bytes("From: mia@larkfield.example\r\nContent-Type: text/plain\r\n\r\nHi"), "message/rfc822", "mail-2.eml"), eml(3)], fields: { subjects: "\nTyped\n" } }), "“mail-2.eml” has no subject line. Add one, save the email again and upload it.");
    await refuses(sequence(3, { fields: { subjects: "a\nb\nc\nd" } }), "subjects: give one line for each email, in order. Leave a line empty for an .eml file, which has its own.");
    await refuses(sequence(3, { files: [eml(1), eml(2, { from: "" }), eml(3)] }), "Type the address these emails are sent from.");
  });
  test("an .html email is accepted with a typed subject, or with its own title; an .eml keeps its own", async () => {
    const page = (id: string, title = "") => put(id, bytes(`<html><head><title>${title}</title></head><p>Hello</p></html>`), "text/html", `${id}.html`), from = { fromAddress: "mia@larkfield.example" };
    const { setup } = await go(sequence(4, { title: "", files: [page("h1", "From the title"), eml(2), page("h2", "Not this"), page("h3")], fields: { ...from, subjects: "\nIgnored\nTyped here\n  Last  one " } }));
    expect(setup.subject!.title).toBe("From the title");
    expect(readSeries(setup.subject!).subjects).toEqual(["From the title", "", "Typed here", "Last one"]);
    // Only .eml files: nothing is stored beside them.
    expect((await go(sequence(3))).setup.subject!.fields).not.toHaveProperty("subjects");
  });
  test("a product email keeps the brand's name for the moment it arrives", async () => {
    const { setup } = await go(of("productEmail", { title: "Welcome", text: "Hello there", fields: { moment: "welcome", company: " Larkfield ", fromAddress: "mia@larkfield.example" } }));
    expect(setup.subject!.fields).toMatchObject({ company: "Larkfield", brand: "larkfield.example" });
    expect(KINDS.productEmail!.opening({ ...setup, mode: "blind" }, "")).toContain("You signed up with Larkfield a few minutes ago.");
  });
  test("the pictures of all its emails share one cap, and take turns", async () => {
    const html = (n: number) => Array.from({ length: 15 }, (_, i) => `<img src="https://pics.example/${n}-${i}.png">`).join("");
    web.mockImplementation(async (url) => (url.startsWith("https://upload.invalid") ? Response.json({ storageId: "s1" }) : new Response(png(40, 40) as BodyInit, { headers: { "content-type": "image/png" } })));
    const { setup } = await go(sequence(3, { files: [1, 2, 3].map((n) => eml(n, { html: html(n) })) })), fetched = setup.subject!.files.filter((f) => f.source);
    expect(fetched).toHaveLength(20);
    expect([1, 2, 3].map((n) => fetched.filter((f) => f.source!.startsWith(`https://pics.example/${n}-`)).length)).toEqual([7, 7, 6]);
  });
  test("a product email says when it arrives, and its subject line can be tested again", async () => {
    const mail = (fields: Record<string, string>) => of("productEmail", { title: "Your receipt", text: "Thank you.", fields: { fromAddress: "a@larkfield.example", ...fields } });
    await refuses(mail({}), "Choose when the email arrives.");
    await refuses(mail({ moment: "later" }), "Choose when the email arrives.");
    const { setup } = await go(mail({ moment: "receipt" }));
    expect(setup.subject!.fields.moment).toBe("receipt");
    const run = (s: Subject) => ({ status: "finished", place: "cloud", host: "larkfield.example", limit: 20 * DOLLAR, body: JSON.stringify({ id: "r1", setup: { ...setup, subject: s }, visits: [] }), visits: [] });
    stored = run(setup.subject!);
    await subjectVersions({ ...who, source: "web" }, "r1", [{ subject: "Thanks for your order", preview: "" }]);
    expect(called("runs.create")).toHaveLength(1);
    stored = run({ ...setup.subject!, type: "sequence" });
    expect(await failure(subjectVersions({ ...who, source: "web" }, "r1", [{ subject: "New", preview: "" }]))).not.toBeNull();
  });
});

describe("a translated page", () => {
  const p = (i: number, language: string): Persona => ({ ...personas[i]!, id: `p${i}`, language, english: "fluent" });
  const page = (language: string, more = {}): Input => ({ url: "https://larkfield.example/de", set: "s1", count: 10, translated: { language }, ...more }) as Input;
  beforeEach(() => { sets = [{ id: "s1", name: "Mixed", people: JSON.stringify(Array.from({ length: 10 }, (_, i) => p(i, i < 4 ? "German" : "Spanish"))) }]; });
  test("is read only by people who grew up with its language, in it", async () => {
    await begin(page("de", { polite: true, translated: { language: "de", from: "larkfield.example" } }));
    expect(sent()).toMatchObject({ ownLanguage: true, polite: true, translated: { language: "de", from: "https://larkfield.example" } });
    expect(sent().personas.map((x) => x.language)).toEqual(Array(4).fill("German"));
  });
  test("refuses a language nobody can vouch for, a group without readers, a subject and an older Mac app", async () => {
    await refuses(page("ar"), "climbOS can’t vouch for readers of that language yet. It can for: Spanish, German, French, Portuguese (Brazil), Italian, Dutch, Polish, Swedish, Turkish, Japanese, Korean, Chinese (simplified).");
    await refuses(page("ja"), "Nobody in this group reads Japanese as their first language. Choose another group or write people who do.");
    await refuses({ ...voice(), translated: { language: "de" } } as Input, "Only a website can be tested as a translation.");
    await refuses(page("de"), NO_MORE, MAC);
    expect((await go(page("de"), { ...MAC, macMore: true })).setup.personas).toHaveLength(4);
  });
  test("a website without any of it is set up as before, and a watch goes on to the cloud", async () => {
    await begin({ url: "https://larkfield.example", watch: "w1" } as Input);
    expect(Object.keys(sent()).filter((k) => ["translated", "polite", "ownLanguage", "watch"].includes(k))).toEqual([]);
    expect(called("runs.create")[0]!.args.watch).toBe("w1");
  });
});

describe("the Mac app's word", () => {
  test("each of the seven needs it, and no other word will do", async () => {
    const all = { macPages: true, macEmails: true, macAds: true, macSocial: true, macDocs: true };
    const input: Record<string, Input> = { sequence: sequence(), productEmail: of("productEmail", { title: "Hi", text: "x", fields: { moment: "welcome", fromAddress: "a@b.example" } }), appListing: listing(), youtube: video(), aiAnswer: answer(), brandVoice: voice(), support: support() };
    for (const type of MORE) {
      await refuses(input[type]!, NO_MORE, { ...MAC, ...all });
      expect([type, (await go(input[type]!, { ...MAC, macMore: true })).setup.subject!.type]).toEqual([type, type]);
    }
  });
  test("goes from the page, the audiences form and the assistant to the start", async () => {
    const at = { team: "team1" as never }, ask = { token: "t" } as never;
    expect(await failure(custom["tests.start"](ask, { ...voice(), ...at, place: "mac" } as never))).toBe(NO_MORE);
    expect(await failure(custom["tests.start"](ask, { ...voice(), ...at, place: "mac", macMore: true } as never))).toBeNull();
    expect(await failure(custom["tests.startAudiences"](ask, { ...voice(), ...at, sets: ["built-in", "us-professionals"], chat: "Claude Desktop" } as never))).toBe(NO_MORE);
    expect(readInput({ kind: "assistant", chat: "c1", page: "/app", macMore: true })).toMatchObject({ macMore: true });
  });
});

describe("the price before Start", () => {
  test("follows the number of emails, for the likely case and the most", () => {
    const [three, five, seven] = [3, 5, 7].map((emails) => testCost(costsOf(use), 10, { type: "sequence", emails })) as [ReturnType<typeof testCost>, ReturnType<typeof testCost>, ReturnType<typeof testCost>];
    const plain = siteCost(costsOf(use), 10);
    expect(plain < three.likely && three.likely < five.likely && five.likely < seven.likely).toBe(true);
    for (const c of [three, five, seven]) expect(c.most).toBeGreaterThan(c.likely);
    expect(testCost(costsOf(use), 10, { type: "sequence" })).toEqual(seven);
    const site = testCost(costsOf(use), 10);
    expect(site.likely).toBe(plain);
    // A visit can take 30 actions, or as many as its type allows.
    expect(site.most).toBeCloseTo(siteCost(costsOf(use), 10, { steps: 30 }));
    // A one-pager is read in a few steps and a deck in many, so each is likely to cost what `likelyVisit` says.
    const short = siteCost(costsOf(use), 10, { steps: 6 }), deck = testCost(costsOf(use), 10, { type: "deck" });
    expect(testCost(costsOf(use), 10, { type: "onePager" })).toEqual({ likely: short, most: short });
    expect(deck.likely).toBeCloseTo(siteCost(costsOf(use), 10, { steps: 40 }));
    expect(deck.most).toBeGreaterThanOrEqual(deck.likely);
  });
  test("counts an AI answer's searches and writing, and a shelf's one call", async () => {
    const c = testCost(costsOf(use), 10, { type: "aiAnswer" });
    expect(c.likely - siteCost(costsOf(use), 10, likelyVisit({ subject: { type: "aiAnswer" } }))).toBeCloseTo(10 * inCredit(0.03 + estimateText(MODEL, 0, 2500)));
    const said = async (type: string) => Number(/About ([\d,]+) credit/.exec(await summary({ ...who, signal: new AbortController().signal } as never, "start_test", { website: "larkfield.example", visitors: 10, subject: { type, title: "x" } }))![1]!.replace(",", ""));
    expect(await said("aiAnswer")).toBeGreaterThan(await said("page"));
    expect(await said("appListing")).toBeGreaterThanOrEqual(await said("page"));
  });
  test("the assistant's card for an AI answer keeps to ten people, and so does its start", async () => {
    const team = start as unknown as { defaults: { visitorCount: number } }, usual = team.defaults.visitorCount, w = { ...who, signal: new AbortController().signal } as never;
    const asked = (visitors?: number, type = "aiAnswer") => ({ website: "larkfield.example", mode: "motivation", ...(visitors ? { visitors } : {}), subject: { type, title: "Larkfield", ...(type === "page" ? { text: "Hello" } : { category: "meal planning apps" }) } });
    team.defaults.visitorCount = 20;
    try {
      for (const visitors of [undefined, 25]) {
        expect(await summary(w, "start_test", asked(visitors))).toMatch(/: 10 [a-z]+ from/);
        calls.length = 0; await run(w, "start_test", asked(visitors));
        expect(sent().personas).toHaveLength(10);
      }
      expect(await summary(w, "start_test", asked(4))).toMatch(/: 4 [a-z]+ from/);
      expect(await summary(w, "start_test", asked(undefined, "page"))).toMatch(/: 20 [a-z]+ from/);
    } finally { team.defaults.visitorCount = usual; }
  });
  test("the card says the same credits whoever pays, and nothing about Anthropic", async () => {
    const w = { ...who, signal: new AbortController().signal } as never, card = () => summary(w, "start_test", { website: "larkfield.example", visitors: 10, subject: { type: "page", title: "x", text: "Hello" } });
    const said = await card();
    expect(said).toMatch(/About [\d,]+ credits/); expect(said).not.toMatch(/\$|Anthropic/);
    pays = "key";
    expect(await card()).toBe(said);
  });
  test("the assistant's words for the new fields reach the start", () => {
    expect(startInputOf({ website: "larkfield.example", subject: { type: "brandVoice", text: "x", rules: "Be kind", never: "synergy" } }).subject!.fields).toEqual({ rules: "Be kind", never: "synergy" });
    expect(startInputOf({ website: "larkfield.example", subject: { type: "aiAnswer", title: "L", category: "apps", rivals: "A\nB" } }).subject!.fields).toEqual({ category: "apps", rivals: "A\nB" });
  });
  test("the assistant takes no support replies: neither its card nor its start repeats them, under any type", async () => {
    const w = { ...who, signal: new AbortController().signal } as never, typed = support().subject!.text!;
    for (const subject of [{ type: "support", title: "Replies", text: "x" }, { type: "support", text: typed }, { type: "page", title: "Replies", text: typed }, { type: "brandVoice", title: "Replies", text: typed }]) {
      const asked = { website: "larkfield.example", mode: "blind", subject };
      for (const work of [summary(w, "start_test", asked), run(w, "start_test", asked)]) expect(await failure(work)).toBe(NO_SUPPORT_HERE);
    }
    expect(calls.filter((c) => ["runs.ready", "runs.create"].includes(c.name))).toEqual([]);
  });
});
