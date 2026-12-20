import { memory, standins } from "@climbos/crm";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { codeOf } from "../convex/crm";
import { happen, type Happening } from "../convex/happenings";
import { b64url, DAY, HOUR, MINUTE, seal, sha256 } from "../convex/lib";
import { eraseNext } from "../convex/plugs";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts"), NOON = Date.UTC(2027, 0, 11, 12);
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOON); Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), SITE_URL: "https://climbos.test" }); });
afterEach(() => { standins.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => codeOf(e)?.code ?? String(e));

async function join(t: T, name: string, o: { team?: Id<"teams">; role?: "admin" | "member"; crm?: boolean } = {}) {
  const token = `session-${name}`, hash = await sha256(token), at = Date.now(), url = `https://crm.test/${name}`;
  const made = await t.run(async (c) => {
    const user = await c.db.insert("users", { email: `${name}@climbos.test`, name, staff: false, recovery: [], createdAt: at }), { createTeam } = await import("../convex/teams"), team = o.team ?? (await createTeam(c, user, `${name}’s team`));
    if (o.team) await c.db.insert("members", { team, user, role: o.role ?? "member", joinedAt: at } as never);
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: at, seenAt: at, expiresAt: at + 9e11 } as never);
    return { user, team };
  }), crm = memory();
  if (o.crm) { standins.set(url, crm); const sealed = await seal("key", `crm:${made.team}`); await t.run(async (c) => { await c.db.insert("crms", { team: made.team, url, sealed, tail: "key", secret: "shh", hook: "h", by: made.user, createdAt: at }); }); }
  return { ...made, crm, at: { token, team: made.team } };
}
type A = Awaited<ReturnType<typeof join>>;
const tell = (t: T, team: Id<"teams">, l: Happening[]) => t.run(async (c) => { for (const h of l) await happen(c, team, h); });
const zero = { to: 0, left: 0, sent: 0, delivered: 0, clicked: 0, stopped: 0, bounced: 0, complained: 0, failed: 0 };
const campaign = (t: T, a: A, name: string, o: object) => t.run(async (c) => await c.db.insert("campaigns", { team: a.team, name, subject: `About ${name}`, preview: "", rev: 1, by: a.user, editedBy: a.user, at: NOON, turn: 0, tries: 0, due: 9e15, counts: zero, hours: [], links: [], ...o } as never));

describe("what waits for a yes", () => {
  test("admins see every request, members their own, and nobody another team's", async () => {
    const t = start(), a = await join(t, "ann"), m = await join(t, "mia", { team: a.team }), o = await join(t, "oli", { team: a.team }), b = await join(t, "bob");
    const c = await campaign(t, a, "Spring", { state: "asked", ask: { by: m.user, of: a.user, note: "Ready?", at: NOON } });
    await campaign(t, a, "Draft", { state: "draft" });
    expect(await t.query(i.approvals.list, a.at)).toEqual([{ kind: "campaign", id: c, title: "Spring", people: null, by: "mia", mine: false, at: NOON, note: "Ready?", of: "ann", canApprove: true }]);
    expect(await t.query(i.approvals.list, m.at)).toMatchObject([{ mine: true, canApprove: false }]);
    expect(await t.query(i.approvals.list, o.at)).toEqual([]);
    expect(await t.query(i.approvals.list, b.at)).toEqual([]);
    expect(await code(t.query(i.approvals.list, { token: b.at.token, team: a.team }))).toBe("not_found");
  });
});

describe("Home", () => {
  test("opens for a new team, and the list of things to set up can go and come back", async () => {
    const t = start(), a = await join(t, "ann"), m = await join(t, "mia", { team: a.team }), h = await t.query(i.home.get, a.at);
    expect(h).toMatchObject({ today: "2027-01-11", asks: [], ideas: [], tasks: null, meetings: [], news: { items: [], more: false }, crm: { connected: false, stale: false, problem: null }, week: { people: { n: 0, before: 0 }, deals: null, grade: null }, setup: { done: 0, hidden: false, canHide: true } });
    expect(h.setup.rows).toHaveLength(6);
    expect(await code(t.mutation(i.home.hideSetup, { ...m.at, hidden: true }))).toBe("forbidden");
    await t.mutation(i.home.hideSetup, { ...a.at, hidden: true });
    expect((await t.query(i.home.get, m.at)).setup).toMatchObject({ hidden: true, canHide: false });
    await t.mutation(i.home.hideSetup, { ...a.at, hidden: false });
    expect((await t.query(i.home.get, a.at)).setup.hidden).toBe(false);
  });
  test("my tasks and the open deals are kept, so Home opens when the CRM is down", async () => {
    const t = start(), a = await join(t, "ann", { crm: true }), m = await join(t, "mia", { team: a.team }), iso = (x: number) => new Date(x).toISOString();
    const task = (title: string, due: number, o: object = {}) => ({ values: { title, due: iso(due), owner: a.user, status: "TODO", ...o } });
    await a.crm.create("task", [task("Call Bo", NOON + HOUR), task("Late one", NOON - 3 * DAY), task("Done", NOON, { status: "DONE" }), task("Mia’s", NOON, { owner: m.user }), task("Next week", NOON + 7 * DAY), task("Tomorrow", NOON + 20 * HOUR)]);
    await a.crm.create("deal", [{ values: { name: "One", stage: "NEW", amount: { amount: 100, currency: "EUR" } } }]);
    expect((await t.query(i.home.get, a.at)).crm).toMatchObject({ connected: true, at: null, stale: true });
    expect(await t.action(i.home.refresh, a.at)).toEqual({ asked: true, problem: null });
    expect(await t.action(i.home.refresh, a.at)).toEqual({ asked: false, problem: null }); // a moment ago
    const h = await t.query(i.home.get, a.at);
    expect(h.tasks).toMatchObject({ total: 2, more: false, items: [{ title: "Late one", late: true, daysLate: 3 }, { title: "Call Bo", late: false, daysLate: 0 }] });
    expect(h.week.deals).toMatchObject({ n: 1, amount: 100 });
    expect((await t.query(i.home.get, m.at)).tasks).toBeNull(); // each person has their own
    standins.clear(); vi.stubGlobal("fetch", async () => { throw new Error("down"); }); vi.advanceTimersByTime(3 * MINUTE);
    expect((await t.action(i.home.refresh, a.at)).problem).toMatch(/isn’t answering/);
    expect(await t.query(i.home.get, a.at)).toMatchObject({ tasks: { total: 2 }, crm: { at: NOON, problem: expect.stringMatching(/last time/) } });
  });
  test("news of others since yesterday, many of a kind together, and today's meetings", async () => {
    const t = start(), a = await join(t, "ann"), b = await join(t, "bob");
    await tell(t, a.team, [
      ...Array.from({ length: 12 }, (_, x) => ({ kind: "form.filled" as const, key: `f${x}`, title: "Filled in Contact", about: "form1", at: NOON - x * MINUTE, data: { form: "form1", title: "Contact" } })),
      { kind: "deal.moved", key: "d", title: "Moved One to Won", deal: "d1", at: NOON - HOUR }, { kind: "deal.moved", key: "mine", title: "My own", deal: "d1", at: NOON, by: a.user }, { kind: "deal.moved", key: "old", title: "Old", deal: "d1", at: NOON - 3 * DAY },
    ]);
    const meeting = { team: a.team, type: "Demo", name: "Bo", email: "bo@x.test", state: "booked", url: "javascript:alert(1)", reference: "R1", minutes: 60, zone: "UTC", place: "", rsvp: "", answers: "[]", moves: 0, todo: [], asOf: NOON, createdAt: NOON, tries: 0 };
    await t.run(async (c) => { for (const [k, at, o] of [["m1", NOON + HOUR, {}], ["m2", NOON + 2 * HOUR, { state: "cancelled" }], ["m3", NOON + DAY, {}]] as const) await c.db.insert("meetings", { ...meeting, ...o, booking: k, startsAt: at, endsAt: at + HOUR } as never); });
    const h = await t.query(i.home.get, a.at);
    expect(h.news.items).toMatchObject([{ kind: "form.filled", title: "12 answers to Contact", n: 12, person: null }, { title: "Moved One to Won", n: 1, deal: "d1" }]);
    expect(h.meetings).toMatchObject([{ id: "m1", url: null }]);
    expect((await t.query(i.home.get, b.at)).news.items).toEqual([]);
    expect(await code(t.query(i.home.get, { token: b.at.token, team: a.team }))).toBe("not_found");
  });
  test("work going on, and finding things by name", async () => {
    const t = start(), a = await join(t, "ann"), b = await join(t, "bob");
    await campaign(t, a, "Spring news", { state: "sending", phase: "send", startedAt: NOON, counts: { ...zero, to: 100, sent: 40 } });
    await campaign(t, a, "Autumn", { state: "sent", finishedAt: NOON - MINUTE, counts: { ...zero, to: 5, sent: 5 } });
    await campaign(t, a, "Summer", { state: "sent", finishedAt: NOON - 2 * HOUR });
    const j = await t.query(i.home.jobs, a.at);
    expect([j.running, j.finished]).toMatchObject([[{ kind: "campaign", text: "Sending Spring news", done: 40, total: 100 }], [{ text: "Sent Autumn" }]]);
    expect(await t.query(i.home.search, { ...a.at, text: "news spring" })).toMatchObject([{ kind: "campaign", title: "Spring news" }]);
    for (const f of [t.query(i.home.search, { ...b.at, text: "spring" }), t.query(i.home.search, { ...a.at, text: "s" })]) expect(await f).toEqual([]);
    expect(await t.query(i.home.jobs, b.at)).toEqual({ running: [], finished: [] });
    for (const f of [i.home.jobs, i.home.get]) expect(await code(t.query(f, { token: b.at.token, team: a.team }))).toBe("not_found");
  });
  test("goes with the team, and an old answer goes by itself", async () => {
    const t = start(), a = await join(t, "ann", { crm: true }), b = await join(t, "bob", { crm: true }), left = () => t.run(async (c) => (await c.db.query("homeLooks").collect()).length);
    await t.action(i.home.refresh, a.at); await t.action(i.home.refresh, b.at); await t.mutation(i.home.hideSetup, { ...a.at, hidden: true });
    for (let x = 0; x < 100 && (await t.run(async (c) => await eraseNext(c, a.team))); x++);
    expect([await left(), await t.run(async (c) => (await c.db.query("homes").collect()).length)]).toEqual([1, 0]);
    vi.advanceTimersByTime(31 * DAY); await t.mutation(i.home.sweep, {});
    expect(await left()).toBe(0);
  });
});
