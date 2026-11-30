import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { SUPABASE_SHIM } from "./shim";

// The Mac app's database: Postgres running inside the engine (PGlite), with
// the same migrations as the web app, so its queries, database functions and
// row-level security work unchanged (docs/Plan.md 10.16, owner 2026-11-30).

export type Role = "anon" | "authenticated" | "service_role";

export type Claims = { sub?: string; email?: string; role?: Role; [k: string]: unknown };

export type LocalPg = {
  db: PGlite;
  /** Runs fn in a transaction as the given role, with the request's JWT claims set like PostgREST does. */
  as<T>(role: Role, claims: Claims, fn: (tx: Tx) => Promise<T>): Promise<T>;
  applied(): Promise<string[]>;
  close(): Promise<void>;
};

export type Tx = Parameters<Parameters<PGlite["transaction"]>[0]>[0];

const TRACK = `
  create schema if not exists climbos_local;
  create table if not exists climbos_local.migrations (name text primary key, applied_at timestamptz not null default now());
`;

/**
 * Opens (or creates) the database in `dir` and applies any migrations from
 * `migrationsDir` it hasn't run yet, in file-name order. `onStep` reports progress for the launch screen.
 */
export async function openLocalPg(
  dir: string | null,
  migrationsDir: string,
  onStep: (done: number, total: number, name: string) => void = () => {},
): Promise<LocalPg> {
  if (dir) mkdirSync(dir, { recursive: true });
  const db = await PGlite.create(dir ?? undefined, { extensions: { pg_trgm } });

  const fresh = (await db.query<{ n: number }>("select count(*)::int as n from pg_namespace where nspname = 'climbos_local'")).rows[0]!.n === 0;
  if (fresh) {
    await db.exec(SUPABASE_SHIM);
  }
  await db.exec(TRACK);

  const done = new Set((await db.query<{ name: string }>("select name from climbos_local.migrations")).rows.map((r) => r.name));
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const todo = files.filter((f) => !done.has(f));
  let i = 0;
  for (const file of todo) {
    onStep(i, todo.length, file);
    await db.transaction(async (tx) => {
      await tx.exec(readFileSync(join(migrationsDir, file), "utf8"));
      await tx.query("insert into climbos_local.migrations (name) values ($1)", [file]);
    });
    i += 1;
  }
  if (todo.length) onStep(todo.length, todo.length, "");

  return {
    db,
    as: (role, claims, fn) =>
      db.transaction(async (tx) => {
        await tx.exec(`set local role ${role}`);
        await tx.query("select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)", [
          claims.sub ?? "",
          JSON.stringify({ ...claims, role }),
        ]);
        return fn(tx);
      }),
    applied: async () => (await db.query<{ name: string }>("select name from climbos_local.migrations order by name")).rows.map((r) => r.name),
    close: () => db.close(),
  };
}
