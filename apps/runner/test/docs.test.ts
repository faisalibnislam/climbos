// Decks, one-pagers, job posts and press releases played by the runner in WebKit. No real Claude and no network.
import { boardPlace, companyOf, DECK, DOCX, newRun, personas, reportHtml, PPTX, type Block, type Brain, type Persona, type Reply, type Request, type Run, type Setup, type Subject, type Visit } from "@climbos/engine";
import { SCENE_URL, type Scene } from "@climbos/scenes";
import type { Browser } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { CloudBrowser, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { UNREAD_DOC } from "../src/office.ts";
import { LOCKED_PDF, UNREAD_PDF } from "../src/subject.ts";
import { PLAYS, Worker, type Claimed } from "../src/worker.ts";
import { bullet, docx, para, pdf, pptx, shape, slide, wp, wtable } from "./office-files.ts";
import { act, fakeAnswer, interviewAnswer, server } from "./site.ts";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const desktop = personas.filter((p) => p.need === "none" && p.device === "desktop");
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
async function play(setup: Setup, assets: Record<string, Uint8Array>, script: Step[] = [leave], o: { /** What the writer of the sender's own blanks answers. */ lines?: Any; /** A test that was begun before. */ begun?: Partial<Run> } = {}) {
  const run = { ...newRun("0D9F2C4E-1111-4222-8333-00000000000D", setup), ...o.begun } as Run, body = JSON.stringify({ ...run, visits: [] }), asked: Request[] = [], screens: Scene[] = [];
  let page: CloudBrowser | null = null;
  const brain: Brain = {
    send: async (r) => {
      asked.push(r);
      const reply = (content: Block[], stopReason: string): Reply => ({ content, stopReason, usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, model: r.model });
      if (r.schema) {
        const keys = (r.schema as Any).properties;
        if (keys.each && keys.all) return reply([{ type: "text", text: JSON.stringify(o.lines ?? { each: [], all: [] }) }], "end_turn");
        const answer = fakeAnswer(keys, JSON.stringify(r.messages.at(-1)?.content)), part = keys.findings?.items?.properties?.part?.enum?.[0];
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
const DECK_FILE = pptx([{ xml: slide(shape(para("Vans on time"), "title") + shape(bullet("Fewer late vans"))) }, { xml: slide(shape(para("Price"), "title") + shape(para("$4,800 a month"))) }, { xml: slide(shape(para("Book a call"), "title")) }]);
const deck: Subject = { type: "deck", title: "Larkfield deck", files: [{ name: "a.pptx", mime: PPTX, size: 1, asset: "a" }], fields: { sender: "Larkfield Vans", seed: "one" } };

describe("documents in the runner", () => {
  test("a deck is flipped through, and its report has read every slide", async () => {
    const { run, asked } = await play(setupFor(deck), { a: DECK_FILE }, [press(`a[href="${DECK.slide}2"]`), leave]);
    expect(run.failure).toBeUndefined();
    expect(run.status).toBe("finished");
    expect(paths(run.visits[0]!)).toContain("/s/2");
    expect(ids(run)).toEqual(expect.arrayContaining(["look", "slides", "titles"]));
    const { pages } = run.audit!;
    expect(pages[0]!.url).toBe(SCENE_URL);
    expect(pages.map((p) => p.text).join("\n")).toMatch(/Fewer late vans[\s\S]*\$4,800 a month[\s\S]*Book a call/);
    expect(JSON.stringify(asked.find((r) => r.schema)?.messages)).toContain("$4,800 a month");
  }, 90_000);

  test("a one-pager is skimmed until the time is up, and the questions still come", async () => {
    const one: Subject = { type: "onePager", title: "Larkfield one-pager", files: [{ name: "a.pdf", mime: "application/pdf", size: 1, asset: "a" }], fields: { form: "onePager", seed: "one" } };
    const file = pdf([[["Vans that arrive on time every day", 40]], [["Call us at 555 010 0199 to start", 20]]]);
    const { run } = await play(setupFor(one), { a: file }, [act("scroll_down", "On")]);
    expect(run.failure).toBeUndefined();
    const visit = run.visits[0]!;
    expect(JSON.stringify(visit)).toContain("time_up");
    expect(visit.interview?.purpose).toBe(interviewAnswer.purpose);
    // A PDF's words stand behind a picture, and the audit has them all the same.
    expect(run.audit!.pages.map((p) => p.text).join("\n")).toContain("Call us at 555 010 0199");
    const again = await play(setupFor(one), { a: file }, [press(`a[href="/p/2"]`), leave]);
    expect(paths(again.run.visits[0]!)).toContain("/p/2");
  }, 120_000);

  test("job seekers meet the post at different places, and the audit reads the post itself", async () => {
    const job: Subject = { type: "jobPost", title: "Night baker", text: "You bake bread by hand from ten at night. Apply with your CV.", files: [], fields: { company: "Larkfield Bakery", place: "Leeds", pay: "£30,000", seed: "one" } };
    const setup = setupFor(job, desktop.slice(0, 2)), { run, scenes } = await play(setup, {}, [press('a[href="/job/own"]'), leave]);
    expect(run.failure).toBeUndefined();
    expect(run.visits.map((v) => paths(v).includes("/job/own"))).toEqual([true, true]);
    const place = (s: Scene) => [...s.html.matchAll(/class="job" href="([^"]+)"/g)].findIndex((m) => m[1] === "/job/own") + 1;
    expect(scenes.map(place)).toEqual(setup.personas.map((p) => boardPlace(setup, p.id)));
    expect(new Set(scenes.map(place)).size).toBe(2);
    expect(ids(run)).toContain("pay");
    expect(run.audit!.pages[0]!.text).toContain("You bake bread by hand from ten at night.");
  }, 120_000);

  test("a press release is opened in an inbox and checked as an email and as news", async () => {
    const news: Subject = { type: "pressRelease", title: "Larkfield opens a bakery", text: "Larkfield opens a bakery in Leeds today.\n\n“We bake every loaf by hand and we always will,” said Ada Reed.\n\nPress contact: press@larkfield.example", files: [], fields: { fromName: "Ada Reed", fromAddress: "ada@larkfield.example", seed: "one" } };
    const { run } = await play(setupFor(news), {}, [press('a[href="/email"]'), leave]);
    expect(run.failure).toBeUndefined();
    expect(paths(run.visits[0]!)).toContain("/email");
    expect(ids(run)).toEqual(expect.arrayContaining(["quote", "headline", "contact", "spf"]));
    expect(run.audit!.checks.find((c) => c.id === "quote")!.result).toBe("pass");
  }, 90_000);

  describe("a file's blanks are filled in for each reader", () => {
    const two = desktop.slice(0, 2), [a, b] = two as [Persona, Persona];
    /** A paragraph in runs, the way Word and PowerPoint part one that was typed over or spell-checked. */
    const split = (...bits: string[]) => `<w:p>${bits.map((t) => `<w:proofErr w:type="spellStart"/><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${t}</w:t></w:r>`).join("")}</w:p>`;
    const runs = (...bits: string[]) => `<a:p>${bits.map((t) => `<a:r><a:rPr lang="en-GB"/><a:t>${t}</a:t></a:r>`).join("")}</a:p>`;
    const OFFER = docx(split("Offer for [", "Company", " Na", "me]") + split("Dear [Full ", "Name], {{ice", "breaker}}") + wtable([["For", "{{first_name}}"], ["As", "the [Project] lead"]]) + wp("{{first_name}}, reply to Ada to start."));
    const PITCH = pptx([{ xml: slide(shape(runs("Vans for {{", "company", "}}"), "title") + shape(runs("Hello [Na", "me]"))) }, { xml: slide(shape(para("Price"), "title") + shape(para("$4,800 a month"))) }]);
    const offer: Subject = { type: "proposal", title: "Offer", files: [{ name: "a.docx", mime: DOCX, size: 1, asset: "a" }], fields: { sender: "Larkfield Vans", seed: "one" } };
    const LINES = { each: two.map((p) => ({ blank: "{{icebreaker}}", reader: p.id, words: `your stall was great, ${p.id}` })), all: [{ blank: "[Project]", words: "Harbour <b>Vans</b>" }] };
    /** What each reader's own window shows when they first look. */
    const seen = async (setup: Setup, file: Uint8Array, o: Parameters<typeof play>[3] = {}) => { const saw: string[] = [], got = await play(setup, { a: file }, [async (page) => { saw.push(await page.text()); return leave; }], o); return { ...got, saw }; };

    test("a Word file whose blanks are split over runs, in its words and its tables", async () => {
      const { run, saw, asked } = await seen(setupFor(offer, two), OFFER, { lines: LINES });
      expect(run.failure).toBeUndefined();
      expect(saw).toHaveLength(2);
      for (const [i, p] of two.entries()) {
        for (const t of [`Offer for ${companyOf(p)}`, `Dear ${p.name}, your stall was great, ${p.id}`, "the Harbour <b>Vans</b> lead", `${p.name.split(" ")[0]}, reply to Ada to start.`]) expect(saw[i]).toContain(t);
        expect(saw[i]).not.toMatch(/\[|\{\{/);
        expect(saw[i]).not.toContain(two[1 - i]!.name);
        // The replay calls the page what this reader saw it called.
        expect(run.visits.find((v) => v.persona.id === p.id)!.steps[0]!.pageTitle).toContain(companyOf(p));
      }
      // The report is written from the words the first reader got, and is told that they were filled in.
      const pages = run.audit!.pages.map((x) => x.text).join("\n");
      expect(pages).toContain(`Dear ${a.name}, your stall was great`);
      expect(pages).not.toMatch(/\[|\{\{/);
      expect(run.setup.fills!.found!.map((x) => x.raw)).toEqual(["[Company Name]", "[Full Name]", "{{icebreaker}}", "{{first_name}}", "[Project]"]);
      expect(run.setup.fills).toMatchObject({ all: { "[Project]": "Harbour <b>Vans</b>" }, each: { "{{icebreaker}}": { [b.id]: `your stall was great, ${b.id}` } } });
      const writer = asked.filter((r) => r.schema).map((r) => JSON.stringify([r.system, r.messages]));
      expect(writer.filter((t) => t.includes("You fill in the blanks"))).toHaveLength(1);
      expect(writer.find((t) => t.includes("You fill in the blanks"))).toContain("Sent by Larkfield Vans");
      expect(writer.some((t) => t.includes("climbOS filled them in for each reader"))).toBe(true);
      expect(writer.some((t) => t.includes("You describe proposals") && t.includes(`Dear ${a.name}, your stall was great`))).toBe(true);
      const html = reportHtml(run);
      expect(html).toContain(`Offer for ${companyOf(a).replace("&", "&amp;")}`);
      expect(html).not.toMatch(/\[Company Name\]|\[Full Name\]|\{\{icebreaker/);
    }, 120_000);
    test("a deck, on its slide and in its list", async () => {
      const deck2: Subject = { ...deck, files: [{ name: "a.pptx", mime: PPTX, size: 1, asset: "a" }] }, saw: string[] = [], look: Step = async (page) => { saw.push(await page.text()); return leave; };
      const { run } = await play(setupFor(deck2, two), { a: PITCH }, [press(`a[href="${DECK.all}"]`), look]);
      expect(run.failure).toBeUndefined();
      expect(saw).toEqual(two.map((p) => expect.stringContaining(`Vans for ${companyOf(p)}`)));
      const first = await seen(setupFor(deck2, two), PITCH);
      expect(first.saw).toEqual(two.map((p) => expect.stringContaining(`Hello ${p.name}`)));
    }, 180_000);
    test("a test that goes on elsewhere, or is tested again, shows the same words", async () => {
      const { run } = await seen(setupFor(offer, two), OFFER, { lines: LINES }), again = await seen(run.setup, OFFER, { begun: { audit: run.audit, site: run.site } });
      expect(again.saw[1]).toContain(`Dear ${b.name}, your stall was great, ${b.id}`);
      expect(again.asked.some((r) => JSON.stringify(r.system).includes("You fill in the blanks"))).toBe(false);
      // One that began before files were filled in goes on the way it began, so its readers all saw the same.
      const { fills: _, ...older } = run.setup, old = await seen(older, OFFER, { begun: { audit: run.audit, site: run.site } });
      expect(old.saw).toEqual(two.map(() => expect.stringContaining("Dear [Full Name], {{icebreaker}}")));
      expect(old.run.setup.fills?.found).toBeUndefined();
    }, 180_000);
    test("left as they are on purpose, and in a PDF, people see them so", async () => {
      const off = await seen({ ...setupFor(offer, two), fills: { off: true } }, OFFER);
      expect(off.saw).toEqual(two.map(() => expect.stringContaining("Dear [Full Name], {{icebreaker}}")));
      expect(off.scenes[0]).toBe(off.scenes[1]);
      const { run } = await play(setupFor({ ...offer, files: [{ name: "a.pdf", mime: "application/pdf", size: 1, asset: "a" }] }, two), { a: pdf([[["Dear [Full Name], our offer", 30]]]) });
      expect(run.setup.fills).toBeUndefined();
      expect(run.audit!.checks.find((c) => c.id === "blanks")).toMatchObject({ result: "warning", examples: ["[Full Name]"] });
    }, 180_000);
    test("a file without a blank is drawn once for everyone, as before", async () => {
      const { run, scenes } = await play(setupFor(deck, two), { a: DECK_FILE });
      expect(run.setup.fills).toBeUndefined();
      expect(scenes[0]).toBe(scenes[1]);
    }, 90_000);
  });

  test("a document that can't be read stops its test before anyone is paid for", async () => {
    const plainZip = pptx([], []).slice(0, 40);
    const locked = await play(setupFor({ ...deck, files: [{ name: "a.pdf", mime: "application/pdf", size: 1, asset: "a" }] }), { a: pdf([[["Vans on time", 30]]], "larkfield") });
    expect([locked.run.status, locked.run.failure, locked.asked.length, locked.scenes.length]).toEqual(["failed", LOCKED_PDF, 0, 0]);
    const broken = await play(setupFor({ ...deck, files: [{ name: "a.pdf", mime: "application/pdf", size: 1, asset: "a" }] }), { a: new TextEncoder().encode("%PDF-1.4\nnot really") });
    expect([broken.run.status, broken.run.failure, broken.asked.length, broken.scenes.length]).toEqual(["failed", UNREAD_PDF, 0, 0]);
    for (const assets of [{}, { a: plainZip }, { a: new TextEncoder().encode("MZ a program") }] as Record<string, Uint8Array>[]) {
      const { run, asked, scenes } = await play(setupFor(deck), assets);
      expect([run.status, run.failure]).toEqual(["failed", UNREAD_DOC]);
      expect([asked.length, scenes.length, run.visits.flatMap((v) => v.steps).length]).toEqual([0, 0, 0]);
    }
  }, 60_000);

  test("the runner says it plays documents", () => {
    expect(PLAYS).toEqual(expect.arrayContaining(["deck", "proposal", "onePager", "pressRelease", "jobPost"]));
  });
});
