// Site access: the key a website's owner made for climbOS. Sealed, never shown again, and only ever handed to whoever plays a test of the team's own website.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { DAY, sha256 } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { endOf, goodSignature, readPasted } from "../convex/passRules";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9);
beforeEach(() => { vi.useFakeTimers({ now: NOW }); vi.stubEnv("SEAL_KEY", btoa("0123456789abcdef0123456789abcdef")); vi.stubEnv("MAIL", "off"); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams">; user: Id<"users"> };
const code = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => (typeof e.data === "string" ? JSON.parse(e.data) : e.data)?.code ?? String(e));
async function join(t: T, email: string, of?: Who, role: "admin" | "member" | "viewer" = "member"): Promise<Who> {
  const token = `token-${email}`, hash = await sha256(token), { createTeam } = await import("../convex/teams");
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email, staff: false, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, expiresAt: NOW * 2 });
    if (of) await c.db.insert("members", { team: of.team, user, role, joinedAt: 1 });
    return { token, user, team: of?.team ?? (await createTeam(c, user, email)) };
  });
}
const HOST = "larkfield.example", END = Math.floor(NOW / 1000) + 30 * 86_400;
const input = (end: number | null = END) => `sig1=("@authority" "signature-agent");created=${Math.floor(NOW / 1000)};keyid="abc";alg="ed25519"${end ? `;expires=${end}` : ""};tag="web-bot-auth"`, signature = "sig1=:c2VjcmV0LXNpZ25hdHVyZQ==:", agent = '"https://shopify.com"';
const setup = (more: object = {}) => JSON.stringify({ id: "x", date: "2027-01-11T09:00:00Z", setup: { url: `https://www.${HOST}`, mode: "blind", task: "", personas: [], ...more }, status: "running", visits: [], spent: 0 });
const put = (t: T, who: Who, o: Partial<Doc<"runs">> = {}) => t.run(async (c) => {
  const uuid = crypto.randomUUID(), { keepBody } = await import("../convex/bodies"), id = await c.db.insert("runs", { team: who.team, by: who.user, uuid, host: HOST, status: "queued", visitors: 5, done: 0, charged: 0, held: 0, limit: DOLLAR, attempts: 0, place: "cloud", source: "web", date: Date.now(), updatedAt: Date.now(), ...o });
  await keepBody(c, id, setup(o.polite ? { polite: true } : {}));
  return uuid;
});
const shop = ({ token, team }: Who, more: object = {}) => ({ token, team, host: HOST, at: `www.${HOST}`, input: input(), signature, agent, ...more });
const get = (t: T, { token, team }: Who, host = HOST) => t.query(i.passes.get, { token, team, host });
const claim = (t: T) => t.mutation(i.runs.claim, { kinds: ["website", "polite", "battle", "panel"] });
const fund = (t: T, who: Who) => t.run(async (c) => { await c.db.patch(who.team, { balance: 5 * DOLLAR }); });

describe("a key from Shopify", () => {
  test("is sealed, never sent back, and says who set it, for which address and when it ends", async () => {
    const t = start(), a = await join(t, "ann@x.test"), member = await join(t, "bo@x.test", a), viewer = await join(t, "cy@x.test", a, "viewer");
    expect(await get(t, a)).toBeNull();
    await t.mutation(i.passes.setShopify, shop(a));
    for (const who of [a, member, viewer]) {
      const shown = await get(t, who);
      expect(shown).toEqual({ kind: "shopify", at: `www.${HOST}`, by: "ann@x.test", savedAt: NOW, endsAt: END * 1000, tried: null });
      expect(JSON.stringify(shown)).not.toMatch(/sig1|c2Vj/);
    }
    const rows = await t.run((c) => c.db.query("passes").collect());
    expect(rows).toHaveLength(1); expect(JSON.stringify(rows)).not.toMatch(/sig1|c2Vj|shopify\.com/);
    // Setting it anew takes the place of the old one.
    await t.mutation(i.passes.setShopify, shop(a, { at: HOST, input: input(null) }));
    expect(await get(t, a)).toMatchObject({ at: HOST, endsAt: null });
    expect(await t.run((c) => c.db.query("passes").collect())).toHaveLength(1);
  });
  test("is set and removed by admins and the owner only, and stays in its team", async () => {
    const t = start(), a = await join(t, "ann@x.test"), member = await join(t, "bo@x.test", a), admin = await join(t, "di@x.test", a, "admin"), other = await join(t, "el@x.test");
    expect(await code(t.mutation(i.passes.setShopify, shop(member)))).toBe("forbidden");
    expect(await code(t.mutation(i.passes.make, { token: member.token, team: a.team, host: HOST, at: HOST }))).toBe("forbidden");
    await t.mutation(i.passes.setShopify, shop(admin));
    expect(await code(t.mutation(i.passes.remove, { token: member.token, team: a.team, host: HOST }))).toBe("forbidden");
    expect(await code(get(t, { ...other, team: a.team }))).toBe("not_found");
    expect(await get(t, other)).toBeNull();
    await t.mutation(i.passes.remove, { token: admin.token, team: a.team, host: HOST });
    expect(await get(t, a)).toBeNull();
  });
  test("must look like one, for an address of this website", async () => {
    const t = start(), a = await join(t, "ann@x.test");
    for (const wrong of [{ input: "hello" }, { signature: "sig1=c2Vj" }, { signature: "sig2=:c2Vj:" }, { agent: "https://evil.example" }, { input: `${input()}\r\nx-other: 1` }, { at: "other.example" }, { at: `cdn.${HOST}` }, { input: input(Math.floor(NOW / 1000) - 60) }])
      expect(await code(t.mutation(i.passes.setShopify, shop(a, wrong))), JSON.stringify(wrong)).toBe("invalid");
    expect(await get(t, a)).toBeNull();
  });
});

test("a key climbOS makes up is shown once, and a new one takes its place", async () => {
  const t = start(), a = await join(t, "ann@x.test"), who = { token: a.token, team: a.team, host: HOST, at: HOST };
  const one = await t.mutation(i.passes.make, who), two = await t.mutation(i.passes.make, who);
  expect(one.name).toBe("x-climbos-access"); expect(one.value).toMatch(/^[\w-]{43}$/); expect(two.value).not.toBe(one.value);
  expect(await get(t, a)).toEqual({ kind: "header", at: HOST, by: "ann@x.test", savedAt: NOW, endsAt: null, tried: null });
  expect(JSON.stringify(await t.run((c) => c.db.query("passes").collect()))).not.toContain(two.value);
  await fund(t, a); await put(t, a);
  expect((await claim(t))?.pass).toEqual({ host: HOST, headers: { "x-climbos-access": two.value } });
});

describe("who gets it", () => {
  const theirs = { host: `www.${HOST}`, headers: { "Signature-Input": input(), Signature: signature, "Signature-Agent": agent } };
  async function set() { const t = start(), a = await join(t, "ann@x.test"); await fund(t, a); await t.mutation(i.passes.setShopify, shop(a)); return { t, a }; }
  test("the runner that plays a test of the team's own website", async () => {
    const { t, a } = await set(); await put(t, a);
    expect((await claim(t))?.pass).toEqual(theirs);
  });
  test("not a test of a site that isn't the team's own, a competitor's side, something other than a website, another website or another team", async () => {
    for (const o of [{ polite: true }, { relation: "competitor", side: 1, pair: "p" }, { host: "shop.example" }] as Partial<Doc<"runs">>[]) {
      const { t, a } = await set(); await put(t, a, o);
      const c = await claim(t);
      expect(c, JSON.stringify(o)).not.toBeNull(); expect(c!.pass, JSON.stringify(o)).toBeNull();
    }
    const { t } = await set(), b = await join(t, "bo@x.test"); await fund(t, b); await put(t, b);
    expect((await claim(t))!.pass).toBeNull();
  });
  test("a Mac that plays the test asks for it with the test's lease, and nobody else gets it that way", async () => {
    const { t, a } = await set(), uuid = await put(t, a, { place: "mac", status: "running", lease: "lease-of-the-mac" });
    expect(await t.query(i.passes.leased, { uuid, lease: "lease-of-the-mac" })).toEqual(theirs);
    expect(await code(t.query(i.passes.leased, { uuid, lease: "another-lease-entirely" }))).toBe("lost_lease");
  });
  test("on a Mac only when who started the test is an admin or the owner now; for anyone else it plays without", async () => {
    const { t, a } = await set(), admin = await join(t, "di@x.test", a, "admin"), member = await join(t, "bo@x.test", a), lease = "lease-of-the-mac";
    const given = async (o: Partial<Doc<"runs">>) => t.query(i.passes.leased, { uuid: await put(t, a, { place: "mac", status: "running", lease, ...o }), lease });
    expect(await given({ by: admin.user })).toEqual(theirs);
    expect([await given({ by: member.user }), await given({ by: undefined })]).toEqual([null, null]);
    // What they are now counts, not what they were when it started.
    const row = (who: Who) => t.run(async (c) => (await c.db.query("members").withIndex("by_team_user", (q) => q.eq("team", a.team).eq("user", who.user)).unique())!._id), di = await row(admin);
    await t.run((c) => c.db.patch(di, { role: "member" })); expect(await given({ by: admin.user })).toBeNull();
    await t.run((c) => c.db.delete(di)); expect(await given({ by: admin.user })).toBeNull();
    // On climbOS's own servers nobody sees it, so a member's test has it as before.
    await put(t, a, { by: member.user }); expect((await claim(t))?.pass).toEqual(theirs);
  });
  test("the page reader of the team's critics and desk tools, for this website only", async () => {
    const { t, a } = await set();
    expect(await t.query(i.passes.forReader, { team: a.team, host: `www.${HOST}` })).toEqual(theirs);
    expect(await t.query(i.passes.forReader, { team: a.team, host: "shop.example" })).toBeNull();
    expect(await t.query(i.passes.forReader, { team: "not-a-team", host: HOST })).toBeNull();
  });
  test("a website the team only watches can't have one", async () => {
    const t = start(), a = await join(t, "ann@x.test"), watch = await t.run((c) => c.db.insert("schedules", { team: a.team, by: a.user, url: `https://${HOST}`, host: HOST, setup: "{}", visitors: 3, limit: DOLLAR, kind: "full", every: "month", hook: "h", on: true, nextAt: NOW, drop: 5, createdAt: 1, watch: { name: "Larkfield" } } as never));
    await put(t, a, { watch, status: "finished" });
    expect(await code(t.mutation(i.passes.setShopify, shop(a)))).toBe("invalid");
    expect(await code(t.mutation(i.passes.make, { token: a.token, team: a.team, host: HOST, at: HOST }))).toBe("invalid");
  });
});

test("it goes with its website and with its team", async () => {
  const t = start(), a = await join(t, "ann@x.test");
  await t.mutation(i.passes.setShopify, shop(a));
  await t.mutation(i.projects.remove, { token: a.token, team: a.team, hosts: [HOST] });
  expect(await t.run((c) => c.db.query("passes").collect())).toEqual([]);
  await t.mutation(i.passes.setShopify, shop(a));
  await t.run(async (c) => { await c.db.patch(a.team, { deletedAt: 1 }); });
  await t.mutation(i.teams.purge, {}); await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.run((c) => c.db.query("passes").collect())).toEqual([]);
});

test("who set it hears once, a week before it ends; the owner does when they have left", async () => {
  const t = start(), a = await join(t, "ann@x.test"), admin = await join(t, "di@x.test", a, "admin"), mails = () => t.run(async (c) => (await c.db.query("outbox").collect()).map((m) => [m.to, m.subject, m.text]));
  await t.mutation(i.passes.setShopify, shop(admin));
  await t.mutation(i.passes.warn, {});
  expect(await mails()).toEqual([]);
  vi.setSystemTime(NOW + 24 * DAY);
  await t.mutation(i.passes.warn, {}); await t.mutation(i.passes.warn, {});
  const [first, ...rest] = await mails();
  expect(rest).toEqual([]); expect(first!.slice(0, 2)).toEqual(["di@x.test", `climbOS’s access to ${HOST} ends on February 10`]);
  expect(first![2]).toContain(`/app/projects/${HOST}?access`); expect(JSON.stringify(first)).not.toMatch(/sig1|c2Vj/);
  // A new one starts anew.
  await t.mutation(i.passes.setShopify, shop(admin, { input: input(END + 86_400) }));
  await t.run(async (c) => { const m = await c.db.query("members").withIndex("by_team_user", (q) => q.eq("team", a.team).eq("user", admin.user)).unique(); await c.db.delete(m!._id); });
  vi.setSystemTime(NOW + 26 * DAY); await t.mutation(i.passes.warn, {});
  expect((await mails()).map((m) => m[0])).toEqual(["di@x.test", "ann@x.test"]);
});

test("a check is asked for by who may set it, and what it found is kept", async () => {
  const t = start(), a = await join(t, "ann@x.test"), member = await join(t, "bo@x.test", a), who = { token: a.token, team: a.team, host: HOST };
  expect(await code(t.mutation(i.passes.beginCheck, who))).toBe("not_found");
  await t.mutation(i.passes.setShopify, shop(a));
  expect(await code(t.mutation(i.passes.beginCheck, { ...who, token: member.token }))).toBe("forbidden");
  expect(await t.mutation(i.passes.beginCheck, who)).toEqual({ url: `https://www.${HOST}/` });
  await t.mutation(i.passes.tried, { ...who, got: false });
  expect((await get(t, a))!.tried).toEqual({ at: NOW, got: false });
});

describe("reading what Shopify gives", () => {
  test("a block with all three, in any order and with or without their names' own spelling", () => {
    const all = { input: input(), signature, agent };
    expect(readPasted(`Signature-Input: ${input()}\nSignature: ${signature}\nSignature-Agent: ${agent}`)).toEqual(all);
    expect(readPasted(`signature-agent=${agent}\r\n\r\n  signature: ${signature}  \nsignature-input : ${input()}`)).toEqual(all);
    expect(readPasted(`Signature-Input\n${input()}\nSignature\n${signature}\nSignature-Agent\n${agent}`)).toEqual(all);
    expect(readPasted(JSON.stringify({ "Signature-Input": input(), Signature: signature, "Signature-Agent": agent }, null, 2))).toEqual(all);
    expect(readPasted(`-H 'Signature-Input: ${input()}' -H 'Signature: ${signature}' -H 'Signature-Agent: ${agent}'`)).toEqual(all);
    // Two of the three, by how they look.
    expect(readPasted(`${input()}\n${signature}`)).toEqual({ input: input(), signature });
    expect(readPasted("hello")).toEqual({});
  });
  test("when it ends, and what is wrong with it", () => {
    expect(endOf(input())).toBe(END * 1000); expect(endOf(input(null))).toBeNull(); expect(endOf('sig1=("a");keyid=";expires=1"')).toBeNull();
    expect(goodSignature({ input: input(), signature, agent }, NOW)).toEqual({ headers: { "Signature-Input": input(), Signature: signature, "Signature-Agent": agent }, endsAt: END * 1000 });
    expect(goodSignature({ input: input(), signature, agent: "https://shopify.com" }, NOW)).toMatchObject({ headers: { "Signature-Agent": agent } });
    expect(goodSignature({ input: input(), signature, agent: "" }, NOW)).toMatchObject({ headers: { "Signature-Agent": agent } });
    expect(goodSignature({ input: input(Math.floor(NOW / 1000) - 60), signature, agent }, NOW)).toEqual({ problem: "This signature has ended already. Make a new one in Shopify." });
    expect(goodSignature({ input: signature, signature: input(), agent }, NOW)).toEqual({ problem: "Signature-Input and Signature are the wrong way round." });
  });
});
