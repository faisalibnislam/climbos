// "Check it now", and what a browser may ask about a website's key: never the key.
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const asked: { fn: string; args: Record<string, unknown> }[] = [], sent: Record<string, unknown>[] = [];
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
vi.mock("./cloud", async (whole) => ({ ...(await whole<object>()), env: (name: string) => (name === "RUNNER_URL" ? "http://runner.invalid" : "secret"), cloud: async (fn: string, args: Record<string, unknown>) => { asked.push({ fn, args }); return fn === "passes.beginCheck" ? { url: "https://www.shop.example/" } : null; } }));
const { perform } = await import("./actions"), { POST } = await import("@/app/api/lease/route"), who = { token: "mine", request: new Request("https://climbos.app") } as Parameters<typeof perform>[0];
beforeEach(() => { asked.length = 0; sent.length = 0; });
afterEach(() => { vi.unstubAllGlobals(); });

test("the runner opens the address the cloud names, for that team, and what it found is kept", async () => {
  vi.stubGlobal("fetch", async (_: string, o: RequestInit) => { sent.push(JSON.parse(String(o.body)) as Record<string, unknown>); return Response.json({ got: false, why: "It showed a check for robots instead of the page." }); });
  expect(await perform(who, "passes.check", { team: "team1", host: "shop.example" })).toEqual({ got: false, why: "It showed a check for robots instead of the page." });
  expect(sent).toEqual([{ url: "https://www.shop.example/", team: "team1", enters: true }]);
  expect(asked.map((a) => a.fn)).toEqual(["passes.beginCheck", "passes.tried"]); expect(asked[1]!.args).toEqual({ token: "mine", team: "team1", host: "shop.example", got: false });
});
test("what hands out a key can't be called from a page, and only a test's lease gets one over the lease route", async () => {
  for (const fn of ["passes.leased", "passes.forReader", "passes.beginCheck", "passes.tried"]) await expect(perform(who, fn, {})).rejects.toThrow("Unknown function");
  const lease = async (body: object) => (await POST(new Request("https://climbos.app/api/lease", { method: "POST", body: JSON.stringify(body) }))).status;
  expect(await lease({ fn: "passes.forReader", args: { team: "team1", host: "shop.example", lease: "a-lease-long-enough" } })).toBe(400); expect(await lease({ fn: "passes.leased", args: { uuid: "u" } })).toBe(400);
  expect(asked).toEqual([]);
  expect(await lease({ fn: "passes.leased", args: { uuid: "u", lease: "a-lease-long-enough" } })).toBe(200);
});
