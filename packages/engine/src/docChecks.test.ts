// The free checks of documents: each one's warning and an ordinary case, and four ordinary documents that pass.
import { describe, expect, it } from "vitest";
import { docChecks, DOCX, jobChecks, PDF, PPTX, pressChecks, type Check, type DocFacts, type Subject } from "./index.ts";

const file = (mime: string) => [{ name: "a", mime, size: 1, asset: "a" }];
const subject = (type: Subject["type"], mime: string | null = PDF, fields: Record<string, string> = {}, over: Partial<Subject> = {}): Subject => ({ type, title: "Larkfield", files: mime ? file(mime) : [], fields, ...over });
const sheet = (text: string, over: Partial<DocFacts["sheets"][number]> = {}) => ({ title: text.slice(0, 20), words: text.split(/\s+/).filter(Boolean).length, text, smallest: 0.04, ...over });
const facts = (texts: string[], over: Partial<DocFacts> = {}): DocFacts => ({ drawn: true, total: texts.length, shown: texts.length, scanned: false, embedded: 0, hidden: 0, sheets: texts.map((t) => sheet(t)), ...over });
const text = (n: number) => Array.from({ length: n }, (_, i) => ["the", "team", "bakes", "bread", "with", "care"][i % 6]).join(" ");
const of = (checks: Check[], id: string) => { const c = checks.find((x) => x.id === id); return c && [c.result, c.detail]; };
const result = (checks: Check[], id: string) => checks.find((x) => x.id === id)?.result;
const deck = (f: DocFacts, mime: string | null = PDF) => docChecks(subject("deck", mime), f);
const BRIEF = "Reply to accept. The offer and your terms are here.";

describe("every document", () => {
  it("has no checks without facts, no weight, and never a fail", () => {
    for (const type of ["deck", "proposal", "onePager"] as const) {
      expect(docChecks(subject(type))).toEqual([]);
      for (const f of [facts([""], { scanned: true }), facts([]), facts(Array.from({ length: 30 }, () => text(400)), { total: 90, hidden: 3, embedded: 2, drawn: false }), facts(["x"])]) for (const mime of [PDF, PPTX, DOCX, null]) {
        const all = docChecks(subject(type, mime, { form: "caseStudy" }), f);
        expect(all.length).toBeGreaterThan(3);
        for (const c of all) expect([c.weight, ["layout", "substance"].includes(c.area), c.result === "fail", /NaN|undefined|Infinity/.test(JSON.stringify(c))]).toEqual([0, true, false, false]);
        expect(new Set(all.map((c) => c.id)).size).toBe(all.length);
      }
    }
  });
  it("says how it was shown, and calls only a PowerPoint or Word file one", () => {
    expect(of(deck(facts(["Hi"])), "look")).toEqual(["pass", "Shown as designed."]);
    const office = "Uploaded as a PowerPoint or Word file, so people saw its words and pictures without the design. Export a PDF to test the real look.";
    expect(of(deck(facts(["Hi"], { drawn: false }), PPTX), "look")).toEqual(["notChecked", office]);
    const pasted = of(deck(facts(["Hi"], { drawn: false }), null), "look")!;
    expect(pasted[0]).toBe("notChecked");
    expect(pasted[1]).toMatch(/^Pasted as text/);
    expect(pasted[1]).not.toMatch(/PowerPoint|Word/);
  });
  it("says what wasn't shown", () => {
    expect(of(deck(facts(["Hi"], { total: 45, shown: 30 })), "cut")).toEqual(["warning", "Only the first 30 of 45 were shown."]);
    expect(result(deck(facts(["Hi"])), "cut")).toBe("pass");
    expect(of(deck(facts(["Hi"], { hidden: 2, embedded: 1 })), "pictures")).toEqual(["warning", "2 pictures are in a format climbOS can’t show, such as EMF or SVG, and were left out."]);
    expect(of(deck(facts(["Hi"], { hidden: 1 })), "pictures")![1]).toMatch(/^1 picture is /);
    expect(of(deck(facts(["Hi"], { embedded: 2 })), "pictures")).toEqual(["notChecked", "2 embedded files weren’t opened."]);
    expect(result(deck(facts(["Hi"])), "pictures")).toBe("pass");
  });
  it("a scan is told so once, and not blamed for words nobody could read", () => {
    const f = facts(["", "", ""], { scanned: true });
    for (const s of [subject("deck"), subject("proposal"), subject("onePager", PDF, { form: "caseStudy" })]) {
      const all = docChecks(s, f);
      expect(all.filter((c) => c.result === "warning").map((c) => c.id)).toEqual(["readable"]);
      for (const id of ["next", "price", "proof", "titles", "wordy", "small", "length"]) if (all.some((c) => c.id === id)) expect([id, result(all, id)]).toEqual([id, "notChecked"]);
    }
    expect(of(docChecks(subject("onePager", "image/png"), facts([""], { scanned: true })), "readable")![1]).toMatch(/^This is a picture/);
    expect(result(deck(facts(["Hi"])), "readable")).toBe("pass");
  });
  it("looks for a next step at the end", () => {
    const end = (...t: string[]) => of(deck(facts(t)), "next");
    const none = ["warning", "The end names no next step and no way to reach you."];
    expect(end(text(9), text(9), text(9))).toEqual(none);
    expect(end("Call us with your questions", text(9), text(9), text(9))).toEqual(none);
    for (const t of ["ada@larkfield.example", "www.larkfield.example", "Next steps", "+44 20 7946 0958", "(555) 010-4477"]) expect([t, end(text(9), t)![0]]).toEqual([t, "pass"]);
    expect(end(text(9), "The plan for 2024-2026 and 2026-12-22 with your team")![0]).toBe("warning");
    // The words are only looked for in English, and the end of a cut file was never read.
    expect(end("Wir backen Brot", "Melden Sie sich bei uns")![0]).toBe("notChecked");
    expect(result(deck(facts([text(9)], { total: 45, shown: 30 })), "next")).toBe("notChecked");
    expect(result(docChecks(subject("onePager"), facts(["Contact the team", text(5), text(5), text(5)])), "next")).toBe("pass");
  });
});

it("doesn't call something missing when a long page was only read in part", () => {
  const long = { ...facts([]), total: 1, shown: 1, sheets: [sheet(text(600), { words: 1200 })] };
  expect(result(docChecks(subject("onePager", PDF, { form: "caseStudy" }), long), "next")).toBe("notChecked");
  expect(result(docChecks(subject("onePager", PDF, { form: "caseStudy" }), long), "proof")).toBe("notChecked");
  expect(result(docChecks(subject("proposal"), long), "price")).toBe("notChecked");
});

describe("a deck", () => {
  it("counts slides, words, small text and titles", () => {
    const many = (n: number) => deck(facts(Array.from({ length: n }, () => text(20))));
    expect(of(many(21), "slides")).toEqual(["warning", "21 slides. People who are sent a deck rarely get past 15 to 20."]);
    expect(result(many(20), "slides")).toBe("pass");
    const wordy = deck(facts([text(75), text(76)])).find((c) => c.id === "wordy")!;
    expect([wordy.result, wordy.examples]).toEqual(["warning", ["Slide 2: 76 words"]]);
    expect(result(deck(facts([text(75)])), "wordy")).toBe("pass");
    const small = (n: number | null, mime = PDF) => deck({ ...facts(["Hi"], { drawn: mime === PDF }), sheets: [sheet("Hi", { smallest: n })] }, mime).find((c) => c.id === "small")!;
    expect([small(0.02).result, small(0.02).examples, small(0.025).result, small(null).result, small(null, PPTX).result]).toEqual(["warning", ["Slide 1"], "pass", "notChecked", "notChecked"]);
    const titles = (missing: number) => result(deck({ ...facts([]), sheets: Array.from({ length: 6 }, (_, i) => sheet("Hi", { title: i < missing ? " " : "T" })) }), "titles");
    expect([titles(2), titles(3)]).toEqual(["pass", "warning"]);
    for (const id of ["price", "length", "pages", "proof"]) expect(result(many(3), id)).toBeUndefined();
  });
});

describe("a proposal", () => {
  const all = (f: DocFacts) => docChecks(subject("proposal"), f);
  it("looks for a price and measures the reading", () => {
    expect(of(all(facts(["Hello", "It costs $4,800"])), "price")).toEqual(["pass", "A price is on page 2."]);
    for (const p of ["4.800 €", "£95", "EUR 300", "1200 USD", "¥5000"]) expect([p, result(all(facts([p])), "price")]).toEqual([p, "pass"]);
    expect(of(all(facts([text(20)])), "price")).toEqual(["warning", "No price found in the text. If the price is in a picture, people can still see it."]);
    expect(result(all(facts([text(20)], { total: 40, shown: 30 })), "price")).toBe("notChecked");
    expect(of(all(facts(Array.from({ length: 10 }, () => text(460)))), "length")).toEqual(["warning", "4,600 words, about 20 minutes to read. Move what a decision doesn’t need to an appendix."]);
    expect(result(all(facts([text(4000)])), "length")).toBe("pass");
  });
});

describe("a one-pager", () => {
  const all = (form: string, f: DocFacts, mime: string | null = PDF) => docChecks(subject("onePager", mime, { form }), f);
  const pages = (n: number) => facts(Array.from({ length: n }, () => text(30)));
  it("is held to the length of what it is", () => {
    expect([2, 3].map((n) => result(all("onePager", pages(n)), "pages"))).toEqual(["pass", "warning"]);
    expect([4, 5].map((n) => result(all("caseStudy", pages(n)), "pages"))).toEqual(["pass", "warning"]);
    expect(result(all("leadMagnet", pages(25)), "pages")).toBeUndefined();
    expect(of(all("onePager", { ...pages(3), drawn: false }, null), "pages")![1]).toMatch(/^About 3 pages/);
    expect([600, 601].map((n) => result(all("onePager", facts([text(n)])), "wordy"))).toEqual(["pass", "warning"]);
    expect(result(all("caseStudy", facts([text(900)])), "wordy")).toBeUndefined();
  });
  it("a case study needs a number behind its result", () => {
    for (const p of ["Up 40%", "3x faster", "2 × the sales", "Saved $900"]) expect([p, result(all("caseStudy", facts([p])), "proof")]).toEqual([p, "pass"]);
    expect(of(all("caseStudy", facts([text(9)])), "proof")![1]).toMatch(/^No number backs the result\./);
    expect(result(all("onePager", facts([text(9)])), "proof")).toBeUndefined();
  });
});

describe("a job post", () => {
  const post = (over: { title?: string; text?: string; fields?: Record<string, string> } = {}) => jobChecks({ type: "jobPost", title: over.title ?? "Night baker", text: over.text ?? `${text(200)}. Apply with your CV.`, files: [], fields: { company: "Larkfield", pay: "£30,000", place: "Leeds", ...over.fields } });
  it("checks the title, the pay and the place", () => {
    for (const title of ["x".repeat(61), "NIGHT BAKER", "Bread ninja", "Sales Rockstars"]) expect([title, result(post({ title }), "title")]).toEqual([title, "warning"]);
    for (const title of ["Night baker", "RN, ICU", "VP R&D"]) expect([title, result(post({ title }), "title")]).toEqual([title, "pass"]);
    expect(of(post({ fields: { pay: "" } }), "pay")).toEqual(["warning", "No pay is shown. Many job seekers skip a post without it, and some places require it."]);
    expect(result(post({ fields: { pay: "" }, text: "From $20 an hour" }), "pay")).toBe("pass");
    expect(result(post({ fields: { place: "" } }), "place")).toBe("warning");
    expect(result(post({ fields: { place: "", where: "remote" } }), "place")).toBe("pass");
  });
  it("checks the length, the list of requirements and how to apply", () => {
    expect([99, 100, 900, 901].map((n) => result(post({ text: text(n) }), "length"))).toEqual(["warning", "pass", "pass", "warning"]);
    const list = (n: number, head = "Requirements") => `${text(9)}\n\n${head}:\n\n${"- a thing you know\n".repeat(n)}\nWhat we offer\n${"- a perk\n".repeat(12)}`;
    expect([10, 11].map((n) => result(post({ text: list(n) }), "requirements"))).toEqual(["pass", "warning"]);
    expect(result(post({ text: list(11, "## What you bring") }), "requirements")).toBe("warning");
    expect(result(post({ text: `We have no formal requirements\n${"- a perk\n".repeat(12)}` }), "requirements")).toBe("pass");
    expect(result(post({ text: text(150) }), "apply")).toBe("warning");
    expect(result(post({ text: "Wir suchen einen Bäcker" }), "apply")).toBe("notChecked");
    expect(result(post(), "apply")).toBe("pass");
  });
  it("names the words that shut people out, and leaves ordinary ones alone", () => {
    const found = (t: string) => { const c = post({ text: t }).find((x) => x.id === "wording")!; return [c.result, ...c.examples]; };
    expect(found("You are a native English speaker")).toEqual(["warning", "native English speaker"]);
    expect(found("Join a young team of recent graduates. We work hard, play hard, and he will report to the chairman.")).toEqual(["warning", "young", "recent graduates", "he will", "chairman", "work hard, play hard"]);
    for (const t of ["You support young people in care", "He or she will report to the chair", "You'll audit the clients at Ernst & Young", "The youngest bakery in Leeds"]) expect([t, found(t)]).toEqual([t, ["pass"]]);
  });
});

describe("a press release", () => {
  const quote = "“We bake every loaf by hand and we always will,” said Ada Lark.";
  it("checks the headline, the quote, the contact and the length", () => {
    const all = (t: string, s = "Larkfield opens a bakery") => pressChecks(t, s);
    expect([100, 101].map((n) => result(all("", "x".repeat(n)), "headline"))).toEqual(["pass", "warning"]);
    expect(result(all(quote), "quote")).toBe("pass");
    expect(result(all('"We bake every loaf by hand and we always will," she said.'), "quote")).toBe("pass");
    expect(result(all("The “best bread” award"), "quote")).toBe("warning");
    expect(["press@larkfield.example", "+44 20 7946 0958", "On 2026-12-22 we open"].map((t) => result(all(t), "contact"))).toEqual(["pass", "pass", "warning"]);
    expect([149, 150, 800, 801].map((n) => result(all(text(n)), "length"))).toEqual(["warning", "pass", "pass", "warning"]);
  });
});

describe("ordinary documents", () => {
  const press = pressChecks(`${text(440)} “We bake every loaf by hand and we always will,” said Ada. Press contact: press@larkfield.example`, "Larkfield opens a bakery");
  it.each([
    ["a 12-slide deck", deck(facts([...Array.from({ length: 11 }, () => text(40)), `${text(36)} Contact ada@larkfield.example`]))],
    ["a 3-page proposal", docChecks(subject("proposal"), facts([text(300), "The price is $4,800", BRIEF]))],
    ["a job post", jobChecks({ type: "jobPost", title: "Night baker", text: `${text(415)}. Apply with your CV`, files: [], fields: { company: "Larkfield", pay: "£30,000", place: "Leeds" } })],
    ["a press release", press],
  ])("%s gets no fail and at most two warnings", (_name, checks) => {
    expect(checks.length).toBeGreaterThan(3);
    expect(checks.filter((c) => c.result === "fail")).toEqual([]);
    expect(checks.filter((c) => c.result === "warning").map((c) => c.id)).toEqual([]);
  });
});
