// Files and a language in audit requests: who may send a file, what is refused, what happens to one nobody uses, and how the report comes back in the language asked for.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { languages } from "@climbos/engine/languages";
import schema from "../convex/schema";
import { DAY, HOUR, sha256 } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { ASK_SIZE } from "../convex/uploads";
import { createTeam } from "./open";

const modules = import.meta.glob("../convex/**/*.ts"), NOW = Date.UTC(2027, 0, 11, 9);
beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, { MAIL: "off", SITE_URL: "https://climbos.test", STAFF_EMAILS: "boss@climbos.test" }); });
afterEach(() => { vi.useRealTimers(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams">; user: Id<"users"> };
const said = async (reply: Promise<unknown>) => reply.then(() => "ok", (e) => { const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data; return d ? `${d.code}: ${d.message}` : String(e); });
const RULES = { run: "checksFirst", types: [], start: "once", report: "all", mails: "climbos", ask: { name: "optional", company: "no", phone: "no" }, tell: [], channels: false, monthLimit: 50 * DOLLAR, perPerson: 100, perSite: 100 };
async function connect(t: T, rules: object = {}, name = "ann@airly.test") {
  const token = `token-${name}`, hash = await sha256(token), ann: Who = await t.run(async (c) => {
    const user = await c.db.insert("users", { email: name, name, staff: false, recovery: [], createdAt: 1 });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: 1, seenAt: 1, provedAt: NOW, expiresAt: NOW * 2 });
    return { token, user, team: await createTeam(c, user, "Airly") };
  });
  const at = { token: ann.token, team: ann.team }, { id, key } = await t.mutation(i.intake.create, { ...at, name: "airly.io" });
  await t.mutation(i.intake.change, { ...at, id, name: "airly.io", rules: { ...RULES, ...rules } as never });
  const { post } = await import("../convex/credits"); await t.run(async (c) => { await post(c, { team: ann.team, ref: `t:${name}`, kind: "grant", amount: 100 * DOLLAR, note: "t" }); });
  return { ann, at, id, key };
}
const words = (s: string) => new TextEncoder().encode(s), PDF = words("%PDF-1.7\n1 0 obj << /Type /Page >> endobj");
/** Asks for an address, and sends the bytes there. */
const ask = (t: T, key: string, more: object = {}) => t.mutation(i.askFiles.open, { token: key, name: "deck.pdf", mime: "application/pdf", size: PDF.length, ...more });
const put = async (t: T, secret: string, bytes: Uint8Array = PDF, method = "PUT") => { const r = await t.fetch(`/files/${secret}`, { method, body: method === "PUT" ? (bytes as never) : undefined }); return { status: r.status, body: r.status === 204 ? null : ((await r.json()) as { id?: string; error?: { code: string; message: string } }), cors: r.headers.get("access-control-allow-origin") }; };
const sent = async (t: T, key: string, more: object = {}, bytes = PDF) => { const f = await ask(t, key, { size: bytes.length, ...more }); expect((await put(t, f.secret, bytes)).status).toBe(200); return f.id; };
let n = 0;
const deck = { setup: undefined, subject: { type: "deck", title: "Our deck", files: [] }, project: "Airly audits" };
const want = (key: string, files: string[], more: object = {}) => ({ token: key, type: "deck", about: "Our deck", input: JSON.stringify(deck), most: 4 * DOLLAR, email: `p${++n}@mail.com`, files, ...more });
const rows = <N extends "assets" | "askFiles" | "asks" | "runAssets" | "runs">(t: T, table: N) => t.run((c) => c.db.query(table).collect());
const stored = (t: T) => t.run(async (c) => (await c.db.system.query("_storage").collect()).length);
const body = (uuid: string, more: object = {}) => JSON.stringify({ id: uuid, setup: { mode: "motivation", personas: [{}, {}, {}] }, ...more });
/** Plays a request's test the way the web server and a runner do. */
async function play(t: T, pass: string, setup: object = {}) {
  const uuid = crypto.randomUUID(), by = { lease: "l1" }, all = (more: object = {}) => body(uuid, { setup: { mode: "motivation", personas: [{}, {}, {}], ...setup }, ...more });
  await t.mutation(i.runs.create, { token: pass, team: null, uuid, body: all(), host: "site.com", visitors: 3, limit: 4 * DOLLAR, date: Date.now(), source: "api", place: "cloud", kind: "quick" });
  await t.mutation(i.intake.started, { pass, uuid });
  await t.run(async (c) => { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique())!; await c.db.patch(r._id, { lease: "l1", leaseUntil: NOW * 2, status: "running" }); });
  const audit = { checks: [{ id: "a", title: "Images have no text", detail: "4 of 9.", result: "fail", weight: 3, area: "accessibility" }] }, analysis = { headline: "People can’t find the price", findings: [{ id: "f1", title: "No price", severity: "high", recommendation: "Show it.", detail: "", visitors: ["V01"], area: "content" }] };
  const save = (more: object) => t.mutation(i.runs.save, { uuid, by, visits: [], ...more });
  return { uuid, keep: (key: string, said: object) => t.mutation(i.runs.keepWords, { uuid, by, key, body: JSON.stringify(said) }), checks: () => save({ body: all({ audit }), status: "running" }), finish: () => save({ body: all({ audit, analysis }), status: "finished", done: 3, score: 62, headline: analysis.headline }) };
}

describe("an address for a file", () => {
  test("takes one file, once, and the request that names it gets the team's own copy", async () => {
    const t = start(), { key } = await connect(t), f = await ask(t, key);
    expect(f.id).toMatch(/^file_/);
    expect(f.until).toBe(NOW + HOUR);
    const done = await put(t, f.secret);
    expect(done).toMatchObject({ status: 200, cors: "*", body: { id: f.id } });
    expect(await put(t, f.secret)).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    expect(await stored(t)).toBe(1);
    const { go } = await t.mutation(i.intake.add, want(key, [f.id])), [asset] = await rows(t, "assets");
    expect(asset).toMatchObject({ name: "deck.pdf", mime: "application/pdf", linked: true });
    expect(JSON.parse(go!.input)).toMatchObject({ subject: { type: "deck", files: [asset!._id] } });
  });
  test("nothing secret is kept, and a page of another website may send to it", async () => {
    const t = start(), { key } = await connect(t), f = await ask(t, key);
    expect(JSON.stringify(await rows(t, "askFiles"))).not.toContain(f.secret);
    expect(await put(t, f.secret, PDF, "OPTIONS")).toMatchObject({ status: 204, cors: "*" });
  });
  test("ends after an hour, and an invented one never was", async () => {
    const t = start(), { key } = await connect(t), f = await ask(t, key);
    expect((await put(t, "x".repeat(32))).status).toBe(404);
    vi.setSystemTime(NOW + HOUR + 1);
    expect((await put(t, f.secret)).status).toBe(404);
    expect(await stored(t)).toBe(0);
  });
  test("refuses kinds no audit takes and files that are too large, before anything is sent", async () => {
    const t = start(), { key } = await connect(t);
    for (const [name, mime] of [["a.exe", "application/x-msdownload"], ["a.svg", "image/svg+xml"], ["a.mp4", "video/mp4"], ["a.csv", "text/csv"], ["a.json", "application/vnd.climbos.material+json"]]) expect(await said(ask(t, key, { name, mime }))).toMatch(/^invalid: climbOS can’t take that kind of file/);
    expect(await said(ask(t, key, { size: ASK_SIZE + 1 }))).toMatch(/^too_big: .*15 MB/);
    for (const size of [0, 1.5, -1]) expect(await said(ask(t, key, { size }))).toMatch(/^invalid/);
    expect(await said(ask(t, key, { name: "mail.eml", mime: "application/octet-stream" }))).toBe("ok");
  });
  test("looks at the bytes themselves, whatever was said of them", async () => {
    const t = start(), { key } = await connect(t);
    for (const [name, mime, bytes] of [["deck.pdf", "application/pdf", words("MZ this is a program")], ["a.png", "image/png", PDF], ["a.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", PDF], ["a.html", "text/html", new Uint8Array([60, 0, 1, 2])], ["a.eml", "message/rfc822", PDF]] as const) {
      const f = await ask(t, key, { name, mime, size: bytes.length });
      expect((await put(t, f.secret, bytes)).body!.error!.message, name).toBe("That file isn’t the kind it says it is.");
    }
    const f = await ask(t, key, { size: 10 });
    expect(await put(t, f.secret, PDF)).toMatchObject({ status: 413, body: { error: { code: "too_big" } } });
    const g = await ask(t, key, { size: PDF.length + 5 });
    expect((await put(t, g.secret, PDF)).body!.error!.message).toContain("didn’t arrive whole");
    expect([await stored(t), (await rows(t, "assets")).length]).toEqual([0, 0]);
    // What went wrong can be sent again to the same address, a few times.
    const h = await ask(t, key);
    for (let k = 0; k < 5; k++) expect((await put(t, h.secret, words("x".repeat(PDF.length)))).status).toBe(400);
    expect((await put(t, h.secret)).status).toBe(404);
  });
  test("is only for a connection for audits, and there are only so many", async () => {
    const t = start(), { key, at } = await connect(t), { key: plain } = await t.mutation(i.keys.create, { ...at, name: "k", scopes: ["runs:read", "runs:write"] });
    expect(await said(ask(t, plain))).toMatch(/^forbidden/);
    for (let k = 0; k < 30; k++) await ask(t, key, { ip: "203.0.113.9" });
    expect(await said(ask(t, key, { ip: "203.0.113.9" }))).toMatch(/^slow_down/);
    for (let k = 0; k < 30; k++) await ask(t, key);
    expect(await said(ask(t, key))).toMatch(/^slow_down/);
    // The team's own uploads aren't touched by it.
    expect(await said(t.mutation(i.assets.uploadUrl, at))).toBe("ok");
  });
});
describe("beside the team's own uploads", () => {
  const FULL = "slow_down: That’s a lot of files in a short time. Wait a while, then go on.";
  test("what strangers sent never stops them", async () => {
    const t = start(), { key, at, ann } = await connect(t); await sent(t, key);
    // As many as the team itself may have waiting, of the kind that just arrived.
    await t.run(async (c) => { const { _id, _creationTime, ...one } = (await c.db.query("assets").first())!; for (let k = 0; k < 1000; k++) await c.db.insert("assets", { ...one, size: 10_000_000 }); });
    expect(await said(t.mutation(i.assets.uploadUrl, at))).toBe("ok");
    await t.run(async (c) => { const file = await c.storage.store(new Blob(["x"])); for (let k = 0; k < 1000; k++) await c.db.insert("assets", { team: ann.team, file, name: "a.png", mime: "image/png", size: 1, by: ann.user, at: NOW, linked: false }); });
    expect(await said(t.mutation(i.assets.uploadUrl, at))).toMatch(/^slow_down/); expect(await said(ask(t, key))).toBe("ok");
  });
  test("and has a limit in bytes of its own: 1 GB that no request has yet, for a day", async () => {
    const t = start(), { key, id, ann } = await connect(t), bob = await connect(t, {}, "bob@beta.test"), MB = 1_000_000;
    const row = (size: number, more: object = {}) => t.run((c) => c.db.insert("askFiles", { team: ann.team, intake: id, ref: crypto.randomUUID(), key: crypto.randomUUID(), name: "a.pdf", mime: "application/pdf", size, tries: 0, until: NOW + HOUR, ...more } as never));
    const [asset, request] = await t.run(async (c) => [await c.db.insert("assets", { team: ann.team, file: await c.storage.store(new Blob(["x"])), name: "a.pdf", mime: "application/pdf", size: 1, by: ann.user, at: NOW, linked: false }), await c.db.insert("asks", { team: ann.team, intake: id, ref: "r", state: "waiting_for_approval", type: "deck", about: "x", most: 1, month: "2027-01", cost: 0, createdAt: 1, updatedAt: 1 } as never)] as const);
    // Those of a request and addresses that ended hold nothing up.
    await row(900 * MB, { ask: request, asset }); await row(900 * MB, { until: NOW - 1 }); await row(985 * MB, { asset, until: NOW + DAY });
    expect(await said(ask(t, key, { size: 15 * MB }))).toBe("ok"); expect(await said(ask(t, key, { size: 1 }))).toBe(FULL); expect(await said(ask(t, bob.key))).toBe("ok");
    vi.setSystemTime(NOW + DAY + 1); await t.mutation(i.askFiles.sweep, {}); expect(await said(ask(t, key))).toBe("ok");
  });
});
describe("a request with files", () => {
  test("refuses one that hasn't arrived, was used, is somebody else's or was never there", async () => {
    const t = start(), { key, at } = await connect(t), { key: other } = await t.mutation(i.intake.create, { ...at, name: "other" }), bob = await connect(t, {}, "bob@beta.test");
    const early = await ask(t, key), mine = await sent(t, key);
    expect(await said(t.mutation(i.intake.add, want(key, [early.id])))).toMatch(/^invalid: That file hasn’t arrived/);
    for (const k of [other, bob.key]) expect(await said(t.mutation(i.intake.add, want(k, [mine])))).toMatch(/^not_found: That file isn’t here/);
    // A file the team itself added goes by another name, and never into a stranger's request.
    const own = await t.run(async (c) => await c.db.insert("assets", { team: at.team, file: await c.storage.store(new Blob([PDF as never])), name: "secret.pdf", mime: "application/pdf", size: 9, by: (await c.db.query("users").first())!._id, at: NOW, linked: false }));
    expect(await said(t.mutation(i.intake.add, want(key, [own])))).toMatch(/^not_found/);
    expect(await said(t.mutation(i.intake.add, want(key, [mine])))).toBe("ok");
    expect(await said(t.mutation(i.intake.add, want(key, [mine])))).toMatch(/^invalid: That file went with another request/);
  });
  test("a second press is the same request, and one that was refused leaves its file for the next", async () => {
    const t = start(), { key } = await connect(t, { perPerson: 1 }), a = await sent(t, key), it = want(key, [a], { once: "press" }), one = await t.mutation(i.intake.add, it);
    expect((await t.mutation(i.intake.add, it)).ask.id).toBe(one.ask.id);
    const b = await sent(t, key);
    expect(await said(t.mutation(i.intake.add, want(key, [b], { email: it.email })))).toMatch(/^slow_down/);
    expect(await said(t.mutation(i.intake.add, want(key, [b])))).toBe("ok");
  });
  test("takes what its type shows, as many as it can, and not without what it needs", async () => {
    const t = start(), { key } = await connect(t), a = await sent(t, key), b = await sent(t, key), page = { type: "page", input: JSON.stringify({ subject: { type: "page", title: "x", files: [] } }) };
    expect(await said(t.mutation(i.intake.add, want(key, [])))).toMatch(/^invalid: .*needs 1 file/);
    expect(await said(t.mutation(i.intake.add, want(key, [a, b])))).toMatch(/^invalid: .*1 file at most/);
    expect(await said(t.mutation(i.intake.add, want(key, [a, a], page)))).toMatch(/^invalid: .*once/);
    expect(await said(t.mutation(i.intake.add, want(key, [a], { type: "coldEmail", input: JSON.stringify({ subject: { type: "coldEmail", files: [] } }) })))).toMatch(/^invalid: .*can’t show/);
    expect(await said(t.mutation(i.intake.add, want(key, [a], { type: "website", input: "{}" })))).toMatch(/^invalid: .*takes no files/);
    expect(await said(t.mutation(i.intake.add, want(key, [a, b], page)))).toBe("ok");
  });
});
describe("what becomes of a file", () => {
  const sweeps = async (t: T) => { await t.mutation(i.askFiles.sweep, {}); await t.mutation(i.assets.sweep, {}); };
  test("one no request uses is gone after a day, with its address", async () => {
    const t = start(), { key } = await connect(t); await sent(t, key); await ask(t, key);
    vi.setSystemTime(NOW + 23 * HOUR); await sweeps(t);
    expect([await stored(t), (await rows(t, "askFiles")).length]).toEqual([1, 1]);
    vi.setSystemTime(NOW + 25 * HOUR); await sweeps(t);
    expect([await stored(t), (await rows(t, "askFiles")).length, (await rows(t, "assets")).length]).toEqual([0, 0, 0]);
  });
  test("one that waits for a yes stays for 30 days, then goes, and its request with it", async () => {
    const t = start(), { key, at } = await connect(t, { start: "approve" }), id = await sent(t, key), { ask: a } = await t.mutation(i.intake.add, want(key, [id]));
    vi.setSystemTime(NOW + 29 * DAY); await sweeps(t);
    expect(await stored(t)).toBe(1);
    vi.setSystemTime(NOW + 31 * DAY); await sweeps(t);
    expect([await stored(t), (await rows(t, "assets")).length, (await t.query(i.intake.get, { token: key, ref: a.id })).state]).toEqual([0, 0, "refused"]);
    expect(await said(t.mutation(i.intake.approve, { ...at, id: (await rows(t, "asks"))[0]!._id }))).toMatch(/^invalid/);
  });
  test("one of a request that is turned down or forgotten goes at once", async () => {
    const t = start(), { key, at } = await connect(t, { start: "approve" });
    for (const f of [i.intake.refuse, i.intake.forget]) {
      await t.mutation(i.intake.add, want(key, [await sent(t, key)]));
      expect(await stored(t)).toBe(1);
      await t.mutation(f, { ...at, id: (await rows(t, "asks")).at(-1)!._id });
      expect([await stored(t), (await rows(t, "assets")).length, (await rows(t, "askFiles")).length]).toEqual([0, 0, 0]);
    }
  });
  test("one a test used stays 30 days after its end, and the report stays", async () => {
    const t = start(), { key, at } = await connect(t), { ask: a, go } = await t.mutation(i.intake.add, want(key, [await sent(t, key)])), subject = { ...deck.subject, files: [{ name: "deck.pdf", mime: "application/pdf", size: 9, asset: JSON.parse(go!.input).subject.files[0] }] }, run = await play(t, go!.pass, { subject });
    expect([(await rows(t, "askFiles")).length, (await rows(t, "runAssets")).length]).toEqual([0, 1]);
    await run.checks(); await run.finish();
    vi.setSystemTime(NOW + 29 * DAY); await sweeps(t); await t.mutation(i.workFiles.round, {});
    expect(await stored(t)).toBe(1);
    vi.setSystemTime(NOW + 31 * DAY); await t.mutation(i.workFiles.round, {});
    expect(await stored(t)).toBe(0);
    expect((await t.query(i.runs.get, { ...at, uuid: run.uuid })).status).toBe("finished");
    expect((await t.query(i.intake.get, { token: key, ref: a.id })).state).toBe("ready");
  });
  describe("when whoever sent it is forgotten", () => {
    const NAME = "Sam Smith deck.pdf", settle = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);
    /** A request for a deck whose test plays. */
    async function playing(more: object = {}) {
      const t = start(), { key, at, ann } = await connect(t, more), { go } = await t.mutation(i.intake.add, want(key, [await sent(t, key, { name: NAME })])), asset = JSON.parse(go!.input).subject.files[0] as Id<"assets">;
      const subject = { ...deck.subject, files: [{ name: NAME, mime: "application/pdf", size: 9, asset }], fields: { icon: NAME, sender: "Airly" } }, run = await play(t, go!.pass, { subject }), forget = async () => t.mutation(i.intake.forget, { ...at, id: (await rows(t, "asks"))[0]!._id });
      return { t, at, ann, run, asset, forget, there: async () => [await stored(t), (await rows(t, "assets")).length, (await rows(t, "runAssets")).length], bodies: () => t.run(async (c) => (await c.db.query("bodies").collect()).map((b) => b.body)) };
    }
    test("it goes at once, name and all, when its test is over, and the report stays", async () => {
      const { t, at, run, forget, there, bodies } = await playing(); await run.checks(); await run.finish(); expect(await there()).toEqual([1, 1, 1]);
      await forget(); await settle(t); expect(await there()).toEqual([0, 0, 0]);
      const [body] = await bodies(); expect(body).not.toContain("Sam Smith"); expect(JSON.parse(body!)).toMatchObject({ analysis: { headline: "People can’t find the price" }, setup: { subject: { title: "Our deck", files: [{ name: "File 1.pdf" }], fields: { icon: "File 1.pdf", sender: "Airly" } } } });
      expect(await t.query(i.runs.get, { ...at, uuid: run.uuid })).toMatchObject({ status: "finished", filesUntil: null, filesGone: Date.now() });
    });
    test("and otherwise as soon as its test ends, whichever way it does", async () => {
      for (const end of ["finish", "stop", "delete"]) {
        vi.setSystemTime(NOW); const { t, at, run, forget, there } = await playing(); await run.checks(); await forget(); await settle(t); expect(await there(), end).toEqual([1, 1, 1]);
        if (end === "finish") await run.finish(); else if (end === "delete") await t.mutation(i.runs.remove, { ...at, uuid: run.uuid });
        else { await t.run(async (c) => { const r = (await c.db.query("runs").first())!; await c.db.patch(r._id, { lease: undefined, leaseUntil: undefined }); }); await t.mutation(i.runs.control, { ...at, uuid: run.uuid, command: "cancel" }); }
        // A deleted test is over once its runner has let go of it, or with the daily round.
        await settle(t); if (end === "delete") { await run.finish(); await settle(t); }
        expect(await there(), end).toEqual([0, 0, 0]);
      }
    });
    test("also from a test the team made of it, once that is over too", async () => {
      const { t, at, ann, run, asset, forget, there, bodies } = await playing(); await run.checks(); await run.finish();
      const own = crypto.randomUUID(); await t.mutation(i.runs.create, { ...at, uuid: own, body: body(own, { setup: { mode: "motivation", personas: [{}], subject: { ...deck.subject, files: [{ name: NAME, mime: "application/pdf", size: 9, asset }] } } }), host: "airly.io", visitors: 1, limit: DOLLAR, date: Date.now(), source: "web", place: "cloud" });
      expect(await there()).toEqual([1, 1, 2]); await forget(); await t.mutation(i.workFiles.round, {}); vi.advanceTimersByTime(1000); await t.finishInProgressScheduledFunctions(); expect(await there()).toEqual([1, 1, 2]);
      await t.run(async (c) => { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", own)).unique())!; await c.db.patch(r._id, { status: "finished", by: ann.user }); });
      await settle(t); expect(await there()).toEqual([0, 0, 0]); expect((await bodies()).join()).not.toContain("Sam Smith");
    });
    test("even when its own test let go of it long before", async () => {
      const { t, at, run, asset, forget, there, bodies } = await playing(); await run.checks(); await run.finish(); const own = crypto.randomUUID();
      await t.mutation(i.runs.create, { ...at, uuid: own, body: body(own, { setup: { mode: "motivation", personas: [{}], subject: { ...deck.subject, files: [{ name: NAME, mime: "application/pdf", size: 9, asset }] } } }), host: "airly.io", visitors: 1, limit: DOLLAR, date: Date.now(), source: "web", place: "cloud" });
      await t.run(async (c) => { const r = (await c.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", own)).unique())!; await c.db.patch(r._id, { status: "finished" }); });
      vi.setSystemTime(NOW + 31 * DAY); await t.mutation(i.workFiles.round, {}); await settle(t); expect(await there()).toEqual([1, 1, 1]);
      await forget(); await settle(t); expect(await there()).toEqual([0, 0, 0]); expect((await bodies()).join()).not.toContain("Sam Smith");
    });
    test("also from a test that began while its request already counted as failed", async () => {
      const t = start(), { key, at } = await connect(t), { go } = await t.mutation(i.intake.add, want(key, [await sent(t, key, { name: NAME })])), asset = JSON.parse(go!.input).subject.files[0], uuid = crypto.randomUUID();
      await t.mutation(i.runs.create, { token: go!.pass, team: null, uuid, body: body(uuid, { setup: { mode: "motivation", personas: [{}], subject: { ...deck.subject, files: [{ name: NAME, mime: "application/pdf", size: 9, asset }] } } }), host: "site.com", visitors: 1, limit: DOLLAR, date: Date.now(), source: "api", place: "cloud" });
      await t.mutation(i.intake.broken, { pass: go!.pass, why: "The answer was lost." }); await t.mutation(i.intake.forget, { ...at, id: (await rows(t, "asks"))[0]!._id }); await settle(t); expect(await stored(t)).toBe(1);
      await t.mutation(i.runs.control, { ...at, uuid, command: "cancel" }); await settle(t); expect([await stored(t), (await rows(t, "assets")).length]).toEqual([0, 0]);
    });
    test("and what it was called by itself after 90 days, when the file itself is long gone", async () => {
      const { t, run, there, bodies } = await playing(); await run.checks(); await run.finish(); vi.setSystemTime(NOW + 31 * DAY); await t.mutation(i.workFiles.round, {}); expect(await there()).toEqual([0, 0, 0]); expect((await bodies()).join()).toContain("Sam Smith"); vi.setSystemTime(NOW + 91 * DAY);
      await t.mutation(i.intake.forgetOld, {}); await settle(t); expect((await bodies()).join()).not.toContain("Sam Smith");
    });
  });
  test("one of a request that didn't start is still there to start it again", async () => {
    const t = start(), { key, at } = await connect(t), { go } = await t.mutation(i.intake.add, want(key, [await sent(t, key)]));
    await t.mutation(i.intake.broken, { pass: go!.pass, why: "No credit." });
    vi.setSystemTime(NOW + 2 * DAY); await sweeps(t);
    const again = await t.mutation(i.intake.approve, { ...at, id: (await rows(t, "asks"))[0]!._id });
    expect(await t.query(i.assets.info, { token: again.pass, team: at.team, ids: JSON.parse(again.input).subject.files })).toMatchObject([{ name: "deck.pdf" }]);
  });
  test("goes with the team when it is erased", async () => {
    const t = start(), { key, ann } = await connect(t, { start: "approve" });
    await t.mutation(i.intake.add, want(key, [await sent(t, key)])); await ask(t, key);
    await t.run((c) => c.db.patch(ann.team, { deletedAt: NOW })); vi.setSystemTime(NOW + 31 * DAY);
    for (let k = 0; k < 6; k++) await t.mutation(i.teams.purge, {});
    expect([await stored(t), (await rows(t, "askFiles")).length, (await rows(t, "assets")).length, await t.run((c) => c.db.get(ann.team))]).toEqual([0, 0, 0, null]);
  });
});

describe("a language", () => {
  const site = (key: string, more: object = {}) => ({ token: key, type: "website", about: "shop.com", site: `s${++n}.com`, input: "{}", most: 4 * DOLLAR, email: `p${n}@mail.com`, ...more });
  const mails = (t: T, to: string) => t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === to));
  const heard = (t: T) => t.run(async (c) => (await c.db.query("deliveries").collect()).map((d) => ({ event: d.event, data: JSON.parse(d.body).data })));
  const hook = (t: T, team: Id<"teams">) => t.run(async (c) => { await c.db.insert("webhooks", { team, url: "https://airly.test/hook", secret: "whsec_x", events: ["request.checked", "request.ready"] as never, createdAt: 1 }); });
  const CHECKS = { "Images have no text": "Bilder haben keinen Text", "4 of 9.": "4 von 9." }, ALL = { ...CHECKS, "People can’t find the price": "Man findet den Preis nicht", "No price": "Kein Preis", "Show it.": "Zeigen Sie ihn." };
  test("the answers, the messages and the link are in it, and climbOS's own email stays English and says so", async () => {
    const t = start(), { key, at } = await connect(t); await hook(t, at.team);
    const { ask: a, go } = await t.mutation(i.intake.add, site(key, { language: "de", email: "sam@mail.com" })), run = await play(t, go!.pass);
    expect(a).toMatchObject({ language: "de", report_language: null });
    await run.keep("checks:de", CHECKS); await run.checks();
    expect((await t.query(i.intake.get, { token: key, ref: a.id })).checks).toMatchObject({ first: [{ title: "Bilder haben keinen Text", detail: "4 von 9." }] });
    await run.keep("language:de", ALL); await run.finish();
    const got = await t.query(i.intake.get, { token: key, ref: a.id });
    expect(got).toMatchObject({ language: "de", report_language: "de", result: { headline: "Man findet den Preis nicht", problems: [{ title: "Kein Preis", fix: "Zeigen Sie ihn." }] } });
    expect(got.report_url).toMatch(/\/r\/[\w-]+\?lang=de$/);
    for (const d of await heard(t)) expect(JSON.stringify(d.data)).toContain("Bilder haben keinen Text");
    const share = /\/r\/([\w-]+)/.exec(got.report_url!)![1]!;
    expect(JSON.parse((await t.query(i.shares.view, { share, host: null, language: "de" }) as { words: string }).words)).toEqual(ALL);
    expect(await t.mutation(i.intake.reading, { token: key, ref: a.id })).toMatchObject({ language: "de" });
    const [mail] = await mails(t, "sam@mail.com");
    for (const x of ["1. No price", "Read the report in German: ", got.report_url!]) expect(mail!.text).toContain(x);
    expect(mail!.text).not.toContain("Kein Preis");
    // The team reads its own list in English, and sees what was asked for.
    expect((await t.query(i.intake.asks, at)).asks[0]).toMatchObject({ headline: "People can’t find the price", language: "de", files: 0 });
  });
  test("a report that couldn't be translated comes in English, and the answer says so", async () => {
    const t = start(), { key } = await connect(t), { ask: a, go } = await t.mutation(i.intake.add, site(key, { language: "de", email: "sam@mail.com" })), run = await play(t, go!.pass);
    // The checks were, but an answer is never in two languages at its end.
    await run.keep("checks:de", CHECKS); await run.checks(); await run.finish();
    const got = await t.query(i.intake.get, { token: key, ref: a.id });
    expect(got).toMatchObject({ state: "ready", language: "de", report_language: "en", result: { headline: "People can’t find the price" }, checks: { first: [{ title: "Images have no text" }] } });
    expect(got.report_url).not.toContain("lang=");
    expect((await mails(t, "sam@mail.com"))[0]!.text).toContain("Read the report: ");
    expect((await t.mutation(i.intake.reading, { token: key, ref: a.id })).language).toBeNull();
  });
  test("with checks alone, they are the whole audit in it", async () => {
    const t = start(), { key } = await connect(t, { run: "checks" }), { ask: a, go } = await t.mutation(i.intake.add, site(key, { language: "de" })), run = await play(t, go!.pass);
    await run.keep("checks:de", CHECKS); await run.checks();
    expect(await t.query(i.intake.get, { token: key, ref: a.id })).toMatchObject({ state: "ready", report_language: "de", checks: { first: [{ title: "Bilder haben keinen Text" }] } });
  });
  test("an unknown one is refused, and without one an answer has the fields it always had", async () => {
    const t = start(), { key } = await connect(t);
    expect(await said(t.mutation(i.intake.add, site(key, { language: "xx" })))).toMatch(/^invalid: .*language/);
    const { ask: a } = await t.mutation(i.intake.add, site(key));
    expect(Object.keys(a).sort()).toEqual(["about", "checks", "created_at", "id", "report_url", "result", "says", "state", "type"]);
  });
  test("only whoever plays the test keeps its words, and only as such", async () => {
    const t = start(), { key } = await connect(t), { go } = await t.mutation(i.intake.add, site(key, { language: "de" })), run = await play(t, go!.pass);
    expect(await said(t.mutation(i.runs.keepWords, { uuid: run.uuid, by: { lease: "other" }, key: "language:de", body: "{}" }))).toMatch(/^lost_lease/);
    for (const [k, b] of [["insights", "{}"], ["language:de", "x".repeat(900_001)]] as const) expect(await said(t.mutation(i.runs.keepWords, { uuid: run.uuid, by: { lease: "l1" }, key: k, body: b }))).toMatch(/^invalid/);
    const keep = (key: string, body = "{}") => said(t.mutation(i.runs.keepWords, { uuid: run.uuid, by: { lease: "l1" }, key, body }));
    // Only the languages a report is written in, and as many bytes as fit, whatever the alphabet.
    for (const key of ["language:xx", "checks:klingon", "language:"]) expect(await keep(key)).toMatch(/^invalid/);
    expect(await keep("language:th", "ก".repeat(300_001))).toMatch(/^invalid/);
    for (const { id } of languages) expect([id, await keep(`language:${id}`), await keep(`checks:${id}`)]).toEqual([id, "ok", "ok"]);
    expect(await keep("language:th", "ก".repeat(300_000))).toBe("ok");
  });
});
