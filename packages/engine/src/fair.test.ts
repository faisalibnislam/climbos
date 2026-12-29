// What climbOS did itself must never count against the thing under test. From the audit of 2026-12-24; the codes are its rows.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const base = (raw as Any).run as E.Run, signal = new AbortController().signal, one = E.completed(base)[0]!;
class Fake implements E.Brain {
  asked: E.Request[] = [];
  constructor(private answer: (r: E.Request, n: number) => unknown[]) {}
  async send(r: E.Request): Promise<E.Reply> { this.asked.push(structuredClone(r)); return { content: this.answer(r, this.asked.length) as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model }; }
}
const says = (v: unknown) => [{ type: "text", text: JSON.stringify(v) }];
const act = { action: "scroll_down", comment: "Fine", count: 1, issue: "", leave_reason: "not_leaving", mood: "neutral", target: "", text: "", x: 10, y: 10 };
const page = (n: number): E.Page => ({ url: "https://shop.example/", title: "Shop", y: n * 100, height: 9000, view: 700, textLength: 100 });
/** A browser whose page moves with every scroll and stays as it is on a click, unless told otherwise. */
const browserOf = (o: { stops?: boolean; still?: boolean } = {}) => async (device: E.Device): Promise<E.Browser> => {
  let n = 0, stopped: string | null = null;
  return {
    device, crashed: false, open: async () => 1, settle: async () => 0.2, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array(64).fill(o.still ? 0 : n * 20) }), state: async () => page(n), options: async () => [],
    click: async () => { if (o.stops) stopped = "Place order"; }, hover: async () => {}, type: async () => true, choose: async () => true, scroll: async () => { n++; }, press: async () => {}, back: async () => true,
    takeEvents: () => { const s = stopped; stopped = null; return { stopped: s, dialog: null, loadError: null }; }, close: async () => {},
  } as Any;
};
async function played(setup: E.Setup, acts: Any[], browser = browserOf(), persona = one.persona) {
  const brain = new Fake((r, n) => (JSON.stringify(r.messages.at(-1)).includes("The visit is over") ? [{ type: "tool_use", id: "i", name: "interview", input: one.interview }] : [{ type: "tool_use", id: `a${n}`, name: "act", input: { ...act, ...acts[Math.min(n - 1, acts.length - 1)] } }]));
  const visit = await E.playVisit({ ...one, persona, steps: [] }, { setup, brain, browsers: browser, signal, save: async () => {}, update: () => {} });
  return { visit, words: JSON.stringify(brain.asked.at(-1)!.messages) };
}
const setup = (o: Partial<E.Setup> = {}): E.Setup => ({ ...base.setup, subject: undefined, goal: undefined, condition: undefined, ownLanguage: undefined, ...o });
const now = (run: E.Run): E.Run => ({ ...run, engine: { version: E.ENGINE_VERSION, prompts: "", models: {} } });
const written = (o: Any = {}) => ({ headline: "h", summary: "s", understood: [], features: [], findings: [], strengths: [], group_notes: [], earlier: [], check_with_people: [], ...o });

describe("a wait counts only when a page loaded", () => {
  const at = (urls: string[]) => async (device: E.Device): Promise<E.Browser> => { let n = 0; const b = await browserOf()(device); return { ...b, settle: async () => 12.1, click: async () => { n++; }, state: async () => ({ ...page(n), url: urls[Math.min(n, urls.length - 1)]! }) } as Any; };
  const click = { action: "click", target: "Work", comment: "Show me" }, leave = { action: "leave", leave_reason: "satisfied" };
  it("a jump within the page is no page load, however long the page took to go quiet", async () => {
    const { visit, words } = await played(setup(), [click, leave], at(["https://shop.example/", "https://shop.example/#work"]));
    expect(visit.steps[0]!.loadSeconds).toBeUndefined();
    expect(words).not.toMatch(/12(\.1)? s/);
    const other = await played(setup(), [click, leave], at(["https://shop.example/", "https://shop.example/work"]));
    expect(other.visit.steps[0]!.loadSeconds).toBe(12.1);
    expect(visit.patienceLeft).toBeGreaterThan(other.visit.patienceLeft);
  });
});

describe("main features are matched by name, whatever the writer adds (R1)", () => {
  const site: E.Site = { name: "S", purpose: "p", audience: "a", features: [{ name: "Compare plans", primary: true }, { name: "FAQ (all)", primary: false }] };
  it("“Compare plans (primary)” is Compare plans", () => {
    for (const said of ["Compare plans", "Compare plans (primary)", " compare  Plans (Main) ", "- “Compare plans”"]) {
      const a = E.clean(written({ features: [{ feature: said, visitors: ["V01"] }] }) as Any, base, site);
      expect([said, a.features[0]!.visitors]).toEqual([said, ["V01"]]);
    }
    expect(E.clean(written({ features: [{ feature: "FAQ (all)", visitors: ["V01"] }] }) as Any, base, site).features[1]!.visitors).toEqual(["V01"]);
  });
  it("the list the writer copies from holds only names", async () => {
    const brain = new Fake(() => says(written()));
    await new E.Analyst(brain, "claude-opus-5-5", signal).analyse(base, site, base.audit!);
    const asked = JSON.stringify(brain.asked[0]!.messages);
    expect(asked).not.toContain("(primary)");
    expect(asked).toContain("The main ones: “Compare plans”");
  });
});

describe("a visit that simply lasted long enough (W1)", () => {
  it("isn't someone driven away", async () => {
    const { visit, words } = await played(setup(), [{}]);
    expect(visit.leaveReason).toBe("seen_enough");
    expect(E.isFriction(visit.leaveReason)).toBe(false);
    expect(words).not.toContain("You've had enough");
    expect(E.title("leave", "seen_enough")).toBe("Had seen enough");
  });
  it("is one when problems wore them out", async () => {
    const { visit, words } = await played(setup(), [{ mood: "frustrated", issue: "It won't open" }]);
    expect(visit.leaveReason).toBe("ran_out_of_patience");
    expect(words).toContain("You've had enough");
  });
  it("nobody can choose it, and the report's writer is told what it means", async () => {
    expect(JSON.stringify(E.text.act)).not.toContain("seen_enough");
    const run = structuredClone(base); run.visits[0]!.leaveReason = "seen_enough";
    const brain = new Fake(() => says(written()));
    await new E.Analyst(brain, "claude-opus-5-5", signal).analyse(run, run.site!, run.audit!);
    expect(JSON.stringify(brain.asked[0]!.system) + JSON.stringify(brain.asked[0]!.messages)).toMatch(/ended the visit of V01.{0,120}never say/);
  });
});

describe("severity counts only who stopped over this (W2)", () => {
  const crowd = (n = 10): E.Run => {
    const run = structuredClone(base), v = run.visits[0]!, step = v.steps[0]!;
    const steps = ["/", "/about", "/plans", "/cart", "/pay"].map((p, index) => ({ ...structuredClone(step), index, url: `https://shop.example${p}` }));
    run.visits = Array.from({ length: n }, (_, i) => ({ ...structuredClone(v), id: `V${String(i + 1).padStart(2, "0")}`, steps: structuredClone(steps), leaveReason: "satisfied" as E.Leave, interview: { ...v.interview!, task_outcome: "completed" as const } }));
    for (const t of E.TRAITS) for (const x of run.visits) x.persona[t] = 50;
    return run;
  };
  const finding = (visitors: string[], evidence: E.Finding["evidence"], severity: E.Severity): E.Finding => ({ ...structuredClone(base.analysis!.findings[0]!), visitors, evidence, severity });
  it("a footer typo stays small when two who saw it early left later over something else", () => {
    const run = crowd();
    for (const v of run.visits.slice(0, 2)) v.leaveReason = "frustrated";
    expect(E.measuredSeverity(run, finding(["V01", "V02"], [{ visitor: "V01", step: 0 }], "low"))).toEqual({ severity: "medium", hit: 2, stopped: 0 });
  });
  it("what they met just before they left counts, also for those the writer gave no step for", () => {
    const run = crowd();
    for (const v of run.visits.slice(0, 2)) v.leaveReason = "frustrated";
    expect(E.measuredSeverity(run, finding(["V01", "V02"], [{ visitor: "V01", step: 4 }], "high"))).toEqual({ severity: "critical", hit: 2, stopped: 2 });
  });
  it("never moves more than one level from the writer's rating, up or down", () => {
    const run = crowd();
    for (const v of run.visits) v.leaveReason = "frustrated";
    const all = run.visits.map((v) => v.id), last = [{ visitor: "V01", step: 4 }];
    expect(E.measuredSeverity(run, finding(all, last, "low")).severity).toBe("medium");
    expect(E.measuredSeverity(run, finding(all, last, "medium")).severity).toBe("high");
  });
});

describe("a last button is as far as anyone can get (W6)", () => {
  it("pressing it reaches a goal that comes after it", async () => {
    for (const goal of [{ page: "/thank-you" }, { text: "Thanks for your order" }, { page: "/order/confirmation" }]) {
      const { visit } = await played(setup({ goal }), [{ action: "click" }, { action: "leave", leave_reason: "satisfied" }], browserOf({ stops: true }));
      expect([goal, visit.reachedAt]).toEqual([goal, 1]);
    }
  });
  it("but not a goal that is simply another page", async () => {
    const { visit } = await played(setup({ goal: { page: "/pricing" } }), [{ action: "click" }, { action: "leave", leave_reason: "satisfied" }], browserOf({ stops: true }));
    expect(visit.reachedAt).toBeUndefined();
  });
});

describe("nobody is told their internet is slow, when nothing they see is (W4)", () => {
  it("no kind says it", () => {
    const life = { place: "village", region: "Sylhet", home: "alone", net: "slow", schooling: "secondary", pays: ["cash"] } as Any;
    for (const kind of Object.values(E.KINDS)) expect(E.person({ ...one.persona, life }, "phone", kind!.wants, kind)).not.toMatch(/internet/i);
  });
});

describe("a broken link is one that is gone (W16)", () => {
  it("a site that turns robots away, or is busy, can't be checked", () => {
    const r = E.judgeLinks([{ url: "https://www.linkedin.com/in/a", status: 999 }, { url: "https://amazon.com/x", status: 503 }, { url: "https://b.example/y", status: 500 }, { url: "https://shop.example/gone", status: 404 }, { url: "https://shop.example/old", status: 410 }, { url: "https://shop.example/", status: 200 }]);
    expect(r).toEqual({ tested: 6, broken: ["404: https://shop.example/gone", "410: https://shop.example/old"], unclear: 3 });
  });
  it("the site's own page that fails is broken", () => {
    expect(E.judgeLinks([{ url: "https://www.shop.example/buy", status: 500 }, { url: "https://other.example/", status: 500 }], "https://shop.example/").broken).toEqual(["500: https://www.shop.example/buy"]);
  });
});

describe("a check confirms only what it measured (W9)", () => {
  const run = () => { const r = now(structuredClone(base)); r.audit!.checks = [{ id: "errors", area: "links", title: "Script errors", result: "fail", detail: "3 errors", examples: [], weight: 1 }, { id: "broken", area: "links", title: "Broken links", result: "fail", detail: "2 broken", examples: [], weight: 3 }]; return r; };
  const f = (title: string, check?: string): E.Finding => ({ ...structuredClone(base.analysis!.findings[0]!), title, detail: "", area: "navigation", check });
  it("script errors say nothing about unclear menu labels", () => {
    expect(E.measuredBy(run(), f("Menu labels unclear"))).toBeNull();
    expect(E.withChecks(run(), { ...base.analysis!, findings: [f("Menu labels unclear")] }).findings[0]!.check).toBeUndefined();
  });
  it("broken links do about a broken link, and the second look's own choice stands", () => {
    expect(E.withChecks(run(), { ...base.analysis!, findings: [f("The pricing link is broken")] }).findings[0]!.check).toBe("broken");
    expect(E.measuredBy(run(), f("Menu does nothing", "errors"))!.id).toBe("errors");
  });
});

describe("a website's report writer knows what the study did (W3, W5, W18)", () => {
  const asked = async (change: (r: E.Run) => void) => {
    const run = structuredClone(base); change(run);
    const brain = new Fake(() => says(written()));
    await new E.Analyst(brain, "claude-opus-5-5", signal).analyse(run, run.site!, run.audit!);
    return JSON.stringify(brain.asked[0]!.system) + JSON.stringify(brain.asked[0]!.messages);
  };
  it("the stopped button, the place, the server, the sound", async () => {
    const words = await asked(() => {});
    expect(words).toContain("What the study did to every visit");
    for (const w of ["stops the button that would send", "nobody submitted", "United States", "can't hear the website", "swipe", "own slip"]) expect(words).toContain(w);
    expect(words).not.toContain("no form is ever sent");
  });
  it("on someone else's website, the page that says a form wasn't sent", async () => {
    expect(await asked((r) => { r.setup.polite = true; })).toContain("no form is ever sent");
  });
  it("Google's figure from real visitors, good or bad", async () => {
    const real = { id: "real", area: "speed" as const, title: "Speed for real visitors", result: "pass" as const, detail: "Three in four Chrome visitors had the main content in 1.4 s.", examples: [], weight: 0 };
    expect(await asked((r) => { r.audit!.checks.push(real); })).toMatch(/Real visitors, measured by Google.{0,20}good.{0,120}1\.4 s/);
    expect(await asked(() => {})).not.toContain("measured by Google");
  });
});

describe("the second look can say whose doing it was (W21)", () => {
  const looked = async (cause: string, check = "none") => {
    const run = now(structuredClone(base)), brain = new Fake(() => says({ items: run.analysis!.findings.map((f) => ({ finding: f.id, shown: "partly", why: "They scrolled too far.", cause, check, same_as: 0 })) }));
    return { a: await new E.Analyst(brain, "claude-opus-5-5", signal).secondLook(run, run.analysis!, async () => null), asked: JSON.stringify(brain.asked[0]) };
  };
  it("a visitor's own slip or the study's doing leaves the list", async () => {
    for (const cause of ["person", "study"]) {
      const { a } = await looked(cause);
      expect([cause, a.findings.length, a.unsure!.length]).toEqual([cause, 0, base.analysis!.findings.length]);
      expect(a.unsure![0]!.shownWhy).toContain("They scrolled too far.");
    }
    expect((await looked("real")).a.findings).toHaveLength(base.analysis!.findings.length);
  });
  it("it is told the same about the study as the writer", async () => { expect((await looked("real")).asked).toContain("What the study did to every visit"); });
  it("it names the failed check that measured the same thing, if any did", async () => {
    const failed = base.audit!.checks.find((c) => c.result === "fail")!;
    expect((await looked("real", failed.id)).a.findings[0]!.check).toBe(failed.id);
    expect((await looked("real")).a.findings[0]!.check).toBeUndefined();
  });
});

describe("nobody is sent by mistake on purpose (W19, D10)", () => {
  it("what people know they are looking at gets readers with a real reason", async () => {
    for (const type of ["website", "page", "proposal", "jobPost", "deck"] as const) {
      const brain = new Fake(() => says({ items: [] }));
      await new E.Analyst(brain, "claude-opus-5-5", signal).situations([one], base.site!, E.KINDS[type]!, type === "website" ? undefined : { type, title: "", files: [], fields: {} });
      expect([type, JSON.stringify(brain.asked[0]).match(/by mistake|not interested in it at all|looking for something else/)]).toEqual([type, null]);
    }
  });
});

describe("nobody has to name a fault (W20)", () => {
  it("nothing is an answer to what they would change", () => { for (const k of Object.values(E.KINDS)) expect(JSON.stringify((k!.interview as Any).input_schema.properties.one_change)).toContain("Nothing"); });
});

describe("a picture of a page has no buttons (D1)", () => {
  const picture: E.Subject = { type: "page", title: "", files: [{ name: "a.png", mime: "image/png", size: 1, asset: "x" }], fields: {} };
  it("pressing one is written down, costs nothing and is no dead click", async () => {
    const click = { action: "click", target: "Buy now" }, { visit, words } = await played(setup({ subject: picture }), [click, click, click, { action: "leave", leave_reason: "satisfied" }], browserOf({ still: true }));
    expect(visit.steps.some((s) => s.nothingHappened)).toBe(false);
    expect(words).not.toContain("Nothing seems to have happened");
    expect(words).toContain("What you pressed is written down");
  });
  it("on a website the same click is one", async () => {
    const { visit } = await played(setup(), [{ action: "click" }, { action: "leave", leave_reason: "satisfied" }], browserOf({ still: true }));
    expect(visit.steps[0]!.nothingHappened).toBe(true);
  });
  it("the writer is told too", async () => {
    const run = structuredClone(base); run.setup.subject = picture;
    const brain = new Fake(() => says(written()));
    await new E.Analyst(brain, "claude-opus-5-5", signal).analyse(run, run.site!, run.audit!);
    expect(JSON.stringify(brain.asked[0]!.system) + JSON.stringify(brain.asked[0]!.messages)).toContain("no button or link in it can work");
  });
});

const mail = (type: "newsletter" | "coldEmail" | "sequence", o: Partial<E.Subject> = {}): E.Subject => ({ type, title: "Spring sale", text: "Hello", files: [], fields: {}, ...o });
const inInbox = (id: string, paths: string[], o: Partial<E.Visit> = {}, said: Partial<E.Interview> = {}): E.Visit => ({ ...structuredClone(one), id, persona: { ...one.persona, id: `p-${id}`, need: "none" }, leaveReason: "satisfied", steps: paths.map((p, index) => ({ ...structuredClone(one.steps[0]!), index, nothingHappened: false, stoppedAt: undefined, url: `https://scene.climbos.invalid${p}` })), interview: { ...one.interview!, clarity: 5, ease: 5, trust: 5, ...said }, ...o });
const inboxRun = (visits: E.Visit[], type: "newsletter" | "coldEmail" = "coldEmail"): E.Run => now({ ...structuredClone(base), setup: setup({ subject: mail(type) }), visits, audit: { ...base.audit!, checks: [] }, analysis: { ...structuredClone(base.analysis!), understood: visits.map((v) => v.id), features: [{ name: "The offer", primary: true, visitors: visits.map((v) => v.id) }] } });

describe("an email is graded by those who opened it (E4)", () => {
  const read = (i: number) => inInbox(`V0${i}`, ["/", "/email"]), skipped = (i: number) => inInbox(`V0${i}`, ["/"], {}, { clarity: 3, ease: 3, trust: 3 });
  const four = [1, 2, 3, 4].map(read), six = [5, 6, 7, 8, 9].map(skipped);
  it("four who opened and loved it make an A, however many passed", () => {
    const run = inboxRun([...four, ...six]), card = E.scorecard(run)!;
    expect(card.letter).toBe("A");
    expect(E.judged(run).map((v) => v.id)).toEqual(["V01", "V02", "V03", "V04"]);
    expect(card.scores.map((s) => s.basis).join(" ")).toContain("who opened it");
    expect(E.grasped(run)).toEqual(["V01", "V02", "V03", "V04"]);
  });
  it("fewer than three openers get no grade, and the report says why", () => {
    const run = inboxRun([read(1), read(2), ...six]);
    expect(E.scorecard(run)).toBeNull();
    expect(E.noGrade(run)).toBe("No grade: too few readers opened the email.");
  });
  it("since engine 5 a dead click on the mail app around it isn't the email's (E17)", () => {
    const dead = (at: number, version = 5) => { const run = structuredClone(inboxRun(four)); run.engine!.version = version; for (const v of run.visits) for (const s of v.steps) { s.act.action = "click"; s.nothingHappened = s.index === at; } return E.scorecard(run)!.scores.find((s) => s.id === "navigation")!.value; };
    expect([dead(0), dead(1), dead(0, 4)]).toEqual([100, 60, 80]);
  });
  it("an older report keeps its grade", () => {
    const run = inboxRun([...four, ...six]), before = { ...run, engine: { ...run.engine!, version: 3 } };
    expect(E.scorecard(before)!.letter).not.toBe("A");
    expect(E.judged(before)).toHaveLength(9);
  });
});

describe("people go through an inbox without a reason to open one email (E1)", () => {
  it("whoever writes their day isn't told about the email", async () => {
    for (const type of ["newsletter", "coldEmail", "pressRelease"] as const) {
      const brain = new Fake(() => says({ items: [] })), subject = { ...mail("newsletter"), type } as E.Subject;
      await new E.Analyst(brain, "claude-opus-5-5", signal).situations([one], { ...base.site!, purpose: "SELLS-CLAY-POTS", audience: "GARDENERS" }, E.KINDS[type]!, subject);
      const words = JSON.stringify(brain.asked[0]);
      expect([type, /SELLS-CLAY-POTS|GARDENERS|Spring sale|to open this|came across it|by mistake|not interested/.exec(words)]).toEqual([type, null]);
      expect(words).toContain("never give a reason to open or skip");
    }
  });
});

describe("the closing questions name the email, and the writer knows who made the rest (E8, E9)", () => {
  it("for a newsletter and a cold email too", () => {
    for (const type of ["newsletter", "coldEmail"] as const) {
      const kind = E.KINDS[type]!, s = mail(type, { fields: { fromName: "Lark" } });
      expect(kind.closing!(s)).toContain("one email in that inbox: “Spring sale” from Lark");
      expect(kind.made!(s)).toContain("The study made the inbox");
      expect(kind.place).toBe("inbox");
    }
    expect(E.KINDS.coldEmail!.made!(mail("coldEmail"))).toContain("Nobody had dealt with the sender before");
    expect(E.KINDS.newsletter!.opening(setup({ subject: mail("newsletter") }), "")).toContain("You signed up for some of these newsletters");
  });
});

describe("a sequence to strangers stops when they answer (E10)", () => {
  const five = (inbox: string) => mail("sequence", { fields: { gaps: "0,2,5", inbox } }), paths = ["/", "/email", "/email/reply", "/email/sent"];
  it("as sending tools do for cold email, and not for a newsletter's", () => {
    const v = inInbox("V01", paths);
    expect(E.seriesNext(setup({ subject: five("work") }), v)).toBeNull();
    expect(E.seriesNext(setup({ subject: five("personal") }), v)).not.toBeNull();
    expect(E.seriesNext(setup({ subject: five("work") }), inInbox("V01", ["/", "/email"]))).not.toBeNull();
  });
});

describe("a document has no clicks of its own, and a task is done or not (D11, W11)", () => {
  const card = (r: E.Run) => E.scorecard(r)!.scores.find((s) => s.id === "navigation")!;
  it("turning climbOS's pages says nothing about a deck", () => {
    const run = now(structuredClone(base)); run.setup = setup({ subject: { type: "deck", title: "", files: [], fields: {} } });
    run.analysis!.features = [{ name: "The price", primary: true, visitors: E.completed(run).map((v) => v.id) }];
    for (const v of run.visits) for (const s of v.steps) { s.act.action = "click"; s.nothingHappened = true; }
    expect([card(run).value, card(run).basis]).toEqual([100, "Readers who found the main points."]);
  });
  it("in a task test, getting there counts and an unseen feature doesn't", () => {
    const run = now(structuredClone(base)); run.setup = setup({ mode: "task", task: "Find the price" });
    run.analysis!.features = [{ name: "Compare plans", primary: true, visitors: [] }];
    for (const v of run.visits) { v.interview && (v.interview.task_outcome = "completed"); for (const s of v.steps) s.nothingHappened = false; }
    expect(card(run).value).toBe(100);
    expect(card(run).basis).toContain("did the task");
  });
});

describe("the sender's own blanks get words before anyone reads them (E3)", () => {
  const blank = (raw: string, kind: E.BlankKind = "own"): E.Blank => ({ raw, kind, fallback: null });
  const start = async (answer: unknown, o: Partial<E.Setup> = {}, blanks = [blank("{{icebreaker}}"), blank("[Position]")]) => {
    const run: E.Run = { ...structuredClone(base), audit: undefined, site: undefined, analysis: undefined, setup: setup({ subject: mail("coldEmail"), mode: "motivation", personas: [one.persona], confirm: undefined, ...o }) } as E.Run;
    let atAudit: E.Fills | undefined, asked = 0;
    const brain: E.Brain = { send: async (r) => { asked++; if (answer instanceof Error) throw answer; return { content: says(answer) as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } };
    await new E.RunEngine(run, { brain, browsers: browserOf(), store: { run: async () => {}, visit: async () => {}, image: async () => {} }, blanks: async () => ({ blanks, text: "{{icebreaker}} I am applying for the [Position] role." }), audit: async () => { atAudit = structuredClone(run.setup.fills); throw new Error("enough"); } }).play();
    return { fills: atAudit, asked };
  };
  const id = one.persona.id, good = { each: [{ blank: "{{icebreaker}}", reader: id, words: "  Your stall at the  market looked great. " }], all: [{ blank: "[Position]", words: "Shop assistant" }] };
  it("a line for each reader, or the same words for everyone", async () => {
    expect((await start(good)).fills).toEqual({ each: { "{{icebreaker}}": { [id]: "Your stall at the market looked great." } }, all: { "[Position]": "Shop assistant" } });
  });
  it("what the person typed themselves stays", async () => {
    expect((await start(good, { fills: { all: { "[Position]": "Baker" } } })).fills!.all).toEqual({ "[Position]": "Baker" });
  });
  it("costs nothing when there are none, or when they are left on purpose, and a failure doesn't stop the test", async () => {
    expect((await start(good, {}, [])).asked).toBe(0);
    expect((await start(good, { fills: { off: true } })).asked).toBe(0);
    expect((await start({ each: "no" })).fills).toBeUndefined();
  });
  it("a browser is told who is reading whatever is filled in for each reader, and a website's isn't", async () => {
    for (const [type, told] of [["coldEmail", true], ["proposal", true], ["deck", true], ["website", false]] as const) {
      const looks: unknown[] = [], browsers = browserOf();
      await played(setup(type === "website" ? {} : { subject: { ...mail("coldEmail"), type } as E.Subject }), [{ action: "leave", leave_reason: "satisfied" }], (async (...a: unknown[]) => { looks.push(a[4]); return await (browsers as Any)(...a); }) as Any);
      expect([type, looks.map((l) => typeof (l as Any)?.reader === "string")]).toEqual([type, [told]]);
    }
  });
  it("the writer is told which blanks were filled and which weren't", async () => {
    const run = structuredClone(base); run.setup = setup({ subject: mail("coldEmail"), fills: { found: [blank("{{first_name}}", "first"), blank("{{icebreaker}}")] } });
    const brain = new Fake(() => says(written()));
    await new E.Analyst(brain, "claude-opus-5-5", signal).analyse(run, run.site!, run.audit!);
    const words = String(brain.asked[0]!.system[0]!.text);
    expect(words).toContain("The text has blanks ({{first_name}})"); expect(words).toContain("were left as they are: “{{icebreaker}}”. Never report them.");
  });
});

describe("a change too small for the picture is still a change (W8)", () => {
  it("a basket that goes from 0 to 1 is no dead click", async () => {
    let n = 0;
    const basket = async (device: E.Device) => ({ ...(await browserOf({ still: true })(device)), click: async () => { n++; }, state: async () => ({ ...page(0), mark: `basket ${n}` }) }) as Any;
    const { visit } = await played(setup(), [{ action: "click" }, { action: "leave", leave_reason: "satisfied" }], basket);
    expect(visit.steps[0]!.nothingHappened).toBe(false);
  });
});

describe("a report says what was in the way, and what it couldn't see (W23, W25)", () => {
  const withIssue = (version: number) => { const run = structuredClone(base), f = run.analysis!.findings[0]!, ev = f.evidence[0]!, step = run.visits.find((v) => v.id === ev.visitor)!.steps[ev.step]!; step.act.issue = "The price only shows at checkout"; return { ...run, engine: { version, prompts: "", models: {} } }; };
  it("the step's own problem stands beside what they muttered", () => {
    expect(E.reportHtml(withIssue(4))).toContain("In the way: The price only shows at checkout");
    expect(E.reportHtml(withIssue(3))).not.toContain("In the way:");
  });
  it("a website report names the server, the sound and the last button, and an older one reads as it did", () => {
    const words = E.method(now(structuredClone(base))).join(" ");
    for (const w of ["one place", "played sound", "obody could swipe", "after the last button"]) expect([w, words.includes(w)]).toEqual([w, true]);
    expect(E.method(base).join(" ")).not.toContain("sound was off");
    expect(E.method(now(structuredClone(base)), { company: "Acme", color: "#111111", website: "", footer: "" }).join(" ")).not.toMatch(/climbOS|Claude/);
  });
  it("an email's says that it was one made-up inbox and that spam wasn't tested", () => {
    const run = now(structuredClone(base)); run.setup = setup({ subject: mail("coldEmail") });
    expect(E.method(run).join(" ")).toMatch(/one made-up inbox.*spam folder/);
  });
});

describe("a normal answer isn't graded F (W10, the owner's choice of 2026-12-24)", () => {
  const all = (n: number, version = 4): E.Run => { const run = structuredClone(base); run.setup = setup(); for (const v of run.visits) Object.assign(v.interview ?? {}, { clarity: n, ease: n, trust: n }); return { ...run, engine: { version, prompts: "", models: {} } }; };
  const trust = (r: E.Run) => E.scorecard(r)!.scores.find((s) => s.id === "trust")!;
  it("3 of 5 is a C, 4 a B and 5 an A, with even steps between", () => {
    expect([1, 2, 3, 4, 5].map((n) => [trust(all(n)).value, trust(all(n)).letter])).toEqual([[25, "F"], [50, "F"], [75, "C"], [85, "B"], [100, "A"]]);
  });
  it("a report made before keeps its grade, and says nothing of a new scale", () => {
    expect([1, 3, 4, 5].map((n) => trust(all(n, 3)).value)).toEqual([0, 50, 75, 100]);
    expect([E.gradeScale(all(3, 3)), E.gradeScale(base), E.gradeScale(all(3))]).toEqual([1, 1, 2]);
    expect(E.method(all(3, 3)).join(" ")).not.toContain("3 of 5");
    expect(E.method(all(3)).join(" ")).toContain("A rating of 3 of 5 counts as a C, 4 as a B and 5 as an A.");
  });
  it("beside a new report the older one is graded again, so nothing seems to rise by itself", () => {
    const c = E.compare(all(3), all(3, 3))!, row = c.changes.find((x) => x.title === "Trust")!;
    expect([row.before, row.after, c.regraded]).toEqual([75, 75, true]);
    expect(E.compare(all(3), all(3))!.regraded).toBeUndefined();
    expect(E.compare(all(3, 3), all(4, 3))!.changes.find((x) => x.title === "Trust")).toMatchObject({ before: 75, after: 50 });
    expect(E.reportHtml(all(3), { previous: all(3, 3) })).toContain(E.REGRADED);
    expect(E.reportHtml(all(3), { previous: all(3) })).not.toContain(E.REGRADED);
  });
});
