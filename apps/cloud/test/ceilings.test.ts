// How much of one thing a team can keep. No real team meets these numbers; a script that never stops does. Whoever is over one already keeps what they have.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { note } from "../convex/problems";
import { DAY, sha256 } from "../convex/lib";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9);
beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, { MAIL: "off", SITE_URL: "https://climbos.test" }); });
afterEach(() => { vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
const said = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data; return d ? `${d.code}: ${d.message}` : String(e); });
async function join(t: T, email = "ann@x.test") {
  const token = `token-${email}`, hash = await sha256(token), { createTeam } = await import("../convex/teams");
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email, staff: false, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, expiresAt: NOW * 2 });
    return { user, at: { token, team: await createTeam(c, user, email) } };
  });
}
type Team = Id<"teams">;
const projects = (t: T, team: Team, count: number) => t.run(async (c) => { for (let n = 0; n < count; n++) await c.db.insert("projects", { team, host: `s${n}.example`, updatedAt: 1 }); });
const rows = (t: T, table: "projects" | "panels" | "visitorSets" | "briefs" | "folders") => t.run(async (c) => (await c.db.query(table).collect()).length);

test("projects: 1,000 rows, for a name, a pin and an order alike, and those that are there can still change", async () => {
  const t = start(), { user, at } = await join(t), FULL = "invalid: A team can have 1,000 projects. Delete one you don’t need first.";
  await projects(t, at.team, 999);
  expect(await said(t.mutation(i.projects.named, { ...at, project: "Job search" }))).toBe("ok");
  expect(await said(t.mutation(i.projects.named, { ...at, project: "Another" }))).toBe(FULL);
  expect(await said(t.mutation(i.projects.set, { ...at, hosts: ["new.example"], pinned: true }))).toBe(FULL);
  expect(await said(t.mutation(i.projects.reorder, { ...at, hosts: ["s1.example", "new.example"] }))).toBe(FULL);
  expect(await said(t.mutation(i.projects.setAudiences, { ...at, host: "new.example", audiences: [{ set: "a", name: "A" }] }))).toBe(FULL);
  expect(await said(t.mutation(i.projects.set, { ...at, hosts: ["s1.example"], pinned: true }))).toBe("ok");
  expect(await said(t.mutation(i.projects.named, { ...at, project: "job search" }))).toBe("ok"); // the one it has
  // What climbOS keeps for itself never stops a test: the website has no row, and the list counts its problems as before.
  await t.run(async (c) => {
    const uuid = crypto.randomUUID(), id = await c.db.insert("runs", { team: at.team, by: user, uuid, host: "new.example", body: JSON.stringify({ id: uuid, analysis: { findings: [{ id: "F1", title: "t", area: "a", severity: "high", recommendation: "r", visitors: [] }] } }), status: "finished", score: 70, visitors: 5, done: 5, charged: 0, held: 0, limit: 1, attempts: 1, place: "cloud", source: "web", date: NOW, updatedAt: NOW } as never);
    await note(c, (await c.db.get(id)) as Doc<"runs">);
  });
  expect((await t.query(i.projects.list, at)).find((p) => p.host === "new.example")?.problems).toBe(1);
  expect(await rows(t, "projects")).toBe(1000);
});
test("visitor groups: 100, also when a deleted one comes back, and deleted ones never push live ones off the list", async () => {
  const t = start(), { at } = await join(t), FULL = "invalid: A team can keep 100 visitor groups. Delete one first.";
  const save = (id: string, people: string | null = "[]", count = 0) => t.mutation(i.runs.saveSet, { ...at, id, name: "Group", people, count });
  await t.run(async (c) => { for (let n = 0; n < 350; n++) await c.db.insert("visitorSets", { team: at.team, setId: `gone${n}`, name: "Gone", people: "[]", count: 0, updatedAt: n, deletedAt: 5 }); });
  for (let n = 0; n < 100; n++) await save(`g${n}`);
  expect(await t.query(i.runs.sets, at)).toHaveLength(100);
  expect([await said(save("one-more")), await said(save("gone1")), await said(save("g1"))]).toEqual([FULL, FULL, "ok"]);
  await save("g1", null);
  expect(await said(save("gone1"))).toBe("ok");
});
test("people in a group: 50, and a larger one from before may shrink but not grow", async () => {
  const t = start(), { at } = await join(t), of = (n: number) => JSON.stringify(Array.from({ length: n }, (_, k) => ({ id: `P${k}`, name: "Ann" })));
  const save = (id: string, n: number) => said(t.mutation(i.runs.saveSet, { ...at, id, name: "Group", people: of(n), count: n })), FULL = "invalid: A group holds up to 50 people.";
  expect([await save("a", 50), await save("a", 51), await save("b", 51)]).toEqual(["ok", FULL, FULL]);
  await t.run(async (c) => { await c.db.insert("visitorSets", { team: at.team, setId: "old", name: "Old", people: of(60), count: 60, updatedAt: 1 }); });
  expect([await save("old", 61), await save("old", 60), await save("old", 55)]).toEqual([FULL, "ok", "ok"]);
  // What it says it holds is counted, not believed.
  expect(await said(t.mutation(i.runs.saveSet, { ...at, id: "c", name: "Group", people: of(51), count: 1 }))).toBe(FULL);
});
test("panels: 300, retired ones included", async () => {
  const t = start(), { user, at } = await join(t), people = JSON.stringify(Array.from({ length: 5 }, (_, k) => ({ id: `P${k}` })));
  await t.run(async (c) => { for (let n = 0; n < 299; n++) await c.db.insert("panels", { team: at.team, host: `s${n}.example`, name: "Panel", people, size: 5, by: user, at: 1, retiredAt: n % 2 ? 2 : undefined }); });
  const make = (host: string) => said(t.mutation(i.panels.create, { ...at, host, name: "Panel", people }));
  expect([await make("a.example"), await make("b.example")]).toEqual(["ok", "invalid: Your team has as many panels as climbOS keeps. Delete a website you don’t need first."]);
});
test("business briefs: 300, and the ones there can still be written in", async () => {
  const t = start(), { at } = await join(t);
  await t.run(async (c) => { for (let n = 0; n < 300; n++) await c.db.insert("briefs", { team: at.team, host: `s${n}.example`, body: "{}", updatedAt: 1 }); });
  const { BRIEF } = await import("@climbos/engine/brief-parts"), type = (host: string) => said(t.mutation(i.briefs.type, { ...at, host, part: BRIEF[0]!.id, text: "We sell tea." }));
  expect([await type("s1.example"), await type("new.example")]).toEqual(["ok", "invalid: A team can have 300 business briefs. Delete a project you don’t need first."]);
});
test("folders: 300", async () => {
  const t = start(), { user, at } = await join(t), make = () => said(t.mutation(i.folders.save, { ...at, name: "Client" }));
  await t.run(async (c) => { for (let n = 0; n < 299; n++) await c.db.insert("folders", { team: at.team, name: "x", send: false, by: user, createdAt: 1 }); });
  expect([await make(), await make()]).toEqual(["ok", "invalid: A team can have 300 folders. Delete one you don’t need first."]);
});
test("uploads no test uses yet: 1,000 or 5 GB, and what tests use doesn’t count", async () => {
  const t = start(), { user, at } = await join(t), url = () => said(t.mutation(i.assets.uploadUrl, at)), MANY = "slow_down: Your team added many files that no test uses yet. Start those tests first, or wait a day.";
  const put = (count: number, more: object) => t.run(async (c) => { for (let n = 0; n < count; n++) await c.db.insert("assets", { team: at.team, file: await c.storage.store(new Blob(["x"])), name: "a.png", mime: "image/png", size: 1000, by: user, at: NOW, linked: false, ...more }); });
  await put(1200, { linked: true }); await put(999, {});
  expect(await url()).toBe("ok");
  await put(1, {});
  expect(await url()).toBe(MANY);
  vi.setSystemTime(NOW + DAY + 1); await t.mutation(i.assets.sweep, {}); await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await url()).toBe("ok");
  await put(3, { size: 2_000_000_000, at: Date.now() });
  expect(await url()).toBe(MANY);
});

test("reviews by the critics, and what the desk tools made: 3,000 of each", async () => {
  const t = start(), { at } = await join(t), id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const review = (n: number) => said(t.mutation(i.reviews.create, { ...at, uuid: id(n), title: "x", kind: "question", ask: "{}", seats: ["copy", "offer"] })), work = (n: number) => said(t.mutation(i.works.create, { ...at, uuid: id(n), tool: "voice", title: "x", ask: "{}" }));
  await t.run(async (c) => { for (let n = 1; n < 3000; n++) { await c.db.insert("reviews", { team: at.team, uuid: id(n), title: "x", kind: "question", seats: [], status: "done", answered: 0, createdAt: n }); await c.db.insert("works", { team: at.team, uuid: id(n), tool: "copy", title: "x", status: "done", createdAt: n }); } });
  expect(await review(3000)).toBe("ok"); expect(await review(3001)).toBe("invalid: A team can keep 3,000 reviews. Delete some you don’t need first.");
  expect(await work(3000)).toBe("ok"); expect(await work(3001)).toBe("invalid: A team can keep 3,000 results of these tools. Delete some you don’t need first.");
});
