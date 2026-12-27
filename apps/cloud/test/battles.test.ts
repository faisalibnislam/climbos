// A Competitor Battle on the cloud: only a runner that says it plays one gets it, 3 to 25 buyers, nothing before the release, never a website's past, and a shared link that hides the competitors' names.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { b64url, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { alone, earlierOf } from "../convex/same";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  vi.stubEnv("CLIMBOS_COMING", "1");
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams"> };
const message = async (reply: Promise<unknown>) => reply.then(() => "ok", (e: { data?: unknown }) => { const d = e.data; return ((typeof d === "string" ? JSON.parse(d) : d) as { message?: string } | undefined)?.message ?? String(e); });
const OLD = ["website", "page", "newsletter", "coldEmail", "searchAd", "socialAd", "panel", "sequence", "translated", "polite"], NEW = [...OLD, "battle"];
const claim = (t: T, kinds: string[]) => t.mutation(i.runs.claim, { kinds });
async function ready(t: T, kinds = NEW): Promise<Who> {
  const email = "ann@x.test";
  await t.run(async (c) => { await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email && /^\d{6}/.test(m.subject)).at(-1)!);
  const r = await t.action(i.auth.choose, { email, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: email, client: "web", device: "Test" });
  if (!r.ok) throw new Error(r.message);
  const { secret } = await t.mutation(i.auth.beginTotp, { token: r.token });
  await t.mutation(i.auth.confirmTotp, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: "Ann Lee" });
  const { createTeam } = await import("../convex/teams"), { post } = await import("../convex/credits");
  await t.run(async (c) => { const u = (await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique())!; if (!u.lastTeam) await c.db.patch(u._id, { lastTeam: await createTeam(c, u._id, "Ann’s team") }); });
  const team = (await t.query(i.auth.me, { token: r.token })).team as Id<"teams">;
  await t.run(async (c) => { await post(c, { team, ref: "t:1", kind: "grant", amount: 500 * DOLLAR, note: "test" }); });
  await claim(t, kinds);
  return { token: r.token, team };
}
const people = (n: number) => Array.from({ length: n }, (_, k) => ({ id: `p${k}` })), SITES = [{ id: "own", name: "Larkmoor", url: "https://larkmoor.example/", own: true }, { id: "a", name: "Quillbeck", url: "https://quillbeck.example/", own: false }];
const battle = (n = 10, setup: object = {}) => JSON.stringify({ status: "running", setup: { url: "https://larkmoor.example/", mode: "blind", personas: people(n), battle: { sites: SITES, goal: "A present" }, ...setup } });
const create = (t: T, who: Who, body: string, extra: Record<string, unknown> = {}) => t.mutation(i.runs.create, { ...who, uuid: crypto.randomUUID(), body, host: "larkmoor.example", visitors: 10, limit: 30 * DOLLAR, date: Date.now(), source: "web", place: "cloud", ...extra } as never);
const NOT_YET = "climbOS servers can’t play this type of test yet, so nothing was started or charged.";

describe("who plays a battle", () => {
  test("only a runner that says so. An older one leaves it in line and takes the next test", async () => {
    const t = start(), ann = await ready(t), run = await create(t, ann, battle()), other = await create(t, ann, JSON.stringify({ status: "running", setup: { url: "https://larkmoor.example/", mode: "blind" } }));
    expect(run.battle).toBe(true); expect(other.battle).toBe(false);
    expect((await claim(t, OLD))!.uuid).toBe(other.uuid);
    expect(await claim(t, OLD)).toBeNull();
    expect((await claim(t, NEW))!.uuid).toBe(run.uuid);
  });
  test("while no runner says it can, nothing is started, and one in line ends after a day", async () => {
    const t = start(), ann = await ready(t, OLD);
    expect(await message(create(t, ann, battle()))).toBe(NOT_YET);
    await claim(t, NEW);
    const run = await create(t, ann, battle());
    vi.setSystemTime(Date.now() + 26 * 60 * 60_000);
    expect(await claim(t, OLD)).toBeNull();
    expect((await t.query(i.runs.get, { ...ann, uuid: run.uuid })).status).toBe("failed");
  });
  test("nowhere before the release, on a Mac neither", async () => {
    const t = start(), ann = await ready(t);
    vi.stubEnv("CLIMBOS_COMING", "");
    expect(await message(create(t, ann, battle()))).toBe(NOT_YET);
    expect(await message(create(t, ann, battle(), { source: "mac", place: "mac" }))).not.toBe("ok");
  });
  test("3 to 25 buyers, and no second group", async () => {
    const t = start(), ann = await ready(t);
    for (const [n, says] of [[2, false], [3, true], [25, true], [26, false]] as const) expect([n, (await message(create(t, ann, battle(n), { visitors: n }))) === "ok"]).toEqual([n, says]);
    expect(await message(create(t, ann, battle(5, { confirm: { personas: people(3) } }), { visitors: 8 }))).toBe("That test can’t be read.");
    // The number has to be the number of people in it.
    expect(await message(create(t, ann, battle(30), { visitors: 10 }))).toBe("That test can’t be read.");
  });
  test("one website test and nothing beside it: no chat app, no sign-in, no comparison, no panel", async () => {
    const t = start(), ann = await ready(t), side = { uuid: crypto.randomUUID(), body: battle(), host: "larkmoor.example", relation: "competitor" };
    expect(await message(create(t, ann, battle(), { other: side }))).toBe("A battle is one test. It can’t be compared with another.");
    expect(await message(create(t, ann, battle(), { source: "chat", place: "mac" }))).not.toBe("ok");
  });
});

test("a battle is never a website's past, nor has it one", () => {
  const row = (uuid: string, date: number, more = {}) => ({ uuid, host: "larkmoor.example", status: "finished", date, ...more });
  expect(earlierOf(row("c", 3), [row("b", 2, { battle: true }), row("a", 1)])?.uuid).toBe("a");
  expect(earlierOf(row("c", 3, { battle: true }), [row("a", 1)])).toBeUndefined();
  expect(alone(row("c", 3, { battle: true }))).toBe(true);
});

test("a link can hide the competitors' names, and says so to whoever draws it", async () => {
  const t = start(), ann = await ready(t), run = await create(t, ann, battle());
  await t.run(async (c) => { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", run.uuid)).unique())!; await c.db.patch(r._id, { status: "finished" }); });
  expect(await message(t.mutation(i.shares.setNames, { ...ann, uuid: run.uuid, hide: true }))).toBe("Share the report first.");
  const { share } = await t.mutation(i.shares.create, { ...ann, uuid: run.uuid });
  const seen = async () => [(await t.query(i.shares.of, { ...ann, uuid: run.uuid }))!.hidesNames, (await t.query(i.shares.view, { share, host: null }) as { hidesNames?: boolean }).hidesNames];
  expect(await seen()).toEqual([false, false]);
  await t.mutation(i.shares.setNames, { ...ann, uuid: run.uuid, hide: true });
  expect(await seen()).toEqual([true, true]);
  // The parts and the names are chosen apart.
  await t.mutation(i.shares.setParts, { ...ann, uuid: run.uuid, parts: ["overview"] });
  expect(await seen()).toEqual([true, true]);
  await t.mutation(i.shares.setNames, { ...ann, uuid: run.uuid, hide: false });
  expect(await seen()).toEqual([false, false]);
});
