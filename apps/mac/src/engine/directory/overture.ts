import { randomBytes } from "@climbos/platform/crypto";
import type { OvertureQuery, OvertureRow } from "@climbos/leads";
import { dirHost, type DirHost } from "./host";

// Overture Maps Places for Find in the Mac app (apps/worker/src/overture.ts on servers): the same SQL on the Rust
// DuckDB (src-tauri/directory), in a small database of its own with httpfs reading Overture's public S3 bucket.
// The Mac app ships no @duckdb/node-api (docs/mac-architecture-plan.md stage 2).

export function makeRustOvertureQuery(opts: { memoryLimit?: string; threads?: number; maxParallel?: number; host?: DirHost } = {}): OvertureQuery & { close: () => void } {
  const host = opts.host ?? dirHost();
  const db = `overture-${randomBytes(4).toString("hex")}`;
  const call = <T = unknown>(op: string, p: Record<string, unknown> = {}) => host.request<T>(`duck.${op}`, { db, ...p });
  const maxParallel = opts.maxParallel ?? 2;
  let opening: Promise<void> | null = null;
  let seq = 0;
  let active = 0;
  const waiting: (() => void)[] = [];

  const open = async () => {
    await call("open", { config: { memory_limit: opts.memoryLimit ?? "192MB", threads: String(opts.threads ?? 2) } });
    const conn = `${db}:setup`;
    await call("connect", { conn });
    try {
      await call("run", { conn, sql: "INSTALL httpfs; LOAD httpfs;" });
      await call("run", {
        conn,
        sql: "SET GLOBAL s3_region = 'us-west-2'; SET GLOBAL parquet_metadata_cache = true; SET GLOBAL enable_http_metadata_cache = true; SET GLOBAL preserve_insertion_order = false;",
      });
    } finally {
      await call("close", { conn });
    }
  };

  const query = (async (sql: string, timeoutMs: number): Promise<OvertureRow[]> => {
    const deadline = Date.now() + timeoutMs;
    opening ??= open().catch((e: unknown) => {
      opening = null;
      throw e;
    });
    await opening;
    if (active >= maxParallel) await new Promise<void>((r) => waiting.push(r));
    active++;
    const conn = `${db}:q${++seq}`;
    let timer: NodeJS.Timeout | undefined;
    try {
      await call("connect", { conn });
      const pending = call<{ names: string[]; rows: unknown[][] }>("read", { conn, sql });
      const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void call("interrupt", { conn }).catch(() => {});
          reject(new Error(`Overture query took longer than ${Math.round(timeoutMs / 1000)} s`));
        }, Math.max(1, deadline - Date.now()));
      });
      const got = await Promise.race([pending, timedOut]);
      return got.rows.map((r) => Object.fromEntries(got.names.map((n, i) => [n, r[i]]))) as unknown as OvertureRow[];
    } finally {
      clearTimeout(timer);
      void call("close", { conn })
        .catch(() => {})
        .finally(() => {
          active--;
          waiting.shift()?.();
        });
    }
  }) as OvertureQuery & { close: () => void };
  query.close = () => {
    if (opening) void call("exit").catch(() => {});
    opening = null;
  };
  return query;
}
