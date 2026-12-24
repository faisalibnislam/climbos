// What the seven types of phase 6 hold, read from a stored subject.
import { describe, expect, it } from "vitest";
import * as E from "./index.ts";

const file = (name: string, mime: string): E.SubjectFile => ({ name, mime, size: 1, asset: name });
const mail = (n: number) => file(`${n}.eml`, "message/rfc822");
const subject = (type: E.Subject["type"], over: Partial<E.Subject> = {}): E.Subject => ({ type, title: "", files: [], fields: {}, ...over });
const setup = (s: E.Subject, people: number, more = 0): E.Setup => {
  const of = (n: number, at: number) => Array.from({ length: n }, (_, i) => ({ ...E.personas[at + i]!, id: `p${at + i}` }));
  return { url: "https://example.com/", mode: "blind", task: "", devices: "mixed", personas: of(people, 0), signedIn: false, spendLimit: 1, visitorModel: "", reportModel: "", parallelVisitors: 1, subject: s, ...(more ? { confirm: { personas: of(more, people) } } : {}) };
};

describe("a sequence", () => {
  it("keeps a day in the path", () => {
    expect([E.dayPath(1), E.dayPath(3)]).toEqual(["", "/d/3"]);
    expect(["/d/3/email", "/email", "/d/2", "/d/12/", "/d/0/email", "/d/3x", "/other/d/4"].map(E.dayOf)).toEqual([3, 1, 2, 12, 1, 1, 1]);
    expect(["/d/3/email", "/d/2", "/d/2/", "/email", "/"].map(E.inDay)).toEqual(["/email", "/", "/", "/email", "/"]);
    for (const n of [1, 2, 7]) expect([E.dayOf(`${E.dayPath(n)}/email`), E.inDay(`${E.dayPath(n)}/email`)]).toEqual([n, "/email"]);
  });

  it("has a day for every email, and never goes back", () => {
    const gaps = (typed?: string, files = 0) => E.readSeries(subject("sequence", { files: Array.from({ length: files }, (_, i) => mail(i)), fields: typed === undefined ? {} : { gaps: typed } })).gaps;
    expect(gaps("0,2,x,1")).toEqual([0, 2, 4, 6]);
    expect(gaps("0,2,5", 3)).toEqual([0, 2, 5]);
    expect(gaps("0,2", 4)).toEqual([0, 2, 4, 6]);
    expect(gaps(undefined, 3)).toEqual([0, 2, 4]);
    expect(gaps("0,0,1,9", 3)).toEqual([0, 0, 1]);
    expect(gaps("0,-1,1e9,99999", 4)).toEqual([0, 2, 4, 6]);
    expect(gaps()).toEqual([]);
  });

  it("reads its emails in order, seven at most, and which inbox they are met in", () => {
    const read = E.readSeries(subject("sequence", { files: [mail(1), file("logo.png", "image/png"), ...[2, 3, 4, 5, 6, 7, 8].map(mail)], fields: { inbox: "work", seed: "s" } }));
    expect(read.emails.map((f) => f.name)).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => `${n}.eml`));
    expect([read.inbox, read.seed, read.gaps.length]).toEqual(["work", "s", 7]);
    // A typed subject stands beside its email. An empty line is one that has its own.
    expect(E.readSeries(subject("sequence", { files: [1, 2, 3].map(mail), fields: { subjects: "\n Second \n" } })).subjects).toEqual(["", "Second", ""]);
    expect(E.readSeries(subject("sequence", { files: [1, 2, 3].map(mail) })).subjects).toEqual(["", "", ""]);
    expect(E.readSeries(subject("sequence", { fields: { inbox: "press" } })).inbox).toBe("personal");
    // Eight a day, and one more look at what the eighth opened.
    expect([E.DAY_STEPS, E.SERIES_STEPS]).toEqual([8, 63]);
  });
});

it("a product email says what the reader just did", () => {
  expect(E.MOMENTS.map((m) => E.momentLine(m, "Larkfield"))).toEqual(["You signed up with Larkfield a few minutes ago.", "You bought something from Larkfield a few minutes ago.", "You asked Larkfield to reset your password a minute ago.", "Your free trial with Larkfield ends in three days.", "You ordered from Larkfield two days ago.", ""]);
  expect([E.momentLine("welcome", " "), E.momentLine("toString", "Larkfield")]).toEqual(["You signed up with a company a few minutes ago.", ""]);
  expect(E.MOMENTS.map((m) => E.MOMENT_TITLES[m])).toEqual(["Welcome", "Receipt", "Password reset", "Trial ending", "Order shipped", "Something else"]);
});

it("a listing and a video read their own files", () => {
  const pictures = Array.from({ length: 10 }, (_, i) => file(`${i}.png`, "image/png")), app = (fields: Record<string, string>) => E.readListing(subject("appListing", { title: " Tidewell ", text: "Plans meals", files: pictures, fields }));
  expect(app({ icon: "2.png", category: "Food", term: "meal planner" })).toMatchObject({ name: "Tidewell", text: "Plans meals", term: "meal planner", icon: { name: "2.png" } });
  expect(app({ icon: "2.png" }).shots.map((f) => f.name)).toEqual(["0.png", "1.png", "3.png", "4.png", "5.png", "6.png", "7.png", "8.png"]);
  expect(app({ category: "Food" })).toMatchObject({ term: "Food", icon: null });
  expect(app({ icon: "none.png" }).icon).toBeNull();
  const clip = (seconds?: string) => E.readClip(subject("youtube", { title: "Bread", files: [file("a.mp4", "video/mp4"), pictures[0]!, pictures[1]!], fields: { channel: "Crumb", ...(seconds ? { seconds } : {}) } }));
  expect(clip("12.5")).toMatchObject({ title: "Bread", channel: "Crumb", thumb: { name: "0.png" }, video: { name: "a.mp4" }, seconds: 12.5 });
  expect([clip().seconds, clip("-1").seconds, clip("x").seconds]).toEqual([null, null, null]);
});

describe("an AI answer", () => {
  it("knows the brand, the category and who else might be named", () => {
    expect(E.readAsk(subject("aiAnswer", { title: "Acme", link: "https://www.acme.example/x", fields: { category: "payroll", rivals: "1. Bolt\n\n- Crane\nD\nE\nF\nG" } }))).toEqual({ brand: "Acme", category: "payroll", host: "acme.example", rivals: ["Bolt", "Crane", "D", "E", "F"], given: 6 });
  });

  it("finds a name as a whole word, whatever its accents", () => {
    expect(E.mentions("We like Acme. ACME’s plan… acmeworks", "Acme")).toBe(2);
    expect([E.mentions("x", ""), E.mentions("", "Acme"), E.mentions("x", " ")]).toEqual([0, 0, 0]);
    expect(E.mentions("**Café Noir**, cafe noir and Cafe\nNoir", "Cafe Noir")).toBe(2);
    expect([E.mentions("Acmeは人気です。", "Acme"), E.mentions("Acme2 and 2Acme", "Acme"), E.mentions("Try C++ or C+++", "C++"), E.mentions("a.b", "a.b")]).toEqual([1, 0, 2, 1]);
    expect(E.mentions("Levi's", "Levi’s")).toBe(1);
  });

  it("a name with a capital isn't the ordinary word", () => {
    expect([E.mentions("Pick tools that square with your budget.", "Square"), E.mentions("Tick the box for tax.", "Box"), E.mentions("Let's go. Use Go, or GO.", "Go")]).toEqual([0, 0, 2]);
    expect(E.firstNamed("Look for a tool that will square with your budget. I'd pick Gusto, then Square.", ["Square", "Gusto"])).toBe("Gusto");
    // Each word needs its own capital. One further in may be missing.
    expect([E.mentions("constant Contact, Constant contact, Constant Contact, CONSTANT CONTACT", "Constant Contact"), E.mentions("Quickbooks, QuickBooks, quickbooks", "QuickBooks"), E.mentions("Ebay eBay ebay", "eBay")]).toEqual([2, 2, 1]);
    expect(E.mentions("notion, Notion and NOTION", "notion")).toBe(3);
    // A letter whose lower case is longer moves nothing.
    expect(E.mentions("İİ Acme", "Acme")).toBe(1);
  });

  it("a name isn't found inside a longer word of any script", () => {
    expect([E.mentions("C++ and C#, but C too", "C"), E.mentions("Notion+Slack", "Notion"), E.mentions("Acme Pro", "Acme")]).toEqual([1, 1, 1]);
    expect([E.mentions("バスで行く", "ハス"), E.mentions("アクメソフトとアクメ・プロ", "アクメ"), E.mentions("スーパーとスー", "スー"), E.mentions("アクメは人気", "アクメ")]).toEqual([0, 1, 1, 1]);
    // Korean joins its particles to a name.
    expect([E.mentions("각자 쓴다", "가"), E.mentions("토스를 추천합니다. 토스에서는 쉽다. 토스트는 아니다", "토스"), E.mentions("Acme를 쓰세요", "Acme")]).toEqual([0, 2, 1]);
    expect([E.mentions("ลองใช้Acmeดู", "Acme"), E.mentions("ลองใช้ Acme", "Acme")]).toEqual([1, 1]);
    expect([E.mentions("أنصح بأكمي وأكمي والأكمي", "أكمي"), E.mentions("سأكمي", "أكمي")]).toEqual([3, 0]);
  });

  it("says when a name may be miscounted because it is an ordinary word", () => {
    expect([E.ordinaryName("Square"), E.ordinaryName("Go"), E.ordinaryName("Tidewell"), E.ordinaryName("Box Office"), E.ordinaryName(" ")]).toEqual([true, true, false, false, false]);
    // A word the answers also use without its capital is one too, in any language.
    expect([E.ordinaryName("Brücke", ["Brücke hilft.", "Eine brücke bauen"]), E.ordinaryName("Brücke", ["Brücke hilft."]), E.ordinaryName("tidewell", ["tidewell"])]).toEqual([true, false, false]);
  });

  it("says who is named first, and the longer of two that start together", () => {
    expect(E.firstNamed("Try Bolt, then Acme", ["Acme", "Bolt"])).toBe("Bolt");
    expect(E.firstNamed("Acme Pro is good", ["Acme", "Acme Pro"])).toBe("Acme Pro");
    expect([E.firstNamed("nothing", ["Acme"]), E.firstNamed("Acme", []), E.firstNamed("Acme", [""])]).toEqual([null, null, null]);
  });
});

describe("pieces and support exchanges", () => {
  it("splits pieces at their titles and leaves empty ones out", () => {
    expect(E.piecesOf("a\n=== Home page ===\nb\n=== ===\n")).toEqual([{ title: "Piece 1", text: "a" }, { title: "Home page", text: "b" }]);
    expect(E.piecesOf("=== One ===\r\nx\r\n\r\ny\r\n=== ===\r\nz")).toEqual([{ title: "One", text: "x\n\ny" }, { title: "Piece 2", text: "z" }]);
    // Rows of equals signs are lines someone drew under a heading.
    expect(E.piecesOf("Title\n======\nwords\n=========\nmore")).toHaveLength(1);
    expect(E.piecesOf(" \n")).toEqual([]);
  });

  it("reads a company's rules", () => {
    const many = Array.from({ length: 40 }, (_, i) => `- w${i}`).join("\n"), read = E.rulesOf(subject("brandVoice", { fields: { rules: many, never: many } }));
    expect([read.rules.length, read.never.length, read.rules[0], read.given]).toEqual([10, 30, "w0", { rules: 40, never: 40 }]);
    expect(E.rulesOf(subject("brandVoice"))).toEqual({ rules: [], never: [], given: { rules: 0, never: 0 } });
  });

  const text = (n: number) => Array.from({ length: n }, (_, i) => `=== ${i} ===\nq${i}\n--- reply ---\nr${i}`).join("\n");
  it("leaves out an exchange that isn't whole", () => {
    expect(E.exchangesOf(`${text(1)}\n=== b ===\nonly asked\n=== c ===\nasked\n--- Reply ---\n \n=== d ===\n--- reply ---\nr`)).toEqual([{ asked: "q0", reply: "r0" }]);
    expect(E.readExchanges(`${text(1)}\n=== b ===\nonly asked\n=== c ===\nasked\n--- Reply ---\n \n=== d ===\n--- reply ---\nr\n--- reply ---\n=== e ===\n=== f ===\n--- reply ---`).broken).toEqual([{ n: 2, missing: "reply" }, { n: 3, missing: "reply" }, { n: 4, missing: "question" }, { n: 5, missing: "both" }]);
    expect(E.readExchanges(text(2)).broken).toEqual([]);
    expect(E.exchangesOf("Where is it?\n--- reply ---\nHere.\n\nAda")).toEqual([{ asked: "Where is it?", reply: "Here.\n\nAda" }]);
  });

  const hostile = ["Hi,\n=== ORDER ===\nShipped.", "=== THIS WEEK ===", "a\n--- reply ---\nb", "\\=== X ===\n\\\\=== Y ===\n\\--- reply ---", "  === in ===\nx\n   === out ===  \ny", "======\n===\n=== ===\n\\", "--- REPLY ---", "\\ plain \\"];
  it("words that look like a title or a reply line come back as they were typed", () => {
    const pieces = hostile.map((text, i) => ({ title: i ? `Page ${i}` : "=== Home ===", text }));
    expect(E.piecesOf(E.piecesText(pieces))).toEqual(pieces.map((p) => ({ ...p, text: p.text.trim() })));
    expect(E.piecesOf(E.piecesText([{ title: "Two\n=== lines ===", text: "a\r\n=== b ===" }, { title: " ", text: "c" }]))).toEqual([{ title: "Two === lines ===", text: "a\n=== b ===" }, { title: "Piece 2", text: "c" }]);
    const talks = hostile.flatMap((asked) => hostile.map((reply) => ({ asked, reply })));
    expect(E.readExchanges(E.exchangesText(talks))).toEqual({ exchanges: talks.map((x) => ({ asked: x.asked.trim(), reply: x.reply.trim() })), broken: [] });
    expect(E.readExchanges(E.exchangesText([{ asked: "a", reply: "b" }, { asked: "c", reply: " " }, { asked: "", reply: "" }]))).toEqual({ exchanges: [{ asked: "a", reply: "b" }], broken: [{ n: 2, missing: "reply" }, { n: 3, missing: "both" }] });
  });

  it("shares the exchanges out, and the second group goes on after the first", () => {
    const s = setup(subject("support", { text: text(3) }), 10, 3), got = s.personas.map((p) => E.exchangeFor(s, p.id));
    expect([0, 1, 2].map((n) => got.filter((g) => g === n).length)).toEqual([4, 3, 3]);
    expect(s.confirm!.personas.map((p) => E.exchangeFor(s, p.id))).toEqual([1, 2, 0]);
    expect([E.exchangeFor(s, "nobody"), E.exchangeFor(setup(subject("support"), 3), "p2")]).toEqual([0, 0]);
  });

  it("knows whose support it is", () => {
    expect(E.readSupport(subject("support", { fields: { company: "Larkfield", from: "bot" } }))).toEqual({ company: "Larkfield", from: "bot" });
    expect(E.readSupport(subject("support"))).toEqual({ company: "", from: "person" });
  });
});

describe("who reads a translated page", () => {
  const p = (language: string, english: E.English = "fluent"): E.Persona => ({ ...E.personas[0]!, language, english });
  it("counts first languages only", () => {
    expect([E.reads(p("German"), "de"), E.reads(p("English", "native"), "de"), E.reads(p("German"), "fr"), E.reads(p("German", "native"), "de"), E.reads(p("English", "native"), "en")]).toEqual([true, false, false, false, true]);
    expect([E.reads(p("Portuguese"), "pt"), E.reads(p("Chinese (Mandarin)"), "zh"), E.reads(p("Mandarin"), "zh"), E.reads(p(" deutsch "), "de")]).toEqual([true, true, true, true]);
    expect([E.reads(p("Pennsylvania Dutch"), "nl"), E.reads(p("Arabic"), "ar"), E.reads(p("x"), "toString")]).toEqual([false, false, false]);
  });

  it("every language is one a report can be in, by both its names", () => {
    for (const id of E.READS) {
      const known = E.languages.find((l) => l.id === id);
      expect([id, known !== undefined && E.reads(p(known.title), id) && E.reads(p(known.own), id)]).toEqual([id, true]);
      expect([id, E.builtIn.some((b) => b.people.some((x) => E.reads(x, id)))]).toEqual([id, id !== "tr"]);
    }
  });
});

it("the free checks have nothing to say about nothing, and a campaign leaves any other test alone", () => {
  const s = subject("support");
  expect([E.voiceChecks(s), E.supportChecks(s), E.seriesChecks([], []), E.translatedChecks({ language: "de" }, [])]).toEqual([[], [], [], []]);
  const one = setup(s, 1);
  expect(E.campaignSetup(one, E.newRun("r", one))).toBe(one);
});

it("a sequence's visit is planned by its number of emails, and costs more than in proportion", () => {
  expect([3, 5, 7].map(E.seriesSteps)).toEqual([{ likely: 15, most: 27 }, { likely: 25, most: 45 }, { likely: 35, most: E.SERIES_STEPS }]);
  for (const m of E.models) {
    const each = [E.USUAL_VISIT, ...[3, 5, 7].flatMap((n) => [E.seriesSteps(n).likely, E.seriesSteps(n).most])].map((steps) => E.perVisitor(m.id, { steps }));
    expect(each[0]).toBe(E.perVisitor(m.id));
    // Every screen seen before is read again at each step.
    expect(each[6]! / each[0]!).toBeGreaterThan(63 / E.USUAL_VISIT);
  }
  // What a reviewer worked out by hand at Opus's price.
  expect([E.perVisitor("claude-opus-5-5", { steps: 12 }), E.perVisitor("claude-opus-5-5", { steps: 56 })].map((d) => d.toFixed(2))).toEqual(["0.25", "1.68"]);
});
