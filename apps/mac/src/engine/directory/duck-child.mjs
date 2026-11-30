// The Directory's DuckDB in a process of its own (see duck.ts, openDuck with
// child: true). The engine sends SQL over IPC; this process runs it and sends
// back rows, progress and errors. DuckDB's memory cap covers its buffer pool
// but not the per-thread Parquet buffers and the memory macOS keeps after a
// big query, so heavy work here can't grow the engine (PGlite, the web app's
// stand-in) and the engine restarts this process after a heavy job to give
// that memory back. Plain JavaScript, so it runs from source in tests and is
// copied beside the bundled engine (scripts/build-engine.mjs).

import { DuckDBInstance } from "@duckdb/node-api";
import { execFile } from "node:child_process";

// DUCK_TRACE=1: each statement's time and peak memory (macOS physical footprint and RSS) on stderr, for finding
// what grows with the size of the directory.
const TRACE = process.env.DUCK_TRACE === "1";
const footprint = () =>
  new Promise((resolve) =>
    execFile("footprint", ["-p", String(process.pid)], (err, out) => {
      const m = /Footprint:\s*([\d.]+)\s*(KB|MB|GB)/.exec(String(out));
      resolve(err || !m ? 0 : Number(m[1]) * { KB: 1e3, MB: 1e6, GB: 1e9 }[m[2]]);
    }),
  );
async function traced(sql, fn) {
  if (!TRACE) return fn();
  const t0 = Date.now();
  let foot = 0;
  let rss = process.memoryUsage().rss;
  let busy = false;
  const timer = setInterval(() => {
    rss = Math.max(rss, process.memoryUsage().rss);
    if (busy) return;
    busy = true;
    void footprint().then((f) => ((foot = Math.max(foot, f)), (busy = false)));
  }, 200);
  try {
    return await fn();
  } finally {
    clearInterval(timer);
    foot = Math.max(foot, await footprint());
    const ms = Date.now() - t0;
    if (ms > 300) process.stderr.write(`[duck-trace] ${ms} ms foot ${(foot / 1e9).toFixed(2)} GB rss ${(rss / 1e9).toFixed(2)} GB | ${String(sql).replace(/\s+/g, " ").slice(0, 160)}\n`);
  }
}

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
        await traced(m.sql, () => conns.get(m.conn).run(m.sql, m.params ?? undefined));
        return reply(m.id, true, null);
      case "read": {
        const r = await traced(m.sql, () => conns.get(m.conn).runAndReadAll(m.sql, m.params ?? undefined));
        // Column types as plain data (typeId, and entry names and types for structs).
        return reply(m.id, true, { rows: r.getRowObjectsJS(), names: r.columnNames(), types: JSON.parse(JSON.stringify(r.columnTypes(), (_k, v) => (typeof v === "bigint" ? Number(v) : v))) });
      }
      case "append": {
        const ap = await conns.get(m.conn).createAppender(m.table);
        for (const row of m.rows) {
          for (const [kind, v] of row) {
            if (kind === "null") ap.appendNull();
            else if (kind === "boolean") ap.appendBoolean(v);
            else if (kind === "integer") ap.appendInteger(v);
            else if (kind === "double") ap.appendDouble(v);
            else if (kind === "bigint") ap.appendBigInt(BigInt(v));
            else ap.appendVarchar(String(v));
          }
          ap.endRow();
        }
        ap.closeSync();
        return reply(m.id, true, null);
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
