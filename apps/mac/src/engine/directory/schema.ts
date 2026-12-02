import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DuckDBConnection } from "./duck";
import { lit } from "./duck";

// Schema stubs: a Directory written before a column existed keeps working.
//
// Parquet files are never rewritten just to add a column. Every read of
// people, deltas, source rows and search rows lists one empty Parquet file
// with today's full schema beside the real files and reads them with
// union_by_name, so a column (or a struct field inside prov or tk) missing
// from every older file reads as empty instead of failing ("column not
// found"). The stubs sit under <root>/.schema/part=none/ so a read with hive
// partitioning sees the same key as the real files; each name carries a hash
// of its columns, so a schema change writes a new stub and old ones go.
//
// The stubs are written when the Directory opens (DirectoryModel.open); a
// read before that (a fresh test directory, whose files already have every
// column) simply leaves the stub out.

export type StubName = "people" | "people-delta" | "source" | "search" | "search-delta";

const stubs = new Map<string, string>();

const hashOf = (spec: string) => createHash("sha1").update(spec).digest("hex").slice(0, 10);
const dirOf = (root: string) => join(root, ".schema", "part=none");

/** The stub's path for this root and name (set by ensureStub), or null before it's written. */
export function stubPath(root: string, name: StubName): string | null {
  const p = stubs.get(`${root}\u0000${name}`);
  return p && existsSync(p) ? p : null;
}

/** A read_parquet() file list: the given files or globs, plus the stub when there is one. */
export function withStub(root: string, name: StubName, files: readonly string[]): string {
  const stub = stubPath(root, name);
  const all = stub ? [...files, stub] : [...files];
  return `[${all.map(lit).join(", ")}]`;
}

/**
 * Writes the empty file of `select` (a query with today's columns; it's run
 * with `limit 0`) unless the same schema's stub is there already. `spec`
 * identifies the schema (its column list and types).
 */
export async function ensureStub(c: DuckDBConnection, root: string, name: StubName, select: string, spec: string): Promise<string> {
  const dir = dirOf(root);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}-${hashOf(spec)}.parquet`);
  if (!existsSync(file)) {
    await c.run(`copy (select * from (${select}) limit 0) to ${lit(`${file}.tmp`)} (format parquet)`);
    renameSync(`${file}.tmp`, file);
  }
  // Stubs of an older schema go.
  for (const f of readdirSync(dir)) if (f.startsWith(`${name}-`) && join(dir, f) !== file && !f.endsWith(".tmp")) rmSync(join(dir, f), { force: true });
  stubs.set(`${root}\u0000${name}`, file);
  return file;
}

/**
 * Lets reads under `toRoot` (a backup's frozen or restored copy of a Directory) list the stubs written for `fromRoot`
 * (the live Directory), so files written before a column existed read there too. Returns how many it found.
 */
export function shareStubs(fromRoot: string, toRoot: string): number {
  let n = 0;
  for (const name of ["people", "people-delta", "source", "search", "search-delta"] as StubName[]) {
    for (const [from, to] of [
      [fromRoot, toRoot],
      [join(fromRoot, "search"), join(toRoot, "search")],
    ] as const) {
      const p = stubPath(from, name);
      if (p) {
        stubs.set(`${to}\u0000${name}`, p);
        n++;
      }
    }
  }
  return n;
}

/** A typed empty relation of these columns ("select null::t as c, ..."), the usual stub query. */
export const typedEmpty = (columns: readonly (readonly [string, string])[]) => `select ${columns.map(([c, t]) => `null::${t} as ${c}`).join(", ")}`;
export const specOf = (columns: readonly (readonly [string, string])[]) => columns.map(([c, t]) => `${c} ${t}`).join(",");
