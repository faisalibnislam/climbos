// What a test that waits for a free spot can say: whether the team itself fills its places, and how many tests start before it.
import { convexTest } from "convex-test";
import { beforeEach, expect, test } from "vitest";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, sha256 } from "../convex/lib";
import { createTeam } from "../convex/teams";

const modules = import.meta.glob("../convex/**/*.ts"), start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
beforeEach(() => { Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)) }); });
async function join(t: T, name: string) {
  const token = `token-${name}`, hash = await sha256(token);
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email: `${name}@x.test`, name, staff: false, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, provedAt: Date.now(), expiresAt: Date.now() * 2 });
    return { token, user, team: await createTeam(c, user, name) };
  });
}
type Who = Awaited<ReturnType<typeof join>>;
let at = 1000;
const run = (t: T, w: Who, uuid: string, more: object = {}) => t.run(async (c) => { await c.db.insert("runs", { team: w.team, by: w.user, uuid, source: "web", place: "cloud", host: "shop.com", body: "{}", status: "queued", visitors: 3, done: 0, charged: 0, held: 0, limit: 1, attempts: 0, date: at++, updatedAt: 1, ...more } as never); });
const line = (t: T, w: Who, uuid: string) => t.query(i.runs.line, { token: w.token, team: w.team, uuid });

test("says how many start before it, and that it is next", async () => {
  const t = start(), ann = await join(t, "ann"), bo = await join(t, "bo");
  await run(t, bo, "b1"); await run(t, ann, "a1"); await run(t, bo, "b2");
  expect(await line(t, bo, "b1")).toEqual({ before: 0, full: false, more: false });
  expect(await line(t, ann, "a1")).toEqual({ before: 1, full: false, more: false });
});
test("leaves out what can't start before it: a deleted test, one that waits for its ad, and more than a team may have going", async () => {
  const t = start(), ann = await join(t, "ann"), bo = await join(t, "bo");
  await run(t, bo, "gone", { deletedAt: 5 }); await run(t, bo, "page", { relation: "adToPage", pair: "p", side: 1 });
  for (const n of [1, 2, 3, 4, 5]) await run(t, bo, `b${n}`);
  await run(t, ann, "a1"); await run(t, ann, "a2");
  expect(await line(t, ann, "a1")).toMatchObject({ before: 2 }); expect(await line(t, ann, "a2")).toMatchObject({ before: 3 });
});
test("says when the team's own tests fill its places", async () => {
  const t = start(), ann = await join(t, "ann");
  for (const n of [1, 2]) await run(t, ann, `r${n}`, { status: "running", lease: "l", leaseUntil: Date.now() + 9e6 });
  await run(t, ann, "a1"); expect(await line(t, ann, "a1")).toMatchObject({ full: true });
});
test("a test that doesn't wait on climbOS's servers has no place in line, and nobody sees another team's", async () => {
  const t = start(), ann = await join(t, "ann"), bo = await join(t, "bo");
  await run(t, ann, "going", { status: "running" }); await run(t, ann, "mac", { place: "mac" });
  expect(await line(t, ann, "going")).toBeNull(); expect(await line(t, ann, "mac")).toBeNull();
  await expect(line(t, bo, "going")).rejects.toThrow();
});
