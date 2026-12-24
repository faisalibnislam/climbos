// The types of phase 6 reach their own scenes, and every other type the one it always had.
import { describe, expect, it } from "vitest";
import { PPTX, SHELF, SHELF_OTHERS, type Asked, type Subject } from "@climbos/engine";
import { boardScene, paperScene, scene, slidesScene } from "./index.ts";
import { inboxScene } from "./inbox.ts";
import { json } from "./sheet.fixture.ts";

const subject = (type: Subject["type"], over: Partial<Subject> = {}): Subject => ({ type, title: "Tidewell", text: "A few words.", files: [], fields: { seed: "ab12" }, ...over });

describe("the scenes of phase 6", () => {
  it("a shelf puts the tested item at its place, and a sequence is an inbox a day", () => {
    const { email } = scene(subject("newsletter"), [], "phone");
    expect([...scene(subject("sequence"), [], "phone", undefined, undefined, { emails: [email!, email!] }).files.keys()]).toContain("/d/2/email");
    for (const type of ["appListing", "youtube"] as const) expect([...scene(subject(type), [], "phone", undefined, undefined, { place: 3 }).html.matchAll(/class="name" href="([^"]+)"/g)].findIndex((m) => m[1] === SHELF.own)).toBe(2);
    expect(SHELF_OTHERS).toBe(7);
  });

  it("the words of a company, a reply and an answer are drawn on paper", () => {
    const asked: Asked = { question: "q", answer: "It says so.", sources: [], searches: 0, at: "2026-12-22", model: "m" }, words = { aiAnswer: "", brandVoice: "=== Home ===\nIt says so.", support: "=== Exchange 1 ===\nIs it so?\n--- reply ---\nIt says so." };
    for (const type of ["aiAnswer", "brandVoice", "support"] as const) expect(scene(subject(type, { text: words[type] }), [], "desktop", undefined, undefined, { asked }).html).toContain("It says so.");
  });

  it("a newsletter, a deck, a one-pager and a job post are drawn as before", () => {
    const mail = scene(subject("newsletter"), [], "desktop"), deck = subject("deck", { files: [{ name: "a.pptx", mime: PPTX, size: 1, asset: "a" }] }), slides = [json("doc.json", "a.pptx", { sheets: [{ title: "Plan", blocks: [{ t: "p", text: "Words" }] }], total: 1, embedded: 0, hidden: 0 })], pager = subject("onePager"), job = subject("jobPost");
    expect({ ...mail, after: null }).toEqual({ ...inboxScene(subject("newsletter"), [], "desktop", mail.email!, "personal"), after: null });
    expect(scene(deck, slides, "phone")).toEqual(slidesScene(deck, slides, "phone"));
    expect(scene(pager, [], "phone")).toEqual(paperScene(pager, [], "phone"));
    expect(scene(job, [], "desktop", undefined, undefined, { place: 4 })).toEqual(boardScene(job, "desktop", 4));
    expect(scene(job, [], "desktop")).toEqual(boardScene(job, "desktop", 1));
    // Which reader is looking changes nothing on paper.
    expect(scene(pager, [], "phone", undefined, { turn: 3 } as never)).toEqual(paperScene(pager, [], "phone"));
  });
});
