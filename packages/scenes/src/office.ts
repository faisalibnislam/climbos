// What an uploaded document is, by its own bytes, and whether it may be opened. Its name and stated type are never believed.
// A PowerPoint or Word file is a zip. Only its directory is read here: nothing is unpacked, so a file that unpacks to gigabytes costs nothing.
// The web server refuses with these rules before a test starts, and the runner checks again before its sealed browser unpacks a part.
import { cutText } from "@climbos/engine";

export const MOST_PARTS = 2000, MOST_UNPACKED = 200 * 1024 * 1024, MOST_PART = 20 * 1024 * 1024, MOST_PACKED_PICTURE = 5 * 1024 * 1024;

const ZIP = [0x50, 0x4b, 3, 4], OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], PDF = [0x25, 0x50, 0x44, 0x46, 0x2d];
const startsWith = (bytes: Uint8Array, mark: number[], at = 0) => mark.every((x, i) => bytes[at + i] === x);

/** An old Office file, or a password-protected one. */
export const isOle = (bytes: Uint8Array): boolean => startsWith(bytes, OLE);
/** A PDF can have a little junk before it. A zip or an old Office file that holds the same letters isn't one. */
export function isPdf(bytes: Uint8Array): boolean {
  if (startsWith(bytes, ZIP) || isOle(bytes)) return false;
  for (let at = 0; at < Math.min(1024, bytes.length); at++) if (startsWith(bytes, PDF, at)) return true;
  return false;
}

/** `at` is where the packed bytes start in the file and `packed` how many there are; both lie inside it. `size` is only what the directory claims they unpack to. `method` is 0 for stored and 8 for deflated. */
export type ZipPart = { name: string; method: number; packed: number; size: number; at: number; locked: boolean };
type Refused = "unknown" | "damaged" | "large" | "zip64";

const END = 0x06054b50, ROW = 0x02014b50, LOCAL = 0x04034b50, END_BYTES = 22, MOST_COMMENT = 65_535, AES = 99;
// A size or count of all ones says the real one is in a zip64 record, which nothing here reads, as a file of 25 MB never needs one.
const ALL32 = 0xffffffff, ALL16 = 0xffff;

function walk(bytes: Uint8Array): ZipPart[] | Refused {
  if (!startsWith(bytes, ZIP)) return "unknown";
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), u16 = (at: number) => view.getUint16(at, true), u32 = (at: number) => view.getUint32(at, true);
  // The record ends the file, but for a comment of the length it gives and the zeros some storage pads a file with.
  let last = bytes.length;
  while (last > 0 && bytes[last - 1] === 0) last--;
  // Its own last bytes can be zeros too, so it may reach past what is left.
  let end = Math.min(bytes.length - END_BYTES, last);
  const first = Math.max(0, end - MOST_COMMENT - END_BYTES), ends = (at: number) => { const to = at + END_BYTES + u16(at + 20); return to >= last && to <= bytes.length; };
  while (end >= first && !(u32(end) === END && ends(end))) end--;
  if (end < first) return "damaged";
  const count = u16(end + 10), long = u32(end + 12), from = u32(end + 16);
  if (count === ALL16 || long === ALL32 || from === ALL32) return "zip64";
  if (count > MOST_PARTS) return "large";
  if (u16(end + 4) !== 0 || u16(end + 6) !== 0 || u16(end + 8) !== count) return "unknown";
  if (from + long > end) return "damaged";

  const text = new TextDecoder("utf-8", { ignoreBOM: true }), parts: ZipPart[] = [], names = new Set<string>(), spans: [number, number][] = [];
  let row = from;
  for (let i = 0; i < count; i++) {
    if (row + 46 > from + long || u32(row) !== ROW) return "damaged";
    const flags = u16(row + 8), method = u16(row + 10), packed = u32(row + 20), size = u32(row + 24), length = u16(row + 28), local = u32(row + 42);
    const next = row + 46 + length + u16(row + 30) + u16(row + 32);
    if (next > from + long) return "damaged";
    if (packed === ALL32 || size === ALL32 || local === ALL32) return "zip64";
    if (u16(row + 34) !== 0) return "unknown";
    const name = text.decode(bytes.subarray(row + 46, row + 46 + length));
    if (!name || name.split("/").includes("..") || name.startsWith("/") || /[\\\0]/.test(name)) return "unknown";
    // Two parts of one name could be read as one by us and as the other by PowerPoint, which doesn't tell capitals apart.
    const same = name.toLowerCase();
    if (names.has(same)) return "damaged";
    names.add(same);
    // The part itself must be there, under the same name, before the directory.
    if (local + 30 > from || u32(local) !== LOCAL || u16(local + 26) !== length) return "damaged";
    for (let b = 0; b < length; b++) if (bytes[local + 30 + b] !== bytes[row + 46 + b]) return "damaged";
    const at = local + 30 + length + u16(local + 28);
    if (at + packed > from) return "damaged";
    spans.push([local, at + packed]);
    parts.push({ name, method, packed, size, at, locked: (flags & 1) === 1 || method === AES });
    row = next;
  }
  if (row !== from + long) return "damaged";
  // Parts that share bytes are how a small file unpacks to a huge one.
  spans.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < spans.length; i++) if (spans[i]![0] < spans[i - 1]![1]) return "damaged";
  return parts;
}

/** The parts a zip's directory names, or null when it can't be trusted. */
export function zipParts(bytes: Uint8Array): ZipPart[] | null {
  const parts = walk(bytes);
  return typeof parts === "string" ? null : parts;
}

/** `main` is the part that holds the slides' order or the document's words. */
export type OfficeInfo = { kind: "pptx" | "docx"; main: string; sheets: number; parts: number; unpacked: number; macros: boolean; embedded: number; locked: boolean };

/** A slide of a PowerPoint file, by its name. */
export const SLIDE = /^ppt\/slides\/slide\d+\.xml$/;
/** Whether a slide's owner hid it, from the first letters of its XML: only the tag that opens it says so. The runner's sealed page uses the same words. */
export const HIDDEN_SLIDE = /^[^<]*(?:<\?[^>]*>\s*)?<(?:[\w.-]+:)?sld\s(?:[^>]*\s)?show\s*=\s*["'](?:0|false)["']/;
// Word for the web calls its main part document2.xml.
const MAIN = /^(?:ppt\/presentation|word\/document\d*)\.xml$/;
function infoOf(parts: ZipPart[]): OfficeInfo | null {
  const mains = parts.filter((p) => MAIN.test(p.name)), main = mains[0]?.name;
  if (!main || mains.length > 1) return null;
  return {
    kind: main.startsWith("ppt/") ? "pptx" : "docx", main, sheets: parts.filter((p) => SLIDE.test(p.name)).length, parts: parts.length, unpacked: parts.reduce((sum, p) => sum + p.size, 0),
    macros: parts.some((p) => /(?:vbaProject\.bin|vbaData\.xml)$/i.test(p.name)), embedded: parts.filter((p) => !p.name.endsWith("/") && /(?:^|\/)(?:embeddings\/|oleObject[^/]*$)/i.test(p.name)).length,
    locked: parts.some((p) => p.locked),
  };
}
/** What a PowerPoint or Word file's directory says of it. Null for anything else. officeRefusal says whether it may be opened. */
export function officeInfo(bytes: Uint8Array): OfficeInfo | null {
  const parts = zipParts(bytes);
  return parts && infoOf(parts);
}

const TEXTS = { pptx: /^(?:\[Content_Types\]\.xml|ppt\/slides\/slide\d+\.xml|ppt\/slides\/_rels\/slide\d+\.xml\.rels)$/, docx: /^(?:\[Content_Types\]\.xml|word\/(?:styles|numbering|header|footer)\d*\.xml)$/ };
const PICTURES = { pptx: /^ppt\/media\/.+\.(?:png|jpe?g|gif|webp)$/i, docx: /^word\/media\/.+\.(?:png|jpe?g|gif|webp)$/i };
/** The parts the runner may unpack, and no others: never notes, comments, macros, embedded files or custom XML. */
export function wanted(parts: ZipPart[], kind: OfficeInfo["kind"]): ZipPart[] {
  const main = parts.find((p) => MAIN.test(p.name) && p.name.startsWith(kind === "pptx" ? "ppt/" : "word/"))?.name, links = main?.replace(/^(.*\/)(.*)$/, "$1_rels/$2.rels");
  return parts.filter((p) => p.name === main || p.name === links || TEXTS[kind].test(p.name) || (PICTURES[kind].test(p.name) && p.packed <= MOST_PACKED_PICTURE));
}

const INSTEAD = {
  any: "a .pptx or .docx saved from PowerPoint, Keynote, Google Slides, Word or Google Docs",
  pptx: "a .pptx saved from PowerPoint, Keynote or Google Slides", docx: "a .docx saved from Word or Google Docs",
};
/** One plain sentence on why a file can't be opened and what to do, or null when it can. */
export function officeRefusal(bytes: Uint8Array, name: string, want: OfficeInfo["kind"] | "any"): string | null {
  const file = cutText(name, 60);
  const damaged = `${file} is damaged or didn’t upload completely. Save it again, or export a PDF.`, large = `${file} is too large inside to open safely. Export it as a PDF.`;
  if (isOle(bytes)) return `${file} is an older PowerPoint or Word file, or it has a password. Save it as .pptx, .docx or PDF without a password.`;
  const parts = walk(bytes);
  if (parts === "damaged") return damaged;
  if (parts === "large") return large;
  if (parts === "zip64") return `${file} is saved in a way climbOS can’t open. Save it again, or export a PDF.`;
  const info = parts === "unknown" ? null : infoOf(parts);
  if (parts === "unknown" || !info || (want !== "any" && info.kind !== want)) return `${file} isn’t a file climbOS can read here. Upload a PDF, or ${INSTEAD[want]}.`;
  if (info.macros) return `${file} contains macros. Save it without them, or export a PDF.`;
  if (info.locked) return `${file} has a password. Save it without one, or export a PDF.`;
  const open = wanted(parts, info.kind);
  if (info.unpacked > MOST_UNPACKED || open.some((p) => p.size > MOST_PART)) return large;
  // A part packed some other way can't be read, and a stored one is as long as it says or the directory lies.
  return open.some((p) => (p.method !== 0 && p.method !== 8) || (p.method === 0 && p.size !== p.packed)) ? damaged : null;
}
