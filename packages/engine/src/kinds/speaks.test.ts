// Visitors and the analyst take their words from the test's kind. A website test asks exactly what it asked before kinds existed.
import { describe, expect, it } from "vitest";
import raw from "../../shared/examples.json" with { type: "json" };
import recorded from "./website-request.json" with { type: "json" };
import * as E from "../index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as E.Run, old = (raw as any).previous as E.Run, signal = new AbortController().signal;
const pageSubject: E.Subject = { type: "page", title: "Spring newsletter", text: "Our spring plants are in.", files: [], fields: {} };
const page = E.KINDS.page!;

/** Answers with whatever the test gives it and remembers what it was asked. */
class Fake implements E.Brain {
  asked: E.Request[] = [];
  constructor(private answer: (r: E.Request, n: number) => unknown) {}
  async send(r: E.Request): Promise<E.Reply> { this.asked.push(structuredClone(r)); return { content: this.answer(r, this.asked.length) as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model }; }
}
const act = { action: "leave", comment: "Not for me", count: 1, issue: "", leave_reason: "not_for_me", mood: "bored", target: "", text: "", x: 0, y: 0 };
const interview = run.visits.find((v) => v.interview)!.interview!;
const browsers: E.Browsers = async (device) => ({ device, crashed: false, open: async () => 1, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array(1) }), state: async () => ({ url: "https://a.com/", title: "A", y: 0, height: 1, view: 1, textLength: 1 }), close: async () => {} }) as unknown as E.Browser;

/** Every request one visitor makes: the first look, then the closing questions. */
const visit = async (setup: E.Setup) => {
  const brain = new Fake((_r, n) => [{ type: "tool_use", id: `t${n}`, name: n === 1 ? "act" : "interview", input: n === 1 ? act : interview }]);
  await E.playVisit({ ...run.visits[0]!, steps: [] }, { setup, brain, browsers, signal, save: async () => {}, update: () => {} });
  return brain.asked;
};
/** The analyst's first request for a piece of work. The answer doesn't matter. */
const asked = async (work: (a: E.Analyst) => Promise<unknown>) => {
  const brain = new Fake(() => { throw new Error("recorded"); });
  await work(new E.Analyst(brain, "m", signal)).catch(() => {});
  return brain.asked[0]!;
};
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;
const modes = ["blind", "motivation", "task"] as const;
const withPage = (r: E.Run): E.Run => ({ ...r, setup: { ...r.setup, subject: pageSubject } });
/** Every description in a schema. Its field names, such as `visitors`, are data and stay as they are. */
const descriptions = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap(descriptions) : v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => (k === "description" && typeof x === "string" ? [x] : descriptions(x))) : []);
/** What the analyst is told, without the records it reads. */
const told = (r: E.Request) => JSON.stringify([r.system, descriptions(r.schema)]);

describe("a website test asks what it always asked", () => {
  it("visitors get the same requests, in every mode", async () => {
    for (const mode of modes) expect(json(await visit({ ...run.setup, mode, task: "buy a mug" }))).toEqual(recorded.visitor[mode]);
  });

  it("the analyst gets the same requests", async () => {
    const site = E.kindOf(run.setup);
    expect(json(await asked((a) => a.profile(run.audit!, new Uint8Array([1]), new Uint8Array([2]), site)))).toEqual(recorded.profile);
    expect(json(await asked((a) => a.situations(run.visits, run.site!, site)))).toEqual(recorded.situations);
    expect(json(await asked((a) => a.analyse(run, run.site!, run.audit!, old.analysis)))).toEqual(recorded.analyse);
    expect(json(await asked((a) => a.secondLook(run, run.analysis!, async () => new Uint8Array([3]), old)))).toEqual(recorded.secondLook);
  });

  it("without a kind the analyst still speaks of websites", async () => {
    expect(json(await asked((a) => a.profile(run.audit!, new Uint8Array([1]), new Uint8Array([2]))))).toEqual(recorded.profile);
    expect(json(await asked((a) => a.situations(run.visits, run.site!)))).toEqual(recorded.situations);
  });
});

describe("a page test speaks of pages", () => {
  it("readers are in a reading study, not on a website", async () => {
    for (const mode of modes) {
      const setup = { ...run.setup, mode, task: "buy a mug", subject: pageSubject }, [first, last] = await visit(setup);
      const study = String(first!.system[0]!.text);
      expect(study).toBe(page.study);
      expect(study).toContain("reading study");
      expect(study).not.toMatch(/website/i);
      expect(String((first!.messages[0]!.content as E.Block[])[0]!.text).startsWith(page.opening(setup, run.visits[0]!.situation))).toBe(true);
      expect(JSON.stringify(last!.messages)).toContain("You closed the page.");
      expect(JSON.stringify(last!.messages)).not.toContain("closed the website");
    }
  });

  it("the analyst describes a page", async () => {
    const profile = await asked((a) => a.profile(run.audit!, new Uint8Array([1]), new Uint8Array([2]), page));
    expect(String(profile.system[0]!.text).startsWith(page.describe)).toBe(true);
    const all = [
      profile,
      await asked((a) => a.situations(run.visits, run.site!, page)),
      await asked((a) => a.analyse(withPage(run), run.site!, run.audit!, old.analysis)),
      await asked((a) => a.secondLook(withPage(run), run.analysis!, async () => new Uint8Array([3]), old)),
    ];
    for (const r of all) {
      expect(descriptions(r.schema).length).toBeGreaterThan(0);
      expect(told(r)).not.toMatch(/website|visitor|\bsite\b/i);
      expect(told(r)).toMatch(/\bpage\b/);
      expect(told(r)).toMatch(/reader/);
    }
  });
});

describe("a run follows its kind", () => {
  /** Plays a run until the analyst is first asked something, and keeps what the auditor was given. */
  const start = async (setup: E.Setup) => {
    const given: E.Setup[] = [], brain = new Fake(() => { throw new Error("stop here"); });
    const fresh: E.Run = { ...structuredClone(run), setup, audit: undefined, site: undefined, analysis: undefined };
    await new E.RunEngine(fresh, {
      brain, browsers,
      audit: async (s, _progress, _signal) => { given.push(s); return { audit: run.audit!, homeDesktop: new Uint8Array([1]), homePhone: new Uint8Array([2]) }; },
      store: { run: async () => {}, visit: async () => {}, image: async () => {} },
    }).play();
    return { given, profile: brain.asked[0]! };
  };

  it("the auditor gets the whole setup", async () => {
    const setup = { ...run.setup, subject: pageSubject }, { given } = await start(setup);
    expect(given).toEqual([setup]);
  });

  it("a website run asks the analyst what it always did", async () => {
    const { profile } = await start(run.setup);
    expect(json([profile.system, profile.messages, profile.schema])).toEqual(json([recorded.profile.system, recorded.profile.messages, recorded.profile.schema]));
  });

  it("a page run's analyst starts from the page kind's description", async () => {
    const { profile } = await start({ ...run.setup, subject: pageSubject });
    expect(String(profile.system[0]!.text).startsWith(page.describe)).toBe(true);
  });
});
