// Which side of a comparison stood out: by clicks for search ads, by opens for emails, by grade for everything else. It says what happened in the test and never what will.
import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { completed, personas, sideNames, versionsVerdict, versus, versusFigures, versusHtml, versusMany, versusManyFigures, type Run, type Visit } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as Run, one = completed(base)[0]!, SCENE = "https://scene.climbos.invalid";
/** `people` finished, and the first `did` of them clicked the ad or opened the email. The first `noticed` noticed the ad. */
const side = (type: string, people: number, did: number, o: { noticed?: number; words?: string } = {}): Run => {
  const who = personas.slice(0, people), yes = type === "searchAd" ? "/ad/own" : "/email";
  return {
    ...base, setup: { ...base.setup, personas: who, subject: { type: type as "searchAd", title: type === "searchAd" ? "emergency plumber" : (o.words ?? "Hello"), files: [], fields: { headlines: `${o.words ?? "Fast repairs"}\nOpen today\nCall us`, descriptions: "We fix pipes.\nSee our prices.", seed: "one" } } },
    analysis: { ...base.analysis!, understood: who.map((_, i) => `V${i}`) },
    visits: who.map((persona, i): Visit => ({ ...one, id: `V${i}`, persona, interview: { ...one.interview!, noticed: i < (o.noticed ?? people) }, steps: (i < did ? ["/", yes] : ["/"]).map((p, n) => ({ ...one.steps[0]!, index: n, url: SCENE + p, stoppedAt: undefined })) })),
  };
};
const ad = (people: number, did: number, o = {}) => side("searchAd", people, did, o), mail = (people: number, did: number, o = {}) => side("newsletter", people, did, o);
const text = (html: string) => html.replace(/<style>.*?<\/style>/gs, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1");
const h1 = (html: string) => /<h1>(.*?)<\/h1>/.exec(html)?.[1];
const FORECAST = /will (?:get|click|open|win|perform)|winner|\bwins?\b|more likely|expect|better ad/i;

describe("versionsVerdict", () => {
  test("search ads go by clicks, emails by opens, a website by its grade", () => {
    expect(versionsVerdict([ad(10, 2), ad(10, 7), ad(10, 3)])).toEqual({ side: 1, by: "clicks", close: false });
    expect(versionsVerdict([mail(10, 8), mail(10, 3)])).toEqual({ side: 0, by: "opens", close: false });
    expect(versionsVerdict([base, base])).toEqual({ side: null, by: "grade", close: true });
    const worse: Run = { ...base, visits: base.visits.map((v) => (v.interview ? { ...v, interview: { ...v.interview, clarity: 1, ease: 1, trust: 1, would_return: 1 } } : v)) };
    expect(versionsVerdict([worse, base])).toEqual({ side: 1, by: "grade", close: false });
  });
  test("a tie at the top has no side", () => {
    expect(versionsVerdict([ad(10, 5), ad(10, 5), ad(10, 1)]).side).toBeNull();
    expect(versionsVerdict([ad(10, 0), ad(10, 0)]).side).toBeNull();
  });
  test("compares shares of the people who finished, not how many did it", () => expect(versionsVerdict([ad(10, 4), ad(5, 3)]).side).toBe(1));
  test("a small difference is too close to call: under 3 people, or under a fifth of them", () => {
    expect(versionsVerdict([ad(5, 1), ad(5, 3)])).toMatchObject({ side: 1, close: true });
    expect(versionsVerdict([ad(5, 1), ad(5, 4)])).toMatchObject({ side: 1, close: false });
    expect(versionsVerdict([ad(20, 8), ad(20, 11)])).toMatchObject({ side: 1, close: true });
    expect(versionsVerdict([ad(20, 8), ad(20, 12)])).toMatchObject({ side: 1, close: false });
  });
  test("since engine 5 a side is only named when a gap that size is unlikely by chance in a group that size", () => {
    const now = (r: Run): Run => ({ ...r, engine: { version: 5, prompts: "", models: {} } }), close = (a: Run, b: Run) => versionsVerdict([now(a), now(b)]).close;
    // The four numbers are what Fisher's exact test gives: 0.37, 0.07, 0.02 and 0.02.
    expect([close(ad(10, 4), ad(10, 7)), close(ad(10, 2), ad(10, 7)), close(ad(10, 1), ad(10, 7)), close(ad(10, 2), ad(10, 8))]).toEqual([true, true, false, false]);
    expect([close(ad(50, 10), ad(50, 19)), close(ad(50, 10), ad(50, 20)), close(ad(5, 0), ad(5, 4)), close(ad(5, 0), ad(5, 3)), close(mail(3, 0), mail(3, 3))]).toEqual([true, false, false, true, true]);
    // A side keeps its lead, so the page can say who had more. An earlier test keeps the rule it was read by.
    expect(versionsVerdict([now(ad(10, 2)), now(ad(10, 7))])).toEqual({ side: 1, by: "clicks", close: true });
    expect(versionsVerdict([ad(10, 2), ad(10, 7)]).close).toBe(false);
  });
  test("what is too close to call is said so, and no count is marked as the best", () => {
    const now = (r: Run): Run => ({ ...r, engine: { version: 5, prompts: "", models: {} } }), two = versusFigures(now(ad(10, 4)), now(ad(10, 7)), "versions"), three = versusManyFigures([ad(10, 4), ad(10, 7), ad(10, 3)].map(now), undefined, "versions");
    for (const html of [two, three]) { expect(h1(html)).toBe("Too close to call"); expect(text(html)).toContain("clicks, but a gap this small can happen by chance in a group this size. Clicked the ad:"); }
    expect(text(three)).not.toContain("7 of 10 best");
    const clear = versusManyFigures([ad(10, 1), ad(10, 9), ad(10, 2)].map(now), undefined, "versions");
    expect(h1(clear)).toBe("Option A got the most clicks in this test");
    expect(text(clear)).toContain("9 of 10 best");
  });
  test("an email from before its counts were kept goes by the grade, as the score of real results does", () => expect(versionsVerdict([mail(10, 8), mail(10, 3)], false).by).toBe("grade"));
  test("without anyone who finished a side there is nothing to call", () => expect(versionsVerdict([ad(10, 5), ad(0, 0)])).toMatchObject({ side: null }));
});

describe("search ad versions", () => {
  test("are the original and its options", () => expect(sideNames(ad(3, 1), ad(3, 1), "versions", [ad(3, 1)])).toEqual(["Original", "Option A", "Option B"]));
  test("three sides: the clicks decide, with the counts and the figures above the grades", () => {
    const html = versusManyFigures([ad(10, 2, { words: "Leak fixed" }), ad(10, 7, { words: "Plumber in 30 min" }), ad(10, 3)], undefined, "versions"), said = text(html);
    expect(h1(html)).toBe("Option A got the most clicks in this test");
    expect(said).toContain("Clicked the ad: Original 2 of 10, Option A 7 of 10, Option B 3 of 10.");
    expect(html.indexOf("What searchers did on the results page")).toBeLessThan(html.indexOf("Grades side by side"));
    expect(said).toContain("Plumber in 30 min");
    expect(said).toContain("They don’t predict click-through rate, cost per click or conversions.");
    expect(said).toContain("The same searchers");
    expect(said).not.toMatch(FORECAST);
    expect(said).not.toMatch(/visitor|<small>yours|Pressed a final button|come back|coming back/i);
  });
  test("two sides, the original ahead", () => {
    const html = versusFigures(ad(10, 8), ad(10, 1), "versions");
    expect(h1(html)).toBe("The original got more clicks in this test");
    expect(text(html)).not.toMatch(FORECAST);
  });
  test("says plainly when it is too small to call, and when nothing stood out", () => {
    const close = versusFigures(ad(10, 4), ad(10, 6), "versions"), tie = versusManyFigures([ad(10, 4), ad(10, 4), ad(10, 1)], undefined, "versions");
    expect(h1(close)).toBe("Too close to call");
    expect(text(close)).toContain("Option A got more clicks, but the difference is too small to call.");
    expect(h1(tie)).toBe("No side stood out");
  });
  test("a side with no grade is compared by clicks all the same, with the reason", () => {
    const seen = ad(10, 5), missed = ad(10, 0, { noticed: 1 }), why = "Option A has no grade: too few searchers noticed the ad.";
    expect(versus(seen, missed)!.rows).toEqual([]);
    expect(versusMany([seen, missed, seen], "versions")).not.toBeNull();
    for (const html of [versusFigures(seen, missed, "versions"), versusManyFigures([seen, missed, seen], undefined, "versions"), versusHtml(seen, missed, "versions"), versusHtml(seen, missed, "versions", { more: [seen] })]) {
      expect(text(html)).toContain(why);
      expect(text(html)).toContain("What searchers did on the results page");
      expect(html).not.toMatch(/NaN|undefined|null/);
    }
    expect(h1(versusFigures(seen, missed, "versions"))).toBe("The original got more clicks in this test");
    const none = versusFigures(missed, missed, "versions");
    expect(text(none)).toContain("Original and Option A have no grade: too few searchers noticed the ad.");
    expect(h1(none)).toBe("No side stood out");
    expect(text(versusFigures(ad(10, 0, { noticed: 0 }), missed, "versions"))).not.toContain("No searcher finished both sides");
  });
  test("ratings are of the searchers who noticed the ad on every side", () => {
    const said = text(versusFigures(ad(10, 2, { noticed: 6 }), ad(10, 8, { noticed: 9 }), "versions"));
    expect(said).toContain("Of 6 searchers who noticed the ad on both sides, 0 rated Original higher, 0 rated Option A higher, and 6 saw little difference.");
  });
  test("a side nobody finished", () => {
    const html = versusFigures(ad(10, 2), ad(0, 0), "versions");
    expect(h1(html)).toBe("No side stood out");
    expect(text(html)).toContain("Nobody finished Option A, so the clicks can’t be compared.");
  });
  test("different people finished each side: the counts say whom they are of", () => expect(text(versusFigures(ad(10, 2), ad(6, 5), "versions"))).toContain("Original 2 of 10, Option A 5 of 6. Each count is of everyone who finished that side."));
  test("with the original deleted, the options keep their names", () => {
    const html = versusHtml(ad(10, 8), ad(10, 1), "versions", { names: ["Option A", "Option B"] });
    expect(h1(html)).toBe("Option A got more clicks in this test");
    expect(html).toContain("<title>climbOS comparison: Option A and Option B</title>");
    expect(text(html)).not.toMatch(/original/i);
  });
  test("the file is named by its sides, and markup in a headline stays text", () => {
    const x = ad(3, 1, { words: "<img src=x onerror=alert(1)>" }), html = versusHtml(x, x, "versions", { more: [x] });
    expect(html).toContain("<title>climbOS comparison: Original, Option A, Option B</title>");
    expect(html).not.toContain("<img src=x");
  });
});

describe("email versions", () => {
  test("the opens decide, and the ratings follow", () => {
    const two = versusFigures(mail(10, 2), mail(10, 8), "versions"), many = versusManyFigures([mail(10, 2), mail(10, 8), mail(10, 3)], undefined, "versions");
    expect(h1(two)).toBe("Option A was opened by more readers in this test");
    expect(h1(many)).toBe("Option A was opened by the most readers in this test");
    expect(text(many)).toContain("Opened the email: Original 2 of 10, Option A 8 of 10, Option B 3 of 10.");
    expect(text(two)).toContain("10 saw little difference");
    expect(versus(mail(10, 2), mail(10, 8))!.close).toBe(false);
    expect(text(two)).not.toMatch(FORECAST);
  });
  test("an older pair keeps the words it had", () => {
    expect(h1(versusFigures(mail(10, 2), mail(10, 8), "versions", undefined, { counted: false }))).toBe("Too close to call");
    expect(h1(versusManyFigures([mail(10, 2), mail(10, 8), mail(10, 3)], undefined, "versions", { counted: false }))).toBe("Too close to call");
    expect(text(versusHtml(mail(10, 2), mail(10, 8), "versions", { counted: false }))).not.toContain("Opened the email:");
  });
});
