// @vitest-environment happy-dom
// Saving a copy of a website and testing it, in New test in the Mac app. In a browser, and in an older app, nothing of it is there.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { costsOf } from "@/lib/costs";
import { clear, click, draw, find, said } from "./dom.fixture";

const USE = Object.fromEntries(["people", "visitors", "report", "prepare", "situations", "check"].map((k) => [k, "claude-opus-5-5"])), ALL = { version: "9", pages: true, more: true, screenReader: true, confirm: true, panels: true, reads: true, copies: true, carriesOn: true };
const at = vi.hoisted(() => ({ mac: true, info: null as unknown, copy: null as unknown, calls: [] as [string, Record<string, unknown>][], asked: [] as Record<string, unknown>[], answer: (async () => null) as (a: Record<string, unknown>) => Promise<unknown>, played: [] as string[] }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams("step=3"), usePathname: () => "/app/new" }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => at.mac, useMacInfo: () => (at.mac ? at.info : null), useMacSignIns: () => ({ hosts: [], again: () => {} }), playHere: async (_: string, uuid: string) => { at.played.push(uuid); }, askMac: async (_: string, a: Record<string, unknown>) => { at.asked.push(a); return await at.answer(a); } }));
vi.mock("@/lib/call", async (original) => ({
  ...(await original<object>()), refresh: () => {}, call: async (fn: string, args: Record<string, unknown>) => { at.calls.push([fn, args]); return fn === "copies.uploadUrl" ? "https://store.example/up" : fn === "copies.add" ? "c1" : { uuid: "r1", status: "queued", pair: null }; },
  useData: (fn: string, args: Record<string, unknown> | null) => ({ data: args ? ({ "projects.names": { names: [], last: { any: null, types: [] } }, "teams.get": { defaults: { spendLimit: 20_000_000, visitorCount: 10, parallel: 2 }, use: USE, models: false, pays: "credit", costs: costsOf(USE as never) }, "credits.balance": { balance: 1e9, held: 0 }, "localMcp.status": { on: true, canStart: false, seen: null, waiting: 0, here: true }, "copies.ofHost": at.copy } as Record<string, unknown>)[fn] : undefined, error: undefined }),
  useAct: () => ({ busy: false, error: null, setError: () => {}, act: async (work: () => Promise<void>) => { await work(); return true; } }),
}));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "owner", me: { id: "u1", staff: false } }) }));
vi.mock("./mac-app", async (original) => ({ ...(await original<object>()), useLocalMcpKnown: () => ({ mcp: undefined, known: true, here: true }) }));
vi.mock("./chat-app", async (original) => ({ ...(await original<object>()), useConnected: () => [] }));

const { NewTest } = await import("./new-test"), { blank, draft } = await import("./app"), { alsoOf } = await import("./new-test-copy"), { wanted } = await import("@/lib/copy-wanted");
const page = (n: number, url = `https://shop.example/${n || ""}`) => ({ n, url, title: `Page ${n}`, picture: "aGk=" }), SAVED = { id: "c1", url: "https://shop.example/", at: Date.UTC(2026, 11, 29, 12), until: Date.UTC(2027, 0, 28, 12), pages: 18, list: [{ url: "https://shop.example/", title: "Shop" }, { url: "https://shop.example/pricing", title: "Prices" }], asked: false };
const show = async (more: object = {}) => { draft.now = { ...blank(), address: "shop.example", place: "cloud", ...more }; await draw(<NewTest />); };
const pass = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); Object.assign(at, { mac: true, info: ALL, copy: null, calls: [], asked: [], answer: async () => null, played: [] }); sessionStorage.clear(); wanted.now = false; });
afterEach(async () => { await clear(); vi.useRealTimers(); });
const started = () => at.calls.find(([fn]) => fn.startsWith("tests."))?.[1];

describe("who sees it", () => {
  test("nobody in a browser, and nobody with an app that doesn't say it saves copies", async () => {
    at.copy = SAVED;
    for (const [mac, info] of [[false, null], [true, { ...ALL, copies: undefined }], [true, undefined]] as const) { Object.assign(at, { mac, info }); await show({ copy: {} }); expect(said()).not.toMatch(/saved copy|save a copy/i); await clear(); }
  });
  test("not a test of something else, nor a comparison or a schedule", async () => {
    at.copy = SAVED;
    for (const more of [{ kind: "competitor", other: "rival.example" }, { repeat: "week" }]) { await show(more); expect(said()).not.toMatch(/saved copy/i); await clear(); }
  });
});

describe("saving one", () => {
  test("asks whether the website may be tested, saves, shows every page, and sends only what is left on", async () => {
    let n = 0;
    at.answer = async (a) => a.do === "begin" ? { copy: "k1" } : a.do === "send" ? { file: "f1", url: "https://shop.example/", at: 5, asked: false, pages: [page(0), page(1), page(3)], cut: 0 } : a.do === "look" ? { stage: ++n < 2 ? "saving" : "ready", now: "/mugs", done: n < 2 ? 1 : 4, most: 25, left: 200, pages: [0, 1, 2, 3].slice(a.have as number, n < 2 ? 1 : 4).map((x) => page(x)), asked: false, missed: [], problem: null, sending: null } : null;
    await show();
    await click("button", "Save a copy…");
    expect(find("button", "Save the pages")).toHaveProperty("disabled", true);
    await click("checkbox", /^I may test this website/);
    await click("button", "Save the pages"); await act(async () => document.querySelector("form[class]:last-of-type")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(at.asked[0]).toEqual({ do: "begin", url: "https://shop.example", also: [] });
    expect(said()).toContain("Page 2 of up to 25, /mugs, about 3 minutes left");
    await pass(1100);
    expect(said()).toContain("Page 3");
    expect(find("switch", "Keep Page 0")).toBeUndefined();
    await click("switch", "Keep Page 2");
    await click("button", "Use 3 pages"); await act(async () => { [...document.querySelectorAll("form")].at(-1)!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await pass(10);
    expect(at.asked.find((a) => a.do === "send")).toEqual({ do: "send", copy: "k1", without: [2], to: "https://store.example/up" });
    expect(at.calls.find(([fn]) => fn === "copies.add")![1]).toMatchObject({ team: "t1", file: "f1", at: 5, asked: false });
    expect(draft.now.copy).toEqual({});
    expect(sessionStorage.getItem("climbos-copy")).toBeNull();
  });
  test("goes on after a reload, and says why it stopped when the website asked for proof of a person", async () => {
    sessionStorage.setItem("climbos-copy", JSON.stringify({ copy: "k1", host: "shop.example", team: "t1" }));
    at.answer = async (a) => (a.do === "look" ? { stage: "ready", now: null, done: 3, most: 25, left: null, pages: [0, 1, 2].slice(a.have as number).map((x) => page(x)), asked: true, missed: ["https://shop.example/jobs"], problem: null, sending: null } : null);
    await show(); await click("button", "Show the copy…"); await pass(10);
    expect(said()).toContain("shop.example asked for proof of a person or turned climbOS away, so climbOS stopped there. 3 pages are enough for a copy.");
    expect(said()).toContain("This page didn’t open: /jobs.");
  });
  test("opens by itself for a test that a check for robots ended", async () => { wanted.now = true; await show(); expect(said()).toContain("Save a copy of shop.example"); });
  test("reads addresses and paths, one on each line", () => { expect(alsoOf("/pricing\n\n shop.example/a \nhttps://shop.example/b\njobs", "https://shop.example/")).toEqual(["https://shop.example/pricing", "https://shop.example/a", "https://shop.example/b", "https://shop.example/jobs"]); });
});

describe("testing it", () => {
  test("says what it is and until when it is kept, and starts with it", async () => {
    at.copy = SAVED; await show({ copy: {} });
    expect(said()).toMatch(/Saved .*18 pages\. Cart, checkout, search and sign-in aren’t part of it\./);
    expect(said()).not.toContain("Signing in"); expect(said()).not.toContain("Repeat");
    await click("button", "Start test"); await pass(10);
    expect(started()).toMatchObject({ copy: {}, macCopies: true, signedIn: false });
  });
  test("a chosen copy that is gone starts a test of the website as it always did", async () => { await show({ copy: {} }); await click("button", "Start test"); await pass(10); expect(started()).not.toHaveProperty("copy"); });
  test("a task that needs a cart waits until it may end where the copy does", async () => {
    at.copy = SAVED; await show({ copy: {}, mode: "task", task: "Buy a mug" });
    expect(find("button", "Start test")).toHaveProperty("disabled", true);
    expect(said()).toContain("nobody could finish this task");
    await click("switch", "End the task where the copy ends");
    await click("button", "Start test"); await pass(10);
    expect(started()).toMatchObject({ copy: { ends: true } });
  });
});
