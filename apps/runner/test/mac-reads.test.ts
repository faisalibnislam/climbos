// What is met part by part, played by the Mac app's helper: by a chat app or by paid Claude, without a browser and without the runner. Claude, the chat app and the cloud are stand-ins.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { everyVisit, newRun, personas, readingBlocks, type Request, type Run, type Setup, type Subject, type Visit } from "@climbos/engine";
import { afterEach, describe, expect, test, vi } from "vitest";
import { launch } from "../src/browser.ts";
import { Helper, type Play, type Says, type ToolResult } from "../src/mac.ts";

vi.mock("@climbos/errors/node", () => ({ reportError: vi.fn(), startErrors: () => false, carryOn: () => {} }));
vi.mock("../src/browser.ts", async (whole) => ({ ...(await whole<object>()), launch: vi.fn(async () => { throw new Error("Nothing here needs a browser"); }) }));

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const open: http.Server[] = [];
afterEach(() => { for (const s of open.splice(0)) { s.closeAllConnections(); s.close(); } });
async function at(answer: (path: string, body: string, req: http.IncomingMessage) => { status?: number; type?: string; body: string }): Promise<string> {
  const s = http.createServer((req, res) => void (async () => { const parts: Buffer[] = []; for await (const p of req) parts.push(p as Buffer); const a = answer(req.url ?? "", Buffer.concat(parts).toString(), req); res.writeHead(a.status ?? 200, { "content-type": a.type ?? "application/json" }).end(a.body); })());
  open.push(s);
  await new Promise<void>((go) => s.listen(0, "127.0.0.1", go));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
/** The smallest answer a schema allows, with the ids a report needs. */
function least(s: Any, name = ""): unknown {
  if (name === "visitor") return "V01";
  if (s.enum) return s.enum[0];
  if (s.type === "object") return Object.fromEntries(Object.entries(s.properties as Any).map(([k, x]) => [k, least(x as Any, k)]));
  if (s.type === "array") return name === "visitors" || name === "understood" ? ["V01"] : [least(s.items as Any)];
  return s.type === "string" ? "Fine words" : s.type === "boolean" ? true : ["step", "same_as", "number"].includes(name) ? 0 : 3;
}
const story = { v: 1, unit: "words", length: 300, pieces: [1, 2, 3].map((n) => ({ title: `Chapter ${n}`, from: (n - 1) * 100, to: n * 100, text: `SECRET${n}. The lorry left the yard before anyone was awake.` })) };
const people = personas.filter((p) => p.need === "none").slice(0, 2);

/** The cloud, the website and both addresses for Claude, as a helper meets them. */
async function mac(subject: Subject, model: string, o: { heard?: (n: number) => object; quiet?: number; wait?: number } = {}) {
  const setup: Setup = { url: "https://scene.climbos.invalid/", mode: "blind", task: "", devices: "mixed", personas: people, signedIn: false, spendLimit: 5, visitorModel: model, reportModel: model, prepareModel: model, parallelVisitors: 4, subject } as Setup, run = newRun("0D9F2C4E-1111-4222-8333-00000000000A", setup);
  const db = { body: JSON.stringify({ ...run, visits: [] }), visits: new Map<string, string>(), status: "running", lease: "lease-1", asked: [] as string[], listened: 0, claude: [] as Request[], fly: 0 };
  const files = await at(() => ({ type: "application/octet-stream", body: JSON.stringify(story) }));
  const table: Record<string, (a: Any) => unknown> = {
    "runs.beat": () => ({ command: null, limit: 1e9, charged: 0 }), "runs.asset": () => `${files}/work`, "problems.known": () => [], "runs.picture": () => null,
    "runs.letGo": (a) => { db.status = a.paused ? "paused" : "queued"; },
    "runs.save": (a) => { if (a.body) db.body = a.body; if (a.status) db.status = a.status; for (const v of a.visits ?? []) db.visits.set(v.visit, v.body); return { updatedAt: 0, deleted: false }; },
    "listen.wanted": () => o.heard!(++db.listened),
  };
  const site = await at((path, body) => { expect(path).toBe("/api/lease"); const { fn, args } = JSON.parse(body) as { fn: string; args: Any }; db.asked.push(fn); expect(args.lease ?? args.by?.lease).toBe(db.lease); return { body: JSON.stringify({ value: table[fn]!(args) ?? null }) }; });
  const event = (v: Any) => `event: ${v.type}\ndata: ${JSON.stringify(v)}\n\n`;
  const cloud = await at((path, body, req) => {
    expect([path, req.headers.authorization, req.headers["x-climbos-run"]]).toEqual(["/v1/messages", `Bearer ${db.lease}`, run.id]);
    const r = JSON.parse(body) as Request, question = readingBlocks(r)?.question, tool = question?.includes("The visit is over.") ? "interview" : "act";
    db.claude.push(r);
    const input = question ? least((r.tools as Any[]).find((t) => t.name === tool)!.input_schema as Any) : null, text = JSON.stringify(input ?? least(r.schema as Any));
    return { type: "text/event-stream", body: [{ type: "message_start", message: { model: r.model, usage: { input_tokens: 10, output_tokens: 1 } } }, { type: "content_block_start", index: 0, content_block: input ? { type: "tool_use", id: "t", name: tool, input: {} } : { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: input ? { type: "input_json_delta", partial_json: text } : { type: "text_delta", text } }, { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: input ? "tool_use" : "end_turn" }, usage: { output_tokens: 10 } }, { type: "message_stop" }, { type: "climbos_charge", charged: 100 }].map(event).join("") };
  });
  const fly = await at(() => { db.fly++; return { status: 500, body: "{}" }; });
  const said: Says[] = [], helper = new Helper((s) => said.push(s), o.wait ?? 20_000, 100, o.quiet);
  const test = () => ({ uuid: run.id, lease: db.lease, host: "Salt Road", body: db.body, visits: [...db.visits].map(([visit, body]) => ({ visit, body })), command: null, previous: null, signIn: null, situations: null, ad: null, before: null, leanings: [], claude: cloud }) as unknown as Play["test"];
  const play = () => helper.tell({ do: "play", server: site, gateway: fly, test: test() });
  let id = 0;
  const tool = async (name: string, args: Any = {}, more: { from?: string; fresh?: boolean } = { from: "Claude Desktop" }) => { const mine = ++id; await helper.tell({ do: "chat", id: mine, tool: name, arguments: args, ...more }); const r = (said.find((s) => s.event === "answer" && s.id === mine) as Extract<Says, { event: "answer" }>).result as ToolResult; return { ...r, text: (r.content[0] as { text: string }).text }; };
  const run_ = () => ({ ...(JSON.parse(db.body) as Run), visits: everyVisit(setup, [...db.visits.values()].map((v) => JSON.parse(v) as Visit)) });
  return { db, helper, said, play, tool, run: run_ };
}
const until = async (ok: () => boolean) => { for (let n = 0; !ok(); n++) { if (n > 1500) throw new Error("Waited too long"); await new Promise((r) => setTimeout(r, 10)); } };
const work: Subject = { type: "story", title: "Salt Road", files: [{ asset: "a1", name: "material.json", mime: "application/vnd.climbos.material+json", size: 9 }], fields: { form: "novel" } } as Subject;
/** Answers a chat app's question with the least its form allows. The form is said once, so it is kept. */
function answering() {
  const forms = new Map<string, Any>();
  return (text: string) => {
    const question = Number(/question (\d+)/.exec(text.slice(text.lastIndexOf("This is question")))?.[1] ?? /question (\d+)/.exec(text)?.[1]), said = /follows this schema:\n(.+)$/s.exec(text)?.[1];
    if (said) forms.set(String(question), JSON.parse(said) as Any);
    return { question, answer: least(forms.get(said ? String(question) : /same form as question (\d+)/.exec(text)![1]!)!) };
  };
}

describe("a story on a Mac", () => {
  test("is read by paid Claude at the cloud's address, without a browser and without the runner", async () => {
    const m = await mac(work, "claude-opus-5-5");
    await m.play(); await until(() => !m.helper.busy);
    expect(m.run().failure).toBeUndefined();
    expect([m.db.status, m.run().visits.map((v) => v.steps.map((s) => s.part)), m.run().analysis!.headline]).toEqual(["finished", [[1, 2, 3], [1, 2, 3]], "Fine words"]);
    expect([m.db.claude.length > 8, m.db.fly, vi.mocked(launch).mock.calls.length]).toEqual([true, 0, 0]);
  });
  test("is read by a chat app, each part once, and Claude isn't asked", async () => {
    const m = await mac(work, "chat/Claude Desktop"), told: string[] = [], reply = answering();
    await m.play();
    let r = await m.tool("next", {}, { from: "Claude Desktop", fresh: true });
    expect(m.helper.status().test).toMatchObject({ researcher: true, visitor: null });
    for (; !r.text.startsWith("THE TEST IS FINISHED") && told.length < 40; r = await m.tool("answer", reply(r.text))) { expect(r.isError).toBe(false); told.push(r.text); if (/VISITOR 2 OF 2/.test(r.text)) expect(m.helper.status().test).toMatchObject({ researcher: false, visitor: 2 }); }
    expect(told.filter((t) => t.includes("SECRET3."))).toHaveLength(4); // the part, what the whole work is about, the report's writer, and the check of the findings
    expect(told.filter((t) => /ANSWER AS VISITOR|STILL VISITOR/.test(t))).toHaveLength(8);
    await until(() => !m.helper.busy);
    expect([m.db.status, m.db.claude.length, m.db.fly]).toEqual(["finished", 0, 0]);
  });
  test("goes on at the same part when the chat app was away, with what it had read once more", async () => {
    const m = await mac(work, "chat/Claude Desktop", { quiet: 300, wait: 3000 }), reply = answering();
    await m.play();
    let r = await m.tool("next");
    while (!/just reached part 2/.test(r.text)) r = await m.tool("answer", reply(r.text));
    await until(() => !m.helper.busy && m.db.status === "queued");
    expect((await m.tool("next")).text).toContain("next_job");
    m.db.lease = "lease-2"; m.db.status = "running";
    await m.play();
    r = await m.tool("next", {}, { from: "Claude Desktop", fresh: true });
    for (const n of [1, 2]) expect(r.text).toContain(`SECRET${n}.`);
    expect(r.text).not.toContain("SECRET3.");
    // Another chat app comes in the middle: it holds nothing yet.
    r = await m.tool("answer", reply(r.text));
    expect(r.text).not.toContain("SECRET1.");
    r = await m.tool("next", {}, { from: "ChatGPT" });
    expect(r.text).toContain("SECRET1.");
    await m.helper.stop();
  });
});
describe("a film on a Mac", () => {
  const film: Subject = { type: "video", title: "Salt Road", files: [], fields: { form: "youtube", link: "https://www.youtube.com/watch?v=abcdefghijk", seconds: "20" } } as Subject;
  const heard = { kept: [{ key: "youtube:abcdefghijk:0-20", body: JSON.stringify({ moments: [{ from: 0, to: 3, said: "Hello there", seen: "A hand", heard: "A guitar", energy: 3, change: "" }, { from: 3, to: 20, said: "Buy salt", seen: "A road", heard: "A drum", energy: 4, change: "" }], language: "en", wordless: false }) }] };
  test("waits until climbOS has listened, and then a chat app plays it", async () => {
    const m = await mac(film, "chat/Claude Desktop", { heard: (n) => (n < 2 ? { said: "Watching and listening to it" } : heard) }), reply = answering(), told: string[] = [];
    await m.play();
    let r = await m.tool("next");
    for (; !r.text.startsWith("THE TEST IS FINISHED") && told.length < 60; r = await m.tool("answer", reply(r.text))) told.push(r.text);
    expect([m.db.listened, m.db.claude.length, m.db.status]).toEqual([2, 0, "finished"]);
    expect(told.join("")).toContain("Hello there");
  }, 20_000);
  test("says why when nobody could listen to it", async () => {
    const m = await mac(film, "claude-opus-5-5", { heard: () => ({ why: "This YouTube link can’t be read. It cost nothing." }) });
    await m.play(); await until(() => !m.helper.busy);
    expect([m.db.status, m.run().failure, m.db.claude.length]).toEqual(["failed", "This YouTube link can’t be read. It cost nothing.", 0]);
  });
});
