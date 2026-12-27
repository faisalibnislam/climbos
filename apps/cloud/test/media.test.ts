// What a browser prepared of a film, a song or a recording, in the cloud: who may send it, how large it may be, and which tests can use it.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { b64url, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { MEDIA } from "../convex/reads";
import schema from "../convex/schema";
import { CLIPS, MATERIAL, MIMES, MOST_CLIP, MOST_MEDIA_FILES, PREPARED, PREPARED_SIZE } from "../convex/uploads";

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
const send = async (t: T, who: Who, mime = PREPARED, size = 200, name = "prepared.json") => {
  const file = await t.run(async (c) => await c.storage.store(new Blob(["x".repeat(size)], { type: mime })));
  return await t.mutation(i.assets.add, { ...who, file, name, mime, size });
};
type Kept = { asset: string; name: string; mime: string; size: number };
const add = async (t: T, who: Who, mime: string, name: string, size = 200): Promise<Kept> => ({ asset: await send(t, who, mime, size, name), name, mime, size });
const body = (type: string, files: unknown[], fields: Record<string, string> = {}) => JSON.stringify({ status: "running", setup: { mode: "motivation", subject: { type, title: "Five dinners", files, fields } } });
const create = (t: T, who: Who, b: string, extra: object = {}) => t.mutation(i.runs.create, { ...who, uuid: crypto.randomUUID(), body: b, host: "larkfield.example", visitors: 5, limit: 5 * DOLLAR, date: Date.now(), source: "web", place: "cloud", ...extra } as never);
const may = (t: T, who: Who) => t.mutation(i.assets.setMayTest, { token: who.token, on: true });

test("nothing of it is sent before the person said that they may test it", async () => {
  const t = start(), who = await ready(t), NO = "Confirm first that you may test this work.", url = (pieces?: true) => t.mutation(i.assets.uploadUrl, { ...who, ...(pieces ? { pieces } : {}) });
  expect([await message(send(t, who)), await message(url(true)), await message(url())]).toEqual([NO, NO, "ok"]);
  await may(t, who);
  expect([await message(send(t, who)), await message(url(true))]).toEqual(["ok", "ok"]);
});
test("its many small files have a limit of their own, so an hour of film leaves room for other uploads", async () => {
  const t = start(), who = await ready(t);
  await may(t, who);
  await t.run(async (c) => { await c.db.insert("limits", { key: `upload:${who.team}`, count: 200, resetsAt: Date.now() + 1000 }); });
  expect(await message(t.mutation(i.assets.uploadUrl, who))).toContain("a lot of files in an hour");
  expect(await message(t.mutation(i.assets.uploadUrl, { ...who, pieces: true }))).toBe("ok");
  await t.run(async (c) => { const row = (await c.db.query("limits").withIndex("by_key", (q) => q.eq("key", `pieces:${who.team}`)).unique())!; await c.db.patch(row._id, { count: 1500 }); });
  expect(await message(t.mutation(i.assets.uploadUrl, { ...who, pieces: true }))).toContain("a lot of files in an hour");
});
test("what was measured is 1 MB at most", async () => {
  const t = start(), who = await ready(t);
  await may(t, who);
  expect([PREPARED_SIZE, ...[PREPARED, ...CLIPS].map((m) => MIMES.includes(m))]).toEqual([1024 * 1024, true, true, true, true]);
  expect(await message(send(t, who, PREPARED, PREPARED_SIZE))).toBe("ok");
  expect(await message(send(t, who, PREPARED, PREPARED_SIZE + 1))).toBe("This file is too long to prepare, so add a shorter part of it.");
});
test("the web server gets links to all of an hour's files at once", async () => {
  const t = start(), who = await ready(t);
  await may(t, who);
  const ids = [await send(t, who), await send(t, who, "video/webm", 50, "clip-1.webm"), await send(t, who, "audio/webm", 50, "clip-2.webm")];
  for (let n = 0; n < 20; n++) ids.push(await send(t, who, "image/jpeg", 20, `still-${n + 1}.jpg`));
  expect(MOST_MEDIA_FILES).toBeGreaterThanOrEqual(1 + 6 + 120 + 6 + 1);
  expect((await t.query(i.assets.sources, { ...who, ids })).map((f) => f.id)).toEqual(ids);
  expect((await t.query(i.assets.info, { ...who, ids })).map((f) => f.id)).toEqual(ids);
});
test("a film or a recording is one prepared file with its clips, or a link", async () => {
  const t = start(), who = await ready(t), NONE = "Add the video or recording to test.", link = { link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" };
  await may(t, who);
  const p = await add(t, who, PREPARED, "prepared.json"), clip = await add(t, who, "video/mp4", "clip-1.mp4"), more = await add(t, who, "video/mp4", "clip-2.mp4"), sound = await add(t, who, "audio/webm", "clip-1.webm"), still = await add(t, who, "image/jpeg", "still-1.jpg"), text = await add(t, who, MATERIAL, "material.json"), big = await add(t, who, "video/webm", "clip-3.webm", MOST_CLIP + 1);
  for (const [type, files, fields, says] of [
    ["video", [p, clip, more, still], {}, "ok"], ["song", [p, sound], {}, "ok"], ["video", [], link, "ok"], ["video", [p, still], link, "ok"],
    ["video", [], {}, NONE], ["video", [p], {}, NONE], ["video", [clip], {}, NONE], ["video", [p, p, clip].map((f, n) => (n === 1 ? { ...f, asset: "gone" } : f)), {}, NONE], ["video", [p, clip], link, NONE],
    ["song", [p, clip], {}, "A test of sound can’t use a video."], ["video", [p, clip, text], {}, "Only a test of writing can use this file."], ["video", [p, big], {}, "A clip can be 16 MB at most."],
    ["page", [p], {}, "Only a test of video or sound can use this file."], ["socialPost", [sound], {}, "Only a test of video or sound can use this file."], ["story", [text, p], {}, "Only a test of video or sound can use this file."],
  ] as const) expect([type, files.length, await message(create(t, who, body(type, [...files], fields)))]).toEqual([type, files.length, says]);
});
test("three versions of one kind are compared, and only of one kind", async () => {
  const t = start(), who = await ready(t), files = async () => [await add(t, who, PREPARED, "prepared.json"), await add(t, who, "audio/webm", "clip-1.webm")];
  await may(t, who);
  const side = async (type: string) => ({ uuid: crypto.randomUUID(), body: body(type, await files()), host: "larkfield.example" });
  for (const type of MEDIA.filter((k) => k !== "video")) expect(await message(create(t, who, body(type, await files()), { other: { ...(await side(type)), relation: "versions" }, more: [await side(type)] }))).toBe("ok");
  expect(await message(create(t, who, body("song", await files()), { other: { ...(await side("spoken")), relation: "versions" } }))).toBe("Each version must be the same kind of test.");
});
