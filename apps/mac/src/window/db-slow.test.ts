import { describe, expect, it } from "vitest";
import { logSlowQueries, SLOW_QUERY_MS, statementHead } from "./db";

describe("slow statements", () => {
  it("are logged with their time and start, never their parameters", async () => {
    const lines: string[] = [];
    let now = 0;
    const realNow = performance.now.bind(performance);
    performance.now = () => now;
    try {
      const db = {
        query: async (_sql: string, _params?: unknown[]) => {
          now += SLOW_QUERY_MS + 5;
          return { rows: [] };
        },
        exec: async (_sql: string) => {
          now += 10;
          return [];
        },
      };
      logSlowQueries(db as never, (l) => lines.push(l));
      await db.query("select   value_key,\n suggestion from public.directory_clean_values where value_key > $1", ["secret@example.com"]);
      await db.exec("vacuum public.directory_jobs");
    } finally {
      performance.now = realNow;
    }
    expect(lines).toEqual([`[db] slow ${SLOW_QUERY_MS + 5} ms: select value_key, suggestion from public.directory_clean_values where value_key > $1`]);
    expect(statementHead("x".repeat(100), 10)).toBe(`${"x".repeat(10)}…`);
  });
});
