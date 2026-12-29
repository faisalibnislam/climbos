// Each reader gets a mass email with their own name in it, in the inbox, in the email and in a test taken over by another runner.
import { companyOf, DOCX, personas, type Setup, type Subject } from "@climbos/engine";
import type { Scene } from "@climbos/scenes";
import { expect, test } from "vitest";
import { emailFrom, scenes } from "../src/subject.ts";

const people = personas.slice(0, 3), [a, b] = people as [Setup["personas"][number], Setup["personas"][number]], first = (n: string) => n.split(" ")[0]!;
const setupOf = (subject: Partial<Subject>, more: Partial<Setup> = {}): Setup => ({ url: "https://scene.climbos.invalid/", mode: "motivation", task: "", devices: "mixed", personas: people, signedIn: false, parallelVisitors: 2, spendLimit: 5, visitorModel: "claude-haiku-5-5", reportModel: "claude-haiku-5-5", subject: { type: "coldEmail", title: "", files: [], fields: {}, ...subject } as Subject, ...more });
const words = (s: Scene) => { const seen: string[] = [], walk = (v: unknown): void => { if (typeof v === "string") seen.push(v); else if (v instanceof Uint8Array) seen.push(Buffer.from(v).toString("utf8")); else if (v instanceof Map) v.forEach(walk); else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") Object.values(v).forEach(walk); }; walk(s); return seen.join("\n"); };
const COLD = { title: "{{first_name}}, a role at {{company}}", text: "Dear [Full Name],\n\nI would love to join [Company Name].\n\n{{icebreaker}}", fields: { preview: "Hi {{first_name}}" } };

test("a pasted email is filled in for each reader, in the inbox and when it is opened", async () => {
  const setup = setupOf(COLD, { fills: { each: { "{{icebreaker}}": { [a.id]: "Loved your talk." } } } }), of = scenes(setup, [], await emailFrom(setup.subject!, []));
  const [one, two] = [words(of("desktop", a.id)), words(of("desktop", b.id))];
  for (const w of [`Dear ${a.name}`, `a role at ${companyOf(a).replace("&", "&amp;")}`, `Hi ${first(a.name)}`, "Loved your talk."]) expect(one).toContain(w);
  expect(two).toContain(`Dear ${b.name}`); expect(two).not.toContain(a.name);
  expect(one + two).not.toMatch(/\[Full Name\]|\[Company Name\]|\{\{/);
  expect(of("desktop", a.id)).toBe(of("desktop", a.id)); // drawn once
});
test("whoever checks the email before the visits sees it filled in too", async () => {
  const setup = setupOf(COLD), of = scenes(setup, [], await emailFrom(setup.subject!, []));
  expect(words(of("phone"))).toContain(`Dear ${a.name}`);
});
test("an email that was sent to one person is addressed to each reader, signed by its sender, and shows its attachment", async () => {
  const eml = Buffer.from('From: Sam Lee <sam@larkfield.example>\r\nTo: Sarah Miles <sarah@x.example>\r\nSubject: Sarah, a question\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nHi Sarah,\r\nBest, {{sender.name}}\r\n--b\r\nContent-Type: application/pdf; name="CV.pdf"\r\nContent-Disposition: attachment; filename="CV.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0=\r\n--b--\r\n');
  const setup = setupOf({ files: [{ id: "f", name: "a.eml", mime: "message/rfc822" }] as never }), of = scenes(setup, [], await emailFrom(setup.subject!, [{ name: "a.eml", mime: "message/rfc822", bytes: new Uint8Array(eml) } as never]));
  const seen = words(of("desktop", b.id));
  expect(seen).toContain(`Hi ${first(b.name)},`); expect(seen).toContain(`${first(b.name)}, a question`); expect(seen).not.toContain("Sarah,");
  expect(seen).toContain("Best, Sam Lee"); expect(seen).toContain("CV.pdf");
  expect(of("desktop", b.id).files.has("/email/file/1")).toBe(true);
  expect(of.open()).toEqual([]);
});
test("the sender's own blanks are named until they have words, and drawn with them once written", async () => {
  const setup = setupOf(COLD), of = scenes(setup, [], await emailFrom(setup.subject!, []));
  expect(of.open().map((x) => x.raw)).toEqual(["{{icebreaker}}"]);
  setup.fills = { each: { "{{icebreaker}}": { [a.id]: "Loved your talk." } } };
  expect(of.open()).toEqual([]);
  expect(words(of("desktop", a.id))).toContain("Loved your talk.");
});
test("each reader of a set of pieces starts with another one (D21)", () => {
  const setup = setupOf({ type: "brandVoice", title: "", text: "=== Home ===\nHello there\n\n=== Terms ===\nWhereas\n\n=== Email ===\nHi again", fields: { order: "each" } }), of = scenes(setup, []);
  const starts = people.map((p) => ["Hello there", "Whereas", "Hi again"].map((w) => (typeof of("desktop", p.id).html === "string" ? (of("desktop", p.id).html as string).indexOf(w) : -1))).map((at) => at.map((n) => (n < 0 ? Infinity : n)).indexOf(Math.min(...at.filter((n) => n >= 0))));
  expect(new Set(starts).size).toBe(3);
});
test("left blank on purpose, or without a blank, everyone shares one drawing as before", async () => {
  for (const setup of [setupOf(COLD, { fills: { off: true } }), setupOf({ title: "Hello", text: "Plain words." })]) {
    const of = scenes(setup, [], await emailFrom(setup.subject!, []));
    expect(of("desktop", a.id)).toBe(of("desktop", b.id));
  }
});
test("an email file keeps its HTML and gets the names", async () => {
  const eml = Buffer.from('From: Sam <sam@larkfield.example>\r\nTo: you@example.com\r\nSubject: Hi {{first_name}}\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Hi {{<b>first_name</b>}}, see <a href="https://larkfield.example/?n={{first_name}}">this</a></p>');
  const setup = setupOf({ files: [{ id: "f", name: "a.eml", mime: "message/rfc822" }] as never }), of = scenes(setup, [], await emailFrom(setup.subject!, [{ name: "a.eml", mime: "message/rfc822", bytes: new Uint8Array(eml) } as never]));
  const seen = words(of("desktop", b.id));
  expect(seen).toContain(`Hi ${first(b.name)}`); expect(seen).not.toContain("{{");
});
test("the writer of the sender's blanks reads the start of a long file and every line with one", () => {
  const doc = { sheets: [{ title: "Offer", blocks: [{ t: "h", text: "Offer", level: 1 }, ...Array.from({ length: 50 }, (_, i) => ({ t: "p", text: `Part ${i} ${"word ".repeat(60)}` })), { t: "p", text: `${"more ".repeat(200)}led by our [Project] team` }] }], total: 1, embedded: 0, hidden: 0 };
  const setup = setupOf({ type: "proposal", title: "Offer for [Client Name]", files: [{ name: "a.docx", mime: DOCX, size: 1, asset: "a" }], fields: { sender: "Larkfield Vans" } }), of = scenes(setup, [{ name: "doc.json", mime: "application/json", from: "a.docx", bytes: new TextEncoder().encode(JSON.stringify(doc)) }]);
  expect(of.open().map((b) => b.raw)).toEqual(["[Project]"]);
  // What a document is called is said in the report only, so its blank is nobody's to fill in.
  expect(of.blanks.map((b) => b.raw)).toEqual(["[Project]"]);
  expect(of.words).toMatch(/^Sent by Larkfield Vans\n\nOffer\n/);
  expect(of.words).toContain("led by our [Project] team");
  expect(of.words.length).toBeLessThan(6000);
});
const doc = (blocks: object[]) => [{ name: "doc.json", mime: "application/json", from: "a.docx", bytes: new TextEncoder().encode(JSON.stringify({ sheets: [{ title: "", blocks }], total: 1, embedded: 0, hidden: 0 })) }], P = (text: string) => ({ t: "p", text });
test("a CV's blanks are asked for and never filled with a recruiter's name or company", () => {
  const cv = (text: string, more: Partial<Setup> = {}) => setupOf({ type: "cv", text, fields: { from: "text" } }, more), TEXT = "Curriculum vitae of [Name]\n\nBaker at [Company Name], 2015 to 2020";
  const of = scenes(cv(TEXT), []), seen = words(of("desktop", a.id));
  expect(of.open().map((x) => [x.raw, x.kind])).toEqual([["[Name]", "own"], ["[Company Name]", "own"]]);
  for (const w of [a.name, companyOf(a).replace("&", "&amp;")]) expect(seen).not.toContain(w);
  expect(words(scenes(cv(TEXT, { fills: { all: { "[Name]": "Ada Reed", "[Company Name]": "Thorn Mill" } } }), [])("desktop", b.id))).toContain("Baker at Thorn Mill, 2015");
  // The same from a Word file.
  const file = scenes(setupOf({ type: "cv", files: [{ name: "a.docx", mime: DOCX, size: 1, asset: "a" }] as never }), doc([P("[Name]"), P("Baker at [Company Name]")]));
  expect(file.open().map((x) => x.raw)).toEqual(["[Name]", "[Company Name]"]);
  expect(words(file("desktop", a.id))).not.toContain(a.name);
  // A test that began when they were filled in with the reader's goes on so.
  const begun = scenes(cv(TEXT, { fills: { found: [{ raw: "[Name]", kind: "name", fallback: null }, { raw: "[Company Name]", kind: "company", fallback: null }] } }), [], undefined, { begun: true });
  expect(words(begun("desktop", a.id))).toContain(`Curriculum vitae of ${a.name}`);
  expect(begun.open()).toEqual([]);
});
test("an application is greeted with the reader's name and signed with the sender's, in an email and in a Word file", async () => {
  const setup = setupOf({ type: "application", title: "Baker", text: "Dear [Name],\n\nmy name is [Name].\n\nKind regards,\n[Name]", fields: { form: "email", fromName: "Ada Reed" } }), of = scenes(setup, [], await emailFrom(setup.subject!, [])), seen = words(of("desktop", a.id));
  expect(seen).toContain(`Dear ${a.name},`); expect(seen).toContain("my name is Ada Reed.");
  expect(seen.split(a.name)).toHaveLength(seen.split(`Dear ${a.name}`).length);
  expect(of.open()).toEqual([]);
  const offer = scenes(setupOf({ type: "proposal", files: [{ name: "a.docx", mime: DOCX, size: 1, asset: "a" }] as never }, { fills: { all: { "[Name]": "Ada Reed" } } }), doc([P("Dear [Name],"), P("Here it is."), P("Kind regards,"), P("[Name]")])), shown = words(offer("desktop", b.id));
  expect(shown).toContain(`Dear ${b.name},`); expect(shown).toContain("Ada Reed");
});
