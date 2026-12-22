// Which ad or email a test was filled from: who may say so, who may see it, and that it ends with its test, its team and its connection.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { forget as forgetConnections } from "../convex/connections";
import { DAY, sha256 } from "../convex/lib";
import { AT_ONCE } from "../convex/origins";
import type { Provider } from "../convex/providers";
import { begin, end, problem, sent, someone, start, switchOn, type T } from "./connected";
import { seedConnection } from "./seed-connection";

beforeEach(() => { vi.useFakeTimers(); begin(); });
afterEach(() => { end(); vi.useRealTimers(); });

type Who = Awaited<ReturnType<typeof someone>>;
const HOST = "larkfield.test", GONE = { code: "not_found", message: "That connection isn’t available." }, HIDDEN = { connection: "", account: "", item: "", usable: false };
const runs = (t: T, w: Who, uuid: string, more: object = {}) => t.run((c) => c.db.insert("runs", { team: w.team, by: w.user, uuid, host: HOST, status: "finished", visitors: 5, done: 5, charged: 0, held: 0, limit: 1, attempts: 1, place: "cloud", source: "web", date: Date.now(), updatedAt: Date.now(), ...more }));
const origin = (connection: string, more: object = {}) => ({ provider: "googleAds" as Provider, connection, account: "1111111111", item: "101", ...more });
const remember = (t: T, w: Who, uuid: string, o: ReturnType<typeof origin>) => t.mutation(internal.origins.remember, { token: w.token, team: w.team, uuid, origin: o });
const of = (t: T, w: Who, uuid = "a") => t.query(internal.origins.of, { token: w.token, team: w.team, uuid });
const rows = (t: T) => t.run((c) => c.db.query("origins").collect());
const settle = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

async function ready(which: Provider = "googleAds") {
  const t = start(), owner = await someone(t);
  await switchOn(t, which, owner.user);
  await runs(t, owner, "a");
  return { t, owner, id: await seedConnection(t, { team: owner.team, user: owner.user, provider: which }) };
}

describe("saying where a test came from", () => {
  test("a Member remembers and reads it, and a second time replaces the first", async () => {
    const { t, owner, id } = await ready(), m = await someone(t, "member", owner.team);
    expect(await of(t, m)).toBeNull();
    expect(await remember(t, m, "a", origin(id, { via: "2222222222" }))).toBeNull();
    expect(await of(t, m)).toEqual({ ...origin(id), via: "2222222222", usable: true });
    await remember(t, owner, "a", origin(id, { item: "102" }));
    expect(await of(t, m)).toEqual({ ...origin(id), item: "102", usable: true });
    expect(await rows(t)).toHaveLength(1);
    expect(sent).toHaveLength(0);
  });
  test("only for a test of the team that is still there", async () => {
    const { t, owner, id } = await ready(), other = await someone(t), no = { code: "not_found", message: "That report doesn’t exist." };
    await runs(t, other, "theirs");
    await runs(t, owner, "gone", { deletedAt: 1 });
    for (const uuid of ["theirs", "gone", "none"]) { expect(await problem(remember(t, owner, uuid, origin(id)))).toEqual(no); expect(await problem(of(t, owner, uuid))).toEqual(no); }
    expect(await rows(t)).toHaveLength(0);
  });
  test("never with a connection of another team, of another kind, that ended, that is switched off or that isn't one", async () => {
    const { t, owner, id } = await ready(), other = await someone(t), theirs = await seedConnection(t, { team: other.team, user: other.user, provider: "googleAds" });
    const dead = await seedConnection(t, { team: owner.team, user: owner.user, provider: "googleAds", ended: "refused" }), meta = await seedConnection(t, { team: owner.team, user: owner.user, provider: "meta" });
    const late = await seedConnection(t, { team: owner.team, user: owner.user, provider: "googleAds" });
    await t.run((c) => c.db.patch(late, { endsAt: Date.now() - 1 }));
    for (const o of [origin(theirs), origin(dead), origin(late), origin(meta), origin(id, { provider: "meta" }), origin(owner.team), origin("x"), origin(""), origin(meta, { provider: "meta" })]) expect(await problem(remember(t, owner, "a", o))).toEqual(GONE);
    expect(await rows(t)).toHaveLength(0);
  });
  test("a mailbox only by whose it is, and nobody else learns that there is one", async () => {
    const { t, owner } = await ready("gmail"), a = await someone(t, "admin", owner.team), mine = await seedConnection(t, { team: owner.team, user: a.user, provider: "gmail" }), o = origin(mine, { provider: "gmail", account: "fake-sub", item: "18c2f0" });
    for (const w of [owner, await someone(t, "admin", owner.team), await someone(t, "member", owner.team)]) expect(await problem(remember(t, w, "a", o))).toEqual(GONE);
    await remember(t, a, "a", o);
    expect(await of(t, a)).toEqual({ ...o, usable: true });
  });
  test("a Viewer, a key and a connected app say nothing", async () => {
    const { t, owner, id } = await ready(), v = await someone(t, "viewer", owner.team);
    expect((await problem(remember(t, v, "a", origin(id)))).code).toBe("forbidden");
    await t.run(async (c) => { await c.db.insert("apiKeys", { team: owner.team, name: "Key", hash: await sha256("cos_key"), tail: "key", scopes: ["runs:read", "runs:write"], by: owner.user, createdAt: Date.now() }); });
    for (const token of ["cos_key", "cos_at_app"]) { expect((await problem(remember(t, { ...owner, token }, "a", origin(id)))).code).toBe("signed_out"); expect((await problem(of(t, { ...owner, token }))).code).toBe("signed_out"); }
  });
  test("ids are only ever ids", async () => {
    const { t, owner, id } = await ready();
    for (const more of [{ item: "" }, { item: "a b" }, { item: "x".repeat(201) }, { account: "<b>" }, { via: "2/3" }]) expect((await problem(remember(t, owner, "a", origin(id, more)))).code).toBe("invalid");
    expect(await rows(t)).toHaveLength(0);
  });
});

describe("what others see of it", () => {
  test("a Viewer sees no more than for a test without one", async () => {
    const { t, owner, id } = await ready(), v = await someone(t, "viewer", owner.team);
    expect(await of(t, v)).toBeNull();
    await remember(t, owner, "a", origin(id));
    expect(await of(t, v)).toBeNull();
  });
  test("someone's mailbox: nothing for a Member, and for an Admin only that it is there", async () => {
    const { t, owner } = await ready("gmail"), m = await someone(t, "member", owner.team), mine = await seedConnection(t, { team: owner.team, user: m.user, provider: "gmail" });
    await remember(t, m, "a", origin(mine, { provider: "gmail", account: "fake-sub", item: "18c2f0" }));
    expect(await of(t, await someone(t, "member", owner.team))).toBeNull();
    for (const w of [owner, await someone(t, "admin", owner.team)]) expect(await of(t, w)).toEqual({ provider: "gmail", ...HIDDEN });
  });
  test("one that ended or was switched off can't be used, and works again once it does", async () => {
    const { t, owner, id } = await ready(), no = { provider: "googleAds", ...HIDDEN };
    await remember(t, owner, "a", origin(id));
    await t.run((c) => c.db.patch(id, { ended: { at: Date.now(), why: "refused" } }));
    expect(await of(t, owner)).toEqual(no);
    await t.run((c) => c.db.patch(id, { ended: undefined, endsAt: Date.now() - 1 }));
    expect(await of(t, owner)).toEqual(no);
    await t.run(async (c) => { await c.db.patch(id, { endsAt: undefined }); await c.db.patch((await c.db.query("settings").first())!._id, { connect: {} }); });
    expect(await of(t, owner)).toEqual(no);
    await t.run(async (c) => { await c.db.patch((await c.db.query("settings").first())!._id, { connect: { googleAds: true } }); });
    expect((await of(t, owner))!.usable).toBe(true);
  });
});

describe("its end", () => {
  test("with its test", async () => {
    const { t, owner, id } = await ready();
    await runs(t, owner, "b");
    for (const uuid of ["a", "b"]) await remember(t, owner, uuid, origin(id));
    await t.mutation(internal.runs.remove, { token: owner.token, team: owner.team, uuid: "a" });
    expect((await rows(t)).length).toBe(1);
    expect((await of(t, owner, "b"))!.usable).toBe(true);
  });
  test("with its website, both sides of a comparison included", async () => {
    const { t, owner, id } = await ready();
    await runs(t, owner, "mine", { pair: "p", side: 0 });
    await runs(t, owner, "rival", { pair: "p", side: 1, host: "rival.test" });
    await runs(t, owner, "else", { host: "elsewhere.test" });
    for (const uuid of ["a", "mine", "rival", "else"]) await remember(t, owner, uuid, origin(id));
    await t.mutation(internal.projects.remove, { token: owner.token, team: owner.team, hosts: [HOST] });
    await settle(t);
    const left = await rows(t);
    expect(await t.run(async (c) => Promise.all(left.map(async (o) => (await c.db.get(o.run))!.uuid)))).toEqual(["else"]);
  });
  test("with its team, at once and when the team is erased", async () => {
    const { t, owner, id } = await ready(), other = await someone(t), theirs = await seedConnection(t, { team: other.team, user: other.user, provider: "googleAds" });
    // Another account: ending one that both teams connected ends it for both.
    await t.run((c) => c.db.patch(theirs, { subject: "someone-else" }));
    await runs(t, other, "o");
    await remember(t, other, "o", origin(theirs));
    await remember(t, owner, "a", origin(id));
    await t.run(async (c) => { for (const s of await c.db.query("sessions").collect()) await c.db.patch(s._id, { provedAt: Date.now() }); });
    await t.mutation(internal.teams.destroy, { token: owner.token, team: owner.team });
    expect((await rows(t)).map((o) => o.team)).toEqual([other.team]);
    // One left behind by a team that was deleted before this was built.
    await t.run(async (c) => { await c.db.insert("origins", { team: owner.team, run: (await c.db.query("runs").first())!._id, provider: "googleAds", connection: id, account: "1", item: "1", by: owner.user, at: 1 }); await c.db.patch(owner.team, { deletedAt: Date.now() - 31 * DAY }); });
    await t.mutation(internal.teams.purge, {});
    await settle(t);
    expect((await rows(t)).map((o) => o.team)).toEqual([other.team]);
  });
  test("with its connection: disconnected, its person gone, or dead for longer than it stays listed", async () => {
    for (const how of ["remove", "leave", "tend"] as const) {
      const { t, owner, id } = await ready(), m = await someone(t, "member", owner.team), other = await seedConnection(t, { team: owner.team, user: m.user, provider: "googleAds" });
      // Another account, so ending one says nothing of the other.
      await t.run((c) => c.db.patch(other, { subject: "someone-else" }));
      await runs(t, owner, "b");
      await remember(t, owner, "a", origin(id));
      await remember(t, owner, "b", origin(other));
      if (how === "remove") await t.mutation(internal.connections.remove, { token: owner.token, team: owner.team, id });
      if (how === "leave") await t.run((c) => forgetConnections(c, owner.team, owner.user));
      if (how === "tend") {
        const dead = async (days: number) => { await t.run((c) => c.db.patch(id, { ended: { at: Date.now() - days * DAY, why: "refused" } })); await t.mutation(internal.connections.tend, {}); };
        // While it is listed the person can connect it again, and then its results can be fetched as before.
        await dead(29);
        expect((await rows(t)).map((o) => o.connection)).toEqual([id, other]);
        await dead(31);
      }
      expect((await rows(t)).map((o) => o.connection), how).toEqual([other]);
      await settle(t);
    }
  });
  test("however many there are", async () => {
    const { t, owner, id } = await ready(), run = (await t.run((c) => c.db.query("runs").first()))!._id as Id<"runs">;
    await t.run(async (c) => { for (let n = 0; n < AT_ONCE + 5; n++) await c.db.insert("origins", { team: owner.team, run, provider: "googleAds", connection: id, account: "1", item: "1", by: owner.user, at: n }); });
    await t.mutation(internal.connections.remove, { token: owner.token, team: owner.team, id });
    expect(await rows(t)).toHaveLength(5);
    await settle(t);
    expect(await rows(t)).toHaveLength(0);
  });
});
