// @vitest-environment happy-dom
// New test in the Mac app: it starts on this Mac with the chat app that is connected, for everything they play, and what a person chooses instead holds for that one test. In a browser nothing of it is there.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { costsOf, readingOf } from "@/lib/costs";
import { clear, draw, find, said } from "./dom.fixture";

vi.hoisted(() => { process.env.CLIMBOS_COMING = "1"; });
const USE = Object.fromEntries(["people", "visitors", "report", "prepare", "situations", "check"].map((k) => [k, "claude-opus-5-5"]));
const ALL = { version: "9", pages: true, emails: true, ads: true, social: true, docs: true, more: true, screenReader: true, confirm: true, panels: true, reads: true, battle: true, carriesOn: true };
const at = vi.hoisted(() => ({ q: "step=3", mac: true, info: null as unknown, local: undefined as unknown, status: null as unknown, words: 0, film: false, call: vi.fn(), asked: [] as { fn: string; args: Record<string, unknown> }[], played: [] as string[] }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams(at.q), usePathname: () => "/app/new" }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => at.mac, useMacInfo: () => (at.mac ? at.info : null), useMacSignIns: () => ({ hosts: [], again: () => {} }), playHere: async (_: string, uuid: string) => { at.played.push(uuid); }, askMac: async (name: string) => { if (name === "chatStatus" && at.status) return at.status; throw new Error(`The app doesn't know ${name}`); } }));
vi.mock("@/lib/call", async (original) => ({
  ...(await original<object>()), call: at.call, refresh: () => {},
  useData: (fn: string, args: Record<string, unknown> | null) => {
    if (args) at.asked.push({ fn, args });
    const a = args as never as { type: "story"; form: string; looks: boolean; works: { bytes: number }[][]; mac?: boolean };
    const data = args && ({ "projects.names": () => ({ names: [], last: { any: null, types: [] } }), "teams.get": () => ({ defaults: { spendLimit: 20_000_000, visitorCount: 10, parallel: 2 }, use: USE, models: false, pays: "credit", costs: costsOf(USE as never), macCosts: costsOf(USE as never, true) }), "credits.balance": () => ({ balance: 90_000_000, held: 0 }), "assets.mayTest": () => ({ on: true }), "media.about": () => ({ ready: true, links: true }), "localMcp.status": () => at.local,
      "tests.readingCost": () => a.works.map((parts) => readingOf(USE as never, { type: a.type, form: a.form, looks: a.looks, parts, mac: a.mac, ...(at.film ? { listen: { seconds: 600 } } : {}) })) } as Record<string, () => unknown>)[fn]?.();
    return { data: data ?? undefined, error: undefined };
  },
  useAct: () => ({ busy: false, error: null, setError: () => {}, act: async (work: () => Promise<void>) => { await work(); return true; } }),
}));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "owner", me: { id: "u1", staff: false } }) }));
vi.mock("@/lib/writing-draft", async (original) => {
  const real = await original<typeof import("@/lib/writing-draft")>(), part = { bytes: 6000 };
  const laid = () => ({ parts: [{ title: "", from: 0, to: 1, text: "x" }], words: at.words, why: null, read: [part, part] });
  return { ...real, writingWhy: () => null, versionsIn: (d: { type?: string; versions?: object[] }) => (d.type === "story" ? [{}, ...(d.versions ?? [])].map((s) => ({ s, form: "novel", work: {}, laid: laid() })) : []),
    costAsked: (d: { type?: string; versions?: object[] }) => (d.type === "story" ? { type: "story", form: "novel", looks: false, works: [{}, ...(d.versions ?? [])].map(() => [part, part]) } : null),
    sendWorks: async () => ({ url: "", subject: { type: "story", title: "", files: ["m"], fields: { form: "novel" } } }) };
});
vi.mock("@/lib/media-draft", async (original) => ({ ...(await original<object>()), mediaWhy: () => null, mediaCost: (d: { type?: string }) => (d.type === "video" ? { type: "video", form: "youtube", looks: false, works: [[{ bytes: 900 }]], seconds: [600] } : null) }));
const { blank, draft } = await import("./app"), { NewTest } = await import("./new-test"), { afterStart, pickType } = await import("./new-test-types");

const ON = { on: true, canStart: true, seen: null, waiting: 0 }, claude = { version: "9", helper: "", apps: [{ app: "Claude Desktop", at: 5, tool: "next", version: "9", busy: false }], connected: ["Claude Desktop", "ChatGPT"], test: null };
const open = async (d: object) => { await clear(); draft.now = { ...draft.now, ...d }; await draw(<NewTest />); await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const site = () => ({ ...blank(), address: "https://shop.com" }), story = (more: object = {}) => ({ ...pickType(blank(), "story"), ...more });
/** What a choice on the page shows now. */
const shows = (label: string) => document.querySelector(`[aria-label="${label}"]`)?.textContent ?? null;
const start = () => find("button", /^Start (test|\d tests|quick check|both tests)$/) as HTMLButtonElement;
const sent = async () => { at.call.mockClear(); await act(async () => { start().click(); await new Promise((r) => setTimeout(r, 10)); }); return at.call.mock.calls.find(([fn]) => String(fn).startsWith("tests.start"))![1] as Record<string, unknown>; };
beforeEach(() => { Object.assign(at, { mac: true, info: ALL, local: ON, status: claude, words: 2000, film: false }); at.asked.length = at.played.length = 0; at.call.mockReset(); at.call.mockResolvedValue({ uuid: "r1", status: "queued" }); draft.now = blank(); vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }); });
afterEach(clear);

describe("a new test in the Mac app", () => {
  test("starts on this Mac with the connected chat app, for a website and for a story", async () => {
    for (const d of [site(), story()]) {
      draft.now = blank(); await open(d);
      expect(shows("AI")).toContain("Claude Desktop"); expect(said()).toContain("No credits, on your Claude Desktop plan");
      expect(await sent()).toMatchObject({ place: "mac", chat: "Claude Desktop", macReads: true, macBattles: true });
      expect(at.played.at(-1)).toBe("r1");
    }
  });
  test("starts on this Mac with paid Claude when no chat app is connected, and shows its credits, without the servers' part", async () => {
    at.status = { ...claude, apps: [], connected: [] };
    await open(story());
    expect(shows("AI")).toContain("climbOS"); expect(shows("Runs on")).toContain("This Mac");
    expect(said()).toMatch(/About \d+ credits/);
    expect(at.asked.filter((x) => x.fn === "tests.readingCost").at(-1)!.args.mac).toBe(true);
    const p = await sent(); expect(p.place).toBe("mac"); expect(p.chat).toBeUndefined();
  });
  test("starts nothing paid while it isn't known whether one is connected", async () => {
    at.local = undefined; await open(site());
    expect(start().disabled).toBe(true); expect(said()).toContain("Checking what this Mac can play.");
  });
  test("knows a chat app by its last call when the app is too old to say which are set up", async () => {
    at.status = { ...claude, connected: undefined, apps: [{ ...claude.apps[0], app: "ChatGPT", at: 9 }, claude.apps[0]] };
    await open(site()); expect(shows("AI")).toContain("ChatGPT");
  });
  test("keeps what a person chose for that test only", async () => {
    await open({ ...site(), by: null, place: "cloud" });
    expect(shows("Runs on")).toContain("climbOS servers");
    const p = await sent(); expect([p.place, p.chat]).toEqual([undefined, undefined]);
    expect([draft.now.place, draft.now.by]).toEqual([undefined, undefined]);
    const { place, by } = afterStart({ ...story(), place: "cloud", by: null }, "story"); expect([place, by]).toEqual([undefined, undefined]);
    await open(site()); expect(shows("AI")).toContain("Claude Desktop");
  });
  test("plays versions of a story there, one after another, and those of an ad on climbOS servers", async () => {
    at.status = { ...claude, apps: [], connected: [] };
    await open(story({ versions: [{ type: "story", title: "B", text: "", files: [] }] }));
    expect(shows("Runs on")).toContain("This Mac"); expect(said()).toContain("The versions play one after another."); expect(start().textContent).toBe("Start 2 tests");
    expect((await sent()).place).toBe("mac");
  });
  test("offers paid Claude for a text over 40,000 words, and says why and for how much", async () => {
    at.words = 52_310; await open(story());
    expect(shows("AI")).toBeNull();
    expect(said()).toMatch(/A chat app reads up to 40,000 words, and this text has 52,310\. climbOS’s own Claude reads it, for about \d+ credits\./);
    const p = await sent(); expect([p.place, p.chat]).toEqual(["mac", undefined]);
  });
  test("starts on climbOS servers in a team where this person's Mac can't play", async () => {
    at.local = { on: false, mac: false }; await open(site());
    expect(shows("Runs on")).toBeNull(); expect((await sent()).place).toBeUndefined();
    at.local = { on: false, mac: true }; await open(site()); expect(shows("Runs on")).toContain("This Mac"); expect((await sent()).place).toBe("mac");
  });
  test("takes credits for listening alone when a chat app plays a film, and asks for no limit", async () => {
    at.film = true; await open({ ...pickType(blank(), "video"), limit: 1 });
    expect(shows("AI")).toContain("Claude Desktop"); expect(said()).toContain("Only listening takes credits."); expect(said()).toContain("The viewersNo credits, on your Claude Desktop plan");
    expect(said()).not.toContain("Pause and ask at"); expect(said()).not.toContain("Set the limit to"); expect(said()).not.toContain("$0");
  });
  test("leaves a chat app out where it can't play: signed in, a quick check, or on the servers", async () => {
    await open({ ...site(), signedIn: true }); expect(shows("AI")).not.toContain("Claude Desktop");
    draft.now = blank(); await open({ ...site(), kind: "quick" }); expect(shows("AI")).toBeNull(); expect(shows("Runs on")).toContain("This Mac");
  });
});
test("in a browser everything is as it was", async () => {
  Object.assign(at, { mac: false }); await open(story());
  for (const no of ["AI", "Runs on"]) expect(shows(no)).toBeNull();
  expect(at.asked.filter((x) => x.fn === "tests.readingCost").at(-1)!.args).not.toHaveProperty("mac");
  expect((await sent()).place).toBeUndefined();
});
