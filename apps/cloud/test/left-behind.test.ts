// Limits that must not cut a decision short, and words that must go with what they came from: long projects with several tools, links that are public, lines beside a brief, notes, and tries that cost nothing.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { WorkTool } from "@climbos/engine/desk-parts";
import { internal as i } from "../convex/_generated/api";
import { HOUR } from "../convex/lib";
import { bytesRead } from "./meter";
import { at, done, id, join, NOW, point, said, settings, start, type T, type Who } from "./reviews";

beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, settings); });
afterEach(() => { vi.useRealTimers(); });
const HOST = "shop.example", settle = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);
/** Results of one tool, as they stand in the table. */
const works = (t: T, who: Who, tool: WorkTool, count: number, more: object = {}, from = 0) => t.run(async (c) => { for (let n = 0; n < count; n++) await c.db.insert("works", { team: who.team, uuid: `${tool}-${from + n}`.padEnd(16, "-"), tool, title: `${tool} ${n}`, host: HOST, status: "done", by: who.user, createdAt: from + n, ...more }); });
const left = (t: T, tool: WorkTool) => t.run(async (c) => (await c.db.query("works").collect()).filter((w) => w.tool === tool).length);
const reviews = (t: T, who: Who, count: number, more: object = {}, from = 0) => t.run(async (c) => { for (let n = 0; n < count; n++) await c.db.insert("reviews", { team: who.team, uuid: `r-${from + n}`.padEnd(16, "-"), title: `Review ${from + n}`, kind: "page", seats: ["copy", "offer"], host: HOST, status: "done", answered: 2, by: who.user, createdAt: from + n, ...more } as never); });

describe("a project with more than 500 results", () => {
  test("one tool's go, however many another tool made before them, and the other's stay", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); await works(t, ann, "copy", 501); await works(t, ann, "voice", 45, {}, 600);
    await t.mutation(i.works.removeSite, { ...at(ann), host: HOST, tool: "voice" }); await settle(t);
    expect([await left(t, "voice"), await left(t, "copy")]).toEqual([0, 501]);
    // What is made while the rest is being erased stays.
    await t.mutation(i.works.removeSite, { ...at(ann), host: HOST, tool: "copy" }); await works(t, ann, "copy", 1, {}, NOW + 1); await settle(t);
    expect(await left(t, "copy")).toBe(1);
  });
  test("someone else's behind them are still someone else's", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), mia = await join(t, "mia@x.test", { into: ann }), NOT = "forbidden: Someone else worked on this too. Ask the owner or an admin to delete it.";
    await works(t, mia, "copy", 501); await works(t, ann, "voice", 1, {}, 600); await reviews(t, mia, 501); await reviews(t, ann, 1, {}, 600);
    expect(await said(t.mutation(i.projects.remove, { ...at(mia), hosts: [HOST] }))).toMatch(/^forbidden/);
    expect(await said(t.mutation(i.reviews.removeSite, { ...at(mia), host: HOST }))).toBe(NOT);
    expect(await said(t.mutation(i.works.removeSite, { ...at(mia), host: HOST, tool: "voice" }))).toBe(NOT);
    expect(await said(t.mutation(i.works.removeSite, { ...at(mia), host: HOST, tool: "copy" }))).toBe("ok");
    // One that a program made is nobody's own.
    await works(t, mia, "search", 1, { by: undefined }, 700); expect(await said(t.mutation(i.works.removeSite, { ...at(mia), host: HOST, tool: "search" }))).toBe(NOT);
  });
  test("one that was only a name goes with the last of them", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), { host } = await t.mutation(i.projects.named, { ...at(ann), project: "Spring sale" }), names = () => t.run(async (c) => (await c.db.query("projects").collect()).length);
    await works(t, ann, "voice", 520, { host }); await works(t, ann, "copy", 1, { host }, 600);
    await t.mutation(i.works.removeSite, { ...at(ann), host, tool: "copy" }); expect([await left(t, "copy"), await names()]).toEqual([0, 1]);
    await t.mutation(i.works.removeSite, { ...at(ann), host, tool: "voice" }); await settle(t); expect([await left(t, "voice"), await names()]).toEqual([0, 0]);
  });
});

test("every public link is listed, however old the review or the result is, also one from before the date was kept", async () => {
  const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test");
  await reviews(t, ann, 1, { share: "old-review" }); await works(t, ann, "copy", 1, { share: "old-work", sharedAt: 5 }); await reviews(t, ann, 510, {}, 10); await works(t, ann, "voice", 510, {}, 10); await reviews(t, bob, 1, { share: "bobs" }, 900);
  const { links, more } = await t.query(i.shares.listed, at(ann)); expect(links.map((l) => [l.kind, l.url.split("/").at(-1)])).toEqual([["work", "old-work"], ["review", "old-review"]]); expect(more).toBe(false);
});

test("an app that was connected long ago is still listed beside one that renews its access all day", async () => {
  const t = start(), ann = await join(t, "ann@x.test"), grant = (n: number, more: object) => t.run((c) => c.db.insert("oauthGrants", { kind: "refresh", hash: `h${n}`, client: "c", user: ann.user, team: ann.team, scopes: ["runs:read"], family: "busy", createdAt: n, expiresAt: NOW + HOUR, ...more } as never));
  await grant(0, { family: "quiet" }); for (let n = 1; n < 520; n++) await grant(n, { used: true }); await grant(520, {}); await grant(521, { family: "over", expiresAt: NOW - 1 }); await grant(522, { family: "x", kind: "access" });
  expect((await t.query(i.keys.list, at(ann))).apps.map((a) => a.family).sort()).toEqual(["busy", "quiet"]);
  // Leaving the team ends every one of them, however many used ones came first.
  const mia = await join(t, "mia@x.test", { into: ann }); for (let n = 0; n < 250; n++) await grant(1000 + n, { user: mia.user, used: true }); await grant(2000, { user: mia.user, family: "mias" });
  await t.mutation(i.teams.remove, { ...at(ann), user: mia.user }); expect(await t.run(async (c) => (await c.db.query("oauthGrants").collect()).some((g) => g.family === "mias"))).toBe(false);
});

test("the owner's list of teams counts an app, however many used ones stand before it", async () => {
  const t = start(), boss = await join(t, "boss@climbos.test", { staff: true }), ann = await join(t, "ann@x.test");
  await t.run(async (c) => { for (let n = 0; n <= 2000; n++) await c.db.insert("oauthGrants", { kind: "refresh", hash: `h${n}`, client: "c", user: ann.user, team: n < 2000 ? boss.team : ann.team, scopes: ["runs:read"], family: `f${n}`, createdAt: n, expiresAt: NOW + (n < 2000 ? 1 : 24) * HOUR, ...(n < 2000 ? { used: true } : {}) } as never); });
  expect((await t.query(i.doors.list, { token: boss.token })).teams.map((x) => [x.name, x.apps])).toEqual([["ann@x.test", 1]]);
});
test("deleting a comment never takes a long thread with it while somebody's words are still in it", async () => {
  const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann), thread = await t.mutation(i.comments.start, { ...r, review: true, anchor: { kind: "report" } as never, body: "First", mentions: [] });
  const [mine, last] = await t.run(async (c) => { const { _id, _creationTime, ...one } = (await c.db.query("comments").first())!; for (let n = 0; n < 510; n++) await c.db.insert("comments", { ...one, body: "", deletedAt: 1, createdAt: NOW + n }); return [_id, await c.db.insert("comments", { ...one, body: "Still here", createdAt: NOW + HOUR })]; });
  const drop = (comment: string) => t.mutation(i.comments.remove, { ...at(ann), comment }), said = () => t.run(async (c) => [(await c.db.query("threads").collect()).length, (await c.db.query("comments").collect()).filter((x) => x.body).map((x) => x.body)]);
  expect(await drop(mine)).toEqual({ thread: true }); expect(await said()).toEqual([1, ["Still here"]]); expect(await drop(last)).toEqual({ thread: false }); expect(await said()).toEqual([0, []]); expect(thread).toBeTruthy();
});

describe("a try that costs nothing", () => {
  const LINE = (what: string) => `slow_down: This team has started or retried ${what} 120 times in the last hour. Try again later.`;
  test("a result that stops can be tried again often, but not in a loop", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), make = async (who: Who, n: number) => { const r = { ...at(who), uuid: id(n), hold: "h" }; await t.mutation(i.works.create, { ...at(who), uuid: id(n), tool: "search", title: "x", ask: "{}", host: HOST }); return r; }, r = await make(ann, 1);
    const loop = async (h: typeof r) => { const got = await said(t.mutation(i.works.claim, h)); if (got === "ok") await t.mutation(i.works.stop, { ...h, error: "The page couldn’t be read." }); return got; };
    for (let n = 0; n < 120; n++) expect(await loop(r)).toBe("ok");
    expect(await loop(r)).toBe(LINE("these")); expect(await loop(await make(bob, 2))).toBe("ok");
    // The critics have a count of their own.
    await done(t, ann, { n: 3 }); vi.setSystemTime(NOW + HOUR + 1); expect(await loop(r)).toBe("ok");
  });
  test("so can a review, and looking at one that is at work counts for nothing", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), h = { ...at(ann), uuid: id(1), hold: "h" }; await t.mutation(i.reviews.create, { ...at(ann), uuid: id(1), title: "x", kind: "page", ask: '{"kind":"page","url":"https://shop.example/"}', seats: ["copy", "offer"], host: HOST });
    await t.mutation(i.reviews.claim, h); for (let n = 0; n < 130; n++) expect(await t.mutation(i.reviews.claim, { ...h, hold: "other" })).toBe(false); await t.mutation(i.reviews.stop, { ...h, error: "x" });
    for (let n = 1; n < 120; n++) { expect(await t.mutation(i.reviews.claim, h)).toBe(true); await t.mutation(i.reviews.stop, { ...h, error: "x" }); }
    expect(await said(t.mutation(i.reviews.claim, h))).toBe(LINE("reviews"));
  });
  test("and the draft of a brief, which reads the website too", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), h = { ...at(ann), host: HOST, hold: "h" };
    for (let n = 0; n < 30; n++) { expect(await t.mutation(i.briefs.begin, h)).toBe(true); await t.mutation(i.briefs.release, { ...h, error: "x" }); }
    expect(await said(t.mutation(i.briefs.begin, h))).toBe("slow_down: This team has started 30 drafts in the last hour. Try again later.");
  });
});

test("what is still to do reads neither the pages nor more than one answer may, and says when it stopped", async () => {
  const t = start(), ann = await join(t, "ann@x.test"), wide = "字".repeat(190_000), takes = (body: string) => ({ copy: [point("Headline", { why: body })], offer: [point("Price")] });
  for (let n = 1; n <= 12; n++) { vi.setSystemTime(NOW + n); await done(t, ann, { n, host: `s${n}.example`, takes: takes("w") }); }
  await t.run(async (c) => { for (const p of await c.db.query("reviewParts").collect()) if (p.key === "material") await c.db.patch(p._id, { body: wide }); });
  const read = bytesRead(), small = await t.query(i.reviews.todo, at(ann)); expect([small.open, small.projects.length, small.more]).toEqual([24, 12, false]); expect(read()).toBeLessThan(500_000);
  await t.run(async (c) => { for (const p of await c.db.query("reviewParts").collect()) if (p.key.startsWith("take:")) await c.db.patch(p._id, { body: JSON.stringify({ critic: p.key.slice(5), points: [point("Long", { why: wide })] }) }); });
  const again = bytesRead(), large = await t.query(i.reviews.todo, at(ann)); expect(again()).toBeLessThan(14_000_000);
  // Every number is still there, and the newest reviews have their points.
  expect([large.open, large.projects.length]).toEqual([24, 12]); expect(large.projects[0]!.points).toHaveLength(2); expect(large.projects.at(-1)!.points).toEqual([]);
  // One whose points were never counted can't be told of, so the answer says that there is more.
  await t.run(async (c) => { for (const r of await c.db.query("reviews").collect()) await c.db.patch(r._id, { points: undefined }); }); expect((await t.query(i.reviews.todo, at(ann))).more).toBe(true);
});

describe("words that go with what they came from", () => {
  const voice = async (t: T, who: Who, n: number) => { const r = { ...at(who), uuid: id(n) }, h = { ...r, hold: "h" }; await t.mutation(i.works.create, { ...r, tool: "voice", title: "x", ask: "{}", material: "[]", host: HOST }); await t.mutation(i.works.claim, h); await t.mutation(i.works.finish, { ...h, body: "{}", first: "x" }); return r; };
  const hear = (t: T, who: Who, n: number, text: string, part = "objections") => t.mutation(i.briefs.hear, { ...at(who), host: HOST, part, text, quote: `“${text}” said Sam`, work: id(n) }), body = (t: T) => t.run(async (c) => (await c.db.query("briefs").first())?.body);
  test("lines of customers that wait beside a brief go with the result they came from, and what a person wrote or took stays", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await voice(t, ann, 1); await voice(t, ann, 2); const type = (part: string, text: string) => t.mutation(i.briefs.type, { ...at(ann), host: HOST, part, text });
    await type("objections", "Too dear"); await hear(t, ann, 1, "Rain"); await hear(t, ann, 2, "Zip"); await hear(t, ann, 1, "Warm", "why"); await hear(t, ann, 1, "Taken", "proof"); await t.mutation(i.briefs.settleHeard, { ...at(ann), host: HOST, part: "proof", text: "Taken", use: true });
    await t.mutation(i.works.remove, r); expect(JSON.parse((await body(t))!)).toEqual({ objections: { text: "Too dear", by: "person", heard: [{ text: "Zip", quote: "“Zip” said Sam", work: id(2) }] }, proof: { text: "Taken", by: "person" } });
  });
  test("so do those of a whole project's results of Customer voice, a brief without any isn't touched, and one that is gone stays gone", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); await voice(t, ann, 1); await hear(t, ann, 1, "Rain"); await t.mutation(i.works.removeSite, { ...at(ann), host: HOST, tool: "voice" }); expect(await body(t)).toBe("{}");
    await t.mutation(i.briefs.type, { ...at(ann), host: HOST, part: "sells", text: "Tea" }); const was = await body(t); await t.mutation(i.works.remove, await voice(t, ann, 2)); expect(await body(t)).toBe(was);
    await voice(t, ann, 3); await hear(t, ann, 3, "Rain"); await t.mutation(i.projects.remove, { ...at(ann), hosts: [HOST] }); await settle(t); expect(await t.run(async (c) => (await c.db.query("briefs").collect()).length)).toBe(0);
  });
  test("a deleted project's notes go with it, and someone else's need an admin", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), mia = await join(t, "mia@x.test", { into: ann }), add = (who: Who, host: string) => t.mutation(i.insights.addNote, { ...at(who), host, at: NOW, text: "New prices" }), remove = (who: Who) => said(t.mutation(i.projects.remove, { ...at(who), hosts: [HOST] }));
    await add(ann, HOST); await add(ann, "other.example"); expect(await remove(mia)).toMatch(/^forbidden/); expect(await remove(ann)).toBe("ok"); expect(await t.run(async (c) => (await c.db.query("notes").collect()).map((n) => n.host))).toEqual(["other.example"]);
    await add(mia, HOST); expect(await remove(mia)).toBe("ok");
  });
});
