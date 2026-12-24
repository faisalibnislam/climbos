// Projects that are only a name, such as "Job search": kept beside websites, never shown by their key, and refused where an address is needed.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { sha256 } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { isNamed, newKey } from "../convex/namedRules";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9);
beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, { MAIL: "off", SITE_URL: "https://climbos.test" }); });
afterEach(() => { vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams">; user: Id<"users"> };
const problem = async (reply: Promise<unknown>) => reply.then(() => ({ code: "ok", message: "" }), (e) => (typeof e.data === "string" ? JSON.parse(e.data) : e.data) ?? { code: String(e), message: "" });
async function join(t: T, email: string, of?: Who, role: "admin" | "member" | "viewer" = "member"): Promise<Who> {
  const token = `token-${email}`, hash = await sha256(token), { createTeam } = await import("../convex/teams");
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email, staff: false, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, expiresAt: NOW * 2 });
    if (of) await c.db.insert("members", { team: of.team, user, role, joinedAt: 1 });
    return { token, user, team: of?.team ?? (await createTeam(c, user, email)) };
  });
}
const at = ({ token, team }: Who) => ({ token, team });
const make = (t: T, who: Who, project: string) => t.mutation(i.projects.named, { ...at(who), project });
const put = (t: T, who: Who, host: string, o: Partial<Doc<"runs">> = {}) => t.run(async (c) => { await c.db.insert("runs", { team: who.team, by: who.user, uuid: crypto.randomUUID(), host, body: "{}", status: "finished", score: 70, visitors: 5, done: 5, charged: 0, held: 0, limit: DOLLAR, attempts: 1, place: "cloud", source: "web", date: Date.now(), updatedAt: Date.now(), ...o }); });
const credit = async (t: T, who: Who) => { const { post } = await import("../convex/credits"); await t.run(async (c) => { await post(c, { team: who.team, ref: "t:1", kind: "grant", amount: 50 * DOLLAR, note: "test" }); }); };
const body = (subject?: string) => JSON.stringify({ setup: { mode: "motivation", personas: [{}, {}], ...(subject ? { subject: { type: subject, title: "Hello", files: [], fields: {} } } : {}) } });
const begin = (t: T, who: Who, host: string, subject?: string) => t.mutation(i.runs.create, { ...at(who), uuid: crypto.randomUUID(), body: body(subject), host, visitors: 2, limit: 5 * DOLLAR, date: Date.now(), source: "web", place: "cloud" });

describe("a project's key", () => {
  test("can never be a website's address, and nothing else is taken for one", () => {
    for (let n = 0; n < 50; n++) expect(newKey()).toMatch(/^~[a-z0-9]{12}$/);
    expect(isNamed(newKey())).toBe(true);
    for (const x of ["example.com", "~", "~short", "~k3f9a2m7q1xz.com", "k3f9a2m7q1xz", ""]) expect(isNamed(x)).toBe(false);
  });
});
describe("a project that is only a name", () => {
  test("is made once, whatever the letters' size, and is found again by its name or key", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    const a = await make(t, ann, "  Job   search "), b = await make(t, ann, "job search"), c = await make(t, ann, a.host);
    expect(a.name).toBe("Job search");
    expect(isNamed(a.host)).toBe(true);
    expect([b, c]).toEqual([a, a]);
    expect((await t.query(i.projects.names, at(ann))).names).toEqual([a]);
  });
  test("belongs to its team, needs a name, and viewers can't make one", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), vic = await join(t, "vic@x.test", ann, "viewer"), a = await make(t, ann, "Job search");
    expect(await problem(make(t, bob, a.host))).toMatchObject({ code: "not_found" });
    expect(await problem(make(t, ann, "   "))).toMatchObject({ code: "invalid" });
    expect(await problem(make(t, ann, "x".repeat(61)))).toMatchObject({ code: "invalid" });
    expect(await problem(make(t, vic, "Mine"))).toMatchObject({ code: "forbidden" });
  });
  test("can be renamed, but not to another project's name", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), a = await make(t, ann, "Job search"), b = await make(t, ann, "Wedding");
    await t.mutation(i.projects.rename, { ...at(ann), host: a.host, name: "New job" });
    expect((await t.query(i.projects.names, at(ann))).names.map((n) => n.name).sort()).toEqual(["New job", "Wedding"]);
    expect(await problem(t.mutation(i.projects.rename, { ...at(ann), host: b.host, name: "new JOB" }))).toMatchObject({ code: "taken" });
    expect(await problem(t.mutation(i.projects.rename, { ...at(ann), host: "example.com", name: "Shop" }))).toMatchObject({ code: "invalid" });
  });
  test("is listed with its name; a website has none", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), a = await make(t, ann, "Job search");
    await put(t, ann, a.host, { subject: "coldEmail", title: "Hello" }); await put(t, ann, "example.com");
    const list = await t.query(i.projects.list, at(ann));
    expect(Object.fromEntries(list.map((p) => [p.host, p.project]))).toEqual({ [a.host]: "Job search", "example.com": null });
    expect((await t.query(i.projects.tests, { ...at(ann), host: a.host })).project).toBe("Job search");
  });
  test("leaves the list with its tests, and its name can be used again", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), a = await make(t, ann, "Job search");
    await put(t, ann, a.host, { subject: "coldEmail" });
    await t.mutation(i.projects.remove, { ...at(ann), hosts: [a.host] });
    expect((await t.query(i.projects.names, at(ann))).names).toEqual([]);
    expect((await make(t, ann, "Job search")).host).not.toBe(a.host);
  });
});
test("says what its tests are of: its website once one was tested, else the type of the newest", async () => {
  const t = start(), ann = await join(t, "ann@x.test"), about = async () => Object.fromEntries((await t.query(i.projects.list, at(ann))).map((p) => [p.host, p.about]));
  await put(t, ann, "shop.com", { subject: "deck", date: NOW - 9000 }); await put(t, ann, "shop.com", { subject: "coldEmail", date: NOW - 5000 });
  expect(await about()).toEqual({ "shop.com": "coldEmail" });
  expect((await t.query(i.projects.tests, { ...at(ann), host: "shop.com" })).about).toBe("coldEmail");
  await put(t, ann, "shop.com", { date: NOW - 7000 });
  expect(await about()).toEqual({ "shop.com": null });
});
describe("which project a new test goes to", () => {
  test("the one used last for its type, else the last one; a competitor's site is never one of them", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), a = await make(t, ann, "Job search");
    await put(t, ann, a.host, { subject: "coldEmail", date: NOW - 5000 }); await put(t, ann, "shop.com", { date: NOW - 3000 });
    const watch = await t.run((c) => c.db.insert("schedules", { team: ann.team, by: ann.user, host: "rival.com", url: "https://rival.com", kind: "full", setup: "{}", visitors: 1, limit: 1, every: "month", drop: 10, hook: "h", on: true, nextAt: 1, lastAt: 0, createdAt: 1, watch: { name: "Rival" } } as never));
    await put(t, ann, "rival.com", { date: NOW - 1000, watch });
    expect((await t.query(i.projects.names, at(ann))).last).toEqual({ any: "shop.com", types: [{ type: "website", host: "shop.com" }, { type: "coldEmail", host: a.host }] });
  });
  test("a team without tests has none", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    expect((await t.query(i.projects.names, at(ann))).last).toEqual({ any: null, types: [] });
  });
});
describe("what a project without an address can't have", () => {
  test("a website test is refused; an email test starts", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), a = await make(t, ann, "Job search");
    await credit(t, ann);
    expect(await problem(begin(t, ann, a.host))).toMatchObject({ code: "invalid", message: expect.stringContaining("website") });
    expect(await problem(begin(t, ann, a.host, "coldEmail"))).toMatchObject({ code: "ok" });
  });
  test("a key that is another team's or made up is refused", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), a = await make(t, bob, "Theirs");
    await credit(t, ann);
    expect(await problem(begin(t, ann, a.host, "coldEmail"))).toMatchObject({ code: "not_found" });
    expect(await problem(begin(t, ann, newKey(), "coldEmail"))).toMatchObject({ code: "not_found" });
  });
  test("a panel is refused", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), a = await make(t, ann, "Job search");
    expect(await problem(t.mutation(i.panels.create, { ...at(ann), host: a.host, name: "Regulars", people: "[]" }))).toMatchObject({ code: "invalid" });
  });
});
describe("what people read says the name, never the key", () => {
  test("a report carries its project's name, on its own page and in the list", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), a = await make(t, ann, "Job search"), uuid = crypto.randomUUID();
    await put(t, ann, a.host, { subject: "coldEmail", uuid });
    expect((await t.query(i.runs.get, { ...at(ann), uuid })).project).toBe("Job search");
    expect((await t.query(i.runs.list, at(ann)))[0]!.project).toBe("Job search");
    await put(t, ann, "shop.com", { uuid: uuid.replace(/^./, "0"), date: NOW + 1 });
    expect((await t.query(i.runs.list, at(ann)))[0]!.project).toBe(null);
  });
  test("the spending list, search, and another site's comparison", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), a = await make(t, ann, "Job search");
    await put(t, ann, a.host, { subject: "coldEmail", title: "Hello", headline: "Too long", charged: DOLLAR }); await put(t, ann, "shop.com", { subject: "coldEmail", title: "Other", score: 80 });
    const spent = JSON.stringify(await t.query(i.spending.list, { ...at(ann), from: NOW - 1000, to: NOW + 1000 }));
    expect(spent).toContain("Tested Job search");
    expect(spent).not.toContain(a.host);
    const site = await t.query(i.insights.site, { ...at(ann), host: "shop.com", subject: "coldEmail" });
    expect(site.others).toEqual([{ host: "Job search", grade: 70 }]);
  });
});
