// Each test in a process of its own: what it borrows of the machine, and what is left when it ends, hangs, dies or is asked to stop. The cloud, Claude and the website are stand-ins, and the processes and their browsers are real.
import { execFileSync, fork, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newRun, personas, type Run } from "@climbos/engine";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { cloud } from "@climbos/cloud/client";
import type { FromTest, ToTest, Want } from "../src/apart.ts";
import { doors, turns } from "../src/doors.ts";
import { newKey } from "../src/sign.ts";
import { certificateIn, secure, type Asked } from "./secure.ts";
import { act, fakeClaude, server, site } from "./site.ts";

const errors = vi.hoisted(() => ({ reportError: vi.fn(), startErrors: () => false }));
vi.mock("@climbos/errors/node", () => errors);
const { Lender } = await import("../src/apart.ts"), { Crew, endLeft, start } = await import("../src/crew.ts");

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Stored = { /** The team's key for its website. */ pass?: unknown; uuid: string; lease: string; body: string; status: string; visits: Map<string, string>; broke: number; back: boolean[] };
let web: Awaited<ReturnType<typeof server>>, ai: typeof web, hub: typeof web, tests: Stored[] = [], asked: [string, Any][] = [], slow = 0, slowClaim = 0;
const files = '{"storageId":"f1"}', people = personas.filter((p) => p.need === "none");
const uuidOf = (n: number) => `0D9F2C4E-1111-4222-8333-00000000000${n}`;
/** A test in line, of one visitor. */
function queue(n: number, url = `${web.base}/`, pass?: unknown) {
  const model = "claude-opus-5-5", run = newRun(uuidOf(n), { url, mode: "blind", task: "", devices: "desktop", personas: people.slice(0, 1), signedIn: false, spendLimit: 5, visitorModel: model, reportModel: model, parallelVisitors: 1 } as never);
  tests.push({ pass, uuid: run.id, lease: "", body: JSON.stringify({ ...run, visits: [] }), status: "queued", visits: new Map(), broke: 0, back: [] });
}
const mine = (a: Any) => { const t = tests.find((x) => x.lease && x.lease === (a.lease ?? a.by?.lease)); if (!t) throw Object.assign(new Error("Another runner has this test."), { code: "lost_lease" }); return t; };
const table: Record<string, (a: Any) => unknown> = {
  "runs.claim": () => { const t = tests.find((x) => x.status === "queued"); if (!t) return null; Object.assign(t, { status: "running", lease: `lease-${t.uuid.at(-1)}-${asked.length}` }); return { lease: t.lease, uuid: t.uuid, body: t.body, visits: [...t.visits].map(([visit, body]) => ({ visit, body })), command: null, previous: null, leanings: [], pass: t.pass ?? null, signIn: JSON.stringify({ cookies: [{ name: "kept", value: "private-cookie", domain: "elsewhere.example", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" }], origins: [] }) }; },
  "runs.beat": (a) => { mine(a); return { command: null, limit: 1e7, charged: 0 }; },
  "runs.save": (a) => { const t = mine(a); if (a.body) t.body = a.body; if (a.status) t.status = a.status; for (const v of a.visits) t.visits.set(v.visit, v.body); return { updatedAt: 0, deleted: false }; },
  "runs.letGo": (a) => { const t = mine(a); Object.assign(t, { status: a.paused ? "paused" : "waiting", lease: "" }); t.back.push(a.paused); return null; },
  "runs.broke": (a) => { const t = mine(a); Object.assign(t, { status: "failed", lease: "" }); t.broke++; return null; },
  "runs.uploadUrl": () => `${hub.base}/put`, "runs.addImage": () => null, "problems.known": () => [],
  "credits.reserve": () => ({ ok: true, key: null }), "credits.settle": () => ({ charged: 1, total: 1 }),
};
const script = [act("click", "Pricing then", { x: 80, y: 35, target: "Pricing" }), act("leave", "Done here", { leave_reason: "satisfied" })];
beforeAll(async () => {
  web = await server(site);
  const claude = fakeClaude({ script });
  ai = await server((r) => ({ ...claude(r), wait: slow }));
  hub = await server((r) => {
    if (r.path === "/put") return { type: "application/json", body: files };
    if (r.headers.authorization !== "Bearer runner-secret") return { status: 401, type: "application/json", body: '{"error":{"code":"forbidden","message":"No."}}' };
    const { fn, args } = JSON.parse(r.body) as { fn: string; args: Any };
    asked.push([fn, args]);
    try { return { type: "application/json", body: JSON.stringify({ value: table[fn]!(args) ?? null }), wait: fn === "runs.claim" ? slowClaim : 0 }; } catch (e) { return { status: 400, type: "application/json", body: JSON.stringify({ error: { code: (e as Any).code ?? "server", message: (e as Error).message } }) }; }
  });
  Object.assign(process.env, { CLOUD_URL: hub.base, RUNNER_SECRET: "runner-secret", RENDER_SECRET: "only-the-web-servers", ANTHROPIC_API_KEY: "good-key", ANTHROPIC_BASE_URL: ai.base });
});
afterAll(() => { for (const s of [web, ai, hub]) s.close(); for (const k of ["CLOUD_URL", "RUNNER_SECRET", "RENDER_SECRET", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"]) delete process.env[k]; });
const children: ChildProcess[] = [];
beforeEach(() => { tests = []; asked = []; slow = 0; slowClaim = 0; errors.reportError.mockClear(); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { for (const c of children.splice(0)) c.kill("SIGKILL"); vi.restoreAllMocks(); });
const keep = (c: ChildProcess) => { children.push(c); return c; };
const crew = (o: Any = {}) => new Crew({ cloud: cloud("runner", hub.base, "runner-secret"), reach: { allowPrivate: true }, atOnce: 2, parallel: 1, handOver: 3000, start: (mark: string) => keep(start(mark, ["--import", "tsx"])), ...o });
const until = async (ok: () => boolean, seconds = 90) => { for (const end = Date.now() + seconds * 1000; !ok();) { if (Date.now() > end) throw new Error("Waited too long"); await new Promise((go) => setTimeout(go, 50)); } };
const calls = (fn: string) => asked.filter(([f]) => f === fn).length;
/** Every process a program started and theirs, by what is on their command line. */
const under = (pid: number) => {
  const all = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { maxBuffer: 50_000_000 }).toString().split("\n").map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m) => m !== null).map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3]! }));
  const found = all.filter((p) => p.pid === pid);
  for (const p of found) found.push(...all.filter((x) => x.ppid === p.pid));
  return found;
};
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe("a test in a process of its own", () => {
  test("two play side by side to their end, and nothing private stands where another program could read it", async () => {
    queue(1); queue(2);
    const c = crew();
    expect([await c.look(), c.busy]).toEqual([2, 2]);
    await until(() => children.every((x) => under(x.pid!).some((p) => /webkit/i.test(p.command))));
    for (const x of children) for (const p of under(x.pid!)) expect(p.command).not.toMatch(/secret|good-key|private-cookie|0D9F2C4E/);
    await until(() => c.busy === 0); await c.idle();
    expect(tests.map((t) => [t.status, t.broke, (JSON.parse(t.body) as Run).analysis?.headline])).toEqual([["finished", 0, "Learn more does nothing"], ["finished", 0, "Learn more does nothing"]]);
    expect([new Set(children.map((x) => x.pid)).size, doors.inside, errors.reportError.mock.calls.length]).toEqual([2, 0, 0]);
    // Each ended by itself, with nothing wrong.
    expect(children.map((x) => [x.exitCode, x.signalCode])).toEqual([[0, null], [0, null]]);
  });
  test("its visits are signed there, and carry the team’s key to its own website, and no browser is ever given either", async () => {
    const folder = mkdtempSync(join(tmpdir(), "climbos-crew-")), signs = newKey(), shop = await secure((r) => site(r as never)), key = { "x-climbos-access": "b25seS1mb3I" }, has = (r: Asked) => r.headers["x-climbos-access"] === key["x-climbos-access"];
    Object.assign(process.env, { NODE_EXTRA_CA_CERTS: certificateIn(folder), WEB_BOT_AUTH_KEY: signs });
    try {
      for (const pass of [{ host: shop.host, headers: key }, undefined]) {
        tests = []; shop.seen.length = 0; queue(1, `${shop.base}/`, pass);
        const c = crew(); await c.look();
        const child = children.at(-1)!;
        await until(() => under(child.pid!).some((p) => /webkit/i.test(p.command)));
        // Everything of every process it started, with what stands in their environments.
        const started = under(child.pid!), environments = execFileSync("ps", ["eww", "-p", started.map((p) => p.pid).join(",")], { maxBuffer: 50_000_000 }).toString();
        expect(environments).toContain("CLIMBOS_TEST="); expect(environments).not.toContain(signs); expect(environments).not.toContain("WEB_BOT_AUTH_KEY"); expect(environments).not.toContain(key["x-climbos-access"]);
        // Nor does anything else that is secret, this process itself included.
        expect(environments).not.toMatch(/(RUNNER_SECRET|ANTHROPIC_API_KEY)=/);
        await until(() => c.busy === 0); await c.idle();
        expect([tests[0]!.status, tests[0]!.visits.size]).toEqual(["finished", 1]);
        // The visitor pressed a link, so these are more than the checks before the visit.
        expect(shop.to("/pricing").length).toBeGreaterThan(1);
        if (pass) expect(shop.seen.filter((r) => !has(r)).map((r) => r.path)).toEqual([]); else expect(shop.seen.filter((r) => !r.headers["signature-agent"]?.includes("https://climbos.app") || !r.headers.signature).map((r) => r.path)).toEqual([]);
        expect(shop.seen.some((r) => pass ? "signature" in r.headers : has(r))).toBe(false);
      }
    } finally { shop.close(); delete process.env.NODE_EXTRA_CA_CERTS; delete process.env.WEB_BOT_AUTH_KEY; rmSync(folder, { recursive: true }); }
  });
  test("one that is killed ends its own test alone: told once, with its browsers gone and its place free", async () => {
    queue(1); queue(2); slow = 1500;
    const c = crew();
    await c.look();
    await until(() => doors.inside === 2);
    const [first] = children, with1 = under(first!.pid!).map((p) => p.pid);
    expect(with1.length).toBeGreaterThan(1);
    first!.kill("SIGKILL");
    await until(() => c.busy === 1);
    expect(doors.inside).toBe(1);
    await until(() => !with1.some(alive), 15);
    await until(() => c.busy === 0); await c.idle();
    expect(tests.map((t) => [t.status, t.broke])).toEqual([["failed", 1], ["finished", 0]]);
    expect(errors.reportError.mock.calls.map(([e, tags]) => [(e as Error).message, tags])).toEqual([["A test’s process ended before its test did: SIGKILL.", { run: uuidOf(1) }]]);
    expect(doors.inside).toBe(0);
  });
  test("when the machine is switched off, tests are given back by their own process, and none counts as broken", async () => {
    queue(1); slow = 1500;
    const c = crew();
    await c.look();
    await until(() => doors.inside === 1);
    queue(2); await c.look(); // hardly started
    await c.stop();
    expect(c.busy).toBe(0);
    expect(tests.map((t) => [t.status, t.broke, t.back])).toEqual([["waiting", 0, [false]], ["waiting", 0, [false]]]);
    expect([calls("runs.letGo"), calls("runs.broke"), doors.inside, errors.reportError.mock.calls.length]).toEqual([2, 0, 0, 0]);
    expect([await c.look(), children.every((x) => x.exitCode !== null || x.signalCode !== null)]).toEqual([0, true]);
  });
  test("a test whose answer is on its way when the machine is switched off goes straight back, in one process too", async () => {
    const { Worker } = await import("../src/worker.ts"), c = cloud("runner", hub.base, "runner-secret");
    for (const player of [crew(), new Worker({ cloud: c, proxy: {} as never, atOnce: 2, parallel: 1, handOver: 3000 })]) {
      tests = []; asked = []; queue(1); slowClaim = 400;
      const looked = player.look();
      await until(() => calls("runs.claim") === 1);
      // The process ends right after this, so by then the test must be back.
      await player.stop();
      expect([tests[0]!.status, tests[0]!.back, tests[0]!.lease]).toEqual(["waiting", [false], ""]);
      expect([await looked, player.busy, calls("runs.claim"), calls("runs.save"), children.length]).toEqual([0, 0, 1, 0, 0]);
    }
  });
  test("one that can’t start leaves its test untouched, for the cloud to give out again", async () => {
    queue(1);
    const c = crew({ start: () => keep(fork("no-such-file.mjs", { execArgv: [], stdio: "ignore" } as never)) });
    await c.look(); await c.idle();
    expect([tests[0]!.status, tests[0]!.broke, calls("runs.letGo"), c.busy]).toEqual(["running", 0, 0, 0]);
    expect((errors.reportError.mock.calls[0]![0] as Error).message).toBe("A test’s process couldn’t start: code 1.");
  });
  test("one that hangs is ended after a while", async () => {
    queue(1);
    const folder = mkdtempSync(join(tmpdir(), "climbos-crew-")), file = join(folder, "stuck.mjs");
    writeFileSync(file, 'process.on("message", () => { for (;;); }); process.send({ ready: true });');
    const c = crew({ looks: 50, start: () => keep(fork(file, { execArgv: [] })) });
    await c.look(); await c.idle();
    expect([tests[0]!.broke, errors.reportError.mock.calls.length]).toEqual([1, 1]);
    rmSync(folder, { recursive: true });
  });
  test("a process that loses its runner gives its test back and ends", async () => {
    queue(1); slow = 1500;
    const [, given] = [null, table["runs.claim"]!({}) as Any], child = keep(start("alone", ["--import", "tsx"]));
    child.on("message", (m: FromTest) => { if ("ready" in m) child.send({ play: { test: given, parallel: 1, handOver: 3000, reach: { allowPrivate: true } } }); else if ("ask" in m) child.send({ got: m.ask, how: "yes" }); });
    await until(() => tests[0]!.body.includes('"site"'));
    child.disconnect();
    await until(() => child.exitCode !== null, 30);
    expect([tests[0]!.status, tests[0]!.back, child.exitCode]).toEqual(["waiting", [false], 0]);
  });
});

describe("what a test borrows of the machine", () => {
  const lender = () => { const said: ToTest[] = []; return { said, l: new Lender((m) => said.push(m)) }; }, soon = () => new Promise((go) => setTimeout(go, 20));
  const ask = (l: InstanceType<typeof Lender>, id: number, want: Want) => l.hear({ ask: id, want });
  test("a place in the line for memory is one of the machine’s, and comes back once", async () => {
    const { said, l } = lender();
    ask(l, 1, { of: "door" }); await soon();
    expect([said, doors.inside]).toEqual([[{ got: 1, how: "yes" }], 1]);
    l.hear({ drawn: 1 }); l.hear({ back: 1 }); l.hear({ back: 1 }); l.end();
    expect(doors.inside).toBe(0);
  });
  test("two tests never have the same website, picture work or video at once, and one that dies makes way", async () => {
    for (const want of [{ of: "turn", host: "shop.example", most: 60_000 }, { of: "alone", what: "videos" }, { of: "alone", what: "pictures" }, { of: "seat", size: 90_000_000 }] as Want[]) {
      const a = lender(), b = lender();
      ask(a.l, 1, want); await soon(); ask(b.l, 7, want); await soon();
      expect([a.said, b.said]).toEqual([[{ got: 1, how: "yes" }], []]);
      a.l.end(); await soon();
      expect(b.said).toEqual([{ got: 7, how: "yes" }]);
      b.l.end();
    }
  });
  test("one that dies in line is out of it, and one whose turn comes as it dies gives it back", async () => {
    const free = (await turns.take("shop.example", 1000))!, { l } = lender();
    ask(l, 1, { of: "turn", host: "shop.example", most: 60_000 }); await soon();
    free(); l.end(); await soon(); // granted, and gone before it was told
    const next = await turns.take("shop.example", 50);
    expect(next).not.toBeNull(); next!();
  });
  test("a turn that doesn’t come in time is said to be late", async () => {
    const free = (await turns.take("shop.example", 1000))!, { said, l } = lender();
    ask(l, 1, { of: "turn", host: "shop.example", most: 10 }); await soon();
    expect(said).toEqual([{ got: 1, how: "late" }]); free(); l.end();
  });
});

test("what a dead test left running is found by its mark and ended, and nothing else is", async () => {
  const proc = mkdtempSync(join(tmpdir(), "climbos-proc-")), [left, other] = [spawn("sleep", ["60"]), spawn("sleep", ["60"])];
  for (const [p, mark] of [[left, "m1"], [other, "m11"]] as const) { mkdirSync(join(proc, String(p.pid))); writeFileSync(join(proc, String(p.pid), "environ"), `PATH=/bin\0CLIMBOS_TEST=${mark}\0HOME=/`); }
  mkdirSync(join(proc, "self"));
  await endLeft("m1", proc);
  await until(() => left.signalCode !== null, 5);
  expect([left.signalCode, other.exitCode, other.signalCode]).toEqual(["SIGKILL", null, null]);
  other.kill(); rmSync(proc, { recursive: true });
  await endLeft("m1", "/no/such/folder");
});
