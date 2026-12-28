import { describe, expect, it } from "vitest";
import { words } from "./doc.ts";
import { fnv1a } from "./hash.ts";
import { slow } from "../test/speed.ts";
import { countWords, MOST_IN_PIECE, MOST_LETTERS, MOST_LETTERS_IN_PIECE, MOST_WORDS, pieces, sections, sectionsAt, tooLong, type Section, type WorkForm } from "./writing.ts";

const SAID = ["The rain came early that year.", "Nobody in the valley had seen the like of it.", "Ada put the kettle on and waited for the van.", "“You’re late,” she said.", "He took off his hat and said nothing at all."];
/** Prose of about this many words, in paragraphs of about 40. */
const prose = (n: number, end = "\n\n") => { let out = "", had = 0; for (let i = 0; had < n; i++) { const s = SAID[i % 5]!; out += `${s}${i % 5 === 4 ? end : " "}`; had += countWords(s); } return `${out.trimEnd()}\n\n`; };
const titles = (text: string, form: WorkForm) => sections(text, form).map((s) => s.title);
const joined = (all: { text: string }[]) => all.map((s) => s.text).join("");
const sizes = (s: Section[], form: WorkForm) => pieces(s, form).map((p) => countWords(p.text));
const book = (chapters: number, words: number) => Array.from({ length: chapters }, (_, i) => `Chapter ${i + 1}\n\n${prose(words)}`).join("");
/** What holds for every text: nothing is lost, nobody gets too much at once, and the numbers follow on. */
function sound(s: Section[], form: WorkForm) {
  const all = pieces(s, form), whole = joined(s);
  const count = countWords(whole), long = whole.length > 20 * count;
  if (!count) { expect(all).toEqual([]); return all; }
  expect(joined(all)).toBe(whole);
  let at = 0;
  for (const p of all) {
    expect(p.from).toBe(at);
    // Only a word longer than a step goes on in the next one.
    expect(p.to).toBeGreaterThanOrEqual(long ? p.from : p.from + 1);
    expect(p.text.length).toBeLessThanOrEqual(MOST_LETTERS_IN_PIECE);
    expect(p.text).not.toBe("");
    expect(countWords(p.text)).toBeLessThanOrEqual(MOST_IN_PIECE);
    expect(p.title.trim()).not.toBe("");
    expect(p.text.isWellFormed()).toBe(true);
    at = p.to;
  }
  expect(at).toBe(count);
  return all;
}

describe("counting words", () => {
  it("counts them as people do, also where nobody writes spaces", () => {
    expect([countWords(""), countWords(" — … "), countWords("Don’t stop, wörld")]).toEqual([0, 0, 3]);
    expect(countWords("我们在图书馆看书")).toBeGreaterThan(3);
    expect(countWords("我们在图书馆看书")).toBeLessThan(8);
    expect(countWords("আমি বাংলায় গান গাই")).toBe(4);
    expect(countWords("كتب الولد الدرس")).toBe(3);
  });
  it("counts a long text in stretches as it would in one go", () => {
    const texts = [prose(20_000), prose(5000, " "), "Don’t stop-start; 3.14 or 1,000 — “no”. ".repeat(900), "👩‍👩‍👧 rain, e\u0301t\u0301 ".repeat(2000), "আমি বাংলায় গান গাই ".repeat(2000), "a".repeat(50_000), `${"b".repeat(9000)} ${"Straßenbahn".repeat(3000)}`, "雨。".repeat(5000), "Rain\r\n".repeat(5000), "𝒜𝒷".repeat(9000)];
    for (const text of texts) expect(countWords(text)).toBe(words(text));
    const chinese = "我们在图书馆看书，天下着雨。".repeat(2000);
    expect(Math.abs(countWords(chinese) - words(chinese))).toBeLessThan(5);
    expect(Math.abs(countWords("我们在图书馆看书".repeat(4000)) - words("我们在图书馆看书".repeat(4000)))).toBeLessThan(20);
  });
});

describe("finding the parts of a text", () => {
  it("knows chapters by number, in digits, letters and words", () => {
    expect(titles("My Book\n\nChapter 1\n\nIt began.\n\nCHAPTER TWO\nIt went on.\n\nChapter III: The End\n\nIt ended.\n\nChapter twenty-one. After\n\nQuiet.", "novel")).toEqual(["Chapter 1", "CHAPTER TWO", "Chapter III: The End", "Chapter twenty-one. After"]);
    expect(titles("Prologue\n\nCold.\n\n1.\n\nWarm.\n\n2.\n\nHot.\n\nEpilogue\n\nCold again.", "novel")).toEqual(["Prologue", "1.", "2.", "Epilogue"]);
    expect(titles("I\n\nOne thing.\n\nII\n\nAnother.\n\nIII\n\nThe last.", "story")).toEqual(["I", "II", "III"]);
    expect(titles("Preface\n\nWhy.\n\nChapter 1\n\nRain.\n\nAbout the author\n\nAda.", "novel")).toEqual(["Preface", "Chapter 1", "About the author"]);
    expect(titles("One\n\nA thing.\n\nTwo\n\nAnother.", "novel")).toEqual(["One", "Two"]);
  });
  it("knows chapters in other languages", () => {
    expect(titles("第一章 雨\n\n下雨了。\n\n第二章\n\n天晴了。", "novel")).toEqual(["第一章 雨", "第二章"]);
    expect(titles("অধ্যায় ১\n\nবৃষ্টি এল।\n\nঅধ্যায় ২\n\nরোদ উঠল।", "novel")).toEqual(["অধ্যায় ১", "অধ্যায় ২"]);
    expect(titles("Kapitel 1\n\nEs regnete.\n\nKapitel 2\n\nEs war still.", "novel")).toEqual(["Kapitel 1", "Kapitel 2"]);
    expect(titles("الفصل الأول\n\nجاء المطر.\n\nالفصل الثاني\n\nطلعت الشمس.", "novel")).toEqual(["الفصل الأول", "الفصل الثاني"]);
  });
  it("puts a part's name before its first chapter, and starts the numbers again in each part", () => {
    expect(titles("Part One\n\nChapter 1\n\nRain.\n\nChapter 2\n\nSun.\n\nPart Two\n\nChapter 3\n\nSnow.", "novel")).toEqual(["Part One, Chapter 1", "Chapter 2", "Part Two, Chapter 3"]);
    expect(titles("PART ONE\n\n1\n\nRain.\n\n2\n\nSun.\n\nPART TWO\n\n1\n\nSnow.\n\n2\n\nIce.", "novel")).toEqual(["PART ONE, 1", "2", "PART TWO, 1", "2"]);
  });
  it("doesn't take a sentence, a list or page numbers for headings", () => {
    const none = (text: string) => expect(titles(text, "novel")).toEqual(["The whole text"]);
    none("Part two of the plan was simple.\n\nChapter one was over before it began.\n\nPart one ended there.");
    none("She wrote a list.\n\n1. milk\n2. bread\n3. rope\n\nThen she left.");
    none("7\n\nthat was the number on the door.\n\nIntroductions were made all round.");
    none(Array.from({ length: 6 }, (_, i) => `and then the road went on past the\n\n${i + 1}\n\nmill and over the hill`).join("\n\n"));
  });
  it("keeps a list of contents in one part, so it isn't forty chapters without words", () => {
    const text = `My Book\n\nContents\n${Array.from({ length: 9 }, (_, i) => `Chapter ${i + 1} ..... ${i * 12 + 3}`).join("\n")}\n\nChapter 1\n\nRain.\n\nChapter 2\n\nSun.`;
    expect(titles(text, "novel")).toEqual(["Contents", "Chapter 1", "Chapter 2"]);
    expect(joined(sections(text, "novel"))).toBe(text);
  });
  it("puts a few words before the first chapter into it, and makes a part of them from 30 words on", () => {
    const front = (n: number) => `${"rain ".repeat(n).trim()}\n\nChapter 1\n\nIt began.\n\nChapter 2\n\nIt ended.`;
    expect(sections(front(29), "novel")[0]).toEqual({ title: "Chapter 1", text: `${"rain ".repeat(29).trim()}\n\nChapter 1\n\nIt began.\n\n` });
    expect(titles(front(29), "novel")).toEqual(["Chapter 1", "Chapter 2"]);
    expect(titles(front(30), "novel")).toEqual(["Opening", "Chapter 1", "Chapter 2"]);
    for (const n of [0, 5, 29, 30]) expect(joined(sections(front(n), "novel"))).toBe(front(n));
  });
  it("knows a list of contents with its titles on lines of their own, by its numbers starting again", () => {
    const names = ["The Van", "The Road", "The Sea", "Home"], list = names.map((n, i) => `Chapter ${i + 1}\n${n}`).join("\n"), body = names.map((n, i) => `Chapter ${i + 1}\n${n}\n\n${prose(120)}`).join("");
    for (const text of [`My Book\n\nContents\n\n${list}\n\n${body}`, `Contents\n\nPrologue\n${list}\n\nPrologue\n\n${prose(90)}${body}`, `Contents\n${names.map((n, i) => `${i + 1}\n${n}`).join("\n")}\n\n${names.map((n, i) => `${i + 1}\n\n${n}\n\n${prose(120)}`).join("")}`]) {
      const found = sections(text, "novel"), said = found.map((s) => s.title);
      expect(joined(found)).toBe(text);
      expect(said.filter((t) => t === "Contents")).toHaveLength(1);
      expect(said.slice(-4)).toEqual(text.includes("Chapter") ? ["Chapter 1", "Chapter 2", "Chapter 3", "Chapter 4"] : ["1", "2", "3", "4"]);
      expect(said.length).toBeLessThanOrEqual(6);
    }
    // Short chapters that only come once are chapters.
    expect(titles("Chapter 1\n\nRain.\n\nChapter 2\n\nSun.\n\nChapter 3\n\nSnow.", "novel")).toHaveLength(3);
  });
  it("doesn't take what someone says in a script for a scene", () => {
    for (const line of [".45 caliber, he said.", "ext. 4512, please.", "INTRO", "Hook", ".hidden files, mostly."]) expect(titles(`INT. SHOP - DAY\n\nTOM\n${line}\n\nEXT. YARD - DAY\n\nRain.`, "script"), line).toEqual(["INT. SHOP - DAY", "EXT. YARD - DAY"]);
    for (const line of [".45 caliber, he said.", "ext. 4512, please.", "TOM\n\nINTRO"]) expect(titles(`INT. SHOP - DAY\n\n${line}\n\nRain.`, "script"), line).toEqual(["INT. SHOP - DAY"]);
  });
  it("reads Markdown headings, at the level that parts the work", () => {
    expect(titles("# How to brew\n\nHot water.\n\n## Beans\n\nFresh.\n\n## Water\n\nSoft.\n\n### Note\n\nNot too hot.", "article")).toEqual(["How to brew", "Beans", "Water"]);
    expect(titles("# Part One\n\n## The *Boy*\n\nRain.\n\n## The Girl\n\nSun.\n\n# Part Two\n\n## The Dog\n\nSnow.", "novel")).toEqual(["Part One, The Boy", "The Girl", "Part Two, The Dog"]);
    expect(titles("**Chapter 1**\n\nRain.\n\n**Chapter 2**\n\nSun.", "novel")).toEqual(["Chapter 1", "Chapter 2"]);
    expect(titles("The title\n=========\n\nWords.\n\n```\n# not a heading\n# nor this\n```\n\nMore.", "article")).toEqual(["The title"]);
  });
  it("parts a story at its breaks when it has no chapters", () => {
    expect(titles("Rain.\n\n***\n\nSun.\n\n* * *\n\nSnow.", "story")).toEqual(["Scene 1", "Scene 2", "Scene 3"]);
    expect(titles("Chapter 1\n\nRain.\n\n***\n\nSun.\n\nChapter 2\n\nSnow.", "novel")).toEqual(["Chapter 1", "Chapter 2"]);
  });
  it("knows scenes, forced ones too", () => {
    const text = "FADE IN:\n\nINT. KITCHEN - DAY\n\nAda waits.\n\nEXT. YARD - NIGHT\n\nRain.\n\nint./ext. van - moving\n\nHe drives.\n\n.THE ROOF, LATER #4A#\n\nWind.\n\n...and then nothing.\n\n12 INT. HALL - DAY 12\n\nQuiet.";
    expect(titles(text, "script")).toEqual(["INT. KITCHEN - DAY", "EXT. YARD - NIGHT", "int./ext. van - moving", "THE ROOF, LATER", "INT. HALL - DAY"]);
    expect(titles("ACT I\n\nSCENE 1. A kitchen. Night.\n\nADA. You’re late.\n\nSCENE 2. The yard.\n\nTOM. I know.", "script")).toEqual(["ACT I, SCENE 1. A kitchen. Night.", "SCENE 2. The yard."]);
    expect(titles("[HOOK]\nStop scrolling.\n\nINTRO:\nHi, I’m Ada.\n\nOutro (0:50)\nBye.", "videoScript")).toEqual(["HOOK", "INTRO", "Outro (0:50)"]);
  });
  it("gives one part when there is nothing to go by, and none for no words", () => {
    for (const form of ["novel", "story", "script", "videoScript", "article"] as const) {
      expect(sections("Just words.\n\nAnd more of them.", form)).toEqual([{ title: "The whole text", text: "Just words.\n\nAnd more of them." }]);
      expect([sections("", form), sections(" \n\u200b\n ", form), pieces([], form)]).toEqual([[], [], []]);
    }
  });
  it("loses nothing, whatever ends a line", () => {
    for (const end of ["\n", "\r\n", "\r"]) {
      const text = `\n\n  My Book\n\nChapter 1\n\n${prose(90)}\n\n***\n\nChapter 2\n\nSun.\n\n\n`.replaceAll("\n", end), found = sections(text, "novel");
      expect(joined(found)).toBe(text);
      expect(found.map((s) => s.title)).toEqual(["Chapter 1", "Chapter 2"]);
    }
  });
  it("takes headings a file marks itself", () => {
    const text = "Rain\n\nIt rained.\n\nSun\n\nIt shone.";
    expect(sectionsAt(text, [{ at: 0, end: 4, title: "Rain", level: 1 }, { at: text.indexOf("Sun"), end: text.indexOf("Sun") + 3, title: "Sun", level: 1 }], "novel")).toEqual([{ title: "Rain", text: "Rain\n\nIt rained.\n\n" }, { title: "Sun", text: "Sun\n\nIt shone." }]);
  });
});

describe("an article or a short story", () => {
  it("starts with the headline and first lines, then goes on in steps of about 400 words", () => {
    const s = sections(`# Rain in the valley\n\n${prose(2000)}`, "article"), all = sound(s, "article");
    expect(all[0]!.title).toBe("Headline and first lines");
    expect(all[0]!.text.startsWith("# Rain in the valley")).toBe(true);
    expect(countWords(all[0]!.text)).toBeLessThanOrEqual(150);
    expect(all).toHaveLength(6);
    for (const p of all.slice(1)) expect(Math.abs(countWords(p.text) - 400)).toBeLessThan(110);
    expect(pieces(sections(prose(900), "story"), "story")[0]!.title).toBe("First lines");
  });
  it("has 24 steps at most, and a short one has one", () => {
    expect(sound(sections(prose(30_000), "article"), "article")).toHaveLength(24);
    expect(sound(sections(prose(90_000), "story"), "story")).toHaveLength(24);
    expect(sound(sections(prose(100), "article"), "article")).toHaveLength(1);
  });
  it("turns at a heading where one is near, and never right after it", () => {
    const text = `# Rain\n\n${prose(80)}${Array.from({ length: 5 }, (_, i) => `## Day ${i + 1}\n\n${prose(380)}`).join("")}`, all = sound(sections(text, "article"), "article");
    expect(all.slice(1).map((p) => p.text.slice(0, 8))).toEqual([1, 2, 3, 4, 5].map((n) => `## Day ${n}`));
    expect(all.slice(1).map((p) => p.title)).toEqual([1, 2, 3, 4, 5].map((n) => `Day ${n}`));
    for (let words = 300; words < 500; words += 20) for (const p of pieces(sections(`# Rain\n\n${Array.from({ length: 6 }, (_, i) => `## Day ${i + 1}\n\n${prose(words)}`).join("")}`, "article"), "article")) expect(p.text.trimEnd()).not.toMatch(/## Day \d$/);
  });
  it("is told apart from a book by its length", () => {
    expect([tooLong(90_000, "story"), tooLong(MOST_WORDS, "novel"), tooLong(MOST_WORDS, "script")]).toEqual([null, null, null]);
    expect(tooLong(95_300, "story")).toBe("This story has about 95,000 words, so choose Novel, which takes up to 150,000.");
    expect(tooLong(95_300, "article")).toBe("This article has about 95,000 words and a test takes up to 90,000, so use a shorter part of it.");
    expect(tooLong(162_400, "novel")).toBe("This text has about 162,000 words and a test takes up to 150,000, so use a shorter part of it.");
    expect(tooLong(10, "novel", MOST_LETTERS)).toBeNull();
    expect(tooLong(10, "article", MOST_LETTERS + 1)).toBe("This text has over 1,500,000 letters, which is more than a test takes, so use a shorter part of it.");
    // One word over isn't called the limit itself.
    expect(tooLong(150_001, "novel")).toContain("about 150,001 words");
  });
});

describe("a script", () => {
  const scenes = (n: number, words: number) => sections(Array.from({ length: n }, (_, i) => `INT. ROOM ${i + 1} - DAY\n\n${prose(words)}`).join(""), "script");
  it("joins whole scenes up to about 1,500 words", () => {
    const s = scenes(12, 480), all = sound(s, "script");
    expect(all).toHaveLength(4);
    expect(all[0]!.title).toBe("INT. ROOM 1 - DAY to INT. ROOM 3 - DAY");
    for (const p of all) expect(p.text.startsWith("INT. ROOM")).toBe(true);
  });
  it("makes no step of a part without a word", () => {
    const s = [{ title: "A", text: "* * *\n\n" }, { title: "B", text: "Rain fell.\n\n" }, { title: "C", text: "* * *\n\n" }, { title: "D", text: "Sun rose." }];
    for (const form of ["novel", "script", "article"] as const) sound(s, form);
    expect(sound(s, "novel").map((p) => p.title)).toEqual(["First page", "D"]);
  });
  it("has 45 steps at most", () => {
    for (const s of [scenes(200, 600), scenes(60, 2400), scenes(1, 90_000), scenes(1000, 140), scenes(50, 2990)]) for (const form of ["script", "videoScript"] as const) expect(sound(s, form).length).toBeLessThanOrEqual(45);
  });
  it("parts a long scene, or a script without any", () => {
    const [one] = scenes(1, 6000), all = sound([one!], "script");
    expect(all.map((p) => p.title)).toEqual(["Part 1", "Part 2", "Part 3", "Part 4"]);
    expect(sound(scenes(2, 3000), "script").map((p) => p.title)).toEqual(["INT. ROOM 1 - DAY, part 1", "INT. ROOM 1 - DAY, part 2", "INT. ROOM 2 - DAY, part 1", "INT. ROOM 2 - DAY, part 2"]);
  });
});

describe("a video script", () => {
  const counts = (text: string) => sound(sections(text, "videoScript"), "videoScript").map((p) => p.to - p.from);
  it("starts with an opening of its own, so someone can leave a one-minute ad in it", () => {
    for (const words of [130, 150, 170, 200, 250]) for (const end of ["\n\n", "\n", " "]) {
      const all = sound(sections(prose(words, end), "videoScript"), "videoScript");
      expect(all.length, `${words} words`).toBeGreaterThanOrEqual(3);
      expect(all.length, `${words} words`).toBeLessThanOrEqual(4);
      expect(all[0]!.title).toBe("Opening");
      expect(all[0]!.to).toBeGreaterThanOrEqual(30);
      expect(all[0]!.to).toBeLessThanOrEqual(75);
      // It ends where a sentence or a line does.
      expect(all[0]!.text).toMatch(/[.”]\s*$/);
    }
    expect(counts(prose(40))).toHaveLength(1);
  });
  it("goes on to about 200 words, and then in steps of up to about 400", () => {
    const [first, second, ...rest] = counts(prose(3000));
    expect(first).toBeLessThanOrEqual(75);
    expect(first! + second!).toBeGreaterThanOrEqual(150);
    expect(first! + second!).toBeLessThanOrEqual(250);
    expect(rest.length).toBeGreaterThanOrEqual(6);
    for (const n of rest) expect(n).toBeLessThanOrEqual(500);
  });
  it("keeps its parts whole after that, joined where they are short", () => {
    const all = sound(sections(`[HOOK]\n${prose(45)}[INTRO]\n${prose(140)}${Array.from({ length: 8 }, (_, i) => `Scene ${i + 1}\n\n${prose(180)}`).join("")}`, "videoScript"), "videoScript");
    expect(all.map((p) => p.title)).toEqual(["Opening", "INTRO", "Scene 1 to Scene 2", "Scene 3 to Scene 4", "Scene 5 to Scene 6", "Scene 7 to Scene 8"]);
  });
  it("has 45 steps at most, of about the same size in a long one", () => {
    for (const text of [prose(30_000), prose(140_000), Array.from({ length: 300 }, (_, i) => `Scene ${i + 1}\n\n${prose(150)}`).join("")]) {
      const all = counts(text), later = all.slice(2, -1);
      expect(all.length).toBeLessThanOrEqual(45);
      expect(all.length).toBeGreaterThan(35);
      expect(all[0]).toBeLessThanOrEqual(75);
      expect(Math.max(...later) / Math.min(...later)).toBeLessThan(1.7);
    }
  }, 60_000);
  it("leaves scripts for film, TV and the stage as they were", () => {
    expect(sound(sections(prose(150), "script"), "script")).toHaveLength(1);
  });
});

describe("a novel", () => {
  it("opens with the first 300 words, the rest of chapter 1, and then a chapter each", () => {
    const all = sound(sections(book(5, 2000), "novel"), "novel");
    expect(all.map((p) => p.title)).toEqual(["First page", "Rest of Chapter 1", "Chapter 2", "Chapter 3", "Chapter 4", "Chapter 5"]);
    expect(countWords(all[0]!.text)).toBeLessThanOrEqual(300);
    expect(countWords(all[0]!.text)).toBeGreaterThan(230);
    expect(all[0]!.text).toMatch(/[.”]\s*$/);
  });
  it("doesn't spend the first page on a title page or a list of contents", () => {
    const list = Array.from({ length: 30 }, (_, i) => `Chapter ${i + 1}: The long way home ${i + 1}`).join("\n");
    const all = sound(sections(`MY BOOK\n\nby Ada Lark\n\n${list}\n\n${book(3, 1500)}`, "novel"), "novel");
    expect(all.map((p) => p.title)).toEqual(["First page", "Rest of Chapter 1", "Chapter 2", "Chapter 3"]);
    expect(all[0]!.text).toContain("The rain came early");
  });
  it("shows a short prologue whole, then chapter 1", () => {
    expect(sound(sections(`Prologue\n\n${prose(250)}${book(2, 1500)}`, "novel"), "novel").map((p) => p.title)).toEqual(["First page", "Chapter 1", "Chapter 2"]);
  });
  it("parts a chapter of over 4,000 words where a paragraph ends", () => {
    const all = sound(sections(`${book(2, 1000)}Chapter 3\n\n${prose(9000)}`, "novel"), "novel");
    expect(all.map((p) => p.title)).toEqual(["First page", "Rest of Chapter 1", "Chapter 2", "Chapter 3, part 1", "Chapter 3, part 2", "Chapter 3, part 3"]);
    for (const p of all.slice(0, -1)) expect(p.text).toMatch(/\n\n$/);
  });
  it("joins short chapters after the tenth step, and only as many as it must", () => {
    const all = sound(sections(book(100, 900), "novel"), "novel");
    expect(all.length).toBeLessThanOrEqual(45);
    expect(all.slice(0, 10).map((p) => p.title)).toEqual(["First page", "Rest of Chapter 1", ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `Chapter ${n}`)]);
    expect(all[10]!.title).toBe("Chapter 10 to Chapter 12");
    for (const p of all.slice(10)) expect(p.text.startsWith("Chapter ")).toBe(true);
    expect(sound(sections(book(30, 200), "novel"), "novel")).toHaveLength(30);
  });
  it("keeps both limits whatever a book of 150,000 words looks like", () => {
    for (const text of [prose(149_000), prose(149_000, "\n"), prose(149_000, " "), book(60, 2450), book(38, 3900), `${book(20, 40)}Chapter 21\n\n${prose(147_000)}`, book(1200, 120)]) expect(sound(sections(text, "novel"), "novel").length).toBeLessThanOrEqual(45);
  }, 60_000);
  it("parts a text without a single space or line end between whole characters", () => {
    for (const [text, form] of [["我们在图书馆看书，天下着雨。".repeat(6000), "novel"], ["雨很大".repeat(9000), "novel"], ["বৃষ্টি এল। আমরা ক্ষুধার্ত ছিলাম। ".repeat(4000), "story"], ["👩‍👩‍👧 rain ".repeat(9000), "novel"]] as const) {
      const all = sound(sections(text, form), form), letters = new Intl.Segmenter("en", { granularity: "grapheme" });
      expect(all.length).toBeGreaterThan(3);
      const edges = new Set([...letters.segment(text)].map((s) => s.index));
      let at = 0;
      for (const p of all) { expect(edges.has(at)).toBe(true); at += p.text.length; }
    }
    expect(sizes(sections("我们在图书馆看书，天下着雨。".repeat(6000), "novel"), "novel").every((n) => n <= MOST_IN_PIECE)).toBe(true);
  }, 60_000);
  it("keeps parts someone typed without a line between them apart", () => {
    const all = pieces([{ title: "One", text: "Rain fell" }, { title: "Two", text: "Sun rose" }], "script");
    expect(all).toEqual([{ title: "One to Two", told: "One, Two", from: 0, to: 4, text: "Rain fell\n\nSun rose" }]);
  });
  it("goes over the number of steps, not over the words, when nobody checked the length", () => {
    expect(sound(sections(prose(200_000), "novel"), "novel").length).toBeGreaterThan(45);
    expect(sound(sections(prose(120_000), "article"), "article").length).toBeGreaterThan(24);
  }, 60_000);
});

describe("a step is also held to a number of letters", () => {
  const forms = ["novel", "story", "script", "videoScript", "article"] as const, letters = new Intl.Segmenter("en", { granularity: "grapheme" });
  it("parts one word of four million letters", () => {
    const word = "a".repeat(4_000_000);
    for (const form of forms) {
      const all = sound([{ title: "Word", text: word }], form);
      expect(all.length).toBeGreaterThanOrEqual(Math.ceil(word.length / MOST_LETTERS_IN_PIECE));
      expect(all.length).toBeLessThan(170);
    }
  }, 60_000);
  it("never cuts inside a character, however long the row of them", () => {
    for (const one of ["👩‍👩‍👧‍👦", "🇧🇩", "e\u0301\u0323", "ক্ষ", "😀"]) {
      const text = `Rain ${one.repeat(Math.ceil(200_000 / one.length))}`, edges = new Set([...letters.segment(text)].map((s) => s.index));
      for (const form of ["novel", "article"] as const) {
        let at = 0;
        for (const p of sound(sections(text, form), form)) { expect(edges.has(at)).toBe(true); at += p.text.length; }
      }
    }
    // A single character with a hundred thousand marks on it is no character anyone wrote, so it is cut between two marks.
    sound(sections(`Rain ${"e" + "\u0301".repeat(100_000)}`, "story"), "story");
  }, 60_000);
  it("leaves 100,000 Chinese characters to the limit in words", () => {
    const text = "我们在图书馆看书，天下着雨。\n".repeat(7143);
    expect(text.length).toBeGreaterThan(100_000);
    for (const form of forms) for (const p of sound(sections(text, form), form)) expect(p.text.length).toBeLessThan(10_000);
    expect(sound(sections(text, "novel"), "novel").length).toBeLessThanOrEqual(45);
  }, 60_000);
  it("still keeps to 45 steps in a language of long words", () => {
    const text = "Epäjärjestelmällisyydestään huolimatta kirjastonhoitajatar odotti kärsivällisesti. ".repeat(14_000);
    expect(text.length).toBeGreaterThan(1_100_000);
    expect(countWords(text)).toBe(70_000);
    for (const p of sound(sections(text, "novel"), "novel")) expect(p.text).toMatch(/^(?:Epä|huo|kir|odo|kär)/);
    expect(sound(sections(text, "novel"), "novel").length).toBeLessThanOrEqual(45);
    expect(sound(sections(text, "script"), "script").length).toBeLessThanOrEqual(45);
  }, 60_000);
  it("changes nothing for ordinary English", () => {
    const mark = (text: string, form: WorkForm) => { const all = pieces(sections(text, form), form); return [all.length, fnv1a(JSON.stringify(all.map(({ told: _, ...p }) => p)))]; };
    // The steps as they were before there was a limit in letters.
    expect(mark(book(60, 2450), "novel")).toEqual([45, 2094011501]);
    expect(mark(book(5, 9000), "novel")).toEqual([16, 2739336886]);
    expect(mark(prose(60_000), "script")).toEqual([40, 1577552817]);
    expect(mark(prose(5000), "article")).toEqual([13, 73074334]);
  }, 60_000);
});

describe("a text made to be slow", () => {
  const fill = (most: number) => (bit: string, end = "") => bit.repeat(Math.floor((most - end.length) / bit.length)) + end, full = fill(MOST_LETTERS);
  // Each is as long as a work may be. Anything that grows faster than its text would take minutes with one of them.
  const texts = (most: number, full = fill(most), part = (n: number) => Math.floor((n * most) / MOST_LETTERS)): Record<string, string> => ({
    breaks: full("***\n"), "breaks and a word": full("***\n", "Rain."), "breaks between words": full("Rain.\n***\n"), "empty lines": full("\n", "x"), spaces: full(" ", "x"), "lines of spaces": full(`${" ".repeat(99)}\n`, "x"), "a heading and spaces": `Chapter 1${full(" ", "x").slice(20)}`,
    hashes: full("#"), headings: full("# a\n"), "chapters without words": full("Chapter 1\n"), "short chapters": full("Chapter 1\nRain\n"), "chapters, then none": `${"Chapter 1\n\nRain fell.\n\n".repeat(part(30_000))}${full("Rain fell on.\n\n").slice(0, part(800_000))}`, numbers: full("1\n"), "numbers that start again": full("1\n2\n"), "numbers in order": Array.from({ length: part(200_000) }, (_, i) => `${i + 1}\n`).join(""),
    scenes: full("INT. A\n"), "scenes with words": full("INT. A\n\nRain.\n\n"), dots: full("."), "dots and spaces": full(". "), "dots, then spaces": ".".repeat(part(700_000)) + " ".repeat(part(700_000)), brackets: full("["), links: full("[a]("), stars: full("*a"), fences: full("```\n"), underlined: full("a\n===\n\n"),
    "one word": full("a"), sentences: full("Rain fell. "), lines: full("Rain fell\n"), chinese: full("我们在图书馆看书"), thai: full("ฝนตกในหุบเขา"), marks: full("e\u0301\u0323"), families: full("👩‍👩‍👧‍👦"), quotes: full("”"), returns: full("\r"), "both returns": full("\r\n"),
  }), TEXTS = texts(MOST_LETTERS), SHORT = texts(MOST_LETTERS / 4);
  // Two seconds on a Mac. A slower computer may take longer, as long as the time grows with the text.
  it.each(Object.keys(TEXTS))("%s: no call takes over two seconds", (name) => {
    const text = TEXTS[name]!, of = (n: number) => (n === MOST_LETTERS ? text : SHORT[name]!), limits = { letters: MOST_LETTERS, fine: 2000 };
    for (const form of ["novel", "article", "script"] as const) {
      let steps: ReturnType<typeof pieces> = [];
      expect(slow((n) => () => sections(of(n), form), limits), `sections, ${form}`).toBeNull();
      expect(slow((n) => { const found = sections(of(n), form); return () => { const all = pieces(found, form); if (n === MOST_LETTERS) steps = all; }; }, limits), `pieces, ${form}`).toBeNull();
      if (steps.length) expect(joined(steps) === text).toBe(true);
    }
  }, 60_000);
  it("headings at a thousand depths, and one heading as long as a book", () => {
    const deep = (n: number) => { const text = fill(n)("Rain fell. "), at = Array.from({ length: n / 30 }, (_, i) => ({ at: i * 11, end: i * 11, title: `T${i}`, level: 1 + (i % 1000) })); return () => sectionsAt(text, at, "novel"); };
    const long = (n: number) => { const text = fill(n)("Rain fell. "), other = fill(n)("["); return () => sectionsAt(text, [{ at: 0, end: text.length, title: text, level: 1 }, { at: 5, end: 5, title: other, level: 1 }], "novel"); };
    for (const work of [deep, long]) expect(slow(work, { letters: MOST_LETTERS, fine: 1000 })).toBeNull();
  }, 60_000);
});
