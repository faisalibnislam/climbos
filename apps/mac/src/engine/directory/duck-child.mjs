// The Directory's DuckDB in a process of its own (see duck.ts, openDuck with
// child: true). The engine sends SQL over IPC; this process runs it and sends
// back rows, progress and errors. DuckDB's memory cap covers its buffer pool
// but not the per-thread Parquet buffers and the memory macOS keeps after a
// big query, so heavy work here can't grow the engine (PGlite, the web app's
// stand-in) and the engine restarts this process after a heavy job to give
// that memory back. Plain JavaScript, so it runs from source in tests and is
// copied beside the bundled engine (scripts/build-engine.mjs).

import { DuckDBInstance } from "@duckdb/node-api";

let instance = null;
const conns = new Map();

const reply = (id, ok, value) => process.send?.({ id, ok, value });

process.on("message", async (m) => {
  try {
    switch (m.op) {
      case "open":
        instance = await DuckDBInstance.create(":memory:", m.config);
        return reply(m.id, true, null);
      case "connect":
        conns.set(m.conn, await instance.connect());
        return reply(m.id, true, null);
      case "run":
        await conns.get(m.conn).run(m.sql, m.params ?? undefined);
        return reply(m.id, true, null);
      case "read": {
        const r = await conns.get(m.conn).runAndReadAll(m.sql, m.params ?? undefined);
        return reply(m.id, true, r.getRowObjectsJS());
      }
      case "progress": {
        const p = conns.get(m.conn)?.progress;
        return reply(m.id, true, p ? { percentage: p.percentage, rows_processed: Number(p.rows_processed), total_rows_to_process: Number(p.total_rows_to_process) } : null);
      }
      case "interrupt":
        conns.get(m.conn)?.interrupt();
        return reply(m.id, true, null);
      case "close":
        conns.get(m.conn)?.closeSync();
        conns.delete(m.conn);
        return reply(m.id, true, null);
      case "rss":
        return reply(m.id, true, process.memoryUsage().rss);
      case "exit":
        for (const c of conns.values()) c.closeSync();
        instance?.closeSync();
        reply(m.id, true, null);
        return setTimeout(() => process.exit(0), 10);
      default:
        return reply(m.id, false, `Unknown operation ${m.op}`);
    }
  } catch (e) {
    reply(m.id, false, e instanceof Error ? e.message : String(e));
  }
});

// The engine went away: so does this process.
process.on("disconnect", () => process.exit(0));
