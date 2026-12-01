// The Fly worker's Postgres pool for db.ts's Database (main.ts). Kept apart so
// the Mac app's background window, which has no pg driver, can bundle the tasks.

import pg from "pg";
import type { Config } from "./config";
import type { Queryable, Transact } from "./db";

export function pgTransact(pool: pg.Pool): Transact {
  return async (fn) => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      const out = await fn(client as unknown as Queryable);
      await client.query("commit");
      return out;
    } catch (e) {
      await client.query("rollback").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  };
}

export function createPool(config: Pick<Config, "databaseUrl" | "databaseCaCert" | "maxPoolSize">): pg.Pool {
  let connectionString = config.databaseUrl;
  let ssl: pg.PoolConfig["ssl"];
  if (config.databaseCaCert) {
    // With a CA given, verify the server against it and ignore any sslmode in the URL.
    const u = new URL(connectionString);
    u.searchParams.delete("sslmode");
    connectionString = u.toString();
    ssl = { ca: config.databaseCaCert, rejectUnauthorized: true };
  }
  return new pg.Pool({
    connectionString,
    ssl,
    max: config.maxPoolSize,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: "climbos-worker",
  });
}
