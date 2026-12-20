import { describe, expect, it } from "vitest";
import { docOf, problemsOf, type Block, type EmailDoc, type Line } from "@climbos/cloud/letter";
import { after, change, find, fromJson, insert, keep, layout, LAYOUTS, MAIN, make, moveBy, moveTo, redo, START, tag, take, toJson, undo, wordsFromJson, wordsToJson } from "@/screens/campaigns/blocks";

const line = (id: string): Block => ({ id, type: "line" }), button = (id: string): Extract<Block, { type: "button" }> => ({ id, type: "button", text: "Go", link: "https://example.test", side: "left" });
const doc = (...blocks: Block[]): EmailDoc => ({ ...layout("empty"), blocks }), ids = (d: EmailDoc) => d.blocks.map((b) => b.id).join("");
const two = (): Block => ({ id: "c", type: "columns", columns: [[button("x"), button("y")], []] });

describe("blocks", () => {
  it("puts in, changes and takes out, also inside a column", () => {
    const d = insert(doc(line("a"), two()), { list: "c:1", at: 0 }, button("z"));
    expect(find(d, "z")?.spot).toEqual({ list: "c:1", at: 0 });
    expect(find(change(d, "z", { text: "Read" }), "z")?.block).toMatchObject({ text: "Read", link: "https://example.test" });
    expect(find(take(d, "x"), "x")).toBeNull();
    expect(find(take(d, "x"), "y")?.spot.at).toBe(0);
  });
  it("keeps what doesn’t fit out of a column", () => {
    const d = doc(line("a"), two());
    expect(insert(d, { list: "c:0", at: 0 }, line("q"))).toBe(d);
    expect(after(d, "x", "line")).toEqual({ list: MAIN, at: 2 });
    expect(after(d, "x", "text")).toEqual({ list: "c:0", at: 1 });
    expect(after(d, null, "line")).toEqual({ list: MAIN, at: 2 });
  });
  it("moves to before a place, and stops at the ends", () => {
    const d = doc(line("a"), line("b"), line("d"));
    expect(ids(moveTo(d, "a", 3))).toBe("bda");
    expect(ids(moveTo(d, "d", 0))).toBe("dab");
    expect(moveTo(d, "b", 1)).toBe(d);
    expect(moveTo(d, "b", 2)).toBe(d);
    expect(ids(moveBy(d, "a", 1))).toBe("bad");
    expect(ids(moveBy(d, "d", -1))).toBe("adb");
    expect(moveBy(d, "a", -1)).toBe(d);
    expect(find(moveBy(doc(two()), "x", 1), "x")?.spot.at).toBe(1);
  });
  it("makes layouts and blocks the server takes", () => {
    for (const l of LAYOUTS) expect(() => docOf(layout(l.id))).not.toThrow();
    for (const t of ["text", "heading", "button", "line", "space", "columns"] as const) expect(() => docOf(doc(make(t)))).not.toThrow();
    expect(problemsOf(layout("letter")).filter((p) => p.stops)).toEqual([]);
  });
});

describe("steps back", () => {
  it("goes back and on again, with typing in one place as one step", () => {
    const a = doc(), b = doc(line("a")), c = doc(line("a"), line("b")), d = doc(line("d"));
    let p = keep(START, a, "t", 1000);
    p = keep(p, b, "t", 1500);
    expect(p.back).toEqual([a]);
    p = keep(p, c, "", 1600);
    const one = undo(p, d)!;
    expect(one.doc).toBe(c);
    expect(redo(one.past, one.doc)!.doc).toBe(d);
    expect(undo(one.past, one.doc)!.doc).toBe(a);
    expect(undo(START, a)).toBeNull();
    expect(keep(one.past, c, "", 9000).on).toEqual([]);
  });
  it("remembers 50", () => { let p = START; for (let i = 0; i < 60; i++) p = keep(p, doc(line(String(i))), "", i); expect(p.back).toHaveLength(50); expect(ids(p.back[0]!)).toBe("10"); });
});

describe("text", () => {
  it("comes back from the text editor as it went in", () => {
    const lines: Line[] = [{ spans: [{ text: "Hi {{firstName|there}}, " }, { text: "bold", bold: true }, { text: " and " }, { text: "a link", link: "https://example.test/" }] }, { spans: [{ text: "one\ntwo" }] }, { list: "bullet", spans: [{ text: "a" }] }, { list: "bullet", spans: [{ text: "b" }] }, { list: "number", spans: [{ text: "c", italic: true }] }, { spans: [] }];
    expect(fromJson(toJson(lines))).toEqual(lines);
    expect(toJson(lines).content).toHaveLength(5);
    expect(toJson([{ spans: [{ text: "{{firstName|there}}" }] }]).content?.[0]?.content?.[0]).toEqual({ type: "field", attrs: { key: "firstName", or: "there" } });
  });
  it("is never without a line", () => expect(fromJson({ type: "doc", content: [] })).toEqual([{ spans: [] }]));
  it("keeps one line to one line", () => { expect(wordsFromJson(wordsToJson("News for {{company.name}}\nnow"))).toBe("News for {{company.name}} now"); expect(wordsFromJson(wordsToJson(""))).toBe(""); });
  it("writes a field without signs that would break it", () => { expect(tag("firstName", "a|b}}")).toBe("{{firstName|ab}}"); expect(tag("jobTitle")).toBe("{{jobTitle}}"); });
});
