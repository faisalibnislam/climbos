import { createReadStream, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { pipeline } from "node:stream";
import { createInflateRaw } from "node:zlib";

// A streaming reader for Excel workbooks (.xlsx, .xlsm) with no dependencies
// (docs/Plan.md 10.14). An .xlsx is a zip of XML files; the worksheet is
// inflated and parsed a piece at a time, so a sheet's rows are never all in
// memory. Only the shared-strings table (the workbook's text, which cells
// point into) is kept, packed into one buffer. DuckDB's own Excel reader is
// an extension it would download at run time, which the app doesn't allow.

// ---------------------------------------------------------------- zip

export type ZipEntry = { name: string; method: number; compressedSize: number; size: number; localOffset: number };

const u16 = (b: Buffer, o: number) => b.readUInt16LE(o);
const u32 = (b: Buffer, o: number) => b.readUInt32LE(o);
const u64 = (b: Buffer, o: number) => Number(b.readBigUInt64LE(o));

/** The zip's central directory (zip64 too). */
export async function zipEntries(path: string): Promise<Map<string, ZipEntry>> {
  const fh = await open(path, "r");
  try {
    const size = (await fh.stat()).size;
    const tailLen = Math.min(size, 65_557 + 20);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (u32(tail, i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error("This isn't a valid Excel file (no zip directory found).");
    let count = u16(tail, eocd + 10);
    let cdSize = u32(tail, eocd + 12);
    let cdOffset = u32(tail, eocd + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const loc = eocd - 20;
      if (loc < 0 || u32(tail, loc) !== 0x07064b50) throw new Error("This Excel file's zip64 directory is missing.");
      const z64 = Buffer.alloc(56);
      await fh.read(z64, 0, 56, u64(tail, loc + 8));
      if (u32(z64, 0) !== 0x06064b50) throw new Error("This Excel file's zip64 directory is damaged.");
      count = u64(z64, 32);
      cdSize = u64(z64, 40);
      cdOffset = u64(z64, 48);
    }
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOffset);
    const out = new Map<string, ZipEntry>();
    let p = 0;
    for (let n = 0; n < count && p + 46 <= cd.length; n++) {
      if (u32(cd, p) !== 0x02014b50) break;
      const method = u16(cd, p + 10);
      let compressedSize = u32(cd, p + 20);
      let entrySize = u32(cd, p + 24);
      const nameLen = u16(cd, p + 28);
      const extraLen = u16(cd, p + 30);
      const commentLen = u16(cd, p + 32);
      let localOffset = u32(cd, p + 42);
      const name = cd.toString("utf8", p + 46, p + 46 + nameLen);
      // Zip64 sizes and offset live in extra field 0x0001, in this order, only for the fields set to 0xffffffff.
      let e = p + 46 + nameLen;
      const end = e + extraLen;
      while (e + 4 <= end) {
        const id = u16(cd, e);
        const len = u16(cd, e + 2);
        if (id === 0x0001) {
          let q = e + 4;
          if (entrySize === 0xffffffff) (entrySize = u64(cd, q)), (q += 8);
          if (compressedSize === 0xffffffff) (compressedSize = u64(cd, q)), (q += 8);
          if (localOffset === 0xffffffff) localOffset = u64(cd, q);
        }
        e += 4 + len;
      }
      out.set(name, { name, method, compressedSize, size: entrySize, localOffset });
      p = end + commentLen;
    }
    return out;
  } finally {
    await fh.close();
  }
}

/** An entry's bytes, inflated as they're read. `read()` says how many compressed bytes were read so far. */
export async function entryStream(path: string, entry: ZipEntry): Promise<{ chunks: AsyncIterable<Buffer>; read: () => number; close: () => void }> {
  const fh = await open(path, "r");
  const head = Buffer.alloc(30);
  try {
    await fh.read(head, 0, 30, entry.localOffset);
  } finally {
    await fh.close();
  }
  if (u32(head, 0) !== 0x04034b50) throw new Error(`This Excel file is damaged (${entry.name}).`);
  const start = entry.localOffset + 30 + u16(head, 26) + u16(head, 28);
  if (entry.compressedSize === 0) return { chunks: (async function* () {})(), read: () => 0, close: () => {} };
  const raw = createReadStream(path, { start, end: start + entry.compressedSize - 1, highWaterMark: 1024 * 1024 });
  if (entry.method === 0) return { chunks: raw, read: () => raw.bytesRead, close: () => raw.destroy() };
  if (entry.method !== 8) throw new Error(`This Excel file uses a compression climbOS can't read (method ${entry.method}). Save it again from Excel.`);
  const inflate = createInflateRaw({ chunkSize: 1024 * 1024 });
  pipeline(raw, inflate, () => {});
  return {
    chunks: inflate,
    read: () => raw.bytesRead,
    close: () => {
      raw.destroy();
      inflate.destroy();
    },
  };
}

async function entryText(path: string, entry: ZipEntry | undefined): Promise<string> {
  if (!entry) return "";
  const s = await entryStream(path, entry);
  const parts: Buffer[] = [];
  for await (const b of s.chunks) parts.push(b as Buffer);
  return Buffer.concat(parts).toString("utf8");
}

// ---------------------------------------------------------------- XML bits

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function unescapeXml(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return ENTITY[e.toLowerCase()] ?? m;
  });
}

/** Where a tag's local name starts (after "<" or "</" and any "x:" namespace prefix). */
function localName(buf: string, lt: number, gt: number): number {
  const ns = buf.charCodeAt(lt + 1) === 47 ? lt + 2 : lt + 1;
  for (let k = ns; k < gt && k < ns + 12; k++) {
    const ch = buf.charCodeAt(k);
    if (ch === 58) return k + 1;
    if (ch === 32 || ch === 47 || ch === 62 || ch === 9 || ch === 10 || ch === 13) break;
  }
  return ns;
}

/** An attribute's value in a tag's text (`c r="A1" t="s"`). */
export function attr(tag: string, name: string): string | null {
  let i = 0;
  for (;;) {
    i = tag.indexOf(name, i);
    if (i < 0) return null;
    const before = tag.charCodeAt(i - 1);
    const eq = i + name.length;
    // A whole attribute name (" r=" not " ref=", "r:id=" not "id=").
    if ((before === 32 || before === 9 || before === 10 || before === 13) && tag[eq] === "=") {
      const q = tag[eq + 1];
      if (q !== '"' && q !== "'") return null;
      const end = tag.indexOf(q, eq + 2);
      return end < 0 ? null : unescapeXml(tag.slice(eq + 2, end));
    }
    i = eq;
  }
}

/** Column number (0-based) of a cell reference such as "AB12". */
export function columnIndex(ref: string): number {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i);
    if (c >= 65 && c <= 90) n = n * 26 + (c - 64);
    else if (c >= 97 && c <= 122) n = n * 26 + (c - 96);
    else break;
  }
  return n - 1;
}

// ---------------------------------------------------------------- workbook

export type Sheet = { name: string; path: string; rows: number | null };

export type Workbook = {
  file: string;
  entries: Map<string, ZipEntry>;
  sheets: Sheet[];
  /** Per cell style (the `s` attribute): how its number shows, when it's a date. */
  dateStyles: ("date" | "datetime" | null)[];
  date1904: boolean;
};

const BUILTIN_DATES = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 57, 58, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81]);
const BUILTIN_TIMES = new Set([18, 19, 20, 21, 32, 33, 45, 46, 47, 55, 56]);

/** "date", "datetime" or null for a number format code. */
export function formatKind(code: string): "date" | "datetime" | null {
  const bare = code
    .split(";")[0]!
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/[_*]./g, "")
    .replace(/\[(?!h\]|hh\]|m\]|mm\]|s\]|ss\])[^\]]*\]/gi, "");
  if (/general/i.test(bare) || !/[dmyhs]/i.test(bare)) return null;
  return /[hs]/i.test(bare) ? "datetime" : "date";
}

function resolveTarget(target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = `xl/${target}`.split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "..") out.pop();
    else if (p && p !== ".") out.push(p);
  }
  return out.join("/");
}

export async function openWorkbook(file: string): Promise<Workbook> {
  const entries = await zipEntries(file);
  const wb = await entryText(file, entries.get("xl/workbook.xml"));
  if (!wb) throw new Error("This zip file isn't an Excel workbook (.xlsx).");
  const rels = await entryText(file, entries.get("xl/_rels/workbook.xml.rels"));
  const targets = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], "Id");
    const target = attr(m[0], "Target");
    if (id && target && /worksheet/i.test(attr(m[0], "Type") ?? "")) targets.set(id, resolveTarget(target));
  }
  const sheets: Sheet[] = [];
  for (const m of wb.matchAll(/<(?:\w+:)?sheet\b[^>]*>/g)) {
    const name = attr(m[0], "name");
    const id = attr(m[0], "r:id") ?? /\s[\w]+:id="([^"]+)"/.exec(m[0])?.[1] ?? null;
    const path = id ? targets.get(id) : undefined;
    if (name && path && entries.has(path)) sheets.push({ name, path, rows: null });
  }
  const pr = /<(?:\w+:)?workbookPr\b[^>]*>/.exec(wb)?.[0] ?? "";
  const d1904 = attr(pr, "date1904");
  const styles = await entryText(file, entries.get("xl/styles.xml"));
  const custom = new Map<number, string>();
  for (const m of styles.matchAll(/<(?:\w+:)?numFmt\b[^>]*>/g)) {
    const id = Number(attr(m[0], "numFmtId"));
    const code = attr(m[0], "formatCode");
    if (Number.isFinite(id) && code !== null) custom.set(id, code);
  }
  const xfs = /<(?:\w+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:\w+:)?cellXfs>/.exec(styles)?.[1] ?? "";
  const dateStyles = [...xfs.matchAll(/<(?:\w+:)?xf\b[^>]*>/g)].map((m) => {
    const id = Number(attr(m[0], "numFmtId") ?? 0);
    if (custom.has(id)) return formatKind(custom.get(id)!);
    if (BUILTIN_DATES.has(id)) return "date" as const;
    if (BUILTIN_TIMES.has(id)) return "datetime" as const;
    return null;
  });
  return { file, entries, sheets, dateStyles, date1904: d1904 === "1" || d1904 === "true" };
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** An Excel date serial as ISO text ("2024-03-01", or with the time). */
export function excelDate(serial: number, kind: "date" | "datetime", date1904: boolean): string {
  // Excel's 1900 calendar counts a 29 February 1900 that never was (serial 60).
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const days = !date1904 && serial < 60 ? serial + 1 : serial;
  const ms = Math.round(days * 86_400_000);
  const d = new Date(base + ms);
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  if (kind === "datetime" && serial >= 0 && serial < 1) return time;
  const day = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return kind === "date" ? day : `${day} ${time}`;
}

/** A number cell as the text a person sees, without exponents for whole numbers (phone numbers saved as numbers). */
export function numberText(v: string): string {
  if (!/[eE]/.test(v)) return v;
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  if (Number.isInteger(n) && Math.abs(n) < 1e21) return BigInt(n).toString();
  return String(n);
}

// ---------------------------------------------------------------- shared strings

/** The workbook's shared text, packed into one buffer (a JS string each would take several times the space). */
export class SharedStrings {
  private buf = Buffer.alloc(1024 * 1024);
  private used = 0;
  private offsets = new Float64Array(1024);
  count = 0;

  add(s: string): void {
    const need = Buffer.byteLength(s, "utf8");
    if (this.used + need > this.buf.length) {
      const next = Buffer.alloc(Math.max(this.buf.length * 2, this.used + need));
      this.buf.copy(next, 0, 0, this.used);
      this.buf = next;
    }
    if (this.count + 1 >= this.offsets.length) {
      const next = new Float64Array(this.offsets.length * 2);
      next.set(this.offsets);
      this.offsets = next;
    }
    this.used += this.buf.write(s, this.used, "utf8");
    this.offsets[++this.count] = this.used;
  }

  get(i: number): string | null {
    if (!(i >= 0 && i < this.count)) return null;
    return this.buf.toString("utf8", this.offsets[i]!, this.offsets[i + 1]!);
  }

  get bytes(): number {
    return this.used + this.offsets.byteLength;
  }
}

/**
 * Reads the shared strings (all of them, or the first `upTo` when only a few
 * rows are wanted, as for a preview: Excel numbers them in order of use).
 */
export async function readSharedStrings(wb: Workbook, opts: { upTo?: number; onProgress?: (read: number, total: number) => void; signal?: AbortSignal } = {}): Promise<SharedStrings> {
  const out = new SharedStrings();
  const entry = wb.entries.get("xl/sharedStrings.xml") ?? [...wb.entries.values()].find((e) => /^xl\/sharedStrings\d*\.xml$/i.test(e.name));
  if (!entry) return out;
  const s = await entryStream(wb.file, entry);
  const dec = new TextDecoder("utf-8");
  let buf = "";
  let inSi = false;
  let inT = false;
  let inRph = false;
  let text = "";
  let last = 0;
  try {
    for await (const piece of s.chunks) {
      if (opts.signal?.aborted) break;
      buf += dec.decode(piece as Buffer, { stream: true });
      let i = 0;
      for (;;) {
        const lt = buf.indexOf("<", i);
        if (lt < 0) {
          if (inT && !inRph) text += buf.slice(i);
          i = buf.length;
          break;
        }
        if (inT && !inRph && lt > i) text += buf.slice(i, lt);
        const gt = buf.indexOf(">", lt);
        if (gt < 0) {
          i = lt;
          break;
        }
        i = gt + 1;
        const close = buf.charCodeAt(lt + 1) === 47;
        const nameStart = localName(buf, lt, gt);
        const c0 = buf.charCodeAt(nameStart);
        const c1 = buf.charCodeAt(nameStart + 1);
        const c2 = buf.charCodeAt(nameStart + 2);
        const endOfName = (c: number) => c === 62 || c === 32 || c === 47 || c === 9 || c === 10 || c === 13;
        if (c0 === 115 && c1 === 105 && endOfName(c2)) {
          // <si> / </si>
          if (close) {
            out.add(unescapeXml(text));
            inSi = false;
            if (opts.upTo !== undefined && out.count > opts.upTo) return out;
          } else if (buf.charCodeAt(gt - 1) === 47) out.add("");
          else {
            inSi = true;
            text = "";
          }
        } else if (inSi && c0 === 116 && endOfName(c1)) {
          // <t> / </t>
          inT = !close && buf.charCodeAt(gt - 1) !== 47;
        } else if (inSi && c0 === 114 && c1 === 80 && c2 === 104) {
          // <rPh> (phonetic guide, not part of the text)
          inRph = !close;
        }
      }
      buf = buf.slice(i);
      const now = s.read();
      if (opts.onProgress && now - last > 4 * 1024 * 1024) {
        last = now;
        opts.onProgress(now, entry.compressedSize);
      }
    }
  } finally {
    s.close();
  }
  return out;
}

// ---------------------------------------------------------------- sheets

export type CellText = (string | null)[];

/**
 * A worksheet's rows in order, as text (dates as ISO text, booleans as
 * TRUE/FALSE, errors and empty cells as null). Rows with no cells at all are
 * skipped; the first `skip` rows are read but not turned into text.
 */
export async function* sheetRows(
  wb: Workbook,
  sheet: Sheet,
  strings: { get(i: number): string | null },
  opts: { skip?: number; signal?: AbortSignal; onBytes?: (compressedRead: number) => void } = {},
): AsyncGenerator<CellText> {
  const entry = wb.entries.get(sheet.path);
  if (!entry) throw new Error(`The sheet ${sheet.name} is missing from this file.`);
  const s = await entryStream(wb.file, entry);
  const dec = new TextDecoder("utf-8");
  let skip = opts.skip ?? 0;
  let buf = "";
  let row: CellText | null = null;
  let any = false;
  // The cell being read.
  let col = -1;
  let type = "";
  let style = -1;
  let value: string | null = null;
  let inline = "";
  let capture: 0 | 1 | 2 = 0; // 1: <v>, 2: <t> in an inline string
  let inRph = false;
  let text = "";
  let nextCol = 0;
  let done = false;

  const cellValue = (): string | null => {
    switch (type) {
      case "s": {
        if (value === null) return null;
        return strings.get(Number(value));
      }
      case "inlineStr":
        return inline === "" ? null : unescapeXml(inline);
      case "str":
        return value === null ? null : unescapeXml(value);
      case "b":
        return value === null ? null : value.trim() === "1" ? "TRUE" : "FALSE";
      case "e":
        return null;
      case "d":
        return value === null ? null : unescapeXml(value).replace("T", " ").replace(/Z$/, "");
      default: {
        if (value === null) return null;
        const v = value.trim();
        if (v === "") return null;
        const kind = style >= 0 ? wb.dateStyles[style] : null;
        if (kind) {
          const n = Number(v);
          if (Number.isFinite(n)) return excelDate(n, kind, wb.date1904);
        }
        return numberText(v);
      }
    }
  };

  try {
    outer: for await (const piece of s.chunks) {
      if (opts.signal?.aborted) return;
      buf += dec.decode(piece as Buffer, { stream: true });
      let i = 0;
      const out: CellText[] = [];
      for (;;) {
        const lt = buf.indexOf("<", i);
        if (lt < 0) {
          if (capture && !inRph) text += buf.slice(i);
          i = buf.length;
          break;
        }
        if (capture && !inRph && lt > i) text += buf.slice(i, lt);
        const gt = buf.indexOf(">", lt);
        if (gt < 0) {
          i = lt;
          break;
        }
        i = gt + 1;
        const close = buf.charCodeAt(lt + 1) === 47;
        const ns = localName(buf, lt, gt);
        const c0 = buf.charCodeAt(ns);
        const c1 = buf.charCodeAt(ns + 1);
        const c2 = buf.charCodeAt(ns + 2);
        const c3 = buf.charCodeAt(ns + 3);
        const ends = (c: number) => c === 62 || c === 32 || c === 47 || c === 9 || c === 10 || c === 13;
        const selfClosing = !close && buf.charCodeAt(gt - 1) === 47;
        if (c0 === 99 && ends(c1)) {
          // <c ...> or </c>
          if (close) {
            if (row && col >= 0) {
              if (skip === 0) {
                const v = cellValue();
                if (v !== null) {
                  row[col] = v;
                  any = true;
                }
              } else any = true;
            }
            col = -1;
          } else {
            const tag = buf.slice(ns, gt);
            const r = attr(tag, "r");
            col = r ? columnIndex(r) : nextCol;
            nextCol = col + 1;
            type = attr(tag, "t") ?? "n";
            const st = attr(tag, "s");
            style = st ? Number(st) : -1;
            value = null;
            inline = "";
            if (selfClosing) col = -1;
          }
        } else if (c0 === 118 && ends(c1)) {
          // <v> / </v>
          if (close) {
            if (capture === 1) value = text;
            capture = 0;
          } else if (!selfClosing) {
            capture = 1;
            text = "";
          }
        } else if (c0 === 116 && ends(c1) && type === "inlineStr" && col >= 0) {
          // <t> in <is>
          if (close) {
            if (capture === 2) inline += text;
            capture = 0;
          } else if (!selfClosing) {
            capture = 2;
            text = "";
          }
        } else if (c0 === 114 && c1 === 80 && c2 === 104) {
          inRph = !close && !selfClosing;
        } else if (c0 === 114 && c1 === 111 && c2 === 119 && ends(c3)) {
          // <row> / </row>
          if (close || selfClosing) {
            if (row && any) {
              if (skip > 0) skip--;
              else out.push(row);
            }
            row = null;
          } else {
            row = [];
            any = false;
            nextCol = 0;
          }
        } else if (close && c0 === 115 && c1 === 104 && buf.startsWith("sheetData", ns)) {
          done = true;
          break;
        }
      }
      buf = buf.slice(i);
      opts.onBytes?.(s.read());
      for (const r of out) yield r;
      if (done) break outer;
    }
  } finally {
    s.close();
  }
}

/** The used range's row count from <dimension ref="A1:K1000"/>, read from the sheet's first bytes. */
async function sheetDimension(wb: Workbook, sheet: Sheet): Promise<number | null> {
  const entry = wb.entries.get(sheet.path);
  if (!entry) return null;
  const s = await entryStream(wb.file, entry);
  const dec = new TextDecoder("utf-8");
  let text = "";
  try {
    for await (const piece of s.chunks) {
      text += dec.decode(piece as Buffer, { stream: true });
      if (text.length > 8192 || /<(?:\w+:)?sheetData/.test(text)) break;
    }
  } finally {
    s.close();
  }
  const ref = attr(/<(?:\w+:)?dimension\b[^>]*>/.exec(text)?.[0] ?? "", "ref");
  const m = ref ? /^[A-Z]+(\d+)(?::[A-Z]+(\d+))?$/i.exec(ref) : null;
  if (!m) return null;
  const top = Number(m[1]);
  const bottom = Number(m[2] ?? m[1]);
  // Minus the header row.
  return Math.max(0, bottom - top);
}

/** The header row (first row with any text) and the next few rows, with sheet text resolved. */
export async function sheetPreview(wb: Workbook, sheet: Sheet, rows = 5): Promise<{ headers: string[]; sample: (string | null)[][] }> {
  // Rows first with the shared-string numbers kept, then only as many shared strings as they use are read.
  const MARK = "\u0000s";
  const raw: CellText[] = [];
  const refs = { get: (i: number) => `${MARK}${i}` };
  for await (const r of sheetRows(wb, sheet, refs)) {
    raw.push(r);
    if (raw.length > rows) break;
  }
  let max = -1;
  for (const r of raw) for (const v of r) if (v?.startsWith(MARK)) max = Math.max(max, Number(v.slice(2)));
  const strings = max >= 0 ? await readSharedStrings(wb, { upTo: max }) : null;
  const text = raw.map((r) => Array.from({ length: r.length }, (_, i) => (r[i]?.startsWith(MARK) ? (strings?.get(Number(r[i]!.slice(2))) ?? null) : (r[i] ?? null))));
  const width = Math.max(0, ...text.map((r) => r.length));
  const head = text[0] ?? [];
  return {
    headers: Array.from({ length: width }, (_, i) => (head[i] ?? "").trim()),
    sample: text.slice(1).map((r) => Array.from({ length: width }, (_, i) => r[i] ?? null)),
  };
}

export async function workbookTables(file: string): Promise<{ wb: Workbook; tables: { name: string; columns: string[]; sample: (string | null)[][]; rows: number | null }[] }> {
  const wb = await openWorkbook(file);
  const tables = [];
  for (const sheet of wb.sheets) {
    sheet.rows = await sheetDimension(wb, sheet);
    const p = await sheetPreview(wb, sheet);
    tables.push({ name: sheet.name, columns: p.headers, sample: p.sample, rows: sheet.rows });
  }
  return { wb, tables };
}

export const xlsxBytes = (file: string) => statSync(file).size;
