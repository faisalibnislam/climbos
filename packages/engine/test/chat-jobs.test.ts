// Chat-app jobs: the same requests as on the API path, answered one at a time, checked with the same schemas.
import { describe, expect, test } from "vitest";
import { chatTools, jobMore, jobPart, jobParts, jobQuestion, replay, replyFor, requestKey, WrongAnswer, type Answers, type Brain, type Request } from "../src/index.ts";
import type { Schema } from "../src/schema.ts";

const schema = { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false } as unknown as Schema;
const ask = (q: string): Request => ({ model: "claude-haiku-5-5", system: [{ type: "text", text: "You are Mia, 34." }], messages: [{ role: "user", content: q }], tools: [], schema, effort: "low", maxTokens: 500 });
const askBoth = async (brain: Brain, signal: AbortSignal) => {
  const [a, b] = await Promise.all([brain.send(ask("Why did you leave?"), signal), brain.send(ask("Would you come back?"), signal)]);
  return [a, b].map((r) => JSON.parse(String(r.content[0]!.text)).answer as string);
};

describe("replay", () => {
  test("stops at the first request without an answer, then finishes once every answer is in", async () => {
    const answers: Answers = {};
    const first = await replay(answers, askBoth);
    expect(first).toMatchObject({ done: false, request: { messages: [{ content: "Why did you leave?" }] } });
    if (first.done) return;
    answers[first.key] = replyFor(first.request, { answer: "Too slow." });
    const second = await replay(answers, askBoth);
    expect(second).toMatchObject({ done: false, request: { messages: [{ content: "Would you come back?" }] } });
    if (second.done) return;
    answers[second.key] = replyFor(second.request, '{"answer":"Maybe."}');
    expect(await replay(answers, askBoth)).toEqual({ done: true, value: ["Too slow.", "Maybe."] });
  });
  test("never calls anything but the stored answers", async () => {
    let asked = 0;
    const r = await replay({}, async (brain, signal) => { asked++; return await brain.send(ask("Hi"), signal); });
    expect(r.done).toBe(false);
    expect(asked).toBe(1);
  });
  test("a prompt with a little chance in it still finds its answer at the same turn", async () => {
    let n = 0;
    const work = async (brain: Brain, signal: AbortSignal) => JSON.parse(String((await brain.send(ask(`Write people, spread ${n++}`), signal)).content[0]!.text)).answer as string;
    const answers: Answers = {}, first = await replay(answers, work);
    if (first.done) throw new Error("should wait");
    answers[first.key] = replyFor(first.request, { answer: "Ten people" });
    expect(await replay(answers, work)).toEqual({ done: true, value: "Ten people" });
  });
  test("exact: an answer never counts for another request, even one of the same shape at the same turn", async () => {
    const one = replyFor(ask("A critic of prices"), { answer: "Too dear" }), answers: Answers = { [requestKey(ask("A critic of prices"))]: one }, other = async (brain: Brain, signal: AbortSignal) => (await brain.send(ask("A critic of words"), signal)).content;
    expect((await replay(answers, other)).done).toBe(true); // the loose way, for prompts with a little chance in them
    expect(await replay(answers, other, { exact: true })).toMatchObject({ done: false, key: requestKey(ask("A critic of words")) });
    // Several asked at once with one shape, and answered in any order.
    const all = async (brain: Brain, signal: AbortSignal) => (await Promise.all(["A", "B", "C"].map((x) => brain.send(ask(x), signal)))).map((r) => (JSON.parse(String(r.content[0]!.text)) as { answer: string }).answer), had: Answers = {};
    for (const x of ["C", "A"]) had[requestKey(ask(x))] = replyFor(ask(x), { answer: `about ${x}` });
    expect(await replay(had, all, { exact: true })).toMatchObject({ done: false, key: requestKey(ask("B")) });
    had[requestKey(ask("B"))] = replyFor(ask("B"), { answer: "about B" }); expect(await replay(had, all, { exact: true })).toEqual({ done: true, value: ["about A", "about B", "about C"] });
  });
  test("a request is known by what it says", () => {
    expect(requestKey(ask("A"))).toBe(requestKey(ask("A")));
    expect(requestKey(ask("A"))).not.toBe(requestKey(ask("B")));
  });
});

describe("questions and answers", () => {
  test("the question carries the whole prompt and the schema", () => {
    const q = jobQuestion({ ...ask("Why did you leave?"), messages: [{ role: "user", content: "Hello" }, { role: "assistant", content: '{"answer":"Hi"}' }, { role: "user", content: [{ type: "text", text: "Why did you leave?" }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } }] }] });
    expect(q.text).toContain("You are Mia, 34.");
    expect(q.text).toContain("THE CONVERSATION SO FAR");
    expect(q.text).toContain("Why did you leave?");
    expect(q.text).toContain(JSON.stringify(schema));
    expect(q.images).toEqual(["AAAA"]);
  });
  test("a long question comes in parts that a chat app takes whole, and nothing of it is lost", () => {
    const voices = Array.from({ length: 1500 }, (_, n) => `VOICE ${n + 1}\nThe zip broke after ${n} days 🙂 と言いました`).join("\n\n"), q = jobQuestion(ask(voices)), parts = jobParts(q);
    expect(parts.length).toBeGreaterThan(2); expect(parts.map((p) => p.text).join("\n")).toBe(q.text);
    for (const p of parts) { expect(new TextEncoder().encode(p.text).length).toBeLessThanOrEqual(30_000); expect(p.text.isWellFormed()).toBe(true); }
    expect(parts.at(-1)!.text).toContain(JSON.stringify(schema));
    expect(jobParts(jobQuestion(ask("Hi")))).toHaveLength(1);
    // One line without an end is cut as well, between two whole letters.
    const line = jobParts({ text: "🙂".repeat(20_000), images: [] }); expect(line.length).toBeGreaterThan(2); expect(line.map((p) => p.text).join("")).toBe("🙂".repeat(20_000)); expect(line.every((p) => p.text.isWellFormed())).toBe(true);
  });
  test("pictures say in the words where they stand, and only a few come at once", () => {
    const image = (data: string) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } }), q = jobQuestion({ ...ask(""), messages: [{ role: "user", content: [{ type: "text", text: "Screen 1:" }, image("AAAA"), { type: "text", text: "Screen 2:" }, image("BBBB")] }] });
    expect(q.text.replace(/\s+/g, " ")).toContain("Screen 1: [Picture 1]"); expect(q.text.replace(/\s+/g, " ")).toMatch(/Screen 2: .*\[Picture 2\]/);
    const parts = jobParts({ text: "Look", images: Array.from({ length: 9 }, (_, n) => `${n}`) }); expect(parts.map((p) => p.images.length)).toEqual([4, 4, 1]); expect(parts.flatMap((p) => p.images).join("")).toBe("012345678"); expect(parts.map((p) => p.text)).toEqual(["Pictures 1 to 4.", "Pictures 5 to 8.", "Look"].slice(0, 2).concat("Picture 9.\n\nLook"));
  });
  test("asking for a part isn't an answer", () => {
    expect(jobPart({ part: 2 }, 3)).toBe(2); expect(jobPart('{"part":3}', 3)).toBe(3); expect(jobPart({ part: 4 }, 3)).toBeNull(); expect(jobPart({ part: 1 }, 1)).toBeNull(); expect(jobPart({ part: 2, answer: "x" }, 3)).toBeNull(); expect(jobPart({ answer: "x" }, 3)).toBeNull(); expect(jobPart(null, 3)).toBeNull();
  });
  test("a second try says only what is new to whoever just answered", () => {
    const first = ask("A very long text"), again: Request = { ...first, messages: [...first.messages, { role: "assistant", content: '{"answer":"x"}' }, { role: "user", content: "That answer can't be used: too short. Give the whole answer again." }] };
    const more = jobMore(again, first)!; expect(more).toContain("too short"); expect(more).toContain(JSON.stringify(schema)); expect(more).not.toContain("A very long text"); expect(more).toContain("next_job");
    expect(jobMore(ask("Another"), first)).toBeNull(); expect(jobMore(first, first)).toBeNull(); expect(jobMore({ ...again, system: [{ type: "text", text: "You are Bo." }] }, first)).toBeNull();
  });
  test("the next of several who look at the same material gets only their own part, and never without a way to all of it", () => {
    const image = { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } }, critic = (who: string, page = "The page's words"): Request => ({ ...ask(""), messages: [{ role: "user", content: [{ type: "text", text: page }, image, { type: "text", text: `You are ${who}` }] }] });
    const more = jobMore(critic("the brand critic"), critic("the copy critic"))!; expect(more).toContain("You are the brand critic"); expect(more).not.toContain("The page's words"); expect(more).toContain("same material"); expect(more).toContain("next_job"); expect(more).toContain(JSON.stringify(schema));
    // Also after somebody's second try, and with one's own second try.
    const again = (r: Request): Request => ({ ...r, messages: [...r.messages, { role: "assistant", content: "{}" }, { role: "user", content: "That answer can't be used: too short." }] });
    expect(jobMore(critic("the brand critic"), again(critic("the copy critic")))).toContain("You are the brand critic"); expect(jobMore(again(critic("the brand critic")), again(critic("the copy critic")))).toBeNull();
    // Other words, another question or new pictures are told whole.
    expect(jobMore(critic("the brand critic", "Another page"), critic("the copy critic"))).toBeNull(); expect(jobMore({ ...critic("x"), system: [{ type: "text", text: "Compare" }] }, critic("the copy critic"))).toBeNull();
    expect(jobMore({ ...critic("x"), messages: [{ role: "user", content: [{ type: "text", text: "The page's words" }, image, image] }] }, critic("the copy critic"))).toBeNull();
  });
  test("an answer that doesn't follow the schema is refused in words the chat app can act on", () => {
    expect(() => replyFor(ask("Why?"), { reason: "slow" })).toThrow(WrongAnswer);
    expect(() => replyFor(ask("Why?"), { answer: 3 })).toThrow(/answer/);
    expect(() => replyFor(ask("Why?"), [1])).toThrow(WrongAnswer);
  });
  test("tool replies, as the assistant needs them", () => {
    const tools = [{ name: "list_tests", description: "Lists tests", input_schema: { type: "object", properties: { limit: { type: "integer" } }, required: [], additionalProperties: false } }] as unknown as Schema[];
    const r: Request = { ...ask("What did I test?"), schema: null, tools };
    expect(jobQuestion(r).text).toContain('{"tool": "<name>"');
    expect(replyFor(r, { tool: "list_tests", input: { limit: 3 } })).toMatchObject({ stopReason: "tool_use", content: [{ type: "tool_use", name: "list_tests", input: { limit: 3 } }] });
    expect(replyFor(r, { text: "Three sites." })).toMatchObject({ stopReason: "end_turn", content: [{ type: "text", text: "Three sites." }] });
    expect(() => replyFor(r, { tool: "delete_everything" })).toThrow(/no tool called/);
    expect(() => replyFor(r, { tool: "list_tests", input: { limit: "three" } })).toThrow(WrongAnswer);
    expect(() => replyFor(r, {})).toThrow(/text/);
  });
  test("chat apps see next_job and submit_job, and up to 50 visitors per group", () => {
    expect(chatTools.map((t) => t.name)).toEqual(expect.arrayContaining(["start_test", "check_connection", "next_job", "submit_job"]));
    const start = chatTools.find((t) => t.name === "start_test")!.inputSchema as { properties: { visitors: { maximum: number }; visitor_sets: object } };
    expect(start.properties.visitors.maximum).toBe(50);
    expect(start.properties.visitor_sets).toBeTruthy();
  });
});
