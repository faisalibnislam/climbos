// A test that a chat app on this Mac asks for: what the Mac app plays goes along, so people who use a screen reader are only refused by an older app.
import { beforeEach, expect, test, vi } from "vitest";

const asked = vi.hoisted(() => [] as [string, Record<string, unknown>][]);
vi.mock("./call", async (original) => ({ ...(await original<object>()), call: async (name: string, args: Record<string, unknown>) => {
  asked.push([name, args]);
  if (name === "runs.take") return { test: { body: JSON.stringify({ setup: { url: "https://larkfield.example/" } }) }, gateway: "g" };
  return name === "tests.startAudiences" ? { runs: ["r1", "r2"] } : { uuid: "r1" };
} }));
const sets = [{ id: "a", name: "A" }, { id: "b", name: "B" }];
const start = async (info: () => unknown, more: object = {}) => {
  vi.resetModules();
  vi.stubGlobal("location", { origin: "https://climbos.app" });
  vi.stubGlobal("window", { webkit: { messageHandlers: { climbos: { postMessage: async (m: { name: string }) => (m.name === "info" ? info() : null) } } } });
  const { startForChat } = await import("./mac");
  return await startForChat("t1" as never, sets, "Claude Desktop", { url: "larkfield.example", ...more });
};
beforeEach(() => { asked.length = 0; });

test("a chat app's own start passes on that the app plays people who use a screen reader", async () => {
  expect(await start(() => ({ version: "1.8.0", screenReader: true }))).toEqual({ uuid: "r1" });
  expect(asked[0]).toMatchObject(["tests.start", { macScreenReader: true }]);
  asked.length = 0;
  await start(() => ({ version: "1.8.0", screenReader: true }), { visitor_sets: ["A", "B"] });
  expect(asked[0]).toMatchObject(["tests.startAudiences", { macScreenReader: true }]);
});
test("an older app, or one that can't answer, says nothing of them and still starts", async () => {
  expect(await start(() => ({ version: "1.7.4" }))).toEqual({ uuid: "r1" });
  expect(asked[0]![1].macScreenReader).toBeUndefined();
  asked.length = 0;
  expect(await start(() => { throw new Error("no"); })).toEqual({ uuid: "r1" });
  expect(asked[0]![1].macScreenReader).toBeUndefined();
});
