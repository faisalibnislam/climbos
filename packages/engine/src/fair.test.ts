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
    for (const w of ["stops the button that would send", "nobody submitted", "United States", "Sound is off", "swipe", "own slip"]) expect(words).toContain(w);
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
