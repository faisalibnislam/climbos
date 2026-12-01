// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { Suspense, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { refreshData, resetDesktopCache } from "../data/cache";
import { resolved } from "../routes";
import { asyncServer, isAsyncComponent, limitStores, stableKey, storeCount } from "./async-server";

afterEach(() => {
  cleanup();
  resetDesktopCache();
});

describe("async server components in the window", () => {
  it("only wraps async function components", () => {
    function Sync() {
      return null;
    }
    async function Async() {
      return null;
    }
    expect(isAsyncComponent(Sync)).toBe(false);
    expect(isAsyncComponent(Async)).toBe(true);
    expect(asyncServer(Sync)).toBe(Sync);
    expect(asyncServer(Async)).toBe(asyncServer(Async));
    expect(asyncServer("div")).toBe("div");
  });

  it("keys promises from the router by their value", () => {
    expect(stableKey({ params: resolved({ slug: "a" }) })).toBe(stableKey({ params: resolved({ slug: "a" }) }));
    expect(stableKey({ params: resolved({ slug: "a" }) })).not.toBe(stableKey({ params: resolved({ slug: "b" }) }));
    expect(stableKey({ b: 1, a: [2, null] })).toBe(stableKey({ a: [2, null], b: 1 }));
  });

  it("suspends, renders, keeps slots current without loading again, and reloads on refresh", async () => {
    let calls = 0;
    async function Greeting({ name, children }: { name: string; children: ReactNode }) {
      calls++;
      await new Promise((r) => setTimeout(r, 5));
      return (
        <section>
          Hello {name} #{calls} {children}
        </section>
      );
    }
    const G = asyncServer(Greeting);
    const view = (kid: string, name = "Ada") => (
      <Suspense fallback={<p>loading</p>}>
        <G name={name}>
          <b>{kid}</b>
        </G>
      </Suspense>
    );
    const { rerender } = render(view("one"));
    expect(screen.getByText("loading")).toBeTruthy();
    expect(await screen.findByText(/Hello Ada #1/)).toBeTruthy();
    expect(screen.getByText("one")).toBeTruthy();

    rerender(view("two"));
    expect(await screen.findByText("two")).toBeTruthy();
    expect(calls).toBe(1);

    await act(async () => {
      await refreshData();
    });
    expect(await screen.findByText(/Hello Ada #2/)).toBeTruthy();
    // The old content stayed on screen while it reloaded (no fallback).
    expect(screen.queryByText("loading")).toBeNull();

    rerender(view("two", "Grace"));
    expect(await screen.findByText(/Hello Grace #3/)).toBeTruthy();
  });

  it("lets go of the props of pages it no longer keeps", async () => {
    async function Row({ n }: { n: number }) {
      return <p>row {n}</p>;
    }
    const R = asyncServer(Row);
    const before = storeCount();
    limitStores(before + 5);
    for (let n = 0; n < 12; n++) {
      cleanup();
      render(
        <Suspense fallback={null}>
          <R n={n} />
        </Suspense>,
      );
      await screen.findByText(`row ${n}`);
    }
    // Every new load is still cached, so its store stays (older tests' stores, whose loads were reset, went).
    expect(storeCount()).toBeGreaterThanOrEqual(12);
    // Once the cache has let the loads go, the next new store drops the old ones down to the limit.
    resetDesktopCache();
    cleanup();
    render(
      <Suspense fallback={null}>
        <R n={9999} />
      </Suspense>,
    );
    expect(await screen.findByText("row 9999")).toBeTruthy();
    expect(storeCount()).toBeLessThanOrEqual(before + 5);
    limitStores(400);
  });
});
