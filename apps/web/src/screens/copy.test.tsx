// @vitest-environment happy-dom
// Copy desk on screen: the form for a pasted text and for a page, taking and leaving changes, the text that comes of it, and New test filled in with it. Nothing is asked of a server.
import { act } from "react";
import { soundCopy, type CopyAsk, type CopyGiven } from "@climbos/engine";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { all, clear, click, draw, find, said, type } from "./dom.fixture";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const nav = { pushed: [] as string[] }, db = { role: "member", work: null as Any | null, calls: [] as [string, Any][], refuse: null as string | null, brief: {} as Any, asked: [] as [string, Any][] }, clip: string[] = [];
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (p: string) => { nav.pushed.push(p); }, replace: () => {} }), usePathname: () => "/app/copy", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/call", async (original) => {
  const real = await original<Any>(), answers: Record<string, (a: Any) => unknown> = {
    "desk.get": () => db.work, "desk.cost": (a) => a.letters / 10_000, "projects.names": () => ({ names: [{ host: "~abcdefghijkl", name: "Spring sale" }], last: { any: null, types: [] } }), "projects.list": () => [], "credits.balance": () => ({ balance: 10_000_000, held: 0 }), "teams.get": () => ({ pays: "credit", branding: null }), "briefs.get": () => ({ brief: db.brief }),
  };
  return { ...real, useData: (fn: string, a: Any | null) => { if (a) db.asked.push([fn, a]); return { data: a === null ? undefined : answers[fn]?.(a) ?? undefined, error: undefined }; }, refresh: () => {}, call: async (fn: string, a: Any) => { db.calls.push([fn, a]); if (db.refuse) throw new real.Problem("invalid", db.refuse); return fn === "desk.start" ? { uuid: a.uuid } : null; } };
});
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: db.role, me: { staff: false, teams: [{ id: "t1", name: "Team", tools: ["critics", "copy"] }] } }) }));
const { NewCopy } = await import("./copy-new"), { CopyPage } = await import("./copy"), { blankCopy, copyDraft, passToCopy } = await import("@/lib/copy-draft"), { draft, blank } = await import("./app"), { subjectWhy } = await import("./new-test-email");
const TEXT = "Subject: News from the hills\n\nHello,\n\nWe offer innovative solutions for walkers. It is, in fact, very warm.\n\nReply to this email.", SECRET = "Only what the owner says";
const given = (x: Partial<CopyGiven> = {}): CopyGiven => ({ verdict: "Warm, and late with its point.", changes: [{ now: "We offer innovative solutions for walkers.", around: "", new: "We make jackets for walkers.", title: "Say what you make", why: "Nobody can picture a solution." }, { now: ", in fact,", around: "", new: "", title: "Take out the filler", why: "It says nothing." }, { now: "Reply to this email.", around: "", new: "Reply and tell us your size.", title: "Ask for one thing", why: "People know what to write." }], opening: { now: "", around: "", options: [{ line: "Jackets for walkers", why: "Says what it is." }, { line: "Warm on every hill", why: "A picture." }] }, keep: [{ quote: "very warm", why: "Short and true." }], ...x });
const work = (x: Any = {}, o: { text?: string; ask?: Partial<CopyAsk>; given?: Partial<CopyGiven> } = {}) => { const ask = { form: "email" as const, goal: "Get answers", brief: SECRET, ...o.ask }, material = { text: o.text ?? TEXT }, got = soundCopy(given(o.given), material, ask); if (!("value" in got)) throw new Error(got.why); return { uuid: `w${Math.random()}`, tool: "copy", title: "News from the hills", host: "~abcdefghijkl", project: "Spring sale", createdAt: 1, status: "done", error: null, by: "Ann", share: null, mayDelete: true, ask: JSON.stringify(ask), material: JSON.stringify(material), body: JSON.stringify(got.value), choices: null, ...x }; };
const area = async (label: string, value: string) => { const e = document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!; await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(e, value); e.dispatchEvent(new Event("input", { bubbles: true })); }); };
const card = (title: RegExp) => { const g = all("group").find((e) => title.test(e.getAttribute("aria-label") ?? "")); if (!g) throw new Error(`no change ${title}`); return g; }, press = async (title: RegExp, name: string) => { const b = [...card(title).querySelectorAll("button")].find((e) => e.textContent === name)!; await act(async () => b.click()); return b; };
const text = () => document.querySelector("[data-text]")!.textContent, still = async (ms = 500) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); }, menu = async (name: RegExp) => { await act(async () => { find("button", name)!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); find("button", name)!.click(); }); };
beforeEach(() => { nav.pushed = []; clip.length = 0; Object.assign(db, { role: "member", work: work(), calls: [], refuse: null, brief: {}, asked: [] }); localStorage.clear(); copyDraft.now = blankCopy(); draft.now = blank(); Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void clip.push(t) } }); });
afterEach(clear);

describe("a new one", () => {
  const start = () => click("button", /^Start/), started = () => db.calls.find(([f]) => f === "desk.start")![1];
  test("a pasted text starts with its kind, what it should achieve and the tone", async () => {
    await draw(<NewCopy />); await click("radio", "Post"); await area("Your text", "Hello walkers"); await area("What it should achieve", "Get answers"); await type("Tone", "Warm"); await start();
    expect(started()).toMatchObject({ team: "t1", tool: "copy", ask: { form: "post", text: "Hello walkers", goal: "Get answers", tone: "Warm" } }); expect(started().ask).not.toHaveProperty("url"); expect(nav.pushed).toEqual([`/app/copy/results/${started().uuid}`]); expect(copyDraft.now).toEqual(blankCopy());
  });
  test("a web page starts with its address, and belongs to its website", async () => {
    await draw(<NewCopy />); await click("radio", /^Web page/); await type("Web address", "shop.example/jackets"); await area("What it should achieve", "Sell jackets"); expect(said()).not.toContain("Saved in"); await start(); expect(started()).toMatchObject({ ask: { url: "https://shop.example/jackets", goal: "Sell jackets" } }); expect(started()).not.toHaveProperty("project"); expect(started().ask).not.toHaveProperty("text");
  });
  test("it says what is missing, one thing at a time, and starts nothing", async () => {
    await draw(<NewCopy />); await start(); expect(said()).toContain("Paste your text"); await area("Your text", "Hello"); await start(); expect(said()).toContain("Say what it should achieve"); await area("Your text", "word ".repeat(4100)); expect(said()).toContain("Keep the text to 20,000 characters"); await click("radio", /^Web page/); expect(said()).toContain("Type the page’s address"); await type("Web address", "localhost:3000"); expect(said()).toContain("open to the internet"); expect(db.calls).toEqual([]);
  });
  test("the project's brief is read unless somebody turns it off", async () => {
    db.brief = { sells: { text: "Jackets", by: "ann" } }; copyDraft.now = { ...blankCopy(), text: "Hello", goal: "x", project: "~abcdefghijkl" }; await draw(<NewCopy />); expect(said()).toContain("Use the business brief of Spring sale"); await click("switch", /business brief/); await start(); expect(started()).toMatchObject({ project: "~abcdefghijkl", brief: false });
  });
  test("another part of climbOS can open it filled in", async () => {
    expect(passToCopy("t1", { text: "Hello walkers", form: "ad", goal: `${"Say what it is. ".repeat(40)}`, project: "~abcdefghijkl" })).toBe("/app/copy/new"); await draw(<NewCopy />); expect(document.querySelector<HTMLTextAreaElement>("textarea[aria-label='Your text']")!.value).toBe("Hello walkers"); expect(copyDraft.now).toMatchObject({ from: "text", form: "ad", project: "~abcdefghijkl", brief: true }); expect(copyDraft.now.goal.length).toBeLessThanOrEqual(500);
    passToCopy("t1", { url: "https://shop.example/a", goal: "x" }); expect(copyDraft.now).toMatchObject({ from: "page", url: "https://shop.example/a", text: "" });
  });
});

describe("a result", () => {
  test("opens with what to change first, then each change with the words now, the new words and why", async () => {
    await draw(<CopyPage id="w1" />); const t = said(); for (const x of ["Change this first", "Say what you make", "We offer innovative solutions for walkers.", "We make jackets for walkers.", "Nobody can picture a solution.", "Take out the filler", "Worth keeping", "Short and true."]) expect(t).toContain(x); expect(t).not.toContain(SECRET); expect(text()).toBe(TEXT); expect(all("group").map((g) => g.getAttribute("aria-label"))).toEqual(["Change 1: Say what you make", "Change 2: Take out the filler", "Change 3: Ask for one thing"]);
  });
  test("taking a change puts its words into the text, leaving keeps them, and pressing again takes it back", async () => {
    await draw(<CopyPage id="w1" />); const b = await press(/Say what you make/, "Take"); expect(b.getAttribute("aria-pressed")).toBe("true"); expect(text()).toBe(TEXT.replace("We offer innovative solutions for walkers.", "We make jackets for walkers.")); await press(/filler/, "Take"); expect(text()).toContain("It is very warm."); expect(all("status").map((e) => e.textContent).join()).toContain("2 of 3 taken");
    await press(/filler/, "Leave"); expect(text()).toContain("It is, in fact, very warm."); await press(/Say what you make/, "Take"); expect(text()).toBe(TEXT);
  });
  test("what was taken is kept, a little later and once for a row of them", async () => {
    await draw(<CopyPage id="w1" />); await press(/Say what you make/, "Take"); await press(/one thing/, "Leave"); expect(db.calls).toEqual([]); await still(); expect(db.calls).toEqual([["desk.choose", { team: "t1", uuid: db.work!.uuid, choices: JSON.stringify({ taken: [0], left: [2], opening: null }) }]]);
    await press(/filler/, "Take"); await clear(); expect(db.calls).toHaveLength(2); await draw(<CopyPage id="w1" />); expect(text()).toContain("It is very warm.");
  });
  test("what was kept before is there again, and one that can't be kept says so and tries again", async () => {
    db.work = work({ choices: JSON.stringify({ taken: [0], left: [], opening: 1 }) }); await draw(<CopyPage id="w1" />); expect(text()).toContain("Subject: Warm on every hill"); expect(text()).toContain("We make jackets"); db.refuse = "No connection."; await press(/filler/, "Take"); await still(); expect(said()).toContain("No connection."); db.refuse = null; await click("button", "Try again"); await still(20); expect(said()).not.toContain("No connection."); expect(JSON.parse(db.calls.at(-1)![1].choices)).toEqual({ taken: [0, 1], left: [], opening: 1 });
  });
  test("all at once, a first line, and the whole text to copy", async () => {
    await draw(<CopyPage id="w1" />); await click("button", "Take all"); await click("radio", /^Jackets for walkers/); await click("button", "Copy the text"); expect(clip).toEqual(["Subject: Jackets for walkers\n\nHello,\n\nWe make jackets for walkers. It is very warm.\n\nReply and tell us your size."]); await click("button", "Take none"); await click("radio", /^News from the hills/); expect(text()).toBe(TEXT);
  });
  test("a viewer may look and copy, and nothing is kept", async () => { db.role = "viewer"; await draw(<CopyPage id="w1" />); await press(/Say what you make/, "Take"); expect(text()).toContain("We make jackets"); expect(said()).toContain("aren’t kept"); await still(); await clear(); expect(db.calls).toEqual([]); });
  test("a good text says so, and offers no list", async () => { db.work = work({}, { given: { changes: [], verdict: "This is clear already.", opening: { now: "", around: "", options: [] } } }); await draw(<CopyPage id="w1" />); expect(said()).toContain("Little to change"); expect(said()).toContain("This is clear already."); expect(find("button", "Take all")).toBeUndefined(); expect(find("button", "Copy the text")).toBeDefined(); });
  test("what was left out is said", async () => { db.work = work({}, { given: { changes: [...given().changes, { now: "nowhere", around: "", new: "x", title: "y", why: "z" }] } }); await draw(<CopyPage id="w1" />); expect(said()).toContain("1 suggestion was left out"); });
  test("of a page, the changes are what is copied", async () => {
    db.work = work({ host: "shop.example" }, { text: TEXT, ask: { form: "page", url: "https://shop.example/a" }, given: { opening: { now: "Hello,", around: "", options: [{ line: "Jackets for walkers", why: "x" }] } } }); await draw(<CopyPage id="w1" />); expect(said()).toContain("Headlines"); await press(/filler/, "Take"); await click("button", "Copy the changes"); expect(clip).toEqual(["1. Take out the filler\nNow: , in fact,\nTake it out."]);
  });
  test("a headline that was chosen goes along with them, and alone too", async () => {
    const page = () => work({ host: "shop.example" }, { text: TEXT, ask: { form: "page", url: "https://shop.example/a" }, given: { opening: { now: "Hello,", around: "", options: [{ line: "Jackets for walkers", why: "x" }] } } }), top = "1. Change the top line\nNow: Hello,\nNew: Jackets for walkers";
    db.work = page(); await draw(<CopyPage id="w1" />); await click("radio", /Jackets for walkers/); await click("button", "Copy the changes"); expect(clip).toEqual([top]); await clear();
    clip.length = 0; db.work = { ...page(), uuid: "w2" }; await draw(<CopyPage id="w2" />); await click("radio", /Jackets for walkers/); await press(/filler/, "Take"); await click("button", "Copy the changes"); expect(clip).toEqual([`${top}\n\n2. Take out the filler\nNow: , in fact,\nTake it out.`]);
  });
  test("an email without a subject line gets one beside the text", async () => { db.work = work({}, { text: TEXT.split("\n").slice(2).join("\n") }); await draw(<CopyPage id="w1" />); await click("radio", /^Jackets for walkers/); expect(said()).toContain("Subject line: Jackets for walkers"); expect(text()).not.toContain("Jackets for walkers"); });
  test("on the way it says what it does, for a page and for a text", async () => { db.work = work({ status: "working", body: null }); await draw(<CopyPage id="w1" />); expect(all("status").map((e) => e.textContent).join()).toContain("Looking for better words"); db.work = work({ status: "working", body: null, material: null }); await draw(<CopyPage id="w1" />); expect(all("status").map((e) => e.textContent).join()).toContain("Reading the page"); });
  test("working on it again starts from the text with what was taken", async () => { await draw(<CopyPage id="w1" />); await press(/Say what you make/, "Take"); await click("button", "Work on it again"); expect(copyDraft.now).toMatchObject({ from: "text", form: "email", goal: "Get answers", project: "~abcdefghijkl" }); expect(copyDraft.now.text).toContain("We make jackets"); expect(nav.pushed).toEqual(["/app/copy/new"]); });
});

describe("with visitors", () => {
  test("New test opens with the text and what was taken, and with nothing else of it", async () => {
    draft.now = { ...blank(), task: "old", address: "old.example" }; await draw(<CopyPage id="w1" />); await press(/Say what you make/, "Take"); await click("radio", /^Jackets for walkers/); await menu(/^Test it with visitors/); await click("menuitem", "Newsletter"); expect(nav.pushed).toEqual(["/app/new"]);
    expect(draft.now).toMatchObject({ type: "newsletter", address: "", subject: { type: "newsletter", title: "Jackets for walkers", files: [] } }); expect(draft.now.subject!.text).toMatch(/^Hello,[\s\S]*We make jackets for walkers\./); expect(draft.now.project).toBeUndefined(); const kept = JSON.stringify(draft.now); for (const x of [SECRET, "Get answers", "Nobody can picture", "Spring sale", "~abc", "old"]) expect(kept).not.toContain(x);
  });
  test("each kind of text goes to types that take it", async () => {
    for (const [form, name, type_] of [["ad", null, "socialAd"], ["post", null, "socialPost"], ["page", null, "page"], ["other", "Page", "page"]] as const) {
      await clear(); nav.pushed = []; db.work = work({}, { text: "Hello,\n\nWe offer innovative solutions for walkers. It is, in fact, very warm.\n\nReply to this email.", ask: { form } }); await draw(<CopyPage id="w1" />); if (name) { await menu(/^Test it with visitors/); await click("menuitem", name); } else await click("button", /^Test it with visitors/); expect([form, draft.now.type, draft.now.subject!.text.length > 20]).toEqual([form, type_, true]); if (type_ === "page") expect(subjectWhy(draft.now)).toBeNull();
    }
  });
  test("a viewer isn't offered it", async () => { db.role = "viewer"; await draw(<CopyPage id="w1" />); expect(find("button", /^Test it with visitors/)).toBeUndefined(); });
});
test("when nothing held up it says so, and doesn't call the text good", async () => {
  db.work = work(); db.work.body = JSON.stringify({ verdict: "Clear.", changes: [], first: null, opening: null, keep: [], dropped: 2 }); await draw(<CopyPage id="w1" />);
  expect(said()).toContain("No suggestion held up"); expect(said()).toContain("2 suggestions were left out, because they didn’t fit your text or added something it doesn’t say. That is no verdict on your text."); expect(said()).not.toContain("Leave it as it is");
});
