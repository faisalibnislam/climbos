// Runs Overture Maps Places queries with DuckDB, reading GeoParquet straight
// from Overture's public S3 bucket (us-west-2, no credentials). Worker only:
// DuckDB is a native module and must never reach the web app.
//
// One DuckDB instance is shared and kept small for the 512 MB Fly machine:
// memory_limit 192MB and 2 threads by default (measured: the whole worker
// process peaks near 300 MB during a search). Each query gets its own
// connection, at most MAX_PARALLEL at once (the queries wait on S3, not the
// CPU); one that runs past its time budget is interrupted. Parquet footers are
// cached, so later searches in an area already read are much faster.
//
// The httpfs extension is installed into DUCKDB_EXTENSION_DIRECTORY when the
// Docker image is built (see apps/worker/Dockerfile), so a cold start needs no
// download. Elsewhere DuckDB installs it on first use.

import type { OvertureQuery, OvertureRow } from "@climbos/leads";
import type { DuckDBInstance } from "@duckdb/node-api";

export type OvertureDuckDbOptions = {
  memoryLimit?: string;
  threads?: number;
  extensionDirectory?: string;
  /** Queries running at once; more wait their turn. */
  maxParallel?: number;
};

export const MAX_PARALLEL = 2;

/** Makes the query function; DuckDB opens on the first query. */
export function makeOvertureQuery(opts: OvertureDuckDbOptions = {}): OvertureQuery & { close: () => void } {
  let opening: Promise<DuckDBInstance> | null = null;
  const maxParallel = opts.maxParallel ?? MAX_PARALLEL;
  let active = 0;
  const waiting: (() => void)[] = [];

  const open = async (): Promise<DuckDBInstance> => {
    const { DuckDBInstance } = await import("@duckdb/node-api");
    const options: Record<string, string> = {
      memory_limit: opts.memoryLimit ?? "192MB",
      threads: String(opts.threads ?? 2),
    };
    const extDir = opts.extensionDirectory ?? process.env.DUCKDB_EXTENSION_DIRECTORY;
    if (extDir) options.extension_directory = extDir;
    const instance = await DuckDBInstance.create(":memory:", options);
    const c = await instance.connect();
    try {
      await c.run("INSTALL httpfs; LOAD httpfs;");
      // Global settings, so every later connection has them.
      await c.run(
        "SET GLOBAL s3_region = 'us-west-2'; SET GLOBAL parquet_metadata_cache = true; SET GLOBAL enable_http_metadata_cache = true; SET GLOBAL preserve_insertion_order = false;",
      );
    } finally {
      c.closeSync();
    }
    return instance;
  };

  const slot = async () => {
    if (active >= maxParallel) await new Promise<void>((r) => waiting.push(r));
    active++;
  };
  const release = () => {
    active--;
    waiting.shift()?.();
  };

  const query = (async (sql: string, timeoutMs: number): Promise<OvertureRow[]> => {
    const deadline = Date.now() + timeoutMs;
    opening ??= open().catch((e) => {
      opening = null;
      throw e;
    });
    const instance = await opening;
    await slot();
    const connection = await instance.connect();
    let timer: NodeJS.Timeout | undefined;
    const pending = connection.runAndReadAll(sql);
    try {
      const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          connection.interrupt();
          reject(new Error(`Overture query took longer than ${Math.round(timeoutMs / 1000)} s`));
        }, Math.max(1, deadline - Date.now()));
      });
      const reader = await Promise.race([pending, timedOut]);
      return reader.getRowObjectsJson() as unknown as OvertureRow[];
    } finally {
      clearTimeout(timer);
      // Free the slot once the query has really stopped, not just timed out.
      void pending.catch(() => undefined).finally(() => {
        connection.closeSync();
        release();
      });
    }
  }) as OvertureQuery & { close: () => void };

  query.close = () => {
    void opening?.then((i) => i.closeSync()).catch(() => undefined);
    opening = null;
  };
  return query;
}
