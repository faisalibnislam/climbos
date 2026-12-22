// Large older tests come in several answers. A program that asks for 5 gets 5.
import { expect, test, vi } from "vitest";
const asked: { before?: number; limit?: number }[] = [];
const row = (n: number, more: boolean) => ({ uuid: `r${n}`, host: "a.example", status: "finished", pause: null, date: n, updatedAt: n, visitors: 5, done: 5, score: 70, headline: "H", charged: 0, limit: 0, kind: "full", schedule: null, pair: null, side: 0, relation: null, more });
vi.mock("server-only", () => ({}));
vi.mock("./cloud", async (orig) => ({ ...(await orig<typeof import("./cloud")>()), cloud: async (_: string, a: { before?: number; limit?: number }) => {
  asked.push({ before: a.before, limit: a.limit });
  const from = (a.before ?? 8) - 1, all = Array.from({ length: Math.max(0, from) }, (_, n) => from - n), page = all.slice(0, Math.min(2, a.limit ?? 100));
  return page.map((n) => row(n, all.length > page.length && page.length < (a.limit ?? 100)));
} }));
const { list } = await import("./api");
const who = { token: "t", source: "api" as const };

test("reads on until it has as many as asked for, or there are no more", async () => {
  expect((await list(who, { limit: 5 })).map((r) => r.id)).toEqual(["r7", "r6", "r5", "r4", "r3"]);
  expect(asked).toEqual([{ before: undefined, limit: 5 }, { before: 6, limit: 3 }, { before: 4, limit: 1 }]);
  expect(await list(who, {})).toHaveLength(7);
  expect((await list(who, { limit: 1 }))[0]).not.toHaveProperty("more");
});
