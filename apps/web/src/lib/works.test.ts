// What New test keeps in this browser goes when the person signs out. Node has no database of a browser's, so a small one stands in for it.
import { beforeEach, expect, test, vi } from "vitest";
import { keepWorks, keptWorks, placeOf } from "./works";
import { forgetWorks } from "./works-kept";

const rows = new Map<string, unknown>();
const answer = <T>(result: T) => { const r = { result, onsuccess: null as null | (() => void) }; setTimeout(() => r.onsuccess?.()); return r; };
const store = { put: (v: unknown, k: string) => void rows.set(k, v), delete: (k: string) => void rows.delete(k), getAllKeys: () => answer([...rows.keys()]), getAll: () => answer([...rows.values()]), clear: () => void rows.clear() };
beforeEach(() => {
  rows.clear();
  vi.stubGlobal("indexedDB", { open: () => answer({ close: () => {}, transaction: () => { const t = { objectStore: () => store, oncomplete: null as null | (() => void) }; setTimeout(() => t.oncomplete?.(), 5); return t; } }) });
});
const novel = { title: "Salt Road", fields: {}, name: "", typed: "The lorry was four hundred kilos over." };

test("signing out takes every text and picture that person kept, in every team and type, and nobody else's", async () => {
  for (const [user, team, type] of [["u1", "t1", "story"], ["u1", "t2", "video"], ["u1", "t1", "shelf"], ["u10", "t1", "story"]] as const) expect(await keepWorks(placeOf(user, team, type), [novel])).toBe(true);
  await forgetWorks("u1");
  expect([...rows.keys()]).toEqual(["u10:t1:story"]);
  // The page is still open for a moment, and what it was about to keep would be there for whoever comes next.
  expect(await keepWorks(placeOf("u1", "t1", "story"), [novel])).toBe(false);
  expect(await keptWorks(placeOf("u1", "t1", "story"))).toBeNull();
  expect(await keepWorks(placeOf("u2", "t1", "story"), [novel])).toBe(true);
});
test("where nobody is signed in any more, nothing is left of anybody", async () => {
  for (const user of ["u3", "u4"]) await keepWorks(placeOf(user, "t1", "story"), [novel]);
  await forgetWorks();
  expect(rows.size).toBe(0);
  // Whoever signs in after that keeps their texts as always.
  expect(await keepWorks(placeOf("u3", "t1", "story"), [novel])).toBe(true);
});
test("a browser without a database doesn't stop anybody from signing out", async () => {
  vi.stubGlobal("indexedDB", { open: () => { throw new Error("no"); } });
  await expect(forgetWorks("u5")).resolves.toBeUndefined();
});
