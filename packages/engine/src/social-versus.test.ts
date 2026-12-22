// Versions of a social ad, a post and a set of banners side by side: which one more of the same people tapped, liked or clicked, in this test and never in the next.
import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { completed, feedVersus, KINDS, personas, sideNames, versionLabels, versionsVerdict, versus, versusFigures, versusHtml, versusManyFigures, type Run, type Subject, type Visit } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as Run, one = completed(base)[0]!, SCENE = "https://scene.climbos.invalid";
const DID: Record<string, string> = { socialAd: "/ad/own", socialPost: "/own/like", banner: "/ad/own/1", profile: "/follow" };
/** `people` were asked, and the first `did` of them tapped, liked or clicked. Those from `finished` on never finished. */
const side = (type: string, people: number, did: number, o: { noticed?: number; text?: string; headline?: string; finished?: (i: number) => boolean } = {}): Run => {
  const who = personas.slice(0, people);
  const subject: Subject = { type: type as Subject["type"], title: "Larkfield", text: type === "banner" ? undefined : (o.text ?? "Dry feet all winter"), files: [{ name: "boots.png", mime: "image/png", size: 1, asset: "a" }], fields: { feed: "photo", headline: o.headline ?? "", seed: "0a1b2c3d", sizes: "300x250" } };
  return {
    ...base, setup: { ...base.setup, personas: who, subject }, analysis: { ...base.analysis!, understood: who.map((_, i) => `V${i}`) },
    visits: who.map((persona, i): Visit => {
      const v: Visit = { ...one, id: `V${i}`, persona, interview: { ...one.interview!, noticed: i < (o.noticed ?? people) }, steps: (i < did ? ["/", DID[type]!] : ["/"]).map((p, n) => ({ ...one.steps[0]!, index: n, url: SCENE + p, stoppedAt: undefined })) };
      return o.finished && !o.finished(i) ? { ...v, status: { failed: { _0: "x" } }, interview: undefined } : v;
    }),
  };
};
const text = (html: string) => html.replace(/<style>.*?<\/style>/gs, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1");
const h1 = (html: string) => /<h1>(.*?)<\/h1>/.exec(html)?.[1];
const FORECAST = /will (?:get|click|tap|like|win|perform)|winner|\bwins?\b|more likely|expect|better (?:ad|post)/i;

describe("which version stood out", () => {
  test("versions are A, B and C", () => {
    for (const t of ["socialAd", "socialPost", "banner"]) expect(sideNames(side(t, 3, 1), side(t, 3, 1), "versions", [side(t, 3, 1)])).toEqual(["Version A", "Version B", "Version C"]);
  });
  test("ads and banners go by clicks, posts by who liked, commented or shared", () => {
    for (const t of ["socialAd", "banner"]) expect(versionsVerdict([side(t, 10, 2), side(t, 10, 7), side(t, 10, 3)]), t).toEqual({ side: 1, by: "clicks", close: false });
    expect(versionsVerdict([side("socialPost", 10, 8), side("socialPost", 10, 3)])).toEqual({ side: 0, by: "engaged", close: false });
    expect(versionsVerdict([side("profile", 10, 8), side("profile", 10, 3)]).by).toBe("grade");
  });
  test("a tie names no side, and a small difference is too close to call", () => {
    for (const t of ["socialAd", "socialPost", "banner"]) {
      expect(versionsVerdict([side(t, 10, 5), side(t, 10, 5), side(t, 10, 1)]).side, t).toBeNull();
      expect(versionsVerdict([side(t, 10, 0), side(t, 10, 0)]).side, t).toBeNull();
      expect(versionsVerdict([side(t, 10, 5), side(t, 10, 6)]), t).toMatchObject({ side: 1, close: true });
    }
  });
  test("only people who finished every side count", () => {
    // Four tapped the first, but three of them never finished the second.
    for (const t of ["socialAd", "socialPost", "banner"]) expect(versionsVerdict([side(t, 10, 4), side(t, 10, 7, { finished: (i) => i > 2 })]), t).toMatchObject({ side: 1 });
    const none = [side("socialAd", 4, 2, { finished: (i) => i < 2 }), side("socialAd", 4, 2, { finished: (i) => i > 1 })];
    expect(versionsVerdict(none)).toEqual({ side: null, by: "clicks", close: true });
    expect(text(versusFigures(none[0]!, none[1]!, "versions"))).toContain("Nobody finished every side");
  });
});

describe("the page", () => {
  test("three posts: who liked which, one row a person, above the grades, with what it can't tell", () => {
    const html = versusManyFigures([side("socialPost", 10, 2, { text: "Old words" }), side("socialPost", 10, 7, { text: "Fresh words" }), side("socialPost", 10, 3)], undefined, "versions"), said = text(html);
    expect(h1(html)).toBe("Version B, “Fresh words”, had the most viewers like, comment or share in this test");
    expect(said).toContain("Liked, commented or shared: Version A 2 of 10, Version B 7 of 10, Version C 3 of 10.");
    expect(html.indexOf("What viewers did in the feed")).toBeGreaterThan(0);
    expect(html.indexOf("What viewers did in the feed")).toBeLessThan(html.indexOf("Grades side by side"));
    for (const t of ["Fresh words", personas[9]!.name, KINDS.socialPost!.caveat!, "The same viewers met every version", "Could say what the post was for", "Would stop on its next one"]) expect(said).toContain(t);
    expect(said).not.toMatch(FORECAST);
    expect(said).not.toMatch(/visitor|website|<small>yours|final button|come back|coming back/i);
    expect(versusHtml(side("socialPost", 5, 2), side("socialPost", 5, 2), "versions", { more: [side("socialPost", 5, 2)] })).toContain("comparison: Version A, Version B, Version C</title>");
  });
  test("two ads say who tapped through, and an even result says so", () => {
    const html = versusFigures(side("socialAd", 10, 8, { headline: "Dry feet" }), side("socialAd", 10, 1), "versions");
    expect(h1(html)).toBe("Version A, “Dry feet”, was tapped through by more viewers in this test");
    expect(text(html)).toContain("Tapped through: Version A 8 of 10, Version B 1 of 10.");
    expect(text(html)).toContain("Dry feet");
    const even = versusFigures(side("socialAd", 10, 4), side("socialAd", 10, 4), "versions");
    expect(h1(even)).toBe("No side stood out");
    expect(text(even)).toContain("Version A 4 of 10, Version B 4 of 10");
  });
  test("versions are told apart by what differs between them", () => {
    const boots = { headline: "Wool-lined winter boots" }, many = (all: Run[]) => versionLabels(all);
    // The same headline on both sides names neither.
    const a = side("socialAd", 10, 8, { ...boots, text: "Dry feet all winter" }), b = side("socialAd", 10, 1, { ...boots, text: "Boots that last ten years" }), html = versusFigures(a, b, "versions");
    expect(many([a, b])).toEqual(["Dry feet all winter", "Boots that last ten years"]);
    expect(h1(html)).toBe("Version A, “Dry feet all winter”, was tapped through by more viewers in this test");
    expect(text(html)).toContain("Version B Boots that last ten years");
    expect(text(versusHtml(a, b, "versions"))).not.toContain("Wool-lined");
    // A headline comes first, and where two of three share one, the text tells those two apart.
    const c = side("socialAd", 10, 1, { headline: "Snow is no problem", text: "Dry feet all winter" });
    expect(many([a, c])).toEqual(["Wool-lined winter boots", "Snow is no problem"]);
    expect(many([a, b, c])).toEqual(["Wool-lined winter boots, Dry feet all winter", "Wool-lined winter boots, Boots that last ten years", "Snow is no problem"]);
    expect(text(versusManyFigures([a, b, c], undefined, "versions"))).toContain("Version C Snow is no problem");
  });
  test("long texts that begin alike are quoted from where they part", () => {
    const start = "We have made boots by hand in the same small workshop by the harbour since 1974, with the same two machines, and ", of = (end: string) => side("socialPost", 10, 3, { text: start + end });
    expect(versionLabels([of("today they are half price"), of("tomorrow we open a second shop")])).toEqual(["…today they are half price", "…tomorrow we open a second shop"]);
  });
  test("a long text is cut at a word", () => {
    const a = side("socialAd", 10, 8, { text: "Boots that last. Order today and get free returns for 60 days" }), b = side("socialAd", 10, 1, { text: "Dry feet" });
    expect(h1(versusFigures(a, b, "versions"))).toBe("Version A, “Boots that last. Order today and get free…”, was tapped through by more viewers in this test");
    const words = a.setup.subject!.text!;
    for (const n of [20, 33, 47, 48, 49, 60]) { const stem = versionLabels([a, b], n)[0]!.replace("…", ""); expect(words.startsWith(stem), stem).toBe(true); expect(words[stem.length] ?? " ", stem).toMatch(/[ .]/); }
    // Without spaces there is no word to end at.
    expect(versionLabels([side("socialAd", 3, 1, { text: "あ".repeat(60) }), b], 48)[0]).toBe(`${"あ".repeat(48)}…`);
  });
  test("a picture's name tells sides apart when the words don't, and nothing readable leaves the letter alone", () => {
    const a = side("socialAd", 10, 8), b = side("socialAd", 10, 1), other = { ...b, setup: { ...b.setup, subject: { ...b.setup.subject!, files: [{ ...b.setup.subject!.files[0]!, name: "snow.png" }] } } };
    expect(versionLabels([a, other])).toEqual(["boots.png", "snow.png"]);
    expect(versionLabels([a, b])).toEqual(["", ""]);
    const html = versusFigures(a, b, "versions");
    expect(h1(html)).toBe("Version A was tapped through by more viewers in this test");
    expect(html).not.toContain("<p class=rf-note></p>");
    expect(versionLabels([base, base])).toEqual(["", ""]);
  });
  test("nobody doing or noticing anything is said plainly, without a grade", () => {
    const quiet = (t: string) => side(t, 10, 0, { noticed: 0 });
    for (const [t, words] of [["socialAd", "Nobody tapped through on either side."], ["socialPost", "Nobody liked, commented or shared on either side."], ["banner", "Nobody clicked on either side."]] as const) {
      const html = versusFigures(quiet(t), quiet(t), "versions"), said = text(html);
      expect(h1(html), t).toBe("No side stood out");
      expect(said).toContain(words);
      expect(said).toContain(`Nobody noticed the ${t === "socialPost" ? "post" : "ad"} on either side.`);
      expect(said).toContain("have no grade");
      expect(said).not.toMatch(/NaN|undefined/);
    }
    expect(text(versusManyFigures([quiet("socialAd"), quiet("socialAd"), quiet("socialAd")], undefined, "versions"))).toContain("Nobody noticed the ad on any side.");
    const some = text(versusFigures(side("socialPost", 10, 5), quiet("socialPost"), "versions"));
    expect(some).toContain("No viewer noticed the post on both sides, so their ratings aren’t compared.");
  });
  test("people who missed a side are said to be left out of the counts", () => {
    const said = text(versusFigures(side("socialAd", 10, 9), side("socialAd", 10, 2, { finished: (i) => i > 1 }), "versions"));
    expect(said).toContain("Tapped through: Version A 7 of 8, Version B 0 of 8. Each count is of the 8 viewers who finished every side.");
  });
  test("someone who left before reaching one version says nothing about either", () => {
    // The first four tapped A, but two of them never had B on their screen.
    const a = side("socialAd", 10, 4), b = side("socialAd", 10, 0);
    b.visits = b.visits.map((v, i) => ({ ...v, onScreen: i > 1 }));
    expect(feedVersus([a, b])).toMatchObject({ sides: [{ clicked: 2 }, { clicked: 0 }], dropped: 2, gone: 2 });
    const said = text(versusFigures(a, b, "versions"));
    expect(said).toContain("Tapped through: Version A 2 of 8, Version B 0 of 8. Each count is of the 8 viewers who finished every side and reached it on each.");
    expect(said).toContain("2 viewers left out, because they didn’t finish every side or left before reaching it.");
    expect(versus(a, b)!.counts.at(-1)).toMatchObject({ title: "Tapped through", a: 2, b: 0, of: [8, 8] });
    const never = { ...b, visits: b.visits.map((v) => ({ ...v, onScreen: false })) };
    expect(versionsVerdict([a, never])).toEqual({ side: null, by: "clicks", close: true });
    const page = text(versusFigures(a, never, "versions"));
    expect(page).toContain("Nobody reached it on every side, so there is nothing to compare.");
    // Not reaching it says it all: nobody could have noticed it, and there is no count to show.
    expect(versus(a, never)!.counts.map((c) => c.title)).not.toContain("Tapped through");
    expect(page).not.toMatch(/Nobody noticed|No viewer noticed/);
    expect(text(versusManyFigures([never, never, never], undefined, "versions"))).not.toMatch(/Nobody noticed|No viewer noticed/);
  });
  test("each side without a grade has its own reason", () => {
    const missed = side("socialAd", 10, 0, { noticed: 0 }), left = { ...missed, visits: missed.visits.map((v) => ({ ...v, onScreen: false })) };
    expect(text(versusFigures(left, missed, "versions"))).toContain("Version A has no grade: too few viewers reached the ad. Version B has no grade: too few viewers noticed the ad.");
    expect(text(versusFigures(missed, missed, "versions"))).toContain("Version A and Version B have no grade: too few viewers noticed the ad.");
  });
  test("banners keep their caveat", () => {
    const html = versusFigures(side("banner", 10, 8), side("banner", 10, 2), "versions"), said = text(html);
    expect(h1(html)).toBe("Version A got more clicks in this test");
    for (const t of ["Clicked a banner: Version A 8 of 10, Version B 2 of 10.", KINDS.banner!.caveat!, "The same readers met both versions"]) expect(said).toContain(t);
    expect(said).not.toMatch(/visitor|final button/i);
    expect(versus(side("banner", 10, 8), side("banner", 10, 2))!.counts.at(-1)).toMatchObject({ title: "Clicked a banner", a: 8, b: 2 });
  });
});
