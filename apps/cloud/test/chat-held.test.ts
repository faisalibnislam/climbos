// Work that waits in climbOS while a chat app does it on the person's own plan: a desk tool's result and the draft of a business brief. Who may, whose it is while it waits, and that it never turns into paid work by itself.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { DAY, HOUR, sha256 } from "../convex/lib";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9);
beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, { MAIL: "off", STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" }); delete process.env.OWNER_EMAILS; });
afterEach(() => { vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; /** The same person in the Mac app. */ mac: string; team: Id<"teams">; user: Id<"users"> };
const said = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data; return d ? `${d.code}: ${d.message}` : String(e); });
/** Teams here have no credit at all: a chat app needs none. */
async function join(t: T, email: string, o: { staff?: boolean; into?: Who; role?: "admin" | "member" | "viewer" } = {}): Promise<Who> {
  const token = `token-${email}`, mac = `mac-${email}`, [web, app] = [await sha256(token), await sha256(mac)], { createTeam } = await import("../convex/teams");
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email.split("@")[0]!, staff: o.staff === true, recovery: [], createdAt: 1 });
    for (const [hash, client] of [[web, "web"], [app, "mac"]] as const) await c.db.insert("sessions", { hash: hash!, user, stage: "full", client, device: "Test", createdAt: 1, seenAt: 1, provedAt: NOW, expiresAt: NOW * 2 });
    const team = o.into?.team ?? (await createTeam(c, user, email));
    if (o.into) await c.db.insert("members", { team, user, role: o.role ?? "member", joinedAt: 1 });
    return { token, mac, user, team };
  });
}
const boss = (t: T) => join(t, "boss@climbos.test", { staff: true }), at = (w: Who, token = w.mac) => ({ token, team: w.team }), A = "aaaaaaaa-0000-4000-8000-000000000001", APP = "Claude Desktop", HOST = "shop.example";
const get = (t: T, w: Who, token?: string) => t.query(i.works.get, { ...at(w, token), uuid: A }), jobOf = (t: T, w: Who, uuid: string) => t.query(i.localMcp.get, { ...at(w), uuid });
const create = (t: T, w: Who, more: object = {}, token?: string) => t.mutation(i.works.create, { ...at(w, token), uuid: A, tool: "copy", title: "Spring letter", ask: '{"form":"email"}', material: '{"text":"Hi"}', host: HOST, chat: APP, ...more });
/** Made for a chat app and handed to it. Its job's id. */
async function handed(t: T, w: Who, hold = "h1") {
  await create(t, w); expect(await t.mutation(i.works.claim, { ...at(w), uuid: A, hold, chat: APP })).toBe(true);
  return await t.mutation(i.localMcp.create, { ...at(w), kind: "work", label: "Worked on an email", app: APP, input: JSON.stringify({ kind: "work", uuid: A }), steps: 1, holds: { what: "work", id: A, hold } });
}
const ask = (t: T, w: Who, uuid: string, step = 0, answers = "{}") => t.mutation(i.localMcp.save, { ...at(w), uuid, answers, step, question: '{"key":"r1"}' });
const finish = (t: T, w: Who, hold: string) => t.mutation(i.works.finish, { ...at(w), uuid: A, hold, body: '{"changes":[]}', first: "Fix the zip", chat: "ChatGPT" });

describe("a desk tool's result", () => {
  test("is done without credit, waits for hours, and ends with the job", async () => {
    const t = start(), b = await boss(t), job = await handed(t, b); await ask(t, b, job);
    expect(await get(t, b)).toMatchObject({ status: "working", chat: APP, job: { uuid: job, mine: true, mayStop: true } });
    vi.setSystemTime(NOW + 9 * HOUR); expect(await get(t, b)).toMatchObject({ status: "working" }); expect((await t.query(i.works.list, { ...at(b), tool: "copy" })).works[0]).toMatchObject({ status: "working", chat: APP });
    expect(await t.mutation(i.works.claim, { ...at(b), uuid: A, hold: "h2", credit: true })).toBe(false); // nobody pays for a second one meanwhile
    expect(await said(t.mutation(i.works.finish, { ...at(b), uuid: A, hold: "h1", body: "{}", first: "" }))).toMatch(/^gone/);
    await finish(t, b, job); await finish(t, b, job); // the answer came twice
    await t.mutation(i.localMcp.save, { ...at(b), uuid: job, answers: '{"r1":"secret words"}', step: 1, result: '{"work":"x"}' });
    expect(await get(t, b)).toMatchObject({ status: "done", chat: "ChatGPT", job: null, body: '{"changes":[]}' });
    // What the job held is in the result now, and goes when that is deleted.
    expect(await jobOf(t, b, job)).toMatchObject({ status: "done", answers: "{}", question: null }); expect((await t.run((c) => c.db.query("usage").collect()))).toEqual([]);
  });
  test("only from the Mac app, only where it is allowed, and never by a viewer", async () => {
    const t = start(), b = await boss(t), ann = await join(t, "ann@x.test"), eve = await join(t, "eve@x.test", { into: b, role: "viewer" }), mia = await join(t, "mia@x.test", { into: b }), claim = (w: Who, token?: string) => said(t.mutation(i.works.claim, { ...at(w, token), uuid: A, hold: "h1", chat: APP }));
    await create(t, b); expect(await claim(b, b.token)).toBe("forbidden: Local MCP works only in the climbOS Mac app."); expect(await claim(eve)).toMatch(/^forbidden/);
    await t.run(async (c) => { const m = (await c.db.query("members").collect()).find((x) => x.user === mia.user)!; await c.db.patch(m._id, { localMcp: false }); }); expect(await claim(mia)).toBe("forbidden: Local MCP isn’t on for you in this team.");
    const other = A.replace(/1$/, "2"); await create(t, ann, { uuid: other }, ann.token); for (const token of [ann.token, ann.mac]) expect(await said(t.mutation(i.works.claim, { ...at(ann, token), uuid: other, hold: "h1", chat: APP }))).toMatch(/^(forbidden|signed_out)/); // a team of a customer expect(await claim(b)).toBe("ok");
  });
  test("a job is taken only for the work its maker holds", async () => {
    const t = start(), b = await boss(t), make = (holds?: object) => said(t.mutation(i.localMcp.create, { ...at(b), kind: "work", label: "x", app: APP, input: "{}", steps: 1, ...(holds ? { holds } : {}) } as never));
    await create(t, b); expect(await make()).toMatch(/^invalid/); expect(await make({ what: "work", id: A, hold: "h1" })).toMatch(/^gone/);
    await t.mutation(i.works.claim, { ...at(b), uuid: A, hold: "h1", chat: APP }); expect(await make({ what: "work", id: A, hold: "h9" })).toMatch(/^gone/); expect(await make({ what: "work", id: A, hold: "h1" })).toBe("ok"); expect(await make({ what: "work", id: A, hold: "h1" })).toMatch(/^gone/);
  });
  test("cancelled or failed, it stops, and goes on credits only when somebody says so", async () => {
    const t = start(), b = await boss(t), job = await handed(t, b); await ask(t, b, job, 1, '{"r0":"secret"}'); await t.mutation(i.localMcp.cancel, { ...at(b), uuid: job });
    expect(await get(t, b)).toMatchObject({ status: "stopped", error: null, chat: APP, job: null }); expect(await jobOf(t, b, job)).toMatchObject({ status: "cancelled", answers: "{}" }); expect(await said(finish(t, b, job))).toMatch(/^gone/);
    const again = (more: object) => t.mutation(i.works.claim, { ...at(b), uuid: A, hold: "h2", ...more });
    expect(await said(again({}))).toBe("invalid: Claude Desktop was doing this. Choose who does it now."); expect(await said(again({ credit: true }))).toMatch(/^credit/); // the team has none
    expect(await again({ chat: "ChatGPT" })).toBe(true); const next = await t.mutation(i.localMcp.create, { ...at(b), kind: "work", label: "x", app: "ChatGPT", input: "{}", steps: 1, holds: { what: "work", id: A, hold: "h2" } });
    await t.mutation(i.localMcp.save, { ...at(b), uuid: next, answers: "{}", step: 3, error: "ChatGPT gave answers that couldn’t be used. Try again." }); expect(await get(t, b)).toMatchObject({ status: "stopped", error: "ChatGPT gave answers that couldn’t be used. Try again.", chat: "ChatGPT" });
  });
  test("whoever began it or an admin stops it, from a browser too", async () => {
    const t = start(), b = await boss(t), mia = await join(t, "mia@x.test", { into: b }), leo = await join(t, "leo@x.test", { into: b }), job = await handed(t, mia), stop = (w: Who) => said(t.mutation(i.works.halt, { ...at(w, w.token), uuid: A }));
    expect((await get(t, leo, leo.token)).job).toEqual({ uuid: job, mine: false, by: "mia", mayStop: false }); expect(await stop(leo)).toMatch(/^forbidden/); expect(await stop(b)).toBe("ok"); expect(await get(t, mia)).toMatchObject({ status: "stopped" }); expect((await jobOf(t, mia, job)).status).toBe("cancelled"); expect(await stop(b)).toBe("ok");
  });
  test("deleting it ends the job, and leaves none of its words behind", async () => {
    const t = start(), b = await boss(t), job = await handed(t, b); await ask(t, b, job, 1, '{"r0":"secret"}'); await t.mutation(i.works.remove, { ...at(b), uuid: A }); expect(await jobOf(t, b, job)).toMatchObject({ status: "cancelled", answers: "{}", question: null });
    expect(await t.mutation(i.localMcp.next, { ...at(b), app: APP })).toEqual({ none: true });
  });
  test("one that was being read when the server stopped can be taken up again", async () => {
    const t = start(), b = await boss(t); await create(t, b); await t.mutation(i.works.claim, { ...at(b), uuid: A, hold: "h1", chat: APP }); expect(await get(t, b)).toMatchObject({ status: "working", job: null }); vi.setSystemTime(NOW + HOUR); expect(await get(t, b)).toMatchObject({ status: "stopped" });
  });
  test("a shared page is told whose AI made it, and Spending shows a line for nothing", async () => {
    const t = start(), b = await boss(t), job = await handed(t, b); await finish(t, b, job); await t.mutation(i.localMcp.save, { ...at(b), uuid: job, answers: "{}", step: 1, result: "{}" });
    const { share } = await t.mutation(i.works.share, { ...at(b), uuid: A, on: true }); expect(await t.query(i.works.view, { share: share!, host: null })).toMatchObject({ chat: "ChatGPT" });
    expect((await t.query(i.spending.list, { ...at(b), from: NOW - DAY, to: NOW + DAY })).lines).toMatchObject([{ kind: "copy", label: "Worked on an email", amount: 0, chat: APP }]);
  });
  test("answers too heavy for one row are refused in words", async () => {
    const t = start(), b = await boss(t), job = await handed(t, b); expect(await said(ask(t, b, job, 1, JSON.stringify("語".repeat(330_000))))).toBe("invalid: That answer is too long.");
  });
});

describe("the draft of a brief", () => {
  const where = (w: Who, token?: string) => ({ ...at(w, token), host: HOST }), of = (t: T, w: Who, token?: string) => t.query(i.briefs.get, where(w, token)), draft = JSON.stringify({ sells: { text: "Rings", from: { url: "https://shop.example/", quote: "Rings" } } });
  const drafted = async (t: T, w: Who, hold = "h1") => { expect(await t.mutation(i.briefs.begin, { ...where(w), hold, chat: APP })).toBe(true); return await t.mutation(i.localMcp.create, { ...at(w), kind: "brief", label: "Drafted the brief of shop.example", app: APP, input: JSON.stringify({ kind: "brief", host: HOST, pages: ["words of the website"] }), steps: 1, holds: { what: "brief", id: HOST, hold } }); };
  test("waits for the chat app, blocks a second one, and is kept once", async () => {
    const t = start(), b = await boss(t), job = await drafted(t, b); vi.setSystemTime(NOW + 5 * HOUR);
    expect(await of(t, b)).toMatchObject({ drafting: true, chat: APP, job: { uuid: job, mine: true, mayStop: true } }); expect(await said(t.mutation(i.briefs.begin, { ...where(b), hold: "h2", chat: APP }))).toBe("ok"); expect(await t.mutation(i.briefs.begin, { ...where(b), hold: "h2", chat: APP })).toBe(false);
    const keep = () => t.mutation(i.briefs.keep, { ...where(b), hold: job, draft }); await keep(); await t.mutation(i.briefs.type, { ...where(b), part: "sells", text: "Silver rings" }); await keep(); // the answer came twice: what was typed meanwhile stays
    expect(await of(t, b)).toMatchObject({ drafting: false, drafted: true, job: null, brief: { sells: { text: "Silver rings" } } }); await t.mutation(i.localMcp.save, { ...at(b), uuid: job, answers: "{}", step: 1, result: "{}" });
    expect((await jobOf(t, b, job)).input).not.toContain("words of the website"); expect((await t.query(i.spending.list, { ...at(b), from: NOW - DAY, to: NOW + DAY })).lines).toMatchObject([{ kind: "critics", amount: 0, chat: APP }]);
  });
  test("only from the Mac app, and stopped it frees the brief", async () => {
    const t = start(), b = await boss(t); expect(await said(t.mutation(i.briefs.begin, { ...where(b, b.token), hold: "h1", chat: APP }))).toMatch(/^forbidden/);
    const job = await drafted(t, b); await t.mutation(i.localMcp.cancel, { ...at(b), uuid: job }); expect(await of(t, b)).toMatchObject({ drafting: false, error: null, job: null }); expect(await said(t.mutation(i.briefs.keep, { ...where(b), hold: job, draft }))).toMatch(/^gone/);
    const two = await drafted(t, b, "h2"); await t.mutation(i.localMcp.save, { ...at(b), uuid: two, answers: "{}", step: 3, error: "No use." }); expect(await of(t, b)).toMatchObject({ drafting: false, error: "No use." });
    const three = await drafted(t, b, "h3"); await t.mutation(i.briefs.halt, where(b, b.token)); expect(await of(t, b)).toMatchObject({ drafting: false }); expect((await jobOf(t, b, three)).status).toBe("cancelled");
  });
});
