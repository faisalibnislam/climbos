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

  it("only the page kind shows files, and only PDFs and pictures", () => {
    expect(KINDS.website!.shows("application/pdf")).toBe(false);
    for (const m of ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif"]) expect(KINDS.page!.shows(m)).toBe(true);
    for (const m of ["video/mp4", "text/plain", "text/html", "message/rfc822", "image/svg+xml"]) expect(KINDS.page!.shows(m)).toBe(false);
  });

  it("a page reader with no reason written is still told what the page is", () => {
    const paged = { ...site, mode: "motivation" as const, subject: pageSubject };
    expect(KINDS.page!.opening(paged, "Your manager asked you to check it")).toBe("Your situation: Your manager asked you to check it\n\nSomeone has sent you this page. Decide for yourself whether it's worth your time.");
    for (const none of ["", "   "]) expect(KINDS.page!.opening(paged, none)).toBe("Someone has sent you this page. Decide for yourself whether it's worth your time.");
  });

  it("website prompts are unchanged", () => {
    expect(promptsMark()).toBe("1b556a5b8b6d6533");
  });
  it("a website setup has the website mark, and a page setup a mark of its own words", () => {
    const paged = { ...site, subject: pageSubject }, page = KINDS.page!, mark = promptsMark(paged);
    expect(promptsMark(site)).toBe("1b556a5b8b6d6533");
    expect(mark).toMatch(/^[0-9a-f]{16}$/);
    expect(mark).not.toBe("1b556a5b8b6d6533");
    const study = page.study, act = page.act;
    try {
      page.study = `${study} `;
      expect(promptsMark(paged)).not.toBe(mark);
      page.study = study;
      page.act = { ...act, description: `${act.description} ` };
      expect(promptsMark(paged)).not.toBe(mark);
    } finally { page.study = study; page.act = act; }
    expect(promptsMark(paged)).toBe(mark);
    expect(promptsMark(site)).toBe("1b556a5b8b6d6533");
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
