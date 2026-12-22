// Writes a small zip for tests, and lets a test lie in it. Only the directory lies about the size, as a hostile file's would.
import { crc32, deflateRawSync } from "node:zlib";

export type ZipEntry = { name: string; bytes: Uint8Array; deflate?: boolean; size?: number; locked?: boolean; method?: number };
/** Text as a zip entry. */
export const part = (name: string, text = "<x/>", over: Partial<ZipEntry> = {}): ZipEntry => ({ name, bytes: new TextEncoder().encode(text), deflate: true, ...over });

export function zipOf(entries: ZipEntry[]): Uint8Array {
  const local: Buffer[] = [], directory: Buffer[] = [];
  let at = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name), data = Buffer.from(e.deflate ? deflateRawSync(e.bytes) : e.bytes);
    const method = e.method ?? (e.deflate ? 8 : 0), flags = 0x800 | (e.locked ? 1 : 0), crc = crc32(e.bytes);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(flags, 6); head.writeUInt16LE(method, 8);
    head.writeUInt32LE(crc, 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(e.bytes.length, 22); head.writeUInt16LE(name.length, 26);
    const row = Buffer.alloc(46);
    row.writeUInt32LE(0x02014b50, 0); row.writeUInt16LE(20, 4); row.writeUInt16LE(20, 6); row.writeUInt16LE(flags, 8); row.writeUInt16LE(method, 10);
    row.writeUInt32LE(crc, 16); row.writeUInt32LE(data.length, 20); row.writeUInt32LE(Math.min(e.size ?? e.bytes.length, 0xffffffff), 24);
    row.writeUInt16LE(name.length, 28); row.writeUInt32LE(at, 42);
    local.push(head, name, data); directory.push(row, name);
    at += 30 + name.length + data.length;
  }
  const rows = Buffer.concat(directory), end = Buffer.alloc(22), count = Math.min(entries.length, 0xffff);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(rows.length, 12); end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...local, rows, end]));
}
