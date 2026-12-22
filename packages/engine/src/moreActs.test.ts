// What people did in a sequence, on a shelf, with an answer, with pieces of writing and with a reply, counted from the pages they stood on.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as E.Run, one = E.completed(base)[0]!, host = "https://scene.climbos.invalid";
type At = string | [path: string, title: string];
const visit = (paths: At[], i = 0, said: Partial<E.Interview> = {}, over: Partial<E.Visit> = {}): E.Visit => ({
  ...one, id: `V0${i + 1}`, persona: { ...one.persona, id: `p${i}`, name: `Person ${i}` }, leaveReason: "satisfied", onScreen: undefined, interview: { ...one.interview!, ...said }, ...over,
  steps: paths.map((p, index) => { const [path, pageTitle = ""] = typeof p === "string" ? [p] : p; return { ...one.steps[0]!, index, pageTitle, url: host + path, stoppedAt: undefined, nothingHappened: false }; }),
});
const subject = (type: E.Subject["type"], over: Partial<E.Subject> = {}): E.Subject => ({ type, title: "Larkfield", files: [], fields: {}, ...over });
const run = (s: E.Subject | undefined, visits: E.Visit[], over: Partial<E.Run> = {}): E.Run => ({ ...base, confirm: undefined, setup: { ...base.setup, subject: s, personas: visits.map((v) => v.persona) }, visits, ...over });
const seen = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const five = subject("sequence", { fields: { gaps: "0,2,5" } });
const quits = [["/", ""], ["/email", "Welcome aboard"], ["/d/2/", ""], ["/d/2/email", "Email 2 of 3: Three tips"], ["/d/2/email/unsubscribe/1", ""]] as At[];

describe("a sequence", () => {
  it("is read a day at a time", () => {
    const v = visit(quits), second = E.dayVisit(v, 2);
    expect(second.steps.map((s) => [s.index, s.url])).toEqual([[2, `${host}/`], [3, `${host}/email`], [4, `${host}/email/unsubscribe/1`]]);
    expect(E.dayVisit(v, 1).steps).toHaveLength(2);
    expect([E.inboxActs(second).opened, E.inboxActs(second).unsubscribed, E.inboxActs(E.dayVisit(v, 1)).unsubscribed]).toEqual([true, true, false]);
    expect(E.seriesActs(v, 3)).toEqual({
      days: [{ day: 1, shown: true, opened: true, openedAt: 0, clicked: 0, replied: false }, { day: 2, shown: true, opened: true, openedAt: 2, clicked: 0, replied: false }, { day: 3, shown: false, opened: false, openedAt: null, clicked: 0, replied: false }],
      stopped: { day: 2, how: "unsubscribed" }, lastOpened: 2,
    });
    expect(E.seriesActs(visit(["/", "/email", "/email/spam"]), 3)).toMatchObject({ stopped: { day: 1, how: "spam" } });
  });

  it("goes on to the next day until the last, or until they left the list", () => {
    const next = (paths: At[], gaps = "0,2,5") => { const v = visit(paths); return E.seriesNext(run(subject("sequence", { fields: { gaps } }), [v]).setup, v); };
    expect(next(["/", "/email"])).toEqual({ path: "/d/2/", told: "It is 2 days later. This is your inbox again." });
    expect(next(["/", "/d/2/", "/d/2/email"])).toEqual({ path: "/d/3/", told: "It is 3 days later. This is your inbox again." });
    expect([next(["/"], "0,1,1")!.told, next(["/", "/d/2/"], "0,1,1")!.told]).toEqual(["It is the next day. This is your inbox again.", "It is later the same day. This is your inbox again."]);
    expect([next(quits), next(["/", "/email", "/email/spam", "/"]), next(["/", "/d/2/", "/d/3/"]), next([])]).toEqual([null, null, null, null]);
    expect(E.KINDS.sequence!.next!(run(five, []).setup, visit(["/"]))!.path).toBe("/d/2/");
  });

  it("counts each email, and opens the replay where someone left the list", () => {
    const r = run(five, [visit(quits), visit(["/", "/d/2/", "/d/2/email/link/1", "/d/3/", "/d/3/email/sent"], 1), visit(["/"], 2)]), s = E.seriesSummary(r)!;
    expect(s.emails.map(({ n, subject, shown, opened, clicked, replied, stoppedHere }) => [n, subject, shown, opened, clicked, replied, stoppedHere])).toEqual([[1, "Welcome aboard", 3, 1, 0, 0, 0], [2, "Three tips", 2, 2, 1, 0, 1], [3, "", 1, 1, 0, 1, 0]]);
    const { visitor, step } = s.emails[1]!.step!;
    expect(r.visits.find((v) => v.id === visitor)!.steps[step]!.url).toMatch(/\/d\/2\/email$/);
    expect([s.emails[0]!.step, s.readers, s.stillThere]).toEqual([null, 3, 1]);
    const html = seen(E.moreFigures(r));
    expect(html).toContain("Email by email");
    expect(html).toContain("Email 2: Three tips");
    expect(html).toContain("2 of 3 were shown it, 2 opened it, 1 left the list here");
    expect(html).toContain("Still on the list at the end");
    expect(html).toContain(E.KINDS.sequence!.caveat!);
    expect(E.signals(r)).toMatchObject({ people: 3, opened: 1, clicked: 1, replied: 1 });
    expect(E.docPart(r) ?? E.inboxPart(r)).toBeNull();
    // Someone who unsubscribes from the last email isn't on the list any more.
    expect(E.seriesSummary(run(five, [visit(["/", "/d/2/", "/d/3/", "/d/3/email", "/d/3/email/unsubscribe/1"])]))!.stillThere).toBe(0);
  });

  it("nobody opening the first email is a finding, not an error", () => {
    const r = run(five, [0, 1, 2, 3].map((i) => visit(["/", "/d/2/", "/d/3/"], i))), html = E.moreFigures(r);
    expect(E.seriesSummary(r)!.emails.map((x) => x.opened)).toEqual([0, 0, 0]);
    expect(seen(html)).toContain("Nobody opened the first email. That is the finding.");
    expect(html).not.toMatch(/NaN|undefined/);
    expect(E.seriesActs(visit(["/", "/email", "/email/unsubscribe/2"]), 3).days.map((d) => d.shown)).toEqual([true, false, false]);
    expect([E.moreFigures(run(five, [])), E.morePart(run(five, []))]).toEqual(["", null]);
  });

  it("is told to the writer in one line", () => {
    const line = (paths: At[], over: Partial<E.Visit> = {}) => { const v = visit(paths, 0, {}, over); return E.moreLine(run(five, [v]).setup, v); };
    expect(line([...quits])).toBe("  in the inbox: opened emails 1 and 2, unsubscribed on email 2 at step 3");
    expect(line(["/", "/d/2/", "/d/2/email", "/d/2/email/link/1", "/d/3/"])).toBe("  in the inbox: opened email 2, clicked a link in email 2");
    expect(line(["/", "/d/2/"], { leaveReason: "time_up" })).toBe("  in the inbox: opened no email, saw the inbox for emails 1 and 2 of 3, the study's step limit ended the visit");
  });
});

describe("a shelf", () => {
  const app = subject("appListing"), film = subject("youtube");
  it("is read from the pages", () => {
    expect(E.shelfActs(visit(["/", "/item/own", "/item/own/get"]))).toEqual({ opened: true, openedAt: 0, got: true, watched: false, sound: false, saved: false, shots: 0, others: 0, first: "own" });
    expect(E.shelfActs(visit(["/", "/item/3", "/", "/item/3/more", "/item/5"]))).toMatchObject({ opened: false, openedAt: null, others: 2, first: "other" });
    expect(E.shelfActs(visit(["/", "/item/2", "/item/own/shot/1", "/item/own/shot/1", "/item/own/shot/2", "/item/own/watch/sound", "/item/own/save"]))).toMatchObject({ shots: 2, watched: true, sound: true, saved: true, first: "other" });
  });

  it("counts who opened it, and never says who left before it was there passed over it", () => {
    const r = run(app, [visit(["/", "/item/own", "/item/own/get"], 0, {}, { onScreen: true }), visit(["/", "/item/2"], 1, { noticed: false }, { onScreen: true }), visit(["/"], 2, { noticed: false }, { onScreen: false })]);
    expect(E.shelfSummary(r)).toEqual({ people: 3, opened: 1, got: 1, watched: 0, others: 1, nothing: 1 });
    const html = seen(E.moreFigures(r));
    for (const words of ["What shoppers did", "Opened it 1 of 3", "Passed over it 1 of 3", "Pressed Get 1 of 3", "Opened others 1 of 3", "1 of 3 shoppers left before reaching it.", "Its place varied from person to person.", "Its icon is the only real one: the other apps have drawings. It catches the eye more than it would in a real app store, so the share who opened it is likely too high."]) expect(html).toContain(words);
    expect(E.signals(r)).toMatchObject({ clicked: 1, acted: 1 });
    const f = run(film, [visit(["/", "/item/own", "/item/own/watch"], 0, { intent: "no" })]);
    expect(seen(E.moreFigures(f))).toMatch(/What viewers did.*Kept watching 1 of 1/);
    expect(seen(E.moreFigures(f))).toContain("Its thumbnail is the only real one: the other videos have drawings. It catches the eye more than it would in a real video app, so the share who opened it is likely too high.");
    for (const type of ["appListing", "youtube"] as const) expect(E.KINDS[type]!.caveat).toMatch(/catches the eye more than it would in a real \S+ (?:store|app), and the share who opened it is likely too high\.$/);
    // Whether it was on someone's screen isn't known for everyone, so nobody is said to have passed over it.
    expect(seen(E.moreFigures(run(app, [visit(["/"])])))).not.toContain("Passed over it");
    expect(seen(E.moreFigures(run(app, [visit(["/"], 0, {}, { onScreen: true })])))).toContain("Nobody opened it. That is the finding.");
    expect(E.signals(f)).toMatchObject({ clicked: 1, acted: 1 });
    expect([E.shelfSummary(run(undefined, [visit(["/item/own"])])), E.moreFigures(run(undefined, [visit(["/item/own"])]))]).toEqual([null, ""]);
  });

  it("is told to the writer in one line", () => {
    const line = (s: E.Subject, paths: string[], over: Partial<E.Visit> = {}) => { const v = visit(paths, 0, {}, over), { setup } = run(s, [v]); return [E.moreLine(setup, v), E.boardPlace(setup, v.persona.id)] as const; };
    const [got, at] = line(app, ["/", "/", "/", "/item/own", "/item/own/shot/1", "/item/own/shot/2", "/item/own/get"]);
    expect(got).toBe(`  in the store: saw it at place ${at} of 8, opened it at step 2, looked at 2 pictures, pressed Get`);
    expect(line(film, ["/", "/item/own", "/item/own/watch"])[0]).toBe(`  in the video app: saw it at place ${at} of 8, opened it at step 0, kept watching, never turned the sound on`);
    expect(line(app, ["/"], { onScreen: false })[0]).toBe(`  in the store: it was at place ${at} of 8, left before it was on their screen`);
    expect(line(app, ["/", "/item/4"])[0]).toBe(`  in the store: it was at place ${at} of 8, didn't open it, opened 1 other app`);
  });

  it("only people who noticed it judge it, and opening it is noticing it", () => {
    const missed = (i: number) => visit(["/"], i, { noticed: false }), r = run(app, [visit(["/", "/item/own"], 0, { noticed: false }), missed(1), missed(2)]);
    expect(E.judged(r).map((v) => v.id)).toEqual(["V01"]);
    expect(E.noGrade(r)).toBe("No grade: most people never opened it.");
    expect(E.unnoticed(r)).toMatchObject({ missed: 2, of: 3, headline: "Most people never opened it.", advice: "Say what the app does in its name or subtitle, then test again." });
    expect(E.unnoticed(r)!.summary).toContain("2 of 3 shoppers didn’t notice your app.");
    expect(E.noGrade(run(app, [visit(["/"], 0), visit(["/"], 1)]))).toBe("No grade: too few shoppers noticed the app.");
    expect(E.unnoticed(run(film, [missed(0)]))!.advice).toMatch(/title/);
  });
});

describe("an AI answer", () => {
  const ask = subject("aiAnswer", { title: "Acme", fields: { category: "payroll", rivals: "Bolting\nCraneway" } });
  const asked = (answer: string, over: Partial<E.Asked> = {}): E.Asked => ({ question: "Which payroll tool?", answer, sources: [], searches: 0, at: "2026-12-22T10:00:00Z", model: "assistant-1", ...over });
  const three = run(ask, [0, 1, 2].map((i) => visit(["/"], i, { intent: "maybe_later" })), { answers: { V01: asked("<b>Acme</b> is good, then Bolting", { searches: 2 }), V02: asked("Bolting first. Acme second.", { at: "2026-12-21T10:00:00Z", question: "<i>Cheap?</i>" }), V03: asked("Nothing to say") } });
  it("counts who was named, first and at all", () => {
    expect(E.answerSummary(three)).toMatchObject({ asked: 3, named: 2, first: 1, searched: 1, rivals: [{ name: "Bolting", answers: 2, first: 1 }, { name: "Craneway", answers: 0, first: 0 }], at: "2026-12-21T10:00:00Z", model: "assistant-1" });
    expect(E.answerSummary(three)!.people.map((p) => [p.persona.id, p.named, p.intent])).toEqual([["p0", true, "maybe_later"], ["p1", true, "maybe_later"], ["p2", false, "maybe_later"]]);
    const html = E.moreFigures(three), words = seen(html);
    for (const w of ["What the assistant said", "Named Acme 2 of 3", "Named it first 1 of 3", "Named Bolting 2 of 3", "Searched the web 1 of 3", "assistant-1", "December 21, 2026", E.KINDS.aiAnswer!.caveat!]) expect(words).toContain(w);
    expect(html).toContain("&lt;i&gt;Cheap?&lt;/i&gt;");
    expect(html).not.toMatch(/<i>Cheap|<b>Acme/);
    expect(seen(E.morePart(three, undefined, "an AI assistant")!.body)).not.toContain("assistant-1");
  });
  it("says so when it was never named, and when the name is an everyday word", () => {
    const none = run(ask, three.visits.map((v) => ({ ...v, interview: { ...v.interview!, noticed: false } })), { answers: { V01: asked("a"), V02: asked("b"), V03: asked("c") } });
    expect(seen(E.moreFigures(none))).toContain("The assistant never named it. That is the finding.");
    expect([E.noGrade(none), E.unnoticed(none)!.headline]).toEqual(["No grade: the assistant didn’t name it.", "The assistant didn’t name it."]);
    const some = { ...none, answers: { V01: asked("Acme"), V02: asked("b"), V03: asked("c") } };
    expect([E.noGrade(some), E.unnoticed(some)!.headline]).toEqual(["No grade: the assistant named it in 1 of 3 answers.", "The assistant named it in 1 of 3 answers."]);
    const box = run({ ...ask, title: "Square" }, three.visits, { answers: { V01: asked("Square is fine") } });
    expect(seen(E.moreFigures(box))).toContain("“Square” is also an everyday word");
    expect(seen(E.moreFigures(three))).not.toContain("everyday word");
    expect([E.answerSummary(run(ask, three.visits)), E.moreFigures(run(ask, three.visits))]).toEqual([null, ""]);
  });
  it("is graded and counted by what the answers say, whatever people think they noticed", () => {
    const six = [0, 1, 2, 3, 4, 5].map((i) => visit(["/"], i, { noticed: true, intent: "act_now" })), given = (n: number) => run(ask, six, { answers: Object.fromEntries(six.map((v, i) => [v.id, asked(i < n ? "Acme" : "Bolting")])) });
    expect([E.judged(given(0)).length, E.noGrade(given(0)), E.scorecard(given(0)), E.signals(given(0)).acted]).toEqual([0, "No grade: the assistant didn’t name it.", null, 0]);
    expect([E.judged(given(4)).length, E.noGrade(given(4)), E.signals(given(4))]).toEqual([4, null, expect.objectContaining({ people: 6, acted: 4 })]);
    // Being named isn't being noticed.
    const half = given(6); half.visits[0]!.interview!.noticed = false;
    expect([E.judged(half).length, E.noticedAd(half.visits[0]!, half), E.noticedAd(given(0).visits[0]!, given(0))]).toEqual([5, false, false]);
    expect(E.unnoticed(given(0))!.summary).not.toContain("didn’t notice");
    expect(seen(E.moreFigures(given(0)))).not.toContain("Would they look it up?");
    expect(seen(E.moreFigures(given(1))).match(/Would they look it up\?/g)).toHaveLength(1);
    const quick = given(4); quick.analysis = { findings: [], strengths: [], understood: [] } as unknown as E.Analysis;
    expect(seen(E.quickFigures(quick)).match(/The answer didn’t name it/g)).toHaveLength(2);
    // The one who read its name and missed it.
    expect(seen(E.quickFigures(quick)).match(/Didn’t notice/g)).toHaveLength(1);
    const five = given(6); five.visits[5]!.interview = undefined;
    expect(seen(E.moreFigures(five))).toContain("6 questions, 6 answers. 5 people finished.");
  });
  it("says who was left out, why, and what they asked", () => {
    const why = "The assistant was asked twice and declined to answer.", lost = run(ask, three.visits.map((v, i) => (i ? v : { ...v, situation: "Which <b>one</b>?", status: { failed: { _0: why } }, interview: undefined })), { answers: { V02: three.answers!.V02!, V03: three.answers!.V03! } });
    const html = E.moreFigures(lost), words = seen(html);
    expect(words).toContain("3 questions, 2 answers.");
    expect(words).toContain("1 person was left out, because the assistant gave them no answer. They aren’t counted above.");
    expect(html).toContain(`“Which &lt;b&gt;one&lt;/b&gt;?”<br>${why}`);
    expect(words).toContain("Named Acme 1 of 2");
    expect(seen(E.moreFigures(three))).not.toContain("left out");
    // Someone whose visit failed later had an answer.
    expect(E.answerSummary(run(ask, three.visits.map((v) => ({ ...v, status: { failed: { _0: "x" } } })), { answers: three.answers }))!.leftOut).toEqual([]);
  });
  it("is told to the writer in one line", () => {
    expect([E.moreLine(three.setup, three.visits[0]!, three), E.moreLine(three.setup, three.visits[2]!, three), E.moreLine(three.setup, three.visits[0]!)]).toEqual(["  asked: “Which payroll tool?” · the answer named it: yes", "  asked: “Which payroll tool?” · the answer named it: no", null]);
  });
});

it("a change of voice is placed at the piece it is in", () => {
  const voice = subject("brandVoice", { text: "=== Home ===\nWe make bread. We are glad you came.\n=== Home delivery ===\nCustomers must adhere to the “terms” herein.\n=== Jobs ===\nNothing" });
  const r = run(voice, [visit(["/"], 0, { could_do: ["home delivery"], worst: "“Customers must adhere  to the \"terms\" herein”" }), visit(["/"], 1, { could_do: ["The Home Delivery page", "None"], worst: "Nothing" }), visit(["/"], 2, { could_do: ["Home"], worst: "<b>made up</b> words that are nowhere" })]);
  expect(E.voiceSummary(r)!.pieces.map((p) => [p.title, p.flagged, p.quotes.map((q) => q.persona.id)])).toEqual([["Home", 1, []], ["Home delivery", 2, ["p0"]], ["Jobs", 0, []]]);
  const html = seen(E.moreFigures(r));
  for (const w of ["Where the voice changed", "Home delivery 2 of 3", "Customers must adhere"]) expect(html).toContain(w);
  // Words found in no piece are shown as this person's, and never under a piece.
  expect(html.indexOf("made up")).toBeGreaterThan(html.indexOf("What they said that fits no piece"));
  expect(E.moreLine(r.setup, r.visits[0]!)).toBeNull();
});

describe("a change of voice that no piece's title names", () => {
  const voice = subject("brandVoice", { text: "=== Home page ===\nWe make bread.\n=== Careers page ===\nCome and bake with us.\n=== Pricing email ===\nBread costs money.\n=== Pricing FAQ ===\nIt does." });
  const of = (...all: [could_do: string[], worst?: string][]) => run(voice, all.map(([could_do, worst = "Nothing"], i) => visit(["/"], i, { could_do, worst })));
  const flagged = (...items: string[]) => E.voiceSummary(of([items]))!.pieces.filter((p) => p.flagged).map((p) => p.title);
  const FINDING = "Nobody heard a change of voice. That is the finding.";
  it("is matched by the word only that piece has", () => {
    expect(["The careers one", "career page", "the Careers page, it was stiff", "The FAQ"].map((x) => flagged(x))).toEqual([["Careers page"], ["Careers page"], ["Careers page"], ["Pricing FAQ"]]);
  });
  it("is never credited to a piece when it is unclear", () => {
    for (const x of ["the second piece", "the pricing one", "The page", "not the careers one", "Everything except the Careers page", "Careers or home", "Someone who cares about careers in baking wrote it"]) expect([x, flagged(x)]).toEqual([x, []]);
    expect(E.voiceSummary(run(subject("brandVoice", { text: "=== Email ===\na\n=== Email ===\nb" }), [visit(["/"], 0, { could_do: ["Email"] })]))!.pieces.map((p) => p.flagged)).toEqual([0, 0]);
  });
  it("is said to be heard, with the person's words", () => {
    const r = of([["the second piece"], "It went <b>cold</b>"], [["Careers page"]], [["None"], "Nothing stood out"]), s = E.voiceSummary(r)!, html = E.moreFigures(r);
    expect([s.heard, s.unplaced, s.words.map((w) => [w.persona.id, w.text])]).toEqual([2, 1, [["p0", "the second piece"], ["p0", "It went <b>cold</b>"]]]);
    expect(seen(html)).toContain("Heard a change, but not in a piece we could place 1 of 3");
    expect(html).toContain("“It went &lt;b&gt;cold&lt;/b&gt;”");
    expect(seen(E.moreFigures(of([["the second piece"]])))).not.toContain(FINDING);
    expect(seen(E.moreFigures(of([[], "a sentence nobody wrote"])))).not.toContain(FINDING);
  });
  it("wasn't heard by someone who says so in a sentence", () => {
    for (const x of ["No, they all sounded the same", "I didn't notice any difference", "I didn’t hear a change in tone.", "No sentence stood out", "No sentence stood out to me.", "No, nothing"]) {
      expect([x, E.voiceSummary(of([[x], x]))!.heard]).toEqual([x, 0]);
    }
    // These start the same way and did hear something.
    for (const x of ["I didn't notice any difference until the careers one", "No sentence stood out except the last", "No, the second piece was colder", "I didn't notice any warmth", "No sentence sounded friendly"]) expect([x, E.voiceSummary(of([[x]]))!.heard]).toEqual([x, 1]);
  });
  it("isn't held against the one piece that sounded right", () => {
    for (const x of ["Only Home page sounded normal", "The Home page was the only one that sounded right", "Only the Careers page sounded like you"]) expect([x, flagged(x), E.voiceSummary(of([[x]]))!.unplaced]).toEqual([x, [], 1]);
    for (const x of ["Only Home page sounded off", "Only the Home page didn't sound normal", "The Home page was the only one that did not sound right"]) expect([x, flagged(x)]).toEqual([x, ["Home page"]]);
    // What is said of the others afterwards is no praise of the piece it names.
    for (const x of ["Only the Home page sounded off, the rest sounded normal", "The only one out of place was the Home page, the others were fine", "Only Home page sounded like a lawyer, all the others like the company", "Only the Home page was odd and the others were fine", "Only the Home page sounded cold; everything else sounded human", "Only the Home page felt stiff while the rest was natural"]) expect([x, flagged(x)]).toEqual([x, ["Home page"]]);
    expect(flagged("Only the Home page sounded normal, the rest were off")).toEqual([]);
    // A title can hold a comma or an “and” of its own.
    const legal = run(subject("brandVoice", { text: "=== Terms, and all the rest ===\nOne.\n=== Home page ===\nTwo." }), [visit(["/"], 0, { could_do: ["Only Terms, and all the rest sounded normal"], worst: "" })]);
    expect(E.voiceSummary(legal)!.pieces.map((p) => [p.title, p.flagged])).toEqual([["Terms, and all the rest", 0], ["Home page", 0]]);
  });
  it("wasn't heard only when everyone says so", () => {
    const r = of([[], ""], [["None"], "Nothing stood out"], [["none of them"], "None."], [["They all sounded alike"], "n/a"], [[" "], "-"], [["No one piece stood out"], "No difference"]);
    expect([E.voiceSummary(r)!.heard, E.voiceSummary(r)!.words]).toEqual([0, []]);
    expect(seen(E.moreFigures(r))).toContain(FINDING);
    expect(seen(E.moreFigures(r))).not.toContain("could place");
    expect(E.voiceSummary(of([["None except the second"]]))!.heard).toBe(1);
  });
});

describe("people whose patience runs out in a sequence", () => {
  const r = run(five, [visit(["/", "/email", "/d/2/"], 0, {}, { leaveReason: "ran_out_of_patience" }), visit(["/", "/d/2/", "/d/3/"], 1), visit(["/"], 2, {}, { leaveReason: "time_up" }), visit(["/", "/d/2/", "/d/3/"], 3, {}, { leaveReason: "ran_out_of_patience" }), visit(quits, 4, {}, { leaveReason: "ran_out_of_patience" })]);
  it("stopped opening, which is neither leaving the list nor a lack of steps", () => {
    expect(E.seriesSummary(r)).toMatchObject({ stillThere: 2, stoppedOpening: 1, cutShort: 1 });
    const words = seen(E.moreFigures(r));
    expect(words).toContain("Still on the list at the end 2 of 5 Stopped opening, out of patience 1 of 5");
    expect(words).toContain("The study’s step limit ended 1 visit before the last email. That isn’t giving up, and they didn’t unsubscribe.");
    expect(seen(E.moreFigures(run(five, [r.visits[0]!])))).not.toContain("step limit");
  });
  it("are told to the writer as that", () => {
    expect(E.moreLine(r.setup, r.visits[0]!)).toBe("  in the inbox: opened email 1, ran out of patience on the day of email 2 of 3 and stopped opening the rest");
    expect(E.moreLine(r.setup, r.visits[3]!)).toBe("  in the inbox: opened no email");
  });
});

describe("two versions", () => {
  const cards = (type: "sequence" | "productEmail", all: At[][]) => run(subject(type, { fields: { gaps: "0,2,5" } }), all.map((p, i) => visit(p, i)));
  it("of a sequence are decided by the first email, as the signals are", () => {
    const late: At[] = ["/", "/d/2/", "/d/3/", "/d/3/email"], a = cards("sequence", [late, late, late, late, late]), b = cards("sequence", [["/", "/email"], ["/", "/email"], ["/"], ["/"], ["/"]]);
    expect([E.signals(a).opened, E.signals(b).opened]).toEqual([0, 2]);
    expect(E.versionsVerdict([a, b])).toMatchObject({ side: 1, by: "opens" });
    expect(E.inboxVersus([a, b])!.sides.map((s) => s.opened)).toEqual([0, 2]);
    const words = seen(E.versusHtml(a, b, "versions"));
    expect(words).toContain("Opened the first email: ");
    expect(words).not.toContain("Opened the email: ");
  });
  it("of a product email go by who opened it", () => {
    const a = cards("productEmail", [["/", "/email"], ["/", "/email"], ["/", "/email"]]), b = cards("productEmail", [["/"], ["/"], ["/"]]);
    expect([E.signals(a).opened, E.signals(b).opened]).toEqual([3, 0]);
    expect(E.versionsVerdict([a, b])).toMatchObject({ side: 0, by: "opens" });
    expect(seen(E.versusHtml(a, b, "versions"))).toContain("Opened the email: ");
  });
  it("count what a kind has, and no final button where there is none", () => {
    const app = (n: number) => run(subject("appListing"), [visit(n ? ["/", "/item/own", "/item/own/get"] : ["/"])]), ask = run(subject("aiAnswer"), [visit(["/"])]);
    expect(seen(E.versusHtml(app(1), app(0), "versions"))).toContain("Pressed Get");
    for (const pair of [[app(1), app(0)], [ask, ask]] as const) expect(seen(E.versusHtml(pair[0], pair[1], "versions"))).not.toMatch(/final button/i);
    for (const r of [app(1), ask, run(subject("youtube"), [visit(["/"])]), run(subject("support"), [visit(["/"])]), run(subject("brandVoice"), [visit(["/"])])]) expect(seen(E.figures(r))).not.toContain("pressed a final button, such as Sign up");
  });
});

it("other emails and links of different days are different ones", () => {
  expect(E.inboxActs(visit(["/", "/other/1", "/d/2/", "/d/2/other/1", "/email/link/1", "/d/2/email/link/1"]))).toMatchObject({ others: 2, clicks: 2 });
});

it("a reply is judged by the people who got it, and not by two of them", () => {
  const help = subject("support", { text: E.exchangesText([{ asked: "Where is it?", reply: "On its way." }, { asked: "Refund?", reply: "No." }]) });
  const said = (i: number, task_outcome: E.Interview["task_outcome"], trust: number) => visit(["/"], i, { task_outcome, trust, worst: i ? "Nothing stood out" : "<u>cold</u>" });
  const r = run(help, [said(0, "completed", 5), said(1, "gave_up", 1), said(2, "partly", 3), said(3, "gave_up", 1), said(4, "gave_up", 4)]), s = E.supportSummary(r)!;
  expect(s.exchanges.map(({ n, readers, solved, partly, not, tone }) => [n, readers, solved, partly, not, tone])).toEqual([[1, 3, 1, 1, 1, 4], [2, 2, 0, 0, 2, null]]);
  expect(s.exchanges[0]!.worries.map((w) => w.text)).toEqual(["<u>cold</u>"]);
  const html = E.moreFigures(r);
  expect(seen(html)).toContain("Reply by reply");
  expect(seen(html)).toContain("Too few read it to say");
  expect(html).toContain("&lt;u&gt;cold");
  expect(r.visits.map((v) => E.moreLine(r.setup, v))).toEqual([1, 2, 1, 2, 1].map((n) => `  read reply ${n} of 2`));
});

it("the report says how the new types were played and what was checked", () => {
  const says = (type: E.Subject["type"]) => { const r = run(subject(type), [visit(["/"])]); return `${E.howPlayed(r, "climbOS")} ${E.checkedWhat(r)}`; };
  for (const type of ["appListing", "youtube", "aiAnswer", "brandVoice", "support"] as const) { expect(says(type)).not.toMatch(/screens|set of pieces|uploaded|null|undefined|layout/); expect(says(type)).toContain("ran in Safari’s engine"); }
  expect(says("appListing")).toContain("nothing was installed");
});

it("names the pages the new scenes make up", () => {
  const page = (type: E.Subject["type"], path: string) => E.scenePage(run(subject(type), []).setup, host + path);
  expect([page("sequence", "/email"), page("sequence", "/d/3/"), page("sequence", "/d/3/email/link/1"), page("sequence", "/d/3/earlier/1")]).toEqual(["Email 1: The email", "Email 3: The inbox", "Email 3: Opened a link in it", "An earlier email"]);
  expect([page("appListing", "/"), page("appListing", "/item/own"), page("appListing", "/item/own/shot/2"), page("appListing", "/item/own/get"), page("appListing", "/item/3")]).toEqual(["The results", "The app", "Picture 2", "Pressed Get", "Another app"]);
  expect([page("youtube", "/"), page("youtube", "/item/own/watch"), page("youtube", "/item/own/watch/sound"), page("youtube", "/item/3")]).toEqual(["The suggestions", "Kept watching", "Turned the sound on", "Another video"]);
});

describe("the export", () => {
  const brand = { company: "Agency", color: "#112233", website: "", footer: "" }, words = (r: E.Run, o: E.ReportOptions = {}) => seen(E.reportHtml(r, o).replace(/<style>.*?<\/style>/s, ""));
  const plain = (r: E.Run): E.Run => ({ ...r, audit: { ...base.audit!, checks: [] }, analysis: { ...base.analysis!, findings: [], strengths: [], unsure: [] } });
  const four = [0, 1, 2, 3], ask = subject("aiAnswer", { title: "Acme", fields: { category: "payroll" } });
  const answered = plain(run(ask, four.map((i) => visit(["/"], i)), { answers: Object.fromEntries(four.map((i) => [`V0${i + 1}`, { question: "Which one?", answer: "Acme", sources: [], searches: 0, at: "2026-12-22T10:00:00Z", model: "claude-test-1" }])) }));
  it("has the part of each kind once, with what it can't tell", () => {
    const html = words(plain(run(five, four.map((i) => visit(quits, i)))));
    expect(html).toContain("Email by email");
    expect(html).toContain(E.KINDS.sequence!.caveat!);
    expect(E.reportHtml(plain(run(five, [visit(quits)]))).match(/<h2>Email by email<\/h2>/g)).toHaveLength(1);
    expect(E.reportHtml(plain(run(five, [visit(quits)])), { parts: ["findings"] })).not.toContain("<h2>Email by email</h2>");
  });
  it("names the assistant in climbOS's own report, and in a branded one neither it nor climbOS", () => {
    expect(words(answered)).toContain("The answers came from claude-test-1.");
    for (const pdf of [false, true]) {
      const html = E.reportHtml(answered, { brand, pdf });
      expect(html).toContain("The answers came from an AI assistant.");
      expect(html).not.toMatch(/claude|climbos/i);
    }
  });
  it("says that a support text's personal details were taken out, when they were", () => {
    const help = (asked: string) => plain(run(subject("support", { text: E.exchangesText([{ asked, reply: "On its way." }]) }), four.map((i) => visit(["/"], i))));
    expect(words(help("Where is [number]?"))).toContain(E.SCRUBBED);
    expect(words(help("Where is it?"))).not.toContain(E.SCRUBBED);
  });
  const text = (html: string) => seen(html.replace(/<style>.*?<\/style>/s, "")), times = (html: string, w: string) => html.split(w).length - 1;
  it("says once that a shelf's open share is likely too high, whether or not the part is there", () => {
    for (const type of ["appListing", "youtube"] as const) for (const opened of [true, false]) {
      const r = plain(run(subject(type), four.map((i) => visit(opened ? ["/", "/item/own"] : ["/"], i))));
      for (const o of [{}, { brand }, { pdf: true }, { parts: ["findings"] }] as E.ReportOptions[]) expect([type, opened, o, times(text(E.reportHtml(r, o)), "likely too high")]).toEqual([type, opened, o, 1]);
      expect(text(E.reportHtml(r))).toContain("They don’t predict");
    }
  });
  it("holds the assistant's answers, cut, escaped and with nothing to follow", () => {
    const long = `<script>x</script> **Acme** https://evil.example ${"👩‍👩‍👧".repeat(E.ANSWER_SHOWN)}THE END`;
    const r: E.Run = { ...answered, answers: { ...answered.answers, V01: { ...answered.answers!.V01!, answer: long, sources: [{ host: "a.example", title: "<b>Best</b> tools" }, { host: "b.example", title: "" }] }, V02: { ...answered.answers!.V02!, answer: "Short words." } } };
    for (const o of [{}, { brand }, { pdf: true }] as E.ReportOptions[]) {
      const html = E.reportHtml(r, o), words = text(html);
      expect(times(words, "The assistant’s words")).toBe(4);
      expect(words).toContain("Short words.");
      expect(times(words, "The answer goes on. This is its start.")).toBe(1);
      expect(words).toContain("Sources: &lt;b&gt;Best&lt;/b&gt; tools (a.example), b.example");
      expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
      expect(html).not.toMatch(/<script|THE END|href="?https?:/);
      expect(html.match(/<div class=rf-answer[^>]*>(&lt;script.*?)<\/div>/s)![1]!).not.toContain("�");
      // Paper has nothing to open.
      expect(html.includes("<summary>Read the answer</summary>")).toBe(!o.pdf);
    }
  });
  it("lets long words break and long figures stand on their own line, in these kinds only", () => {
    expect(E.reportHtml(plain(run(five, [visit(quits)])))).toContain(E.moreCss);
    expect(E.reportHtml(base)).not.toContain("rf-acts");
  });
  it("of a translated website says who read it, and so does the overview", () => {
    const as = (language: string, r = base): E.Run => ({ ...r, setup: { ...r.setup, translated: { language } } }), n = E.completed(base).length, line = `Read by ${n} people whose first language is German.`;
    for (const html of [E.reportHtml(as("de")), E.reportHtml(as("de"), { pdf: true, brand }), E.reportHtml(as("de"), { parts: ["findings"] }), E.overview(as("de"))]) { expect(times(text(html), line)).toBe(1); expect(html.indexOf(line)).toBeLessThan(html.indexOf("</header>") + 200); }
    expect(E.translatedLine(as("zh", run(undefined, [visit(["/"])])))).toBe("Read by 1 person whose first language is Chinese.");
    expect([E.translatedLine(base), E.translatedLine(as("xx")), E.translatedLine({ ...as("de"), visits: [] })]).toEqual([null, null, null]);
  });
  it("leaves a website's as it was", () => expect(E.morePart(base)).toBeNull());
});
