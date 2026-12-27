// @vitest-environment happy-dom
// New test's form for a Competitor battle: where it is found, one to five competitors with names read from their pages, the wish, what it is likely to take, and the start. Nothing reaches a server.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { BATTLE_STEPS, likelyVisit, personas } from "@climbos/engine";
import { costsOf } from "@/lib/costs";
import { battleCost, roomFor } from "@/lib/more-cost";
import { MANNERS } from "@/lib/battle-form";
import { rounded } from "@/lib/format";
import { clear, click, draw, find, later, said, type, waits } from "./dom.fixture";

vi.hoisted(() => { process.env.CLIMBOS_COMING = "1"; });
const USE = Object.fromEntries(["people", "visitors", "report", "prepare", "situations", "check"].map((k) => [k, "claude-opus-5-5"]));
const at = vi.hoisted(() => ({ q: "", mac: false, info: null as unknown, limit: 20, balance: 90_000_000, sets: undefined as unknown, call: vi.fn(), played: [] as string[], went: [] as string[] }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (to: string) => { at.went.push(to); } }), useSearchParams: () => new URLSearchParams(at.q), usePathname: () => "/app/new" }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => at.mac, useMacInfo: () => (at.mac ? at.info : null), useMacSignIns: () => ({ hosts: [], again: () => {} }), playHere: async (_: string, uuid: string) => { at.played.push(uuid); } }));
vi.mock("@/lib/call", async (original) => ({
  ...(await original<object>()), call: at.call, refresh: () => {},
  useData: (fn: string, args: unknown) => ({ data: args ? ({ "projects.names": { names: [], last: { any: null, types: [] } }, "teams.get": { defaults: { spendLimit: at.limit * 1_000_000, visitorCount: 5, parallel: 2 }, use: USE, models: false, pays: "credit", costs: costsOf(USE as never), macCosts: costsOf(USE as never, true) }, "credits.balance": { balance: at.balance, held: 0 }, "runs.sets": at.sets } as Record<string, unknown>)[fn] : undefined, error: undefined }),
  useAct: () => ({ busy: false, error: null, setError: () => {}, act: async (work: () => Promise<void>) => { await work(); return true; } }),
}));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "owner", me: { id: "u1", staff: false } }) }));
const { blank, draft } = await import("./app"), { NewTest } = await import("./new-test"), { opened, pickType } = await import("./new-test-types"), { asBattle } = await import("@/lib/battle-form"), { againDraft } = await import("./new-test-types");

const open = async (step = 1) => { await clear(); at.q = step > 1 ? `step=${step}` : ""; await draw(<NewTest />); };
const filled = (others = ["quillbeck.com"], more: object = {}) => { const d = asBattle({ ...blank(), address: "larkmoor.com" }); draft.now = { ...d, battle: { ...d.battle!, others: others.map((address, n) => ({ key: `k${n}`, address, name: "" })), goal: "A present for a colleague", ...more } }; };
const leave = async (label: string) => { const e = document.querySelector<HTMLElement>(`input[aria-label="${label}"]`)!; await act(async () => { e.focus(); e.blur(); }); };
const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); };
const costs = costsOf(USE as never);
beforeEach(() => { Object.assign(at, { q: "", mac: false, info: null, limit: 20, balance: 90_000_000, sets: undefined }); at.played.length = at.went.length = 0; at.call.mockReset(); at.call.mockImplementation(async (fn: string, a: { url: string }) => (fn === "tests.siteName" ? { name: "", leads: null } : { uuid: "r1", status: "queued", a })); opened.tab = null; draft.now = blank(); history.replaceState(null, "", "/app/new"); vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }); });
afterEach(async () => { await clear(); vi.unstubAllEnvs(); });

describe("where it is", () => {
  test("under Websites, with a line of its own, and only when it can be started", async () => {
    await open(); await click("tab", "Websites");
    expect(find("button", /^Competitor battle/)!.textContent).toContain("Buyers choose between you and rivals");
    await click("button", /^Competitor battle/);
    expect(said()).toContain("What the buyer wants"); expect(find("button", /^Competitor battle/)!.getAttribute("aria-pressed")).toBe("true");
    // The comparison with a competitor is still a kind of website test.
    await click("radio", /^Website/); expect(said()).toContain("Compare with a competitor");
    await clear(); vi.stubEnv("CLIMBOS_COMING", ""); draft.now = asBattle(blank());
    await open(); await click("tab", "Websites");
    expect(find("button", /^Competitor battle/)).toBeUndefined(); expect(said()).not.toContain("What the buyer wants");
  });
  test("asks for nothing a battle can't have", async () => {
    for (const step of [1, 2, 3]) { filled(); await open(step); for (const no of ["Kind of test", "What visitors are told", "How ready they are", "Confirm findings", "Signing in", "Trial conditions", "Repeat", "Pages to check", "translated", "panel"]) expect([step, no, said().includes(no)]).toEqual([step, no, false]); }
  });
});

describe("the websites", () => {
  test("one to five competitors, and a line on manners and on what it can't tell", async () => {
    draft.now = asBattle(blank()); await open();
    expect(said()).toContain(MANNERS); expect(said()).toContain("it can’t tell how many real customers would");
    for (let n = 2; n <= 5; n++) await click("button", "Add another competitor");
    expect(document.querySelectorAll('input[aria-label^="Competitor "][inputmode="url"]')).toHaveLength(5);
    expect(find("button", "Add another competitor")).toBeUndefined();
    await click("button", "Remove competitor 5"); expect(find("button", "Add another competitor")).toBeDefined();
  });
  test("a name is read from the page, says that it is being read, and can be changed", async () => {
    draft.now = asBattle({ ...blank(), address: "larkmoor.com" }); await open();
    const answer = later<{ name: string; leads: null }>(); at.call.mockReturnValueOnce(answer.promise);
    await type("Competitor 1", "quillbeck.com"); await leave("Competitor 1");
    expect(at.call).toHaveBeenCalledWith("tests.siteName", { team: "t1", url: "https://quillbeck.com" });
    expect(waits().join()).toContain("Reading the name of quillbeck.com");
    await answer.give({ name: "Quillbeck", leads: null });
    const name = () => document.querySelector<HTMLInputElement>('input[aria-label="Name of competitor 1"]')!.value;
    expect(name()).toBe("Quillbeck");
    await type("Name of competitor 1", "Quill"); await leave("Competitor 1");
    expect(name()).toBe("Quill"); expect(at.call).toHaveBeenCalledTimes(1);
  });
  test("asks for a name for every website once an address would show whose it is", async () => {
    const holder = () => document.querySelector<HTMLInputElement>('input[aria-label="Name of competitor 1"]')!.placeholder;
    filled(); await open(); expect(holder()).toBe("Name (optional)");
    await type("Competitor 1", "93.184.216.34");
    expect(holder()).toBe("Name"); expect(said()).toContain("Give every website a name.");
    await type("Name of competitor 1", "Quillbeck"); await type("Name of your website", "Larkmoor");
    expect(said()).not.toContain("Give every website a name."); expect(said()).toContain("Buyers see names only, because one of the addresses would show whose website it is.");
  });
  test("a page that can't be read leaves the name to the person", async () => {
    draft.now = asBattle(blank()); await open(); at.call.mockRejectedValueOnce(new Error("offline"));
    await type("Competitor 1", "quillbeck.com"); await leave("Competitor 1"); await settle();
    expect(waits().join()).not.toContain("Reading the name");
  });
  test("the same website twice is said where it is typed, and holds the start", async () => {
    filled(["quillbeck.com", "www.larkmoor.com/en"]); await open(3);
    expect((find("button", "Start battle") as HTMLButtonElement).disabled).toBe(true);
    expect(said()).toContain("larkmoor.com/en is your own website. Choose another competitor.");
    await click("button", "larkmoor.com/en is your own website. Choose another competitor.");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Competitor 2");
  });
});

test("two examples to press, and a budget and a day that may stay empty", async () => {
  draft.now = asBattle(blank()); await open();
  await click("button", /^A birthday present/);
  expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="What the buyer wants"]')!.value).toBe("A birthday present for a friend who loves to cook. It should feel personal.");
  await type("Budget", "under $40"); await type("Needed by", "Friday");
  expect(draft.now.battle).toMatchObject({ budget: "under $40", deadline: "Friday" });
});

describe("the buyers", () => {
  test("ten to start with, whatever the team's usual number is, and 3 to 25", async () => {
    filled(); await open(2);
    expect(document.querySelector('[aria-label="Number of buyers"]')!.textContent).toContain("10");
    draft.now = { ...draft.now, count: 4 }; await open(2);
    const box = document.querySelector<HTMLInputElement>('input[aria-label="Number of buyers"]')!;
    expect(box.value).toBe("4"); expect(said()).toContain("Fewer than 5 choices show reasons, not shares.");
    draft.now = { ...draft.now, count: 50 }; await open(3); expect(said()).toContain("25 buyers from");
  });
  test("a group of two is too few", async () => {
    at.sets = [{ id: "two", name: "Two people", about: "", people: JSON.stringify(personas.slice(0, 2)) }]; filled(); draft.now = { ...draft.now, set: "two" }; await open(3);
    expect(said()).toContain("“Two people” has fewer than 3 people."); expect((find("button", "Start battle") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("what it takes", () => {
  test("is shown for the number of websites before the start, and the usual limit makes room", async () => {
    for (const others of [["a.com"], ["a.com", "b.com", "c.com", "d.com", "e.com"]]) {
      filled(others); await open(3); const { likely } = battleCost(costs, 10, others.length + 1);
      expect(said()).toContain(`About ${rounded(likely).toLocaleString("en-US")} credits`);
      expect(document.querySelector<HTMLInputElement>('input[aria-label="Credits to pause and ask at"]')!.value.replace(/\D/g, "")).toBe(String(Math.round(Math.max(20, roomFor(likely)) * 100)));
      expect(said().includes("Higher than your usual")).toBe(roomFor(likely) > 20);
    }
    // The estimate is the engine's, and never past the most a buyer may do.
    expect(battleCost(costs, 10, 6)).toEqual({ likely: costs.base + 10 * costs.each[likelyVisit({ battle: { sites: Array(6).fill(0) } })!.steps - 1]!, most: costs.base + 10 * costs.each[BATTLE_STEPS - 1]! });
  });
  test("a low limit says that it is likely to pause, and no credits hold the start", async () => {
    filled(); draft.now = { ...draft.now, limit: 1 }; await open(3); expect(said()).toContain("likely to pause and ask before it is done");
    at.balance = 0; await open(3); expect(said()).toContain("no credits left"); expect((find("button", "Start battle") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("the start", () => {
  const sent = () => at.call.mock.calls.find(([fn]) => fn === "tests.start")![1] as Record<string, unknown>;
  test("sends the websites, the wish and the people, once, and clears the form", async () => {
    filled(["quillbeck.com", "", "umberfield.com"], { budget: "under $40" }); await open(3); await click("button", "Start battle"); await settle();
    const { default: likely } = { default: battleCost(costs, 10, 3).likely };
    expect(sent()).toMatchObject({ team: "t1", url: "larkmoor.com", battle: { others: [{ url: "quillbeck.com" }, { url: "umberfield.com" }], goal: "A present for a colleague", budget: "under $40" }, set: "built-in", count: 10, devices: "mixed", spendLimit: Math.max(20, roomFor(likely)) });
    for (const k of ["quick", "confirm", "other", "signedIn", "chat", "goal", "place"]) expect([k, sent()[k]]).toEqual([k, undefined]);
    expect(at.went).toEqual(["/app/tests/r1"]); expect([draft.now.battling, draft.now.battle, draft.now.address]).toEqual([undefined, undefined, ""]);
  });
  test("plays on this Mac when its app can, for less, and never with a chat app", async () => {
    Object.assign(at, { mac: true, info: { version: "9", pages: true, screenReader: true, battle: true } }); filled(); await open(3);
    expect(document.querySelector('[aria-label="Runs on"]')!.textContent).toContain("This Mac"); expect(said()).not.toContain("Claude Desktop");
    expect(said()).toContain(`About ${rounded(battleCost(costsOf(USE as never, true), 10, 2).likely).toLocaleString("en-US")} credits`);
    await click("button", "Start battle"); await settle();
    expect(sent()).toMatchObject({ place: "mac", macBattles: true }); expect(at.played).toEqual(["r1"]);
  });
  test("an older Mac app sends it to climbOS servers and says why", async () => {
    Object.assign(at, { mac: true, info: { version: "8", pages: true } }); filled(); await open(3);
    expect(said()).toContain("Update climbOS to play battles on this Mac."); await click("button", "Start battle"); await settle();
    expect(sent().place).toBeUndefined(); expect(at.played).toEqual([]);
  });
});

test("Test again brings the battle back, and another type puts it away", () => {
  const setup = { url: "https://larkmoor.com", mode: "blind", task: "", devices: "phone", personas: personas.slice(0, 7), signedIn: false, spendLimit: 30, audience: { set: "built-in", name: "Everyday" }, battle: { sites: [{ id: "own", name: "Larkmoor", url: "https://larkmoor.com", own: true }, { id: "c1", name: "Quillbeck", url: "https://quillbeck.com", own: false }], goal: "A present" } };
  const d = againDraft({ setup } as never, { uuid: "u", host: "larkmoor.com", relation: null, side: 0, place: "cloud" });
  expect(d).toMatchObject({ battling: true, address: "https://larkmoor.com", count: 7, devices: "phone", limit: 30, battle: { goal: "A present", others: [{ name: "Quillbeck" }] } });
  expect(pickType(d, "website").battling).toBeUndefined();
});
