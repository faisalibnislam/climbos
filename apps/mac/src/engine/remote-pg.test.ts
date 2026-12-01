import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { createDbBridge } from "./db-bridge";
import { remotePg } from "./remote-pg";

// The Node engine's view of the window's database (remote-pg.ts) against the
// window's side (db-bridge.ts), with JSON in between as on the real bridge.
async function pair(idleMs?: number) {
  const db = await PGlite.create();
  const bridge = createDbBridge(db, idleMs ? { idleMs } : {});
  const shell = { request: async <T>(command: string, params: unknown) => JSON.parse(JSON.stringify(await bridge.handle(command, JSON.parse(JSON.stringify(params)) as Record<string, unknown>))) as T };
  return { db, bridge, pg: remotePg(shell) };
}

describe("the window's database from the engine", () => {
  it("keeps dates, bytes and big integers, and runs sql`` templates", async () => {
    const { pg } = await pair();
    await pg.db.exec("create table t (id int8 primary key, at timestamptz, data bytea, note text)");
    const at = new Date("2026-12-01T10:00:00.000Z");
    await pg.db.query("insert into t values ($1, $2, $3, $4)", [1, at, Uint8Array.of(1, 2, 3), "x"]);
    const r = await pg.db.query<{ id: number; at: Date; data: Uint8Array }>("select id, at, data from t");
    expect(r.rows[0]!.at).toEqual(at);
    expect([...r.rows[0]!.data]).toEqual([1, 2, 3]);
    const s = await pg.db.sql<{ note: string }>`select note from t where id = ${1}`;
    expect(s.rows).toEqual([{ note: "x" }]);
  });

  it("commits transactions and rolls back failed ones", async () => {
    const { pg, bridge } = await pair();
    await pg.db.exec("create table n (id int primary key)");
    await pg.db.transaction(async (tx) => {
      await tx.query("insert into n values (1)");
      await tx.query("insert into n values (2)");
    });
    await expect(pg.db.transaction(async (tx) => {
      await tx.query("insert into n values (3)");
      await tx.query("insert into n values (1)");
    })).rejects.toThrow();
    expect((await pg.db.query("select id from n order by id")).rows).toEqual([{ id: 1 }, { id: 2 }]);
    expect(bridge.open()).toBe(0);
  });

  it("rolls back a transaction the engine leaves open", async () => {
    const { pg, bridge } = await pair(200);
    await pg.db.exec("create table m (id int)");
    const r = pg.db.transaction(async (tx) => {
      await tx.query("insert into m values (1)");
      await new Promise((res) => setTimeout(res, 400));
      await tx.query("insert into m values (2)");
    });
    await expect(r).rejects.toThrow(/ended/);
    expect(bridge.open()).toBe(0);
    expect((await pg.db.query("select count(*)::int as n from m")).rows).toEqual([{ n: 0 }]);
  });
});
