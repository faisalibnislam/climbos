import { spawn } from "node:child_process";
import { SourceError } from "./chunks";
import { accessSync, constants, existsSync, readdirSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { delimiter, join } from "node:path";
import type { Readable } from "node:stream";

// pg_dump's custom (-Fc), directory (-Fd) and tar (-Ft) archives
// (docs/Plan.md 10.14). climbOS doesn't bundle PostgreSQL's tools: when
// pg_restore is on this Mac it converts the archive to plain SQL as a stream,
// which the dump reader then parses (never runs); otherwise the person is
// told to install the tools or export a plain-format dump.

export type PgArchive = "custom" | "directory" | "tar";

/** The archive format of a pg_dump file or folder, or null when it isn't one. */
export async function pgArchiveKind(path: string): Promise<PgArchive | null> {
  const st = statSync(path);
  if (st.isDirectory()) return existsSync(join(path, "toc.dat")) ? "directory" : null;
  const fh = await open(path, "r");
  try {
    const b = Buffer.alloc(512);
    const { bytesRead } = await fh.read(b, 0, 512, 0);
    if (bytesRead >= 5 && b.toString("latin1", 0, 5) === "PGDMP") return "custom";
    // A tar archive whose first member is pg_dump's table of contents.
    if (bytesRead === 512 && b.toString("latin1", 0, 7) === "toc.dat" && b.toString("latin1", 257, 262) === "ustar") return "tar";
    return null;
  } finally {
    await fh.close();
  }
}

const executable = (p: string) => {
  try {
    accessSync(p, constants.X_OK);
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** Where pg_restore is on this Mac (PATH, Homebrew, Postgres.app, the EDB installer), or null. */
export function findPgRestore(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.CLIMBOS_PG_RESTORE) return executable(env.CLIMBOS_PG_RESTORE) ? env.CLIMBOS_PG_RESTORE : null;
  const dirs = [
    ...(env.PATH ?? "").split(delimiter),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/Applications/Postgres.app/Contents/Versions/latest/bin",
  ];
  for (const base of ["/opt/homebrew/opt", "/usr/local/opt"]) {
    try {
      for (const d of readdirSync(base).filter((x) => /^(postgresql|libpq)(@\d+)?$/.test(x)).sort().reverse()) dirs.push(join(base, d, "bin"));
    } catch {
      // Not there.
    }
  }
  try {
    for (const v of readdirSync("/Library/PostgreSQL").sort((a, b) => Number(b) - Number(a))) dirs.push(join("/Library/PostgreSQL", v, "bin"));
  } catch {
    // Not there.
  }
  for (const d of dirs) if (d && executable(join(d, "pg_restore"))) return join(d, "pg_restore");
  return null;
}

export const NO_PG_RESTORE =
  "This is a pg_dump archive (custom, directory or tar format). climbOS reads plain-format dumps directly; for this one it needs PostgreSQL's pg_restore, which isn't on this Mac. Install PostgreSQL's tools (for example `brew install libpq`), or export the dump again with `pg_dump --format=plain`.";

/** pg_restore's own error, said plainly. */
export function pgRestoreError(stderr: string): string {
  const msg = stderr.replace(/^pg_restore: (error: )?/gm, "").trim().split("\n").slice(0, 3).join(" ");
  if (/unsupported version/i.test(msg))
    return `This dump was made by a newer PostgreSQL than the pg_restore on this Mac (${msg}). Update PostgreSQL's tools, or export the dump again with \`pg_dump --format=plain\`.`;
  return `pg_restore couldn't read this dump: ${msg || "it stopped without saying why"}.`;
}

export type Restore = { stdout: Readable; done: Promise<void>; kill: () => void };

/**
 * Runs pg_restore writing plain SQL to its output. `table` ("schema.name")
 * limits it to that table's rows; `schemaOnly` gives just the CREATE TABLEs.
 * `done` rejects with pg_restore's error when it fails (not when killed).
 */
export function runPgRestore(bin: string, archive: string, opts: { table?: { schema: string | null; name: string }; schemaOnly?: boolean }): Restore {
  const args = ["--no-owner", "--no-privileges", "-f", "-"];
  if (opts.schemaOnly) args.push("--schema-only");
  if (opts.table) {
    args.push("--data-only", "-t", opts.table.name);
    if (opts.table.schema) args.push("-n", opts.table.schema);
  }
  args.push(archive);
  const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  let killed = false;
  child.stderr.on("data", (d: Buffer) => {
    if (stderr.length < 4000) stderr += d.toString("utf8");
  });
  const done = new Promise<void>((resolve, reject) => {
    child.on("error", (e) => reject(new Error(`pg_restore didn't start: ${e.message}`)));
    child.on("close", (code) => (code === 0 || killed ? resolve() : reject(new SourceError(pgRestoreError(stderr)))));
  });
  done.catch(() => {});
  return {
    stdout: child.stdout,
    done,
    kill: () => {
      killed = true;
      child.kill("SIGTERM");
    },
  };
}

/** "schema.name" (as the dump reader names tables) split back into its parts. */
export function splitTable(name: string): { schema: string | null; name: string } {
  const m = /^((?:[^."]|"[^"]*")+)\.((?:[^."]|"[^"]*")+)$/.exec(name);
  const unq = (s: string) => s.replace(/^"|"$/g, "");
  return m ? { schema: unq(m[1]!), name: unq(m[2]!) } : { schema: null, name: unq(name) };
}
