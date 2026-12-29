// Email tests in the cloud: the web server reads the team's own email files, a test may carry 10 own files and 20 fetched pictures,
// and a subject line can be compared in three versions.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { MOST_MEDIA_FILES } from "../convex/uploads";
import { b64url, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { fetchedFiles, ownFiles } from "../convex/runs";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" });
});
afterEach(() => { vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation", DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams"> };
const data = (e: { data?: unknown }) => { const d = e.data; return (typeof d === "string" ? JSON.parse(d) : d) as { code?: string; message?: string } | undefined; };
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => data(e)?.code ?? String(e));
const message = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => data(e)?.message ?? String(e));

async function join(t: T, email: string): Promise<Who> {
  await t.run(async (c) => { if (!(await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique())) await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email && /^\d{6}/.test(m.subject)).at(-1)!);
  const r = await t.action(i.auth.choose, { email, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: email, client: "web", device: "Test" });
  if (!r.ok) throw new Error(r.message);
  const { secret } = await t.mutation(i.auth.beginTotp, { token: r.token });
  await t.mutation(i.auth.confirmTotp, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: "Ann Lee" });
  const { createTeam } = await import("../convex/teams");
  await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique(); if (!u!.lastTeam) await c.db.patch(u!._id, { lastTeam: await createTeam(c, u!._id, "Ann’s team") }); });
  return { token: r.token, team: (await t.query(i.auth.me, { token: r.token })).team as Id<"teams"> };
}
async function viewerOf(t: T, by: Who, email: string): Promise<Who> {
  await t.mutation(i.teams.invite, { token: by.token, team: by.team, email, role: "viewer" });
  const p = await join(t, email), invite = (await t.query(i.auth.me, { token: p.token })).invites?.find((x) => x.role === "viewer");
  if (invite) await t.mutation(i.teams.answerInvite, { token: p.token, id: invite.id, accept: true });
  return { token: p.token, team: by.team };
}
async function credit(t: T, team: Id<"teams">) {
  const { post } = await import("../convex/credits");
  await t.run(async (c) => { await post(c, { team, ref: `t:${Math.random()}`, kind: "grant", amount: 50 * DOLLAR, note: "test" }); });
}
/** A stored file, sent with this content type ("" sends none). */
const put = (t: T, type = "") => t.run(async (c) => c.storage.store(new Blob([new Uint8Array(100)], type ? { type } : {})));
const upload = async (t: T, who: Who, name: string, mime: string, type = mime) =>
  t.mutation(i.assets.add, { ...who, file: await put(t, type), name, mime, size: 100 });
const mimeOf = (t: T, id: Id<"assets">) => t.run(async (c) => (await c.db.get(id))!.mime);

type File = { asset: Id<"assets">; source?: string };
const body = (type: string, files: File[] = [], title = "Spring sale") =>
  JSON.stringify({ setup: { subject: { type, title, files: files.map((f) => ({ name: "f", mime: f.source ? "image/png" : "message/rfc822", size: 100, ...f })), fields: {} } } });
const create = (t: T, who: Who, b: string, extra: Record<string, unknown> = {}) =>
  t.mutation(i.runs.create, { ...who, uuid: crypto.randomUUID(), body: b, host: "scene.climbos.invalid", visitors: 3, limit: 5 * DOLLAR, date: Date.now(), source: "web", place: "cloud", ...extra } as never);
const side = (b: string) => ({ uuid: crypto.randomUUID(), body: b, host: "scene.climbos.invalid" });

describe("email files", () => {
  test("an .eml, .html, .htm or .txt that arrives without a type, or as octet-stream, is kept by its name", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    expect(await mimeOf(t, await upload(t, ann, "spring.eml", "", ""))).toBe("message/rfc822");
    expect(await mimeOf(t, await upload(t, ann, "Spring.EML", "application/octet-stream"))).toBe("message/rfc822");
    expect(await mimeOf(t, await upload(t, ann, "spring.html", "application/octet-stream"))).toBe("text/html");
    expect(await mimeOf(t, await upload(t, ann, "spring.htm", "", ""))).toBe("text/html");
    expect(await mimeOf(t, await upload(t, ann, "spring.txt", "application/octet-stream"))).toBe("text/plain");
    // The stored file may say octet-stream while the page names the real type.
    expect(await mimeOf(t, await upload(t, ann, "spring.eml", "message/rfc822", "application/octet-stream"))).toBe("message/rfc822");
    // A name alone doesn't make any other file welcome.
    expect(await code(upload(t, ann, "spring.zip", "application/octet-stream"))).toBe("invalid");
    expect(await code(upload(t, ann, "spring.eml.zip", ""))).toBe("invalid");
    expect(await code(upload(t, ann, "spring.eml", "application/zip"))).toBe("invalid");
  });

  test("sources gives a member a link to the team's own email files and documents, and nothing for another team's file", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test");
    const eml = await upload(t, ann, "spring.eml", "message/rfc822"), html = await upload(t, ann, "spring.html", "text/html");
    const pdf = await upload(t, ann, "brief.pdf", "application/pdf"), theirs = await upload(t, bob, "theirs.eml", "message/rfc822"), deck = await upload(t, ann, "deck.pptx", PPTX), doc = await upload(t, ann, "offer.docx", DOCX), brief = await upload(t, bob, "brief.pdf", "application/pdf");
    const got = await t.query(i.assets.sources, { ...ann, ids: [eml, html, pdf, deck, doc, theirs, brief, "nonsense", eml] });
    expect(got.map((s) => [s.id, s.mime])).toEqual([[eml, "message/rfc822"], [html, "text/html"], [pdf, "application/pdf"], [deck, PPTX], [doc, DOCX]]);
    for (const s of got) expect(s.url).toMatch(/^https?:\/\//);
    expect(await code(t.query(i.assets.sources, { token: bob.token, team: ann.team, ids: [eml] }))).toBe("not_found");
  });

  test("sources also gives the team's own pictures and videos, whose sizes are read before a test starts", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), viewer = await viewerOf(t, ann, "v@x.test");
    const png = await upload(t, ann, "a.png", "image/png"), clip = await upload(t, ann, "a.mp4", "video/mp4"), notes = await upload(t, ann, "notes.txt", "text/plain"), theirs = await upload(t, bob, "b.png", "image/png");
    expect((await t.query(i.assets.sources, { ...ann, ids: [png, clip, notes, theirs] })).map((s) => [s.id, s.mime])).toEqual([[png, "image/png"], [clip, "video/mp4"]]);
    expect(await code(t.query(i.assets.sources, { ...viewer, ids: [png] }))).toBe("forbidden");
  });

  test("a viewer gets no email file", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), viewer = await viewerOf(t, ann, "v@x.test"), eml = await upload(t, ann, "spring.eml", "message/rfc822");
    expect(await code(t.query(i.assets.sources, { ...viewer, ids: [eml] }))).toBe("forbidden");
  });

  test("sources reads at most as many ids as an hour of film has files", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), ids: Id<"assets">[] = [];
    for (let n = 0; n <= MOST_MEDIA_FILES; n++) ids.push(await upload(t, ann, `e${n}.eml`, "message/rfc822"));
    expect(await t.query(i.assets.sources, { ...ann, ids })).toHaveLength(MOST_MEDIA_FILES);
  });

  test("the web server may call sources", async () => {
    const { web } = await import("../table");
    expect(web["assets.sources"]).toEqual(["query", i.assets.sources]);
  });
});

describe("document files", () => {
  const OFFICE = "Only a deck, proposal, one-pager or CV can use a PowerPoint or Word file.", ONE = "A document test takes one file.";
  test("a PowerPoint or Word file is kept, by its name when it came without a type; older and macro files are refused", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    expect(await mimeOf(t, await upload(t, ann, "deck.pptx", PPTX))).toBe(PPTX);
    expect(await mimeOf(t, await upload(t, ann, "Deck.PPTX", "application/octet-stream"))).toBe(PPTX);
    expect(await mimeOf(t, await upload(t, ann, "offer.docx", "", ""))).toBe(DOCX);
    expect(await mimeOf(t, await upload(t, ann, "offer.docx", DOCX, "application/octet-stream"))).toBe(DOCX);
    for (const name of ["deck.pptm", "offer.docm", "deck.ppt", "offer.doc", "deck.pptx.zip"]) for (const type of ["", "application/octet-stream"]) expect(await message(upload(t, ann, name, type))).toBe("climbOS can’t read that kind of file.");
    for (const type of ["application/vnd.ms-powerpoint", "application/msword", "application/vnd.ms-powerpoint.presentation.macroEnabled.12", "application/zip"]) expect(await code(upload(t, ann, "deck.pptx", type))).toBe("invalid");
  });
  test("a document test takes one file, and only a document test takes a PowerPoint or Word file", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    await credit(t, ann.team);
    const pdf = { asset: await upload(t, ann, "a.pdf", "application/pdf") }, deck = { asset: await upload(t, ann, "a.pptx", PPTX) }, doc = { asset: await upload(t, ann, "a.docx", DOCX) };
    for (const type of ["deck", "proposal", "onePager"]) {
      expect(await message(create(t, ann, body(type, [pdf, deck])))).toBe(ONE);
      expect(await message(create(t, ann, body(type, [pdf, pdf])))).toBe(ONE);
      expect(await create(t, ann, body(type, [type === "deck" ? deck : doc]))).toMatchObject({ status: "queued", subject: type });
    }
    expect(await message(create(t, ann, body("proposal")))).toBe("ok"); // pasted text
    // What a file is comes from its upload: the test here calls it an email.
    for (const type of ["page", "newsletter", "pressRelease", "jobPost", "socialPost"]) for (const f of [deck, doc]) expect(await message(create(t, ann, body(type, [f])))).toBe(OFFICE);
    expect(await message(create(t, ann, body("page", [pdf])))).toBe("ok");
  });
  test("the new types wait for a runner that says it plays them", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), types = ["deck", "proposal", "onePager", "pressRelease", "jobPost"];
    await credit(t, ann.team);
    for (const type of types) {
      await create(t, ann, body(type));
      expect(await t.mutation(i.runs.claim, {})).toBeNull();
      expect(await t.mutation(i.runs.claim, { kinds: ["website", "page", "newsletter", "coldEmail", "searchAd", "socialAd", "socialPost", "banner", "profile", "prototype", "panel"] })).toBeNull();
      const got = await t.mutation(i.runs.claim, { kinds: ["website", type] });
      expect(got?.subject).toBe(type);
      await t.mutation(i.runs.save, { uuid: got!.uuid, by: { lease: got!.lease }, visits: [], status: "finished", score: 70 });
    }
  });
});

describe("own and fetched files", () => {
  test("own files are those without a source; fetched ones have one", () => {
    const b = body("newsletter", [{ asset: "a1" as never }, { asset: "a2" as never }, { asset: "a1" as never }, { asset: "p1" as never, source: "https://img.test/1.png" }]);
    expect(ownFiles(b)).toEqual(["a1", "a2"]);
    expect(fetchedFiles(b)).toEqual(["p1"]);
    expect(ownFiles("not json")).toEqual([]);
  });

  test("a newsletter with 10 own files and 20 fetched pictures starts; 11 own or 21 fetched are refused", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), own: Id<"assets">[] = [], fetched: Id<"assets">[] = [];
    for (let n = 0; n < 11; n++) own.push(await upload(t, ann, `e${n}.eml`, "message/rfc822"));
    for (let n = 0; n < 21; n++) fetched.push(await upload(t, ann, `p${n}.png`, "image/png"));
    await credit(t, ann.team);
    const files = (o: number, f: number): File[] => [...own.slice(0, o).map((asset) => ({ asset })), ...fetched.slice(0, f).map((asset, n) => ({ asset, source: `https://img.test/${n}.png` }))];
    expect(await message(create(t, ann, body("newsletter", files(11, 0))))).toBe("A test can have at most 10 files.");
    expect(await message(create(t, ann, body("newsletter", files(10, 21))))).toBe("A test can have at most 20 pictures from the email.");
    const run = await create(t, ann, body("newsletter", files(10, 20)));
    expect(run).toMatchObject({ status: "queued", subject: "newsletter" });
    // Every file joins the test, and the runner may read a fetched picture.
    const linked = await t.run(async (c) => (await c.db.query("runAssets").collect()).length);
    expect(linked).toBe(30);
    const claimed = await t.mutation(i.runs.claim, {});
    expect(typeof (await t.query(i.runs.asset, { uuid: run.uuid, lease: claimed!.lease, asset: fetched[19]! }))).toBe("string");
  });
  test("a fetched file must be a picture of 2 MB at most, so own files can't pass as fetched ones", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    await credit(t, ann.team);
    const pdf = await upload(t, ann, "brief.pdf", "application/pdf");
    const big = await t.mutation(i.assets.add, { ...ann, file: await t.run(async (c) => c.storage.store(new Blob([new Uint8Array(2 * 1024 * 1024 + 1)], { type: "image/png" }))), name: "big.png", mime: "image/png", size: 2 * 1024 * 1024 + 1 });
    const ok = await upload(t, ann, "hero.webp", "image/webp");
    const picture = "Pictures from an email must be PNG, JPEG, GIF or WebP, 2 MB at most.";
    expect(await message(create(t, ann, body("newsletter", [{ asset: pdf, source: "https://img.test/a.png" }])))).toBe(picture);
    expect(await message(create(t, ann, body("newsletter", [{ asset: big, source: "https://img.test/b.png" }])))).toBe(picture);
    expect(await code(create(t, ann, body("newsletter", [{ asset: ok, source: "https://img.test/c.webp" }])))).toBe("ok");
  });
});

describe("files a kind of test has no place for", () => {
  const NONE = "This kind of test can’t show an uploaded picture.";
  test("an uploaded picture is refused where nothing shows it, whatever the test calls it, and stays allowed where it is shown", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    await t.mutation(i.runs.claim, { kinds: ["website", "aiAnswer", "brandVoice", "support", "productEmail", "appListing", "youtube"] });
    await credit(t, ann.team);
    const picture = await upload(t, ann, "a.png", "image/png"), eml = await upload(t, ann, "a.eml", "message/rfc822");
    for (const type of ["searchAd", "jobPost", "aiAnswer", "brandVoice", "support", "newsletter", "coldEmail", "pressRelease", "productEmail"]) expect([type, await message(create(t, ann, body(type, [{ asset: picture, mime: "message/rfc822" } as never])))]).toEqual([type, NONE]);
    expect(await message(create(t, ann, body("newsletter", [{ asset: eml }, { asset: picture }])))).toBe(NONE);
    // Both its own file and one with a source: the first is refused.
    expect(await message(create(t, ann, body("newsletter", [{ asset: picture, source: "https://img.test/a.png" }, { asset: picture }])))).toBe(NONE);
    for (const type of ["page", "socialAd", "socialPost", "banner", "profile", "prototype", "deck", "proposal", "onePager", "appListing", "youtube"]) expect([type, await message(create(t, ann, body(type, [{ asset: picture }])))]).toEqual([type, "ok"]);
    expect(await message(create(t, ann, body("newsletter", [{ asset: eml }, { asset: picture, source: "https://img.test/a.png" }])))).toBe("ok");
  });
  test("every version of an email is the same type of file", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), DIFFER = "Each version must be the same type of file.";
    await credit(t, ann.team);
    const eml = { asset: await upload(t, ann, "a.eml", "message/rfc822") }, html = { asset: await upload(t, ann, "a.html", "text/html") }, picture = { asset: await upload(t, ann, "a.png", "image/png"), source: "https://img.test/a.png" };
    const versions = (...of: File[][]) => create(t, ann, body("newsletter", of[0]), { other: { ...side(body("newsletter", of[1])), relation: "versions" }, ...(of[2] ? { more: [side(body("newsletter", of[2]))] } : {}) });
    expect(await message(versions([eml], [html]))).toBe(DIFFER);
    expect(await message(versions([eml], [eml], [html]))).toBe(DIFFER);
    expect(await message(versions([], [eml]))).toBe(DIFFER);
    expect(await message(versions([eml, picture], [eml, picture], [eml]))).toBe("ok");
    expect(await message(versions([], []))).toBe("ok");
  });
  test("another team’s file named as a fetched picture is never linked, read or kept", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test");
    await credit(t, ann.team);
    const theirs = await upload(t, bob, "secret.png", "image/png"), run = await create(t, ann, body("newsletter", [{ asset: theirs, source: "https://img.test/a.png" }]));
    expect(await t.run(async (c) => (await c.db.query("runAssets").collect()).length)).toBe(0);
    const got = await t.mutation(i.runs.claim, {});
    expect(got!.uuid).toBe(run.uuid);
    expect(await t.query(i.runs.asset, { uuid: run.uuid, lease: got!.lease, asset: theirs })).toBeNull();
    // Erasing Ann's test leaves Bob's file, and the clean-up still sees it as one no test of Bob's uses.
    const { eraseRun } = await import("../convex/teams");
    await t.run(async (c) => { await eraseRun(c, (await c.db.query("runs").first())!); });
    expect(await t.run(async (c) => c.db.get(theirs))).toMatchObject({ team: bob.team, linked: false });
  });
});

describe("three-side subject comparisons", () => {
  const sides = (t: T, pair: string) => t.run(async (c) => (await c.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", pair)).take(10)).map((r) => [r.side ?? null, r.relation ?? null, r.subject ?? null]).sort());

  test("three newsletter versions start together as sides 0, 1 and 2", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    await credit(t, ann.team);
    const run = await create(t, ann, body("newsletter", [], "A"), { other: { ...side(body("newsletter", [], "B")), relation: "versions" }, more: [side(body("newsletter", [], "C"))] });
    expect(await sides(t, run.uuid)).toEqual([[0, "versions", "newsletter"], [1, "versions", "newsletter"], [2, "versions", "newsletter"]]);
    expect((await t.query(i.runs.pair, { ...ann, pair: run.uuid })).map((r) => r.title)).toEqual(["A", "B", "C"]);
  });

  test("cold email versions also take three sides", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    await credit(t, ann.team);
    const run = await create(t, ann, body("coldEmail"), { other: { ...side(body("coldEmail")), relation: "versions" }, more: [side(body("coldEmail"))] });
    expect((await sides(t, run.uuid)).map((s) => s[0])).toEqual([0, 1, 2]);
  });

  test("a press release is an email too: three subject lines, and pictures fetched from it, but never beside a cold email", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    await credit(t, ann.team);
    const picture = await upload(t, ann, "logo.png", "image/png");
    expect(await message(create(t, ann, body("pressRelease", [{ asset: picture, source: "https://img.test/a.png" }])))).toBe("ok");
    expect(await message(create(t, ann, body("deck", [{ asset: picture, source: "https://img.test/a.png" }])))).toBe("Only an email test can use pictures fetched from an email.");
    const run = await create(t, ann, body("pressRelease"), { other: { ...side(body("pressRelease")), relation: "versions" }, more: [side(body("pressRelease"))] });
    expect(await sides(t, run.uuid)).toEqual([[0, "versions", "pressRelease"], [1, "versions", "pressRelease"], [2, "versions", "pressRelease"]]);
    expect(await message(create(t, ann, body("pressRelease"), { other: { ...side(body("coldEmail")), relation: "versions" } }))).toBe("Each version must be the same kind of test.");
  });
  test("websites, mixed types and a fourth version are refused with the old message", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), site = JSON.stringify({ setup: { url: "https://shop.com/" } });
    await credit(t, ann.team);
    const old = "Compare with up to three competitors.";
    const three = (a: string, b: string, c: string[]) => create(t, ann, a, { host: "shop.com", other: { ...side(b), host: "shop.com", relation: "versions" }, more: c.map((m) => ({ ...side(m), host: "shop.com" })) });
    expect(await message(three(site, site, [site]))).toBe(old);
    expect(await message(three(body("newsletter"), body("newsletter"), [site]))).toBe(old);
    expect(await message(three(site, body("newsletter"), [body("newsletter")]))).toBe(old);
    expect(await message(three(body("page"), body("page"), [body("page")]))).toBe(old);
    expect(await message(three(body("newsletter"), body("newsletter"), [body("newsletter"), body("newsletter")]))).toBe(old);
    expect(await t.run(async (c) => (await c.db.query("runs").collect()).length)).toBe(0);
  });

  test("every version must be the same kind of email as the first", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    await credit(t, ann.team);
    const old = "Compare with up to three competitors.";
    const three = (a: string, b: string, c: string) => create(t, ann, body(a), { other: { ...side(body(b)), relation: "versions" }, more: [side(body(c))] });
    expect(await message(three("newsletter", "newsletter", "coldEmail"))).toBe(old);
    expect(await message(three("coldEmail", "newsletter", "newsletter"))).toBe(old);
    expect(await t.run(async (c) => (await c.db.query("runs").collect()).length)).toBe(0);
  });

  test("two versions of an email must be the same kind of email too", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), site = JSON.stringify({ setup: { url: "https://shop.com/" } });
    await credit(t, ann.team);
    const two = (a: string, b: string) => create(t, ann, a, { other: { ...side(b), relation: "versions" } });
    const mixed = "Each version must be the same kind of test.";
    expect(await message(two(body("newsletter"), body("coldEmail")))).toBe(mixed);
    expect(await message(two(body("coldEmail"), body("newsletter")))).toBe(mixed);
    expect(await message(two(body("newsletter"), site))).toBe(mixed);
    expect(await message(two(site, body("newsletter")))).toBe(mixed);
    expect(await t.run(async (c) => (await c.db.query("runs").collect()).length)).toBe(0);
    const run = await two(body("newsletter", [], "A"), body("newsletter", [], "B"));
    expect((await t.query(i.runs.pair, { ...ann, pair: run.uuid })).map((r) => r.title)).toEqual(["A", "B"]);
  });

  test("writing subject lines shows as its own line in Spending", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), now = Date.now();
    await credit(t, ann.team);
    const act = { id: "act-rewrite", label: "Wrote subject lines", kind: "rewrite" }, usage = { input: 2000, output: 500, cacheRead: 0, cacheWrite: 0 };
    expect((await t.mutation(i.credits.reserve, { by: { ...ann, act }, run: null, ref: "w1", model: "claude-haiku-5-5", estimate: 1000, pastLimit: false })).ok).toBe(true);
    await t.mutation(i.credits.settle, { ref: "w1", model: "claude-haiku-5-5", usage });
    const lines = (await t.query(i.spending.list, { ...ann, from: now - 1000, to: now + 1000 })).lines;
    expect(lines.find((l) => l.id === "act-rewrite")).toMatchObject({ kind: "rewrite", label: "Wrote subject lines", calls: 1 });
  });

  test("writing a results page shows as its own line in Spending", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), now = Date.now();
    await credit(t, ann.team);
    const act = { id: "act-results", label: "Wrote a results page", kind: "results" }, usage = { input: 1000, output: 1500, cacheRead: 0, cacheWrite: 0 };
    expect((await t.mutation(i.credits.reserve, { by: { ...ann, act }, run: null, ref: "r1", model: "claude-haiku-5-5", estimate: 1000, pastLimit: false })).ok).toBe(true);
    await t.mutation(i.credits.settle, { ref: "r1", model: "claude-haiku-5-5", usage });
    const lines = (await t.query(i.spending.list, { ...ann, from: now - 1000, to: now + 1000 })).lines;
    expect(lines.find((l) => l.id === "act-results")).toMatchObject({ kind: "results", label: "Wrote a results page", calls: 1 });
  });

  test("two website versions and four competitors still work as before", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), site = (h: string) => JSON.stringify({ setup: { url: `https://${h}/` } });
    await credit(t, ann.team);
    const two = await create(t, ann, site("shop.com"), { host: "shop.com", other: { uuid: crypto.randomUUID(), body: site("shop.com"), host: "shop.com", relation: "versions" } });
    expect((await sides(t, two.uuid)).map((s) => s[0])).toEqual([0, 1]);
    const four = await create(t, ann, site("a.com"), { host: "a.com", other: { uuid: crypto.randomUUID(), body: site("b.com"), host: "b.com", relation: "competitor" }, more: [{ uuid: crypto.randomUUID(), body: site("c.com"), host: "c.com" }, { uuid: crypto.randomUUID(), body: site("d.com"), host: "d.com" }] });
    expect((await sides(t, four.uuid)).map((s) => s[0])).toEqual([0, 1, 2, 3]);
  });
});
