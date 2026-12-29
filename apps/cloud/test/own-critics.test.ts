// Critics that a team made, what was useful, and the numbers climbOS's owner sees of it: no text of any team.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { OwnCritic } from "@climbos/engine/review-parts";
import { internal as i } from "../convex/_generated/api";
import { sha256 } from "../convex/lib";
import { at, done, id, join, NOW, point, said, settings, start, TAKES, type T, type Who } from "./reviews";

beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, settings); });
afterEach(() => { vi.useRealTimers(); });
const words = (x: object = {}) => ({ name: "Priya Shah", title: "Support", lens: "What people write about", asks: ["One?", "Two?"], holds: "Clear beats clever.", ...x });
const save = (t: T, who: Who, x: object = {}) => t.mutation(i.ownCritics.save, { ...at(who), ...words(), ...x } as never), list = (t: T, who: Who) => t.query(i.ownCritics.list, at(who));

describe("a team's own critics", () => {
  test("members make, change and delete them; viewers see them, other teams don't", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), mia = await join(t, "mia@x.test", { into: ann }), eve = await join(t, "eve@x.test", { into: ann, role: "viewer" }), bob = await join(t, "bob@x.test"), key = await save(t, mia, { name: "  Priya   Shah " }); expect(key).toMatch(/^own[a-z]{6}$/);
    expect(await list(t, eve)).toEqual([{ id: key, ...words(), color: 0 }]); expect(await list(t, bob)).toEqual([]); expect(await said(save(t, eve))).toMatch(/^forbidden/); expect(await said(save(t, bob, { id: key }))).toMatch(/^not_found/);
    expect(await save(t, ann, { id: key, holds: "Short beats long." })).toBe(key); expect((await list(t, ann))[0]).toMatchObject({ name: "Priya Shah", holds: "Short beats long." }); expect(await said(t.mutation(i.ownCritics.remove, { ...at(eve), id: key }))).toMatch(/^forbidden/); await t.mutation(i.ownCritics.remove, { ...at(ann), id: key }); expect(await list(t, ann)).toEqual([]); expect(await said(save(t, ann, { id: key }))).toBe("not_found: That critic was deleted.");
  });
  test("ten a team, each with a color and a name of their own, and nobody famous", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); for (let n = 0; n < 10; n++) await save(t, ann, { name: `Critic ${"abcdefghij"[n]}` }); expect(new Set((await list(t, ann)).map((c) => c.color)).size).toBe(10); expect(await said(save(t, ann))).toMatch(/^invalid: A team can have 10/); const first = (await list(t, ann))[0]!; await t.mutation(i.ownCritics.remove, { ...at(ann), id: first.id });
    expect(await said(save(t, ann, { name: "critic B" }))).toMatch(/already/); for (const x of [{ name: "seth godin" }, { title: "Ogilvy" }, { asks: ["What would Hormozi do?", "x"] }]) expect(await said(save(t, ann, x))).toMatch(/real person/); await save(t, ann); expect((await list(t, ann)).at(-1)!.color).toBe(first.color);
  });
  test("none while the tool is closed, and none left when the team is erased", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); await save(t, ann); await t.run((c) => c.db.insert("settings", { doors: { critics: false }, by: ann.user, updatedAt: 1 })); expect(await said(list(t, ann))).toMatch(/^forbidden/); const { eraseTeam } = await import("../convex/reviews"); await t.run(async (c) => { expect(await eraseTeam(c as never, ann.team)).toBe(true); expect(await c.db.query("ownCritics").collect()).toEqual([]); });
  });
});

describe("a review with one of them", () => {
  const own = (x: Partial<OwnCritic> = {}): OwnCritic => ({ id: "ownabcdef", ...words(), color: 3, ...x }), takes = { ownabcdef: [point("Ticket")], copy: TAKES.copy! }, with_ = (c: OwnCritic[] = [own()]) => ({ more: { ask: JSON.stringify({ kind: "page", url: "https://shop.example/", own: c }) } });
  test("keeps them as they were, in the list and in what is still to do, also once they are changed or gone", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann, { takes, rests: [], ...with_() }), small = [{ id: "ownabcdef", name: "Priya Shah", title: "Support", color: 3 }]; expect((await t.query(i.reviews.list, at(ann))).reviews[0]!.own).toEqual(small); expect((await t.query(i.reviews.todo, at(ann))).projects[0]).toMatchObject({ own: small, points: [{ critic: "ownabcdef", title: "Ticket" }, {}, {}] });
    expect(JSON.parse((await t.query(i.reviews.get, r)).ask).own[0].holds).toBe("Clear beats clever."); await t.mutation(i.reviews.mark, { ...r, critic: "ownabcdef", point: 1, as: "done" }); await t.mutation(i.comments.start, { ...r, review: true, anchor: { kind: "point", key: "ownabcdef 1" }, body: "x", mentions: [] });
  });
  test("can't start with one nobody described", async () => { const t = start(), ann = await join(t, "ann@x.test"); expect(await said(done(t, ann, { takes }))).toBe("invalid: That review can’t be started."); expect(await said(done(t, ann, { takes, ...with_([own({ id: "ownzzzzzz" })]) }))).toMatch(/^invalid/); });
});

describe("was this useful?", () => {
  const rate = (t: T, r: object, critic: string, n: number, useful: boolean | null) => t.mutation(i.reviews.rate, { ...r, critic, point: n, useful } as never), counts = async (t: T, boss: Who) => Object.fromEntries((await t.query(i.admin.critics, { token: boss.token })).map(({ critic, ...n }) => [critic, n]));
  test("one answer a person, viewers too, about what stays as well, and each sees only their own", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), eve = await join(t, "eve@x.test", { into: ann, role: "viewer" }), r = await done(t, ann); await rate(t, r, "copy", 1, true); await rate(t, r, "copy", 1, true); await rate(t, { ...r, ...at(eve) }, "copy", 1, false); await rate(t, r, "copy", 2, true);
    expect((await t.query(i.reviews.get, r)).useful).toEqual({ "copy 1": true, "copy 2": true }); expect((await t.query(i.reviews.get, { ...r, ...at(eve) })).useful).toEqual({ "copy 1": false }); expect(await said(rate(t, r, "copy", 9, true))).toMatch(/^not_found/); const { share } = await t.mutation(i.reviews.share, { ...r, on: true }); expect(JSON.stringify(await t.query(i.reviews.view, { share: share!, host: null }))).not.toContain("useful");
  });
  test("a program can't say it", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann), token = "cos_live_x"; await t.run(async (c) => { await c.db.patch(ann.team, { doors: { api: true } }); await c.db.insert("apiKeys", { team: ann.team, name: "k", hash: await sha256(token), tail: "x", scopes: ["runs:read", "runs:write"], by: ann.user, createdAt: 1 }); });
    expect(await said(rate(t, { token, team: null, uuid: r.uuid }, "copy", 1, true))).toBe("forbidden: Only a person can say whether a point was useful."); expect(await t.mutation(i.reviews.mark, { token, team: null, uuid: r.uuid, critic: "copy", point: 1, as: "done" })).toMatchObject({ done: 1 }); expect((await t.query(i.reviews.get, r)).marks["copy 1"]).toMatchObject({ by: null });
  });
  test("climbOS's owner sees numbers for each critic over all teams, those of teams together, and no word of anybody", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", { staff: true }), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), r = await done(t, ann), own = { ownabcdef: [point("Secret ticket")], copy: TAKES.copy! }, o = await done(t, bob, { n: 2, takes: own, more: { ask: JSON.stringify({ kind: "page", url: "https://shop.example/", own: [{ id: "ownabcdef", ...words({ name: "Secret name" }), color: 0 }] }) } });
    await t.mutation(i.reviews.mark, { ...r, critic: "copy", point: 1, as: "done" }); await t.mutation(i.reviews.mark, { ...r, critic: "copy", point: 1, as: "done", note: "again" }); await t.mutation(i.reviews.mark, { ...r, critic: "copy", point: 3, as: "later" }); await t.mutation(i.reviews.mark, { ...r, critic: "copy", point: 3, as: "no" }); await t.mutation(i.reviews.mark, { ...r, critic: "offer", point: 1, as: "no" }); await t.mutation(i.reviews.mark, { ...r, critic: "offer", point: 1, as: null }); await t.mutation(i.reviews.mark, { ...o, critic: "ownabcdef", point: 1, as: "done" });
    await rate(t, r, "copy", 1, true); await rate(t, r, "copy", 1, false); await rate(t, o, "ownabcdef", 1, true); await rate(t, o, "copy", 1, true); await rate(t, o, "copy", 1, null);
    const zero = { given: 0, done: 0, later: 0, no: 0, up: 0, down: 0 }; expect(await counts(t, boss)).toEqual({ copy: { ...zero, given: 4, done: 1, no: 1, down: 1 }, offer: { ...zero, given: 1 }, own: { ...zero, given: 1, done: 1, up: 1 } }); expect(JSON.stringify(await t.run((c) => c.db.query("criticCounts").collect()))).not.toMatch(/Secret|teams/); expect(await said(t.query(i.admin.critics, { token: ann.token }))).not.toBe("ok");
    await t.mutation(i.reviews.remove, r); expect((await counts(t, boss)).copy).toMatchObject({ done: 1 });
  });
  test("an older review counts what was asked once somebody first settles or rates it, and only then", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", { staff: true }), ann = await join(t, "ann@x.test"), r = await done(t, ann); await t.run(async (c) => { for (const x of await c.db.query("criticCounts").collect()) await c.db.delete(x._id); await c.db.patch((await c.db.query("reviews").first())!._id, { points: undefined }); });
    await rate(t, r, "copy", 2, true); await t.mutation(i.reviews.mark, { ...r, critic: "copy", point: 1, as: "done" }); expect(await counts(t, boss)).toMatchObject({ copy: { given: 2, done: 1, up: 1 }, offer: { given: 1 } });
  });
});

test("house rules are typed by people, and what customers said can't stand beside them", async () => {
  const t = start(), ann = await join(t, "ann@x.test"), where = { ...at(ann), host: "shop.example" }; await t.mutation(i.briefs.type, { ...where, part: "rules", text: "We never discount" }); expect((await t.query(i.briefs.get, where)).brief.rules).toEqual({ text: "We never discount", by: "person" });
  await t.run((c) => c.db.insert("works", { team: ann.team, uuid: id(5), tool: "voice", title: "x", host: "shop.example", status: "done", createdAt: 1 })); expect(await said(t.mutation(i.briefs.hear, { ...where, part: "rules", text: "x", quote: "x", work: id(5) }))).toMatch(/^invalid/); expect(await said(t.mutation(i.briefs.hear, { ...where, part: "why", text: "x", quote: "x", work: id(5) }))).toBe("ok");
});
