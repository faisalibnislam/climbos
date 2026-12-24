// What a real test of a one-page site got wrong in its report: visitor numbers in the prose, a jump down the page counted as a slow page, and "couldn't go on" over things nobody left for.
import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { confusingWords, pageMaps, settle, stoppedOver, why, wordsAndTrust, type Finding, type Run, type Step, type Visit } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as Run;
const HOME = "https://shop.example/";
type Part = { url?: string; issue?: string; comment?: string; scrolled?: number; pageHeight?: number; windowHeight?: number };
/** Visits V01, V02… made of these steps, on a computer, that ended because something was hard. */
function run(visits: Part[][]): Run {
  const r = structuredClone(base), v = r.visits[0]!, s = v.steps[0]!;
  r.setup.url = HOME;
  r.visits = visits.map((steps, n): Visit => ({
    ...structuredClone(v), id: `V0${n + 1}`, device: "desktop", leaveReason: "ran_out_of_patience", persona: { ...v.persona, name: ["Maya Thompson", "Robert Hayes", "Priya Nair"][n]!, need: "none" },
    steps: steps.map((p, index): Step => ({ ...structuredClone(s), index, url: p.url ?? HOME, pageTitle: "Shop", nothingHappened: false, scrolled: p.scrolled ?? 0, pageHeight: p.pageHeight ?? 4000, windowHeight: p.windowHeight ?? 800, screenshot: `${n}-${index}.jpg`, point: [100, 100], act: { ...s.act, action: "click", mood: "neutral", issue: p.issue ?? "", comment: p.comment ?? "Hm." } })),
  }));
  return r;
}
const finding = (title: string, visitors: string[], evidence: Finding["evidence"], more: Partial<Finding> = {}): Finding => ({ ...structuredClone(base.analysis!.findings[0]!), id: "F1", title, detail: "", visitors, evidence, shown: "yes", ...more });

describe("visitors have names in a report's words", () => {
  const r = run([[{}], [{}], [{}]]);
  const read = (detail: string, change: (x: Run) => void = () => {}) => {
    const x = structuredClone(r); change(x);
    return settle(x, { ...x.analysis!, headline: detail, summary: detail, groupNotes: [detail], findings: [finding("Prices", ["V01"], [{ visitor: "V01", step: 0 }], { detail, shownWhy: detail })] });
  };
  test("everywhere the writer used a number, and never where the number is data", () => {
    const a = read("V01 looked for a price. V02's quote (V01, V03) agreed."), said = "Maya looked for a price. Robert's quote (Maya, Priya) agreed.";
    expect([a.headline, a.summary, a.groupNotes[0], a.findings[0]!.detail, a.findings[0]!.shownWhy]).toEqual([said, said, said, said, said]);
    expect(a.findings[0]!.visitors).toEqual(["V01"]);
    expect(a.findings[0]!.evidence).toEqual([{ visitor: "V01", step: 0 }]);
  });
  test("two people with one first name are told apart by their whole names", () => {
    expect(read("V01 and V02 left, V03 stayed.", (x) => { x.visits[1]!.persona.name = "Maya Lind"; }).headline).toBe("Maya Thompson and Maya Lind left, Priya stayed.");
  });
  test("a number nobody has stays as it is", () => { expect(read("The V08 engine and V1.").headline).toBe("The V08 engine and V1."); });
});

describe("couldn't go on", () => {
  // As on the real site: faint text near the end, then an exit over something else.
  const steps = [{}, {}, {}, { issue: "Faint grey text in the hero is unreadable" }, { issue: "About page has no people, address or prices" }];
  test("isn't said over something they noted before they left over something else", () => {
    const r = run([steps]);
    expect(stoppedOver(r, r.visits[0]!, finding("Pale grey text and small targets", ["V01"], [{ visitor: "V01", step: 3 }]))).toBe(false);
    expect(stoppedOver(r, r.visits[0]!, finding("No prices anywhere", ["V01"], [{ visitor: "V01", step: 4 }]))).toBe(true);
  });
  test("is still said when the last thing they noted is the same problem, or nothing", () => {
    const same = run([[{}, {}, { issue: "Clicking the card does nothing" }, { issue: "The cards still do nothing when clicked" }]]), quiet = run([[{}, {}, { issue: "Clicking the card does nothing" }, {}]]);
    const f = finding("Cards look clickable but do nothing", ["V01"], [{ visitor: "V01", step: 2 }]);
    expect([stoppedOver(same, same.visits[0]!, f), stoppedOver(quiet, quiet.visits[0]!, f)]).toEqual([true, true]);
  });
  test("isn't guessed for someone who wasn't named when the second look agreed only in part", () => {
    const r = run([[{}, {}, {}], [{}, {}, {}]]), f = finding("Jargon", ["V01", "V02"], [{ visitor: "V01", step: 2 }]);
    expect(stoppedOver(r, r.visits[1]!, f)).toBe(true);
    expect(stoppedOver(r, r.visits[1]!, { ...f, shown: "partly" })).toBe(false);
    expect(stoppedOver(r, r.visits[0]!, { ...f, shown: "partly" })).toBe(true);
  });
});

describe("the page a problem is on", () => {
  const says = (r: Run, f: Finding) => why(r, f).points.filter((p) => p.includes("opened")).join("");
  const about = `${HOME}about`;
  test("counts everyone who opened any page it was seen on", () => {
    const r = run([[{}, { url: about }], [{}], [{ url: `${HOME}faq` }]]);
    expect(says(r, finding("Jargon", ["V01", "V02"], [{ visitor: "V01", step: 1 }, { visitor: "V02", step: 0 }]))).toBe("It’s on 2 pages, and 2 of 3 visitors opened at least one of them.");
    expect(says(r, finding("Jargon", ["V01"], [{ visitor: "V01", step: 1 }]))).toBe("It’s on a page 1 of 3 visitors opened.");
  });
  test("says nothing when fewer opened it than hit it", () => {
    const r = run([[{ url: about }], [{}], [{}]]);
    expect(says(r, finding("Jargon", ["V01", "V02"], [{ visitor: "V01", step: 0 }]))).toBe("");
  });
});

describe("a confusing word", () => {
  const with_ = (comment: string) => { const r = run([[{ comment }]]); r.visits[0]!.interview!.confusing_words = ["0 of 9 fixed"]; r.audit!.pages = [{ url: HOME, title: "Shop", text: "Welcome", loadSeconds: 1 }]; return r; };
  test("is placed where the visitor spoke of it when the checked text doesn't have it", () => {
    expect(confusingWords(with_("What does “0 of 9 fixed” mean?"))[0]!.pages).toEqual(["Shop"]);
  });
  test("isn't said to be on a page that wasn't checked when nobody knows", () => {
    const html = wordsAndTrust(with_("Hm."));
    expect(html).toContain("Not in the text of the checked pages");
    expect(html).not.toContain("wasn’t checked");
  });
});

describe("a site that swaps its whole screen behind one address", () => {
  const view = (url: string): Part => ({ url, scrolled: 0, pageHeight: 800 });
  test("each view gets a map of its own, so no click lands on another view's picture", () => {
    const all = pageMaps(run([[{ pageHeight: 24000 }, view(`${HOME}#work`), view(`${HOME}#how`)]]));
    expect(all.map((m) => [m.path, m.spots.length, m.full])).toEqual([["/", 1, null], ["/#work", 1, 800], ["/#how", 1, 800]]);
  });
  test("what nobody saw is still told for a device where the page is one page", () => {
    const r = run([[{ pageHeight: 24000 }, view(`${HOME}#work`)], [{}]]); r.visits[1]!.device = "phone";
    expect(pageMaps(r).map((m) => [m.path, m.device, m.full])).toEqual(expect.arrayContaining([["/", "desktop", null], ["/", "phone", 4000]]));
  });
  test("a jump down an ordinary page stays on its map", () => {
    const all = pageMaps(run([[{}, { url: `${HOME}#prices`, scrolled: 1600 }, { url: `${HOME}#prices`, scrolled: 2000 }]]));
    expect(all.map((m) => [m.path, m.height, m.full])).toEqual([["/", 2800, 4000]]);
  });
});
