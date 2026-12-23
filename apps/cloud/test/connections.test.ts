// Connecting an account, renewing it, and every way it ends. Nothing here asks a real provider: `fetch` answers from the pretend ones.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal as i } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { ActionCtx } from "../convex/_generated/server";
import type { Role } from "../convex/access";
import { boundTo, withToken, type Tokens } from "../convex/connections";
import { fakeFetch } from "../convex/fake/index";
import { revoked } from "../convex/fake/oauth";
import { b64url, DAY, HOUR, MINUTE, sha256, unseal } from "../convex/lib";
import { META_POSTS, SCOPES, type Provider } from "../convex/providers";
import schema from "../convex/schema";
import { createTeam } from "../convex/teams";
import { seedConnection } from "./seed-connection";

const modules = import.meta.glob("../convex/**/*.ts");
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; user: Id<"users">; team: Id<"teams"> };
const ENV = { SEAL_KEY: b64url(new Uint8Array(32).fill(7)), CONNECT_GOOGLE_ID: "g-id", CONNECT_GOOGLE_SECRET: "g-secret", CONNECT_META_ID: "m-id", CONNECT_META_SECRET: "m-secret", SITE_URL: "https://staging.climbos.test", MAIL: "off", OWNER_EMAILS: "boss@example.test" };
const TOKENS = /fake-(access|refresh|meta)/, ENDED = "This account’s connection has ended. An owner or admin can connect it again in Settings.";
const fetched = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
/** Everything a person or a log could have seen: answers, errors and console lines. */
let seen: string[], n = 0;

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  Object.assign(process.env, ENV); delete process.env.CONNECT_FAKE;
  seen = []; revoked.length = 0;
  fetched.mockReset().mockImplementation(async (url, init) => fakeFetch(url, init));
  vi.stubGlobal("fetch", fetched);
  for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation((...a) => { seen.push(a.map(String).join(" ")); });
});
afterEach(() => {
  expect(seen.join("\n")).not.toMatch(TOKENS);
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  for (const k of [...Object.keys(ENV), "CONNECT_FAKE"]) delete process.env[k];
});

const see = async <X,>(p: Promise<X>): Promise<X> => { const x = await p; seen.push(JSON.stringify(x) ?? ""); return x; };
/** What went wrong. convex-test encodes an error once more each time it passes from a mutation through an action. */
const problem = async (p: Promise<unknown>): Promise<{ code: string; message: string }> => p.then((x) => { seen.push(JSON.stringify(x) ?? ""); return { code: "ok", message: "" }; }, (e) => { let d = e.data ?? { code: String(e), message: "" }; while (typeof d === "string") d = JSON.parse(d); seen.push(JSON.stringify(d), String(e)); return d; });
const asked = (part: string) => fetched.mock.calls.filter(([u]) => u.includes(part)).length;

async function someone(t: T, role: Role = "owner", team?: Id<"teams">, more: { staff?: boolean; email?: string; provedAt?: number } = {}): Promise<Who> {
  const token = `session-${++n}`, hash = await sha256(token), now = Date.now(), { provedAt, ...rest } = more;
  if (more.staff) process.env.STAFF_EMAILS = `owner@climbos.test,${more.email ?? `p${n}@example.test`}`;
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email: `p${n}@example.test`, name: `Person ${n}`, staff: false, recovery: [], createdAt: now, ...rest });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: now, seenAt: now, provedAt, expiresAt: now + 90 * DAY });
    if (!team) return { token, user, team: await createTeam(c, user, "Ann’s team") };
    await c.db.insert("members", { team, user, role, joinedAt: now });
    return { token, user, team };
  });
}
const turn = (t: T, connect: Partial<Record<Provider, boolean>>, by: Id<"users">) => t.run(async (c) => { const s = await c.db.query("settings").first(); if (s) await c.db.patch(s._id, { connect }); else await c.db.insert("settings", { connect, by, updatedAt: Date.now() }); });
async function ready() {
  const t = start(), owner = await someone(t);
  await turn(t, { gmail: true, googleAds: true, meta: true }, owner.user);
  return { t, owner };
}
const at = (w: Who) => ({ token: w.token, team: w.team });
const begin = async (t: T, w: Who, provider: Provider = "gmail", more: { mac?: boolean; posts?: boolean } = {}) => new URL((await t.mutation(i.connections.begin, { ...at(w), provider, ...more })).url);
const finish = (t: T, w: Who, url: URL, code = "fake-code") => t.action(i.connections.finish, { token: w.token, state: url.searchParams.get("state")!, code });
const connect = async (t: T, w: Who, provider: Provider = "gmail") => { await see(finish(t, w, await begin(t, w, provider))); return (await rows(t)).find((r) => r.provider === provider && r.team === w.team && !r.ended)!; };
const rows = (t: T) => t.run((c) => c.db.query("connections").collect());
const row = (t: T, id: Id<"connections">) => t.run((c) => c.db.get(id));
const audit = async (t: T) => (await t.run((c) => c.db.query("audit").collect())).map((a) => a.what);
const open = (t: T, w: Who, id: Id<"connections">, provider: Provider = "gmail") => withToken({ runMutation: t.mutation } as unknown as ActionCtx, { ...at(w), id, provider });
const settle = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);
const inside = async (t: T, id: Id<"connections">) => { const r = (await row(t, id))!; return JSON.parse(await unseal(r.sealed, boundTo(r))) as Tokens; };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("starting to connect", () => {
  test("an Admin is sent to Google for exactly what is needed; a Member is refused", async () => {
    const { t, owner } = await ready(), admin = await someone(t, "admin", owner.team), member = await someone(t, "member", owner.team), viewer = await someone(t, "viewer", owner.team);
    for (const w of [member, viewer]) expect(await problem(begin(t, w))).toEqual({ code: "forbidden", message: "Only the owner or an admin can do this." });
    const url = await begin(t, admin), q = url.searchParams;
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(q.get("scope")!.split(" ")).toEqual(SCOPES.gmail);
    expect(q.get("redirect_uri")).toBe("https://staging.climbos.test/link/google/back");
    expect(Object.fromEntries(q)).toMatchObject({ client_id: "g-id", response_type: "code", access_type: "offline", prompt: "consent select_account", code_challenge_method: "S256" });
    const kept = (await t.run((c) => c.db.query("connectStarts").unique()))!;
    expect(kept).toMatchObject({ hash: await sha256(q.get("state")!), expiresAt: Date.now() + 10 * MINUTE });
    expect(q.get("code_challenge")).toBe(await sha256(await unseal(kept.verifier, kept.hash)));
    expect(JSON.stringify(kept)).not.toContain(q.get("state"));
    expect(url.href).not.toContain("g-secret");
    expect(fetched).toHaveBeenCalledTimes(0);
  });
  test("Meta asks for Page posts only when ticked, and the Mac app's state is marked", async () => {
    const { t, owner } = await ready(), url = await begin(t, owner, "meta", { mac: true }), posts = await begin(t, owner, "meta", { posts: true });
    expect(url.origin + url.pathname).toBe("https://www.facebook.com/v27.0/dialog/oauth");
    expect(url.searchParams.get("scope")).toBe("ads_read");
    expect(url.searchParams.get("redirect_uri")).toBe("https://staging.climbos.test/link/meta/back");
    expect(url.searchParams.get("state")).toMatch(/^m\.[\w-]{43}$/);
    expect(posts.searchParams.get("scope")!.split(/[ ,]/)).toEqual(["ads_read", ...META_POSTS]);
  });
  test("Page posts are kept only when they were ticked", async () => {
    for (const posts of [true, false]) {
      const { t, owner } = await ready();
      await see(finish(t, owner, await begin(t, owner, "meta", { posts })));
      expect((await rows(t))[0]!.scopes).toEqual(["ads_read", ...(posts ? META_POSTS : [])]);
    }
  });
  test("pretend accounts stay on climbOS", async () => {
    const { t, owner } = await ready();
    process.env.CONNECT_FAKE = "1";
    const url = await begin(t, owner);
    expect(url.origin + url.pathname).toBe("https://staging.climbos.test/link/fake");
    expect(url.searchParams.get("for")).toBe("gmail");
    expect(await finish(t, owner, url)).toEqual({ provider: "gmail", label: "owner@example.test", team: owner.team });
    expect(fetched).toHaveBeenCalledTimes(0);
  });
  test("a provider that is off, or without keys, isn't there", async () => {
    const { t, owner } = await ready();
    await turn(t, { googleAds: true }, owner.user);
    expect((await problem(begin(t, owner))).code).toBe("not_found");
    delete process.env.CONNECT_GOOGLE_ID;
    expect((await problem(begin(t, owner, "googleAds"))).code).toBe("not_found");
  });
  test("three of a kind at most, and ended ones don't count", async () => {
    const { t, owner } = await ready(), a = { team: owner.team, user: owner.user, provider: "gmail" as const };
    const other = async (n: number) => { const id = await seedConnection(t, a); await t.run((c) => c.db.patch(id, { subject: `other-${n}` })); };
    await other(1); await other(2);
    const dead = await seedConnection(t, { ...a, ended: "refused" });
    await t.run((c) => c.db.patch(dead, { subject: "other-dead" }));
    expect((await problem(finish(t, owner, await begin(t, owner)))).code).toBe("ok");
    await t.run(async (c) => { for (const r of await c.db.query("connections").collect()) if (r.subject === "fake-sub") await c.db.patch(r._id, { subject: "other-3" }); });
    expect(await problem(finish(t, owner, await begin(t, owner)))).toEqual({ code: "full", message: "A team can connect 3 accounts of each kind. Disconnect one first." });
    // What came back for the fourth is given up, and the three stay.
    expect(revoked).toEqual(["fake-access-1"]);
    expect((await rows(t)).filter((x) => !x.ended)).toHaveLength(3);
    expect((await problem(begin(t, owner, "googleAds"))).code).toBe("ok");
  });
  test("connecting one of the three again replaces it", async () => {
    const { t, owner } = await ready(), mine = await connect(t, owner);
    for (const n of [1, 2]) { const id = await seedConnection(t, { team: owner.team, user: owner.user, provider: "gmail" }); await t.run((c) => c.db.patch(id, { subject: `other-${n}` })); }
    expect(await see(finish(t, owner, await begin(t, owner)))).toEqual({ provider: "gmail", label: "owner@example.test", team: owner.team });
    expect(await rows(t)).toHaveLength(3);
    expect((await row(t, mine._id))!.connectedAt).toBeGreaterThan(mine.connectedAt);
    expect(revoked).toEqual([]);
  });
  test("ten tries an hour", async () => {
    const { t, owner } = await ready();
    for (let k = 0; k < 10; k++) await begin(t, owner);
    expect((await problem(begin(t, owner))).code).toBe("slow_down");
  });
});

describe("finishing", () => {
  test("Google's tokens are sealed, for this team alone", async () => {
    const { t, owner } = await ready();
    expect(await see(finish(t, owner, await begin(t, owner)))).toEqual({ provider: "gmail", label: "owner@example.test", team: owner.team });
    const [r] = await rows(t);
    expect(r).toMatchObject({ team: owner.team, user: owner.user, provider: "gmail", subject: "fake-sub", label: "owner@example.test", scopes: SCOPES.gmail });
    expect(JSON.stringify(r)).not.toMatch(TOKENS);
    expect(await inside(t, r!._id)).toEqual({ access: "fake-access-1", refresh: "fake-refresh-1", expiresAt: Date.now() + HOUR });
    await expect(unseal(r!.sealed, boundTo({ ...r!, team: "other" as Id<"teams"> }))).rejects.toThrow();
    expect(await audit(t)).toContain("connections.connect gmail");
    const sent = new URLSearchParams(String(fetched.mock.calls[0]![1].body));
    expect(Object.fromEntries(sent)).toMatchObject({ grant_type: "authorization_code", client_id: "g-id", redirect_uri: "https://staging.climbos.test/link/google/back", code_verifier: expect.stringMatching(/^[\w-]{43,128}$/) });
  });
  test("Meta's long token, and when it ends", async () => {
    const { t, owner } = await ready();
    expect(await see(finish(t, owner, await begin(t, owner, "meta")))).toEqual({ provider: "meta", label: "Olive Owner", team: owner.team });
    const [r] = await rows(t);
    expect(r).toMatchObject({ provider: "meta", subject: "1000000001", scopes: ["ads_read"], endsAt: Date.now() + 60 * DAY });
    expect((await inside(t, r!._id)).access).toBe("fake-meta-long");
  });
  test("only the person who started it, once, and in ten minutes", async () => {
    const { t, owner } = await ready(), other = await someone(t, "admin", owner.team), url = await begin(t, owner);
    expect((await problem(finish(t, other, url))).code).toBe("other_person");
    expect(fetched).toHaveBeenCalledTimes(0);
    expect((await problem(finish(t, owner, url))).code).toBe("ok");
    const calls = fetched.mock.calls.length, before = await rows(t);
    expect(await problem(finish(t, owner, url))).toMatchObject({ code: "expired", message: "That link was used already or took too long. If the account isn’t listed, connect it again." });
    expect(await rows(t)).toEqual(before);
    const late = await begin(t, owner);
    vi.setSystemTime(Date.now() + 10 * MINUTE + 1);
    expect((await problem(finish(t, owner, late))).code).toBe("expired");
    expect(fetched).toHaveBeenCalledTimes(calls);
  });
  test("someone who lost the role, or whose provider went off, is refused before Google is asked", async () => {
    const { t, owner } = await ready(), admin = await someone(t, "admin", owner.team), url = await begin(t, admin), mine = await begin(t, owner);
    await t.mutation(i.teams.setRole, { ...at(owner), user: admin.user, role: "member" });
    expect((await problem(finish(t, admin, url))).code).toBe("forbidden");
    await turn(t, {}, owner.user);
    expect((await problem(finish(t, owner, mine))).code).toBe("off");
    expect(fetched).toHaveBeenCalledTimes(0);
  });
  test("someone who loses the role while Google answers gets nothing, and the access is given back", async () => {
    const { t, owner } = await ready(), admin = await someone(t, "admin", owner.team), url = await begin(t, admin);
    fetched.mockImplementationOnce(async (u, init) => { await t.mutation(i.teams.setRole, { ...at(owner), user: admin.user, role: "viewer" }); return fakeFetch(u, init); });
    expect((await problem(finish(t, admin, url))).code).toBe("forbidden");
    expect(await rows(t)).toEqual([]);
    expect(revoked).toEqual(["fake-access-1"]);
  });
  test.each(["fake-norefresh", "fake-noscope"])("%s: no permission, nothing kept, and what came back is given up", async (code) => {
    const { t, owner } = await ready();
    expect(await problem(finish(t, owner, await begin(t, owner), code))).toEqual({ code: "no_permission", message: "Google didn’t give climbOS permission to read that. Connect again and leave the box ticked." });
    expect(await rows(t)).toEqual([]);
    expect(revoked).toContain("fake-access-1");
  });
  test("Meta without ads_read: the same", async () => {
    const { t, owner } = await ready();
    expect((await problem(finish(t, owner, await begin(t, owner, "meta"), "fake-declined"))).code).toBe("no_permission");
    expect(await rows(t)).toEqual([]);
    expect(revoked).toEqual(["fake-meta-declined"]);
  });
  test("a refused second connection doesn't end the account's first one", async () => {
    const { t, owner } = await ready();
    await connect(t, owner);
    expect((await problem(finish(t, owner, await begin(t, owner, "googleAds"), "fake-noscope"))).code).toBe("no_permission");
    expect(revoked).toEqual([]);
    expect((await rows(t)).map((r) => [r.provider, r.ended])).toEqual([["gmail", undefined]]);
  });
  /** Answers `part` of an address with this once it's asked for, and everything else as usual. */
  const failing = (part: string, answer: () => Response) => fetched.mockImplementation(async (u, init) => (u.includes(part) && init.method !== "DELETE" ? answer() : fakeFetch(u, init)));
  test.each(["fb_exchange_token", "/me?", "/me/permissions"])("Meta failing at %s while connecting again leaves the working connection alone, in any team", async (part) => {
    for (const same of [true, false]) {
      const { t, owner } = await ready(), again = same ? owner : await someone(t), first = await connect(t, owner, "meta");
      failing(part, () => json({ error: { code: 2 } }, 503));
      expect((await problem(finish(t, again, await begin(t, again, "meta")))).code).toBe("failed");
      expect(revoked).toEqual([]);
      expect(await rows(t)).toEqual([first]);
      fetched.mockImplementation(async (u, init) => fakeFetch(u, init));
    }
  });
  test("an account that never became known isn't revoked, and the log says so", async () => {
    const { t, owner } = await ready();
    failing("/me?", () => json({}, 503));
    expect((await problem(finish(t, owner, await begin(t, owner, "meta")))).code).toBe("failed");
    expect(await audit(t)).toContain("connections.revokeUnconfirmed meta");
    await connect(t, owner);
    fetched.mockImplementationOnce(async () => json({ access_token: "fake-access-8", refresh_token: "fake-refresh-8", expires_in: 3600, scope: SCOPES.googleAds.join(" "), id_token: "nonsense" }));
    expect((await problem(finish(t, owner, await begin(t, owner, "googleAds")))).code).toBe("failed");
    expect(await audit(t)).toContain("connections.revokeUnconfirmed googleAds");
    expect(revoked).toEqual([]);
  });
  test("Meta's exchange failing for a new account gives the access back", async () => {
    const { t, owner } = await ready();
    failing("fb_exchange_token", () => json({}, 503));
    expect((await problem(finish(t, owner, await begin(t, owner, "meta")))).code).toBe("failed");
    expect(revoked).toEqual(["fake-meta-short"]);
  });
  test("disconnected while it was being connected again: it stays disconnected", async () => {
    for (const provider of ["gmail", "meta"] as const) {
      const { t, owner } = await ready(), old = await connect(t, owner, provider), url = await begin(t, owner, provider);
      let once = false;
      fetched.mockImplementation(async (u, init) => {
        const answer = await fakeFetch(u, init);
        if (!once) { once = true; await t.mutation(i.connections.remove, { ...at(owner), id: old._id }); await t.action(i.connections.goodbye, { ids: [old._id], tries: 1 }); }
        return answer;
      });
      expect((await problem(finish(t, owner, url))).code).toBe("failed");
      expect(await rows(t)).toEqual([]);
      fetched.mockImplementation(async (u, init) => fakeFetch(u, init));
    }
  });
  test("a code Google doesn't take, an address it never checked, and Google being away", async () => {
    const { t, owner } = await ready();
    expect((await problem(finish(t, owner, await begin(t, owner), "nonsense"))).code).toBe("failed");
    const part = (o: object) => b64url(new TextEncoder().encode(JSON.stringify(o)));
    fetched.mockImplementationOnce(async () => json({ access_token: "fake-access-7", refresh_token: "fake-refresh-7", expires_in: 3600, scope: SCOPES.gmail.join(" "), id_token: `x.${part({ iss: "https://accounts.google.com", aud: "g-id", sub: "s", email: "a@example.test", email_verified: false })}.x` }));
    expect((await problem(finish(t, owner, await begin(t, owner)))).code).toBe("failed");
    expect(revoked).toEqual(["fake-access-7"]);
    fetched.mockRejectedValueOnce(new Error("fake-access-1"));
    expect((await problem(finish(t, owner, await begin(t, owner)))).code).toBe("offline");
    expect(await rows(t)).toEqual([]);
  });
  test("the same account again takes the place of its row", async () => {
    const { t, owner } = await ready(), first = await connect(t, owner);
    await t.run((c) => c.db.patch(first._id, { ended: { at: Date.now(), why: "refused" } }));
    const again = await connect(t, owner);
    expect(again._id).toBe(first._id);
    expect(again.connectedAt).toBeGreaterThan(first.connectedAt);
    expect(await rows(t)).toHaveLength(1);
  });
});

describe("what people see", () => {
  test("a Viewer sees nothing, a Member the shared accounts, Admins and the person a mailbox", async () => {
    const { t, owner } = await ready(), [admin, member, viewer] = [await someone(t, "admin", owner.team), await someone(t, "member", owner.team), await someone(t, "viewer", owner.team)];
    await connect(t, admin); await connect(t, admin, "googleAds"); await connect(t, admin, "meta");
    const list = async (w: Who) => (await see(t.query(i.connections.list, at(w))));
    expect((await problem(t.query(i.connections.list, at(viewer)))).code).toBe("forbidden");
    expect((await list(member)).map((r) => [r.provider, r.mine, r.canRemove, r.shares])).toEqual([["googleAds", false, false, []], ["meta", false, false, []]]);
    expect((await list(owner)).map((r) => [r.provider, r.mine, r.canRemove, r.shares])).toEqual([["gmail", false, true, ["googleAds"]], ["googleAds", false, true, ["gmail"]], ["meta", false, true, []]]);
    expect((await list(admin))[0]).toMatchObject({ mine: true, label: "owner@example.test", by: expect.stringMatching(/^Person/) });
    await t.mutation(i.teams.setRole, { ...at(owner), user: admin.user, role: "member" });
    expect((await list(admin)).map((r) => r.provider)).toEqual(["gmail", "googleAds", "meta"]);
    const on = (w: Who) => see(t.query(i.connections.on, at(w)));
    expect(await on(owner)).toEqual({ gmail: true, googleAds: true, meta: true, fake: false, canConnect: true });
    expect(await on(member)).toMatchObject({ gmail: true, canConnect: false });
    process.env.CONNECT_FAKE = "1";
    expect(await on(viewer)).toEqual({ gmail: false, googleAds: false, meta: false, fake: false, canConnect: false });
  });
  test("each says whether it reads page posts", async () => {
    const { t, owner } = await ready(), said = async () => (await t.query(i.connections.list, at(owner))).map((r) => [r.provider, r.posts]);
    // The pretend Meta grants only the ads permission.
    fetched.mockImplementation(async (u, init) => (u.includes("/me/permissions") ? json({ data: [...SCOPES.meta, ...META_POSTS].map((permission) => ({ permission, status: "granted" })) }) : fakeFetch(u, init)));
    await connect(t, owner);
    await see(finish(t, owner, await begin(t, owner, "meta", { posts: true })));
    expect(await said()).toEqual([["gmail", false], ["meta", true]]);
    // One of the three was declined, or taken back: connecting again must still ask for them.
    await t.run(async (c) => { const m = (await c.db.query("connections").collect()).find((r) => r.provider === "meta")!; await c.db.patch(m._id, { scopes: [...SCOPES.meta, META_POSTS[0]!] }); });
    expect(await said()).toEqual([["gmail", false], ["meta", true]]);
    await see(finish(t, owner, await begin(t, owner, "meta")));
    expect(await said()).toEqual([["gmail", false], ["meta", false]]);
  });
  test("one whose provider was switched off is still shown to whoever can disconnect it", async () => {
    const { t, owner } = await ready(), member = await someone(t, "member", owner.team);
    await connect(t, owner, "googleAds");
    await turn(t, {}, owner.user);
    expect((await t.query(i.connections.list, at(owner))).map((r) => r.provider)).toEqual(["googleAds"]);
    expect(await t.query(i.connections.list, at(member))).toEqual([]);
  });
  test("staff see switches and codes, never a key", async () => {
    const { t, owner } = await ready(), boss = await someone(t, "owner", undefined, { staff: true, provedAt: Date.now() });
    const a = await connect(t, owner), b = await connect(t, owner, "meta");
    await t.run(async (c) => { await c.db.patch(a._id, { last: { ok: false, code: "invalid_grant", at: 5 } }); await c.db.patch(b._id, { last: { ok: false, code: "190", at: 9 } }); });
    const s = await see(t.query(i.connections.switches, { token: boss.token }));
    expect(s).toEqual({
      keys: { google: true, meta: true }, on: { gmail: true, googleAds: true, meta: true }, redirect: { google: "https://staging.climbos.test/link/google/back", meta: "https://staging.climbos.test/link/meta/back" }, fake: false,
      live: { gmail: 1, googleAds: 0, meta: 1 }, errors: [{ provider: "meta", code: "190", at: 9 }, { provider: "gmail", code: "invalid_grant", at: 5 }],
    });
    expect(JSON.stringify(s)).not.toMatch(/g-id|g-secret|m-id|m-secret/);
    expect((await problem(t.query(i.connections.switches, { token: owner.token }))).code).toBe("not_found");
    await t.mutation(i.connections.setSwitch, { token: boss.token, provider: "gmail", on: false });
    expect((await t.query(i.connections.switches, { token: boss.token })).on).toEqual({ gmail: false, googleAds: true, meta: true });
    expect(await audit(t)).toContain("connections.switch gmail off");
    expect(await problem(open(t, owner, a._id))).toMatchObject({ code: "not_found" });
  });
  test("a switch needs a recent code, and staff", async () => {
    const { t, owner } = await ready(), stale = await someone(t, "owner", undefined, { staff: true, provedAt: Date.now() - 11 * MINUTE }), plain = await someone(t, "owner", undefined, { provedAt: Date.now() });
    expect((await problem(t.mutation(i.connections.setSwitch, { token: stale.token, provider: "gmail", on: false }))).code).toBe("prove");
    expect((await problem(t.mutation(i.connections.setSwitch, { token: plain.token, provider: "gmail", on: false }))).code).toBe("not_found");
    void owner;
  });
  test("an API key and a connected app are nobody to every function", async () => {
    const { t, owner } = await ready(), id = await seedConnection(t, { team: owner.team, user: owner.user, provider: "googleAds" }), now = Date.now();
    await t.run(async (c) => { await c.db.insert("apiKeys", { team: owner.team, name: "Key", hash: await sha256("cos_key"), tail: "key", scopes: ["runs:read", "runs:write"], by: owner.user, createdAt: now }); });
    for (const token of ["cos_key", "cos_at_app"]) {
      const w = { token, team: owner.team };
      for (const p of [
        () => t.query(i.connections.on, w), () => t.mutation(i.connections.begin, { ...w, provider: "gmail" }), () => t.action(i.connections.finish, { token, state: "x", code: "fake-code" }), () => t.query(i.connections.list, w),
        () => t.mutation(i.connections.remove, { ...w, id }), () => t.query(i.connections.switches, { token }), () => t.mutation(i.connections.setSwitch, { token, provider: "gmail", on: true }), () => open(t, { ...owner, token }, id, "googleAds"),
      ]) expect((await problem(p())).code).toBe("signed_out");
    }
    expect(fetched).toHaveBeenCalledTimes(0);
  });
});

describe("disconnecting", () => {
  const remove = (t: T, w: Who, id: Id<"connections">) => see(t.mutation(i.connections.remove, { ...at(w), id }));
  test("nothing can use it from that moment, Google is told, and the row goes", async () => {
    const { t, owner } = await ready(), { _id } = await connect(t, owner), calls = fetched.mock.calls.length;
    expect(await remove(t, owner, _id)).toEqual({ also: [] });
    expect((await row(t, _id))!.ended!.why).toBe("removed");
    expect(await t.query(i.connections.list, at(owner))).toEqual([]);
    expect(await problem(open(t, owner, _id))).toEqual({ code: "ended", message: ENDED });
    expect(fetched).toHaveBeenCalledTimes(calls);
    // What waits to run holds no token: Convex keeps it for days.
    expect(JSON.stringify(await t.run((c) => c.db.system.query("_scheduled_functions").collect()))).not.toMatch(TOKENS);
    await settle(t);
    expect(await row(t, _id)).toBeNull();
    expect(revoked).toEqual(["fake-refresh-1"]);
    expect(await audit(t)).toContain("connections.disconnect gmail");
    expect((await audit(t)).join()).not.toContain("revokeUnconfirmed");
  });
  test("Meta is told too", async () => {
    const { t, owner } = await ready(), { _id } = await connect(t, owner, "meta");
    await remove(t, owner, _id); await settle(t);
    expect([await row(t, _id), revoked]).toEqual([null, ["fake-meta-long"]]);
  });
  test.each(["gmail", "meta"] as const)("%s away: three tries a minute apart, then the row goes and the log says it wasn't confirmed", async (provider) => {
    const { t, owner } = await ready(), id = await seedConnection(t, { team: owner.team, user: owner.user, provider, access: "fake-down", refresh: "fake-down" }), from = Date.now(), times: number[] = [];
    fetched.mockImplementation(async (u, init) => { times.push(Date.now() - from); return fakeFetch(u, init); });
    await remove(t, owner, id); await settle(t);
    expect(times).toHaveLength(3);
    expect(times[2]! - times[0]!).toBeGreaterThanOrEqual(2 * MINUTE);
    expect(await row(t, id)).toBeNull();
    expect(await audit(t)).toContain(`connections.revokeUnconfirmed ${provider}`);
  });
  test("a try that never came back still ends within the hour, unconfirmed", async () => {
    const { t, owner } = await ready(), id = await seedConnection(t, { team: owner.team, user: owner.user, provider: "gmail" });
    // As if the machine running the tries was lost: none of them ever comes.
    await t.run((c) => c.db.patch(id, { ended: { at: Date.now(), why: "removed" } }));
    vi.setSystemTime(Date.now() + 9 * MINUTE);
    await t.mutation(i.connections.tidy, {});
    expect(await row(t, id)).not.toBeNull();
    vi.setSystemTime(Date.now() + 2 * MINUTE);
    await t.mutation(i.connections.tidy, {});
    expect(await row(t, id)).toBeNull();
    expect((await audit(t)).filter((x) => x.includes("Unconfirmed"))).toEqual(["connections.revokeUnconfirmed gmail"]);
  });
  test("five hundred others that ended don't hold it up", async () => {
    const { t, owner } = await ready(), a = { team: owner.team, user: owner.user, provider: "gmail" as const }, one = await seedConnection(t, { ...a, ended: "refused" });
    await t.run(async (c) => { const { _id, _creationTime, ...rest } = (await c.db.get(one))!; for (let k = 0; k < 500; k++) await c.db.insert("connections", rest); });
    vi.setSystemTime(Date.now() + 1);
    const id = await seedConnection(t, { ...a, ended: "removed" });
    vi.setSystemTime(Date.now() + 11 * MINUTE);
    await t.mutation(i.connections.tidy, {});
    expect(await row(t, id)).toBeNull();
  });
  test("a token Google already ended counts as ended", async () => {
    const { t, owner } = await ready(), id = await seedConnection(t, { team: owner.team, user: owner.user, provider: "gmail" });
    fetched.mockImplementation(async () => json({ error: "invalid_token" }, 400));
    await remove(t, owner, id); await settle(t);
    expect(fetched).toHaveBeenCalledTimes(1);
    expect((await audit(t)).join()).not.toContain("Unconfirmed");
  });
  test("a Meta token that no longer works can't end the permission, so it isn't called confirmed", async () => {
    const { t, owner } = await ready(), id = await seedConnection(t, { team: owner.team, user: owner.user, provider: "meta" });
    fetched.mockImplementation(async () => json({ error: { code: 190 } }, 400));
    await remove(t, owner, id); await settle(t);
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(await row(t, id)).toBeNull();
    expect(await audit(t)).toContain("connections.revokeUnconfirmed meta");
  });
  test("Google ends Gmail and Google Ads of one account together, in every team", async () => {
    const { t, owner } = await ready(), other = await someone(t), gmail = await connect(t, owner);
    await connect(t, owner, "googleAds"); await connect(t, other, "googleAds"); await connect(t, owner, "meta");
    expect(await remove(t, owner, gmail._id)).toEqual({ also: ["googleAds"] });
    await settle(t);
    expect((await rows(t)).map((r) => r.provider)).toEqual(["meta"]);
    // The other team's log says what happened, and doesn't name someone from outside it.
    const theirs = (await t.run((c) => c.db.query("audit").collect())).filter((x) => x.team === other.team && x.what.startsWith("connections.disconnect"));
    expect(theirs.map((x) => [x.what, x.user])).toEqual([["connections.disconnectElsewhere googleAds", undefined]]);
  });
  test("one confirmed answer covers every row of the account, and the other team learns why", async () => {
    for (const first of ["", "fake-down"]) {
      const { t, owner } = await ready(), other = await someone(t), a = await connect(t, owner, "meta"), b = await connect(t, other, "meta");
      // Whichever row is asked about first, one is already dead at Meta once the other was ended.
      let ended = false;
      fetched.mockImplementation(async (u, init) => { if (init.method !== "DELETE") return fakeFetch(u, init); if (ended || (first && !fetched.mock.calls.some(([, x]) => x !== init && x.method === "DELETE"))) return json({ error: { code: 190 } }, 400); ended = true; return fakeFetch(u, init); });
      fetched.mockClear();
      await remove(t, owner, a._id); await settle(t);
      expect([await row(t, a._id), await row(t, b._id)]).toEqual([null, null]);
      expect((await audit(t)).join()).not.toContain("Unconfirmed");
      const said = await t.run((c) => c.db.query("audit").collect());
      expect(said.filter((x) => x.team === other.team).at(-1)).toMatchObject({ what: "connections.disconnectElsewhere meta" });
      expect(said.filter((x) => x.what.includes("Elsewhere")).every((x) => x.user === undefined)).toBe(true);
      fetched.mockImplementation(async (u, init) => fakeFetch(u, init));
    }
  });
  test("a provider that is away holds up every row of the account, and a later yes covers them all", async () => {
    for (const back of [true, false]) {
      const { t, owner } = await ready(), other = await someone(t), a = await connect(t, owner, "meta"), b = await connect(t, other, "meta");
      let tries = 0;
      fetched.mockImplementation(async (u, init) => (init.method !== "DELETE" ? fakeFetch(u, init) : back && ++tries > 2 ? fakeFetch(u, init) : json({}, 503)));
      await remove(t, owner, a._id); await settle(t);
      expect([await row(t, a._id), await row(t, b._id)]).toEqual([null, null]);
      expect((await audit(t)).filter((x) => x.includes("Unconfirmed"))).toHaveLength(back ? 0 : 2);
      fetched.mockImplementation(async (u, init) => fakeFetch(u, init));
    }
  });
  test("clearing away a dead one leaves the same account's working ones alone", async () => {
    for (const [dead, live, why] of [["gmail", "gmail", "refused"], ["meta", "meta", "expired"], ["gmail", "googleAds", "refused"], ["meta", "meta", "late"]] as const) for (const how of ["remove", "leave"] as const) {
      const { t, owner } = await ready(), admin = await someone(t, "admin", owner.team), other = dead === live ? await someone(t) : owner;
      const id = await seedConnection(t, { team: owner.team, user: admin.user, provider: dead, ...(why === "late" ? { expiresAt: Date.now() - DAY } : { ended: why }) }), works = await connect(t, other, live), calls = fetched.mock.calls.length;
      expect((await t.query(i.connections.list, at(owner))).find((r) => r.id === id)!.shares).toEqual([]);
      if (how === "remove") expect(await remove(t, owner, id)).toEqual({ also: [] }); else await t.mutation(i.teams.remove, { ...at(owner), user: admin.user });
      await settle(t);
      expect(await row(t, id)).toBeNull();
      expect(await row(t, works._id)).toEqual(works);
      expect(fetched).toHaveBeenCalledTimes(calls);
      expect(await audit(t)).toContain(`connections.disconnect ${dead}`);
      expect((await audit(t)).join()).not.toMatch(/Unconfirmed|Elsewhere/);
    }
  });
  test("a dead one with nothing else on the account is still given up at the provider", async () => {
    const { t, owner } = await ready(), id = await seedConnection(t, { team: owner.team, user: owner.user, provider: "gmail", ended: "refused" });
    await remove(t, owner, id); await settle(t);
    expect([await row(t, id), revoked]).toEqual([null, ["fake-refresh-1"]]);
  });
  test("connected again before Google was told: the new one isn't ended", async () => {
    const { t, owner } = await ready(), old = await connect(t, owner);
    await remove(t, owner, old._id);
    const next = await connect(t, owner);
    expect(next._id).not.toBe(old._id);
    await settle(t);
    expect(revoked).toEqual([]);
    expect((await rows(t)).map((r) => [r._id, r.ended])).toEqual([[next._id, undefined]]);
    expect(await audit(t)).toContain("connections.revokeUnconfirmed gmail");
  });
  test("a Member can't remove an Admin's; the person who connected can, also as a Member; another team can't", async () => {
    const { t, owner } = await ready(), admin = await someone(t, "admin", owner.team), member = await someone(t, "member", owner.team), stranger = await someone(t), c = await connect(t, admin, "googleAds");
    expect((await problem(remove(t, member, c._id))).code).toBe("forbidden");
    expect((await problem(remove(t, stranger, c._id))).code).toBe("not_found");
    await t.mutation(i.teams.setRole, { ...at(owner), user: admin.user, role: "member" });
    expect((await row(t, c._id))!.ended).toBeUndefined();
    expect((await problem(remove(t, admin, c._id))).code).toBe("ok");
    await settle(t);
    expect(await rows(t)).toEqual([]);
  });
  test("it works with the provider switched off", async () => {
    const { t, owner } = await ready(), c = await connect(t, owner);
    await turn(t, {}, owner.user);
    await remove(t, owner, c._id); await settle(t);
    expect([await rows(t), revoked]).toEqual([[], ["fake-refresh-1"]]);
  });
});

describe("a connection ends with its person and its team", () => {
  const proved = (t: T, w: Who) => t.run(async (c) => { const s = await c.db.query("sessions").withIndex("by_user", (q) => q.eq("user", w.user)).unique(); await c.db.patch(s!._id, { provedAt: Date.now() }); });
  const gone = async (t: T, id: Id<"connections">) => {
    expect((await row(t, id))!.ended!.why).toBe("removed");
    await settle(t);
    expect(await row(t, id)).toBeNull();
    expect(revoked).toEqual(["fake-refresh-1"]);
  };
  const theirs = async () => { const { t, owner } = await ready(), admin = await someone(t, "admin", owner.team); return { t, owner, admin, mine: await seedConnection(t, { team: owner.team, user: owner.user, provider: "meta" }), id: (await connect(t, admin))._id }; };

  test("removed from the team; others' connections stay", async () => {
    const { t, owner, admin, id, mine } = await theirs();
    await t.mutation(i.teams.remove, { ...at(owner), user: admin.user });
    await gone(t, id);
    expect((await row(t, mine))!.ended).toBeUndefined();
  });
  test("leaving it", async () => {
    const { t, admin, id } = await theirs();
    await t.mutation(i.teams.remove, { ...at(admin), user: admin.user });
    await gone(t, id);
  });
  test("made a Viewer", async () => {
    const { t, owner, admin, id } = await theirs();
    await t.mutation(i.teams.setRole, { ...at(owner), user: admin.user, role: "viewer" });
    await gone(t, id);
  });
  test("staff who made the team, once its owner takes it over", async () => {
    const { t, owner } = await ready(), next = await someone(t, "admin", owner.team), { _id } = await connect(t, owner), { giveTeam } = await import("../convex/teams");
    await t.run((c) => giveTeam(c, owner.team, next.user));
    await gone(t, _id);
  });
  test("their account deleted", async () => {
    const { t, admin, id } = await theirs();
    await proved(t, admin);
    await t.mutation(i.auth.deleteAccount, { token: admin.token });
    await gone(t, id);
  });
  test("the team deleted by its owner", async () => {
    const { t, owner, id, mine } = await theirs();
    await t.run((c) => c.db.delete(mine));
    await proved(t, owner);
    await t.mutation(i.teams.destroy, at(owner));
    await gone(t, id);
  });
  test("the team deleted by the platform owner", async () => {
    const { t, owner, id, mine } = await theirs(), boss = await someone(t, "owner", undefined, { staff: true, email: "boss@example.test", provedAt: Date.now() });
    await t.run((c) => c.db.delete(mine));
    await t.mutation(i.admin.deleteTeam, { token: boss.token, team: owner.team });
    await gone(t, id);
  });
  test("a team erased for good leaves none behind", async () => {
    const { t, owner, id, mine } = await theirs();
    await t.run(async (c) => { await c.db.delete(mine); await c.db.patch(owner.team, { deletedAt: Date.now() - 31 * DAY }); });
    await t.mutation(i.teams.purge, {});
    await settle(t);
    expect([await row(t, id), revoked]).toEqual([null, ["fake-refresh-1"]]);
  });
});

describe("renewing", () => {
  const stale = async (more: { refresh?: string } = {}) => { const { t, owner } = await ready(); return { t, owner, id: await seedConnection(t, { team: owner.team, user: owner.user, provider: "gmail", expiresAt: Date.now() + 30_000, ...more }) }; };
  test("a token about to end is renewed once, and sealed", async () => {
    const { t, owner, id } = await stale();
    expect((await open(t, owner, id)).access).toBe("fake-access-2");
    expect(asked("/token")).toBe(1);
    expect(await inside(t, id)).toEqual({ access: "fake-access-2", refresh: "fake-refresh-1", expiresAt: Date.now() + HOUR });
    expect(JSON.stringify(await row(t, id))).not.toMatch(TOKENS);
    expect((await row(t, id))!.last).toEqual({ ok: true, code: "", at: Date.now() });
    expect((await open(t, owner, id)).access).toBe("fake-access-2");
    expect(asked("/token")).toBe(1);
  });
  test("one with more than a minute left isn't", async () => {
    const { t, owner } = await ready(), id = await seedConnection(t, { team: owner.team, user: owner.user, provider: "gmail", expiresAt: Date.now() + 61_000 });
    expect((await open(t, owner, id)).access).toBe("fake-access-1");
    expect(fetched).toHaveBeenCalledTimes(0);
  });
  test("Google refusing ends it", async () => {
    const { t, owner, id } = await stale({ refresh: "fake-dead" });
    expect(await problem(open(t, owner, id))).toEqual({ code: "ended", message: ENDED });
    expect(await row(t, id)).toMatchObject({ ended: { why: "refused" }, last: { ok: false, code: "invalid_grant" } });
    expect((await problem(open(t, owner, id))).code).toBe("ended");
    expect(asked("/token")).toBe(1);
  });
  test("Google away, or climbOS's own keys refused, doesn't end it", async () => {
    const { t, owner, id } = await stale(), later = "Google couldn’t be read just now. Try again in a minute.";
    fetched.mockImplementationOnce(async () => json({ error: "invalid_client" }, 401));
    expect((await problem(open(t, owner, id))).message).toBe(later);
    fetched.mockImplementationOnce(async () => json({}, 503));
    expect((await problem(open(t, owner, id))).message).toBe(later);
    fetched.mockRejectedValueOnce(new Error("no"));
    expect((await problem(open(t, owner, id))).code).toBe("offline");
    expect((await row(t, id))!.ended).toBeUndefined();
    expect((await open(t, owner, id)).access).toBe("fake-access-2");
  });
  /** Two renewals at once: both have asked Google before either is answered, and the answers come back in the order given. */
  async function race(answers: [Response, Response], order: [0 | 1, 0 | 1]) {
    const { t, owner, id } = await stale(), let_: ((r: Response) => void)[] = [];
    fetched.mockImplementation(() => new Promise((ok) => { let_.push(ok); }));
    const both = [open(t, owner, id), open(t, owner, id)].map((p) => p.then((x) => x.access, async (e) => (await problem(Promise.reject(e))).code));
    await vi.waitFor(() => expect(let_).toHaveLength(2));
    for (const k of order) { let_[k]!(answers[k]); await both[k]; }
    return { t, owner, id, got: await Promise.all(both) };
  }
  const renewed = (name: string, seconds: number) => json({ access_token: name, expires_in: seconds });
  test("two at once: the one that lasts longer is kept, whichever comes back last", async () => {
    for (const order of [[0, 1], [1, 0]] as [0 | 1, 0 | 1][]) {
      const { t, id } = await race([renewed("fake-access-old", 3000), renewed("fake-access-new", 3600)], order);
      expect(await inside(t, id)).toMatchObject({ access: "fake-access-new", refresh: "fake-refresh-1" });
      expect((await row(t, id))!.ended).toBeUndefined();
    }
  });
  test("two at once and one refused: the connection stays and both are served", async () => {
    const { t, id, got } = await race([renewed("fake-access-new", 3600), json({ error: "invalid_grant" }, 400)], [0, 1]);
    expect(got).toEqual(["fake-access-new", "fake-access-new"]);
    expect((await row(t, id))!.ended).toBeUndefined();
    const other = await race([renewed("fake-access-new", 3600), json({ error: "invalid_grant" }, 400)], [1, 0]);
    expect(other.got).toEqual(["fake-access-new", "ended"]);
    expect((await row(other.t, other.id))!.ended).toBeUndefined();
    expect((await inside(other.t, other.id)).access).toBe("fake-access-new");
  });
  test("disconnected while Google answers: nobody gets the new token, and it isn't kept", async () => {
    const { t, owner, id } = await stale();
    fetched.mockImplementationOnce(async (u, init) => { await t.mutation(i.connections.remove, { ...at(owner), id }); return fakeFetch(u, init); });
    expect((await problem(open(t, owner, id))).code).toBe("ended");
    expect((await inside(t, id)).access).toBe("fake-access-1");
  });
  test("connected again while an old renewal is out: its answer changes nothing", async () => {
    for (const answer of [renewed("fake-access-old", 99_999), json({ error: "invalid_grant" }, 400)]) {
      const { t, owner, id } = await stale();
      fetched.mockImplementationOnce(async () => { fetched.mockImplementation(async (u, init) => fakeFetch(u, init)); await connect(t, owner); return answer; });
      expect((await open(t, owner, id)).access).toBe("fake-access-1");
      expect((await row(t, id))!.ended).toBeUndefined();
      expect(await inside(t, id)).toMatchObject({ access: "fake-access-1", refresh: "fake-refresh-1" });
    }
  });
  describe("a provider that refuses the token on use", () => {
    const LIST = { gmail: "https://gmail.googleapis.com/gmail/v1/users/me/messages", meta: "https://graph.facebook.com/v27.0/me/accounts" };
    const dead = { gmail: () => json({ error: { status: "UNAUTHENTICATED" } }, 401), meta: () => json({ error: { code: 190 } }, 400) };
    const held = async (provider: "gmail" | "meta") => { const { t, owner } = await ready(), id = await seedConnection(t, { team: owner.team, user: owner.user, provider }); return { t, owner, id, use: await open(t, owner, id, provider) }; };
    const bearers = () => fetched.mock.calls.filter(([u]) => !u.includes("/token")).map(([, x]) => new Headers(x.headers).get("authorization"));
    /** Google's API takes only the tokens given, and its sign-in answers as usual or as told. */
    const takes = (good: string[], renewal?: () => Response) => fetched.mockImplementation(async (u, init) => {
      if (u.includes("/token")) return renewal?.() ?? fakeFetch(u, init);
      return good.some((x) => new Headers(init.headers).get("authorization") === `Bearer ${x}`) ? json({ messages: [] }) : dead.gmail();
    });
    test("meta: ends it at once, as there is nothing to renew", async () => {
      const { t, owner, id, use } = await held("meta");
      fetched.mockImplementation(async () => dead.meta());
      expect((await use.ask(LIST.meta)).status).toBe(400);
      expect(bearers()).toEqual([`Bearer ${use.access}`]);
      expect(await row(t, id)).toMatchObject({ ended: { why: "refused" }, last: { ok: false, code: "190" } });
      expect((await problem(open(t, owner, id, "meta"))).code).toBe("ended");
      expect(fetched).toHaveBeenCalledTimes(1);
    });
    test("google: a token that ran out during a slow action is renewed once, and the connection stays", async () => {
      const { t, owner } = await ready(), id = await seedConnection(t, { team: owner.team, user: owner.user, provider: "gmail", expiresAt: Date.now() + 61_000 }), use = await open(t, owner, id);
      vi.setSystemTime(Date.now() + 62_000);
      takes(["fake-access-2"]);
      expect((await use.ask(LIST.gmail)).status).toBe(200);
      expect((await use.ask(LIST.gmail)).status).toBe(200);
      expect(bearers()).toEqual(["Bearer fake-access-1", "Bearer fake-access-2", "Bearer fake-access-2"]);
      expect(asked("/token")).toBe(1);
      expect((await row(t, id))!.ended).toBeUndefined();
      expect(await inside(t, id)).toMatchObject({ access: "fake-access-2", refresh: "fake-refresh-1" });
    });
    test("google: several refused at once renew once", async () => {
      const { t, id, use } = await held("gmail");
      takes(["fake-access-2"]);
      expect((await Promise.all([1, 2, 3].map(() => use.ask(LIST.gmail)))).map((x) => x.status)).toEqual([200, 200, 200]);
      expect(asked("/token")).toBe(1);
      expect((await row(t, id))!.ended).toBeUndefined();
    });
    test("google: a token refused before its time is replaced, even by one that ends sooner, and a second use takes the new one", async () => {
      const { t, owner, id, use } = await held("gmail"), other = await open(t, owner, id);
      takes(["fake-access-new"], () => json({ access_token: "fake-access-new", expires_in: 60 }));
      expect((await use.ask(LIST.gmail)).status).toBe(200);
      expect((await inside(t, id)).access).toBe("fake-access-new");
      expect((await other.ask(LIST.gmail)).status).toBe(200);
      expect(asked("/token")).toBe(1);
    });
    test("google: the renewed token refused as well ends it", async () => {
      const { t, owner, id, use } = await held("gmail");
      takes([]);
      expect((await use.ask(LIST.gmail)).status).toBe(401);
      expect([bearers().length, asked("/token")]).toEqual([2, 1]);
      expect(await row(t, id)).toMatchObject({ ended: { why: "refused" }, last: { ok: false, code: "UNAUTHENTICATED" } });
      expect((await problem(open(t, owner, id))).code).toBe("ended");
    });
    test("google: a renewal that is refused ends it, and one that fails doesn't", async () => {
      const { t, id, use } = await held("gmail");
      for (const [answer, code] of [[() => json({}, 503), "provider"], [() => json({ error: "invalid_client" }, 401), "provider"]] as const) {
        takes([], answer);
        expect((await problem(use.ask(LIST.gmail))).code).toBe(code);
        expect((await row(t, id))!.ended).toBeUndefined();
      }
      takes([], () => json({ error: "invalid_grant" }, 400));
      expect(await problem(use.ask(LIST.gmail))).toEqual({ code: "ended", message: ENDED });
      expect(await row(t, id)).toMatchObject({ ended: { why: "refused" }, last: { ok: false, code: "invalid_grant" } });
    });
    test("google: disconnected meanwhile, nothing is renewed", async () => {
      const { t, owner, id, use } = await held("gmail");
      await t.mutation(i.connections.remove, { ...at(owner), id });
      takes([]);
      expect((await use.ask(LIST.gmail)).status).toBe(401);
      expect(asked("/token")).toBe(0);
    });
    test("a Page's token only reads", async () => {
      const { use } = await held("meta");
      expect((await use.ask(LIST.meta, { token: "fake-page-5001" })).status).toBe(200);
      fetched.mockClear();
      for (const method of ["DELETE", "POST"] as const) expect((await problem(use.ask("https://graph.facebook.com/v27.0/me/permissions", { method, token: "fake-page-5001" }))).code).toBe("read_only");
      expect(fetched).toHaveBeenCalledTimes(0);
    });
    test("any other trouble doesn't", async () => {
      const { t, id, use } = await held("gmail");
      for (const status of [400, 403, 404, 429, 500]) { fetched.mockImplementationOnce(async () => json({ error: { code: 190 } }, status)); expect((await use.ask(LIST.gmail)).status).toBe(status); }
      expect((await row(t, id))!.ended).toBeUndefined();
    });
    test("renewed or connected again meanwhile: it stays, and the newer token is asked with once", async () => {
      for (const how of ["renewed", "again"] as const) {
        fetched.mockImplementation(async (u, init) => fakeFetch(u, init));
        const { t, owner, id, use } = await held("gmail");
        if (how === "again") await connect(t, owner);
        else await t.mutation(i.connections.save, { id, made: (await row(t, id))!.connectedAt, access: "fake-access-new", expiresAt: Date.now() + 2 * HOUR });
        fetched.mockClear();
        fetched.mockImplementationOnce(async () => dead.gmail()).mockImplementation(async () => json({ messages: [] }));
        expect((await use.ask(LIST.gmail)).status).toBe(200);
        expect(fetched.mock.calls.map(([, x]) => new Headers(x.headers).get("authorization"))).toEqual(["Bearer fake-access-1", `Bearer ${how === "again" ? "fake-access-1" : "fake-access-new"}`]);
        expect((await row(t, id))!.ended).toBeUndefined();
        // The newer one refused as well is the end of it.
        takes([]);
        await use.ask(LIST.gmail);
        expect((await row(t, id))!.ended!.why).toBe("refused");
      }
    });
    test("one just renewed by this very use can be ended too", async () => {
      const { t, owner, id } = await stale(), use = await open(t, owner, id);
      takes([]);
      await use.ask(LIST.gmail);
      expect((await row(t, id))!.ended!.why).toBe("refused");
    });
    test("nobody who holds a connection asks around it", () => {
      const files = import.meta.glob<string>("../convex/*.ts", { query: "?raw", import: "default", eager: true });
      const around = Object.entries(files).filter(([f, code]) => !f.endsWith("/connections.ts") && /\bwithToken\b/.test(code) && /import \{[^}]*(?<!type )\bask\b[^}]*\} from "\.\/providers"/.test(code)).map(([f]) => f);
      expect(around, "use the `ask` that withToken gives, which ends a connection the provider refuses").toEqual([]);
    });
  });
  test("a Meta connection past its end is ended", async () => {
    const { t, owner } = await ready(), id = await seedConnection(t, { team: owner.team, user: owner.user, provider: "meta", expiresAt: Date.now() - DAY });
    expect(await problem(open(t, owner, id, "meta"))).toEqual({ code: "ended", message: ENDED });
    expect((await row(t, id))!.ended!.why).toBe("expired");
    expect(fetched).toHaveBeenCalledTimes(0);
  });
});

describe("the daily round", () => {
  const meta = (t: T, w: Who, days: number, access?: string) => seedConnection(t, { team: w.team, user: w.user, provider: "meta", expiresAt: Date.now() + days * DAY, access });
  test("a Meta connection ending within a week gets a longer one; the others are left", async () => {
    const { t, owner } = await ready(), soon = await meta(t, owner, 3), far = await meta(t, owner, 30), now = Date.now(), before = await row(t, far);
    await t.mutation(i.connections.tend, {}); await settle(t);
    expect((await row(t, soon))!.endsAt).toBeGreaterThanOrEqual(now + 60 * DAY);
    expect((await inside(t, soon)).access).toBe("fake-meta-long");
    expect(await row(t, far)).toEqual(before);
    expect(asked("fb_exchange_token")).toBe(1);
  });
  test("many dead ones that ended before it never hide a live one", async () => {
    const { t, owner } = await ready(), dead = await meta(t, owner, 1), live = await meta(t, owner, 3), now = Date.now();
    await t.run(async (c) => {
      await c.db.patch(dead, { ended: { at: now, why: "refused" } });
      const { _id, _creationTime, ...rest } = (await c.db.get(dead))!;
      for (let n = 0; n < 200; n++) await c.db.insert("connections", { ...rest, subject: `dead-${n}` });
    });
    await t.mutation(i.connections.tend, {}); await settle(t);
    expect((await row(t, live))!.endsAt).toBeGreaterThanOrEqual(now + 60 * DAY);
    expect(asked("fb_exchange_token")).toBe(1);
  });
  test("a shorter answer never replaces a later end", async () => {
    const { t, owner } = await ready(), id = await meta(t, owner, 3, "fake-meta-kept"), ends = (await row(t, id))!.endsAt;
    fetched.mockImplementation(async () => json({ access_token: "fake-meta-short", expires_in: 3600 }));
    await t.mutation(i.connections.tend, {}); await settle(t);
    expect((await row(t, id))!.endsAt).toBe(ends);
    expect((await inside(t, id)).access).toBe("fake-meta-kept");
  });
  test("Meta refusing ends it, Meta being away doesn't, and one past its end is ended", async () => {
    const { t, owner } = await ready(), id = await meta(t, owner, 3);
    fetched.mockImplementation(async () => json({}, 503));
    await t.mutation(i.connections.tend, {}); await settle(t);
    expect((await row(t, id))!.ended).toBeUndefined();
    fetched.mockImplementation(async () => json({ error: { code: 190 } }, 400));
    await t.mutation(i.connections.tend, {}); await settle(t);
    expect(await row(t, id)).toMatchObject({ ended: { why: "refused" }, last: { ok: false, code: "190" } });
    const past = await meta(t, owner, -1);
    await t.mutation(i.connections.tend, {});
    expect((await row(t, past))!.ended!.why).toBe("expired");
  });
  test("one someone removed goes within the hour, and one Google was never told about is logged", async () => {
    const { t, owner } = await ready(), a = { team: owner.team, user: owner.user, provider: "gmail" as const }, old = await seedConnection(t, { ...a, ended: "removed" }), live = await seedConnection(t, a);
    vi.setSystemTime(Date.now() + HOUR + 1);
    await t.mutation(i.connections.tend, {});
    expect(await row(t, old)).toBeNull();
    expect(await row(t, live)).not.toBeNull();
    expect((await audit(t)).filter((x) => x.includes("Unconfirmed"))).toEqual(["connections.revokeUnconfirmed gmail"]);
  });
  test.each([["gmail", "refused"], ["meta", "expired"]] as const)("a %s one that was %s stays 30 days, without its tokens within the hour, and the log says why it went", async (provider, why) => {
    const { t, owner } = await ready(), from = Date.now(), id = await seedConnection(t, { team: owner.team, user: owner.user, provider, ended: why }), before = await row(t, id);
    vi.setSystemTime(from + 9 * MINUTE);
    await t.mutation(i.connections.tidy, {});
    expect((await row(t, id))!.sealed).toBe(before!.sealed);
    vi.setSystemTime(from + 40 * MINUTE);
    await t.mutation(i.connections.tidy, {});
    expect(await row(t, id)).toEqual({ ...before, sealed: "" });
    vi.setSystemTime(from + 30 * DAY - MINUTE);
    await t.mutation(i.connections.tend, {});
    expect((await see(t.query(i.connections.list, at(owner)))).map((r) => [r.id, r.ended])).toEqual([[id, { at: from, why }]]);
    expect(await audit(t)).toEqual([]);
    vi.setSystemTime(from + 30 * DAY + MINUTE);
    await t.mutation(i.connections.tend, {});
    expect(await row(t, id)).toBeNull();
    const said = await t.run((c) => c.db.query("audit").collect());
    expect(said.map((x) => [x.what, x.team, x.user])).toEqual([[`connections.cleared ${provider} ${why}`, owner.team, undefined]]);
  });
  test("a working one's tokens are never dropped, and the daily round drops what the half-hourly one missed", async () => {
    const { t, owner } = await ready(), a = { team: owner.team, user: owner.user, provider: "gmail" as const }, dead = await seedConnection(t, { ...a, ended: "refused" }), live = await seedConnection(t, a), before = await row(t, live);
    vi.setSystemTime(Date.now() + 3 * DAY);
    await t.mutation(i.connections.tidy, {}); await t.mutation(i.connections.tend, {});
    expect((await row(t, dead))!.sealed).toBe("");
    expect(await row(t, live)).toEqual(before);
  });
  test("dead ones never count against the three, and connecting one again brings its row back", async () => {
    const { t, owner } = await ready(), dead = await seedConnection(t, { team: owner.team, user: owner.user, provider: "gmail", ended: "refused" });
    await t.run(async (c) => { const { _id, _creationTime, ...rest } = (await c.db.get(dead))!; for (const n of [1, 2, 3, 4]) await c.db.insert("connections", { ...rest, subject: `other-${n}`, sealed: "" }); await c.db.patch(dead, { sealed: "" }); });
    expect((await connect(t, owner))._id).toBe(dead);
    expect(await row(t, dead)).not.toHaveProperty("ended");
    expect((await inside(t, dead)).refresh).toBe("fake-refresh-1");
    expect((await open(t, owner, dead)).row.id).toBe(dead);
  });
  test("disconnecting one whose tokens are gone asks nobody, and is unconfirmed unless Google said the permission had ended", async () => {
    for (const [provider, code, lines] of [["gmail", "invalid_grant", 0], ["gmail", "401", 1], ["meta", "190", 1]] as const) {
      const { t, owner } = await ready(), id = await seedConnection(t, { team: owner.team, user: owner.user, provider, ended: "refused" });
      await t.run((c) => c.db.patch(id, { sealed: "", last: { ok: false, code, at: Date.now() } }));
      fetched.mockClear();
      await t.mutation(i.connections.remove, { ...at(owner), id }); await settle(t);
      expect(await row(t, id)).toBeNull();
      expect(fetched).not.toHaveBeenCalled();
      expect((await audit(t)).filter((x) => x.includes("Unconfirmed"))).toHaveLength(lines);
    }
  });
  test("a start nobody finished is swept", async () => {
    const { t, owner } = await ready();
    await begin(t, owner);
    vi.setSystemTime(Date.now() + HOUR);
    await t.mutation(i.crons.sweep, {});
    expect(await t.run((c) => c.db.query("connectStarts").collect())).toEqual([]);
  });
});
