// Convex's /v1/messages, with the real books and a stand-in for Claude: the same promises as the runner's address (messages-cases.ts), and that it really streams.
import { convexTest } from "convex-test";
import type { Usage } from "@climbos/engine";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { b64url, DAY, randomToken, seal, sha256 } from "../convex/lib";
import { SEALED_FOR } from "../convex/models";
import { charge, cost, DOLLAR } from "../convex/money";
import schema from "../convex/schema";
import { MOST_ASKED } from "../convex/sizes";
import { answer, cases, request, type Answer, type Place } from "./messages-cases";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const modules = import.meta.glob("../convex/**/*.ts"), wait = (ms: number) => new Promise((go) => setTimeout(go, ms));
let asked: Any[] = [], reply: (init: RequestInit) => Response | Promise<Response> = () => new Response("");
const whole = (a: Answer) => new Response(a.body, { status: a.status ?? 200, headers: { "content-type": a.type ?? "text/plain", "x-should-retry": "false" } });

beforeEach(() => {
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "" });
  asked = []; reply = () => whole(answer);
  vi.stubGlobal("fetch", async (to: unknown, init: RequestInit) => { expect(String(to)).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/messages/); asked.push(JSON.parse(String(init.body)) as Any); return await reply(init); });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function place() {
  const t = convexTest(schema, modules), now = Date.now(), token = randomToken(), hash = await sha256(token), key = { sealed: await seal("sk-ant-a-stand-in", SEALED_FOR), tail: "d-in", addedAt: now }, { post } = await import("../convex/credits");
  const { team } = await t.run(async (c) => {
    const user = await c.db.insert("users", { email: "ann@example.com", name: "Ann", staff: false, recovery: [], totp: "sealed", createdAt: now } as never) as Id<"users">;
    const team = await c.db.insert("teams", { name: "Ann", owner: user, balance: 0, held: 0, defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 4 }, createdAt: now, updatedAt: now });
    await c.db.insert("members", { team, user, role: "owner", joinedAt: now } as never);
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: now, seenAt: now, provedAt: now, expiresAt: now + 90 * DAY });
    await post(c, { team, ref: "grant", kind: "grant", amount: 50 * DOLLAR, note: "test" });
    await c.db.insert("runs", { team, by: user, uuid: "run1", body: "{}", host: "a.test", visitors: 1, source: "mac", place: "mac", status: "running", lease: "lease1", leaseUntil: now + DAY, done: 0, charged: 0, held: 0, limit: 50 * DOLLAR, attempts: 0, date: now, updatedAt: now } as never);
    await c.db.insert("settings", { key, by: user, updatedAt: now, monthLimit: 10_000 * DOLLAR });
    return { team, user };
  });
  const held: number[] = [], none: string[] = [];
  const p: Place = {
    person: { authorization: `Bearer ${token}`, "x-climbos-team": team }, test: { authorization: "Bearer lease1", "x-climbos-run": "run1" },
    post: (headers, body) => t.fetch("/v1/messages", { method: "POST", headers: { "content-type": "application/json", ...headers }, body }),
    claude: (a) => { reply = async () => { held.push((await t.run((c) => c.db.query("holds").collect())).at(-1)!.cost!); none.push(""); return whole(a); }; },
    asked: () => asked, held: async () => held,
    // A call that cost nothing leaves no line in the books, and no hold either.
    used: async () => {
      const { rows, holds } = await t.run(async (c) => ({ rows: await c.db.query("usage").collect(), holds: await c.db.query("holds").collect() }));
      expect(holds).toEqual([]);
      return [...rows.map(({ input, output, cacheRead, cacheWrite }): Usage => ({ input, output, cacheRead, cacheWrite })), ...none.slice(rows.length).map(() => null)];
    },
    poor: async () => { await t.run((c) => c.db.patch(team, { balance: 0 })); },
  };
  return { ...p, t, team };
}

describe("Convex's address for requests to Claude", () => {
  test.each(cases)("%s", async (_, check) => { await check(await place()); });

  test("the books charge what the answer cost, and name what the person did", async () => {
    const p = await place(), act = { id: "a1", label: "Asked a visitor a question", kind: "questions" };
    await (await p.post({ ...p.person, "x-climbos-act": encodeURIComponent(JSON.stringify(act)) }, JSON.stringify({ ...request, job: "questions" }))).text();
    const { team, usage } = await p.t.run(async (c) => ({ team: (await c.db.get(p.team))!, usage: await c.db.query("usage").collect() })), spent = cost("claude-opus-5-6", { input: 1000, output: 40, cacheRead: 200, cacheWrite: 0 });
    expect(usage).toMatchObject([{ act: "a1", label: act.label, kind: "questions", job: "questions", cost: spent, charge: charge(spent) }]);
    expect([team.balance, team.held]).toEqual([50 * DOLLAR - charge(spent), 0]);
  });

  test("the first words arrive while Claude is still writing", async () => {
    const p = await place(), parts = answer.body.split(/(?<=\n\n)/), bytes = new TextEncoder();
    let finish = () => {};
    const rest = new Promise<void>((go) => { finish = go; });
    reply = () => new Response(new ReadableStream({ async start(c) { await wait(150); for (const x of parts.slice(0, 3)) c.enqueue(bytes.encode(x)); await rest; for (const x of parts.slice(3)) c.enqueue(bytes.encode(x)); c.close(); } }), { headers: { "content-type": "text/event-stream" } });
    const began = Date.now(), r = await p.post(p.person, JSON.stringify(request)), reader = r.body!.getReader(), first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain("message_start");
    expect(Date.now() - began).toBeLessThan(2000);
    expect(await p.t.run((c) => c.db.query("holds").collect())).toHaveLength(1);
    finish();
    let words = first;
    for (let x = await reader.read(); !x.done; x = await reader.read()) words += new TextDecoder().decode(x.value);
    expect(words).toContain("climbos_charge");
  });

  // Convex says so on the request. The stream only hears of it where the two are one piece of work.
  test.each(["request", "stream"] as const)("when whoever asked has gone, Claude is stopped and what it wrote is paid (heard from the %s)", async (heard) => {
    const p = await place(), left = new AbortController(), parts = answer.body.split(/(?<=\n\n)/);
    let stopped = false;
    reply = (init) => new Response(new ReadableStream({
      start(c) { for (const x of parts.slice(0, 3)) c.enqueue(new TextEncoder().encode(x)); init.signal!.addEventListener("abort", () => { stopped = true; c.error(new DOMException("Aborted", "AbortError")); }); },
    }), { headers: { "content-type": "text/event-stream" } });
    const reader = (await p.t.fetch("/v1/messages", { method: "POST", headers: p.person, body: JSON.stringify(request), signal: left.signal })).body!.getReader();
    await reader.read();
    if (heard === "request") left.abort(); else await reader.cancel();
    for (let n = 0; n < 200 && !(await p.t.run((c) => c.db.query("usage").collect())).length; n++) await wait(5);
    expect(stopped).toBe(true);
    expect(await p.used()).toEqual([{ input: 1000, output: expect.any(Number), cacheRead: 200, cacheWrite: 0 }]);
  });

  test("whoever leaves before the first word stops it too, and nothing is charged", async () => {
    const p = await place(), left = new AbortController();
    reply = (init) => new Promise((_, no) => { init.signal!.addEventListener("abort", () => no(new DOMException("Aborted", "AbortError"))); setTimeout(() => left.abort(), 20); });
    await p.t.fetch("/v1/messages", { method: "POST", headers: p.person, body: JSON.stringify(request), signal: left.signal });
    expect(await p.t.run(async (c) => [await c.db.query("usage").collect(), await c.db.query("holds").collect(), (await c.db.get(p.team))!.held])).toEqual([[], [], 0]);
  });

  test("takes 16 MB and no more, said or not", async () => {
    const p = await place(), of = (n: number) => JSON.stringify({ ...request, messages: [{ role: "user", content: "a".repeat(n) }] }), large = [413, "too_large"];
    expect(MOST_ASKED).toBe(16_000_000);
    const code = async (r: Response) => [r.status, ((await r.json()) as Any).error.code];
    expect(await code(await p.post(p.person, of(MOST_ASKED)))).toEqual(large);
    expect(await code(await p.post({ ...p.person, "content-length": String(MOST_ASKED + 1) }, JSON.stringify(request)))).toEqual(large);
    expect(asked).toEqual([]);
    // Longer in bytes than in letters.
    expect(await code(await p.post(p.person, JSON.stringify({ ...request, messages: [{ role: "user", content: "’".repeat(MOST_ASKED / 2.5) }] })))).toEqual(large);
    // Pictures are what makes a request large. As words, so much would cost more than anyone has.
    const pictures = JSON.stringify({ ...request, messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "a".repeat(MOST_ASKED - 2000) } }] }] });
    expect((await p.post(p.person, pictures)).status).toBe(200);
    expect(asked).toHaveLength(1);
  });
});

test("doesn’t load the whole engine with every call to Convex's HTTP address", () => {
  // http.ts loads with each page's calls. With all of the engine, each of them took five times as long.
  const files = import.meta.glob(["../convex/messages.ts", "../host/{gate,send,calls}.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  expect(Object.keys(files)).toHaveLength(4);
  for (const [name, text] of Object.entries(files)) expect(text, name).not.toMatch(/^import (?!type ).*from "(?:@climbos\/engine"|\.\.?\/(?:host\/)?(?:here|hosted)")/m);
});
