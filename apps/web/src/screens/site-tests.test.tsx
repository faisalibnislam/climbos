// @vitest-environment happy-dom
// The tests of one website: numbered, named shortly, renamed and removed. Nothing here reaches the cloud.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { all, clear, click, draw, find, said, type } from "./dom.fixture";

const at = vi.hoisted(() => ({ role: "member", call: vi.fn(async (_fn: string, _args: unknown): Promise<unknown> => null), refresh: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/app" }));
vi.mock("@/lib/call", async (original) => ({ ...(await original<object>()), call: at.call, refresh: at.refresh }));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: at.role, me: { staff: false } }) }));
const { SiteTests } = await import("./site-tests"), { nameOfTest } = await import("@/lib/test-name");

type Test = Parameters<typeof nameOfTest>[0];
const LONG = "Visitors understood the prayer service, but nobody sent a request, mostly because the price came late";
const one = (o: object = {}) => ({ uuid: "r1", uuids: ["r1"], pair: null, other: null, status: "finished", date: Date.UTC(2026, 11, 22), score: 73, kind: "full", visitors: 10, done: 10, relation: null, retest: false, condition: null, headline: LONG, study: null, audience: "US rural residents", audienceSet: "u", subject: null, title: null, name: null, short: "Price shown too late", mine: true, page: null, ...o }) as unknown as Test;
const list = async (...tests: Test[]) => draw(<SiteTests tests={tests} />);
const names = () => [...document.querySelectorAll("li a")].map((a) => a.textContent);
beforeEach(() => { at.role = "member"; at.call.mockReset(); at.call.mockResolvedValue(null); at.refresh.mockClear(); });
afterEach(clear);

describe("what a test is called", () => {
  test("a person's name, else its worst problem in a few words, never the whole sentence", () => {
    expect(nameOfTest(one({ name: "Before the new home page" }))).toBe("Before the new home page");
    expect(nameOfTest(one())).toBe("Price shown too late");
    for (const o of [{ short: null }, { status: "failed", short: null, headline: "Claude is busy." }, { status: "running", short: null, headline: null }]) expect(nameOfTest(one(o))).toBe("Full test with US rural residents");
    expect(nameOfTest(one({ short: null, audience: null, kind: "quick" }))).toBe("Quick check");
  });
  test("a comparison says what it compares, and an email its subject line", () => {
    expect(nameOfTest(one({ pair: "p", relation: "competitor", other: "rival.example" }))).toBe("Compared with rival.example");
    expect(nameOfTest(one({ subject: "newsletter", title: "Spring sale" }))).toBe("Spring sale");
  });
});
describe("the list", () => {
  test("is numbered from the top, and doesn't say the same thing twice", async () => {
    await list(one({ uuid: "r3", status: "running", done: 0, short: null, score: null }), one({ uuid: "r2" }), one({ name: "First try" }));
    expect([...document.querySelectorAll("li")].map((e) => e.firstElementChild!.textContent)).toEqual(["1", "2", "3"]);
    expect(names()).toEqual(["Full test with US rural residents", "Price shown too late", "First try"]);
    expect(said()).toContain("3 tests, newest first"); expect(said()).not.toContain(LONG);
    const [running, done] = [...document.querySelectorAll("li")].map((e) => e.textContent!);
    expect(running!.match(/US rural residents/g)).toHaveLength(1); expect(running).toContain("0 of 10 done");
    expect(done).toContain("Full test · US rural residents");
  });
  test("a viewer can't change anything, and a member can't remove someone else's test", async () => {
    at.role = "viewer"; await list(one()); expect(find("button", /^More for/)).toBeUndefined();
    at.role = "member"; await list(one({ mine: false })); await click("button", "More for Price shown too late");
    expect(all("menuitem").map((e) => e.textContent)).toEqual(["Rename…"]);
    await clear(); at.role = "admin"; await list(one({ mine: false })); await click("button", "More for Price shown too late");
    expect(all("menuitem").map((e) => e.textContent)).toEqual(["Rename…", "Delete…"]);
  });
});
describe("changing a test", () => {
  test("gives it a name", async () => {
    await list(one()); await click("button", "More for Price shown too late"); await click("menuitem", "Rename…");
    expect(document.querySelector<HTMLInputElement>("input[aria-label=Name]")!.placeholder).toBe("Price shown too late");
    await type("Name", "Before the new home page"); await click("button", "Save");
    expect(at.call.mock.calls).toEqual([["runs.rename", { team: "t1", uuid: "r1", name: "Before the new home page" }]]);
    expect(at.refresh).toHaveBeenCalled(); expect(find("button", "Save")).toBeUndefined();
  });
  test("removes it, with both sides of a comparison, only after a question", async () => {
    await list(one({ pair: "p", relation: "competitor", other: "rival.example", uuids: ["r1", "r2"] }));
    await click("button", /^More for/); await click("menuitem", "Delete…");
    expect(at.call).not.toHaveBeenCalled(); expect(said()).toContain("It can’t be brought back.");
    await click("button", "Delete");
    expect(at.call.mock.calls.map(([, a]) => (a as { uuid: string }).uuid)).toEqual(["r1", "r2"]);
  });
  test("says so when it couldn't be removed, and keeps the question open", async () => {
    const { Problem } = await import("@/lib/call"); at.call.mockRejectedValue(new Problem("forbidden", "Only the owner or an admin can delete someone else’s test."));
    await list(one()); await click("button", /^More for/); await click("menuitem", "Delete…"); await click("button", "Delete");
    expect(said()).toContain("Only the owner or an admin can delete someone else’s test.");
  });
  test("a test that is still going says that it stops", async () => {
    await list(one({ status: "running", short: null })); await click("button", /^More for/); await click("menuitem", "Delete…");
    expect(said()).toContain("It’s still running, and stops now.");
  });
});
