// A review by the marketing critics, and a question to one of them, that wait while a chat app does them on the person's own plan. The rules every such work follows are in chat-held.test.ts; here is what a review has besides: takes that are kept one by one, what comes after the advice, and who made it.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal as i } from "../convex/_generated/api";
import { DAY, HOUR, sha256 } from "../convex/lib";
import { at, done, id, join, NOW, said, settings, start, TAKES, type T, type Who } from "./reviews";

beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, settings); delete process.env.OWNER_EMAILS; });
afterEach(() => { vi.useRealTimers(); });
const APP = "Claude Desktop", R = id(1), Q = id(77);
/** The same person in the Mac app. Their team has no credit at all. */
async function onMac(t: T, who: Who): Promise<Who> { const token = `mac-${who.token}`, hash = await sha256(token); await t.run(async (c) => { await c.db.patch(who.team, { balance: 0 }); await c.db.insert("sessions", { hash, user: who.user, stage: "full", client: "mac", device: "Mac", createdAt: 1, seenAt: 1, provedAt: NOW, expiresAt: NOW * 2 }); }); return { ...who, token }; }
const boss = async (t: T) => { const web = await join(t, "boss@climbos.test", { staff: true }); return { web, mac: await onMac(t, web) }; };
const get = (t: T, w: Who) => t.query(i.reviews.get, { ...at(w), uuid: R }), jobOf = (t: T, w: Who, uuid: string) => t.query(i.localMcp.get, { ...at(w), uuid });
const make = (t: T, w: Who, chat?: string) => t.mutation(i.reviews.create, { ...at(w), uuid: R, title: "Shop", kind: "page", ask: JSON.stringify({ kind: "page", url: "https://shop.example/" }), seats: ["copy", "offer"], host: "shop.example", ...(chat ? { chat } : {}) });
const job = (t: T, w: Who, what: "review" | "asked", of: string, hold: string, app = APP) => t.mutation(i.localMcp.create, { ...at(w), kind: what, label: "Reviewed shop.example with 2 critics", app, input: JSON.stringify({ kind: what, uuid: R }), steps: 3, holds: { what, id: of, hold } });
const take = (t: T, w: Who, hold: string, critic: string, chat?: string) => t.mutation(i.reviews.keepTake, { ...at(w), uuid: R, hold, critic, body: JSON.stringify({ critic, verdict: "v", first: "f", points: TAKES[critic] }), ...(chat ? { chat } : {}) });
const advice = (t: T, w: Who, hold: string, left?: string[], chat?: string) => t.mutation(i.reviews.keepAdvice, { ...at(w), uuid: R, hold, body: JSON.stringify({ do_first: "Name the reader", rests_on: ["offer 1"], next: [], disagreements: [], agree: [], watch: "", why: "w" }), first: "Name the reader", ...(left ? { left } : {}), ...(chat ? { chat } : {}) });
const claim = (t: T, w: Who, hold: string, more: object = { chat: APP }) => t.mutation(i.reviews.claim, { ...at(w), uuid: R, hold, ...more });
async function handed(t: T, w: Who) { await make(t, w, APP); expect(await claim(t, w, "h1")).toBe(true); return await job(t, w, "review", R, "h1"); }

test("each take is kept as it comes, the advice ends nothing while something is left, and the last part ends the job", async () => {
  const t = start(), { mac } = await boss(t), j = await handed(t, mac); vi.setSystemTime(NOW + 9 * HOUR);
  await take(t, mac, j, "copy", APP); await take(t, mac, j, "copy", APP); expect(await get(t, mac)).toMatchObject({ status: "working", chat: APP, job: { uuid: j, mine: true, mayStop: true }, takes: [{ critic: "copy" }] }); expect((await t.query(i.reviews.list, at(mac))).reviews[0]).toMatchObject({ status: "working", answered: 1, chat: APP });
  await take(t, mac, j, "offer", "ChatGPT"); await advice(t, mac, j, ["reply:0:copy", "compared"], "ChatGPT"); expect(await get(t, mac)).toMatchObject({ status: "done", more: "working", job: { uuid: j } }); expect((await jobOf(t, mac, j)).status).toBe("waiting");
  const more = (key: string) => t.mutation(i.reviews.keepMore, { ...at(mac), uuid: R, hold: j, key, body: "null", chat: "ChatGPT" }); await more("reply:0:copy"); await more("compared"); expect(await get(t, mac)).toMatchObject({ status: "done", more: null, left: [], job: null, made: [APP, "ChatGPT"] });
  expect(await jobOf(t, mac, j)).toMatchObject({ status: "done", answers: "{}", question: null }); expect(await t.mutation(i.localMcp.save, { ...at(mac), uuid: j, answers: "{}", step: 5, result: "{}" })).toMatchObject({ status: "done" }); // what the web server says once more
  expect((await t.query(i.spending.list, { ...at(mac), from: NOW - DAY, to: NOW + DAY })).lines.filter((l) => l.kind !== "credit")).toMatchObject([{ kind: "critics", amount: 0, chat: APP }]);
});
test("one that stops keeps what was said, and goes on by a chat app, or for credits only when that is chosen", async () => {
  const t = start(), { web, mac } = await boss(t), j = await handed(t, mac); await take(t, mac, j, "copy", APP); await t.mutation(i.localMcp.save, { ...at(mac), uuid: j, answers: "{}", step: 4, error: "No use." });
  expect(await get(t, mac)).toMatchObject({ status: "stopped", error: "No use.", chat: APP, job: null, takes: [{ critic: "copy" }] }); expect(await said(claim(t, mac, "h2", {}))).toBe("invalid: Claude Desktop was doing this. Choose who does it now."); expect(await said(claim(t, mac, "h2", { credit: true }))).toMatch(/^credit/); expect(await said(claim(t, web, "h2"))).toMatch(/^forbidden/);
  await t.run((c) => c.db.patch(web.team, { balance: 1e7 })); expect(await claim(t, web, "h2", { credit: true })).toBe(true); await take(t, web, "h2", "offer"); await advice(t, web, "h2"); expect(await get(t, web)).toMatchObject({ status: "done", chat: null, made: [APP, "climbOS"] });
});
test("what comes after the advice can be stopped and taken up again, and the review stays done", async () => {
  const t = start(), { web, mac } = await boss(t), j = await handed(t, mac); await take(t, mac, j, "copy", APP); await take(t, mac, j, "offer", APP); await advice(t, mac, j, ["compared"], APP); await t.mutation(i.reviews.halt, { ...at(web), uuid: R });
  expect(await get(t, mac)).toMatchObject({ status: "done", more: "stopped", left: ["compared"], job: null }); expect((await jobOf(t, mac, j)).status).toBe("cancelled"); expect(await said(claim(t, mac, "h2", {}))).toMatch(/^invalid/); expect(await claim(t, mac, "h2")).toBe(true); const two = await job(t, mac, "review", R, "h2");
  await t.mutation(i.reviews.keepMore, { ...at(mac), uuid: R, hold: two, key: "compared", body: "null", chat: APP }); expect(await get(t, mac)).toMatchObject({ more: null, made: [APP] }); expect((await jobOf(t, mac, two)).status).toBe("done");
});
test("a review that climbOS began and a chat app ends names both, and one of climbOS's own names nobody", async () => {
  const t = start(), { web, mac } = await boss(t); await t.run((c) => c.db.patch(web.team, { balance: 1e7 })); await make(t, web); await claim(t, web, "h1", {}); await take(t, web, "h1", "copy"); expect((await get(t, web)).made).toBeNull(); await t.mutation(i.reviews.stop, { ...at(web), uuid: R, hold: "h1", error: "Busy" });
  await claim(t, mac, "h2"); const j = await job(t, mac, "review", R, "h2"); await take(t, mac, j, "offer", APP); await advice(t, mac, j, undefined, APP); expect(await get(t, mac)).toMatchObject({ status: "done", made: ["climbOS", APP] }); expect((await jobOf(t, mac, j)).status).toBe("done");
  const { share } = await t.mutation(i.reviews.share, { ...at(web), uuid: R, on: true }); expect(await t.query(i.reviews.view, { share: share!, host: null })).toMatchObject({ made: ["climbOS", APP] });
});
test("deleting a review ends its job and those of its questions", async () => {
  const t = start(), { mac } = await boss(t), j = await handed(t, mac); await t.mutation(i.reviews.remove, { ...at(mac), uuid: R }); expect((await jobOf(t, mac, j)).status).toBe("cancelled");
});

const ask = (t: T, w: Who, more: object = {}) => t.mutation(i.reviews.ask, { ...at(w), uuid: R, id: Q, critic: "copy", question: "Why?", ...more });
test("a question to a critic waits without credit, is answered once, and can be stopped", async () => {
  const t = start(), { web, mac } = await boss(t); await t.run((c) => c.db.patch(web.team, { balance: 1e7 })); await done(t, web); await t.run((c) => c.db.patch(web.team, { balance: 0 }));
  expect(await said(ask(t, web, { chat: APP, hold: "h1" }))).toMatch(/^forbidden/); expect(await said(ask(t, web))).toMatch(/^credit/); expect(await ask(t, mac, { chat: APP, hold: "h1" })).toEqual({ state: "ask", answer: null });
  expect(await said(job(t, mac, "asked", `${R}:${Q}`, "wrong"))).toMatch(/^gone/); const j = await job(t, mac, "asked", `${R}:${Q}`, "h1"); vi.setSystemTime(NOW + 9 * HOUR); expect((await get(t, mac)).questions).toMatchObject([{ id: Q, answer: null, chat: APP, job: { uuid: j, mine: true, mayStop: true } }]);
  const answer = (hold: string | undefined, words: string) => t.mutation(i.reviews.answer, { ...at(mac), uuid: R, id: Q, answer: words, ...(hold ? { hold, chat: "ChatGPT" } : {}) }); await answer(undefined, "Somebody else"); await answer("h1", "Too late"); expect((await get(t, mac)).questions[0]!.answer).toBeNull();
  await answer(j, "Because"); await answer(j, "Again"); expect((await get(t, mac)).questions).toMatchObject([{ answer: "Because", chat: "ChatGPT", job: null }]); expect(await jobOf(t, mac, j)).toMatchObject({ status: "done", answers: "{}" });
  // Another one, stopped from a browser: it is gone, so that it can be asked again and doesn't count.
  await ask(t, mac, { id: id(78), chat: APP, hold: "h2" }); const two = await job(t, mac, "asked", `${R}:${id(78)}`, "h2"); await t.mutation(i.reviews.halt, { ...at(web), uuid: R, id: id(78) }); expect((await get(t, mac)).questions).toHaveLength(1); expect((await jobOf(t, mac, two)).status).toBe("cancelled");
  await ask(t, mac, { id: id(79), chat: APP, hold: "h3" }); const three = await job(t, mac, "asked", `${R}:${id(79)}`, "h3"); await t.mutation(i.localMcp.save, { ...at(mac), uuid: three, answers: "{}", step: 3, error: "No use." }); expect((await get(t, mac)).questions).toHaveLength(1);
  await ask(t, mac, { id: id(80), chat: APP, hold: "h4" }); const four = await job(t, mac, "asked", `${R}:${id(80)}`, "h4"); await t.mutation(i.reviews.remove, { ...at(mac), uuid: R }); expect((await jobOf(t, mac, four)).status).toBe("cancelled");
});
