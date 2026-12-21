// Chat-app jobs: the same requests as on the API path, answered one at a time, checked with the same schemas.
import { describe, expect, test } from "vitest";
import { chatTools, jobQuestion, replay, replyFor, requestKey, WrongAnswer, type Answers, type Brain, type Request } from "../src/index.ts";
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
