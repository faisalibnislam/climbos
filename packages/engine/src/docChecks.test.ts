// The free checks of documents: a case on each side of every limit, one for every phrase, currency and way to write a phone number, and one for every exception.
import { describe, expect, it } from "vitest";
import { docChecks, DOCX, jobChecks, PDF, PPTX, pressChecks, type Check, type DocFacts, type Subject } from "./index.ts";

const file = (mime: string) => [{ name: "a", mime, size: 1, asset: "a" }];
const subject = (type: Subject["type"], mime: string | null = PDF, fields: Record<string, string> = {}, over: Partial<Subject> = {}): Subject => ({ type, title: "Larkfield", files: mime ? file(mime) : [], fields, ...over });
const sheet = (text: string, over: Partial<DocFacts["sheets"][number]> = {}) => ({ title: "Plan", words: text.split(/\s+/).filter(Boolean).length, text, smallest: 0.04, ...over });
const facts = (texts: string[], over: Partial<DocFacts> = {}): DocFacts => ({ drawn: true, total: texts.length, shown: texts.length, scanned: false, embedded: 0, hidden: 0, sheets: texts.map((t) => sheet(t)), ...over });
// Ordinary writing that sets off none of the checks. It is cut to as many words as a test needs.
const PROSE = "Larkfield runs three small bakeries on the south side of the city. The ovens are lit before dawn and the first loaves reach the shelves while most of the street is still asleep. Our bakers shape everything by hand because a machine tears the dough and the crumb never recovers. The flour comes from a mill further up the valley and the salt from the coast. In winter the queue reaches the bridge and in summer it moves to the shade of the lime trees. Nobody here has ever called the work easy but few people leave".split(" ");
const text = (n: number) => Array.from({ length: n }, (_, i) => PROSE[i % PROSE.length]).join(" ");
const of = (checks: Check[], id: string) => { const c = checks.find((x) => x.id === id); return c && [c.result, c.detail]; };
const result = (checks: Check[], id: string) => checks.find((x) => x.id === id)?.result;
const examples = (checks: Check[], id: string) => checks.find((x) => x.id === id)!.examples;
const deck = (f: DocFacts, mime: string | null = PDF) => docChecks(subject("deck", mime), f);
const proposal = (f: DocFacts) => docChecks(subject("proposal"), f);
const skim = (form: string, f: DocFacts, mime: string | null = PDF) => docChecks(subject("onePager", mime, { form }), f);
const warns = "warning", passes = "pass", unknown = "notChecked";
/** Each text on its own row, so a failure names it. */
const each = (rows: string[], want: string, check: (t: string) => string | undefined) => expect(rows.map((t) => [t, check(t)])).toEqual(rows.map((t) => [t, want]));

describe("the pay when its field is empty", () => {
  const said = (text: string) => of(jobChecks(subject("jobPost", null, { pay: "" }, { title: "Baker", text })), "pay")!;
  it("quotes the amount it took for the pay, so a perk can't pass as one unseen", () => {
    for (const [text, amount] of [["Tuition help up to $5,250 per year.", "$5,250 per year"], ["Salary: 24,000 per year", "24,000 per year"], ["Earn up to 42k a year", "42k a year"], ["We pay £13 per hour.", "£13 per hour"], ["£2 per hour night premium, £13 per hour", "£13 per hour"]] as const)
      expect(said(text), text).toEqual([passes, `The post seems to show the pay: “${amount}”. The pay field is empty.`]);
    expect(of(jobChecks(subject("jobPost", null, { pay: "£24,000" }, { title: "Baker", text: "Tuition help up to $5,250 per year." })), "pay")).toEqual([passes, "The pay is shown."]);
  });
  it("knows a job or a team from an amount of something else", () => {
    each(["Sales assistant, £24,000 a year", "Customer service adviser: £24,000 a year", "Client account manager, £40k a year", "Grants officer £31,000 per year", "Rent officer, £28,000 a year", "Cost engineer, £45,000 a year", "Join our sales team for £12.60 an hour", "Customer support engineer, 45k a year"], passes, (t) => said(t)[0]);
    each(["Sales of £24,000 a year", "Our customers save £900 a year", "Client budgets of £40,000 a year", "Grants of £5,000 a year", "Rent is £900 a month", "The cost of the service is £45 a month", "Sales for the team were £24,000 a year"], unknown, (t) => said(t)[0]);
  });
});
describe("more ways to ask for the next step", () => {
  const ends = (t: string) => result(deck(facts([text(20), `${text(20)}. ${t}`])), "next");
  it("counts them", () => each(["Come and see us at stand 9", "Come to see our bakery", "We would love to hear from you", "Looking forward to hearing from you", "Order your sample box", "Order now"], passes, ends));
  it("and not what only sounds like them", () => each(["Customers come and see the ovens", "In order of size", "The order of the day", "Order in the kitchen matters", "They hear from bakers daily"], warns, ends));
});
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
    expect(of(deck(facts(["Hi"])), "look")).toEqual([passes, "Shown as designed."]);
    expect(of(deck(facts(["Hi"], { drawn: false }), PPTX), "look")).toEqual([unknown, "Uploaded as a PowerPoint or Word file, so people saw its words and pictures without the design. Export a PDF to test the real look."]);
    expect(of(deck(facts(["Hi"], { drawn: false }), null), "look")).toEqual([unknown, "Pasted as text, so people saw the words without a design. Upload a PDF to test the real look."]);
  });
  it("finds a way to reach the owner in a Word file's page header or footer, and says nobody was shown it", () => {
    const end = [text(20), text(20)], next = (edges?: string) => of(deck(facts(end, edges === undefined ? {} : { edges })), "next")!;
    expect(next("Larkfield Vans\nada@larkfield.example")).toEqual([passes, "The page header or footer says how to reach you. The people in this test weren’t shown it."]);
    expect(next("+44 20 7946 0000")[0]).toBe(passes);
    expect([next()[0], next("Page 2, confidential")[0], next("Visit report")[0]]).toEqual([warns, warns, warns]);
    expect(of(deck(facts([text(20), `${text(20)}. Call us.`], { edges: "ada@larkfield.example" })), "next")![1]).toBe("The end says what to do next or how to reach you.");
  });
  it("says that slide footers weren't read when a PowerPoint file shows no next step", () => {
    const f = facts([text(20), text(20)], { drawn: false }), next = (mime: string | null, x = f) => of(deck(x, mime), "next")![1];
    expect(next(PPTX)).toBe("climbOS found no next step or contact details on the slides. Slide footers weren’t read.");
    expect(next(PPTX, facts([text(20)], { drawn: false, trimmed: true }))).toContain("Slide footers weren’t read.");
    for (const mime of [PDF, null]) expect(next(mime)).not.toContain("footers");
    expect(next(PPTX, facts([`${text(20)}. Call us.`], { drawn: false }))).not.toContain("footers");
  });
  it("gives a slide that couldn't be read its own reason", () => {
    const one = deck(facts([text(20), "", text(20)], { drawn: false, unread: [2] }), PPTX), two = deck(facts([text(20), "", ""], { drawn: false, unread: [2, 3], trimmed: true }), PPTX);
    expect([of(one, "unread"), of(one, "trimmed"), of(one, "cut")]).toEqual([[warns, "Slide 2 couldn’t be read, so people saw it empty."], undefined, [passes, "All pages were shown."]]);
    expect([of(two, "unread")![1], of(two, "trimmed")![0]]).toEqual(["Slides 2 and 3 couldn’t be read, so people saw them empty.", warns]);
    expect(of(one, "next")).toEqual([unknown, "Slide 2 couldn’t be read, and the rest names no next step. Slide footers weren’t read."]);
    expect(of(deck(facts([text(20)], { drawn: false })), "unread")).toBeUndefined();
  });
  it("says when pages were shortened, and doesn't judge what may be missing", () => {
    const short = facts([text(20), text(20)], { trimmed: true });
    expect(of(deck(short), "trimmed")).toEqual([warns, "Some pages hold more than a test can show, so they were shortened or left empty."]);
    expect([of(deck(facts([text(20)])), "trimmed"), of(deck(short), "cut")]).toEqual([undefined, [passes, "All pages were shown."]]);
    expect([result(deck(short), "next"), result(proposal(short), "price"), result(proposal(short), "length"), result(skim("caseStudy", short), "proof"), result(deck(short), "wordy"), result(skim("onePager", short), "wordy")]).toEqual(Array(6).fill(unknown));
  });
  it("says what wasn't shown", () => {
    expect(of(deck(facts(["Hi"], { total: 45, shown: 30 })), "cut")).toEqual([warns, "Only the first 30 of 45 were shown."]);
    expect(of(deck(facts(["Hi"], { total: 30, shown: 30 })), "cut")).toEqual([passes, "All of it was shown."]);
    expect(of(deck(facts(["Hi"], { hidden: 2, embedded: 1 })), "pictures")).toEqual([warns, "2 pictures are in a format climbOS can’t show, such as EMF or SVG, and were left out."]);
    expect(of(deck(facts(["Hi"], { hidden: 1 })), "pictures")).toEqual([warns, "1 picture is in a format climbOS can’t show, such as EMF or SVG, and was left out."]);
    expect(of(deck(facts(["Hi"], { embedded: 2 })), "pictures")).toEqual([unknown, "2 embedded files weren’t opened."]);
    expect(of(deck(facts(["Hi"], { embedded: 1 })), "pictures")).toEqual([unknown, "1 embedded file wasn’t opened."]);
    expect(result(deck(facts(["Hi"])), "pictures")).toBe(passes);
  });
  it("a scan is told so once, and not blamed for words nobody could read", () => {
    const f = facts(["", "", ""], { scanned: true });
    for (const s of [subject("deck"), subject("proposal"), subject("onePager", PDF, { form: "caseStudy" }), subject("onePager", PDF, { form: "onePager" })]) {
      const all = docChecks(s, f);
      expect(all.filter((c) => c.result === warns).map((c) => c.id).filter((id) => id !== "pages")).toEqual(["readable"]);
      for (const id of ["next", "price", "proof", "titles", "wordy", "small", "length"]) if (all.some((c) => c.id === id)) expect([id, result(all, id)]).toEqual([id, unknown]);
    }
    // Pages with no word on them are the same to a reader, whoever says they are scanned.
    expect(result(deck(facts([""])), "readable")).toBe(warns);
    expect(of(skim("onePager", facts([""], { scanned: true }), "image/png"), "readable")![1]).toMatch(/^This is a picture/);
    expect(of(deck(f), "readable")![1]).toMatch(/^The pages are pictures/);
    expect(result(deck(facts(["Hi"])), "readable")).toBe(passes);
  });
  it("doesn't call something missing when a long page was only read in part", () => {
    const long = { ...facts([]), total: 1, shown: 1, sheets: [sheet(text(600), { words: 1200 })] };
    expect([result(skim("caseStudy", long), "next"), result(skim("caseStudy", long), "proof"), result(proposal(long), "price"), result(proposal(long), "next")]).toEqual([unknown, unknown, unknown, unknown]);
    // Only the end of a deck matters for its next step, so a long first page changes nothing.
    expect(result(proposal({ ...long, total: 4, shown: 4, sheets: [long.sheets[0]!, sheet(text(9)), sheet(text(9)), sheet(text(9))] }), "next")).toBe(warns);
  });
});

describe("the next step", () => {
  const ends = (t: string) => result(deck(facts([text(20), `${text(20)}. ${t}`])), "next");
  it("is found in the ways people ask for one", () => {
    each(["Contact Ada for the details.", "Call us on Monday.", "Book a tasting.", "Reply and we start in May.", "Schedule a tasting.", "Next step: a tasting.", "Next steps", "Get in touch.", "Email Ada.", "Send an e-mail to Ada.", "Talk to our bakers.", "Get started in May.", "Visit the bakery.", "Join our round.", "Try a loaf.",
      "Accept by Friday.", "Confirm the date.", "Approve the plan.", "Signature:", "Signed for Larkfield:", "Sign here", "Sign below to begin.", "Sign up in May.", "Sign and return this page.", "Sign the last page.", "Sign this page.", "Sign it by Friday."], passes, ends);
  });
  it("is an address or a phone number too", () => {
    each(["ada@larkfield.example", "http://larkfield", "https://larkfield", "www.larkfield.com", ...["com", "org", "net", "io", "co", "ai", "app", "dev", "eu", "co.uk", "uk", "de", "fr", "es", "nl", "ca", "com.au", "au", "example"].map((t) => `Larkfield, larkfield.${t}`)], passes, ends);
    each(["+44 20 7946 0958", "+1 (555) 010-4477", "(555) 010-4477", "(020) 7946 0958", "020 7946 0958", "030/12345678", "01.23.45.67.89", "555 010 4477", "555-010-4477", "555.010.4477", "(020)7946 0958", "(0207) 9460958"], passes, ends);
  });
  it("is found in the other ways people end a deck", () => {
    each(["Let's talk", "Let’s talk about spring.", "Let us meet in May.", "Start your free trial", "Start a free trial today.", "Request a quote", "Request your quote by May.", "Speak with our bakers.", "Speak to Ada.", "Drop us a line", "Drop me a line any time.", "Write to Ada at the mill.", "Scan the QR code", "Scan the code to order.", "Find us at the Saturday market", "Download the full price list", "Agreed by:", "Agreed by Larkfield: ____"], passes, ends);
    each(["larkfield.bakery", "www.larkfield.shop", "larkfield.studio/round", "Lark-field.cafe "], passes, (t) => ends(`\n${t}\nLarkfield`));
    each(["Ready to talk? Call us.", "Thank you Contact Ada", "CONTACT US", "Questions? Email me.", "• Book a tasting", "→ Visit our stall", "1. Reply by Friday", "Please call our kitchen.", "You can visit the bakery on Sundays.", "If it suits you, join our round.", "Contact", "Contact details", "Accept", "Interested? Just email us.", "Send us a note.", "Reach us at the mill", "Email Ada Lark today", "Schedule your tasting"], passes, ends);
  });
  it("isn't a word that only looks like asking", () => {
    each(["visit counts by week", "Every call was answered", "Contact centre costs fell", "Customers try us and stay"], warns, ends);
    each(["Visit counts by week", "Visits by week", "Call volumes doubled in May", "The last call was on Sunday.", "People who join us stay for years.", "We approve the flour each morning.", "Customers reply to the survey.", "Our signature loaf sells first.", "Each visit was logged.", "Email open rates rose.", "Download numbers rose.", "The street speaks to its bakers.", "Contact Centre Costs", "They book the same table.", "Bakers write to the mill each week.", "The rota was agreed by everyone.", "The lease was signed by both sides.", "Trial starts rose.", "Customers find us at the market.", "\nplan.pdf", "\nVersion 2.10", "\nRead me.md", "\ne.g.", "We talk to the mill weekly.", "Schedule", "Schedule and costs", "Email Marketing plan for the shop", "Visit Britain study of the coast"], warns, ends);
  });
  it("names the part that was read", () => {
    const said = (c: Check[]) => of(c, "next")![1];
    expect(said(deck(facts([text(9), text(9)])))).toBe("climbOS found no next step or contact details on the slides.");
    expect(said(deck(facts([text(9)])))).toBe("climbOS found no next step or contact details on the slide.");
    expect(said(proposal(facts(Array.from({ length: 5 }, () => text(9)))))).toBe("climbOS found no next step or contact details on the last three pages.");
    expect(said(skim("onePager", facts(Array.from({ length: 5 }, () => text(9)))))).toBe("climbOS found no next step or contact details on the pages.");
  });
  it("isn't a date, a number, a noun or part of a word", () => {
    each(["The plan covers 2024-2026.", "Prices held since 2026-12-22.", "On 01-02-2026 we open.", "We bake 1,200,300,400 crumbs.", "Part 7-0207946095812 is out.", "Part 02079460958123456 is out.", "Part 101.23.45.67.89 is out.", "Part 01.23.45.67.891 is out.", "Part 1555-010-4477 is out.", "Part 555-010-44771 is out.", "Part 90207946095 is out.", "Part +442079460958123456789 is out.", "The file is larkfield.common.", "They rebook nothing.", "They reschedules nothing.", "It is the sign the oven gives.", "It was a good sign for the street.", "A sign the oven is hot.", "Each sign and lamp was new.", "Notebooks were signalled.", "The bakery is recalled fondly.", "The loaf.Then the rolls."], warns, ends);
    each(["The good sign and lamp.", "The first sign the oven gives.", "There is no sign it rains.", "Look at every sign and lamp.", "Mind this sign and the lamp.", "It is a sure sign the oven is hot.", "It was a clear sign the oven is hot."], warns, ends);
  });
  it("is looked for on the last three pages, and anywhere in a one-pager", () => {
    const pages = (n: number) => facts(["Call us with your questions", ...Array.from({ length: n }, () => text(9))]);
    expect(of(deck(pages(2)), "next")).toEqual([passes, "The end says what to do next or how to reach you."]);
    expect(of(deck(pages(3)), "next")).toEqual([warns, "climbOS found no next step or contact details on the last three slides."]);
    expect(result(skim("onePager", pages(3)), "next")).toBe(passes);
  });
  it("isn't judged in another language, or when the end wasn't shown", () => {
    expect(result(deck(facts(["Wir backen Brot", "Melden Sie sich bei uns"])), "next")).toBe(unknown);
    const cut = { total: 45, shown: 30 };
    expect(of(deck(facts(["Call us", text(9)], cut)), "next")).toEqual([unknown, "The end wasn’t shown, so it wasn’t read."]);
    expect(result(skim("onePager", facts([text(9)], cut)), "next")).toBe(unknown);
    expect(result(skim("onePager", facts(["Call us", text(9)], cut)), "next")).toBe(passes);
  });
});

describe("a deck", () => {
  it("counts slides, words, small text and titles", () => {
    const many = (n: number) => deck(facts(Array.from({ length: n }, () => text(20))));
    expect(of(many(21), "slides")).toEqual([warns, "21 slides. People who are sent a deck rarely get past 15 to 20."]);
    expect(of(many(20), "slides")).toEqual([passes, "20 slides."]);
    const wordy = deck(facts([text(75), text(76)]));
    expect([of(wordy, "wordy"), examples(wordy, "wordy")]).toEqual([[warns, "1 slide has more than 75 words."], ["Slide 2: 76 words"]]);
    expect(of(deck(facts([text(76), text(90)])), "wordy")![1]).toBe("2 slides have more than 75 words.");
    expect(result(deck(facts([text(75)])), "wordy")).toBe(passes);
    const small = (n: number | null, mime = PDF) => deck({ ...facts(["Hi"], { drawn: mime === PDF }), sheets: [sheet("Hi", { smallest: n })] }, mime);
    expect([result(small(0.0249), "small"), examples(small(0.0249), "small"), result(small(0.025), "small"), result(small(null), "small"), result(small(0.01, PPTX), "small")]).toEqual([warns, ["Slide 1"], passes, unknown, unknown]);
    const two = (a: number, b: number) => of(deck({ ...facts([]), sheets: [sheet("Hi", { smallest: a }), sheet("Ho", { smallest: b })] }), "small")![1];
    expect([two(0.01, 0.01), two(0.01, 0.04)]).toEqual([expect.stringMatching(/^2 slides have /), expect.stringMatching(/^1 slide has /)]);
    const titles = (missing: number) => deck({ ...facts([]), sheets: Array.from({ length: 6 }, (_, i) => sheet("Hi", { title: i < missing ? " " : "T" })) });
    expect([result(titles(2), "titles"), examples(titles(2), "titles"), result(titles(3), "titles"), examples(titles(3), "titles")]).toEqual([passes, [], warns, ["Slide 1", "Slide 2", "Slide 3"]]);
    for (const id of ["price", "length", "pages", "proof"]) expect(result(many(3), id)).toBeUndefined();
  });
});

const AMOUNTS = ["$4,800", "€ 95", "95 €", "4.800 €", "£95", "¥5000", "₹40,000", "$45k", "45k €", ...["USD", "EUR", "GBP", "CAD", "AUD", "NZD", "CHF", "JPY", "INR", "SEK", "NOK", "DKK", "PLN", "SGD", "HKD", "AED", "ZAR", "BDT", "kr", "zł", "Rs", "Rs."].flatMap((c) => [`${c} 4800`, `4800 ${c}`]), "45k€", "45k USD", "4800USD", "900 dollars", "900euros", "1 dollar", "900 euros", "1 euro", "900 pounds", "1 pound", "900 Euro", "2k dollars", "1.200,-"];
const NOT_PRICES = ["We raised $4,800 last year.", "After raising $4,800 we moved.", "Our revenue was $4,800.", "With revenues of $4,800 we grew.", "Our funding of $4,800 came in May.", "The bakery was funded with $4,800.", "$4,800 was raised by the street.", ...["million", "m", "mn", "bn", "billion", " million", "M"].map((u) => `The market is worth $48${u} today.`), "Trays weigh 50 pounds.", "Each tray weighing 50 pounds is new.", "Bakers lift 50 pounds.", "Lifting 50 pounds is normal.", "Bakers carry 50 pounds.", "Carrying 50 pounds is normal.", "Bakers move 50 pounds.", "A tray can weigh 50 pounds.", "It takes 30 sek.", "We bake 4800 loaves.", "Room 48 euroboard", "Room 48 europe", "Type AEUR 48 oven", "Room 48 krill", "The market is worth $48k million today."];

describe("a proposal", () => {
  const price = (t: string) => result(proposal(facts([t])), "price");
  it("finds a price however it is written", () => {
    expect(of(proposal(facts(["Hello", "It costs $4,800"])), "price")).toEqual([passes, "An amount is on page 2."]);
    each(AMOUNTS.map((a) => `The whole round costs ${a} for the street.`), passes, price);
    // The heading a price stands under, and an amount in the sentence after another one.
    each(["Budget: $4,800", "We raised a new roof. It costs $4,800.", "Revenue grew. The round is $4,800.", "It costs $4,800. We raised a roof.", "We fundraised, so $4,800 is all.", "Unfunded, it is $4,800.", "The fundings page says $4,800.", "It costs 50 pounds, uncarry it.", "Weightless, moved for 50 pounds.", "Weights cost 50 pounds.", "Remove it for 50 pounds.", "We raised it.\nIt costs $4,800.", "It costs $500 monthly.", "The floor is $48 m² all in."], passes, price);
  });
  it("isn't misled by what a company raised or earns, or by a weight", () => {
    each(NOT_PRICES, warns, price);
    expect(of(proposal(facts([text(20)])), "price")).toEqual([warns, "No price found in the text. If the price is in a picture, people can still see it."]);
    expect(result(proposal(facts([text(20)], { total: 40, shown: 30 })), "price")).toBe(unknown);
  });
  it("looks 40 characters back and 25 on for what an amount is", () => {
    const gap = (n: number) => ` ${"a ".repeat(40)}`.slice(0, n - 1) + " ";
    each([`We raised${gap(34)}$4,800 today`, `It has $4,800${gap(19)}raised.`], warns, price);
    each([`We raised${gap(35)}$4,800 today`, `It has $4,800${gap(20)}raised.`], passes, price);
  });
  it("measures the reading", () => {
    expect(of(proposal(facts(Array.from({ length: 10 }, () => text(460)))), "length")).toEqual([warns, "4,600 words, about 20 minutes to read. Move what a decision doesn’t need to an appendix."]);
    expect([4000, 4001].map((n) => result(proposal(facts([text(n)])), "length"))).toEqual([passes, warns]);
    expect(of(proposal(facts([text(30)])), "length")![1]).toBe("30 words, about 1 minute to read.");
    // 230 words a minute: a word fewer in a minute would make it 18, and one more 17.
    expect([3909, 3910, 4025, 4024].map((n) => /about (\d+)/.exec(of(proposal(facts([text(n)])), "length")![1]!)![1])).toEqual(["17", "17", "18", "17"]);
    expect([4000, 4001].map((n) => result(proposal(facts([text(n)], { total: 40, shown: 30 })), "length"))).toEqual([unknown, warns]);
  });
});

describe("a one-pager", () => {
  const pages = (n: number) => facts(Array.from({ length: n }, () => text(30)));
  it("is held to the length of what it is", () => {
    expect([2, 3].map((n) => result(skim("onePager", pages(n)), "pages"))).toEqual([passes, warns]);
    expect(of(skim("onePager", pages(2)), "pages")![1]).toBe("2 pages.");
    expect([4, 5].map((n) => result(skim("caseStudy", pages(n)), "pages"))).toEqual([passes, warns]);
    expect(result(skim("leadMagnet", pages(25)), "pages")).toBeUndefined();
    expect(of(skim("onePager", pages(3)), "pages")![1]).toBe("3 pages. A one-pager reads best in 2 or fewer.");
    expect(of(skim("caseStudy", { ...pages(5), drawn: false }, null), "pages")![1]).toBe("About 5 pages. A case study reads best in 4 or fewer.");
    expect([600, 601].map((n) => result(skim("onePager", facts([text(n)])), "wordy"))).toEqual([passes, warns]);
    for (const form of ["caseStudy", "leadMagnet"]) expect(result(skim(form, facts([text(900)])), "wordy")).toBeUndefined();
  });
  const proof = (t: string) => result(skim("caseStudy", facts([t])), "proof");
  it("a case study needs a figure behind its result", () => {
    each(["Waste fell 40%.", "Waste fell 40 %.", "Waste fell 40 percent.", "Orders grew 3x.", "Now 2.5x faster.", "They got 2 × the orders.", "Saved $900.", "Raised $2 million.", "$900 saved", "Waste fell from 90 loaves to 12.", "Waste went from about 9 to only 2 a day.",
      ...["seconds", "minutes", "hours", "days", "weeks", "months", "years", "people", "customers", "users", "clients", "patients", "members", "visitors", "employees", "staff", "hour", "second", "minute", "day", "week", "month", "year", "customer", "user", "client", "patient", "member", "visitor", "employee"].map((u) => `The change gave them 12 ${u}.`), ...["more", "fewer", "extra", "new"].map((w) => `They have 12 ${w} customers.`)], passes, proof);
    each(["Waste halved.", "Orders tripled.", "Bookings doubled in a month", "Sales have quadrupled.", "They save 12 hours a week.", "Raised $2.5m."], passes, proof);
  });
  it("opening hours aren't a result", () => {
    each(["Open 24 hours.", "Open 24 hours a day.", "We are open 7 days a week.", "Open for 12 hours.", "The line is staffed 24 hours a day.", "The shop doubled as a cafe.", "A halved loaf is on the table."], warns, proof);
  });
  it("a size, a span of years or a page number isn't one", () => {
    each(["The poster is 20 x 30.", "The screen is 1920x1080.", "The box is 2×4.", "They ran it from 2019 to 2021.", "See page 12.", "Model 3xl oven", "The box is 20 x 30 x.", "The box is 2x4x now", "They ran it from 1998 to 2021.", "Sfrom 9 to 5", "Part 12 dayton", "Rated 5 percentile"], warns, proof);
    expect(of(skim("caseStudy", facts([text(9)])), "proof")).toEqual([warns, "climbOS found no figure for the result."]);
    expect(result(skim("caseStudy", facts([text(9)], { total: 40, shown: 30 })), "proof")).toBe(unknown);
    expect(result(skim("onePager", facts([text(9)])), "proof")).toBeUndefined();
    each(["Waste fell from 2019 loaves to 12.", "From 20195 loaves to 12."].slice(1), passes, proof);
  });
});

describe("a job post", () => {
  const post = (over: { title?: string; text?: string; fields?: Record<string, string> } = {}) => jobChecks({ type: "jobPost", title: over.title ?? "Night baker", text: over.text ?? `${text(200)}. Apply with your CV.`, files: [], fields: { company: "Larkfield", pay: "£30,000", place: "Leeds", ...over.fields } });
  const pay = (t: string) => result(post({ fields: { pay: "" }, text: t }), "pay");
  it("checks the title and the place", () => {
    each(["x".repeat(61), "NIGHT BAKER", "HEAD CHEF", "NURSE", "Bread ninja", "Bread rockstar", "Sales Rockstars", "Bread guru", "Bread wizard", "Sales superstar"], warns, (title) => result(post({ title }), "title"));
    each(["x".repeat(60), "Night baker", "RN, ICU", "RN, CHEF", "CHEF RN ICU", "RNA CHEF", "Preninja", "VP R&D", "Gurubaker", "24/7"], passes, (title) => result(post({ title }), "title"));
    expect(of(post({ title: "x".repeat(61) }), "title")![1]).toMatch(/^The title is 61 characters/);
    expect(result(post({ fields: { place: "" } }), "place")).toBe(warns);
    expect(result(post({ fields: { place: "", where: "remote" } }), "place")).toBe(passes);
  });
  it("finds the pay however it is written", () => {
    expect(result(post(), "pay")).toBe(passes);
    expect(of(post({ fields: { pay: "" } }), "pay")).toEqual([warns, "No pay is shown. Many job seekers skip a post without it, and some places require it."]);
    // A pay word in its sentence, or a period.
    each([...AMOUNTS.map((a) => `The salary is ${a} for a start.`), "Salary: 32,000", "Pay is 2,400 before tax", "Wage 15", "Wages from 15", "You earn 18 an hour.", "You earn 18.50 per hour.", "You earn 32k a year.", "You earn 32,000 per year.", "Hourly rate 17.50", "Compensation 85,000 to 95,000", "R 18 000 per month", "$22 an hour", "Up to 42k a year", "17.50/hr", "Pays 21.40 per hour", "Pay grade 7: 31,000 to 35,000", "Sum: ₹6,00,000 per annum"], passes, pay);
    each(["The day rate is €320.", "Salary £30,000 to £34,000, depending on experience", "£31,500 per year", "Salary\n£30,000", "Rate of pay:\n\n£14.20", "Pay: approx. £28,000", "Salary: 45k-55k", "Basic pay 24,500 plus tips", "£30,000 a year plus bonus", "Salary: £30,000 + commission", "We pay £30,000 and a £500 joining bonus.", "Salary: 2000 per month", "Salary: 2100", "Wages are 19 per hour", "Remuneration: 6 LPA", "We made a profit last year. Your salary is £26,000.", "Compensation is 61,000", "Annual salary of 27,300"], passes, pay);
  });
  it("can't tell whether any other amount is the pay, and says which one it means", () => {
    const unsure = (t: string) => /names an amount \(“(.*)”\)/.exec(of(post({ fields: { pay: "" }, text: t }), "pay")![1]!)?.[1];
    expect(of(post({ fields: { pay: "" }, text: "We donated $40,000 to local schools." }), "pay")).toEqual([unknown, "The pay field is empty. The post names an amount (“$40,000”), and climbOS can’t tell whether it is the pay."]);
    each(["We donated $40,000 to local schools.", "You approve invoices up to $10,000.", "A $500 referral bonus.", "You run a budget of $4,800.", "You get $4,800 for the round.", "Up to 42k", "We offer 45k-55k."], unknown, pay);
    each(["Our turnover is £2,000,000 a year.", "You look after sales of £40,000 a month.", "Clients pay us $900 a month.", "You pay suppliers $900 each week.", "Rent on the flat is £600 a month.", "Our revenue was $4,800.", "$4,800 was raised by the street.", "A £250 allowance for tools.", "Our costs fell by 12k a year.", "Free lunch worth $15 a day", "The market is worth $48 million today."], unknown, pay);
    expect(["Up to 42k", "We offer 45k – 55k.", "Bread worth $48 million was sold.", "A $500 referral bonus, or £600 later."].map(unsure)).toEqual(["42k", "45k – 55k", "$48 million", "$500"]);
    // Another amount doesn't hide the pay.
    expect(pay("We donated $40,000 to schools. You earn $19 an hour.")).toBe(passes);
  });
  it("isn't misled by a year, a verb, a weight or other numbers", () => {
    each(["Pay rises in 2027.", "Pay review in 2027", "Salary review 2027", "We pay 40 people.", "We pay 4,000 suppliers.", "Bakers lift 50 pounds.", "Lifting 120 pounds is normal.", "It takes 30 sek.", "You know PHP 8.2 well.", "You drive a 20 ft trailer.", "You draw in CAD 2024.", "We bake 4800 loaves.", "We bake 300 an hour.", "Room 48 krill"], warns, pay);
    each(["Payday is the 25th.", "Pay comes on the 25th.", "Pay rises 10% each spring.", "Pay is 28 days in arrears.", "Pay band 12", "We pay for 25 days off.", "We pay for 12 hours of training.", "Repay 4000 crumbs", "Payroll runs 4000 lines", "Pay covers 12 day trips", "We went from 10k-50k users.", "We serve 10k people.", "We meet 6 a year.", "Salaries come monthly, 13 times a year", "Wage. The shop has 12 ovens", "The success rate is 98.", "Our heart rate class has 40 places."], warns, pay);
  });
  it("checks the length", () => {
    expect([99, 100, 900, 901].map((n) => result(post({ text: text(n) }), "length"))).toEqual([warns, passes, passes, warns]);
    expect([of(post({ text: text(100) }), "length")![1], of(post({ text: text(900) }), "length")![1], of(post({ text: text(99) }), "length")![1], of(post({ text: "Hello" }), "length")![1], of(post({ text: text(901) }), "length")![1]]).toEqual(["100 words.", "900 words.", "99 words. That is too short to tell what the job is like.", "1 word. That is too short to tell what the job is like.", "901 words. Few people read a post this long to the end."]);
  });
  const list = (n: number, head = "Requirements", mark = "- ") => `${text(9)}\n\n${head}\n${mark ? "\n" : ""}${`${mark}Know your way round a kitchen\n`.repeat(n)}\nWhat we offer\n${"- A free loaf\n".repeat(12)}`;
  const long = (t: string) => result(post({ text: t }), "requirements");
  it("counts a list of requirements, whatever marks it has", () => {
    each(["- ", "* ", "• ", "– ", "— ", "· ", "▪ ", "◦ ", "● ", "✓ ", "✔ ", "➤ ", "→ ", "1. ", "12) ", ""], passes, (m) => long(list(10, "Requirements", m)));
    each(["- ", "* ", "• ", "– ", "— ", "· ", "▪ ", "◦ ", "● ", "✓ ", "✔ ", "➤ ", "→ ", "1. ", "12) ", ""], warns, (m) => long(list(11, "Requirements", m)));
    expect(of(post({ text: list(11) }), "requirements")![1]).toMatch(/^11 requirements in one list/);
    expect(long(`Requirements:\n${"- Know a kitchen\n".repeat(11)}`)).toBe(warns);
    expect(long(`Requirements:\n${"Know a kitchen\n".repeat(11)}`)).toBe(warns);
    expect(of(post({ text: list(10) }), "requirements")![1]).toBe("No long list of requirements.");
    // Empty lines stand between the points of a list with marks, and end one without. One may stand under the heading.
    expect(long(`Requirements\n${"- Know a kitchen\n\n".repeat(11)}`)).toBe(warns);
    expect(long(`Requirements\n${"Know a kitchen\n\n".repeat(11)}`)).toBe(passes);
    expect(long(`Requirements\n\n${"Know a kitchen\n".repeat(11)}`)).toBe(warns);
    expect(long(`Requirements\nKnow a kitchen\n\n${"Free bread\n".repeat(11)}`)).toBe(passes);
    expect(long(`Requirements\n${"- Know a kitchen\n".repeat(11)}\nWe bake.\n`)).toBe(warns);
    expect(long(`Requirements\nKnow a kitchen\n\nQualifications\n\n${"Know a kitchen\n".repeat(11)}`)).toBe(warns);
    // The longest list counts, wherever it stands, and two lists aren't one.
    expect(long(`${list(11)}\nRequirements\n- One`)).toBe(warns);
    expect(long(`Requirements\n${"- Know a kitchen\n".repeat(6)}Qualifications\n${"- Know a kitchen\n".repeat(6)}`)).toBe(passes);
    expect(long(`Requirements\n${"Know a kitchen\n".repeat(6)}\n${"Free bread\n".repeat(6)}`)).toBe(passes);
  });
  it("knows the headings such a list stands under", () => {
    each(["Requirements", "Requirements:", "## Requirements", "**Requirements**", "Key requirements", "Minimum qualifications", "Basic qualifications", "Job requirements", "Role requirements", "Our requirements", "Your qualifications", "Essential criteria", "Main requirements", "Required qualifications", "Preferred qualifications", "The requirements", "Must have", "Must-haves", "You have", "You’ll have", "You will have", "What you bring", "What you'll bring", "What you’ll need", "What you will need", "What you need", "What we’re looking for", "What we are looking for:", "Who we’re looking for", "About you", "Your profile", "Your skills", "Skills", "Key skills", "Skills required", "Person specification", "Person spec", "Ideal candidate", "The ideal candidate", "You should have", "Who you are", "Skills and experience", "Requirements and skills", "Requirements & skills", "Requirements for the role", "Requirements of the role"], warns, (h) => long(list(11, h)));
    each(["We have no formal requirements", "What we offer", "You have a good eye", "Who we are", "Requirements vary", "About us", "Our profile", "Skills you will learn here"], passes, (h) => long(list(11, h)));
  });
  it("doesn't count prose cut to a width as a list", () => {
    expect(long(`Requirements\n${"You know your way round a kitchen and you\nkeep it clean while the rest of the street sleeps.\n".repeat(8)}`)).toBe(passes);
  });
  it("finds how to apply", () => {
    const apply = (t: string) => result(post({ text: `${text(30)}. ${t}` }), "apply");
    each(["Apply today.", "When applying, say why.", "One application each.", "Applications close in May.", "A CV is enough.", "A resume is enough.", "Your résumé is enough.", "A cover letter helps.", "Send us a note.", "Email Ada.", "By e-mail only.", "Contact Ada.", "Call Ada.", "Get in touch.", "Write to Ada.", "ada@larkfield.example", "https://larkfield", "http://larkfield", "www.larkfield.example", "020 7946 0958"], passes, apply);
    each(["Come in.", "The oven is recalled.", "Misapply nothing.", "The sender is kind.", "The callous oven."], warns, apply);
    expect(result(post({ text: "Wir suchen einen Bäcker" }), "apply")).toBe(unknown);
  });
  const found = (t: string) => { const c = post({ text: t }).find((x) => x.id === "wording")!; return [c.result, ...c.examples]; };
  it.each([
    ["Join a young team.", "young"], ["Young, dynamic team.", "Young"], ["We bake. Young team here.", "Young"], ["- Young at heart", "Young"], ["A YOUNG team.", "YOUNG"], ["You are youthful.", "youthful"], ["We want a recent graduate.", "recent graduate"], ["Made for recent graduates.", "recent graduates"], ["You are a digital native.", "digital native"], ["We want digital natives.", "digital natives"],
    ["You are a native English speaker.", "native English speaker"], ["We want native English speakers.", "native English speakers"], ["You are a native speaker.", "native speaker"], ["Native speakers only.", "Native speakers"], ["You are an English native speaker.", "native speaker"], ["A native speaker of English.", "native speaker"], ["With mother tongue English.", "mother tongue English"], ["With mother-tongue English.", "mother-tongue English"], ["With English mother tongue.", "English mother tongue"],
    ["You are able-bodied.", "able-bodied"], ["You are able bodied.", "able bodied"], ["We need manpower.", "manpower"], ["In spring he will lead.", "he will"], ["In spring she will lead.", "she will"], ["You are a salesman.", "salesman"], ["We want salesmen.", "salesmen"], ["Report to the chairman.", "chairman"], ["Report to the chairmen.", "chairmen"], ["We work hard, play hard.", "work hard, play hard"], ["We work hard play hard.", "work hard play hard"],
    ["You are under 30.", "under 30"], ["You are under 30, fit and keen.", "under 30"], ["You are under the age of 30.", "under the age of 30"], ["You are under 25 years old.", "under 25 years old"], ["You are under 45 years of age.", "under 45 years of age"], ["Bakers under 30 only.", "under 30"], ["Under 30 preferred.", "Under 30"], ["You are under 30 and keen.", "under 30"], ["You are under 30 or over 60.", "under 30"], ["You are under 30", "under 30"], ["The crew\nYoung, dynamic team.", "Young"],
    ["She'll report to the head baker.", "She'll"], ["He’ll report to the head baker.", "He’ll"], ["Ages 20-30 preferred.", "Ages 20-30"], ["Candidates aged 25 to 35.", "aged 25 to 35"], ["Age: 21–35", "Age: 21–35"], ["Aged between 20 and 40.", "Aged between 20 and 40"], ["You must be under 35.", "under 35"], ["Our crew are all under 30.", "under 30"], ["Applicants under 35.", "under 35"],
  ])("names words that shut people out: %s", (t, phrase) => { expect(found(`Your team. ${t}`)).toEqual([warns, phrase]); });
  it("names each of them once", () => {
    expect(found("Join a young team of recent graduates. We work hard, play hard, and he will report to the chairman.")).toEqual([warns, "young", "recent graduates", "he will", "chairman", "work hard, play hard"]);
  });
  it.each([...["people", "person", "persons", "adults", "adult", "children", "offenders", "offender", "carers", "carer", "learners", "learner", "families", "patients", "patient", "women", "men", "girls", "boys", "readers", "reader", "minds"].map((x) => `You support young ${x} in care.`),
    "You'll audit the clients at Ernst & Young.", "You join the crew at Forever Young Ltd.", "Young Ltd is the client.", "Young & Co is the client.", "The youngest bakery in Leeds.", "The non-young are welcome.", "No recent graduates needed, the crew is full.", "The post is not recent graduates' work.", "It runs without recent graduates in the kitchen.", "You are a Spanish native speaker.", "You are a native speaker of Spanish.", "You are a native speaker in French.", "Non-native speakers are welcome in the team.", "The non native speakers are welcome.", "The non-native English speakers are welcome.",
    "He or she will report to the chair.", "She or he will report to the chair.", "She/he will report to the chair.", "He/she will report to the chair.", "(S)he will report to the chair.", "The chairmanship is open.", "The bill is under 30 euros.", "The drive is under 30 minutes.", "The error is under 30.5 grams.", "The crowd is under 30,000 heads.", "You keep the noise under 40.", "Keep the queue under 30 and smile.", "The proof stays under 25.", "You teach children aged 5 to 11.", "You support people aged 18-25.", "You run a group for adults aged 20 to 40.", "He or she’ll report to the chair.", "The shell will hold.", "Read pages 20-30 of the guide.", "The oven takes under 90.", "The blunder 30.", "You are under 15.", "You are under 30 organ pipes.", "The staff meet anative speakers.", "The staff hear native speakerships.", "The team has Young blood in Leeds."])("leaves ordinary words alone: %s", (t) => { expect(found(t)).toEqual([passes]); });
  it("doesn't judge the wording of another language", () => {
    expect(found("Wir suchen einen Bäcker")).toEqual([unknown]);
    expect(found("Wir suchen: manpower")).toEqual([warns, "manpower"]);
  });
});

describe("a press release", () => {
  const all = (t: string, s = "Larkfield opens a bakery") => pressChecks(t, s);
  const EIGHT = "We bake every loaf by hand every day", SEVEN = "We bake every loaf by hand always", quote = (t: string) => result(all(`${text(20)}. ${t} said Ada Lark.`), "quote");
  it("wants a quote of eight words, in any marks", () => {
    const marks: [string, string][] = [["“", "”"], ["”", "”"], ["„", "“"], ["„", "”"], ['"', '"'], ["‘", "’"], ["'", "'"], ["«", "»"], ["« ", " »"], ["»", "«"], ["「", "」"]];
    each(marks.map(([a, b]) => `${a}${EIGHT},${b}`), passes, quote);
    each(marks.map(([a, b]) => `${a}${SEVEN},${b}`), warns, quote);
    expect(of(all(text(20)), "quote")).toEqual([warns, "Nobody is quoted. Journalists look for a sentence they can use."]);
  });
  it("reads a quote inside a quote as part of it", () => {
    each(["“We call it ‘the slow loaf’ and bake it daily,”", "‘We call it “the slow loaf” and bake it daily,’", "“We call it “the slow loaf” and bake it daily,”", "«We call it “slow” and we bake it daily»", "「We call it 「slow」 and we bake it daily」"], passes, quote);
  });
  it("isn't misled by apostrophes or by what stands between two quotes", () => {
    each(["The bakers’ loaf is what the town’s oldest families’ children ask for,", "The bakers' loaf is what the town's oldest families' children ask for,", '"Bread," she told the whole crowd of people outside the shop, "bread,"', "The rock‘n roll loaf that all of us bake daily for the street’ is", "The rock'n roll loaf that all of us bake daily for the street' is", "‘The loaf’ of ours that we have baked by hand ever since’", "'The loaf' of ours that we have baked by hand ever since'", "“Bread,” she told the whole crowd of people outside the shop, “bread,”", "«Bread» she told the whole crowd of people outside the shop «bread»", "»Bread« she told the whole crowd of people outside the shop »bread«"], warns, quote);
    each(["‘It’s the loaf that we’ve baked by hand daily,’", "'It's the loaf that we've baked by hand daily,'"], passes, quote);
  });
  it("doesn't miss a quote in a language whose marks it may not know", () => {
    expect(result(all("Larkfield öffnet eine Bäckerei", "Larkfield öffnet"), "quote")).toBe(unknown);
    expect(result(all("Larkfield öffnet. „Wir backen jeden Laib Brot jeden Tag von Hand“, sagt Ada.", "Larkfield öffnet"), "quote")).toBe(passes);
  });
  it("checks the headline, the contact and the length", () => {
    expect([100, 101].map((n) => result(all("", "x".repeat(n)), "headline"))).toEqual([passes, warns]);
    expect(of(all("", "x".repeat(100)), "headline")![1]).toBe("The headline is a good length.");
    expect(result(all("", " "), "headline")).toBe(unknown);
    each(["press@larkfield.example", "+44 20 7946 0958"], passes, (t) => result(all(t), "contact"));
    each(["On 2026-12-22 we open", "Find us @larkfield today", "Meet @ the shop. Then"], warns, (t) => result(all(t), "contact"));
    expect([149, 150, 800, 801].map((n) => result(all(text(n)), "length"))).toEqual([warns, passes, passes, warns]);
    expect([of(all(text(150)), "length")![1], of(all(text(800)), "length")![1], of(all(text(149)), "length")![1], of(all("Hello"), "length")![1], of(all(text(801)), "length")![1]]).toEqual(["150 words.", "800 words.", "149 words. That leaves a journalist with little to write from.", "1 word. That leaves a journalist with little to write from.", "801 words. Most releases fit in 300 to 500."]);
  });
});

describe("ordinary documents", () => {
  const press = pressChecks(`${text(440)}. “We bake every loaf by hand and we always will,” said Ada. Press contact: press@larkfield.example`, "Larkfield opens a bakery");
  it.each([
    ["a 12-slide deck", deck(facts([...Array.from({ length: 11 }, () => text(40)), `${text(36)} Contact ada@larkfield.example`]))],
    ["a 3-page proposal", proposal(facts([text(300), "The price is $4,800", "Reply to accept. The offer and your terms are here."]))],
    ["a job post", jobChecks({ type: "jobPost", title: "Night baker", text: `${text(415)}. Apply with your CV`, files: [], fields: { company: "Larkfield", pay: "£30,000", place: "Leeds" } })],
    ["a press release", press],
  ])("%s gets no fail and no warning", (_name, checks) => {
    expect(checks.length).toBeGreaterThan(3);
    expect(checks.filter((c) => c.result === "fail" || c.result === warns).map((c) => c.id)).toEqual([]);
  });
  it("stays quick on long hostile text", () => {
    const from = Date.now();
    for (const x of ["“a ", "‘a ", "« a ", "1 ", "$1 ", "from 1 ", "a.", "a-", "0 1 ", "'a ", "pay ", "\n- a", "45k-", "salary ", "salary is ", "pay\n", "plus a ", "$1 and ", "12k ", "a-b.", "Call ", "age ", "contact Ada "]) { const t = x.repeat(Math.floor(100_000 / x.length)); all4(t); }
    expect(Date.now() - from).toBeLessThan(15_000);
  }, 60_000);
});
const all4 = (t: string) => [pressChecks(t, "x"), jobChecks({ type: "jobPost", title: "x", text: t, files: [], fields: {} }), deck(facts([t])), proposal(facts([t])), skim("caseStudy", facts([t]))];

describe("blanks nobody could fill in", () => {
  const blanks = (mime: string, drawn: boolean, text: string) => docChecks(subject("proposal", mime), facts(["Our offer", text], { drawn })).find((c) => c.id === "blanks");
  it("a PDF's are listed, since its pages are pictures", () => {
    expect(blanks(PDF, true, "Dear [Full Name], we wrote this for {{company}}.")).toMatchObject({ result: "warning", weight: 0, detail: "2 blanks weren’t filled in, because a PDF is shown as pictures of its pages. People saw them as they are.", examples: ["[Full Name]", "{{company}}"] });
    expect(blanks(PDF, true, "Dear [Full Name].")!.detail).toBe("1 blank wasn’t filled in, because a PDF is shown as pictures of its pages. People saw it as it is.");
  });
  it("nothing is said without one, or of a file whose blanks can be filled in", () => {
    expect(blanks(PDF, true, "Dear all, see [1].")).toBeUndefined();
    expect(blanks(DOCX, false, "Dear [Full Name]")).toBeUndefined();
  });
});
