import { createReadStream, statSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { basename, extname } from "node:path";
import { CsvStream } from "@climbos/leads/directory";
import { looksLikeDump, SqlDumpReader, type DumpTable } from "./sql-dump";

// Where an import's rows come from, a chunk at a time (docs/Plan.md 10.14).
// Files are read where they are (an external drive is fine) and never loaded
// whole: each source writes chunk files of about `chunkBytes` that DuckDB
// reads and the import deletes, and says where to carry on after each one.

export type SourceKind = "csv" | "sql" | "sqlite";
export type Encoding = "utf-8" | "latin-1";

export type SourceTable = { name: string; columns: string[]; sample: (string | null)[][]; rows?: number | null };

export type Preview = {
  kind: SourceKind;
  path: string;
  filename: string;
  bytes: number;
  /** CSV only. */
  encoding?: Encoding;
  delimiter?: string;
  /** The columns to map (a CSV's header row, or the chosen table's columns). */
  headers: string[];
  sample: string[][];
  /** SQL dumps and SQLite files: the tables found (a dump's first 64 MB). */
  tables?: SourceTable[];
  table?: string | null;
};

const SQLITE_MAGIC = "SQLite format 3\u0000";

export async function detectKind(path: string): Promise<SourceKind> {
  const fh = await open(path, "r");
  try {
    const head = Buffer.alloc(65536);
    const { bytesRead } = await fh.read(head, 0, head.length, 0);
    const text = head.subarray(0, bytesRead).toString("latin1");
    if (text.startsWith(SQLITE_MAGIC)) return "sqlite";
    if (extname(path).toLowerCase() === ".sql" || looksLikeDump(text)) return "sql";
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

export async function previewSource(path: string, table?: string | null): Promise<Preview> {
  const st = statSync(path);
  if (!st.isFile()) throw new Error("That isn't a file.");
  const kind = await detectKind(path);
  const base = { path, filename: basename(path), bytes: st.size };
  if (kind === "sqlite") {
    const tables = await sqliteTables(path);
    const chosen = tables.find((t) => t.name === table) ?? tables[0] ?? null;
    return { kind, ...base, tables, table: chosen?.name ?? null, headers: chosen?.columns ?? [], sample: (chosen?.sample ?? []).map((r) => r.map((v) => v ?? "")) };
  }
  if (kind === "sql") {
    const tables = await dumpTables(path, 64 * 1024 * 1024);
    const chosen = tables.find((t) => t.name === table) ?? tables.find((t) => t.sample.length) ?? tables[0] ?? null;
    return { kind, ...base, tables, table: chosen?.name ?? null, headers: chosen?.columns ?? [], sample: (chosen?.sample ?? []).map((r) => r.map((v) => v ?? "")) };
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

// ---------------------------------------------------------------- chunks

export type Chunk = {
  /** The chunk file (CSV) DuckDB reads. */
  file: string;
  /** True when the chunk starts with the header row. */
  header: boolean;
  /** False when a quoted field spans lines (DuckDB then reads it on one thread). */
  parallel: boolean;
  /** Bytes of the source read so far, for the progress bar. */
  bytesDone: number;
  /** Where to carry on after this chunk (saved as the import's checkpoint). */
  next: SourceCursor;
};

/** csv: byte offset of the next row; sql: rows of the table already taken; sqlite: the last rowid taken. */
export type SourceCursor = { offset?: number; rows?: number; rowid?: number };

const csvField = (v: string | null) => (v === null ? "" : /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

class ChunkWriter {
  private fh: FileHandle | null = null;
  private bytes = 0;
  private n = 0;
  private parts: string[] = [];
  private partBytes = 0;
  constructor(private readonly dir: string, private readonly firstIndex: number) {}
  get size() {
    return this.bytes + this.partBytes;
  }
  file(i = this.n) {
    return `${this.dir}/src-${String(this.firstIndex + i).padStart(6, "0")}.csv`;
  }
  /** Buffers text; written by drainIfLarge() or close(). */
  push(text: string): void {
    this.parts.push(text);
    this.partBytes += text.length;
  }
  async drainIfLarge(): Promise<void> {
    if (this.partBytes > 4 * 1024 * 1024) await this.drain();
  }
  async write(data: Uint8Array): Promise<void> {
    this.fh ??= await open(this.file(), "w");
    await this.fh.write(data);
    this.bytes += data.length;
  }
  private async drain() {
    if (!this.parts.length) return;
    this.fh ??= await open(this.file(), "w");
    const b = Buffer.from(this.parts.join(""), "utf8");
    this.parts = [];
    this.partBytes = 0;
    await this.fh.write(b);
    this.bytes += b.length;
  }
  /** Closes the current chunk file and returns its path (null when nothing was written). */
  async close(): Promise<string | null> {
    await this.drain();
    if (!this.fh) return null;
    await this.fh.close();
    this.fh = null;
    const f = this.file();
    this.n++;
    this.bytes = 0;
    return f;
  }
}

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
  const samples = new Map<string, (string | null)[][]>();
  const reader = new SqlDumpReader({
    onRow: (t, values) => {
      const s = samples.get(t) ?? [];
      if (s.length < 5) s.push(values);
      samples.set(t, s);
    },
  });
  const stream = createReadStream(path, { end: maxBytes - 1, highWaterMark: 1024 * 1024 });
  const dec = new TextDecoder("utf-8");
  for await (const piece of stream) reader.push(dec.decode(piece as Buffer, { stream: true }));
  reader.push(dec.decode());
  reader.end();
  return [...reader.tables.entries()].map(([name, columns]) => ({ name, columns, sample: samples.get(name) ?? [] }));
}

/** The chosen table's rows from a dump, as CSV chunks without a header. `skipRows` rows already imported are passed over. */
export async function* dumpChunks(path: string, dir: string, opts: { table: string; skipRows: number; chunkBytes: number; firstIndex: number; signal?: AbortSignal }): AsyncGenerator<Chunk & { columns: string[] }> {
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
  const stream = createReadStream(path, { highWaterMark: 4 * 1024 * 1024 });
  const dec = new TextDecoder("utf-8");
  try {
    for await (const piece of stream) {
      if (opts.signal?.aborted) return;
      reader.push(dec.decode(piece as Buffer, { stream: true }));
      await out.drainIfLarge();
      if (out.size >= opts.chunkBytes && columns) {
        const file = (await out.close())!;
        yield { file, header: false, parallel: false, bytesDone: stream.bytesRead, next: { rows: opts.skipRows + taken }, columns };
      }
    }
    reader.push(dec.decode());
    reader.end();
    if (!columns && !reader.tables.has(opts.table)) throw new Error(`The table ${opts.table} isn't in this file.`);
    const file = await out.close();
    if (file && columns) yield { file, header: false, parallel: false, bytesDone: stream.bytesRead, next: { rows: opts.skipRows + taken }, columns };
  } finally {
    stream.destroy();
    await out.close().catch(() => {});
  }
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
    if (!columns.length) throw new Error(`The table ${opts.table} isn't in this file.`);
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
        yield { file, header: false, parallel: false, bytesDone: done, next: { rowid: last }, columns };
      }
      // Lets the interface's requests through between pages (node:sqlite is synchronous).
      await new Promise((r) => setImmediate(r));
    }
    const file = await out.close();
    if (file) yield { file, header: false, parallel: false, bytesDone: size, next: { rowid: last }, columns };
  } finally {
    await out.close().catch(() => {});
    db.close();
  }
}

export type { DumpTable };
