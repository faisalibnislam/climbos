import { closeSync, openSync, writeSync } from "node:fs";
import { crc32, createDeflateRaw, deflateRawSync } from "node:zlib";

// A small .xlsx writer for tests and the benchmark (the app only reads
// Excel files). Writes a real zip with deflated entries, shared strings,
// inline strings, dates (style 1: a built-in date format, style 2: a custom
// date-time format), booleans and empty cells.

export type XCell = string | number | boolean | Date | null | { inline: string } | { formula: string; cached: string };
export type XSheet = { name: string; rows: (XCell[] | null)[] };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const colName = (i: number) => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
const serial = (d: Date) => (d.getTime() - Date.UTC(1899, 11, 30)) / 86_400_000;

class ZipOut {
  private fd: number;
  private pos = 0;
  private central: Buffer[] = [];
  private count = 0;
  constructor(path: string) {
    this.fd = openSync(path, "w");
  }
  private write(b: Buffer) {
    writeSync(this.fd, b);
    this.pos += b.length;
  }
  private header(name: string) {
    const n = Buffer.from(name, "utf8");
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0x0808, 6); // data descriptor follows, UTF-8 names
    h.writeUInt16LE(8, 8);
    h.writeUInt16LE(n.length, 26);
    return { h, n };
  }
  private finishEntry(name: Buffer, offset: number, crc: number, comp: number, size: number) {
    const dd = Buffer.alloc(16);
    dd.writeUInt32LE(0x08074b50, 0);
    dd.writeUInt32LE(crc >>> 0, 4);
    dd.writeUInt32LE(comp, 8);
    dd.writeUInt32LE(size, 12);
    this.write(dd);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0808, 8);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc >>> 0, 16);
    c.writeUInt32LE(comp, 20);
    c.writeUInt32LE(size, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    this.central.push(c, name);
    this.count++;
  }
  add(name: string, text: string) {
    const data = Buffer.from(text, "utf8");
    const { h, n } = this.header(name);
    const offset = this.pos;
    this.write(h);
    this.write(n);
    const comp = deflateRawSync(data);
    this.write(comp);
    this.finishEntry(n, offset, crc32(data), comp.length, data.length);
  }
  /** Streams an entry's text pieces through deflate. */
  async addStream(name: string, pieces: Iterable<string>) {
    const { h, n } = this.header(name);
    const offset = this.pos;
    this.write(h);
    this.write(n);
    const z = createDeflateRaw({ level: 6 });
    let crc = 0;
    let size = 0;
    let comp = 0;
    z.on("data", (b: Buffer) => {
      this.write(b);
      comp += b.length;
    });
    const ended = new Promise<void>((r) => z.on("end", () => r()));
    for (const p of pieces) {
      const b = Buffer.from(p, "utf8");
      crc = crc32(b, crc);
      size += b.length;
      if (!z.write(b)) await new Promise((r) => z.once("drain", r));
    }
    z.end();
    await ended;
    this.finishEntry(n, offset, crc, comp, size);
  }
  close() {
    const cd = Buffer.concat(this.central);
    const start = this.pos;
    this.write(cd);
    const e = Buffer.alloc(22);
    e.writeUInt32LE(0x06054b50, 0);
    e.writeUInt16LE(this.count, 8);
    e.writeUInt16LE(this.count, 10);
    e.writeUInt32LE(cd.length, 12);
    e.writeUInt32LE(start, 16);
    this.write(e);
    closeSync(this.fd);
  }
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm"/></numFmts>
<cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="49"/></cellXfs></styleSheet>`;

function workbookParts(names: string[]) {
  return {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    // The package's entry point, as every spreadsheet app writes it (calamine, which reads workbooks, needs it).
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr/><sheets>${names
      .map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names
      .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
      .join("")}<Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": STYLES,
  };
}

class Strings {
  map = new Map<string, number>();
  list: string[] = [];
  id(s: string) {
    let i = this.map.get(s);
    if (i === undefined) {
      i = this.list.length;
      this.map.set(s, i);
      this.list.push(s);
    }
    return i;
  }
  xml() {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${this.list.length}" uniqueCount="${this.list.length}">${this.list
      .map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`)
      .join("")}</sst>`;
  }
}

function rowXml(r: number, cells: XCell[], sst: Strings): string {
  const out: string[] = [`<row r="${r}">`];
  cells.forEach((v, i) => {
    const ref = `${colName(i)}${r}`;
    if (v === null || v === undefined) return;
    if (typeof v === "string") out.push(`<c r="${ref}" t="s"><v>${sst.id(v)}</v></c>`);
    else if (typeof v === "number") out.push(`<c r="${ref}"><v>${v}</v></c>`);
    else if (typeof v === "boolean") out.push(`<c r="${ref}" t="b"><v>${v ? 1 : 0}</v></c>`);
    else if (v instanceof Date) {
      const s = serial(v);
      out.push(`<c r="${ref}" s="${Number.isInteger(s) ? 1 : 2}"><v>${s}</v></c>`);
    } else if ("inline" in v) out.push(`<c r="${ref}" t="inlineStr"><is><t>${esc(v.inline)}</t></is></c>`);
    else out.push(`<c r="${ref}" t="str"><f>${esc(v.formula)}</f><v>${esc(v.cached)}</v></c>`);
  });
  out.push("</row>");
  return out.join("");
}

const SHEET_HEAD = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`;

/** Writes a small workbook. Rows that are `null` are left out (an empty row). */
export function writeXlsx(path: string, sheets: XSheet[]): void {
  const z = new ZipOut(path);
  const sst = new Strings();
  const xml = sheets.map((s) => {
    const width = Math.max(1, ...s.rows.map((r) => r?.length ?? 0));
    const body = s.rows.map((r, i) => (r ? rowXml(i + 1, r, sst) : "")).join("");
    return `${SHEET_HEAD}<dimension ref="A1:${colName(width - 1)}${s.rows.length}"/><sheetData>${body}</sheetData><mergeCells count="0"/></worksheet>`;
  });
  for (const [name, text] of Object.entries(workbookParts(sheets.map((s) => s.name)))) z.add(name, text);
  z.add("xl/sharedStrings.xml", sst.xml());
  xml.forEach((x, i) => z.add(`xl/worksheets/sheet${i + 1}.xml`, x));
  z.close();
}

/** Writes one big sheet streamed (benchmark): `row(i)` gives row i's cells; shared strings are written after. */
export async function writeXlsxStream(path: string, header: string[], count: number, row: (i: number) => XCell[]): Promise<void> {
  const z = new ZipOut(path);
  const sst = new Strings();
  for (const [name, text] of Object.entries(workbookParts(["People"]))) z.add(name, text);
  function* pieces() {
    yield `${SHEET_HEAD}<dimension ref="A1:${colName(header.length - 1)}${count + 1}"/><sheetData>`;
    yield rowXml(1, header, sst);
    const batch: string[] = [];
    for (let i = 0; i < count; i++) {
      batch.push(rowXml(i + 2, row(i), sst));
      if (batch.length === 2000) yield batch.splice(0).join("");
    }
    yield batch.join("");
    yield "</sheetData></worksheet>";
  }
  await z.addStream("xl/worksheets/sheet1.xml", pieces());
  function* sstPieces() {
    yield `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sst.list.length}" uniqueCount="${sst.list.length}">`;
    for (let i = 0; i < sst.list.length; i += 5000) yield sst.list.slice(i, i + 5000).map((s) => `<si><t>${esc(s)}</t></si>`).join("");
    yield "</sst>";
  }
  await z.addStream("xl/sharedStrings.xml", sstPieces());
  z.close();
}
