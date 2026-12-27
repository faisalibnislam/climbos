// @vitest-environment happy-dom
// Walking through the three steps of New test in a pretend browser: what starts a test, what never does, and where a person is taken. Nothing here reaches the cloud.
import { costsOf } from "@/lib/costs";
import { act, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { clear, click, draw, find, said, type } from "./dom.fixture";

const TEAM = vi.hoisted(() => ({ defaults: { spendLimit: 20_000_000, visitorCount: 10, parallel: 2 }, use: Object.fromEntries(["visitors", "report", "prepare", "situations", "check"].map((k) => [k, "claude-haiku-5-5"])), models: false, pays: "credit" }));
Object.defineProperty(TEAM, "costs", { enumerable: true, get: () => costsOf(TEAM.use as never) });
const at = vi.hoisted(() => ({ balance: 5_000_000, sets: [] as unknown[], call: vi.fn(async (fn: string, _args: unknown): Promise<unknown> => (fn === "people.suggest" ? { unread: true, about: "" } : { uuid: "r1", status: "queued" })) }));
vi.mock("server-only", () => ({}));
// The address bar is the real one of the pretend browser, as Next reads it after history.replaceState.
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => { useSyncExternalStore((l) => { window.addEventListener("popstate", l); return () => window.removeEventListener("popstate", l); }, () => window.location.search); return new URLSearchParams(window.location.search); }, usePathname: () => "/app/new" }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => false, useMacInfo: () => null, useMacSignIns: () => ({ hosts: [], again: () => {} }) }));
vi.mock("@/lib/call", async (original) => ({
  ...(await original<object>()), call: at.call, refresh: () => {},
  useData: (fn: string, args: unknown) => ({ data: args ? ({ "projects.names": { names: [], last: { any: null, types: [] } }, "teams.get": TEAM, "runs.sets": at.sets, "credits.balance": { balance: at.balance } } as Record<string, unknown>)[fn] : undefined, error: undefined }),
}));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "member", me: { staff: false } }) }));
const { blank, draft } = await import("./app"), { opened, pickType } = await import("./new-test-types"), { NewTest } = await import("./new-test");

const url = (search: string) => window.history.replaceState(null, "", `/app/new${search}`);
const open = async (search = "") => { url(search); await draw(<NewTest />); };
const starts = () => at.call.mock.calls.filter(([fn]) => fn === "tests.start");
const step = () => Number(document.querySelector("[aria-current=step]")!.textContent!.match(/Step (\d)/)![1]);
const heading = () => document.activeElement?.getAttribute("data-head");
const start = () => find("button", /^(Start|Schedule)/) as HTMLButtonElement;
/** What Enter in a field does in a form with a Next button. */
const enter = async () => act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
beforeEach(() => { draft.now = blank(); at.balance = 5_000_000; at.sets = []; at.call.mockClear(); Object.assign(opened, { types: false, options: null, people: false }); });
afterEach(clear);

describe("a group with nobody in it", () => {
  test("can't be sent, and New test says so in words that lead to the group", async () => {
    at.sets = [{ id: "mine", name: "Tea lovers", about: "", people: "[]", hidden: false }];
    draft.now = { ...blank(), address: "larkmoor.example", set: "mine" };
    await open("?step=3");
    expect(said()).toContain("Nobody is in “Tea lovers” yet.");
    expect(start().disabled || start().getAttribute("aria-disabled") === "true").toBe(true);
    await click("button", "Nobody is in “Tea lovers” yet.");
    expect(step()).toBe(2); expect(starts()).toHaveLength(0);
  });
});

describe("one way through", () => {
  test("Next leads through the steps, and only the last one can start", async () => {
    await open();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Website");
    await type("Website", "larkmoor.example");
    for (const n of [1, 2]) { expect([step(), start()]).toEqual([n, undefined]); expect(said()).toContain("Pauses and asks at 2,000 credits"); await click("button", "Next"); }
    expect([step(), find("button", "Next")]).toEqual([3, undefined]);
    expect(starts()).toHaveLength(0);
    await click("button", "Start test");
    expect(starts()).toHaveLength(1);
    expect(starts()[0]![1]).toMatchObject({ url: "larkmoor.example", count: 10, mode: "motivation" });
  });
  test("Next stays at an address that is missing, and says so", async () => {
    await open(); await click("button", "Next");
    expect(step()).toBe(1);
    expect(find("button", "Type the website’s address.")).toBeDefined();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Website");
  });
});

describe("Enter", () => {
  test("goes to the next step and never starts a test", async () => {
    await open(); await type("Website", "larkmoor.example");
    await enter(); expect(step()).toBe(2); expect(heading()).toBe("2");
    await enter(); expect(step()).toBe(3); expect(heading()).toBe("3");
    await enter(); expect(step()).toBe(3);
    expect(starts()).toHaveLength(0);
  });
  test("without an address stays at the address", async () => {
    await open(); await enter();
    expect(step()).toBe(1);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Website");
  });
});

describe("why Start waits", () => {
  test("Next shows what this step still needs, even when an earlier step needs something too", async () => {
    draft.now = { ...blank(), mode: "task" };
    await open("?step=2");
    expect(find("button", "Type the website’s address.")).toBeDefined();
    await enter();
    expect(step()).toBe(2);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Task");
  });
  test("leads to the step and the field it is about", async () => {
    draft.now = { ...blank(), address: "larkmoor.example", mode: "task" };
    await open("?step=3");
    expect(start().disabled).toBe(true);
    await click("button", "Type the task for visitors.");
    expect(step()).toBe(2);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Task");
  });
  test("a sign-in that is missing opens the options it is in", async () => {
    draft.now = { ...blank(), address: "larkmoor.example", signedIn: true }; opened.options = false;
    await open();
    await click("button", "Sign in to the website first.");
    expect(step()).toBe(3);
    expect(find("switch", "Visit while signed in")).toBeDefined();
  });
  test("a team without credit can't start, and can still look around", async () => {
    at.balance = 0; draft.now = { ...blank(), address: "larkmoor.example" };
    await open();
    expect(said()).toContain("The team has no credit.");
    await click("button", "Next"); expect(step()).toBe(2);
    await click("button", "Next"); expect(start().disabled).toBe(true);
  });
});

describe("moving between steps", () => {
  test("keeps what was typed and chosen", async () => {
    draft.now = pickType(blank(), "newsletter"); draft.now.address = "larkmoor.example";
    await open(); await type("Subject line", "Spring sale");
    await click("button", /Who reads it/); await click("button", "Back");
    expect(document.querySelector<HTMLInputElement>("input[aria-label='Subject line']")!.value).toBe("Spring sale");
    await click("button", /Check and send/);
    expect(document.querySelector("dl[aria-label='What you chose']")!.textContent).toContain("Spring sale");
  });
  test("a line of the last step leads back to where it was chosen", async () => {
    draft.now = { ...blank(), address: "larkmoor.example" };
    await open("?step=3");
    await click("button", "Change website"); expect(step()).toBe(1);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Website");
    await click("button", /Check and send/); await click("button", "Change visitors"); expect(step()).toBe(2);
  });
});

describe("the browser’s Back", () => {
  /** Home, then New test opened from there. */
  const fromHome = async () => { draft.now = { ...blank(), address: "larkmoor.example" }; window.history.pushState(null, "", "/app"); window.history.pushState(null, "", "/app/new"); await draw(<NewTest />); };
  const press = async (go: () => void) => { await act(async () => { go(); await new Promise((r) => setTimeout(r, 30)); }); };
  const back = () => press(() => window.history.back());
  test("goes one step back in the form before it leaves it, and Forward goes on", async () => {
    await fromHome(); await click("button", "Next"); await click("button", "Next"); expect(step()).toBe(3);
    await back(); expect([step(), heading()]).toEqual([2, "2"]);
    await press(() => window.history.forward()); expect(step()).toBe(3);
    await back(); await back(); expect([step(), window.location.pathname]).toEqual([1, "/app/new"]);
    await back(); expect(window.location.pathname).toBe("/app");
  });
  test("has nothing twice after the form’s own Back, or after a step was chosen in the row", async () => {
    await fromHome(); await click("button", "Next"); await click("button", "Next");
    await press(() => find("button", "Back")!.click()); expect([step(), window.location.search]).toEqual([2, "?step=2"]);
    await back(); expect(step()).toBe(1); await back(); expect(window.location.pathname).toBe("/app");
    await clear(); await fromHome(); await click("button", "Next"); await click("button", "Next");
    await press(() => find("button", /What to test/)!.click()); expect([step(), window.location.search]).toEqual([1, ""]);
    await back(); expect(window.location.pathname).toBe("/app");
  });
  test("two quick presses on the form’s Back end at the first step, not outside", async () => {
    await fromHome(); await click("button", "Next"); await click("button", "Next");
    await press(() => { find("button", "Back")!.click(); find("button", /What to test/)!.click(); });
    expect([step(), window.location.pathname, window.location.search]).toEqual([1, "/app/new", ""]);
  });
});

describe("the address of the page", () => {
  test("says the step, and keeps the rest of the link", async () => {
    draft.now = { ...blank(), address: "larkmoor.example" };
    await open("?repeat=week&step=2");
    expect(step()).toBe(2);
    await click("button", "Next"); expect(window.location.search).toBe("?repeat=week&step=3");
    await click("button", /What to test/); expect(window.location.search).toBe("?repeat=week");
    expect(step()).toBe(1);
  });
  test("a link for a schedule asks for the address first, and shows the schedule as chosen", async () => {
    await open("?repeat=week");
    expect(step()).toBe(1);
    expect(find("button", /Check and send/)!.textContent).toContain("Every week");
    await type("Website", "larkmoor.example");
    await click("button", /Check and send/);
    expect(document.querySelector("dl[aria-label='What you chose']")!.textContent).toContain("Every week");
    await click("button", "Schedule tests");
    expect(at.call.mock.calls.find(([fn]) => fn === "schedules.create")![1]).toMatchObject({ every: "week", url: "larkmoor.example" });
  });
  test("anything else opens the first step", async () => { await open("?step=9"); expect(step()).toBe(1); });
});

describe("the estimate", () => {
  test("isn’t followed by the most when both are the same number", async () => {
    draft.now = { ...blank(), address: "larkmoor.example" }; await open("?step=3");
    const [, likely] = said().match(/About ([\d,]+) credits/)!; expect(said()).toMatch(/At most [\d,]+ credits/);
    // The test pauses there, so it is the most as well.
    await clear(); draft.now = { ...draft.now, limit: Number(likely!.replace(",", "")) / 100 }; await open("?step=3");
    expect(said()).toContain(`About ${likely} credits`); expect(said()).not.toContain("At most");
  });
});

describe("a number above the most", () => {
  const over = async (label: string, text: string) => { await act(async () => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!.focus()); await type(label, text); await act(async () => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!.blur()); };
  test("is never made the limit, and Start waits until it is put right", async () => {
    draft.now = { ...blank(), address: "larkmoor.example" };
    await open("?step=3"); await over("Credits to pause and ask at", "2000500");
    expect(draft.now.limit ?? 20).toBe(20); expect(start().disabled).toBe(true);
    expect(find("button", "The limit can be at most 50,000 credits.")).toBeDefined();
    await over("Credits to pause and ask at", "500");
    expect(start().disabled).toBe(false); await click("button", "Start test");
    expect(starts()[0]![1]).toMatchObject({ spendLimit: 5 });
  });
  test("of visitors keeps the step until it is put right", async () => {
    draft.now = { ...blank(), address: "larkmoor.example", count: 7 };
    await open("?step=2"); await over("Number of visitors", "700"); await click("button", "Next");
    expect(step()).toBe(2); expect(draft.now.count).toBe(7); expect(document.activeElement?.getAttribute("aria-label")).toBe("Number of visitors");
  });
});
