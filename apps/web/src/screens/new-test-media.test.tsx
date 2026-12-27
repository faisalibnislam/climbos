// @vitest-environment happy-dom
// New test for a video, a song or a recording: every state of the file and of a link, the listening on a line of its own, what Start waits for, and that leaving the page asks first. Nothing leaves this file.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { costsOf, readingOf } from "@/lib/costs";
import { readingCost, roomFor } from "@/lib/more-cost";
import { all, clear, click, draw, find, said, type as typeIn, waits } from "./dom.fixture";

// These types aren't open yet; this is what a developer's own computer says.
vi.hoisted(() => { process.env.CLIMBOS_COMING = "1"; });
const USE = Object.fromEntries(["people", "visitors", "report", "prepare", "situations", "check"].map((k) => [k, "claude-opus-5-5"]));
const at = vi.hoisted(() => ({ q: "", may: false, pays: "credit", balance: 90_000_000, held: 0, about: { ready: true, links: true }, went: [] as string[], mac: false, info: null as unknown, slow: null as Promise<unknown> | null, call: vi.fn(), sent: [] as { name: string; type: string }[], kept: new Map<string, unknown>(), keeps: true }));
const answer = (fn: string, args: never): unknown => {
  const a = args as { type: "video"; form: string; looks: boolean; works: { bytes: number }[][]; seconds: number[] };
  return ({ "projects.names": () => ({ names: [], last: { any: null, types: [] } }), "teams.get": () => ({ defaults: { spendLimit: 20_000_000, visitorCount: 10, parallel: 2 }, use: USE, models: false, pays: at.pays, costs: costsOf(USE as never) }), "credits.balance": () => ({ balance: at.balance, held: at.held }), "assets.mayTest": () => ({ on: at.may }), "media.about": () => at.about,
    "tests.readingCost": () => a.works.map((parts, n) => readingOf(USE as never, { type: a.type, form: a.form, looks: a.looks, parts, listen: { seconds: a.seconds[n]! } })) } as Record<string, () => unknown>)[fn]?.();
};
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (to: string) => { at.went.push(to); } }), useSearchParams: () => new URLSearchParams(at.q), usePathname: () => "/app/new" }));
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
// happy-dom has no database, so this stands in for the browser's. The real one is tried in a real browser.
vi.mock("@/lib/works", async (original) => ({ ...(await original<object>()), keepWorks: async (place: string, works: { ready?: unknown; typed?: unknown }[]) => { if (!at.keeps) return false; if (works.some((w) => (w as { media?: unknown }).media !== undefined)) at.kept.set(place, works); else at.kept.delete(place); return true; }, keptWorks: async (place: string) => at.kept.get(place) ?? null }));
const prep = vi.hoisted(() => ({ made: null as unknown, asked: [] as { progress(p: number, what: string): void; done(p: unknown): void; fail(e: Error): void }[] }));
vi.mock("@/lib/prepare/media", () => ({ prepareMedia: (_: File, __: object, on: { signal: AbortSignal; progress(p: number, what: string): void }) => new Promise((done, fail) => { on.signal.addEventListener("abort", () => fail(on.signal.reason)); prep.asked.push({ progress: on.progress, done, fail }); if (prep.made) done(prep.made); }) }));
const { blank, draft } = await import("./app"), { NewTest } = await import("./new-test"), { pickType, opened } = await import("./new-test-types"), { allowSending, stopAll } = await import("@/lib/media"), { asideOf, listeningOf } = await import("@/lib/costs"), { About } = await import("@/lib/format");

const blob = (n: number, type: string) => new Blob(["x".repeat(n)], { type });
const film = (seconds = 42, more: object = {}) => ({ seconds, width: 1080, height: 1920, clips: [{ from: 0, to: seconds, blob: blob(90, "video/mp4"), mime: "video/mp4" }], stills: [0, 3].map((t) => ({ at: t, jpeg: blob(9, "image/jpeg") })), measured: { loudness: Array(Math.ceil(seconds)).fill(0.4), quiet: [], bpm: null }, ...more });
const tune = { seconds: 240, stills: [], clips: [{ from: 0, to: 240, blob: blob(90, "audio/webm"), mime: "audio/webm" }], measured: { loudness: Array(240).fill(0.4), quiet: [], bpm: 92 } };
const paused = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const until = async (what: () => boolean) => { for (let i = 0; i < 150 && !what(); i++) await paused(20); if (!what()) throw new Error(`Still not there. The page says: ${said().slice(0, 1800)}`); };
const open = async (type: "video" | "song" | "spoken" | "audioAd" = "video") => { draft.now = pickType(blank(), type); await draw(<NewTest />); await paused(5); };
const add = async (name = "dinners.mov") => {
  const input = document.querySelector<HTMLInputElement>("[aria-label='The file'] input[type=file]")!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["film"], name)] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await paused(10);
};
const step = async (n: 1 | 2 | 3) => { at.q = n === 1 ? "" : `step=${n}`; await draw(<NewTest />); await paused(5); };
const start = () => find("button", /^Start (test|\d tests|quick check)$/) as HTMLButtonElement;
beforeEach(() => { Object.assign(at, { q: "", may: true, pays: "credit", balance: 90_000_000, held: 0, about: { ready: true, links: true }, mac: false, info: null, slow: null, keeps: true }); at.went.length = 0; at.sent.length = 0; at.kept.clear(); prep.asked.length = 0; prep.made = film(); at.call.mockReset(); at.call.mockImplementation(async (fn: string) => (fn === "media.link" ? { id: "dQw4w9WgXcQ", title: "One hour", by: "Ann Cooks", picture: null } : { uuid: "r1", status: "queued" })); opened.tab = null; vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }); });
afterEach(async () => { await clear(); stopAll(); allowSending(false); });

describe("the file", () => {
  test("an empty form says what it takes and that the file stays here, with none of the browser's own controls", async () => {
    await open();
    for (const says of ["YouTube video", "Short", "Other video", "Add a file", "YouTube link", "MP4, MOV or WebM, up to 60 minutes", "Your file stays on this computer. Only a small copy of it is sent.", "With a title, viewers first pick among eight videos.", "Compare versions"]) expect(said()).toContain(says);
    expect(document.querySelectorAll("select, input[type=checkbox], input[type=radio]")).toHaveLength(0);
    await step(3); expect([start().disabled, said().includes("Add the video to test."), said().includes("Listening to it")]).toEqual([true, true, true]);
  });
  test("while it is prepared a bar says how far and what, and it can be stopped", async () => {
    prep.made = null; await open(); await add();
    await until(() => prep.asked.length > 0); await act(async () => { prep.asked[0]!.progress(0.42, "Making a small copy, part 2 of 3"); });
    expect(said()).toContain("Making a small copy, part 2 of 3, 42%"); expect(said()).toContain("Keep this page open.");
    expect(document.querySelector("[aria-label='Preparing the video']")).not.toBeNull();
    // Read out: that it began, that half is done, and that it is over. Never each percent.
    const heard = new Set<string>();
    for (let p = 42; p <= 100; p += 2) { await act(async () => { prep.asked[0]!.progress(p / 100, "Making a small copy, part 2 of 3"); }); all("status").forEach((e) => heard.add(e.textContent!)); }
    expect([...heard]).toEqual(["Preparing the video", "Preparing the video, half done", "Preparing the video, done"]);
    await step(3); expect([start().disabled, said().includes("Preparing the video.")]).toEqual([true, true]);
    await step(1); await click("button", "Stop"); expect(said()).toContain("Drop a file here"); expect(at.sent).toEqual([]);
  });
  test("one that can't be used says why, and one that ends early can still be tested", async () => {
    prep.made = null; await open(); await add(); await until(() => prep.asked.length > 0);
    await act(async () => { prep.asked[0]!.fail(new Error("This file is over 60 minutes long, so add a shorter part of it.")); }); await until(() => all("alert").length > 0);
    expect(said()).toContain("This file is over 60 minutes long"); await click("button", "Remove dinners.mov");
    prep.made = film(42, { missing: { seconds: 95 } }); await add(); await until(() => said().includes("The small copy has arrived"));
    expect(said()).toContain("About 95 seconds of this file can’t be used. Go on with the rest, or choose another file.");
    await step(3); expect(start().disabled).toBe(false);
  });
  test("nothing is sent before the person said that they may test it", async () => {
    at.may = false; await open(); await add(); await until(() => said().includes("It is sent once you have said below that you may test it."));
    expect(at.sent).toEqual([]); expect(said()).toContain("I may test the videos I add");
    await step(3); expect([start().disabled, said().includes("Confirm that you may test this video.")]).toEqual([true, true]);
  });
  test("when it is there it says how long it is and in how many parts people get it", async () => {
    await open(); await add(); await until(() => said().includes("The small copy has arrived"));
    expect(said()).toContain("0:42. Viewers get it in 6 parts, and can stop after any."); expect(said()).toContain("The first picture of the video");
  });
});
describe("a link", () => {
  test("is looked up, asks how long it is, and says that a file is better", async () => {
    await open(); await click("radio", "YouTube link"); await typeIn("YouTube link", "youtu.be/dQw4w9WgXcQ"); await until(() => said().includes("Ann Cooks"));
    for (const says of ["One hour", "How long is it?", "The file gives a better test, because viewers also get stills from it."]) expect(said()).toContain(says);
    expect(said()).not.toContain("Your file stays on this computer");
    // While the field still has the focus: a reason that goes only as the field is left moves Next away from under the finger.
    await act(async () => document.querySelector<HTMLInputElement>("input[aria-label='Seconds']")!.focus()); expect(said()).toContain("Type how long the video is.");
    await typeIn("Seconds", "34"); expect(document.activeElement?.getAttribute("aria-label")).toBe("Seconds"); expect(said()).not.toContain("Type how long the video is.");
    await typeIn("Seconds", ""); await typeIn("Seconds", "0"); await step(3); expect(said()).toContain("Type how long the video is.");
    await act(async () => { draft.now = { ...draft.now, subject: { ...draft.now.subject!, fields: { ...draft.now.subject!.fields, min: "12", sec: "34" } } }; }); await clear(); await step(3);
    expect(start().disabled).toBe(false); expect(said()).toContain("One hour, 12:34");
  });
  test("nothing starts while nobody can listen, and the form says so", async () => {
    at.about = { ready: false, links: true }; await open(); await add(); await until(() => said().includes("The small copy has arrived"));
    expect(said()).toContain("Video and sound can’t be tested at the moment. Try again later."); await step(3); expect(start().disabled).toBe(true);
  });
  test("isn't offered while links are off, nor for sound", async () => {
    at.about = { ready: true, links: false }; await open(); expect(said()).not.toContain("YouTube link");
    at.about = { ready: true, links: true }; await clear(); await open("song"); expect(said()).not.toContain("YouTube link");
  });
});
describe("each kind", () => {
  test("asks for what its people are told, in its own words", async () => {
    await open("song"); for (const says of ["With vocals", "Instrumental", "Artist (optional)", "What the playlist is for", "listeners first pick among eight songs"]) expect(said().toLowerCase()).toContain(says.toLowerCase());
    await clear(); await open("spoken"); expect(said()).toContain("Name of the show"); await click("radio", "Audiobook chapter"); for (const says of ["Name of the book", "Cover of the book", "With the name of the book, listeners first pick among eight audiobooks."]) expect(said()).toContain(says);
    await clear(); await open("audioAd"); for (const says of ["Jingle", "Voice-over", "Whole ad", "Whose ad is it?", "They aren’t told. At the end they say whose ad it was."]) expect(said()).toContain(says); expect(said()).not.toContain("See what they see first");
    await clear(); await open("video"); await click("radio", "Short"); expect(said()).toContain("Viewers aren’t told it. It names the test in your lists."); expect(said()).not.toContain("Thumbnail");
  });
});
const credits = (units: number) => `${Math.ceil(units * 100 - 1e-9).toLocaleString("en-US")} credits`;
test("versions are compared without a word of servers, which a browser has no other choice than", async () => {
  await open(); await click("button", "Add a version");
  expect(said()).toContain("One group meets them all, and Confirm findings is off."); expect(said()).not.toContain("climbOS servers");
});
describe("the credits", () => {
  test("that listening sets aside have to be free, without what other tests hold, unless climbOS pays", async () => {
    prep.made = film(1200); const need = asideOf(1200, "video"); Object.assign(at, { balance: Math.round(need * 1_000_000), held: 200_000 });
    await open(); await add(); await until(() => said().includes("The small copy has arrived")); await step(3);
    expect(start().disabled).toBe(true); const whole = said().match(/Estimate(?:At most [\d,]+ credits)?About ([\d,]+) credits/)![1], says = `The whole test is likely to take about ${whole} credits, and listening needs ${credits(need)} free now.`;
    expect(find("button", "Start test")!.closest("[role=group]")!.textContent).toContain(says); expect(said()).toContain(`${says} The team has ${Math.floor((need - 0.2) * 100 + 1e-6).toLocaleString("en-US")} credits free.`); expect(said()).not.toContain("missing");
    // A team's own key is Claude's, so listening needs credits all the same, and only those.
    at.pays = "key"; await clear(); await step(3); expect(start().disabled).toBe(true); expect(said()).toContain(`Listening needs ${credits(need)} free now.`); expect(said()).not.toContain("The whole test is likely");
    at.pays = "climbos"; await clear(); await step(3); expect(start().disabled).toBe(false);
    Object.assign(at, { pays: "credit", held: 0 }); await clear(); await step(3); expect([start().disabled, said().includes("free now")]).toEqual([false, false]);
  });
  test("a limit under what is set aside is asked to be higher, and the usual one never is", async () => {
    prep.made = film(3600); const need = asideOf(3600, "video"); await open(); await add(); await until(() => said().includes("The small copy has arrived")); await step(3);
    expect(start().disabled).toBe(false);
    draft.now = { ...draft.now, limit: 2 }; await clear(); await step(3);
    expect(start().disabled).toBe(true); expect(said()).toContain(`Listening to this sets aside up to ${credits(need)}, so set the limit to ${credits(need)} or more.`);
    draft.now = { ...draft.now, limit: Math.ceil(need * 100) / 100 }; await clear(); await step(3); expect(start().disabled).toBe(false);
  });
  test("are taken once when several groups meet the same song", async () => {
    prep.made = tune; await open("song"); await add("light.mp3"); await until(() => said().includes("The small copy has arrived")); draft.now = { ...draft.now, set: "built-in", sets: ["built-in", "us-professionals"] }; await clear(); await step(3);
    expect(said()).toContain("Once for all audiences, and part of the estimate."); expect(said()).toContain(About(listeningOf(240, "song")));
  });
  test("say what listening takes on a line of its own, and the estimate has it too", async () => {
    prep.made = tune; await open("song"); await add("light.mp3"); await until(() => said().includes("The small copy has arrived")); await step(3);
    expect(said()).toContain(`Listening to itOnce, and part of the estimate.Up to ${credits(asideOf(240, "song"))} are set aside until it is done. What it doesn’t take comes back.${About(listeningOf(240, "song"))}`);
  });
  test("are taken for listening also when the team's own key pays for the rest", async () => {
    at.pays = "key"; await open(); await add(); await until(() => said().includes("The small copy has arrived")); await step(3);
    expect(said()).toContain("Your team’s own key pays for the viewers. Listening takes credits.");
  });
});
describe("a start", () => {
  test("gives exactly what was prepared, and forgets it here", async () => {
    await open(); await add(); await click("radio", "Short"); await until(() => said().includes("The small copy has arrived")); await step(3); at.sent.length = 0;
    await act(async () => { start().click(); }); await until(() => at.call.mock.calls.some(([fn]) => fn === "tests.start"));
    const given = at.call.mock.calls.find(([fn]) => fn === "tests.start")![1] as { subject: { type: string; files: string[]; fields: object }; mode: string };
    expect([given.subject.type, given.subject.files.length, given.subject.fields, given.mode]).toEqual(["video", 4, { form: "short" }, "motivation"]);
    expect(at.sent).toEqual([{ name: "prepared.json", type: "application/vnd.climbos.prepared+json" }]);
  });
});
describe("leaving", () => {
  const link = () => { const a = document.createElement("a"); a.href = "/app/projects"; a.textContent = "Websites"; a.addEventListener("click", (e) => e.preventDefault()); document.body.append(a); return a; };
  test("asks first while something is prepared, with the app's own dialog, and goes only on a yes", async () => {
    prep.made = null; await open(); await add(); await until(() => prep.asked.length > 0);
    const a = link(); await act(async () => { a.click(); });
    expect(said()).toContain("Leave this page?"); expect(at.went).toEqual([]);
    await click("button", "Stay"); await until(() => !said().includes("Leave this page?")); expect(at.went).toEqual([]);
    await act(async () => { a.click(); }); await click("button", "Leave"); expect(at.went).toEqual(["/app/projects"]);
    const closing = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(closing); expect(closing.defaultPrevented).toBe(true); a.remove();
  });
  test("asks nothing once all of it is there", async () => {
    await open(); await add(); await until(() => said().includes("The small copy has arrived"));
    const a = link(); await act(async () => { a.click(); }); expect(said()).not.toContain("Leave this page?");
    const closing = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(closing); expect(closing.defaultPrevented).toBe(false); a.remove();
  });
});
test("what was typed is there after a reload, and the file is asked for by name", async () => {
  await open(); await typeIn("Title", "Five dinners"); prep.made = null; await add(); await until(() => prep.asked.length > 0); await paused(700);
  await clear(); stopAll(); await open(); await until(() => draft.now.subject?.title === "Five dinners");
  expect(said()).toContain("Add dinners.mov again. Files aren’t kept in this browser.");
});
