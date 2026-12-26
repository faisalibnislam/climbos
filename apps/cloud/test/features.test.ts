import { convexTest } from "convex-test";
import { beforeEach, afterEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { changed, next, words } from "../convex/schedules";
import { earlierOf } from "../convex/same";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", POLAR_PRODUCTS: '{"10":"prod_10","30":"prod_30","50":"prod_50","100":"prod_100"}', POLAR_TOKEN: "t", POLAR_API: "https://polar.test", POLAR_ORG: "cherries", SITE_URL: "https://climbos.test" });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = e.data; return (typeof d === "string" ? JSON.parse(d) : d)?.code ?? /"code":"(\w+)"/.exec(String(e))?.[1] ?? String(e); }); // convex-test turns an error from inside an action into text
const settled = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

async function join(t: T, email: string) {
  await t.run(async (c) => { await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email).at(-1)!);
  const r = await t.action(i.auth.choose, { email, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: email, client: "web", device: "Test" });
  if (!r.ok) throw new Error(r.message);
  const { secret } = await t.mutation(i.auth.beginTotp, { token: r.token });
  await t.mutation(i.auth.confirmTotp, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: "Ann Lee" });
  const { createTeam } = await import("../convex/teams");
  await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique(); if (!u!.lastTeam) await c.db.patch(u!._id, { lastTeam: await createTeam(c, u!._id, "Ann’s team") }); });
  return { token: r.token, team: (await t.query(i.auth.me, { token: r.token })).team as Id<"teams"> };
}
async function credit(t: T, team: Id<"teams">, dollars: number) {
  const { post } = await import("../convex/credits");
  await t.run(async (c) => { await post(c, { team, ref: `t:${Math.random()}`, kind: "grant", amount: dollars * DOLLAR, note: "test" }); });
}
const mails = (t: T, to?: string) => t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => (!to || m.to === to) && !/^\d{6}/.test(m.subject)));
const body = (mode = "blind") => JSON.stringify({ setup: { mode } });
const runOf = (a: { token: string; team: Id<"teams"> }, more: object = {}) => ({ ...a, uuid: crypto.randomUUID(), body: body(), host: "example.com", visitors: 2, limit: 5 * DOLLAR, date: Date.now(), source: "web" as const, place: "cloud" as const, ...more });
/** Plays a waiting test to its end with a grade. */
async function play(t: T, score: number) {
  const c = (await t.mutation(i.runs.claim, {}))!;
  await t.mutation(i.runs.save, { uuid: c.uuid, by: { lease: c.lease }, status: "finished", score, headline: "Prices are\nhard to find", visits: [] });
  return c;
}
const weekly = (a: { token: string; team: Id<"teams"> }, more: object = {}) => ({ ...a, url: "https://example.com", host: "example.com", setup: JSON.stringify({ mode: "blind", signedIn: false, personas: [] }), visitors: 2, limit: 5 * DOLLAR, kind: "full" as const, every: "week" as const, firstAt: Date.now() + 60_000, drop: 10, signedIn: false, ...more });

describe("kinds of test", () => {
  test("a comparison starts both sides or neither, and shares the reasons to visit", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    const other = { uuid: crypto.randomUUID(), body: body("motivation"), host: "rival.com", relation: "competitor" as const }, args = runOf(a, { body: body("motivation"), other });
    expect(await code(t.mutation(i.runs.create, args))).toBe("credit");
    expect(await t.run((c) => c.db.query("runs").collect())).toHaveLength(0);
    await credit(t, a.team, 20);
    await t.mutation(i.runs.create, args);
    const both = await t.query(i.runs.pair, { ...a, pair: args.uuid });
    expect(both.map((r) => [r.host, r.side, r.relation])).toEqual([["example.com", 0, "competitor"], ["rival.com", 1, "competitor"]]);
    const first = (await t.mutation(i.runs.claim, {}))!;
    expect(first).toMatchObject({ host: "example.com", situations: null });
    expect(await t.mutation(i.runs.claim, {})).toBeNull(); // the reasons aren't written yet
    await t.mutation(i.runs.save, { uuid: first.uuid, by: { lease: first.lease }, visits: ["V01", "V02"].map((visit) => ({ visit, body: JSON.stringify({ situation: `why ${visit}` }) })) });
    expect(await t.mutation(i.runs.claim, {})).toMatchObject({ host: "rival.com", situations: { V01: "why V01", V02: "why V02" } });
  });
  test("a report is compared with the last one of its own kind", () => {
    const r = (o: object) => ({ host: "a.com", status: "finished", date: 1, ...o }), run = r({ date: 9, kind: "full" });
    const list = [r({ date: 8, kind: "quick", n: 1 }), r({ date: 7, relation: "versions", n: 2 }), r({ date: 6, status: "failed", n: 3 }), r({ date: 5, host: "b.com", n: 4 }), r({ date: 4, n: 5 })];
    expect(earlierOf(run, list)).toMatchObject({ n: 5 });
    expect(earlierOf({ ...run, relation: "versions" }, list)).toBeUndefined();
  });
  test("questions and translations stay with their test, and only with their team", async () => {
    const t = start(), a = await join(t, "ann@example.com"), b = await join(t, "bob@example.com");
    await credit(t, a.team, 20);
    const { uuid } = await t.mutation(i.runs.create, runOf(a));
    await t.mutation(i.afterwards.answered, { ...a, uuid, visit: "V01", question: "Why?", answer: "Because." });
    await t.mutation(i.afterwards.keep, { ...a, uuid, key: "language:es", body: "{}" });
    expect(await t.query(i.afterwards.questions, { ...a, uuid })).toMatchObject([{ visit: "V01", answer: "Because." }]);
    expect(await t.query(i.afterwards.languages, { ...a, uuid })).toEqual(["es"]);
    expect(await code(t.query(i.afterwards.questions, { ...b, uuid }))).toBe("not_found");
    expect(await code(t.mutation(i.afterwards.keep, { ...b, uuid, key: "language:fr", body: "{}" }))).toBe("not_found");
  });
});

describe("folders and schedules", () => {
  test("a scheduled test starts and warns when the grade drops; an old folder no longer emails its clients", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    // A folder made before folders were removed, with a client who still gets nothing.
    const folder = await t.mutation(i.folders.save, { ...a, name: "Acme" });
    await t.mutation(i.folders.save, { ...a, id: folder, send: true, clients: ["Client@Acme.com"] });
    await t.mutation(i.schedules.create, weekly(a, { folder }));
    await t.mutation(i.schedules.tick, {});
    expect(await t.mutation(i.runs.claim, {})).toBeNull(); // not yet
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await t.mutation(i.schedules.tick, {}); await settled(t);
    expect(await play(t, 85)).toMatchObject({ source: "schedule", folder: null });
    expect(await mails(t, "client@acme.com")).toHaveLength(0);
    expect(await mails(t, "ann@example.com")).toHaveLength(0);
    // A week later the grade is worse.
    vi.setSystemTime(Date.now() + 7 * 86_400_000);
    await t.mutation(i.schedules.tick, {}); await settled(t);
    await play(t, 74);
    expect((await mails(t, "ann@example.com")).map((m) => m.subject)).toEqual(["example.com dropped from B (85) to C (74)"]);
    expect(await mails(t, "client@acme.com")).toHaveLength(0);
    expect((await t.query(i.schedules.list, a))[0]!.grades.map((g) => g.score)).toEqual([85, 74]);
  });

  test("a schedule without credit says so once and tries again", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await t.mutation(i.schedules.create, weekly(a));
    for (let n = 0; n < 2; n++) { vi.setSystemTime(Date.now() + 7 * 86_400_000 + 60_000); await t.mutation(i.schedules.tick, {}); await settled(t); }
    expect((await mails(t)).map((m) => m.subject)).toEqual(["A scheduled test of example.com couldn’t start"]);
    expect((await t.query(i.schedules.list, a))[0]).toMatchObject({ on: true, problem: expect.stringContaining("This team has no credits left.") });
  });
  test("a website update starts one test, however often the host calls", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    let page = `<p>${"alpha beta gamma delta epsilon zeta eta theta iota kappa lambda omicron sigma tau upsilon phi chi psi omega one two three four five six seven eight nine ten eleven twelve".split(" ").join(" ")}</p>`;
    vi.stubGlobal("fetch", async () => new Response(page, { headers: { "content-type": "text/html" } }));
    await t.mutation(i.schedules.create, weekly(a, { every: "update" })); await settled(t);
    await play(t, 80); // the first one is what later tests are measured against
    const [s] = await t.query(i.schedules.list, a), hook = s!.hook.split("/").pop()!;
    expect(await t.mutation(i.schedules.updated, { hook })).toBe("later");
    expect(await code(t.mutation(i.schedules.updated, { hook: "nope" }))).toBe("not_found");
    vi.setSystemTime(Date.now() + 86_400_000 + 60_000);
    await t.mutation(i.schedules.tick, {}); await settled(t);
    await play(t, 80); // the update that had to wait
    vi.setSystemTime(Date.now() + 86_400_000 + 60_000);
    await t.mutation(i.schedules.tick, {}); await settled(t);
    expect(await t.mutation(i.runs.claim, {})).toBeNull(); // nothing changed
    page = page.replace("alpha beta gamma delta epsilon", "entirely different words about shoes");
    vi.setSystemTime(Date.now() + 86_400_000);
    await t.mutation(i.schedules.tick, {}); await settled(t);
    expect(await t.mutation(i.runs.claim, {})).toMatchObject({ source: "schedule" });
  });
  test("a schedule ends with its maker's place in the team, and months keep their day", async () => {
    const t = start(), a = await join(t, "ann@example.com"), b = await join(t, "bob@example.com");
    await credit(t, a.team, 50);
    await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", "bob@example.com")).unique(); await c.db.insert("members", { team: a.team, user: u!._id, role: "member", joinedAt: 0 }); });
    await t.mutation(i.schedules.create, weekly({ token: b.token, team: a.team }));
    await t.run(async (c) => { for (const m of await c.db.query("members").withIndex("by_team", (q) => q.eq("team", a.team)).collect()) if (m.role === "member") await c.db.delete(m._id); });
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await t.mutation(i.schedules.tick, {}); await settled(t);
    expect(await t.mutation(i.runs.claim, {})).toBeNull();
    expect((await t.query(i.schedules.list, a))[0]!.on).toBe(false);
    const jan31 = Date.UTC(2027, 0, 31, 9);
    expect(new Date(next({ every: "month", nextAt: jan31 }, jan31)).toISOString()).toBe("2027-02-28T09:00:00.000Z");
    expect(next({ every: "week", nextAt: jan31 }, jan31 + 1)).toBe(jan31 + 7 * 86_400_000);
  });
  test("an update is told apart from a new date", () => {
    const text = (extra: string) => `<html><script>var token=1</script><p>${"a quick brown fox jumps over lazy dogs while seven wizards mix potions beside rivers under silver moons and golden stars near quiet villages where children play happily until evening comes again ${extra}"}${extra}</p>`;
    expect(changed(words(text(" monday")), words(text(" tuesday")))).toBe(false);
    expect(words('<div id=app></div><script src="/assets/app-9f3.js?x=1"></script>')).toEqual(["app-9f3.js"]);
  });
  test("folders belong to one team", async () => {
    const t = start(), a = await join(t, "ann@example.com"), b = await join(t, "bob@example.com");
    const folder = await t.mutation(i.folders.save, { ...a, name: "Acme" });
    await credit(t, b.team, 20);
    expect(await code(t.mutation(i.folders.save, { ...b, id: folder, name: "Mine" }))).toBe("not_found");
    expect(await code(t.mutation(i.runs.create, runOf(b, { folder })))).toBe("not_found");
    expect(await code(t.mutation(i.folders.save, { ...a, id: folder, clients: ["not an address"] }))).toBe("invalid");
  });
});

describe("automatic top-up", () => {
  const spend = async (t: T, team: Id<"teams">, dollars: number) => t.run(async (c) => {
    const { topUpIfLow } = await import("../convex/topUp"), row = (await c.db.get(team))!;
    await c.db.patch(team, { balance: row.balance - dollars * DOLLAR });
    await topUpIfLow(c, (await c.db.get(team))!);
  });
  const polar = (finalize: () => number) => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const path = new URL(url).pathname; calls.push(path);
      const answer = (status: number, v: object = {}) => new Response(JSON.stringify(v), { status });
      if (path.endsWith("/payment-methods")) return answer(200, { items: [{ type: "card" }] });
      if (path.includes("/customers/external/")) return answer(200, { id: "cus_1" });
      if (path === "/v1/orders/") return answer(201, { id: `ord_${calls.filter((c) => c === "/v1/orders/").length}` });
      return answer(finalize());
    });
    return calls;
  };
  const on = (t: T, a: { token: string; team: Id<"teams"> }) => t.action(i.topUp.set, { ...a, pack: 10, below: 5 * DOLLAR, monthLimit: 20 * DOLLAR });
  const paid = (t: T, team: string, order: string) => t.mutation(i.credits.polarOrder, { order, product: "prod_10", team, paid: 1000, refunded: 0, isPaid: true, auto: true });

  test("buys once when credit runs low, and stops at the monthly limit", async () => {
    const t = start(), a = await join(t, "ann@example.com"), calls = polar(() => 200), orders = () => calls.filter((c) => c === "/v1/orders/").length;
    await credit(t, a.team, 12);
    await on(t, a); await settled(t);
    expect(orders()).toBe(0);
    await spend(t, a.team, 8); await spend(t, a.team, 1); await settled(t);
    expect(orders()).toBe(1);
    // The webhook is late: the same order is tried again, never a new one.
    vi.setSystemTime(Date.now() + 16 * 60_000);
    await spend(t, a.team, 1); await settled(t);
    expect(orders()).toBe(1);
    await paid(t, a.team, "ord_1"); await paid(t, a.team, "ord_1");
    expect((await t.query(i.credits.balance, a)).balance).toBe(12 * DOLLAR);
    await spend(t, a.team, 9); await settled(t);
    await paid(t, a.team, "ord_2");
    await spend(t, a.team, 10); await spend(t, a.team, 1); await settled(t);
    expect(orders()).toBe(2); // $20 this month
    expect((await mails(t)).map((m) => m.subject)).toEqual(["climbOS stopped topping up for this month"]);
  });
  test("a declined card stops it until someone tries again", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    let answer = 402;
    const calls = polar(() => answer);
    await credit(t, a.team, 6);
    await on(t, a);
    await spend(t, a.team, 3); await settled(t);
    await spend(t, a.team, 1); await settled(t);
    expect(calls.filter((c) => c.endsWith("/finalize"))).toHaveLength(1);
    expect((await t.query(i.credits.history, a)).topUp).toMatchObject({ payUrl: "https://polar.sh/cherries/portal/orders/ord_1/pay", problem: expect.stringMatching(/bank/) });
    answer = 200;
    await t.mutation(i.topUp.again, a); await settled(t);
    expect(calls.filter((c) => c === "/v1/orders/")).toHaveLength(1);
    expect(calls.filter((c) => c.endsWith("/finalize"))).toHaveLength(2);
  });
  test("only an admin with a fresh code can turn it on, and only with a saved card", async () => {
    const t = start(), a = await join(t, "ann@example.com"), b = await join(t, "bob@example.com");
    polar(() => 200);
    expect(await code(on(t, { token: b.token, team: a.team }))).toBe("not_found");
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));
    expect(await code(on(t, a))).toBe("no_card");
    vi.setSystemTime(Date.now() + 11 * 60_000);
    expect(await code(on(t, a))).toBe("prove");
  });
});

describe("send the fix", () => {
  const github = () => {
    const calls: { url: string; auth: string; body: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, o: { headers: Record<string, string>; body?: string }) => {
      calls.push({ url, auth: o.headers.authorization!, body: o.body ?? "" });
      return new Response(JSON.stringify(url.endsWith("/issues") ? { number: 12, html_url: "https://github.com/acme/site/issues/12" } : { has_issues: true }), { status: 200 });
    });
    return calls;
  };
  const secret = "github_pat_abcdefghijk";
  test("is off until staff turn it on, makes one task, and never gives the token back", async () => {
    const t = start(), a = await join(t, "ann@example.com"), boss = await join(t, "boss@climbos.test"), calls = github();
    await credit(t, a.team, 20);
    const connect = () => t.action(i.fixes.connect, { ...a, kind: "github", secret, repo: "https://github.com/acme/site" });
    expect((await t.query(i.teams.get, a)).fixes).toBeNull();
    expect(await code(connect())).toBe("forbidden");
    expect(await code(t.mutation(i.admin.allowFixes, { token: a.token, team: a.team, allowed: true }))).toBe("not_found");
    await t.mutation(i.admin.allowFixes, { token: boss.token, team: a.team, allowed: true });
    expect(await connect()).toBeNull();
    const { fixes } = await t.query(i.teams.get, a);
    expect(fixes).toMatchObject([{ kind: "github", label: "acme/site" }]);
    expect(JSON.stringify(await t.run((c) => c.db.query("trackers").collect()))).not.toContain(secret);
    const { uuid } = await t.mutation(i.runs.create, runOf(a)), sent = { ...a, uuid, finding: "F1", tracker: fixes![0]!.id, title: "Show the price", markdown: "Do it" };
    expect(await t.action(i.fixes.send, sent)).toEqual({ name: "#12", url: "https://github.com/acme/site/issues/12" });
    await t.action(i.fixes.send, sent);
    expect(calls.filter((c) => c.url === "https://api.github.com/repos/acme/site/issues")).toMatchObject([{ auth: `Bearer ${secret}` }]);
    expect(await t.query(i.fixes.of, { ...a, uuid })).toMatchObject([{ finding: "F1", name: "#12" }]);
    await t.mutation(i.admin.allowFixes, { token: boss.token, team: a.team, allowed: false });
    expect(await code(t.action(i.fixes.send, { ...sent, finding: "F2" }))).toBe("forbidden");
  });
  test("a failed task can be tried again, and Jira only goes to Atlassian", async () => {
    const t = start(), a = await join(t, "ann@example.com"), boss = await join(t, "boss@climbos.test");
    await credit(t, a.team, 20);
    const me = await t.run(async (c) => (await c.db.query("users").withIndex("by_email", (q) => q.eq("email", "ann@example.com")).unique())!._id);
    await t.mutation(i.admin.allowFixes, { token: boss.token, user: me, allowed: true });
    expect(await code(t.action(i.fixes.connect, { ...a, kind: "jira", secret, site: "evil.com", email: "a@b.co", project: "WEB" }))).toBe("invalid");
    let status = 200;
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (url: string, o: { body?: string }) => { if (o.body) bodies.push(o.body); return new Response(JSON.stringify(url.includes("/project/") ? { issueTypes: [{ id: "1", name: "Epic" }, { id: "3", name: "Task" }] } : { key: "WEB-4" }), { status }); });
    await t.action(i.fixes.connect, { ...a, kind: "jira", secret, site: "https://acme.atlassian.net/", email: "a@b.co", project: "web" });
    const { uuid } = await t.mutation(i.runs.create, runOf(a)), tracker = (await t.query(i.teams.get, a)).fixes![0]!.id, send = () => t.action(i.fixes.send, { ...a, uuid, finding: "F1", tracker, title: "T", markdown: "## Why\n\nText\n\n- one\n- two" });
    status = 500; expect(await code(send())).toBe("tracker");
    status = 201; expect(await send()).toEqual({ name: "WEB-4", url: "https://acme.atlassian.net/browse/WEB-4" });
    expect(JSON.parse(bodies.at(-1)!).fields).toMatchObject({ project: { key: "WEB" }, issuetype: { id: "3" }, description: { type: "doc", content: [{ type: "heading" }, { type: "paragraph" }, { type: "bulletList" }] } });
  });
});

describe("problems", () => {
  const finding = (id: string, more: object = {}) => ({ id, title: `Problem ${id}`, area: "pricing", severity: "high", recommendation: "Show prices", visitors: ["V01"], ...more });
  /** Plays the waiting test and finishes it with this report. */
  async function report(t: T, findings: object[], more: { earlier?: object[]; checks?: object[]; setup?: object } = {}) {
    const c = (await t.mutation(i.runs.claim, {}))!;
    await t.mutation(i.runs.save, { uuid: c.uuid, by: { lease: c.lease }, status: "finished", score: 70, visits: [], body: JSON.stringify({ id: c.uuid, setup: { mode: "blind", ...more.setup }, analysis: { findings, earlier: more.earlier ?? [] }, audit: { checks: more.checks ?? [] } }) });
    vi.advanceTimersByTime(60_000);
    return c;
  }
  const tested = async (t: T, a: Awaited<ReturnType<typeof join>>, findings: object[]) => { await t.mutation(i.runs.create, runOf(a)); return (await report(t, findings)).uuid; };
  test("a finished test is named after its worst problem, shortly, and one can be called something else", async () => {
    const t = start(), a = await join(t, "ann@example.com"); await credit(t, a.team, 50);
    const seen = async () => (await t.query(i.projects.tests, { ...a, host: "example.com" })).tests.map((x) => [x.name, x.short, x.mine]);
    const long = "Prices are hidden ".repeat(12), one = await tested(t, a, [finding("F1", { title: "No reviews", severity: "medium", visitors: ["V01", "V02", "V03"] }), finding("F2", { title: "Price shown too late", severity: "critical" }), finding("F3", { title: "Slow pages", severity: "critical", visitors: ["V01", "V02"] })]);
    expect(await seen()).toEqual([[null, "Slow pages", true]]);
    await t.mutation(i.runs.rename, { ...a, uuid: one, name: "  Before the   new\nhome page " });
    expect(await seen()).toEqual([["Before the new home page", "Slow pages", true]]);
    expect((await t.query(i.runs.list, a))[0]).toMatchObject({ name: "Before the new home page", short: "Slow pages" });
    // Nothing typed takes the name away again.
    await t.mutation(i.runs.rename, { ...a, uuid: one, name: " " }); expect((await seen())[0]![0]).toBeNull();
    await t.mutation(i.runs.rename, { ...a, uuid: one, name: "x".repeat(300) }); expect((await seen())[0]![0]).toHaveLength(80);
    const b = await join(t, "ben@example.com"); expect(await code(t.mutation(i.runs.rename, { ...b, uuid: one, name: "Mine" }))).toBe("not_found");
    await tested(t, a, [finding("F1", { title: long })]); expect((await seen())[0]![1]!.length).toBeLessThanOrEqual(80);
    await tested(t, a, []); expect((await seen())[0]!.slice(0, 2)).toEqual([null, null]);
  });
  test("tests from before get their short names once, in parts, and it can run twice", async () => {
    const t = start(), a = await join(t, "ann@example.com"); await credit(t, a.team, 50);
    for (const title of ["One", "Two", "Three"]) await tested(t, a, [finding("F1", { title })]);
    await t.run(async (c) => { for (const r of await c.db.query("runs").collect()) await c.db.patch(r._id, { short: undefined }); });
    for (let n = 0; n < 2; n++) { await t.mutation(i.names.shorten, { cursor: null, size: 2 }); await settled(t); }
    expect((await t.query(i.projects.tests, { ...a, host: "example.com" })).tests.map((x) => x.short).sort()).toEqual(["One", "Three", "Two"]);
  });
  test("are followed from test to test, and come back when they are seen again", async () => {
    const t = start(), a = await join(t, "ann@example.com"), b = await join(t, "bob@example.com");
    await credit(t, a.team, 50);
    await t.mutation(i.runs.create, runOf(a));
    const first = await report(t, [finding("F1"), finding("F2", { check: "alt" })]), list = async () => await t.query(i.problems.list, { ...a, host: "example.com" });
    const key = `${first.uuid}/F1`, other = `${first.uuid}/F2`;
    expect((await list()).map((p) => [p.key, p.state, p.times])).toEqual([[key, "open", 1], [other, "open", 1]]);
    expect(await t.query(i.problems.list, b)).toEqual([]);
    expect(await code(t.mutation(i.problems.mark, { ...b, key, fixed: true }))).toBe("not_found");
    // The next test sees the first one again, and doesn't see the second. That alone fixes nothing.
    await t.mutation(i.runs.create, runOf(a));
    await report(t, [finding("F1", { problem: key })], { earlier: [{ title: "Problem F2", stillPresent: false }] });
    expect((await list()).find((p) => p.key === other)).toMatchObject({ state: "open", missed: 1 });
    expect((await list()).find((p) => p.key === key)).toMatchObject({ times: 2, missed: 0 });
    await t.mutation(i.problems.mark, { ...a, key, fixed: true });
    expect((await list()).find((p) => p.key === key)).toMatchObject({ state: "fixed", how: "person" });
    // Seen again: open, and it says so. The other one is measured, and passes now.
    await t.mutation(i.runs.create, runOf(a));
    await report(t, [finding("F1", { problem: key })], { checks: [{ id: "alt", result: "pass" }] });
    expect((await list()).find((p) => p.key === key)).toMatchObject({ state: "open", back: true, times: 3 });
    expect((await list()).find((p) => p.key === other)).toMatchObject({ state: "fixed", how: "measured" });
  });
  test("a retest looks for one problem, against the test it came from", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    await t.mutation(i.runs.create, runOf(a));
    const first = await report(t, [finding("F1"), finding("F2")]), key = `${first.uuid}/F1`;
    await t.mutation(i.runs.create, runOf(a));
    await report(t, []);
    await t.mutation(i.runs.create, runOf(a, { retest: key, retestOf: first.uuid }));
    const c = (await t.mutation(i.runs.claim, {}))!;
    expect([c.previous!.uuid, JSON.parse(c.previous!.body).analysis.findings.map((f: { id: string }) => f.id)]).toEqual([first.uuid, ["F1"]]);
    await t.mutation(i.runs.save, { uuid: c.uuid, by: { lease: c.lease }, status: "finished", score: 70, visits: [], body: JSON.stringify({ id: c.uuid, setup: { mode: "blind" }, analysis: { findings: [], earlier: [{ title: "Problem F1", stillPresent: false }, { title: "Problem F2", stillPresent: false }] } }) });
    expect((await t.query(i.problems.list, { ...a, host: "example.com" })).map((p) => [p.finding, p.missed])).toEqual([["F1", 1], ["F2", 0]]);
  });
  test("a report being written is told what is open on its website, and one it names keeps being that problem", async () => {
    const t = start(), a = await join(t, "ann@example.com"); await credit(t, a.team, 50);
    const first = await tested(t, a, [finding("F1", { title: "Dead App Store link", recommendation: "Point it at the app" }), finding("F2")]), key = `${first}/F1`;
    await t.mutation(i.problems.mark, { ...a, key: `${first}/F2`, fixed: true });
    await t.mutation(i.runs.create, runOf(a));
    const c = (await t.mutation(i.runs.claim, {}))!;
    expect(await t.query(i.problems.known, { uuid: c.uuid, lease: c.lease })).toEqual([{ key, title: "Dead App Store link", fix: "Point it at the app" }]);
    expect(await code(t.query(i.problems.known, { uuid: c.uuid, lease: "not-mine" }))).toBe("lost_lease");
    await t.mutation(i.runs.save, { uuid: c.uuid, by: { lease: c.lease }, status: "finished", score: 70, visits: [], body: JSON.stringify({ id: c.uuid, setup: { mode: "blind" }, analysis: { findings: [finding("F1", { title: "App Store button is broken", problem: key })], earlier: [] }, audit: { checks: [] } }) });
    expect((await t.query(i.problems.list, { ...a, host: "example.com" })).filter((p) => p.state === "open").map((p) => [p.key, p.title, p.times])).toEqual([[key, "App Store button is broken", 2]]);
  });
  describe("that are the same", () => {
    /** Three groups that each found the dead link, and one other problem. */
    async function three() {
      const t = start(), a = await join(t, "ann@example.com"); await credit(t, a.team, 50);
      const ids: string[] = []; for (const title of ["Dead link", "Broken button", "Error page"]) ids.push(await tested(t, a, [finding("F1", { title })]));
      const [one, two, three] = ids.map((x) => `${x}/F1`) as [string, string, string], list = async () => await t.query(i.problems.list, { ...a, host: "example.com" }), at = async (key: string) => (await list()).find((p) => p.key === key);
      return { t, a, one, two, three, list, at, join: (key: string, into: string) => t.mutation(i.problems.join, { ...a, key, into }) };
    }
    test("are joined into one: the list and the project count it once, with every test that saw it", async () => {
      const x = await three(); await x.join(x.two, x.one); await x.join(x.three, x.one);
      expect((await x.list()).map((p) => [p.key, p.times, p.joined.map((j) => j.title).sort()])).toEqual([[x.one, 3, ["Broken button", "Error page"]]]);
      expect((await x.t.query(i.projects.list, x.a))[0]!.problems).toBe(1);
    });
    test("a new report that sees a joined one is about the one it was joined to, once even when it names both", async () => {
      const x = await three(); await x.join(x.two, x.one);
      await tested(x.t, x.a, [finding("F1", { title: "Still broken", problem: x.two }), finding("F2", { title: "Still dead", problem: x.one })]);
      expect((await x.list()).map((p) => [p.key, p.title, p.times]).sort()).toEqual([[x.one, "Still broken", 3], [x.three, "Error page", 1]].sort());
    });
    test("can be separated again, and are as they were", async () => {
      const x = await three(), before = await x.at(x.two); await x.join(x.two, x.one); await x.t.mutation(i.problems.separate, { ...x.a, key: x.two });
      expect(await x.at(x.two)).toEqual(before); expect((await x.at(x.one))!).toMatchObject({ times: 1, joined: [] });
    });
    test("what was joined to a joined one goes along, and marking either marks the one", async () => {
      const x = await three(); await x.join(x.three, x.two); await x.join(x.two, x.one);
      expect((await x.at(x.one))!.joined).toHaveLength(2);
      await x.t.mutation(i.problems.mark, { ...x.a, key: x.three, fixed: true });
      expect((await x.list()).map((p) => [p.key, p.state])).toEqual([[x.one, "fixed"]]);
    });
    test("only within a website, never with itself, and only for the team", async () => {
      const x = await three(), b = await join(x.t, "bob@example.com");
      expect(await code(x.join(x.one, x.one))).toBe("invalid"); expect(await code(x.join(x.one, "nope"))).toBe("not_found");
      expect(await code(x.t.mutation(i.problems.join, { ...b, key: x.two, into: x.one }))).toBe("not_found");
      await x.t.run(async (c) => { const p = (await c.db.query("problems").collect()).find((q) => q.key === x.three)!; await c.db.patch(p._id, { host: "other.com" }); });
      expect(await code(x.join(x.three, x.one))).toBe("invalid");
    });
    test("when the test of the one they were joined to is deleted, they stand for themselves again", async () => {
      const x = await three(); await x.join(x.two, x.one);
      await x.t.mutation(i.runs.remove, { ...x.a, uuid: x.one.slice(0, -3) }); await settled(x.t);
      expect((await x.list()).map((p) => p.key).sort()).toEqual([x.two, x.three].sort());
    });
    test("a report being written is told of the one and not of the joined", async () => {
      const x = await three(); await x.join(x.two, x.one); await x.t.mutation(i.runs.create, runOf(x.a));
      const c = (await x.t.mutation(i.runs.claim, {}))!;
      expect((await x.t.query(i.problems.known, { uuid: c.uuid, lease: c.lease })).map((p) => p.key).sort()).toEqual([x.one, x.three].sort());
    });
  });
  test("trials, quick checks and rivals leave no problems, and a team's go with it", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    await t.mutation(i.runs.create, runOf(a, { condition: "slow" }));
    await report(t, [finding("F1")], { setup: { condition: "slow" } });
    await t.mutation(i.runs.create, runOf(a, { kind: "quick" }));
    await report(t, [finding("F1")]);
    expect(await t.query(i.problems.list, a)).toEqual([]);
    const like = { host: "example.com", status: "finished", date: 5, uuid: "n" };
    expect(earlierOf(like, [{ ...like, date: 4, condition: "slow", uuid: "a" }, { ...like, date: 3, retestOf: "x", uuid: "b" }, { ...like, date: 2, uuid: "c" }])?.uuid).toBe("c");
  });
});
