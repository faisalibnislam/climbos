// The report of a work read part by part: it points to parts by their titles, quotes in place of pictures, and leaves out what only a website has.
import { describe, expect, test } from "vitest";
import { ads, article, film, finding, finished, novel, sized } from "../test/reading-reports.ts";
import { short, song } from "../test/media-reports.ts";
import raw from "../shared/examples.json" with { type: "json" };
import type { Block, Request } from "./claude.ts";
import * as E from "./index.ts";
import type { Material } from "./material.ts";
import { mediaMaterial } from "./media.ts";

const signal = new AbortController().signal, text = (html: string) => html.replace(/<style>.*?<\/style>/gs, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const { run, material } = novel(), F = run.analysis!.findings;
const works = [["novel", novel().run], ["article", article().run], ["film", film().run], ["ad", ads()[0]!.run], ["short", short().run], ["song", song().run]] as const;

describe("proof", () => {
  const bare = { ...F[0]!, check: undefined, evidence: [{ visitor: "V01", step: 4 }] };
  test("what somebody said at a part is proof without a picture, in works read part by part only", () => {
    expect(E.hasProof(run, bare)).toBe(true);
    const silent = { ...run, visits: run.visits.map((v) => ({ ...v, steps: v.steps.map((s) => ({ ...s, act: { ...s.act, comment: "" } })) })) };
    expect(E.hasProof(silent, bare)).toBe(false);
    // A sentence of the work is proof too.
    expect(E.hasProof(silent, { ...bare, evidence: [{ visitor: "V01", step: 4, quote: "Salt was won in three ways." }] })).toBe(true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const site = structuredClone((raw as any).run) as E.Run;
    for (const v of site.visits) for (const s of v.steps) s.screenshot = "";
    expect(site.analysis!.findings.some((f) => E.hasProof(site, f))).toBe(false);
  });
  test("one without any moves aside, and says why in words that fit", () => {
    const a = E.settle(run, { ...run.analysis!, findings: [{ ...bare, evidence: [] }] });
    expect(a.findings).toEqual([]);
    expect(a.unsure![0]!.shownWhy).toBe("No quote backs this up.");
  });
  test("somebody who got bored over a problem was stopped by it; somebody whose kind of story it isn’t was not", () => {
    expect(F[0]).toMatchObject({ severity: "critical", measured: { hit: 4, stopped: 2 } });
    expect(E.stopped(run, run.visits[0]!)).toBe(true);
    expect(E.stopped(run, run.visits[1]!)).toBe(false);
  });
});

describe("what the report’s writer is asked", () => {
  class Brain implements E.Brain {
    asked: Request[] = [];
    constructor(private answer?: unknown) {}
    async send(r: Request) { this.asked.push(r); if (!this.answer) throw new Error("enough"); return { content: [{ type: "text", text: JSON.stringify(this.answer) }], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } } as never; }
  }
  const words = (r: Request) => (r.messages[0]!.content as Block[]).map((b) => String(b.text ?? `[${b.type}]`)).join("\n"), system = (r: Request) => (r.system as Block[]).map((b) => b.text).join("\n");
  const draft = async (r: E.Run, m?: Material) => { const brain = new Brain(); await new E.Analyst(brain, "m", signal).analyse(r, r.site!, r.audit!, undefined, [], m).catch(() => {}); return brain.asked[0]!; };
  const look = async (r: E.Run, m?: Material, answer?: unknown) => { const brain = new Brain(answer), a = await new E.Analyst(brain, "m", signal).secondLook(r, r.analysis!, async () => { throw new Error("no picture was asked for"); }, undefined, [], m).catch(() => null); return { asked: brain.asked[0]!, a }; };

  test("speaks of the writer, and of parts by their titles", async () => {
    const r = await draft(run, material), all = `${system(r)}\n${words(r)}\n${JSON.stringify(r.schema)}`;
    expect(system(r)).toContain("wrote the novel and will act on your findings");
    expect(all).not.toMatch(/’s owner|\bowns\b|dead click|backtracking|scrolling|conversion/i);
    expect(words(r)).toContain("step 4 [“Chapter 3: What the Salt Is For”] bored:");
    expect(words(r)).toContain("wanted to go on 1/5");
    expect(words(r)).toMatch(/“Chapter 3: What the Salt Is For”: 8 of 10 there, V01, V10 stopped/);
    expect(words(r)).toContain("would have picked it");
    // Areas a text can have.
    expect(JSON.stringify(r.schema)).not.toMatch(/"navigation"|"forms"|"performance"/);
  });
  test("a short work is given whole, a long one isn’t", async () => {
    const short = article();
    expect(words(await draft(short.run, short.material))).toContain("> Your freezer says minus eighteen. It isn’t.");
    const long: Material = { ...material, pieces: material.pieces.map((p) => ({ ...p, text: "A long chapter goes on. ".repeat(800) })) };
    expect(words(await draft(run, long))).not.toContain("A long chapter goes on.");
  });
  test("the second look gets the parts the findings point to, once each, and no picture where there is none", async () => {
    // Longer than what goes along whole.
    const long = { ...material, pieces: material.pieces.map((p) => ({ ...p, text: `${p.text}\n${"and so on ".repeat(300)}` })) }, { asked } = await look(run, long), said = words(asked);
    expect(said.match(/> Salt was won in three ways/g)!.length).toBe(6);
    expect(said).toContain("> The pans lay white to the edge of the sky");
    expect(said).not.toContain("> It had never been about salt.");
    expect(said).not.toContain("[image]");
    expect(system(asked)).not.toMatch(/\bscreens?\b|final button|owner/);
  });
  test("a long part is cut in the middle and says so, and all of them together stay in bounds", async () => {
    const long: Material = { ...material, pieces: material.pieces.map((p, i) => ({ ...p, text: `START${i} ${"word ".repeat(6000)}END${i}` })) }, said = words((await look(run, long)).asked);
    expect(said).toContain("START3"); expect(said).toContain("END3"); expect(said).toContain("[…]");
    expect(said.length).toBeLessThan(60_000);
  });
  test("a sentence of the work is kept with the finding only when it is really there, and never more than one", async () => {
    const item = (finding: string, quote: string) => ({ finding, shown: "yes", why: "w", cause: "real", quote, same_as: 0 }), clean = { ...run, analysis: { ...run.analysis!, findings: F.map((f) => ({ ...f, evidence: f.evidence.map(({ quote: _, ...e }) => e) })) } };
    const { a } = await look(clean, material, { items: [item("F1", "Salt was won in three ways, and their grandfather had known all of them. In the oldest, the sea was led over clay in shallow steps, and each step was a little higher in brine than the last."), item("F2", "The man in the blue coat was digging."), item("F3", "")] });
    expect(a!.findings[0]!.evidence[0]).toEqual({ visitor: "V01", step: 4, quote: "Salt was won in three ways, and their grandfather had known all of them." });
    expect(a!.findings.slice(1).flatMap((f) => f.evidence).some((e) => "quote" in e)).toBe(false);
    // Without the text nobody can say whether it is.
    expect((await look(clean, undefined, { items: [item("F1", "Salt was won in three ways, and their grandfather had known all of them."), item("F2", ""), item("F3", "")] })).a!.findings[0]!.evidence[0]).not.toHaveProperty("quote");
  });
  test("of a song, or of anything said, one line is quoted at most, without the words that tell what it is", async () => {
    const { run: tune, material: m } = song(), item = (finding: string, quote: string) => ({ finding, shown: "yes", why: "w", cause: "real", quote, same_as: 0 }), clean = { ...tune, analysis: { ...tune.analysis!, findings: tune.analysis!.findings.map((f) => ({ ...f, evidence: f.evidence.map(({ quote: _, ...e }) => e) })) } };
    const quotes = async (q: string) => (await look(clean, m, { items: [item("F1", ""), item("F2", ""), item("F3", q)] })).a!.findings[2]!.evidence.flatMap((e) => (e.quote ? [e.quote] : []));
    const LINE = "The kitchen light is on again", NEXT = "I count the cars from ten";
    for (const q of [`${LINE} / ${NEXT}`, `Words: “${LINE} / ${NEXT}”`, `“${LINE} /`, `${LINE}\n${NEXT}`, LINE]) expect([q, await quotes(q)]).toEqual([q, [LINE]]);
    // What only the study wrote about it is no line of the song.
    expect(await quotes("Something nobody sings")).toEqual([]);
  });
  test("what a listening service wrote about a film is never printed as the film’s own words", async () => {
    const said = "Our helpline is open 24/7 for every customer.", m = mediaMaterial([{ from: 0, to: 3, said, seen: "A woman in a red coat stands in front of a bakery. The caption reads “Fresh”.", heard: "A slow piano.", energy: 3, change: "" }, { from: 3, to: 10, said: "", seen: "A till.", heard: "", energy: 3, change: "" }], { seconds: 10, stills: [], measured: { loudness: Array(10).fill(0.5), quiet: [], bpm: null } });
    const { run: clip } = finished("clip", { title: "Bakery", type: "video", fields: { form: "other" }, parts: [], material: m, unit: "seconds", site: { name: "Bakery", purpose: "b", audience: "c", features: [] }, ways: [{ who: 0, ends: "seen_enough", feels: "ii", wants: [3, 3], says: {}, after: { purpose: "p", best: "b", worst: "w" } }],
      analysis: { headline: "h", summary: "s", understood: [], features: [], findings: [finding("F1", "The helpline comes first", { detail: "d", recommendation: "r", visitors: ["V01"], evidence: [{ visitor: "V01", step: 0 }] })], strengths: [], groupNotes: [], earlier: [], checkWithPeople: [] } });
    const shown = async (quote: string) => (await look(clip, m, { items: [{ finding: "F1", shown: "yes", why: "w", cause: "real", quote, same_as: 0 }] })).a!.findings[0]!;
    // A slash without spaces is part of what was said.
    for (const q of [said, `Words: “${said}”`]) expect((await shown(q)).evidence).toEqual([{ visitor: "V01", step: 0, quote: said }]);
    for (const [q, on] of [["On screen: A woman in a red coat stands in front of a bakery.", "A woman in a red coat stands in front of a bakery."], ["What is heard: A slow piano.", "A slow piano."], ["The caption reads “Fresh”.", "The caption reads “Fresh”."]] as const) expect((await shown(q)).evidence).toEqual([{ visitor: "V01", step: 0, on }]);
    const page = text(E.reportHtml({ ...clip, analysis: { ...clip.analysis!, findings: [await shown("What is heard: A slow piano.")] } }));
    expect(page).toContain("What was on: A slow piano.");
    expect(page).not.toContain("“A slow piano");
  });
  test("stills and what is heard take the same places for a film or a song", async () => {
    const heard: Material = { ...material, unit: "seconds", pieces: material.pieces.map((p) => ({ ...p, text: "", heard: `Drums at ${p.title}` })) }, seen = { ...run, visits: run.visits.map((v) => ({ ...v, steps: v.steps.map((s) => ({ ...s, screenshot: s.part ? `still-${s.part}.jpg` : "" })) })) }, brain = new Brain(), asked: string[] = [];
    await new E.Analyst(brain, "m", signal).secondLook(seen, seen.analysis!, async (n) => { asked.push(n); return new Uint8Array([1]); }, undefined, [], heard).catch(() => {});
    expect(words(brain.asked[0]!)).toContain("> What is heard: Drums at Chapter 3");
    expect(asked).toContain("still-4.jpg");
  });
});

describe("what it is called", () => {
  const typed = structuredClone(novel().run); typed.setup.subject!.title = "The Salt Road"; typed.site!.name = "A tale of salt";
  test("the page, the PDF and the slides say the name that was typed, and the AI's only when none was", () => {
    for (const html of [E.reportHtml(typed), E.reportHtml(typed, { pdf: true }), E.slidesHtml(typed)]) { expect(html).toContain("The Salt Road"); expect(html).not.toContain("A tale of salt"); }
    const bare = structuredClone(typed); bare.setup.subject!.title = " ";
    for (const html of [E.reportHtml(bare), E.slidesHtml(bare)]) expect(html).toContain("A tale of salt");
  });
  test("a chat app passes on the name of the work and who read it, and no address of the study's own", () => {
    const said = E.chatSummary(typed).text;
    expect(said).toContain("Novel: The Salt Road"); expect(said).toMatch(/From \d+ simulated readers/); expect(said).not.toMatch(/climbos\.invalid|Website:/);
  });
});

describe("the page and the PDF", () => {
  test.each(works)("%s: nothing that only a website has, on the page, the PDF, in the app and on slides", (_name, r) => {
    for (const html of [E.reportHtml(r), E.reportHtml(r, { pdf: true }), E.overview(r), E.slidesHtml(r)]) {
      // The one sentence every report of something heard has to say.
      const said = text(html).replace("Visitors read a description of the sound.", "");
      expect(said).not.toMatch(/\bclick(?!s or sales)|\bscreen|page speed|\bpages? (?:seen|visited|checked)|Safari|button|\bvisitors?\b|website|Technical|Phone layout|[,·] (?:phone|desktop)|’s owner|Mood on each page|scroll|sign up|Motivation/i);
      expect(html).not.toMatch(/NaN|undefined|<img[^>]*src=""/);
      expect(said).not.toMatch(/\$|Claude (?:Opus|Sonnet|Haiku|Fable)|opus|Convex/);
    }
  });
  test.each(works)("%s: a white-label report never says climbOS or Claude", (_name, r) => {
    const o = { brand: { company: "Acme", color: "#224466", website: "acme.example", footer: "" } };
    for (const html of [E.reportHtml(r, o), E.reportHtml(r, { ...o, pdf: true }), E.slidesHtml(r, o)]) expect(text(html)).not.toMatch(/climbos|claude/i);
  });
  test("the line comes first, and a finding names its part and quotes one sentence of the work", () => {
    const html = E.reportHtml(run), said = text(html);
    expect(html.indexOf('id="who-stayed"')).toBeLessThan(html.indexOf('id="in-five-lines"'));
    expect(html.indexOf('id="who-stayed"')).toBeGreaterThan(html.indexOf("</header>"));
    expect(said).toContain("In “Chapter 3: What the Salt Is For”");
    expect(said).toMatch(/In the novel: +“In the oldest, the sea was led over clay/);
    expect(said).toMatch(/Maya Thompson, 22, at “Chapter 3: What the Salt Is For”/);
    expect(said).not.toMatch(/, step \d/);
    expect(said).toContain("A second look at those parts agreed.");
  });
  test("says how it was done, and that simulated people don’t predict", () => {
    const said = E.method(run).join(" ");
    expect(said).toContain("The novel was given to readers in 12 parts, one after another, and nobody knew what came later.");
    expect(said).not.toMatch(/Safari|button/);
    expect(text(E.reportHtml(run))).toContain("They don’t predict sales");
  });
  test("whoever finished it got to the end, and nobody is called a visitor of a page", () => {
    expect(text(E.reportHtml(run))).toMatch(/Got to the end/);
    expect(E.why(run, F[0]!).points.join(" ")).toContain("It’s in a part 8 of 10 readers reached.");
  });
  test("a first look says whether they would have picked it", () => {
    expect(E.stepDid(run.visits[0]!, run.visits[0]!.steps[0]!, "x")).toBe("Would have picked this one");
    expect(E.stepDid(run.visits[1]!, run.visits[1]!.steps[0]!, "x")).toBe("Would have picked another one");
    expect(E.stepDid(run.visits[0]!, run.visits[0]!.steps[4]!, "Stopped here")).toBe("Stopped here");
  });
  test("every kind met part by part has a report in its own words, whatever it is", () => {
    for (const type of E.READ_KINDS) {
      const r = { ...run, setup: { ...run.setup, subject: { ...run.setup.subject!, type, fields: {} } } } as E.Run, said = [E.reportHtml(r), E.slidesHtml(r), E.versusHtml(r, r, "versions")].map(text).join(" ").replaceAll(E.reportWords(r).caveat ?? "-", "");
      expect(said).not.toMatch(/undefined|NaN|\bvisitors?\b|Safari|page speed/i);
    }
  });
  test("a report without findings, checks or a finished list of parts still draws", () => {
    const { run: small } = sized(2, 3), { work: _, audit: __, ...bare } = small;
    expect(() => [E.reportHtml(bare), E.overview(bare), E.slidesHtml(bare), E.reportHtml({ ...bare, setup: { ...bare.setup, quick: true } })]).not.toThrow();
  });
});

describe("the grade", () => {
  test("counts whether the work held them in place of finding their way around, and taste costs nothing", () => {
    const card = E.scorecard(run)!, held = card.scores.find((s) => s.id === "staying")!;
    expect(card.scores.map((s) => s.id)).toEqual(["clarity", "staying", "trust", "ease"]);
    expect(held.title).toBe("Holding them");
    // Turned away by taste alone, everyone else stays: nobody was put off.
    const taste = { ...run, visits: run.visits.map((v) => ({ ...v, leaveReason: ["seen_enough"].includes(v.leaveReason) ? v.leaveReason : ("not_for_me" as const) })) };
    expect(E.scorecard(taste)!.scores.find((s) => s.id === "staying")!.value).toBeGreaterThan(held.value);
    expect(E.breakdown(run).find((p) => p.id === "staying")!.causes.map((f) => f.id)).toContain("F1");
  });
});

describe("a fix to copy", () => {
  test("asks for a change to the text, never to code", () => {
    const f = F[0]!, prompt = E.fixPrompt(run, f), task = E.fixTask(run, f, "link");
    expect(prompt).toContain("the novel “Salt Road”");
    expect(prompt).toContain("“Chapter 3: What the Salt Is For”");
    expect(prompt).not.toMatch(/repository|\bcode|component|keyboard|\bpage\b/i);
    expect(task).toContain("## What readers said");
    expect(task).not.toMatch(/visitor|Website/);
  });
  test("a finding’s place is its part", () => expect(E.pageOf(run, F[0]!)).toBe("Chapter 3: What the Salt Is For"));
});

describe("versions of a work", () => {
  const [a, b, c] = ads().map((x) => x.run) as [E.Run, E.Run, E.Run];
  test("three versions, the same people: who stayed comes first, and a small gap is too close", () => {
    const html = E.versusHtml(a, b, "versions", { more: [c] }), said = text(html);
    expect(said).toMatch(/Version A.*Version B.*Version C/);
    expect(html.indexOf('id="how-long-they-stayed"')).toBeLessThan(html.indexOf('id="grades-side-by-side"'));
    expect(said).toContain("Got to the end");
    expect(said).not.toMatch(/final button|website|visitor|Left because something was hard|\bsell\b|tried every/i);
    expect(text(E.versusFigures(a, a, "versions"))).toContain("Too close to call");
    expect(text(E.versusFigures(b, a, "versions"))).toMatch(/Version A graded higher/);
  });
});
