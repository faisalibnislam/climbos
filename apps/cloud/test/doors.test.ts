// The switch for the API and the MCP server: closed for everyone, opened by climbOS's owner for one team or for all.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { sha256 } from "../convex/lib";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9);
beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, { MAIL: "off", STAFF_EMAILS: "boss@climbos.test, helper@climbos.test" }); });
afterEach(() => { vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams">; user: Id<"users"> };
const said = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data; return d ? `${d.code}: ${d.message}` : String(e); });
async function join(t: T, email: string, staff = false): Promise<Who> {
  const token = `token-${email}`, hash = await sha256(token), { createTeam } = await import("../convex/teams");
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email, staff, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, provedAt: NOW, expiresAt: NOW * 2 });
    return { token, user, team: await createTeam(c, user, email) };
  });
}
const at = ({ token, team }: Who) => ({ token, team });
/** A key as it was made before the switch existed. */
async function key(t: T, who: Who) { const token = `cos_live_${who.user}`, hash = await sha256(token); await t.run(async (c) => { await c.db.insert("apiKeys", { team: who.team, name: "Old", hash, tail: "1234", scopes: ["runs:read"], by: who.user, createdAt: 1 }); }); return token; }
async function app(t: T, who: Who) { const token = `cos_at_${who.user}`, hash = await sha256(token); await t.run(async (c) => { await c.db.insert("oauthGrants", { kind: "access", hash, client: "c", user: who.user, team: who.team, scopes: ["runs:read"], family: "f", createdAt: 1, expiresAt: NOW * 2 }); }); return token; }
const CLOSED = "forbidden: The API isn’t open for this team yet.";

describe("closed, as it starts", () => {
  test("no key can be made, an old one stops, and it works again once the team is let in", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", true), ann = await join(t, "ann@x.test"), old = await key(t, ann), list = () => said(t.query(i.runs.list, { token: old, team: null }));
    expect(await said(t.mutation(i.keys.create, { ...at(ann), name: "k", scopes: ["runs:read"] }))).toBe(CLOSED);
    expect(await list()).toBe(CLOSED);
    await t.mutation(i.doors.setTeam, { token: boss.token, team: ann.team, door: "api", open: true });
    expect([await list(), await said(t.mutation(i.keys.create, { ...at(ann), name: "k", scopes: ["runs:read"] }))]).toEqual(["ok", "ok"]);
    await t.mutation(i.doors.setTeam, { token: boss.token, team: ann.team, door: "api", open: false });
    expect(await list()).toBe(CLOSED);
  });
  test("people still use climbOS itself", async () => { const t = start(), ann = await join(t, "ann@x.test"); expect(await said(t.query(i.runs.list, at(ann)))).toBe("ok"); });
});
describe("two doors", () => {
  test("a team let in to one isn't let in to the other", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", true), ann = await join(t, "ann@x.test"), k = await key(t, ann), a = await app(t, ann);
    await t.mutation(i.doors.setTeam, { token: boss.token, team: ann.team, door: "api", open: true });
    expect(await said(t.mutation(i.keys.touch, { token: k, via: "api" }))).toBe("ok");
    expect(await said(t.mutation(i.keys.touch, { token: k, via: "mcp" }))).toBe("forbidden: The MCP server isn’t open for this team yet.");
    expect(await said(t.query(i.runs.list, { token: a, team: null }))).toBe("forbidden: The MCP server isn’t open for this team yet.");
    expect((await t.query(i.teams.get, at(ann))).doors).toEqual({ api: true, mcp: false, critics: true, council: false, voice: true, copy: true, search: true });
  });
  test("the main switch lets every team in", async () => {
    const t = start(), boss = await join(t, "boss@climbos.test", true), ann = await join(t, "ann@x.test"), a = await app(t, ann);
    await t.mutation(i.doors.setAll, { token: boss.token, door: "mcp", open: true });
    expect(await said(t.query(i.runs.list, { token: a, team: null }))).toBe("ok");
    expect(await t.query(i.auth.openings, {})).toMatchObject({ api: false });
    await t.mutation(i.doors.setAll, { token: boss.token, door: "api", open: true });
    expect(await t.query(i.auth.openings, {})).toMatchObject({ api: true });
  });
});
test("only climbOS's owner opens and closes them, and each change is noted", async () => {
  const t = start(), boss = await join(t, "boss@climbos.test", true), helper = await join(t, "helper@climbos.test", true), ann = await join(t, "ann@x.test");
  // Someone outside climbOS isn't even told that there is a switch.
  for (const [who, no] of [[helper, /^forbidden/], [ann, /^not_found/]] as const) { expect(await said(t.mutation(i.doors.setAll, { token: who.token, door: "api", open: true }))).toMatch(no); expect(await said(t.mutation(i.doors.setTeam, { token: who.token, team: ann.team, door: "api", open: true }))).toMatch(no); }
  expect(await said(t.query(i.doors.list, { token: ann.token }))).toMatch(/^not_found/);
  await key(t, ann); await t.mutation(i.doors.setTeam, { token: boss.token, team: helper.team, door: "mcp", open: true });
  const { all, teams } = await t.query(i.doors.list, { token: boss.token });
  expect(all).toEqual({ api: false, mcp: false, critics: true, council: false, voice: true, copy: true, search: true });
  expect(teams.map((x) => [x.name, x.api, x.mcp, x.keys])).toEqual([["ann@x.test", false, false, 1], ["helper@climbos.test", false, true, 0]]);
  expect((await t.run((c) => c.db.query("audit").collect())).some((n) => n.what.includes("turned the MCP server on for this team"))).toBe(true);
});
