import { BaseFilesystem, ERRNO_CODES, type FsStats } from "@electric-sql/pglite/basefs";

// PGlite's files read and written on demand (docs/mac-architecture-plan.md stage 5): a PGlite filesystem whose
// calls go straight to `<data>/pg` through the shell's `pgfs://` protocol (src-tauri/src/pgfs.rs), with
// synchronous requests because PGlite's filesystem is synchronous. Stage 3's in-memory filesystem held the whole
// database in the background window (≈350 MB for a 98 MB database); here the window holds only the file list
// (names, sizes, times) and what Postgres itself caches in its buffer pool. Writes reach the files in the order
// Postgres makes them, like the Node engine's NodeFS, so the folder stays readable by both runtimes.

type Entry = { dir: boolean; size: number; mtime: number };

const DIR_MODE = 0o40000 | 0o755;
/** Reads fetch this much around what Postgres asked for (one request instead of eight for a cold scan). */
export const CHUNK = 64 * 1024;
/** At most this many chunks are kept (16 MB), least recently used first out. */
const MAX_CHUNKS = 256;
const FILE_MODE = 0o100000 | 0o644;

class FsError extends Error {
  code: number;
  constructor(code: keyof typeof ERRNO_CODES, message: string) {
    super(message);
    this.code = ERRNO_CODES[code];
  }
}

/** One line of the shell's `tree` answer: `d|f <size> <mtime ms> <path>`. */
export function parseTree(text: string): Map<string, Entry> {
  const out = new Map<string, Entry>([["/", { dir: true, size: 0, mtime: Date.now() }]]);
  for (const line of text.split("\n")) {
    const m = /^([df]) (\d+) (\d+) (\/.*)$/.exec(line);
    if (m) out.set(m[4]!, { dir: m[1] === "d", size: Number(m[2]), mtime: Number(m[3]) });
  }
  return out;
}

/** "/base/1/1259" → "/base/1" ("/" for top-level names). */
const parentOf = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
const norm = (p: string) => {
  const s = `/${p}`.replace(/\/+/g, "/");
  return s.length > 1 && s.endsWith("/") ? s.slice(0, -1) : s;
};

export type Transport = (op: string, params: Record<string, string | number>, body?: Uint8Array) => { status: number; bytes: Uint8Array };

/** Synchronous requests to the shell (`pgfs://localhost/<op>?…`, `http://pgfs.localhost/…` on Windows). */
export function xhrTransport(dir: string): Transport {
  const base = /Windows/.test(navigator.userAgent) ? "http://pgfs.localhost" : "pgfs://localhost";
  return (op, params, body) => {
    const q = new URLSearchParams({ dir, ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
    const x = new XMLHttpRequest();
    x.open("POST", `${base}/${op}?${q}`, false);
    // Bytes as they are: a synchronous request can't ask for an ArrayBuffer outside a worker.
    x.overrideMimeType("text/plain; charset=x-user-defined");
    x.send(body ? (body as Uint8Array<ArrayBuffer>) : null);
    const t = x.responseText;
    const bytes = new Uint8Array(t.length);
    for (let i = 0; i < t.length; i++) bytes[i] = t.charCodeAt(i) & 0xff;
    return { status: x.status, bytes };
  };
}

const td = new TextDecoder();
const te = new TextEncoder();

export class ShellDirectFS extends BaseFilesystem {
  private entries: Map<string, Entry>;
  private fds = new Map<number, string>();
  private nextFd = 1;
  /** Read-ahead: "<path>@<chunk index>" → bytes (Map order is use order). Dropped for a file it writes, truncates or removes. */
  private chunks = new Map<string, Uint8Array>();
  /** Requests made, for the benchmark and the perf check. */
  readonly stats = { requests: 0, readBytes: 0, writeBytes: 0, chunkHits: 0, walBytes: 0 };

  constructor(private send: Transport) {
    super();
    const r = this.call("tree", {});
    this.entries = parseTree(td.decode(r));
  }

  private call(op: string, params: Record<string, string | number>, body?: Uint8Array): Uint8Array {
    this.stats.requests++;
    const r = this.send(op, params, body);
    if (r.status === 200 || r.status === 204) return r.bytes;
    const why = td.decode(r.bytes);
    if (r.status === 404) throw new FsError("ENOENT", why);
    if (r.status === 409) throw new FsError("EEXIST", why);
    throw new FsError("EINVAL", `${op}: ${why || `status ${r.status}`}`);
  }

  private entry(path: string): Entry {
    const e = this.entries.get(norm(path));
    if (!e) throw new FsError("ENOENT", `No such file or directory: ${path}`);
    return e;
  }

  private pathOf(fd: number): string {
    const p = this.fds.get(fd);
    if (p === undefined) throw new FsError("EBADF", "Bad file descriptor");
    return p;
  }

  chmod(path: string): void {
    this.entry(path);
  }

  close(fd: number): void {
    this.fds.delete(fd);
  }

  fstat(fd: number): FsStats {
    return this.lstat(this.pathOf(fd));
  }

  lstat(path: string): FsStats {
    const e = this.entry(path);
    return { dev: 0, ino: 0, mode: e.dir ? DIR_MODE : FILE_MODE, nlink: 1, uid: 0, gid: 0, rdev: 0, size: e.size, blksize: 4096, blocks: Math.ceil(e.size / 4096), atime: e.mtime, mtime: e.mtime, ctime: e.mtime };
  }

  mkdir(path: string, options?: { recursive?: boolean }): void {
    const p = norm(path);
    if (this.entries.has(p)) {
      if (options?.recursive) return;
      throw new FsError("EEXIST", `File exists: ${path}`);
    }
    if (!options?.recursive && !this.entries.has(parentOf(p))) throw new FsError("ENOENT", `No such file or directory: ${parentOf(p)}`);
    this.call("mkdir", { p });
    // The shell made any missing parents too.
    for (let q = p; q !== "/" && !this.entries.has(q); q = parentOf(q)) this.entries.set(q, { dir: true, size: 0, mtime: Date.now() });
  }

  open(path: string): number {
    const e = this.entry(path);
    if (e.dir) throw new FsError("EISDIR", `Is a directory: ${path}`);
    const fd = this.nextFd++;
    this.fds.set(fd, norm(path));
    return fd;
  }

  readdir(path: string): string[] {
    const p = norm(path);
    if (!this.entry(p).dir) throw new FsError("ENOTDIR", `Not a directory: ${path}`);
    const prefix = p === "/" ? "/" : `${p}/`;
    const out: string[] = [];
    for (const k of this.entries.keys()) if (k !== p && k.startsWith(prefix) && !k.slice(prefix.length).includes("/")) out.push(k.slice(prefix.length));
    return out;
  }

  read(fd: number, buffer: Uint8Array, offset: number, length: number, position: number): number {
    const p = this.pathOf(fd);
    const size = this.entry(p).size;
    if (position >= size || length === 0) return 0;
    const end = Math.min(position + length, size);
    let done = 0;
    for (let at = position; at < end; ) {
      const index = Math.floor(at / CHUNK);
      const chunk = this.chunk(p, index, size);
      const from = at - index * CHUNK;
      const n = Math.min(chunk.length - from, end - at);
      if (n <= 0) break;
      buffer.set(chunk.subarray(from, from + n), offset + done);
      done += n;
      at += n;
    }
    return done;
  }

  private chunk(p: string, index: number, size: number): Uint8Array {
    const key = `${p}@${index}`;
    const hit = this.chunks.get(key);
    if (hit) {
      this.chunks.delete(key);
      this.chunks.set(key, hit);
      this.stats.chunkHits++;
      return hit;
    }
    const at = index * CHUNK;
    const bytes = this.call("read", { p, at, n: Math.min(CHUNK, size - at) });
    this.stats.readBytes += bytes.length;
    this.chunks.set(key, bytes);
    if (this.chunks.size > MAX_CHUNKS) this.chunks.delete(this.chunks.keys().next().value!);
    return bytes;
  }

  /** Forgets read-ahead for a file (or everything under a folder). */
  private forget(p: string): void {
    for (const k of [...this.chunks.keys()]) if (k.startsWith(`${p}@`) || k.startsWith(`${p}/`)) this.chunks.delete(k);
  }

  rename(oldPath: string, newPath: string): void {
    const from = norm(oldPath);
    const to = norm(newPath);
    this.entry(from);
    this.call("rename", { p: from, to });
    this.forget(from);
    this.forget(to);
    for (const [k, v] of [...this.entries]) {
      if (k === from || k.startsWith(`${from}/`)) {
        this.entries.delete(k);
        this.entries.set(to + k.slice(from.length), v);
      }
    }
    for (const [fd, p] of this.fds) if (p === from) this.fds.set(fd, to);
  }

  rmdir(path: string): void {
    const p = norm(path);
    if (this.readdir(p).length) throw new FsError("ENOTEMPTY", `Directory not empty: ${path}`);
    this.call("rmdir", { p });
    this.entries.delete(p);
  }

  truncate(path: string, len: number): void {
    const p = norm(path);
    const e = this.entry(p);
    this.call("truncate", { p, n: len });
    this.forget(p);
    e.size = len;
    e.mtime = Date.now();
  }

  unlink(path: string): void {
    const p = norm(path);
    this.entry(p);
    this.call("unlink", { p });
    this.forget(p);
    this.entries.delete(p);
  }

  utimes(path: string, _atime: number, mtime: number): void {
    const e = this.entry(path);
    e.mtime = mtime;
  }

  writeFile(path: string, data: string | Uint8Array): void {
    const p = norm(path);
    if (!this.entries.get(parentOf(p))?.dir) throw new FsError("ENOENT", `No such file or directory: ${parentOf(p)}`);
    const bytes = typeof data === "string" ? te.encode(data) : data;
    this.call("writefile", { p }, bytes);
    this.forget(p);
    this.entries.set(p, { dir: false, size: bytes.length, mtime: Date.now() });
    this.stats.writeBytes += bytes.length;
    if (p.startsWith("/pg_wal/")) this.stats.walBytes += bytes.length;
  }

  write(fd: number, buffer: Uint8Array | ArrayBuffer, offset: number, length: number, position: number): number {
    const p = this.pathOf(fd);
    const e = this.entry(p);
    const view = buffer instanceof Uint8Array ? buffer.subarray(offset, offset + length) : new Uint8Array(buffer, offset, length);
    this.call("write", { p, at: position }, view);
    this.forget(p);
    e.size = Math.max(e.size, position + length);
    e.mtime = Date.now();
    this.stats.writeBytes += length;
    if (p.startsWith("/pg_wal/")) this.stats.walBytes += length;
    return length;
  }
}
