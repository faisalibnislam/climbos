// The free checks of what is sent for a job and in everyday life. Each says what was found and never more than that.
import { describe, expect, it } from "vitest";
import * as E from "./index.ts";

const by = (all: E.Check[]) => Object.fromEntries(all.map((c) => [c.id, c.result]));
const one = (all: E.Check[], id: string) => all.find((c) => c.id === id)!;
const CV = `# Ann Lee
Baker. ann@example.com, +44 20 7946 0000

## Work
Head baker, Larkfield, 2019 - 2024
- Cut waste by 30% with a new oven plan
Baker, Harbour Bread, 2015 - 2019

## Skills
Sourdough, stock control`;
const cv = (text: string, fields: Record<string, string> = {}): E.Check[] => { const s: E.Subject = { type: "cv", title: "Ann", text, files: [], fields }, doc = E.textDoc(text); return E.cvChecks(s, { drawn: false, total: doc.total, shown: doc.sheets.length, scanned: false, embedded: 0, hidden: 0, sheets: doc.sheets.map((p) => { const t = p.blocks.map((b) => ("text" in b ? b.text : "")).join("\n"); return { title: p.title, words: E.words(t), text: t, smallest: null }; }) }); };

describe("a CV", () => {
  it("passes a short one with a way to reach its person, years and a result", () => expect(by(cv(CV))).toMatchObject({ cvLength: "pass", contact: "pass", dates: "pass", results: "pass", private: "pass" }));
  it("is told what isn't there", () => {
    const c = cv("Ann Lee, baker.\nI bake bread and I like people.");
    expect(by(c)).toMatchObject({ contact: "warning", dates: "warning", results: "warning" });
    expect(one(c, "contact").detail).toBe("No email address or phone number was found.");
  });
  it("names the words of the ad that aren't in it, and none that are", () => {
    const c = one(cv(CV, { ad: "We look for a baker with sourdough and pastry experience. Food safety certificate needed. Pastry every morning." }), "ad");
    expect(c.result).toBe("warning");
    expect(c.examples).toContain("pastry");
    expect(c.examples).toContain("certificate");
    expect(c.examples.join()).not.toMatch(/sourdough|baker|\bwith\b|\band\b/);
    expect(by(cv(CV))).not.toHaveProperty("ad");
  });
  it("says that private details are there, once and without judging them", () => {
    const c = one(cv(`${CV}\n\nDate of birth: 3 May 1990\nMarital status: married\nNationality: British`), "private");
    expect(c.result).toBe("warning");
    expect(c.detail).toBe("It gives a date of birth, a marital status and a nationality. Most employers don’t need these.");
    expect(one(cv(CV), "private").detail).toBe("No age, family, origin, faith or health was found in the words. climbOS doesn’t look for a photo.");
  });
  it("doesn't take a job for a private detail", () => {
    for (const line of ["Registered nurse, disability services", "Managed the married quarters", "Taught children aged 5 to 9", "Religious studies teacher", "Age UK, volunteer"]) expect([line, one(cv(`${CV}\n${line}`), "private").result]).toEqual([line, "pass"]);
  });
  it("doesn't claim to have read a scan", () => {
    const c = E.cvChecks({ type: "cv", title: "Ann", files: [], fields: { ad: "Baker with pastry" } }, { drawn: true, total: 1, shown: 1, scanned: true, embedded: 0, hidden: 0, sheets: [{ title: "", words: 0, text: "", smallest: null }] });
    for (const id of ["contact", "dates", "results", "ad", "private"]) expect(one(c, id).result).toBe("notChecked");
  });
});
it("an application says its job in the subject line, and is short", () => {
  expect(by(E.applicationChecks({ subject: "Application for Baker", text: "Dear Sam, I baked for six years. My CV: ann.example/cv. Ann, 020 7946 0000" }, "Baker"))).toMatchObject({ jobNamed: "pass", mailLength: "pass", reach: "pass" });
  const bad = E.applicationChecks({ subject: "Hello", text: "word ".repeat(500) }, "Baker");
  expect(by(bad)).toMatchObject({ jobNamed: "warning", mailLength: "warning", reach: "warning" });
  // Without a job named by the person there is nothing to hold it to.
  expect(by(E.applicationChecks({ subject: "Hello", text: "Hi" }, ""))).not.toHaveProperty("jobNamed");
});
describe("an invitation", () => {
  it("has a day, a time, a place and a way to answer", () => expect(by(E.invitationChecks("Join us on Saturday 14 June at 3 pm at 12 Mill Lane, Leeds. RSVP by 1 June to ann@example.com."))).toEqual({ day: "pass", time: "pass", place: "pass", answer: "pass" }));
  it("is told what is missing", () => expect(by(E.invitationChecks("You are invited to our party! It will be fun."))).toEqual({ day: "warning", time: "warning", place: "warning", answer: "warning" }));
  it("reads other ways to write them", () => {
    for (const t of ["on 14.06.2027", "June 14th", "this Friday", "tomorrow", "2027-06-14"]) expect([t, by(E.invitationChecks(t)).day]).toEqual([t, "pass"]);
    for (const t of ["15:30", "at noon", "half past six", "7pm", "from 6 o’clock"]) expect([t, by(E.invitationChecks(t)).time]).toEqual([t, "pass"]);
    for (const t of ["at our house", "Venue: Town Hall", "Where: the park", "on Zoom"]) expect([t, by(E.invitationChecks(t)).place]).toEqual([t, "pass"]);
    for (const t of ["Let me know if you can come", "Please reply by Friday", "RSVP"]) expect([t, by(E.invitationChecks(t)).answer]).toEqual([t, "pass"]);
  });
  it("can't read a picture", () => expect(E.invitationChecks("", true).every((c) => c.result === "notChecked")).toBe(true));
});
describe("a fundraiser", () => {
  it("says who, how much and what for", () => expect(by(E.fundraiserChecks("I'm Ann, and I raise £3,000 for my neighbour Tom. The money pays for a wheelchair ramp."))).toEqual({ who: "pass", sum: "pass", use: "pass" }));
  it("is told what is missing", () => expect(by(E.fundraiserChecks("Please help us with this. We are asking all of you because it is hard for them, and every little counts."))).toEqual({ who: "warning", sum: "warning", use: "warning" }));
});
it("a message says how long it is", () => {
  expect(by(E.messageChecks("Can we talk tonight?"))).toEqual({ messageLength: "pass" });
  expect(by(E.messageChecks("word ".repeat(300)))).toEqual({ messageLength: "warning" });
});
it("a speech says how long it takes", () => {
  const c = one(E.KINDS.speech!.checks({ type: "speech", title: "", files: [], fields: {}, text: "We thank you all for coming here. ".repeat(100) }), "length");
  expect(c.detail).toBe("700 words, about 5 minutes to say.");
});
it("no check here ever lowers a grade", () => {
  const all = [...cv("x"), ...E.applicationChecks({ subject: "", text: "" }, "Baker"), ...E.invitationChecks("x"), ...E.fundraiserChecks("x"), ...E.messageChecks("x")];
  for (const c of all) expect([c.id, c.weight, c.result === "fail"]).toEqual([c.id, 0, false]);
});
