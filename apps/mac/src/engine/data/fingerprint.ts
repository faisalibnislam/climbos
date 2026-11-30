import { createHash } from "node:crypto";
import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

// A file's content fingerprint (docs/Plan.md 10.20): sha256 of its size,
// modified time and its first and last 1 MB. Quick at any size (2 MB read),
// and it changes when the file is replaced or edited. A folder (a pg_dump
// directory) hashes each file's name, size and modified time.

const MB = 1024 * 1024;

export type Fingerprint = { fingerprint: string; bytes: number; mtime: string };

export function fingerprintFile(path: string): Fingerprint {
  const st = statSync(path);
  const h = createHash("sha256");
  if (st.isDirectory()) {
    let bytes = 0;
    let newest = 0;
    for (const f of readdirSync(path, { recursive: true }).map(String).sort()) {
      const s = statSync(join(path, f));
      if (!s.isFile()) continue;
      h.update(`${f}\0${s.size}\0${Math.round(s.mtimeMs)}\n`);
      bytes += s.size;
      newest = Math.max(newest, s.mtimeMs);
    }
    return { fingerprint: `sha256:${h.digest("hex")}`, bytes, mtime: new Date(newest || st.mtimeMs).toISOString() };
  }
  h.update(`${st.size}\0${Math.round(st.mtimeMs)}\0`);
  const fd = openSync(path, "r");
  try {
    const head = Buffer.alloc(Math.min(MB, st.size));
    readSync(fd, head, 0, head.length, 0);
    h.update(head);
    if (st.size > MB) {
      const tail = Buffer.alloc(Math.min(MB, st.size - MB));
      readSync(fd, tail, 0, tail.length, st.size - tail.length);
      h.update(tail);
    }
  } finally {
    closeSync(fd);
  }
  return { fingerprint: `sha256:${h.digest("hex")}`, bytes: st.size, mtime: st.mtime.toISOString() };
}

/** A database's fingerprint: the hash of its rows' hashes in order (computed after reading). */
export function fingerprintOfRows(rowsHash: string): string {
  return `rows:${rowsHash}`;
}
