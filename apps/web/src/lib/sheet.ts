// Reads a spreadsheet in the browser: CSV, tab-separated text, Excel and the small link files Google Drive keeps on a computer.
import { parseCsv } from "@climbos/email";

export type Sheet = { name: string; rows: string[][] };
const LARGEST = 10_000_000, ROWS = 10_000;

/** The files inside a zip, unpacked only when asked for. */
async function unzip(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer()), view = new DataView(bytes.buffer), text = new TextDecoder();
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("That Excel file can’t be read.");
  const found = new Map<string, { method: number; size: number; at: number }>();
  for (let n = view.getUint16(end + 10, true), at = view.getUint32(end + 16, true); n > 0; n--) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error("That Excel file can’t be read.");
    const name = view.getUint16(at + 28, true);
    found.set(text.decode(bytes.subarray(at + 46, at + 46 + name)), { method: view.getUint16(at + 10, true), size: view.getUint32(at + 20, true), at: view.getUint32(at + 42, true) });
    at += 46 + name + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return async (name: string): Promise<Document | null> => {
    const f = found.get(name);
    if (!f) return null;
    const from = f.at + 30 + view.getUint16(f.at + 26, true) + view.getUint16(f.at + 28, true), packed = bytes.slice(from, from + f.size);
    const parts: Uint8Array<ArrayBuffer>[] = []; let size = 0;
    if (f.method === 0) parts.push(packed); else {
      const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
      for (let r = await reader.read(); !r.done; r = await reader.read()) { size += r.value.length; if (size > 80_000_000) throw new Error("That file is too large."); parts.push(r.value as Uint8Array<ArrayBuffer>); }
    }
    return new DOMParser().parseFromString(await new Blob(parts).text(), "application/xml");
  };
}
/** "AB12" is column 27. */
const column = (ref: string) => [.../^[A-Z]+/.exec(ref)?.[0] ?? "A"].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
const words = (e: Element) => [...e.getElementsByTagName("t")].filter((t) => t.parentElement?.tagName !== "rPh").map((t) => t.textContent ?? "").join("");
/** The first sheet with anything in it. */
async function excel(file: File): Promise<string[][]> {
  const open = await unzip(file), book = await open("xl/workbook.xml"), links = await open("xl/_rels/workbook.xml.rels"), strings = [...((await open("xl/sharedStrings.xml"))?.getElementsByTagName("si") ?? [])].map(words);
  const targets = new Map([...(links?.getElementsByTagName("Relationship") ?? [])].map((r) => [r.getAttribute("Id"), r.getAttribute("Target") ?? ""]));
  for (const s of book?.getElementsByTagName("sheet") ?? []) {
    const target = targets.get(s.getAttribute("r:id")), page = target && (await open(target.startsWith("/") ? target.slice(1) : `xl/${target}`)), rows: string[][] = [];
    if (!page) continue;
    for (const r of page.getElementsByTagName("row")) {
      const row: string[] = [];
      for (const c of r.getElementsByTagName("c")) {
        const kind = c.getAttribute("t"), value = c.getElementsByTagName("v")[0]?.textContent ?? "", n = c.getAttribute("r") ? column(c.getAttribute("r")!) : row.length;
        if (n < 100) row[n] = kind === "s" ? (strings[Number(value)] ?? "") : kind === "inlineStr" ? words(c) : value;
      }
      rows.push(Array.from(row, (x) => x ?? ""));
    }
    if (rows.some((x) => x.some((c) => c.trim()))) return rows;
  }
  return [];
}

/** A spreadsheet, or the address of a Google Sheet when the file only points to one. */
export async function readSheet(file: File): Promise<Sheet | { link: string }> {
  if (file.size > LARGEST) throw new Error("That file is over 10 MB. Split it into smaller ones.");
  if (/\.gsheet$/i.test(file.name)) {
    const { url, doc_id } = JSON.parse(await file.text()) as { url?: string; doc_id?: string };
    return { link: doc_id ? `https://docs.google.com/spreadsheets/d/${doc_id}/edit` : (url ?? "") };
  }
  if (!/\.(csv|tsv|txt|xlsx)$/i.test(file.name)) throw new Error("climbOS can read Excel (.xlsx) and CSV files, and links to Google Sheets.");
  const text = /\.xlsx$/i.test(file.name) ? null : await file.text();
  const rows = (text === null ? await excel(file) : /\.tsv$/i.test(file.name) || text.split("\n", 1)[0]!.includes("\t") ? text.split(/\r?\n/).map((l) => l.split("\t")) : parseCsv(text)).filter((r) => r.some((c) => c.trim()));
  if (rows.length < 2) throw new Error("That file is empty.");
  if (rows.length > ROWS + 1) throw new Error("That file has more than 10,000 rows. Split it into smaller ones.");
  const read = rows.map((r) => r.slice(0, 100).map((c) => c.slice(0, 2000)));
  if (JSON.stringify(read).length > 3_000_000) throw new Error("That file holds too much text. Keep only the columns you need.");
  return { name: file.name.slice(0, 200), rows: read };
}
