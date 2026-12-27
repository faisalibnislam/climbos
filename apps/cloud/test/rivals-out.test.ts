// The words of a report that go out beside its link: in a client's email, on a client page and in a webhook. Those of a shelf with real rivals, and of a battle whose link hides its names, stay inside.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal as i } from "../convex/_generated/api";
import { b64url, sha256 } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9), SAID = "Most took Oatsworth Barista, because it says no sugar.", theirs = /Oatsworth/;
beforeEach(() => {
  // What is scheduled, such as sending a webhook, never runs: the row it would send is read instead.
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"], now: NOW }); vi.stubGlobal("fetch", async () => { throw new Error("Nothing outside is asked."); });
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", OWNER_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test", CLIMBOS_COMING: "1" });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete process.env.CLIMBOS_COMING; });
async function begun() {
  const t = convexTest(schema, modules), token = "t-boss", hash = await sha256(token);
  const { team, folder } = await t.run(async (c) => {
    const user = await c.db.insert("users", { email: "boss@climbos.test", name: "Boss", staff: true, recovery: [], createdAt: 1 });
    const team = await c.db.insert("teams", { name: "Team", owner: user, balance: 100 * DOLLAR, held: 0, defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 2 }, updatedAt: 1, createdAt: 1 });
    await c.db.insert("members", { team, user, role: "owner", joinedAt: 1 });
    await c.db.insert("sessions", { user, hash, client: "mac", device: "Mac", stage: "full", createdAt: NOW, seenAt: NOW, provedAt: NOW * 2, expiresAt: NOW * 2 });
    const folder = await c.db.insert("folders", { team, name: "Clients", send: false, by: user, createdAt: 1 });
    await c.db.insert("clients", { folder, team, email: "client@example.com", token: "stop".repeat(8) });
    await c.db.insert("webhooks", { team, url: "https://hook.example.com", secret: "whsec_x", events: ["run.finished", "run.failed"], createdAt: 1 });
    return { team, folder };
  });
  const me = { token, team };
  /** Plays a test to its end and shares it. */
  const played = async (uuid: string, setup: object, more: { is?: object; status?: "finished" | "failed"; hide?: boolean } = {}) => {
    await t.mutation(i.runs.create, { ...me, uuid, body: JSON.stringify({ setup: { mode: "blind", personas: [{}], ...setup } }), host: "shop.com", visitors: 1, limit: DOLLAR, date: Date.now(), source: "mac", place: "mac", folder } as never);
    const run = await t.run(async (c) => { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!; if (more.is) await c.db.patch(r._id, more.is as never); return r; });
    await t.run((c) => c.db.insert("shares", { team, run: run._id, token: uuid.replace(/-/g, ""), createdAt: 1, ...(more.hide ? { hidesNames: true } : {}) }));
    const { lease } = await t.mutation(i.runs.take, { ...me, uuid, plays: ["reads", "battle"] });
    await t.mutation(i.runs.save, { uuid, by: { lease }, status: more.status ?? "finished", headline: SAID, body: JSON.stringify({ setup, analysis: { findings: [{ title: "Oatsworth says it on the front", id: "F1", detail: "", recommendation: "Say it too.", area: "content", severity: "high", visitors: ["V01"], evidence: [] }] } }), visits: [] });
  };
  const out = async () => {
    const portal = (await t.mutation(i.portals.create, { ...me, folder })).portal, page = (await t.query(i.portals.view, { portal, host: null }))!.reports, hooks = await t.run((c) => c.db.query("deliveries").collect());
    return { page, hook: JSON.parse(hooks.at(-1)!.body) as { data: { headline: string | null; short: string | null } } };
  };
  const mail = async (uuid: string) => { await t.mutation(i.folders.sendReport, { ...me, uuid }); return (await t.run((c) => c.db.query("outbox").collect())).filter((m) => m.to === "client@example.com").at(-1)!; };
  return { t, me, played, out, mail };
}
const shelf = (rivals?: string) => ({ subject: { type: "shelf", title: "Norrland", files: [], fields: { form: "packaging", ...(rivals === undefined ? {} : { rivals }) } } }), id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;

test("a shelf with real rivals sends no word of its report outside, and its picture is not on a combined link", async () => {
  const { t, me, played, out, mail } = await begun(); await played(id(1), shelf(JSON.stringify([{ name: "Oatsworth Barista" }])));
  const { page, hook } = await out(), sent = await mail(id(1));
  expect(page).toMatchObject([{ headline: "" }]); expect(hook.data).toMatchObject({ headline: null, short: null });
  expect(sent.text).toContain("Read it:"); expect(`${sent.subject}${sent.text}${sent.html}${JSON.stringify([page, hook])}`).not.toMatch(theirs);
  // The team reads it as it is.
  expect((await t.query(i.runs.get, { ...me, uuid: id(1) })).headline).toBe(SAID);
  await t.run(async (c) => {
    const r = (await c.db.query("runs").first())!, file = await c.storage.store(new Blob(["x"], { type: "image/jpeg" })), study = "99999999-1111-4111-8111-111111111111"; await c.db.insert("images", { run: r._id, name: "shelf-1.jpg", file });
    await c.db.patch(r._id, { study }); await c.db.insert("shares", { team: me.team, run: r._id, token: "s".repeat(24), createdAt: 1, study });
  });
  const ask = () => t.query(i.shares.image, { share: "s".repeat(24), host: null, name: `${id(1)}~shelf-1.jpg` });
  expect(await ask()).toBeNull(); await t.run(async (c) => { const r = (await c.db.query("runs").first())!; await c.db.patch(r._id, { rivals: undefined }); }); expect(await ask()).not.toBeNull();
});
test("a shelf with made-up rivals, one that can't be read as rivals, and why a test failed are told as before", async () => {
  const { played, out, mail } = await begun();
  for (const [n, rivals] of [undefined, "[]", "null", "{", JSON.stringify([{ name: " " }])].entries()) { await played(id(n + 1), shelf(rivals)); expect((await out()).hook.data).toMatchObject({ headline: SAID, short: "Oatsworth says it on the front" }); expect((await mail(id(n + 1))).text).toContain(SAID); }
  await played(id(8), shelf(JSON.stringify([{ name: "Oatsworth" }])), { status: "failed" }); expect((await out()).hook.data.headline).toBe(SAID);
});
test("a battle is told in words unless its link hides the competitors' names", async () => {
  const { played, out, mail } = await begun();
  await played(id(1), {}, { is: { battle: true } }); expect((await out()).page[0]!.headline).toBe(SAID); expect((await out()).hook.data.headline).toBe(SAID);
  await played(id(2), {}, { is: { battle: true }, hide: true }); const { page, hook } = await out(), sent = await mail(id(2));
  expect(page.map((r) => r.headline)).toEqual(["", SAID]); expect(hook.data).toMatchObject({ headline: null, short: null }); expect(`${sent.text}${sent.html}`).not.toMatch(theirs);
});
