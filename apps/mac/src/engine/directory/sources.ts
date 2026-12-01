import { SourceError, type Chunk, type SourceCursor } from "./chunks";
import { dbChunks, dbPreview, ENGINE_LABEL, connectionLabel, listTables, type DbConnections, type DbEngine, type DbSource, type DbTable } from "./databases";
import type { Duck } from "./duck";
import { dirHost } from "./host";
import { findPgRestore } from "./pg-restore";

// Where an import's rows come from, a chunk at a time (docs/Plan.md 10.14).
// Files are read where they are (an external drive is fine) and never loaded
// whole: each source writes chunk files of about `chunkBytes` that DuckDB
// reads and the import deletes, and says where to carry on after each one.
//
// Files (CSV/TSV, SQL dumps from pg_dump and mysqldump, pg_dump archives
// through pg_restore when it's on this Mac, SQLite, Excel, JSON and NDJSON,
// Parquet) are read by the Directory's Rust module (src-tauri/directory,
// `dir.source.*`) on a thread of its own, one chunk ahead. Live databases
// (Postgres, MySQL/MariaDB, read only) are read here (databases.ts).

export type SourceKind = "csv" | "sql" | "sqlite" | "xlsx" | "json" | "parquet" | "pgdump" | DbEngine;
export type Encoding = "utf-8" | "latin-1";

export type SourceTable = { name: string; columns: string[]; sample: (string | null)[][]; rows?: number | null };

/** One column of a JSON or Parquet source: the path of keys (or struct fields) to its value; `json` when it's kept as JSON text. */
export type Field = { path: string[]; json?: boolean };

export type Preview = {
  kind: SourceKind;
  /** The file (empty for a database). */
  path: string;
  filename: string;
  bytes: number;
  /** CSV only. */
  encoding?: Encoding;
  delimiter?: string;
  /** The columns to map (a CSV's header row, or the chosen table's or sheet's columns). */
  headers: string[];
  sample: string[][];
  /** SQL dumps, SQLite files, workbooks and databases: the tables (or sheets) found (a plain dump's first 64 MB). */
  tables?: SourceTable[];
  table?: string | null;
  /** About how many rows (Parquet exactly; JSON and databases estimated), when known. */
  rows?: number | null;
  /** Databases: the saved connection, the chosen table, or the custom query used instead. */
  connection_id?: string;
  db_table?: Pick<DbTable, "schema" | "name"> | null;
  query?: string | null;
  /** JSON and Parquet: where each column's value is (kept in the job so the import reads the same columns). */
  fields?: Field[];
};

export type { Chunk, SourceCursor };
export { SourceError };

/** The Rust module marks errors the import shouldn't retry (the file's format, a table that isn't there). */
const PERMANENT = "[source] ";

async function source<T>(command: string, params: Record<string, unknown>): Promise<T> {
  try {
    return await dirHost().request<T>(command, params);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.startsWith(PERMANENT)) throw new SourceError(msg.slice(PERMANENT.length));
    throw e instanceof Error ? e : new Error(msg);
  }
}

/** The Rust database the Directory's DuckDB is (JSON and Parquet are read and written there). */
const dbOf = (duck?: Duck) => duck?.id ?? null;

/** A file's columns, sample rows and (for files with several) its tables or sheets. */
export async function previewSource(path: string, table?: string | null, deps: { duck?: Duck } = {}): Promise<Preview> {
  // pg_restore is looked for here, so the engine's environment (CLIMBOS_PG_RESTORE) counts.
  return source<Preview>("dir.source.preview", { db: dbOf(deps.duck), path, table: table ?? null, pgRestore: findPgRestore() });
}

const sampleText = (rows: (string | null)[][]) => rows.map((r) => r.map((v) => v ?? ""));

/** A live database's tables, and the chosen table's (or query's) columns and sample rows. */
export async function previewDatabase(connections: DbConnections, connectionId: string, src: { table?: string | null; query?: string | null }): Promise<Preview> {
  const info = connections.get(connectionId);
  if (!info) throw new SourceError("That connection isn't saved on this Mac any more. Connect again.");
  const client = await connections.open(info);
  try {
    const tables = await listTables(client);
    const query = src.query?.trim() ? src.query.trim() : null;
    const chosen = query ? null : (tables.find((t) => t.label === src.table) ?? tables[0] ?? null);
    if (!query && !chosen) throw new SourceError("This database has no tables this user can read.");
    const p = await dbPreview(client, query ? { query } : { table: chosen });
    return {
      kind: info.engine,
      path: "",
      filename: `${ENGINE_LABEL[info.engine]} ${connectionLabel(info)}`,
      bytes: 0,
      headers: p.columns,
      sample: sampleText(p.sample),
      tables: tables.map((t) => ({ name: t.label, columns: [], sample: [], rows: t.rows })),
      table: chosen?.label ?? null,
      rows: chosen?.rows ?? null,
      connection_id: info.id,
      db_table: chosen ? { schema: chosen.schema, name: chosen.name } : null,
      query,
    };
  } finally {
    await client.close().catch(() => {});
  }
}

// ---------------------------------------------------------------- one entry point

/** What the import job knows about its source (the job's payload). */
export type SourcePayload = {
  format?: SourceKind;
  local_path?: string | null;
  table?: string | null;
  encoding?: Encoding | null;
  delimiter?: string | null;
  fields?: Field[] | null;
  connection_id?: string | null;
  db_table?: Pick<DbTable, "schema" | "name"> | null;
  query?: string | null;
  rows_estimate?: number | null;
};

export type SourceDeps = { duck: Duck; connections?: DbConnections };

export type OpenedSource = {
  chunks: AsyncGenerator<Chunk & { columns?: string[] }>;
  /** How big the source is in `unit`s (bytes of the file, or about how many rows a database sends; null when unknown). */
  total: number | null;
  unit: "bytes" | "rows";
  close(): Promise<void>;
};

/**
 * Opens a source where an import left off (`cursor`), as chunks in `work`.
 * `width` is how many columns the mapping has (the dataset's headers).
 */
export async function openSource(
  file: string | null,
  payload: SourcePayload,
  deps: SourceDeps,
  opts: { work: string; cursor: SourceCursor; width: number; chunkBytes: number; firstIndex: number; signal?: AbortSignal; onBytes?: (n: number, note?: string, rows?: number) => void },
): Promise<OpenedSource> {
  const kind = payload.format ?? "csv";
  const common = { chunkBytes: opts.chunkBytes, firstIndex: opts.firstIndex, signal: opts.signal };
  if (kind === "postgres" || kind === "mysql") {
    if (!deps.connections || !payload.connection_id) throw new SourceError("This import's database connection is missing.");
    const info = deps.connections.get(payload.connection_id);
    if (!info) throw new SourceError("This import's database connection was removed from this Mac. Connect again and start a new import.");
    const client = await deps.connections.open(info);
    const source: DbSource = payload.query ? { query: payload.query } : { table: payload.db_table ?? null };
    return {
      chunks: dbChunks(client, opts.work, { ...common, source, width: opts.width, cursor: opts.cursor }),
      total: payload.rows_estimate ?? null,
      unit: "rows",
      close: () => client.close().catch(() => {}),
    };
  }
  if (!file) throw new SourceError("The import has no file to read.");
  if (!["csv", "sql", "pgdump", "sqlite", "xlsx", "json", "parquet"].includes(kind)) throw new SourceError(`climbOS can't import ${String(kind)} sources.`);
  const opened = await source<{ handle: number; total: number | null; unit: "bytes" }>("dir.source.open", {
    db: dbOf(deps.duck),
    path: file,
    kind,
    table: payload.table ?? "",
    fields: payload.fields ?? [],
    width: opts.width,
    cursor: opts.cursor,
    chunkBytes: opts.chunkBytes,
    firstIndex: opts.firstIndex,
    work: opts.work,
    pgRestore: kind === "pgdump" ? findPgRestore() : null,
  });
  const { handle } = opened;
  // How far the reader has got between chunks (bytes, a note on what's slow, rows when it counts them).
  const off = dirHost().on("dir.source.progress", (e) => {
    if (e.handle === handle) opts.onBytes?.(Number(e.bytes), typeof e.note === "string" ? e.note : undefined, typeof e.rows === "number" ? e.rows : undefined);
  });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    off();
    await source("dir.source.close", { handle }).catch(() => {});
  };
  async function* chunks(): AsyncGenerator<Chunk & { columns?: string[] }> {
    try {
      for (;;) {
        if (opts.signal?.aborted) return;
        const chunk = await source<(Chunk & { columns?: string[] }) | null>("dir.source.next", { handle });
        if (!chunk) return;
        yield chunk;
      }
    } finally {
      await close();
    }
  }
  return { chunks: chunks(), total: opened.total, unit: "bytes", close };
}
