import { convexTest } from "convex-test";
import { beforeEach, expect, test, vi } from "vitest";
import { internal as i } from "../convex/_generated/api";
import { b64url, sha256 } from "../convex/lib";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = 1_800_000_000_000, DAY = 86_400_000;
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test, helper@climbos.test" }); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
const code = (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = e.data; return (typeof d === "string" ? JSON.parse(d) : d)?.code ?? String(e); });
const rows = (t: T) => t.run((c) => c.db.query("requests").collect());
const someone = (t: T, email: string, staff: boolean) => t.run(async (c) => {
  const user = await c.db.insert("users", { email, name: "Bo", staff, recovery: [], createdAt: NOW });
  await c.db.insert("sessions", { hash: await sha256(email), user, stage: "full", client: "web", device: "Test", createdAt: NOW, seenAt: NOW, provedAt: NOW, expiresAt: NOW + DAY } as never);
  return email;
});

test("a request keeps the address once and gives the same answer to everyone", async () => {
  const t = start(), a = await t.mutation(i.requests.ask, { email: " Ann@Shop.test ", ip: "1" }), b = await t.mutation(i.requests.ask, { email: "ann@shop.test", ip: "2" });
  expect(Object.keys(a)).toEqual(["key"]); expect(Object.keys(b)).toEqual(["key"]);
  expect((await rows(t)).map((r) => r.email)).toEqual(["ann@shop.test"]);
  expect(await code(t.mutation(i.requests.ask, { email: "nobody", ip: "1" }))).toBe("invalid");
  // Asking again for someone else's address doesn't let you change what they wrote.
  await t.mutation(i.requests.add, { email: "ann@shop.test", key: b.key, site: "evil.test", ip: "2" });
  expect((await rows(t))[0]!.site).toBeUndefined();
  await t.mutation(i.requests.add, { email: "ann@shop.test", key: a.key, site: " shop.test ", wants: "The\ncheckout", ip: "1" });
  await t.mutation(i.requests.add, { email: "ann@shop.test", key: a.key, site: "other.test", ip: "1" });
  expect((await rows(t))[0]).toMatchObject({ site: "shop.test", wants: "The checkout" });
});
test("one address can't send many", async () => {
  const t = start();
  for (let n = 0; n < 10; n++) await t.mutation(i.requests.ask, { email: `a${n}@shop.test`, ip: "1" });
  expect(await code(t.mutation(i.requests.ask, { email: "b@shop.test", ip: "1" }))).toBe("slow_down");
});
test("only the platform owner is told, with the details, and can answer straight back", async () => {
  const t = start(), { key } = await t.mutation(i.requests.ask, { email: "ann@shop.test", ip: "1" });
  await t.mutation(i.requests.add, { email: "ann@shop.test", key, site: "shop.test", wants: "<b>Checkout</b>", ip: "1" });
  await t.mutation(i.requests.tell, { id: (await rows(t))[0]!._id });
  const mail = await t.run((c) => c.db.query("outbox").collect());
  expect(mail.map((m) => m.to)).toEqual(["boss@climbos.test"]);
  expect(mail[0]).toMatchObject({ replyTo: "ann@shop.test" }); expect(mail[0]!.text).toContain("Website: shop.test"); expect(mail[0]!.html).toContain("&lt;b&gt;Checkout"); expect(mail[0]!.html).not.toContain("<b>Checkout");
});
test("staff see and remove requests, others can't, and inviting takes one off the list", async () => {
  const t = start(), boss = await someone(t, "boss@climbos.test", true), ann = await someone(t, "ann@shop.test", false);
  for (const email of ["ann@shop.test", "ben@shop.test", "cy@shop.test"]) await t.mutation(i.requests.ask, { email, ip: "1" });
  expect(await code(t.query(i.requests.list, { token: ann }))).toBe("not_found");
  const list = await t.query(i.requests.list, { token: boss });
  expect(Object.fromEntries(list.map((r) => [r.email, r.has]))).toEqual({ "ann@shop.test": "account", "ben@shop.test": null, "cy@shop.test": null });
  expect(await code(t.mutation(i.requests.remove, { token: ann, id: list[0]!.id }))).toBe("not_found");
  await t.mutation(i.admin.invite, { token: boss, email: "Ben@shop.test", newTeam: "Shop" });
  await t.mutation(i.requests.remove, { token: boss, id: list.find((r) => r.email === "cy@shop.test")!.id });
  expect((await rows(t)).map((r) => r.email)).toEqual(["ann@shop.test"]);
});
test("a request goes after a year", async () => {
  const t = start(); await t.mutation(i.requests.ask, { email: "ann@shop.test", ip: "1" });
  vi.setSystemTime(NOW + 364 * DAY); await t.mutation(i.crons.sweep, {}); expect(await rows(t)).toHaveLength(1);
  vi.setSystemTime(NOW + 366 * DAY); await t.mutation(i.crons.sweep, {}); expect(await rows(t)).toHaveLength(0);
});
