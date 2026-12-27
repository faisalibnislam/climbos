import { describe, expect, it } from "vitest";
import * as E from "./index.ts";

const subject = (type: E.Subject["type"], form: string, text = ""): E.Subject => ({ type, title: "", files: [], text, fields: { form } });
const checks = (type: E.Subject["type"], form: string, text: string) => Object.fromEntries(E.writingChecks(subject(type, form, text)).map((c) => [c.id, c]));
const PLAIN = "Mara drove the lorry down to the harbour before it was light. Her sister was asleep in the seat beside her. The road was empty and the rain had stopped. They had not talked since the border. ";
const long = (n: number) => `${Array.from({ length: n }, (_, i) => (i ? "word" : "Word")).join(" ")}.`;

describe("the free checks of a text", () => {
  it("need the text and nothing else, and never lower a grade", () => {
    for (const type of ["story", "script", "videoScript", "article"] as const) for (const form of E.WORK_FORMS[type]) {
      expect(E.kindOf({ subject: subject(type, form) }).checks(subject(type, form))).toEqual([]);
      const all = E.kindOf({ subject: subject(type, form) }).checks(subject(type, form, PLAIN.repeat(40)));
      expect(all.map((c) => c.id)).toEqual(expect.arrayContaining(["length", "sentences", "blanks"]));
      for (const c of all) { expect([c.weight, c.result === "fail"]).toEqual([0, false]); expect(E.ids("check")).toContain(c.area); expect(`${c.title} ${c.detail}`).not.toMatch(/undefined|NaN|Infinity|\b1 (?:words|minutes|sentences|places)\b/); expect(c.examples.length).toBeLessThanOrEqual(5); }
    }
  });
  it("say how long it is, to read or to say", () => {
    expect(checks("article", "article", PLAIN.repeat(23)).length).toMatchObject({ area: "layout", result: "pass", detail: expect.stringContaining("851 words, about 4 minutes to read") });
    expect(checks("videoScript", "ad", PLAIN).length!.detail).toMatch(/^37 words, about 15 seconds to say/);
    expect(checks("videoScript", "ad", PLAIN.repeat(10)).length!.result).toBe("warning");
    expect(checks("story", "novel", PLAIN.repeat(100)).length).toMatchObject({ result: "warning", detail: expect.stringMatching(/first part/) });
    expect(checks("story", "novel", PLAIN.repeat(2300)).length!.result).toBe("pass");
  });
  it("tell the reading level of English only", () => {
    expect(checks("article", "article", PLAIN.repeat(10)).level).toMatchObject({ result: "pass", detail: expect.stringMatching(/school grade [2-6]\b/) });
    const hard = "Notwithstanding the aforementioned considerations, the organisational implementation of interdisciplinary methodologies necessitates comprehensive administrative reconfiguration of the institutional infrastructure and its accompanying regulatory responsibilities. ";
    expect(checks("article", "article", hard.repeat(8)).level).toMatchObject({ result: "warning", detail: expect.stringContaining("university") });
    const german = "Mara fuhr den Lastwagen zum Hafen, bevor es hell wurde. Ihre Schwester schlief neben ihr. Die Strasse war leer und der Regen hatte aufgehört. ";
    expect(checks("article", "article", german.repeat(12)).level).toMatchObject({ result: "notChecked", detail: expect.stringContaining("English") });
    expect(checks("article", "article", "Too short to say.").level!.result).toBe("notChecked");
    // Headings of scenes and names of speakers would only blur it.
    expect(checks("script", "film", PLAIN.repeat(20)).level).toBeUndefined();
  });
  it("find the longest sentences, also over lines somebody broke by hand", () => {
    const c = checks("story", "novel", `${PLAIN}${long(70)} ${long(60)} ${PLAIN}`).sentences!;
    expect([c.result, c.examples.length]).toEqual(["warning", 2]);
    expect(c.examples[0]).toMatch(/^70 words: “Word word/);
    const wrapped = Array.from({ length: 6 }, () => Array.from({ length: 12 }, () => "words").join(" ")).join("\n");
    expect(checks("story", "novel", `${wrapped}.`).sentences!.examples[0]).toMatch(/^72 words/);
    expect(checks("story", "novel", PLAIN.repeat(5)).sentences).toMatchObject({ result: "pass", detail: expect.stringMatching(/longest has 12 words/) });
    // Read aloud, thirty words are a long breath already.
    expect([checks("videoScript", "podcast", `${PLAIN}${long(35)}`).sentences!.result, checks("article", "article", `${PLAIN}${long(35)}`).sentences!.result]).toEqual(["warning", "pass"]);
    expect(checks("story", "novel", "Mr. Bell met Dr. Hale at the gate by the water.").sentences!.detail).toContain("11 words");
  });
  it("count what is spoken, however the quotes are written", () => {
    const share = (text: string) => Number(/(\d+)%/.exec(checks("story", "shortStory", text).dialogue!.detail)?.[1] ?? 0);
    for (const t of ["“Come in now please,” said Mara at once.", "\"Come in now please,\" said Mara at once.", "«Come in now please,» said Mara at once.", "‘Come in now please,’ said Mara at once.", "'Come in now please,' said Mara at once."]) expect([t, share(t)]).toEqual([t, 50]);
    expect(share("It was Mara's lorry and the sisters' road, wasn't it?")).toBe(0);
    expect(checks("story", "shortStory", PLAIN).dialogue).toMatchObject({ result: "pass", detail: expect.stringContaining("No spoken lines") });
    const scene = "INT. LORRY - DAWN\n\nMara drives.\n\nMARA\n(quietly)\nWe should have called him.\n\nCUT TO:\n\nJUNE: Too late.\n";
    expect(checks("script", "film", scene).dialogue!.detail).toMatch(/^About 41% /);
    expect(checks("script", "film", PLAIN).dialogue!.result).toBe("notChecked");
    expect(checks("article", "article", PLAIN).dialogue).toBeUndefined();
  });
  it("notice sentences in a row that start with the same word", () => {
    const same = "He ran. He fell. He got up. He ran on. ";
    const c = checks("story", "shortStory", `${PLAIN}${same}${PLAIN}`).openings!;
    expect(c).toMatchObject({ result: "warning", examples: [expect.stringMatching(/^4 in a row with “He”: “He ran\./)] });
    expect(c.detail).toMatch(/on purpose/);
    expect(checks("story", "shortStory", PLAIN.repeat(4)).openings!.result).toBe("pass");
    // One in a whole book is nothing to speak of.
    expect(checks("story", "novel", `${PLAIN.repeat(400)}${same}`).openings!.result).toBe("pass");
    expect(checks("script", "stage", same).openings).toBeUndefined();
  });
  it("find what was never filled in, and leave real words alone", () => {
    for (const t of ["He was TK years old.", "Then TODO the fight.", "She came from [town name].", "Ask [insert expert] first.", "Hello {{first_name}}.", "Lorem ipsum dolor sit.", "Born in ____ near here."]) expect([t, checks("article", "article", t).blanks!.result]).toEqual([t, "warning"]);
    for (const t of ["She shops at TK Maxx.", "Chapter XXX", "He [the mayor] agreed.", "A line\n________\nand more.", "See [1] and [the report](https://example.com)."]) expect([t, checks("article", "article", t).blanks!.result]).toEqual([t, "pass"]);
    // Square brackets are how a video script says what is shown.
    for (const t of ["[INTRO MUSIC]", "[insert clip of the lorry]", "[title card]"]) expect([t, checks("videoScript", "video", `${t} Hello there.`).blanks!.result]).toEqual([t, "pass"]);
  });
  it("say in which part something is, when the parts are given", () => {
    const parts = [{ title: "Chapter 1", text: PLAIN }, { title: "Chapter 2", text: `${PLAIN}${long(70)} TK happens.` }];
    const all = Object.fromEntries(E.writingChecks(subject("story", "novel"), parts).map((c) => [c.id, c]));
    expect(all.blanks!.examples[0]).toMatch(/^Chapter 2: “.*TK happens/);
    expect(all.sentences!.examples[0]).toMatch(/^Chapter 2, 70 words: /);
  });
  it.each([["quotes", "‘A "], ["straight quotes", "\"'A "], ["dashes", "—\n"], ["empty lines", " \n\n"], ["titles", "Mr. "], ["blanks", "TK "], ["brackets", "[insert "], ["braces", "{{"], ["spaces", "word                    "], ["names", "MARA (\n\n"], ["one word", "ha"], ["the same start", "He ran. "]])("aren't held up by a text that is all %s", (_, bit) => {
    for (const [type, form] of [["story", "novel"], ["script", "film"]] as const) {
      const start = performance.now();
      checks(type, form, `Start. ${bit.repeat(Math.ceil(400_000 / bit.length))}`);
      expect(performance.now() - start).toBeLessThan(2500);
    }
  });
  it("read any script, a text without a word, and a whole book in good time", () => {
    expect(checks("story", "shortStory", "他走了。他回来了。她在等他。").sentences!.result).toBe("pass");
    expect(E.writingChecks(subject("article", "post", " \n ")) ).toEqual([]);
    expect(checks("article", "post", "👍🏽 👍🏽").length).toBeUndefined();
    const start = performance.now();
    checks("story", "novel", PLAIN.repeat(4200));
    expect(performance.now() - start).toBeLessThan(5000);
  });
});
