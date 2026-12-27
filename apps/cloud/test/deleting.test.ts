// What was sent for a test of writing, video, sound, looks or ideas goes 30 days after the test, or at once when somebody asks. The report stays, with the pictures it shows.
import { convexTest } from "convex-test";
import { askVisitor, reportHtml, shownPictures, type Brain, type Run, type Visit } from "@climbos/engine";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { film, novel } from "../../../packages/engine/test/reading-reports";
import { short } from "../../../packages/engine/test/media-reports";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { b64url, DAY, MINUTE, randomToken, sha256 } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import schema from "../convex/schema";
import { MATERIAL, PREPARED } from "../convex/uploads";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9), END = NOW + 5 * MINUTE;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"], now: NOW });
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), SITE_URL: "https://climbos.test" });
  vi.stubEnv("CLIMBOS_COMING", "1");
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
type T = ReturnType<typeof convexTest>;
type Who = { token: string; team: Id<"teams"> };
const said = async (reply: Promise<unknown>) => reply.then(() => "ok", (e: { data?: unknown }) => { const d = e.data, p = (typeof d === "string" ? JSON.parse(d) : d) as { code: string; message: string } | undefined; return p ? [p.code, p.message] : String(e); });

async function person(t: T, name: string, into?: { team: Id<"teams">; role: string }): Promise<Who> {
  const token = randomToken(), hash = await sha256(token), now = Date.now(), { post } = await import("../convex/credits");
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email: `${name}@x.test`, name, staff: false, recovery: [], totp: "sealed", mayTest: now, createdAt: now } as never) as Id<"users">;
    const team = into?.team ?? await c.db.insert("teams", { name, owner: user, balance: 0, held: 0, defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 4 }, createdAt: now, updatedAt: now });
    await c.db.insert("members", { team, user, role: into?.role ?? "owner", joinedAt: now } as never);
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: now, seenAt: now, provedAt: now, expiresAt: now + 365 * DAY });
    if (!into) await post(c, { team, ref: `grant:${name}`, kind: "grant", amount: 100 * DOLLAR, note: "test" });
    return { token, team };
  });
}
type Sent = { asset: string; name: string; mime: string; size: number };
async function put(t: T, who: Who, name: string, mime: string): Promise<Sent> {
  const file = await t.run((c) => c.storage.store(new Blob([`${who.team} ${name} ${Math.random()}`], { type: mime })));
  return { asset: await t.mutation(i.assets.add, { ...who, file, name, mime, size: 50 }), name, mime, size: 50 };
}
const jpg = (t: T, who: Who, ...names: string[]) => Promise.all(names.map((n) => put(t, who, n, "image/jpeg")));
/** What a film sends: what was prepared, a clip, nine stills, looks and a cover. The clip was listened to. */
async function filmFiles(t: T, who: Who) {
  const prepared = await put(t, who, "prepared.json", PREPARED), clip = await put(t, who, "clip-1.mp4", "video/mp4");
  return [prepared, clip, ...(await jpg(t, who, ...Array.from({ length: 8 }, (_, n) => `still-${n + 1}.jpg`), "first-1.jpg", "first-3.jpg", "cover.jpg"))];
}
const heardOf = (t: T, who: Who, key: string, run: Id<"runs">) => t.run((c) => c.db.insert("heard", { team: who.team, key, body: "[\"every word that was said\"]", run, until: 0, at: Date.now() }));
/** Starts a test about this report's work, with these files. */
async function start(t: T, who: Who, run: Run, files: Sent[], fields: object = {}) {
  const uuid = crypto.randomUUID(), subject = { ...run.setup.subject!, files, fields: { ...run.setup.subject!.fields, ...fields } }, page = { url: "part:1", title: "Part 1", text: "Word for word how it begins.", loadSeconds: 0 };
  const mine: Run = { ...run, id: uuid, setup: { ...run.setup, subject }, audit: { ...(run.audit ?? { checks: [] }), pages: [page] } };
  await t.mutation(i.runs.create, { ...who, uuid, body: JSON.stringify({ ...mine, status: "running", analysis: undefined, visits: [] }), host: "saltroad.example", visitors: run.setup.personas.length, limit: 20 * DOLLAR, date: Date.now(), source: "web", place: "cloud" } as never);
  const id = await t.run(async (c) => (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!._id);
  return { uuid, id, run: mine };
}
type Started = Awaited<ReturnType<typeof start>>;
/** Ends it as its host does. */
async function end(t: T, s: Started, status: "finished" | "failed" | "interrupted" = "finished") {
  const lease = `lease-${s.uuid}`, { visits, ...rest } = s.run;
  await t.run((c) => c.db.patch(s.id, { status: "running", lease, leaseUntil: Date.now() + MINUTE }));
  await t.mutation(i.runs.save, { uuid: s.uuid, by: { lease }, visits: visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })), body: JSON.stringify({ ...rest, status, visits: [] }), status, done: visits.length, shown: shownPictures(s.run) });
}
const rowOf = (t: T, s: Started) => t.run(async (c) => (await c.db.get(s.id))!);
/** The files that are still there, by name. */
const left = (t: T) => t.run(async (c) => { const names: string[] = []; for (const a of await c.db.query("assets").collect()) if (await c.db.system.get(a.file)) names.push(a.name); return names.sort(); });
const count = (t: T, table: "assets" | "runAssets" | "heard") => t.run(async (c) => (await c.db.query(table).collect()).length);
const stored = async (t: T, who: Who, s: Started) => { const r = await t.query(i.runs.get, { ...who, uuid: s.uuid }); return { ...r, run: { ...(JSON.parse(r.body) as Run), visits: r.visits.map((v) => JSON.parse(v.body) as Visit) } }; };
const round = async (t: T) => { for (let n = 0; n < 20; n++) await t.mutation(i.workFiles.round, {}); };
const SHOWN = ["still-1.jpg", "still-2.jpg", "still-3.jpg", "still-5.jpg", "still-6.jpg", "still-8.jpg"];

describe("30 days after a test", () => {
  test("is counted from its end, however it ended, and only for what is met part by part", async () => {
    const t = convexTest(schema, modules), ann = await person(t, "ann"), work = novel().run, text = () => put(t, ann, "material.json", MATERIAL);
    for (const status of ["finished", "failed", "interrupted"] as const) {
      const s = await start(t, ann, work, [await text()]);
      expect((await rowOf(t, s)).filesUntil).toBeUndefined();
      vi.setSystemTime(END);
      await end(t, s, status);
      expect((await rowOf(t, s)).filesUntil).toBe(END + 30 * DAY);
    }
    // Stopped with nobody playing it.
    const waiting = await start(t, ann, work, [await text()]);
    await t.mutation(i.runs.control, { ...ann, uuid: waiting.uuid, command: "cancel" });
    expect(await rowOf(t, waiting)).toMatchObject({ status: "failed", filesUntil: END + 30 * DAY });
    // One that climbOS couldn't play.
    const broken = await start(t, ann, work, [await text()]);
    await t.run((c) => c.db.patch(broken.id, { attempts: 9 }));
    await t.mutation(i.runs.claimHere, { most: 8 });
    expect(await rowOf(t, broken)).toMatchObject({ status: "failed", filesUntil: END + 30 * DAY });
    const site = await start(t, ann, { ...work, setup: { ...work.setup, subject: { type: "page", title: "Flyer", text: "Come to the fair", files: [], fields: {} } } }, []);
    await end(t, site);
    expect((await rowOf(t, site)).filesUntil).toBeUndefined();
  });

  test("a stopped test that writes its report after all has 30 days from then", async () => {
    const t = convexTest(schema, modules), ann = await person(t, "ann"), s = await start(t, ann, novel().run, [await put(t, ann, "material.json", MATERIAL)]);
    await end(t, s, "interrupted");
    await t.mutation(i.runs.control, { ...ann, uuid: s.uuid, command: "finish" });
    vi.setSystemTime(NOW + 31 * DAY);
    await round(t);
    expect([await left(t), (await rowOf(t, s)).filesUntil]).toEqual([["material.json"], undefined]);
    await end(t, s);
    expect((await rowOf(t, s)).filesUntil).toBe(NOW + 61 * DAY);
  });

  test("the text, the clips, what was written down of them and the pictures nobody is shown are gone, and the report is the same", async () => {
    const t = convexTest(schema, modules), ann = await person(t, "ann"), files = await filmFiles(t, ann), s = await start(t, ann, short().run, files);
    await heardOf(t, ann, files[1]!.asset, s.id);
    // A clip goes from storage as soon as it was listened to.
    await t.run(async (c) => { await c.storage.delete((await c.db.get(files[1]!.asset as Id<"assets">))!.file); });
    await end(t, s);
    const before = reportHtml((await stored(t, ann, s)).run, { picture: (n) => n });
    vi.setSystemTime(NOW + 30 * DAY - MINUTE);
    await round(t);
    expect(await left(t)).toHaveLength(12);
    expect(await stored(t, ann, s)).toMatchObject({ filesUntil: NOW + 30 * DAY, filesGone: null });

    vi.setSystemTime(NOW + 30 * DAY + MINUTE);
    await round(t);
    expect(await left(t)).toEqual(SHOWN);
    expect([await count(t, "assets"), await count(t, "runAssets"), await count(t, "heard")]).toEqual([6, 6, 0]);
    const now = await stored(t, ann, s);
    expect(now).toMatchObject({ status: "finished", filesUntil: null, filesGone: NOW + 30 * DAY + MINUTE });
    expect(now.body).not.toContain("Word for word how it begins");
    expect(reportHtml(now.run, { picture: (n) => n })).toBe(before);
    for (const name of SHOWN) expect(await t.query(i.runs.image, { ...ann, uuid: s.uuid, name })).toMatch(/^https:/);
    expect(await t.query(i.runs.image, { ...ann, uuid: s.uuid, name: "still-4.jpg" })).toBeNull();
  });

  test("pictures that go by the id of their file stay the same way", async () => {
    const t = convexTest(schema, modules), ann = await person(t, "ann"), files = await jpg(t, ann, "a.jpg", "b.jpg"), base = film().run;
    const s = await start(t, ann, { ...base, work: undefined, setup: { ...base.setup, subject: { ...base.setup.subject!, type: "look" } }, visits: base.visits.map((v) => ({ ...v, steps: v.steps.map((x) => ({ ...x, screenshot: files[0]!.asset })) })) } as Run, files);
    await end(t, s);
    vi.setSystemTime(NOW + 31 * DAY);
    await round(t);
    expect(await left(t)).toEqual(["a.jpg"]);
  });

  test("a file another test uses stays until that one’s 30 days are over", async () => {
    const t = convexTest(schema, modules), ann = await person(t, "ann"), text = await put(t, ann, "material.json", MATERIAL), a = await start(t, ann, novel().run, [text]), b = await start(t, ann, novel().run, [text]);
    await end(t, a);
    vi.setSystemTime(NOW + 10 * DAY);
    await end(t, b);
    vi.setSystemTime(NOW + 31 * DAY);
    await round(t);
    expect([await left(t), (await rowOf(t, a)).filesGone]).toEqual([["material.json"], NOW + 31 * DAY]);
    vi.setSystemTime(NOW + 41 * DAY);
    await round(t);
    expect([await left(t), await count(t, "runAssets")]).toEqual([[], 0]);
  });

  test("a picture another test’s report shows stays with that report", async () => {
    const t = convexTest(schema, modules), ann = await person(t, "ann"), files = await filmFiles(t, ann), a = await start(t, ann, short().run, files), other = short().run;
    const b = await start(t, ann, { ...other, work: undefined, visits: other.visits.map((v) => ({ ...v, steps: v.steps.map((x) => ({ ...x, screenshot: "still-4.jpg" })) })) }, files);
    await end(t, a); await end(t, b);
    vi.setSystemTime(NOW + 31 * DAY);
    await round(t);
    expect(await left(t)).toEqual([...SHOWN, "still-4.jpg"].sort());
    expect(await t.query(i.runs.image, { ...ann, uuid: a.uuid, name: "still-4.jpg" })).toBeNull();
  });

  test("an upload no test took goes after a day", async () => {
    const t = convexTest(schema, modules), ann = await person(t, "ann");
    await put(t, ann, "material.json", MATERIAL);
    vi.setSystemTime(NOW + DAY + MINUTE);
    await t.mutation(i.assets.sweep, {});
    expect([await left(t), await count(t, "assets")]).toEqual([[], 0]);
  });
});

describe("Delete files", () => {
  test("deletes them at once, for that test and that team only", async () => {
    const t = convexTest(schema, modules), ann = await person(t, "ann"), bob = await person(t, "bob"), s = await start(t, ann, short().run, await filmFiles(t, ann)), theirs = await start(t, bob, novel().run, [await put(t, bob, "material.json", MATERIAL)]);
    await end(t, s); await end(t, theirs);
    expect(await said(t.mutation(i.runs.deleteFiles, { ...bob, uuid: s.uuid }))).toEqual(["not_found", "That test doesn’t exist."]);
    expect(await left(t)).toHaveLength(14);
    await t.mutation(i.runs.deleteFiles, { ...ann, uuid: s.uuid });
    expect(await left(t)).toEqual(["material.json", ...SHOWN]);
    expect(await stored(t, ann, s)).toMatchObject({ filesGone: NOW, filesUntil: null });
    // Again changes nothing, not even since when they are gone.
    vi.setSystemTime(NOW + DAY);
    await t.mutation(i.runs.deleteFiles, { ...ann, uuid: s.uuid });
    expect((await rowOf(t, s)).filesGone).toBe(NOW);
  });

  test("is for whoever may delete the test, once it is over", async () => {
    const t = convexTest(schema, modules), ann = await person(t, "ann"), cy = await person(t, "cy", { team: ann.team, role: "member" }), dee = await person(t, "dee", { team: ann.team, role: "viewer" }), eve = await person(t, "eve", { team: ann.team, role: "admin" });
    const s = await start(t, ann, novel().run, [await put(t, ann, "material.json", MATERIAL)]), del = (w: Who, uuid = s.uuid) => said(t.mutation(i.runs.deleteFiles, { ...w, uuid }));
    expect(await del(ann)).toEqual(["invalid", "This test is still going. Stop it first, or wait until it is done."]);
    await end(t, s);
    expect(await del(cy)).toEqual(["forbidden", "Only the owner or an admin can delete the files of someone else’s test."]);
    expect((await del(dee))[0]).toBe("forbidden");
    expect(await left(t)).toEqual(["material.json"]);
    expect(await del(eve)).toBe("ok");
    expect(await left(t)).toEqual([]);
    const own = await start(t, cy, novel().run, [await put(t, cy, "material.json", MATERIAL)]);
    await end(t, own);
    expect(await del(cy, own.uuid)).toBe("ok");
    const site = await start(t, ann, { ...novel().run, setup: { ...novel().run.setup, subject: { type: "page", title: "Flyer", text: "Come to the fair", files: [], fields: {} } } }, []);
    await end(t, site);
    expect(await del(ann, site.uuid)).toEqual(["invalid", "This test keeps no files of that kind."]);
  });

  test("leaves what another test still needs, but not for one that was deleted", async () => {
    const t = convexTest(schema, modules), ann = await person(t, "ann"), text = await put(t, ann, "material.json", MATERIAL), a = await start(t, ann, novel().run, [text]), b = await start(t, ann, novel().run, [text]), c = await start(t, ann, novel().run, [text]);
    for (const s of [a, b, c]) await end(t, s);
    await t.mutation(i.runs.deleteFiles, { ...ann, uuid: a.uuid });
    expect(await left(t)).toEqual(["material.json"]);
    await t.mutation(i.runs.remove, { ...ann, uuid: b.uuid });
    await t.mutation(i.runs.deleteFiles, { ...ann, uuid: c.uuid });
    expect(await left(t)).toEqual([]);
  });

  test("forgets what was written down of a YouTube link, unless another test of it needs that", async () => {
    const t = convexTest(schema, modules), ann = await person(t, "ann"), link = { link: "https://www.youtube.com/watch?v=abcdefghijk", seconds: "42" }, a = await start(t, ann, short().run, [], link), b = await start(t, ann, short().run, [], link), other = await start(t, ann, short().run, [], { ...link, link: "https://www.youtube.com/watch?v=zyxwvutsrqp" });
    await heardOf(t, ann, "youtube:abcdefghijk:0-42", b.id); await heardOf(t, ann, "youtube:zyxwvutsrqp:0-42", other.id);
    for (const s of [a, b, other]) await end(t, s);
    await t.mutation(i.runs.deleteFiles, { ...ann, uuid: a.uuid });
    expect(await count(t, "heard")).toBe(2);
    await t.mutation(i.runs.deleteFiles, { ...ann, uuid: b.uuid });
    expect(await t.run(async (c) => (await c.db.query("heard").collect()).map((h) => h.key))).toEqual(["youtube:zyxwvutsrqp:0-42"]);
  });

  test("leaves what was written down of a clip while another test needs it, though the clip itself is long gone", async () => {
    const t = convexTest(schema, modules), ann = await person(t, "ann"), files = await filmFiles(t, ann), clip = files[1]!.asset as Id<"assets">, a = await start(t, ann, short().run, files);
    await heardOf(t, ann, clip, a.id);
    await t.run(async (c) => { await c.storage.delete((await c.db.get(clip))!.file); });
    await end(t, a);
    const b = await start(t, ann, short().run, files);
    await t.mutation(i.runs.deleteFiles, { ...ann, uuid: a.uuid });
    expect(await left(t)).toHaveLength(12);
    // The other test begins after that, and still gets the description instead of a clip that isn't there.
    await t.run((c) => c.db.patch(b.id, { status: "running", lease: "l", leaseUntil: Date.now() + MINUTE }));
    expect(await t.mutation(i.listen.take, { uuid: b.uuid, lease: "l", key: clip })).toEqual({ kept: "[\"every word that was said\"]" });
    await end(t, b);
    await t.mutation(i.runs.deleteFiles, { ...ann, uuid: b.uuid });
    expect([await left(t), await count(t, "heard")]).toEqual([SHOWN, 0]);
  });

  test("forgets why nobody could listen to a clip, too", async () => {
    const t = convexTest(schema, modules), ann = await person(t, "ann"), files = await filmFiles(t, ann), s = await start(t, ann, short().run, files);
    await t.run((c) => c.db.insert("heard", { team: ann.team, key: files[1]!.asset, run: s.id, until: 0, at: Date.now(), no: { why: "Google declined it.", until: Date.now() + DAY } }));
    await end(t, s, "failed");
    await t.mutation(i.runs.deleteFiles, { ...ann, uuid: s.uuid });
    expect(await count(t, "heard")).toBe(0);
  });

  test("a visitor can still be asked, from their own notes", async () => {
    const t = convexTest(schema, modules), ann = await person(t, "ann"), s = await start(t, ann, novel().run, [await put(t, ann, "material.json", MATERIAL)]);
    await end(t, s);
    await t.mutation(i.runs.deleteFiles, { ...ann, uuid: s.uuid });
    const { run } = await stored(t, ann, s), asked: string[] = [], brain: Brain = { send: async (r) => { asked.push(JSON.stringify(r)); return { content: [{ type: "text", text: "{\"answer\":\"I liked the salt.\"}" }], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } };
    expect(await askVisitor(brain, "m", run, run.visits[0]!, [], "What did you like?", new AbortController().signal)).toBe("I liked the salt.");
    expect(asked[0]).toContain(JSON.stringify(run.visits[0]!.steps[1]!.act.comment).slice(1, 30));
  });

  test("testing again with files that are gone says that the file is needed", async () => {
    const t = convexTest(schema, modules), ann = await person(t, "ann"), text = await put(t, ann, "material.json", MATERIAL), s = await start(t, ann, novel().run, [text]);
    await end(t, s);
    await t.mutation(i.runs.deleteFiles, { ...ann, uuid: s.uuid });
    expect(await said(start(t, ann, novel().run, [text]))).toEqual(["invalid", "The files of that test were deleted, so add the file again."]);
  });
});
