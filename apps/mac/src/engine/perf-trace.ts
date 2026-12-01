// Slow database statements, for scripts/perf-check.mjs (CLIMBOS_PERF_TRACE=1 only).
//
// PGlite runs Postgres on the engine's own thread, so a statement that takes
// half a second holds up every other request for half a second (the window
// stutters). This logs each statement over the threshold, inside transactions
// too, with the start of its SQL (never its parameters).

type Fn = (...args: unknown[]) => Promise<unknown>;
type Db = { query: Fn; exec: Fn; transaction: Fn };

/** Wraps `db`'s query, exec and transaction (and the statements inside transactions) in place. */
export function traceSlowStatements(db: Db, log: (line: string) => void, thresholdMs = 80): void {
  const sql = (s: unknown) => String(s).replace(/\s+/g, " ").slice(0, 160);
  const timed = (run: Fn, what: string): Fn =>
    async (...args) => {
      const t = performance.now();
      try {
        return await run(...args);
      } finally {
        const ms = performance.now() - t;
        if (ms > thresholdMs) log(`[perf] slow ${what} ${Math.round(ms)} ms${what === "transaction" ? "" : `: ${sql(args[0])}`}`);
      }
    };
  const query = db.query.bind(db);
  const exec = db.exec.bind(db);
  const transaction = db.transaction.bind(db);
  db.query = timed(query, "query");
  db.exec = timed(exec, "exec");
  db.transaction = timed(
    (callback: unknown, ...rest: unknown[]) =>
      transaction((tx: Db) => {
        const q = timed(tx.query.bind(tx), "query");
        const e = timed(tx.exec.bind(tx), "exec");
        // Everything else straight to the transaction itself (its methods may use private fields).
        const inner = new Proxy(tx, {
          get: (target, key) => {
            if (key === "query") return q;
            if (key === "exec") return e;
            const v = Reflect.get(target, key, target) as unknown;
            return typeof v === "function" ? v.bind(target) : v;
          },
        });
        return (callback as (tx: Db) => Promise<unknown>)(inner);
      }, ...rest),
    "transaction",
  );
}
