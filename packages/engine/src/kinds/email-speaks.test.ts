// An email test speaks of email to the analyst and in the reports. A website test asks and reports what it always did.
import { describe, expect, it } from "vitest";
import raw from "../../shared/examples.json" with { type: "json" };
import * as E from "../index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as E.Run, old = (raw as any).previous as E.Run, signal = new AbortController().signal;
const newsletter = E.KINDS.newsletter!, coldEmail = E.KINDS.coldEmail!;
const subject: E.Subject = { type: "newsletter", title: "Spring news", files: [], fields: {} };
const scene = "https://scene.climbos.invalid";

/** Answers with whatever the test gives it and remembers what it was asked. */
class Fake implements E.Brain {
  asked: E.Request[] = [];
  constructor(private answer: (r: E.Request, n: number) => unknown) {}
  async send(r: E.Request): Promise<E.Reply> { this.asked.push(structuredClone(r)); return { content: this.answer(r, this.asked.length) as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model }; }
}
/** The analyst's first request for a piece of work. The answer doesn't matter. */
const asked = async (work: (a: E.Analyst) => Promise<unknown>) => {
  const brain = new Fake(() => { throw new Error("recorded"); });
  await work(new E.Analyst(brain, "m", signal)).catch(() => {});
  return brain.asked[0]!;
};
/** "website" or "site", as whole words. */
const siteWord = /\bweb ?sites?\b|\bsites?\b|\bsite's\b/i;
const descriptions = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap(descriptions) : v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => (k === "description" && typeof x === "string" ? [x] : descriptions(x))) : []);
const told = (r: E.Request) => JSON.stringify([r.system, descriptions(r.schema)]);
const userText = (r: E.Request) => (r.messages[0]!.content as { text?: string }[]).map((b) => b.text ?? "").join("");

/** The examples run as a newsletter test. Its first reader opened the email at their second step; the others never saw the inbox. */
const asNewsletter = (r: E.Run): E.Run => {
  const copy = structuredClone(r), first = copy.visits.find((v) => v.interview)!;
  first.steps = first.steps.map((s, i) => ({ ...s, url: `${scene}${["/", "/email", "/email/reply"][Math.min(i, 2)]}` }));
  return { ...copy, setup: { ...copy.setup, subject } };
};
const mailed = asNewsletter(run);
const findingSchema = (r: E.Request) => (r.schema as { properties: { findings: { items: { properties: Record<string, unknown>; required: string[] } } } }).properties.findings.items;

describe("the analyst places each email finding in a part of the email", () => {
  it("a newsletter's findings name the part of the email", async () => {
    const f = findingSchema(await asked((a) => a.analyse(mailed, run.site!, run.audit!, old.analysis)));
    expect(f.properties.part).toEqual({ type: "string", enum: ["subject", "preview", "sender", "body"], description: "Which part of the email it is about" });
    expect(f.required).toContain("part");
  });
  it("a website's findings have no part", async () => {
    expect(findingSchema(await asked((a) => a.analyse(run, run.site!, run.audit!, old.analysis))).properties.part).toBeUndefined();
  });
  it("the drafted part is kept on the finding, and only a known part", () => {
    const draft = (part?: string) => ({ headline: "h", summary: "s", understood: [], features: [], strengths: [], group_notes: [], earlier: [], check_with_people: [],
      findings: [{ title: "Vague subject", area: "clarity", severity: "high", detail: "d", recommendation: "r", effort: "small", visitors: ["V01"], evidence: [], ...(part ? { part } : {}) }] }) as unknown as Parameters<typeof E.clean>[0];
    expect(E.clean(draft("subject"), mailed, run.site!).findings[0]!.part).toBe("subject");
    expect("part" in E.clean(draft(), run, run.site!).findings[0]!).toBe(false);
    expect("part" in E.clean(draft("footer"), mailed, run.site!).findings[0]!).toBe(false);
  });
});

describe("the analyst reads what each reader did in the inbox", () => {
  it("says who opened the email, when, and what they did", async () => {
    const text = userText(await asked((a) => a.analyse(mailed, run.site!, run.audit!, old.analysis)));
    expect(text).toMatch(/\n  left: [^\n]*\n  inbox: opened the email at step 0\n/);
    // The step it names is the click itself, on the inbox page.
    expect(E.scenePath(mailed.visits.find((v) => v.interview)!.steps[0]!.url)).toBe("/");
    expect(text).toContain("  inbox: didn't open the email");
  });
  it("a website's records have no inbox line", async () => {
    expect(userText(await asked((a) => a.analyse(run, run.site!, run.audit!, old.analysis)))).not.toContain("inbox:");
  });
  it("the inbox line comes right after the reason they left, with only what happened", () => {
    const v = mailed.visits.find((x) => x.interview)!;
    const all: E.InboxActs = { opened: true, openedAt: 1, drafted: true, replied: true, spam: true, deleted: true, unsubscribed: false, clicks: 1, others: 1 };
    const lines = E.transcript(v, undefined, all).split("\n"), left = lines.findIndex((l) => l.startsWith("  left: "));
    expect(lines[left + 1]).toBe("  inbox: opened the email at step 0, started a reply, pressed Send, reported spam, deleted it, clicked 1 link, opened 1 other email");
    expect(E.transcript(v, undefined, { ...all, drafted: false, replied: false, spam: false, deleted: false, clicks: 2, others: 3 }).split("\n")[left + 1]).toBe("  inbox: opened the email at step 0, clicked 2 links, opened 3 other emails");
    expect(E.transcript(v, undefined, { ...all, opened: false, openedAt: null, drafted: false, replied: false, spam: false, deleted: false, clicks: 0, others: 0 }).split("\n")[left + 1]).toBe("  inbox: didn't open the email");
    expect(E.transcript(v)).not.toContain("inbox:");
    expect(E.transcript(v, undefined, { ...all, drafted: false, replied: false, spam: false, deleted: false, unsubscribed: true, clicks: 0, others: 0 }).split("\n")[left + 1]).toBe("  inbox: opened the email at step 0, unsubscribed");
  });
});

describe("some readers read in dark mode", () => {
  const act = { action: "leave", comment: "Not for me", count: 1, issue: "", leave_reason: "not_for_me", mood: "bored", target: "", text: "", x: 0, y: 0 };
  const interview = run.visits.find((v) => v.interview)!.interview!;
  /** The arguments the browser factory was called with, for one visit. */
  const opened = async (setup: E.Setup, persona: E.Persona) => {
    const calls: unknown[][] = [];
    const browsers: E.Browsers = async (...args: unknown[]) => { calls.push(args); return { device: args[0], crashed: false, open: async () => 1, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array(1) }), state: async () => ({ url: `${scene}/`, title: "Inbox", y: 0, height: 1, view: 1, textLength: 1 }), close: async () => {} } as unknown as E.Browser; };
    const brain = new Fake((_r, n) => [{ type: "tool_use", id: `t${n}`, name: n === 1 ? "act" : "interview", input: n === 1 ? act : interview }]);
    await E.playVisit({ ...run.visits[0]!, persona, steps: [] }, { setup, brain, browsers, signal, save: async () => {}, update: () => {} });
    return calls[0]!;
  };
  it("a newsletter's browser is asked for the reader's own look and copy", async () => {
    const people = run.visits.map((v) => v.persona);
    // Both looks occur among the examples, so the test can't pass by always saying one.
    expect(new Set(people.map(E.prefersDark)).size).toBe(2);
    for (const p of people) {
      const args = await opened({ ...run.setup, subject }, p);
      expect(args).toHaveLength(5);
      expect(args[4]).toEqual({ dark: E.prefersDark(p), reader: p.id });
    }
  });
  it("a website's browser gets the four arguments it always got", async () => {
    expect(await opened(run.setup, run.visits[0]!.persona)).toHaveLength(4);
  });
});

describe("the reports say what simulated readers can't tell", () => {
  it("the export of a newsletter test carries the caveat instead of sales", () => {
    const html = E.reportHtml(mailed);
    expect(html).toContain(E.escapeHtml(newsletter.caveat!));
    expect(html).not.toContain("sign up or buy");
    expect(html).toContain("5 simulated readers");
  });
  it("the overview of a newsletter test carries the caveat instead of sales", () => {
    const html = E.overview(mailed);
    expect(html).toContain(E.escapeHtml(newsletter.caveat!));
    expect(html).not.toContain("predicting sales");
    expect(html).toContain("5 simulated readers");
  });
  it("the slides of a newsletter test carry the caveat instead of sales", () => {
    const html = E.slidesHtml(mailed);
    expect(html).toContain(E.escapeHtml(newsletter.caveat!));
    expect(html).not.toContain("sign up or buy");
    expect(html).not.toContain("Website test");
  });
  it("a website's reports keep their words", () => {
    expect(E.reportHtml(run)).toContain("sign up or buy");
    expect(E.overview(run)).toContain("Good for finding problems, not for predicting sales or sign-ups.");
    expect(E.slidesHtml(run)).toContain("sign up or buy");
  });
  it("an email's reports never say what the site is for", () => {
    for (const html of [E.executiveHtml(mailed), E.overview(mailed), E.reportHtml(mailed), E.slidesHtml(mailed)]) expect(html).not.toContain("the site is for");
    expect(E.executiveHtml(mailed)).toContain("understood what the newsletter is for");
    expect(E.executiveHtml(run)).toContain("understood what the site is for");
  });
});

describe("visitors written for an email test are told about email", () => {
  it("writing people speaks of email, not websites", async () => {
    for (const kind of [newsletter, coldEmail]) {
      const r = await asked((a) => a.people("Nurses in Spain", 3, () => "id", undefined, kind));
      expect(told(r)).not.toMatch(siteWord);
      expect(told(r)).toMatch(/email/);
    }
  });
  it("describing a group speaks of email, not websites", async () => {
    const r = await asked((a) => a.describe(run.visits.map((v) => v.persona), newsletter));
    expect(told(r)).not.toMatch(siteWord);
    expect(told(r)).toMatch(/inbox-study participants/);
  });
  it("a website's people are written and described as before", async () => {
    const site = E.KINDS.website!;
    // The numbers each person gets are drawn at random, so only what the analyst is told is compared.
    const words = (r: E.Request) => [r.system, r.schema];
    expect(words(await asked((a) => a.people("Nurses in Spain", 3, () => "id", undefined, site)))).toEqual(words(await asked((a) => a.people("Nurses in Spain", 3, () => "id"))));
    expect(await asked((a) => a.describe(run.visits.map((v) => v.persona), site))).toEqual(await asked((a) => a.describe(run.visits.map((v) => v.persona))));
    expect(told(await asked((a) => a.people("Nurses in Spain", 3, () => "id")))).toContain("how they use websites");
    expect(told(await asked((a) => a.describe(run.visits.map((v) => v.persona))))).toContain("usability-study participants");
  });
  it("an email analyst never says website or site", async () => {
    for (const r of [await asked((a) => a.analyse(mailed, run.site!, run.audit!, old.analysis)), await asked((a) => a.profile(run.audit!, new Uint8Array([1]), new Uint8Array([2]), newsletter)), await asked((a) => a.situations(run.visits, run.site!, newsletter))]) expect(told(r)).not.toMatch(siteWord);
  });
});

it.each(["newsletter", "coldEmail", "pressRelease", "sequence", "productEmail"] as const)("the writer of a %s report knows which pictures climbOS itself leaves out", (type) => {
  const said = E.KINDS[type]!.made!({ type, title: "Spring", text: "Hi", fields: {} } as never);
  expect(said).toContain("Don't report problems with them.");
  expect(said).toContain("background pictures");
  expect(said).toContain("“Image not shown”");
});
