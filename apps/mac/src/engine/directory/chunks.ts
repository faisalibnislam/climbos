import { open, type FileHandle } from "node:fs/promises";

// What every import source hands the import job: chunk files of about the
// chunk size, each with where to carry on after it (docs/Plan.md 10.14).

export type Chunk = {
  /** The chunk file DuckDB reads: CSV, or Parquet with c0, c1, ... plus ok and line (JSON and Parquet sources). */
  file: string;
  format?: "csv" | "parquet";
  /** True when the chunk starts with the header row. */
  header: boolean;
  /** False when a quoted field spans lines (DuckDB then reads it on one thread). */
  parallel: boolean;
  /** How far through the source this chunk ends, for the progress bar: bytes, or rows for a live database. */
  bytesDone: number;
  /** Where to carry on after this chunk (saved as the import's checkpoint). */
  next: SourceCursor;
};

/**
 * csv, json: byte offset of the next row; sql, xlsx, parquet, pgdump and
 * databases read without a key: rows already taken; sqlite: the last rowid
 * taken; databases with a primary key: the last key taken.
 */
export type SourceCursor = { offset?: number; rows?: number; rowid?: number; key?: (string | null)[] };

/** An error the import shouldn't retry (a missing password, a table that's gone). */
export class SourceError extends Error {
  constructor(
    message: string,
    readonly permanent = true,
  ) {
    super(message);
  }
}

export const csvField = (v: string | null) => (v === null ? "" : /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** Writes CSV chunk files (no header), buffering text and noting whether any field holds a line break. */
export class ChunkWriter {
  private fh: FileHandle | null = null;
  private bytes = 0;
  private n = 0;
  private parts: string[] = [];
  private partBytes = 0;
  /** True once a field with a line break was written to the current chunk. */
  multiline = false;
  constructor(
    private readonly dir: string,
    private readonly firstIndex: number,
  ) {}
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
  /** Buffers one row of fields as a CSV line. */
  row(values: (string | null)[], width: number): void {
    let line = "";
    for (let i = 0; i < width; i++) {
      const v = values[i] ?? null;
      if (v !== null && !this.multiline && (v.includes("\n") || v.includes("\r"))) this.multiline = true;
      line += (i ? "," : "") + csvField(v);
    }
    this.push(`${line}\n`);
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
  /** Closes the chunk and says whether DuckDB can read it in parallel (no line breaks inside fields). */
  async closeChunk(): Promise<{ file: string; parallel: boolean } | null> {
    const parallel = !this.multiline;
    this.multiline = false;
    const file = await this.close();
    return file ? { file, parallel } : null;
  }
}
