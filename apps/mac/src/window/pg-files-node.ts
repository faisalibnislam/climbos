import { closeSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import type { FileIo } from "./pg-files";

// The shell's pgfs_load / pgfs_apply (src-tauri/src/background.rs) in Node,
// for tests and the Node side of the benchmark: same formats, same order of
// writes. Not part of the app.

function within(root: string, p: string): string {
  const full = normalize(join(root, p));
  if (relative(root, full).startsWith("..")) throw new Error(`Invalid path: ${p}`);
  return full;
}

export function nodeFileIo(base: string): FileIo {
  return {
    async load(dir) {
      const root = join(base, dir);
      const parts: Buffer[] = [];
      const u32 = (v: number) => {
        const b = Buffer.alloc(4);
        b.writeUInt32LE(v);
        return b;
      };
      const walk = (d: string) => {
        for (const name of readdirSync(d).sort()) {
          const p = join(d, name);
          const rel = `/${relative(root, p)}`;
          const st = statSync(p);
          const path = Buffer.from(rel);
          if (st.isDirectory()) {
            parts.push(Buffer.of(0), u32(path.length), path);
            walk(p);
          } else {
            const data = readFileSync(p);
            const mtime = Buffer.alloc(8);
            mtime.writeBigUInt64LE(BigInt(Math.floor(st.mtimeMs)));
            parts.push(Buffer.of(1), u32(path.length), path, mtime, u32(data.length), data);
          }
        }
      };
      try {
        walk(root);
      } catch {
        // A new database.
      }
      return new Uint8Array(Buffer.concat(parts));
    },
    async apply(dir, body) {
      const root = join(base, dir);
      const buf = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
      let at = 0;
      const u8 = () => buf[at++]!;
      const u32 = () => ((at += 4), buf.readUInt32LE(at - 4));
      const u64 = () => ((at += 8), Number(buf.readBigUInt64LE(at - 8)));
      const str = () => {
        const n = u32();
        at += n;
        return buf.toString("utf8", at - n, at);
      };
      const relaxed = u8() === 1;
      mkdirSync(root, { recursive: true });
      for (let ops = u32(), i = 0; i < ops; i++) {
        const op = u8();
        const p = within(root, str());
        if (op === 0) rmSync(p, { recursive: true, force: true });
        else mkdirSync(p, { recursive: true });
      }
      for (let g = 0; g < 3; g++) {
        const fds: number[] = [];
        for (let files = u32(), i = 0; i < files; i++) {
          const p = within(root, str());
          const size = u64();
          const full = u8() === 1;
          const truncate = u8() === 1;
          mkdirSync(dirname(p), { recursive: true });
          const fd = openSync(p, full ? "w" : statExists(p) ? "r+" : "w");
          for (let chunks = u32(), c = 0; c < chunks; c++) {
            const off = u64();
            const n = u32();
            writeSync(fd, buf, at, n, off);
            at += n;
          }
          if (full || truncate) ftruncateSync(fd, size);
          fds.push(fd);
        }
        for (const fd of fds) {
          if (!relaxed) fsyncSync(fd);
          closeSync(fd);
        }
      }
      if (at !== buf.length) throw new Error("The database change has extra bytes.");
    },
  };
}

function statExists(p: string): boolean {
  try {
    statSync(p);
    return true;
  } catch {
    return false;
  }
}
