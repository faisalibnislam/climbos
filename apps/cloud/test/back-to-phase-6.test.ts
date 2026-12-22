// Going back to phase 6: what its schema refuses is counted and taken out, and every connected account is ended before its row goes.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { begin, end, logged, sent, someone, start, type T } from "./connected";
import { seedConnection } from "./seed-connection";

beforeEach(() => { vi.useFakeTimers({ now: Date.UTC(2027, 0, 11, 9) }); begin(); });
afterEach(() => { vi.useRealTimers(); end(); });
type Who = Awaited<ReturnType<typeof someone>>;
const NONE = { switches: 0, starts: 0, origins: 0, sources: 0, connections: 0, waiting: 0 };
const takeOut = (t: T) => t.action(i.connections.takeAllOut, {});
const newer = async (t: T) => { const { connect, source, connections, connectStarts, origins } = (await t.action(i.reportCheck.all, {})).newer; return { connect, source, connections, connectStarts, origins }; };
const rows = (t: T, table: "connections" | "connectStarts" | "origins" | "outcomes" | "settings" | "audit") => t.run((c) => c.db.query(table).collect());
const revokes = () => sent.filter((s) => s.url.includes("/revoke") || s.method === "DELETE");
const run = (t: T, w: Who, uuid = "r") => t.run((c) => c.db.insert("runs", { team: w.team, by: w.user, uuid, host: "a.example", status: "finished", visitors: 5, done: 5, charged: 0, held: 0, limit: 1, attempts: 1, place: "cloud", source: "web", date: 1, updatedAt: 1 }));
const origin = (t: T, w: Who, r: Id<"runs">, connection: Id<"connections">, many = 1) => t.run(async (c) => { for (let n = 0; n < many; n++) await c.db.insert("origins", { team: w.team, run: r, provider: "googleAds", connection, account: "1", item: `${n}`, by: w.user, at: 1 }); });
const outcome = (t: T, w: Who, r: Id<"runs">, many: number, source?: "googleAds") => t.run(async (c) => { for (let n = 0; n < many; n++) await c.db.insert("outcomes", { team: w.team, run: r, measure: "clickRate", value: n, note: `n${n}`, by: w.user, at: 1, ...(source ? { source } : {}) }); });

test("the report check counts every field and row phase 6 knows nothing of", async () => {
  const t = start(), w = await someone(t);
  await t.run((c) => c.db.insert("settings", { liveView: "staff", by: w.user, updatedAt: 1 }));
  expect(await newer(t)).toEqual({ connect: 0, source: 0, connections: 0, connectStarts: 0, origins: 0 });
  // Pressing a switch writes the field, even to off.
  await t.run(async (c) => { const s = (await c.db.query("settings").first())!; await c.db.patch(s._id, { connect: { gmail: false } }); });
  const r = await run(t, w), id = await seedConnection(t, { ...w, provider: "googleAds" });
  await outcome(t, w, r, 1); await outcome(t, w, r, 2, "googleAds"); await origin(t, w, r, id);
  await t.run((c) => c.db.insert("connectStarts", { hash: "h", team: w.team, user: w.user, provider: "meta", verifier: "", expiresAt: 1 }));
  expect(await newer(t)).toEqual({ connect: 1, source: 2, connections: 1, connectStarts: 1, origins: 1 });
});

test("takes all of it out, says how much, and leaves the rest of each row alone", async () => {
  const t = start(), w = await someone(t);
  await t.run((c) => c.db.insert("settings", { liveView: "staff", connect: { googleAds: true, meta: false }, by: w.user, updatedAt: 1 }));
  const r = await run(t, w), id = await seedConnection(t, { ...w, provider: "googleAds" });
  await outcome(t, w, r, 30); await outcome(t, w, r, 450, "googleAds"); await origin(t, w, r, id, 1100);
  await t.run(async (c) => { for (let n = 0; n < 3; n++) await c.db.insert("connectStarts", { hash: `h${n}`, team: w.team, user: w.user, provider: "meta", verifier: "", expiresAt: 1 }); });
  expect(await takeOut(t)).toEqual({ switches: 1, starts: 3, origins: 1100, sources: 450, connections: 1, waiting: 1 });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await newer(t)).toEqual({ connect: 0, source: 0, connections: 0, connectStarts: 0, origins: 0 });
  const [settings] = await rows(t, "settings"), results = await rows(t, "outcomes");
  expect(settings).toMatchObject({ liveView: "staff" });
  expect(settings).not.toHaveProperty("connect");
  expect(results).toHaveLength(480);
  expect(results[479]).toMatchObject({ value: 449, note: "n449" });
  // Again: nothing left to do, and nobody is told twice.
  const told = sent.length;
  expect(await takeOut(t)).toEqual(NONE);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(sent).toHaveLength(told);
});

test("a live account is ended at the provider while its row still stands, never just dropped", async () => {
  const t = start(), w = await someone(t);
  await seedConnection(t, { ...w, provider: "meta" }); await seedConnection(t, { ...w, provider: "gmail" });
  const r = await takeOut(t);
  expect(r).toEqual({ ...NONE, connections: 2, waiting: 2 });
  // Stopped at once, and the tokens are kept until the provider was told.
  const waiting = await rows(t, "connections");
  expect(waiting).toHaveLength(2);
  for (const c of waiting) expect(c).toMatchObject({ ended: { why: "removed" }, sealed: expect.stringMatching(/./) });
  expect(revokes()).toHaveLength(0);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(revokes()).toHaveLength(2);
  expect(await rows(t, "connections")).toEqual([]);
  expect((await rows(t, "audit")).map((a) => (a as { what: string }).what).filter((x) => x.includes("Unconfirmed"))).toEqual([]);
});

test("running it again while accounts are still ending drops none of them", async () => {
  const t = start(), w = await someone(t);
  await seedConnection(t, { ...w, provider: "meta" });
  await takeOut(t);
  expect(await takeOut(t)).toEqual({ ...NONE, waiting: 1 });
  expect(await rows(t, "connections")).toHaveLength(1);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(revokes()).toHaveLength(1);
  expect(await takeOut(t)).toEqual(NONE);
});

test("covers many teams, and accounts the provider had already ended", async () => {
  const t = start(), teams = [];
  for (let n = 0; n < 45; n++) teams.push(await someone(t));
  for (const [n, w] of teams.entries()) await seedConnection(t, { ...w, provider: "googleAds", ...(n % 3 === 0 ? { ended: n % 2 ? ("refused" as const) : ("expired" as const) } : {}) });
  expect(await takeOut(t)).toEqual({ ...NONE, connections: 45, waiting: expect.any(Number) });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await rows(t, "connections")).toEqual([]);
  expect(revokes().length).toBeGreaterThan(0);
  expect(logged.join()).not.toContain("owner@example.test");
});

test("goes on past one batch, and says in the history when a provider couldn’t be told", async () => {
  const t = start(), w = await someone(t);
  for (let n = 0; n < 45; n++) {
    const id = await seedConnection(t, { ...w, provider: "googleAds" });
    // Another account: its tokens can no longer be opened, so there is nothing to tell Google with.
    await t.run((c) => c.db.patch(id, { subject: `other-${n}` }));
  }
  expect(await takeOut(t)).toEqual({ ...NONE, connections: 45, waiting: 45 });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await rows(t, "connections")).toEqual([]);
  expect((await rows(t, "audit")).filter((a) => (a as { what: string }).what === "connections.revokeUnconfirmed googleAds")).toHaveLength(45);
});
