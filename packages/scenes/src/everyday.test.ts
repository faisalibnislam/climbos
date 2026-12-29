// What a message, a card and a fundraiser look like, and that the name of a test never stands on them.
import { describe, expect, it } from "vitest";
import type { Subject } from "@climbos/engine";
import { scene } from "./index.ts";

const of = (type: Subject["type"], over: Partial<Subject> = {}): Subject => ({ type, title: "Name of the test", text: "Dear all,\n\nwe <b>move</b> on Friday.", files: [], fields: {}, ...over });
const words = (html: string) => html.replace(/<title>.*?<\/title>/, "").replace(/<style>[\s\S]*?<\/style>/, "").replace(/<[^>]+>/g, " ");

describe("a message on a phone", () => {
  const html = scene(of("message", { fields: { fromName: "Ann <Lee>" } }), [], "phone").html;
  it("shows who sent it over its words, with nothing in them read as code", () => {
    expect(html).toContain("Ann &lt;Lee&gt;");
    expect(html).toContain("we &lt;b&gt;move&lt;/b&gt; on Friday.");
    expect(words(html)).not.toContain("Name of the test");
  });
  it("has nothing to press or type into", () => expect(html).not.toMatch(/<(?:a|button|input|textarea|form)\b/));
  it("says somebody you know when nobody is named", () => expect(words(scene(of("message"), [], "desktop").html)).toContain("Somebody you know"));
});
it("a card and a fundraiser are pages without the name of the test", () => {
  for (const s of [of("invitation", { fields: { form: "card" } }), of("fundraiser")]) {
    const { html } = scene(s, [], "phone");
    expect([s.type, words(html).includes("Name of the test"), html.includes("on Friday.")]).toEqual([s.type, false, true]);
  }
});
it("a message and an invitation by email are found in an inbox", () => {
  for (const [type, fields] of [["message", { form: "email", fromName: "Ann" }], ["message", { form: "email", inbox: "work", fromName: "Ann" }], ["invitation", { fromName: "Ann" }], ["application", { fromName: "Ann" }]] as [Subject["type"], Record<string, string>][]) {
    const s = scene(of(type, { title: "Saturday", fields }), [], "desktop");
    expect([type, s.read, s.html.includes("Saturday")]).toEqual([type, "/email", true]);
  }
});
it("a CV is read page by page", () => expect(scene(of("cv", { text: "# Ann Lee\n\nBaker" }), [], "desktop").html).toContain("Ann Lee"));
