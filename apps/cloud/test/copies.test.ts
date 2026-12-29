// Saved copies of websites: who may keep one, how long, what replaces it, which tests may use it, and what a test on one never does to the website's own grade and problems.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { b64url, sha256 } from "../convex/lib";
import { DAY } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { macNeeds, macTooOld, MAC_SINCE } from "../convex/reads";
import { earlierOf, siteGrades } from "../convex/same";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts"), HOST = "larkmoor.example", URL_ = `https://www.${HOST}/`;
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date", "setTimeout"] }); vi.setSystemTime(Date.UTC(2027, 0, 11, 9)); Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "ann@x.test", SITE_URL: "https://climbos.test" }); });
afterEach(() => { vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams"> };
const message = async (reply: Promise<unknown>) => reply.then(() => "ok", (e: { data?: unknown }) => { const d = e.data; return ((typeof d === "string" ? JSON.parse(d) : d) as { message?: string } | undefined)?.message ?? String(e); });
const OLD = ["website", "polite", "translated"], NEW = [...OLD, "copy"], claim = (t: T, kinds = NEW) => t.mutation(i.runs.claim, { kinds });
/** A person in the Mac app, and the same person in a browser. */
async function ready(t: T, kinds = NEW, email = "ann@x.test"): Promise<Who & { web: Who }> {
  const { createTeam } = await import("../convex/teams"), { post } = await import("../convex/credits");
  const team = await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: "Ann", staff: true, recovery: [], createdAt: Date.now() }), team = await createTeam(c, user, "Ann’s team");
    await c.db.patch(user, { lastTeam: team }); await post(c, { team, ref: `t:${email}`, kind: "grant", amount: 500 * DOLLAR, note: "test" });
    for (const client of ["mac", "web"] as const) await c.db.insert("sessions", { hash: await sha256(`${client}-${email}`), user, client, device: client, stage: "full", createdAt: Date.now(), seenAt: Date.now(), expiresAt: Date.now() + 90 * DAY } as never);
    return team;
  });
  await claim(t, kinds);
  return { token: `mac-${email}`, team, web: { token: `web-${email}`, team } };
}
const pages = [{ url: URL_, title: "Shop" }, { url: `${URL_}mugs`, title: "Mugs" }, { url: `${URL_}about`, title: "About" }];
const stored = (t: T, size = 100) => t.run(async (c) => await c.storage.store(new Blob(["x".repeat(size)], { type: "application/octet-stream" })));
const save = async (t: T, who: Who, more: Record<string, unknown> = {}) => await t.mutation(i.copies.add, { token: who.token, team: who.team, file: await stored(t), url: URL_, at: Date.now(), pages, asked: false, ...more } as never);
const body = (copy: { id: string } | null, more: object = {}) => JSON.stringify({ status: "running", setup: { url: URL_, mode: "motivation", ...(copy ? { copy: { id: copy.id, at: "2027-01-11T09:00:00Z", pages: 3 } } : {}), ...more } });
const create = (t: T, { token, team }: Who, text: string, extra: Record<string, unknown> = {}) => t.mutation(i.runs.create, { token, team, uuid: crypto.randomUUID(), body: text, host: HOST, visitors: 10, limit: 30 * DOLLAR, date: Date.now(), source: "web", place: "cloud", ...extra } as never);
const files = (t: T) => t.run(async (c) => (await c.db.system.query("_storage").collect()).length);
const rows = (t: T) => t.run(async (c) => (await c.db.query("copies").collect()).length);
const report = (findings: { title: string; check?: string }[] = [], more: object = {}) => ({ id: "x", analysis: { headline: "h", summary: "s", findings: findings.map((f, n) => ({ id: `F${n + 1}`, area: "trust", severity: "high", recommendation: "Fix it", visitors: ["V01"], detail: "", problem: f.title, ...f })) }, ...more });
async function finish(t: T, who: Who, text: string, score = 80, result: object = report(), extra: Record<string, unknown> = {}) {
  vi.advanceTimersByTime(60_000);
  const made = await create(t, who, text, extra), c = (await claim(t))!;
  expect(c.uuid).toBe(made.uuid);
  await t.mutation(i.runs.save, { uuid: c.uuid, by: { lease: c.lease }, status: "finished", score, scale: 3, done: 10, headline: "h", body: JSON.stringify({ ...(JSON.parse(text) as object), ...result }), visits: [] });
  return made.uuid;
}

describe("keeping a copy", () => {
  test("only from the Mac app, by somebody who may start tests, and never by a program", async () => {
    const t = start(), ann = await ready(t), only = "A copy of a website is saved in the climbOS Mac app.";
    expect(await message(t.mutation(i.copies.uploadUrl, { token: ann.token, team: ann.team }))).toBe("ok");
    expect(await message(t.mutation(i.copies.uploadUrl, ann.web))).toBe(only);
    expect(await message(save(t, ann.web))).toBe(only);
    expect(await message(t.mutation(i.copies.uploadUrl, { token: "cos_key", team: ann.team }))).not.toBe("ok");
  });
  test("checks what came: its size, its pages and that they are one website's", async () => {
    const t = start(), ann = await ready(t);
    for (const more of [{ pages: pages.slice(0, 2) }, { pages: Array.from({ length: 26 }, () => pages[0]!) }, { pages: [...pages, { url: "https://else.example/", title: "x" }] }, { url: "ftp://x" }]) expect(await message(save(t, ann, more))).toContain("saved copy");
    expect(await rows(t)).toBe(0);
  });
  test("one for each website: a newer one takes its place for later tests, once nothing plays the old one", async () => {
    const t = start(), ann = await ready(t), first = await save(t, ann);
    expect(await t.query(i.copies.ofHost, { ...ann.web, host: `www.${HOST}` })).toMatchObject({ id: first, pages: 3, until: Date.now() + 30 * DAY });
    const run = await create(t, ann, body({ id: first })), c = (await claim(t))!;
    const second = await save(t, ann);
    expect((await t.query(i.copies.ofHost, { ...ann.web, host: HOST }))!.id).toBe(second);
    expect(await message(create(t, ann, body({ id: first })))).toContain("Save the website again");
    // The test that plays the old one still gets it.
    expect(await t.query(i.runs.copy, { uuid: run.uuid, lease: c.lease })).toContain("http");
    await t.mutation(i.copies.sweep, {});
    expect(await rows(t)).toBe(2);
    await t.mutation(i.runs.save, { uuid: c.uuid, by: { lease: c.lease }, status: "failed", headline: "x", body: body({ id: first }), visits: [] });
    await t.mutation(i.copies.sweep, {});
    expect([await rows(t), await files(t)]).toEqual([1, 1]);
  });
  test("goes at once when nothing plays it, after 30 days, with the project and by hand", async () => {
    const t = start(), ann = await ready(t);
    await save(t, ann); await save(t, ann);
    expect([await rows(t), await files(t)]).toEqual([1, 1]);
    vi.advanceTimersByTime(29 * DAY); await t.mutation(i.copies.sweep, {}); expect(await rows(t)).toBe(1);
    vi.advanceTimersByTime(2 * DAY); expect(await t.query(i.copies.ofHost, { ...ann.web, host: HOST })).toBeNull();
    await t.mutation(i.copies.sweep, {}); expect([await rows(t), await files(t)]).toEqual([0, 0]);
    const again = await save(t, ann);
    await t.mutation(i.copies.remove, { ...ann.web, id: again }); expect([await rows(t), await files(t)]).toEqual([0, 0]);
    await save(t, ann); await t.mutation(i.projects.remove, { ...ann.web, hosts: [HOST] }); expect([await rows(t), await files(t)]).toEqual([0, 0]);
  });
  test("of 30 websites at most for a team; one that has a copy may be saved again", async () => {
    const t = start(), ann = await ready(t), of = (n: number) => ({ url: `https://s${n}.example/`, pages: pages.map((p, k) => ({ ...p, url: `https://s${n}.example/${k}` })) }), up = (url?: string) => message(t.mutation(i.copies.uploadUrl, { token: ann.token, team: ann.team, ...(url ? { url } : {}) }));
    for (let n = 0; n < 30; n++) await save(t, ann, of(n));
    const full = "This team has saved copies of 30 websites, which is the most at one time. Delete one you don’t need any more, or wait: each goes after 30 days.";
    expect([await up(), await up(of(30).url), await message(save(t, ann, of(30)))]).toEqual([full, full, full]);
    expect([await up("https://www.s3.example/"), await message(save(t, ann, of(3))), await rows(t)]).toEqual(["ok", "ok", 30]);
    // Another team of the same person has room of its own.
    const { createTeam } = await import("../convex/teams"), other = await t.run(async (c) => await createTeam(c, (await c.db.query("users").first())!._id, "Second"));
    expect(await message(save(t, { ...ann, team: other }, of(30)))).toBe("ok");
    await t.mutation(i.copies.remove, { ...ann.web, id: (await t.query(i.copies.ofHost, { ...ann.web, host: "s7.example" }))!.id });
    expect([await up(of(30).url), await message(save(t, ann, of(30)))]).toEqual(["ok", "ok"]);
    // One that is past its time no longer counts, also before the round that takes it away.
    vi.advanceTimersByTime(31 * DAY); expect(await up(of(31).url)).toBe("ok");
  });
  test("belongs to its team, and is named so the round of lost files leaves it alone", async () => {
    const t = start(), ann = await ready(t), bob = await ready(t, NEW, "bob@x.test"), id = await save(t, ann);
    expect(await t.query(i.copies.ofHost, { ...bob.web, host: HOST })).toBeNull();
    expect(await message(create(t, bob.web, body({ id })))).toContain("Save the website again");
    expect(await message(t.mutation(i.copies.remove, { ...bob.web, id }))).not.toBe("ok");
    vi.advanceTimersByTime(8 * DAY); await t.mutation(i.assets.sweepFiles, { from: 0 });
    expect(await files(t)).toBe(1);
  });
});

describe("a test on a copy", () => {
  test("is played only by a runner that says so, and by a Mac app that does", async () => {
    const t = start(), ann = await ready(t), id = await save(t, ann), run = await create(t, ann, body({ id }));
    expect(await claim(t, OLD)).toBeNull();
    const c = (await claim(t))!;
    expect(c.uuid).toBe(run.uuid);
    expect(await message(t.query(i.runs.copy, { uuid: run.uuid, lease: "wrong" }))).toContain("Another runner");
    expect([macNeeds({ copy: true }), macNeeds({}), Object.keys(MAC_SINCE).includes("copies")]).toEqual(["copies", null, true]);
    expect(macTooOld({ copy: true }, ["reads"])).toContain("Update climbOS on this Mac");
    expect(macTooOld({ copy: true }, ["copies"])).toBeNull();
  });
  test("isn't started while no runner can play it", async () => { const t = start(), ann = await ready(t, OLD), id = await save(t, ann); expect(await message(create(t, ann, body({ id })))).toContain("can’t play this type of test yet"); });
  test("stands alone: no second website, no sign-in, no other website's copy", async () => {
    const t = start(), ann = await ready(t), id = await save(t, ann), copy = body({ id }), other = { uuid: crypto.randomUUID(), body: body(null), host: "rival.example", relation: "competitor" };
    expect(await message(create(t, ann, copy, { other }))).toContain("by itself");
    expect(await message(create(t, ann, copy, { signedIn: true }))).not.toBe("ok");
    expect(await message(create(t, ann, copy, { host: "else.example" }))).toContain("Save the website again");
  });
  test("says so in every list and to every program", async () => {
    const t = start(), ann = await ready(t), id = await save(t, ann), uuid = await finish(t, ann, body({ id })), said = { savedAt: Date.UTC(2027, 0, 11, 9), pages: 3 };
    expect((await t.query(i.runs.list, ann.web))[0]).toMatchObject({ uuid, copy: said });
    expect(await t.query(i.runs.get, { ...ann.web, uuid })).toMatchObject({ copy: said });
    expect((await t.query(i.projects.list, ann.web))[0]!.latest).toMatchObject({ uuid, copy: true });
    expect((await t.query(i.projects.tests, { ...ann.web, host: HOST })).tests[0]).toMatchObject({ uuid, copy: true });
  });
  test("tells a webhook too", async () => {
    const t = start(), ann = await ready(t), id = await save(t, ann);
    await t.mutation(i.hooks.add, { ...ann.web, url: "https://hooks.example/x", events: ["run.finished"] });
    await finish(t, ann, body({ id }));
    const [sent] = await t.run(async (c) => await c.db.query("deliveries").collect());
    expect(JSON.parse(sent!.body).data.copy).toEqual({ saved_at: "2027-01-11T09:00:00.000Z", pages: 3 });
  });
});

describe("the website's own grade and problems", () => {
  test("a copy's grade is never the website's, not even when there is no other", async () => {
    const t = start(), ann = await ready(t), id = await save(t, ann);
    await finish(t, ann, body({ id }), 40);
    expect((await t.query(i.projects.list, ann.web))[0]).toMatchObject({ grade: null, trend: [], move: null });
    const live = await finish(t, ann, body(null), 80); await finish(t, ann, body({ id }), 30);
    expect((await t.query(i.projects.list, ann.web))[0]).toMatchObject({ grade: 80, trend: [80], move: null });
    expect((await t.query(i.insights.site, { ...ann.web, host: HOST, of: live })).history.map((p: { score: number }) => p.score)).toEqual([80]);
  });
  test("a report of a copy is compared with one of a copy, and one of the website with the website's", () => {
    const run = (uuid: string, date: number, copy: boolean) => ({ uuid, host: HOST, status: "finished", date, score: 70, scale: 3, copy: copy ? { pages: 3 } : null });
    const list = [run("d", 4, true), run("c", 3, false), run("b", 2, true), run("a", 1, false)];
    expect([earlierOf(list[0]!, list)?.uuid, earlierOf(list[1]!, list)?.uuid]).toEqual(["b", "a"]);
    expect(siteGrades(list).map((r) => r.uuid)).toEqual(["c", "a"]);
    expect(siteGrades(list.filter((r) => r.copy))).toEqual([]);
  });
  test("its problems are followed with its mark, and it calls none fixed, missed or better", async () => {
    const t = start(), ann = await ready(t), id = await save(t, ann), all = async () => Object.fromEntries((await t.query(i.problems.list, { ...ann.web, host: HOST })).map((p) => [p.key, p]));
    await finish(t, ann, body(null), 80, report([{ title: "No price", check: "contrast" }, { title: "Faint text" }]));
    await finish(t, ann, body({ id }), 80, report([{ title: "Faint text" }, { title: "No reviews" }], { audit: { checks: [{ id: "contrast", result: "pass" }] }, analysis: { ...report([{ title: "Faint text" }, { title: "No reviews" }]).analysis, earlier: [{ title: "No price", stillPresent: false }] } }));
    const now = await all();
    expect(now["No price"]).toMatchObject({ state: "open", copy: false });
    expect(now["Faint text"]).toMatchObject({ state: "open", times: 2, copy: true });
    expect(now["No reviews"]).toMatchObject({ state: "open", copy: true });
    await finish(t, ann, body(null), 80, report([{ title: "No reviews" }]));
    expect((await all())["No reviews"]).toMatchObject({ copy: false });
  });
  test("a copy from before a problem was fixed doesn't open it again, and one from after does", async () => {
    const t = start(), ann = await ready(t), id = await save(t, ann), of = async () => (await t.query(i.problems.list, { ...ann.web, host: HOST }))[0]!;
    await finish(t, ann, body(null), 80, report([{ title: "No price" }]));
    await t.mutation(i.problems.mark, { ...ann.web, key: "No price", fixed: true });
    await finish(t, ann, body({ id }), 80, report([{ title: "No price" }]));
    expect((await of()).state).toBe("fixed");
    vi.advanceTimersByTime(60_000);
    await finish(t, ann, body({ id: await save(t, ann) }), 80, report([{ title: "No price" }]));
    expect((await of()).state).toBe("open");
  });
});
