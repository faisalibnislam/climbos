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
type Refused = "unknown" | "damaged" | "large";

const END = 0x06054b50, ROW = 0x02014b50, LOCAL = 0x04034b50, END_BYTES = 22, MOST_COMMENT = 65_535, AES = 99;
// A size or count of all ones says the real one is in a zip64 record, which a file of 25 MB never needs.
const ALL32 = 0xffffffff, ALL16 = 0xffff;

function walk(bytes: Uint8Array): ZipPart[] | Refused {
  if (!startsWith(bytes, ZIP)) return "unknown";
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), u16 = (at: number) => view.getUint16(at, true), u32 = (at: number) => view.getUint32(at, true);
  // The record ends the file, but for a comment of the length it gives.
  let end = bytes.length - END_BYTES;
  const first = Math.max(0, end - MOST_COMMENT);
  while (end >= first && !(u32(end) === END && end + END_BYTES + u16(end + 20) === bytes.length)) end--;
  if (end < first) return "damaged";
  const count = u16(end + 10), long = u32(end + 12), from = u32(end + 16);
  if (count === ALL16 || long === ALL32 || from === ALL32 || count > MOST_PARTS) return "large";
  if (u16(end + 4) !== 0 || u16(end + 6) !== 0 || u16(end + 8) !== count) return "unknown";
  if (from + long > end) return "damaged";

  const text = new TextDecoder("utf-8", { ignoreBOM: true }), parts: ZipPart[] = [], names = new Set<string>(), spans: [number, number][] = [];
  let row = from;
  for (let i = 0; i < count; i++) {
    if (row + 46 > from + long || u32(row) !== ROW) return "damaged";
    const flags = u16(row + 8), method = u16(row + 10), packed = u32(row + 20), size = u32(row + 24), length = u16(row + 28), local = u32(row + 42);
    const next = row + 46 + length + u16(row + 30) + u16(row + 32);
    if (next > from + long) return "damaged";
    if (packed === ALL32 || size === ALL32 || local === ALL32) return "large";
    if (u16(row + 34) !== 0) return "unknown";
    const name = text.decode(bytes.subarray(row + 46, row + 46 + length));
    if (!name || name.includes("..") || name.startsWith("/") || /[\\\0]/.test(name)) return "unknown";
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

export type OfficeInfo = { kind: "pptx" | "docx"; sheets: number; parts: number; unpacked: number; macros: boolean; embedded: number; locked: boolean };

function infoOf(parts: ZipPart[]): OfficeInfo | null {
  const has = (name: string) => parts.some((p) => p.name === name), deck = has("ppt/presentation.xml");
  if (deck === has("word/document.xml")) return null;
  return {
    kind: deck ? "pptx" : "docx", sheets: parts.filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p.name)).length, parts: parts.length, unpacked: parts.reduce((sum, p) => sum + p.size, 0),
    macros: parts.some((p) => /(?:vbaProject\.bin|vbaData\.xml)$/i.test(p.name)), embedded: parts.filter((p) => !p.name.endsWith("/") && /(?:^|\/)(?:embeddings\/|oleObject[^/]*$)/i.test(p.name)).length,
    locked: parts.some((p) => p.locked),
  };
}
/** What a PowerPoint or Word file's directory says of it. Null for anything else. officeRefusal says whether it may be opened. */
export function officeInfo(bytes: Uint8Array): OfficeInfo | null {
  const parts = zipParts(bytes);
  return parts && infoOf(parts);
}

const TEXTS = { pptx: /^(?:\[Content_Types\]\.xml|ppt\/presentation\.xml|ppt\/_rels\/presentation\.xml\.rels|ppt\/slides\/slide\d+\.xml|ppt\/slides\/_rels\/slide\d+\.xml\.rels)$/, docx: /^(?:\[Content_Types\]\.xml|word\/(?:document|styles|numbering)\.xml|word\/_rels\/document\.xml\.rels)$/ };
const PICTURES = { pptx: /^ppt\/media\/.+\.(?:png|jpe?g|gif|webp)$/i, docx: /^word\/media\/.+\.(?:png|jpe?g|gif|webp)$/i };
/** The parts the runner may unpack, and no others: never notes, comments, macros, embedded files or custom XML. */
export const wanted = (parts: ZipPart[], kind: OfficeInfo["kind"]): ZipPart[] => parts.filter((p) => TEXTS[kind].test(p.name) || (PICTURES[kind].test(p.name) && p.packed <= MOST_PACKED_PICTURE));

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
  const info = parts === "unknown" ? null : infoOf(parts);
  if (parts === "unknown" || !info || (want !== "any" && info.kind !== want)) return `${file} isn’t a file climbOS can read here. Upload a PDF, or ${INSTEAD[want]}.`;
  if (info.macros) return `${file} contains macros. Save it without them, or export a PDF.`;
  if (info.locked) return `${file} has a password. Save it without one, or export a PDF.`;
  const open = wanted(parts, info.kind);
  if (info.unpacked > MOST_UNPACKED || open.some((p) => p.size > MOST_PART)) return large;
  // A part packed some other way can't be read, and a stored one is as long as it says or the directory lies.
  return open.some((p) => (p.method !== 0 && p.method !== 8) || (p.method === 0 && p.size !== p.packed)) ? damaged : null;
}
