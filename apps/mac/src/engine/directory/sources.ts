import { createReadStream, readdirSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, extname } from "node:path";
import { CsvStream } from "@climbos/leads/directory";
import { ChunkWriter, csvField, SourceError, type Chunk, type SourceCursor } from "./chunks";
import { dbChunks, dbPreview, ENGINE_LABEL, connectionLabel, listTables, type DbConnections, type DbEngine, type DbSource, type DbTable } from "./databases";
import type { Duck } from "./duck";
import { jsonChunks, jsonPreview, parquetChunks, parquetPreview, type Field } from "./duck-sources";
import { findPgRestore, NO_PG_RESTORE, pgArchiveKind, runPgRestore, splitTable } from "./pg-restore";
import { looksLikeDump, SqlDumpReader, type DumpTable } from "./sql-dump";
import { openWorkbook, readSharedStrings, sheetRows, workbookTables } from "./xlsx";

// Where an import's rows come from, a chunk at a time (docs/Plan.md 10.14).
// Files are read where they are (an external drive is fine) and never loaded
// whole: each source writes chunk files of about `chunkBytes` that DuckDB
// reads and the import deletes, and says where to carry on after each one.
//
// Files: CSV/TSV, SQL dumps (pg_dump plain, mysqldump), pg_dump archives
// (through pg_restore when it's on this Mac), SQLite, Excel (.xlsx), JSON and
// NDJSON, Parquet. Live databases: Postgres and MySQL/MariaDB, read only.

export type SourceKind = "csv" | "sql" | "sqlite" | "xlsx" | "json" | "parquet" | "pgdump" | DbEngine;
export type Encoding = "utf-8" | "latin-1";

export type SourceTable = { name: string; columns: string[]; sample: (string | null)[][]; rows?: number | null };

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

const SQLITE_MAGIC = "SQLite format 3\u0000";

export async function detectKind(path: string): Promise<SourceKind> {
  if (statSync(path).isDirectory()) {
    if (await pgArchiveKind(path)) return "pgdump";
    throw new SourceError("That's a folder. Choose a file (or a pg_dump directory-format folder).");
  }
  const fh = await open(path, "r");
  try {
    const head = Buffer.alloc(65536);
    const { bytesRead } = await fh.read(head, 0, head.length, 0);
    const text = head.subarray(0, bytesRead).toString("latin1");
    const ext = extname(path).toLowerCase();
    if (text.startsWith(SQLITE_MAGIC)) return "sqlite";
    if (text.startsWith("PAR1")) return "parquet";
    if (text.startsWith("PK\u0003\u0004")) {
      if (ext === ".xlsx" || ext === ".xlsm" || text.includes("xl/")) return "xlsx";
      throw new SourceError("That's a zip file. climbOS reads Excel workbooks (.xlsx), or unzip it and choose the file inside.");
    }
    if (text.startsWith("\u00d0\u00cf\u0011\u00e0")) throw new SourceError("That's an old Excel file (.xls). Open it in Excel or Numbers and save it as .xlsx or CSV.");
    if (text.startsWith("PGDMP") || (await pgArchiveKind(path))) return "pgdump";
    if (ext === ".sql" || looksLikeDump(text)) return "sql";
    const first = /^(?:\u00ef\u00bb\u00bf)?\s*([[{])/.exec(text.slice(0, 4096))?.[1];
    if ([".json", ".ndjson", ".jsonl"].includes(ext) || first) return "json";
    return "csv";
  } finally {
    await fh.close();
  }
}

/** UTF-8 unless the bytes aren't valid UTF-8, then Latin-1 (close to Windows-1252, which older exports use). */
export function guessEncoding(bytes: Uint8Array): Encoding {
  // A multi-byte character may be cut at the end of the sample: streaming mode doesn't count that as an error.
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
    return "utf-8";
  } catch {
    return "latin-1";
  }
}

/** The same rule as the web importer's CsvStream: comma, unless the header has more semicolons or tabs. */
export function pickSeparator(line: string): string {
  const n = (c: string) => line.split(c).length - 1;
  const commas = n(",");
  if (n(";") > commas) return ";";
  if (n("\t") > commas) return "\t";
  return ",";
}

const sampleText = (rows: (string | null)[][]) => rows.map((r) => r.map((v) => v ?? ""));

/** A file's columns, sample rows and (for files with several) its tables or sheets. */
export async function previewSource(path: string, table?: string | null, deps: { duck?: Duck } = {}): Promise<Preview> {
  const st = statSync(path);
  const kind = await detectKind(path);
  const base = { path, filename: basename(path), bytes: st.isDirectory() ? 0 : st.size };
  if (kind === "sqlite") {
    const tables = await sqliteTables(path);
    const chosen = tables.find((t) => t.name === table) ?? tables[0] ?? null;
    return { kind, ...base, tables, table: chosen?.name ?? null, headers: chosen?.columns ?? [], sample: sampleText(chosen?.sample ?? []), rows: chosen?.rows ?? null };
  }
  if (kind === "sql") {
    const tables = await dumpTables(path, 64 * 1024 * 1024);
    const chosen = tables.find((t) => t.name === table) ?? tables.find((t) => t.sample.length) ?? tables[0] ?? null;
    return { kind, ...base, tables, table: chosen?.name ?? null, headers: chosen?.columns ?? [], sample: sampleText(chosen?.sample ?? []) };
  }
  if (kind === "pgdump") {
    const bin = findPgRestore();
    if (!bin) throw new SourceError(NO_PG_RESTORE);
    const tables = await archiveTables(bin, path, table ?? null);
    const chosen = tables.find((t) => t.name === table) ?? tables.find((t) => t.sample.length) ?? tables[0] ?? null;
    return { kind, ...base, bytes: base.bytes || dirSize(path), tables, table: chosen?.name ?? null, headers: chosen?.columns ?? [], sample: sampleText(chosen?.sample ?? []) };
  }
  if (kind === "xlsx") {
    const { tables } = await workbookTables(path);
    if (!tables.length) throw new SourceError("This workbook has no sheets climbOS can read.");
    const chosen = tables.find((t) => t.name === table) ?? tables.find((t) => t.columns.some(Boolean) && t.sample.length) ?? tables[0]!;
    return { kind, ...base, tables, table: chosen.name, headers: chosen.columns, sample: sampleText(chosen.sample), rows: chosen.rows };
  }
  if (kind === "json") {
    const p = await jsonPreview(path);
    return { kind, ...base, headers: p.headers, sample: sampleText(p.sample), rows: p.rows, fields: p.fields };
  }
  if (kind === "parquet") {
    if (!deps.duck) throw new SourceError("Parquet files need the Directory's DuckDB.");
    const p = await parquetPreview(deps.duck, path);
    return { kind, ...base, headers: p.headers, sample: sampleText(p.sample), rows: p.rows, fields: p.fields };
  }
  const fh = await open(path, "r");
  try {
    const buf = Buffer.alloc(Math.min(st.size, 1024 * 1024));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const bom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? 3 : 0;
    const bytes = buf.subarray(bom, bytesRead);
    const encoding = guessEncoding(bytes);
    let text = new TextDecoder(encoding === "utf-8" ? "utf-8" : "latin1").decode(bytes);
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const nl = text.indexOf("\n");
    const delimiter = pickSeparator(nl < 0 ? text : text.slice(0, nl));
    const s = new CsvStream();
    const got = s.push(text);
    if (bytesRead >= st.size) got.push(...s.end());
    if (!got[0]?.length) throw new Error("The file needs a header row.");
    return { kind, ...base, encoding, delimiter, headers: got[0], sample: got.slice(1, 6) };
  } finally {
    await fh.close();
  }
}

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

// ---------------------------------------------------------------- chunks

/**
 * Splits a CSV into chunks at row boundaries, starting at byte `offset`
 * (0, or a boundary saved earlier). A newline only ends a row when it isn't
 * inside quotes; a file whose quotes never balance is still cut, at four
 * times the chunk size, so a broken file can't grow one chunk forever.
 */
export async function* csvChunks(path: string, dir: string, opts: { offset: number; chunkBytes: number; firstIndex: number; signal?: AbortSignal }): AsyncGenerator<Chunk> {
  const fh = await open(path, "r");
  const out = new ChunkWriter(dir, opts.firstIndex);
  const buf = Buffer.alloc(8 * 1024 * 1024);
  let pos = opts.offset;
  let chunkStart = pos;
  let odd = false;
  let quotedNewline = false;
  try {
    for (;;) {
      if (opts.signal?.aborted) return;
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (bytesRead === 0) break;
      let from = 0;
      const target = opts.chunkBytes - (pos - chunkStart);
      // Bytes before the target only need their quotes counted.
      let i = 0;
      const n = bytesRead;
      const limit = Math.min(n, Math.max(0, target));
      for (; i < limit; i++) {
        const c = buf[i]!;
        if (c === 34) odd = !odd;
        else if (c === 10 && odd) quotedNewline = true;
      }
      // Past the target: cut at the first newline outside quotes.
      let cut = -1;
      const force = pos - chunkStart + i >= opts.chunkBytes * 4;
      for (; i < n; i++) {
        const c = buf[i]!;
        if (c === 34) odd = !odd;
        else if (c === 10) {
          if (!odd || force) {
            cut = i + 1;
            break;
          }
          quotedNewline = true;
        }
      }
      if (cut < 0) {
        await out.write(buf.subarray(from, n));
        pos += n;
        continue;
      }
      await out.write(buf.subarray(from, cut));
      pos += cut;
      from = cut;
      const file = (await out.close())!;
      yield { file, header: chunkStart === 0, parallel: !quotedNewline, bytesDone: pos, next: { offset: pos } };
      chunkStart = pos;
      odd = false;
      quotedNewline = false;
    }
    const file = await out.close();
    if (file) yield { file, header: chunkStart === 0, parallel: !quotedNewline, bytesDone: pos, next: { offset: pos } };
  } finally {
    await out.close().catch(() => {});
    await fh.close();
  }
}

/** Reads up to `maxBytes` of a dump and lists its tables with a few sample rows each. */
export async function dumpTables(path: string, maxBytes: number): Promise<SourceTable[]> {
  return dumpTablesFrom(createReadStream(path, { end: maxBytes - 1, highWaterMark: 1024 * 1024 }));
}

async function dumpTablesFrom(input: AsyncIterable<Buffer | string>, enough?: (tables: Map<string, string[]>, samples: Map<string, unknown[]>) => boolean): Promise<SourceTable[]> {
  const samples = new Map<string, (string | null)[][]>();
  const reader = new SqlDumpReader({
    onRow: (t, values) => {
      const s = samples.get(t) ?? [];
      if (s.length < 5) s.push(values);
      samples.set(t, s);
    },
  });
  const dec = new TextDecoder("utf-8");
  for await (const piece of input) {
    reader.push(typeof piece === "string" ? piece : dec.decode(piece, { stream: true }));
    if (enough?.(reader.tables, samples)) break;
  }
  reader.push(dec.decode());
  reader.end();
  return [...reader.tables.entries()].map(([name, columns]) => ({ name, columns, sample: samples.get(name) ?? [] }));
}

/** The chosen table's rows from a dump, as CSV chunks without a header. `skipRows` rows already imported are passed over. */
export function dumpChunks(path: string, dir: string, opts: { table: string; skipRows: number; chunkBytes: number; firstIndex: number; signal?: AbortSignal }): AsyncGenerator<Chunk & { columns: string[] }> {
  const stream = createReadStream(path, { highWaterMark: 4 * 1024 * 1024 });
  return dumpChunksFrom({ pieces: stream, bytes: () => stream.bytesRead, close: () => stream.destroy() }, dir, opts);
}

async function* dumpChunksFrom(
  input: { pieces: AsyncIterable<Buffer | string>; bytes: () => number; close: () => void; done?: Promise<void> },
  dir: string,
  opts: { table: string; skipRows: number; chunkBytes: number; firstIndex: number; signal?: AbortSignal },
): AsyncGenerator<Chunk & { columns: string[] }> {
  const out = new ChunkWriter(dir, opts.firstIndex);
  let columns: string[] | null = null;
  let seen = 0;
  let taken = 0;
  const reader = new SqlDumpReader({
    onRow: (t, values, cols) => {
      if (t !== opts.table) return;
      columns ??= reader.tables.get(t) ?? cols;
      seen++;
      if (seen <= opts.skipRows) return;
      // INSERTs that name their columns in another order are put back in the table's order.
      const ordered = cols.length && cols !== columns && cols.join() !== columns.join() ? columns.map((c) => values[cols.indexOf(c)] ?? null) : values;
      out.push(`${columns.map((_, i) => csvField(ordered[i] ?? null)).join(",")}\n`);
      taken++;
    },
  });
  const dec = new TextDecoder("utf-8");
  try {
    for await (const piece of input.pieces) {
      if (opts.signal?.aborted) return;
      reader.push(typeof piece === "string" ? piece : dec.decode(piece, { stream: true }));
      await out.drainIfLarge();
      if (out.size >= opts.chunkBytes && columns) {
        const file = (await out.close())!;
        yield { file, format: "csv", header: false, parallel: false, bytesDone: input.bytes(), next: { rows: opts.skipRows + taken }, columns };
      }
    }
    reader.push(dec.decode());
    reader.end();
    await input.done;
    if (!columns && !reader.tables.has(opts.table)) throw new SourceError(`The table ${opts.table} isn't in this file.`);
    const file = await out.close();
    if (file && columns) yield { file, format: "csv", header: false, parallel: false, bytesDone: input.bytes(), next: { rows: opts.skipRows + taken }, columns };
  } finally {
    input.close();
    await out.close().catch(() => {});
  }
}

// ---------------------------------------------------------------- pg_dump archives

function dirSize(path: string): number {
  try {
    const st = statSync(path);
    if (!st.isDirectory()) return st.size;
    let n = 0;
    for (const f of readdirSync(path)) n += statSync(`${path}/${f}`).size;
    return n;
  } catch {
    return 0;
  }
}

/** An archive's tables (from its schema) and sample rows of the chosen table (from its data). */
async function archiveTables(bin: string, archive: string, table: string | null): Promise<SourceTable[]> {
  const schema = runPgRestore(bin, archive, { schemaOnly: true });
  const tables = await dumpTablesFrom(schema.stdout);
  await schema.done;
  const chosen = tables.find((t) => t.name === table) ?? tables[0];
  if (chosen) {
    const data = runPgRestore(bin, archive, { table: splitTable(chosen.name) });
    const got = await dumpTablesFrom(data.stdout, (_t, samples) => (samples.get(chosen.name)?.length ?? 0) >= 5);
    data.kill();
    await data.done;
    chosen.sample = got.find((t) => t.name === chosen.name)?.sample ?? [];
  }
  return tables;
}

/** A table of a pg_dump archive as CSV chunks, converted to plain SQL by pg_restore as it's read. */
function pgArchiveChunks(archive: string, dir: string, opts: { table: string; skipRows: number; chunkBytes: number; firstIndex: number; signal?: AbortSignal }) {
  const bin = findPgRestore();
  if (!bin) throw new SourceError(NO_PG_RESTORE);
  const r = runPgRestore(bin, archive, { table: splitTable(opts.table) });
  let bytes = 0;
  r.stdout.on("data", (d: Buffer) => (bytes += d.length));
  return dumpChunksFrom({ pieces: r.stdout, bytes: () => bytes, close: () => r.kill(), done: r.done }, dir, opts);
}

// ---------------------------------------------------------------- SQLite

type SqliteDb = {
  prepare(sql: string): { all(...p: unknown[]): Record<string, unknown>[]; get(...p: unknown[]): Record<string, unknown> | undefined };
  close(): void;
};

async function openSqlite(path: string): Promise<SqliteDb> {
  const { DatabaseSync } = (await import("node:sqlite")) as unknown as { DatabaseSync: new (p: string, o: object) => SqliteDb };
  return new DatabaseSync(path, { readOnly: true });
}

const qi = (name: string) => `"${name.replace(/"/g, '""')}"`;
const sqliteText = (v: unknown): string | null =>
  v === null || v === undefined || v instanceof Uint8Array ? null : typeof v === "bigint" ? v.toString() : String(v);

export async function sqliteTables(path: string): Promise<SourceTable[]> {
  const db = await openSqlite(path);
  try {
    const names = db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name").all().map((r) => String(r.name));
    return names.map((name) => {
      const columns = db.prepare(`pragma table_info(${qi(name)})`).all().map((r) => String(r.name));
      const sample = db.prepare(`select * from ${qi(name)} limit 5`).all().map((r) => columns.map((c) => sqliteText(r[c])));
      let rows: number | null = null;
      try {
        rows = Number(db.prepare(`select max(rowid) as n from ${qi(name)}`).get()?.n ?? 0);
      } catch {
        rows = null;
      }
      return { name, columns, sample, rows };
    });
  } finally {
    db.close();
  }
}

/** A table of a SQLite file in rowid order, as CSV chunks without a header, after `afterRowid`. */
export async function* sqliteChunks(path: string, dir: string, opts: { table: string; afterRowid: number; chunkBytes: number; firstIndex: number; signal?: AbortSignal }): AsyncGenerator<Chunk & { columns: string[] }> {
  const db = await openSqlite(path);
  const out = new ChunkWriter(dir, opts.firstIndex);
  const size = statSync(path).size;
  try {
    const columns = db.prepare(`pragma table_info(${qi(opts.table)})`).all().map((r) => String(r.name));
    if (!columns.length) throw new SourceError(`The table ${opts.table} isn't in this file.`);
    const max = Number(db.prepare(`select max(rowid) as n from ${qi(opts.table)}`).get()?.n ?? 0);
    const page = db.prepare(`select rowid as "__climbos_rowid", * from ${qi(opts.table)} where rowid > ? order by rowid limit 20000`);
    let last = opts.afterRowid;
    for (;;) {
      if (opts.signal?.aborted) return;
      const batch = page.all(last);
      if (!batch.length) break;
      for (const r of batch) out.push(`${columns.map((c) => csvField(sqliteText(r[c]))).join(",")}\n`);
      await out.drainIfLarge();
      last = Number(batch[batch.length - 1]!.__climbos_rowid);
      const done = max > 0 ? Math.min(size, Math.round((last / max) * size)) : size;
      if (out.size >= opts.chunkBytes) {
        const file = (await out.close())!;
        yield { file, format: "csv", header: false, parallel: false, bytesDone: done, next: { rowid: last }, columns };
      }
      // Lets the interface's requests through between pages (node:sqlite is synchronous).
      await new Promise((r) => setImmediate(r));
    }
    const file = await out.close();
    if (file) yield { file, format: "csv", header: false, parallel: false, bytesDone: size, next: { rowid: last }, columns };
  } finally {
    await out.close().catch(() => {});
    db.close();
  }
}


// ---------------------------------------------------------------- Excel

/**
 * A sheet's rows (after its header row) as CSV chunks without a header,
 * `skipRows` rows already taken passed over. The workbook's shared text is
 * read first (it's what most cells point into), then the sheet streams.
 */
export async function* xlsxChunks(
  path: string,
  dir: string,
  opts: { sheet: string; width: number; skipRows: number; chunkBytes: number; firstIndex: number; signal?: AbortSignal; onBytes?: (bytes: number, note?: string, rows?: number) => void },
): AsyncGenerator<Chunk> {
  const wb = await openWorkbook(path);
  const sheet = wb.sheets.find((s) => s.name === opts.sheet);
  if (!sheet) throw new SourceError(`The sheet ${opts.sheet} isn't in this workbook any more.`);
  const sstEntry = [...wb.entries.values()].find((e) => /^xl\/sharedStrings\d*\.xml$/i.test(e.name));
  const sstBytes = sstEntry?.compressedSize ?? 0;
  const strings = await readSharedStrings(wb, {
    signal: opts.signal,
    onProgress: (read, total) => opts.onBytes?.(read, `reading the workbook's shared text (${Math.round((read / Math.max(1, total)) * 100)}%)`),
  });
  const sheetStart = sstBytes;
  const out = new ChunkWriter(dir, opts.firstIndex);
  let taken = opts.skipRows;
  let read = 0;
  try {
    // +1: the header row.
    for await (const row of sheetRows(wb, sheet, strings, { skip: opts.skipRows + 1, signal: opts.signal, onBytes: (n) => (read = n) })) {
      out.row(row, opts.width);
      taken++;
      if (out.size >= opts.chunkBytes) {
        const ch = (await out.closeChunk())!;
        yield { file: ch.file, format: "csv", header: false, parallel: ch.parallel, bytesDone: sheetStart + read, next: { rows: taken } };
      } else if ((taken & 1023) === 0) await out.drainIfLarge();
      if ((taken & 4095) === 0) opts.onBytes?.(sheetStart + read, undefined, taken);
    }
    if (opts.signal?.aborted) return;
    const ch = await out.closeChunk();
    if (ch) yield { file: ch.file, format: "csv", header: false, parallel: ch.parallel, bytesDone: statSync(path).size, next: { rows: taken } };
  } finally {
    await out.close().catch(() => {});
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
  const table = payload.table ?? "";
  const common = { chunkBytes: opts.chunkBytes, firstIndex: opts.firstIndex, signal: opts.signal };
  const noop = async () => {};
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
  const bytes = kind === "pgdump" ? dirSize(file) : statSync(file).size;
  const opened = (chunks: AsyncGenerator<Chunk & { columns?: string[] }>, total: number | null = bytes): OpenedSource => ({ chunks, total, unit: "bytes", close: noop });
  switch (kind) {
    case "csv":
      return opened(csvChunks(file, opts.work, { ...common, offset: opts.cursor.offset ?? 0 }));
    case "sql":
      return opened(dumpChunks(file, opts.work, { ...common, table, skipRows: opts.cursor.rows ?? 0 }));
    case "pgdump":
      // pg_restore's output is plain SQL, a few times the archive's (compressed) size; the bar estimates from that.
      return opened(pgArchiveChunks(file, opts.work, { ...common, table, skipRows: opts.cursor.rows ?? 0 }), null);
    case "sqlite":
      return opened(sqliteChunks(file, opts.work, { ...common, table, afterRowid: opts.cursor.rowid ?? 0 }));
    case "xlsx":
      return opened(xlsxChunks(file, opts.work, { ...common, sheet: table, width: opts.width, skipRows: opts.cursor.rows ?? 0, onBytes: opts.onBytes }));
    case "json":
      return opened(jsonChunks(file, opts.work, { ...common, duck: deps.duck, fields: payload.fields ?? [], width: opts.width, offset: opts.cursor.offset ?? 0, onBytes: opts.onBytes }));
    case "parquet":
      return opened(parquetChunks(file, opts.work, { ...common, duck: deps.duck, fields: payload.fields ?? [], width: opts.width, rows: opts.cursor.rows ?? 0 }));
    default:
      throw new SourceError(`climbOS can't import ${String(kind)} sources.`);
  }
}
