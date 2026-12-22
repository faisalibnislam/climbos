// How far people got in a deck or a proposal, what stuck of a one-pager and what they did on a job site, counted from the pages they stood on.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { applicants, boardActs, boardPlace, boardSummary, checkedWhat, committee, completed, deckSummary, DOCX, docFigures, docLine, docPart, reportHtml, glanceSummary, judged, leftBefore, method, noGrade, paperSummary, PDF, PPTX, seatOf, sheetActs, signals, unnoticed, type Intent, type Leave, type Mood, type Persona, type Run, type Subject, type Visit, remembered, wordsOnly, maps, pageMaps, REMEMBERED_HOW, type Check } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as Run, one = completed(base)[0]!, host = "https://scene.climbos.invalid";
const names = ["Ana Reyes", "Ben Okoro", "Cleo Hart", "Dev Rao", "Eli Stone", "Fay Lund"];
const people: Persona[] = names.map((name, i) => ({ ...one.persona, id: `p${i}`, name, occupation: "nurse", work: undefined }));
type At = string | [path: string, title: string, mood?: Mood];
const visit = (paths: At[], i = 0, said: Partial<NonNullable<Visit["interview"]>> = {}, over: Partial<Visit> = {}): Visit => ({
  ...one, id: `V0${i + 1}`, persona: people[i]!, leaveReason: "satisfied", onScreen: undefined, interview: { ...one.interview!, ...said }, ...over,
  steps: paths.map((p, index) => { const [path, pageTitle = "", mood = "neutral"] = typeof p === "string" ? [p] : p; return { ...one.steps[0]!, index, pageTitle, url: host + path, stoppedAt: undefined, nothingHappened: false, act: { ...one.steps[0]!.act, mood: mood as Mood } }; }),
});
const subject = (type: Subject["type"], over: Partial<Subject> = {}): Subject => ({ type, title: "Larkfield", text: "Fresh words", files: [], fields: {}, ...over });
const run = (s: Subject | undefined, visits: Visit[]): Run => ({ ...base, confirm: undefined, setup: { ...base.setup, subject: s, personas: visits.map((v) => v.persona) }, visits });
const deck = subject("deck"), proposal = subject("proposal"), skim = subject("onePager"), job = subject("jobPost", { title: "Baker", fields: { company: "Larkfield", seed: "s" } });
const seen = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const failed = (v: Visit): Visit => ({ ...v, status: { failed: { _0: "x" } }, interview: undefined });
const three: At[] = [["/", "Slide 1 of 3: Hello"], ["/s/2", "Slide 2 of 3: Plan", "confused"], ["/s/3", "Slide 3 of 3: Price"]];

describe("how far someone got", () => {
  it("reads each slide from the page it is on", () => {
    expect(sheetActs(visit(["/", "/s/2", "/s/3"]))).toEqual({ seen: [1, 2, 3], reached: 3, of: null, finished: false, list: false, leftOn: 3, leftAt: 2 });
    expect(sheetActs(visit(["/", "/all", "/s/9"]))).toMatchObject({ list: true, reached: 9, seen: [1, 9] });
    expect(sheetActs(visit(["/", "/contents", "/p/4", "/"]))).toMatchObject({ list: true, reached: 4, seen: [1, 4], leftOn: 1, leftAt: 3 });
    expect(sheetActs(visit(three))).toMatchObject({ of: 3, finished: true });
    expect(sheetActs(visit(["/", "/s/2", "/end"]))).toMatchObject({ finished: true, leftOn: 2, leftAt: 1 });
    expect(sheetActs(visit([]))).toEqual({ seen: [], reached: 0, of: null, finished: false, list: false, leftOn: null, leftAt: null });
  });
  it("words on paper that nobody uploaded as a document get no page table", () => {
    for (const type of ["aiAnswer", "brandVoice", "support"] as const) {
      const r = run(subject(type), [visit([["/", "Page 1 of 1"]])]);
      expect([type, paperSummary(r), wordsOnly(r), docPart(r), docFigures(r), docLine(r.setup, r.visits[0]!)]).toEqual([type, null, false, null, "", null]);
    }
  });
  it("points at the step taken while the slide was on screen", () => {
    const r = run(deck, [visit(three)]), last = deckSummary(r)!.sheets[2]!;
    expect(last).toEqual({ n: 3, title: "Price", saw: 1, leftHere: 0, ended: 1, bad: 0, step: null });
    expect(r.visits[0]!.steps[2]!.url.endsWith("/s/3")).toBe(true);
    expect(deckSummary(r)!.sheets[1]).toEqual({ n: 2, title: "Plan", saw: 1, leftHere: 0, ended: null, bad: 1, step: null });
  });
  it("counts finished people only, whoever skipped a slide, and nobody who read to the end as leaving on a slide", () => {
    const r = run(deck, [visit(three), visit(["/", "/all", "/s/3"], 1), visit([...three, "/end"], 2), failed(visit(["/"], 3))]), s = deckSummary(r)!;
    expect(s).toMatchObject({ readers: 3, finished: 3, list: 1 });
    expect(s.sheets.map((x) => [x.saw, x.leftHere])).toEqual([[3, 0], [2, 0], [3, 0]]);
    expect(s.sheets.map((x) => x.ended)).toEqual([null, null, 3]);
  });
  it("counts leaving on the last page as reading to the end, unless a problem was the reason", () => {
    const all = (["satisfied", "not_for_me", "too_expensive", "lost_trust", "confused", "bored"] as Leave[]).map((leaveReason, i) => visit(three, i, {}, { leaveReason })), r = run(deck, all), last = deckSummary(r)!.sheets[2]!;
    expect(last).toMatchObject({ saw: 6, ended: 3, leftHere: 3, step: { visitor: "V04", step: 2 } });
    for (const html of [docFigures(r), docPart(r)!.body, reportHtml(r)]) expect(seen(html)).toContain("6 of 6 saw it, 3 read to the end, 3 left here");
    expect(seen(docFigures(run(deck, all.slice(0, 2))))).toContain("Slide 3: Price 2 of 2 saw it, 2 read to the end ");
    expect(docLine(r.setup, all[0]!)).toBe("  in the deck: saw slides 1 to 3, read to the end, on slide 3, the last slide, at step 2");
    expect(docLine(r.setup, all[4]!)).toBe("  in the deck: saw slides 1 to 3, left on slide 3, the last slide, at step 2");
    // Of a file shown in part nobody read the end.
    const whole = run(deck, all.slice(0, 1)), part: Run = { ...whole, audit: { ...base.audit!, checks: [{ id: "cut", area: "layout", title: "", result: "warning", detail: "Only the first 3 of 44 were shown.", examples: [], weight: 0 }] } };
    expect(seen(docFigures(part))).toContain("1 of 1 saw it, 1 read all that was shown");
    expect(docLine(part.setup, all[0]!, true)).toContain("read all that was shown, on slide 3, the last slide shown, at step 2");
  });
  it("lists the pages in the file's order, then the list and the page after the last", () => {
    const r = run(deck, [visit(["/all", "/s/12", "/s/2", "/end"]), visit(["/s/12", "/s/2"], 1), visit(["/", "/s/2/larger", "/s/2"], 2)]), order = ["Slide 1", "Slide 2", "Slide 2, larger", "Slide 12", "The slide list", "After the last slide"];
    expect([...new Set(pageMaps(r).map((m) => m.title))]).toEqual(order);
    const html = reportHtml(r), rows = html.slice(html.indexOf("<div class=rf-pages>"));
    expect([...rows.matchAll(/<span class=rf-page><b>([^<]*)/g)].map((m) => m[1])).toEqual(order);
    expect(pageMaps(run(proposal, [visit(["/contents", "/p/2", "/"]), visit(["/p/2"], 1)])).map((m) => m.title)).toEqual(["Page 1", "Page 2", "The contents list"]);
  });
  it("gives every row's figures one width", () => {
    const body = docPart(run(deck, [visit(three), visit(three.slice(0, 1), 1)]))!.body, rows = body.slice(body.indexOf("<div class=rf-units>"), body.indexOf("<ul class=rf-key>"));
    expect([...rows.matchAll(/<b[^>]*>/g)].map((m) => m[0])).toEqual(Array(5).fill('<b style="width:min(14em,40vw)">'));
  });
  it("shows no final button for a document, and no share of clicks when nobody clicked", () => {
    const glance = (s: Subject | undefined, over: (v: Visit) => Visit = (v) => v) => seen(reportHtml(run(s, [over(visit(["/"]))]))), idle = (v: Visit): Visit => ({ ...v, steps: v.steps.map((x) => ({ ...x, act: { ...x.act, action: "leave" } })) }), click = (v: Visit): Visit => ({ ...v, steps: v.steps.map((x) => ({ ...x, act: { ...x.act, action: "click" } })) });
    for (const s of [deck, proposal, skim]) { expect(glance(s)).not.toContain("pressed a final button"); expect(glance(s, idle)).not.toContain("seemed to do nothing"); expect(glance(s, click)).toContain("seemed to do nothing"); }
    expect(glance(job)).toContain("started to apply");
    expect(glance(undefined)).toContain("pressed a final button");
  });
  it("never says that nobody saw the rest of a slide that fits the screen", () => {
    const tall = (pageHeight: number) => seen(maps(run(deck, [{ ...visit(["/"]), device: "desktop", steps: visit(["/"]).steps.map((x) => ({ ...x, scrolled: 0, windowHeight: 800, pageHeight })) }]), () => undefined));
    expect(tall(800)).not.toContain("Nobody saw the last");
    expect(tall(1600)).toContain("Nobody saw the last 50% of this page.");
  });
  it("each kind has its own count", () => {
    expect(deckSummary(run(proposal, [visit(["/"])]))).toBeNull();
    expect(paperSummary(run(proposal, [visit(["/", "/p/2"])]))!.sheets).toHaveLength(2);
    for (const s of [undefined, deck, skim, job, subject("prototype")]) expect(paperSummary(run(s, [visit(["/"])]))).toBeNull();
    for (const s of [undefined, deck, proposal, job]) expect(glanceSummary(run(s, [visit(["/"])]))).toBeNull();
    for (const s of [undefined, deck, skim, subject("socialPost")]) expect([boardSummary(run(s, [visit(["/job/own"])])), committee(run(s, [visit(["/"])]))]).toEqual([null, null]);
    for (const s of [undefined, subject("page"), subject("newsletter"), subject("socialPost"), subject("pressRelease")]) expect([docPart(run(s, [visit(["/"])])), docFigures(run(s, [visit(["/"])])), docLine(run(s, []).setup, visit(["/"]))]).toEqual([null, "", null]);
  });
  it("says so when nobody got past the first slide", () => {
    const r = run(deck, [0, 1, 2, 3].map((i) => visit([["/", "Slide 1 of 9: Hi"]], i))), html = docFigures(r);
    expect(deckSummary(r)!.sheets).toMatchObject([{ n: 1, saw: 4, leftHere: 4 }]);
    expect(html).toContain("Nobody got past the first slide.");
    expect(seen(html)).toContain("Nobody got past the first slide. That is the finding.");
    expect(html).not.toMatch(/NaN|undefined|null/);
    expect(seen(docFigures(run(deck, [visit([["/", "Slide 1 of 1: Hi"]])])))).not.toContain("That is the finding");
    expect(seen(docFigures(run(proposal, [visit([["/", "Page 1 of 4"]])])))).toContain("Nobody got past the first page. That is the finding.");
  });
  it("shows the slides with who saw and who left, and ends with what it can't tell", () => {
    const text = seen(docFigures(run(deck, [visit(three), visit(three.slice(0, 2), 1)])));
    for (const w of ["Slide by slide", "Slide 1: Hello", "2 of 2 saw it, 0 left here", "Slide 2: Plan", "2 of 2 saw it, 1 left here", "1 of 2 saw it, 1 read to the end", "Reached the last slide", "Opened the slide list", "They don’t predict whether a deal closes"]) expect(text).toContain(w);
    expect(docPart(run(deck, []))).toBeNull();
    expect(docFigures(run(deck, [visit([["/", "Slide 1 of 2: <b>x</b>"], "/s/2"])]))).toContain("&lt;b&gt;x&lt;/b&gt;");
  });
});

describe("the seats at the table", () => {
  const work = (buys: "decides" | "influences" | "uses" | "none") => ({ level: "manager", industry: "health", companySize: "51-200", buys }) as Persona["work"];
  const as = (occupation: string, buys?: Parameters<typeof work>[0]): Persona => ({ ...people[0]!, occupation, work: buys && work(buys) });
  it("come from someone's work", () => {
    expect([as("Finance director", "decides"), as("CFO"), as("accountant", "uses"), as("purchasing lead")].map(seatOf)).toEqual(["budget", "budget", "budget", "budget"]);
    expect([as("nurse", "uses"), as("nurse", "decides"), as("nurse", "influences"), as("nurse", "none"), as("nurse")].map(seatOf)).toEqual(["uses", "decides", "advises", null, null]);
    // They sell or serve. They don't hold a buyer's budget.
    expect([as("account manager", "influences"), as("air traffic controller", "uses")].map(seatOf)).toEqual(["advises", "uses"]);
  });
  it("leaves out empty seats and empty worries, and escapes what people said", () => {
    const v = (i: number, buys: "decides" | "uses" | "none", worst: string, intent: Intent) => { const x = visit(["/"], i, { worst, intent }); return { ...x, persona: { ...x.persona, work: work(buys) } }; };
    const r = run(proposal, [v(0, "decides", " <b>x</b> ", "no"), v(1, "decides", "  ", "act_now"), v(2, "uses", "No dates", "no"), v(3, "none", "Unseated", "no")]), table = committee(r)!;
    expect(table.map((s) => [s.seat, s.people.length, s.worries.map((w) => w.text)])).toEqual([["decides", 2, ["<b>x</b>"]], ["uses", 1, ["No dates"]]]);
    expect(table[0]!.intents).toEqual({ act_now: 1, maybe_later: 0, unlikely: 0, no: 1 });
    const html = docFigures(r);
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).not.toContain("<b>x</b>");
    expect(html).not.toContain("Unseated");
    expect(seen(html)).toContain("1 of 4 readers has no seat here");
    expect(docFigures(run(proposal, [visit(["/"])]))).not.toContain("What each seat");
  });
});

describe("what stuck", () => {
  it("lists what each person remembered, and how many ran out of time", () => {
    const r = run(skim, [visit(["/"], 0, { purpose: "It <i>saves</i> time", could_do: ["A day a week", " "] }, { leaveReason: "time_up" as Leave }), visit(["/"], 1, { purpose: "", could_do: [] })]);
    expect(glanceSummary(r)).toMatchObject({ readers: 2, timeUp: 1, said: [{ purpose: "It <i>saves</i> time", items: ["A day a week"] }, { purpose: "", items: [] }] });
    const html = docFigures(r);
    expect(html).toContain("It &lt;i&gt;saves&lt;/i&gt; time");
    for (const w of ["What stuck after half a minute", "A day a week", "Nothing stuck", "Ana Reyes", "Ben Okoro"]) expect(seen(html)).toContain(w);
  });
});

describe("on the job site", () => {
  const gone = { onScreen: false }, there = { onScreen: true };
  it("reads each act from the page it leads to", () => {
    expect(boardActs(visit(["/", "/job/own"]))).toEqual({ opened: true, openedAt: 0, applied: false, saved: false, company: false, others: 0, first: "own" });
    expect(boardActs(visit(["/", "/job/2", "/job/2", "/job/5", "/", "/job/own", "/job/own/save", "/job/own/apply", "/job/own/company"]))).toEqual({ opened: true, openedAt: 4, applied: true, saved: true, company: true, others: 2, first: "other" });
    expect(boardActs(visit(["/"]))).toEqual({ opened: false, openedAt: null, applied: false, saved: false, company: false, others: 0, first: null });
  });
  it("is zeros when nobody opened it, and says so", () => {
    const r = run(job, [0, 1, 2, 3].map((i) => visit(["/"], i, { noticed: true }, there)));
    expect(boardSummary(r)).toEqual({ seekers: 4, opened: 0, applied: 0, saved: 0, others: 0, nothing: 4 });
    expect(seen(docFigures(r))).toContain("Nobody opened it. That is the finding.");
    expect(docFigures(r)).not.toMatch(/NaN|undefined/);
  });
  it("whoever left before reaching the post didn't pass over it", () => {
    const r = run(job, [visit(["/", "/job/own"], 0, { noticed: false }, there), visit(["/"], 1, { noticed: true }, there), visit(["/"], 2, { noticed: true }, gone), visit(["/"], 3, { noticed: false }, gone)]);
    expect(leftBefore(r)).toBe(2);
    // Opening it is noticing it, whatever they said, and nobody noticed what was never on their screen.
    expect(judged(r).map((v) => v.id)).toEqual(["V01", "V02"]);
    const text = seen(docFigures(r));
    expect(text).toMatch(/Noticed it 2 of 4 Opened it 1 of 4 Passed over it 1 of 4/);
    expect(text).toContain("2 of 4 job seekers left before reaching it.");
    expect(leftBefore(run(job, [visit(["/"], 0)]))).toBeNull();
    const all = run(job, [0, 1, 2].map((i) => visit(["/"], i, {}, gone)));
    expect(seen(docFigures(all))).not.toContain("That is the finding");
    expect(unnoticed(all)!.headline).toBe("3 of 3 job seekers left before reaching your post.");
    expect(noGrade(all)).toBe("No grade: too few job seekers reached the post.");
  });
  it("what to do when most missed it is about a job post", () => {
    const r = run(job, [0, 1, 2].map((i) => visit(["/"], i, { noticed: false }, there)));
    expect(unnoticed(r)).toMatchObject({ headline: "3 of 3 job seekers didn’t notice your post.", advice: "Use the job title people search for and show the pay, then test again." });
  });
  it("lists who would apply, the likeliest first, from those who noticed it", () => {
    const r = run(job, [visit(["/"], 0, { intent: "no", noticed: true }), visit(["/", "/job/own"], 1, { intent: "act_now", noticed: true }), visit(["/"], 2, { intent: "act_now", noticed: false }), visit(["/"], 3, { intent: "maybe_later", noticed: true })]);
    expect(applicants(r).map((a) => [a.persona.name, a.intent, a.opened])).toEqual([["Ben Okoro", "act_now", true], ["Dev Rao", "maybe_later", false], ["Ana Reyes", "no", false]]);
    const text = seen(docFigures(r));
    for (const w of ["What job seekers did", "Who would apply", "nurse", "Its place in the list varied from person to person.", "Only the 3 job seekers who noticed it are listed."]) expect(text).toContain(w);
    expect(text).not.toMatch(/Cleo/);
  });
  it("gives the real results their counts", () => {
    const r = run(job, [visit(["/", "/job/own", "/job/own/apply"], 0), visit(["/", "/job/own"], 1), visit(["/"], 2)]);
    expect(signals(r)).toEqual({ people: 3, clicked: 2, acted: 1, who: { counted: ["p0", "p1", "p2"], did: ["p0", "p1"] }, row: expect.any(String) });
    expect(signals(run(subject("pressRelease"), [visit(["/", "/email"], 0)]))).toMatchObject({ people: 1, opened: 1, clicked: 0, replied: 0 });
  });
});

describe("the line the report's writer reads", () => {
  const line = (s: Subject, v: Visit) => docLine(run(s, [v]).setup, v);
  it("says only what happened", () => {
    expect(line(deck, visit(["/", "/s/2", "/s/3", "/s/4", "/all", "/s/9", "/s/9"]))).toBe("  in the deck: saw slides 1 to 4 and 9, opened the slide list, left on slide 9 at step 6");
    expect(line(deck, visit(["/", "/s/2", "/end"]))).toBe("  in the deck: saw slides 1 and 2, got to the end");
    expect(line(deck, visit(["/"]))).toBe("  in the deck: saw slide 1, left on slide 1 at step 0");
    expect(line(proposal, visit(["/", "/p/2", "/", "/", "/p/5"]))).toBe("  in the proposal: read pages 1, 2 and 5, left on page 5 at step 4");
    expect(line(skim, visit(["/"], 0, {}, { leaveReason: "time_up" }))).toBe("  in the one-pager: read page 1, left on page 1 at step 0, the half-minute ran out");
    const v = visit(["/", "/", "/", "/job/own", "/job/own/save"]), at = boardPlace(run(job, [v]).setup, "p0");
    expect(line(job, v)).toBe(`  on the job site: the post was at place ${at} of 8, opened it at step 2, saved it`);
    expect(line(job, visit(["/", "/job/3"]))).toBe(`  on the job site: the post was at place ${at} of 8, didn't open it, opened 1 other post`);
    expect(line(job, visit(["/"], 0, {}, { onScreen: false }))).toBe(`  on the job site: the post was at place ${at} of 8, left before it was on their screen`);
  });
});

describe("how it was done", () => {
  const told = (s: Subject) => method(run(s, [visit(["/"])])).join(" "), file = (mime: string) => ({ files: [{ name: "a", mime, size: 1, asset: "a" }] });
  it("never calls a document a design's screens", () => {
    for (const s of [deck, proposal, skim, job]) { expect(told(s)).not.toMatch(/screens ran|undefined/); expect(checkedWhat(run(s, []))).not.toMatch(/screens/); }
    expect(told(subject("deck", file(PPTX)))).toContain("The deck was shown as its words and pictures, without its design");
    expect(told(subject("proposal", file(DOCX)))).toContain("without its design");
    expect(told(subject("deck", file(PDF)))).toContain("The deck was shown as it was uploaded");
    expect(told(job)).toContain("The job site and its other posts are made up");
  });
});

describe("the report of a document", () => {
  const branded = { company: "Pellowick", color: "#112233", footer: "", website: "" } as never, bad = (id: string, detail: string): Check => ({ id, area: "layout", title: "How much was shown", result: "warning", detail, examples: [], weight: 0 });
  const withChecks = (r: Run, checks: Check[]): Run => ({ ...r, audit: { ...base.audit!, checks } });
  const part = (r: Run) => { const html = reportHtml(r), h = docPart(r)!.heading, at = html.indexOf(`<h2>${h}</h2>`); expect(at, h).toBeGreaterThan(0); return seen(html.slice(at, html.indexOf("</section>", at))); };
  it("has the part with what people did, and what it can't tell", () => {
    const r = run(deck, [visit(three), visit(three.slice(0, 2), 1)]);
    expect(part(r)).toContain("Slide 2: Plan 2 of 2 saw it, 1 left here");
    expect(reportHtml(r)).toContain("They don’t predict whether a deal closes or money is raised.");
    expect(reportHtml(r, { parts: ["findings"] })).not.toContain("Slide by slide");
    for (const s of [proposal, skim, job]) expect(part(run(s, [visit(["/"])])).length).toBeGreaterThan(20);
    expect(reportHtml(base)).not.toMatch(/Slide by slide|How far readers got|On the job site/);
  });
  it("marks who had trouble on a slide, and says it in words too", () => {
    const html = docPart(run(deck, [visit(three), visit(["/"], 1)]))!.body, row = /<div><span[^>]*>Slide 2: Plan.*?<\/div>/.exec(html)![0];
    expect(row).toContain(`<i class="rf-mark rf-bad"></i><i class="rf-mark rf-mid"></i></span>`);
    expect(seen(row)).toContain("1 of 2 saw it, 0 left here , 1 confused, frustrated or bored there");
    expect(seen(html)).toContain("Saw it Confused, frustrated or bored there Didn’t see it");
    expect(seen(docPart(run(deck, [visit(["/"])]))!.body)).not.toContain("Confused");
  });
  it("says when people saw no design, for an Office file and pasted text only", () => {
    const file = (mime: string) => ({ files: [{ name: "a", mime, size: 1, asset: "a" }] }), line = "People saw the words and pictures, not the design.";
    for (const s of [subject("deck", file(PPTX)), subject("proposal", file(DOCX)), proposal, skim]) expect(part(run(s, [visit(["/"])]))).toContain(line);
    for (const s of [subject("deck", file(PDF)), subject("proposal", file(PDF)), subject("onePager", file("image/png")), job]) expect(part(run(s, [visit(["/"])]))).not.toContain(line);
  });
  it("says when pages were shortened, for every document", () => {
    const said = "Some pages hold more than a test can show, so they were shortened or left empty.";
    for (const s of [deck, proposal, skim]) expect(part(withChecks(run(s, [visit(["/"])]), [bad("trimmed", said), bad("cut", "Only the first 30 of 44 were shown.")]))).toMatch(/Only the first 30 of 44 were shown\..*Some pages hold more/);
  });
  it("shows who remembered each point, from what the writer judged", () => {
    const s = subject("onePager", { fields: { points: "Saves a  day\nCosts £9" } }), r = run(s, [visit(["/"]), visit(["/"], 1, { could_do: ["A day less work"] })]);
    const judged = { ...r, analysis: { ...base.analysis!, features: [{ name: "Saves a day", primary: true, visitors: ["V02", "V09"] }, { name: "Costs £9", primary: true, visitors: [] }] } };
    expect(remembered(judged).map((p) => [p.point, p.people.map((x) => x.name)])).toEqual([["Saves a day", ["Ben Okoro"]], ["Costs £9", []]]);
    expect(part(judged)).toContain(`Who remembered each point Saves a day 1 of 2 Costs £9 0 of 2 ${REMEMBERED_HOW}`);
    expect(remembered(r)).toEqual([]);
    expect(remembered({ ...judged, setup: { ...judged.setup, subject: skim } })).toEqual([]);
  });
  it("credits nobody with a point over a shared year, price or number alone", () => {
    const credited = (point: string, purpose: string, ...could_do: string[]) => { const s = subject("onePager", { fields: { points: point } }), r = run(s, [visit(["/"], 0, { purpose, could_do })]); return remembered({ ...r, analysis: { ...base.analysis!, features: [{ name: point, primary: true, visitors: ["V01"] }] } })[0]!.people.length; };
    expect(credited("Made in Kendal since 2009", "Winter boots that last", "The oldest pair is from 2009", "Free soles")).toBe(0);
    expect(credited("Boots at £95", "Shoes", "A bag for £95")).toBe(0);
    expect(credited("60 days to change your mind", "Open for 60 hours")).toBe(0);
    expect(credited("Made in Kendal since 2009", "A workshop in Kendal")).toBe(1);
    expect(credited("Resoled for free, for life", "They resole them")).toBe(1);
    // The price is all this point says.
    expect(credited("From £95", "Boots", "£95")).toBe(1);
    expect(credited("From £95", "Boots", "95 shops")).toBe(0);
    // Said in other words or another language, without a number in common: the writer's reading stands.
    expect(credited("Reparatur kostenlos", "Free repairs")).toBe(1);
  });
  it("says when the other posts were the built-in ones, without naming who made them", () => {
    const bank = part(run({ ...job, fields: { ...job.fields, boardBy: "bank" } }, [visit(["/"])]));
    expect(bank).toContain("The other posts were plain built-in ones.");
    expect(bank).not.toMatch(/climbos/i);
    for (const boardBy of ["", "written"]) expect(part(run({ ...job, fields: { ...job.fields, boardBy } }, [visit(["/"])]))).not.toContain("built-in");
  });
  it("tells a visit the step limit ended as that, wherever it says why someone left", () => {
    const r = run(proposal, [visit(["/", "/p/2"], 0, {}, { leaveReason: "time_up" })]), all = seen(reportHtml(r));
    expect(all.match(/The study’s step limit ended the visit/g)!.length).toBeGreaterThanOrEqual(3);
    expect(all).not.toContain("Time was up");
    expect(seen(reportHtml(run(skim, r.visits)))).toContain("Time was up");
  });
  it("shows a brand's name as it is, whatever is in it", () => {
    const r = withChecks(run(deck, [visit(["/"])]), [bad("next", "climbOS found no next step.")]);
    expect(reportHtml(r, { brand: { ...(branded as object), company: "A$& $1 Co" } as never })).toContain("A$&amp; $1 Co found no next step.");
  });
  it("never names climbOS in a branded report", () => {
    const note = bad("next", "climbOS found no next step or contact details on the slide.");
    for (const s of [deck, proposal, skim, { ...job, fields: { ...job.fields, boardBy: "bank" } }, subject("pressRelease")]) for (const pdf of [true, false]) {
      const html = reportHtml(withChecks(run(s, [visit(["/"], 0, {}, { leaveReason: "time_up" })]), [note]), { brand: branded, pdf });
      expect(html, s.type).not.toMatch(/climbos/i);
      expect(html).toContain("Pellowick found no next step");
    }
  });
  it("counts the same people in the part, the figure and the summary", () => {
    const r = run(deck, [visit(three), visit(["/"], 1), failed(visit(three, 2))]), s = deckSummary(r)!;
    for (const html of [docPart(r)!.body, docFigures(r), reportHtml(r)]) for (const x of s.sheets) expect(seen(html)).toContain(`${x.saw} of 2 saw it, ${x.ended === null ? `${x.leftHere} left here` : `${x.ended} read to the end`}`);
  });
});
