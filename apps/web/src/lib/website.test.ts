import { describe, expect, test } from "vitest";
import { bare, fixText, worstFirst } from "./website";

describe("what to fix first", () => {
  const p = (severity: string, times = 1, last = 1, back = false) => ({ severity, times, last, back });
  test("is the worst, then what came back, then what was seen most, then the newest", () => {
    const list = [p("low", 9), p("high", 1, 5), p("high", 1, 9), p("high", 4), p("high", 1, 1, true), p("critical")];
    expect([...list].sort(worstFirst)).toEqual([list[5], list[4], list[3], list[2], list[1], list[0]]);
  });
  test("is copied with its website and the fix", () => {
    expect(fixText({ host: "a.example", title: "The button does nothing", fix: "Link it." })).toBe("The button does nothing\nWebsite: a.example\n\nHow to fix it: Link it.");
    expect(fixText({ host: "a.example", title: "T", fix: "" })).toBe("T\nWebsite: a.example");
  });
});
test("addresses compare without www", () => { expect(bare("WWW.A.example")).toBe("a.example"); expect(bare("a.example")).toBe("a.example"); });
