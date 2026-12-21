// Uploaded files in the cloud: who may add them, what is refused, how the runner reads them, and the daily clean-up.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, totpAt } from "../convex/lib";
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
  const { createTeam } = await import("../convex/teams");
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

describe("assets", () => {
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
    expect((await t.run(async (c) => c.db.get(asset)))?.run).toBeTruthy();
    expect((await t.run(async (c) => c.db.get(other)))?.run).toBeUndefined();
    expect(typeof (await t.query(i.runs.asset, { uuid: id, lease, asset }))).toBe("string");
    expect(await t.query(i.runs.asset, { uuid: id, lease, asset: other })).toBeNull(); // not named by this test
    expect(await code(t.query(i.runs.asset, { uuid: id, lease: "wrong", asset }))).toBe("lost_lease");
  });

  test("an asset from another team is null", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), bob = await join(t, "bob@x.test"), theirs = await upload(t, bob);
    const { id, lease } = await started(t, ann, theirs);
    expect(await t.query(i.runs.asset, { uuid: id, lease, asset: theirs })).toBeNull();
    expect((await t.run(async (c) => c.db.get(theirs)))?.run).toBeUndefined();
  });

  test("the daily clean-up removes an old unlinked upload and keeps a linked one", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), lonely = await upload(t, ann), linked = await upload(t, ann), fresh = await upload(t, ann);
    await started(t, ann, linked);
    vi.setSystemTime(Date.now() + 25 * 3600_000);
    const later = await upload(t, ann);
    await t.mutation(i.assets.sweep, {});
    const left = await t.run(async (c) => (await c.db.query("assets").collect()).map((a) => a._id));
    expect(left).toContain(linked); expect(left).toContain(later);
    expect(left).not.toContain(lonely); expect(left).not.toContain(fresh);
  });
});
