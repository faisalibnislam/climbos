import { afterEach, describe, expect, it } from "vitest";
import { cache, clearRequestCache, navigationStarted, resetDesktopCache } from "./cache";

afterEach(() => resetDesktopCache());

describe("desktop cache()", () => {
  it("remembers a call per arguments until the next navigation", async () => {
    let calls = 0;
    const load = cache(async (slug: string) => `${slug}:${++calls}`);
    expect(await load("a")).toBe("a:1");
    expect(await load("a")).toBe("a:1");
    expect(await load("b")).toBe("b:2");
    navigationStarted();
    expect(await load("a")).toBe("a:3");
  });

  it("keys objects by identity and forgets failures", async () => {
    let calls = 0;
    const load = cache(async (o: object) => {
      void o;
      calls++;
      if (calls === 1) throw new Error("offline");
      return calls;
    });
    const o = {};
    await expect(load(o)).rejects.toThrow("offline");
    await Promise.resolve();
    expect(await load(o)).toBe(2);
    expect(await load(o)).toBe(2);
    expect(await load({})).toBe(3);
    clearRequestCache();
    expect(await load(o)).toBe(4);
  });
});
