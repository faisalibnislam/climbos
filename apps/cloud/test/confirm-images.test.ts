// The screens a runner may keep: the first group's (V01-00.jpg…), the second group's that checks the findings (C01-00.jpg…) and the home page.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { b64url, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" });
});
afterEach(() => { vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = e.data; return (typeof d === "string" ? JSON.parse(d) : d)?.code ?? String(e); });

async function join(t: T, email: string) {
  await t.run(async (c) => { await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email && /^\d{6}/.test(m.subject)).at(-1)!);
  const r = await t.action(i.auth.choose, { email, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: email, client: "web", device: "Test" });
  if (!r.ok) throw new Error(r.message);
  const { secret } = await t.mutation(i.auth.beginTotp, { token: r.token });
  await t.mutation(i.auth.confirmTotp, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: "Ann Lee" });
  const { createTeam } = await import("../convex/teams");
  await t.run(async (c) => { const u = await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique(); if (!u!.lastTeam) await c.db.patch(u!._id, { lastTeam: await createTeam(c, u!._id, "Ann’s team") }); });
  return { token: r.token, team: (await t.query(i.auth.me, { token: r.token })).team as Id<"teams"> };
}

describe("a test with a second group", () => {
  test("only a test whose body names a second group of 3 at most may pass 50 people, and it counts both groups", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    const { post } = await import("../convex/credits");
    await t.run(async (c) => { await post(c, { team: ann.team, ref: "t:grant", kind: "grant", amount: 50 * DOLLAR, note: "test" }); });
    const people = (n: number) => Array.from({ length: n }, (_, k) => ({ id: `p${k}` }));
    const create = (visitors: number, setup: Record<string, unknown>) => code(t.mutation(i.runs.create, { ...ann, uuid: crypto.randomUUID(), body: JSON.stringify({ setup: { url: "https://example.com", ...setup } }), host: "example.com", visitors, limit: 5 * DOLLAR, date: Date.now(), source: "web", place: "cloud" } as never));
    expect(await create(53, { personas: people(50), confirm: { personas: people(3) } })).toBe("ok");
    expect(await create(6, { personas: people(3), confirm: { personas: people(3) } })).toBe("ok");
    // Without a second group the limit stays 50.
    expect(await create(53, { personas: people(53) })).toBe("invalid");
    expect(await create(51, {})).toBe("invalid");
    expect(await create(50, { personas: people(50) })).toBe("ok");
    // A second group has 3 people at most, and the count must be both groups'.
    expect(await create(54, { personas: people(50), confirm: { personas: people(4) } })).toBe("invalid");
    expect(await create(53, { personas: people(49), confirm: { personas: people(3) } })).toBe("invalid");
    expect(await create(3, { personas: people(3), confirm: { personas: people(3) } })).toBe("invalid");
    expect(await create(3, { personas: people(3), confirm: { personas: "three" } })).toBe("invalid");
  });
});

describe("what lists say of a test with a second group", () => {
  test("its visitors and those done are the first group's, as the report says; the total stays inside", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    const { post } = await import("../convex/credits");
    await t.run(async (c) => { await post(c, { team: ann.team, ref: "t:grant", kind: "grant", amount: 50 * DOLLAR, note: "test" }); });
    const people = (n: number) => Array.from({ length: n }, (_, k) => ({ id: `p${k}` }));
    const uuid = crypto.randomUUID();
    await t.mutation(i.runs.create, { ...ann, uuid, body: JSON.stringify({ setup: { url: "https://example.com", personas: people(20), confirm: { personas: people(3) } } }), host: "example.com", visitors: 23, limit: 5 * DOLLAR, date: Date.now(), source: "web", place: "cloud" } as never);
    const row = async () => (await t.query(i.runs.list, { token: ann.token, team: ann.team })).find((r) => r.uuid === uuid)!;
    expect(await row()).toMatchObject({ visitors: 20, done: 0 });
    const claimed = (await t.mutation(i.runs.claim, {}))!;
    await t.mutation(i.runs.save, { uuid, by: { lease: claimed.lease }, visits: [], done: 22 });
    expect(await row()).toMatchObject({ visitors: 20, done: 20 });
    const site = await t.query(i.projects.tests, { token: ann.token, team: ann.team, host: "example.com" });
    expect(site.tests.find((r) => r.uuid === uuid)).toMatchObject({ visitors: 20, done: 20 });
    expect(await t.run(async (c) => (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!.visitors)).toBe(23);
  });
});

describe("a running test's screens", () => {
  test("the second group's screens are kept; other names are refused", async () => {
    const t = start(), ann = await join(t, "ann@x.test");
    const { post } = await import("../convex/credits");
    await t.run(async (c) => { await post(c, { team: ann.team, ref: "t:grant", kind: "grant", amount: 50 * DOLLAR, note: "test" }); });
    const uuid = crypto.randomUUID();
    await t.mutation(i.runs.create, { ...ann, uuid, body: JSON.stringify({ setup: { url: "https://example.com" } }), host: "example.com", visitors: 6, limit: 5 * DOLLAR, date: Date.now(), source: "web", place: "cloud" } as never);
    const { lease } = (await t.mutation(i.runs.claim, {}))!;
    const keep = async (name: string) => code(t.mutation(i.runs.addImage, { uuid, by: { lease }, name, file: await t.run(async (c) => c.storage.store(new Blob([new Uint8Array(100)]))) }));
    for (const name of ["V01-00.jpg", "C01-00.jpg", "C03-12.jpg", "home-desktop.jpg", "home-phone.jpg"]) expect(await keep(name)).toBe("ok");
    for (const name of ["X01-00.jpg", "C1-00.jpg", "../V01-00.jpg", "C01-00.png"]) expect(await keep(name)).toBe("invalid");
    const names = await t.run(async (c) => (await c.db.query("images").take(20)).map((r) => r.name).sort());
    expect(names).toEqual(["C01-00.jpg", "C03-12.jpg", "V01-00.jpg", "home-desktop.jpg", "home-phone.jpg"]);
  });
});
