// Pieces of writing, a support exchange and an assistant's answer, as sheets of paper.
import { describe, expect, it } from "vitest";
import { exchangesText, PAPER, PIECES, piecesText, type Asked, type DocBlock, type Subject } from "@climbos/engine";
import { paperScene, scene, sheetsFor } from "./index.ts";
import { page, pages, sound, titleOf } from "./sheet.fixture.ts";

const of = (type: Subject["type"], text: string, fields: Record<string, string> = {}): Subject => ({ type, title: "Tidewell", text, files: [], fields });
const answer = (text: string, over: Partial<Asked> = {}): Asked => ({ question: "Which bill app should I get?", answer: text, sources: [], searches: 1, at: "2026-12-22", model: "m", ...over });
const ai = of("aiAnswer", "", { category: "bill reminder apps", rivals: "Pellowick" });
const line = (b: DocBlock) => (b.t === "table" ? `table ${b.rows.map((r) => r.join("|")).join("/")}` : b.t === "pic" ? "pic" : `${b.t} ${b.text}`);
const blocks = (text: string, over: Partial<Asked> = {}) => sheetsFor(ai, { asked: answer(text, over) })[0]!.blocks.map(line);
const main = (html: string) => /<main[^>]*>(.*)<\/main>/s.exec(html)![1]!;

describe("the pieces of a company's writing", () => {
  const pieces = [{ title: "Home", text: "Home delivery in a day.\n\nWe bring it to the door." }, { title: "Receipt", text: "Thanks!\nYour order is on its way." }, { title: "Error", text: "=== not a title ===\nSomething broke." }], s = of("brandVoice", piecesText(pieces));
  it("are a sheet each, under their titles, with a contents list", () => {
    const sheets = sheetsFor(s), drawn = scene(s, [], "desktop");
    expect(sheets.map((x) => x.title)).toEqual(["Home", "Receipt", "Error"]);
    expect(sheets[0]!.blocks.filter((b) => b.t === "p").map(line)).toEqual(["p Home delivery in a day.", "p We bring it to the door."]);
    expect(page(drawn, PAPER.contents).match(/<li>/g)).toHaveLength(3);
    for (const [i, p] of ["/", "/p/2", "/p/3"].entries()) { expect(titleOf(page(drawn, p))).toBe(`Page ${i + 1} of 3: ${pieces[i]!.title}`); expect(main(page(drawn, p))).toMatch(new RegExp(`<h2[^>]*>${pieces[i]!.title}</h2>`)); }
    expect(main(page(drawn, "/p/3"))).toContain("=== not a title ===");
    sound(drawn);
  });
  it("say a title once when the piece starts with it", () => {
    const html = scene(of("brandVoice", piecesText([{ title: "About us", text: "About us\n\nWe make lamps." }, pieces[1]!])), [], "desktop").html;
    expect(main(html).split("About us")).toHaveLength(2);
  });
  it("are eight at most, and with none there is nothing to play", () => {
    expect(sheetsFor(of("brandVoice", piecesText(Array.from({ length: 12 }, (_, i) => ({ title: `T${i}`, text: "Words" })))))).toHaveLength(PIECES.most);
    expect(() => scene(of("brandVoice", " "), [], "desktop")).toThrow("unread");
  });
});

describe("a support exchange", () => {
  const s = of("support", exchangesText([{ asked: "My lamp flickers.", reply: "Hello,\n\nPlease change the bulb." }, { asked: "Where is my parcel?", reply: "It left on Monday.\n- Track it here" }]), { from: "bot", company: "Larkfield" });
  it("is the reader's own and no other", () => {
    expect(sheetsFor(s, { turn: 1 })).toEqual([{ title: "", blocks: [{ t: "h", level: 1, text: "You wrote" }, { t: "p", text: "Where is my parcel?" }, { t: "h", level: 1, text: "The reply" }, { t: "p", text: "It left on Monday.\n- Track it here" }] }]);
    const second = scene(s, [], "phone", undefined, undefined, { turn: 1 });
    expect(pages(second)).toEqual(["/"]); expect(main(second.html)).not.toMatch(/lamp|bulb|bot\b/i); sound(second);
    expect(scene(s, [], "phone").html).toContain("My lamp flickers.");
    expect(sheetsFor(s, { turn: 9 })).toEqual(sheetsFor(s));
  });
  it("with no whole exchange there is nothing to play", () => { expect(() => scene(of("support", "Only a question"), [], "desktop")).toThrow("unread"); });
});

describe("an assistant's answer", () => {
  it("is what was asked, what was said and where it was found, in words", () => {
    expect(blocks("Two are worth a look:\n\n1. **Pellowick**, the cheaper one\n2. Tidewell\n\n## In short\nTake *either*.", { sources: [{ title: "Bill apps compared", host: "notes.example" }, { title: "", host: "lists.example" }] })).toEqual([
      "h You asked", "p Which bill app should I get?", "h The answer", "p Two are worth a look:", "p 1. Pellowick, the cheaper one\n2. Tidewell", "h In short", "p Take either.", "h Sources", "li Bill apps compared (notes.example)", "li lists.example",
    ]);
  });
  it("runs nothing and links nowhere", () => {
    const asked = answer("<script>alert(1)</script>\n- **Acme** [site](javascript:alert(1))", { question: "<b>Which?</b>", sources: [{ title: "<img src=x>", host: "a.example" }] }), sheets = sheetsFor(ai, { asked });
    expect(sheets[0]!.blocks.map(line)).toEqual(expect.arrayContaining(["p <script>alert(1)</script>", "li Acme site"]));
    for (const s of [paperScene(ai, [], "desktop", sheets), scene(ai, [], "phone", undefined, undefined, { asked })]) { expect(s.html).not.toMatch(/<script|<img|href="javascript/); expect(main(s.html)).not.toContain("<a "); sound(s); }
  });
  it("reads as an answer would look, whatever marks it is written with", () => {
    const cases: [string, string[]][] = [
      ["* one\n• two\n+ three\n10. four", ["li one", "li two", "li three", "p 10. four"]],
      ["__Bold__ and `code` and ***both***", ["p Bold and code and both"]],
      ["It costs 2*3*4 and snake_case_name stays, as does C# and #1.", ["p It costs 2*3*4 and snake_case_name stays, as does C# and #1."]],
      ["See [the list](https://a.example/x_(y)) or [1].", ["p See the list or [1]."]],
      ["### **Pellowick** ###\nWords", ["h Pellowick", "p Words"]],
      ["| App | Price |\n|---|:--:|\n| **Tidewell** | $4 |\n\nDone", ["table App|Price/Tidewell|$4", "p Done"]],
      ["One\n\n---\n\nTwo", ["p One", "p Two"]],
      ["```\nplain\n```", ["p plain"]],
      ["> Quoted", ["p Quoted"]],
      ["-5 degrees\n2026. A year", ["p -5 degrees\n2026. A year"]],
    ];
    for (const [text, want] of cases) expect(blocks(text).slice(3), text).toEqual(want);
  });
  it("keeps the numbers of a list, and what is under a point under it", () => {
    const cases: [string, string[]][] = [
      ["The top 3, in order:\n1. Gusto\n2. Tidewell\n   - good for small teams\n3. Rippling", ["p The top 3, in order:", "p 1. Gusto\n2. Tidewell\n– good for small teams\n3. Rippling"]],
      ["1. **Gusto**\n\n   - Cheap\n   - Quick\n\n2. **Tidewell**\n\n   Good for small teams.\n\nThat is all.", ["p 1. Gusto\n– Cheap\n– Quick\n2. Tidewell\nGood for small teams.", "p That is all."]],
      ["1. Gusto\n- cheap\n2) Tidewell", ["p 1. Gusto\n– cheap\n2) Tidewell"]],
      ["1. Gusto\n2. Rippling\n\nFor sharing:\n\n1. Tidewell\n2. Pellowick", ["p 1. Gusto\n2. Rippling", "p For sharing:", "p 1. Tidewell\n2. Pellowick"]],
      ["1. Gusto\n\nIt is the best known.\n\n2. Tidewell\n\nIt is newer.", ["p 1. Gusto", "p It is the best known.", "p 2. Tidewell", "p It is newer."]],
      ["1. Gusto\n2. Rippling\n\n1. Tidewell", ["p 1. Gusto\n2. Rippling", "p 1. Tidewell"]],
      ["- Gusto\n  - cheap\n\t- quick\n    1. to set up\n- Tidewell\n  Newer.\n\nDone", ["li Gusto\n– cheap\n– quick\n– 1. to set up", "li Tidewell\nNewer.", "p Done"]],
      [" - Gusto\n - Tidewell\n- Rippling", ["li Gusto", "li Tidewell", "li Rippling"]],
      [" 9. Gusto\n10. Tidewell", ["p 9. Gusto\n10. Tidewell"]],
      ["1. Gusto\n2. Tidewell\n\n- Both are paid\n- Both have trials", ["p 1. Gusto\n2. Tidewell", "li Both are paid", "li Both have trials"]],
      ["> 1. Gusto\n>    - cheap\n> 2. Tidewell", ["p 1. Gusto\n– cheap\n2. Tidewell"]],
      ["### 1. Gusto\n- cheap\n\n### 2. Tidewell\n- newer", ["h 1. Gusto", "li cheap", "h 2. Tidewell", "li newer"]],
      ["1. Gusto\n\n| App | Price |\n|---|---|\n| Gusto | $4 |\n\n2. Tidewell", ["p 1. Gusto", "table App|Price/Gusto|$4", "p 2. Tidewell"]],
    ];
    for (const [text, want] of cases) for (const t of [text, text.replaceAll("\n", "\r\n")]) expect(blocks(t).slice(3), text).toEqual(want);
  });
  it("reads a table with or without its outer bars", () => {
    const cases: [string, string[]][] = [
      ["App | Price\n--- | ---:\n**Tidewell** | $4\nGusto | $6\n\nDone", ["table App|Price/Tidewell|$4/Gusto|$6", "p Done"]],
      ["Compared:\nApp | Price\n:-- | --\nTidewell | $4\nThat is all.", ["p Compared:", "table App|Price/Tidewell|$4", "p That is all."]],
      ["| App | Price\n|---|---\n| Tidewell | $4", ["table App|Price/Tidewell|$4"]],
      ["| App | Plans |\n|---|---|\n| Tidewell | Solo \\| Team |", ["table App|Plans/Tidewell|Solo | Team"]],
      ["Use A | B to choose.\nOr C | D.", ["p Use A | B to choose.\nOr C | D."]],
      ["Words\n---\nMore", ["p Words", "p More"]],
    ];
    for (const [text, want] of cases) expect(blocks(text).slice(3), text).toEqual(want);
  });
  it("tells the audit its subject and not the brand", () => {
    const s = scene(ai, [], "desktop");
    expect(sheetsFor(ai)).toEqual([{ title: "Answers about bill reminder apps", blocks: [{ t: "p", text: "Each buyer gets their own answer." }] }]);
    expect(main(s.html)).toContain("bill reminder apps"); expect(s.html).not.toMatch(/Tidewell|Pellowick/);
    expect(sheetsFor(of("aiAnswer", ""))[0]!.title).toBe("Answers");
  });
});

it("ready sheets are drawn in place of the subject's own text and files", () => {
  const s = of("proposal", "Pasted words that stay out"), html = paperScene(s, [], "desktop", [{ title: "Ready", blocks: [{ t: "p", text: "These words" }] }]).html;
  expect(html).toContain("These words"); expect(html).not.toContain("Pasted words");
  expect(paperScene(s, [], "desktop").html).toContain("Pasted words");
});
