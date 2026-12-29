// The business brief of a project: saved part by part, drafted once at a time, and never over what somebody wrote.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import schema from "../convex/schema";
import { DAY, MINUTE, sha256 } from "../convex/lib";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9);
beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, { MAIL: "off", STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" }); });
afterEach(() => { vi.useRealTimers(); });
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams">; user: Id<"users"> };
const start = () => convexTest(schema, modules), HOST = "shop.example";
const said = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data; return d ? `${d.code}: ${d.message}` : String(e); });
async function join(t: T, email: string, o: { into?: Who; role?: "admin" | "member" | "viewer"; closed?: true } = {}): Promise<Who> {
  const token = `token-${email}`, hash = await sha256(token), { createTeam } = await import("../convex/teams"), { DOLLAR } = await import("../convex/money"), { post } = await import("../convex/credits");
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email, name: email.split("@")[0]!, staff: false, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, provedAt: NOW, expiresAt: NOW * 2 });
    if (o.into) { await c.db.insert("members", { team: o.into.team, user, role: o.role ?? "member", joinedAt: 1 }); return { token, user, team: o.into.team }; }
    const team = await createTeam(c, user, email);
    if (o.closed && !(await c.db.query("settings").first())) await c.db.insert("settings", { doors: { critics: false }, by: user, updatedAt: 1 });
    if (!o.closed) await c.db.patch(team, { doors: { critics: true } });
    await post(c, { team, ref: `grant:${email}`, kind: "grant", amount: 10 * DOLLAR, note: "test" });
    return { token, user, team };
  });
}
const at = ({ token, team }: Who, host = HOST) => ({ token, team, host }), line = (text: string) => ({ text, from: { url: "https://shop.example/", quote: text } }), draft = (d: object) => JSON.stringify(d);
const brief = async (t: T, who: Who, host = HOST) => (await t.query(i.briefs.get, at(who, host))).brief;

describe("writing it", () => {
  test("is closed with Marketing critics; a viewer reads and a member writes", async () => {
    const t = start(), out = await join(t, "out@x.test", { closed: true }), ann = await join(t, "ann@x.test"), vic = await join(t, "vic@x.test", { into: ann, role: "viewer" });
    for (const r of [t.query(i.briefs.get, at(out)), t.mutation(i.briefs.type, { ...at(out), part: "sells", text: "Rings" })]) expect(await said(r)).toMatch(/^forbidden: Marketing critics/);
    await t.mutation(i.briefs.type, { ...at(ann), part: "sells", text: "Rings" });
    expect(await brief(t, vic)).toEqual({ sells: { text: "Rings", by: "person" } }); expect(await said(t.mutation(i.briefs.type, { ...at(vic), part: "sells", text: "No" }))).toMatch(/^forbidden/);
  });
  test("two parts typed at once both stay, and another team sees neither", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), mia = await join(t, "mia@x.test", { into: ann }), bob = await join(t, "bob@x.test");
    await Promise.all([t.mutation(i.briefs.type, { ...at(ann), part: "sells", text: "Rings" }), t.mutation(i.briefs.type, { ...at(mia), part: "goal", text: "Buy" })]);
    expect(await brief(t, ann)).toEqual({ sells: { text: "Rings", by: "person" }, goal: { text: "Buy", by: "person" } }); expect(await brief(t, bob)).toEqual({});
  });
  test("refuses an unknown part, words past 600 letters and a project that isn't there", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), type = (o: object) => said(t.mutation(i.briefs.type, { ...at(ann), part: "sells", text: "Rings", ...o }));
    expect(await type({ part: "secret" })).toMatch(/^invalid/); expect(await type({ part: "constructor" })).toMatch(/^invalid/); expect(await type({ text: "a".repeat(601) })).toBe("invalid: Keep each part to 600 letters."); expect(await type({ text: "a".repeat(600) })).toBe("ok");
    expect(await type({ host: "~nope00000000" })).toMatch(/^not_found/); expect(await type({ host: "~nope" })).toMatch(/^(not_found|invalid)/); expect(await type({ host: "" })).toMatch(/^invalid/);
  });
  test("www and capitals are the same project", async () => { const t = start(), ann = await join(t, "ann@x.test"); await t.mutation(i.briefs.type, { ...at(ann, "WWW.Shop.example"), part: "sells", text: "Rings" }); expect(await brief(t, ann)).toHaveProperty("sells"); });
});

describe("a draft", () => {
  test("fills it once, and says who is drafting meanwhile", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), mia = await join(t, "mia@x.test", { into: ann });
    expect(await t.mutation(i.briefs.begin, { ...at(ann), hold: "h1" })).toBe(true); expect(await t.mutation(i.briefs.begin, { ...at(mia), hold: "h2" })).toBe(false);
    expect(await t.query(i.briefs.get, at(mia))).toMatchObject({ brief: {}, drafting: true, drafted: false });
    await t.mutation(i.briefs.keep, { ...at(ann), hold: "h1", draft: draft({ sells: line("Bracelets") }) });
    expect(await t.query(i.briefs.get, at(mia))).toMatchObject({ brief: { sells: { text: "Bracelets", by: "site" } }, drafting: false, drafted: true });
  });
  test("what is typed while it is written stays, with the draft beside it to use or ignore", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); await t.mutation(i.briefs.begin, { ...at(ann), hold: "h1" }); await t.mutation(i.briefs.type, { ...at(ann), part: "sells", text: "Charms" });
    await t.mutation(i.briefs.keep, { ...at(ann), hold: "h1", draft: draft({ sells: line("Bracelets"), tone: line("Warm") }) });
    expect(await brief(t, ann)).toMatchObject({ sells: { text: "Charms", by: "person", suggested: { text: "Bracelets" } }, tone: { text: "Warm", by: "site" } });
    await t.mutation(i.briefs.settle, { ...at(ann), part: "sells", use: true }); expect((await brief(t, ann)).sells).toMatchObject({ text: "Bracelets", by: "site" });
  });
  test("can be taken over once nobody can still be at it, and the late one is dropped", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); await t.mutation(i.briefs.begin, { ...at(ann), hold: "h1" }); vi.setSystemTime(NOW + 5 * MINUTE); expect(await t.mutation(i.briefs.begin, { ...at(ann), hold: "early" })).toBe(false); vi.setSystemTime(NOW + 6 * MINUTE + 1);
    expect((await t.query(i.briefs.get, at(ann))).drafting).toBe(false); expect(await t.mutation(i.briefs.begin, { ...at(ann), hold: "h2" })).toBe(true);
    expect(await said(t.mutation(i.briefs.keep, { ...at(ann), hold: "h1", draft: draft({ sells: line("Late") }) }))).toMatch(/^gone/); expect(await brief(t, ann)).toEqual({});
  });
  test("that fails changes nothing and frees the place", async () => {
    const t = start(), ann = await join(t, "ann@x.test"); await t.mutation(i.briefs.type, { ...at(ann), part: "sells", text: "Rings" }); await t.mutation(i.briefs.begin, { ...at(ann), hold: "h1" }); await t.mutation(i.briefs.release, { ...at(ann), hold: "h1" });
    expect(await t.query(i.briefs.get, at(ann))).toMatchObject({ brief: { sells: { text: "Rings", by: "person" } }, drafting: false, drafted: false }); expect(await t.mutation(i.briefs.begin, { ...at(ann), hold: "h2" })).toBe(true);
  });
  test("that failed says why to whoever asks later, until the next one begins", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), why = async () => (await t.query(i.briefs.get, at(ann))).error; await t.mutation(i.briefs.begin, { ...at(ann), hold: "h1" }); await t.mutation(i.briefs.release, { ...at(ann), hold: "h1", error: "The page didn’t open." });
    expect(await why()).toBe("The page didn’t open."); await t.mutation(i.briefs.begin, { ...at(ann), hold: "h2" }); expect(await why()).toBeNull();
  });
  test("needs a website, credit and a member", async () => {
    const t = start(), ann = await join(t, "ann@x.test"), vic = await join(t, "vic@x.test", { into: ann, role: "viewer" }), { host } = await t.mutation(i.projects.named, { token: ann.token, team: ann.team, project: "Job search" });
    expect((await t.query(i.briefs.get, at(ann, host))).website).toBe(false); expect((await t.query(i.briefs.get, at(ann))).website).toBe(true);
    expect(await said(t.mutation(i.briefs.begin, { ...at(ann, host), hold: "h1" }))).toMatch(/^invalid/); expect(await said(t.mutation(i.briefs.begin, { ...at(vic), hold: "h1" }))).toMatch(/^forbidden/);
    await t.mutation(i.briefs.type, { ...at(ann, host), part: "sells", text: "My time" }); expect(await brief(t, ann, host)).toHaveProperty("sells");
    await t.run((c) => c.db.patch(ann.team, { balance: 0 })); expect(await said(t.mutation(i.briefs.begin, { ...at(ann), hold: "h1" }))).toMatch(/^credit/);
  });
});

test("it is erased with its project, and with the team", async () => {
  const t = start(), ann = await join(t, "ann@x.test"), left = () => t.run(async (c) => (await c.db.query("briefs").collect()).map((b) => b.host));
  for (const host of [HOST, "other.example"]) await t.mutation(i.briefs.type, { ...at(ann, host), part: "sells", text: "Rings" });
  await t.mutation(i.projects.remove, { token: ann.token, team: ann.team, hosts: [HOST] }); expect(await left()).toEqual(["other.example"]);
  await t.run((c) => c.db.patch(ann.team, { deletedAt: NOW - 31 * DAY })); await t.mutation(i.teams.purge, {}); await t.finishAllScheduledFunctions(vi.runAllTimers); expect(await left()).toEqual([]);
});

test("the projects that have one are listed by name, without what was only begun or emptied", async () => {
  const t = start(), ann = await join(t, "ann@x.test"), { host } = await t.mutation(i.projects.named, { token: ann.token, team: ann.team, project: "Job search" });
  await t.mutation(i.briefs.type, { ...at(ann), part: "sells", text: "Rings" }); await t.mutation(i.briefs.type, { ...at(ann, host), part: "goal", text: "A job" }); await t.mutation(i.briefs.begin, { ...at(ann, "begun.example"), hold: "h" });
  await t.mutation(i.briefs.type, { ...at(ann, "emptied.example"), part: "goal", text: "x" }); await t.mutation(i.briefs.type, { ...at(ann, "emptied.example"), part: "goal", text: "" });
  expect((await t.query(i.briefs.list, { token: ann.token, team: ann.team })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([{ host, name: "Job search" }, { host: HOST, name: HOST }]);
});
