// Uploaded files in the cloud: who may add them, what is refused, how the runner reads them, and the daily clean-up.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, sha256, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" });
});
afterEach(() => { vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = e.data; return (typeof d === "string" ? JSON.parse(d) : d)?.code ?? String(e); });

async function join(t: T, email: string) {
  await t.run(async (c) => { if (!(await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique())) await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email && /^\d{6}/.test(m.subject)).at(-1)!);
  const r = await t.action(i.auth.choose, { email, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: email, client: "web", device: "Test" });
  if (!r.ok) throw new Error(r.message);
  const { secret } = await t.mutation(i.auth.beginTotp, { token: r.token });
  await t.mutation(i.auth.confirmTotp, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: "Ann Lee" });
  const { createTeam } = await import("./open");
  await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique(); if (!u!.lastTeam) await c.db.patch(u!._id, { lastTeam: await createTeam(c, u!._id, "Ann’s team") }); });
  return { token: r.token, team: (await t.query(i.auth.me, { token: r.token })).team as Id<"teams"> };
}
async function add(t: T, by: { token: string; team: Id<"teams"> }, email: string, role: "member" | "viewer") {
  await t.mutation(i.teams.invite, { token: by.token, team: by.team, email, role });
  const p = await join(t, email), invite = (await t.query(i.auth.me, { token: p.token })).invites?.find((x) => x.role === role);
  if (invite) await t.mutation(i.teams.answerInvite, { token: p.token, id: invite.id, accept: true });
  return { token: p.token, team: by.team };
}
async function credit(t: T, team: Id<"teams">) {
  const { post } = await import("../convex/credits");
  await t.run(async (c) => { await post(c, { team, ref: `t:${Math.random()}`, kind: "grant", amount: 50 * DOLLAR, note: "test" }); });
}
const put = (t: T, size = 100) => t.run(async (c) => c.storage.store(new Blob([new Uint8Array(size)])));
const upload = async (t: T, who: { token: string; team: Id<"teams"> }, over: Partial<{ mime: string; size: number; name: string }> = {}) =>
  t.mutation(i.assets.add, { ...who, file: await put(t), name: "brief.pdf", mime: "application/pdf", size: 100, ...over });

const links = (t: T, asset: Id<"assets">) => t.run(async (c) => (await c.db.query("runAssets").withIndex("by_asset", (q) => q.eq("asset", asset)).take(50)).length);
const bodyWith = (...assets: Id<"assets">[]) => JSON.stringify({ setup: { subject: { type: "page", title: "Brief", files: assets.map((asset) => ({ name: "f.pdf", mime: "application/pdf", size: 100, asset })), fields: {} } } });
const create = (t: T, who: { token: string; team: Id<"teams"> }, body: string, extra: Record<string, unknown> = {}) =>
  t.mutation(i.runs.create, { ...who, uuid: crypto.randomUUID(), body, host: "scene.climbos.invalid", visitors: 3, limit: 5 * DOLLAR, date: Date.now(), source: "web", place: "cloud", ...extra } as never);

describe("assets", () => {
  test("info names only the team's own uploads", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), mine = await upload(t, ann), theirs = await upload(t, bob);
    expect(await t.query(i.assets.info, { ...ann, ids: [mine, theirs, "nonsense"] })).toEqual([{ id: mine, name: "brief.pdf", mime: "application/pdf", size: 100 }]);
    expect(await code(t.query(i.assets.info, { token: bob.token, team: ann.team, ids: [mine] }))).toBe("not_found");
  });
  test("a member uploads; a viewer is refused", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), viewer = await add(t, ann, "v@x.test", "viewer");
    expect(typeof (await t.mutation(i.assets.uploadUrl, ann))).toBe("string");
    expect(await code(t.mutation(i.assets.uploadUrl, viewer))).toBe("forbidden");
    const id = await upload(t, ann);
    expect((await t.run(async (c) => c.db.get(id)))?.name).toBe("brief.pdf");
    expect(await code(upload(t, viewer))).toBe("forbidden");
  });

  test("26 MB and unknown types are refused", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    expect(await code(upload(t, ann, { size: 26 * 1024 * 1024 }))).toBe("too_big");
    expect(await code(upload(t, ann, { mime: "application/zip" }))).toBe("invalid");
    expect(await t.run(async (c) => (await c.db.query("assets").collect()).length)).toBe(0);
    expect(await code(upload(t, ann, { size: 25 * 1024 * 1024, mime: "image/png" }))).toBe("ok");
  });

  async function started(t: T, who: { token: string; team: Id<"teams"> }, asset: Id<"assets">) {
    await credit(t, who.team);
    const setup = { subject: { type: "page", title: "Brief", files: [{ name: "brief.pdf", mime: "application/pdf", size: 100, asset }], fields: {} } };
    const id = crypto.randomUUID();
    await t.mutation(i.runs.create, { ...who, uuid: id, body: JSON.stringify({ setup }), host: "scene.climbos.invalid", visitors: 3, limit: 5 * DOLLAR, date: Date.now(), source: "web", place: "cloud" });
    const claimed = await t.mutation(i.runs.claim, {});
    return { id, lease: claimed!.lease };
  }

  test("create stores the subject and links the files; runs.asset reads them under the lease", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), asset = await upload(t, ann), other = await upload(t, ann);
    const { id, lease } = await started(t, ann, asset);
    expect((await t.run(async (c) => c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", id)).unique()))?.subject).toBe("page");
    expect(await links(t, asset)).toBe(1);
    expect(await links(t, other)).toBe(0);
    expect(typeof (await t.query(i.runs.asset, { uuid: id, lease, asset }))).toBe("string");
    expect(await t.query(i.runs.asset, { uuid: id, lease, asset: other })).toBeNull(); // not named by this test
    expect(await code(t.query(i.runs.asset, { uuid: id, lease: "wrong", asset }))).toBe("lost_lease");
  });

  test("lists name a subject test by its type and title; a website test has neither", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    await credit(t, ann.team);
    await create(t, ann, bodyWith(), { host: "shop.com" });
    await create(t, ann, JSON.stringify({ setup: { url: "https://shop.com/" } }), { host: "shop.com", date: Date.now() - 1000 });
    expect((await t.query(i.runs.list, ann)).map((r) => [r.subject, r.title])).toEqual([["page", "Brief"], [null, null]]);
    expect((await t.query(i.projects.tests, { ...ann, host: "shop.com" })).tests.map((r) => [r.subject, r.title])).toEqual([["page", "Brief"], [null, null]]);
    expect((await t.query(i.projects.list, ann))[0]!.latest).toMatchObject({ subject: "page", title: "Brief" });
  });

  test("an asset from another team is null", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), theirs = await upload(t, bob);
    const { id, lease } = await started(t, ann, theirs);
    expect(await t.query(i.runs.asset, { uuid: id, lease, asset: theirs })).toBeNull();
    expect(await links(t, theirs)).toBe(0);
  });

  test("the daily clean-up removes an old unlinked upload and keeps a linked one", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), lonely = await upload(t, ann), linked = await upload(t, ann), unlinkedToday = await upload(t, ann);
    await started(t, ann, linked);
    vi.setSystemTime(Date.now() + 25 * 3600_000);
    const later = await upload(t, ann);
    await t.mutation(i.assets.sweep, {});
    const left = await t.run(async (c) => (await c.db.query("assets").collect()).map((a) => a._id));
    expect(left).toContain(linked); expect(left).toContain(later);
    expect(left).not.toContain(lonely); expect(left).not.toContain(unlinkedToday);
  });

  test("erasing a test removes the file nothing else uses, and keeps a shared one", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), solo = await upload(t, ann), shared = await upload(t, ann);
    await credit(t, ann.team);
    const a = await create(t, ann, bodyWith(solo, shared)), b = await create(t, ann, bodyWith(shared));
    const { eraseRun } = await import("../convex/teams");
    const erase = (uuid: string) => t.run(async (c) => eraseRun(c, (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!));
    const file = (await t.run(async (c) => c.db.get(solo)))!.file;
    await erase(a.uuid);
    expect(await t.run(async (c) => c.db.get(solo))).toBeNull();
    expect(await t.run(async (c) => c.db.system.get(file))).toBeNull();
    expect(await t.run(async (c) => c.db.get(shared))).not.toBeNull();
    expect(await links(t, shared)).toBe(1);
    await erase(b.uuid);
    expect(await t.run(async (c) => c.db.get(shared))).toBeNull();
  });

  test("a comparison links the files of every side", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), one = await upload(t, ann), two = await upload(t, ann), three = await upload(t, ann);
    await credit(t, ann.team);
    await create(t, ann, bodyWith(one), { other: { uuid: crypto.randomUUID(), body: bodyWith(two), host: "scene.climbos.invalid", relation: "competitor" }, more: [{ uuid: crypto.randomUUID(), body: bodyWith(three), host: "scene.climbos.invalid" }] });
    for (const a of [one, two, three]) expect(await links(t, a)).toBe(1);
  });

  test("only a social ad or post shows a video, and only one: by what was uploaded, not by what the test says", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bo = await join(t, "bo@x.test");
    await credit(t, ann.team);
    const clip = (over = {}) => upload(t, ann, { name: "clip.mp4", mime: "video/mp4", ...over });
    const a = await clip(), b = await clip({ name: "clip.mov", mime: "video/quicktime" }), pdf = await upload(t, ann);
    const as = (type: string, ...assets: Id<"assets">[]) => create(t, ann, bodyWith(...assets).replace('"type":"page"', `"type":"${type}"`));
    const said = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => (typeof e.data === "string" ? JSON.parse(e.data) : e.data).message);
    for (const type of ["page", "banner", "profile", "newsletter"]) expect(await said(as(type, pdf, a))).toBe("Only a social ad, a social post or a video test can show a video.");
    for (const type of ["socialAd", "socialPost"]) {
      expect(await said(as(type, a, b))).toBe("A test can show one video.");
      expect(await said(as(type, a, a))).toBe("A test can show one video.");
      expect(await said(as(type, a))).toBe("ok");
    }
    // Another side of a comparison is held to the same.
    expect(await said(create(t, ann, bodyWith(pdf), { other: { uuid: crypto.randomUUID(), body: bodyWith(b), host: "x.example", relation: "versions" } }))).toBe("Only a social ad, a social post or a video test can show a video.");
    // Another team's file is no file of this test: the runner never gets it.
    expect(await said(as("page", await upload(t, bo, { name: "clip.mp4", mime: "video/mp4" })))).toBe("ok");
  });
  test("a video with no real type is known by its name", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), mime = async (name: string) => { const id = await upload(t, ann, { name, mime: "application/octet-stream" }); return await t.run(async (c) => (await c.db.get(id))!.mime); };
    expect([await mime("Clip.MP4"), await mime("clip.mov")]).toEqual(["video/mp4", "video/quicktime"]);
    expect(await code(mime("clip.mkv"))).toBe("invalid");
  });
  test("a test with 11 files is refused", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), ids: Id<"assets">[] = [];
    for (let n = 0; n < 11; n++) ids.push(await upload(t, ann));
    await credit(t, ann.team);
    expect(await code(create(t, ann, bodyWith(...ids.slice(0, 10), ids[0]!, ids[1]!)))).toBe("ok"); // the same file twice counts once
    expect(await code(create(t, ann, bodyWith(...ids)))).toBe("invalid");
    expect(await code(create(t, ann, bodyWith(...ids.slice(0, 10))))).toBe("ok");
  });

  test("600 old linked uploads do not hide an old unlinked one", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    const file = await put(t), old = Date.now() - 30 * 3600_000;
    const lonely = await t.run(async (c) => {
      for (let n = 0; n < 600; n++) await c.db.insert("assets", { team: ann.team, file, name: "a", mime: "text/plain", size: 1, by: (await c.db.query("users").first())!._id, at: old - 1000 + n, linked: true });
      return await c.db.insert("assets", { team: ann.team, file, name: "b", mime: "text/plain", size: 1, by: (await c.db.query("users").first())!._id, at: old, linked: false });
    });
    await t.mutation(i.assets.sweep, {});
    expect(await t.run(async (c) => c.db.get(lonely))).toBeNull();
    expect(await t.run(async (c) => (await c.db.query("assets").collect()).length)).toBe(600);
  });
});

/** An API key of the team with these permissions, the way keys.create stores one. */
async function apiKey(t: T, team: Id<"teams">, scopes: ("runs:read" | "runs:write")[]) {
  const key = `cos_${crypto.randomUUID()}`, hash = await sha256(key);
  await t.run(async (c) => { const owner = (await c.db.get(team))!.owner; await c.db.insert("apiKeys", { team, name: "k", hash, tail: key.slice(-4), scopes, by: owner, createdAt: Date.now() }); });
  return key;
}

describe("assets from an API key or a connected app", () => {
  test("a key that may start tests uploads a file and names it, for its own team only", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), key = await apiKey(t, ann.team, ["runs:read", "runs:write"]);
    expect(typeof (await t.mutation(i.assets.uploadUrl, { token: key, team: ann.team }))).toBe("string");
    const id = await t.mutation(i.assets.add, { token: key, team: ann.team, file: await put(t), name: "flyer.pdf", mime: "application/pdf", size: 100 });
    expect(await t.query(i.assets.info, { token: key, team: ann.team, ids: [id] })).toEqual([{ id, name: "flyer.pdf", mime: "application/pdf", size: 100 }]);
    // Kept as the team owner's upload, so it can be cleaned up and joined to the test like any other.
    expect((await t.run(async (c) => c.db.get(id)))!.by).toBe(await t.run(async (c) => (await c.db.get(ann.team))!.owner));
    expect(await code(t.mutation(i.assets.uploadUrl, { token: key, team: bob.team }))).toBe("not_found");
    expect(await code(t.query(i.assets.info, { token: key, team: bob.team, ids: [id] }))).toBe("not_found");
  });
  test("a key starts a Page test from a PDF link: the web server's calls, in order", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), key = await apiKey(t, ann.team, ["runs:read", "runs:write"]);
    await credit(t, ann.team);
    // The web server fetched the PDF once; now it finds the key's team, keeps the file, names it and starts the test.
    const { team } = await t.query(i.models.ofTeam, { token: key, team: null });
    expect(typeof (await t.mutation(i.assets.uploadUrl, { token: key, team }))).toBe("string");
    const asset = await t.mutation(i.assets.add, { token: key, team, file: await put(t), name: "brief.pdf", mime: "application/pdf", size: 100 });
    expect(await t.query(i.assets.info, { token: key, team, ids: [asset] })).toHaveLength(1);
    const run = await create(t, { token: key, team }, bodyWith(asset), { source: "api" });
    expect(run).toMatchObject({ status: "queued", subject: "page" });
    expect(await links(t, asset)).toBe(1);
  });
  test("a test's size is counted in bytes, so a long text in Chinese or Japanese can't pass Convex's 1 MB", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    await credit(t, ann.team);
    const wide = (chars: number) => JSON.stringify({ setup: { subject: { type: "page", title: "Brief", text: "漢".repeat(chars), files: [], fields: {} } } });
    expect(await code(create(t, ann, wide(250_000)))).toBe("invalid");
    const run = await create(t, ann, wide(100_000));
    const claimed = (await t.mutation(i.runs.claim, {}))!;
    expect(claimed.uuid).toBe(run.uuid);
    expect(await code(t.mutation(i.runs.save, { uuid: run.uuid, by: { lease: claimed.lease }, visits: [], body: wide(250_000) }))).toBe("invalid");
    expect(await code(t.mutation(i.runs.save, { uuid: run.uuid, by: { lease: claimed.lease }, visits: [{ visit: "V01", body: "漢".repeat(250_000) }] }))).toBe("invalid");
    expect(await code(t.mutation(i.runs.save, { uuid: run.uuid, by: { lease: claimed.lease }, visits: [], body: wide(100_000) }))).toBe("ok");
  });
  test("a read-only key and a viewer's connected app are refused", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), viewer = await add(t, ann, "v@x.test", "viewer"), reader = await apiKey(t, ann.team, ["runs:read"]);
    expect(await code(t.mutation(i.assets.uploadUrl, { token: reader, team: ann.team }))).toBe("forbidden");
    expect(await code(t.mutation(i.assets.add, { token: reader, team: ann.team, file: await put(t), name: "a.pdf", mime: "application/pdf", size: 100 }))).toBe("forbidden");
    const app = "cos_at_viewer-app", user = await t.run(async (c) => (await c.db.query("users").withIndex("by_email", (q) => q.eq("email", "v@x.test")).unique())!._id);
    await t.run(async (c) => { await c.db.insert("oauthGrants", { kind: "access", hash: await sha256(app), client: "c1", user, team: ann.team, scopes: ["runs:read", "runs:write"], family: "f1", createdAt: Date.now(), expiresAt: Date.now() + 3_600_000 }); });
    expect(await code(t.mutation(i.assets.uploadUrl, { token: app, team: ann.team }))).toBe("forbidden");
    expect(await code(t.mutation(i.assets.uploadUrl, viewer))).toBe("forbidden");
  });
});

describe("visitors from your customers", () => {
  const notes = (t: T, who: { token: string; team: Id<"teams"> }, over: Partial<{ mime: string; name: string }> = {}) => upload(t, who, { name: "reviews.csv", mime: "text/csv", ...over });
  test("a CSV of customer notes can be uploaded", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    expect(await code(notes(t, ann))).toBe("ok");
  });
  test("the web server reads only the caller's own unused notes, and only text, CSV or PDF", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), max = await add(t, ann, "max@x.test", "member"), bob = await join(t, "bob@x.test");
    const csv = await notes(t, ann), pdf = await notes(t, ann, { name: "calls.pdf", mime: "application/pdf" }), png = await notes(t, ann, { name: "a.png", mime: "image/png" });
    const maxs = await notes(t, max), bobs = await notes(t, bob), used = await notes(t, ann);
    await t.run(async (c) => { await c.db.patch(used, { linked: true }); });
    const read = await t.query(i.assets.evidence, { ...ann, ids: [csv, pdf, png, maxs, bobs, used, "nonsense"] });
    expect(read.map((r) => [r.id, r.name, r.mime])).toEqual([[csv, "reviews.csv", "text/csv"], [pdf, "calls.pdf", "application/pdf"]]);
    expect(read.every((r) => typeof r.url === "string" && r.url.length > 0)).toBe(true);
    const viewer = await add(t, ann, "v@x.test", "viewer");
    expect(await code(t.query(i.assets.evidence, { ...viewer, ids: [csv] }))).toBe("forbidden");
  });
  test("notes are deleted right after use; others' files and files a test uses stay", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), max = await add(t, ann, "max@x.test", "member");
    const csv = await notes(t, ann), maxs = await notes(t, max), used = await notes(t, ann);
    await t.run(async (c) => { await c.db.patch(used, { linked: true }); });
    const files = await t.run(async (c) => (await c.db.get(csv))!.file);
    const picture = await notes(t, ann, { name: "a.png", mime: "image/png" });
    expect(await t.mutation(i.assets.drop, { ...ann, ids: [csv, maxs, used, picture, "nonsense"] })).toBe(1);
    expect(await t.run(async (c) => (await c.db.get(picture)) !== null)).toBe(true); // a test's picture isn't notes
    expect(await t.run(async (c) => [await c.db.get(csv), await c.db.system.get(files)])).toEqual([null, null]);
    expect(await t.run(async (c) => [(await c.db.get(maxs)) !== null, (await c.db.get(used)) !== null])).toEqual([true, true]);
  });
  test("a group keeps one line on what it was based on, and forgets it when deleted", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    const line = "From your customers: pasted notes and 2 files, about 3,100 words.";
    await t.mutation(i.runs.saveSet, { ...ann, id: "g1", name: "Shoppers", about: "Online shoppers", people: "[]", count: 0, basedOn: line });
    expect((await t.query(i.runs.sets, ann)).find((s) => s.id === "g1")).toMatchObject({ basedOn: line });
    // A later save without it keeps it.
    await t.mutation(i.runs.saveSet, { ...ann, id: "g1", name: "Shoppers again", people: "[]", count: 0 });
    expect((await t.query(i.runs.sets, ann)).find((s) => s.id === "g1")).toMatchObject({ basedOn: line });
    expect(await code(t.mutation(i.runs.saveSet, { ...ann, id: "g2", name: "X", people: "[]", count: 0, basedOn: "x".repeat(201) }))).toBe("invalid");
    expect(await code(t.mutation(i.runs.saveSet, { ...ann, id: "g2", name: "X", people: "[]", count: 0, basedOn: "one\ntwo" }))).toBe("invalid");
    await t.mutation(i.runs.saveSet, { ...ann, id: "g1", name: "Shoppers", people: null, count: 0 });
    await t.mutation(i.runs.saveSet, { ...ann, id: "g1", name: "Shoppers", people: "[]", count: 0 });
    expect((await t.query(i.runs.sets, ann)).find((s) => s.id === "g1")?.basedOn).toBe("");
  });
});

describe("files left behind", () => {
  const WEEK = 7 * 24 * 3600_000, there = (t: T, id: Id<"_storage">) => t.run(async (c) => (await c.db.system.get(id)) !== null);
  test("a week-old file nothing names goes, and everything something names stays", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), used = await upload(t, ann), lonely = await put(t);
    await credit(t, ann.team);
    const run = await create(t, ann, bodyWith(used)), file = (await t.run((c) => c.db.get(used)))!.file, [image, face, logo, team] = [await put(t), await put(t), await put(t), await put(t)] as const;
    await t.run(async (c) => {
      const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", run.uuid)).unique())!;
      await c.db.insert("images", { run: r._id, name: "V01-01.jpg", file: image });
      await c.db.patch((await c.db.query("users").first())!._id, { picture: face });
      await c.db.patch(ann.team, { picture: team, branding: { on: true, company: "", color: "#112233", website: "", footer: "", logo } });
    });
    vi.setSystemTime(Date.now() + WEEK - 60_000);
    await t.mutation(i.assets.sweepFiles, {});
    expect(await there(t, lonely)).toBe(true);
    vi.setSystemTime(Date.now() + 120_000);
    await t.mutation(i.assets.sweepFiles, {});
    expect(await there(t, lonely)).toBe(false);
    for (const f of [file, image, face, logo, team]) expect(await there(t, f)).toBe(true);
    // Its test in the trash still has it.
    await t.mutation(i.runs.remove, { ...ann, uuid: run.uuid });
    await t.mutation(i.assets.sweepFiles, { from: 0 });
    expect(await there(t, file)).toBe(true);
  });
  test("it goes on past the first hundred, and older ones go only when asked for", async () => {
    vi.useFakeTimers();
    const t = start(), old = await put(t);
    vi.setSystemTime(Date.now() + 2 * WEEK);
    for (let n = 0; n < 230; n++) await put(t, 1);
    vi.setSystemTime(Date.now() + WEEK + 60_000);
    const left = () => t.run(async (c) => (await c.db.system.query("_storage").collect()).length), round = async (args: { from?: number }) => { await t.mutation(i.assets.sweepFiles, args); await t.finishAllScheduledFunctions(vi.runAllTimers); };
    await round({});
    expect([await left(), await there(t, old)]).toEqual([1, true]);
    await round({ from: 0 });
    expect(await left()).toBe(0);
  });
  test("the schema holds files only where the round looks", () => {
    const code = Object.values(import.meta.glob<string>("../convex/schema.ts", { query: "?raw", import: "default", eager: true }))[0]!;
    expect([...code.matchAll(/(\w+): (?:v\.optional\()?v\.(?:array\()?(?:v\.)?id\("_storage"\)/g)].map((m) => m[1]), "add the new place to `named` in assets.ts, or its files are deleted").toEqual(["picture", "logo", "wideDark", "square", "squareDark", "banner", "icon", "preview", "file", "file", "picture", "file", "file", "file", "file", "file"]);
    expect(code.split('"_storage"')).toHaveLength(17);
  });
});
