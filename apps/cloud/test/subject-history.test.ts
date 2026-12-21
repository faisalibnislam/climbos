// A Page test and a website test on the same host never stand for each other: not as the previous report, not for problems, not for grades.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { gradeDropped } from "../convex/channels";
import { historyOf } from "../convex/insights";
import { b64url } from "../convex/lib";
import { note } from "../convex/problems";
import { earlierOf } from "../convex/same";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), SITE_URL: "https://climbos.test" });
});
afterEach(() => { vi.useRealTimers(); });

const page = { type: "page", title: "Spring flyer", files: [], fields: {} };
const finding = (id: string, title: string) => ({ id, title, area: "content", severity: "high", recommendation: "Say it plainly.", visitors: [] });
/** A stored test. A page test keeps its subject type, as runs.create stores it. */
const row = (team: Id<"teams">, uuid: string, date: number, o: { subject?: boolean; score?: number; status?: Doc<"runs">["status"]; findings?: ReturnType<typeof finding>[] } = {}) => ({
  team, uuid, source: "web" as const, place: "cloud" as const, host: "example.com", status: o.status ?? ("finished" as const), visitors: 5, done: 5, charged: 0, held: 0, limit: 1_000_000,
  attempts: 0, date, updatedAt: date, score: o.score, ...(o.subject ? { subject: "page" } : {}),
  body: JSON.stringify({ id: uuid, setup: { url: "https://example.com/", ...(o.subject ? { subject: page } : {}) }, analysis: { findings: o.findings ?? [] } }),
});

async function setUp() {
  const t = convexTest(schema, modules);
  const team = await t.run(async (c) => {
    const user = await c.db.insert("users", { email: "ann@climbos.test", name: "Ann", staff: false, recovery: [], createdAt: Date.now() });
    const { createTeam } = await import("../convex/teams");
    const id = await createTeam(c, user, "Ann’s team");
    await c.db.insert("channels", { team: id, kind: "slack", label: "Web", sealed: "x", tail: "x", events: ["grade.dropped"], drop: 5, by: user, createdAt: Date.now() });
    return id;
  });
  return { t, team };
}

test("a page test is never a website test's previous report, and the other way round", () => {
  const list = [
    { uuid: "site2", host: "example.com", status: "finished", date: 30 },
    { uuid: "page1", host: "example.com", status: "finished", date: 20, subject: "page" },
    { uuid: "site1", host: "example.com", status: "finished", date: 10 },
  ];
  expect(earlierOf({ host: "example.com", status: "running", date: 25 }, list)?.uuid).toBe("site1");
  expect(earlierOf({ host: "example.com", status: "running", date: 40, subject: "page" }, list)?.uuid).toBe("page1");
  expect(earlierOf({ host: "example.com", status: "running", date: 25, subject: "page" }, list.filter((r) => r.uuid === "site1"))).toBeUndefined();
});

test("a website test claimed after a page test is told about the website's report", async () => {
  const { t, team } = await setUp();
  await t.run(async (c) => {
    await c.db.insert("runs", row(team, "site1", 10));
    await c.db.insert("runs", row(team, "page1", 20, { subject: true }));
    await c.db.insert("runs", { ...row(team, "site2", 30, { status: "queued" }) });
  });
  const claimed = await t.mutation(i.runs.claim, {});
  expect(claimed?.uuid).toBe("site2");
  expect(claimed?.previous?.uuid).toBe("site1");
});

test("a page test's findings never open, reopen or miss a website's problems", async () => {
  const { t, team } = await setUp();
  await t.run(async (c) => {
    const site = await c.db.get(await c.db.insert("runs", row(team, "site1", 10, { findings: [finding("f1", "The price is hidden")] })));
    await note(c, site!);
    const pg = await c.db.get(await c.db.insert("runs", row(team, "page1", 20, { subject: true, findings: [finding("f1", "The flyer has no date"), finding("f2", "Too much text")] })));
    await note(c, pg!);
  });
  const problems = await t.run(async (c) => await c.db.query("problems").collect());
  expect(problems.map((p) => p.title)).toEqual(["The price is hidden"]);
  expect(problems[0]).toMatchObject({ times: 1, missed: 0, run: "site1" });
});

test("a grade drop is never told between a page test and a website test", async () => {
  const { t, team } = await setUp();
  const scheduled = () => t.run(async (c) => (await c.db.system.query("_scheduled_functions").collect()).length);
  await t.run(async (c) => {
    await c.db.insert("runs", row(team, "site1", 10, { score: 80 }));
    await gradeDropped(c, (await c.db.get(await c.db.insert("runs", row(team, "page1", 20, { subject: true, score: 30 }))))!);
  });
  expect(await scheduled()).toBe(0);
  await t.run(async (c) => {
    await c.db.insert("runs", row(team, "page2", 30, { subject: true, score: 95 }));
    await gradeDropped(c, (await c.db.get(await c.db.insert("runs", row(team, "site2", 40, { score: 78 }))))!);
  });
  expect(await scheduled()).toBe(0);
  await t.run(async (c) => { await gradeDropped(c, (await c.db.get(await c.db.insert("runs", row(team, "site3", 50, { score: 60 }))))!); });
  expect(await scheduled()).toBe(1);
});

test("a website's grade history leaves page tests out, and a page's leaves the website out", async () => {
  const { t, team } = await setUp();
  await t.run(async (c) => {
    await c.db.insert("runs", row(team, "site1", 10, { score: 80 }));
    await c.db.insert("runs", row(team, "page1", 20, { subject: true, score: 30 }));
    await c.db.insert("runs", row(team, "site2", 30, { score: 70 }));
  });
  const site = await t.run(async (c) => await historyOf(c, team, "example.com"));
  expect(site.map((h) => h.uuid)).toEqual(["site1", "site2"]);
  const pg = await t.run(async (c) => await historyOf(c, team, "example.com", undefined, "page"));
  expect(pg.map((h) => h.uuid)).toEqual(["page1"]);
});
