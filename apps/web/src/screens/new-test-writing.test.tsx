// @vitest-environment happy-dom
// New test for a novel, a script or an article: every state of the text, the list of its parts, what Start waits for, the credits, and exactly what a start is given. Nothing leaves this file.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { costsOf, readingOf } from "@/lib/costs";
import { readingCost, roomFor } from "@/lib/more-cost";
import { all, clear, click, draw, find, said, type as typeIn, waits } from "./dom.fixture";

// These types aren't open yet; this is what a developer's own computer says.
vi.hoisted(() => { process.env.CLIMBOS_COMING = "1"; });
const USE = Object.fromEntries(["people", "visitors", "report", "prepare", "situations", "check"].map((k) => [k, "claude-opus-5-5"]));
const at = vi.hoisted(() => ({ q: "", may: false, mac: false, info: null as unknown, slow: null as Promise<unknown> | null, call: vi.fn(), sent: [] as { name: string; type: string }[], kept: new Map<string, unknown>(), keeps: true }));
const answer = (fn: string, args: never): unknown => {
  const a = args as { type: "story"; form: string; looks: boolean; works: { bytes: number }[][] };
  return ({ "projects.names": () => ({ names: [], last: { any: null, types: [] } }), "teams.get": () => ({ defaults: { spendLimit: 20_000_000, visitorCount: 10, parallel: 2 }, use: USE, models: false, pays: "credit", costs: costsOf(USE as never) }), "credits.balance": () => ({ balance: 90_000_000, held: 0 }), "assets.mayTest": () => ({ on: at.may }),
    "tests.readingCost": () => a.works.map((parts) => readingOf(USE as never, { type: a.type, form: a.form, looks: a.looks, parts })) } as Record<string, () => unknown>)[fn]?.();
};
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams(at.q), usePathname: () => "/app/new" }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => at.mac, useMacInfo: () => at.info, useMacSignIns: () => ({ hosts: [], again: () => {} }), playHere: async () => {} }));
vi.mock("@/lib/call", async (original) => {
  const { useSyncExternalStore, useState } = await import("react");
  let n = 0; const heard = new Set<() => void>();
  return { ...(await original<object>()), call: at.call, refresh: () => { n++; heard.forEach((l) => l()); }, useData: (fn: string, args: unknown) => { useSyncExternalStore((l) => { heard.add(l); return () => heard.delete(l); }, () => n); return { data: args ? answer(fn, args as never) : undefined, error: undefined }; },
    useAct: () => { const [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false); return { busy, error, setError, act: async (work: () => Promise<void>) => { setBusy(true); try { await work(); return true; } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); } } }; } };
});
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "owner", me: { id: "u1", staff: false } }) }));
vi.mock("@/lib/uploads", async (original) => ({ ...(await original<object>()), uploadAsset: async (_: string, { file }: { file: File }) => { at.sent.push({ name: file.name, type: file.type }); return `id-${at.sent.length}`; } }));
vi.mock("@/lib/first-look", async (original) => ({ ...(await original<object>()), drawLook: async (_: string, __: unknown, o: { most?: number }) => Array.from({ length: o.most ?? 6 }, (_x, i) => ({ file: new File(["x"], `first-${i + 1}.jpg`, { type: "image/jpeg" }), place: i + 1 })) }));
vi.mock("@/lib/read-work", async (original) => { const real = await original<typeof import("@/lib/read-work")>(); return { ...real, readWork: async (...a: Parameters<typeof real.readWork>) => { if (at.slow) { a[1]?.progress?.(0.42); await at.slow; } return await real.readWork(...a); } }; });
// happy-dom has no database, so this stands in for the browser's. The real one is tried in a real browser.
vi.mock("@/lib/works", async (original) => ({ ...(await original<object>()), keepWorks: async (place: string, works: { ready?: unknown; typed?: unknown }[]) => { if (!at.keeps) return false; if (works.some((w) => w.ready || w.typed)) at.kept.set(place, works); else at.kept.delete(place); return true; }, keptWorks: async (place: string) => at.kept.get(place) ?? null }));
const { blank, draft } = await import("./app"), { NewTest } = await import("./new-test"), { pickType, opened } = await import("./new-test-types"), { dropWork } = await import("@/lib/works");

const line = "The lorry left the yard before anyone was awake and nobody asked where it went.";
const book = (chapters: number, words = 900) => Array.from({ length: chapters }, (_, i) => `Chapter ${i + 1}\n\n${Array.from({ length: Math.ceil(words / 45) }, () => `${line} ${line} ${line}`).join("\n\n")}`).join("\n\n");
const paused = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const until = async (what: () => boolean) => { for (let i = 0; i < 200 && !what(); i++) await paused(20); if (!what()) throw new Error(`Still not there. The page says: ${said().slice(0, 1500)}`); };
const open = async (type: "story" | "script" | "videoScript" | "article" = "story") => { draft.now = pickType(blank(), type); await draw(<NewTest />); await paused(5); };
const add = async (text: string | Uint8Array, name = "salt-road.txt") => {
  const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File([text as BlobPart], name, { type: "text/plain" })] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
};
const step = async (n: 1 | 2 | 3) => { at.q = n === 1 ? "" : `step=${n}`; await draw(<NewTest />); await paused(5); };
const start = () => find("button", /^Start (test|\d tests|quick check)$/) as HTMLButtonElement;
const parts = () => [...document.querySelectorAll("ol[aria-label^='The '] li")].map((e) => e.querySelector("span[dir=auto]")?.textContent);
/** Opens a part's menu and picks from it. */
const pick = async (n: number, what: string) => { await click("button", `Change chapter ${n}`); await until(() => Boolean(find("menuitem", what))); await click("menuitem", what); await paused(20); };
beforeEach(() => { Object.assign(at, { q: "", may: true, mac: false, info: null, slow: null, keeps: true }); at.sent.length = 0; at.kept.clear(); at.call.mockReset(); at.call.mockResolvedValue({ uuid: "r1", status: "queued" }); opened.tab = null; vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }); });
afterEach(async () => { dropWork(draft.now.subject?.work); await clear(); });

describe("the text", () => {
  test("an empty form says what it takes, that the file stays here, and what Start waits for", async () => {
    await open();
    for (const says of ["Novel", "Short story", "Children’s story", "Add a file", "Paste the text", "Word, PDF, EPUB, Final Draft, Fountain, Markdown or plain text, up to 25 MB", "Nothing is sent until you start, and never your file.", "Compare versions"]) expect(said()).toContain(says);
    expect(document.querySelectorAll("select, input[type=checkbox], input[type=radio]")).toHaveLength(0);
    await step(3);
    expect([start().disabled, said().includes("Add the text to test."), said().includes("Once the text is in")]).toEqual([true, true, true]);
  });
  test("while a file is read a bar says so, and Start waits", async () => {
    let go = () => {}; at.slow = new Promise<void>((r) => { go = r; });
    await open(); await add(book(3));
    await until(() => said().includes("Reading the text, 42%"));
    // A screen reader is told that it began, and not each percent.
    expect(waits()).toContain("Reading the text"); expect(waits().join()).not.toContain("%");
    expect(said()).toContain("salt-road.txt");
    await step(3); expect([start().disabled, said().includes("Reading the text.")]).toEqual([true, true]);
    go(); at.slow = null; await until(() => !start().disabled);
  });
  test("a file that can't be used is refused with its reason, and another takes its place", async () => {
    await open(); await add(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...Array(600).fill(0)]), "old.doc");
    await until(() => all("alert").length > 0);
    expect(all("alert")[0]!.textContent!.length).toBeGreaterThan(20);
    await click("button", "Remove old.doc"); expect(all("alert")).toHaveLength(0);
    await add(book(2)); await until(() => said().includes("2 chapters"));
  });
  test("a text that is read shows its words, its chapters and in how many parts people get it", async () => {
    await open(); await add(book(12));
    await until(() => said().includes("12 chapters"));
    expect(said()).toMatch(/1\d,\d{3} words\. Readers get it in 13 parts, and can stop after any\./);
    expect(parts()).toHaveLength(8);
    await click("button", "Show all 12 chapters"); expect(parts()).toHaveLength(12);
  });
  test("a text too long for its form says what to do", async () => {
    await open(); await add(book(60, 1700)); await until(() => said().includes("60 chapters"));
    await click("radio", "Short story");
    expect(said()).toMatch(/This story has about 10\d,\d{3} words, so choose Novel, which takes up to 150,000\./);
    await step(3); expect(start().disabled).toBe(true);
  }, 20_000);
  test("an article's first line becomes its headline, until one is typed", async () => {
    await open("article"); await click("radio", "Paste the text");
    const box = document.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, `The town that turned off its lights\n\n${line}`); box.dispatchEvent(new Event("input", { bubbles: true })); });
    await until(() => draft.now.subject?.title === "The town that turned off its lights");
    expect(said()).toContain("No sections were found");
  });
});
describe("the chapters", () => {
  test("can be renamed, joined and split, and put back as they were found", async () => {
    await open(); await add(book(3)); await until(() => said().includes("3 chapters"));
    await pick(2, "Rename"); await typeIn("Name of chapter 2", "The yard");
    await act(async () => { document.querySelector("input[aria-label='Name of chapter 2']")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(parts()).toEqual(["Chapter 1", "The yard", "Chapter 3"]);
    await pick(1, "Join with the next chapter"); expect(parts()).toEqual(["Chapter 1", "Chapter 3"]);
    await pick(2, "Split…");
    expect([(find("button", "Split here") as HTMLButtonElement).disabled, said().includes("Choose the paragraph the new chapter starts with.")]).toEqual([true, true]);
    await act(async () => { (document.querySelectorAll("[role=radiogroup][aria-label='The first paragraph of the new chapter'] button")[3] as HTMLElement).click(); });
    await act(async () => { find("button", "Split here")!.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(parts()).toEqual(["Chapter 1", "Chapter 3", "Chapter 3, continued"]);
    await click("button", "Undo my changes"); expect(parts()).toEqual(["Chapter 1", "Chapter 2", "Chapter 3"]);
  });
});
describe("with the keyboard alone", () => {
  test("Enter in a name goes back to the button it was changed from", async () => {
    await open(); await add(book(3)); await until(() => said().includes("3 chapters"));
    await pick(2, "Rename"); await typeIn("Name of chapter 2", "The yard");
    await act(async () => { document.querySelector("input[aria-label='Name of chapter 2']")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await paused(20);
    expect(document.activeElement).toBe(find("button", "Change chapter 2"));
  });
  test("the paragraphs to split at are one stop, and the arrows, Home and End move in them", async () => {
    await open(); await add(book(2)); await until(() => said().includes("2 chapters"));
    await pick(1, "Split…");
    const rows = () => all("radio").filter((e) => e.closest("[aria-label='The first paragraph of the new chapter']")), stops = () => rows().flatMap((e, n) => (e.tabIndex === 0 ? [n] : [])), chosen = () => rows().findIndex((e) => e.getAttribute("aria-checked") === "true");
    const press = async (key: string) => { await act(async () => { rows()[stops()[0]!]!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); }); return [chosen(), stops(), rows().indexOf(document.activeElement as HTMLElement)]; };
    const last = rows().length - 1;
    expect([last > 5, chosen(), stops()]).toEqual([true, -1, [0]]);
    for (const [key, n] of [["ArrowDown", 0], ["ArrowDown", 1], ["End", last], ["ArrowUp", last - 1], ["Home", 0], ["ArrowUp", last]] as const) expect([key, await press(key)]).toEqual([key, [n, [n], n]]);
  });
});
describe("before the start", () => {
  test("the person says once that they may test it, and their account remembers", async () => {
    at.may = false;
    await open(); await add(book(2)); await until(() => said().includes("2 chapters"));
    await step(3); expect([start().disabled, said().includes("Confirm that you may test this text.")]).toEqual([true, true]);
    await step(1); at.call.mockImplementation(async (_fn: string, { on }: { on: boolean }) => { at.may = on; });
    await click("checkbox", /^I may test the texts I add/); await paused(5);
    expect(at.call.mock.calls).toEqual([["assets.setMayTest", { on: true }]]);
    await step(3); expect(start().disabled).toBe(false);
  });
  test("a 90,000-word novel with 10 readers says its credits, and the limit makes room for them", async () => {
    await open(); await add(book(40, 2250)); await until(() => said().includes("40 chapters")); await typeIn("Title", "Salt Road");
    const asked = (await import("@/lib/writing-draft")).costAsked(draft.now)!, likely = readingCost(readingOf(USE as never, { ...asked, parts: asked.works[0]! }), 10).likely, credits = Math.round(likely * 100);
    expect(credits).toBeGreaterThan(2000);
    await step(3);
    expect(said()).toMatch(new RegExp(`About ${Math.floor(credits / 1000)},\\d{3} credits`));
    expect(document.querySelector<HTMLInputElement>("input[aria-label='Credits to pause and ask at']")!.value.replace(/\D/g, "")).toBe(String(roomFor(likely) * 100));
    expect(said()).toContain("Higher than your usual 2,000 credits, because this text is long");
    expect(said()).not.toContain("$");
  }, 20_000);
  test("a start stores the text and the first look, and names only their files", async () => {
    await open(); await add(book(3)); await until(() => said().includes("3 chapters")); await typeIn("Title", "Salt Road"); await typeIn("Line on the cover", "Two sisters, one lorry");
    const key = draft.now.subject!.work;
    await step(3); await act(async () => start().click()); await until(() => at.call.mock.calls.some(([fn]) => fn === "tests.start"));
    expect(at.sent.map((f) => f.name)).toEqual(["material.json", "first-1.jpg", "first-2.jpg", "first-3.jpg", "first-4.jpg", "first-5.jpg", "first-6.jpg"]);
    const got = at.call.mock.calls.find(([fn]) => fn === "tests.start")![1] as Record<string, unknown>;
    expect(got).toMatchObject({ team: "t1", count: 10, mode: "motivation", url: "", project: "My tests", subject: { type: "story", title: "Salt Road", files: at.sent.map((_, i) => `id-${i + 1}`), fields: { form: "novel", line: "Two sisters, one lorry", words: expect.stringMatching(/^\d+$/) } } });
    expect(JSON.stringify(got)).not.toContain("lorry left the yard");
    // It has gone from the form and from this browser.
    const { workOf } = await import("@/lib/works");
    expect([draft.now.type, draft.now.subject, workOf(key), at.kept.size]).toEqual(["website", undefined, { name: "" }, 0]);
  });
  test("a start that fails keeps the text, and the next try sends nothing twice", async () => {
    await open(); await add(book(3)); await until(() => said().includes("3 chapters"));
    at.call.mockRejectedValueOnce(new Error("20 tests are waiting already. Let some finish first."));
    await step(3); await act(async () => start().click()); await until(() => said().includes("20 tests are waiting already."));
    await act(async () => start().click()); await until(() => at.call.mock.calls.filter(([fn]) => fn === "tests.start").length === 2);
    expect(at.sent).toHaveLength(1);
  });
  test("an older Mac app doesn't play it, and says so", async () => {
    Object.assign(at, { mac: true, info: { version: "2.0.0" } });
    await open(); await step(3);
    expect(said()).toContain("Update climbOS to play"); expect(said()).not.toContain("This Mac");
  });
});
describe("this browser", () => {
  test("keeps the text and what was typed, brings both back, and lets the person clear them", async () => {
    await open(); await add(book(3)); await until(() => said().includes("3 chapters")); await typeIn("Title", "Salt Road");
    await until(() => (at.kept.get("u1:t1:story") as { title: string }[] | undefined)?.[0]?.title === "Salt Road");
    await until(() => said().includes("Kept in this browser only, until you start the test."));
    // Loaded again: the draft is gone, the text isn't.
    await clear(); await open(); await until(() => said().includes("3 chapters"));
    expect([draft.now.subject!.title, said().includes("salt-road.txt")]).toEqual(["Salt Road", true]);
    await click("button", "Clear the text"); await until(() => Boolean(find("button", "Clear"))); await click("button", "Clear");
    await until(() => !at.kept.size); expect([draft.now.subject!.title, said().includes("3 chapters")]).toEqual(["", false]);
  });
  test("that keeps nothing says so", async () => { at.keeps = false; await open(); await add(book(2)); await until(() => said().includes("Kept until you close this page.")); });
});
test("up to three versions of one form, each with its own text and title", async () => {
  await open(); await add(book(2)); await until(() => said().includes("2 chapters")); await typeIn("Title", "Salt Road");
  // One form, however often it is drawn.
  expect(all("radiogroup").filter((e) => e.getAttribute("aria-label") === "What it is")).toHaveLength(1);
  await click("button", "Add a version"); await click("button", "Add a version");
  expect([find("button", "Add a version"), said().includes("Version B"), said().includes("Version C")]).toEqual([undefined, true, true]);
  expect(draft.now.versions!.map((v) => [v.title, v.work])).toEqual([["Salt Road", undefined], ["Salt Road", undefined]]);
  await step(3); expect(said()).toContain("Version B: Add the text to test.");
  await step(1); await click("button", "Remove version C"); expect(draft.now.versions).toHaveLength(1);
});
test("an ad has no first look, no genre and no cover", async () => {
  await open("videoScript"); await click("radio", "Ad");
  expect(said()).toContain("Name of this test"); expect(said()).toContain("aren’t told it. It names the test in your lists.");
  for (const no of ["made-up", "Topic", "Thumbnail"]) expect(said()).not.toContain(no);
});
test("the four types stand in a group of their own", async () => {
  await open(); await click("tab", "Writing");
  expect(all("radio").map((e) => e.textContent).filter((t) => /^(Story|Script|Video script|Article)(Novel|Film|Video|Article)/.test(t ?? ""))).toEqual(["StoryNovel, short story", "ScriptFilm, TV or stage", "Video scriptVideo, podcast, ad", "ArticleArticle, essay, post"]);
});
