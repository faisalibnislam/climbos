import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";

// pg_dump's custom (-Fc), directory (-Fd) and tar (-Ft) archives
// (docs/Plan.md 10.14). climbOS doesn't bundle PostgreSQL's tools: when
// pg_restore is on this Mac, the Directory's Rust module (src-tauri/directory,
// sources/pgdump.rs) runs it to convert the archive to plain SQL as a stream,
// which its dump reader parses (never runs). It's looked for here, so the
// engine's own environment (CLIMBOS_PG_RESTORE) counts.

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
