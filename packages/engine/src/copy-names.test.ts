// Which new words Copy desk lets through: ordinary words of the text's language, and no name, offer or number that nobody gave.
import { describe, expect, it } from "vitest";
import * as E from "./index.ts";

type Sent = E.Request;
const change = (now: string, to: string) => ({ now, around: "", new: to, title: "Say it", why: "It is clearer." });
const given = (changes: [string, string][]): E.CopyGiven => ({ verdict: "Short.", changes: changes.map(([a, b]) => change(a, b)), opening: { now: "", around: "", options: [] }, keep: [] });
/** The new words that are kept. */
const kept = (text: string, changes: [string, string][], form: E.CopyForm = "post", brief = "") => { const r = E.soundCopy(given(changes), E.copyMaterial(text), { form, goal: "x", brief }); return "why" in r ? r.why : r.value.changes.map((c) => c.new); };
const AD = "Unsere neue Jacke ist da.\nWarm, leicht und aus Wolle. Jetzt ansehen!", EDITS: [string, string][] = [["Unsere neue Jacke ist da.", "Eine Jacke für jeden Winter."], ["Jetzt ansehen!", "Schau sie dir im Laden an."]];

describe("short German texts", () => {
  it("keep changes with nouns the text hasn't used", () => {
    expect(kept(AD, EDITS, "ad")).toEqual(EDITS.map((e) => e[1]));
    const post: [string, string][] = [["Wir freuen uns, euch heute etwas Neues zu zeigen: Unsere Jacke ist wieder da.", "Unsere Jacke ist wieder da."], ["Sie ist warm, leicht und hält lange.", "Sie hält dich im Regen warm und wiegt fast nichts."], ["Schaut gern bei uns vorbei!", "Kommt im Laden vorbei und probiert sie an."]];
    expect(kept(post.map((p) => p[0]).join(" "), post)).toEqual(post.map((p) => p[1]));
    const mail: [string, string][] = [["wir freuen uns, Ihnen mitteilen zu dürfen, dass unsere Jacke wieder erhältlich ist.", "unsere Jacke ist wieder da."], ["Sie ist sehr warm und hält lange.", "Sie hält Sie den ganzen Winter warm."], ["Bei Fragen melden Sie sich gern bei uns.", "Haben Sie eine Frage? Antworten Sie einfach auf diese Mail."]];
    expect(kept(`Betreff: Neue Jacke\n\nLiebe Kundinnen und Kunden,\n\n${mail.map((m) => m[0]).join(" ")}\n\nViele Grüße\nAnna`, mail, "email")).toEqual(mail.map((m) => m[1]));
    expect(kept("Die Jacke ist warm.", [["Die Jacke ist warm.", "Mit der Jacke bleibst du Ende Januar warm."]])).toHaveLength(1);
  });
  it("still lose people and firms nobody named", () => {
    for (const t of ["Auch Anna Schmidt trägt sie.", "Sie gefällt sogar Julia.", "Auch Herr Weber trägt sie.", "Jetzt neu bei Nordwand GmbH.", "Die Marke Nordwand trägt sie auch.", "„Warm“, sagt Tobias."]) expect([t, kept("Die Jacke ist warm und wir nähen sie.", [["Die Jacke ist warm", t]])]).toEqual([t, expect.stringContaining("isn’t in the text or the brief")]);
  });
  it("and offers and numbers in their own language", () => {
    for (const t of ["Jetzt mit Rabatt.", "Der Versand ist kostenlos.", "Nur heute.", "Schon zwölf Winter lang warm."]) expect([t, kept("Die Jacke ist warm und wir nähen sie.", [["Die Jacke ist warm", t]])]).toEqual([t, expect.stringContaining("isn’t in the text or the brief")]);
    expect(kept("Notre veste est de retour pour vous.", [["Notre veste est de retour", "Livraison gratuite pour vous"]])).toMatch(/gratuite/);
    expect(kept("Nuestra chaqueta ha vuelto y es para ti.", [["Nuestra chaqueta ha vuelto", "Solo hoy, con descuento"]])).toMatch(/isn’t in the text/);
    expect(kept("Die Jacke ist warm und kostenlos genäht.", [["Die Jacke ist warm", "Kostenlos genäht"]])).toEqual(["Kostenlos genäht"]);
  });
});
describe("English", () => {
  it("days, months and the capitals of a button or a heading are no names", () => {
    for (const [text, now, to] of [["We ship on mondays only.", "We ship on mondays only.", "We ship every Monday."], ["We are open at weekends. Come and see us.", "Come and see us.", "Come and see us on Saturday or Sunday."], ["Outerwear for walkers\nDiscover more\nWe mend it.", "Discover more", "Shop Now"], ["Discover more", "Discover more", "See Our Jackets"], ["Our coats are back.\nMore", "More", "Back in March"]] as const) expect([to, kept(text, [[now, to]], "page")]).toEqual([to, [to]]);
  });
  it("but names in them are", () => {
    for (const to of ["Meet Eva Klein", "Loved By Zara", "Ask Julia", "As Worn By Eva Klein And Friends"]) expect([to, kept("Outerwear for walkers\nDiscover more\nWe mend it.", [["Discover more", to]], "page")]).toEqual([to, expect.stringContaining("isn’t in the text or the brief")]);
    expect(kept("We make jackets for you.", [["We make jackets", "Even Julia wears our jackets"]])).toMatch(/Julia/);
  });
});
describe("when no change holds up", () => {
  const ask: E.CopyAsk = { form: "ad", goal: "x" }, signal = new AbortController().signal, brain = (answers: E.CopyGiven[]) => { const asked: Sent[] = []; return { asked, send: async (r: Sent) => { asked.push(structuredClone(r)); return { content: [{ type: "text", text: JSON.stringify(answers[Math.min(asked.length, answers.length) - 1]) }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } }; };
  const bad = given([["We make jackets.", "Jackets for $99."]]), text = E.copyMaterial("We make jackets.\nCome and see them.");
  it("Claude is asked once more and never a third time, and the result says what happened", async () => {
    const b = brain([bad]), got = await E.improveCopy(b, "m", ask, text, signal);
    expect(b.asked).toHaveLength(2); expect(got).toMatchObject({ changes: [], first: null, dropped: 1 });
    const first = E.copyFirst(got); expect(first.do_first).toBe("Nothing to take over this time"); expect(first.why).toBe("1 suggestion was left out, because it didn’t fit your text or added something it doesn’t say. That is no verdict on your text."); expect(first.change).toBeNull();
  });
  it("a second answer that holds is used", async () => { const b = brain([bad, given([["We make jackets.", "We make warm jackets."]])]); expect((await E.improveCopy(b, "m", ask, text, signal)).changes.map((c) => c.new)).toEqual(["We make warm jackets."]); });
  it("a text with nothing to change is still called that", async () => { const got = await E.improveCopy(brain([given([])]), "m", ask, text, signal); expect(E.copyFirst(got)).toMatchObject({ do_first: "Leave it as it is", why: "Short." }); });
});
it("the changes to hand over have the line that was chosen, first", () => {
  const b = { verdict: "", first: 0, dropped: 0, keep: [], changes: [{ at: 20, now: "Discover more", new: "See the coats", title: "Name it", why: "w" }], opening: { at: 0, now: "Outerwear for walkers", options: [{ line: "Coats that last", why: "w" }] } } satisfies E.CopyBody;
  expect(E.changesSaid(b, [0], 0)).toBe("1. Change the top line\nNow: Outerwear for walkers\nNew: Coats that last\n\n2. Name it\nNow: Discover more\nNew: See the coats");
  expect(E.changesSaid(b, [], 0)).toContain("Coats that last"); expect(E.changesSaid(b, [0])).toBe("1. Name it\nNow: Discover more\nNew: See the coats");
});
it("a sum is the same with a point or a comma for its thousands, or with none", () => { for (const to of ["1000 € im Jahr.", "1.000 € im Jahr."]) expect(kept("Es kostet 1.000 € im Jahr.", [["Es kostet 1.000 € im Jahr.", to]])).toEqual([to]); expect(kept("It costs $1,000.", [["It costs $1,000.", "Only $100."]])).toMatch(/100/); });
