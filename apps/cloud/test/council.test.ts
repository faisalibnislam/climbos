// The Design council's half of the backend: who may use it, that it and the marketing critics never meet, one run at a time, what is kept as it comes, and nothing left behind.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { b64url, DAY, HOUR, MINUTE } from "../convex/lib";
import { council, FLOW, jpeg, open, PAGE, TOOK, says } from "./council";
import { at, done, id, join, NOW, said, settings, start, type T, type Who } from "./reviews";

beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, settings, { SEAL_KEY: b64url(new Uint8Array(32).fill(7)) }); });
afterEach(() => { vi.useRealTimers(); });
const CLOSED = "forbidden: The Design council isn’t open for this team yet.", GONE = "not_found: That review doesn’t exist.";
const rows = (t: T) => t.run(async (c) => { const n = async (table: "reviews" | "reviewParts" | "reviewShots" | "notifications" | "threads") => (await c.db.query(table).collect()).length; return [await n("reviews"), await n("reviewParts"), await n("reviewShots"), await n("notifications"), await n("threads"), (await c.db.system.query("_storage").collect()).length]; });
const get = (t: T, r: { token: string; team: Id<"teams">; uuid: string }) => t.query(i.council.get, r);
const outbox = (t: T) => t.run(async (c) => (await c.db.query("outbox").collect()).map((m) => ({ to: m.to, subject: m.subject, text: m.text })));

describe("the door", () => {
  test("closed for everyone until climbOS's owner opens it, for one team or for all", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", { staff: true }), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), sees = (w: Who) => said(t.query(i.council.list, at(w))), tools = async (w: Who) => (await t.query(i.auth.me, { token: w.token })).teams[0]!.tools;
    expect(await sees(ann)).toBe(CLOSED); expect(await tools(ann)).not.toContain("council"); expect(await said(council(t, ann, { upTo: "made" }))).toBe(CLOSED);
    await t.mutation(i.doors.setTeam, { token: boss.token, team: ann.team, door: "council", open: true }); expect([await sees(ann), await sees(bob)]).toEqual(["ok", CLOSED]); expect(await tools(ann)).toContain("council");
    expect((await t.query(i.doors.list, { token: boss.token })).teams).toMatchObject([{ name: "ann@x.test", council: true, critics: false }]);
    await t.mutation(i.doors.setAll, { token: boss.token, door: "council", open: true }); expect(await sees(bob)).toBe("ok"); expect((await t.query(i.teams.get, at(bob))).doors).toMatchObject({ council: true, critics: true });
  });
  test("closed again, what was made stays: it can be deleted and its link turned off, and nothing else", async () => {
    const t = start(), ann = await open(t), r = await council(t, ann); await t.mutation(i.council.share, { ...r, on: true }); await t.run((c) => c.db.patch(ann.team, { doors: {} }));
    expect(await said(get(t, r))).toBe(CLOSED); expect(await said(t.mutation(i.council.share, { ...r, on: false }))).toBe("ok"); expect(await said(t.mutation(i.council.remove, r))).toBe("ok"); expect(await rows(t)).toEqual([0, 0, 0, 0, 0, 0]);
  });
  test("programs can't use it, viewers read, and another team finds nothing", async () => {
    const t = start(), ann = await open(t), bob = await open(t, "bob@x.test"), eve = await join(t, "eve@x.test", { into: ann, role: "viewer" }), r = await council(t, ann);
    expect(await said(t.query(i.council.list, { token: "cos_live_x", team: ann.team }))).toMatch(/^signed_out/); expect(await said(get(t, { ...r, ...at(eve) }))).toBe("ok"); expect(await said(get(t, { ...r, ...at(bob) }))).toBe(GONE);
    expect(await said(council(t, eve, { n: 2, upTo: "made" }))).toMatch(/^forbidden/); expect(await said(t.mutation(i.council.mark, { ...r, ...at(eve), member: "ui", point: 1, as: "done" }))).toMatch(/^forbidden/); expect(await said(t.mutation(i.council.stop, { ...r, ...at(eve) }))).toMatch(/^forbidden/);
  });
});

describe("the council and the critics", () => {
  test("lists, points to do and counts of one never show the other", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", { staff: true }), ann = await open(t), c = await done(t, ann, { n: 1 }), d = await council(t, ann, { n: 2 });
    await t.mutation(i.council.mark, { ...d, member: "ui", point: 1, as: "done" }); await t.mutation(i.council.useful, { ...d, member: "ui", point: 1, useful: true });
    expect((await t.query(i.reviews.list, at(ann))).reviews.map((r) => r.uuid)).toEqual([c.uuid]); expect((await t.query(i.council.list, at(ann))).reviews.map((r) => r.uuid)).toEqual([d.uuid]);
    expect((await t.query(i.reviews.todo, at(ann))).projects.map((p) => p.uuid)).toEqual([c.uuid]); expect((await t.query(i.admin.critics, { token: boss.token })).map((x) => x.critic).sort()).toEqual(["copy", "offer"]);
  });
  test("neither's functions touch a review of the other", async () => {
    const t = start(), ann = await open(t), c = await done(t, ann, { n: 1 }), d = await council(t, ann, { n: 2 }), h = { hold: "h" };
    for (const [name, work] of Object.entries({
      get: () => t.query(i.reviews.get, d), claim: () => t.mutation(i.reviews.claim, { ...d, ...h }), mark: () => t.mutation(i.reviews.mark, { ...d, critic: "ui", point: 1, as: "done" }), ask: () => t.mutation(i.reviews.ask, { ...d, id: id(9), critic: "ui", question: "Why?" }), rename: () => t.mutation(i.reviews.rename, { ...d, title: "x" }), remove: () => t.mutation(i.reviews.remove, d), share: () => t.mutation(i.reviews.share, { ...d, on: true }), image: () => t.query(i.reviews.image, { ...d, name: "S1" }), halt: () => t.mutation(i.reviews.halt, d),
      theirs: () => get(t, c), marks: () => t.mutation(i.council.mark, { ...c, member: "copy", point: 1, as: "done" }), claims: () => t.mutation(i.council.claim, { ...c, ...h }), removes: () => t.mutation(i.council.remove, c), shares: () => t.mutation(i.council.share, { ...c, on: true }), next: () => t.query(i.council.next, c),
    })) expect([name, await said(work())]).toEqual([name, GONE]);
  });
  test("a review can't follow one of the other's, and an id of the other's can't be started again", async () => {
    const t = start(), ann = await open(t), c = await done(t, ann, { n: 1 }), d = await council(t, ann, { n: 2, follows: c.uuid }); expect((await get(t, d)).follows).toBeNull();
    expect(await said(council(t, ann, { n: 1, upTo: "made" }))).toBe("invalid: That review can’t be started."); expect(await said(done(t, ann, { n: 2 }))).toBe("invalid: That review can’t be started."); const e = await done(t, ann, { n: 3, follows: d.uuid }); expect((await t.query(i.reviews.get, e)).follows).toBeNull();
  });
  test("deleting the critics' part of a project leaves the council's, and deleting the project takes both", async () => {
    const t = start(), ann = await open(t); await done(t, ann, { n: 1 }); const d = await council(t, ann, { n: 2 });
    await t.mutation(i.reviews.removeSite, { ...at(ann), host: "shop.example" }); expect(await said(get(t, d))).toBe("ok"); expect((await t.query(i.reviews.list, at(ann))).reviews).toHaveLength(0);
    await t.mutation(i.projects.remove, { ...at(ann), hosts: ["shop.example"] } as never); await t.finishAllScheduledFunctions(vi.runAllTimers); expect((await rows(t)).slice(0, 3)).toEqual([0, 0, 0]);
  });
});

describe("a run", () => {
  test("the same id twice is one review, and only one run has it", async () => {
    const t = start(), ann = await open(t), r = await council(t, ann, { upTo: "claimed" }); await council(t, ann, { upTo: "made" }); expect((await t.query(i.council.list, at(ann))).reviews).toHaveLength(1);
    expect(await t.mutation(i.council.claim, { ...r, hold: "other" })).toBe(false); expect(await said(t.mutation(i.council.keepTake, { ...r, hold: "other", member: "ui", body: "{}" }))).toMatch(/^gone/);
    vi.setSystemTime(NOW + 7 * MINUTE); expect((await get(t, r)).status).toBe("stopped"); expect(await t.mutation(i.council.claim, { ...r, hold: "other" })).toBe(true); expect(await said(t.mutation(i.council.keepTake, { ...r, hold: "h", member: "ui", body: "{}" }))).toMatch(/^gone/);
  });
  test("a team without credit hears so before anything is opened", async () => {
    const t = start(), ann = await open(t), r = await council(t, ann, { upTo: "made" }); await t.run((c) => c.db.patch(ann.team, { balance: 0 })); expect(await said(t.mutation(i.council.claim, { ...r, hold: "h" }))).toMatch(/^credit: This team has no credits left/); await t.mutation(i.council.refuse, { ...r, error: "No credits." }); expect(await get(t, r)).toMatchObject({ status: "stopped", error: "No credits." });
  });
  test("it can be handed on to a request of its own: the one before may then keep nothing", async () => {
    const t = start(), ann = await open(t), r = await council(t, ann, { upTo: "claimed" }); vi.setSystemTime(NOW + 4 * MINUTE); await t.mutation(i.council.onward, { ...r, hold: "h", next: "h2" });
    expect([await t.query(i.council.running, { ...r, hold: "h" }), await t.query(i.council.running, { ...r, hold: "h2" })]).toEqual([false, true]); expect(await said(t.mutation(i.council.onward, { ...r, hold: "h", next: "h3" }))).toMatch(/^gone/); vi.setSystemTime(NOW + 9 * MINUTE); expect((await get(t, r)).status).toBe("working");
  });
  test("what is asked is held to what a review may take", async () => {
    const t = start(), ann = await open(t), make = (x: object) => said(t.mutation(i.council.create, { ...at(ann), uuid: id(1), title: "x", kind: "page", ask: JSON.stringify(PAGE), members: ["ui", "web", "art"], ...x } as never)), NO = "invalid: That review can’t be started.";
    for (const x of [{ members: ["ui", "web"] }, { members: ["ui", "ui", "web"] }, { members: ["ui", "web", "copy"] }, { ask: "{}" }, { kind: "flow" }, { ask: JSON.stringify({ ...PAGE, rivals: Array(4).fill("https://r.example/") }) }, { ask: JSON.stringify({ ...PAGE, x: "y".repeat(70_000) }) }, { uuid: "short" }]) expect([x, await make(x)]).toEqual([x, NO]);
    expect(await make({ host: "~aaaaaaaaaaaa" })).toMatch(/^not_found/); expect(await make({})).toBe("ok");
  });
  test("a team that starts one after the other is asked to wait", async () => {
    const t = start(), ann = await open(t); for (let n = 1; n <= 30; n++) await council(t, ann, { n, upTo: "made" }); expect(await said(council(t, ann, { n: 31, upTo: "made" }))).toMatch(/^slow_down: This team has started 30 design reviews/); vi.setSystemTime(NOW + HOUR + 1); expect(await said(council(t, ann, { n: 31, upTo: "made" }))).toBe("ok");
  });
  test("stopped by a person it stays with what was said, and goes on from there; only an admin stops somebody else's", async () => {
    const t = start(), ann = await open(t), bob = await join(t, "bob@x.test", { into: ann }), cat = await join(t, "cat@x.test", { into: ann }), r = await council(t, bob, { upTo: "takes" });
    expect(await said(t.mutation(i.council.stop, { ...r, ...at(cat) }))).toBe("forbidden: Only the person who started this, or an admin, can stop it."); await t.mutation(i.council.stop, { ...r, ...at(ann) });
    const now = await get(t, r); expect(now).toMatchObject({ status: "stopped", error: "Stopped by ann. What was said so far is kept.", now: null }); expect(now.review.takes).toHaveLength(3); expect(await t.query(i.council.running, { ...r, hold: "h" })).toBe(false); expect(await said(t.mutation(i.council.broke, { ...r, hold: "h", error: "x" }))).toMatch(/^gone/);
    expect(await t.mutation(i.council.claim, { ...r, hold: "h2" })).toBe(true); expect((await get(t, r)).error).toBeNull();
  });
  test("stopping one that is done or never ran changes nothing", async () => { const t = start(), ann = await open(t), r = await council(t, ann); await t.mutation(i.council.stop, r); expect(await get(t, r)).toMatchObject({ status: "done", error: null }); });
  test("without those who are missing it needs three answers, and still says who is missing", async () => {
    const t = start(), ann = await open(t), of = async (n: number, takes: typeof TOOK) => { const r = await council(t, ann, { n, takes, members: ["product", "ui", "web", "art"], upTo: "takes" }); await t.mutation(i.council.broke, { ...r, hold: "h", error: "x" }); return r; }, few = await of(1, { ui: TOOK.ui! }), some = await of(2, TOOK);
    expect(await said(t.mutation(i.council.claim, { ...few, hold: "h2", without: true }))).toBe("invalid: At least three members have to answer first."); expect(await t.mutation(i.council.claim, { ...some, hold: "h2", without: true })).toBe(true);
    expect(await get(t, some)).toMatchObject({ without: true, missing: ["art"], now: { step: "replying" }, review: { members: ["product", "ui", "web", "art"] } }); await t.mutation(i.council.broke, { ...some, hold: "h2", error: "x" }); await t.mutation(i.council.claim, { ...some, hold: "h3" }); expect(await get(t, some)).toMatchObject({ without: false, now: { step: "judging", member: ["art"], at: 3, of: 4 } });
  });
});

describe("while it runs", () => {
  test("it says what is being done, by whom, and how far it is", async () => {
    const t = start(), ann = await open(t), r = await council(t, ann, { upTo: "made" }), h = { ...r, hold: "h" }, now = async () => (await get(t, r)).now; expect(await now()).toEqual({ step: "opening", words: "Opening the page on a computer and a phone" }); await t.mutation(i.council.claim, h);
    await t.mutation(i.council.keepMaterial, { ...h, material: '{"title":"","text":"","shots":[]}', shots: [] }); expect(await now()).toEqual({ step: "judging", member: ["product"], at: 0, of: 3, words: "Helena looks at it first" });
    const take = (member: string) => t.mutation(i.council.keepTake, { ...h, member, body: JSON.stringify({ member, verdict: "v", points: [] }) }); await take("product"); expect(await now()).toEqual({ step: "judging", member: ["ui", "web"], at: 1, of: 3, words: "Mateo and Priya are looking at it" }); await take("ui"); await take("web");
    expect(await now()).toEqual({ step: "replying", words: "Looking for where they disagree" }); await t.mutation(i.council.keepClash, { ...h, body: JSON.stringify({ topic: "x", first: { member: "ui", says: "a" }, second: { member: "web", says: "b" } }) }); expect(await now()).toEqual({ step: "replying", member: ["ui", "web"], words: "Mateo and Priya answer each other" });
    for (const member of ["ui", "web"]) await t.mutation(i.council.keepReply, { ...h, member, body: JSON.stringify({ member, moved: false, says: "x" }) }); expect(await now()).toEqual({ step: "concluding", words: "The council decides what to do first" });
  });
  test("whoever didn't answer in time isn't waited for, until somebody tries again", async () => {
    const t = start(), ann = await open(t), r = await council(t, ann, { takes: { product: TOOK.product!, web: TOOK.web! }, members: ["ui", "product", "web", "art"], upTo: "takes" }), h = { ...r, hold: "h" }; await t.mutation(i.council.leave, { ...h, member: "ui" }); await t.mutation(i.council.leave, { ...h, member: "ui" });
    expect(await get(t, r)).toMatchObject({ away: ["ui"], missing: ["ui", "art"], now: { step: "judging", member: ["art"], at: 2, of: 3 } }); expect(await said(t.mutation(i.council.leave, { ...h, member: "brand" }))).toMatch(/^invalid/); expect(await said(t.mutation(i.council.leave, { ...h, hold: "x", member: "art" }))).toMatch(/^gone/);
    await t.mutation(i.council.leave, { ...h, member: "art" }); expect((await get(t, r)).now).toMatchObject({ step: "replying" }); await t.mutation(i.council.broke, { ...h, error: "x" }); await t.mutation(i.council.claim, h); expect(await get(t, r)).toMatchObject({ away: [], now: { member: ["ui", "art"], of: 4 } });
  });
  test("when nobody disagrees it goes straight to the conclusion", async () => { const t = start(), ann = await open(t), r = await council(t, ann, { upTo: "takes" }); await t.mutation(i.council.keepClash, { ...r, hold: "h", body: "null" }); expect(await get(t, r)).toMatchObject({ now: { step: "concluding" }, review: { clash: null } }); });
  test("a flow: each device's pictures are there as soon as it is through", async () => {
    const t = start(), ann = await open(t), r = await council(t, ann, { ask: FLOW, upTo: "claimed" }), h = { ...r, hold: "h" }; expect((await get(t, r)).now).toEqual({ step: "walking", at: 0, of: 2, words: "Walking through it on a computer and a phone" });
    const shot = { id: "S1", device: "desktop", width: 1280, height: 800, at: "step", step: { n: 1, url: "https://shop.example/", did: "", answered: "" } }; await t.mutation(i.council.keepWalk, { ...h, device: "desktop", body: JSON.stringify({ walk: { device: "desktop", ended: "done", why: "" }, shots: [shot] }), shots: [{ name: "S1", file: await jpeg(t) }] });
    const mid = await get(t, r); expect(mid.now).toEqual({ step: "walking", device: "phone", at: 1, of: 2, words: "The computer is through. Still walking on a phone" }); expect(mid.review.material.shots).toEqual([shot]); expect(mid.shots).toEqual(["S1"]); expect(mid.read).toBe(false); expect(mid.walked).toEqual(["desktop"]); expect(await t.query(i.council.image, { ...r, name: "S1" })).toMatch(/^https?:/);
    await t.mutation(i.council.keepWalk, { ...h, device: "phone", body: JSON.stringify({ walk: { device: "phone", ended: "stuck", why: "It didn’t open." }, shots: [] }), shots: [] }); expect((await get(t, r)).now).toMatchObject({ step: "opening" });
    // The screens of the way stay when the rest is kept.
    await t.mutation(i.council.keepMaterial, { ...h, material: JSON.stringify({ title: "", text: "", shots: [shot] }), shots: [{ name: "R1", file: await jpeg(t, "rival") }] }); expect((await get(t, r)).shots.sort()).toEqual(["R1", "S1"]); expect((await rows(t))[5]).toBe(2);
  });
  test("what stands on a picture is only sent to whoever asks for it, and the page knows that something was measured", async () => {
    const t = start(), ann = await open(t), r = await council(t, ann), light = await get(t, r), full = await t.query(i.council.get, { ...r, things: true }); expect(light.review.material.shots[0]!.things).toBeUndefined(); expect(full.review.material.shots[0]!.things).toMatchObject([{ text: "Buy", contrast: 3.1 }]);
  });
  test("a picture's name and what is on it are checked", async () => {
    const t = start(), ann = await open(t), r = await council(t, ann, { upTo: "claimed" }), keep = async (name: string, things = "[]") => said(t.mutation(i.council.keepMaterial, { ...r, hold: "h", material: "{}", shots: [{ name, file: await jpeg(t), things }] })); for (const name of ["U1", "S0", "S100", "R4", "../x"]) expect([name, await keep(name)]).toEqual([name, "invalid: Those pictures can’t be kept."]); expect(await keep("S1", "x".repeat(200_001))).toBe("invalid: Those pictures can’t be kept."); expect(await keep("S24")).toBe("ok");
  });
});

describe("pictures somebody adds", () => {
  const upload = async (t: T, who: Who, x: { mime?: string; size?: number; team?: Id<"teams">; linked?: boolean } = {}) => t.run(async (c) => c.db.insert("assets", { team: x.team ?? who.team, file: await c.storage.store(new Blob(["pic"])), name: "a.png", mime: x.mime ?? "image/png", size: x.size ?? 3, by: who.user, at: NOW, linked: x.linked ?? false }));
  const make = (t: T, who: Who, pictures: Id<"assets">[], count = pictures.length) => said(t.mutation(i.council.create, { ...at(who), uuid: id(1), title: "App", kind: "pictures", ask: JSON.stringify({ kind: "pictures", of: "app", count, about: PAGE.about, freedom: "keep" }), members: ["ui", "web", "art"], pictures }));
  test("up to ten of the team's own, 10 MB each and 40 MB together, and they belong to the review from then on", async () => {
    const t = start(), ann = await open(t), bob = await open(t, "bob@x.test"), MB = 1024 * 1024;
    expect(await make(t, ann, [await upload(t, bob)])).toMatch(/^not_found/); expect(await make(t, ann, [await upload(t, ann, { mime: "image/svg+xml" })])).toBe("invalid: Use PNG, JPEG or WebP pictures."); expect(await make(t, ann, [await upload(t, ann, { size: 10 * MB + 1 })])).toBe("too_big: A picture can be 10 MB at most."); expect(await make(t, ann, [await upload(t, ann, { linked: true })])).toMatch(/^invalid/);
    const five = await Promise.all(Array.from({ length: 5 }, () => upload(t, ann, { size: 9 * MB }))); expect(await make(t, ann, five)).toBe("too_big: All pictures together can be 40 MB at most."); expect(await make(t, ann, [five[0]!, five[0]!])).toBe("invalid: Add each picture once."); expect(await make(t, ann, [five[0]!], 2)).toMatch(/^invalid/); expect(await make(t, ann, [])).toMatch(/^invalid/);
    expect(await make(t, ann, five.slice(0, 2))).toBe("ok"); expect(await t.run(async (c) => [await c.db.get(five[0]!), (await c.db.query("reviewShots").collect()).map((s) => s.name)])).toEqual([null, ["U1", "U2"]]);
  });
  test("of a post or an ad come with their words, at a place that fits, and the next review starts from both", async () => {
    const t = start(), ann = await open(t), r = { ...at(ann), uuid: id(1) }, ask = (of: string, post?: object) => ({ kind: "pictures", of, count: 1, about: PAGE.about, freedom: "keep", ...(post ? { post } : {}) }), add = async (a: object, uuid = id(1)) => said(t.mutation(i.council.create, { ...at(ann), uuid, title: "Ad on Facebook and Instagram", kind: "pictures", ask: JSON.stringify(a), members: ["art", "brand", "writing"], pictures: [await upload(t, ann)] })), post = { where: "meta", text: "From $89", headline: "Dry", button: "Shop now" };
    for (const bad of [ask("ad", { ...post, where: "instagram" }), ask("social", post), ask("app", post), ask("ad", { ...post, text: "x".repeat(5001) })]) expect(await add(bad)).toBe("invalid: That review can’t be started."); expect(await add(ask("social"), id(2))).toBe("ok"); expect(await add(ask("ad", post))).toBe("ok"); expect((await get(t, r)).review.ask).toMatchObject({ of: "ad", post });
    const h = { ...r, hold: "h" }, about = says("Late price", { shot: "", spot: null, quote: "From $89", words: "text" }); await t.mutation(i.council.claim, h); await t.mutation(i.council.keepMaterial, { ...h, material: '{"title":"","text":"","shots":[]}', shots: [{ name: "S1", file: await jpeg(t) }] }); for (const member of ["art", "brand", "writing"]) await t.mutation(i.council.keepTake, { ...h, member, body: JSON.stringify({ member, verdict: "v", points: [about] }) });
    await t.mutation(i.council.keepAdvice, { ...h, body: JSON.stringify({ verdict: "revise", do_first: "x", why: "w", ranked: ["art 1"], disagreements: [], agree: [], open: [], bolder: [] }), first: "x", verdict: "revise" }); expect(await t.query(i.council.next, r)).toMatchObject({ ask: { of: "ad", post }, points: [{ at: "In the main text" }, {}, {}] });
  });
  test("as they were sent, they go once climbOS has drawn its own, and those go with the review", async () => {
    const t = start(), ann = await open(t), r = { ...at(ann), uuid: id(1) }, pictures = [await upload(t, ann)]; expect(await make(t, ann, pictures)).toBe("ok"); expect((await get(t, r)).now).toEqual({ step: "opening", words: "Preparing the pictures" }); await t.mutation(i.council.claim, { ...r, hold: "h" }); expect((await get(t, r)).shots).toEqual([]);
    await t.mutation(i.council.keepMaterial, { ...r, hold: "h", material: "{}", shots: [{ name: "S1", file: await jpeg(t) }] }); expect((await rows(t))[5]).toBe(1); await t.mutation(i.council.remove, r); expect(await rows(t)).toEqual([0, 0, 0, 0, 0, 0]);
  });
});

describe("a finished one", () => {
  test("says what was found, and the list shows the verdict and what to do first, page by page and by project", async () => {
    const t = start(), ann = await open(t), r = await council(t, ann); expect(await get(t, r)).toMatchObject({ status: "done", now: null, more: null, missing: [], points: { of: 3, done: 0, later: 0, no: 0 }, host: "shop.example", by: "ann", mayDelete: true, review: { title: "Design 1", members: ["product", "ui", "web"], advice: { do_first: "Name the reader" }, clash: { topic: "The headline" }, replies: [{ member: "ui" }, { member: "web" }], date: NOW } });
    for (let n = 2; n <= 53; n++) { vi.setSystemTime(NOW + n * 200_000); await council(t, ann, { n, upTo: "made", ...(n % 2 ? { host: "other.example" } : {}) }); }
    const first = await t.query(i.council.list, at(ann)); expect(first.reviews).toHaveLength(50); expect(first.reviews[0]).toMatchObject({ uuid: id(53), status: "new", members: ["product", "ui", "web"], verdict: null }); const rest = await t.query(i.council.list, { ...at(ann), cursor: first.cursor! }); expect(rest.reviews).toHaveLength(3); expect(rest.cursor).toBeNull(); expect(rest.reviews.at(-1)).toMatchObject({ uuid: r.uuid, verdict: "revise", first: "Name the reader", project: "shop.example" });
    expect((await t.query(i.council.list, { ...at(ann), host: "other.example" })).reviews).toHaveLength(26);
  });
  test("a point is marked with a note, opened again, and given to somebody, who hears of it", async () => {
    const t = start(), ann = await open(t), bob = await join(t, "bob@x.test", { into: ann }), eve = await join(t, "eve@x.test"), r = await council(t, ann), mark = (x: object) => t.mutation(i.council.mark, { ...r, member: "ui", point: 1, ...x } as never);
    expect(await mark({ as: "no", note: " Our brand " })).toEqual({ of: 3, done: 0, later: 0, no: 1 }); expect((await get(t, r)).marks).toEqual({ "ui 1": { as: "no", note: "Our brand", by: "ann", at: NOW } });
    await mark({ owner: bob.user }); const now = await get(t, r); expect(now.owners).toEqual({ "ui 1": { id: bob.user, name: "bob" } }); expect(now.marks["ui 1"]!.as).toBe("no"); expect(await t.query(i.comments.inbox, at(bob))).toMatchObject({ unread: 1, items: [{ kind: "point", review: "Design 1", text: "Gap", href: `/app/council/reviews/${r.uuid}` }] });
    await mark({ owner: bob.user }); expect((await t.query(i.comments.inbox, at(bob))).items).toHaveLength(1); await mark({ as: null, owner: null }); expect(await get(t, r)).toMatchObject({ marks: {}, owners: {}, points: { no: 0 } });
    expect(await said(mark({ owner: eve.user }))).toBe("invalid: Choose someone in the team."); expect(await said(mark({ member: "product", point: 2, as: "done" }))).toMatch(/^not_found/); expect(await said(mark({ as: "done", note: "x".repeat(501) }))).toMatch(/^invalid/); expect(await said(mark({}))).toMatch(/^invalid/);
  });
  test("whether a point helped is each person's own", async () => { const t = start(), ann = await open(t), eve = await join(t, "eve@x.test", { into: ann, role: "viewer" }), r = await council(t, ann); await t.mutation(i.council.useful, { ...r, ...at(eve), member: "product", point: 2, useful: false }); expect([(await get(t, r)).useful, (await get(t, { ...r, ...at(eve) })).useful]).toEqual([{}, { "product 2": false }]); expect(await t.run(async (c) => (await c.db.query("criticCounts").collect()).length)).toBe(0); });
  test("a question is taken once, answered once, and only from a member who answered", async () => {
    const t = start(), ann = await open(t), r = await council(t, ann), q = { ...r, id: id(8), member: "ui", point: 1, question: "Why?" }; expect(await t.mutation(i.council.question, q)).toEqual({ state: "ask", answer: null }); expect(await t.mutation(i.council.question, q)).toEqual({ state: "wait", answer: null }); await t.mutation(i.council.answer, { ...r, id: id(8), answer: "Because." }); expect(await t.mutation(i.council.question, q)).toEqual({ state: "done", answer: "Because." });
    expect((await get(t, r)).questions).toMatchObject([{ member: "ui", point: 1, question: "Why?", answer: "Because.", by: "ann" }]); expect(await said(t.mutation(i.council.question, { ...q, id: id(7), member: "art" }))).toBe("not_found: That member isn’t at this review."); const run = await council(t, ann, { n: 2, upTo: "takes" }); expect(await said(t.mutation(i.council.question, { ...q, ...run }))).toBe("invalid: Ask the council when the review is done.");
  });
  test("a second one knows the points of the first and what was closed, and the form gets what it needs for it", async () => {
    const t = start(), ann = await open(t), r = await council(t, ann, { ask: { ...PAGE, background: "We sell jackets", brief: true } as never }); await t.mutation(i.council.mark, { ...r, member: "ui", point: 1, as: "no" }); await t.mutation(i.council.mark, { ...r, member: "web", point: 1, as: "done" });
    const next = await t.query(i.council.next, r); expect(next).toMatchObject({ follows: r.uuid, ask: PAGE, members: ["product", "ui", "web"], host: "shop.example", points: [{ ref: "product 1", title: "Start" }, { ref: "web 1", as: "done" }], closed: 1 }); expect(next.ask).not.toHaveProperty("background");
    const s = await council(t, ann, { n: 2, follows: r.uuid, left: ["compared"] }), now = await get(t, s); expect(now).toMatchObject({ follows: { uuid: r.uuid, there: true, closed: 1 }, more: "working", left: ["compared"], now: { step: "concluding", words: "Checking what became of the earlier points" } }); expect(now.before!.points[0]).toMatchObject({ seen: "Seen: Start", at: "Computer, top of the page" });
    await t.mutation(i.council.keepMore, { ...s, hold: "h", key: "compared", body: JSON.stringify({ uuid: r.uuid, title: "x", date: 1, points: [], fresh: [] }) }); expect(await get(t, s)).toMatchObject({ more: null, left: [], review: { compared: { uuid: r.uuid } } });
  });
  test("what two members say in different words counts once, and what the council set aside isn’t asked for", async () => {
    const t = start(), ann = await open(t), takes = { product: [says("Start"), says("Calm", { kind: "keep" })], ui: [says("Gap"), says("Say what you sell")], web: [says("Headline"), says("Shorter menu")] }, advice = { ranked: ["web 1", "product 1", "ui 1"], same: { "web 1": ["ui 2"] }, aside: [{ point: "web 2", why: "People know it." }] };
    const r = await council(t, ann, { takes, advice }); expect((await get(t, r)).points).toEqual({ of: 3, done: 0, later: 0, no: 0 }); expect((await t.query(i.council.next, r)).points.map((p) => p.ref)).toEqual(["product 1", "ui 1", "web 1"]);
    expect(await t.mutation(i.council.mark, { ...r, member: "web", point: 1, as: "no" })).toEqual({ of: 3, done: 0, later: 0, no: 1 }); expect(await t.query(i.council.next, r)).toMatchObject({ points: [{ ref: "product 1" }, { ref: "ui 1" }], closed: 1 });
    // The next council hears it in both members’ words, so that neither comes back.
    const s = await council(t, ann, { n: 2, follows: r.uuid, takes, upTo: "takes" }); expect((await get(t, s)).before!.closed.map((c) => c.title)).toEqual(["Say what you sell", "Headline"]); expect((await get(t, s)).follows!.closed).toBe(1);
  });
  test("deleting is for whoever made it and for admins", async () => { const t = start(), ann = await open(t), bob = await join(t, "bob@x.test", { into: ann }), r = await council(t, ann); expect((await get(t, { ...r, ...at(bob) })).mayDelete).toBe(false); expect(await said(t.mutation(i.council.remove, { ...r, ...at(bob) }))).toMatch(/^forbidden/); });
  test("a deleted team leaves nothing", async () => { const t = start(), ann = await open(t); await council(t, ann); await done(t, ann, { n: 2 }); const { eraseTeam } = await import("../convex/reviews"); await t.run(async (c) => { expect(await eraseTeam(c as never, ann.team)).toBe(true); }); expect((await rows(t)).slice(0, 3)).toEqual([0, 0, 0]); });
});

describe("its link", () => {
  test("opens with a password, a last day and downloads as any other, and never shows a rival's picture or the team's own talk", async () => {
    const t = start(), ann = await open(t), r = await council(t, ann); expect(await said(t.mutation(i.council.share, { ...(await council(t, ann, { n: 2, upTo: "takes" })), on: true }))).toBe("invalid: Share the review when it is done.");
    const { share, access } = await t.mutation(i.council.share, { ...r, on: true }), link = { share: share!, host: null }; expect(access).toEqual({ password: false, last: null, download: false }); await t.mutation(i.council.mark, { ...r, member: "ui", point: 1, as: "no", note: "Secret" });
    const seen = await t.query(i.reviews.view, link); expect(seen).toMatchObject({ panel: "council", title: "Design 1", download: false, shots: ["S1"], review: { advice: { do_first: "Name the reader" } } }); expect(JSON.stringify(seen)).not.toContain("Secret");
    expect(await t.query(i.reviews.sharedImage, { ...link, name: "S1" })).toMatch(/^https?:/); expect(await t.query(i.reviews.sharedImage, { ...link, name: "R1" })).toBeNull();
    await t.action(i.links.setAccess, { ...at(ann), kind: "council", id: r.uuid, password: "three copper spoons", last: { day: "2027-01-20", zone: "UTC" }, download: true }); expect(await t.query(i.reviews.view, link)).toEqual({ locked: true, brand: null }); expect(await t.query(i.reviews.sharedImage, { ...link, name: "S1" })).toBeNull(); expect((await get(t, r)).share).toMatchObject({ share, access: { password: true, download: true, last: { day: "2027-01-20" } } });
    vi.setSystemTime(NOW + 10 * DAY); expect(await t.query(i.reviews.view, link)).toBeNull();
  });
  test("stands among the team's public links as the council's own", async () => { const t = start(), ann = await open(t), r = await council(t, ann), c = await done(t, ann, { n: 2 }); await t.mutation(i.council.share, { ...r, on: true }); await t.mutation(i.reviews.share, { ...c, on: true }); expect((await t.query(i.shares.listed, at(ann))).links.map((l) => [l.id, l.kind]).sort()).toEqual([[r.uuid, "council"], [c.uuid, "review"]].sort()); for (const [kind, id] of [["council", c.uuid], ["review", r.uuid]] as const) expect(await said(t.mutation(i.links.keepAccess, { ...at(ann), kind, id, download: true }))).toBe(GONE); });
});

describe("when a long one is through", () => {
  const flow = (t: T, who: Who, x: object = {}) => council(t, who, { ask: FLOW, ...x });
  test("whoever started a flow hears of it by the bell and by email, and of a short one nobody does", async () => {
    const t = start(), ann = await open(t), bob = await join(t, "bob@x.test", { into: ann }), r = await flow(t, bob); expect(await t.query(i.comments.inbox, at(bob))).toMatchObject({ unread: 1, items: [{ kind: "reviewed", review: "Design 1", text: "Name the reader", href: `/app/council/reviews/${r.uuid}` }] });
    expect(await outbox(t)).toMatchObject([{ to: "bob@x.test", subject: "Your design review “Design 1” is ready" }]); expect((await outbox(t))[0]!.text).toContain(`https://climbos.test/app/council/reviews/${r.uuid}`); await council(t, bob, { n: 2 }); expect(await outbox(t)).toHaveLength(1);
  });
  test("one that stopped after a while says so, once for each try, and one that somebody stopped doesn't", async () => {
    const t = start(), ann = await open(t), r = await flow(t, ann, { upTo: "claimed" }); await t.mutation(i.council.broke, { ...r, hold: "h", error: "It didn’t open." }); expect(await outbox(t)).toHaveLength(0);
    await t.mutation(i.council.claim, { ...r, hold: "h" }); vi.setSystemTime(NOW + 3 * MINUTE); await t.mutation(i.council.broke, { ...r, hold: "h", error: "It didn’t open." }); expect(await outbox(t)).toMatchObject([{ subject: "Your design review “Design 1” stopped" }]); expect((await t.query(i.comments.inbox, at(ann))).items[0]).toMatchObject({ kind: "reviewed", stopped: true }); await t.mutation(i.council.claim, { ...r, hold: "h" }); vi.setSystemTime(NOW + 6 * MINUTE); await t.mutation(i.council.stop, r); expect(await outbox(t)).toHaveLength(1);
  });
  test("no email for whoever turned them off, and the bell still rings", async () => { const t = start(), ann = await open(t); await t.run((c) => c.db.patch(ann.user, { readyOff: true })); await flow(t, ann); expect(await outbox(t)).toHaveLength(0); expect((await t.query(i.comments.inbox, at(ann))).unread).toBe(1); });
  test("the news goes with the review", async () => { const t = start(), ann = await open(t), r = await flow(t, ann); await t.mutation(i.council.remove, r); expect(await rows(t)).toEqual([0, 0, 0, 0, 0, 0]); });
});

describe("comments", () => {
  const on = { review: true }, anchor = { kind: "point" as const, key: "ui 1" };
  test("a review of the council is talked about like one of the critics, behind its own door", async () => {
    const t = start(), ann = await open(t), bob = await join(t, "bob@x.test", { into: ann }), r = await council(t, ann), thread = await t.mutation(i.comments.start, { ...r, ...on, anchor, body: "Look", mentions: [bob.user] }); expect((await t.query(i.comments.inbox, at(bob))).items[0]).toMatchObject({ kind: "mention", href: `/app/council/reviews/${r.uuid}?thread=${thread}` });
    await t.run((c) => c.db.patch(ann.team, { doors: {} })); expect(await said(t.query(i.comments.of, { ...r, ...on }))).toBe(CLOSED); expect(await said(t.mutation(i.comments.reply, { ...at(ann), thread, body: "x", mentions: [] }))).toBe(CLOSED);
  });
});
test("what it costs stands under its own kind in Spending", async () => {
  const t = start(), ann = await open(t); await t.run((c) => c.db.insert("usage", { team: ann.team, ref: "r", model: "claude-sonnet-5-6", input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 5, charge: 7, customKey: false, act: `council:${id(1)}`, label: "Design review of shop.example with 5 members", kind: "council", by: ann.user, at: NOW }));
  expect((await t.query(i.spending.list, { ...at(ann), from: NOW - DAY, to: NOW + DAY })).lines.filter((l) => l.kind !== "credit")).toMatchObject([{ kind: "council", label: "Design review of shop.example with 5 members", amount: 7 }]);
});
