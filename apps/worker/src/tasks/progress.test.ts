import { describe, expect, it } from "vitest";
import type { Database } from "../db";
import { progressReporter } from "./context";

function fakeDb() {
  const writes: { stage: string; detail?: string; percent?: number; history: string[] }[] = [];
  const db = {
    asService: async (fn: (q: { query: (sql: string, params: unknown[]) => Promise<unknown> }) => Promise<unknown>) =>
      fn({
        query: async (_sql: string, params: unknown[]) => {
          writes.push(JSON.parse(String(params[2])));
          return { rows: [] };
        },
      }),
  } as unknown as Database;
  return { db, writes };
}

describe("progressReporter", () => {
  it("writes at most about once a second, keeps the latest report, and lists finished stages", async () => {
    const { db, writes } = fakeDb();
    let t = 10_000;
    const p = progressReporter(db, "req", "ws", () => t);
    p.report({ stage: "Looking up Austin, TX" });
    await new Promise((r) => setTimeout(r, 0));
    expect(writes).toHaveLength(1);
    // Quick reports inside the window collapse into one later write.
    p.report({ stage: "Searching the map", detail: "box 1 of 3", percent: 20 });
    p.report({ stage: "Searching the map", detail: "box 2 of 3", percent: 50.4 });
    expect(writes).toHaveLength(1);
    t += 1_000;
    await p.flush();
    expect(writes).toHaveLength(2);
    expect(writes[1]).toMatchObject({ stage: "Searching the map", detail: "box 2 of 3", percent: 50, history: ["Looking up Austin, TX"] });
  });

  it("never throws when the write fails", async () => {
    const db = { asService: async () => Promise.reject(new Error("db down")) } as unknown as Database;
    const p = progressReporter(db, "req", "ws");
    p.report({ stage: "Reading the website" });
    await expect(p.flush()).resolves.toBeUndefined();
  });
});
