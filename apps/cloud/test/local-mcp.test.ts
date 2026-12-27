// Local MCP: who may use it, the jobs a chat app picks up, and that none of it ever reaches the paid API.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, totpAt } from "../convex/lib";
import { CREDIT, DOLLAR } from "../convex/money";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test,sue@climbos.test", SITE_URL: "https://climbos.test" });
  delete process.env.OWNER_EMAILS;
});
afterEach(() => { vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = e.data; return (typeof d === "string" ? JSON.parse(d) : d)?.code ?? String(e); });
type Who = { token: string; team: Id<"teams">; secret: string; email: string; user: Id<"users"> };

/** Signs up in the browser, with a team of their own. */
async function join(t: T, email: string, name: string): Promise<Who> {
  await t.run(async (c) => { if (!(await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique())) await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email && /^\d{6}/.test(m.subject)).at(-1)!);
  const r = await t.action(i.auth.choose, { email, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: email, client: "web", device: "Test" });
  if (!r.ok) throw new Error(r.message);
  const { secret } = await t.mutation(i.auth.beginTotp, { token: r.token });
  await t.mutation(i.auth.confirmTotp, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name });
  const { createTeam } = await import("../convex/teams");
  const user = await t.run(async (c) => { const u = (await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique())!; if (!u.lastTeam) await c.db.patch(u._id, { lastTeam: await createTeam(c, u._id, `${name}'s team`) }); return u._id; });
  return { token: r.token, team: (await t.query(i.auth.me, { token: r.token })).team as Id<"teams">, secret, email, user };
}
/** Signs in to the Mac app: null when the Mac app isn't theirs. */
async function mac(t: T, w: Who, team = w.team): Promise<Who | null> {
  const r = await t.action(i.auth.enter, { email: w.email, password: "three plain copper spoons", ip: `${w.email}-mac`, client: "mac", device: "Mac" });
  if (!r.ok) return null;
  later(30_000);
  await t.mutation(i.auth.checkSecond, { token: r.token, code: await totpAt(w.secret, Math.floor(Date.now() / 30_000)) });
  return { ...w, token: r.token, team };
}
/** A fresh authenticator code, as Admin asks for. */
async function prove(t: T, w: Who) { later(30_000); await t.mutation(i.auth.checkSecond, { token: w.token, code: await totpAt(w.secret, Math.floor(Date.now() / 30_000)) }); }
async function add(t: T, by: Who, email: string, role: "member" | "viewer" | "admin", name: string): Promise<Who> {
  await t.mutation(i.teams.invite, { token: by.token, team: by.team, email, role });
  const p = await join(t, email, name), invite = (await t.query(i.auth.me, { token: p.token })).invites?.find((x) => x.team === by.team || x.role === role);
  if (invite) await t.mutation(i.teams.answerInvite, { token: p.token, id: invite.id, accept: true });
  return { ...p, team: by.team };
}
const at = (w: Who) => ({ token: w.token, team: w.team });
const job = (w: Who, label = "Created 3 visitors") => ({ token: w.token, team: w.team, kind: "visitors" as const, label, app: "Claude Desktop", input: JSON.stringify({ audience: "bakers", count: 3 }), steps: 1 });
const chatTest = (w: Who, uuid = crypto.randomUUID()) => ({ token: w.token, team: w.team, uuid, body: "{}", host: "shop.com", visitors: 20, limit: 5 * DOLLAR, date: Date.now(), source: "chat" as const, place: "mac" as const, chat: "Claude Desktop" });

describe("who has local MCP and the Mac app", () => {
  test("on by default only for the platform owner and the platform owner's teams", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", "Boss"), sue = await join(t, "sue@climbos.test", "Sue"), ann = await join(t, "ann@example.com", "Ann");
    const bossMac = (await mac(t, boss))!;
    expect(await t.query(i.localMcp.status, at(bossMac))).toMatchObject({ on: true, canStart: true });
    // Other staff have no Mac app: it is for the owner and the owner's own teams.
    expect(await mac(t, sue)).toBeNull();
    // Everyone else: no Mac app at all, and nothing shows in the browser either.
    expect(await mac(t, ann)).toBeNull();
    expect(await t.query(i.localMcp.status, at(ann))).toEqual({ on: false, mac: false });
    expect(await t.query(i.localMcp.status, at(boss))).toEqual({ on: false, mac: false }); // the browser never shows it, even to the owner
  });

  test("the Mac app is for the owner's own teams, where local MCP can be turned off for all or one, and it ends with leaving the team", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", "Boss"), sue = await join(t, "sue@climbos.test", "Sue"), max = await add(t, boss, "max@example.com", "member", "Max"), ann = await join(t, "ann@example.com", "Ann");
    const set = (a: { user?: Id<"users">; on: boolean | null }, by = boss, team = boss.team) => t.mutation(i.localMcp.adminSet, { token: by.token, team, ...a });
    // Changes need a fresh authenticator code, and the owner. No other team can be given any of it.
    later(11 * 60_000);
    expect(await code(set({ on: false }))).toBe("prove");
    await prove(t, boss); await prove(t, ann); await prove(t, sue);
    expect(await code(set({ on: false }, ann))).toBe("not_found"); expect(await code(set({ on: false }, sue))).toBe("forbidden");
    expect(await code(set({ on: true }, boss, ann.team))).toBe("invalid"); expect(await mac(t, ann)).toBeNull();
    // An old switch from before means nothing any more.
    await t.run(async (c) => { await c.db.patch(ann.team, { macApp: true }); }); expect(await mac(t, ann)).toBeNull();
    const maxMac = (await mac(t, max))!;
    expect(await t.query(i.localMcp.status, at(maxMac))).toMatchObject({ on: true });
    await set({ user: max.user, on: false });
    expect(await t.query(i.localMcp.status, at(maxMac))).toEqual({ on: false, mac: true });
    expect(await code(t.mutation(i.localMcp.create, job(maxMac)))).toBe("forbidden");
    await set({ user: max.user, on: null });
    expect(await t.query(i.localMcp.status, at(maxMac))).toMatchObject({ on: true });
    await prove(t, boss); await set({ on: false });
    expect(await t.query(i.localMcp.status, at(maxMac))).toEqual({ on: false, mac: true });
    const view = await t.query(i.localMcp.adminOf, { token: boss.token, team: boss.team });
    expect(view).toMatchObject({ localMcp: false });
    expect(view.people.find((p) => p.id === max.user)).toMatchObject({ localMcp: null, has: false });
    expect((await t.run(async (c) => await c.db.query("audit").collect())).filter((a) => a.what.includes("local MCP")).length).toBe(3);
    // Leaving the team ends the Mac app at once.
    await t.run(async (c) => { const m = (await c.db.query("members").collect()).find((x) => x.user === max.user && x.team === boss.team)!; await c.db.delete(m._id); });
    expect(await code(t.query(i.auth.me, { token: maxMac.token }))).toBe("signed_out");
    expect(await mac(t, max)).toBeNull();
  });

  test("viewers read but can't start, and a browser session can't use any of it", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", "Boss"), vic = await add(t, boss, "vic@example.com", "viewer", "Vic");
    const vicMac = (await mac(t, vic, boss.team))!, bossMac = (await mac(t, boss))!;
    expect(await t.query(i.localMcp.status, at(vicMac))).toMatchObject({ on: true, canStart: false });
    expect(await code(t.mutation(i.localMcp.create, job(vicMac)))).toBe("forbidden");
    expect(await code(t.mutation(i.runs.create, chatTest(vicMac)))).toBe("forbidden");
    const uuid = await t.mutation(i.localMcp.create, job(bossMac));
    expect((await t.query(i.localMcp.list, at(vicMac))).map((j) => j.uuid)).toEqual([uuid]);
    expect(await code(t.mutation(i.localMcp.next, { ...at(vicMac), app: "Claude Desktop" }))).toBe("forbidden");
    // The same person in a browser: refused.
    expect(await code(t.mutation(i.localMcp.create, job(boss)))).toBe("forbidden");
    expect(await code(t.query(i.localMcp.list, at(boss)))).toBe("forbidden");
  });
});

describe("the job queue", () => {
  test("waits, is taken, answered step by step and finished; a finished job doesn't change", async () => {
    const t = start(), boss = (await mac(t, await join(t, "boss@climbos.test", "Boss")))!;
    expect(await t.mutation(i.localMcp.next, { ...at(boss), app: "Claude Desktop" })).toEqual({ none: true });
    const uuid = await t.mutation(i.localMcp.create, { ...job(boss), steps: 2 });
    // Without a question yet there is nothing to hand out.
    expect(await t.mutation(i.localMcp.next, { ...at(boss), app: "Claude Desktop" })).toEqual({ none: true });
    await t.mutation(i.localMcp.save, { ...at(boss), uuid, answers: "{}", step: 0, question: JSON.stringify({ text: "Q1" }) });
    const got = await t.mutation(i.localMcp.next, { ...at(boss), app: "Claude Code" });
    expect(got).toMatchObject({ job: { uuid, status: "working", app: "Claude Code", step: 0, steps: 2, question: JSON.stringify({ text: "Q1" }) } });
    expect((await t.query(i.auth.me, { token: boss.token })) && (await t.query(i.localMcp.status, at(boss)))).toMatchObject({ seen: { app: "Claude Code" } });
    await t.mutation(i.localMcp.save, { ...at(boss), uuid, answers: JSON.stringify({ a: 1 }), step: 1, question: JSON.stringify({ text: "Q2" }) });
    const done = await t.mutation(i.localMcp.save, { ...at(boss), uuid, answers: JSON.stringify({ a: 1, b: 2 }), step: 2, result: JSON.stringify({ people: 3 }) });
    expect(done).toMatchObject({ status: "done", question: null, result: JSON.stringify({ people: 3 }) });
    expect(await code(t.mutation(i.localMcp.save, { ...at(boss), uuid, answers: "{}", step: 3, question: "{}" }))).toBe("invalid");
    expect(await t.mutation(i.localMcp.next, { ...at(boss), app: "Claude Code" })).toEqual({ none: true });
  });

  test("a chat app that went away leaves the job waiting; asking again hands it out again; cancelled jobs stop", async () => {
    const t = start(), boss = (await mac(t, await join(t, "boss@climbos.test", "Boss")))!;
    const uuid = await t.mutation(i.localMcp.create, job(boss));
    await t.mutation(i.localMcp.save, { ...at(boss), uuid, answers: "{}", step: 0, question: "{}" });
    await t.mutation(i.localMcp.next, { ...at(boss), app: "Claude Desktop" });
    later(3 * 60 * 60_000); // hours later, the plan's limit reset
    expect(await t.query(i.localMcp.get, { ...at(boss), uuid })).toMatchObject({ status: "working", error: null });
    expect(await t.mutation(i.localMcp.next, { ...at(boss), app: "ChatGPT" })).toMatchObject({ job: { uuid, app: "ChatGPT" } });
    await t.mutation(i.localMcp.cancel, { ...at(boss), uuid });
    expect(await t.mutation(i.localMcp.next, { ...at(boss), app: "ChatGPT" })).toEqual({ none: true });
    expect(await code(t.mutation(i.localMcp.save, { ...at(boss), uuid, answers: "{}", step: 1, result: "{}" }))).toBe("invalid");
  });

  test("customer notes in a visitors job are forgotten once the job ends", async () => {
    const t = start(), boss = (await mac(t, await join(t, "boss@climbos.test", "Boss")))!;
    const input = JSON.stringify({ kind: "visitors", audience: "bakers", count: 3, evidence: "They left because delivery was slow.", basedOn: "Pasted notes, about 6 words." });
    const stored = async (uuid: string) => JSON.parse((await t.query(i.localMcp.get, { ...at(boss), uuid })).input) as Record<string, unknown>;
    const done = await t.mutation(i.localMcp.create, { ...job(boss), input });
    await t.mutation(i.localMcp.save, { ...at(boss), uuid: done, answers: "{}", step: 0, question: "{}" });
    expect((await stored(done)).evidence).toBe("They left because delivery was slow.");
    await t.mutation(i.localMcp.save, { ...at(boss), uuid: done, answers: "{}", step: 1, result: "{}" });
    expect(await stored(done)).toEqual({ kind: "visitors", audience: "bakers", count: 3, basedOn: "Pasted notes, about 6 words." });
    const failed = await t.mutation(i.localMcp.create, { ...job(boss), input });
    await t.mutation(i.localMcp.save, { ...at(boss), uuid: failed, answers: "{}", step: 0, error: "Nope" });
    expect((await stored(failed)).evidence).toBeUndefined();
    const cancelled = await t.mutation(i.localMcp.create, { ...job(boss), input });
    await t.mutation(i.localMcp.cancel, { ...at(boss), uuid: cancelled });
    expect((await stored(cancelled)).evidence).toBeUndefined();
  });

  test("notes a chat app never took are deleted after 2 hours, and the job fails", async () => {
    const t = start(), boss = (await mac(t, await join(t, "boss@climbos.test", "Boss")))!;
    const noted = JSON.stringify({ kind: "visitors", audience: "bakers", count: 3, evidence: "They left because delivery was slow.", basedOn: "Pasted notes." });
    const old = await t.mutation(i.localMcp.create, { ...job(boss), input: noted });
    await t.mutation(i.localMcp.save, { ...at(boss), uuid: old, answers: "{}", step: 0, question: JSON.stringify({ text: "delivery was slow" }) });
    const plain = await t.mutation(i.localMcp.create, job(boss));
    await t.mutation(i.localMcp.save, { ...at(boss), uuid: plain, answers: "{}", step: 0, question: "{}" });
    later(90 * 60_000);
    const fresh = await t.mutation(i.localMcp.create, { ...job(boss), input: noted });
    later(31 * 60_000);
    await t.mutation(i.localMcp.forgetOldNotes, {});
    const read = (uuid: string) => t.query(i.localMcp.get, { ...at(boss), uuid });
    const gone = await read(old);
    expect(gone).toMatchObject({ status: "failed", question: null, error: expect.stringContaining("2 hours") });
    expect(JSON.parse(gone.input)).toEqual({ kind: "visitors", audience: "bakers", count: 3, basedOn: "Pasted notes." });
    expect(await read(plain)).toMatchObject({ status: "waiting", question: "{}" });
    expect(JSON.parse((await read(fresh)).input).evidence).toBe("They left because delivery was slow.");
  });

  test("only the person who started a job sees its question and what it holds", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", "Boss"), ann = await add(t, boss, "ann@example.com", "member", "Ann");
    const bossMac = (await mac(t, boss))!, annMac = (await mac(t, ann, boss.team))!;
    const uuid = await t.mutation(i.localMcp.create, { ...job(bossMac), input: JSON.stringify({ kind: "visitors", audience: "bakers", count: 3, evidence: "Secret notes." }) });
    await t.mutation(i.localMcp.save, { ...at(bossMac), uuid, answers: JSON.stringify({ a: 1 }), step: 0, question: JSON.stringify({ text: "Secret notes." }) });
    expect((await t.query(i.localMcp.list, at(bossMac)))[0]).toMatchObject({ uuid, question: JSON.stringify({ text: "Secret notes." }) });
    expect((await t.query(i.localMcp.list, at(annMac)))[0]).toMatchObject({ uuid, question: null });
    expect(await t.query(i.localMcp.get, { ...at(annMac), uuid })).toMatchObject({ uuid, question: null, input: "{}", answers: "{}" });
    expect(JSON.parse((await t.query(i.localMcp.get, { ...at(bossMac), uuid })).input).evidence).toBe("Secret notes.");
  });

  test("teams stay apart, and only the person who started a job answers it", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", "Boss"), ann = await add(t, boss, "ann@example.com", "member", "Ann");
    const bossMac = (await mac(t, boss))!, annMac = (await mac(t, ann, boss.team))!;
    const uuid = await t.mutation(i.localMcp.create, job(bossMac));
    await t.mutation(i.localMcp.save, { ...at(bossMac), uuid, answers: "{}", step: 0, question: "{}" });
    // Ann sees it in the team, but her chat app doesn't pick it up and she can't answer it.
    expect(await t.query(i.localMcp.get, { ...at(annMac), uuid })).toMatchObject({ uuid });
    expect(await t.mutation(i.localMcp.next, { ...at(annMac), app: "Claude Desktop" })).toEqual({ none: true });
    expect(await code(t.mutation(i.localMcp.save, { ...at(annMac), uuid, answers: "{}", step: 1, result: "{}" }))).toBe("forbidden");
    // From another team, it doesn't exist.
    const other = (await mac(t, boss, (await t.run(async (c) => { const { createTeam } = await import("../convex/teams"); return await createTeam(c, boss.user, "Second"); }))))!;
    expect(await code(t.query(i.localMcp.get, { ...at(other), uuid }))).toBe("not_found");
    expect(await t.query(i.localMcp.list, at(other))).toEqual([]);
  });
});

describe("tests a chat app plays", () => {
  test("start without credit, wait for the chat app, and never reach the paid API", async () => {
    const t = start(), boss = (await mac(t, await join(t, "boss@climbos.test", "Boss")))!;
    const uuid = crypto.randomUUID();
    // No credit at all: a chat test still starts, with up to 50 visitors.
    const r = await t.mutation(i.runs.create, chatTest(boss, uuid));
    expect(r).toMatchObject({ status: "queued", place: "mac", source: "chat", chat: "Claude Desktop", visitors: 20 });
    expect(await code(t.mutation(i.runs.create, { ...chatTest(boss), place: "cloud" }))).toBe("invalid");
    expect(await code(t.mutation(i.runs.create, { ...chatTest(boss), signedIn: true }))).toBe("invalid");
    // The chat app asks for work and gets the test; the Mac app takes it.
    expect(await t.mutation(i.localMcp.next, { ...at(boss), app: "Claude Desktop" })).toEqual({ test: uuid, host: "shop.com" });
    const taken = await t.mutation(i.runs.take, { token: boss.token, team: boss.team, uuid });
    // Whoever asks, climbOS won't call Claude for it: not with the lease, not with a person's token.
    expect(await code(t.mutation(i.credits.reserve, { by: { lease: taken.lease }, run: uuid, ref: "r1", model: "claude-opus-5-5", estimate: 1000, pastLimit: false }))).toBe("chat");
    expect(await code(t.mutation(i.credits.reserve, { by: { token: boss.token, team: boss.team }, run: uuid, ref: "r2", model: "claude-opus-5-5", estimate: 1000, pastLimit: false }))).toBe("chat");
    // The chat app went quiet: the Mac gives it back and it waits, for days if need be.
    await t.mutation(i.runs.letGo, { uuid, lease: taken.lease, paused: false });
    later(3 * 86_400_000);
    await t.run(async (c) => { const { dropLostMacs } = await import("../convex/runs"); await dropLostMacs(c); });
    expect(await t.mutation(i.localMcp.next, { ...at(boss), app: "Claude Desktop" })).toEqual({ test: uuid, host: "shop.com" });
    // A test the person paused stays with them.
    await t.mutation(i.runs.control, { token: boss.token, team: boss.team, uuid, command: "pause" });
    expect(await t.mutation(i.localMcp.next, { ...at(boss), app: "Claude Desktop" })).toEqual({ none: true });
  });

  test("need credits only for listening to a film, which is climbOS's to do", async () => {
    const t = start(), boss = (await mac(t, await join(t, "boss@climbos.test", "Boss")))!, credits = (n: number) => t.run(async (c) => { await c.db.patch(boss.team, { balance: n * CREDIT }); });
    const film = { setup: { personas: Array(20).fill({}), subject: { type: "video", title: "Film", files: [], fields: { link: "https://www.youtube.com/watch?v=abcdefghijk", seconds: "600" } } } }, tale = { setup: { ...film.setup, subject: { type: "idea", title: "Idea", files: [], fields: {} } } };
    // Not before the release, whoever plays it.
    expect(await code(t.mutation(i.runs.create, { ...chatTest(boss), body: JSON.stringify(tale) }))).toBe("invalid");
    process.env.CLIMBOS_COMING = "1";
    try {
      expect(await code(t.mutation(i.runs.create, { ...chatTest(boss), body: JSON.stringify(tale) }))).toBe("ok");
      expect(await code(t.mutation(i.runs.create, { ...chatTest(boss), body: JSON.stringify(film) }))).toBe("credit");
      await credits(2000);
      const uuid = crypto.randomUUID();
      expect(await code(t.mutation(i.runs.create, { ...chatTest(boss, uuid), body: JSON.stringify(film), limit: 20 * DOLLAR }))).toBe("ok");
      const { lease } = await t.mutation(i.runs.take, { token: boss.token, team: boss.team, uuid, plays: ["reads"] }), ask = (more: object) => t.mutation(i.credits.reserve, { by: { lease }, run: uuid, ref: crypto.randomUUID(), model: "gemini-3.8-flash", estimate: 1000, pastLimit: false, ...more } as never);
      expect(await ask({ job: "listen" })).toMatchObject({ ok: true, key: null });
      expect(await code(ask({ job: "visitors", model: "claude-opus-5-6" }))).toBe("chat");
    } finally { delete process.env.CLIMBOS_COMING; }
  });

  test("someone whose local MCP is off can't start one; the Mac app alone isn't enough", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", "Boss"), ann = await add(t, boss, "ann@example.com", "member", "Ann");
    await prove(t, boss);
    await t.mutation(i.localMcp.adminSet, { token: boss.token, team: boss.team, user: ann.user, on: false });
    const annMac = (await mac(t, ann, boss.team))!;
    expect(await code(t.mutation(i.runs.create, chatTest(annMac)))).toBe("forbidden");
    await prove(t, boss);
    await t.mutation(i.localMcp.adminSet, { token: boss.token, team: boss.team, user: ann.user, on: null });
    expect(await t.mutation(i.runs.create, chatTest(annMac))).toMatchObject({ source: "chat" });
  });

  test("Spending shows chat work as $0 rows that name the chat app", async () => {
    const t = start(), boss = (await mac(t, await join(t, "boss@climbos.test", "Boss")))!;
    await t.mutation(i.runs.create, chatTest(boss));
    const uuid = await t.mutation(i.localMcp.create, job(boss, "Created 3 visitors"));
    await t.mutation(i.localMcp.save, { ...at(boss), uuid, answers: "{}", step: 1, result: "{}" });
    const unfinished = await t.mutation(i.localMcp.create, job(boss, "Asked 4 visitors"));
    expect(unfinished).toBeTruthy();
    const { lines } = await t.query(i.spending.list, { token: boss.token, team: boss.team, from: Date.now() - 86_400_000, to: Date.now() + 1000 });
    expect(lines.map((l) => ({ label: l.label, amount: l.amount, chat: l.chat }))).toEqual(expect.arrayContaining([
      { label: "Tested shop.com", amount: 0, chat: "Claude Desktop" }, { label: "Created 3 visitors", amount: 0, chat: "Claude Desktop" },
    ]));
    // The rest of its work too, each under its own kind.
    for (const [kind, as] of [["suggest", "visitors"], ["translate", "translate"], ["rewrite", "rewrite"]] as const) {
      const other = await t.mutation(i.localMcp.create, { ...job(boss, `Did ${kind}`), kind });
      await t.mutation(i.localMcp.save, { ...at(boss), uuid: other, answers: "{}", step: 1, result: "{}" });
      const { lines: all } = await t.query(i.spending.list, { token: boss.token, team: boss.team, from: Date.now() - 86_400_000, to: Date.now() + 1000 });
      expect(all.find((l) => l.label === `Did ${kind}`)).toMatchObject({ kind: as, amount: 0, chat: "Claude Desktop" });
    }
    expect(lines.some((l) => l.label === "Asked 4 visitors")).toBe(false);
    expect(await t.run(async (c) => (await c.db.query("usage").collect()).length)).toBe(0);
  });
});

describe("review fixes", () => {
  const study = (w: Who) => ({
    token: w.token, team: w.team, uuid: crypto.randomUUID(), host: "shop.com", date: Date.now(), source: "chat" as const, chat: "Claude Desktop",
    tests: ["Bakers", "Students"].map((name, n) => ({ uuid: crypto.randomUUID(), body: "{}", visitors: 5, limit: 5 * DOLLAR, audience: { set: `set-${n}`, name } })),
  });

  test("a chat test starts and is taken only from the Mac app's own session, never a browser or an API key", async () => {
    const t = start(), web = await join(t, "boss@climbos.test", "Boss"), boss = (await mac(t, web))!;
    // The same person, with every switch on, in a browser.
    expect(await code(t.mutation(i.runs.create, chatTest({ ...boss, token: web.token })))).toBe("forbidden");
    expect(await code(t.mutation(i.studies.create, study({ ...boss, token: web.token })))).toBe("forbidden");
    expect(await code(t.mutation(i.runs.create, chatTest({ ...boss, token: "cos_not_a_real_key" })))).not.toBe("ok");
    const uuid = crypto.randomUUID();
    await t.mutation(i.runs.create, chatTest(boss, uuid));
    expect(await code(t.mutation(i.runs.take, { token: web.token, team: web.team, uuid }))).toBe("forbidden");
    expect(await t.mutation(i.runs.take, { token: boss.token, team: boss.team, uuid })).toMatchObject({ lease: expect.any(String) });
    // An audience test a chat app plays, from the Mac app: no credit needed.
    expect(await code(t.mutation(i.studies.create, study(boss)))).toBe("ok");
  });

  test("an answer is worked through once: a second one to the same question is turned away until the first is kept", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", "Boss"), ann = await add(t, boss, "ann@example.com", "member", "Ann");
    const bossMac = (await mac(t, boss))!, annMac = (await mac(t, ann, boss.team))!;
    const uuid = await t.mutation(i.localMcp.create, job(bossMac));
    await t.mutation(i.localMcp.save, { ...at(bossMac), uuid, answers: "{}", step: 0, question: "Q1" });
    // Someone else in the team can't hold it, so their answer never writes anything.
    expect(await code(t.mutation(i.localMcp.hold, { ...at(annMac), uuid, step: 0 }))).toBe("forbidden");
    expect(await t.mutation(i.localMcp.hold, { ...at(bossMac), uuid, step: 0 })).toEqual({ question: "Q1", answers: "{}", input: expect.any(String) });
    expect(await code(t.mutation(i.localMcp.hold, { ...at(bossMac), uuid, step: 0 }))).toBe("taken");
    expect(await code(t.mutation(i.localMcp.hold, { ...at(bossMac), uuid, step: 1 }))).toBe("taken");
    // The web server crashed: the hold ends by itself, and the question can be answered again.
    later(6 * 60_000);
    await t.mutation(i.localMcp.hold, { ...at(bossMac), uuid, step: 0 });
    await t.mutation(i.localMcp.save, { ...at(bossMac), uuid, answers: "{\"a\":1}", step: 1, question: "Q2" });
    expect(await code(t.mutation(i.localMcp.hold, { ...at(bossMac), uuid, step: 0 }))).toBe("taken"); // the old question is gone
    await t.mutation(i.localMcp.hold, { ...at(bossMac), uuid, step: 1 });
    await t.mutation(i.localMcp.save, { ...at(bossMac), uuid, answers: "{}", step: 2, result: "{}" });
    expect(await code(t.mutation(i.localMcp.hold, { ...at(bossMac), uuid, step: 2 }))).toBe("invalid");
  });

  test("a job another chat app holds isn't handed to a second one until the first goes quiet", async () => {
    const t = start(), boss = (await mac(t, await join(t, "boss@climbos.test", "Boss")))!;
    const uuid = await t.mutation(i.localMcp.create, job(boss));
    await t.mutation(i.localMcp.save, { ...at(boss), uuid, answers: "{}", step: 0, question: "Q1" });
    expect(await t.mutation(i.localMcp.next, { ...at(boss), app: "Claude Desktop" })).toMatchObject({ job: { uuid } });
    expect(await t.mutation(i.localMcp.next, { ...at(boss), app: "ChatGPT" })).toEqual({ none: true });
    expect(await t.mutation(i.localMcp.next, { ...at(boss), app: "Claude Desktop" })).toMatchObject({ job: { uuid } }); // the same app gets it back
    later(31 * 60_000);
    expect(await t.mutation(i.localMcp.next, { ...at(boss), app: "ChatGPT" })).toMatchObject({ job: { uuid, app: "ChatGPT" } });
  });

  test("cancelling a matching job lets go of the audience test's claim, so Try again works", async () => {
    const t = start(), boss = (await mac(t, await join(t, "boss@climbos.test", "Boss")))!, s = study(boss);
    await t.mutation(i.studies.create, s);
    await t.run(async (c) => { for (const r of await c.db.query("runs").collect()) await c.db.patch(r._id, { status: "finished" }); });
    expect(await t.mutation(i.studies.claimMatching, { ...at(boss), uuid: s.uuid, again: true })).toBe("go");
    const uuid = await t.mutation(i.localMcp.create, { ...at(boss), kind: "match", label: "Matched findings", app: "Claude Desktop", input: JSON.stringify({ kind: "match", study: s.uuid }), steps: 1 });
    expect(await t.mutation(i.studies.claimMatching, { ...at(boss), uuid: s.uuid, again: true })).toBe("busy");
    await t.mutation(i.localMcp.cancel, { ...at(boss), uuid });
    expect(await t.mutation(i.studies.claimMatching, { ...at(boss), uuid: s.uuid, again: true })).toBe("go");
    // A kept result isn't undone by cancelling an older job.
    const again = await t.mutation(i.localMcp.create, { ...at(boss), kind: "match", label: "Matched findings", app: "Claude Desktop", input: JSON.stringify({ kind: "match", study: s.uuid }), steps: 1 });
    await t.mutation(i.studies.saveMatching, { ...at(boss), uuid: s.uuid, groups: [["a", "b"]] });
    await t.mutation(i.localMcp.cancel, { ...at(boss), uuid: again });
    expect(await t.mutation(i.studies.claimMatching, { ...at(boss), uuid: s.uuid, again: true })).toBe("done");
  });

  test("Admin lists a big team page by page", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", "Boss");
    await t.run(async (c) => {
      for (let n = 0; n < 230; n++) {
        const user = await c.db.insert("users", { email: `p${n}@example.com`, name: `P${n}`, staff: false, recovery: [], createdAt: Date.now() });
        await c.db.insert("members", { team: boss.team, user, role: "member", joinedAt: Date.now() });
      }
    });
    const first = await t.query(i.localMcp.adminOf, { token: boss.token, team: boss.team });
    expect(first).toMatchObject({ more: true });
    expect(first.people).toHaveLength(100);
    const all = await t.query(i.localMcp.adminOf, { token: boss.token, team: boss.team, limit: 300 });
    expect(all).toMatchObject({ more: false });
    expect(all.people).toHaveLength(231);
    expect(all.people.find((p) => p.email === "p229@example.com")).toMatchObject({ has: true });
  });
});
