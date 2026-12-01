import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { PG_SETTINGS, prepareLocalPg, type LocalPg } from "./pg-core";

// The Node engine's database: PGlite on the data folder (`<data>/pg`) with
// migrations read from disk. pg-core.ts does the rest, shared with the
// background window (src/window/db.ts), which opens the same files.

export type { Claims, LocalPg, Role, Tx } from "./pg-core";

/**
 * Opens (or creates) the database in `dir` and applies any migrations from
 * `migrationsDir` it hasn't run yet, in file-name order. `onStep` reports progress for the launch screen.
 */
export async function openLocalPg(dir: string | null, migrationsDir: string, onStep: (done: number, total: number, name: string) => void = () => {}): Promise<LocalPg> {
  if (dir) mkdirSync(dir, { recursive: true });
  const db = await PGlite.create(dir ?? undefined, { extensions: { pg_trgm }, startParams: [...PGlite.defaultStartParams, ...PG_SETTINGS] });
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql"));
  return prepareLocalPg(db, files, (file) => readFileSync(join(migrationsDir, file), "utf8"), onStep);
}
