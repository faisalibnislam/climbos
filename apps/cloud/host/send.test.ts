// What a request to Claude is held for, and what leaves for it. No real Claude: `fetch` is a stand-in that notes the body.
import type { Request } from "@climbos/engine";
import { afterEach, describe, expect, test, vi } from "vitest";
import { MODELS } from "../convex/money";
import { estimate, send, type Cloud, type Gateway } from "./send";

/** A request of this many letters: 8 of them are the words "user" and "text" around the text. */
const ask = (letters: number, o: Partial<Request> = {}): Request => ({ model: "claude-opus-5-6", system: [], messages: [{ role: "user", content: [{ type: "text", text: "a".repeat(letters - 8) }] }], tools: [], schema: null, effort: "low", maxTokens: 3000, ...o });
const picture = { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "abcd" } };

describe("the credit set aside", () => {
  test("is a request's text at full price when nothing is known to be held", () => {
    const { input, output } = MODELS["claude-opus-5-6"]!;
    expect(estimate(ask(400_000))).toBe(Math.ceil((400_000 / 2.5) * input * 1.25 + 3000 * output));
    // A test's own calls are held for 8,000 tokens of answer at most, anyone else's for all they may write.
    expect(estimate(ask(1000, { maxTokens: 20_000 }))).toBe(Math.ceil((1000 / 2.5) * input * 1.25 + 8000 * output));
    expect(estimate(ask(1000, { maxTokens: 20_000 }), false)).toBe(Math.ceil((1000 / 2.5) * input * 1.25 + 20_000 * output));
  });

  test("counts what Claude already holds at one and a half times the cache price", () => {
    const { input, output, cacheRead } = MODELS["claude-opus-5-6"]!, whole = estimate(ask(400_000)), known = estimate(ask(400_000, { shared: { letters: 390_000, pictures: 0 } }));
    expect(known).toBe(Math.ceil((10_000 / 2.5) * input * 1.25 + (390_000 / 2.5) * cacheRead * 1.5 + 3000 * output));
    expect(known).toBeLessThan(whole / 5);
  });

  test("counts pictures Claude already holds the same way", () => {
    const { input, output, cacheRead } = MODELS["claude-opus-5-6"]!, r = ask(8, { messages: [{ role: "user", content: [picture, picture, picture] as never }] });
    // "user", three times "image", and nothing of the pictures themselves.
    const letters = 4 + 3 * 5;
    expect(estimate(r)).toBe(Math.ceil((letters / 2.5 + 3 * 2500) * input * 1.25 + 3000 * output));
    expect(estimate({ ...r, shared: { letters: 0, pictures: 2 } })).toBe(Math.ceil((letters / 2.5 + 2500) * input * 1.25 + 2 * 2500 * cacheRead * 1.5 + 3000 * output));
  });

  test("counts a picture sent as a link like one sent whole, and not the letters of the link", () => {
    const link = { type: "image", source: { type: "url", url: `https://store.test/${"a".repeat(3000)}` } }, of = (...content: unknown[]) => ask(8, { messages: [{ role: "user", content: content as never }] });
    expect(estimate(of(link, link, link))).toBe(estimate(of(picture, picture, picture)));
    expect(estimate({ ...of(link, link, link), shared: { letters: 0, pictures: 2 } })).toBe(estimate({ ...of(picture, picture, picture), shared: { letters: 0, pictures: 2 } }));
    // Only a picture's link. Any other address is text that Claude reads.
    expect(estimate(of({ type: "text", text: "", url: "a".repeat(5000) }))).toBeGreaterThan(estimate(of({ type: "text", text: "" })));
  });

  test("never counts more as held than the request has, nor less than nothing", () => {
    const all = estimate(ask(1000, { shared: { letters: 1000, pictures: 0 } }));
    expect(estimate(ask(1000, { shared: { letters: 9_000_000, pictures: 50 } }))).toBe(all);
    expect(estimate(ask(1000, { shared: { letters: -5000, pictures: -3 } }))).toBe(estimate(ask(1000)));
  });

  test("still counts a long request to Haiku at its higher price, however much of it is held", () => {
    const { input, output, cacheRead, long } = MODELS["claude-haiku-5-5"]!;
    expect(estimate(ask(400_000, { model: "claude-haiku-5-5", shared: { letters: 390_000, pictures: 0 } }))).toBe(Math.ceil(long!.times * ((10_000 / 2.5) * input * 1.25 + (390_000 / 2.5) * cacheRead * 1.5 + 3000 * output)));
  });
});

describe("a request to Claude", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  test("never says what is held or what it is for", async () => {
    const bodies: Record<string, unknown>[] = [], calls: [string, Record<string, unknown>][] = [];
    const events = [
      { type: "message_start", message: { id: "m", type: "message", role: "assistant", content: [], model: "claude-opus-5-6", stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Yes" } }, { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } }, { type: "message_stop" },
    ];
    vi.stubGlobal("fetch", async (_: unknown, o: { body: string }) => { bodies.push(JSON.parse(o.body) as Record<string, unknown>); return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } }); });
    const cloud = (async (fn: string, args: Record<string, unknown>) => { calls.push([fn, args]); return fn === "credits.reserve" ? { ok: true, key: null, own: false } : { charged: 7, total: 7 }; }) as unknown as Cloud, g: Gateway = { cloud, key: "good-key", baseURL: "https://claude.test" };
    const r = ask(400_000, { job: "visitors", shared: { letters: 390_000, pictures: 0 } }), { reader, charge } = await send(g, r, { lease: "lease1" }, "run1", new AbortController().signal);
    expect([reader.reply.content, reader.usage.output, charge]).toEqual([[{ type: "text", text: "Yes" }], 3, { charged: 7, total: 7 }]);
    expect(bodies).toHaveLength(1);
    expect(Object.keys(bodies[0]!)).not.toEqual(expect.arrayContaining(["shared"]));
    expect(Object.keys(bodies[0]!)).not.toEqual(expect.arrayContaining(["job"]));
    expect(JSON.stringify(bodies[0])).not.toMatch(/shared|390000|"job"/);
    // The books hear of the job, and of the smaller hold.
    expect(calls.map(([fn]) => fn)).toEqual(["credits.reserve", "credits.settle"]);
    expect(calls[0]![1]).toMatchObject({ run: "run1", model: "claude-opus-5-6", job: "visitors", estimate: estimate(r) });
    expect(calls[0]![1].ref).toBe(calls[1]![1].ref);
    // And of what it would take if Claude held none of it, for a Mac whose word isn't enough.
    expect(calls[0]![1].reads).toMatchObject({ held: 390_000 / 2.5, whole: estimate({ ...r, shared: undefined }) });
    expect((calls[0]![1].reads as { input: number }).input).toBeGreaterThanOrEqual(400_000 / 2.5);
  });
});

test("nothing here needs Node, because a Convex action runs it too", () => {
  const files = import.meta.glob(["./*.ts", "!./*.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  expect(Object.keys(files)).toContain("./send.ts");
  for (const [name, text] of Object.entries(files)) expect([name, /["']node:|\bBuffer\b|\bprocess\.|\/node["']/.exec(text)?.[0]]).toEqual([name, undefined]);
});
