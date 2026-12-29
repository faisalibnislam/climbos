// @vitest-environment happy-dom
// The desk tools on screen: the lists, one at work, stopped and done, and Customer voice from the pasted text to its result. Nothing is asked of a server.
import { act } from "react";
import { soundVoice } from "@climbos/engine";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { all, clear, click, draw, find, said } from "./dom.fixture";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const nav = { path: "/app/voice", q: "", pushed: [] as string[] }, db = { tools: ["critics", "voice"], role: "member", work: null as Any | null, list: [] as Any[], calls: [] as [string, Any][], refuse: null as string | null, brief: {} as Any, asked: [] as [string, Any][] };
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (p: string) => { nav.pushed.push(p); }, replace: () => {} }), usePathname: () => nav.path, useSearchParams: () => new URLSearchParams(nav.q) }));
vi.mock("@/lib/call", async (original) => {
  const real = await original<Any>(), answers: Record<string, (a: Any) => unknown> = {
    "desk.get": () => db.work, "desk.list": () => ({ more: false, works: db.list }), "desk.cost": (a) => a.letters / 10_000, "projects.names": () => ({ names: [{ host: "~abcdefghijkl", name: "Spring sale" }], last: { any: null, types: [] } }), "projects.list": () => [], "credits.balance": () => ({ balance: 10_000_000, held: 0 }), "teams.get": () => ({ pays: "credit", branding: null }), "briefs.get": () => ({ brief: db.brief }),
  };
  return { ...real, useData: (fn: string, a: Any | null) => { if (a) db.asked.push([fn, a]); return { data: a === null ? undefined : answers[fn]?.(a) ?? undefined, error: undefined }; }, refresh: () => {}, call: async (fn: string, a: Any) => { db.calls.push([fn, a]); if (db.refuse) throw new real.Problem("invalid", db.refuse); return fn === "desk.start" ? { uuid: a.uuid } : null; } };
});
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: db.role, me: { staff: false, teams: [{ id: "t1", name: "Team", tools: db.tools }] } }) }));
const { DeskHome, DeskProjects, DeskResults } = await import("./desk"), { NewVoice, blankVoice, voiceDraft } = await import("./voice-new"), { VoicePage } = await import("./voice");
const VOICES = ["The zip broke after two weeks.", "Warm and light, I wear it every day.", "Is it waterproof? I nearly didn’t buy it.", "Zip got stuck on day one.", "My zip failed too."];
const body = () => (soundVoice({ do_first: "Fix the zip", why: "It breaks early.", rests_on: [1], next: ["Say whether it is waterproof"], words: [{ words: "warm and light", means: "How it feels" }], safe: [{ line: "Light enough for every day", quote: { voice: 2, words: "I wear it every day" } }], unsafe: [{ line: "Lasts for years", why: "The zip failed early for some." }],
  themes: [{ kind: "struggles", title: "The zip fails", says: "It breaks or sticks early.", voices: [1, 4, 5], quotes: [{ voice: 1, words: "The zip broke" }] }, { kind: "doubts", title: "Rain", says: "They ask whether it is waterproof.", voices: [3], quotes: [{ voice: 3, words: "Is it waterproof?" }] }] }, VOICES, false) as { value: object }).value;
const work = (x: Any = {}) => ({ uuid: "w1", tool: "voice", title: "5 reviews", host: "shop.example", project: "shop.example", createdAt: 1, status: "done", error: null, by: "Ann", share: null, mayDelete: true, ask: JSON.stringify({ source: "reviews" }), material: JSON.stringify({ voices: VOICES }), body: JSON.stringify(body()), choices: null, ...x });
const row = (x: Any = {}) => ({ uuid: "w1", tool: "voice", title: "5 reviews", host: null, project: null, status: "done", first: "Fix the zip", by: "Ann", createdAt: 1, mayDelete: true, ...x });
const area = async (label: string, value: string) => { const e = document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!; await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(e, value); e.dispatchEvent(new Event("input", { bubbles: true })); }); };
const menu = async (name: RegExp) => { await act(async () => { find("button", name)!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); find("button", name)!.click(); }); };
beforeEach(() => { Object.assign(nav, { path: "/app/voice", q: "", pushed: [] }); Object.assign(db, { tools: ["critics", "voice"], role: "member", work: work(), list: [], calls: [], refuse: null, brief: {}, asked: [] }); localStorage.clear(); voiceDraft.now = blankVoice(); });
afterEach(clear);

describe("the lists", () => {
  test("the first time, Home says what the tool does and leads to the form", async () => { await draw(<DeskHome tool="voice" />); expect(said()).toContain("Customer voice"); expect(document.querySelector("a[href='/app/voice/new']")).not.toBeNull(); db.role = "viewer"; await draw(<DeskHome tool="voice" />); expect(said()).toContain("Ask a member"); });
  test("a result is a row with what it says first, and one at work or stopped says so", async () => {
    db.list = [row(), row({ uuid: "w2", title: "Survey", status: "working", first: null }), row({ uuid: "w3", title: "Old", status: "stopped", first: null })]; await draw(<DeskResults tool="voice" />);
    for (const w of ["Fix the zip", "Working", "Stopped before it was done"]) expect(said()).toContain(w); expect(document.querySelector("a[href='/app/voice/results/w1']")).not.toBeNull();
  });
  test("the sidebar has the projects with results, and a project shows its own alone and can be cleared after asking", async () => {
    db.list = [row({ host: "a.b", project: "a.b" }), row({ uuid: "w2", title: "Other", host: "c.d", project: "c.d" })]; await draw(<DeskProjects tool="voice" find="" />); expect(document.querySelector("a[href='/app/voice/results?project=a.b']")!.textContent).toContain("a.b"); await clear();
    nav.q = "project=a.b"; await draw(<DeskResults tool="voice" />); expect(said()).toContain("5 reviews"); expect(said()).not.toContain("Other"); await menu(/^More$/); await click("menuitem", /Delete/); await click("button", "Delete"); expect(db.calls).toContainEqual(["desk.removeSite", { team: "t1", tool: "voice", host: "a.b" }]);
  });
  test("a row can be renamed and deleted", async () => { db.list = [row()]; await draw(<DeskResults tool="voice" />); await menu(/^More for 5 reviews/); await click("menuitem", /Delete/); await click("button", "Delete"); expect(db.calls).toContainEqual(["desk.remove", { team: "t1", uuid: "w1" }]); });
});

describe("a new one", () => {
  const start = async () => { await click("button", /^Start/); };
  test("says how many voices there are and what was taken out, before it starts with the cleaned voices", async () => {
    await draw(<NewVoice />); await area("What customers wrote", "The zip broke, mail me at ann@shop.example\n\nWarm and light"); await act(async () => { await new Promise((r) => setTimeout(r, 450)); });
    expect(said()).toContain("2 voices"); expect(said()).toContain("1 email address"); expect(document.querySelector("ol[aria-label=Voices]")!.textContent).not.toContain("ann@"); await click("radio", "Survey"); await start();
    const [, sent] = db.calls.find(([f]) => f === "desk.start")!; expect(sent).toMatchObject({ team: "t1", tool: "voice", ask: { source: "survey", voices: [expect.stringContaining("The zip broke"), "Warm and light"] } }); expect(JSON.stringify(sent)).not.toContain("ann@"); expect(nav.pushed).toEqual([`/app/voice/results/${sent.uuid}`]);
  });
  test("a file's columns that say who wrote are left out, and it says which and that names in sentences can be left", async () => {
    await draw(<NewVoice />); const input = document.querySelector<HTMLInputElement>("input[type=file]")!, file = new File(["Kunde;E-Mail;Bewertung\nEva Klein;eva@x.example;Zu klein\nMax Müller;max@x.example;Sie hält. Mail: max@x.example"], "a.csv", { type: "text/csv" }); file.arrayBuffer ??= async () => new TextEncoder().encode("Kunde;E-Mail;Bewertung\nEva Klein;eva@x.example;Zu klein\nMax Müller;max@x.example;Sie hält. Mail: max@x.example").buffer as ArrayBuffer;
    Object.defineProperty(input, "files", { value: [file], configurable: true }); await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); await new Promise((r) => setTimeout(r, 50)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); }); const seen = document.querySelector("ol[aria-label=Voices]")!.textContent!; expect(seen).toContain("Zu klein"); expect(seen).not.toMatch(/Eva|Max|x\.example/); expect(said()).toContain("2 voices");
    expect(said()).toContain("Columns left out: Kunde and E-Mail. Removed: 1 email address. Names inside a sentence aren’t found."); expect(said()).not.toMatch(/Nothing personal|No personal/);
  });
  test("nothing pasted: it says what is missing and stays", async () => { await draw(<NewVoice />); await start(); expect(said()).toContain("Paste what customers wrote"); expect(db.calls).toEqual([]); });
  test("a pile that is too long is read as far as it fits, and says so", async () => { voiceDraft.now = { ...blankVoice(), text: Array.from({ length: 13 }, () => "word ".repeat(1000).trim()).join("\n\n") }; await draw(<NewVoice />); expect(said()).toContain("the first 12 of 13"); });
  test("a refusal is shown, and pressing again asks with the same number", async () => { voiceDraft.now = { ...blankVoice(), text: "The zip broke\n\nWarm" }; db.refuse = "That didn’t work."; await draw(<NewVoice />); await start(); expect(said()).toContain("That didn’t work."); db.refuse = null; await start(); const ids = db.calls.map(([, a]) => a.uuid); expect(ids[0]).toBe(ids[1]); });
  test("a viewer is told who can", async () => { db.role = "viewer"; await draw(<NewVoice />); expect(said()).toContain("Ask a member"); expect(document.querySelector("form")).toBeNull(); });
});

describe("a result", () => {
  test("words written from right to left are read from the right", async () => {
    const said = ["المعطف نصلحه مجانا إذا تمزق", "Warm"], b = (soundVoice({ do_first: "Say it", why: "They like it.", rests_on: [1], next: [], words: [{ words: "نصلحه مجانا", means: "Free repair" }], safe: [], unsafe: [], themes: [{ kind: "loves", title: "Repairs", says: "They like it.", voices: [1], quotes: [{ voice: 1, words: "نصلحه مجانا" }] }] }, said, false) as { value: object }).value;
    db.work = work({ material: JSON.stringify({ voices: said }), body: JSON.stringify(b) }); await draw(<VoicePage id="w1" />); await click("button", /What they wrote/);
    const own = [...document.querySelectorAll("[dir=auto]")].map((e) => e.textContent); for (const w of ["“نصلحه مجانا”", said[0]]) expect(own).toContain(w); expect(own.filter((x) => x === "“نصلحه مجانا”")).toHaveLength(2);
  });
  test("at work there is a bar and what happens, stopped it says why and tries again", async () => {
    db.work = work({ status: "working", body: null }); await draw(<VoicePage id="w1" />); expect(all("status").map((e) => e.textContent).join()).toMatch(/Reading 5 voices/); expect(said()).not.toContain("Do this first");
    db.work = work({ status: "stopped", body: null, error: "Claude is busy." }); await draw(<VoicePage id="w1" />); expect(said()).toContain("Claude is busy."); await click("button", "Try again"); expect(db.calls).toContainEqual(["desk.again", { team: "t1", uuid: "w1" }]);
  });
  test("done, it opens with what to do, then the themes with quotes, the words and what is safe to say", async () => {
    await draw(<VoicePage id="w1" />); const t = said(), at = ["Do this first", "Fix the zip", "This rests on 5 voices", "What they struggle with", "It breaks or sticks early.", "“The zip broke”", "What makes them hesitate", "Words they use", "Safe to say", "Not safe to say"].map((x) => t.indexOf(x)); expect(at[0]).toBeGreaterThan(-1); expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(t).toContain("3 voices"); expect(t).toContain("One or two people said this"); expect(t).not.toMatch(/\d+\s?%/);
  });
  test("a quote leads to the whole voice it comes from", async () => { await draw(<VoicePage id="w1" />); await click("button", /The zip broke/); expect(said()).toContain("The zip broke after two weeks."); });
  test("a useful line goes into the brief as a suggestion, when somebody asks for it", async () => {
    await draw(<VoicePage id="w1" />); expect(db.calls).toEqual([]); await click("button", /^Suggest.*They ask whether it is waterproof/); expect(db.calls).toEqual([["briefs.hear", { team: "t1", host: "shop.example", part: "objections", text: "They ask whether it is waterproof.", quote: "Is it waterproof?", work: "w1" }]]);
    db.brief = { objections: { text: "", by: "site", heard: [{ text: "They ask whether it is waterproof.", quote: "x", work: "w1" }] } }; await clear(); await draw(<VoicePage id="w1" />); expect(find("button", /^Suggest.*They ask whether/)).toBeUndefined(); expect(said()).toContain("Waiting in the brief");
  });
  test("without a project or without Marketing critics there is no way into a brief, and a viewer can't use it", async () => {
    for (const set of [() => { db.work = work({ host: null, project: null }); }, () => { db.tools = ["voice"]; }, () => { db.role = "viewer"; }]) { Object.assign(db, { tools: ["critics", "voice"], role: "member", work: work() }); set(); await clear(); await draw(<VoicePage id="w1" />); expect(find("button", /^Suggest/)).toBeUndefined(); }
  });
  test("sharing says what the link shows", async () => { await draw(<VoicePage id="w1" />); await click("button", "Share"); expect(said()).toContain("without the text you pasted"); });
  test("read again fills in the form with the same voices", async () => { await draw(<VoicePage id="w1" />); await click("button", "Read again"); expect(voiceDraft.now).toMatchObject({ source: "reviews", project: "shop.example" }); expect(nav.pushed).toEqual(["/app/voice/new"]); });
});
