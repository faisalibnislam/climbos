// A study's discussion outliving its first test, the bell's "read" naming only what it names, the cap on questions to
// everyone, competitor sides, the client page's newest reports, the team purge, and Teams Workflows addresses.
// No test reaches Teams, Claude or a mail server: the one post that runs gets a fake fetch.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { checkHook, gradeDropped, isWorkflow, payload } from "../convex/channels";
import { MOST_ROUNDS } from "../convex/afterwards";
import { b64url, DAY, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" });
});
// Nothing scheduled may reach the network, and each test's scheduled work ends before the next test starts.
beforeEach(() => { vi.stubGlobal("fetch", async () => new Response("ok", { status: 200 })); });
let current: T | undefined;
afterEach(async () => {
  for (let n = 0; n < 5 && current; n++) { await new Promise((r) => setTimeout(r, 20)); await current.finishInProgressScheduledFunctions(); }
  current = undefined;
  vi.useRealTimers(); vi.unstubAllGlobals();
});
const start = () => (current = convexTest(schema, modules));
type T = ReturnType<typeof convexTest>;
type Who = { token: string; team: Id<"teams"> };
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = e.data; return (typeof d === "string" ? JSON.parse(d) : d)?.code ?? String(e); });

async function join(t: T, email: string): Promise<Who> {
  await t.run(async (c) => { if (!(await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique())) await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email && /^\d{6}/.test(m.subject)).at(-1)!);
  const r = await t.action(i.auth.choose, { email, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: email, client: "web", device: "Test" });
  if (!r.ok) throw new Error(r.message);
  const { secret } = await t.mutation(i.auth.beginTotp, { token: r.token });
  await t.mutation(i.auth.confirmTotp, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: email.split("@")[0]! });
  const { createTeam } = await import("../convex/teams");
  await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique(); if (!u!.lastTeam) await c.db.patch(u!._id, { lastTeam: await createTeam(c, u!._id, "Team") }); });
  return { token: r.token, team: (await t.query(i.auth.me, { token: r.token })).team as Id<"teams"> };
}
async function add(t: T, by: Who, email: string, role: "member" | "viewer" | "admin"): Promise<Who> {
  await t.mutation(i.teams.invite, { token: by.token, team: by.team, email, role });
  const p = await join(t, email), invite = (await t.query(i.auth.me, { token: p.token })).invites?.find((x) => x.role === role);
  if (invite) await t.mutation(i.teams.answerInvite, { token: p.token, id: invite.id, accept: true });
  return { token: p.token, team: by.team };
}
async function credit(t: T, team: Id<"teams">, dollars: number) {
  const { post } = await import("../convex/credits");
  await t.run(async (c) => { await post(c, { team, ref: `t:${Math.random()}`, kind: "grant", amount: dollars * DOLLAR, note: "test" }); });
}
const uuid = () => crypto.randomUUID();
/** Starts a study of example.com with these audiences and plays each test to the end. Its tests in the study's order. */
async function study(t: T, who: Who, names: string[]) {
  const id = uuid();
  await t.mutation(i.studies.create, { ...who, uuid: id, host: "example.com", date: Date.now(), source: "web" as const, tests: names.map((name, n) => ({ uuid: uuid(), body: "{}", visitors: 10, limit: 5 * DOLLAR, audience: { set: `set-${n}`, name } })) });
  for (const _ of names) {
    const claimed = await t.mutation(i.runs.claim, {});
    if (!claimed) throw new Error("nothing to claim");
    await t.mutation(i.runs.save, { uuid: claimed.uuid, by: { lease: claimed.lease }, visits: [], status: "finished", score: 70, done: 10 });
  }
  const s = await t.run(async (c) => (await c.db.query("studies").withIndex("by_uuid", (q) => q.eq("uuid", id)).unique())!);
  return { study: id, runs: s.audiences.map((a) => a.run) };
}
/** A finished test written straight to the table. */
const runRow = (team: Id<"teams">, o: Partial<Doc<"runs">> = {}) => ({
  team, uuid: uuid(), source: "web" as const, place: "cloud" as const, host: "example.com", status: "finished" as const, body: "{}", visitors: 10, done: 10,
  charged: 0, held: 0, limit: 0, attempts: 1, date: Date.now(), updatedAt: Date.now(), ...o,
});
const runId = (t: T, id: string) => t.run(async (c) => (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", id)).unique())!);
const scheduled = (t: T, name: string) => t.run(async (c) => (await c.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.startsWith(name)).map((f) => f.args[0] as Record<string, unknown>));

describe("a study's discussion belongs to the study", () => {
  test("deleting and erasing the first audience's test keeps every thread, reply and bell item", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    const b = await add(t, a, "bo@example.com", "member");
    const { study: s, runs } = await study(t, a, ["IT buyers", "Students", "Parents"]);
    const bo = (await t.query(i.comments.of, { ...a, uuid: runs[0]!, study: s })).people.find((p) => p.name === "bo")!;
    const thread = await t.mutation(i.comments.start, { ...a, uuid: runs[0]!, study: s, anchor: { kind: "finding", key: "pricing" }, body: "Both audiences hit this @bo", mentions: [bo.id] });
    await t.mutation(i.comments.start, { ...b, uuid: runs[0]!, study: s, anchor: { kind: "text", quote: "Buy now" }, body: "This wording", mentions: [] });

    // The first audience's test goes: the study's threads move to its next test.
    await t.mutation(i.runs.remove, { ...a, uuid: runs[0]! });
    const after = await t.query(i.comments.of, { ...a, uuid: runs[1]!, study: s });
    expect(after.threads.map((x) => [x.anchor.kind, x.comments.length]).sort()).toEqual([["finding", 1], ["text", 1]]);
    const host = (await runId(t, runs[1]!))._id;
    expect(await t.run(async (c) => (await c.db.query("threads").collect()).every((x) => x.run === host))).toBe(true);
    expect(await t.run(async (c) => (await c.db.query("comments").collect()).every((x) => x.run === host))).toBe(true);

    // Replies still land, and the same spot gets no second thread.
    expect(await code(t.mutation(i.comments.reply, { ...b, thread, body: "Agreed", mentions: [] }))).toBe("ok");
    await t.mutation(i.comments.start, { ...b, uuid: runs[1]!, study: s, anchor: { kind: "finding", key: "pricing" }, body: "Still there", mentions: [] });
    const again = await t.query(i.comments.of, { ...a, uuid: runs[1]!, study: s });
    expect(again.threads.filter((x) => x.anchor.kind === "finding").map((x) => [x.id, x.comments.length])).toEqual([[thread, 3]]);
    expect((await t.query(i.comments.inbox, b)).items.find((x) => x.kind === "mention")).toMatchObject({ study: s, thread });

    // Thirty days on, the deleted test is erased; the study's talk stays.
    await t.run(async (c) => { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", runs[0]!)).unique())!; await c.db.patch(r._id, { deletedAt: Date.now() - 31 * DAY }); });
    await t.mutation(i.runs.eraseDeleted, {});
    expect(await t.run(async (c) => (await c.db.query("runs").collect()).length)).toBe(2);
    expect((await t.query(i.comments.of, { ...a, uuid: runs[1]!, study: s })).threads).toHaveLength(2);

    // Only when the study ends does its talk go with its last tests.
    await t.mutation(i.runs.remove, { ...a, uuid: runs[1]! });
    expect((await t.query(i.comments.of, { ...a, uuid: runs[2]!, study: s })).threads).toHaveLength(2);
    await t.mutation(i.runs.remove, { ...a, uuid: runs[2]! });
    expect(await code(t.query(i.comments.of, { ...a, uuid: runs[2]!, study: s }))).toBe("not_found");
    expect(await code(t.mutation(i.comments.reply, { ...b, thread, body: "Late", mentions: [] }))).toBe("not_found");
  });

  test("threads the old code left on a deleted test still show, take replies, and move when it is erased", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await credit(t, a.team, 50);
    const { study: s, runs } = await study(t, a, ["IT buyers", "Students"]);
    const old = await t.mutation(i.comments.start, { ...a, uuid: runs[0]!, study: s, anchor: { kind: "report" }, body: "First", mentions: [] });
    // As before the fix: the test deleted, its threads not moved.
    const gone = await runId(t, runs[0]!);
    await t.run(async (c) => { await c.db.patch(gone._id, { deletedAt: Date.now() }); });
    expect((await t.query(i.comments.of, { ...a, uuid: runs[1]!, study: s })).threads.map((x) => x.comments.length)).toEqual([1]);
    expect(await code(t.mutation(i.comments.reply, { ...a, thread: old, body: "Second", mentions: [] }))).toBe("ok");
    await t.run(async (c) => { const { eraseRun } = await import("../convex/teams"); await eraseRun(c, (await c.db.get(gone._id))!); });
    const left = await t.query(i.comments.of, { ...a, uuid: runs[1]!, study: s });
    expect(left.threads.map((x) => [x.id, x.comments.map((c) => c.body)])).toEqual([[old, ["First", "Second"]]]);
  });
});

describe("the bell", () => {
  test("reading one item marks only that item, not every item without a thread", async () => {
    const t = start(), a = await join(t, "ann@example.com"), b = await add(t, a, "bo@example.com", "member");
    const ids = await t.run(async (c) => {
      const me = (await c.db.query("users").withIndex("by_email", (q) => q.eq("email", "bo@example.com")).unique())!._id, run = await c.db.insert("runs", runRow(a.team));
      const base = { user: me, team: a.team, run, by: me, at: Date.now() };
      return [await c.db.insert("notifications", { ...base, kind: "search" }), await c.db.insert("notifications", { ...base, kind: "problem", problem: "p1" }), await c.db.insert("notifications", { ...base, kind: "search" })];
    });
    const read = () => t.run(async (c) => Promise.all(ids.map(async (id) => Boolean((await c.db.get(id))!.readAt))));
    await t.mutation(i.comments.read, { ...b, ids: [ids[0]!] });
    expect(await read()).toEqual([true, false, false]);
    await t.mutation(i.comments.read, { ...b, ids: [] });
    expect(await read()).toEqual([true, false, false]);
    await t.mutation(i.comments.read, b);
    expect(await read()).toEqual([true, true, true]);
  });
});

describe("questions to everyone", () => {
  const answers = [{ visit: "V01", answer: "The price." }, { visit: "V02", answer: "Nothing." }];
  const full = async (t: T) => {
    const a = await join(t, "ann@example.com"), id = uuid();
    await t.run(async (c) => { await c.db.insert("runs", runRow(a.team, { uuid: id })); });
    const which = { ...a, uuid: id };
    for (let n = 0; n < MOST_ROUNDS - 1; n++) await t.mutation(i.afterwards.answeredMany, { ...which, question: `Q${n}`, batch: `batch-${String(n).padStart(4, "0")}`, answers });
    return which;
  };
  test("rounds are held before Claude is asked: two at once can't both take the last one", async () => {
    const t = start(), which = await full(t);
    const both = await Promise.all(["last-one-a", "last-one-b"].map((batch) => code(t.mutation(i.afterwards.holdRound, { ...which, batch }))));
    expect([...both].sort()).toEqual(["invalid", "ok"]);
    const won = both[0] === "ok" ? "last-one-a" : "last-one-b", lost = won === "last-one-a" ? "last-one-b" : "last-one-a";
    // The loser can't store answers into a round it never held.
    expect(await code(t.mutation(i.afterwards.answeredMany, { ...which, question: "Late", batch: lost, answers }))).toBe("invalid");
    // The winner keeps its answers; sending them again (a retry) adds only what was missing and takes no other round.
    await t.mutation(i.afterwards.answeredMany, { ...which, question: "Last", batch: won, answers });
    await t.mutation(i.afterwards.answeredMany, { ...which, question: "Last", batch: won, answers: [...answers, { visit: "V03", answer: "A late one." }] });
    const kept = await t.query(i.afterwards.questions, which);
    expect(kept.filter((q) => q.batch === won).map((q) => q.visit)).toEqual(["V01", "V02", "V03"]);
    expect(new Set(kept.map((q) => q.batch)).size).toBe(MOST_ROUNDS);
  });

  test("a round let go before anything was spent frees its place; a stuck one stops counting after half an hour", async () => {
    const t = start(), which = await full(t);
    await t.mutation(i.afterwards.holdRound, { ...which, batch: "held-0001" });
    expect(await code(t.mutation(i.afterwards.holdRound, { ...which, batch: "held-0002" }))).toBe("invalid");
    await t.mutation(i.afterwards.releaseRound, { ...which, batch: "held-0001" });
    expect(await code(t.mutation(i.afterwards.holdRound, { ...which, batch: "held-0002" }))).toBe("ok");
    vi.setSystemTime(Date.now() + 31 * 60_000);
    expect(await code(t.mutation(i.afterwards.holdRound, { ...which, batch: "held-0003" }))).toBe("ok");
    // The stuck round came back late, but the report is full again: it can't pass the limit.
    expect(await code(t.mutation(i.afterwards.answeredMany, { ...which, question: "Late", batch: "held-0002", answers }))).toBe("invalid");
    expect(await code(t.mutation(i.afterwards.answeredMany, { ...which, question: "On time", batch: "held-0003", answers }))).toBe("ok");
  });
});

describe("competitor sides", () => {
  test("no competitor side, retest, version test or quick test counts as the site's grade dropping", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    await t.mutation(i.channels.add, { ...a, kind: "slack", url: "https://hooks.slack.com/services/T0/B0/x", label: "Web", events: ["grade.dropped"], drop: 1 });
    await t.run(async (c) => {
      const at = (n: number) => Date.UTC(2027, 0, 1) + n * 60_000;
      await c.db.insert("runs", runRow(a.team, { score: 90, date: at(0) }));
      const others: Partial<Doc<"runs">>[] = [{ side: 2, pair: "p" }, { side: 3, pair: "p" }, { retest: "k", retestOf: "x" }, { relation: "versions", pair: "q" }, { kind: "quick" }];
      for (const [n, o] of others.entries()) await gradeDropped(c, (await c.db.get(await c.db.insert("runs", runRow(a.team, { score: 40, date: at(n + 1), ...o }))))!);
      // None of those low ones is "the previous grade" either.
      await gradeDropped(c, (await c.db.get(await c.db.insert("runs", runRow(a.team, { score: 85, date: at(9) }))))!);
    });
    expect((await scheduled(t, "channels:post")).map((p) => p.title)).toEqual(["example.com dropped 5 points, from 90 to 85"]);
  });
});

describe("the client page", () => {
  test("lists the newest shared report of a folder with many tests", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    const folder = await t.mutation(i.folders.save, { ...a, name: "Client A" });
    await t.run(async (c) => {
      const f = c.db.normalizeId("folders", folder)!;
      const run = await c.db.insert("runs", runRow(a.team, { folder: f, date: Date.UTC(2027, 0, 1), host: "newest.example.com", score: 77 }));
      for (let n = 0; n < 320; n++) await c.db.insert("runs", runRow(a.team, { folder: f, date: Date.UTC(2026, 0, 1) + n * 60_000, host: `old${n}.example.com` }));
      await c.db.insert("shares", { team: a.team, run, token: "x".repeat(32), createdAt: Date.now() });
    });
    const { portal } = await t.mutation(i.portals.create, { ...a, folder });
    expect((await t.query(i.portals.view, { portal, host: null }))!.reports.map((r) => r.host)).toEqual(["newest.example.com"]);
  });
});

describe("a deleted team", () => {
  test("is erased with its notes, sites, chats, saved sign-ins and picture", async () => {
    const t = start(), a = await join(t, "ann@example.com");
    const picture = await t.run(async (c) => {
      const u = (await c.db.query("users").withIndex("by_email", (q) => q.eq("email", "ann@example.com")).unique())!._id;
      const file = await c.storage.store(new Blob(["x"]));
      await c.db.insert("notes", { team: a.team, host: "example.com", at: Date.now(), text: "New pricing page", by: u, createdAt: Date.now() });
      await c.db.insert("projects", { team: a.team, host: "example.com", pinned: true, updatedAt: Date.now() } as never);
      await c.db.insert("chats", { user: u, team: a.team, title: "Hi", body: "[]", updatedAt: Date.now() });
      await c.db.insert("signIns", { team: a.team, user: u, host: "example.com", sealed: "x", savedAt: Date.now() });
      await c.db.patch(a.team, { deletedAt: Date.now(), picture: file });
      return file;
    });
    vi.setSystemTime(Date.now() + 31 * DAY);
    await t.mutation(i.teams.purge, {});
    const left = await t.run(async (c) => ({ notes: (await c.db.query("notes").collect()).length, projects: (await c.db.query("projects").collect()).length, chats: (await c.db.query("chats").collect()).length, signIns: (await c.db.query("signIns").collect()).length, team: await c.db.get(a.team), picture: await c.storage.getUrl(picture) }));
    expect(left).toEqual({ notes: 0, projects: 0, chats: 0, signIns: 0, team: null, picture: null });
  });
});

describe("Teams Workflows", () => {
  test("Workflows addresses are accepted under the same strict checks, and get an Adaptive Card", () => {
    const flow = "https://prod-12.westus.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke?api-version=2016-06-01&sig=s3cret";
    const power = "https://default123.ab.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/abc/triggers/manual/paths/invoke?sig=s3cret";
    expect(checkHook("teams", flow)).toContain("prod-12.westus.logic.azure.com/workflows/abc");
    expect(checkHook("teams", power)).toContain("environment.api.powerplatform.com");
    expect(checkHook("teams", "https://acme.webhook.office.com/webhookb2/abc")).toContain("acme.webhook.office.com");
    for (const bad of [
      "http://prod-12.westus.logic.azure.com/workflows/abc", "https://user:pw@prod-12.westus.logic.azure.com/workflows/abc", "https://prod-12.westus.logic.azure.com:8443/workflows/abc",
      "https://prod-12.westus.logic.azure.com./workflows/abc", "https://logic.azure.com/workflows/abc", "https://evil.logic.azure.com.example/workflows/abc", "https://evillogic.azure.com/x",
      "https://x.environment.api.powerplatform.com.evil.example/x", "https://environment.api.powerplatform.com/x",
    ]) expect(() => checkHook("teams", bad), bad).toThrow();
    expect(isWorkflow(flow)).toBe(true);
    expect(isWorkflow("https://acme.webhook.office.com/webhookb2/abc")).toBe(false);
    const card = payload("teams", { title: "Grade fell", text: "From 80 to 60", link: "https://x.test/a" }, flow) as { type: string; attachments: { contentType: string; content: unknown }[] };
    expect(card.type).toBe("message");
    expect(card.attachments[0]!.contentType).toBe("application/vnd.microsoft.card.adaptive");
    expect(card.attachments[0]!.content).toMatchObject({ type: "AdaptiveCard", body: [{ text: "Grade fell" }, { text: "From 80 to 60" }], actions: [{ url: "https://x.test/a" }] });
    expect(payload("teams", { title: "t", text: "x", link: "https://x.test" }, "https://acme.webhook.office.com/webhookb2/abc")).toMatchObject({ "@type": "MessageCard" });
  });

  test("a post to a Workflows channel sends the Adaptive Card", async () => {
    const t = start(), a = await join(t, "ann@example.com"), url = "https://prod-1.westus.logic.azure.com/workflows/abc/triggers/manual/paths/invoke?sig=s3cret";
    const id = await t.mutation(i.channels.add, { ...a, kind: "teams", url, label: "Teams", events: ["mention"] });
    const sent: { url: string; body: string }[] = [];
    vi.stubGlobal("fetch", async (u: string, o: { body: string }) => { sent.push({ url: u, body: o.body }); return new Response("", { status: 202 }); });
    await t.action(i.channels.post, { id: id as Id<"channels">, title: "Test message", text: "Hello", link: "https://climbos.test/app" });
    expect(sent[0]!.url).toBe(url);
    expect(JSON.parse(sent[0]!.body).attachments[0].content.body[0].text).toBe("Test message");
    expect((await t.query(i.channels.list, a))[0]!.last).toMatchObject({ ok: true, answer: "Delivered" });
  });
});
