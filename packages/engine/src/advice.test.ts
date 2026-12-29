// What code holds advice against: points the owner closed, points that were dealt with, and rules the business keeps. And what a quote may look like.
import { describe, expect, it } from "vitest";
import { bansIn, breaksRule, sameAdvice, saysForbidden } from "./advice.ts";
import * as E from "./index.ts";

const HOME = "https://shop.example/", TEXT = "Hello there. Hurry, 10% off today and tomorrow for everyone who orders. From $289. Bye.";
const material: E.ReviewMaterial = { title: "", url: HOME, text: TEXT, shots: [{ id: "S1", device: "desktop", at: "top" }] }, page: E.ReviewAsk = { kind: "page", url: HOME };
const point = (title: string, x: Partial<E.CriticPoint> = {}): E.CriticPoint => ({ kind: "change", title, why: "Nobody can tell", do: `${title} in the headline`, quote: "Hello there", screen: "", effort: "day", ...x });
const take = (points: E.CriticPoint[], x: object = {}) => ({ verdict: "It is clear.", first: "Name the reader.", points, ...x }), signal = new AbortController().signal, none = new Map([["S1", new Uint8Array([1])]]);
/** Answers in order, the last one again and again. */
function brain(answers: unknown[]) { const asked: E.Request[] = []; return { asked, send: async (r: E.Request) => { asked.push(structuredClone(r)); const a = answers[Math.min(asked.length, answers.length) - 1]; return { content: [{ type: "text", text: JSON.stringify(a) }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } }; }
const criticise = (b: unknown, ask: E.ReviewAsk, m = material) => E.criticise(b as never, "m", ask, m, "copy", none, signal);

describe("exact quotes", () => {
  it("stand whatever signs nobody sees are in the page, and however its accents are written", () => {
    for (const [q, t] of [["Versicherungsvertrag", "Ihr Versicherungs\u00advertrag ist da"], ["great jacket", "a great\u200b jacket"], ["café crème", "Le cafe\u0301 cre\u0300me"], ["Ver\u00adsicherung", "Die Versicherung kostet"], ["a jacket", "a\u2060 jacket\ufeff"]] as const) expect([q, E.inMaterial(q, t)]).toEqual([q, true]);
    for (const [q, t] of [["кот", "которых"], ["cote", "un côté"], ["sicherung", "Die Ver\u00adsicherung"]] as const) expect([q, E.inMaterial(q, t)]).toEqual([q, false]);
  });
  it("and Claude is given the text without them", () => { expect(E.outside("Ver\u00adsi\u200bche\ufeffrung cafe\u0301")).toBe("Versicherung café"); expect(E.reviewTold(page, { ...material, text: "Haft\u00adpflicht" })).toContain("Haftpflicht"); });
});
describe("a point the owner closed", () => {
  const closed: E.Closed[] = [{ title: "Say who makes it", do: "Name the makers on the first screen", quote: "", on: HOME }, { title: "Drop the discount", do: "Take it out", quote: "10% off today", on: HOME }], ask = { ...page, closed };
  it("doesn't come back on a screen, with a longer quote or in nearly the same words", async () => {
    const again = [point("Say who makes it", { quote: "", screen: "S1" }), point("Drop the discount", { quote: "Hurry, 10% off today and tomorrow for everyone who orders" }), point("Tell who is behind it", { do: "Name the makers on the very first screen", quote: "Hello there" })];
    expect((await criticise(brain([take([...again, point("Show the price sooner", { quote: "From $289." })])]), ask)).points.map((p) => p.title)).toEqual(["Show the price sooner"]);
  });
  it("and another one about the same thing is kept", async () => { const other = [point("Say who it is for"), point("Hide the discount from new visitors", { do: "Move it to the cart", quote: "Hello there" })]; expect((await criticise(brain([take(other)]), ask)).points).toHaveLength(2); });
  it("isn't put first either: what is left is", async () => {
    const b = brain([take([point("Say who it is for")], { first: "Drop the discount." })]); expect((await criticise(b, ask)).first).toBe("Say who it is for"); expect(b.asked).toHaveLength(1);
  });
});
describe("a point stands in one place", () => {
  const before = (points: Partial<E.Before["points"][number]>[]): E.Before => ({ uuid: "u", title: "t", date: 1, kind: "page", closed: [], points: points.map((p, n) => ({ ref: `copy ${n + 1}`, title: "The price comes late", do: "Show the price at the top", quote: "From $289.", on: HOME, ...p })) });
  const compare = (now: string, points: E.CriticPoint[], b = before([{}])) => E.compareReviews(brain([{ points: [{ number: 1, now, quote: "", same: "" }] }]) as never, "m", page, material, [{ critic: "offer", verdict: "", first: "", points }], b, signal);
  it("one that is asked for again isn't fixed and new", async () => { expect(await compare("fixed", [point("The price comes late", { do: "Move it up", quote: "From $289." })])).toMatchObject({ points: [{ now: "still", same: "offer 1", words: "From $289." }], fresh: [] }); });
  it("about the same words, in other words", async () => { expect(await compare("unclear", [point("Show what it costs first", { do: "Bring the price to the top", quote: "From $289" })])).toMatchObject({ points: [{ same: "offer 1" }], fresh: [] }); });
  it("something else about the same words is new", async () => { expect(await compare("fixed", [point("Add the currency’s name", { do: "Write US dollars", quote: "From $289." })])).toMatchObject({ points: [{ now: "fixed" }], fresh: ["offer 1"] }); });
});
describe("a rival whose name is an ordinary word", () => {
  const rival = (url: string) => ({ ...material, rivals: [{ id: "R1", url, title: "", text: "Coats" }] }), left = (title: string, url: string, why = "It is slow.") => E.provenPoints([point(title, { why, do: "Move it" })], rival(url)).length;
  it("doesn't make good points fall", () => { for (const t of ["Clear, but late", "Clear words win", "Make It Clear And Short"]) expect([t, left(t, "https://clear.com/")]).toEqual([t, 1]); expect(left("Simple beats clever", "https://www.simple.com/")).toBe(1); });
  it("and is still heard where it is the rival", () => { for (const t of ["Clear says it sooner", "Clear’s page is faster", "Say more than Clear does", "clear.com says it sooner"]) expect([t, left(t, "https://clear.com/")]).toEqual([t, 0]); expect(left("Ridgeline says more", "https://www.ridgeline.co.uk/")).toBe(0); expect(left("Ridgeline, but warmer", "https://ridgeline.com/")).toBe(0); });
});
describe("rules the business keeps", () => {
  const brief = "What you sell: Jackets\nRules we keep: We never discount. No countdowns, no emojis.\nWe don’t name rivals. Never more than one email a week. We always answer within a day.", bans = bansIn(brief);
  it("plain bans are known, and nothing else is taken for one", () => { expect(bans.map((b) => b.rule)).toEqual(["We never discount", "No countdowns", "no emojis", "We don’t name rivals"]); expect(bansIn("What you sell: No countdowns")).toEqual([]); expect(bansIn(undefined)).toEqual([]); });
  it("advice that asks for it is heard, and advice that only speaks of it isn't", () => {
    for (const t of ["Offer a discount to first buyers.", "Discount the second jacket.", "Give new buyers 10% off.", "Add a countdown above the button.", "Name your rivals in a table.", "Put an emoji in the subject line."]) expect([t, breaksRule(t, bans)]).toEqual([t, expect.any(String)]);
    for (const t of ["Say that you never discount.", "Take the countdown out.", "Explain why there is no discount.", "Name the walkers in the headline.", "Show the price first.", "Don’t name rivals.", "Drop the emojis."]) expect([t, breaksRule(t, bans)]).toEqual([t, null]);
    expect(breaksRule("Make the ad shorter.", bansIn("Rules we keep: No ads"))).toBeNull(); expect(breaksRule("Add a call to action.", bansIn("Rules we keep: We never call"))).toBeNull();
  });
  it("what goes against one is dropped, and a critic with nothing else is asked again", async () => {
    const ask = { ...page, brief }, bad = point("Offer a discount"), good = point("Say who it is for");
    const b = brain([take([bad]), take([good])]); expect((await criticise(b, ask)).points.map((p) => p.title)).toEqual(["Say who it is for"]); expect(JSON.stringify(b.asked[1]!.messages)).toContain("We never discount");
    const c = brain([take([bad, good], { first: "Offer a discount." })]), got = await criticise(c, ask); expect(got.points.map((p) => p.title)).toEqual(["Say who it is for"]); expect(got.first).toBe("Say who it is for"); expect(c.asked).toHaveLength(1);
    // Without the rule it is ordinary advice.
    expect((await criticise(brain([take([bad, good])]), page)).points).toHaveLength(2);
  });
  it("the chair too", async () => {
    const v = (first: string, next: string[] = []) => ({ do_first: first, why: "Both say so.", rests_on: ["copy 1"], next, disagreements: [], agree: [], watch: "" }), takes = [{ critic: "copy" as const, ...take([point("Say who it is for")]) }], conclude = (b: unknown) => E.conclude(b as never, "m", { ...page, brief }, material, takes, signal);
    const b = brain([v("Add a countdown"), v("Name the reader")]); expect((await conclude(b)).do_first).toBe("Name the reader"); expect(b.asked).toHaveLength(2);
    const c = brain([v("Add a countdown.", ["Offer a discount.", "Show the price."])]); expect(await conclude(c)).toMatchObject({ do_first: "Say who it is for", next: ["Show the price."] });
  });
  it("and new words of Copy desk", () => {
    const text = "We make jackets. See them here.", rivals = bansIn("Rules we keep: We never mention rivals"); expect(saysForbidden("Our jackets are warm", text, bans)).toBeNull(); expect(saysForbidden("Our rivals sleep", text, rivals)).toBe("We never mention rivals"); expect(saysForbidden("Our rivals", "Our rivals sleep.", rivals)).toBeNull();
    const got = E.soundCopy({ verdict: "Fine.", changes: [{ now: "See them here.", around: "", new: "Our rivals sleep.", title: "Say more", why: "It is clearer." }], opening: { now: "", around: "", options: [] }, keep: [] }, E.copyMaterial(text), { form: "ad", goal: "x", brief: "Rules we keep: We never mention rivals" }); expect(got).toMatchObject({ why: expect.stringContaining("We never mention rivals") });
  });
});
it("two points ask for the same in the same title or nearly the same words", () => {
  const p = (title: string, d = "x") => ({ title, do: d }); expect(sameAdvice(p("Say who it is for."), p("say who it is for"))).toBe(true); expect(sameAdvice(p("Show the price first"), p("Hide the price"))).toBe(false); expect(sameAdvice(p(""), p(""))).toBe(false);
});
