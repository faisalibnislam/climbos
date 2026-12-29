// Applications, CVs, portfolios, messages, fundraisers and invitations played by the runner in WebKit, from the first look to the report. No real Claude and no network.
import { builtIn, newRun, overview, reportHtml, reportWords, type Block, type Brain, type Persona, type Reply, type Request, type Run, type Setup, type Subject, type Visit } from "@climbos/engine";
import { SCENE_URL, type Scene } from "@climbos/scenes";
import type { Browser } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { CloudBrowser, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { PLAYS, Worker, type Claimed } from "../src/worker.ts";
import { pdf } from "./office-files.ts";
import { act, fakeAnswer, interviewAnswer, server } from "./site.ts";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const desktop = builtIn.find((g) => g.id === "hiring")!.people.filter((p) => p.need === "none" && p.device === "desktop");
const setupFor = (subject: Subject, people: Persona[] = desktop.slice(0, 1)): Setup => ({ url: SCENE_URL, mode: "blind", task: "", devices: "mixed", personas: people, signedIn: false, spendLimit: 5, visitorModel: "claude-opus-5-5", reportModel: "claude-opus-5-5", parallelVisitors: 1, subject });
const leave = act("leave", "Seen enough", { leave_reason: "satisfied" });
type Step = Any | ((b: CloudBrowser) => Promise<Any>);
/** A click on a link of the page, wherever it stands. */
const press = (selector: string): Step => async (b) => {
  const at = await b.run<{ x: number; y: number }>("const e = document.querySelector(selector); const r = e.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + Math.min(12, r.height / 2)) };", { selector });
  return act("click", "That one", { ...at!, target: selector });
};

let proxy: Proxy, engine: Browser;
const open: { close(): void }[] = [];
beforeAll(async () => { proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); });
afterAll(async () => { await engine.close(); await proxy.close(); });
afterEach(() => { vi.restoreAllMocks(); for (const o of open.splice(0)) o.close(); });

/** Plays a test through the worker, its files handed out as the cloud does. A step may look at the visitor's own page first. */
async function play(setup: Setup, assets: Record<string, Uint8Array>, script: Step[] = [leave]) {
  const run = newRun("0D9F2C4E-1111-4222-8333-00000000000D", setup), body = JSON.stringify({ ...run, visits: [] }), asked: Request[] = [], screens: Scene[] = [];
  let page: CloudBrowser | null = null;
  const brain: Brain = {
    send: async (r) => {
      asked.push(r);
      const reply = (content: Block[], stopReason: string): Reply => ({ content, stopReason, usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, model: r.model });
      if (r.schema) {
        const keys = (r.schema as Any).properties, answer = fakeAnswer(keys, JSON.stringify(r.messages.at(-1)?.content)), part = keys.findings?.items?.properties?.part?.enum?.[0];
        if (part) for (const f of (answer.findings ?? []) as Any[]) f.part = part;
        return reply([{ type: "text", text: JSON.stringify(answer) }], "end_turn");
      }
      const turn = r.messages.filter((m) => m.role === "assistant").length, over = JSON.stringify(r.messages.at(-1)).includes("interview"), next = script[Math.min(turn, script.length - 1)]!;
      return reply([{ type: "tool_use", id: `tool_${turn}`, name: over ? "interview" : "act", input: (over ? { ...interviewAnswer, noticed: true } : typeof next === "function" ? await next(page!) : next) as never }], "tool_use");
    },
  };
  const files = await server((r) => { const bytes = assets[decodeURIComponent(r.path.slice("/asset/".length))]; return r.path.startsWith("/asset/") && bytes ? { type: "application/octet-stream", body: Buffer.from(bytes) as never } : { type: "application/json", body: '{"storageId":"f1"}' }; });
  open.push(files);
  const db = { body, visits: new Map<string, string>() };
  const table: Record<string, (a: Any) => unknown> = {
    "runs.beat": () => ({ command: null, limit: 10_000_000, charged: 0 }),
    "runs.save": (a) => { if (a.body) db.body = a.body; for (const v of a.visits ?? []) db.visits.set(v.visit, v.body); return { updatedAt: 0, deleted: false }; },
    "runs.uploadUrl": () => files.base, "runs.addImage": () => null, "runs.picture": () => null, "runs.asset": (a) => (assets[a.asset] ? `${files.base}/asset/${encodeURIComponent(a.asset)}` : null),
  };
  const claimed = { lease: "lease1", uuid: run.id, body, visits: [], command: null, previous: null } as unknown as Claimed;
  const real = CloudBrowser.open.bind(CloudBrowser);
  vi.spyOn(CloudBrowser, "open").mockImplementation(async (...a) => { page = await real(...a); screens.push(a[7]!); return page; });
  await new Worker({ cloud: (async (fn: string, a: Any) => table[fn]!(a)) as never, proxy, reach: { allowPrivate: true }, atOnce: 1, parallel: 1, beat: 100, dns: { txt: async () => [], mx: async () => [] } }).play(claimed, brain);
  vi.restoreAllMocks();
  // The audit opens a desktop and a phone first.
  return { run: { ...(JSON.parse(db.body) as Run), visits: [...db.visits.values()].map((v) => JSON.parse(v) as Visit).sort((a, b) => a.id.localeCompare(b.id)) } as Run, scenes: screens.slice(2), asked };
}
const paths = (v: Visit) => v.steps.map((s) => new URL(s.url).pathname);
const ids = (run: Run) => run.audit!.checks.map((c) => c.id);
const mail = (type: Subject["type"], title: string, text: string, fields: Record<string, string> = {}): Subject => ({ type, title, text, files: [], fields: { fromName: "Ann Lee", fromAddress: "ann@example.com", format: "text", seed: "0a1b2c3d", brand: "", ...fields } });
/** What every one of these ends in: a report with its own words, and nothing that says somebody answered, paid or was hired. */
const reported = (run: Run, act: string) => {
  expect(run.failure).toBeUndefined();
  expect(run.status).toBe("finished");
  expect(run.visits[0]!.interview?.purpose).toBe(interviewAnswer.purpose);
  const html = reportHtml(run);
  expect(html).toContain(act);
  expect(overview(run)).toContain(act);
  return html;
};
const told = (asked: Request[]) => JSON.stringify(asked);

describe("jobs and career in the runner", () => {
  test("an application lies in a work inbox, with each reader's own name in its blanks and its own checks", async () => {
    const { run, scenes, asked } = await play(setupFor(mail("application", "Application for Baker", "Dear [Full Name], I would like to bake at [Company Name]. Ann, 020 7946 0000", { role: "Baker" })), {}, [press('a[href="/email"]'), leave]);
    reported(run, "Would they ask this person to talk?");
    expect(paths(run.visits[0]!)).toContain("/email");
    expect(JSON.stringify([...scenes[0]!.files.values()].map((f) => new TextDecoder().decode(f.bytes)))).toContain(desktop[0]!.name);
    expect(ids(run)).toEqual(expect.arrayContaining(["jobNamed", "mailLength", "reach", "subjectLine"]));
    // Rules for bulk mail and the sender's domain are no business of somebody who looks for work.
    for (const id of ["unsubscribe", "spf", "dmarc", "address", "freeMailbox", "spamWords"]) expect(ids(run)).not.toContain(id);
    expect(told(asked)).toContain("never guess at them");
  }, 90_000);

  test("a CV is read page by page and held against the ad", async () => {
    const line = "Baked for the shop and two cafes from four in the morning, and trained the new people who came to us";
    const file = pdf([[["Ann Lee, baker since 2015", 30], ["Marital status: married", 14], ...Array.from({ length: 6 }, () => [line, 12] as [string, number])], [["Sourdough and stock control, ann@example.com", 20], ...Array.from({ length: 6 }, () => [line, 12] as [string, number])]]);
    const { run, asked } = await play(setupFor({ type: "cv", title: "Ann", files: [{ name: "a.pdf", mime: "application/pdf", size: 1, asset: "a" }], fields: { role: "Baker", ad: "Pastry experience needed. Pastry every day, sourdough too. We are a bakery and you will work with the team.", seed: "0a1b2c3d", brand: "" } }), { a: file }, [press('a[href="/p/2"]'), leave]);
    const html = reported(run, "Would they ask this person to talk?");
    expect(paths(run.visits[0]!)).toContain("/p/2");
    expect(told(asked)).toContain("> Pastry experience needed.");
    const check = (id: string) => run.audit!.checks.find((c) => c.id === id)!;
    expect(check("ad")).toMatchObject({ result: "warning", examples: expect.arrayContaining(["pastry"]) });
    expect(check("private").detail).toContain("a marital status");
    expect(html.match(/Most employers don’t need this/g)).toHaveLength(1);
    expect(reportWords(run).Thing).toBe("CV");
  }, 90_000);

  test("a portfolio is a visit to a website by people who hire", async () => {
    const site = await server(() => ({ type: "text/html", body: "<!doctype html><html lang=en><title>Ann Lee</title><main><h1>Ann Lee draws maps</h1><p>Three maps for Leeds.</p></main></html>" }));
    open.push(site);
    const setup: Setup = { ...setupFor({} as Subject), url: `${site.base}/`, siteAs: "portfolio" };
    delete setup.subject;
    const { run, asked } = await play(setup, {}, [leave]);
    const html = reported(run, "Would they get in touch about work?");
    expect(told(asked)).toContain("You hire people for this kind of work");
    // It is checked as any website is.
    expect(run.audit!.checks.some((c) => c.area === "accessibility")).toBe(true);
    expect(html).toContain("Portfolio");
  }, 120_000);
});

describe("everyday things in the runner", () => {
  test("a message is read on a phone, and by email in an inbox", async () => {
    const text = "Hi, I can't lend you the car on Friday. Can we talk tonight?";
    const phone = await play(setupFor({ type: "message", title: "The car", text, files: [], fields: { fromName: "Ann", to: "my brother", seed: "0a1b2c3d", brand: "" } }), {}, [leave]);
    reported(phone.run, "Would they do what it asks?");
    expect(phone.scenes[0]!.html).toContain("lend you the car");
    expect(told(phone.asked)).toContain("my brother");
    expect(told(phone.asked)).not.toContain("The car");
    expect(ids(phone.run)).toEqual(["messageLength", "leftovers"]);
    const letter = await play(setupFor(mail("message", "About Friday", text, { form: "email" })), {}, [press('a[href="/email"]'), leave]);
    reported(letter.run, "Would they do what it asks?");
    expect(paths(letter.run.visits[0]!)).toContain("/email");
  }, 120_000);

  test("an invitation is found in an inbox, or lies there as a card", async () => {
    const text = "Join us on Saturday 14 June at 3 pm at 12 Mill Lane, Leeds. RSVP by 1 June.";
    const letter = await play(setupFor(mail("invitation", "Ann turns forty", text)), {}, [press('a[href="/email"]'), leave]);
    reported(letter.run, "Would they come?");
    expect(ids(letter.run)).toEqual(expect.arrayContaining(["day", "time", "place", "answer"]));
    const card = await play(setupFor({ type: "invitation", title: "Party card", text, files: [], fields: { form: "card", fromName: "Ann", seed: "0a1b2c3d", brand: "" } }), {}, [leave]);
    reported(card.run, "Would they come?");
    expect(card.run.audit!.checks.filter((c) => ["day", "time", "place", "answer"].includes(c.id)).every((c) => c.result === "pass")).toBe(true);
  }, 120_000);

  test("a fundraiser is a page where nobody can give", async () => {
    const { run, asked } = await play(setupFor({ type: "fundraiser", title: "Ramp", text: "# A ramp for Tom\n\nI'm Ann, and I raise £3,000 for my neighbour Tom. The money pays for a wheelchair ramp.", files: [], fields: { seed: "0a1b2c3d", brand: "" } }), {}, [leave]);
    const html = reported(run, "Would they give something?");
    expect(ids(run)).toEqual(expect.arrayContaining(["who", "sum", "use"]));
    expect(told(asked)).toContain("Nobody could give");
    expect(html).toContain("nobody gave anything");
  }, 90_000);
});
