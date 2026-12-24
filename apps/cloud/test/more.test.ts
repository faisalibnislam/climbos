// Phase 6 on the cloud: the seven new types, what a web search costs, a campaign's three sides and the fields of a competitor watch.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { preferredSide } from "../convex/agreement";
import { bodyOf } from "../convex/bodies";
import { AD_CLICK, EMAILS_LOST, NOBODY, NOBODY_CAME, NOBODY_SIGNED, PAGE_DELETED, PAGE_UNFINISHED, wentOn } from "../convex/journeys";
import { b64url, totpAt } from "../convex/lib";
import { charge, cost, DOLLAR, SEARCH } from "../convex/money";
import { alone, earlierOf, landing } from "../convex/same";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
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
  // A runner that plays everything has asked for work, as one does all day.
  await claim(t, [...PLAYS, "translated", "polite"]);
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
const NEW = ["sequence", "productEmail", "appListing", "youtube", "aiAnswer", "brandVoice", "support"];
const PLAYS = ["website", "page", "newsletter", "coldEmail", "searchAd", "socialAd", "socialPost", "panel", ...NEW];
const claim = (t: T, kinds: string[] | undefined = PLAYS) => t.mutation(i.runs.claim, kinds ? { kinds } : {});
const emails = (n: number, o = {}) => Array.from({ length: n }, (_, k) => ({ name: `e${k}.eml`, mime: "message/rfc822", size: 1, asset: `e${k}`, ...o }));
const sequence = (n = 3) => subject("sequence", "Welcome", emails(n));
const rows = (t: T, pair: string) => t.run(async (c) => {
  const list = (await c.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", pair)).take(4)).sort((a, b) => (a.side ?? 0) - (b.side ?? 0));
  return await Promise.all(list.map(async (r) => ({ ...r, body: await bodyOf(c, r) })));
});
const patch = (t: T, id: Id<"runs">, change: Partial<Doc<"runs">>) => t.run(async (c) => { await c.db.patch(id, change); });
/** A campaign in line, or its refusal. */
const start3 = (t: T, who: Who, ad = subject("socialAd"), extra: Record<string, unknown> = {}) => create(t, who, ad, { visitors: 10, other: { ...side(site), relation: "campaign" }, more: [side(sequence())], ...extra });
async function campaign(t: T, who: Who, ad?: string) {
  const run = await start3(t, who, ad), sides = () => rows(t, run.uuid), [a, page, mail] = await sides();
  return { ad: a!, page: page!, mail: mail!, sides };
}
/** Plays the next side in line to its end with these visits, as a runner would. */
async function play(t: T, visits: { body: string }[], status: "finished" | "failed" = "finished") {
  const c = (await claim(t))!;
  await t.mutation(i.runs.save, { uuid: c.uuid, by: { lease: c.lease }, status, done: visits.length, visits: visits.map((x, n) => ({ visit: `V0${n + 1}`, body: x.body })) });
  return c;
}
const clicked = visit(["/", AD_CLICK]), passed = visit(["/"]);
const onPage = (o: Record<string, unknown> = {}, step = {}) => ({ body: JSON.stringify({ situation: "why", status: { finished: {} }, steps: [{ url: "https://larkfield.example/", ...step }], interview: { intent: "no" }, ...o }) });
const pressed = onPage({}, { stoppedAt: "Sign up" }), looked = onPage();
const books = (t: T, who: Who) => t.run(async (c) => { const x = (await c.db.get(who.team))!; return [x.balance, x.held, (await c.db.query("holds").collect()).length, (await c.db.query("usage").collect()).length]; });

describe("what a web search costs", () => {
  const tokens = { input: 100, output: 10, cacheRead: 0, cacheWrite: 0 }, model = "claude-haiku-5-5";
  test("each search adds a cent, however long the prompt", () => {
    expect(SEARCH).toBe(10_000);
    expect(cost(model, { ...tokens, searches: 3 }) - cost(model, tokens)).toBe(30_000);
    const long = { ...tokens, input: 200_000 };
    expect(cost(model, { ...long, searches: 1 }) - cost(model, long)).toBe(10_000);
    expect(cost(model, { ...tokens, searches: 0 })).toBe(cost(model, tokens));
  });
  test("a settle with searches charges them, keeps their number and never charges twice; one without them is as before", async () => {
    const t = start(), ann = await ready(t);
    const call = async (ref: string, usage: object) => {
      expect(await t.mutation(i.credits.reserve, { by: ann, run: null, ref, model, estimate: DOLLAR, pastLimit: false })).toMatchObject({ ok: true });
      return (await t.mutation(i.credits.settle, { ref, model, usage: usage as typeof tokens }))!.charged;
    };
    const plain = await call("a", tokens), three = await call("b", { ...tokens, searches: 3 });
    expect(plain).toBe(charge(cost(model, tokens)));
    expect(three).toBe(charge(cost(model, tokens) + 30_000));
    expect(await t.mutation(i.credits.settle, { ref: "b", model, usage: { ...tokens, searches: 3 } })).toBeNull();
    expect(await books(t, ann)).toEqual([50 * DOLLAR - plain - three, 0, 0, 2]);
    expect(await t.run(async (c) => (await c.db.query("usage").collect()).map((u) => u.searches ?? null))).toEqual([null, 3]);
  });
});

describe("starting the new types", () => {
  test("a sequence has 3 to 7 emails; fetched pictures and other files don't count as one", async () => {
    const t = start(), ann = await ready(t), no = "A sequence has 3 to 7 emails.", go = (files: unknown[]) => message(create(t, ann, subject("sequence", "W", files)));
    const picture = (n: number) => ({ name: "p", mime: "image/png", size: 1, asset: `p${n}`, source: "https://img.test/1.png" });
    for (const files of [[], emails(2), emails(8), [...emails(2), picture(1)], [...emails(2), { ...picture(1), source: undefined }]]) expect(await go(files)).toBe(no);
    for (const files of [emails(3), emails(7), [...emails(7), ...Array.from({ length: 20 }, (_, n) => picture(n))]]) expect(await go(files)).toBe("ok");
    expect(await go([...emails(3), ...Array.from({ length: 21 }, (_, n) => picture(n))])).toBe("A test can have at most 20 pictures from the email.");
  });
  test("what a file of a sequence is comes from its upload, not from what the test says", async () => {
    const t = start(), ann = await ready(t);
    const add = (mime: string) => t.run(async (c) => c.db.insert("assets", { team: ann.team, by: (await c.db.query("users").first())!._id, file: await c.storage.store(new Blob(["x"])), name: "a", mime, size: 1, at: 1, linked: false } as never));
    const real = [await add("message/rfc822"), await add("text/html"), await add("message/rfc822")], png = await add("image/png");
    const as = (ids: string[]) => ids.map((asset) => ({ asset, name: "a", mime: "message/rfc822", size: 1 }));
    expect(await message(create(t, ann, subject("sequence", "W", as([real[0]!, real[1]!, png]))))).toBe("A sequence has 3 to 7 emails.");
    expect(await message(create(t, ann, subject("sequence", "W", as(real))))).toBe("ok");
  });
  test("an AI answer test takes 10 people, and never a chat app", async () => {
    const t = start(), ann = await ready(t), go = (o: object) => message(create(t, ann, subject("aiAnswer"), o as Record<string, unknown>));
    expect(await go({ visitors: 11 })).toBe("An AI answer test takes up to 10 people, because each question is a paid search.");
    expect(await go({ visitors: 10 })).toBe("ok");
    const { startRuns } = await import("../convex/runs");
    const chat = t.run(async (c) => { await startRuns(c as never, (await c.db.get(ann.team))!, undefined, [{ uuid: crypto.randomUUID(), body: subject("aiAnswer"), host: "x.example", visitors: 5, limit: DOLLAR, date: 1, source: "chat", place: "mac", chat: "Claude Desktop" }]); });
    expect(await message(chat)).toContain("An AI answer test can’t be played by a chat app.");
  });
  test("a sequence and a product email may use fetched pictures", async () => {
    const t = start(), ann = await ready(t), picture = { name: "p", mime: "image/png", size: 1, asset: "p", source: "https://img.test/1.png" };
    expect(await message(create(t, ann, subject("productEmail", "R", [picture])))).toBe("ok");
    for (const type of ["appListing", "youtube", "aiAnswer", "brandVoice", "support"]) expect(await message(create(t, ann, subject(type, "R", [picture])))).toBe("Only an email test can use pictures fetched from an email.");
  });
  test("videos and listings come in up to three versions, the other new types in two, each of one kind", async () => {
    const t = start(), ann = await ready(t), files: Record<string, unknown[]> = { sequence: emails(3) }, of = (type: string) => subject(type, "A", files[type] ?? []);
    const versions = (...b: string[]) => message(create(t, ann, b[0]!, { other: { ...side(b[1]!), relation: "versions" }, more: b.slice(2).map(side) }));
    for (const type of ["youtube", "appListing"]) expect(await versions(of(type), of(type), of(type))).toBe("ok");
    for (const type of ["sequence", "productEmail", "aiAnswer", "brandVoice", "support"]) expect(await versions(of(type), of(type), of(type))).toBe("Compare with up to three competitors.");
    expect(await versions(of("sequence"), of("sequence"))).toBe("ok");
    expect(await versions(of("sequence"), of("newsletter"))).toBe("Each version must be the same kind of test.");
    expect(await versions(of("support"), of("brandVoice"))).toBe("Each version must be the same kind of test.");
  });
  test("sequences and product emails are compared by opens, as newsletters are", () => {
    for (const type of ["newsletter", "sequence", "productEmail"]) expect(preferredSide([{ side: 0, subject: type, score: 90, signals: { people: 10, opened: 2, acted: 1 } }, { side: 1, subject: type, score: 50, signals: { people: 10, opened: 6, acted: 1 } }])).toBe(1);
  });
});

describe("a runner only gets types it said it plays", () => {
  test("no new type goes to an old runner, whether it names its kinds or not", async () => {
    const t = start(), ann = await ready(t);
    for (const type of NEW) await create(t, ann, subject(type, "A", type === "sequence" ? emails(3) : []));
    for (const kinds of [undefined, PLAYS.filter((k) => !NEW.includes(k))]) expect(await t.mutation(i.runs.claim, kinds ? { kinds } : {})).toBeNull();
    expect((await claim(t))!.subject).toBe("sequence");
  });
  test("nor does a campaign's landing page, though it is a website", async () => {
    const t = start(), ann = await ready(t), { page } = await campaign(t, ann);
    await play(t, [clicked]);
    for (const kinds of [undefined, ["website", "socialAd", "searchAd", "panel"]]) expect(await t.mutation(i.runs.claim, kinds ? { kinds } : {})).toBeNull();
    expect((await claim(t))?.uuid).toBe(page.uuid);
  });
});

describe("wentOn", () => {
  test("counts who reached the goal, pressed the final button or would act now, among those who finished", () => {
    expect(wentOn([onPage({ reachedAt: 0 }), pressed, onPage({ interview: { intent: "act_now" } }), looked, onPage({ interview: { intent: "maybe_later" } })])).toBe(3);
    expect(wentOn([onPage({ reachedAt: 2, status: { stopped: {} } }), onPage({ reachedAt: 2, interview: null }), onPage({ reachedAt: null }), onPage({}, { stoppedAt: null }), { body: "no" }, { body: "null" }])).toBe(0);
  });
});

describe("starting a campaign", () => {
  test("three sides start under one pair, each with its own limit", async () => {
    const t = start(), ann = await ready(t);
    for (const type of ["searchAd", "socialAd"]) {
      const run = await start3(t, ann, subject(type), { limit: 3 * DOLLAR, other: { ...side(site), relation: "campaign", limit: 2 * DOLLAR }, more: [{ ...side(sequence()), limit: DOLLAR }] });
      expect((await rows(t, run.uuid)).map((r) => [r.side, r.relation, r.subject ?? null, r.status, r.limit / DOLLAR, r.held])).toEqual([[0, "campaign", type, "queued", 3, 0], [1, "campaign", null, "queued", 2, 0], [2, "campaign", "sequence", "queued", 1, 0]]);
    }
  });
  test("the same start asked for again makes no second campaign", async () => {
    const t = start(), ann = await ready(t), first = await start3(t, ann, undefined, { key: "k" });
    expect((await start3(t, ann, undefined, { key: "k" })).uuid).toBe(first.uuid);
    expect(await t.run(async (c) => (await c.db.query("runs").collect()).length)).toBe(3);
  });
  test("anything else is refused", async () => {
    const t = start(), ann = await ready(t), no = "A campaign is an ad, its landing page and an email sequence, played on climbOS servers.", go = (ad: string, o = {}) => message(start3(t, ann, ad, o));
    expect(await go(subject("newsletter"))).toBe(no);
    expect(await go(site)).toBe(no);
    expect(await go(subject("socialAd"), { more: [] })).toBe(no);
    expect(await go(subject("socialAd"), { more: [side(sequence()), side(sequence())] })).toBe(no);
    expect(await go(subject("socialAd"), { more: [side(subject("newsletter"))] })).toBe(no);
    expect(await go(subject("socialAd"), { other: { ...side(subject("page")), relation: "campaign" } })).toBe(no);
    expect(await go(subject("socialAd"), { place: "mac" })).toBe(no);
    expect(await go(subject("socialAd"), { more: [side(sequence(2))] })).toBe("A sequence has 3 to 7 emails.");
    expect(await t.run(async (c) => (await c.db.query("runs").collect()).length)).toBe(0);
  });
  test("a Mac can't take a side of one", async () => {
    const t = start(), ann = await ready(t), { mail } = await campaign(t, ann);
    await patch(t, mail._id, { place: "mac" });
    expect(await message(t.mutation(i.runs.take, { ...ann, uuid: mail.uuid }))).toBe("A campaign plays on climbOS servers.");
  });
});

describe("a campaign's sides wait for each other", () => {
  test("the page gets the ad side and the emails get the page side, each with the people who went on", async () => {
    const t = start(), ann = await ready(t), { ad, page, mail, sides } = await campaign(t, ann);
    const first = await play(t, [clicked, passed, clicked]);
    expect(first).toMatchObject({ uuid: ad.uuid, ad: null, before: null });
    const second = (await claim(t))!;
    expect(second).toMatchObject({ uuid: page.uuid, visitors: 2, ad: null, situations: null, previous: null });
    expect(second.before).toEqual({ body: ad.body, visits: [clicked.body, passed.body, clicked.body] });
    // While the page is queued, running or paused the emails wait.
    expect(await claim(t)).toBeNull();
    await patch(t, page._id, { status: "paused", pause: "limit", lease: undefined, leaseUntil: undefined });
    expect(await claim(t)).toBeNull();
    expect((await sides())[2]).toMatchObject({ status: "queued", attempts: 0, held: 0, charged: 0 });
    await patch(t, page._id, { status: "queued", pause: undefined });
    await play(t, [pressed, looked]);
    const third = (await claim(t))!;
    expect(third).toMatchObject({ uuid: mail.uuid, visitors: 1, ad: null, situations: null, previous: null });
    expect(third.before).toEqual({ body: page.body, visits: [pressed.body, looked.body] });
    expect(await claim(t)).toBeNull();
    // A lost runner's side goes to the next one with the same people.
    vi.setSystemTime(Date.now() + 5 * 60_000);
    expect(await claim(t)).toMatchObject({ uuid: mail.uuid, visitors: 1, before: third.before });
  });
  test("an ad-to-page pair still gets `ad`, and no `before`", async () => {
    const t = start(), ann = await ready(t);
    await create(t, ann, subject("searchAd"), { other: { ...side(site), relation: "adToPage" } });
    await play(t, [clicked]);
    const got = (await claim(t, undefined))!;
    expect(got.ad!.visits).toEqual([clicked.body]);
    expect(got.before).toBeNull();
  });
  test("nobody went on: the emails end with their sentence, no charge and nothing set aside", async () => {
    const t = start(), ann = await ready(t), { sides } = await campaign(t, ann), before = await books(t, ann);
    await play(t, [clicked]); await play(t, [looked]);
    expect(await claim(t)).toBeNull();
    const mail = (await sides())[2]!;
    expect(mail).toMatchObject({ status: "failed", headline: NOBODY_SIGNED, held: 0, charged: 0, attempts: 0 });
    expect(mail.lease).toBeUndefined();
    expect(JSON.parse(mail.body)).toMatchObject({ status: "failed", failure: NOBODY_SIGNED });
    expect(await books(t, ann)).toEqual(before);
  });
  test("nobody clicked the ad: one claim ends the page and the emails, each with its own sentence", async () => {
    const t = start(), ann = await ready(t), { sides } = await campaign(t, ann);
    await play(t, [passed]);
    expect(await claim(t)).toBeNull();
    expect((await sides()).map((r) => [r.status, r.headline ?? null, r.charged, r.held])).toEqual([["finished", null, 0, 0], ["failed", NOBODY, 0, 0], ["failed", NOBODY_CAME, 0, 0]]);
    expect(NOBODY_CAME).toBe("Nobody clicked the ad, so nobody got the emails.");
    expect(JSON.parse((await sides())[2]!.body)).toMatchObject({ failure: NOBODY_CAME });
  });
  for (const [what, change] of [["failed", { status: "failed" }], ["was stopped", { status: "interrupted" }], ["was deleted", { deletedAt: 1 }]] as [string, Partial<Doc<"runs">>][]) test(`when the page ${what}, the emails end too`, async () => {
    const t = start(), ann = await ready(t), { ad, page, sides } = await campaign(t, ann);
    await patch(t, ad._id, { status: "finished" }); await patch(t, page._id, change);
    expect(await claim(t)).toBeNull();
    expect((await sides())[2]).toMatchObject({ status: "failed", headline: PAGE_UNFINISHED, held: 0 });
  });
  test("when the page is erased, the emails end too", async () => {
    const t = start(), ann = await ready(t), { ad, page, mail } = await campaign(t, ann);
    await patch(t, ad._id, { status: "finished" }); await t.run(async (c) => { await c.db.delete(page._id); });
    expect(await claim(t)).toBeNull();
    expect(await t.run(async (c) => c.db.get(mail._id))).toMatchObject({ status: "failed", headline: PAGE_UNFINISHED });
  });
  test("emails that had begun say what stopped them, and what a lost runner set aside comes back", async () => {
    for (const [change, headline] of [[{ attempts: 4, done: 1 }, EMAILS_LOST], [{ done: 1 }, PAGE_DELETED]] as [Partial<Doc<"runs">>, string][]) {
      const t = start(), ann = await ready(t), { page, mail, sides } = await campaign(t, ann);
      await play(t, [clicked]); await play(t, [pressed]);
      const c = (await claim(t))!, before = await books(t, ann);
      expect(await t.mutation(i.credits.reserve, { by: { lease: c.lease }, run: c.uuid, ref: "x", model: "claude-haiku-5-5", estimate: 1000, pastLimit: false })).toMatchObject({ ok: true });
      await patch(t, mail._id, change);
      if (headline === PAGE_DELETED) await patch(t, page._id, { deletedAt: Date.now() });
      vi.setSystemTime(Date.now() + 5 * 60_000);
      expect(await claim(t)).toBeNull();
      expect((await sides())[2]).toMatchObject({ status: "interrupted", headline });
      vi.setSystemTime(Date.now() + 40 * 60_000);
      await t.mutation(i.credits.expireHolds, {});
      expect(await books(t, ann)).toEqual(before);
      expect((await sides())[2]).toMatchObject({ held: 0, charged: 0 });
    }
  });
});

describe("the line, with campaigns in it", () => {
  const inLine = (t: T, who: Who, list: Partial<Doc<"runs">>[]) => t.run(async (c) => {
    for (const r of list) await c.db.insert("runs", { team: who.team, uuid: crypto.randomUUID(), host: "larkfield.example", body: site, status: "queued", visitors: 5, done: 0, charged: 0, held: 0, limit: DOLLAR, attempts: 0, place: "cloud", source: "web", date: 1, updatedAt: 1, ...r });
  });
  const held = (count: number, page: Partial<Doc<"runs">>) => Array.from({ length: count }, (_, n) => [
    { uuid: `ad-${n}`, pair: `ad-${n}`, side: 0, relation: "campaign" as const, subject: "socialAd", status: "finished" as const },
    { uuid: `page-${n}`, pair: `ad-${n}`, side: 1, relation: "campaign" as const, ...page },
    { uuid: `mail-${n}`, pair: `ad-${n}`, side: 2, relation: "campaign" as const, subject: "sequence" },
  ]).flat();
  test("100 held emails don't block the ordinary test behind them", async () => {
    const t = start(), ann = await ready(t);
    await inLine(t, ann, [...held(100, { status: "paused", pause: "limit" }), { uuid: "ordinary", date: 2 }]);
    expect((await claim(t))?.uuid).toBe("ordinary");
    expect(await claim(t)).toBeNull();
  });
  test("a full line says that campaigns are waiting for their own tests", async () => {
    const t = start(), ann = await ready(t);
    await inLine(t, ann, held(20, { status: "paused", pause: "limit" }));
    expect(await message(create(t, ann, site))).toBe("20 tests are waiting already, and 20 of them wait for an ad or page test before them. Finish or stop those tests first.");
  });
});

describe("a campaign beside other tests", () => {
  test("no side has an earlier report, and only the ad can be one", () => {
    const at = (uuid: string, date: number, o = {}) => ({ uuid, date, host: "x.example", status: "finished", ...o }), c = { relation: "campaign" };
    const list = [at("ad", 30, { ...c, subject: "searchAd" }), at("page", 30, c), at("mail", 30, { ...c, subject: "sequence" }), at("site", 10), at("old-mail", 9, { subject: "sequence" })];
    for (const r of list.slice(0, 3)) { expect(alone(r)).toBe(true); expect(earlierOf(r, list)).toBeUndefined(); }
    expect(list.map(landing)).toEqual([false, true, false, false, false]);
    expect(earlierOf(at("new", 40), list)?.uuid).toBe("site");
    expect(earlierOf(at("new", 40, { subject: "sequence", again: "old-mail" }), list)?.uuid).toBe("old-mail");
    expect(earlierOf(at("new", 40, { subject: "sequence", again: "mail" }), list)).toBeUndefined();
    expect(earlierOf(at("new", 40, { subject: "searchAd", again: "ad" }), list)?.uuid).toBe("ad");
  });
  test("its pages and emails never count toward agreement, its ad does, and it has no winner", async () => {
    const t = start(), ann = await ready(t);
    for (let n = 0; n < 5; n++) {
      const { ad, page, mail } = await campaign(t, ann), signals = { people: 10, opened: n, clicked: n, acted: n };
      for (const r of [ad, page, mail]) await patch(t, r._id, { status: "finished", signals });
      const add = (uuid: string, measure: string, more = {}) => t.mutation(i.outcomes.add, { ...ann, uuid, measure, note: "", ...more } as never);
      await add(ad.uuid, "clickRate", { value: n }); await add(page.uuid, "conversionRate", { value: n }); await add(mail.uuid, "openRate", { value: n });
      expect(await message(add(ad.uuid, "winner", { winnerSide: 0 }))).toBe("Only a comparison has a winner.");
      expect(await t.query(i.outcomes.forRun, { ...ann, uuid: mail.uuid })).toMatchObject({ sides: 0 });
    }
    expect((await t.query(i.outcomes.byType, ann)).map((g) => g.subject)).toEqual(["socialAd"]);
  });
});

test("a website is running while its campaign's emails wait or play, and not once they have ended", async () => {
  const t = start(), ann = await ready(t), { ad, page, mail } = await campaign(t, ann), running = async () => (await t.query(i.projects.list, ann))[0]!.running;
  expect(await running()).toBe(true);
  await patch(t, ad._id, { status: "finished" }); await patch(t, page._id, { status: "running" });
  expect(await running()).toBe(true);
  await patch(t, page._id, { status: "finished" });
  expect(await running()).toBe(true);
  await patch(t, mail._id, { status: "running" });
  expect(await running()).toBe(true);
  await patch(t, mail._id, { status: "failed" });
  expect(await running()).toBe(false);
  // Emails still in line behind a page that failed only wait to be ended.
  await patch(t, page._id, { status: "failed" }); await patch(t, mail._id, { status: "queued" });
  expect(await running()).toBe(false);
});

test("an ad that sends people on and an ordinary ad test are never compared for a dropped grade", async () => {
  const t = start(), ann = await ready(t), { gradeDropped } = await import("../convex/channels");
  await t.run(async (c) => { await c.db.insert("channels", { team: ann.team, kind: "slack", label: "l", sealed: "s", tail: "t", events: ["grade.dropped"], drop: 5, by: (await c.db.query("users").first())!._id, createdAt: 1 }); });
  const base = { team: ann.team, host: "larkfield.example", subject: "searchAd", status: "finished" as const, visitors: 5, done: 5, charged: 0, held: 0, limit: 1, attempts: 1, place: "cloud" as const, source: "web" as const, updatedAt: 1 };
  const finish = (date: number, score: number, o: Partial<Doc<"runs">> = {}) => t.run(async (c) => { const id = await c.db.insert("runs", { ...base, uuid: `r${date}`, date, score, ...o }); await gradeDropped(c as never, (await c.db.get(id))!); });
  const posts = () => t.run(async (c) => (await c.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.includes("channels")).length);
  await finish(1, 90);
  await finish(2, 50, { relation: "campaign", pair: "a", side: 0 });
  await finish(3, 50, { relation: "adToPage", pair: "b", side: 0 });
  await finish(4, 88, { again: "r3" });
  expect(await posts()).toBe(0);
  await finish(5, 60, { again: "r4" });
  expect(await posts()).toBe(1);
});

describe("a competitor watch", () => {
  const plan = (t: T, team: Id<"teams">, watch?: { name: string }) => t.run(async (c) => c.db.insert("schedules", { team, by: (await c.db.query("users").first())!._id, host: "rival.example", url: "https://rival.example/", kind: "full", setup: "{}", visitors: 3, limit: DOLLAR, every: "month", on: true, nextAt: 1, drop: 10, hook: crypto.randomUUID(), createdAt: 1, ...(watch ? { watch } : {}) }));
  test("a test joins a watch of its own team, and is found by it", async () => {
    const t = start(), ann = await ready(t), watch = await plan(t, ann.team, { name: "Rival" });
    await create(t, ann, subject("newsletter"), { watch });
    await create(t, ann, site);
    expect(await t.run(async (c) => (await c.db.query("runs").withIndex("by_watch", (q) => q.eq("watch", watch)).collect()).map((r) => r.subject))).toEqual(["newsletter"]);
  });
  test("in a comparison only the side that tests the watched site joins it, and one without that site is refused", async () => {
    const t = start(), ann = await ready(t), watch = await plan(t, ann.team, { name: "Rival" }), other = { ...side(site), host: "www.rival.example", relation: "competitor" };
    const run = await create(t, ann, site, { watch, other, more: [{ ...side(site), host: "third.example" }] });
    expect((await rows(t, run.uuid)).map((r) => r.watch ?? null)).toEqual([null, watch, null]);
    expect(await message(create(t, ann, site, { watch, other: { ...side(site), host: "third.example", relation: "competitor" } }))).toBe("Neither test is of the website that is watched.");
  });
  test("another team's watch, an ordinary schedule and nonsense are refused, and nothing starts", async () => {
    const t = start(), ann = await ready(t), { createTeam } = await import("../convex/teams");
    const bo = await t.run(async (c) => createTeam(c as never, (await c.db.query("users").first())!._id, "Bo"));
    for (const watch of [await plan(t, bo, { name: "Theirs" }), await plan(t, ann.team), "nonsense"]) expect(await message(create(t, ann, site, { watch }))).toBe("That watch doesn’t exist.");
    expect(await t.run(async (c) => (await c.db.query("runs").collect()).length)).toBe(0);
  });
  test("its functions are there", async () => {
    const { web } = await import("../table");
    expect(Object.keys(web).filter((k) => k.startsWith("watches."))).toEqual(["watches.create", "watches.list", "watches.tests"]);
  });
});

test("the check before going back counts what only this version stores", async () => {
  const t = start(), ann = await ready(t);
  await campaign(t, ann);
  await t.run(async (c) => { await c.db.insert("usage", { team: ann.team, ref: "u", model: "m", input: 1, output: 1, cacheRead: 0, cacheWrite: 0, searches: 1, cost: 1, charge: 0, customKey: true, at: 1 }); });
  for (const more of [{ translated: { language: "de" } }, { translated: { language: "de" }, polite: true }]) await create(t, ann, JSON.stringify({ status: "running", setup: { url: "https://larkfield.example/de", mode: "motivation", ...more } }));
  expect((await t.action(i.reportCheck.all, {})).newer).toMatchObject({ campaign: 3, watch: 0, searches: 1, translated: 2, polite: 1 });
});

describe("what no runner can play", () => {
  const NOT_YET = "climbOS servers can’t play this type of test yet, so nothing was started or charged.", OLD = ["website", "page", "panel"], german = JSON.stringify({ status: "running", setup: { url: "https://larkfield.example/de", mode: "motivation", translated: { language: "de" } } });
  const ask = (t: T, who: Who, needs?: string[]) => message(t.mutation(i.runs.ready, { ...who, host: "larkfield.example", tests: 1, place: "cloud", once: crypto.randomUUID(), ...(needs ? { needs } : {}) } as never));
  const forget = (t: T) => t.run(async (c) => { for (const r of await c.db.query("limits").collect()) if (r.key === "runners") await c.db.delete(r._id); });
  test("isn't started, before or after anything is paid, until a runner has said within a day that it can", async () => {
    const t = start(), ann = await ready(t), bodies = [...NEW.filter((k) => k !== "sequence").map((k) => subject(k)), sequence(), german], paid = await books(t, ann);
    await forget(t);
    for (const body of bodies) expect(await message(create(t, ann, body))).toBe(NOT_YET);
    expect(await ask(t, ann, ["appListing"])).toBe(NOT_YET);
    // Every test from before goes on, and so does a program that doesn't say what it needs.
    expect([await message(create(t, ann, site)), await message(create(t, ann, subject("page"))), await ask(t, ann)]).toEqual(["ok", "ok", "ok"]);
    await claim(t, OLD);
    expect(await message(create(t, ann, subject("support")))).toBe(NOT_YET);
    await claim(t, [...OLD, "support"]);
    expect([await message(create(t, ann, subject("support"))), await ask(t, ann, ["support"]), await message(create(t, ann, subject("youtube"))), await ask(t, ann, ["support", "youtube"])]).toEqual(["ok", "ok", NOT_YET, NOT_YET]);
    vi.setSystemTime(Date.now() + 25 * 3600_000);
    expect(await message(create(t, ann, subject("support")))).toBe(NOT_YET);
    // One that keeps asking is still there a day later, though it is written down once an hour at most.
    for (let h = 0; h < 30; h++) { await claim(t, [...OLD, "support"]); vi.setSystemTime(Date.now() + 1800_000 * 2); }
    expect(await message(create(t, ann, subject("support")))).toBe("ok");
    expect(await books(t, ann)).toEqual(paid);
  });
  test("an audience test asks the same, and a test on a Mac doesn't need a runner", async () => {
    const t = start(), ann = await ready(t);
    await forget(t);
    const tests = ["a", "b"].map((set) => ({ uuid: crypto.randomUUID(), body: subject("brandVoice"), visitors: 5, limit: DOLLAR, audience: { set, name: set } }));
    expect(await message(t.mutation(i.studies.create, { ...ann, uuid: crypto.randomUUID(), host: "larkfield.example", date: Date.now(), source: "web", tests } as never))).toBe(NOT_YET);
    expect(await message(create(t, ann, subject("brandVoice"), { source: "mac", place: "mac" }))).not.toBe(NOT_YET);
  });
  test("a test that was started and that no runner can play any more ends after a day with a reason, and its credit comes back once", async () => {
    const t = start(), ann = await ready(t), at = Date.now(), one = await create(t, ann, subject("support")), other = await create(t, ann, subject("youtube")), c = await campaign(t, ann, subject("searchAd"));
    const now = (uuid: string) => t.run(async (x) => (await x.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!), row = await now(one.uuid), balance = async () => (await t.run(async (x) => (await x.db.get(ann.team))!)).balance, before = await balance();
    // A newer runner had begun it and paid for a call before it was rolled back.
    await t.run(async (x) => {
      await x.db.insert("usage", { team: ann.team, run: row._id, ref: "u1", model: "claude-opus-5-5", input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 2000, charge: 3000, customKey: false, at });
      await x.db.patch(row._id, { charged: 3000 }); await x.db.patch(ann.team, { balance: before - 3000 });
    });
    const kinds = [...OLD, "searchAd"], later = async (hours: number) => { vi.setSystemTime(at + hours * 3600_000); return await claim(t, kinds); };
    await t.run(async (x) => { await x.db.patch(c.ad._id, { status: "finished" }); });
    await later(23);
    expect((await now(one.uuid)).status).toBe("queued");
    await claim(t, [...OLD, "youtube"].filter((k) => k !== "website")); // one that still plays the other
    await later(25);
    const why = "climbOS servers can’t play this type of test any more, so it ended before it was done. What it had cost is back in your credit.";
    expect(await now(one.uuid)).toMatchObject({ status: "failed", headline: why, held: 0 });
    expect(await balance()).toBe(before);
    expect((await now(other.uuid)).status).toBe("queued");
    expect((await c.sides()).slice(1).map((r) => r.status)).toEqual(["failed", "failed"]);
    await later(26);
    expect(await balance()).toBe(before);
    expect((await t.run(async (x) => await x.db.query("ledger").collect())).filter((e) => e.kind === "refund").map((e) => e.amount)).toEqual([3000]);
    await later(50);
    expect((await now(other.uuid)).headline).toBe("climbOS servers can’t play this type of test any more, so it ended before it was done. It cost nothing.");
  });
  describe("what comes back", () => {
    const model = "claude-haiku-5-5", tokens = { input: 100_000, output: 1000, cacheRead: 0, cacheWrite: 0 }, price = charge(cost(model, tokens)), HOURS = 3600_000;
    const balance = (t: T, who: Who) => t.run(async (c) => (await c.db.get(who.team))!.balance);
    const refunds = (t: T) => t.run(async (c) => (await c.db.query("ledger").collect()).filter((e) => e.kind === "refund").map((e) => e.amount));
    /** One writing call, as the web server makes it just before a start. */
    const write = async (t: T, who: Who, kind = "results") => { const ref = crypto.randomUUID(); await t.mutation(i.credits.reserve, { by: { ...who, act: { id: ref, label: "Wrote the other job posts", kind } }, run: null, ref, model, estimate: DOLLAR / 10, pastLimit: false }); await t.mutation(i.credits.settle, { ref, model, usage: tokens }); vi.setSystemTime(Date.now() + 1000); };
    const spend = (t: T, uuid: string, amount: number, own = false) => t.run(async (c) => {
      const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!, team = (await c.db.get(r.team))!;
      await c.db.insert("usage", { team: r.team, run: r._id, ref: crypto.randomUUID(), model, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: amount, charge: own ? 0 : amount, customKey: own, at: Date.now() });
      await c.db.patch(r._id, { charged: r.charged + amount }); if (!own) await c.db.patch(team._id, { balance: team.balance - amount });
    });
    const get = (t: T, uuid: string) => t.run(async (c) => (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!);
    const dayLater = async (t: T) => { vi.setSystemTime(Date.now() + 26 * HOURS); await claim(t, OLD); await claim(t, OLD); };
    const known = (t: T) => claim(t, [...OLD, "youtube", "appListing", "support"]);
    const BACK = "What it had cost is back in your credit.";
    test("the writing before a test nobody could play, once, and said so", async () => {
      const t = start(), ann = await ready(t), before = await balance(t, ann);
      await known(t); await write(t, ann);
      expect(await balance(t, ann)).toBe(before - price);
      const run = await create(t, ann, subject("youtube"));
      await dayLater(t); await dayLater(t);
      expect((await get(t, run.uuid)).headline).toContain(BACK);
      expect([await balance(t, ann), await refunds(t)]).toEqual([before, [price]]);
    });
    test("with what the test itself had cost", async () => {
      const t = start(), ann = await ready(t), before = await balance(t, ann);
      await known(t); await write(t, ann);
      await spend(t, (await create(t, ann, subject("appListing"))).uuid, 700);
      await dayLater(t);
      expect([await balance(t, ann), (await refunds(t)).sort((a, b) => a - b)]).toEqual([before, [700, price]]);
    });
    test("not when there is doubt whose writing it was, nor for another kind of call or test", async () => {
      for (const make of [
        async (t: T, w: Who) => { await write(t, w); await write(t, w); await create(t, w, subject("youtube")); },
        async (t: T, w: Who) => { await write(t, w); await create(t, w, subject("youtube")); await create(t, w, subject("youtube")); },
        async (t: T, w: Who) => { await write(t, w, "questions"); await create(t, w, subject("youtube")); },
        async (t: T, w: Who) => { await write(t, w); await create(t, w, subject("support")); },
        async (t: T, w: Who) => { await write(t, w); vi.setSystemTime(Date.now() + 6 * 60_000); await create(t, w, subject("youtube")); },
        async (t: T, w: Who) => { await write(t, w); await create(t, w, subject("youtube")); const other = await create(t, w, subject("youtube")); await t.mutation(i.runs.remove, { ...w, uuid: other.uuid }); },
      ]) {
        const t = start(), ann = await ready(t);
        await known(t); await make(t, ann); await dayLater(t);
        expect((await t.run((c) => c.db.query("runs").collect())).filter((r) => r.status === "queued" && !r.deletedAt)).toEqual([]);
        expect(await refunds(t)).toEqual([]);
      }
    });
    test("versions share it: back once when none was played, and kept when one was", async () => {
      for (const played of [false, true]) {
        const t = start(), ann = await ready(t), before = await balance(t, ann);
        await known(t); await write(t, ann);
        const run = await create(t, ann, subject("youtube"), { other: { ...side(subject("youtube", "B")), relation: "versions" } });
        if (played) await patch(t, (await get(t, run.uuid))._id, { status: "finished", done: 5 });
        await dayLater(t);
        expect([await balance(t, ann), await refunds(t)]).toEqual(played ? [before - price, []] : [before, [price]]);
      }
    });
    test("a second such ending gives back what was paid since, and a third nothing", async () => {
      const t = start(), ann = await ready(t), before = await balance(t, ann);
      const run = await create(t, ann, subject("support")), id = (await get(t, run.uuid))._id;
      await spend(t, run.uuid, 3000); await patch(t, id, { done: 2 });
      await dayLater(t);
      expect([(await get(t, run.uuid)).status, await balance(t, ann)]).toEqual(["interrupted", before]);
      const again = async () => { await t.run(async (c) => { for (const x of await c.db.query("sessions").collect()) await c.db.patch(x._id, { expiresAt: Date.now() + 90 * 24 * HOURS }); }); await t.mutation(i.runs.control, { ...ann, uuid: run.uuid, command: "finish" }); expect((await get(t, run.uuid)).status).toBe("queued"); };
      await again(); await spend(t, run.uuid, 500); await dayLater(t);
      expect([await balance(t, ann), await refunds(t)]).toEqual([before, [3000, 500]]);
      expect((await get(t, run.uuid)).headline).toContain(BACK);
      await again(); await dayLater(t);
      expect([await balance(t, ann), await refunds(t)]).toEqual([before, [3000, 500]]);
      expect((await get(t, run.uuid)).headline).not.toContain(BACK);
      await t.mutation(i.credits.check, { team: ann.team, cursor: null, sum: 0, until: Date.now() });
      expect((await t.run((c) => c.db.query("audit").collect())).filter((a) => a.what.startsWith("The balance"))).toEqual([]);
    });
    test("nothing to a team that paid with its own key", async () => {
      const t = start(), ann = await ready(t), before = await balance(t, ann);
      await known(t);
      await t.run((c) => c.db.insert("usage", { team: ann.team, ref: "w", model, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 900, charge: 0, customKey: true, kind: "results", act: "w", at: Date.now() }));
      await t.run(async (c) => { const u = (await c.db.query("users").first())!; await c.db.patch((await c.db.query("usage").first())!._id, { by: u._id }); });
      vi.setSystemTime(Date.now() + 1000);
      const run = await create(t, ann, subject("youtube"));
      await spend(t, run.uuid, 400, true);
      await dayLater(t);
      expect([(await get(t, run.uuid)).status, await balance(t, ann), await refunds(t)]).toEqual(["failed", before, []]);
      expect((await get(t, run.uuid)).headline).not.toContain(BACK);
    });
  });
  test("a translated page goes only to a runner that says it can; an older one takes the next test", async () => {
    const t = start(), ann = await ready(t), page = await create(t, ann, german), other = await create(t, ann, site);
    expect((await claim(t, undefined))!.uuid).toBe(other.uuid);
    expect(await claim(t, OLD)).toBeNull();
    expect((await claim(t, [...OLD, "translated"]))!.uuid).toBe(page.uuid);
  });
  test("a polite test somebody starts, such as a retest of a watch's report, waits for a runner that asks robots.txt too", async () => {
    const t = start(), ann = await ready(t), polite = JSON.stringify({ status: "running", setup: { url: "https://larkfield.example", mode: "motivation", polite: true } }), run = await create(t, ann, polite);
    expect(await claim(t, OLD)).toBeNull();
    expect((await claim(t, [...OLD, "polite"]))!.uuid).toBe(run.uuid);
    await forget(t);
    expect(await message(create(t, ann, polite))).toBe(NOT_YET);
  });
});
