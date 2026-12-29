// @vitest-environment happy-dom
// The desk tools and the draft of a brief with a chat app connected to the Mac app: where it is offered, what the page says while it works, and that a browser never hears of it. Nothing is asked of a server.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { clear, click, draw, find, said } from "./dom.fixture";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const LOCAL = { on: true, canStart: true, seen: null, waiting: 0 }, APP = "Claude Desktop";
const db = { mac: true, local: LOCAL as Any, connected: [APP] as string[], role: "member", balance: 1e7, work: null as Any | null, list: [] as Any[], brief: null as Any | null, job: null as Any | null, calls: [] as [string, Any][], asked: [] as [string, Any][], pushed: [] as string[] };
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (p: string) => { db.pushed.push(p); }, replace: () => {} }), usePathname: () => "/app/copy", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => db.mac, askMac: async (name: string) => (name === "chatOpeners" ? [{ id: "c", name: "Claude", best: true }] : { version: "9", helper: "", apps: [], connected: db.connected, test: null }) }));
vi.mock("@/lib/call", async (original) => {
  const { useSyncExternalStore } = await import("react"); let n = 0; const heard = new Set<() => void>();
  const answers: Record<string, (a: Any) => unknown> = { "localMcp.status": () => db.local, "chat.job": () => db.job, "desk.get": () => db.work, "desk.list": () => ({ more: false, works: db.list }), "desk.cost": () => 0.07, "briefs.get": () => db.brief, "briefs.draft": () => ({ cost: 0.08 }), "projects.names": () => ({ names: [], last: { any: null, types: [] } }), "projects.list": () => [], "credits.balance": () => ({ balance: db.balance, held: 0 }), "teams.get": () => ({ pays: "credit", branding: null }) };
  return { ...(await original<object>()), refresh: () => { n++; heard.forEach((l) => l()); }, call: async (fn: string, a: Any) => { db.calls.push([fn, a]); return fn === "desk.start" ? { uuid: a.uuid } : null; }, useData: (fn: string, a: Any | null) => { useSyncExternalStore((l) => { heard.add(l); return () => heard.delete(l); }, () => n); if (a) db.asked.push([fn, a]); return { data: a === null ? undefined : answers[fn]?.(a) ?? undefined, error: undefined }; } };
});
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: db.role, me: { staff: false, teams: [{ id: "t1", name: "Team", tools: ["critics", "voice", "copy"] }] } }) }));
const { refresh } = await import("@/lib/call"), { NewCopy } = await import("./copy-new"), { copyDraft, blankCopy } = await import("@/lib/copy-draft"), { CopyPage } = await import("./copy"), { DeskResults } = await import("./desk"), { BriefTab } = await import("./brief");

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); }), sent = (fn: string) => db.calls.filter(([f]) => f === fn).map(([, a]) => a), choose = async (label: string, title: RegExp) => { await click("combobox", label); await settle(); await click("option", title); await settle(); };
/** Nothing on the page says that there is a Mac app, a chat app or a plan of one's own. */
const silent = () => expect(said()).not.toMatch(/Claude Desktop|ChatGPT|chat app|own plan|\bMac\b|next_job/i);
const work = (x: Any = {}) => ({ uuid: "w1", tool: "copy", title: "Spring letter", host: null, project: null, createdAt: 1, status: "working", error: null, by: "Ann", share: null, mayDelete: true, ask: JSON.stringify({ form: "email", goal: "Sell" }), material: JSON.stringify({ text: "We offer solutions." }), body: null, choices: null, chat: APP, job: { uuid: "j1", mine: true, by: "Ann", mayStop: true }, ...x });
const job = (x: Any = {}) => ({ uuid: "j1", app: APP, status: "waiting", step: 0, steps: 1, result: null, error: null, ...x });
const brief = (x: Any = {}) => ({ brief: {}, updatedAt: null, by: null, drafting: false, drafted: false, website: true, error: null, chat: null, job: null, ...x });
beforeEach(() => { Object.assign(db, { mac: true, local: LOCAL, connected: [APP], role: "member", balance: 1e7, work: work(), list: [], brief: brief(), job: job(), calls: [], asked: [], pushed: [] }); localStorage.clear(); copyDraft.now = { ...blankCopy(), text: "We offer solutions.", goal: "Sell" }; });
afterEach(clear);

describe("the form", () => {
  test("offers the connected chat app, without a price, and starts it there", async () => {
    await draw(<NewCopy />); await settle(); expect(said()).toContain("Claude Desktop does it on your own plan. No credits are used."); expect(said()).toContain("No credits"); expect(said()).toContain("On your Claude Desktop plan"); expect(said()).not.toMatch(/\d+ credits/); expect(db.asked.filter(([f]) => f === "desk.cost" ).length).toBe(0);
    await click("button", /^Start/); expect(sent("desk.start")).toMatchObject([{ tool: "copy", chat: APP }]); expect(db.pushed[0]).toMatch(/^\/app\/copy\/results\//);
  });
  test("climbOS can be chosen in its place, for its price, and that is remembered on this Mac", async () => {
    await draw(<NewCopy />); await settle(); await choose("AI", /^climbOS/); expect(said()).toMatch(/7 credits/); expect(said()).not.toContain("own plan. No credits"); await click("button", /^Start/); expect(sent("desk.start")[0]).not.toHaveProperty("chat");
    await clear(); await draw(<NewCopy />); await settle(); expect(said()).toMatch(/7 credits/);
  });
  test("a team without credits can still have a chat app do it", async () => { db.balance = 0; await draw(<NewCopy />); await settle(); expect(said()).not.toContain("no credits left"); expect(find("button", /^Start/)!.hasAttribute("disabled")).toBe(false); await choose("AI", /^climbOS/); expect(said()).toContain("This team has no credits left"); });
  test("isn't there without a connected chat app, where it isn't allowed, and in a browser", async () => {
    for (const x of [{ connected: [] }, { local: { on: false } }, { mac: false }]) { Object.assign(db, { mac: true, local: LOCAL, connected: [APP], calls: [] }, x); await draw(<NewCopy />); await settle(); expect(find("combobox", "AI")).toBeUndefined(); silent(); expect(said()).toMatch(/7 credits/); await click("button", /^Start/); expect(sent("desk.start")[0]).not.toHaveProperty("chat"); copyDraft.now = { ...blankCopy(), text: "We offer solutions.", goal: "Sell" }; await clear(); }
  });
  test("nothing that takes credits starts before it is known whether one is connected", async () => { db.local = undefined as never; await draw(<NewCopy />); await settle(); expect(find("button", /^Start/)!.hasAttribute("disabled")).toBe(true); });
});

describe("its page", () => {
  test("says who does it and what to paste, and offers to stop", async () => {
    await draw(<CopyPage id="w1" />); await settle(); expect(said()).toContain("Waiting for Claude Desktop. Paste this into it:"); expect(said()).toContain("call next_job"); expect(find("button", "Open Claude")).toBeTruthy(); expect(said()).toContain("never goes on for credits by itself");
    await click("button", "Cancel"); expect(sent("localMcp.cancel")).toMatchObject([{ uuid: "j1" }]);
    db.job = job({ status: "working", step: 1, steps: 2 }); await act(async () => refresh("chat.job")); expect(said()).toContain("Claude Desktop is on question 2 of about 2.");
  });
  test("while the page is read first, it says so", async () => { db.work = work({ job: null, material: null, ask: JSON.stringify({ form: "page", url: "https://a.example/", goal: "Sell" }) }); await draw(<CopyPage id="w1" />); await settle(); expect(said()).toContain("Reading the page"); expect(said()).not.toContain("Paste this"); });
  test("in a browser, or for somebody else, it only says that it isn't done, and who may stops it", async () => {
    db.mac = false; await draw(<CopyPage id="w1" />); await settle(); silent(); expect(said()).toContain("You started this on another device, and it goes on there."); await click("button", "Stop"); expect(sent("desk.halt")).toEqual([{ team: "t1", uuid: "w1" }]); await clear();
    db.work = work({ job: { uuid: "j1", mine: false, by: "Mia", mayStop: false } }); await draw(<CopyPage id="w1" />); await settle(); silent(); expect(said()).toContain("Mia is having this done."); expect(find("button", "Stop")).toBeUndefined();
  });
  test("one that stopped goes on with the chat app, or for credits when that is chosen and said", async () => {
    db.work = work({ status: "stopped", job: null, error: "Claude Desktop gave answers that couldn’t be used. Try again." }); await draw(<CopyPage id="w1" />); await settle(); await click("button", "Try again"); expect(sent("desk.again")).toEqual([{ team: "t1", uuid: "w1", chat: APP }]);
    await choose("Done by", /^climbOS/); expect(said()).toMatch(/It takes about 7 credits/); await click("button", "Try again"); expect(sent("desk.again")[1]).toEqual({ team: "t1", uuid: "w1", credit: true });
  });
  test("one that stopped on climbOS stays there unless somebody chooses, and in a browser the price is said before a chat app's work costs credits", async () => {
    db.work = work({ status: "stopped", job: null, chat: null, error: "Claude is busy." }); await draw(<CopyPage id="w1" />); await settle(); await click("button", "Try again"); expect(sent("desk.again")).toEqual([{ team: "t1", uuid: "w1" }]); await clear();
    db.mac = false; db.calls = []; db.work = work({ status: "stopped", job: null, error: null }); await draw(<CopyPage id="w1" />); await settle(); silent(); expect(said()).toMatch(/It takes about 7 credits/); await click("button", "Try again"); expect(sent("desk.again")).toEqual([{ team: "t1", uuid: "w1", credit: true }]);
  });
  test("in the list it says what it waits for, in a browser without naming it", async () => {
    db.list = [{ uuid: "w1", tool: "copy", title: "Spring letter", host: null, project: null, status: "working", chat: APP, first: null, by: "Ann", createdAt: 1, mayDelete: true }]; await draw(<DeskResults tool="copy" />); await settle(); expect(said()).toContain("Waiting for Claude Desktop"); await clear(); db.mac = false; await draw(<DeskResults tool="copy" />); await settle(); silent(); expect(said()).toContain("Not done yet");
  });
});

describe("the draft of a brief", () => {
  const tab = () => <BriefTab host="shop.example" />;
  test("is written by the chat app without a price, and its page shows the way", async () => {
    await draw(tab()); await settle(); expect(said()).toContain("No credits, on your Claude Desktop plan"); expect(said()).not.toMatch(/\d+ credits/); await click("button", "Draft from website"); expect(sent("briefs.draft")).toEqual([{ team: "t1", host: "shop.example", go: true, chat: APP }]);
    db.brief = brief({ drafting: true, chat: APP }); await act(async () => refresh("briefs.get")); expect(said()).toContain("Reading up to five pages"); db.brief = brief({ drafting: true, chat: APP, job: { uuid: "j1", mine: true, by: "Ann", mayStop: true } }); await act(async () => refresh("briefs.get")); await settle(); expect(said()).toContain("Paste this into it:"); expect(find("button", "Draft from website")!.hasAttribute("disabled")).toBe(true);
    db.brief = brief({ error: "Claude Desktop gave answers that couldn’t be used. Try again." }); await act(async () => refresh("briefs.get")); expect(said()).toContain("couldn’t be used");
  });
  test("costs credits when climbOS is chosen", async () => { await draw(tab()); await settle(); await choose("Done by", /^climbOS/); expect(said()).toMatch(/8 credits/); await click("button", "Draft from website"); expect(sent("briefs.draft")[0]).not.toHaveProperty("chat"); });
  test("in a browser nothing of it shows, and one that waits can be stopped", async () => {
    db.mac = false; await draw(tab()); await settle(); silent(); expect(said()).toMatch(/8 credits/); db.brief = brief({ drafting: true, chat: APP, job: { uuid: "j1", mine: false, by: "Mia", mayStop: true } }); await act(async () => refresh("briefs.get")); silent(); expect(said()).toContain("Mia is having this draft written."); await click("button", "Stop"); expect(sent("briefs.halt")).toEqual([{ team: "t1", host: "shop.example" }]);
  });
});
