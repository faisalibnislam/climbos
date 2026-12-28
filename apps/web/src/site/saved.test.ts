// Next.js can hand out nothing for a saved answer that is asked for by the page and, in the same moment, inside another saved answer. The pricing page then breaks a build.
import { AsyncLocalStorage } from "node:async_hooks";
import { expect, test, vi } from "vitest";

const inside = vi.hoisted(() => ({ store: null as null | { getStore(): string | undefined; run<T>(name: string, f: () => T): T }, found: [] as string[] }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ unstable_cache: (f: () => unknown, [name]: [string]) => () => { const by = inside.store!.getStore(); if (by) inside.found.push(`${by} asks for ${name}`); return inside.store!.run(name, f); } }));
vi.mock("@/server/cloud", () => ({ cloud: async () => { throw new Error("away"); } }));

test("no saved answer of the site asks for another one", async () => {
  inside.store = new AsyncLocalStorage<string>();
  const { packs, prices, workPrices } = await import("./prices"), { openings } = await import("./state");
  for (const ask of [packs, prices, workPrices, openings]) expect(await ask()).toBeTruthy();
  expect(inside.found).toEqual([]);
});
