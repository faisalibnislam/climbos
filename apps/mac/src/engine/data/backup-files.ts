import { createHash } from "node:crypto";
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { dirname, extname, join, relative, sep } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { freeBytes, freeFloor } from "../directory/duck";
import type { Manifest } from "../directory/store";
import { unusable, WorkingSpace } from "../directory/working-space";

// The files of Directory backups (format 2, the owner's decisions 2026-12-02): every backup can bring back every
// dataset on its own, including very large ones imported without their source rows (import.ts NOT_KEPT.json), because
// it holds the whole Directory's files (merged people and their deltas, source rows where they were kept, key indexes,
// the search table and keyword index, companies, AI clean-up) and never depends on rebuilding from source rows.
//
// A backup root (the working space's climbos-backups/ when one is set and can be written, else <data>/backups):
//   files/<aa>/<sha256><ext>   every file once, named by its checksum (immutable, shared by every snapshot)
//   <id>/manifest.json         a snapshot: what's in it, counts for the weekly test restore, where it went
//   <id>/files.json            its files: Directory path, size, checksum, the shared file it points at
//   <id>/db/<table>.ndjson     the data tables at the time, one JSON row per line
//   .incoming-<id>/            a backup in progress (files being copied, and done.ndjson for a resume)
//   test-restore-<job>/        the weekly test restore's scratch copy (deleted after)
// Snapshots folders of format 1 (<id>/source/…, <id>/db/…) are still listed and restored.
//
// Incremental: a file with the same Directory path, size and modification time as in the last backup on that root
// reuses its shared file and checksum without being read again (Directory files are never changed in place: a change
// writes a new file and renames it over); any other file is read once, checksummed as it's copied, and kept only when
// no shared file has that checksum. Keeping the last N is then cheap, and pruning removes a shared file only when no
// kept snapshot uses it. On the same disk as the Directory, Parquet and keyword-index files are hard links (no space
// until the live file changes); across disks they're streamed (4 MB at a time) and read back to check the copy.

export const BACKUP_FORMAT = 2;
/** The folder backups take on the working space drive. */
export const DRIVE_FOLDER = "climbos-backups";
const POOL = "files";
const CHUNK = 4 * 1024 * 1024;

/** One Directory file in a snapshot. `obj` is the shared file under files/ (relative to the backup root). */
export type FileEntry = { path: string; size: number; sha256: string; obj: string; mtime: number };
export type TableEntry = { rows: number; size: number; sha256: string };

export type BackupLocation = {
  root: string;
  kind: "drive" | "mac";
  /** "the working space drive (/Volumes/…/climbos-backups)" or "this Mac's data folder". */
  label: string;
};

export class BackupDamaged extends Error {}

/** <data>/backups: the Mac's own backup folder (and where the test restore's last result is kept). */
export const macBackupRoot = (dataDir: string) => join(dataDir, "backups");

/** The working space's backup folder (even when the drive is unplugged), and why it can't be used now. */
export function driveBackupRoot(directoryRoot: string): { root: string | null; why: string | null } {
  const ws = new WorkingSpace(directoryRoot).get();
  if (!ws) return { root: null, why: null };
  return { root: join(ws, DRIVE_FOLDER), why: unusable(ws) };
}

export const locationLabel = (l: Pick<BackupLocation, "root" | "kind">) => (l.kind === "drive" ? `the working space drive (${l.root})` : `this Mac's data folder (${l.root})`);

/** Every backup root that can be read now: the Mac's, and the drive's when it's plugged in. */
export function reachableRoots(dataDir: string, directoryRoot: string): BackupLocation[] {
  const out: BackupLocation[] = [];
  const mac = macBackupRoot(dataDir);
  out.push({ root: mac, kind: "mac", label: locationLabel({ root: mac, kind: "mac" }) });
  const d = driveBackupRoot(directoryRoot);
  if (d.root && existsSync(d.root)) out.push({ root: d.root, kind: "drive", label: locationLabel({ root: d.root, kind: "drive" }) });
  return out;
}

/** The disk (device number) a path is on, from the nearest folder that exists. */
export function deviceOf(path: string): number | null {
  for (let p = path; ; p = dirname(p)) {
    try {
      return statSync(p).dev;
    } catch {
      if (dirname(p) === p) return null;
    }
  }
}

/** Files that never change once written (Parquet, the keyword index's segments): hard-linked on the same disk. */
export const linkable = (rel: string) => /\.(parquet|idx|pos|term|store|fast|fieldnorm|del)$/.test(rel);

// ---------------------------------------------------------------- which files a backup holds

/** Top-level names in the Directory's folder that a backup leaves out and a restore leaves where they are. */
const KEEP_IN_PLACE = new Set(["imports", "tmp", "rejects", "trash", "working-space.json", "connections.json", ".schema"]);
export const keptInPlace = (name: string) => KEEP_IN_PLACE.has(name) || /^(source\.before-|restore-aside-)/.test(name);

export type LiveFile = { rel: string; abs: string; size: number; mtime: number };

/**
 * The Directory's files a restore needs: everything in its folder except staging, spill and work files, rejected-row
 * files, the trash, this Mac's settings (working space, database connections), schema stubs (written when the
 * Directory opens), people versions other than the current one, delta files the manifest doesn't list, and anything
 * half written (*.tmp) or a lock.
 */
export function durableFiles(root: string, manifest: Pick<Manifest, "people" | "delta">): LiveFile[] {
  const out: LiveFile[] = [];
  const deltas = new Set((manifest.delta ?? []).map((d) => d.split(sep).join("/")));
  const skipDir = (rel: string, name: string) =>
    name === ".schema" ||
    /\.(split|countries)$/.test(name) ||
    rel === "aiclean/work" ||
    (rel.startsWith("people/") && rel.split("/").length === 2 && rel !== manifest.people);
  const skipFile = (rel: string, name: string) =>
    /\.(tmp|lock)$/.test(name) || /^\.climbos-probe/.test(name) || (rel.startsWith("delta/") && !deltas.has(rel)) || /^index\/keys-.*\.parquet$/.test(rel);
  const walk = (dir: string, rel: string) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names.sort()) {
      const r = rel ? `${rel}/${name}` : name;
      if (!rel && keptInPlace(name)) continue;
      const abs = join(dir, name);
      let st: Stats;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (!skipDir(r, name)) walk(abs, r);
      } else if (st.isFile() && !skipFile(r, name)) out.push({ rel: r, abs, size: st.size, mtime: Math.round(st.mtimeMs) });
    }
  };
  walk(root, "");
  return out;
}

// ---------------------------------------------------------------- checksums and streaming copies

/** sha256 of a file, streamed (4 MB at a time); `onBytes` hears each chunk's length. */
export async function hashFile(path: string, onBytes?: (n: number) => void): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(path, { highWaterMark: CHUNK })) {
    h.update(chunk as Buffer);
    onBytes?.((chunk as Buffer).length);
  }
  return h.digest("hex");
}

/** Copies `src` to `dst` in one streamed pass, returning the checksum of the bytes copied. */
export async function copyHashed(src: string, dst: string, onBytes?: (n: number) => void): Promise<string> {
  const h = createHash("sha256");
  const tap = new Transform({
    transform(chunk: Buffer, _enc, done) {
      h.update(chunk);
      onBytes?.(chunk.length);
      done(null, chunk);
    },
  });
  mkdirSync(dirname(dst), { recursive: true });
  await pipeline(createReadStream(src, { highWaterMark: CHUNK }), tap, createWriteStream(dst, { highWaterMark: CHUNK }));
  return h.digest("hex");
}

const objPath = (sha: string, rel: string) => join(POOL, sha.slice(0, 2), `${sha}${extname(rel).slice(0, 12)}`);

// ---------------------------------------------------------------- snapshots on a root

export type SnapshotFiles = { files: FileEntry[]; tables: Record<string, TableEntry> };

export const snapshotDir = (root: string, id: string) => join(root, id);
export const SNAPSHOT_ID = /^[0-9TZ-]{10,40}$/;

export function readSnapshotFiles(root: string, id: string): SnapshotFiles | null {
  const f = join(root, id, "files.json");
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, "utf8")) as SnapshotFiles;
  } catch {
    return null;
  }
}

export function writeJsonAtomic(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(value));
  renameSync(`${file}.tmp`, file);
}

/** Snapshot ids on a root that have a finished manifest. */
export function snapshotIds(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((n) => SNAPSHOT_ID.test(n) && existsSync(join(root, n, "manifest.json")))
    .sort();
}

/** What a new backup on `root` can reuse: the newest snapshot's files by path, and every shared file by checksum. */
export type PoolIndex = { byPath: Map<string, FileEntry>; bySha: Map<string, FileEntry> };

export function poolIndex(root: string, ids = snapshotIds(root)): PoolIndex {
  const byPath = new Map<string, FileEntry>();
  const bySha = new Map<string, FileEntry>();
  // Oldest first, so the newest snapshot's entry for a path wins.
  for (const id of ids) {
    const s = readSnapshotFiles(root, id);
    if (!s) continue;
    for (const e of s.files) {
      byPath.set(e.path, e);
      bySha.set(e.sha256, e);
    }
  }
  return { byPath, bySha };
}

const sizeOf = (p: string) => {
  try {
    return statSync(p).size;
  } catch {
    return -1;
  }
};

/** The bytes a backup of `live` would write on `root` (unchanged files and, on the same disk, hard links cost nothing). */
export function bytesNeeded(root: string, live: LiveFile[], index = poolIndex(root), sameDisk = deviceOf(root) !== null && deviceOf(root) === deviceOf(live[0]?.abs ?? root)): number {
  let n = 0;
  for (const f of live) {
    const prev = index.byPath.get(f.rel);
    if (prev && prev.size === f.size && prev.mtime === f.mtime && sizeOf(join(root, prev.obj)) === prev.size) continue;
    if (sameDisk && linkable(f.rel)) continue;
    n += f.size;
  }
  return n;
}

export type IngestResult = { entry: FileEntry; written: number; reused: boolean; linked: boolean };

/**
 * Puts one frozen Directory file into the root's shared files: reused when unchanged since the last backup (by path,
 * size and modification time), else checksummed as it's copied (or hard-linked on the same disk) and kept only when no
 * shared file has its checksum. A copy is read back and checked. `room(n)` throws when writing n bytes would go below
 * the disk's floor.
 */
export async function ingest(
  root: string,
  f: LiveFile & { frozen: string },
  o: { index: PoolIndex; incoming: string; sameDisk: boolean; onBytes?: (n: number) => void; room?: (n: number) => void },
): Promise<IngestResult> {
  const prev = o.index.byPath.get(f.rel);
  if (prev && prev.size === f.size && prev.mtime === f.mtime && sizeOf(join(root, prev.obj)) === prev.size) {
    o.onBytes?.(f.size);
    return { entry: { ...prev, path: f.rel, mtime: f.mtime }, written: 0, reused: true, linked: false };
  }
  mkdirSync(o.incoming, { recursive: true });
  const tmp = join(o.incoming, `${process.pid}-${Math.random().toString(36).slice(2)}${extname(f.rel)}`);
  let sha: string;
  let linked = false;
  let written = 0;
  try {
    if (o.sameDisk && linkable(f.rel)) {
      try {
        linkSync(f.frozen, tmp);
        linked = true;
      } catch {
        linked = false;
      }
    }
    if (linked) sha = await hashFile(tmp, o.onBytes);
    else {
      o.room?.(f.size);
      sha = await copyHashed(f.frozen, tmp, o.onBytes);
      written = f.size;
      // Read back: what's on the backup disk must be what was read.
      const back = await hashFile(tmp);
      if (back !== sha) throw new BackupDamaged(`The copy of ${f.rel} on the backup disk didn't match what was read (checksum ${back.slice(0, 12)}… instead of ${sha.slice(0, 12)}…). The disk may be failing.`);
    }
    const known = o.index.bySha.get(sha);
    if (known && sizeOf(join(root, known.obj)) === f.size) {
      rmSync(tmp, { force: true });
      return { entry: { path: f.rel, size: f.size, sha256: sha, obj: known.obj, mtime: f.mtime }, written: 0, reused: true, linked: false };
    }
    const obj = objPath(sha, f.rel);
    mkdirSync(dirname(join(root, obj)), { recursive: true });
    renameSync(tmp, join(root, obj));
    const entry: FileEntry = { path: f.rel, size: f.size, sha256: sha, obj, mtime: f.mtime };
    o.index.bySha.set(sha, entry);
    return { entry, written, reused: false, linked };
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Checksums a snapshot's table file (db/<table>.ndjson). */
export async function tableEntry(file: string, rows: number): Promise<TableEntry> {
  return { rows, size: statSync(file).size, sha256: await hashFile(file) };
}

// ---------------------------------------------------------------- pruning

/**
 * Removes shared files no snapshot on `root` uses any more, and copies a stopped backup left. Snapshots of format 1
 * hold their own files and aren't touched here. `except` keeps the in-progress backup's incoming folder.
 */
export function collectGarbage(root: string, except: string | null = null): { removed: number; bytes: number } {
  const used = new Set<string>();
  for (const id of snapshotIds(root)) for (const e of readSnapshotFiles(root, id)?.files ?? []) used.add(e.obj);
  let removed = 0;
  let bytes = 0;
  const pool = join(root, POOL);
  for (const sub of existsSync(pool) ? readdirSync(pool) : []) {
    const dir = join(pool, sub);
    for (const name of readdirSync(dir)) {
      const obj = `${POOL}/${sub}/${name}`;
      if (used.has(obj)) continue;
      bytes += Math.max(0, sizeOf(join(dir, name)));
      rmSync(join(dir, name), { force: true });
      removed++;
    }
    if (!readdirSync(dir).length) rmSync(dir, { recursive: true, force: true });
  }
  for (const name of existsSync(root) ? readdirSync(root) : []) {
    if ((name.startsWith(".incoming-") && name !== except) || name.startsWith(".recount-")) rmSync(join(root, name), { recursive: true, force: true });
    // A snapshot folder without a manifest is a backup that stopped before it finished.
    if (SNAPSHOT_ID.test(name) && !existsSync(join(root, name, "manifest.json")) && name !== except?.replace(/^\.incoming-/, "")) rmSync(join(root, name), { recursive: true, force: true });
  }
  return { removed, bytes };
}

// ---------------------------------------------------------------- restoring files

/**
 * Writes a snapshot's Directory files into `dest`, checking every checksum as it goes: hard links when the backup is
 * on the same disk (the shared file is read to check it), else streamed copies. Throws BackupDamaged naming the first
 * file that doesn't match.
 */
export async function materialize(
  root: string,
  files: FileEntry[],
  dest: string,
  o: { onBytes?: (n: number) => void; onFile?: (done: number, total: number, e: FileEntry) => void; check?: () => void; room?: (n: number) => void; between?: () => Promise<void> } = {},
): Promise<{ bytes: number; written: number; linked: number }> {
  const same = deviceOf(root) !== null && deviceOf(root) === deviceOf(dest);
  let bytes = 0;
  let written = 0;
  let linked = 0;
  let done = 0;
  for (const e of files) {
    o.check?.();
    const src = join(root, e.obj);
    const dst = join(dest, e.path);
    if (!existsSync(src)) throw new BackupDamaged(`The backup is missing ${e.path} (its shared file ${e.obj} is gone).`);
    mkdirSync(dirname(dst), { recursive: true });
    rmSync(dst, { force: true });
    let sha: string;
    let didLink = false;
    if (same && linkable(e.path)) {
      try {
        linkSync(src, dst);
        didLink = true;
      } catch {
        didLink = false;
      }
    }
    if (didLink) {
      sha = await hashFile(dst, o.onBytes);
      linked += e.size;
    } else {
      o.room?.(e.size);
      sha = await copyHashed(src, dst, o.onBytes);
      written += e.size;
    }
    if (sha !== e.sha256) throw new BackupDamaged(`${e.path} in the backup doesn't match its checksum (${sha.slice(0, 12)}… instead of ${e.sha256.slice(0, 12)}…): the backup is damaged.`);
    bytes += e.size;
    o.onFile?.(++done, files.length, e);
    await o.between?.();
  }
  return { bytes, written, linked };
}

/** Checks every file of a snapshot against its checksum without restoring it. */
export async function verifyFiles(root: string, s: SnapshotFiles, id: string, onBytes?: (n: number) => void): Promise<string[]> {
  const bad: string[] = [];
  for (const e of s.files) {
    const p = join(root, e.obj);
    if (!existsSync(p)) bad.push(`${e.path} (missing)`);
    else if ((await hashFile(p, onBytes)) !== e.sha256) bad.push(e.path);
  }
  for (const [t, te] of Object.entries(s.tables)) {
    const p = join(root, id, "db", `${t}.ndjson`);
    if (!existsSync(p)) bad.push(`db/${t}.ndjson (missing)`);
    else if ((await hashFile(p)) !== te.sha256) bad.push(`db/${t}.ndjson`);
  }
  return bad;
}

// ---------------------------------------------------------------- erasure inside backups

/**
 * After an erasure rewrote shared files or table files on `root` (privacy.ts), records their new size and checksum in
 * every snapshot that uses them, so the weekly test restore still checks them.
 */
export async function refreshChecksums(root: string, objs: Set<string>, tables: { id: string; table: string }[]): Promise<void> {
  const fresh = new Map<string, { size: number; sha256: string }>();
  for (const obj of objs) {
    const p = join(root, obj);
    if (existsSync(p)) fresh.set(obj, { size: statSync(p).size, sha256: await hashFile(p) });
  }
  const tablesBy = new Map<string, string[]>();
  for (const t of tables) tablesBy.set(t.id, [...(tablesBy.get(t.id) ?? []), t.table]);
  for (const id of snapshotIds(root)) {
    const s = readSnapshotFiles(root, id);
    if (!s) continue;
    let changed = false;
    for (const e of s.files) {
      const f = fresh.get(e.obj);
      if (f && (f.sha256 !== e.sha256 || f.size !== e.size)) {
        e.sha256 = f.sha256;
        e.size = f.size;
        changed = true;
      }
    }
    for (const t of tablesBy.get(id) ?? []) {
      const p = join(root, id, "db", `${t}.ndjson`);
      if (!existsSync(p) || !s.tables[t]) continue;
      const lines = readFileSync(p, "utf8").split("\n").filter(Boolean).length;
      s.tables[t] = { rows: lines, size: statSync(p).size, sha256: await hashFile(p) };
      changed = true;
    }
    if (changed) writeJsonAtomic(join(root, id, "files.json"), s);
  }
}

// ---------------------------------------------------------------- disk use

/** Bytes under `dir` whose inode isn't also under one of `shared` (hard links count once). */
export function uniqueBytes(dir: string, shared: string[]): number {
  const seen = new Set<string>();
  const each = (base: string, fn: (st: Stats) => void) => {
    if (!existsSync(base)) return;
    for (const f of readdirSync(base, { recursive: true }).map(String)) {
      try {
        const st = statSync(join(base, f));
        if (st.isFile()) fn(st);
      } catch {
        // Gone meanwhile.
      }
    }
  };
  for (const s of shared) each(s, (st) => seen.add(`${st.dev}:${st.ino}`));
  let total = 0;
  each(dir, (st) => {
    const k = `${st.dev}:${st.ino}`;
    if (seen.has(k)) return;
    seen.add(k);
    total += st.size;
  });
  return total;
}

export type BackupUse = {
  /** Where the next backup goes (the working space drive when it can be written, else this Mac). */
  next: { root: string; kind: "drive" | "mac"; note: string | null };
  /** Each folder holding backups now, with what it takes beyond the live Directory's own files. */
  roots: { root: string; kind: "drive" | "mac"; label: string; bytes: number; snapshots: number; free: number | null }[];
  bytes: number;
  snapshots: number;
  /** Set when the working space drive is chosen but can't be read: its backups aren't counted. */
  note: string | null;
};

/** Where backups live and what they take (Admin › Directory's disk card, Admin › Data › Storage). */
export function backupUse(dataDir: string, directoryRoot: string): BackupUse {
  const d = driveBackupRoot(directoryRoot);
  const next = d.root && !d.why ? { root: d.root, kind: "drive" as const, note: null } : { root: macBackupRoot(dataDir), kind: "mac" as const, note: d.root ? `${d.why} Backups go to this Mac until it's back.` : null };
  const roots = reachableRoots(dataDir, directoryRoot)
    .map((l) => {
      const count = existsSync(l.root) ? readdirSync(l.root).filter((n) => SNAPSHOT_ID.test(n) && existsSync(join(l.root, n, "manifest.json"))).length : 0;
      const free = existsSync(l.root) ? freeBytes(l.root) : null;
      return { ...l, bytes: uniqueBytes(l.root, [directoryRoot]), snapshots: count, free: free !== null && Number.isFinite(free) ? free : null };
    })
    .filter((r) => r.snapshots > 0);
  const note = d.root && !existsSync(d.root) ? `Backups on the working space drive (${d.root}) aren't counted: the drive isn't plugged in.` : null;
  return { next, roots, bytes: roots.reduce((s, r) => s + r.bytes, 0), snapshots: roots.reduce((s, r) => s + r.snapshots, 0), note };
}

/** Throws a plain message when writing `n` more bytes under `dir` would leave less than the floor free. */
export function roomChecker(dir: string, free: (d: string) => number = freeBytes, floor = freeFloor()): (n: number) => void {
  return (n: number) => {
    const f = free(dir);
    if (f - n < floor) throw new NotEnoughSpace(dir, f, floor, n);
  };
}

export class NotEnoughSpace extends Error {
  constructor(
    readonly dir: string,
    readonly free: number,
    readonly floor: number,
    readonly need: number,
  ) {
    super(`The disk with ${dir} has ${(free / 1e9).toFixed(1)} GB free and keeps its last ${(floor / 1e9).toFixed(0)} GB free; the backup needed ${(need / 1e9).toFixed(1)} GB more.`);
  }
}

export const relPath = (root: string, p: string) => relative(root, p).split(sep).join("/");

/** Copies a small file (a frozen JSON), or hard-links a large never-changed one, into the backup's frozen folder. */
export function freezeFile(src: string, dst: string, rel: string): void {
  mkdirSync(dirname(dst), { recursive: true });
  if (linkable(rel)) {
    try {
      linkSync(src, dst);
      return;
    } catch {
      // A disk without hard links: copied (under the lock, so it can't change meanwhile).
    }
  }
  copyFileSync(src, dst);
}
