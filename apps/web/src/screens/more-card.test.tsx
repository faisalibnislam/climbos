// The overview card of an email sequence, a store or video shelf, an AI answer, a set of pieces and support replies, and the line of a translated website.
import { describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { completed, exchangesText, moreFigures, morePart, voiceChecks, type Asked, type Run, type Subject, type Visit } from "@climbos/engine";
import { InboxCard } from "./inbox-card";
import { MoreCard, TranslatedLine } from "./more-card";
import { Parts } from "./report";

vi.mock("server-only", () => ({}));
const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const host = "https://scene.climbos.invalid", one = completed(example.run)[0]!, NAMES = ["Ana Reyes", "Ben Okoro", "Cleo Hart", "Dev Rao"];
type At = string | [path: string, title: string];
type Said = Partial<NonNullable<Visit["interview"]>>;
const subject = (type: Subject["type"], over: Partial<Subject> = {}): Subject => ({ type, title: "Larkfield", files: [], fields: {}, ...over });
/** The examples run as another test, one finished person for each list of pages. */
const run = (s: Subject | undefined, paths: At[][], said: (i: number) => Said = () => ({}), over: Partial<Visit> = {}, more: Partial<Run> = {}): Run => {
  const visits = paths.map((path, i): Visit => ({
    ...one, id: `V0${i + 1}`, leaveReason: "satisfied", onScreen: undefined, ...over, persona: { ...one.persona, id: `p${i}`, name: NAMES[i % 4]! }, interview: { ...one.interview!, noticed: true, worst: "Nothing", could_do: [], ...said(i) },
    steps: path.map((p, index) => { const [at, pageTitle = ""] = typeof p === "string" ? [p] : p; return { ...one.steps[0]!, index, url: host + at, pageTitle, stoppedAt: undefined, nothingHappened: false }; }),
  }));
  return { ...example.run, confirm: undefined, audit: { ...example.run.audit!, checks: [] }, setup: { ...example.run.setup, subject: s, personas: visits.map((v) => v.persona) }, visits, ...more };
};
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ").replace(/ ([,.:])/g, "$1").trim();
const html = (r: Run) => renderToStaticMarkup(<MoreCard run={r} open={() => {}} />), said = (r: Run) => text(html(r));
const four = <T,>(x: T): T[] => [x, x, x, x];

const gaps = { fields: { gaps: "0,2,5" } }, stays: At[] = ["/", ["/email", "Welcome aboard"], "/d/2/", "/d/3/"], quits: At[] = ["/", ["/email", "Welcome aboard"], "/d/2/", ["/d/2/email", "Email 2 of 3: Three tips"], "/d/2/email/unsubscribe/1"];
const sequence = run(subject("sequence", gaps), [stays, quits, stays, ["/", "/d/2/", "/d/3/"]]);
const shelf = (type: "appListing" | "youtube", fields = {}) => run(subject(type, { fields }), [["/", "/item/own", type === "youtube" ? "/item/own/watch" : "/item/own/get"], ["/", "/item/own"], ["/", "/item/3"], ["/"]], () => ({}), { onScreen: true });
const asked = (answer: string, over: Partial<Asked> = {}): Asked => ({ question: "Which payroll tool?", answer, sources: [], searches: 0, at: "2026-12-22T10:00:00Z", model: "claude-test-1", ...over });
const ask = subject("aiAnswer", { title: "Acme", fields: { category: "payroll", rivals: "Bolting\nCraneway" } });
const answers = (...all: string[]) => run(ask, all.map(() => ["/"]), () => ({ intent: "maybe_later" }), {}, { answers: Object.fromEntries(all.map((a, i) => [`V0${i + 1}`, asked(a, i ? {} : { searches: 1, sources: [{ host: "reviews.example", title: "Payroll <b>tools</b>" }] })])) });
const answer = answers("<i>x</i> Acme, then Bolting. See https://evil.example/a", "Bolting, then Acme", "Bolting", "Acme");
const pieces = subject("brandVoice", { text: "=== Home ===\nWe bake bread and we are glad you came.\n=== Terms ===\nCustomers must utilize the counter herein.", fields: { never: "utilize" } });
const voice = run(pieces, four(["/"]), (i) => (i < 2 ? { could_do: ["Terms"], worst: "Customers must utilize the counter herein." } : { could_do: ["None"] }));
const talks = [{ asked: "Where is order [number]?", reply: "Hi [name], it left today." }, { asked: "Can I have a <u>refund</u>?", reply: "No." }];
const support = run(subject("support", { text: exchangesText([talks[0]!]) }), four(["/"]), (i) => ({ task_outcome: i ? "partly" : "completed", trust: 4, worst: i ? "Nothing" : "It never says <u>when</u>" }));
const every: [string, Run][] = [["sequence", sequence], ["appListing", shelf("appListing")], ["youtube", shelf("youtube")], ["aiAnswer", answer], ["brandVoice", voice], ["support", support]];

type El = { type?: unknown; props?: Record<string, unknown> };
/** Every element of a drawn tree, with the parts of its own components drawn out. */
function parts(node: unknown, own: (type: unknown) => boolean = (t) => typeof t === "function" && t.name !== "Badge"): El[] {
  if (Array.isArray(node)) return node.flatMap((n) => parts(n, own));
  const el = node as El | null;
  if (!el?.props) return [];
  return [el, ...parts(own(el.type) ? (el.type as (p: unknown) => unknown)(el.props) : el.props.children, own)];
}

describe("a sequence", () => {
  test("has a row for each email", () => {
    const s = said(sequence);
    for (const line of ["Email by email", "Shown to 4 readers. Each day brought the next email.", "Email 1: Welcome aboard 4 of 4 were shown it, 3 opened it, 0 left the list here", "Email 2: Three tips 4 of 4 were shown it, 1 opened it, 1 left the list here", "Still on the list at the end 3 of 4"]) expect(s).toContain(line);
  });
  test("a row where someone left the list opens the replay on that day", () => {
    const went: [string, number][] = [], buttons = parts(<MoreCard run={sequence} open={(v, n) => went.push([v, n])} />).filter((x) => x.type === "button");
    expect(buttons).toHaveLength(1);
    (buttons[0]!.props!.onClick as () => void)();
    expect(went[0]![0]).toBe("V02");
    expect(sequence.visits[1]!.steps[went[0]![1]]!.url).toMatch(/\/d\/2\//);
    expect(renderToStaticMarkup(<MoreCard run={sequence} />)).not.toContain("<button");
  });
  test("nobody opening the first email is the finding", () => {
    expect(said(run(subject("sequence", gaps), four(["/", "/d/2/", "/d/3/"])))).toContain("Nobody opened the first email. That is the finding.");
    expect(said(sequence)).not.toContain("That is the finding");
  });
  test("says who ran out of patience and who the step limit stopped", () => {
    expect(said(run(subject("sequence", gaps), [["/"], ["/"]], () => ({}), { leaveReason: "ran_out_of_patience" }))).toContain("Stopped opening, out of patience 2 of 2");
    expect(said(run(subject("sequence", gaps), [["/"]], () => ({}), { leaveReason: "time_up" }))).toContain("The study’s step limit ended 1 visit before the last email. That isn’t giving up, and they didn’t unsubscribe.");
  });
});

describe("a shelf", () => {
  test("has its counts, and says under the open share that it is likely too high", () => {
    expect(said(shelf("appListing"))).toContain("Opened it Likely too high: its icon is the only real one, among drawings. 2 of 4 Passed over it 2 of 4 Pressed Get 1 of 4 Opened others 1 of 4");
    expect(said(shelf("youtube"))).toContain("Opened it Likely too high: its thumbnail is the only real one, among drawings. 2 of 4");
    expect(said(shelf("youtube"))).toContain("Kept watching 1 of 4");
    expect(said(shelf("appListing"))).toContain("Its place varied from person to person.");
  });
  test("says when the others were the built-in ones", () => {
    const line = "The others were climbOS’s plain built-in ones.";
    expect([said(shelf("appListing", { shelfBy: "bank" })).includes(line), said(shelf("appListing", { shelfBy: "written" })).includes(line), said(shelf("appListing")).includes(line)]).toEqual([true, false, false]);
  });
  test("nobody opening it is the finding, with no share to call too high", () => {
    const s = said(run(subject("appListing"), four(["/"]), () => ({}), { onScreen: true }));
    expect(s).toContain("Nobody opened it. That is the finding.");
    expect(s).not.toContain("too high");
  });
});

describe("an AI answer", () => {
  test("has the counts, the rivals, and each question with its answer", () => {
    const s = said(answer);
    for (const line of ["What the assistant said", "Named Acme 3 of 4", "Named it first 2 of 4", "Named Bolting 3 of 4, first in 2", "Named Craneway 0 of 4, first in 0", "Searched the web 1 of 4", "“Which payroll tool?”", "The answer named it. Would they look it up? Maybe later", "The answer didn’t name it", "Read the answer", "Sources: Payroll <b>tools</b> (reviews.example)", "December 22, 2026", "One assistant, one day. Other assistants may answer differently."]) expect(s).toContain(line);
  });
  test("shows an answer as text, with nothing in it to follow", () => {
    expect(html(answer)).toContain("&lt;i&gt;x&lt;/i&gt;");
    expect(html(answer)).not.toMatch(/<a\b|href=|<i>x/);
  });
  test("never being named is the finding, and one day is still one day", () => {
    const s = said(answers("Bolting", "Bolting", "Craneway", "a"));
    expect(s).toContain("The assistant never named it. That is the finding.");
    expect(s).toContain("One assistant, one day.");
  });
  test("says how many people got no answer, and shows what they asked", () => {
    const lost = { ...answer, visits: answer.visits.map((v, i): Visit => (i ? v : { ...v, situation: "Which is <b>best</b>?", status: { failed: { _0: "The assistant declined." } } as Visit["status"], interview: undefined })), answers: { V02: asked("Acme"), V03: asked("Acme"), V04: asked("Acme") } };
    expect(said(lost)).toContain("1 of 4 people got no answer. They aren’t counted here.");
    expect(said(lost)).toContain("“Which is <b>best</b>?” The assistant declined.");
    expect(said(lost)).toContain("Named Acme 3 of 3");
    expect(said(answer)).not.toContain("got no answer");
  });
});

describe("pieces of writing", () => {
  const checked = { ...voice, audit: { ...voice.audit!, checks: voiceChecks(pieces) } };
  test("have a row each, the readers’ sentences, and the banned words that were found", () => {
    const s = said(checked);
    for (const line of ["Where the voice changed", "Home 0 of 4", "Terms 2 of 4", "“Customers must utilize the counter herein.”", "Words you never use", "Found “utilize” in “Terms”."]) expect(s).toContain(line);
    expect(s.indexOf("Words you never use")).toBeGreaterThan(s.indexOf("“Customers must"));
  });
  test("say nothing of banned words when none were found or given", () => {
    const clean = { ...pieces, fields: { never: "synergy" } };
    for (const checks of [voiceChecks(clean), voiceChecks({ ...pieces, fields: {} })]) expect(said({ ...voice, audit: { ...voice.audit!, checks } })).not.toContain("Words you never use");
  });
  test("nobody hearing a change is the finding", () => expect(said(run(pieces, four(["/"])))).toContain("Nobody heard a change of voice. That is the finding."));
});

describe("support replies", () => {
  const r = support;
  test("have their figures, and the words as they were tested", () => {
    const s = said(r);
    for (const line of ["Reply by reply", "Reply 1", "Solved their problem 1 of 4", "Solved part of it 3 of 4", "Didn’t solve it 0 of 4", "Trust in who wrote it: 4 of 5.", "“It never says <u>when</u>”", "Where is order [number]?", "Hi [name], it left today."]) expect(s).toContain(line);
  });
  test("say once that personal details were taken out, and only when they were", () => {
    const line = "Personal details were taken out before the test. Marks such as [name] stand for them.";
    expect(said(r).split(line)).toHaveLength(2);
    expect(said(run(subject("support", { text: exchangesText([talks[1]!]) }), four(["/"])))).not.toContain("Personal details");
  });
  test("say when too few read one", () => expect(said(run(subject("support", { text: exchangesText(talks) }), [["/"], ["/"]]))).toContain("Too few read it to say"));
});

describe("every one of them", () => {
  test("has the same figures as the export", () => {
    for (const [type, r] of every) {
      const rows = [...moreFigures(r).matchAll(/<div><span style="overflow-wrap:anywhere">(.*?)<\/span>.*?<b>(.*?)<\/b>/g)].map((m) => [text(m[1]!), text(m[2]!)]), names = rows.flat();
      expect([type, names.length > 0]).toEqual([type, true]);
      expect([type, said(r).includes(morePart(r)!.heading)]).toEqual([type, true]);
      for (const n of names) expect([type, n, said(r).includes(n)]).toEqual([type, n, true]);
    }
  });
  test("names no gender or income, promises nothing and links nowhere", () => {
    for (const [type, r] of every) { expect([type, said(r)]).not.toEqual([type, ""]); expect(said(r)).not.toMatch(/\b(?:gender|income|female|male|woman|man)\b|will (?:install|buy|open)|predicts/i); expect(html(r)).not.toMatch(/<a\b|title="/); }
  });
  test("is nothing when nobody finished, and for other kinds", () => {
    for (const [, r] of every) expect(html({ ...r, visits: [] })).toBe("");
    expect(html(run(subject("newsletter"), [["/"]]))).toBe("");
    expect(html(example.run)).toBe("");
  });
});

describe("the overview", () => {
  const cards = (r: Run, page = "<div class=rf><header></header></div>") => parts(Parts({ html: page, run: r, info: {} as never, go: () => {} }), () => false).map((x) => x.type);
  test("shows the card for each kind, and an inbox card for a product email", () => {
    for (const [type, r] of every) expect([type, cards(r).filter((t) => t === MoreCard || t === InboxCard)]).toEqual([type, [MoreCard]]);
    expect(cards(run(subject("productEmail"), [["/", "/email"]])).filter((t) => t === MoreCard || t === InboxCard)).toEqual([InboxCard]);
  });
  test("says who read a translated website, right under the verdict", () => {
    const seven = run(undefined, Array.from({ length: 7 }, () => ["/"])), as = (language: string, r = seven): Run => ({ ...r, setup: { ...r.setup, translated: { language } } }), line = (r: Run) => text(renderToStaticMarkup(<TranslatedLine run={r} />));
    expect(line(as("de"))).toBe("Read by 7 people whose first language is German.");
    expect(line(as("zh", run(undefined, [["/"]])))).toBe("Read by 1 person whose first language is Chinese.");
    expect([line(seven), line(as("xx")), line({ ...as("de"), visits: [] })]).toEqual(["", "", ""]);
    for (const page of ["<div class=rf><header>V</header><p>five</p><i class=rf-context hidden></i><p>rest</p></div>", "<div class=rf><header>V</header><p>rest</p></div>"]) {
      const all = parts(Parts({ html: page, run: as("de"), info: {} as never, go: () => {} }), () => false), at = all.findIndex((x) => x.type === TranslatedLine);
      expect(all[at - 1]!.props!.html).toBe("<div class=rf><header>V</header></div>");
      expect(all.filter((x) => x.props?.html).map((x) => x.props!.html).join("")).toContain("rest");
      expect(cards(seven, page)).not.toContain(TranslatedLine);
    }
  });
});
