// The door of a shared link: its password, its last day and whether files can be had from it.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal as i } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { b64url, DAY, HOUR, MINUTE, sha256 } from "../convex/lib";
import { endOfDay, isOver } from "../convex/linkRules";
import schema from "../convex/schema";
import { createTeam } from "../convex/teams";

const modules = import.meta.glob("../convex/**/*.ts"), start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
const NOW = Date.UTC(2027, 0, 11, 9);
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: NOW }); Object.assign(process.env, { MAIL: "off", SITE_URL: "https://climbos.test", SEAL_KEY: b64url(new Uint8Array(32).fill(7)) }); });
afterEach(() => { vi.useRealTimers(); });

async function join(t: T, name: string, role: "owner" | "member" | "viewer" = "owner", into?: Id<"teams">) {
  const token = `token-${name}`, hash = await sha256(token);
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email: `${name}@x.test`, name, staff: false, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, provedAt: Date.now(), expiresAt: Date.now() * 2 });
    if (into) { await c.db.insert("members", { team: into, user, role, joinedAt: 1 } as never); return { token, user, team: into }; }
    return { token, user, team: await createTeam(c, user, name) };
  });
}
type Who = Awaited<ReturnType<typeof join>>;
const ids = { a: "aaaaaaaa-0000-4000-8000-000000000001", b: "aaaaaaaa-0000-4000-8000-000000000002" };
const run = (t: T, w: Who, uuid: string, more: object = {}) => t.run((c) => c.db.insert("runs", { team: w.team, by: w.user, uuid, source: "web", place: "cloud", host: "secret-shop.com", body: "{}", status: "finished", score: 71, visitors: 3, done: 3, charged: 0, held: 0, limit: 1, attempts: 0, date: 1, updatedAt: 1, ...more } as never));
const PASS = "blue river 42", host = null;

/** One link of each kind, the picture behind it, and what only the content says. */
async function all(t: T, w: Who) {
  const file = () => t.run(async (c) => await c.storage.store(new Blob(["picture"])));
  const r = await run(t, w, ids.a, { short: "No price shown" });
  await t.run(async (c) => { await c.db.insert("images", { run: r, name: "v1-1", file: await c.storage.store(new Blob(["picture"])) } as never); });
  await t.run((c) => c.db.insert("studies", { team: w.team, uuid: "study-1", host: "secret-shop.com", by: w.user, weight: "equal", audiences: [{ name: "Parents", set: "x", run: ids.b }], createdAt: 1 } as never));
  await run(t, w, ids.b, { study: "study-1" });
  const review = await t.run((c) => c.db.insert("reviews", { team: w.team, uuid: "review-1", title: "Secret review", kind: "question", seats: ["copy", "offer"], status: "done", answered: 2, createdAt: 1 }));
  const shot = await file(); await t.run((c) => c.db.insert("reviewShots", { review, name: "S1", file: shot }));
  await t.run(async (c) => { const work = await c.db.insert("works", { team: w.team, uuid: "work-1", tool: "copy", title: "Secret result", status: "done", createdAt: 1 }); for (const key of ["ask", "body"]) await c.db.insert("workParts", { work, key, body: "{}" }); await c.db.insert("reviewParts", { review, key: "ask", body: "{}" }); });
  const folder = await t.run((c) => c.db.insert("folders", { team: w.team, name: "Client", send: false, by: w.user, createdAt: 1 } as never)), me = { token: w.token, team: w.team };
  await t.run((c) => c.db.patch(r, { folder }));
  return {
    report: { id: ids.a, share: (await t.mutation(i.shares.create, { ...me, uuid: ids.a })).share }, study: { id: "study-1", share: (await t.mutation(i.shares.createStudy, { ...me, uuid: "study-1" })).share },
    review: { id: "review-1", share: (await t.mutation(i.reviews.share, { ...me, uuid: "review-1", on: true })).share! }, work: { id: "work-1", share: (await t.mutation(i.works.share, { ...me, uuid: "work-1", on: true })).share! },
    folder: { id: folder as string, share: (await t.mutation(i.portals.create, { ...me, folder })).portal },
  };
}
type Kind = keyof Awaited<ReturnType<typeof all>>;
const KINDS: Kind[] = ["report", "study", "review", "work", "folder"];
const set = (t: T, w: Who, kind: Kind, id: string, more: object) => t.action(i.links.setAccess, { token: w.token, team: w.team, kind, id, ...more });
const enter = (t: T, share: string, password: string, more: object = {}) => t.action(i.links.enter, { share, host, password, ...more });
const see = (t: T, kind: Kind, share: string, pass?: string, at: string | null = host): Promise<Any> => { const a = { share, host: at, ...(pass ? { pass } : {}) }; return kind === "review" ? t.query(i.reviews.view, a) : kind === "work" ? t.query(i.works.view, a) : kind === "folder" ? t.query(i.portals.view, { portal: share, host: at, ...(pass ? { pass } : {}) }) : t.query(i.shares.view, a); };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const opened = async (t: T, share: string, password = PASS, more: object = {}) => { const r = await enter(t, share, password, more); if (!r.ok) throw new Error(r.why); return r.pass; };
const code = (p: Promise<unknown>) => p.then(() => "ok", (e: Any) => (typeof e.data === "string" ? JSON.parse(e.data) : e.data)?.code ?? /"code":"(\w+)"/.exec(String(e))?.[1] ?? String(e));

describe("a password", () => {
  test.each(KINDS)("keeps everything behind a %s link until it is given", async (kind) => {
    const t = start(), w = await join(t, "ann"), { id, share } = (await all(t, w))[kind];
    expect(await see(t, kind, share)).not.toHaveProperty("locked");
    await set(t, w, kind, id, { password: PASS });
    const shut = await see(t, kind, share);
    expect(shut).toEqual({ locked: true, brand: null }); expect(JSON.stringify(shut)).not.toMatch(/secret|price|parents|client/i);
    const pass = await opened(t, share, PASS, kind === "folder" ? { client: true } : {}), open = await see(t, kind, share, pass);
    expect(open).not.toHaveProperty("locked"); expect(JSON.stringify(open)).toMatch(/secret|parents|client/i);
    expect(await see(t, kind, share, `${pass}x`)).toMatchObject({ locked: true }); expect(await see(t, kind, share, "0")).toMatchObject({ locked: true });
  });
  test("guards the pictures and one audience's part too", async () => {
    const t = start(), w = await join(t, "ann"), l = await all(t, w);
    for (const k of ["report", "study", "review"] as const) await set(t, w, k, l[k].id, { password: PASS });
    const pic = (share: string, name: string, pass?: string) => t.query(i.shares.image, { share, host, name, ...(pass ? { pass } : {}) }), part = (pass?: string) => t.query(i.shares.part, { share: l.study.share, host, uuid: ids.b, ...(pass ? { pass } : {}) }), shot = (pass?: string) => t.query(i.reviews.sharedImage, { share: l.review.share, host, name: "S1", ...(pass ? { pass } : {}) });
    expect([await pic(l.report.share, "v1-1"), await part(), await shot()]).toEqual([null, null, null]);
    // One link's pass is no good at another.
    const one = await opened(t, l.report.share); expect(await part(one)).toBeNull(); expect(await shot(one)).toBeNull();
    expect(await pic(l.report.share, "v1-1", one)).toBeTruthy(); expect(await part(await opened(t, l.study.share))).toBeTruthy(); expect(await shot(await opened(t, l.review.share))).toBeTruthy();
  });
  test("is kept as something nobody can read, and the team is told only that there is one", async () => {
    const t = start(), w = await join(t, "ann"), l = await all(t, w), me = { token: w.token, team: w.team };
    for (const k of KINDS) await set(t, w, k, l[k].id, { password: PASS });
    const rows = JSON.stringify(await t.run(async (c) => [await c.db.query("shares").collect(), await c.db.query("portals").collect(), await c.db.query("reviews").collect(), await c.db.query("works").collect()])); expect(rows).not.toContain(PASS);
    const said = [await t.query(i.shares.of, { ...me, uuid: ids.a }), await t.query(i.shares.ofStudy, { ...me, uuid: "study-1" }), (await t.query(i.reviews.get, { ...me, uuid: "review-1" })).share, (await t.query(i.works.get, { ...me, uuid: "work-1" })).share, await t.query(i.portals.of, { ...me, folder: l.folder.id }), await t.mutation(i.shares.create, { ...me, uuid: ids.a })];
    for (const s of said) { expect(s).toMatchObject({ access: { password: true, last: null, download: false } }); expect(JSON.stringify(s)).not.toMatch(/600000|lock/); }
    expect((await t.query(i.shares.listed, me)).links.map((x) => x.access.password)).toEqual([true, true, true, true]);
  });
  test("that is wrong gets nobody in; ten tries an hour for one link, and the right one costs none", async () => {
    const t = start(), w = await join(t, "ann"), l = await all(t, w); await set(t, w, "report", ids.a, { password: PASS }); await set(t, w, "review", "review-1", { password: PASS });
    for (let n = 0; n < 12; n++) expect((await enter(t, l.report.share, PASS)).ok).toBe(true);
    for (let n = 0; n < 10; n++) expect(await enter(t, l.report.share, `guess ${n}`)).toEqual({ ok: false, why: "wrong" });
    expect(await enter(t, l.report.share, PASS)).toEqual({ ok: false, why: "many" }); expect((await enter(t, l.review.share, PASS)).ok).toBe(true);
    vi.setSystemTime(NOW + HOUR + MINUTE); expect((await enter(t, l.report.share, PASS)).ok).toBe(true);
  });
  test("typed wrong by one visitor keeps nobody else out, until the link as a whole has had sixty", async () => {
    const t = start(), w = await join(t, "ann"), l = await all(t, w); await set(t, w, "report", ids.a, { password: PASS }); const from = (ip: string, password: string) => enter(t, l.report.share, password, { ip });
    for (let n = 0; n < 10; n++) await from("203.0.113.9", "guess"); expect(await from("203.0.113.9", PASS)).toEqual({ ok: false, why: "many" }); expect((await from("198.51.100.4", PASS)).ok).toBe(true);
    // A home has a whole IPv6 network to itself, which counts as one visitor.
    for (let n = 0; n < 10; n++) await from(`2001:db8:1:2::${n}`, "guess"); expect(await from("2001:db8:1:2:ffff::1", PASS)).toEqual({ ok: false, why: "many" });
    for (let n = 0; n < 40; n++) expect(await from(`192.0.2.${n}`, "guess")).toEqual({ ok: false, why: "wrong" }); expect(await from("198.51.100.4", PASS)).toEqual({ ok: false, why: "many" });
    await set(t, w, "report", ids.a, { password: "green hill 7" }); expect((await from("203.0.113.9", "green hill 7")).ok).toBe(true);
  });
  test("tries made at the same moment all count", async () => {
    const t = start(), w = await join(t, "ann"), l = await all(t, w); await set(t, w, "report", ids.a, { password: PASS });
    const got = await Promise.all(Array.from({ length: 14 }, (_, n) => enter(t, l.report.share, `guess ${n}`))); expect(got.filter((x) => !x.ok && x.why === "wrong")).toHaveLength(10); expect(got.filter((x) => !x.ok && x.why === "many")).toHaveLength(4);
  });
  test("that changes ends every open visit, and taking it away opens the link; a new one can be tried at once", async () => {
    const t = start(), w = await join(t, "ann"), l = await all(t, w); await set(t, w, "report", ids.a, { password: PASS });
    const pass = await opened(t, l.report.share); for (let n = 0; n < 10; n++) await enter(t, l.report.share, "guess");
    await set(t, w, "report", ids.a, { password: "green hill 7" }); expect(await see(t, "report", l.report.share, pass)).toMatchObject({ locked: true });
    expect((await enter(t, l.report.share, PASS)).ok).toBe(false); expect(await see(t, "report", l.report.share, await opened(t, l.report.share, "green hill 7"))).not.toHaveProperty("locked");
    // Even the same words again are a new password.
    const now = await opened(t, l.report.share, "green hill 7"); await set(t, w, "report", ids.a, { password: "green hill 7" }); expect(await see(t, "report", l.report.share, now)).toMatchObject({ locked: true });
    await set(t, w, "report", ids.a, { password: null }); expect(await see(t, "report", l.report.share)).not.toHaveProperty("locked"); expect(await enter(t, l.report.share, PASS)).toEqual({ ok: false, why: "open" });
  });
  test("opens the link for twelve hours", async () => {
    const t = start(), w = await join(t, "ann"), l = await all(t, w); await set(t, w, "report", ids.a, { password: PASS }); const pass = await opened(t, l.report.share);
    vi.setSystemTime(NOW + 12 * HOUR - MINUTE); expect(await see(t, "report", l.report.share, pass)).not.toHaveProperty("locked");
    vi.setSystemTime(NOW + 12 * HOUR + MINUTE); expect(await see(t, "report", l.report.share, pass)).toMatchObject({ locked: true });
    const [until, mark] = pass.split("."); expect(await see(t, "report", l.report.share, `${Number(until) + DAY}.${mark}`)).toMatchObject({ locked: true });
  });
  test("of a client page opens no single link, and the other way round", async () => {
    const t = start(), w = await join(t, "ann"), l = await all(t, w); for (const k of ["report", "folder"] as const) await set(t, w, k, l[k].id, { password: PASS });
    const page = await opened(t, l.folder.share, PASS, { client: true }), one = await opened(t, l.report.share);
    expect(await see(t, "report", l.report.share, page)).toMatchObject({ locked: true }); expect(await see(t, "folder", l.folder.share, one)).toMatchObject({ locked: true });
    expect(await enter(t, l.folder.share, PASS)).toEqual({ ok: false, why: "gone" }); expect(await enter(t, l.report.share, PASS, { client: true })).toEqual({ ok: false, why: "gone" });
  });
  test("of a report also hides what a client page would say about it", async () => {
    const t = start(), w = await join(t, "ann"), l = await all(t, w); expect((await see(t, "folder", l.folder.share)).reports).toMatchObject([{ score: 71, locked: false }]);
    await set(t, w, "report", ids.a, { password: PASS }); expect((await see(t, "folder", l.folder.share)).reports).toMatchObject([{ score: null, headline: "", audience: null, locked: true }]);
    await set(t, w, "report", ids.a, { password: null, last: { day: "2027-01-11", zone: "UTC" } }); vi.setSystemTime(NOW + DAY); expect((await see(t, "folder", l.folder.share)).reports).toEqual([]);
  });
  test("is asked for under the team's name, logo and color, on its own address alike, and nowhere else", async () => {
    const t = start(), w = await join(t, "ann"), l = await all(t, w);
    await t.run((c) => c.db.patch(w.team, { branding: { on: true, company: "Agency", color: "#123456", website: "", footer: "" }, domain: { host: "reports.agency.test", verified: true, checkedAt: 1 } } as never));
    await set(t, w, "report", ids.a, { password: PASS }); expect(await see(t, "report", l.report.share, undefined, "reports.agency.test")).toMatchObject({ locked: true, brand: { company: "Agency", color: "#123456" } });
    expect(await see(t, "report", l.report.share, undefined, "other.test")).toBeNull(); expect(await enter(t, l.report.share, PASS, { host: "other.test" })).toEqual({ ok: false, why: "gone" });
    expect(await see(t, "report", l.report.share, await opened(t, l.report.share, PASS, { host: "reports.agency.test" }), "reports.agency.test")).not.toHaveProperty("locked");
  });
  test("has to be 6 to 100 letters; whoever may not share may not set one, and a link that is off has none", async () => {
    const t = start(), w = await join(t, "ann"), bo = await join(t, "bo"), eve = await join(t, "eve", "viewer", w.team), l = await all(t, w);
    for (const password of ["", "  12345  ", "x".repeat(101)]) expect(await code(set(t, w, "report", ids.a, { password }))).toBe("invalid");
    expect(await code(set(t, bo, "report", ids.a, { password: PASS }))).toBe("not_found"); expect(await code(set(t, { ...bo, team: w.team }, "review", "review-1", { password: PASS }))).toBe("not_found"); expect(await code(set(t, bo, "folder", l.folder.id, { password: PASS }))).toBe("not_found");
    expect(await code(set(t, eve, "folder", l.folder.id, { password: PASS }))).toBe("forbidden"); await set(t, eve, "report", ids.a, { password: PASS });
    await t.mutation(i.shares.remove, { token: w.token, team: w.team, uuid: ids.a }); expect(await code(set(t, w, "report", ids.a, { password: PASS }))).toBe("not_found"); expect(await enter(t, l.report.share, PASS)).toEqual({ ok: false, why: "gone" });
    for (const k of ["reviews", "works"] as const) { const at = { token: w.token, team: w.team, uuid: k === "works" ? "work-1" : "review-1" }; await set(t, w, k === "works" ? "work" : "review", at.uuid, { password: PASS }); await t.mutation(i[k].share, { ...at, on: false }); await t.mutation(i[k].share, { ...at, on: true }); expect((await t.query(i[k].get, at)).share).toMatchObject({ access: { password: false } }); }
  });
});

describe("the last day", () => {
  test("ends with that day in the zone it was picked in, also when the clocks change", () => {
    expect(endOfDay("2027-01-11", "UTC")).toBe(Date.UTC(2027, 0, 12)); expect(endOfDay("2027-01-11", "Asia/Dhaka")).toBe(Date.UTC(2027, 0, 11, 18)); expect(endOfDay("2027-01-11", "America/Los_Angeles")).toBe(Date.UTC(2027, 0, 12, 8));
    expect(endOfDay("2027-03-28", "Europe/Paris")).toBe(Date.UTC(2027, 2, 28, 22)); expect(endOfDay("2027-10-31", "Europe/Paris")).toBe(Date.UTC(2027, 9, 31, 23)); expect(endOfDay("2027-12-31", "Pacific/Kiritimati")).toBe(Date.UTC(2027, 11, 31, 10));
    expect(isOver({ last: { day: "x", zone: "UTC", until: 10 } }, 9)).toBe(false); expect(isOver({ last: { day: "x", zone: "UTC", until: 10 } }, 10)).toBe(true); expect(isOver(undefined)).toBe(false);
  });
  test("ends when the next one begins, on every day of a year in every kind of zone", () => {
    // In the first three a day can begin at one o'clock, as the clocks change at midnight.
    for (const zone of ["America/Santiago", "America/Havana", "Atlantic/Azores", "Africa/Cairo", "Asia/Beirut", "America/Asuncion", "America/New_York", "Europe/London", "Australia/Lord_Howe", "Asia/Kathmandu", "Pacific/Chatham", "Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC"]) {
      const local = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }), wrong: string[] = [];
      for (let n = 0; n < 365; n++) { const day = new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10), next = new Date(Date.UTC(2027, 0, 2 + n)).toISOString().slice(0, 10), end = endOfDay(day, zone); if (local.format(end - 1) !== day || local.format(end) !== next) wrong.push(`${zone} ${day}`); }
      expect(wrong).toEqual([]);
    }
  });
  test("of a client page can be over too: turning the page on again gives it a new address and keeps the password", async () => {
    const t = start(), w = await join(t, "ann"), l = await all(t, w), me = { token: w.token, team: w.team, folder: l.folder.id }; await set(t, w, "folder", l.folder.id, { password: PASS, last: { day: "2027-01-11", zone: "UTC" } }); expect((await t.mutation(i.portals.create, me)).portal).toBe(l.folder.share);
    vi.setSystemTime(NOW + DAY); const { portal } = await t.mutation(i.portals.create, me); expect(portal).not.toBe(l.folder.share); expect(await see(t, "folder", l.folder.share)).toBeNull(); expect(await see(t, "folder", portal)).toMatchObject({ locked: true });
  });
  test.each(KINDS)("of a %s link: after it the link answers as if it were turned off", async (kind) => {
    const t = start(), w = await join(t, "ann"), { id, share } = (await all(t, w))[kind], more = kind === "folder" ? { client: true } : {};
    await set(t, w, kind, id, { password: PASS, last: { day: "2027-01-11", zone: "Asia/Dhaka" } }); const pass = await opened(t, share, PASS, more);
    vi.setSystemTime(Date.UTC(2027, 0, 11, 18) - 1000); expect(await see(t, kind, share, pass)).not.toHaveProperty("locked");
    vi.setSystemTime(Date.UTC(2027, 0, 11, 18)); expect(await see(t, kind, share, pass)).toBeNull(); expect(await see(t, kind, share)).toBeNull(); expect(await enter(t, share, PASS, more)).toEqual({ ok: false, why: "gone" });
    // A later day opens the same link again, with its password still on it.
    await set(t, w, kind, id, { last: { day: "2027-02-01", zone: "Asia/Dhaka" } }); expect(await see(t, kind, share)).toMatchObject({ locked: true });
    await set(t, w, kind, id, { last: null }); vi.setSystemTime(Date.UTC(2027, 5, 1)); expect(await see(t, kind, share)).toMatchObject({ locked: true });
  });
  test("is a real day that isn't over, in a zone that exists", async () => {
    const t = start(), w = await join(t, "ann"); await all(t, w);
    for (const last of [{ day: "2027-01-10", zone: "UTC" }, { day: "2027-02-30", zone: "UTC" }, { day: "tomorrow", zone: "UTC" }, { day: "2027-02-01", zone: "Mars/Base" }, { day: "2099-01-01", zone: "UTC" }]) expect(await code(set(t, w, "report", ids.a, { last }))).toBe("invalid");
    await set(t, w, "report", ids.a, { last: { day: "2027-01-10", zone: "Pacific/Pago_Pago" } }); // still that day there
    expect(await t.query(i.shares.of, { token: w.token, team: w.team, uuid: ids.a })).toMatchObject({ access: { last: { day: "2027-01-10", zone: "Pacific/Pago_Pago", over: false } } });
  });
  test("once over, sharing again gives a new address with the same password, and the old one stays shut", async () => {
    const t = start(), w = await join(t, "ann"), l = await all(t, w), me = { token: w.token, team: w.team };
    for (const k of ["report", "study", "review", "work"] as const) await set(t, w, k, l[k].id, { password: PASS, last: { day: "2027-01-11", zone: "UTC" } });
    vi.setSystemTime(NOW + DAY); const again = { report: (await t.mutation(i.shares.create, { ...me, uuid: ids.a })).share, study: (await t.mutation(i.shares.createStudy, { ...me, uuid: "study-1" })).share, review: (await t.mutation(i.reviews.share, { ...me, uuid: "review-1", on: true })).share!, work: (await t.mutation(i.works.share, { ...me, uuid: "work-1", on: true })).share! };
    for (const k of ["report", "study", "review", "work"] as const) { expect(again[k]).not.toBe(l[k].share); expect(await see(t, k, l[k].share)).toBeNull(); expect(await see(t, k, again[k])).toMatchObject({ locked: true }); }
  });
  test("each part is set by itself", async () => {
    const t = start(), w = await join(t, "ann"); await all(t, w); const of = async () => (await t.query(i.shares.of, { token: w.token, team: w.team, uuid: ids.a }))!.access;
    expect(await set(t, w, "report", ids.a, { password: PASS })).toEqual({ password: true, last: null, download: false }); await set(t, w, "report", ids.a, { download: true }); await set(t, w, "report", ids.a, { last: { day: "2027-01-12", zone: "UTC" } });
    expect(await of()).toEqual({ password: true, last: { day: "2027-01-12", zone: "UTC", over: false }, download: true });
    await set(t, w, "report", ids.a, { password: null, last: null, download: false }); expect(await of()).toEqual({ password: false, last: null, download: false });
    expect((await t.run((c) => c.db.query("shares").collect())).map((s) => s.access)).toEqual([undefined, undefined]);
  });
});

describe("a file from a link", () => {
  const at = (share: string, pass?: string) => ({ share, host, ...(pass ? { pass } : {}) }), pdf = (t: T) => t.run((c) => c.storage.store(new Blob(["%PDF"], { type: "application/pdf" })));
  test.each(["report", "study", "review", "work"] as const)("of a %s only when the team allows it, and only with the password", async (kind) => {
    const t = start(), w = await join(t, "ann"), { id, share } = (await all(t, w))[kind];
    expect(await see(t, kind, share)).toMatchObject({ download: false }); expect(await t.query(i.links.file, { ...at(share), hash: "h" })).toBeNull(); expect(await code(t.mutation(i.links.makeFile, at(share)))).toBe("not_found");
    await set(t, w, kind, id, { download: true, password: PASS }); expect(await t.query(i.links.file, { ...at(share), hash: "h" })).toBeNull(); expect(await code(t.mutation(i.links.makeFile, at(share)))).toBe("not_found");
    const pass = await opened(t, share); expect(await see(t, kind, share, pass)).toMatchObject({ download: true }); expect(await t.query(i.links.file, { ...at(share, pass), hash: "h" })).toEqual({ url: null }); expect(await t.mutation(i.links.makeFile, at(share, pass))).toMatch(/^http/);
  });
  test("is kept for a day and then deleted; another version is another file", async () => {
    const t = start(), w = await join(t, "ann"), { id, share } = (await all(t, w)).report; await set(t, w, "report", id, { download: true });
    const file = await pdf(t); await t.mutation(i.links.keepFile, { ...at(share), hash: "h", file }); expect((await t.query(i.links.file, { ...at(share), hash: "h" }))!.url).toBeTruthy(); expect(await t.query(i.links.file, { ...at(share), hash: "other" })).toEqual({ url: null });
    // Made twice at the same moment: one is enough.
    const twice = await pdf(t); await t.mutation(i.links.keepFile, { ...at(share), hash: "h", file: twice }); expect(await t.run((c) => c.db.system.get(twice))).toBeNull();
    vi.setSystemTime(NOW + DAY + MINUTE); expect(await t.query(i.links.file, { ...at(share), hash: "h" })).toEqual({ url: null });
    await t.mutation(i.links.forgetFiles, {}); expect(await t.run((c) => c.db.query("linkFiles").collect())).toEqual([]); expect(await t.run((c) => c.db.system.get(file))).toBeNull();
  });
  test("is made at most ten times an hour for one link", async () => {
    const t = start(), w = await join(t, "ann"), l = await all(t, w); for (const k of ["report", "review"] as const) await set(t, w, k, l[k].id, { download: true });
    for (let n = 0; n < 10; n++) await t.mutation(i.links.makeFile, at(l.report.share)); expect(await code(t.mutation(i.links.makeFile, at(l.report.share)))).toBe("slow_down"); await t.mutation(i.links.makeFile, at(l.review.share));
  });
  test("made for a link that was shut meanwhile isn't kept", async () => {
    const t = start(), w = await join(t, "ann"), { id, share } = (await all(t, w)).report; await set(t, w, "report", id, { download: true }); await set(t, w, "report", id, { download: false });
    const file = await pdf(t); await t.mutation(i.links.keepFile, { ...at(share), hash: "h", file }); expect(await t.run((c) => c.db.system.get(file))).toBeNull(); expect(await t.run((c) => c.db.query("linkFiles").collect())).toEqual([]);
  });
});
