// What /v1/messages promises whoever calls it. The runner's address and Convex's both have to keep it, so both run these (messages.test.ts here and in the runner).
// Claude is a stand-in that each place provides.
import type { Request, Usage } from "@climbos/engine";
import { expect } from "vitest";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
/** What the stand-in answers next, to everything it is asked. */
export type Answer = { status?: number; type?: string; body: string };
export type Place = {
  post(headers: Record<string, string>, body: string): Promise<Response>;
  /** Headers of a person who may use the team's credit, and of a test that is being played. */
  person: Record<string, string>; test: Record<string, string>;
  claude(answer: Answer): void;
  /** The bodies Claude got. */
  asked(): Any[];
  /** What was set aside, in micro-dollars of Claude's price, and what was charged for in the end, call by call. */
  held(): Promise<number[]>; used(): Promise<(Usage | null)[]>;
  /** Takes all credit away. */
  poor(): Promise<void>;
};

const line = (v: Any) => `event: ${v.type}\ndata: ${JSON.stringify(v)}\n\n`;
const START = { type: "message_start", message: { model: "claude-opus-5-6", usage: { input_tokens: 1000, output_tokens: 1, cache_read_input_tokens: 200 } } };
const text = (t: string) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } });
const all = (stop = "end_turn") => [START, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, text("It’s "), text("a shop"), { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 40 } }, { type: "message_stop" }];
export const sse = (events: Any[]): Answer => ({ type: "text/event-stream", body: events.map(line).join("") });
export const answer = sse(all());
const no = (status: number, type: string, message: string): Answer => ({ status, type: "application/json", body: JSON.stringify({ type: "error", error: { type, message } }) });

export const request: Request = { model: "claude-opus-5-6", system: [{ type: "text", text: "You are a visitor." }], messages: [{ role: "user", content: [{ type: "text", text: "What is this? “A shop”, she’d say." }] }], tools: [], schema: { type: "object", properties: {} } as never, effort: "low", maxTokens: 2000, job: "visitors" };
const events = async (r: Response) => (await r.text()).split("\n\n").filter(Boolean).map((e) => { const [head, data] = e.split("\n"); const v = JSON.parse(data!.slice(6)) as Any; expect([head, data!.slice(0, 6)]).toEqual([`event: ${v.type}`, "data: "]); return v; });
const refused = async (r: Response) => [r.status, ((await r.json()) as Any).error];

export const cases: [string, (p: Place) => Promise<void>][] = [
  ["passes an answer on piece by piece and ends with what it cost", async (p) => {
    p.claude(answer);
    const r = await p.post(p.person, JSON.stringify(request)), got = await events(r);
    expect([r.status, r.headers.get("content-type"), r.headers.get("cache-control")]).toEqual([200, "text/event-stream", "no-store"]);
    expect(got.slice(0, -1)).toEqual(all());
    expect(got.at(-1)).toEqual({ type: "climbos_charge", charged: expect.any(Number), total: expect.any(Number) });
    expect(got.at(-1)!.charged).toBeGreaterThan(0);
    expect(await p.used()).toEqual([{ input: 1000, output: 40, cacheRead: 200, cacheWrite: 0 }]);
    expect(p.asked()[0]).toMatchObject({ model: request.model, messages: request.messages, system: request.system, max_tokens: 2000, stream: true, cache_control: { type: "ephemeral" } });
  }],
  ["takes a test's lease like a person's token", async (p) => {
    p.claude(answer);
    expect((await events(await p.post(p.test, JSON.stringify(request)))).at(-1)!.type).toBe("climbos_charge");
    const other = await p.post({ ...p.test, authorization: "Bearer someone-else" }, JSON.stringify(request));
    expect([other.status, ((await other.json()) as Any).error.code]).toEqual([503, "lost_lease"]);
    expect(p.asked()).toHaveLength(1);
  }],
  ["passes on that Claude declined, which costs what it read", async (p) => {
    p.claude(sse(all("refusal")));
    const got = await events(await p.post(p.person, JSON.stringify(request)));
    expect([got.at(-3)!.delta.stop_reason, got.at(-1)!.type]).toEqual(["refusal", "climbos_charge"]);
    expect(await p.used()).toHaveLength(1);
  }],
  ["says it when Claude can't read a request, and charges nothing", async (p) => {
    p.claude(no(400, "invalid_request_error", "messages: bad"));
    expect(await refused(await p.post(p.person, JSON.stringify(request)))).toEqual([503, { code: "claude", message: "Claude couldn’t read the request." }]);
    expect(await p.used()).toEqual([null]);
  }],
  ["says it when Claude takes no key, without naming anybody's", async (p) => {
    p.claude(no(401, "authentication_error", "invalid x-api-key sk-ant-123"));
    expect(await refused(await p.post(p.person, JSON.stringify(request)))).toEqual([503, { code: "claude_down", message: "climbOS can’t reach Claude right now. Try again in a few minutes." }]);
  }],
  ["ends an answer that broke off with an error, and charges what came of it", async (p) => {
    p.claude(sse(all().slice(0, 4)));
    const r = await p.post(p.person, JSON.stringify(request)), got = await events(r);
    expect(r.status).toBe(200);
    expect(got.at(-1)).toEqual({ type: "climbos_error", code: "claude_busy", message: "climbOS can’t reach Claude right now. Try again in a few minutes." });
    expect(got.map((e) => e.type)).not.toContain("climbos_charge");
    expect(await p.used()).toEqual([{ input: 1000, output: expect.any(Number), cacheRead: 200, cacheWrite: 0 }]);
  }],
  ["asks nobody when the team has no credit", async (p) => {
    p.claude(answer);
    await p.poor();
    expect(await refused(await p.post(p.person, JSON.stringify(request)))).toEqual([402, { code: "credit", message: "The team doesn’t have enough credits left." }]);
    expect(p.asked()).toEqual([]);
  }],
  ["wants somebody who pays", async (p) => {
    const { authorization, ...nobody } = p.person;
    for (const headers of [{}, nobody, { authorization: authorization! }, { authorization: "Basic x", "x-climbos-team": "team" }]) expect(await refused(await p.post(headers, JSON.stringify(request)))).toEqual([401, { code: "signed_out", message: "Sign in to climbOS first." }]);
    expect(p.asked()).toEqual([]);
  }],
  ["is no general way to use Claude", async (p) => {
    const unread = [400, { code: "invalid", message: "That request can’t be read." }];
    for (const change of [{ schema: null }, { messages: [] }, { messages: "hi" }, { system: "x" }, { effort: "max" }, { maxTokens: 0 }, { maxTokens: 96_001 }, { maxTokens: 1.5 }, { model: 7 }, { search: { most: 1 } }]) expect([change, await refused(await p.post(p.person, JSON.stringify({ ...request, ...change })))]).toEqual([change, unread]);
    for (const raw of ["{", "null", "7", ""]) expect([raw, await refused(await p.post(p.person, raw))]).toEqual([raw, unread]);
    // A test may search, with a plain question and nothing else.
    for (const change of [{ search: { most: 50 } }, { search: { most: 3, country: "Germany" } }, { search: "yes" }, { system: [] , search: { most: 3 } }]) expect([change, await refused(await p.post(p.test, JSON.stringify({ ...request, ...change })))]).toEqual([change, unread]);
    expect(p.asked()).toEqual([]);
    expect(await refused(await p.post(p.person, JSON.stringify({ ...request, model: "gpt" })))).toEqual([503, { code: "claude", message: "That model isn’t available." }]);
  }],
  ["lets a test search the web", async (p) => {
    p.claude(answer);
    await (await p.post(p.test, JSON.stringify({ ...request, system: [], schema: null, search: { most: 3, country: "GB" } }))).text();
    expect(p.asked()[0]!.tools).toEqual([{ type: "web_search_20250305", name: "web_search", max_uses: 3, user_location: { type: "approximate", country: "GB" } }]);
  }],
  ["leaves the marks of a request that says itself what to keep", async (p) => {
    p.claude(answer);
    await (await p.post(p.person, JSON.stringify({ ...request, marked: true }))).text();
    await (await p.post(p.person, JSON.stringify({ ...request, marked: "yes" }))).text();
    expect(p.asked().map((b) => "cache_control" in b)).toEqual([false, true]);
  }],
  ["sets less aside for what a test says Claude holds, takes nobody else's word for it, and never tells Claude", async (p) => {
    // The first call puts nearly all it sends into Claude's cache. Without that a Mac's word that Claude holds it counts for little, see `believed` in credits.ts.
    p.claude(sse([{ ...START, message: { ...START.message, usage: { input_tokens: 20, output_tokens: 1, cache_creation_input_tokens: 980 } } }, ...all().slice(1)]));
    const long = { ...request, messages: [{ role: "user", content: [{ type: "text", text: "word ".repeat(40_000) }] }], marked: true }, shared = { letters: 190_000, pictures: 0, until: Date.now() + 60_000 };
    for (const [who, o] of [[p.test, {}], [p.test, { shared }], [p.test, { shared: { letters: "all", pictures: null } }], [p.person, {}], [p.person, { shared }]] as const) await (await p.post(who, JSON.stringify({ ...long, ...o }))).text();
    const [whole, less, odd, person, asserted] = await p.held();
    expect(less!).toBeLessThan(whole! / 3);
    expect(odd).toBe(whole);
    expect(asserted).toBe(person);
    expect(JSON.stringify(p.asked())).not.toMatch(/shared|190000/);
  }],
];
