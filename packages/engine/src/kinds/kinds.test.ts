import { describe, expect, it } from "vitest";
import { KINDS, kindOf } from "./index.ts";
import { opening, promptsMark } from "../prompts.ts";
import { text, type Setup, type Subject } from "../types.ts";

const site = { url: "https://example.com", mode: "blind", task: "buy a mug", devices: "mixed", personas: [], signedIn: false, spendLimit: 5, visitorModel: "m", reportModel: "m", parallelVisitors: 2 } as Setup;
const pageSubject: Subject = { type: "page", title: "Hello", text: "Some words", files: [], fields: {} };

describe("kinds", () => {
  it("a setup without a subject is a website test", () => {
    expect(kindOf(site).type).toBe("website");
    expect(kindOf({ ...site, subject: pageSubject }).type).toBe("page");
  });

  it("the website kind is the existing wording", () => {
    const k = kindOf(site);
    expect(k.study).toBe(text.study);
    for (const mode of ["blind", "motivation", "task"] as const) {
      const s = { ...site, mode };
      expect(k.opening(s, "a reason")).toBe(opening(s, "a reason"));
    }
    expect(k.noun).toBe("website");
    expect(k.readers).toBe("visitors");
  });

  it("website prompts are unchanged", () => {
    expect(promptsMark()).toBe("1b556a5b8b6d6533");
  });

  it("the page kind reads a page", () => {
    const k = KINDS.page!;
    expect(k.noun).toBe("page");
    expect(k.readers).toBe("readers");
    expect(k.study).not.toMatch(/website/i);
    expect(k.study).toContain("a page someone sent you");
    expect(k.study).toContain("How real people read");
    expect(k.checks(pageSubject)).toEqual([]);
  });
});
