// Each reader gets a mass email with their own name in it, in the inbox, in the email and in a test taken over by another runner.
import { companyOf, personas, type Setup, type Subject } from "@climbos/engine";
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
