// Settings > Account > Emails: each switch shows what is kept, and saves itself.
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

const kept = vi.hoisted(() => ({ data: { "digest.of": { on: true }, "ready.of": { on: true } } as Record<string, { on: boolean }>, calls: [] as unknown[] }));
vi.mock("@/lib/call", () => ({
  useData: (fn: string) => ({ data: kept.data[fn] }), refresh: () => {},
  useAct: () => ({ busy: false, error: null, act: async (f: () => Promise<unknown>) => { await f(); } }),
  call: async (fn: string, args: unknown) => { kept.calls.push([fn, args]); },
}));
const { DigestCard } = await import("./settings-digest");
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { document.body.innerHTML = ""; kept.calls = []; });

test("the email about a finished test can be switched off on its own", async () => {
  const box = document.body.appendChild(document.createElement("div"));
  await act(async () => createRoot(box).render(<DigestCard />));
  const find = (label: string) => box.querySelector<HTMLElement>(`[role="switch"][aria-label="${label}"]`)!;
  expect(find("Your tests").getAttribute("aria-checked")).toBe("true");
  await act(async () => find("Your tests").click());
  expect(kept.calls).toEqual([["ready.set", { on: false }]]);
  await act(async () => find("Weekly digest").click());
  expect(kept.calls[1]).toEqual(["digest.set", { on: false }]);
});
