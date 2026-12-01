import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { MemfsFrontendFS } from "@electric-sql/pglite/memfs-frontend";
import { runBench, tryBench, type BenchResult } from "./bench";
import { ShellFilesBackend } from "./pg-files";
import { nodeFileIo } from "./pg-files-node";

// The Node side of the stage-3 benchmark (bench.ts): PGlite as the Node engine
// runs it today (NodeFS on <data>/pg), and the window's way (an in-memory
// filesystem saved after each query) with the shell's file writes done in Node.

const repo = join(import.meta.dirname, "..", "..", "..", "..");
const migDir = join(repo, "supabase", "migrations");
const migrations = readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort().map((name) => ({ name, sql: readFileSync(join(migDir, name), "utf8") }));
const out = process.argv[2] ?? join(tmpdir(), "bench-node.json");
const base = mkdtempSync(join(tmpdir(), "climbos-bench-"));
const log = (m: string) => console.error(m);

const results: BenchResult[] = [];
results.push(await tryBench("node: NodeFS (today's engine)", () => runBench("node: NodeFS (today's engine)", () => PGlite.create(join(base, "nodefs"), { extensions: { pg_trgm } }), migrations, log)));
results.push(await tryBench("node: memory frontend + file writes", () => runBench("node: memory frontend + file writes", () => PGlite.create({ fs: new MemfsFrontendFS(new ShellFilesBackend(nodeFileIo(base), "memfs")), extensions: { pg_trgm } }), migrations, log)));
results.push(await tryBench("node: memory frontend + file writes, fsync every flush", () => runBench("node: memory frontend + file writes, fsync every flush", () => PGlite.create({ fs: new MemfsFrontendFS(new ShellFilesBackend(nodeFileIo(base), "memfs-fsync", true)), extensions: { pg_trgm } }), migrations, log)));
results.push(await tryBench("node: memory frontend + file writes, relaxed", () => runBench("node: memory frontend + file writes, relaxed", () => PGlite.create({ fs: new MemfsFrontendFS(new ShellFilesBackend(nodeFileIo(base), "memfs-relaxed")), relaxedDurability: true, extensions: { pg_trgm } }), migrations, log)));
results.push(await tryBench("node: memory only (no saving)", () => {
  // One in-memory database, kept open between "opens".
  let db: PGlite | null = null;
  return runBench("node: memory only (no saving)", async () => {
    if (!db) {
      db = await PGlite.create({ extensions: { pg_trgm } });
      // Kept open between the benchmark's "close" and "reopen".
      db.close = async () => {};
    }
    return db;
  }, migrations, log);
}));
writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), node: process.version, results }, null, 2));
rmSync(base, { recursive: true, force: true });
console.error(`wrote ${out}`);
