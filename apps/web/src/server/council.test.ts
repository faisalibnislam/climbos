// Running a review by the Design council on the web server. No request reaches Claude, the runner or a website: the backend, the runner's pages and walks, and the answers are stood in for, in the shapes of the plan.
import { createHmac } from "node:crypto";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const later: (() => unknown)[] = [];
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: (work: () => unknown) => { later.push(work); } }));
const use = { people: "p", prepare: "p", situations: "p", visitors: "claude-haiku-5-5", report: "claude-opus-5-6", check: "claude-sonnet-5-6", questions: "q", translate: "t" };
const db = { row: null as Any | null, calls: [] as [string, Any][], sent: [] as Any[], fail: null as null | ((who: string, n: number) => Error | null), role: "member", door: true, brief: {} as Any, files: new Map<string, Uint8Array>(), before: null as Any | null, clash: true, /** What the runner says. */ look: null as null | ((ask: Any) => Any), walk: null as null | ((ask: Any) => Any), asked: [] as Any[], self: "refuses" as "refuses" | "takes", handed: [] as Any[], wait: null as null | (() => Promise<void>) };
const walks = (): Any[] => ["desktop", "phone"].flatMap((d) => db.row!.walks[d] ?? []);
const review = () => { const r = db.row!; return { title: r.title, ask: JSON.parse(r.ask), material: r.material ? JSON.parse(r.material) : { title: walks()[0]?.title ?? "", text: "", shots: walks().flatMap((w) => w.shots), walks: walks().map((w) => w.walk) }, members: r.members, takes: r.members.flatMap((m: string) => r.takes[m] ?? []), advice: r.advice, date: 1, ...(r.clash === undefined ? {} : { clash: r.clash }), replies: Object.values(r.replies), compared: r.compared }; };
const held = (a: Any) => { if (a.hold !== db.row!.hold) throw new (Refusal())("gone", "This review is being run by someone else now."); };
let Refusal: () => new (code: string, message: string) => Error;
const keep = (a: Any) => { for (const s of a.shots) db.row!.files[s.name] = { file: s.file, things: s.things }; };
const fake: Record<string, (a: Any) => unknown> = {
  "teams.get": () => ({ role: db.role, use, doors: { council: db.door } }), "projects.named": (a) => ({ host: "~abcdefghijkl", name: a.project }), "briefs.get": (a) => ({ brief: a.host === "shop.example" ? db.brief : {} }),
  "council.create": (a) => { db.row ??= { ...a, status: "new", takes: {}, replies: {}, walks: {}, files: Object.fromEntries((a.pictures ?? []).map((id: string, n: number) => [`U${n + 1}`, { file: id }])), material: null, advice: null, error: null, left: [], questions: [], compared: null, beforeKept: a.follows ? db.before : null }; return null; },
  "council.claim": (a) => { const r = db.row!; if (r.status === "working" || (r.status === "done" && !r.left.length)) return false; if (r.status !== "done") r.status = "working"; Object.assign(r, { hold: a.hold, without: a.without === true, error: null }); return true; },
  "council.onward": (a) => { held(a); db.row!.hold = a.next; return null; }, "council.running": (a) => a.hold === db.row!.hold, "council.uploadUrl": (a) => { held(a); return "https://store.invalid/up"; },
  "council.get": (a) => { const r = review(); if (a.things) r.material.shots = r.material.shots.map((s: Any) => { const t = db.row!.files[s.id]?.things; return t ? { ...s, things: JSON.parse(t) } : s; }); return { uuid: a.uuid, title: db.row!.title, status: db.row!.status, error: db.row!.error, review: r, shots: Object.keys(db.row!.files).filter((n) => !n.startsWith("U")), read: db.row!.material !== null, walked: Object.keys(db.row!.walks), without: db.row!.without, left: db.row!.left, before: db.row!.beforeKept, questions: db.row!.questions }; },
  "council.image": (a) => (db.row!.files[a.name] ? `https://store.invalid/${db.row!.files[a.name].file}` : null),
  "council.keepWalk": (a) => { held(a); keep(a); db.row!.walks[a.device] = JSON.parse(a.body); return null; }, "council.keepMaterial": (a) => { held(a); if (!Object.keys(db.row!.walks).length) db.row!.files = {}; keep(a); db.row!.material = a.material; return null; },
  "council.keepTake": (a) => { held(a); db.row!.takes[a.member] = JSON.parse(a.body); return null; }, "council.keepClash": (a) => { held(a); db.row!.clash = JSON.parse(a.body); return null; }, "council.keepReply": (a) => { held(a); db.row!.replies[a.member] = JSON.parse(a.body); return null; },
  "council.keepAdvice": (a) => { held(a); Object.assign(db.row!, { advice: JSON.parse(a.body), first: a.first, verdict: a.verdict, status: "done", left: a.left ?? [] }); return null; }, "council.keepMore": (a) => { held(a); db.row!.compared = JSON.parse(a.body); db.row!.left = []; return null; },
  "council.broke": (a) => { held(a); Object.assign(db.row!, { ...(db.row!.status === "done" ? {} : { status: "stopped" }), error: a.error, hold: null }); return null; }, "council.refuse": (a) => { Object.assign(db.row!, { status: "stopped", error: a.error }); return null; },
  "council.question": (a) => { const q = db.row!.questions.find((x: Any) => x.id === a.id); if (q) return { state: q.answer === null ? "wait" : "done", answer: q.answer }; db.row!.questions.push({ id: a.id, member: a.member, point: a.point ?? null, question: a.question, answer: null }); return { state: "ask", answer: null }; },
  "council.answer": (a) => { db.row!.questions = db.row!.questions.flatMap((q: Any) => (q.id !== a.id ? [q] : a.answer === null ? [] : [{ ...q, answer: a.answer }])); return null; },
};
vi.mock("./cloud", () => { class CloudError extends Error { constructor(public code: string, message: string) { super(message); } } Refusal = () => CloudError; return { CloudError, env: (n: string) => ({ RENDER_SECRET: "render", WEB_SECRET: "web" })[n] ?? "http://runner.invalid", site: () => "https://climbos.test", cloud: async (fn: string, args: Any) => { db.calls.push([fn, args]); if (!fake[fn]) throw new CloudError("server", `${fn} isn't asked`); const x = await fake[fn](args); return x === undefined ? x : structuredClone(x); } }; });

const THINGS = [{ text: "Buy a jacket", kind: "button", box: { x: 0.1, y: 0.1, w: 0.2, h: 0.05 }, size: 14, contrast: 3.1 }, { text: "Warm jackets", kind: "text", box: { x: 0.1, y: 0.3, w: 0.5, h: 0.1 } }];
const JPEG = Buffer.from("pic").toString("base64"), nowhere = { x: 0, y: 0, w: 0, h: 0 };
const point = (member: string) => ({ kind: "change", shot: "S1", thing: 1, spot: nowhere, quote: "", seen: `Seen by ${member}.`, matters: "People stop.", do: "Name it.", check: "Ask two people.", title: `By ${member}`, rank: "hinders", taste: false, also: [] });
const titles: Record<string, string> = {};
const { MEMBERS } = await import("@climbos/engine/council-parts"); for (const m of MEMBERS) titles[m.title] = m.id;
/** The gateway's place: says who asked for what, and answers as each member or the conclusion would. */
vi.mock("./people", async (original) => ({ ...(await original<object>()), gateway: (_: string, __: string, act: Any) => ({ send: async (r: Any, signal: AbortSignal) => {
  const all = r.messages[0].content as Any[], words = all.map((x) => x.text ?? "").join("\n"), schema = JSON.stringify(r.schema), last = all.at(-1)!.text ?? "", member = Object.entries(titles).find(([t]) => last.includes(`You are a ${t},`))?.[1] ?? "", who = schema.includes('"found"') ? "clash" : schema.includes('"moved"') ? `reply:${member}` : schema.includes('"ranked"') ? "closing" : schema.includes('"answer"') ? `answer:${member}` : schema.includes("What became of it") ? "compare" : member;
  const n = db.sent.push({ act, who, model: r.model, words, system: r.system.map((x: Any) => x.text).join("\n"), pictures: all.filter((x) => x.type === "image").length }), bad = db.fail?.(who, n); await db.wait?.(); db.sent[n - 1].cut = signal.aborted; signal.throwIfAborted(); if (bad) throw bad;
  const sat = [...words.matchAll(/^(\w+) 1\. change/gm)].map((x) => String(x[1]));
  const answer = who === "clash" ? { found: db.clash, topic: "The button", first: { member: sat[0], says: "Leave it" }, second: { member: sat[1], says: "Change it" } } : who.startsWith("reply:") ? { moved: false, says: "I stand by it." } : who === "closing" ? { ranked: sat.map((m) => ({ point: `${m} 1`, same: [] })), aside: [], disagreements: db.clash ? [{ topic: "The button", first: { member: sat[0], says: "Leave it" }, second: { member: sat[1], says: "Change it" }, decided: "Change it." }] : [], verdict: "revise", do_first: "Name what the button opens", why: "People stop there.", agree: [], open: [] } : who.startsWith("answer:") ? { answer: "Because nobody knows what it opens." } : who === "compare" ? { points: [{ number: 1, shot: "S1", seen: "The button names it now.", now: "fixed" }] } /* Only a review that follows another asks for the number of an earlier point. */ : { points: [{ ...point(member), ...(schema.includes('"earlier"') ? { earlier: 0 } : {}) }], verdict: "It is nearly there.", unsure: "" };
  return { content: [{ type: "text", text: JSON.stringify(answer) }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: r.model };
} }) }));
const { custom } = await import("./actions"), { runCouncil } = await import("./council"), go = await import("../app/api/council/go/route");
const asking = { token: "t", request: new Request("https://climbos.test") } as never, UUID = "aaaaaaaa-0000-4000-8000-000000000001", team = "team1" as never, about = { who: "Walkers", task: "Buy a jacket" };
const PAGE = { kind: "page", url: "shop.example", about }, FLOW = { kind: "flow", url: "https://shop.example/", task: "Buy a jacket", about }, PICTURES = (count: number) => ({ kind: "pictures", of: "app", count, about });
const begin = (x: Any = {}) => custom["council.start"](asking, { team, uuid: UUID, ask: PAGE, members: ["ui", "web", "product"], ...x } as never), again = (x: Any = {}) => custom["council.again"](asking, { team, uuid: UUID, ...x } as never), run = async () => { for (let w = later.shift(); w; w = later.shift()) await w(); };
const said = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message), whos = () => db.sent.map((s) => s.who);
const shot = (device: string, at: string, x: Any = {}) => ({ id: "S9", device, at, width: device === "phone" ? 375 : 1280, height: 800, jpeg: JPEG, things: THINGS, ...x });
const PAGE_SEEN = (ask: Any) => ({ url: "https://shop.example/", title: "Jackets", text: "Warm jackets", shots: [shot("desktop", "top"), shot("desktop", "menu"), shot("phone", "top")], ...(ask.also ? { also: ask.also.map((a: Any) => (a.url.includes("gone") ? { asked: a.url, error: "The server answered with error 404." } : { asked: a.url, url: a.url, title: "Other", text: "Other words", jpeg: JPEG, width: 1280, height: 800 })) } : {}) });
const step = (n: number) => ({ n, url: `https://shop.example/${n}`, title: `Step ${n}`, did: n > 1 ? `Pressed ${n}` : "", answered: "It opened", jpeg: JPEG, width: 1280, height: 800, things: THINGS }), WALKED = () => ({ steps: [step(1), step(2)], ended: "stopped", why: "It asked for a card." });
beforeEach(() => {
  Object.assign(db, { row: null, calls: [], sent: [], fail: null, role: "member", door: true, brief: {}, files: new Map(), before: null, clash: true, look: PAGE_SEEN, walk: WALKED, asked: [], self: "refuses", handed: [], wait: null }); later.length = 0;
  vi.stubGlobal("fetch", async (url: string, o: Any = {}) => {
    if (url.startsWith("http://runner.invalid/")) { const at = url.split("/").at(-1)!, ask = JSON.parse(o.body); db.asked.push({ at, auth: o.headers.authorization, ...ask }); const got = await (at === "walk" ? db.walk : db.look)!(ask); return Response.json(got, { status: got.error && !got.steps ? 400 : 200 }); }
    if (url === "https://store.invalid/up") { const id = `file${db.files.size + 1}`; db.files.set(id, new Uint8Array(o.body)); return Response.json({ storageId: id }); }
    if (url.startsWith("https://store.invalid/")) { const f = db.files.get(url.split("/").at(-1)!); return f ? new Response(f as never) : new Response(null, { status: 404 }); }
    if (url === "https://climbos.test/api/council/go") { db.handed.push({ body: o.body, mark: o.headers["x-climbos-mark"] }); return db.self === "takes" ? await go.POST(new Request(url, o as never)) : new Response(null, { status: 503 }); }
    throw new Error(`Nothing may be asked of ${url}`);
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("starting one", () => {
  test("answers at once, and the council works after it: each alone, two who disagree, one conclusion", async () => {
    expect(await begin()).toEqual({ uuid: UUID }); expect(db.sent).toHaveLength(0); expect(db.row).toMatchObject({ status: "working", kind: "page", host: "shop.example", title: "shop.example", members: ["ui", "web", "product"] });
    await run(); expect(db.row).toMatchObject({ status: "done", first: "Name what the button opens", verdict: "revise", clash: { topic: "The button" } }); expect(whos()).toEqual(["ui", "web", "product", "clash", "reply:ui", "reply:web", "closing"]); expect(db.sent.at(-1)!.model).toBe("claude-opus-5-6");
  });
  test("is one line of its own in Spending, without what somebody typed", async () => { await begin({ ask: { ...FLOW, task: "Secret task" } }); await run(); expect(new Set(db.sent.map((s) => JSON.stringify(s.act)))).toEqual(new Set([JSON.stringify({ id: `council:${UUID}`, label: "Design review of a flow on shop.example with 3 members", kind: "council" })])); });
  test("a page is opened once, with the menu and what stands on it, and with the team’s own key", async () => {
    await begin({ ask: { ...PAGE, pages: ["shop.example/prices"], rivals: ["rival.example", "gone.example"] }, members: ["ui", "web", "research"] }); await run();
    expect(db.asked).toMatchObject([{ at: "look", auth: "Bearer render", url: "https://shop.example", council: true, team: "team1", also: [{ url: "https://shop.example/prices" }, { url: "https://rival.example", rival: true }, { url: "https://gone.example", rival: true }] }]);
    const m = JSON.parse(db.row!.material); expect(m.shots.map((s: Any) => [s.id, s.device, s.at, s.of ?? null])).toEqual([["S1", "desktop", "top", null], ["S2", "desktop", "menu", null], ["S3", "phone", "top", null], ["S4", "desktop", "top", "https://shop.example/prices"]]); expect(m.pages).toMatchObject([{ id: "P2", url: "https://shop.example/prices" }]); expect(m.rivals).toMatchObject([{ id: "R1", url: "https://rival.example" }]); expect(m.missed).toEqual([{ url: "https://gone.example", why: "The server answered with error 404.", rival: true }]);
    expect(Object.keys(db.row!.files)).toEqual(["S1", "S2", "S3", "S4", "R1"]); expect(JSON.parse(db.row!.files.S1.things)).toHaveLength(2); /* The review itself keeps only a sign that something was measured. */ expect(m.shots[0].things).toEqual([THINGS[0]]); expect(db.sent[0]!.words).toContain("contrast 3.1:1"); expect(["ui", "research"].map((who) => { const x = db.sent.find((s) => s.who === who)!; return [x.pictures, x.words.includes("RIVALS")]; })).toEqual([[4, false], [5, true]]);
  });
  test("a prototype is opened on the device that was asked for, and belongs to no website", async () => {
    await begin({ ask: { kind: "prototype", url: "https://www.figma.com/proto/x", device: "phone", about }, host: "Spring sale" }); await run(); expect(db.asked).toMatchObject([{ at: "look", council: true, prototype: true, device: "phone", url: "https://www.figma.com/proto/x" }]); expect(db.row).toMatchObject({ host: "~abcdefghijkl", title: "Prototype", status: "done" });
    db.row = null; db.look = () => ({ error: { code: "closed", message: "This prototype link asks people to sign in. Share it so anyone with the link can view it, or upload the screens." } }); await begin({ ask: { kind: "prototype", url: "https://www.figma.com/proto/x", device: "phone", about } }); await run(); expect(db.row).toMatchObject({ status: "stopped", error: expect.stringMatching(/^This prototype link asks people to sign in/) });
  });
  test("who sits, what is asked and who asks are checked before anything is made", async () => {
    const no = async (x: Any) => { const r = await said(begin(x)); expect(db.row).toBeNull(); return r; };
    expect(await no({ members: ["ui", "web"] })).toBe("Choose 3 to 10 members."); expect(await no({ members: ["ui", "web", "copy"] })).toBe("Choose 3 to 10 members."); expect(await no({ ask: { ...PAGE, url: "nothing" } })).toBe("That isn’t a web address."); expect(await no({ ask: { ...PAGE, url: "http://192.168.1.4/" } })).toMatch(/your own computer or network/); expect(await no({ ask: { ...FLOW, task: " " } })).toBe("Say what the guide should try to do."); expect(await no({ ask: { ...PAGE, rivals: ["a.example", "b.example", "c.example", "d.example"] } })).toBe("Add up to 3 rivals."); expect(await no({ ask: { ...PAGE, rivals: ["www.shop.example/x"] } })).toMatch(/is the website under review/); expect(await no({ ask: { ...PAGE, pages: ["other.example"] } })).toMatch(/isn’t on shop.example/); expect(await no({ ask: { ...PAGE, about: { who: "x".repeat(301), task: "" } } })).toBe("Keep who it is for under 300 characters."); expect(await no({ ask: PICTURES(1) })).toBe("Add a picture to review."); expect(await no({ ask: PICTURES(1), pictures: Array(11).fill("x") })).toBe("Add up to 10 pictures."); expect(await no({ ask: PAGE, pictures: ["x"] })).toBe("Pictures are a review of their own.");
    db.role = "viewer"; expect(await no({})).toMatch(/^Viewers can’t/); db.role = "member"; db.door = false; expect(await no({ ask: { ...PICTURES(1) }, pictures: ["x"], host: "New project" })).toBe("The Design council isn’t open for this team yet."); expect(db.calls.some(([fn]) => fn === "projects.named")).toBe(false);
  });
  test("the business brief goes along as it is now, unless somebody wrote their own words or wants none", async () => {
    db.brief = { sells: { text: "Jackets", at: 1 } }; const kept = () => JSON.parse(db.row!.ask); await begin(); expect(kept()).toMatchObject({ brief: true, freedom: "keep" }); expect(kept().background).toContain("Jackets");
    db.brief = { sells: { text: "x".repeat(30_000), at: 1 } }; db.row = null; await begin(); expect(kept().background.length).toBe(20_000); db.brief = { sells: { text: "Jackets", at: 1 } };
    for (const [background, is] of [["My own words", "My own words"], /* Kept as none, so that the next review doesn’t take the brief again. */ ["", ""]] as const) { db.row = null; await begin({ ask: { ...PAGE, background } }); expect([kept().background, kept().brief]).toEqual([is, undefined]); }
    fake["briefs.get"] = () => { throw new (Refusal())("forbidden", "Marketing critics isn’t open for this team yet."); }; try { db.row = null; expect(await said(begin())).toBe("ok"); expect(kept().background).toBeUndefined(); } finally { fake["briefs.get"] = (a) => ({ brief: a.host === "shop.example" ? db.brief : {} }); }
  });
  test("what somebody sends beside the ask doesn't get in: closed points come from the review before", async () => { await begin({ ask: { ...PAGE, closed: [{ title: "x" }], own: 1 } }); expect(Object.keys(JSON.parse(db.row!.ask)).sort()).toEqual(["about", "freedom", "kind", "url"]); });
});

describe("pictures", () => {
  const made = async (w: number, h: number, as: "png" | "jpeg" | "webp" = "png") => new Uint8Array(await sharp({ create: { width: w, height: h, channels: 3, background: "#c33" } }).toFormat(as).toBuffer()), add = async (...all: Uint8Array[]) => { all.forEach((b, n) => db.files.set(`up${n}`, b)); await begin({ ask: PICTURES(all.length), pictures: all.map((_, n) => `up${n}`) }); await run(); };
  test("are drawn again at 2,000 pixels at most, and an app’s pictures are its screens", async () => {
    await add(await made(3000, 1500), await made(390, 844, "webp")); const m = JSON.parse(db.row!.material); expect(db.row).toMatchObject({ status: "done", title: "App in pictures" }); expect(m.shots.map((s: Any) => [s.id, s.device, s.width, s.height, s.part])).toEqual([["S1", "picture", 3000, 1500, { of: 1, n: 1, all: 1, from: 0, to: 1 }], ["S2", "picture", 390, 844, { of: 2, n: 1, all: 1, from: 0, to: 1 }]]);
    const kept = await Promise.all(["S1", "S2"].map(async (n) => { const x = await sharp(db.files.get(db.row!.files[n].file)!).metadata(); return [x.format, x.width, x.height]; })); expect(kept).toEqual([["jpeg", 2000, 1000], ["jpeg", 390, 844]]); expect(db.asked).toHaveLength(0);
  });
  test("a long one is cut into parts that can be read, each with its place in the whole", async () => {
    await add(await made(400, 1200), await made(1000, 9000)); const { shots } = JSON.parse(db.row!.material), parts = shots.filter((s: Any) => s.part.of === 2); expect(shots[0].part.all).toBe(1); expect(parts).toHaveLength(5); expect(parts[0].part.from).toBe(0); expect(parts.at(-1).part.to).toBe(1);
    for (const [n, p] of parts.entries()) { expect(p.height / p.width).toBeLessThanOrEqual(3); expect(p.at).toBe(n ? "down" : "top"); if (n) expect(p.part.from).toBeLessThan(parts[n - 1].part.to); const x = await sharp(db.files.get(db.row!.files[p.id].file)!).metadata(); expect(Math.max(x.width!, x.height!)).toBeLessThanOrEqual(2000); } expect(db.sent[0]!.words).toContain("Picture 2, part 5 of 5");
  });
  test("one that a phone took on its side stands upright before it is cut, and nothing that the phone wrote into it is kept", async () => {
    // Red above blue, stored lying on its side with a note that says so.
    const upright = await sharp({ create: { width: 200, height: 800, channels: 3, background: "#00f" } }).composite([{ input: await sharp({ create: { width: 200, height: 400, channels: 3, background: "#f00" } }).png().toBuffer(), left: 0, top: 0 }]).png().toBuffer(), side = new Uint8Array(await sharp(upright).rotate(270).withMetadata({ orientation: 6 }).withExif({ IFD0: { Copyright: "Ann" } }).withMetadata({ orientation: 6 }).jpeg().toBuffer());
    await add(side); const { shots } = JSON.parse(db.row!.material); expect(shots[0]).toMatchObject({ width: 200, part: { of: 1, n: 1 } }); expect(shots.length).toBeGreaterThan(1);
    const color = async (name: string) => { const f = db.files.get(db.row!.files[name].file)!, { channels } = await sharp(f).stats(); expect((await sharp(f).metadata()).exif).toBeUndefined(); return channels[0]!.mean > channels[2]!.mean ? "red" : "blue"; }; expect([await color("S1"), await color(shots.at(-1).id)]).toEqual(["red", "blue"]);
  });
  test("what isn't a picture, and one that is far too long, is said by its number", async () => {
    await add(await made(10, 10), new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>")); expect(db.row).toMatchObject({ status: "stopped", error: "Picture 2 can’t be opened. Save it as a PNG, JPEG or WebP and start again." }); expect(db.sent).toHaveLength(0);
    db.row = null; await add(await made(40, 9000)); expect(db.row).toMatchObject({ status: "stopped", error: "Picture 1 is too long to be read. Cut it into shorter ones and start again." });
  });
  test("rivals are read beside them", async () => { db.files.set("up0", await made(100, 100)); await begin({ ask: { ...PICTURES(1), rivals: ["rival.example"] }, pictures: ["up0"] }); await run(); expect(db.asked).toMatchObject([{ council: true, also: [{ url: "https://rival.example", rival: true }] }]); expect(db.asked[0]).not.toHaveProperty("url"); expect(Object.keys(db.row!.files)).toEqual(["S1", "R1"]); });
});

describe("a flow", () => {
  test("is walked on both devices at once, and the pictures of each are kept as soon as it is through", async () => {
    let going = 0, most = 0; const order: string[] = []; db.walk = async (a) => { most = Math.max(most, ++going); await new Promise((r) => setTimeout(r, a.device === "phone" ? 5 : 30)); going--; order.push(a.device); return WALKED(); }; await begin({ ask: FLOW }); await run(); expect(most).toBe(2);
    expect(db.asked.map((a) => [a.at, a.device, a.task, a.url, a.team])).toEqual([["walk", "desktop", "Buy a jacket", "https://shop.example/", "team1"], ["walk", "phone", "Buy a jacket", "https://shop.example/", "team1"]]); expect(db.calls.flatMap(([fn, a]) => (fn === "council.keepWalk" ? [a.device] : []))).toEqual(["phone", "desktop"]);
    const m = JSON.parse(db.row!.material); expect(m.shots.map((s: Any) => [s.id, s.device, s.at, s.step.n, s.step.did])).toEqual([["S1", "desktop", "step", 1, ""], ["S2", "desktop", "step", 2, "Pressed 2"], ["S13", "phone", "step", 1, ""], ["S14", "phone", "step", 2, "Pressed 2"]]); expect(m.walks).toEqual([{ device: "desktop", ended: "stopped", why: "It asked for a card." }, { device: "phone", ended: "stopped", why: "It asked for a card." }]); expect(m).toMatchObject({ title: "Step 1", url: "https://shop.example/" }); expect(db.row!.status).toBe("done"); expect(db.sent[0]!.pictures).toBe(4);
  });
  test("whoever pays for the review pays for the way: the walk gets the person and the line in Spending", async () => { await begin({ ask: FLOW }); await run(); expect(db.asked[0]!.by).toEqual({ token: "t", act: { id: `council:${UUID}`, label: "Design review of a flow on shop.example with 3 members", kind: "council" } }); });
  test("if one device fails, it goes on with the other and says so", async () => {
    db.walk = (a) => (a.device === "phone" ? { error: { code: "closed", message: "The page didn’t open." } } : WALKED()); await begin({ ask: FLOW }); await run(); const m = JSON.parse(db.row!.material); expect(db.row!.status).toBe("done"); expect(m.shots).toHaveLength(2); expect(m.walks[1]).toEqual({ device: "phone", ended: "stuck", why: "It couldn’t be tried on a phone. The page didn’t open." });
  });
  test("if both fail, it stops with a plain sentence and nobody is asked; another try walks again", async () => {
    db.walk = () => ({ error: { code: "closed", message: "The page didn’t open." } }); await begin({ ask: FLOW }); await run(); expect(db.row).toMatchObject({ status: "stopped", error: "The guide couldn’t start, on a computer or on a phone. The page didn’t open." }); expect(db.sent).toHaveLength(0); db.walk = WALKED; db.asked = []; await again(); await run(); expect(db.asked).toHaveLength(2); expect(db.row!.status).toBe("done");
  });
  describe("a failure that passes", () => {
    const code = (c: string, message: string) => ({ error: { code: c, message } }), BUSY = code("busy", "climbOS is reading other pages. Try again in a minute."), devices = () => db.asked.flatMap((a) => (a.at === "walk" ? [a.device] : [])), m = () => JSON.parse(db.row!.material);
    // Nobody waits here for real.
    beforeEach(() => { const real = globalThis.setTimeout; vi.spyOn(globalThis, "setTimeout").mockImplementation(((f: () => void, _: number, ...x: unknown[]) => real(f, 0, ...(x as []))) as never); });
    afterEach(() => { vi.restoreAllMocks(); });
    test.each(["credit", "offline", "claude_busy", "server"])("%s on one device keeps the other and stops with the reason; another try walks only what is missing", async (c) => {
      db.walk = (a) => (a.device === "phone" ? code(c, "Not now.") : WALKED()); await begin({ ask: FLOW }); await run(); expect(db.row).toMatchObject({ status: "stopped", error: "Not now.", material: null }); expect(Object.keys(db.row!.walks)).toEqual(["desktop"]); expect(db.sent).toHaveLength(0);
      db.walk = WALKED; db.asked = []; await again(); await run(); expect(devices()).toEqual(["phone"]); expect(db.row!.status).toBe("done"); expect(m().shots.map((s: Any) => s.device)).toEqual(["desktop", "desktop", "phone", "phone"]);
    });
    test("a runner without a free place is asked again a few times, and one that is free by then walks", async () => { let n = 0; db.walk = (a) => (a.device === "phone" && n++ < 2 ? BUSY : WALKED()); await begin({ ask: FLOW }); await run(); expect(devices()).toEqual(["desktop", "phone", "phone", "phone"]); expect(db.row!.status).toBe("done"); expect(m().walks).toHaveLength(2); });
    test("one that stays busy is tried in further requests, and then it stops with the reason and keeps what is there", async () => {
      db.self = "takes"; db.walk = (a) => (a.device === "desktop" ? BUSY : WALKED()); await begin({ ask: FLOW }); await run(); expect(db.handed.length).toBeGreaterThan(1); expect(devices().filter((d) => d === "phone")).toHaveLength(1); expect(db.row).toMatchObject({ status: "stopped", error: "climbOS is reading other pages. Try again in a minute." }); expect(Object.keys(db.row!.walks)).toEqual(["phone"]);
    });
    test("a page that is too slow on one device is tried once more, and then the review goes on without it", async () => { db.self = "takes"; db.walk = (a) => (a.device === "phone" ? code("late", "The page took too long to open.") : WALKED()); await begin({ ask: FLOW }); await run(); expect(devices()).toEqual(["desktop", "phone", "phone"]); expect(db.row!.status).toBe("done"); expect(m().walks[1].why).toBe("It couldn’t be tried on a phone. The page took too long to open."); });
    test("rivals of a flow are asked for again, and never dropped because the runner was busy", async () => {
      let n = 0; const ask = { ...FLOW, rivals: ["rival.example"] }; db.look = (a) => (n++ < 2 ? BUSY : PAGE_SEEN(a)); await begin({ ask }); await run(); expect(m().rivals).toHaveLength(1);
      db.row = null; db.look = () => BUSY; await begin({ ask }); await run(); expect(db.row).toMatchObject({ status: "stopped", material: null }); db.look = PAGE_SEEN; db.asked = []; await again(); await run(); expect(db.asked.map((a) => a.at)).toEqual(["look"]); expect(m().rivals).toHaveLength(1);
    });
    test("a page is waited for as well", async () => { let n = 0; db.look = (a) => (n++ < 1 ? BUSY : PAGE_SEEN(a)); await begin(); await run(); expect(db.asked).toHaveLength(2); expect(db.row!.status).toBe("done"); });
    test("rivals that take too long are named and stop nothing", async () => { db.look = () => code("late", "The page took too long to open. Try again in a minute."); await begin({ ask: { ...FLOW, rivals: ["rival.example"] } }); await run(); expect(db.row!.status).toBe("done"); expect(m().missed).toMatchObject([{ rival: true }]); });
    describe("on the way", () => {
      const cut = (steps: number, c = "claude_busy") => ({ steps: Array.from({ length: steps }, (_, n) => step(n + 1)), ended: "stopped", why: "It broke off.", ...code(c, "Claude is busy.") });
      test("three steps in, what was seen is judged, and it is said that climbOS broke off", async () => { db.walk = (a) => (a.device === "phone" ? cut(3) : WALKED()); await begin({ ask: FLOW }); await run(); expect(db.row!.status).toBe("done"); expect(m().shots.filter((s: Any) => s.device === "phone")).toHaveLength(3); expect(m().walks[1]).toEqual({ device: "phone", ended: "stuck", why: "climbOS had to break off after step 3, which is no fault of the design. Claude is busy." }); });
      test("before that it stops and says so, and another try walks that device anew", async () => { db.walk = (a) => (a.device === "phone" ? cut(2) : WALKED()); await begin({ ask: FLOW }); await run(); expect(db.row).toMatchObject({ status: "stopped", error: "The guide had to break off on a phone after 2 steps. Claude is busy." }); expect(Object.keys(db.row!.walks)).toEqual(["desktop"]); db.walk = WALKED; db.asked = []; await again(); await run(); expect(devices()).toEqual(["phone"]); });
      test("for a reason that stays, every step is kept", async () => { db.walk = (a) => (a.device === "phone" ? cut(1, "refused") : WALKED()); await begin({ ask: FLOW }); await run(); expect(db.row!.status).toBe("done"); expect(m().shots.filter((s: Any) => s.device === "phone")).toHaveLength(1); });
    });
  });
  test("a way without a single step counts as failed", async () => { db.walk = () => ({ steps: [], ended: "stuck", why: "A cookie question covers it." }); await begin({ ask: FLOW }); await run(); expect(db.row!.error).toBe("The guide couldn’t start, on a computer or on a phone. A cookie question covers it."); });
  test("another try walks only the device that is missing", async () => {
    const was = fake["council.keepWalk"]!; let n = 0; fake["council.keepWalk"] = (a) => { if (a.device === "phone" && n++ < 2) throw new (Refusal())("server", "busy"); return was(a); }; try { await begin({ ask: FLOW }); await run(); expect(db.row!.status).toBe("stopped"); db.asked = []; await again(); await run(); expect(db.asked.map((a) => a.device)).toEqual(["phone"]); expect(db.row!.status).toBe("done"); } finally { fake["council.keepWalk"] = was; }
  });
  test("rivals are read after the way, since the runner reads one website at a time for a team", async () => { await begin({ ask: { ...FLOW, rivals: ["rival.example"] } }); await run(); expect(db.asked.map((a) => a.at)).toEqual(["walk", "walk", "look"]); expect(Object.keys(db.row!.files)).toEqual(expect.arrayContaining(["S1", "S13", "R1"])); });
  test("a picture from a sharp phone screen is made as small as Claude takes many of", async () => { const big = (await sharp({ create: { width: 1170, height: 2532, channels: 3, background: "#c33" } }).jpeg().toBuffer()).toString("base64"); db.walk = (a) => ({ ...WALKED(), steps: [{ ...step(1), jpeg: a.device === "phone" ? big : JPEG }] }); await begin({ ask: FLOW }); await run(); const x = await sharp(db.files.get(db.row!.files.S13.file)!).metadata(); expect(x.height).toBe(2000); expect(Buffer.from(db.files.get(db.row!.files.S1.file)!).toString()).toBe("pic"); });
  test("what the runner sends is held to what a picture may have", async () => {
    db.walk = () => ({ steps: Array.from({ length: 20 }, (_, n) => ({ ...step(n + 1), width: undefined, things: [...Array.from({ length: 200 }, () => THINGS[0]), { text: "x".repeat(500), kind: "script", box: nowhere }, { text: "y", kind: "button", box: { x: "a", y: 0, w: 1, h: 1 } }] })), ended: "dancing", why: 5 }); await begin({ ask: FLOW }); await run();
    const m = JSON.parse(db.row!.material); expect(m.shots).toHaveLength(24); expect(m.walks[0]).toEqual({ device: "desktop", ended: "stuck", why: "" }); expect(JSON.parse(db.row!.files.S1.things)).toHaveLength(120);
  });
});

describe("when something goes wrong", () => {
  test("a member who can't answer is asked once more, and then it ends with the others", async () => {
    const { ClaudeError } = await import("@climbos/engine"); db.fail = (who) => (who === "web" ? new ClaudeError("Claude declined this request.") : null); await begin({ members: ["ui", "web", "product", "art"] }); await run(); expect(whos().filter((w) => w === "web")).toHaveLength(2); expect(db.row!.status).toBe("done"); expect(Object.keys(db.row!.takes).sort()).toEqual(["art", "product", "ui"]); expect(db.row!.members).toContain("web");
  });
  test("with too few answers it stops with the reason, and another try asks only who is missing", async () => {
    const { ClaudeError } = await import("@climbos/engine"); db.fail = (who) => (who === "web" ? new ClaudeError("Claude declined this request.") : null); await begin(); await run(); expect(db.row).toMatchObject({ status: "stopped", error: "Claude declined this request." }); db.fail = null; db.sent = []; await again(); await run(); expect(whos()).toEqual(["web", "clash", "reply:ui", "reply:web", "closing"]); expect(db.asked).toHaveLength(1);
  });
  test("without whoever is missing, those who answered conclude", async () => { const { CloudError } = await import("./cloud"); db.fail = (who) => (who === "clash" ? new CloudError("credit", "This team has no credits left.") : null); await begin({ members: ["ui", "web", "product", "art"] }); await run(); expect(db.row!.status).toBe("stopped"); delete db.row!.takes.art; db.fail = null; db.sent = []; await again({ without: true }); await run(); expect(whos()).toEqual(["clash", "reply:ui", "reply:web", "closing"]); expect(db.row!.status).toBe("done"); });
  test("without credit nobody else is asked", async () => { const { CloudError } = await import("./cloud"); db.fail = (_, n) => (n === 1 ? new CloudError("credit", "This team has no credits left.") : null); await begin(); await run(); expect(db.sent).toHaveLength(1); expect(db.row).toMatchObject({ status: "stopped", error: "This team has no credits left." }); });
  test("while Claude is busy nobody else is asked, and nobody is left out for it", async () => {
    const { CloudError } = await import("./cloud"), busy = new CloudError("claude_busy", "Claude is busy. Try again in a few minutes."); db.fail = (_, n) => (n === 1 ? busy : null); await begin(); await run(); expect(db.sent).toHaveLength(1); expect(db.row).toMatchObject({ status: "stopped", error: busy.message });
    db.fail = (who) => (who === "art" ? busy : null); db.row = null; db.sent = []; await begin({ members: ["ui", "web", "product", "art"] }); await run(); expect(whos().sort()).toEqual(["art", "product", "ui", "web"]); expect(db.row).toMatchObject({ status: "stopped" });
    db.fail = null; db.sent = []; await again(); await run(); expect(whos()[0]).toBe("art"); expect(db.row!.status).toBe("done");
  });
  test("a team that can't pay hears so at once, and nothing is opened", async () => { const { CloudError } = await import("./cloud"), was = fake["council.claim"]!; fake["council.claim"] = () => { throw new CloudError("credit", "This team has no credits left."); }; try { await begin(); await run(); expect(db.row).toMatchObject({ status: "stopped", error: "This team has no credits left." }); expect(db.asked).toHaveLength(0); } finally { fake["council.claim"] = was; } });
  test("two presses are one review and one run", async () => { await begin(); await begin(); await again(); await run(); expect(db.asked).toHaveLength(1); expect(db.sent).toHaveLength(7); });
  test("a bug is never shown", async () => { db.fail = () => new TypeError("x is undefined"); await begin(); await run(); expect(db.row!.error).toBe("climbOS had a problem. Try again in a minute."); });
  test("a viewer can't go on with one", async () => { await begin(); later.length = 0; db.role = "viewer"; expect(await said(again())).toMatch(/^Viewers can’t/); expect(later).toHaveLength(0); });
  test("when somebody stops it, what is being asked ends and nothing more is", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }); let let_go = () => {}; db.wait = () => new Promise<void>((r) => { let_go = r; }); await begin(); const going = run(); await vi.waitFor(() => expect(db.sent).toHaveLength(1)); Object.assign(db.row!, { hold: null, status: "stopped", error: "Stopped by Ann." }); await vi.advanceTimersByTimeAsync(6000); let_go(); await going; expect(db.sent.map((x) => x.cut)).toEqual([true]); expect(db.row!.error).toBe("Stopped by Ann.");
  });
});

describe("handed on to a request of its own", () => {
  const slow = () => { let now = 1_000_000; vi.spyOn(Date, "now").mockImplementation(() => now); db.walk = () => { now += 200_000; return WALKED(); }; };
  afterEach(() => { vi.restoreAllMocks(); });
  test("after a long walk the members are asked by the next request, with the review's hold passed on", async () => {
    db.self = "takes"; slow(); await begin({ ask: FLOW }); const first = db.row!.hold; await later.shift()!(); expect(db.handed).toHaveLength(1); expect(db.sent).toHaveLength(0); expect(db.row!.hold).not.toBe(first); expect(later).toHaveLength(1); await run(); expect(db.row!.status).toBe("done"); expect(db.asked).toHaveLength(2);
  });
  test("when it can't be handed on, the same request goes on as far as it gets", async () => { slow(); await begin({ ask: FLOW }); await run(); expect(db.handed.length).toBeGreaterThan(0); expect(db.row!.status).toBe("done"); });
  test("somebody can still stop it then", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }); slow(); let let_go = () => {}; db.wait = () => new Promise<void>((r) => { let_go = r; }); await begin({ ask: FLOW }); const going = run(); await vi.waitFor(() => expect(db.sent).toHaveLength(1)); Object.assign(db.row!, { hold: null, status: "stopped", error: "Stopped by Ann." }); await vi.advanceTimersByTimeAsync(6000); let_go(); await going; expect(db.sent.map((x) => x.cut)).toEqual([true]); expect(db.row!.error).toBe("Stopped by Ann.");
  });
  test("nobody else can hand one on, an old ticket is worth nothing, and one counts once", async () => {
    await begin(); later.length = 0; const post = (body: string, mark: string) => go.POST(new Request("https://climbos.test/api/council/go", { method: "POST", body, headers: { "x-climbos-mark": mark } })), sign = (b: string, key = "web") => createHmac("sha256", key).update(`council-go:${b}`).digest("base64url"), ticket = (x: Any = {}) => JSON.stringify({ token: "t", team, uuid: UUID, hold: db.row!.hold, leg: 1, until: Date.now() + 60_000, ...x });
    for (const [body, mark] of [[ticket(), "x"], [ticket(), sign(ticket(), "other")], [ticket({ until: Date.now() - 1 }), null], ["{}", null], ["no", null]] as const) expect((await post(body, mark ?? sign(body))).status).toBe(403); const good = ticket(); expect((await post(good, sign(good))).status).toBe(202); expect(later).toHaveLength(1); expect((await post(good, sign(good))).status).toBe(409); expect(later).toHaveLength(1);
  });
});

describe("a second one", () => {
  const before = { uuid: "r0", title: "First", date: 1, kind: "page", points: [{ ref: "ui 1", title: "Old point", do: "Do it", quote: "", on: "", seen: "s", check: "c", at: "" }], closed: [{ title: "Closed point", do: "Never", quote: "", on: "" }] };
  test("knows the earlier points, never raises what was closed, and says afterwards what became of them", async () => {
    db.before = before; await begin({ follows: "r0" }); expect(db.row!.follows).toBe("r0"); await run(); expect(db.sent[0]!.words).toContain("Old point"); expect(db.sent[0]!.words).toContain("Closed point"); expect(whos().at(-1)).toBe("compare"); expect(db.row).toMatchObject({ status: "done", left: [], compared: { uuid: "r0", points: [{ ref: "ui 1", now: "fixed" }] } });
  });
  test("the review is done before that is known, and another try asks for it alone", async () => { const { ClaudeError } = await import("@climbos/engine"); db.before = before; db.fail = (who) => (who === "compare" ? new ClaudeError("Claude declined this request.") : null); await begin({ follows: "r0" }); await run(); expect(db.row).toMatchObject({ status: "done", left: ["compared"], error: "Claude declined this request." }); db.fail = null; db.sent = []; await again(); await run(); expect(whos()).toEqual(["compare"]); expect(db.row!.left).toEqual([]); });
});

describe("afterwards", () => {
  const ready = async () => { await begin(); await run(); db.sent = []; db.calls = []; }, ask = (x: Any = {}) => custom["council.ask"](asking, { team, uuid: UUID, member: "ui", point: 1, question: "Why this?", ...x } as never);
  test("a member answers from the same pictures, and the answer is kept", async () => { await ready(); expect(await ask()).toEqual({ answer: "Because nobody knows what it opens." }); expect(db.sent).toMatchObject([{ who: "answer:ui", pictures: 3, act: { id: `asked:${UUID}`, label: "Asked the council about shop.example", kind: "council" } }]); expect(db.row!.questions).toMatchObject([{ member: "ui", point: 1, answer: "Because nobody knows what it opens." }]); });
  test("the same question asked twice is paid once, and another one isn't mistaken for it", async () => { await ready(); await ask(); expect(await ask({ question: " Why this? " })).toEqual({ answer: "Because nobody knows what it opens." }); expect(db.sent).toHaveLength(1); await ask({ question: "And then?" }); await ask({ member: "web" }); expect(db.sent).toHaveLength(3); });
  test("a question that fails is taken back, so that it can be asked again", async () => { await ready(); const { ClaudeError } = await import("@climbos/engine"); db.fail = () => new ClaudeError("Claude declined this request."); expect(await said(ask())).toBe("Claude declined this request."); expect(db.row!.questions).toEqual([]); });
  test("the text for a coding tool has the points that were chosen, in their order, and no one's name", async () => {
    await ready(); const all = (await custom["council.fix"](asking, { team, uuid: UUID } as never)).text, one = (await custom["council.fix"](asking, { team, uuid: UUID, points: ["web 1"] } as never)).text; expect(all).toContain("Fix 3 points"); expect(one).toContain("By web"); expect(one).not.toContain("By ui"); expect(one).toContain("the button “Buy a jacket”"); expect(all).not.toMatch(/Mateo|Priya|team1/); expect(db.sent).toHaveLength(0); expect(await said(custom["council.fix"](asking, { team, uuid: UUID, points: ["nobody 9"] } as never))).toBe("Choose a point to change.");
  });
  test("a picture has an address of climbOS's own", async () => { expect(await custom["council.image"](asking, { team, uuid: UUID, name: "S1" } as never)).toBe(`/api/council/${UUID}/S1?team=team1`); expect(await said(custom["council.image"](asking, { team, uuid: UUID, name: "../x" } as never))).toBe("That picture isn’t there."); });
});

describe("what it takes", () => {
  const cost = (ask: Any, members = ["ui", "web", "product", "art", "access"], x: Any = {}) => custom["council.cost"](asking, { team, ask, members, ...x } as never);
  test("is said in whole credits and in seconds, more for more members, rivals and a flow", async () => {
    const page = await cost(PAGE), many = await cost(PAGE, ["ui", "web", "product", "art", "access", "brand", "systems"]), rivals = await cost({ ...PAGE, rivals: ["r.example"] }), flow = await cost(FLOW); for (const c of [page, many, rivals, flow]) { expect(Number.isInteger(c.credits)).toBe(true); expect(c.seconds[0]).toBeLessThan(c.seconds[1]); } expect(page.credits).toBeGreaterThan(20); expect(page.credits).toBeLessThan(120); for (const c of [many, rivals, flow]) expect(c.credits).toBeGreaterThan(page.credits); expect(flow.seconds[1]).toBeGreaterThan(page.seconds[1]); expect((await cost({ ...PICTURES(0) })).credits).toBeGreaterThan(0);
  });
  test("the guide is always the same, whoever plays the team's visitors", async () => { const was = use.visitors, usual = (await cost(FLOW)).credits; use.visitors = "claude-opus-5-6"; try { expect((await cost(FLOW)).credits).toBe(usual); } finally { use.visitors = was; } });
  test("can be asked while the form is half filled", async () => { expect((await cost({ kind: "page", url: "", about: { who: "", task: "" } }, [])).credits).toBeGreaterThan(0); });
  test("a question takes a few credits", async () => { const c = await custom["council.askCost"](asking, { team, uuid: UUID } as never).catch(() => null); expect(c).toBeNull(); await begin(); await run(); const { credits } = await custom["council.askCost"](asking, { team, uuid: UUID } as never); expect(credits).toBeGreaterThan(0); expect(credits).toBeLessThan(30); });
});
void runCouncil;
