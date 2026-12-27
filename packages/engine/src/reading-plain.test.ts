// What the first tests with the real Claude showed about works read part by part (2026-12-27): readers took climbOS's own labels for the title, the report
// judged a whole story by its opening, and an answer of "placeholder" was printed as somebody's words.
import { describe, expect, it, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as T from "../test/idea-reports.ts";
import { article, finding, novel } from "../test/reading-reports.ts";
import * as E from "./index.ts";
import { pieces, sections } from "./writing.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const example = (raw as any).run as E.Run, interview = example.visits.find((v) => v.interview)!.interview!, signal = new AbortController().signal;
const text = (html: string) => html.replace(/<style>.*?<\/style>/gs, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const sentence = "The rain came down on the roof and nobody in the house said a word about it. ", prose = (n: number) => sentence.repeat(Math.ceil(n / 16));
const reply = (value: unknown): E.Reply => ({ content: [{ type: "text", text: JSON.stringify(value) }] as unknown as E.Block[], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: "claude-opus-5-5" });
const said = (r: E.Request) => JSON.stringify([r.system, r.messages, r.schema]);

const story = (body: string): E.Material => { const all = pieces(sections(body, "story"), "story"); return E.readMaterial(JSON.parse(JSON.stringify({ v: 1, unit: "words", length: all.at(-1)!.to, pieces: all }))); };
const setup = (visits: E.Visit[]): E.Setup => ({ ...example.setup, mode: "motivation", ownLanguage: false, condition: undefined, goal: undefined, remembers: undefined, personas: visits.map((v) => v.persona), subject: { type: "story", title: "The ferry back to Tarn", files: [], fields: { form: "shortStory" } } });
const person = (id = "V01") => E.newVisit(id, { ...example.visits[0]!.persona, id, english: "native", language: "English", need: "none", life: undefined }, "phone");
/** Reads `material` with answers from `say`, and gives back what was asked. */
async function read(material: E.Material, say: (tool: string, n: number) => object, visits = [person()]) {
  const asked: E.Request[] = [], now = new Map<string, E.Visit>();
  const brain: E.Brain = { async send(r) { asked.push(structuredClone(r)); const q = E.readingBlocks(r)!.question, tool = q.includes("The visit is over.") ? "interview" : "act"; return { ...reply(null), content: [{ type: "tool_use", id: "t", name: tool, input: say(tool, asked.length) }] as unknown as E.Block[], stopReason: "tool_use" }; } };
  const keep = (v: E.Visit) => { now.set(v.id, structuredClone(v)); };
  const { fatal } = await E.readTogether(visits, { setup: setup(visits), brain, signal, material, picture: async () => ({ url: "https://files.example/a.jpg" }), atOnce: 1, update: keep, kept: async (v) => keep(v) });
  expect(fatal).toBeNull();
  return { asked, visits: [...now.values()] };
}
const go = { action: "go_on", comment: "Fine, I'll go on", issue: "", leave_reason: "not_leaving", mood: "neutral", want: 3, works: "" };

describe("what a part is called", () => {
  const plain = story(prose(900));
  test("a name climbOS made up is for the report, and never told to readers as a title", async () => {
    expect(plain.pieces[0]).toMatchObject({ title: "First lines", told: "" });
    expect(plain.pieces[1]).toMatchObject({ title: "Part 2", told: "" });
    const { asked, visits } = await read(plain, (tool) => (tool === "act" ? go : interview));
    expect(asked.map(said).join()).not.toMatch(/Title:|First lines/);
    expect(visits[0]!.steps.map((s) => s.pageTitle)).toEqual(plain.pieces.map((p) => p.title));
  });
  test("a heading that stands in the text isn't said twice, and one that doesn't is still told", () => {
    const headed = pieces(sections(`# Rain\n\n${prose(500)}\n\n## Day two\n\n${prose(500)}`, "article"), "article");
    expect(headed.map((p) => p.told ?? p.title).join("")).toBe("");
    const typed = pieces([{ title: "The Hill", text: prose(3000) }, { title: "The Well", text: prose(3000) }], "novel");
    expect(typed[0]).toMatchObject({ title: "First page", told: "The Hill" });
    expect(typed.filter((p) => (p.told ?? p.title) === "The Well")).toHaveLength(1);
  });
  test("a stretch of a film or a song is told as a time", async () => {
    const song: E.Material = { v: 1, unit: "seconds", length: 20, pieces: [{ title: "0:00 to 0:20", from: 0, to: 20, text: "Words: “Hello”" }] };
    const visits = [person()], asked: string[] = [];
    await E.readTogether(visits, { setup: { ...setup(visits), subject: { type: "video", title: "Hello", files: [], fields: {} } }, material: song, signal, atOnce: 1, update: () => {}, kept: async () => {}, picture: async () => ({ url: "x" }), brain: { async send(r) { asked.push(said(r)); throw new E.ClaudeError("no", { stopsRun: true }); } } });
    expect(asked[0]).toContain("Time: 0:00 to 0:20");
    expect(asked[0]).not.toContain("Title: 0:00");
  });
});

describe("an answer without words", () => {
  const short = story(prose(100));
  it("is asked for once more, and says what was wrong", async () => {
    for (const bad of [{ comment: "placeholder" }, { comment: "" }, { comment: " " }, { works: "placeholder" }]) {
      const { asked, visits } = await read(short, (tool, n) => (tool === "interview" ? interview : n === 1 ? { ...go, ...bad } : go));
      expect(asked).toHaveLength(3);
      expect(E.readingBlocks(asked[1]!)!.question).toContain("Your last answer couldn't be read");
      expect(visits[0]!.steps[0]!.act).toMatchObject({ comment: go.comment, works: "" });
    }
  });
  it("is left empty when it comes again, so no report prints a stand-in as somebody's words", async () => {
    const { visits } = await read(short, (tool) => (tool === "interview" ? { ...interview, best: "placeholder" } : { ...go, comment: "Placeholder." }));
    expect(visits[0]!.steps[0]!.act.comment).toBe("");
    expect(visits[0]!.interview!.best).toBe("");
  });
  it("isn't a word that only looks like one", async () => {
    const { asked } = await read(short, (tool) => (tool === "interview" ? interview : { ...go, comment: "The box says placeholder. Is that a mistake?" }));
    expect(asked).toHaveLength(2);
  });
  it("gets no empty quotation marks in a report", () => {
    const { run } = novel(), f = run.analysis!.findings[0]!;
    const silent = { ...run, visits: run.visits.map((v) => ({ ...v, steps: v.steps.map((s) => ({ ...s, act: { ...s.act, comment: "", issue: "" } })) })), analysis: { ...run.analysis!, findings: [f] } };
    const html = E.reportHtml(silent as E.Run);
    expect(html.match(/.{0,60}“”.{0,20}/g) ?? []).toEqual([]);
  });
});

describe("what a work is compared with", () => {
  const { run, material } = novel(), site: E.Site = { name: "First lines", purpose: "OPENING ONLY", audience: "Readers", features: [{ name: "The opening’s point", primary: true }] };
  const key = { about: "WHOLE STORY", points: [{ name: "She opens the gate", main: true, part: 2 }, { name: "The salt is hers", main: false, part: 1 }] };
  test("is written from all that anybody reached, and never from what nobody did", async () => {
    const asked: E.Request[] = [], far = { ...run, visits: run.visits.map((v) => ({ ...v, steps: v.steps.slice(0, 3) })) };
    const got = await new E.Analyst({ async send(r) { asked.push(r); return reply(key); } }, "claude-sonnet-5-5", signal).wholeKey(far, material);
    expect(got).toEqual({ purpose: "WHOLE STORY", features: [{ name: "She opens the gate", primary: true, part: 2 }, { name: "The salt is hers", primary: false, part: 1 }] });
    const all = asked.map(said).join(), last = Math.max(...far.visits.flatMap((v) => v.steps.map((s) => s.part ?? 0)));
    expect(all).toContain(JSON.stringify(material.pieces[last - 1]!.text.slice(0, 60)).slice(1, -1));
    expect(all).not.toContain(JSON.stringify(material.pieces[last]!.text.slice(0, 60)).slice(1, -1));
    expect(asked[0]!.job).toBe("prepare");
  });
  test("takes the place of the opening's when the report is written, and somebody who stopped is judged by what they read", async () => {
    const asked: string[] = [], told = { ...run, site: { ...site, whole: { purpose: "WHOLE STORY", features: [{ name: "She opens the gate", primary: true, part: 3 }] } } };
    const draft = { headline: "H", summary: "S", understood: [], features: [{ feature: "She opens the gate", visitors: ["V01"] }], findings: [], strengths: [], group_notes: [], earlier: [], check_with_people: [] };
    const a = await new E.Analyst({ async send(r) { asked.push(said(r)); return reply(draft); } }, "claude-opus-5-5", signal).analyse(told, told.site, run.audit!, undefined, [], material);
    expect(asked[0]).toContain("WHOLE STORY");
    expect(asked[0]).not.toContain("OPENING ONLY");
    expect(asked[0]).toMatch(/stopped early.{0,80}parts they reached/);
    expect(a.features).toEqual([{ name: "She opens the gate", primary: true, visitors: ["V01"], part: 3 }]);
  });
  test("a point in a part somebody never reached is no miss of theirs", () => {
    const { run } = article(), v = run.visits[0]!;
    const one = { ...run, visits: [{ ...v, steps: v.steps.slice(0, 1) }, ...run.visits.slice(1)], analysis: { ...run.analysis!, features: [{ name: "Late point", primary: true, visitors: [], part: 2 }] } } as E.Run;
    expect(text(E.reportHtml(one))).toContain(`${v.persona.name} didn’t get there`);
  });
  test("whom it is for is never people in a study", async () => {
    const asked: string[] = [], analyst = new E.Analyst({ async send(r) { asked.push(said(r)); return reply(r.job === "prepare" ? { name: "N", purpose: "P", audience: "A", features: [] } : { items: [] }); } }, "claude-sonnet-5-5", signal);
    const visits = [person()], s = setup(visits), kind = E.kindOf(s);
    await analyst.profile({ pages: [{ url: "part:1", title: "", text: "It rained.", loadSeconds: 0 }], checks: [] }, undefined, undefined, kind, s.subject);
    expect(asked[0]).not.toMatch(/answer key/);
    expect(asked[0]).toContain("Never the people of this study");
    await analyst.situations(visits, site, kind, s.subject);
    expect(asked[1]).toContain("They know nothing of a study");
  });
});

describe("the second look at a work", () => {
  test("gets a short work whole, and what people said when it was over", async () => {
    const { run, material } = article(), asked: string[] = [], f = run.analysis!.findings[0]!, v = run.visits.find((x) => x.id === f.evidence[0]!.visitor)!;
    v.interview!.worst = "I ALMOST LOST IT THERE";
    await new E.Analyst({ async send(r) { asked.push(said(r)); return reply({ items: [{ finding: f.id, shown: "yes", why: "It does.", cause: "real", quote: "", same_as: 0 }] }); } }, "claude-opus-5-5", signal).secondLook(run, { ...run.analysis!, findings: [f] }, async () => null, undefined, [], material);
    expect(asked[0]).toContain("I ALMOST LOST IT THERE");
    for (const p of material.pieces) expect(asked[0]).toContain(JSON.stringify(p.text.trim().split("\n")[0]!.slice(0, 40)).slice(1, -1));
    expect(asked[0]).toContain("The whole");
    expect(asked[0]).not.toContain("may stand elsewhere");
  });
  test("still says that more may stand elsewhere when it gets only some of a long one", async () => {
    const { run, material } = novel(), asked: string[] = [], f = run.analysis!.findings[0]!, long = { ...material, pieces: material.pieces.map((p) => ({ ...p, text: p.text + prose(4000) })) };
    await new E.Analyst({ async send(r) { asked.push(said(r)); return reply({ items: [{ finding: f.id, shown: "yes", why: "It does.", cause: "real", quote: "", same_as: 0 }] }); } }, "claude-opus-5-5", signal).secondLook(run, { ...run.analysis!, findings: [f] }, async () => null, undefined, [], long);
    expect(asked[0]).toContain("may stand elsewhere");
  });
});

describe("the words beside a finding", () => {
  const { run, material } = novel(), v = run.visits.find((x) => x.steps.length > 1)!, step = v.steps[1]!;
  const draft = (words: string) => ({ headline: "H", summary: "S", understood: [], features: [], strengths: [], group_notes: [], earlier: [], check_with_people: [], findings: [{ title: "T", area: "clarity", severity: "high", detail: "D", recommendation: "R", effort: "small", visitors: [v.id], evidence: [{ visitor: v.id, step: 1, words }] }] });
  const write = (words: string) => new E.Analyst({ async send() { return reply(draft(words)); } }, "claude-opus-5-5", signal).analyse(run, run.site!, run.audit!, undefined, [], material);
  test("are the sentence of theirs that shows it, and only when they really said it", async () => {
    v.interview!.worst = "The boat words, one after another. I had to guess.";
    expect((await write("The boat words, one after another.")).findings[0]!.evidence[0]).toMatchObject({ words: "The boat words, one after another." });
    expect((await write("I loved the boat words.")).findings[0]!.evidence[0]).not.toHaveProperty("words");
    expect((await write(step.act.comment)).findings[0]!.evidence[0]).toMatchObject({ words: step.act.comment });
  });
  test("have no quotation mark that opens or closes nothing", async () => {
    v.interview!.worst = "'Skeg' and \"chandler's\" I had to guess at. \"Seals,\" he said.";
    expect((await write("\"chandler's\" I had to guess at.")).findings[0]!.evidence[0]!.words).toBe("\"chandler's\" I had to guess at.");
    expect((await write("Skeg' and \"chandler's")).findings[0]!.evidence[0]!.words).toBe("Skeg' and chandler's");
    const line = "\"He switched it off.", f = run.analysis!.findings[0]!, at = f.evidence[0]!, part = run.visits.find((x) => x.id === at.visitor)!.steps[at.step]!.part!, said = { ...material, pieces: material.pieces.map((p, i) => (i === part - 1 ? { ...p, text: `${p.text}\n"He switched it off. It ran like a clock."` } : p)) };
    const a = await new E.Analyst({ async send() { return reply({ items: [{ finding: f.id, shown: "yes", why: "It does.", cause: "real", quote: line, same_as: 0 }] }); } }, "claude-opus-5-5", signal).secondLook(run, { ...run.analysis!, findings: [f] }, async () => null, undefined, [], said);
    expect(a.findings[0]!.evidence.flatMap((x) => x.quote ?? [])).toEqual(["He switched it off."]);
  });
  test("stand alone in the report, without everything else they said there", () => {
    const issue = "Three other things that got in the way.", said = { ...run, visits: run.visits.map((x) => (x.id === v.id ? { ...x, steps: x.steps.map((s) => ({ ...s, act: { ...s.act, issue } })) } : x)), analysis: { ...run.analysis!, findings: [{ ...finding("F1", "T", { detail: "D", recommendation: "R", visitors: [], evidence: [] }), visitors: [v.id], evidence: [{ visitor: v.id, step: 1, words: "The boat words, one after another." }] }] } } as E.Run;
    const html = E.reportHtml(said), found = html.slice(html.indexOf('id="F1"'), html.indexOf("</article>", html.indexOf('id="F1"')));
    expect(found).toContain("The boat words, one after another.");
    expect(found).not.toContain(issue);
  });
});

describe("who liked it", () => {
  const full = novel().run, run = { ...full, visits: E.completed(full) };
  const with_ = (marks: [number, E.Leave][]) => text(E.whoFor({ ...run, visits: run.visits.slice(0, marks.length).map((v, i) => ({ ...v, leaveReason: marks[i]![1], steps: v.steps.map((s) => ({ ...s, act: { ...s.act, want: marks[i]![0] } })), interview: { ...v.interview!, would_return: marks[i]![0] } })) } as E.Run));
  test("nobody is said to have liked a work that everybody disliked", () => {
    const t = with_([[1, "lost_trust"], [1, "seen_enough"], [2, "seen_enough"], [1, "seen_enough"]]);
    expect(t).not.toContain("Liked it most");
    expect(t).toContain("Closest to liking it");
  });
  test("nobody is ranked when they all liked it about as much", () => {
    const t = with_([[4, "seen_enough"], [4, "seen_enough"], [4, "seen_enough"], [4, "seen_enough"]]);
    expect(t).not.toMatch(/Liked it (most|least)/);
    expect(t).toContain("They all liked it about as much");
  });
  test("whoever a problem drove away comes after those who stayed with the same mark", () => {
    const t = with_([[2, "lost_trust"], [2, "seen_enough"], [2, "seen_enough"], [1, "seen_enough"]]), names = run.visits.map((v) => v.persona.name);
    expect(t.indexOf(names[1]!)).toBeLessThan(t.indexOf(names[0]!));
  });
  test("nobody with the best mark stands among those who liked it least", () => {
    const t = with_([[4, "seen_enough"], [4, "seen_enough"], [4, "seen_enough"], [2, "seen_enough"]]), least = t.slice(t.indexOf("Liked it least")), names = run.visits.map((v) => v.persona.name);
    expect(least).toContain(names[3]!);
    for (const n of names.slice(0, 3)) expect(least).not.toContain(n);
  });
  test("a real difference is still shown as most and least", () => expect(with_([[5, "seen_enough"], [4, "seen_enough"], [2, "seen_enough"], [1, "bored"]])).toMatch(/Liked it most.*Liked it least/));
});

describe("words that lost people", () => {
  const { run } = article(), lost = (...all: string[][]) => E.confusingWords({ ...run, visits: E.completed(run).slice(0, all.length).map((v, i) => ({ ...v, interview: { ...v.interview!, confusing_words: all[i]! } })) } as E.Run).map((x) => [x.word, x.who.length]).sort();
  test("are one line for the same word, however much was said around it", () => {
    expect(lost(["sound", "skeg"], ["the sound", "the cake corner"], ["\"the cake corner\" at the end", "Skeg: no idea"])).toEqual([["skeg", 2], ["sound", 2], ["the cake corner", 2]]);
  });
  test("are one line for a sentence and the piece of it that somebody else named", () => expect(lost(["Seals,\" he said. \"He could never go past seals"], ["He could never go past seals"], ["go past seals"]).map(([, n]) => n)).toEqual([3]));
  test("two words that only share a piece stay two", () => expect(lost(["port"], ["support"])).toHaveLength(2));
});

describe("a slogan by itself", () => {
  const { run } = T.slogan(), kind = E.kindOf(run.setup);
  test("isn't blamed for the name that stands beside it in real life", () => {
    for (const form of ["logo", "name", "slogan"]) expect(E.kindOf({ ...run.setup, subject: { ...run.setup.subject!, fields: { form } } }).made!(run.setup.subject!)).toMatch(/never a finding, nor advice to add/);
    for (const form of ["poster", "screen"]) expect(E.kindOf({ ...run.setup, subject: { ...run.setup.subject!, fields: { form } } }).made!(run.setup.subject!)).not.toMatch(/never a finding, nor advice to add/);
    expect(kind.reads!.turns!.slogan!.description).toContain("isn't held against it");
  });
  test("is rated for what was asked: whether they believed it, and whether the line stayed", () => {
    const html = text(E.reportHtml(run));
    expect(html).toContain("Believed it");
    expect(html).not.toMatch(/Trusted who is behind it|Kept the name/);
    expect(html).toContain("Kept the line");
    expect(text(E.reportHtml(T.logo().run))).toContain("Trusted who is behind it");
  });
});

describe("an idea", () => {
  test("is answered by people as themselves, never about them", () => { for (const q of Object.values(E.kindOf(T.pricing().run.setup).reads!.turns!)) expect(q.description).toContain("say “I”"); });
  test("says how many of those who wouldn't change never had the trouble", () => {
    const { run } = T.idea(), all = E.completed(run), set = (v: E.Visit, i: number): E.Visit => ({ ...v, steps: v.steps.map((s) => ({ ...s, act: { ...s.act, answers: { ...s.act.answers, ...(s.act.answers?.often ? { often: i < 2 ? "never" : "often" } : {}), ...(s.act.answers?.switches ? { switches: "no" } : {}) } } })) });
    const html = text(E.reportHtml({ ...run, visits: all.map(set) } as E.Run));
    expect(html).toContain("2 of those who said no never have this trouble, so it isn’t for them.");
    expect(text(E.reportHtml({ ...run, visits: all.map((v) => set(v, 9)) } as E.Run))).not.toContain("so it isn’t for them");
  });
});

describe("what the calls around a test cost", () => {
  test("a question asked once is never stored for a next one, which costs a quarter more", async () => {
    const { run, material } = article(), asked: E.Request[] = [], analyst = new E.Analyst({ async send(r) { asked.push(r); throw new Error("enough"); } }, "claude-opus-5-5", signal), kind = E.kindOf(run.setup);
    for (const ask of [() => analyst.profile(run.audit!, undefined, undefined, kind, run.setup.subject), () => analyst.situations(run.visits, run.site!, kind, run.setup.subject), () => analyst.wholeKey(run, material), () => analyst.analyse(run, run.site!, run.audit!), () => analyst.secondLook(run, run.analysis!, async () => null)]) await ask().catch(() => {});
    expect(asked).toHaveLength(5);
    for (const r of asked) expect(E.body(r)).not.toHaveProperty("cache_control");
  });
  test("an estimate is near what the first real tests took: at most a third over, and never under", () => {
    // Dollars at Anthropic on 2026-12-27, with five readers who mostly went to the end: two stories, two articles, a film script.
    const opus = "claude-opus-5-5", use = { people: opus, prepare: "claude-sonnet-5-5", situations: opus, visitors: opus, report: opus, check: opus, questions: opus, translate: opus } as E.ModelUse;
    for (const [parts, took] of [[[600, 2300], 0.44], [[500, 1500], 0.39], [[2600], 0.36]] as const) {
      const { dollars } = E.estimateReading(use, 5, parts.map((bytes) => ({ bytes })), { steps: 24 });
      expect(dollars).toBeGreaterThan(took);
      expect(dollars).toBeLessThan(took * 1.34);
    }
  });
});

describe("what a quick look counts", () => {
  test("whoever misses what kind of thing it is hasn't told what it is", async () => {
    const { run } = T.poster(), asked: string[] = [];
    await new E.Analyst({ async send(r) { asked.push(said(r)); throw new Error("enough"); } }, "claude-opus-5-5", signal).analyse(run, run.site!, run.audit!).catch(() => {});
    expect(asked[0]).toContain("“A market” isn't enough for a food market");
  });
  test("the name is counted where it was seen, and nobody's guess about next week stands beside what they kept", () => {
    const { run } = T.poster(), name = run.setup.subject!.fields.name!, facts = E.factsOf(run);
    expect(name).toBeTruthy();
    expect(facts.map((f) => f.says).join()).toContain("caught the name at a glance");
    for (const r of [T.poster().run, T.logo().run, T.slogan().run]) expect(E.factsOf(r).map((f) => f.says).join()).not.toContain("next week");
    const seen = E.completed(run).filter((v) => v.steps.some((s) => Array.isArray(s.act.answers?.caught) && (s.act.answers.caught as string[]).some((c) => E.keptName(c, name))));
    expect(facts.find((f) => f.says.includes("caught"))!.who).toEqual(seen.map((v) => v.id));
  });
});

