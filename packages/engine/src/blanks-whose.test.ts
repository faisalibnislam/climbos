// Whose a blank is: the reader's, or the person's who wrote the text.
import { expect, test } from "vitest";
import { blanksIn, companyOf, fill, filledIn, missing } from "./blanks.ts";
import { personas } from "./index.ts";
import type { Persona, SubjectType } from "./types.ts";

const grace: Persona = { ...personas[0]!, id: "grace", name: "Grace Okafor", occupation: "Recruiter", country: "UK" };
const kinds = (t: string, type: SubjectType) => blanksIn(t, type).map((b) => [b.raw, b.kind]);
const CV = "Curriculum vitae of [Name]\nBaker at [Company Name], 2015 to 2020\n[Address]\nEmail: [Email]";

test("a CV's blanks are the applicant's, and nobody's name or employer is put there", () => {
  expect(kinds(CV, "cv")).toEqual([["[Name]", "own"], ["[Company Name]", "own"], ["[Address]", "own"], ["[Email]", "own"]]);
  expect(fill(CV, grace, { type: "cv" })).toBe(CV);
  expect(missing(blanksIn(CV, "cv"), undefined).map((b) => b.raw)).toEqual(["[Name]", "[Company Name]", "[Address]", "[Email]"]);
  expect(fill(CV, grace, { type: "cv", fills: { all: { "[Name]": "Ada Reed", "[Company Name]": "Thorn Mill" } } })).toContain("Curriculum vitae of Ada Reed\nBaker at Thorn Mill, 2015");
  expect(kinds("{{first_name}} {{last_name}}, {{job_title}} in {{city}}, {{country}}", "cv").map((k) => k[1])).toEqual(["own", "own", "own", "own", "own"]);
  // A picture that is still to come is no words.
  expect(kinds("[Photo]\n[Name]", "cv")).toEqual([["[Name]", "own"]]);
});
test("an application greets its reader and is signed by its sender", () => {
  const t = "Dear [Name],\n\nI would love to work at {{company}}. My name is [Name] and I am at [Phone].\n\nKind regards,\n[Name]\n[City]";
  expect(kinds(t, "application")).toEqual([["[Name]", "name"], ["{{company}}", "company"], ["[Name]", "sender"], ["[Phone]", "own"], ["[City]", "own"]]);
  expect(fill(t, grace, { type: "application", sender: "Ada Reed" })).toBe(`Dear Grace Okafor,\n\nI would love to work at ${companyOf(grace)}. My name is Ada Reed and I am at [Phone].\n\nKind regards,\nAda Reed\n[City]`);
  // Nobody has said who sends it: that is asked for, and the reader's name never stands in.
  expect(missing(blanksIn(t, "application"), undefined).map((b) => b.raw)).toEqual(["[Name]", "[Phone]", "[City]"]);
  expect(fill(t, grace, { type: "application", fills: { all: { "[Name]": "Ada" } } })).toMatch(/^Dear Grace Okafor,[\s\S]*My name is Ada and[\s\S]*Kind regards,\nAda\n/);
});
test("which company an application means is asked, unless the words around it say so", () => {
  const company = (t: string) => kinds(t, "application")[0]![1];
  for (const t of ["I am writing about the baker role at [Company].", "I would like to work for [Company].", "I would be glad to join [Company].", "Dear [Company] team,"]) expect([t, company(t)]).toEqual([t, "company"]);
  for (const t of ["I worked at [Company] for five years.", "In my current role at [Company] I bake.", "At [Company] I led six people."]) expect([t, company(t)]).toEqual([t, "own"]);
});
test("an invitation and a message don't sign with the reader's name", () => {
  const t = "Dear {{first_name}}, we marry on 12 June. RSVP to [Name].";
  expect(kinds(t, "invitation")).toEqual([["{{first_name}}", "first"], ["[Name]", "own"]]);
  expect(fill(t, grace, { type: "invitation" })).toBe("Dear Grace, we marry on 12 June. RSVP to [Name].");
  for (const t of ["See you there!\n\nLove,\n[Name]", "Liebe Grüße\n[Name]", "Bises,\n– [Name]", "Un abrazo, [Name]", "Hi, I’m [First Name] from next door.", "Hallo, ich bin [Name]."]) expect([t, kinds(t, "message")[0]![1]]).toEqual([t, "sender"]);
  for (const t of ["Hi [First Name], can you call?", "Hallo [Name]! Kommst du?", "Liebe [Name], es ist so weit.", "Sehr geehrte Frau [Last Name]", "Dear Mr. [Last Name]", "[Name], are you there?", "Can you come, [Name]?"]) expect([t, ["name", "first", "last"].includes(kinds(t, "message")[0]![1]!)]).toEqual([t, true]);
  // Nobody can tell whose these are.
  for (const t of ["The wedding of [Name] and Bob", "Thanks for everything, [Name]", "We meet at [City]"]) expect([t, kinds(t, "invitation")[0]![1]]).toEqual([t, "own"]);
  // A mark of a sending tool is filled in for whoever gets it.
  expect(kinds("We thought of {{first_name}} at once.", "message")).toEqual([["{{first_name}}", "first"]]);
  expect(fill("My name is [First Name] [Last Name].", grace, { type: "message", sender: "Ada Reed" })).toBe("My name is Ada Reed.");
});
test("in a mass email only a signature is the sender's, and everything else stays the reader's", () => {
  const t = "Hi [First Name],\n\nAt [Company Name] you bake a lot.\n\nBest,\n[Name]\n[Company Name]";
  expect(kinds(t, "coldEmail")).toEqual([["[First Name]", "first"], ["[Company Name]", "company"], ["[Name]", "sender"], ["[Company Name]", "own"]]);
  expect(fill(t, grace, { type: "coldEmail", sender: "Ada Reed" })).toBe(`Hi Grace,\n\nAt ${companyOf(grace)} you bake a lot.\n\nBest,\nAda Reed\n[Company Name]`);
  expect(kinds("Thanks, {{first_name}}! See you.", "newsletter")).toEqual([["{{first_name}}", "first"]]);
});
test("an HTML email's signature is known across its paragraphs", () => {
  const t = "<p>Hi [First Name],</p><p>Come by.</p>\n<p>Kind regards,<br>\n<b>[Name]</b></p>";
  expect(fill(t, grace, { html: true, type: "application", sender: "Ada Reed" })).toBe("<p>Hi Grace,</p><p>Come by.</p>\n<p>Kind regards,<br>\n<b>Ada Reed</b></p>");
});
test("without a type it reads as it always did, for a test that has begun", () => {
  expect(fill(CV, grace)).toContain(`Curriculum vitae of Grace Okafor\nBaker at ${companyOf(grace)}`);
});
test("the preview has each piece with what became of it", () => {
  const t = "Dear [Name],\nmy name is [Name].";
  expect(filledIn(t, grace, { type: "message" }).filter((x) => x.blank).map((x) => [x.text, x.blank!.kind, x.open === true])).toEqual([["Grace Okafor", "name", false], ["[Name]", "sender", true]]);
});
