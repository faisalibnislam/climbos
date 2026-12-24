// A team sees every report of theirs that anyone with a link can open.
import { convexTest } from "convex-test";
import { beforeEach, expect, test } from "vitest";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, sha256 } from "../convex/lib";
import { createTeam } from "../convex/teams";

const modules = import.meta.glob("../convex/**/*.ts"), start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
beforeEach(() => { Object.assign(process.env, { MAIL: "off", SITE_URL: "https://climbos.test", SEAL_KEY: b64url(new Uint8Array(32).fill(7)) }); });
async function join(t: T, name: string) {
  const token = `token-${name}`, hash = await sha256(token);
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email: `${name}@x.test`, name, staff: false, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, provedAt: Date.now(), expiresAt: Date.now() * 2 });
    return { token, user, team: await createTeam(c, user, name) };
  });
}
type Who = Awaited<ReturnType<typeof join>>;
const run = (t: T, w: Who, uuid: string, more: object = {}) => t.run((c) => c.db.insert("runs", { team: w.team, by: w.user, uuid, source: "web", place: "cloud", host: "shop.com", body: "{}", status: "finished", visitors: 3, done: 3, charged: 0, held: 0, limit: 1, attempts: 0, date: 1, updatedAt: 1, ...more } as never));
const listed = (t: T, w: Who) => t.query(i.shares.listed, { token: w.token, team: w.team });

test("lists each link, newest first, with who made it and what it opens", async () => {
  const t = start(), ann = await join(t, "ann"), bo = await join(t, "bo");
  const [a, b, theirs] = [await run(t, ann, "a", { short: "No price shown" }), await run(t, ann, "b", { name: "Before the redesign", study: "s1" }), await run(t, bo, "c")];
  await t.run(async (c) => {
    await c.db.insert("shares", { team: ann.team, run: a, token: "one", by: ann.user, createdAt: 10 });
    await c.db.insert("shares", { team: ann.team, run: b, token: "two", createdAt: 30, study: "s1" });
    await c.db.insert("shares", { team: bo.team, run: theirs, token: "theirs", createdAt: 40 });
  });
  const { links, more } = await listed(t, ann);
  expect(more).toBe(false);
  expect(links.map((l) => [l.kind, l.title, l.on, l.by, l.url])).toEqual([["study", "Before the redesign", "shop.com", null, "https://climbos.test/r/two"], ["report", "No price shown", "shop.com", "ann", "https://climbos.test/r/one"]]);
  expect(links.map((l) => l.id)).toEqual(["s1", "a"]);
});
test("a deleted test's link opens nothing, so it isn't listed", async () => {
  const t = start(), ann = await join(t, "ann"), a = await run(t, ann, "a", { deletedAt: 5 });
  await t.run((c) => c.db.insert("shares", { team: ann.team, run: a, token: "one", createdAt: 10 })); expect((await listed(t, ann)).links).toEqual([]);
});
test("after stopping, it is gone from the list and nobody else can read it", async () => {
  const t = start(), ann = await join(t, "ann"), bo = await join(t, "bo"), a = await run(t, ann, "a");
  await t.run((c) => c.db.insert("shares", { team: ann.team, run: a, token: "one", createdAt: 10 }));
  await expect(t.query(i.shares.listed, { token: bo.token, team: ann.team })).rejects.toThrow();
  await t.mutation(i.shares.remove, { token: ann.token, team: ann.team, uuid: "a" }); expect((await listed(t, ann)).links).toEqual([]);
});
