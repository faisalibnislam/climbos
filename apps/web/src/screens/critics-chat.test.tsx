// @vitest-environment happy-dom
// Marketing critics with a chat app connected to the Mac app: where it is offered, what a review and a question say while it works, going on by it or for credits, and that a browser never hears of it. Nothing is asked of a server.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { clear, click, draw, find, said } from "./dom.fixture";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const LOCAL = { on: true, canStart: true, seen: null, waiting: 0 }, APP = "Claude Desktop";
const db = { mac: true, local: LOCAL as Any, connected: [APP] as string[], balance: 1e7, review: null as Any | null, list: [] as Any[], job: null as Any | null, calls: [] as [string, Any][], asked: [] as [string, Any][], pushed: [] as string[], q: "" };
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (p: string) => { db.pushed.push(p); }, replace: () => {} }), usePathname: () => "/app/critics", useSearchParams: () => new URLSearchParams(db.q) }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => db.mac, askMac: async (name: string) => (name === "chatOpeners" ? [{ id: "c", name: "Claude", best: true }] : { version: "9", helper: "", apps: [], connected: db.connected, test: null }) }));
vi.mock("@/lib/call", async (original) => {
  const { useSyncExternalStore } = await import("react"); let n = 0; const heard = new Set<() => void>();
  const answers: Record<string, (a: Any) => unknown> = { "localMcp.status": () => db.local, "chat.job": () => db.job, "reviews.get": () => db.review, "reviews.list": () => ({ more: false, reviews: db.list }), "reviews.todo": () => null, "critics.cost": () => ({ likely: 0.4, most: 0.6 }), "critics.askCost": () => 0.03, "comments.of": () => ({ me: "u1", manages: false, people: [], threads: [] }), "ownCritics.list": () => [], "projects.names": () => ({ names: [], last: { any: null, types: [] } }), "projects.list": () => [], "briefs.list": () => [], "credits.balance": () => ({ balance: db.balance, held: 0 }), "teams.get": () => ({ pays: "credit", branding: null }) };
  return { ...(await original<object>()), refresh: () => { n++; heard.forEach((l) => l()); }, call: async (fn: string, a: Any) => { db.calls.push([fn, a]); return fn === "critics.start" ? { uuid: a.uuid } : fn === "critics.ask" ? { answer: null } : fn === "chat.job" ? db.job : null; }, useData: (fn: string, a: Any | null) => { useSyncExternalStore((l) => { heard.add(l); return () => heard.delete(l); }, () => n); if (a) db.asked.push([fn, a]); return { data: a === null ? undefined : answers[fn]?.(a) ?? undefined, error: undefined }; } };
});
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "member", me: { staff: false, teams: [{ id: "t1", name: "Team", tools: ["critics"] }] } }) }));
const { refresh } = await import("@/lib/call"), { NewReview, reviewDraft, blankReview } = await import("./critics-new"), { ReviewPage } = await import("./critics-review"), { Reviews } = await import("./critics");

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); }), sent = (fn: string) => db.calls.filter(([f]) => f === fn).map(([, a]) => a), choose = async (label: string, title: RegExp) => { await click("combobox", label); await settle(); await click("option", title); await settle(); };
const silent = () => expect(said()).not.toMatch(/Claude Desktop|ChatGPT|chat app|own plan|\bMac\b|next_job/i);
const TEXT = "Warm jackets for walkers. From $89.", point = { kind: "change", title: "Say who it is for", why: "w", do: "d", quote: "Warm jackets", screen: "", effort: "day" }, take = (critic: string) => ({ critic, body: JSON.stringify({ critic, verdict: "v", first: "f", points: [point] }) });
const SPLIT = [{ topic: "The price", first: { critic: "copy", says: "Late" }, second: { critic: "offer", says: "First" }, settles: "" }], advice = (disagreements: Any[] = []) => JSON.stringify({ do_first: "Name the reader", why: "w", rests_on: ["copy 1"], next: [], disagreements, agree: [], watch: "" });
const J = { uuid: "j1", mine: true, by: "Ann", mayStop: true }, review = (x: Any = {}) => ({ uuid: "r1", title: "Spring ad", kind: "text", host: null, project: null, createdAt: 1, status: "working", error: null, by: "Ann", share: null, mayDelete: true, points: null, marks: {}, useful: {}, own: [], questions: [], replies: [], follows: null, before: null, compared: null, left: [], more: null, seats: ["copy", "offer"], ask: JSON.stringify({ kind: "text", form: "ad", text: TEXT }), material: JSON.stringify({ title: "", text: TEXT, shots: [] }), shots: [], takes: [take("copy")], advice: null, chat: APP, job: J, made: [APP], ...x });
const done = (x: Any = {}) => review({ status: "done", takes: [take("copy"), take("offer")], advice: advice(SPLIT), job: null, ...x });
beforeEach(() => { Object.assign(db, { mac: true, local: LOCAL, connected: [APP], balance: 1e7, review: review(), list: [], job: { uuid: "j1", app: APP, status: "waiting", step: 0, steps: 3, result: null, error: null }, calls: [], asked: [], pushed: [], q: "step=3" }); localStorage.clear(); reviewDraft.now = { ...blankReview(), kind: "text", form: "ad", text: TEXT }; });
afterEach(clear);

describe("New review", () => {
  test("offers the connected chat app, without an estimate, also to a team without credits", async () => {
    db.balance = 0; await draw(<NewReview />); await settle(); expect(said()).toContain("Claude Desktop plays every critic on your own plan. No credits are used."); expect(said()).toContain("No credits, on your Claude Desktop plan"); expect(said()).not.toMatch(/\d+ credits/); expect(said()).not.toContain("no credits left"); expect(db.asked.some(([f]) => f === "critics.cost")).toBe(false);
    await click("button", "Start review"); expect(sent("critics.start")).toMatchObject([{ chat: APP, ask: { kind: "text" } }]);
  });
  test("climbOS in its place has its price, and is remembered", async () => { await draw(<NewReview />); await settle(); await choose("AI", /^climbOS/); expect(said()).toContain("about 40 credits"); await click("button", "Start review"); expect(sent("critics.start")[0]).not.toHaveProperty("chat"); await clear(); reviewDraft.now = { ...blankReview(), kind: "text", text: TEXT }; await draw(<NewReview />); await settle(); expect(said()).toContain("about 40 credits"); });
  test("a browser hears nothing of it", async () => { db.mac = false; await draw(<NewReview />); await settle(); silent(); expect(find("combobox", "AI")).toBeUndefined(); expect(said()).toContain("about 40 credits"); });
});

describe("a review", () => {
  test("that waits says what to paste and who has answered, and can be stopped", async () => {
    await draw(<ReviewPage id="r1" />); await settle(); expect(said()).toContain("Paste this into it:"); expect(said()).toContain("never goes on for credits by itself"); expect(said()).toContain("Done"); await click("button", "Cancel"); expect(sent("localMcp.cancel")).toMatchObject([{ uuid: "j1" }]);
    await clear(); db.mac = false; await draw(<ReviewPage id="r1" />); await settle(); silent(); expect(said()).toContain("it goes on there"); await click("button", "Stop"); expect(sent("reviews.halt")).toEqual([{ team: "t1", uuid: "r1" }]);
  });
  test("that stopped goes on by the chat app, with those who answered, or for credits when that is chosen", async () => {
    db.review = review({ status: "stopped", job: null, seats: ["copy", "offer", "brand"], takes: [take("copy"), take("offer")], error: "Claude Desktop gave answers that couldn’t be used. Try again." }); await draw(<ReviewPage id="r1" />); await settle(); expect(said()).toContain("No credits are used."); await click("button", "Try again"); await click("button", "Finish with these 2");
    expect(sent("critics.again")).toEqual([{ team: "t1", uuid: "r1", chat: APP }, { team: "t1", uuid: "r1", without: true, chat: APP }]); await choose("Done by", /^climbOS/); expect(said()).toContain("It takes about 40 credits."); await click("button", "Try again"); expect(sent("critics.again")[2]).toEqual({ team: "t1", uuid: "r1", credit: true });
    await clear(); db.mac = false; await draw(<ReviewPage id="r1" />); await settle(); silent(); expect(said()).toContain("It takes about 40 credits."); await click("button", "Try again"); expect(sent("critics.again")[3]).toEqual({ team: "t1", uuid: "r1", credit: true });
  });
  test("with its advice is read while the rest waits, once on the page, and the rest can be tried again", async () => {
    db.review = done({ left: ["reply:0:copy", "compared"], more: "working", job: J }); await draw(<ReviewPage id="r1" />); await settle(); expect(said()).toContain("Name the reader"); expect(said().match(/Paste this into it:/g)).toHaveLength(1); expect(said()).toContain("They haven’t answered each other yet."); await clear();
    db.review = done({ left: ["reply:0:copy"], more: "stopped" }); await draw(<ReviewPage id="r1" />); await settle(); await click("button", "Try again"); expect(sent("critics.again")).toEqual([{ team: "t1", uuid: "r1", chat: APP }]); await clear();
    db.review = done({ made: [APP, "ChatGPT"] }); await draw(<ReviewPage id="r1" />); await settle(); expect(said()).toContain("Done by Claude Desktop and ChatGPT"); await clear(); db.mac = false; await draw(<ReviewPage id="r1" />); await settle(); silent();
  });
  test("in the list says what it waits for, in a browser without naming it", async () => {
    db.list = [{ uuid: "r1", title: "Spring ad", kind: "text", host: null, project: null, status: "working", seats: ["copy", "offer"], own: [], answered: 0, chat: APP, first: null, points: null, by: "Ann", createdAt: 1, mayDelete: true }]; await draw(<Reviews />); await settle(); expect(said()).toContain("Waiting for Claude Desktop"); await clear(); db.mac = false; await draw(<Reviews />); await settle(); silent(); expect(said()).toContain("Not done yet");
  });
});

describe("asking a critic", () => {
  const write = async (value: string) => { const e = document.querySelector<HTMLTextAreaElement>("textarea[aria-label='Question to Tess']")!; await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(e, value); e.dispatchEvent(new Event("input", { bubbles: true })); }); };
  const waiting = { id: "q1", critic: "copy", point: null, question: "What instead?", answer: null, by: "Ann", at: 1, chat: APP, job: J };
  test("goes to the chat app without a price, and waits below the answer", async () => {
    db.review = done(); await draw(<ReviewPage id="r1" />); await settle(); await click("button", "Ask Tess"); await settle(); expect(said()).toContain("No credits, on your Claude Desktop plan"); expect(said()).not.toMatch(/\d+ credits/); await write("What instead?"); await click("button", "Send question"); expect(sent("critics.ask")).toMatchObject([{ critic: "copy", question: "What instead?", chat: APP }]);
    db.review = done({ questions: [waiting] }); await act(async () => refresh("reviews.get")); await settle(); expect(said()).toContain("Paste this into it:");
    // It ends without an answer: the words are back in the box, with the reason.
    db.job = { ...db.job, status: "failed", error: "There is no answer to this without a promise." }; db.review = done(); await act(async () => refresh("chat.job")); await settle(); expect(said()).toContain("There is no answer to this without a promise."); expect(document.querySelector<HTMLTextAreaElement>("textarea[aria-label='Question to Tess']")!.value).toBe("What instead?");
  });
  test("costs credits when climbOS is chosen, and in a browser", async () => {
    db.review = done(); await draw(<ReviewPage id="r1" />); await settle(); await click("button", "Ask Tess"); await settle(); await choose("Done by", /^climbOS/); expect(said()).toContain("Takes about 3 credits"); await write("Why?"); await click("button", "Send question"); expect(sent("critics.ask")[0]).not.toHaveProperty("chat"); await clear();
    db.mac = false; db.review = done({ questions: [{ ...waiting, job: { ...J, mine: false, by: "Mia" } }] }); await draw(<ReviewPage id="r1" />); await settle(); silent(); expect(said()).toContain("Mia is having this question answered."); await click("button", "Stop"); expect(sent("reviews.halt")).toEqual([{ team: "t1", uuid: "r1", id: "q1" }]);
  });
});
