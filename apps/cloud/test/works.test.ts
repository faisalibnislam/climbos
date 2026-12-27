// A written work in the cloud: who may send one, how large it may be, which tests can use it, and that nothing of it starts before the release.
import { convexTest } from "convex-test";
import { COMING, READ_KINDS } from "@climbos/engine";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { b64url, sha256, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { WORKS } from "../convex/reads";
import schema from "../convex/schema";
import { MATERIAL, MATERIAL_SIZE, MIMES } from "../convex/uploads";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  // Nothing that is scheduled runs: play.test.ts plays them.
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), SITE_URL: "https://climbos.test" });
  vi.stubEnv("CLIMBOS_COMING", "1");
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams"> };
const message = async (reply: Promise<unknown>) => reply.then(() => "ok", (e: { data?: unknown }) => { const d = e.data, p = (typeof d === "string" ? JSON.parse(d) : d) as { message?: string } | undefined; return p?.message ?? String(e); });
async function ready(t: T): Promise<Who> {
  const email = "ann@x.test";
  await t.run(async (c) => { await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => /^\d{6}/.test(m.subject)).at(-1)!);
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
/** A chat app that acts for her, with the doors of the API and MCP open. */
async function connected(t: T, who: Who): Promise<Who> {
  const token = "cos_at_ann", hash = await sha256(token);
  await t.run(async (c) => {
    const user = (await c.db.get(who.team))!.owner;
    await c.db.patch(who.team, { doors: { api: true, mcp: true } });
    if (!(await c.db.query("oauthGrants").withIndex("by_hash", (q) => q.eq("hash", hash)).unique())) await c.db.insert("oauthGrants", { kind: "access", hash, client: "c1", user, team: who.team, scopes: ["runs:read", "runs:write"], family: "f1", createdAt: Date.now(), expiresAt: Date.now() + 3_600_000 });
  });
  return { token, team: who.team };
}
const send = async (t: T, who: Who, mime = MATERIAL, size = 200, name = "material.json") => {
  const file = await t.run(async (c) => await c.storage.store(new Blob(["x".repeat(size)], { type: mime })));
  return await t.mutation(i.assets.add, { ...who, file, name, mime, size });
};
const file = (asset: string, name = "material.json", mime = MATERIAL) => ({ asset, name, mime, size: 200 });
const body = (type: string, files: unknown[]) => JSON.stringify({ status: "running", setup: { mode: "motivation", subject: { type, title: "Salt Road", files, fields: { form: "novel" } } } });
const create = (t: T, who: Who, b: string, extra: object = {}) => t.mutation(i.runs.create, { ...who, uuid: crypto.randomUUID(), body: b, host: "larkfield.example", visitors: 5, limit: 5 * DOLLAR, date: Date.now(), source: "web", place: "cloud", ...extra } as never);

test("a work is sent only by someone who said once that they may test it, and who may take that back", async () => {
  const t = start(), who = await ready(t), may = async () => (await t.query(i.assets.mayTest, { token: who.token })).on;
  expect(await may()).toBe(false);
  expect(await message(send(t, who))).toBe("Confirm first that you may test this work.");
  // A picture never asks.
  expect(await message(send(t, who, "image/jpeg", 200, "a.jpg"))).toBe("ok");
  await t.mutation(i.assets.setMayTest, { token: who.token, on: true });
  expect(await may()).toBe(true);
  expect(await message(send(t, who))).toBe("ok");
  await t.mutation(i.assets.setMayTest, { token: who.token, on: false });
  expect([await may(), await message(send(t, who))]).toEqual([false, "Confirm first that you may test this work."]);
});
test("a work is 5 MB at most", async () => {
  const t = start(), who = await ready(t);
  await t.mutation(i.assets.setMayTest, { token: who.token, on: true });
  expect([MATERIAL_SIZE, MIMES.includes(MATERIAL)]).toEqual([5 * 1024 * 1024, true]);
  expect(await message(send(t, who, MATERIAL, MATERIAL_SIZE))).toBe("ok");
  expect(await message(send(t, who, MATERIAL, MATERIAL_SIZE + 1))).toBe("This text is over 5 MB, so use a shorter part of it.");
});
test("the web server reads a work back, and a test of writing takes exactly one", async () => {
  const t = start(), who = await ready(t), ONE = "A test of writing takes one text.";
  await t.mutation(i.assets.setMayTest, { token: who.token, on: true });
  const a = await send(t, who), b = await send(t, who), look = await send(t, who, "image/jpeg", 50, "first-1.jpg");
  expect((await t.query(i.assets.sources, { ...who, ids: [a, look] })).map((f) => f.mime)).toEqual([MATERIAL, "image/jpeg"]);
  expect(await message(create(t, who, body("story", [])))).toBe(ONE);
  expect(await message(create(t, who, body("story", [file(a), file(b)])))).toBe(ONE);
  // What a file is comes from its upload, not from what the test says.
  expect(await message(create(t, who, body("story", [file(look)])))).toBe(ONE);
  expect(await message(create(t, who, body("page", [file(a, "brief.pdf", "application/pdf")])))).toBe("Only a test of writing can use this file.");
  expect(await message(create(t, who, body("story", [file(a), file(look, "first-1.jpg", "image/jpeg")])))).toBe("ok");
});
test("three texts of one kind are compared, and two kinds never", async () => {
  const t = start(), who = await ready(t);
  await t.mutation(i.assets.setMayTest, { token: who.token, on: true });
  const [a, b, c] = [await send(t, who), await send(t, who), await send(t, who)], side = (type: string, id: string) => ({ uuid: crypto.randomUUID(), body: body(type, [file(id)]), host: "larkfield.example" });
  expect(await message(create(t, who, body("article", [file(a)]), { other: { ...side("article", b), relation: "versions" }, more: [side("article", c)] }))).toBe("ok");
  expect(await message(create(t, who, body("article", [file(a)]), { other: { ...side("story", b), relation: "versions" } }))).toBe("Each version must be the same kind of test.");
});
test("nothing of it starts in production while the types are coming", async () => {
  const t = start(), who = await ready(t);
  await t.mutation(i.assets.setMayTest, { token: who.token, on: true });
  const a = await send(t, who), NOT_YET = "climbOS servers can’t play this type of test yet, so nothing was started or charged.";
  // The two lists change together, when the release comes. The engine has the words of more types than can be sent here so far.
  const waiting: string[] = READ_KINDS.filter((k) => COMING.includes(k));
  expect(waiting).toEqual(expect.arrayContaining([...WORKS]));
  for (const off of ["", "0", undefined]) {
    vi.stubEnv("CLIMBOS_COMING", off);
    for (const type of WORKS) expect([type, await message(create(t, who, body(type, [file(a)])))]).toEqual([type, NOT_YET]);
    expect(await message(t.mutation(i.studies.create, { ...who, uuid: crypto.randomUUID(), host: "larkfield.example", date: Date.now(), source: "web", tests: ["a", "b"].map((set) => ({ uuid: crypto.randomUUID(), body: body("story", [file(a)]), visitors: 5, limit: DOLLAR, audience: { set, name: set } })) } as never))).toBe(NOT_YET);
  }
});

test("an app that starts tests for someone needs their yes as well, and says where to give it", async () => {
  const t = start(), who = await ready(t), app = await connected(t, who);
  expect(await message(send(t, app))).toBe("Before a chat app or another program may send a text, confirm once in climbOS, in New test, that you may test the works you add.");
  await t.mutation(i.assets.setMayTest, { token: who.token, on: true });
  expect(await message(send(t, app))).toBe("ok");
});
test("the works that still have their files are listed, each once, with what they are and how long they stay", async () => {
  const t = start(), who = await ready(t), DAY = 86_400_000;
  await t.mutation(i.assets.setMayTest, { token: who.token, on: true });
  const [a, b, c] = [await send(t, who), await send(t, who), await send(t, who)], list = async () => await t.query(i.workFiles.list, who);
  const subject = (type: string, title: string, files: unknown[], fields: object) => JSON.stringify({ status: "running", setup: { mode: "motivation", subject: { type, title, files, fields } } });
  const began = async (b: string, end?: number) => { const r = await create(t, who, b); await t.run(async (x) => { const run = (await x.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", r.uuid)).unique())!; await x.db.patch(run._id, { status: end ? "finished" : "running", ...(end ? { filesUntil: end } : {}) }); }); vi.advanceTimersByTime(1000); return r.uuid; };
  const novel = { form: "novel", words: "91200", line: "Two sisters." }, soon = Date.now() + 3 * DAY, later = Date.now() + 30 * DAY;
  await began(subject("story", "Salt Road", [file(a)], novel), soon);
  const again = await began(subject("story", "Salt Road", [file(a)], novel), later), essay = await began(subject("article", "On Salt", [file(b)], { form: "essay", words: "1200" }));
  // A name is typed, so there is no file to test again, and a website has none either.
  await began(subject("look", "Brisa", [], { form: "name", what: "A spray" })); await began(JSON.stringify({ status: "running", setup: { mode: "blind" } }));
  const gone = await began(subject("story", "Old", [file(c)], { form: "novel", words: "10" }), later);
  await t.run(async (x) => { const run = (await x.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", gone)).unique())!; await x.db.patch(run._id, { filesGone: 1, filesUntil: undefined }); });
  expect(await list()).toEqual([
    { uuid: essay, type: "article", title: "On Salt", form: "essay", words: 1200, seconds: null, until: null },
    { uuid: again, type: "story", title: "Salt Road", form: "novel", words: 91200, seconds: null, until: later },
  ]);
  // A program reads its own team's and nobody else's.
  expect(await t.query(i.workFiles.list, { ...(await connected(t, who)), team: null })).toHaveLength(2);
  expect(await message(t.query(i.workFiles.list, { token: "t-nobody", team: who.team }))).not.toBe("ok");
});
