import { memory, standins } from "@climbos/crm";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { codeOf } from "../convex/crm";
import { happen, type Happening } from "../convex/happenings";
import { b64url, MINUTE, seal, sha256 } from "../convex/lib";
import { eraseNext } from "../convex/plugs";
import schema from "../convex/schema";
import { addDays, dayOf, pageOf, sourceOf, startOf } from "../convex/traffic";
import { visitsScript } from "../../web/src/server/visits";

const modules = import.meta.glob("../convex/**/*.ts"), NOON = Date.UTC(2027, 0, 11, 12);
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOON); Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), SITE_URL: "https://climbos.test" }); });
afterEach(() => { standins.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => codeOf(e)?.code ?? String(e));
const settled = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

async function join(t: T, name: string, o: { team?: Id<"teams">; crm?: boolean } = {}) {
  const token = `session-${name}`, hash = await sha256(token), at = Date.now(), url = `https://crm.test/${name}`;
  const made = await t.run(async (c) => {
    const user = await c.db.insert("users", { email: `${name}@climbos.test`, name, staff: false, recovery: [], createdAt: at }), { createTeam } = await import("../convex/teams"), team = o.team ?? (await createTeam(c, user, `${name}’s team`));
    if (o.team) await c.db.insert("members", { team, user, role: "member", joinedAt: at } as never);
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: at, seenAt: at, expiresAt: at + 9e11 } as never);
    return { user, team };
  }), crm = memory();
  if (o.crm) { standins.set(url, crm); const sealed = await seal("key", `crm:${made.team}`); await t.run(async (c) => { await c.db.insert("crms", { team: made.team, url, sealed, tail: "key", secret: "shh", hook: "h", by: made.user, createdAt: at }); }); }
  return { ...made, crm, at: { token, team: made.team } };
}
type A = Awaited<ReturnType<typeof join>>;
const row = async (t: T, a: A, ask = true, host = "shop.climbos.app") => { const s = await t.mutation(i.traffic.addSite, { ...a.at, url: host }); if (!ask) await t.mutation(i.traffic.setSite, { ...a.at, site: s.id, ask }); return { ...s, key: /\/v\/([\w-]+)\.js/.exec(s.script)![1]! }; };
const ANN = "a".repeat(32), BO = "b".repeat(32);
let n = 0;
type Hit = { id: string; kind: "view" | "time" | "click" | "form" | "bye"; page: string; name?: string; seconds?: number; from?: string; utm?: { source?: string; medium?: string; campaign?: string } };
const hit = (o: Partial<Hit> = {}): Hit => ({ id: `hit-${String(++n).padStart(10, "0")}`, kind: "view", page: "/", ...o });
const hear = (t: T, s: { key: string; host: string }, hits: Hit[], o: { visitor?: string; ticket?: string; country?: string; host?: string } = {}) => t.mutation(i.traffic.heard, { key: s.key, host: s.host, device: "phone", hits, ...o });
const all = <N extends "trafficHits" | "trafficVisitors" | "trafficSessions" | "trafficDays" | "trafficTickets" | "happenings" | "reportCounts" | "reportDeals">(t: T, name: N) => t.run(async (c) => await c.db.query(name).collect());
const tell = (t: T, team: Id<"teams">, l: Happening[]) => t.run(async (c) => { for (const h of l) await happen(c, team, h); });
const person = (t: T, a: A, id: string, email: string) => t.run(async (c) => { await c.db.insert("addresses", { team: a.team, email, person: id, state: "unknown", source: "Test", at: 0, without: [], token: `token-${id}` } as never); });
const counted = async (t: T) => { vi.advanceTimersByTime(2 * MINUTE); await t.mutation(i.reports.count, {}); await settled(t); };

describe("days", () => {
  test("a day begins at midnight there, also when the clocks change", () => {
    expect(dayOf(Date.UTC(2027, 0, 10, 23, 30), "Europe/Berlin")).toBe("2027-01-11");
    for (const zone of ["UTC", "Europe/Berlin", "America/New_York", "Asia/Dhaka", "Asia/Kathmandu", "Pacific/Auckland"]) for (const day of ["2027-01-11", "2027-03-14", "2027-03-28", "2027-10-31", "2027-11-07"]) {
      const at = startOf(day, zone);
      expect([dayOf(at, zone), dayOf(at - 1, zone)]).toEqual([day, addDays(day, -1)]);
    }
  });
  test("a page has no query and nothing that says who someone is", () => {
    expect(["/pricing/?a=b#c", "/u/ann@x.test/edit", "/u/ann%40x.test", "/order/12345678", "/reset/9f8e7d6c5b4a39281706f5e4d3c2", "/blog/how-we-cut-our-costs-by-30-percent", "", "//a"].map(pageOf)).toEqual(["/pricing", "/u/:email/edit", "/u/:email", "/order/:id", "/reset/:id", "/blog/how-we-cut-our-costs-by-30-percent", "/", "/a"]);
  });
  test("where someone came from", () => {
    expect(sourceOf("x.test", "www.google.de", undefined, false)).toEqual({ source: "search", from: "google.de" });
    expect(sourceOf("x.test", "www.google.com", { source: "google", medium: "cpc" }, false)).toEqual({ source: "ads", from: "google" });
    expect(sourceOf("x.test", "www.x.test", undefined, false)).toEqual({ source: "direct" });
    expect(sourceOf("x.test", "chatgpt.com", undefined, false).source).toBe("ai");
    expect(sourceOf("x.test", "notgoogle.com", undefined, false).source).toBe("site");
    expect(sourceOf("x.test", undefined, { source: "ann@x.test" }, false)).toEqual({ source: "direct" });
    expect(sourceOf("x.test", undefined, undefined, true).source).toBe("email");
  });
});

describe("the websites", () => {
  test("only admins change them, and another team doesn't see them", async () => {
    const t = start(), a = await join(t, "ann"), b = await join(t, "bob"), m = await join(t, "mia", { team: a.team }), s = await row(t, a);
    expect(s.script).toBe(`<script async src="https://climbos.test/v/${s.key}.js"></script>`);
    expect((await row(t, a, true, "https://www.shop.climbos.app/x")).id).toBe(s.id); // the same website
    expect(await code(t.mutation(i.traffic.addSite, { ...m.at, url: "other.climbos.app" }))).toBe("forbidden");
    expect(await code(t.mutation(i.traffic.addSite, { ...a.at, url: "http://127.0.0.1/" }))).not.toBe("ok");
    for (const f of [i.traffic.summary, i.traffic.days, i.traffic.pages, i.traffic.sources]) expect(await code(t.query(f, { ...b.at, site: s.id }))).toBe("not_found");
    expect(await code(t.action(i.traffic.people, { ...b.at, site: s.id }))).toBe("not_found");
    expect(await code(t.query(i.traffic.summary, { token: b.at.token, team: a.team, site: s.id }))).toBe("not_found");
    expect(await code(t.mutation(i.traffic.removeSite, { ...b.at, site: s.id }))).toBe("not_found");
    expect(await code(t.mutation(i.traffic.setSite, { ...b.at, site: s.id, ask: false }))).toBe("not_found");
    expect((await t.query(i.traffic.sites, b.at)).sites).toEqual([]);
    expect(await t.query(i.traffic.script, { key: s.key })).toMatchObject({ host: "shop.climbos.app", ask: true });
    expect(await t.query(i.traffic.script, { key: "nobodyhasthis" })).toBeNull();
  });
  test("looks for the script only on the website itself", async () => {
    const t = start(), a = await join(t, "ann"), s = await row(t, a), asked: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => { asked.push(String(u)); return new Response(null, { status: 302, headers: { location: "https://internal.climbos.app/" } }); });
    expect((await t.action(i.traffic.check, { ...a.at, site: s.id })).found).toBe(false);
    expect(asked.every((u) => /^https:\/\/(www\.)?shop\.climbos\.app\//.test(u))).toBe(true);
    vi.stubGlobal("fetch", async () => new Response(`<html>${s.script}`));
    expect((await t.action(i.traffic.check, { ...a.at, site: s.id })).found).toBe(true);
  });
});

describe("the door", () => {
  test("counts visits into days, and the same hit only once", async () => {
    const t = start(), a = await join(t, "ann"), s = await row(t, a), first = hit({ page: "/pricing?secret=1", from: "www.google.com" });
    await hear(t, s, [first], { visitor: ANN, country: "DE" });
    await hear(t, s, [first], { visitor: ANN, country: "DE" });
    vi.advanceTimersByTime(40_000);
    await hear(t, s, [hit({ kind: "time", page: "/pricing", seconds: 40 })], { visitor: ANN });
    await hear(t, s, [hit({ page: "/about", from: s.host })], { visitor: ANN, country: "DE" });
    await hear(t, s, [hit({ kind: "click", page: "/about", name: "Book a demo" }), hit({ kind: "form", page: "/about", name: "ann@x.test" })], { visitor: ANN });
    await hear(t, s, [hit({ page: "/about" })], { visitor: BO });
    await settled(t);
    const on = { ...a.at, site: s.id };
    expect(await t.query(i.traffic.summary, on)).toMatchObject({ visits: { n: 2, before: 0 }, views: { n: 3 }, visitors: { n: 2 }, forms: { n: 0 }, secondsOnPage: { n: 13 }, small: true, agreedOnly: true, period: { zone: "UTC", zoneChosen: false, unfinished: true, days: 30 } });
    expect((await t.query(i.traffic.pages, on)).pages).toEqual([{ page: "/about", views: 2, began: 1, seconds: 0, problems: [] }, { page: "/pricing", views: 1, began: 1, seconds: 40, problems: [] }]);
    expect((await t.query(i.traffic.sources, on)).rows).toEqual([{ value: "search", label: "Search", n: 1 }, { value: "direct", label: "Straight here", n: 1 }]);
    expect((await t.query(i.traffic.sources, { ...on, by: "country" })).rows).toEqual([{ value: "DE", label: "DE", n: 1 }]);
    expect((await t.query(i.traffic.sources, { ...on, by: "click" })).rows).toEqual([{ value: "Book a demo", label: "Book a demo", n: 1 }]);
    const days = (await t.query(i.traffic.days, on)).days;
    expect([days.length, days.at(-1), days[0]!.visits]).toEqual([30, { day: "2027-01-11", visits: 2, views: 3, visitors: 2, before: 0 }, 0]);
    expect(JSON.stringify([await all(t, "trafficHits"), await all(t, "trafficVisitors"), await all(t, "trafficSessions")])).not.toMatch(/secret|ann@x|aaaaaaaa/);
  });
  test("takes nothing without a yes, from another website, or for a key that doesn't exist", async () => {
    const t = start(), a = await join(t, "ann"), s = await row(t, a);
    expect(await hear(t, s, [hit()])).toBe("quiet");
    expect(await code(hear(t, s, [hit()], { visitor: ANN, host: "evil.climbos.app" }))).toBe("not_found");
    expect(await code(hear(t, { ...s, key: "nobodyhasthis" }, [hit()], { visitor: ANN }))).toBe("not_found");
    expect(await hear(t, s, [hit()], { visitor: ANN, host: "www.shop.climbos.app" })).toBe("ok");
    expect(await all(t, "trafficHits")).toHaveLength(1);
  });
  test("without asking, it counts visits and remembers nobody", async () => {
    const t = start(), a = await join(t, "ann"), s = await row(t, a, false);
    await hear(t, s, [hit({ from: "bing.com" })]);
    await hear(t, s, [hit({ page: "/b", from: s.host })]);
    await settled(t);
    expect([(await all(t, "trafficVisitors")).length, (await all(t, "trafficSessions")).length]).toEqual([0, 0]);
    expect(await t.query(i.traffic.summary, { ...a.at, site: s.id })).toMatchObject({ visits: { n: 1 }, views: { n: 2 }, visitors: { n: 0 } });
  });
  test("a flood is stopped at the website's limit", async () => {
    const t = start(), a = await join(t, "ann"), s = await row(t, a, false);
    let last = "ok";
    for (let x = 0; x < 1300 && last === "ok"; x++) last = await code(hear(t, s, []));
    expect(last).toBe("slow_down");
  });
  test("adds up more than one piece, also when the first try was lost", async () => {
    const t = start(), a = await join(t, "ann"), s = await row(t, a, false);
    await t.run(async (c) => { for (let x = 0; x < 250; x++) await c.db.insert("trafficHits", { team: a.team, site: s.id as Id<"trafficSites">, hit: `x${x}`, kind: "view", page: "/", at: NOON, day: "2027-01-11", first: true, fresh: false, source: "direct", device: "phone", added: false }); await c.db.patch(s.id as Id<"trafficSites">, { rolling: NOON - 10 * MINUTE }); });
    await t.mutation(i.traffic.tick, {});
    await settled(t);
    expect((await t.query(i.traffic.summary, { ...a.at, site: s.id })).visits.n).toBe(250);
    await t.mutation(i.traffic.tick, {}); await settled(t);
    expect((await t.query(i.traffic.summary, { ...a.at, site: s.id })).visits.n).toBe(250);
  });
  test("a website with endless pages keeps 500 a day, and the totals stay right", async () => {
    const t = start(), a = await join(t, "ann"), s = await row(t, a, false);
    await t.run(async (c) => { for (let x = 0; x < 520; x++) await c.db.insert("trafficHits", { team: a.team, site: s.id as Id<"trafficSites">, hit: `x${x}`, kind: "view", page: `/p${x}`, at: NOON, day: "2027-01-11", first: true, fresh: false, source: "direct", device: "phone", added: false }); });
    await t.mutation(i.traffic.tick, {}); await settled(t);
    const p = await t.query(i.traffic.pages, { ...a.at, site: s.id });
    expect([p.total, p.pages[0]]).toEqual([501, { page: "*", views: 20, began: 20, seconds: 0, problems: [] }]);
    expect((await t.query(i.traffic.summary, { ...a.at, site: s.id })).visits.n).toBe(520);
  });
});

describe("who it is", () => {
  const known = async () => { const t = start(), a = await join(t, "ann", { crm: true }), s = await row(t, a), [p] = await a.crm.create("person", [{ values: { firstName: "Bo", lastName: "Diaz" } }]); await person(t, a, p!.id, "bo@x.test"); return { t, a, s, id: p!.id, ticket: async (url = "https://shop.climbos.app/pricing?a=1#top") => { const to = await t.mutation(i.traffic.ticket, { team: a.team, person: p!.id, email: "bo@x.test", url }); return { to, ticket: /cv=([\w-]+)/.exec(to)?.[1] }; } }; };
  test("a link from our email says who it is, once, and writes one visit into their history", async () => {
    const { t, a, s, id, ticket } = await known(), { to, ticket: k } = await ticket();
    expect(to).toMatch(/^https:\/\/shop\.climbos\.app\/pricing\?a=1&cv=[\w-]{32}#top$/);
    await hear(t, s, [hit({ page: "/pricing" })], { visitor: ANN, ticket: k });
    vi.advanceTimersByTime(60_000);
    await hear(t, s, [hit({ kind: "time", page: "/pricing", seconds: 60 }), hit({ page: "/about", from: s.host })], { visitor: ANN });
    await hear(t, s, [hit()], { visitor: BO, ticket: k }); // copied
    expect(await all(t, "happenings")).toEqual([]); // not over yet
    vi.advanceTimersByTime(31 * MINUTE);
    await t.mutation(i.traffic.tick, {}); await t.mutation(i.traffic.tick, {}); await settled(t);
    const h = await all(t, "happenings");
    expect(h).toMatchObject([{ kind: "site.visited", person: id, email: "bo@x.test", host: "shop.climbos.app", about: s.id, title: "Visited /pricing, 2 pages in 1 minute" }]);
    expect(JSON.parse(h[0]!.data)).toMatchObject({ pages: ["/pricing", "/about"], views: 2, seconds: 60, source: "email" });
    expect(await t.action(i.traffic.people, { ...a.at, site: s.id })).toMatchObject({ total: 1, stale: null, people: [{ person: id, name: "Bo Diaz", email: "bo@x.test", visits: 1, views: 2 }] });
    // Back the next day: known without a ticket, and a visit of its own.
    vi.setSystemTime(NOON + 86_400_000);
    await hear(t, s, [hit()], { visitor: ANN });
    vi.advanceTimersByTime(31 * MINUTE); await t.mutation(i.traffic.tick, {});
    expect(await all(t, "happenings")).toHaveLength(2);
    standins.clear();
    vi.stubGlobal("fetch", async () => { throw new Error("down"); });
    expect(await t.action(i.traffic.people, { ...a.at, site: s.id })).toMatchObject({ stale: expect.stringMatching(/isn’t answering/), people: [{ name: null, email: "bo@x.test" }] });
  });
  test("a ticket is refused when it's old, for another team, or without a yes, and isn't made for other websites", async () => {
    const { t, s, ticket } = await known(), b = await join(t, "bob"), other = await row(t, b, true, "bob.climbos.app");
    expect((await ticket("https://elsewhere.climbos.app/?x=1")).to).toBe("https://elsewhere.climbos.app/?x=1");
    expect((await ticket("javascript:alert(1)")).to).toBe("javascript:alert(1)");
    const k = (await ticket()).ticket;
    expect(await hear(t, s, [hit()], { ticket: k })).toBe("quiet");
    await hear(t, other, [hit()], { visitor: BO, ticket: k });
    vi.advanceTimersByTime(31 * MINUTE);
    await hear(t, s, [hit()], { visitor: ANN, ticket: k });
    expect((await all(t, "trafficVisitors")).filter((v) => v.person)).toEqual([]);
  });
  test("the team's own server may say who it is, a visitor without a yes stays unknown", async () => {
    const { t, a, s, id } = await known(), b = await join(t, "bob");
    expect(await code(t.mutation(i.traffic.identify, { ...a.at, visitor: ANN, email: "bo@x.test" }))).toBe("not_found");
    await hear(t, s, [hit()], { visitor: ANN });
    expect(await code(t.mutation(i.traffic.identify, { ...b.at, visitor: ANN, email: "bo@x.test" }))).toBe("not_found");
    expect(await code(t.mutation(i.traffic.identify, { ...a.at, visitor: ANN, email: "nobody@x.test" }))).toBe("not_found");
    expect(await t.mutation(i.traffic.identify, { ...a.at, visitor: ANN, email: "Bo@x.test" })).toEqual({ person: id });
    expect(await all(t, "trafficSessions")).toMatchObject([{ person: id }]); // the visit going on is theirs
  });
  test("someone who takes their yes back is forgotten, and an erased or merged person too", async () => {
    const { t, a, s, id } = await known();
    for (const v of [ANN, BO]) { await hear(t, s, [hit()], { visitor: v }); await t.mutation(i.traffic.identify, { ...a.at, visitor: v, person: id }); }
    await hear(t, s, [hit({ kind: "bye" })], { visitor: BO });
    expect([(await all(t, "trafficVisitors")).length, (await all(t, "trafficSessions")).length]).toEqual([1, 1]);
    await t.mutation(i.partners.person, { team: a.team, from: id, to: "kept" }); await settled(t);
    expect(await all(t, "trafficVisitors")).toMatchObject([{ person: "kept" }]);
    await t.mutation(i.partners.person, { team: a.team, from: "kept", to: null }); await settled(t);
    expect([(await all(t, "trafficVisitors")).length, (await all(t, "trafficSessions")).length]).toEqual([0, 0]);
  });
});

describe("keeping and erasing", () => {
  test("raw visits go after 90 days, day totals stay, and removing a website or the team takes all", async () => {
    const t = start(), a = await join(t, "ann"), s = await row(t, a);
    await hear(t, s, [hit()], { visitor: ANN }); await settled(t);
    vi.setSystemTime(NOON + 91 * 86_400_000);
    await t.mutation(i.traffic.tick, {}); await t.mutation(i.traffic.sweep, {}); await settled(t);
    expect([(await all(t, "trafficHits")).length, (await all(t, "trafficSessions")).length, (await all(t, "trafficVisitors")).length]).toEqual([0, 0, 1]);
    expect((await t.query(i.traffic.summary, { ...a.at, site: s.id, from: "2027-01-11", to: "2027-01-11" })).visits.n).toBe(1);
    await t.mutation(i.traffic.removeSite, { ...a.at, site: s.id }); await settled(t);
    expect([(await all(t, "trafficVisitors")).length, (await all(t, "trafficDays")).length]).toEqual([0, 0]);
    const again = await row(t, a); await hear(t, again, [hit()], { visitor: ANN }); await tell(t, a.team, [{ kind: "person.added", key: "p1", title: "Added Bo" }]); await counted(t);
    for (let x = 0; x < 200 && (await t.run(async (c) => await eraseNext(c, a.team))); x++);
    for (const name of ["trafficHits", "trafficVisitors", "trafficSessions", "trafficDays", "reportCounts"] as const) expect(await all(t, name)).toEqual([]);
  });
});

describe("reports", () => {
  const deal = (id: string, to: string, at: number, amount?: number): Happening => ({ kind: "deal.moved", key: `m${id}${to}${at}`, title: "Moved", deal: id, about: to, at, data: { record: id, from: "NEW", to, fromLabel: "New", toLabel: to, amount: amount === undefined ? null : { amount, currency: "EUR" } } });
  test("count each happening once, in the team's day, and again after the zone changed", async () => {
    const t = start(), a = await join(t, "ann"), b = await join(t, "bob"), late = Date.UTC(2027, 0, 10, 23, 30);
    await tell(t, a.team, Array.from({ length: 450 }, (_, x) => ({ kind: "person.added" as const, key: `p${x}`, title: "Added", at: x ? NOON : late, ...(x < 100 ? { data: { import: "i1" } } : {}) })));
    await counted(t); await counted(t);
    const q = { ...a.at, from: "2027-01-11", to: "2027-01-11" };
    expect(await t.query(i.reports.overview, q)).toMatchObject({ people: { n: 449, before: 1, imported: 99 }, visits: null, answers: null, meetings: null, period: { zone: "UTC", zoneChosen: false, counting: false, countedTo: expect.any(Number) } });
    expect((await t.query(i.reports.overview, b.at)).people.n).toBe(0);
    await t.mutation(i.reports.setZone, { ...a.at, zone: "Europe/Berlin" });
    expect((await t.query(i.reports.overview, q)).period.counting).toBe(true);
    await tell(t, a.team, [{ kind: "person.added", key: "new", title: "Added", at: NOON }]);
    await settled(t); await counted(t);
    expect(await t.query(i.reports.overview, q)).toMatchObject({ people: { n: 451, before: 0 }, period: { zone: "Europe/Berlin", zoneChosen: true, counting: false } });
    expect(new Set((await all(t, "reportCounts")).map((r) => r.round)).size).toBe(1);
    expect(await code(t.mutation(i.reports.setZone, { ...a.at, zone: "Mars/Base" }))).toBe("invalid");
    expect(await code(t.query(i.reports.overview, { token: b.at.token, team: a.team }))).toBe("not_found");
    for (const bad of [{ from: "2027-02-30" }, { from: "2027-01-11", to: "2027-01-01" }, { from: "2020-01-01" }]) expect(await code(t.query(i.reports.overview, { ...a.at, ...bad }))).toBe("invalid");
  });
  test("sales: won and lost, money by currency, owners and reasons, and still an answer without the CRM", async () => {
    const t = start(), a = await join(t, "ann", { crm: true }), [x, y, z] = await a.crm.create("deal", [{ values: { name: "One", stage: "NEW", owner: a.user } }, { values: { name: "Two", stage: "NEW" } }, { values: { name: "Three", stage: "NEW", amount: { amount: 70, currency: "EUR" } } }]);
    await a.crm.create("note", [{ values: { title: "Why it was lost", body: "Too expensive" }, about: [{ kind: "deal", id: y!.id }] }]);
    await tell(t, a.team, [{ kind: "deal.added", key: "d1", title: "New deal", deal: x!.id, at: NOON - 4 * 86_400_000, data: { record: x!.id, stage: "NEW", stageLabel: "New" } }, deal(x!.id, "WON", NOON, 100), deal(y!.id, "LOST", NOON, 50), deal("binned", "WON", NOON, 999), { kind: "record.removed", key: "r1", title: "Bin", at: NOON, data: { record: "binned", kind: "deal" } }, deal(x!.id, "NEW", NOON - 86_400_000)]);
    await counted(t);
    const r = await t.action(i.reports.sales, a.at);
    expect(r).toMatchObject({ problem: null, unsaid: 0, reasons: [{ text: "Too expensive", n: 1 }], owners: [{ name: "ann", n: 1, money: [{ currency: "EUR", amount: 100 }] }], numbers: { won: 1, lost: 1, winRate: { n: 50, before: null, of: 2, small: true }, average: [{ currency: "EUR", amount: 100, of: 1 }], daysToWin: { n: 4, of: 1, small: true } } });
    expect(r.open!.find((s) => s.stage === "NEW")).toMatchObject({ n: 3 });
    expect(r.open!.some((s) => /won|lost|customer/i.test(s.stage ?? ""))).toBe(false);
    expect((await t.action(i.reports.exportTab, { ...a.at, tab: "sales" })).csv).toMatch(/Too expensive,1/);
    standins.clear(); vi.stubGlobal("fetch", async () => { throw new Error("down"); });
    expect(await t.action(i.reports.sales, a.at)).toMatchObject({ open: null, owners: null, numbers: { won: 1 }, problem: expect.stringMatching(/isn’t answering/) });
    void z;
  });
  test("website: grades, open problems on pages, and what a fix did", async () => {
    const t = start(), a = await join(t, "ann"), s = await row(t, a, false), uuid = crypto.randomUUID(), fixedAt = NOON - 5 * 86_400_000;
    await t.run(async (c) => {
      const run = await c.db.insert("runs", { team: a.team, uuid, source: "web", place: "cloud", host: "www.shop.climbos.app", status: "finished", score: 72, visitors: 1, done: 1, charged: 0, held: 0, limit: 1, attempts: 0, date: NOON, updatedAt: NOON, body: JSON.stringify({ analysis: { findings: [{ id: "f1", evidence: [{ visitor: "v1", step: 1 }] }, { id: "f2", evidence: [{ visitor: "v1", step: 2 }] }] } }) });
      await c.db.insert("visits", { run, visit: "v1", updatedAt: NOON, body: JSON.stringify({ steps: [{ index: 0, url: "https://www.shop.climbos.app/" }, { index: 1, url: "https://www.shop.climbos.app/pricing?x=1" }, { index: 2, url: "https://pay.other.test/" }] }) });
      const p = { team: a.team, host: "www.shop.climbos.app", area: "x", severity: "high", fix: "x", first: 0, last: 0, times: 1, run: uuid, missed: 0 };
      await c.db.insert("problems", { ...p, key: "k1", title: "Open one", finding: "f1", state: "open" });
      await c.db.insert("problems", { ...p, key: "k2", title: "Elsewhere", finding: "f2", state: "open" });
      await c.db.insert("problems", { ...p, key: "k3", title: "Fixed one", finding: "f1", state: "fixed", how: "measured", changed: fixedAt });
      for (const [day, views] of [[dayOf(fixedAt - 86_400_000, "UTC"), 40], ["2027-01-10", 50]] as const) for (const page of ["", "/pricing"]) await c.db.insert("trafficDays", { team: a.team, site: s.id as Id<"trafficSites">, page, part: "all", value: "", day, views, visits: views, visitors: 0, seconds: 0, times: 0 });
      await c.db.insert("trafficDays", { team: a.team, site: s.id as Id<"trafficSites">, page: "", part: "page", value: "/pricing", day: "2027-01-10", views: 50, visits: 50, visitors: 0, seconds: 0, times: 0 });
    });
    await t.mutation(i.traffic.tick, {}); await counted(t);
    expect((await t.query(i.traffic.pages, { ...a.at, site: s.id })).pages).toMatchObject([{ page: "/pricing", views: 50, problems: ["k1"] }]);
    expect(await t.query(i.reports.website, a.at)).toMatchObject({ host: "shop.climbos.app", grades: [{ uuid, score: 72 }], problems: [{ severity: "critical", n: 0 }, { severity: "high", n: 2 }, { n: 0 }, { n: 0 }], fixes: [{ title: "Fixed one", result: "worked", visits: { pages: ["/pricing"], before: 40, after: 50, unfinished: true, small: false } }] });
    const b = await join(t, "bob");
    expect((await t.query(i.reports.website, b.at)).host).toBeNull();
  });
});

describe("the script", () => {
  type Sent = { key: string; visitor?: string; ticket?: string; hits: Hit[] };
  /** As much of a browser as the script uses. */
  function open(o: { ask?: boolean; words?: boolean; url?: string; nav?: object; store?: Record<string, string>; referrer?: string; framed?: boolean; win?: object } = {}) {
    const on: Record<string, ((e: unknown) => void)[]> = {}, sent: Sent[] = [], store = o.store ?? {}, u = new URL(o.url ?? "https://shop.climbos.app/pricing"), location = { hostname: u.hostname, pathname: u.pathname, search: u.search, hash: u.hash }, made: { tag: string; textContent: string; onclick?: () => void }[] = [], shown: unknown[] = [];
    const listen = (name: string, f: (e: unknown) => void) => { (on[name] ??= []).push(f); }, place = (to: string) => { const x = new URL(to, u); Object.assign(location, { pathname: x.pathname, search: x.search, hash: x.hash }); };
    const el = (tag: string) => { const e = { tag, textContent: "", style: {}, setAttribute() {}, append() {}, remove() { shown.length = 0; } }; made.push(e); return e; };
    const w: Record<string, unknown> = { location, crypto, localStorage: store, history: { state: null, replaceState: (_: unknown, __: string, to: string) => place(to), pushState: (_: unknown, __: string, to: string) => place(to) }, addEventListener: listen, dispatchEvent() {}, fetch: async (_: string, r: { body: string }) => { sent.push(JSON.parse(r.body) as Sent); }, ...o.win };
    w.top = o.framed ? {} : w;
    const d = { hidden: false, referrer: o.referrer ?? "", addEventListener: listen, createElement: el, body: { append: (e: unknown) => shown.push(e) } };
    const code = visitsScript({ key: "abcdefghijkl", url: "https://climbos.test", ask: o.ask ?? true, words: o.words === false ? null : { question: "OK?", yes: "Yes", no: "No" } });
    new Function("window", "document", "navigator", code)(w, d, o.nav ?? {});
    return { w: w as { climbos: { agree(): void; refuse(): void; id(): string | null; state(): string }; history: { pushState(a: unknown, b: string, c: string): void } }, d, sent, store, location, made, shown, code, fire: (name: string, e: unknown = {}) => on[name]?.forEach((f) => f(e)) };
  }
  const hits = (p: { sent: Sent[] }) => p.sent.flatMap((s) => s.hits.map(({ id: _, ...h }) => h));
  test("is under 3 KB", () => { expect(new TextEncoder().encode(visitsScript({ key: "abcdefghijklmnop", url: "https://climbos.app", ask: true, words: { question: "We count visits to make this site better. Is that OK?", yes: "Yes, that’s fine", no: "No thanks" } })).length).toBeLessThan(3000); });
  test("keeps and sends nothing until they agree, then counts the page they are on", () => {
    const p = open({ url: "https://shop.climbos.app/pricing?utm_source=news&utm_medium=email&cv=tick&q=ann%40x.test#a", referrer: "https://mail.google.com/mail/u/0" });
    expect([p.sent, p.store, p.w.climbos.state(), p.w.climbos.id(), p.shown.length]).toEqual([[], {}, "asking", null, 1]);
    expect(p.location.search).toBe("?utm_source=news&utm_medium=email&q=ann%40x.test"); // the ticket is gone either way
    p.made.find((e) => e.textContent === "Yes")!.onclick!();
    expect(p.sent).toMatchObject([{ key: "abcdefghijkl", visitor: p.w.climbos.id(), ticket: "tick", hits: [{ kind: "view", page: "/pricing", from: "mail.google.com", utm: { source: "news", medium: "email" } }] }]);
    expect(JSON.stringify(p.sent)).not.toContain("x.test");
    vi.advanceTimersByTime(5000);
    p.w.history.pushState(null, "", "/about");
    expect(hits(p).slice(1)).toEqual([{ kind: "time", page: "/pricing", seconds: 5 }, { kind: "view", page: "/about", from: "shop.climbos.app" }]);
    expect(p.sent[2]!.ticket).toBeUndefined();
    expect(open({ store: p.store }).sent[0]!.visitor).toBe(p.w.climbos.id()); // known on the next page
  });
  test("a no is kept, and taking a yes back tells us to forget", () => {
    const p = open(); p.w.climbos.refuse();
    expect([p.sent, p.store.climbos, p.shown.length]).toEqual([[], "no", 0]);
    const again = open({ store: p.store, ask: false }); expect([again.sent, again.shown.length]).toEqual([[], 0]);
    const q = open(); q.w.climbos.agree(); q.w.climbos.refuse(); q.fire("click", { target: { closest: () => ({ tagName: "BUTTON", getAttribute: () => "x" }) } });
    expect(hits(q).map((h) => h.kind)).toEqual(["view", "bye"]);
    expect(q.w.climbos.id()).toBeNull();
  });
  test("stays off for GPC, Do Not Track, test visitors and frames, also after a yes", () => {
    for (const o of [{ nav: { globalPrivacyControl: true } }, { nav: { doNotTrack: "1" } }, { nav: { webdriver: true } }, { framed: true }, { win: { webkit: { messageHandlers: { wg: {} } } } }]) { const p = open({ ...o, ask: false }); p.w.climbos.agree(); expect([p.sent, p.store, p.shown.length, p.w.climbos.state()]).toEqual([[], {}, 0, "off"]); }
  });
  test("without asking it keeps nothing, and sends names of buttons and forms, never what was typed", () => {
    const p = open({ ask: false }), input = { getAttribute: (x: string) => ({ name: "Contact" })[x] ?? null, name: { value: "Ann typed this" }, elements: [{ value: "ann@x.test" }] };
    p.fire("click", { target: { closest: () => ({ tagName: "BUTTON", getAttribute: () => "Book a demo" }) } }); p.fire("click", { target: { closest: () => null } }); p.fire("submit", { target: input });
    expect(hits(p)).toEqual([{ kind: "view", page: "/pricing", utm: {} }, { kind: "click", page: "/pricing", name: "Book a demo" }, { kind: "form", page: "/pricing", name: "Contact" }]);
    expect([p.store, p.sent.every((s) => !s.visitor), p.shown.length]).toEqual([{}, true, 0]);
    vi.advanceTimersByTime(3000); p.d.hidden = true; p.fire("visibilitychange"); p.fire("pagehide");
    expect(hits(p).slice(3)).toEqual([{ kind: "time", page: "/pricing", seconds: 3 }]);
  });
});
