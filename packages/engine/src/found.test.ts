// What the site check found is never called missing, and a report says how people really left. Both came from the first real test on the credits version, 2026-12-24.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as E.Run, signal = new AbortController().signal;
const HOME = "https://studio.example/", ABOUT = "https://studio.example/about";
const page = (url: string, title: string, text: string): E.AuditPage => ({ ...base.audit!.pages[0]!, url, title, text });
const audit = (o: Partial<E.Audit> = {}): E.Audit => ({ checks: [], pages: [page(HOME, "Studio", "We design things. hello@studio.example"), page(ABOUT, "About us", "Studio is operated by\nMaple Works LLC, 52 Harbour Lane, Springfield, IL 62701.")],
  trust: [{ id: "contact", page: "Studio", example: "hello@studio.example" }, { id: "company", page: "About us", example: "Maple Works LLC" }, { id: "prices", page: "", example: "" }, { id: "returns", page: "", example: "" }, { id: "reviews", page: "", example: "" }], ...o });

describe("what the site check found on the pages", () => {
  it("names each sign, the page it is on and what it says, and leaves out what it didn't find", () => {
    expect(E.foundOnPages(audit())).toEqual(["A way to get in touch: “hello@studio.example”, on Studio", "Who runs it: a legal name or copyright line: “Maple Works LLC”, on About us", "A street address: “52 Harbour Lane”, on About us"]);
  });
  it("doesn't say the address twice when it is the way to get in touch", () => {
    const a = audit({ trust: [{ id: "contact", page: "About us", example: "52 Harbour Lane" }] });
    expect(E.foundOnPages(a)).toEqual(["A way to get in touch: “52 Harbour Lane”, on About us"]);
  });
  it("names every page it is on, so nobody advises adding it where it already is", () => {
    const foot = "© 2026 Studio · operated by\nMaple Works LLC, 52 Harbour Lane", a = audit({ trust: [{ id: "company", page: "Studio", example: "Maple Works LLC" }], pages: ["Studio", "About us", "Work", "Contact", "Prices"].map((t) => page(`${HOME}${t}`, t, `${t} ${t === "Contact" ? "" : foot}`)) });
    expect(E.foundOnPages(a)).toEqual(["Who runs it: a legal name or copyright line: “Maple Works LLC”, on Studio, About us, Work and 1 more page, in the footer already", "A street address: “52 Harbour Lane”, on Studio, About us, Work and 1 more page, in the footer already"]);
    a.pages = a.pages.slice(0, 2);
    expect(E.foundOnPages(a)[0]).toMatch(/on Studio and About us$/);
  });
  it("only calls it the footer when it ends three pages or more", () => {
    const long = "Words about the studio. ".repeat(100), line = "Maple Works LLC, 52 Harbour Lane", with_ = (text: (n: number) => string) => audit({ trust: [{ id: "company", page: "P0", example: "Maple Works LLC" }], pages: [0, 1, 2, 3].map((n) => page(`${HOME}${n}`, `P${n}`, text(n))) });
    expect(E.foundOnPages(with_(() => `${long}${line} Reject Accept`))[0]).toContain("in the footer already");
    expect(E.foundOnPages(with_(() => `${line}. ${long}`))[0]).not.toContain("footer");
    expect(E.foundOnPages(with_((n) => (n < 2 ? `${long}${line}` : long)))[0]).not.toContain("footer");
  });
  it("is empty when nothing was found, in another language, and in older reports", () => {
    expect(E.foundOnPages(audit({ trust: undefined }))).toEqual([]);
    expect(E.foundOnPages(audit({ pages: [page(HOME, "Studio", "In 3 Easy steps along the way")], trust: [{ id: "contact", page: "", example: "" }] }))).toEqual([]);
  });
});

/** What Claude was sent: its instructions and the material. */
async function sent(work: (a: E.Analyst) => Promise<unknown>) {
  const asked: E.Request[] = [], brain: E.Brain = { send: async (r) => { asked.push(structuredClone(r)); throw new Error("recorded"); } };
  await work(new E.Analyst(brain, "m", signal)).catch(() => {});
  const text = (v: unknown) => JSON.stringify(v).replaceAll("\\n", "\n");
  return { rules: text(asked[0]!.system), material: text(asked[0]!.messages) };
}
const writer = (a: E.Audit) => sent((x) => x.analyse(base, base.site!, a));
const second = (a: E.Audit) => sent((x) => x.secondLook({ ...structuredClone(base), audit: a }, base.analysis!, async () => null));

describe.each([["the writer", writer], ["the second look", second]])("%s", (_, ask) => {
  it("knows what the site check found, and must not call it missing", async () => {
    const { rules, material } = await ask(audit());
    expect(material).toContain("FOUND ON THE PAGES\n- A way to get in touch");
    expect(material).toContain("- A street address: “52 Harbour Lane”, on About us");
    expect(rules).toContain("hard to find");
  });
  it("is told nothing about it when the check found nothing", async () => {
    const { rules, material } = await ask(audit({ trust: undefined }));
    expect(material).not.toContain("FOUND ON THE PAGES");
    expect(rules).not.toContain("hard to find");
  });
});

describe("why a problem ranks where it does says how people left", () => {
  /** Five people who hit the same problem and left for these reasons. */
  const points = (...reasons: E.Leave[]) => {
    const run = structuredClone(base), v = E.completed(run)[0]!;
    run.visits = reasons.map((leaveReason, i) => ({ ...structuredClone(v), id: `V0${i + 1}`, leaveReason }));
    return E.why(run, { ...base.analysis!.findings[0]!, measured: undefined, visitors: run.visits.map((x) => x.id) }).points[1];
  };
  it("over trust or the price is not “none of them left over a problem”", () => {
    expect(points("satisfied", "lost_trust", "too_expensive")).toBe("1 of them left over trust and 1 over the price.");
    expect(points("satisfied", "lost_trust")).toBe("1 of them left over trust.");
    expect(points("satisfied", "bored")).toBe("1 of them left out of boredom.");
  });
  it("next to something hard, each reason has its own count", () => {
    expect(points("confused", "broken", "lost_trust", "too_expensive")).toBe("2 of them left because something was hard, 1 over trust and 1 over the price.");
  });
  it("everyone for one reason is “all of them”", () => {
    expect(points("lost_trust", "lost_trust")).toBe("All of them left over trust.");
    expect(points("confused", "frustrated")).toBe("All of them left because something was hard.");
  });
  it("one person on their own is “they”", () => {
    expect(points("lost_trust")).toBe("They left over trust.");
    expect(points("confused")).toBe("They left because something was hard.");
  });
  it("still says so when nobody left over anything", () => {
    expect(points("satisfied", "seen_enough", "not_for_me")).toBe("None of them left over a problem.");
    expect(points("satisfied")).toBe("They didn’t leave over it.");
  });
});

// Steps, reasons and citations as they were in the second test of airly.io on 2026-12-24.
describe("who couldn’t go on over a problem", () => {
  const banner: E.Finding = { ...base.analysis!.findings[0]!, title: "Cookie banner covers the wish box", detail: "The cookie banner sat over the input box.", visitors: ["V01", "V04", "V05"], evidence: [{ visitor: "V04", step: 0 }, { visitor: "V05", step: 0 }], severity: "low" };
  const visit = (id: string, leaveReason: E.Leave, task_outcome: E.TaskOutcome, issues: string[], path = ""): E.Visit => {
    const v = structuredClone(E.completed(base)[0]!);
    return { ...v, id, leaveReason, reachedAt: undefined, interview: { ...v.interview!, task_outcome }, steps: issues.map((issue, index) => ({ ...structuredClone(v.steps[0]!), index, url: `https://studio.example/${path}`, act: { ...v.steps[0]!.act, issue } })) };
  };
  const maya = ["Cookie banner covers the chat box", "No pricing visible up top", "", "Big decorative image with no info", "No pricing; heavy animations instead of info"];
  const run = (...visits: E.Visit[]): E.Run => ({ ...structuredClone(base), setup: { ...base.setup, goal: undefined }, visits });
  const others = [visit("V04", "task_done", "partly", ["Cookie banner covers the input box", "", "", ""]), visit("V05", "bot_check", "gave_up", ["Cookie banner covers part of the chat box and the logos", "", "", "The chat hangs and then asks for a human verification check"])];
  const over = (r: E.Run, id: string, f = banner) => E.stoppedOver(r, r.visits.find((v) => v.id === id)!, f);

  it("someone who noted it early and gave up later over something else wasn’t stopped by it", () => {
    const r = run(visit("V01", "not_for_me", "gave_up", maya), ...others);
    expect(over(r, "V01")).toBe(false);
    expect(E.measuredSeverity(r, banner)).toMatchObject({ hit: 3, stopped: 0 });
  });
  it("someone who noted it at the end was", () => {
    expect(over(run(visit("V01", "frustrated", "gave_up", ["", "", "", "", "The cookie banner covers the box and won’t close"]), ...others), "V01")).toBe(true);
  });
  it("someone who noted nothing isn’t guessed at when everyone who was cited went on", () => {
    expect(over(run(visit("V01", "not_for_me", "gave_up", ["", "", "", "", ""]), ...others), "V01")).toBe(false);
  });
  it("but still is when it ended the visit of someone who was cited", () => {
    const f = { ...banner, evidence: [{ visitor: "V04", step: 3 }] };
    expect(over(run(visit("V01", "frustrated", "gave_up", ["", "", "", "", ""]), ...others), "V01", f)).toBe(true);
    expect(over(run(visit("V01", "frustrated", "gave_up", ["", "", "", "", ""], "elsewhere"), ...others), "V01", f)).toBe(false);
  });
  it("a visit that ended at a bot check stopped over that, not over the website", () => {
    const f = { ...banner, title: "The chat never answers", evidence: [{ visitor: "V05", step: 3 }] };
    expect(over(run(...others), "V05", f)).toBe(false);
    expect(E.stopped(run(...others), others[1]!)).toBe(false);
  });
});

describe("every stored value has words of its own", () => {
  // Actions are only ever read by Claude, and an effort stands in the middle of a line.
  it("nobody reads a name such as gave_up", async () => {
    const { titles } = (await import("../shared/engine.json", { with: { type: "json" } })).default as unknown as { titles: Record<string, unknown> };
    const raw = Object.entries(titles).filter(([kind]) => kind !== "action" && kind !== "effort").flatMap(([kind, list]) => (Array.isArray(list) ? list as { id: string; title: string }[] : []).filter((t) => /_/.test(t.title) || !/^[\p{Lu}\d]/u.test(t.title)).map((t) => `${kind}: ${t.title}`));
    expect(raw).toEqual([]);
  });
});
