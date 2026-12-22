// Large older tests come in several answers. A program that asks for 5 gets 5.
import { beforeEach, expect, test, vi } from "vitest";
const asked: { before?: number; limit?: number }[] = [];
let dates = (n: number) => n, size = 2;
beforeEach(() => { asked.length = 0; dates = (n) => n; size = 2; });
const row = (n: number, more: boolean) => ({ uuid: `r${n}`, host: "a.example", status: "finished", pause: null, date: dates(n), updatedAt: n, visitors: 5, done: 5, score: 70, headline: "H", charged: 0, limit: 0, kind: "full", schedule: null, pair: null, side: 0, relation: null, more });
vi.mock("server-only", () => ({}));
vi.mock("./cloud", async (orig) => ({ ...(await orig<typeof import("./cloud")>()), cloud: async (_: string, a: { before?: number; limit?: number }) => {
  asked.push({ before: a.before, limit: a.limit });
  const all = [7, 6, 5, 4, 3, 2, 1].filter((n) => dates(n) < (a.before ?? Infinity)), page = all.slice(0, Math.min(size, a.limit ?? 100));
  return page.map((n) => row(n, all.length > page.length && page.length < (a.limit ?? 100)));
} }));
const { list } = await import("./api");
const who = { token: "t", source: "api" as const };

test("reads on until it has as many as asked for, or there are no more", async () => {
  expect((await list(who, { limit: 5 })).map((r) => r.id)).toEqual(["r7", "r6", "r5", "r4", "r3"]);
  expect(await list(who, {})).toHaveLength(7);
  expect((await list(who, { limit: 1 }))[0]).not.toHaveProperty("more");
});

test("the two sides of a comparison share a date, and neither is skipped", async () => {
  dates = (n) => Math.ceil(n / 2); // r7 alone at the top, then r6 with r5, r4 with r3, r2 with r1
  size = 3;
  expect((await list(who, { limit: 6 })).map((r) => r.id)).toEqual(["r7", "r6", "r5", "r4", "r3", "r2"]);
  expect((await list(who, {})).map((r) => r.id)).toEqual(["r7", "r6", "r5", "r4", "r3", "r2", "r1"]);
});
test("ends even if an answer brings nothing new", async () => {
  dates = () => 1; // more tests of one moment than an answer holds
  expect((await list(who, {})).map((r) => r.id)).toEqual(["r7", "r6"]);
});
