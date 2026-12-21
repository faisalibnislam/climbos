// An ad-to-page test: a search ad and its landing page. The page side waits for the ad side, then gets only the people who clicked.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { AD_CLICK, AD_DELETED, AD_UNFINISHED, clickers, NOBODY, PAGE_LOST } from "../convex/journeys";
import { b64url, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { earlierOf } from "../convex/same";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" });
});
afterEach(() => { vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams"> };
const message = async (reply: Promise<unknown>) => reply.then(() => "ok", (e: { data?: unknown }) => {
  const d = e.data, parsed = (typeof d === "string" ? JSON.parse(d) : d) as { message?: string } | undefined;
  return parsed?.message ?? String(e);
});

/** A team with credit and one signed-in owner. */
async function ready(t: T): Promise<Who> {
  const email = "ann@x.test";
  await t.run(async (c) => { await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email && /^\d{6}/.test(m.subject)).at(-1)!);
  const r = await t.action(i.auth.choose, { email, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: email, client: "web", device: "Test" });
  if (!r.ok) throw new Error(r.message);
  const { secret } = await t.mutation(i.auth.beginTotp, { token: r.token });
  await t.mutation(i.auth.confirmTotp, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: "Ann Lee" });
  const { createTeam } = await import("../convex/teams"), { post } = await import("../convex/credits");
  await t.run(async (c) => {
    const u = (await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique())!;
    if (!u.lastTeam) await c.db.patch(u._id, { lastTeam: await createTeam(c, u._id, "Ann’s team") });
  });
  const team = (await t.query(i.auth.me, { token: r.token })).team as Id<"teams">;
  await t.run(async (c) => { await post(c, { team, ref: "t:1", kind: "grant", amount: 50 * DOLLAR, note: "test" }); });
  return { token: r.token, team };
}

const SCENE = "https://scene.climbos.invalid";
const subject = (type: string, title = "Larkfield Plumbing", files: unknown[] = []) => JSON.stringify({ status: "running", setup: { mode: "motivation", subject: { type, title, files, fields: {} } } });
const site = JSON.stringify({ status: "running", setup: { url: "https://larkfield.example/", mode: "motivation" } });
const visit = (paths: string[], o: { status?: unknown; interview?: unknown } = {}) => ({
  body: JSON.stringify({ situation: "why", status: o.status ?? { finished: {} }, steps: paths.map((p) => ({ url: SCENE + p })), ...("interview" in o ? { interview: o.interview } : { interview: { clarity: 4 } }) }),
});
const create = (t: T, who: Who, body: string, extra: Record<string, unknown> = {}) =>
  t.mutation(i.runs.create, { ...who, uuid: crypto.randomUUID(), body, host: "larkfield.example", visitors: 5, limit: 5 * DOLLAR, date: Date.now(), source: "web", place: "cloud", ...extra } as never);
const side = (body: string) => ({ uuid: crypto.randomUUID(), body, host: "larkfield.example" });
const claim = (t: T) => t.mutation(i.runs.claim, {});
const rows = (t: T, pair: string) => t.run(async (c) => (await c.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", pair)).take(4)).sort((a, b) => (a.side ?? 0) - (b.side ?? 0)));
const patch = (t: T, id: Id<"runs">, change: Partial<Doc<"runs">>) => t.run(async (c) => { await c.db.patch(id, change); });
/** An ad-to-page pair in line: its ad side and its page side. */
async function pair(t: T, who: Who) {
  const run = await create(t, who, subject("searchAd"), { other: { ...side(site), relation: "adToPage" } });
  const [ad, page] = await rows(t, run.uuid);
  return { ad: ad!, page: page!, sides: () => rows(t, run.uuid) };
}
/** Plays the ad side to its end with these visits, as a runner would. */
async function playAd(t: T, visits: { body: string }[]) {
  const c = (await claim(t))!;
  await t.mutation(i.runs.save, { uuid: c.uuid, by: { lease: c.lease }, status: "finished", done: visits.length, visits: visits.map((x, n) => ({ visit: `V0${n + 1}`, body: x.body })) });
}
const own = visit(["/", AD_CLICK]), other = visit(["/", "/ad/2"]);

describe("clickers", () => {
  test("counts the finished people who reached the ad's own page, or a page below it", () => {
    expect(clickers([visit(["/", "/ad/own?x=1"]), visit(["/", "/ad/own/site/2"]), visit(["/", "/ad/2"]), visit(["/", "/ad/owner"]), visit(["/result/5"])])).toBe(2);
    expect(clickers([visit(["/", AD_CLICK, "/", AD_CLICK])])).toBe(1);
  });
  test("leaves out anyone who didn't finish or has no interview, and what can't be read", () => {
    expect(clickers([visit([AD_CLICK], { status: { stopped: {} } }), visit([AD_CLICK], { interview: undefined }), visit([AD_CLICK], { interview: null }), { body: "not json" }, { body: "null" }, { body: "{\"status\":{\"finished\":{}},\"interview\":{},\"steps\":[{\"url\":\"/ad/own\"},{}]}" }])).toBe(0);
  });
});

describe("starting an ad-to-page pair", () => {
  test("sides 0 and 1 start under one pair", async () => {
    const t = start(), ann = await ready(t), { sides } = await pair(t, ann), both = await sides();
    expect(both.map((r) => [r.side, r.relation, r.subject ?? null, r.status, r.pair === both[0]!.uuid])).toEqual([[0, "adToPage", "searchAd", "queued", true], [1, "adToPage", null, "queued", true]]);
  });

  test("anything but a search ad and its landing page on climbOS servers is refused", async () => {
    const t = start(), ann = await ready(t), no = "An ad-to-page test is a search ad and its landing page, played on climbOS servers.";
    const go = (a: string, b: string, extra = {}) => message(create(t, ann, a, { other: { ...side(b), relation: "adToPage" }, ...extra }));
    expect(await go(site, site)).toBe(no);
    expect(await go(subject("newsletter"), site)).toBe(no);
    expect(await go(subject("searchAd"), subject("page"))).toBe(no);
    expect(await go(subject("searchAd"), JSON.stringify({ setup: { subject: {} } }))).toBe(no);
    expect(await go(subject("searchAd"), site, { more: [side(site)] })).toBe(no);
    expect(await go(subject("searchAd"), site, { place: "mac" })).toBe(no);
    expect(await t.run(async (c) => (await c.db.query("runs").collect()).length)).toBe(0);
  });

  test("a Mac can't take a side of one", async () => {
    const t = start(), ann = await ready(t), { page } = await pair(t, ann);
    await patch(t, page._id, { place: "mac" });
    expect(await message(t.mutation(i.runs.take, { ...ann, uuid: page.uuid }))).toBe("An ad-to-page test plays on climbOS servers.");
  });
});

describe("the page side waits for the ad side", () => {
  test("while the ad side is queued, running or paused, no runner gets the page", async () => {
    const t = start(), ann = await ready(t), { ad, page, sides } = await pair(t, ann);
    expect((await claim(t))?.uuid).toBe(ad.uuid);
    expect(await claim(t)).toBeNull();
    await patch(t, ad._id, { status: "paused", pause: "limit", lease: undefined, leaseUntil: undefined });
    expect(await claim(t)).toBeNull();
    // Only the ad side is handed out when both wait.
    await patch(t, ad._id, { status: "queued", pause: undefined });
    expect((await claim(t))?.uuid).toBe(ad.uuid);
    const held = (await sides())[1]!;
    expect(held).toMatchObject({ uuid: page.uuid, status: "queued", held: 0, attempts: 0 });
    expect(held.lease).toBeUndefined();
  });

  test("a waiting page doesn't hold up other tests", async () => {
    const t = start(), ann = await ready(t);
    await pair(t, ann);
    await claim(t);
    const next = await create(t, ann, site);
    const got = await claim(t);
    expect(got).toMatchObject({ uuid: next.uuid, ad: null });
  });

  test("when nobody clicked, the page ends with one sentence, takes no runner and says nothing to webhooks", async () => {
    const t = start(), ann = await ready(t), { sides } = await pair(t, ann);
    await playAd(t, [other, other, visit(["/", "/search"]), visit([AD_CLICK], { status: { stopped: {} } }), visit([AD_CLICK], { interview: undefined })]);
    const news = () => t.run(async (c) => [(await c.db.query("deliveries").collect()).length, (await c.db.query("outbox").collect()).length]);
    const before = await news();
    expect(await claim(t)).toBeNull();
    const page = (await sides())[1]!;
    expect(page).toMatchObject({ status: "failed", headline: NOBODY, held: 0, attempts: 0 });
    expect(page.lease).toBeUndefined();
    expect(JSON.parse(page.body)).toMatchObject({ status: "failed", failure: NOBODY, setup: { url: "https://larkfield.example/" } });
    expect(await news()).toEqual(before);
    expect(await claim(t)).toBeNull();
  });

  test("a page that ends doesn't stop the same claim from handing out the next test", async () => {
    const t = start(), ann = await ready(t);
    await pair(t, ann);
    await playAd(t, [other]);
    const next = await create(t, ann, site);
    expect((await claim(t))?.uuid).toBe(next.uuid);
  });

  for (const [what, change] of [
    ["failed", { status: "failed" }], ["was stopped", { status: "interrupted" }], ["was deleted", { deletedAt: 1 }],
    ["was deleted while it ran", { status: "running", deletedAt: 1, lease: "x", leaseUntil: Date.UTC(2030, 0, 1) }], ["was deleted after it finished", { status: "finished", deletedAt: 1 }],
  ] as [string, Partial<Doc<"runs">>][]) test(`when the ad side ${what}, the page ends too`, async () => {
    const t = start(), ann = await ready(t), { ad, sides } = await pair(t, ann);
    await patch(t, ad._id, change);
    expect(await claim(t)).toBeNull();
    const page = (await sides())[1]!;
    expect(page).toMatchObject({ status: "failed", headline: AD_UNFINISHED, held: 0 });
    expect(page.lease).toBeUndefined();
  });

  test("when the ad side is erased, the page ends too", async () => {
    const t = start(), ann = await ready(t), { ad, page } = await pair(t, ann);
    await t.run(async (c) => { await c.db.delete(ad._id); });
    expect(await claim(t)).toBeNull();
    expect(await t.run(async (c) => c.db.get(page._id))).toMatchObject({ status: "failed", headline: AD_UNFINISHED });
  });
});

describe("the page side gets the people who clicked", () => {
  const five = [own, other, visit(["/", "/ad/own/site/2"]), other, visit(["/", "/search"])];

  test("it is handed the ad side's report and visits, counts the clickers as its visitors, and gets no reasons", async () => {
    const t = start(), ann = await ready(t), { ad, page, sides } = await pair(t, ann);
    const first = (await claim(t))!;
    expect(first).toMatchObject({ uuid: ad.uuid, ad: null });
    await t.mutation(i.runs.save, { uuid: ad.uuid, by: { lease: first.lease }, status: "finished", done: 5, visits: five.map((x, n) => ({ visit: `V0${n + 1}`, body: x.body })) });
    const got = (await claim(t))!;
    expect(got).toMatchObject({ uuid: page.uuid, visitors: 2, situations: null });
    expect(got.ad!.body).toBe(ad.body);
    expect(got.ad!.visits).toEqual(five.map((x) => x.body));
    expect((await sides())[1]).toMatchObject({ visitors: 2, status: "running", attempts: 1 });
    // It never starts twice.
    expect(await claim(t)).toBeNull();
  });

  test("a runner that went silent: the next one gets the same people again", async () => {
    const t = start(), ann = await ready(t);
    await pair(t, ann);
    await playAd(t, five);
    const first = (await claim(t))!;
    vi.setSystemTime(Date.now() + 5 * 60_000);
    const again = (await claim(t))!;
    expect(again.uuid).toBe(first.uuid);
    expect(again.lease).not.toBe(first.lease);
    expect(again.ad).toEqual(first.ad);
    expect(again).toMatchObject({ visitors: 2, situations: null });
  });

  test("a page side that had begun counts as stopped, not failed, when the ad is deleted and its runner is lost", async () => {
    const t = start(), ann = await ready(t), { ad, sides } = await pair(t, ann);
    await playAd(t, five);
    const got = (await claim(t))!;
    await t.mutation(i.runs.save, { uuid: got.uuid, by: { lease: got.lease }, done: 1, visits: [{ visit: "V01", body: own.body }] });
    await patch(t, ad._id, { deletedAt: Date.now() });
    vi.setSystemTime(Date.now() + 5 * 60_000);
    expect(await claim(t)).toBeNull();
    const page = (await sides())[1]!;
    expect(page.status).toBe("interrupted");
    expect(page.headline).toBe(AD_DELETED);
    expect(page.lease).toBeUndefined();
    expect(JSON.parse(page.body)).toMatchObject({ status: "interrupted", failure: AD_DELETED });
  });

  test("a page whose runner was lost four times ends with a sentence, played partly or not at all", async () => {
    for (const [done, status] of [[0, "failed"], [1, "interrupted"]] as const) {
      const t = start(), ann = await ready(t), { page, sides } = await pair(t, ann);
      await playAd(t, five);
      await patch(t, page._id, { attempts: 4, done });
      expect(await claim(t)).toBeNull();
      const ended = (await sides())[1]!;
      expect(ended).toMatchObject({ status, headline: PAGE_LOST });
      expect(JSON.parse(ended.body)).toMatchObject({ status, failure: PAGE_LOST });
    }
  });

  test("Finish now on a waiting page keeps it waiting, and its runner is told once the ad is done", async () => {
    const t = start(), ann = await ready(t), { ad, page, sides } = await pair(t, ann);
    expect((await claim(t))?.uuid).toBe(ad.uuid);
    await t.mutation(i.runs.control, { ...ann, uuid: page.uuid, command: "finish" });
    expect(await claim(t)).toBeNull();
    expect((await sides())[1]).toMatchObject({ status: "queued", attempts: 0 });
    const lease = (await sides())[0]!.lease!;
    await t.mutation(i.runs.save, { uuid: ad.uuid, by: { lease }, status: "finished", done: 5, visits: five.map((x, n) => ({ visit: `V0${n + 1}`, body: x.body })) });
    expect(await claim(t)).toMatchObject({ uuid: page.uuid, command: "finish", visitors: 2 });
  });

  test("a page side stopped while it waited never starts", async () => {
    const t = start(), ann = await ready(t), { page, sides } = await pair(t, ann);
    await t.mutation(i.runs.control, { ...ann, uuid: page.uuid, command: "cancel" });
    await playAd(t, five);
    expect(await claim(t)).toBeNull();
    expect((await sides())[1]!.status).toBe("failed");
  });
});

test("the landing page of an ad-to-page test is never a website test's earlier report, nor has one", () => {
  const at = (uuid: string, date: number, o = {}) => ({ uuid, date, host: "larkfield.example", status: "finished", ...o });
  const list = [at("page", 30, { relation: "adToPage" }), at("ad", 30, { relation: "adToPage", subject: "searchAd" }), at("site", 10)];
  expect(earlierOf(at("new", 40), list)?.uuid).toBe("site");
  expect(earlierOf(at("page", 30, { relation: "adToPage" }), list)).toBeUndefined();
  // The ad side is an ordinary search ad test.
  expect(earlierOf(at("ad2", 40, { subject: "searchAd" }), list)?.uuid).toBe("ad");
});

describe("versions of a search ad", () => {
  const versions = (t: T, who: Who, a: string, b: string, c?: string) => create(t, who, a, { other: { ...side(b), relation: "versions" }, ...(c ? { more: [side(c)] } : {}) });
  test("three versions of an ad start together", async () => {
    const t = start(), ann = await ready(t), run = await versions(t, ann, subject("searchAd", "A"), subject("searchAd", "B"), subject("searchAd", "C"));
    expect((await rows(t, run.uuid)).map((r) => [r.side, r.relation, r.title])).toEqual([[0, "versions", "A"], [1, "versions", "B"], [2, "versions", "C"]]);
  });
  test("an ad against a newsletter, and three websites, are refused", async () => {
    const t = start(), ann = await ready(t);
    expect(await message(versions(t, ann, subject("searchAd"), subject("newsletter")))).toBe("Each version must be the same kind of test.");
    expect(await message(versions(t, ann, site, site, site))).toBe("Compare with up to three competitors.");
  });
});

test("only an email test may name fetched pictures", async () => {
  const t = start(), ann = await ready(t), file = (n: number) => ({ name: "p", mime: "image/png", size: 1, asset: `a${n}`, source: `https://img.test/${n}.png` });
  const no = "Only an email test can use pictures fetched from an email.";
  for (const type of ["page", "searchAd"]) expect(await message(create(t, ann, subject(type, "Flyer", [file(1)])))).toBe(no);
  for (const type of ["newsletter", "coldEmail"]) expect(await message(create(t, ann, subject(type, "News", Array.from({ length: 20 }, (_, n) => file(n)))))).toBe("ok");
});

describe("the line of waiting tests", () => {
  /** Tests put straight in line, oldest first. */
  const inLine = (t: T, who: Who, list: Partial<Doc<"runs">>[]) => t.run(async (c) => {
    for (const r of list) await c.db.insert("runs", { team: who.team, uuid: crypto.randomUUID(), host: "larkfield.example", body: site, status: "queued", visitors: 5, done: 0, charged: 0, held: 0, limit: DOLLAR, attempts: 0, place: "cloud", source: "web", date: 1, updatedAt: 1, ...r });
  });
  const heldPages = (count: number, ad: Partial<Doc<"runs">>) => Array.from({ length: count }, (_, n) => [
    { uuid: `ad-${n}`, pair: `ad-${n}`, side: 0, relation: "adToPage" as const, subject: "searchAd", ...ad },
    { uuid: `page-${n}`, pair: `ad-${n}`, side: 1, relation: "adToPage" as const },
  ]).flat();

  test("100 pages held by paused ads don't block the ordinary test behind them", async () => {
    const t = start(), ann = await ready(t);
    await inLine(t, ann, [...heldPages(100, { status: "paused", pause: "limit" }), { uuid: "ordinary", date: 2 }]);
    expect((await claim(t))?.uuid).toBe("ordinary");
    expect(await claim(t)).toBeNull();
  });
  test("nor does a team at its own limit, with a long line of its own", async () => {
    const t = start(), ann = await ready(t), { createTeam } = await import("../convex/teams");
    const bo = await t.run(async (c) => createTeam(c, (await c.db.query("users").first())!._id, "Bo"));
    await inLine(t, ann, [...Array.from({ length: 10 }, () => ({ status: "running" as const, lease: "x", leaseUntil: Date.now() + 60_000 })), ...Array.from({ length: 150 }, () => ({})), { uuid: "bo", team: bo, date: 2 }]);
    expect((await claim(t))?.uuid).toBe("bo");
  });
  test("one claim reads a bounded part of a very long line", async () => {
    const t = start(), ann = await ready(t), big = JSON.stringify({ text: "x".repeat(60_000) });
    await inLine(t, ann, [...heldPages(150, { status: "paused", pause: "limit" }).map((r) => (r.side ? { ...r, body: big } : r)), { uuid: "far", date: 2 }]);
    // 6 MB of waiting tests is about 100 of these, so the one behind 150 of them has to wait.
    expect(await claim(t)).toBeNull();
  });
  test("a page whose ad failed ends even while its team is at its limit; one whose ad finished waits its turn", async () => {
    const t = start(), ann = await ready(t), { ad, sides } = await pair(t, ann), second = await pair(t, ann);
    await patch(t, ad._id, { status: "failed" }); await patch(t, second.ad._id, { status: "finished" });
    await inLine(t, ann, Array.from({ length: 10 }, () => ({ status: "running" as const, lease: "x", leaseUntil: Date.now() + 60_000 })));
    expect(await claim(t)).toBeNull();
    expect((await sides())[1]).toMatchObject({ status: "failed", headline: AD_UNFINISHED });
    expect((await second.sides())[1]).toMatchObject({ status: "queued", attempts: 0 });
  });
  test("a full line says when landing pages are what fills it", async () => {
    const t = start(), ann = await ready(t);
    await inLine(t, ann, heldPages(20, { status: "paused", pause: "limit" }));
    expect(await message(create(t, ann, site))).toBe("20 tests are waiting already, and 20 of them are landing pages that wait for their ad test. Finish or stop those ad tests first.");
  });
});

test("a shared landing page says its visitors came from the ad, and no other shared report does", async () => {
  const t = start(), ann = await ready(t), p = await pair(t, ann);
  for (const id of [p.ad._id, p.page._id]) await patch(t, id, { status: "finished" });
  const plain = await create(t, ann, site);
  await patch(t, (await t.run(async (c) => (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", plain.uuid)).unique())!._id)), { status: "finished" });
  const seen = async (uuid: string) => { const { share } = await t.mutation(i.shares.create, { ...ann, uuid }); return await t.query(i.shares.view, { share, host: null }); };
  expect(await seen(p.page.uuid)).toMatchObject({ fromAd: true });
  expect(await seen(p.ad.uuid)).toMatchObject({ fromAd: false });
  expect(await seen(plain.uuid)).toMatchObject({ fromAd: false });
  // The pair itself stays private.
  expect(await seen(p.page.uuid)).not.toHaveProperty("pair");
});
