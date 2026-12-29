// A team's own sending address: whose domains may be added, what Resend is asked, when mail goes from it and what happens when that ends.
// Resend and the DNS are pretended here. Resend holds climbOS's own domains and those of other products, which no team may ever send from or remove.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal as i } from "../convex/_generated/api";
import { DAY, HOUR, MINUTE } from "../convex/lib";
import { send } from "../convex/mail";
import { at, join, NOW, settings, start, type T, type Who } from "./reviews";

type Domain = { id: string; name: string; status: string };
type Asked = { method: string; path: string; body: Record<string, unknown> | null; key: string | null };
const OTHERS = ["climbos.app", "crossway.space", "folevi.com"], answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const refusal = (statusCode: number, name: string, message: string) => answer({ statusCode, name, message }, statusCode);
let domains: Domain[], asked: Asked[], mails: { from: string; to: string; subject: string }[], made: number;
/** What Resend says instead, where a test wants something else. Null: no answer. */
let instead: (a: Asked) => Response | null | undefined;
/** The TXT records of each name, as Cloudflare's answer has them. Null: no answer. */
let txt: Record<string, string[]> | null, looked: string[];
function dns(name: string): Response {
  looked.push(name); if (!txt) return answer({ Status: 2 });
  return answer(txt[name] ? { Status: 0, Answer: txt[name].map((data) => ({ name, type: 16, TTL: 300, data })) } : { Status: 3 });
}

const RECORDS = (status: string) => [
  { record: "SPF", name: "send", type: "MX", ttl: "Auto", status, value: "feedback-smtp.us-east-1.amazonses.com", priority: 10 },
  { record: "SPF", name: "send", type: "TXT", ttl: "Auto", status, value: "v=spf1 include:amazonses.com ~all" },
  { record: "DKIM", name: "resend._domainkey", type: "TXT", ttl: "Auto", status, value: "p=MIGfMA0" },
];
const whole = (d: Domain) => ({ object: "domain", created_at: "2027-01-11 09:00:00+00", region: "us-east-1", ...d, records: RECORDS(d.status) });
function resend(a: Asked): Response {
  const id = a.path.split("?")[0]!.split("/")[2], d = domains.find((x) => x.id === id);
  if (a.path === "/emails") {
    const m = a.body as { from: string; to: string[]; subject: string }, host = /@([^>]+)>?$/.exec(m.from)![1]!;
    if (domains.find((x) => x.name === host)?.status !== "verified") return refusal(403, "validation_error", `The ${host} domain is not verified. Please, add and verify your domain on https://resend.com/domains`);
    mails.push({ from: m.from, to: m.to[0]!, subject: m.subject }); return answer({ id: "mail" });
  }
  if (a.method === "GET" && !id) return answer({ object: "list", has_more: false, data: domains });
  if (a.method === "POST" && !id) {
    const name = String(a.body!.name); if (domains.some((x) => x.name === name)) return refusal(403, "validation_error", `The ${name} domain has been registered already.`);
    const next = { id: `d-${++made}`, name, status: "not_started" }; domains.push(next); return answer(whole(next), 201);
  }
  if (!d) return refusal(404, "not_found", "Domain not found");
  if (a.method === "DELETE") { domains = domains.filter((x) => x !== d); return answer({ object: "domain", id, deleted: true }); }
  if (a.path.endsWith("/verify")) { if (d.status !== "verified") d.status = "pending"; return answer({ object: "domain", id }); }
  return answer(whole(d));
}
beforeEach(() => {
  vi.useFakeTimers({ now: NOW }); Object.assign(process.env, settings, { MAIL: "on", RESEND_API_KEY: "re_test", MAIL_FROM: "climbOS <hello@climbos.app>" });
  domains = OTHERS.map((name) => ({ id: `ours-${name}`, name, status: "verified" })); asked = []; mails = []; made = 0; instead = () => undefined; txt = {}; looked = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (url: string, o: RequestInit = {}) => {
    const u = new URL(url); if (u.origin === "https://cloudflare-dns.com") { expect([u.pathname, u.searchParams.get("type"), new Headers(o.headers).get("accept")]).toEqual(["/dns-query", "TXT", "application/dns-json"]); return dns(u.searchParams.get("name")!); }
    if (u.origin !== "https://api.resend.com") throw new Error(`No test may reach ${u.origin}`);
    const h = new Headers(o.headers), a: Asked = { method: o.method ?? "GET", path: u.pathname + u.search, body: o.body ? JSON.parse(String(o.body)) : null, key: h.get("idempotency-key") };
    expect(h.get("authorization")).toBe("Bearer re_test"); asked.push(a);
    const other = instead(a); if (other === null) throw new TypeError("fetch failed"); return other ?? resend(a);
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); process.env.MAIL = "off"; delete process.env.RESEND_API_KEY; delete process.env.MAIL_FROM; });

/** What went wrong. convex-test encodes an error once more each time it passes from a mutation through an action. */
const said = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { let d = e.data; while (typeof d === "string") d = JSON.parse(d); return d ? `${d.code}: ${d.message}` : String(e); });
/** Lets everything happen that is due by then. */
async function pass(t: T, ms = 0) {
  const end = Date.now() + ms;
  while (Date.now() < end) { await vi.advanceTimersByTimeAsync(Math.min(MINUTE / 2, end - Date.now())); await t.finishInProgressScheduledFunctions(); }
  for (let n = 0; n < 12; n++) { await vi.advanceTimersByTimeAsync(1); await t.finishInProgressScheduledFunctions(); }
}
const branding = { on: true, company: "Acme", color: "#112233", website: "", footer: "" };
const team = async (t: T, email = "ann@x.test") => { const ann = await join(t, email); await t.mutation(i.teams.setBranding, { ...at(ann), ...branding }); return ann; };
const put = (t: T, who: Who, address: string) => t.mutation(i.senders.add, { ...at(who), address }), check = (t: T, who: Who) => t.action(i.senders.check, at(who));
const get = (t: T, who: Who) => t.query(i.senders.get, at(who)), remove = (t: T, who: Who) => t.mutation(i.senders.remove, at(who)), daily = async (t: T) => { await t.mutation(i.senders.daily, {}); await pass(t, MINUTE); };
const names = () => domains.map((d) => d.name), status = (name: string, to: string) => { domains.find((d) => d.name === name)!.status = to; };
/** Sets the TXT record a team was given. */
const prove = async (t: T, who: Who) => { const { name, value } = (await get(t, who))!.records[0]!; (txt ??= {})[name] = [`"${value}"`]; };
/** Types an address, sets the record and presses "Check now". */
const add = async (t: T, who: Who, address: string) => { const out = await put(t, who, address); if (out.state !== "proof") return out; await prove(t, who); return await check(t, who); };
const calls = (method: string) => asked.filter((a) => a.method === method && a.path.startsWith("/domains")).map((a) => a.path);
const report = (t: T, who: Who, to = "client@shop.test") => t.run((c) => send(c as never, to, "Your report", "Words", { name: "Acme", html: "<p>Words</p>", team: who.team }));
const alerts = (t: T) => t.run(async (c) => (await c.db.query("alerts").collect()).filter((a) => !a.done).map((a) => a.key));
const OURS = '"Acme" <hello@climbos.app>', THEIRS = '"Acme" <reports@agency.test>', LETTER = "climbOS <hello@climbos.app>";
/** A team whose address works, with everything asked and sent so far forgotten. */
async function working(t: T) { const ann = await team(t); await add(t, ann, "reports@agency.test"); status("agency.test", "verified"); await check(t, ann); await pass(t, MINUTE); expect((await get(t, ann))!.state).toBe("working"); asked = []; mails = []; return ann; }

describe("proving the domain", () => {
  test("typing an address makes nothing at Resend and gives one TXT record to set", async () => {
    const t = start(), ann = await team(t), out = await put(t, ann, "  Reports@Agency.test ");
    expect(out).toEqual({ state: "proof", problem: null, address: "reports@agency.test", domain: "agency.test", checkedAt: 0, records: [{ record: "Ownership", name: "_climbos.agency.test", type: "TXT", value: expect.stringMatching(/^climbos-domain=[\w-]{22}$/), ttl: "Auto", status: "not_started" }] });
    expect(await get(t, ann)).toEqual(out); expect(await check(t, ann)).toMatchObject({ state: "proof", problem: null, checkedAt: NOW }); expect(looked).toEqual(["_climbos.agency.test"]); expect(asked).toEqual([]);
    expect((await t.query(i.teams.history, at(ann))).map((h) => h.what)).toContain("Set the sending address to reports@agency.test");
  });
  test("once the record is there, the domain is made and Resend's records are shown as it gives them", async () => {
    const t = start(), ann = await team(t), out = await add(t, ann, "reports@agency.test");
    expect(out).toEqual({ address: "reports@agency.test", domain: "agency.test", state: "waiting", problem: null, checkedAt: NOW, records: RECORDS("not_started") });
    expect(asked.find((a) => a.method === "POST")!.body).toEqual({ name: "agency.test" }); expect(calls("POST")).toEqual(["/domains", "/domains/d-1/verify"]); expect(await get(t, ann)).toEqual(out); expect(JSON.stringify(out)).not.toContain("d-1");
  });
  test("nothing but this very record proves it", async () => {
    const t = start(), ann = await team(t), { value } = (await put(t, ann, "a@agency.test")).records[0]!, name = "_climbos.agency.test";
    for (const wrong of ['"climbos-domain="', `"${value}x"`, `"x${value}"`, `"${value.toUpperCase()}"`, '"v=spf1 -all"']) { txt = { [name]: [wrong] }; expect((await check(t, ann)).state, wrong).toBe("proof"); }
    // An answer for another name, which an alias of the domain leads to, is whoever's that name is.
    const was = fetch; vi.stubGlobal("fetch", async (u: string, o: RequestInit) => (u.includes("dns-query") ? answer({ Status: 0, Answer: [{ name, type: 5, data: "elsewhere.test." }, { name: "elsewhere.test", type: 16, data: `"${value}"` }] }) : was(u, o))); expect((await check(t, ann)).state).toBe("proof"); vi.stubGlobal("fetch", was); expect(asked).toEqual([]);
    // Beside other records, and cut in two as long ones are.
    txt = { [name]: ['"v=spf1 -all"', `"${value.slice(0, 9)}" "${value.slice(9)}"`] }; expect((await check(t, ann)).state).toBe("waiting");
  });
  test("an old record proves nothing for the next one who adds the domain, nor for the same team", async () => {
    const t = start(), ann = await team(t), bob = await team(t, "bob@y.test"); await add(t, ann, "a@agency.test"); await remove(t, ann); await pass(t); expect(names()).toEqual(OTHERS); asked = [];
    for (const who of [ann, bob]) { await put(t, who, "a@agency.test"); expect((await check(t, who)).state).toBe("proof"); } expect(asked).toEqual([]);
  });
  test("the DNS doesn't answer: try again, and nothing is made", async () => { const t = start(), ann = await team(t); await put(t, ann, "a@agency.test"); txt = null; expect(await said(check(t, ann))).toBe("server: The DNS of agency.test didn’t answer. Try again in a minute."); expect(asked).toEqual([]); });
  test("climbOS finds the record by itself too", async () => { const t = start(), ann = await team(t); await put(t, ann, "a@agency.test"); await prove(t, ann); await pass(t, MINUTE); expect((await get(t, ann))!.state).toBe("waiting"); });
  test("an unproved address stands in nobody's way, and goes after two weeks", async () => {
    const t = start(), ann = await team(t), bob = await team(t, "bob@y.test"); await put(t, bob, "b@agency.test"); expect((await add(t, ann, "a@agency.test")).state).toBe("waiting"); expect((await get(t, bob))!.state).toBe("proof"); await pass(t);
    vi.setSystemTime(NOW + 15 * DAY); asked = []; await daily(t); expect(await get(t, bob)).toBeNull(); expect(calls("DELETE")).toEqual(["/domains/d-1"]); // Ann's, whose records never came
  });
  test("whoever proves it last gets it from a team whose address doesn't work, and that team is told", async () => {
    const t = start(), ann = await team(t), bob = await team(t, "bob@y.test"); await add(t, ann, "a@agency.test"); mails = []; asked = [];
    expect(await add(t, bob, "b@agency.test")).toMatchObject({ address: "b@agency.test", state: "waiting" }); expect(await get(t, ann)).toBeNull();
    expect(calls("DELETE")[0]).toBe("/domains/d-1"); expect(domains.filter((d) => d.name === "agency.test").map((d) => d.id)).toEqual(["d-2"]); await pass(t); expect(names()).toContain("agency.test");
    expect(mails).toMatchObject([{ to: "ann@x.test", subject: "a@agency.test was removed", from: LETTER }]);
  });
  test("but never from one that works", async () => {
    const t = start(), ann = await working(t), bob = await team(t, "bob@y.test"), no = "taken: Another team uses agency.test."; expect(await said(put(t, bob, "b@agency.test"))).toBe(no); expect(await get(t, bob)).toBeNull();
    // Typed before it worked, and proved after.
    await t.run((c) => c.db.patch(bob.team, { sender: { address: "b@agency.test", domain: "agency.test", token: "tok", state: "proof", records: [], since: NOW, checkedAt: 0 } })); await prove(t, bob);
    expect(await said(check(t, bob))).toBe(no); expect(await get(t, bob)).toMatchObject({ state: "proof", problem: "Another team uses agency.test.", records: [{ status: "verified" }] }); expect(asked).toEqual([]); expect((await get(t, ann))!.state).toBe("working");
  });
  test("three domains at a time wait for their records, over all teams", async () => {
    const t = start(), teams = []; for (let n = 0; n < 4; n++) teams.push(await team(t, `p${n}@x.test`));
    for (const n of [0, 1, 2]) expect((await add(t, teams[n]!, `a@n${n}.test`)).state).toBe("waiting"); asked = [];
    expect(await said(add(t, teams[3]!, "a@n3.test"))).toBe("unavailable: Your record is there. climbOS is setting up a few other addresses first and goes on with yours by itself. Look again tomorrow."); expect(asked).toEqual([]);
    status("n0.test", "verified"); await check(t, teams[0]!); await daily(t); expect(await get(t, teams[3]!)).toMatchObject({ state: "waiting", problem: null });
  });
  test("checked twice at once, it is made once", async () => {
    const t = start(), ann = await team(t); await put(t, ann, "a@agency.test"); await prove(t, ann); await Promise.all([check(t, ann), check(t, ann)]); await pass(t, MINUTE);
    expect(names().filter((n) => n === "agency.test")).toHaveLength(1); expect((await get(t, ann))!.state).toBe("waiting"); expect(calls("POST").filter((x) => x === "/domains")).toHaveLength(1);
  });
  test("made for an address that was removed meanwhile, it is removed again", async () => {
    const t = start(), ann = await team(t), was = fetch; await put(t, ann, "a@agency.test"); await prove(t, ann);
    vi.stubGlobal("fetch", async (u: string, o: RequestInit) => { const r = await was(u, o); if (o.method === "POST" && u.endsWith("/domains")) await remove(t, ann); return r; });
    expect(await said(check(t, ann))).toMatch(/^server/); await pass(t); expect(await get(t, ann)).toBeNull(); expect(names()).toEqual(OTHERS); expect(calls("DELETE")).toEqual(["/domains/d-1"]);
  });
  test("what Resend made is kept only for the address that asked, and only while nobody else has the domain", async () => {
    const t = start(), ann = await team(t), bob = await team(t, "bob@y.test"), token = async (who: Who) => (await t.run((c) => c.db.get(who.team)))!.sender!.token, keep = (who: Who, tok: string, id: string) => t.mutation(i.senders.keep, { team: who.team, token: tok, domain: "agency.test", id, records: [] });
    await put(t, ann, "a@agency.test"); const old = await token(ann); await remove(t, ann); await put(t, ann, "a@agency.test"); await put(t, bob, "b@agency.test");
    expect(await keep(ann, old, "z1")).toBe(false); expect(await keep(ann, await token(ann), "z2")).toBe(true); expect(await keep(bob, await token(bob), "z3")).toBe(false); await pass(t); expect(calls("DELETE").sort()).toEqual(["/domains/z1", "/domains/z3"]); expect((await get(t, bob))!.state).toBe("proof");
  });
});

describe("adding one", () => {
  test("is for owners and admins, and everyone in the team sees it", async () => {
    const t = start(), ann = await team(t); await add(t, ann, "reports@agency.test"); await pass(t); asked = []; looked = [];
    for (const role of ["member", "viewer"] as const) {
      const them = await join(t, `${role}@x.test`, { into: ann, role }); expect(await get(t, them)).toEqual(await get(t, ann));
      for (const change of [() => put(t, them, "a@b.test"), () => check(t, them), () => remove(t, them)]) expect(await said(change())).toMatch(/^forbidden/);
    }
    const outside = { ...(await team(t, "eve@y.test")), team: ann.team };
    for (const change of [() => get(t, outside), () => put(t, outside, "a@b.test"), () => check(t, outside), () => remove(t, outside)]) expect(await said(change())).toMatch(/^not_found/);
    await pass(t); expect([asked, looked]).toEqual([[], []]); expect(names()).toContain("agency.test");
    expect((await put(t, await join(t, "mia@x.test", { into: await team(t, "lee@z.test"), role: "admin" }), "mail@lee.test")).state).toBe("proof");
  });
  test("refuses what is no address, climbOS's own domains and free mail", async () => {
    const t = start(), ann = await team(t); process.env.MAIL_FROM = "climbOS <hello@mail.ours.test>";
    for (const bad of ["", "agency.test", "a@b", "a b@agency.test", "a@agency.test>", "a@agency..test", "a@-agency.test", "\"x\"@agency.test", "a@b@agency.test", "a@agency.test\r\nBcc: x@y.test", ".a@agency.test", "a..b@agency.test", "a@127.0.0.1", "é@agency.test", `${"a".repeat(65)}@agency.test`])
      expect(await said(put(t, ann, bad)), bad).toBe("invalid: Type an address such as reports@agency.com.");
    for (const ours of ["me@climbos.app", "me@reports.climbos.app", "me@climbos.test", "me@x.vercel.app", "me@mail.ours.test", "me@a.mail.ours.test", "me@ours.test"]) expect(await said(put(t, ann, ours)), ours).toBe("invalid: Use an address at your own domain.");
    for (const free of ["me@gmail.com", "me@yahoo.co.uk", "me@icloud.com", "me@proton.me", "me@gmx.de", "me@me.com"]) expect(await said(put(t, ann, free)), free).toBe("invalid: An address at a free mail service can’t be used. Use one at your own domain.");
    expect(await get(t, ann)).toBeNull(); expect((await put(t, ann, "me@live.agency.test")).domain).toBe("live.agency.test"); // which only begins like a free one
  });
  test("never touches a domain that is in climbOS's Resend account already, whoever controls its DNS", async () => {
    const t = start(), ann = await team(t), before = structuredClone(domains), no = "crossway.space is set up with climbOS’s mail service already, so it can’t be added here. Use a part of it, such as reports.crossway.space.";
    expect(await said(add(t, ann, "me@crossway.space"))).toBe(`taken: ${no}`); expect(calls("POST")).toEqual([]); expect(await get(t, ann)).toMatchObject({ state: "proof", problem: no });
    // Also when the list doesn't show it and only Resend's own answer says so.
    const empty = (a: Asked) => (a.method === "GET" ? answer({ object: "list", has_more: false, data: [] }) : undefined); instead = empty; expect(await said(check(t, ann))).toBe(`taken: ${no}`);
    // And should Resend one day answer with the domain it has.
    instead = (a) => (a.path === "/domains" && a.method === "POST" ? answer(whole(domains[1]!)) : empty(a)); expect(await said(check(t, ann))).toBe(`taken: ${no}`);
    instead = () => undefined; await remove(t, ann); await daily(t); expect(await get(t, ann)).toBeNull(); expect(calls("DELETE")).toEqual([]); expect(domains).toEqual(before);
  });
  test("reads every page of the list", async () => {
    const t = start(), ann = await team(t);
    instead = (a) => (a.path === "/domains?limit=100" ? answer({ has_more: true, data: [{ id: "x1", name: "one.test" }] }) : a.path === "/domains?limit=100&after=x1" ? answer({ has_more: false, data: [{ id: "x2", name: "agency.test" }] }) : undefined);
    expect(await said(add(t, ann, "me@agency.test"))).toMatch(/^taken/); expect(calls("POST")).toEqual([]);
  });
  test("one domain a team, whose address may change", async () => {
    const t = start(), ann = await working(t); expect(await put(t, ann, "hello@agency.test")).toMatchObject({ address: "hello@agency.test", state: "working" });
    expect(await said(put(t, ann, "hello@other.test"))).toBe("invalid: Remove hello@agency.test first."); expect(asked).toEqual([]);
    const bob = await team(t, "bob@y.test"), { records } = await put(t, bob, "a@other.test"); expect(await put(t, bob, "b@other.test")).toMatchObject({ address: "b@other.test", state: "proof", records });
  });
  test("five a day", async () => { const t = start(), ann = await team(t); for (let n = 0; n < 5; n++) { await put(t, ann, `a@n${n}.test`); await remove(t, ann); } expect(await said(put(t, ann, "a@n5.test"))).toMatch(/^slow_down/); });
});

describe("when Resend won't", () => {
  const LATER = "unavailable: Sending from your own address isn’t available yet. climbOS’s staff know about it.", domainCalls = (r: () => Response) => (a: Asked) => (a.path === "/emails" ? undefined : r());
  test("a key that can only send: said plainly, staff told once, and mail still goes", async () => {
    const t = start(), ann = await team(t); instead = domainCalls(() => refusal(401, "restricted_api_key", "This API key is restricted to only send emails"));
    expect(await said(add(t, ann, "a@agency.test"))).toBe(LATER); expect(await said(check(t, ann))).toBe(LATER); await pass(t);
    expect(await alerts(t)).toEqual(["sender:key"]); expect(mails.map((m) => m.to)).toEqual(["boss@climbos.test"]); expect(await get(t, ann)).toMatchObject({ state: "proof", problem: LATER.slice(13) });
    await report(t, ann); await pass(t); expect(mails.at(-1)).toMatchObject({ from: OURS, to: "client@shop.test" });
    // Once it works, a later problem is news again.
    instead = () => undefined; expect(await check(t, ann)).toMatchObject({ state: "waiting", problem: null }); expect(await alerts(t)).toEqual([]); instead = domainCalls(() => refusal(403, "invalid_permission", "Access token is missing required scopes."));
    expect(await said(check(t, ann))).toBe(LATER); await pass(t); expect(mails.filter((m) => m.to === "boss@climbos.test")).toHaveLength(2); expect((await get(t, ann))!.state).toBe("waiting");
  });
  test("no key at all is the same", async () => { const t = start(), ann = await team(t); delete process.env.RESEND_API_KEY; process.env.MAIL = "off"; expect(await said(add(t, ann, "a@agency.test"))).toBe(LATER); expect(asked).toEqual([]); });
  test("no room for another domain", async () => {
    const t = start(), ann = await team(t), no = "unavailable: climbOS can’t take another sending address right now. Its staff know about it."; instead = (a) => (a.method === "POST" && a.path === "/domains" ? refusal(403, "validation_error", "Your plan includes 10 domains. Upgrade to add more.") : undefined);
    expect(await said(add(t, ann, "a@agency.test"))).toBe(no); expect(await said(check(t, ann))).toBe(no); await pass(t); expect(await alerts(t)).toEqual(["sender:full"]); expect(mails.map((m) => m.to)).toEqual(["boss@climbos.test"]);
  });
  test("too busy, or no answer: try again, and staff look whether it was added after all", async () => {
    const t = start(), ann = await team(t), BUSY = "server: The mail service didn’t answer. Try again in a minute.";
    instead = (a) => (a.method === "POST" ? refusal(429, "rate_limit_exceeded", "Too many requests. Please limit the number of requests per second.") : undefined); expect(await said(add(t, ann, "a@agency.test"))).toBe(BUSY); expect(await alerts(t)).toEqual([]);
    instead = (a) => (a.method === "POST" ? null : undefined); expect(await said(check(t, ann))).toBe(BUSY); expect(await alerts(t)).toEqual(["sender:lost:agency.test"]); expect(await get(t, ann)).toMatchObject({ state: "proof", problem: null });
  });
  test("a name it doesn't take", async () => { const t = start(), ann = await team(t); instead = (a) => (a.method === "POST" ? refusal(422, "validation_error", "The domain is invalid") : undefined); expect(await said(add(t, ann, "a@agency.test"))).toBe("invalid: agency.test can’t be used for sending. Check how it is spelled."); });
});

describe("checking", () => {
  test("a few times by itself with growing pauses, and then once a day", async () => {
    const t = start(), ann = await team(t); await add(t, ann, "a@agency.test"); await pass(t); asked = []; const seen: number[] = [];
    for (let n = 1; n <= 300; n++) { await pass(t, MINUTE); if (calls("GET").length) { seen.push(n); asked = []; } }
    expect(seen).toEqual([1, 6, 21, 81, 261]);
    status("agency.test", "verified"); await daily(t); expect((await get(t, ann))!.state).toBe("working"); asked = []; await pass(t, 2 * HOUR); expect(asked).toEqual([]);
  });
  test("a person may ask, 10 times an hour, and only a verified domain counts", async () => {
    const t = start(), ann = await team(t); expect(await said(check(t, ann))).toBe("invalid: Add an address first."); await add(t, ann, "a@agency.test"); instead = (a) => (a.path.endsWith("/verify") ? answer({}) : undefined);
    for (const not of ["pending", "partially_verified", "failed"]) { status("agency.test", not); expect(await check(t, ann)).toMatchObject({ state: "waiting", records: RECORDS(not) }); }
    status("agency.test", "verified"); expect(await check(t, ann)).toMatchObject({ state: "working", records: RECORDS("verified") });
    for (let n = 0; n < 5; n++) await check(t, ann); expect(await said(check(t, ann))).toMatch(/^slow_down/);
  });
  test("an address nobody finishes goes after two weeks, and says so", async () => {
    const t = start(), ann = await team(t); await add(t, ann, "a@agency.test"); await pass(t);
    vi.setSystemTime(NOW + 13 * DAY); await daily(t); expect(await get(t, ann)).not.toBeNull(); expect(mails).toEqual([]);
    vi.setSystemTime(NOW + 15 * DAY); await daily(t); expect(await get(t, ann)).toBeNull(); expect(names()).toEqual(OTHERS); expect(mails).toMatchObject([{ to: "ann@x.test", from: LETTER }]);
  });
  test("goes through all teams, not all at once", async () => {
    const t = start(); for (let n = 0; n < 60; n++) { const w = await join(t, `p${n}@x.test`); domains.push({ id: `z${n}`, name: `n${n}.test`, status: "verified" }); await t.run((c) => c.db.patch(w.team, { sender: { domain: `n${n}.test`, address: `a@n${n}.test`, id: `z${n}`, token: `t${n}`, state: "working", since: NOW, records: [], checkedAt: 0 } })); }
    await t.mutation(i.senders.daily, {}); await pass(t); expect(calls("GET").length).toBeLessThan(5); await pass(t, 2 * MINUTE); expect(new Set(calls("GET")).size).toBe(60);
  });
});

describe("mail", () => {
  test("goes from the address only while it works, and only mail in the team's name", async () => {
    const t = start(), ann = await team(t); await add(t, ann, "reports@agency.test"); await report(t, ann); await pass(t); expect(mails.map((m) => m.from)).toEqual([OURS]);
    status("agency.test", "verified"); await check(t, ann); await report(t, ann); await t.mutation(i.looks.test, { ...at(ann), kind: "report" }); await t.run((c) => send(c as never, "ann@x.test", "Your code", "1", { html: "" })); await pass(t);
    expect(mails.slice(1).map((m) => m.from).sort()).toEqual([THEIRS, THEIRS, LETTER].sort());
    // Branding off means everything as before.
    mails = []; await t.mutation(i.teams.setBranding, { ...at(ann), ...branding, on: false }); await report(t, ann); await pass(t); expect(mails[0]!.from).toBe(OURS);
  });
  test("no other team's mail goes from it", async () => { const t = start(); await working(t); await report(t, await team(t, "bob@y.test")); await pass(t); expect(mails.map((m) => m.from)).toEqual([OURS]); });
  test("refused for its domain, the same mail goes from climbOS and the admins hear it once", async () => {
    const t = start(), ann = await working(t); await join(t, "mia@x.test", { into: ann, role: "admin" }); await join(t, "bo@x.test", { into: ann, role: "member" }); status("agency.test", "failed");
    await Promise.all([1, 2, 3].map((n) => report(t, ann, `c${n}@shop.test`))); await pass(t);
    expect(mails.filter((m) => m.to.endsWith("shop.test")).map((m) => [m.to, m.from]).sort()).toEqual([1, 2, 3].map((n) => [`c${n}@shop.test`, OURS]));
    const told = () => mails.filter((m) => !m.to.endsWith("shop.test")).map((m) => [m.to, m.from]).sort(); expect(told()).toEqual([["ann@x.test", LETTER], ["mia@x.test", LETTER]]);
    expect(await get(t, ann)).toMatchObject({ state: "broken", problem: "The DNS records of agency.test weren’t found any more. Emails go from climbOS’s address until they are back." });
    // Another email that was on its way with the old address says nothing new.
    await t.mutation(i.senders.refused, { team: ann.team, token: (await t.run((c) => c.db.get(ann.team)))!.sender!.token, unverified: true }); await pass(t); expect(told()).toHaveLength(2);
    asked = []; await report(t, ann); await daily(t); expect(told()).toHaveLength(2); expect(asked.filter((a) => a.path === "/emails").map((a) => a.body!.from)).toEqual([OURS]);
    // Back in order it is used again, and a second end is news again.
    status("agency.test", "verified"); await check(t, ann); mails = []; await report(t, ann); await pass(t); expect(mails.map((m) => m.from)).toEqual([THEIRS]);
    status("agency.test", "temporary_failure"); await daily(t); expect(told()).toHaveLength(2); expect((await get(t, ann))!.state).toBe("broken");
  });
  test("the letter to the admins is climbOS's own and says what to do", async () => {
    const t = start(), ann = await working(t); process.env.MAIL = "off"; status("agency.test", "failed"); await daily(t); expect((await get(t, ann))!.state).toBe("broken");
    const m = (await t.run((c) => c.db.query("outbox").collect()))[0]!; expect(m).toMatchObject({ to: "ann@x.test", subject: "Emails no longer go from reports@agency.test" }); expect(m.team).toBeUndefined();
    for (const x of [m.text, m.html!]) { expect(x).toContain("The DNS records of agency.test weren’t found any more."); expect(x).toContain("https://climbos.test/app/settings"); } expect(m.html).toContain("logo.png");
  });
  test("refused for another reason, it still arrives, and the address keeps its state", async () => {
    const t = start(), ann = await working(t); instead = (a) => (a.path === "/emails" && String(a.body!.from).includes("agency.test") ? refusal(403, "restricted_api_key", "This API key is not allowed to send from this domain") : undefined);
    await report(t, ann); await pass(t); expect(mails[0]).toMatchObject({ to: "client@shop.test", from: OURS }); expect((await get(t, ann))!.state).toBe("working"); expect(await alerts(t)).toEqual(["sender:send"]);
  });
  const posts = () => asked.filter((a) => a.path === "/emails" && (a.body!.to as string[])[0] === "client@shop.test").map((a) => [a.body!.from, a.key]);
  test("no answer is tried again from the same address, and never sent twice", async () => {
    const t = start(), ann = await working(t); let n = 0; instead = (a) => (a.path === "/emails" && ++n < 3 ? null : undefined); await report(t, ann); await pass(t, 2 * MINUTE);
    expect(mails.map((m) => m.from)).toEqual([THEIRS]); expect(posts()).toHaveLength(3); expect(new Set(posts().map(String)).size).toBe(1);
    // Resend already has it under this key: nothing goes out a second time.
    asked = []; instead = (a) => (a.path === "/emails" ? refusal(409, "invalid_idempotent_request", "Same key, other content") : undefined); await report(t, ann); await pass(t, MINUTE); expect(asked).toHaveLength(1);
  });
  test("taken by Resend without an answer, it isn't sent again from climbOS when the address stops working before the retry", async () => {
    const t = start(), ann = await working(t); let n = 0; instead = (a) => { if (a.path !== "/emails" || n++) return undefined; resend(a); return null; }; // it has the email, and nobody hears so
    await report(t, ann); await pass(t); expect(posts()).toHaveLength(1); await t.mutation(i.senders.refused, { team: ann.team, token: (await t.run((c) => c.db.get(ann.team)))!.sender!.token, unverified: true }); expect((await get(t, ann))!.state).toBe("broken");
    await pass(t, MINUTE); expect(posts()).toHaveLength(2); expect(posts()[1]).toEqual(posts()[0]); expect(posts()[0]![0]).toBe(THEIRS);
  });
  test("tried without an answer and then clearly refused, it goes from climbOS", async () => {
    const t = start(), ann = await working(t); let n = 0; instead = (a) => (a.path === "/emails" && !n++ ? null : undefined); await report(t, ann); await pass(t); await remove(t, ann); await pass(t, MINUTE); expect(mails.map((m) => m.from)).toEqual([OURS]); expect(posts().map((p) => p[0])).toEqual([THEIRS, THEIRS, OURS]);
  });
  test("refused once, it isn't tried from there again", async () => {
    const t = start(), ann = await working(t); let n = 0; instead = (a) => (a.path !== "/emails" ? undefined : String(a.body!.from).includes("agency") ? refusal(403, "restricted_api_key", "Not from here") : a.key && !a.key.endsWith("-own") && a.body!.subject === "Your report" && !n++ ? refusal(429, "rate_limit_exceeded", "Too many") : undefined);
    await report(t, ann); await pass(t, MINUTE); expect(posts().map((p) => p[0])).toEqual([THEIRS, OURS, OURS]);
  });
  test("the same the other way: tried from climbOS, it stays there when the address starts to work", async () => {
    const t = start(), ann = await team(t); await add(t, ann, "reports@agency.test"); await pass(t); asked = []; let n = 0; instead = (a) => (a.path === "/emails" && !n++ ? null : undefined); await report(t, ann); await pass(t);
    status("agency.test", "verified"); await check(t, ann); expect((await get(t, ann))!.state).toBe("working"); await pass(t, MINUTE); expect(posts()).toHaveLength(2); expect(new Set(posts().map(String)).size).toBe(1);
  });
  test("a domain that is gone at Resend says what to do", async () => {
    const t = start(), ann = await working(t); domains = domains.filter((d) => d.name !== "agency.test"); expect(await check(t, ann)).toMatchObject({ state: "broken", problem: "climbOS’s mail service no longer knows agency.test. Remove the address and add it again." });
    await remove(t, ann); await pass(t); expect(await put(t, ann, "a@agency.test")).toMatchObject({ state: "proof", problem: null }); await prove(t, ann); expect((await check(t, ann)).state).toBe("waiting");
  });
});

describe("removing it", () => {
  test("removes it at Resend too, and mail goes from climbOS at once", async () => {
    const t = start(), ann = await working(t); await remove(t, ann); await report(t, ann); expect(await get(t, ann)).toBeNull(); await pass(t);
    expect(names()).toEqual(OTHERS); expect(mails[0]!.from).toBe(OURS); expect(await t.run((c) => c.db.query("senderEnds").collect())).toEqual([]);
    await remove(t, ann); await pass(t); expect(calls("DELETE")).toEqual(["/domains/d-1"]);
  });
  test("is tried again each day until it worked, and nobody gets the domain in between", async () => {
    const t = start(), ann = await working(t), bob = await team(t, "bob@y.test"); instead = (a) => (a.method === "DELETE" ? null : undefined); await remove(t, ann); await pass(t); expect(names()).toContain("agency.test");
    expect(await said(add(t, bob, "b@agency.test"))).toBe("slow_down: agency.test is still being removed from where it was. climbOS goes on by itself, or press Check now later."); expect(calls("POST")).toEqual([]); instead = () => undefined;
    await daily(t); await daily(t); expect(calls("DELETE").at(-1)).toBe("/domains/d-1"); expect((await get(t, bob))!.state).toBe("waiting"); expect(domains.filter((d) => d.name === "agency.test").map((d) => d.id)).toEqual(["d-2"]);
  });
  test("a deleted team's domain goes at once, whoever deletes it", async () => {
    const t = start(), ann = await working(t); await report(t, ann); await t.mutation(i.teams.destroy, at(ann)); await pass(t); expect(names()).toEqual(OTHERS); expect(mails[0]!.from).toBe(OURS);
    const bob = await team(t, "bob@y.test"), boss = await join(t, "boss@climbos.test", { staff: true }); await add(t, bob, "b@other.test"); await t.mutation(i.admin.deleteTeam, { token: boss.token, team: bob.team }); await pass(t); expect(names()).toEqual(OTHERS);
    expect(await t.run(async (c) => (await c.db.get(bob.team))!.sender ?? null)).toBeNull();
  });
});
