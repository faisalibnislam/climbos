// What a page's first questions are, asked on the server while the page is made. Reads only, for the signed-in person's own team, and a failure is never fatal.
import { beforeEach, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
const cloud = vi.hoisted(() => vi.fn());
vi.mock("./cloud", () => ({ cloud, CloudError: class extends Error {} }));
const { early } = await import("./early");
const me = { stage: "full", team: "t2", teams: [{ id: "t1" }, { id: "t2" }] } as never;
const asked = (path: string) => early("tok", me, path).map((e) => [e.fn, e.args]);
beforeEach(() => { cloud.mockReset(); cloud.mockImplementation(async (fn: string) => (fn === "teams.get" ? { name: "Mine", models: false, use: { visitors: "claude-opus-5-5" } } : { of: fn })); });

test("every page gets the shell's questions for the team it opens with", () => {
  const shell = [["auth.me", {}], ["projects.list", { team: "t2" }], ["teams.get", { team: "t2" }], ["credits.balance", { team: "t2" }], ["comments.inbox", { team: "t2" }]];
  expect(asked("/app/schedules").slice(0, 5)).toEqual(shell);
  expect(cloud.mock.calls.every(([, a]) => (a as { token: string }).token === "tok")).toBe(true);
});
test("a page adds its own, in the words the screen asks them", () => {
  const more = (path: string) => asked(path).slice(5);
  expect(more("/app")).toEqual([["problems.list", { team: "t2" }]]);
  expect(more("/app/tests/66581E11-33b8-48b9-a123-561002443eb2?tab=findings")).toEqual([["runs.get", { team: "t2", uuid: "66581E11-33b8-48b9-a123-561002443eb2" }], ["projects.names", { team: "t2" }]]);
  expect(more("/app/problems")).toEqual([["problems.list", { team: "t2" }], ["projects.names", { team: "t2" }]]);
  expect(more("/app/visitors")).toEqual([["runs.sets", { team: "t2" }]]);
  expect(more("/app/new?step=2")).toEqual([["runs.sets", { team: "t2" }], ["projects.names", { team: "t2" }], ["signIns.list", { team: "t2" }]]);
  for (const odd of ["/app/tests/../../x", "/app/tests/a b", "/app/unknown", "/app//evil"]) expect([odd, more(odd)]).toEqual([odd, []]);
});
test("the team's models stay hidden as they do when the browser asks", async () => {
  const team = await early("tok", me, "/app").find((e) => e.fn === "teams.get")!.value as { value: { use: unknown; costs: unknown } };
  expect(team.value.use).toBeNull(); expect(team.value.costs).toBeTruthy();
});
test("a question that fails is left for the browser to ask, and nobody without a team is asked about one", async () => {
  cloud.mockRejectedValue(new Error("away"));
  expect(await Promise.all(early("tok", me, "/app").slice(1).map((e) => e.value))).toEqual([null, null, null, null, null]);
  cloud.mockClear(); expect(early("tok", { stage: "full", team: null, teams: [] } as never, "/app").map((e) => e.fn)).toEqual(["auth.me"]); expect(cloud).not.toHaveBeenCalled();
});
