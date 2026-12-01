import { describe, expect, it } from "vitest";
import { traceSlowStatements } from "./perf-trace";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("slow statement trace", () => {
  it("logs statements over the threshold, inside transactions too, and passes results through", async () => {
    const tx = {
      query: async (sql: unknown) => (await wait(String(sql).includes("slow") ? 30 : 0), { rows: [sql] }),
      exec: async () => [],
      transaction: async () => null,
    };
    const db = {
      query: async (sql: unknown) => (await wait(String(sql).includes("slow") ? 30 : 0), { rows: [sql] }),
      exec: async () => [],
      transaction: async (fn: unknown) => (fn as (t: typeof tx) => Promise<unknown>)(tx),
    };
    const lines: string[] = [];
    traceSlowStatements(db, (l) => lines.push(l), 20);
    expect(await db.query("select 1")).toEqual({ rows: ["select 1"] });
    await db.query("select   slow\n from t");
    const inTx = await db.transaction(async (t: typeof tx) => (await t.query("select slow_in_tx()")).rows[0]);
    expect(inTx).toBe("select slow_in_tx()");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^\[perf\] slow query \d+ ms: select slow from t$/);
    expect(lines[1]).toMatch(/slow query \d+ ms: select slow_in_tx\(\)/);
    expect(lines[2]).toMatch(/^\[perf\] slow transaction \d+ ms$/);
  });
});
