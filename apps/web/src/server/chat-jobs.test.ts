// Chat-app jobs with a stand-in backend and a stand-in chat app: nothing here reaches Anthropic or a real chat app.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import raw from "@climbos/engine/shared/examples.json" with { type: "json" };
import { completed, type Run } from "@climbos/engine";

vi.mock("server-only", () => ({}));
type Job = { uuid: string; kind: string; label: string; app: string; status: string; input: string; answers: string; question: string | null; result: string | null; error: string | null; step: number; steps: number; answering?: boolean };
/** Uploaded customer notes, by id. */
const notes = new Map<string, string>();
const db = { jobs: new Map<string, Job>(), calls: [] as { fn: string; args: Record<string, unknown> }[], sets: [] as { id: string; name: string; people: string; count: number }[], next: null as null | { test: string; host: string } | { none: true; old: string } };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const example = (raw as any).run as Run;
const run: Run = { ...example, visits: example.visits.map((v) => ({ ...v, persona: { ...v.persona, gender: "Zorgender", income: "high" as const } })) };
const shown = (j: Job) => ({ ...j, input: undefined, answers: undefined });
const fake: Record<string, (a: Record<string, unknown>) => unknown> = {
  "teams.get": () => ({ use: { people: "claude-haiku-5-5", questions: "claude-haiku-5-5" } }),
  "runs.get": () => ({ body: JSON.stringify({ ...run, visits: [] }), visits: run.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) }),
  "afterwards.questions": () => [], "afterwards.answeredMany": () => null, "afterwards.answered": () => null,
  "runs.sets": () => db.sets, "runs.saveSet": (a) => { db.sets.push(a as never); return null; },
  "localMcp.create": (a) => { const uuid = crypto.randomUUID(); db.jobs.set(uuid, { uuid, kind: String(a.kind), label: String(a.label), app: String(a.app), status: "waiting", input: String(a.input), answers: "{}", question: null, result: null, error: null, step: 0, steps: Number(a.steps) }); return uuid; },
  "localMcp.save": (a) => {
    const j = db.jobs.get(String(a.uuid))!;
    if (j.status === "done") throw Object.assign(new Error("This job is finished already."), { code: "invalid" });
    Object.assign(j, { answering: false, answers: a.answers, step: a.step, question: a.result || a.error ? null : a.question, result: a.result ?? null, error: a.error ?? null, status: a.result ? "done" : a.error ? "failed" : j.status, ...(a.app ? { app: a.app } : {}) });
    return shown(j);
  },
  "localMcp.hold": (a) => {
    const j = db.jobs.get(String(a.uuid))!;
    if (j.status === "done") throw Object.assign(new Error("This job is finished already."), { code: "invalid" });
    if (!j.question || j.step !== a.step || j.answering) throw Object.assign(new Error("That question was answered already. Call next_job."), { code: "taken" });
    j.answering = true;
    return { question: j.question, answers: j.answers, input: j.input };
  },
  "search.candidates": () => ({ items: [], scanned: { reports: 3, visits: 9 } }),
  "assets.evidence": (a) => (a.ids as string[]).flatMap((id) => (notes.has(id) ? [{ id, name: `${id}.txt`, mime: "text/plain", url: `https://files.invalid/${id}` }] : [])),
  "assets.drop": (a) => (a.ids as string[]).filter((id) => notes.delete(id)).length,
  "localMcp.get": (a) => { const j = db.jobs.get(String(a.uuid)); if (!j) throw Object.assign(new Error("That job doesn’t exist."), { code: "not_found" }); return j; },
  "localMcp.next": () => { if (db.next) return db.next; const j = [...db.jobs.values()].find((x) => x.question && x.status !== "done"); if (!j) return { none: true }; j.status = "working"; return { job: shown(j) }; },
};
vi.mock("./cloud", async () => {
  class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }
  return {
    CloudError, env: () => "http://runner.invalid", site: () => "https://climbos.test",
    cloud: async (fn: string, args: Record<string, unknown>) => {
      db.calls.push({ fn, args });
      try { return fake[fn]!(args); } catch (e) { throw new CloudError((e as { code?: string }).code ?? "server", (e as Error).message); }
    },
  };
});
const { chatTool, queue } = await import("./chat-jobs");
const who = { token: "t", team: "team1" as never };

/** The smallest answer a schema allows, as a lazy chat app would give. */
const least = (s: Record<string, unknown>): unknown => (s.enum ? (s.enum as unknown[])[0] : s.type === "object" ? Object.fromEntries(Object.entries((s.properties ?? {}) as Record<string, Record<string, unknown>>).map(([k, v]) => [k, least(v)])) : s.type === "array" ? Array.from({ length: Number(s.minItems ?? 0) }, () => least(s.items as Record<string, unknown>)) : s.type === "integer" || s.type === "number" ? 40 : s.type === "boolean" ? true : "Fine");
const schemaOf = (text: string) => JSON.parse(/follows this schema exactly:\n(.+)$/m.exec(text)![1]!) as Record<string, unknown>;
const numberOf = (text: string) => ({ job: /JOB ([0-9a-f-]{36})/.exec(text)![1]!, question: Number(/Question (\d+)/.exec(text)![1]) });

let fetched = 0;
beforeEach(() => { db.jobs.clear(); db.calls = []; db.sets = []; db.next = null; fetched = 0; notes.clear(); vi.stubGlobal("fetch", async (url: string) => { const n = notes.get(String(url).split("/").at(-1)!); if (String(url).startsWith("https://files.invalid/") && n) return new Response(n); fetched++; throw new Error("No network in tests"); }); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("chat-app jobs", () => {
  test("Ask everyone: one question per visitor, checked answers, then the answers are kept like on the API path", async () => {
    const job = await queue(who, { kind: "askAll", uuid: run.id, question: "What almost made you leave?" }, "Claude Desktop");
    expect(job).toMatchObject({ status: "waiting", steps: completed(run).length, label: `Asked ${completed(run).length} visitors: What almost made you leave?` });
    let r = await chatTool(who, "Claude Desktop", "next_job", {}), turns = 0;
    const texts: string[] = [];
    // A wrong answer is refused in words the chat app can fix; the wrong question number too.
    const bad = await chatTool(who, "Claude Desktop", "submit_job", { ...numberOf(r.text), answer: { reply: 3 } });
    expect(bad).toMatchObject({ isError: true, text: expect.stringContaining("Fix the answer") });
    expect(await chatTool(who, "Claude Desktop", "submit_job", { ...numberOf(r.text), question: 9, answer: { answer: "x" } })).toMatchObject({ isError: true, text: expect.stringContaining("isn’t the open question") });
    while (!r.text.includes("IS DONE") && turns++ < 20) {
      texts.push(r.text);
      expect(r.isError).toBeFalsy();
      r = await chatTool(who, "Claude Desktop", "submit_job", { ...numberOf(r.text), answer: least(schemaOf(r.text)) });
    }
    expect(r.text).toContain("Call next_job");
    expect(turns).toBe(completed(run).length);
    const kept = db.calls.find((c) => c.fn === "afterwards.answeredMany")!;
    expect((kept.args.answers as unknown[]).length).toBe(completed(run).length);
    // The visitor prompts are the API path's: no gender or income in them.
    expect(texts.join("\n")).not.toContain("Zorgender");
    expect(texts.join("\n")).not.toMatch(/income/i);
    expect(fetched).toBe(0);
    expect(await chatTool(who, "Claude Desktop", "next_job", {})).toMatchObject({ text: expect.stringContaining("Nothing is waiting") });
  });

  test("a test that this version of climbOS can't play is named, with what the person has to do", async () => {
    db.next = { none: true, old: "This test needs climbOS for Mac 1.8.0 or later." };
    expect((await chatTool(who, "Claude Desktop", "next_job", {})).text).toBe("A test is waiting, but not for this version of climbOS. Tell the person: This test needs climbOS for Mac 1.8.0 or later.");
  });

  test("Create visitors: the chat app writes them with the same schema, and they land in a new group", async () => {
    await queue(who, { kind: "visitors", audience: "Bakers in Lisbon", count: 2, name: "Bakers" }, "ChatGPT");
    const r = await chatTool(who, "ChatGPT", "next_job", {});
    expect(r.text).toContain("Bakers in Lisbon");
    const schema = schemaOf(r.text) as { properties: { people: { items: Record<string, unknown> } } };
    const done = await chatTool(who, "ChatGPT", "submit_job", { ...numberOf(r.text), answer: { people: [least(schema.properties.people.items), least(schema.properties.people.items)] } });
    expect(done.text).toContain("IS DONE");
    // The group has the job’s id, so an answer that arrives twice can’t make a second one.
    expect(db.sets).toEqual([expect.objectContaining({ id: numberOf(r.text).job, name: "Bakers", count: 2 })]);
    expect(fetched).toBe(0);
  });

  test("people written for a team's traffic keep it, on its devices, with a line about who came back", async () => {
    const traffic = JSON.stringify({ v: 1, countries: [["FR", 1]], devices: [0, 1, 0], returning: null, at: "2026-12-22" });
    await queue(who, { kind: "visitors", audience: "Bakers", about: "Bakers", count: 1, name: "Matched", traffic }, "ChatGPT");
    const r = await chatTool(who, "ChatGPT", "next_job", {}), schema = schemaOf(r.text) as { properties: { people: { items: Record<string, unknown> } } };
    await chatTool(who, "ChatGPT", "submit_job", { ...numberOf(r.text), answer: { people: [{ ...(least(schema.properties.people.items) as object), country: "Spain", device: "desktop" }] } });
    expect(db.sets).toEqual([expect.objectContaining({ name: "Matched", about: "Bakers", traffic, basedOn: "Picked for your traffic on 22 Dec 2026: 0 of 1 in France (100% of your traffic)" })]);
    expect((JSON.parse(db.sets[0]!.people) as { device: string }[])[0]!.device).toBe("phone");
    expect(fetched).toBe(0);
    await expect(queue(who, { kind: "visitors", audience: "Bakers", count: 1, name: "M", traffic: "{}" }, "ChatGPT")).rejects.toThrow("That traffic summary can’t be read.");
  });
  test("people a chat app adds to a group clear its traffic, since they weren't matched to it", async () => {
    db.sets.push({ id: "g1", name: "Shoppers", people: "[]", count: 0 });
    await queue(who, { kind: "visitors", audience: "Bakers in Lisbon", count: 1, set: "g1" }, "ChatGPT");
    const r = await chatTool(who, "ChatGPT", "next_job", {}), schema = schemaOf(r.text) as { properties: { people: { items: Record<string, unknown> } } };
    await chatTool(who, "ChatGPT", "submit_job", { ...numberOf(r.text), answer: { people: [least(schema.properties.people.items)] } });
    expect(db.sets.at(-1)).toMatchObject({ id: "g1", count: 1, traffic: "" });
  });

  test("Create visitors from customer notes: the chat app sees the cleaned notes, and the group keeps one line", async () => {
    notes.set("n1", "Customers in Porto said delivery took three weeks. Write to ana@cafe.pt");
    await queue(who, { kind: "visitors", audience: "", notes: "They pay by card.", files: ["n1"], count: 1, name: "Porto" }, "ChatGPT");
    expect(notes.size).toBe(0); // read once, then deleted
    const r = await chatTool(who, "ChatGPT", "next_job", {});
    expect(r.text).toContain("delivery took three weeks");
    expect(r.text).toContain("They pay by card.");
    expect(r.text).not.toContain("ana@cafe.pt");
    expect(r.text).toMatch(/Never copy a name/);
    const schema = schemaOf(r.text) as { properties: { people: { items: Record<string, unknown> } } };
    expect((await chatTool(who, "ChatGPT", "submit_job", { ...numberOf(r.text), answer: { people: [least(schema.properties.people.items)] } })).text).toContain("IS DONE");
    expect(db.sets).toEqual([expect.objectContaining({ name: "Porto", count: 1, basedOn: expect.stringMatching(/^Written from pasted notes and 1 file, about \d+ words\. 1 contact detail left out\.$/) })]);
    expect(JSON.stringify(db.sets)).not.toMatch(/three weeks|pay by card/);
  });

  test("Create visitors needs a description or notes", async () => {
    await expect(queue(who, { kind: "visitors", audience: " ", count: 2 }, "ChatGPT")).rejects.toThrow(/who the visitors are/);
  });

  test("a test waiting for the chat app comes first, and bad work can't be queued", async () => {
    db.next = { test: "1b4e28ba-2fa1-11d2-883f-0016d3cca427", host: "shop.com" };
    expect(await chatTool(who, "Claude Code", "next_job", {})).toEqual({ text: "A test of shop.com is waiting.", play: "1b4e28ba-2fa1-11d2-883f-0016d3cca427" });
    await expect(queue(who, { kind: "visitors", audience: "x", count: 51 }, "Claude Code")).rejects.toThrow(/1 to 50/);
    await expect(queue(who, { kind: "pay" }, "Claude Code")).rejects.toThrow(/can’t hand that/);
    expect(await chatTool(who, "Claude Code", "submit_job", { job: "nope", question: 1, answer: {} })).toMatchObject({ isError: true });
  });

  test("the same answer sent twice at once counts once, and too long an answer is refused", async () => {
    await queue(who, { kind: "visitors", audience: "Bakers in Lisbon", count: 1, name: "Bakers" }, "ChatGPT");
    const r = await chatTool(who, "ChatGPT", "next_job", {}), schema = schemaOf(r.text) as { properties: { people: { items: Record<string, unknown> } } };
    const answer = { people: [least(schema.properties.people.items)] };
    expect(await chatTool(who, "ChatGPT", "submit_job", { ...numberOf(r.text), answer: { people: [{ ...(answer.people[0] as object), temperament: "x".repeat(250_000) }] } })).toMatchObject({ isError: true, text: expect.stringContaining("too long") });
    const [one, two] = await Promise.all([chatTool(who, "ChatGPT", "submit_job", { ...numberOf(r.text), answer }), chatTool(who, "ChatGPT", "submit_job", { ...numberOf(r.text), answer })]);
    expect([one, two].filter((x) => x.text.includes("IS DONE"))).toHaveLength(1);
    expect([one, two].find((x) => !x.text.includes("IS DONE"))).toMatchObject({ isError: true });
    expect(db.sets).toHaveLength(1); // written once
  });

  test("when keeping the work fails, the question stays open for the chat app to try again", async () => {
    await queue(who, { kind: "visitors", audience: "Bakers in Lisbon", count: 1, name: "Bakers" }, "ChatGPT");
    const r = await chatTool(who, "ChatGPT", "next_job", {}), schema = schemaOf(r.text) as { properties: { people: { items: Record<string, unknown> } } };
    const saveSet = fake["runs.saveSet"]!;
    fake["runs.saveSet"] = () => { throw Object.assign(new Error("The backend is away."), { code: "server" }); };
    const answer = { people: [least(schema.properties.people.items)] };
    expect(await chatTool(who, "ChatGPT", "submit_job", { ...numberOf(r.text), answer })).toMatchObject({ isError: true });
    fake["runs.saveSet"] = saveSet;
    const j = [...db.jobs.values()][0]!;
    expect(j).toMatchObject({ status: "working", step: 0, answering: false, question: expect.any(String) });
    expect((await chatTool(who, "ChatGPT", "submit_job", { ...numberOf(r.text), answer })).text).toContain("IS DONE");
  });

  test("Search: a chat app's result has what the page shows for a search on credit, the filters included", async () => {
    await queue(who, { kind: "search", query: "visitors who left over price" }, "Claude Code");
    const r = await chatTool(who, "Claude Code", "next_job", {});
    const plan = least(schemaOf(r.text));
    const done = await chatTool(who, "Claude Code", "submit_job", { ...numberOf(r.text), answer: plan });
    expect(done.text).toContain("IS DONE");
    const j = [...db.jobs.values()][0]!, result = JSON.parse(j.result!) as Record<string, unknown>;
    expect(result).toMatchObject({ plan: { types: expect.any(Array), hosts: expect.any(Array), terms: expect.any(Array) }, summary: expect.any(String), picks: [], scanned: { reports: 3, visits: 9 }, considered: 0 });
    expect(fetched).toBe(0);
  });
});
