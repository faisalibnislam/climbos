// Reviews by the marketing critics once they are done: marks on points, what is still to do, the review they follow, and what comes after the advice.
import type { Before } from "@climbos/engine/review-parts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal as i } from "../convex/_generated/api";
import { MINUTE } from "../convex/lib";
import { at, done, id, join, NOW, point, said, settings, start, type T, type Who } from "./reviews";

beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, settings); });
afterEach(() => { vi.useRealTimers(); });
const get = (t: T, r: { token: string; team: Who["team"]; uuid: string }) => t.query(i.reviews.get, r);

describe("marks", () => {
  test("a change is done, for later or not for them, with a note, who and when; the review counts them", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann);
    expect((await t.query(i.reviews.list, at(ann))).reviews[0]!.points).toEqual({ of: 3, done: 0, later: 0, no: 0 });
    expect(await t.mutation(i.reviews.mark, { ...r, critic: "copy", point: 1, as: "done", note: "  Live since Monday\r\n" })).toEqual({ of: 3, done: 1, later: 0, no: 0 });
    await t.mutation(i.reviews.mark, { ...r, critic: "offer", point: 1, as: "no" }); expect((await get(t, r)).marks).toEqual({ "copy 1": { as: "done", note: "Live since Monday", by: "ann", at: NOW }, "offer 1": { as: "no", by: "ann", at: NOW } });
    expect((await t.query(i.reviews.list, at(ann))).reviews[0]!.points).toEqual({ of: 3, done: 1, later: 0, no: 1 });
  });
  test("a note stays when the mark changes, can be emptied, and goes with the mark", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann), mark = (x: object) => t.mutation(i.reviews.mark, { ...r, critic: "copy", point: 1, as: "done", ...x } as never), now = async () => (await get(t, r)).marks["copy 1"];
    await mark({ note: "Why" }); await mark({ as: "later" }); expect(await now()).toMatchObject({ as: "later", note: "Why" }); await mark({ note: "" }); expect(await now()).toEqual({ as: "done", by: "ann", at: NOW }); await mark({ as: null }); expect(await now()).toBeUndefined();
  });
  test("only a change that is there, of a review that is done, by somebody who may, and with a short note", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), eve = await join(t, "eve@x.test", { into: ann, role: "viewer" }), bob = await join(t, "bob@x.test"), r = await done(t, ann), mark = (x: object) => said(t.mutation(i.reviews.mark, { ...r, critic: "copy", point: 1, as: "done", ...x } as never));
    expect(await mark({ point: 2 })).toMatch(/^not_found/); expect(await mark({ point: 9 })).toMatch(/^not_found/); expect(await mark({ critic: "brand" })).toMatch(/^not_found/); expect(await mark({ note: "x".repeat(501) })).toBe("invalid: Keep the note to 500 letters."); expect(await mark({ note: "x".repeat(500) })).toBe("ok");
    expect(await mark(at(eve))).toMatch(/^forbidden/); expect((await get(t, { ...r, ...at(eve) })).marks["copy 1"]).toMatchObject({ as: "done" }); expect(await mark(at(bob))).toMatch(/^not_found/);
    await t.mutation(i.reviews.create, { ...at(ann), uuid: id(2), title: "x", kind: "page", ask: '{"kind":"page","url":"https://shop.example/"}', seats: ["copy", "offer"] }); expect(await said(t.mutation(i.reviews.mark, { ...at(ann), uuid: id(2), critic: "copy", point: 1, as: "done" }))).toBe("invalid: Mark points when the review is done.");
  });
  test("a link shows none of it, and deleting the review leaves none of it", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann); await t.mutation(i.reviews.mark, { ...r, critic: "copy", point: 1, as: "no", note: "Secret" });
    const { share } = await t.mutation(i.reviews.share, { ...r, on: true }), seen = JSON.stringify(await t.query(i.reviews.view, { share: share!, host: null })); expect(seen).not.toMatch(/Secret|marks|"before"|"left"/);
    await t.mutation(i.reviews.remove, r); expect(await t.run(async (c) => (await c.db.query("reviewParts").collect()).length)).toBe(0);
  });
});

describe("still to do", () => {
  test("the newest finished review of each project, newest first, with what its advice rests on on top", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); await done(t, ann, { n: 1 }); vi.setSystemTime(NOW + 1000); const r2 = await done(t, ann, { n: 2 }); vi.setSystemTime(NOW + 2000); await done(t, ann, { n: 3, host: "tea.example" });
    vi.setSystemTime(NOW + 3000); await t.mutation(i.reviews.create, { ...at(ann), uuid: id(4), title: "At work", kind: "page", ask: '{"kind":"page","url":"https://shop.example/"}', seats: ["copy", "offer"], host: "shop.example" });
    await t.mutation(i.reviews.mark, { ...r2, critic: "copy", point: 1, as: "done" }); await t.mutation(i.reviews.mark, { ...r2, critic: "copy", point: 3, as: "later" });
    const { open, projects, more } = await t.query(i.reviews.todo, at(ann)); expect([open, more]).toEqual([4, false]);
    expect(projects.map((p) => [p.host, p.uuid, p.open, p.later, p.first])).toEqual([["tea.example", id(3), 3, 0, "Name the reader"], ["shop.example", id(2), 1, 1, "Name the reader"]]);
    expect(projects[0]!.points.map((p) => [p.critic, p.point, p.title, p.effort])).toEqual([["offer", 1, "Price", "day"], ["copy", 1, "Headline", "day"], ["copy", 3, "Button", "day"]]); expect(projects[1]!.points.map((p) => [p.title, p.later])).toEqual([["Price", false], ["Button", true]]);
  });
  test("a project with nothing open isn't there, nor is a review without a project, nor another team's", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), r = await done(t, ann); for (const [critic, n] of [["copy", 1], ["copy", 3], ["offer", 1]] as const) await t.mutation(i.reviews.mark, { ...r, critic, point: n, as: "done" });
    await done(t, bob, { n: 2 }); await t.mutation(i.reviews.create, { ...at(ann), uuid: id(3), title: "x", kind: "question", ask: '{"kind":"question","question":"?"}', seats: ["copy", "offer"] }); expect(await t.query(i.reviews.todo, at(ann))).toEqual({ open: 0, projects: [], more: false });
  });
  test("Home asks for a few points and still gets every number", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); for (let n = 1; n < 5; n++) { vi.setSystemTime(NOW + n); await done(t, ann, { n, host: `p${n}.example` }); }
    const { open, projects } = await t.query(i.reviews.todo, { ...at(ann), most: 5 }); expect(open).toBe(12); expect(projects.map((p) => [p.open, p.points.length])).toEqual([[3, 3], [3, 3], [3, 0], [3, 0]]);
  });
  test("a review from before marks is counted from its answers, also where the points say nothing of the work", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann, { takes: { copy: [{ ...point("Old"), effort: undefined }], offer: [] } }); await t.run(async (c) => { const x = (await c.db.query("reviews").first())!; await c.db.patch(x._id, { points: undefined }); });
    expect(await t.query(i.reviews.todo, at(ann))).toMatchObject({ open: 1, projects: [{ points: [{ title: "Old", effort: null }] }] }); await t.mutation(i.reviews.mark, { ...r, critic: "copy", point: 1, as: "later" }); expect(await t.query(i.reviews.todo, at(ann))).toMatchObject({ open: 0, projects: [{ later: 1 }] });
  });
});

describe("a review that follows another", () => {
  const before = async (t: T, r: Parameters<typeof get>[1]) => JSON.parse((await get(t, r)).before!) as Before;
  test("takes along what that one asked for and what was closed, also when that one is changed or deleted afterwards", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), one = await done(t, ann); await t.mutation(i.reviews.mark, { ...one, critic: "copy", point: 1, as: "no", note: "We like it" }); await t.mutation(i.reviews.mark, { ...one, critic: "offer", point: 1, as: "done" });
    const two = await done(t, ann, { n: 2, follows: id(1) }), b = await before(t, two); expect(b.points.map((p) => [p.ref, p.on, p.as])).toEqual([["copy 3", "https://shop.example/", undefined], ["offer 1", "https://shop.example/", "done"]]); expect(b.closed.map((c) => c.title)).toEqual(["Headline"]); expect(JSON.stringify(b)).not.toContain("We like it");
    expect((await get(t, two)).follows).toEqual({ uuid: id(1), title: "Review 1", date: NOW, closed: 1, there: true });
    await t.mutation(i.reviews.mark, { ...two, critic: "offer", point: 1, as: "no" }); await t.mutation(i.reviews.remove, one); expect((await get(t, two)).follows).toMatchObject({ there: false }); expect((await before(t, two)).closed).toHaveLength(1);
    const three = await done(t, ann, { n: 3, follows: id(2) }); expect((await before(t, three)).closed.map((c) => c.title)).toEqual(["Price", "Headline"]);
  });
  test("one that is gone, isn't done or is another team's is passed over", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"); await done(t, bob, { n: 9 }); await t.mutation(i.reviews.create, { ...at(ann), uuid: id(8), title: "x", kind: "page", ask: '{"kind":"page","url":"https://shop.example/"}', seats: ["copy", "offer"] });
    for (const [n, follows] of [[1, id(7)], [2, id(8)], [3, id(9)]] as const) expect((await get(t, await done(t, ann, { n, follows }))).follows).toBeNull();
  });
});

describe("what comes after the advice", () => {
  test("the review is done at once, its run keeps it, and the last part ends that", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann, { left: ["compared"] }); expect(await get(t, r)).toMatchObject({ status: "done", more: "working", left: ["compared"] }); expect(await t.mutation(i.reviews.claim, { ...r, hold: "h2" })).toBe(false); expect(await said(t.mutation(i.reviews.share, { ...r, on: true }))).toBe("ok");
    expect(await said(t.mutation(i.reviews.keepMore, { ...r, hold: "h", key: "marks", body: "{}" }))).toMatch(/^invalid/); await t.mutation(i.reviews.keepMore, { ...r, hold: "h", key: "compared", body: "{}" });
    expect(await get(t, r)).toMatchObject({ status: "done", more: null, left: [], compared: "{}" }); expect(await said(t.mutation(i.reviews.keepMore, { ...r, hold: "h", key: "compared", body: "{}" }))).toMatch(/^gone/); expect(await t.mutation(i.reviews.claim, { ...r, hold: "h2" })).toBe(false);
  });
  test("stopped, the review stays done and says why, and another try takes only that up", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann, { left: ["compared"] }); await t.mutation(i.reviews.stop, { ...r, hold: "h", error: "Claude is busy." }); expect(await get(t, r)).toMatchObject({ status: "done", more: "stopped", error: "Claude is busy." });
    expect(await t.mutation(i.reviews.claim, { ...r, hold: "h2" })).toBe(true); expect(await get(t, r)).toMatchObject({ status: "done", more: "working", error: null }); expect(await said(t.mutation(i.reviews.keepAdvice, { ...r, hold: "h2", body: "{}", first: "x" }))).toMatch(/^invalid/); await t.mutation(i.reviews.keepMore, { ...r, hold: "h2", key: "compared", body: "{}" }); expect((await get(t, r)).more).toBeNull();
  });
  test("a run that died is over after six minutes, and a team without credit hears why nothing goes on", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann, { left: ["compared"] }); vi.setSystemTime(NOW + 6 * MINUTE + 1); expect((await get(t, r)).more).toBe("stopped"); await t.run((c) => c.db.patch(ann.team, { balance: 0 }));
    expect(await said(t.mutation(i.reviews.claim, { ...r, hold: "h2" }))).toMatch(/^credit/); await t.mutation(i.reviews.refuse, { ...r, error: "No credits" }); expect(await get(t, r)).toMatchObject({ status: "done", error: "No credits" });
  });
  test("an older review lacks nothing", async () => { const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann); expect(await get(t, r)).toMatchObject({ more: null, left: [], follows: null, compared: null, marks: {} }); expect(await t.mutation(i.reviews.claim, { ...r, hold: "h2" })).toBe(false); });
  test("nothing but what may follow is promised", async () => { const t = start(), ann = await join(t, "ann@x.test"); expect(await said(done(t, ann, { left: ["ask"] }))).toMatch(/^invalid/); });
});

describe("one reply each", () => {
  test("each reply is kept under its own name, and all of them show with the review and its link", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann, { left: ["reply:0:copy", "reply:0:offer", "compared"] }); for (const key of ["reply:0:offer", "compared"]) await t.mutation(i.reviews.keepMore, { ...r, hold: "h", key, body: `{"k":"${key}"}` });
    expect(await get(t, r)).toMatchObject({ more: "working", left: ["reply:0:copy"], replies: ['{"k":"reply:0:offer"}'] }); await t.mutation(i.reviews.keepMore, { ...r, hold: "h", key: "reply:0:copy", body: "{}" }); expect(await get(t, r)).toMatchObject({ more: null }); const { share } = await t.mutation(i.reviews.share, { ...r, on: true }); expect((await t.query(i.reviews.view, { share: share!, host: null }))!.replies).toHaveLength(2);
  });
});

describe("questions to a critic", () => {
  const q = (n: number, x: object = {}) => ({ id: id(100 + n), critic: "copy", question: `Question ${n}?`, ...x }), put = (t: T, r: object, n: number, x: object = {}) => t.mutation(i.reviews.ask, { ...r, ...q(n, x) } as never), keep = (t: T, r: object, n: number, answer: string | null) => t.mutation(i.reviews.answer, { ...r, id: id(100 + n), answer } as never);
  test("one is taken up, answered and kept with who asked; the same press asks nothing twice", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann); expect(await put(t, r, 1, { point: 3 })).toEqual({ state: "ask", answer: null }); expect(await put(t, r, 1)).toEqual({ state: "wait", answer: null }); expect((await get(t, r)).questions).toEqual([{ id: id(101), critic: "copy", point: 3, question: "Question 1?", answer: null, by: "ann", at: NOW, chat: null, job: null }]);
    await keep(t, r, 1, "Like this."); await keep(t, r, 1, "Late"); expect(await put(t, r, 1)).toEqual({ state: "done", answer: "Like this." }); expect((await get(t, r)).questions[0]).toMatchObject({ answer: "Like this." });
  });
  test("two people can ask at once, and neither answer is lost", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test", { into: ann }), r = await done(t, ann); await put(t, r, 1); await put(t, { ...r, ...at(bob) }, 2); await keep(t, { ...r, ...at(bob) }, 2, "B"); await keep(t, r, 1, "A"); expect((await get(t, r)).questions.map((x) => [x.by, x.answer])).toEqual([["ann", "A"], ["bob", "B"]]);
  });
  test("one that failed is taken back, and one nobody answered is over after three minutes", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann); await put(t, r, 1); await keep(t, r, 1, null); expect((await get(t, r)).questions).toEqual([]); await put(t, r, 1); vi.setSystemTime(NOW + 3 * MINUTE + 1); expect((await get(t, r)).questions).toEqual([]); expect((await put(t, r, 1)).state).toBe("ask");
  });
  test("thirty a review, and only answered ones and those on their way count", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann); for (let n = 0; n < 30; n++) { await put(t, r, n); if (n !== 5) await keep(t, r, n, "x"); } expect(await said(put(t, r, 30))).toBe("invalid: This review has had its 30 questions. Review it again to go on."); await keep(t, r, 5, null); expect(await said(put(t, r, 30))).toBe("ok");
  });
  test("viewers read and don't ask; a critic who didn't sit, a point that isn't there, an empty and a long question are refused, and so is a team without credit", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), eve = await join(t, "eve@x.test", { into: ann, role: "viewer" }), r = await done(t, ann); await put(t, r, 1); await keep(t, r, 1, "x"); expect(await said(put(t, { ...r, ...at(eve) }, 2))).toMatch(/^forbidden/); expect((await get(t, { ...r, ...at(eve) })).questions).toHaveLength(1);
    expect(await said(put(t, r, 2, { critic: "brand" }))).toMatch(/^not_found/); expect(await said(put(t, r, 2, { point: 4 }))).toMatch(/^not_found/); expect(await said(put(t, r, 2, { question: " " }))).toMatch(/^invalid/); expect(await said(put(t, r, 2, { question: "x".repeat(501) }))).toMatch(/500/); await t.run((c) => c.db.patch(ann.team, { balance: 0 })); expect(await said(put(t, r, 2))).toMatch(/^credit/);
  });
  test("a link never shows them", async () => { const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann); await put(t, r, 1, { question: "Our secret plan?" }); await keep(t, r, 1, "Fine."); const { share } = await t.mutation(i.reviews.share, { ...r, on: true }); expect(JSON.stringify(await t.query(i.reviews.view, { share: share!, host: null }))).not.toMatch(/secret plan|Fine\.|questions/); });
});

describe("what the team says about a point", () => {
  const anchor = { kind: "point" as const, key: "copy 1" }, on = { review: true };
  const outbox = (t: T) => t.run(async (c) => (await c.db.query("outbox").collect()).map((m) => ({ to: m.to, subject: m.subject, text: m.text })));
  test("a comment rings the bell of whoever is named, by email too, and both lead to the point", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test", { into: ann, role: "viewer" }), r = await done(t, ann), thread = await t.mutation(i.comments.start, { ...r, ...on, anchor, body: "@bob can you?", mentions: [bob.user] }), link = `/app/critics/reviews/${r.uuid}?thread=${thread}`;
    expect(await t.query(i.comments.inbox, at(bob))).toMatchObject({ unread: 1, items: [{ kind: "mention", uuid: r.uuid, review: "Review 1", anchor, href: link, text: "@bob can you?" }] }); const [mail] = (await outbox(t)).filter((m) => m.to === "bob@x.test"); expect(mail!.subject).toBe("ann mentioned you on the review “Review 1”"); expect(mail!.text).toContain(`https://climbos.test${link}`);
    await t.mutation(i.comments.reply, { ...at(bob), thread, body: "Yes", mentions: [] }); expect(await t.query(i.comments.inbox, at(ann))).toMatchObject({ items: [{ kind: "reply", text: "Yes" }] }); const all = await t.query(i.comments.of, { ...r, ...on }); expect(all.threads).toMatchObject([{ anchor, comments: [{ body: "@bob can you?" }, { body: "Yes" }] }]);
  });
  test("a point has one thread, which can be given to somebody, settled and opened again", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test", { into: ann }), r = await done(t, ann), say = (key: string) => t.mutation(i.comments.start, { ...r, ...on, anchor: { kind: "point", key }, body: "x", mentions: [] }), a = await say("copy 1"); expect(await say("copy 1")).toBe(a); expect(await say("copy 3")).not.toBe(a);
    await t.mutation(i.comments.assign, { ...at(ann), thread: a, assignee: bob.user }); expect(await t.query(i.comments.inbox, at(bob))).toMatchObject({ items: [{ kind: "assigned" }] }); await t.mutation(i.comments.resolve, { ...at(ann), thread: a, resolved: true }); expect((await t.query(i.comments.of, { ...r, ...on })).threads.find((x) => x.id === a)).toMatchObject({ resolvedAt: NOW, assignee: bob.user });
  });
  test("the review as a whole can be talked about; a visitor's step can't, and neither can a point on a report", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), r = await done(t, ann), say = (a: object, x: object = on) => said(t.mutation(i.comments.start, { ...r, ...x, anchor: a, body: "x", mentions: [] } as never)); expect(await say({ kind: "report" })).toBe("ok"); expect(await say({ kind: "step", visit: "V1", step: 0 })).toMatch(/^invalid/); expect(await say({ kind: "point", key: "copy one" })).toMatch(/^invalid/); expect(await say(anchor, {})).toMatch(/^not_found/);
  });
  test("another team sees none of it, and nobody does while the tool is closed", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), r = await done(t, ann), thread = await t.mutation(i.comments.start, { ...r, ...on, anchor, body: "x", mentions: [] }); expect(await said(t.query(i.comments.of, { ...r, ...on, ...at(bob) }))).toMatch(/^not_found/); expect(await said(t.mutation(i.comments.reply, { ...at(bob), thread, body: "x", mentions: [] }))).toMatch(/^not_found/);
    await t.run((c) => c.db.insert("settings", { doors: { critics: false }, by: ann.user, updatedAt: 1 })); expect(await said(t.query(i.comments.of, { ...r, ...on }))).toMatch(/^forbidden/); expect(await said(t.mutation(i.comments.reply, { ...at(ann), thread, body: "x", mentions: [] }))).toMatch(/^forbidden/);
  });
  test("somebody who left the team is no longer told, and what they wrote stays", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test", { into: ann }), r = await done(t, ann), thread = await t.mutation(i.comments.start, { ...r, ...on, ...at(bob), anchor, body: "From Bob", mentions: [] }); await t.mutation(i.teams.remove, { ...at(ann), user: bob.user });
    await t.mutation(i.comments.reply, { ...at(ann), thread, body: "Bye", mentions: [bob.user] }); expect(await t.run(async (c) => (await c.db.query("notifications").collect()).length)).toBe(0); const all = await t.query(i.comments.of, { ...r, ...on }); expect(all.threads[0]!.comments[0]!.body).toBe("From Bob"); expect(all.people.map((p) => p.name)).toEqual(["ann"]);
  });
  test("deleting the review, its project or the team erases all of it", async () => {
    const left = (t: T) => t.run(async (c) => [(await c.db.query("threads").collect()).length, (await c.db.query("comments").collect()).length, (await c.db.query("notifications").collect()).length]);
    for (const drop of ["review", "site", "team"] as const) {
      const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test", { into: ann }), r = await done(t, ann); await t.mutation(i.comments.start, { ...r, ...on, anchor, body: "x", mentions: [bob.user] }); expect(await left(t)).toEqual([1, 1, 1]);
      if (drop === "review") await t.mutation(i.reviews.remove, r); else if (drop === "site") await t.mutation(i.reviews.removeSite, { ...at(ann), host: "shop.example" }); else { const { eraseTeam } = await import("../convex/reviews"); await t.run(async (c) => { expect(await eraseTeam(c as never, ann.team)).toBe(true); }); } expect([drop, await left(t)]).toEqual([drop, [0, 0, 0]]);
    }
  });
});
