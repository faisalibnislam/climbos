import { rmSync, statSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { DuckDBTypeId, type DuckDBConnection, type DuckDBType } from "@duckdb/node-api";
import { lit, rows, type Duck } from "./duck";

// JSON, NDJSON and Parquet sources (docs/Plan.md 10.14), read with DuckDB's
// built-in json and parquet readers (statically linked in @duckdb/node-api,
// so nothing is downloaded). Each chunk becomes a small Parquet file with
// the columns the import maps (c0, c1, ... as text) plus `ok` and `line`:
// a JSON line that isn't valid JSON is kept as a rejected row with its text.
//
// Nested values: objects are flattened into dotted columns ("address.city")
// so they can be mapped; arrays (and anything deeper than 4 levels) stay as
// JSON text, which can be kept as extra.

/** One column of a JSON or Parquet source: the path of keys (or struct fields) to its value. */
export type Field = { path: string[]; json?: boolean };

export const MAX_FIELDS = 300;
const MAX_DEPTH = 4;

export const fieldName = (f: Field) => f.path.join(".");

// ---------------------------------------------------------------- JSON

export type JsonLayout = "array" | "lines";

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Adds the record's key paths to `fields` (in order of first appearance). */
function collectPaths(v: unknown, prefix: string[], fields: Map<string, Field>, nulls: Map<string, string[]>): void {
  if (!isObject(v)) return;
  for (const [k, x] of Object.entries(v)) {
    const path = [...prefix, k];
    if (isObject(x) && Object.keys(x).length && path.length < MAX_DEPTH) collectPaths(x, path, fields, nulls);
    else if (x === null) nulls.set(JSON.stringify(path), path);
    else {
      const key = JSON.stringify(path);
      if (!fields.has(key) && fields.size < MAX_FIELDS) fields.set(key, { path });
    }
  }
}

function valueAt(v: unknown, path: string[]): string | null {
  let cur: unknown = v;
  for (const k of path) {
    if (!isObject(cur)) return null;
    cur = cur[k];
  }
  if (cur === null || cur === undefined) return null;
  if (typeof cur === "object") return JSON.stringify(cur);
  return String(cur);
}

/**
 * Splits JSON text into records: one per line, or the elements of a top-level
 * array (pretty-printed or not). Works a piece at a time; `push` returns the
 * complete records and the byte offset after each.
 */
export class JsonSplitter {
  private depth: number;
  private inStr = false;
  private esc = false;
  private started: boolean;
  private ended = false;
  /** Bytes of the current record so far. */
  private cur: Buffer[] = [];
  private curLen = 0;
  private hasContent = false;

  constructor(
    readonly layout: JsonLayout,
    /** True when reading from the start of the file (not a saved offset between records). */
    fromStart: boolean,
  ) {
    this.depth = layout === "array" && !fromStart ? 1 : 0;
    this.started = layout === "lines" || !fromStart;
  }

  /** Feeds bytes at file offset `pos`; calls `emit(record, offsetAfter)` for each complete record (newlines inside become spaces). */
  push(b: Buffer, pos: number, emit: (record: Buffer, after: number) => void): void {
    if (this.layout === "lines") {
      let from = 0;
      for (;;) {
        const nl = b.indexOf(10, from);
        if (nl < 0) break;
        this.take(b.subarray(from, nl));
        const rec = this.flush();
        if (rec) emit(rec, pos + nl + 1);
        from = nl + 1;
      }
      if (from < b.length) this.take(b.subarray(from));
      return;
    }
    let segStart = 0;
    for (let i = 0; i < b.length; i++) {
      if (this.ended) return;
      const c = b[i]!;
      if (this.inStr) {
        if (this.esc) this.esc = false;
        else if (c === 92) this.esc = true;
        else if (c === 34) this.inStr = false;
        continue;
      }
      if (!this.started) {
        if (c === 91) {
          this.started = true;
          this.depth = 1;
          segStart = i + 1;
        } else if (c !== 32 && c !== 9 && c !== 10 && c !== 13 && c !== 0xef && c !== 0xbb && c !== 0xbf) {
          throw new Error("This JSON file isn't a list of records. Use an array of objects ([{…}, {…}]) or one object per line (NDJSON).");
        }
        continue;
      }
      if (c === 34) this.inStr = true;
      else if (c === 123 || c === 91) this.depth++;
      else if (c === 125 || c === 93) {
        this.depth--;
        if (this.depth === 0) {
          // The array's closing bracket.
          this.take(b.subarray(segStart, i));
          const rec = this.flush();
          if (rec) emit(rec, pos + i + 1);
          this.ended = true;
          return;
        }
      } else if (c === 44 && this.depth === 1) {
        this.take(b.subarray(segStart, i));
        const rec = this.flush();
        if (rec) emit(rec, pos + i + 1);
        segStart = i + 1;
      }
    }
    if (this.started && !this.ended) this.take(b.subarray(segStart));
  }

  /** The last record when the file ends without a newline. */
  end(): Buffer | null {
    return this.layout === "lines" ? this.flush() : null;
  }

  private take(part: Buffer) {
    if (!part.length) return;
    this.cur.push(part);
    this.curLen += part.length;
    if (!this.hasContent) for (const c of part) if (c !== 32 && c !== 9 && c !== 10 && c !== 13) (this.hasContent = true);
  }

  private flush(): Buffer | null {
    const parts = this.cur;
    const had = this.hasContent;
    this.cur = [];
    this.curLen = 0;
    this.hasContent = false;
    if (!had) return null;
    const rec = Buffer.concat(parts);
    // JSON never has raw newlines inside strings, so any here are spacing.
    for (let i = 0; i < rec.length; i++) if (rec[i] === 10 || rec[i] === 13) rec[i] = 32;
    return rec;
  }
}

async function bomLength(fh: FileHandle): Promise<number> {
  const b = Buffer.alloc(3);
  const { bytesRead } = await fh.read(b, 0, 3, 0);
  return bytesRead === 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 3 : 0;
}

async function firstNonSpace(fh: FileHandle): Promise<number | null> {
  const b = Buffer.alloc(4096);
  const { bytesRead } = await fh.read(b, 0, b.length, 0);
  for (let i = 0; i < bytesRead; i++) {
    const c = b[i]!;
    if (c === 0xef || c === 0xbb || c === 0xbf || c === 32 || c === 9 || c === 10 || c === 13) continue;
    return c;
  }
  return null;
}

export async function jsonLayout(path: string): Promise<JsonLayout> {
  const fh = await open(path, "r");
  try {
    const c = await firstNonSpace(fh);
    if (c === 91) return "array";
    if (c === 123) return "lines";
    throw new Error("This JSON file isn't a list of records. Use an array of objects ([{…}, {…}]) or one object per line (NDJSON).");
  } finally {
    await fh.close();
  }
}

/** The JSON file's columns (key paths of its first records) and a few sample rows. */
export async function jsonPreview(path: string): Promise<{ layout: JsonLayout; fields: Field[]; headers: string[]; sample: (string | null)[][]; rows: number | null }> {
  const layout = await jsonLayout(path);
  const fh = await open(path, "r");
  const records: unknown[] = [];
  let bad = 0;
  try {
    const split = new JsonSplitter(layout, true);
    const buf = Buffer.alloc(1024 * 1024);
    let pos = await bomLength(fh);
    let sampledBytes = 0;
    while (records.length + bad < 1000 && pos < 8 * 1024 * 1024) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (!bytesRead) {
        const last = split.end();
        if (last) tryParse(last);
        break;
      }
      split.push(Buffer.from(buf.subarray(0, bytesRead)), pos, (rec, after) => {
        if (records.length + bad < 1000) {
          tryParse(rec);
          sampledBytes = after;
        }
      });
      pos += bytesRead;
    }
    function tryParse(rec: Buffer) {
      try {
        records.push(JSON.parse(rec.toString("utf8")));
      } catch {
        bad++;
      }
    }
    if (!records.length) throw new Error(bad ? "The first records of this file aren't valid JSON." : "This JSON file has no records.");
    const fields = new Map<string, Field>();
    const nulls = new Map<string, string[]>();
    for (const r of records) collectPaths(r, [], fields, nulls);
    // Keys only ever seen empty, unless other records show they hold an object (then its fields are the columns).
    for (const [key, path] of nulls) {
      const dotted = `${path.join(".")}.`;
      if (!fields.has(key) && fields.size < MAX_FIELDS && ![...fields.values()].some((f) => `${f.path.join(".")}.`.startsWith(dotted))) fields.set(key, { path });
    }
    if (!fields.size) throw new Error("This JSON file's records have no fields. Use objects, such as {\"email\": \"…\"}.");
    const list = [...fields.values()];
    const size = statSync(path).size;
    const done = records.length + bad;
    return {
      layout,
      fields: list,
      headers: list.map(fieldName),
      sample: records.slice(0, 5).map((r) => list.map((f) => valueAt(r, f.path))),
      rows: sampledBytes > 0 && done ? Math.round((size / sampledBytes) * done) : null,
    };
  } finally {
    await fh.close();
  }
}

/** A JSON path for DuckDB: $."a"."b" (quotes in keys escaped). */
const jsonPath = (path: string[]) => `$${path.map((k) => `."${k.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join("")}`;

/** SQL that turns an NDJSON chunk into the import's columns. */
export function jsonChunkSql(ndjson: string, fields: Field[], width: number, out: string): string {
  const paths = Array.from({ length: width }, (_, i) => (fields[i] ? lit(jsonPath(fields[i]!.path)) : "'$.\"__climbos_none__\"'"));
  const cols = Array.from({ length: width }, (_, i) => `v[${i + 1}] as c${i}`).join(", ");
  return `copy (select ${cols}, v is not null as ok, case when v is null then left(line, 500) end as line
    from (select line, try(json_extract_string(line, [${paths.join(", ")}])) as v
      from read_csv(${lit(ndjson)}, columns = {'line': 'VARCHAR'}, header = false, delim = chr(1), quote = '', escape = '',
        auto_detect = false, strict_mode = false, ignore_errors = true, max_line_size = 10000000, parallel = true))
    ) to ${lit(out)} (format parquet, compression zstd)`;
}

const NL = Buffer.from("\n");

export type DuckChunk = { file: string; format: "parquet"; header: false; parallel: true; bytesDone: number; next: { offset?: number; rows?: number } };

/** A JSON file's records as Parquet chunks of about `chunkBytes` of JSON, from byte `offset` (0 or a saved record boundary). */
export async function* jsonChunks(
  path: string,
  dir: string,
  opts: { duck: Duck; fields: Field[]; width: number; offset: number; chunkBytes: number; firstIndex: number; signal?: AbortSignal; onBytes?: (n: number) => void },
): AsyncGenerator<DuckChunk> {
  const layout = await jsonLayout(path);
  const fh = await open(path, "r");
  const c = await opts.duck.connect();
  const split = new JsonSplitter(layout, opts.offset === 0);
  const buf = Buffer.alloc(8 * 1024 * 1024);
  let index = opts.firstIndex;
  let pos = opts.offset || (await bomLength(fh));
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  let boundary = opts.offset;
  const name = (ext: string) => `${dir}/src-${String(index).padStart(6, "0")}.${ext}`;
  let out: FileHandle | null = null;
  const write = async () => {
    if (!pending.length) return;
    out ??= await open(name("ndjson"), "w");
    await out.write(Buffer.concat(pending));
    pending = [];
  };
  const finish = async (): Promise<DuckChunk | null> => {
    await write();
    if (!out) return null;
    await out.close();
    out = null;
    const src = name("ndjson");
    const dest = name("parquet");
    await c.run(jsonChunkSql(src, opts.fields, opts.width, dest));
    rmSync(src, { force: true });
    index++;
    pendingBytes = 0;
    return { file: dest, format: "parquet", header: false, parallel: true, bytesDone: boundary, next: { offset: boundary } };
  };
  try {
    for (;;) {
      if (opts.signal?.aborted) return;
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (!bytesRead) break;
      const got: [Buffer, number][] = [];
      // Records are copied out of the read buffer, which is reused.
      split.push(Buffer.from(buf.subarray(0, bytesRead)), pos, (rec, after) => got.push([rec, after]));
      pos += bytesRead;
      opts.onBytes?.(pos);
      for (const [rec, after] of got) {
        pending.push(rec, NL);
        pendingBytes += rec.length + 1;
        boundary = after;
        if (pendingBytes >= opts.chunkBytes) {
          const ch = await finish();
          if (ch) yield ch;
        }
      }
      await write();
    }
    const last = split.end();
    if (last) {
      pending.push(last, NL);
      boundary = pos;
    }
    const ch = await finish();
    if (ch) yield { ...ch, bytesDone: statSync(path).size };
  } finally {
    await (out as FileHandle | null)?.close().catch(() => {});
    await fh.close();
    c.closeSync();
  }
}

// ---------------------------------------------------------------- Parquet

/** Leaf fields of a Parquet file's columns, structs flattened. */
function typeFields(path: string[], t: DuckDBType, out: Field[]): void {
  if (out.length >= MAX_FIELDS) return;
  if (t.typeId === DuckDBTypeId.STRUCT && path.length < MAX_DEPTH) {
    const s = t as unknown as { entryNames: string[]; entryTypes: DuckDBType[] };
    s.entryNames.forEach((n, i) => typeFields([...path, n], s.entryTypes[i]!, out));
    return;
  }
  if (t.typeId === DuckDBTypeId.BLOB) return;
  const nested = [DuckDBTypeId.STRUCT, DuckDBTypeId.LIST, DuckDBTypeId.ARRAY, DuckDBTypeId.MAP, DuckDBTypeId.UNION].includes(t.typeId);
  out.push({ path, json: nested || undefined });
}

const qi = (s: string) => `"${s.replace(/"/g, '""')}"`;

function fieldSql(f: Field): string {
  let e = `t.${qi(f.path[0]!)}`;
  for (const k of f.path.slice(1)) e = `struct_extract(${e}, ${lit(k)})`;
  return f.json ? `to_json(${e})::varchar` : `cast(${e} as varchar)`;
}

export async function parquetPreview(duck: Duck, path: string): Promise<{ fields: Field[]; headers: string[]; sample: (string | null)[][]; rows: number }> {
  const c = await duck.connect();
  try {
    const r = await c.runAndReadAll(`select * from read_parquet(${lit(path)}) limit 0`);
    const names = r.columnNames();
    const types = r.columnTypes();
    const fields: Field[] = [];
    names.forEach((n, i) => typeFields([n], types[i]!, fields));
    if (!fields.length) throw new Error("This Parquet file has no columns climbOS can read.");
    const sample = await rows<Record<string, string | null>>(
      c,
      `select ${fields.map((f, i) => `${fieldSql(f)} as c${i}`).join(", ")} from read_parquet(${lit(path)}) t limit 5`,
    );
    const [{ n }] = (await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(path)})`)) as [{ n: number }];
    return { fields, headers: fields.map(fieldName), sample: sample.map((s) => fields.map((_, i) => s[`c${i}`] ?? null)), rows: n };
  } finally {
    c.closeSync();
  }
}

/** A Parquet file's rows as Parquet chunks, by row number (DuckDB skips the row groups before `rows`). */
export async function* parquetChunks(
  path: string,
  dir: string,
  opts: { duck: Duck; fields: Field[]; width: number; rows: number; chunkBytes: number; firstIndex: number; signal?: AbortSignal },
): AsyncGenerator<DuckChunk> {
  const c: DuckDBConnection = await opts.duck.connect();
  try {
    const size = statSync(path).size;
    const [{ n: total }] = (await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(path)})`)) as [{ n: number }];
    // Compressed Parquet is about a third of the text it holds.
    const perChunk = Math.max(1, Math.min(2_000_000, Math.floor((opts.chunkBytes / Math.max(1, (size * 3) / Math.max(1, total))))));
    const cols = Array.from({ length: opts.width }, (_, i) => `${opts.fields[i] ? fieldSql(opts.fields[i]!) : "null::varchar"} as c${i}`).join(", ");
    let index = opts.firstIndex;
    for (let from = opts.rows; from < total; from += perChunk) {
      if (opts.signal?.aborted) return;
      const to = Math.min(total, from + perChunk);
      const out = `${dir}/src-${String(index++).padStart(6, "0")}.parquet`;
      await c.run(
        `copy (select ${cols}, true as ok, null::varchar as line from read_parquet(${lit(path)}, file_row_number = true) t
          where file_row_number >= ${from} and file_row_number < ${to} order by file_row_number) to ${lit(out)} (format parquet, compression zstd)`,
      );
      yield { file: out, format: "parquet", header: false, parallel: true, bytesDone: Math.round((to / total) * size), next: { rows: to } };
    }
  } finally {
    c.closeSync();
  }
}
