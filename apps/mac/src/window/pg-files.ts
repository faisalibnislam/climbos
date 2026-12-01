import type { ChangeSet, FileWrite, StorageBackend, StorageEntry } from "@electric-sql/pglite/memfs-frontend";

// PGlite's files in the data folder, for the background window
// (docs/mac-architecture-plan.md stage 3). PGlite runs on its in-memory
// filesystem (MemfsFrontendFS) and hands us what changed after each query;
// we pack it into one message and the shell writes it to `<data>/<dir>` in
// the order Postgres needs (src-tauri/src/background.rs `apply_changes`).
// The files are the same as the Node engine's `<data>/pg`, so a database
// opens in either one.
//
// Formats (little-endian):
//   load:  repeated [u8 kind 0=dir 1=file][u32 len][path] and, for files, [u64 mtime ms][u32 len][bytes]
//   apply: [u8 1=skip fsync][u32 ops] ops: [u8 0=remove 1=mkdir][u32 len][path]
//          then 3 groups (wal, data, control): [u32 files] files: [u32 len][path][u64 size][u8 full][u8 truncate][u32 chunks]
//          chunks: [u64 at][u32 len][bytes]

const te = new TextEncoder();
const td = new TextDecoder();

export function* unpackEntries(buf: Uint8Array): Generator<StorageEntry> {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let at = 0;
  const str = () => {
    const n = view.getUint32(at, true);
    at += 4;
    const s = td.decode(buf.subarray(at, at + n));
    at += n;
    return s;
  };
  while (at < buf.length) {
    const kind = buf[at]!;
    at += 1;
    const path = str();
    if (kind === 0) {
      yield { kind: "dir", path };
      continue;
    }
    const mtime = Number(view.getBigUint64(at, true));
    at += 8;
    const n = view.getUint32(at, true);
    at += 4;
    // A copy the filesystem can own (MEMFS keeps it as the file's contents).
    const data = buf.slice(at, at + n);
    at += n;
    yield { kind: "file", path, data, ...(mtime ? { mtime } : {}) };
  }
}

class Writer {
  private parts: Uint8Array[] = [];
  private size = 0;
  private push(b: Uint8Array) {
    this.parts.push(b);
    this.size += b.length;
  }
  u8(v: number) {
    this.push(Uint8Array.of(v));
  }
  u32(v: number) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, true);
    this.push(b);
  }
  u64(v: number) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, BigInt(v), true);
    this.push(b);
  }
  str(s: string) {
    const b = te.encode(s);
    this.u32(b.length);
    this.push(b);
  }
  bytes(b: Uint8Array) {
    this.u32(b.length);
    this.push(b);
  }
  done(): Uint8Array {
    const out = new Uint8Array(this.size);
    let at = 0;
    for (const p of this.parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }
}

export function packChanges(changes: ChangeSet, relaxed: boolean): Uint8Array {
  const w = new Writer();
  w.u8(relaxed ? 1 : 0);
  w.u32(changes.ops.length);
  for (const op of changes.ops) {
    w.u8(op.op === "remove" ? 0 : 1);
    w.str(op.path);
  }
  for (const group of [changes.files.wal, changes.files.data, changes.files.control] as FileWrite[][]) {
    w.u32(group.length);
    for (const f of group) {
      w.str(f.path);
      w.u64(f.size);
      w.u8(f.full ? 1 : 0);
      w.u8(f.truncate ? 1 : 0);
      w.u32(f.chunks.length);
      for (const c of f.chunks) {
        w.u64(c.at);
        w.bytes(c.data);
      }
    }
  }
  return w.done();
}

export type FileIo = { load(dir: string): Promise<Uint8Array>; apply(dir: string, body: Uint8Array): Promise<void> };

/** Bytes written so far (for the benchmark and the status page). */
export type FlushStats = { flushes: number; bytes: number; ms: number };

/** A MemfsFrontendFS backend over the shell's `pgfs_load` and `pgfs_apply` (or any FileIo, in tests). */
export class ShellFilesBackend implements StorageBackend {
  readonly stats: FlushStats = { flushes: 0, bytes: 0, ms: 0 };
  /** Called with how much of the database has been read, for the launch screen. */
  onLoad: ((bytes: number) => void) | null = null;

  constructor(
    private readonly io: FileIo,
    readonly dir: string,
    /**
     * fsync every flush. Off by default: like the Node engine's PGlite (NodeFS
     * never fsyncs), each query's changes reach the system before the next
     * query runs, so quitting or a crash of climbOS loses nothing; only a power
     * cut before the system writes its cache could.
     */
    private readonly fsync = false,
  ) {}

  async init(): Promise<void> {}

  async *load(): AsyncIterable<StorageEntry> {
    const buf = await this.io.load(this.dir);
    this.onLoad?.(buf.length);
    yield* unpackEntries(buf);
  }

  async apply(changes: ChangeSet, { relaxedDurability }: { relaxedDurability: boolean }): Promise<void> {
    const body = packChanges(changes, relaxedDurability || !this.fsync);
    const t0 = performance.now();
    await this.io.apply(this.dir, body);
    this.stats.flushes += 1;
    this.stats.bytes += body.length;
    this.stats.ms += performance.now() - t0;
  }

  async close(): Promise<void> {}
}
