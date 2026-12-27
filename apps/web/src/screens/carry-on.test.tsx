// @vitest-environment happy-dom
// The Mac app goes on by itself with a test that waited for this Mac, and says so in one line. It never takes a second one, nor one that this Mac plays already.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { clear, draw, said } from "./dom.fixture";

const at = vi.hoisted(() => ({ mac: true, info: null as unknown, playing: null as string | null, waits: {} as unknown, played: [] as string[], fails: false, asked: [] as unknown[] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => at.mac, useMacInfo: () => (at.mac ? at.info : null), askMac: async (name: string) => { expect(name).toBe("playing"); return at.playing; }, playHere: async (_: string, uuid: string) => { at.played.push(uuid); if (at.fails) throw new Error("This Mac is busy with another test."); } }));
vi.mock("@/lib/call", async (original) => ({ ...(await original<object>()), refresh: () => {}, call: async (fn: string, args: unknown) => { expect(fn).toBe("runs.forMac"); at.asked.push(args); return at.waits; } }));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1" }) }));
const { CarryOn } = await import("./carry-on");

const paused = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const open = async () => { await draw(<CarryOn />); await paused(10); };
beforeEach(() => { vi.useFakeTimers(); Object.assign(at, { mac: true, info: { version: "9", carriesOn: true, mac: "mac-a", reads: true, battle: true }, playing: null, fails: false, waits: { next: { uuid: "u1", what: "Salt Road" }, chat: null } }); at.played.length = at.asked.length = 0; });
afterEach(async () => { await clear(); vi.useRealTimers(); });

describe("a test that waited for this Mac", () => {
  test("goes on when the app opens, and one line says so", async () => {
    await open();
    expect(at.asked).toEqual([{ team: "t1", mac: "mac-a", plays: ["reads", "battle"] }]); expect(at.played).toEqual(["u1"]);
    expect(said()).toContain("Going on with “Salt Road” on this Mac.");
    expect(document.querySelector("a")!.getAttribute("href")).toBe("/app/tests/u1");
  });
  test("goes on when the Mac wakes, and the next version once this one is done", async () => {
    at.waits = { next: null, chat: null }; await open(); expect(at.played).toEqual([]);
    at.waits = { next: { uuid: "u2", what: "B" }, chat: null };
    await act(async () => { window.dispatchEvent(new Event("climbos-wake")); }); await paused(10);
    expect(at.played).toEqual(["u2"]);
    at.waits = { next: { uuid: "u3", what: "C" }, chat: null }; await paused(30_000);
    expect(at.played).toEqual(["u2", "u3"]);
  });
  test("is left alone while this Mac plays one", async () => {
    at.playing = "u9"; await open(); await paused(60_000);
    expect([at.asked, at.played]).toEqual([[], []]);
  });
  test("isn't tried again and again when it can't go on", async () => {
    at.fails = true; await open(); await paused(120_000); expect(at.played).toEqual(["u1"]); expect(said()).not.toContain("Going on");
    await paused(4 * 60_000); expect(at.played).toEqual(["u1", "u1"]);
  });
  test("for a chat app is only named, once: nobody but the person can call it", async () => {
    at.waits = { next: null, chat: { uuid: "u4", what: "Salt Road", app: "Claude Desktop" } }; await open();
    expect(at.played).toEqual([]); expect(said()).toContain("“Salt Road” waits for Claude Desktop.");
    await paused(20_000); expect(said()).not.toContain("waits for"); await paused(60_000); expect(said()).not.toContain("waits for");
  });
  test("stays where it is with an older app, and in a browser", async () => {
    at.info = { version: "8" }; await open(); await clear();
    at.mac = false; await open(); expect([at.asked, at.played]).toEqual([[], []]);
  });
});
