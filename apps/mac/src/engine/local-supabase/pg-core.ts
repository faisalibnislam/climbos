import type { PGlite, Results } from "@electric-sql/pglite";
import { SUPABASE_SHIM } from "./shim";

// The Mac app's database: Postgres in-process (PGlite), with the same
// migrations as the web app, so its queries, database functions and
// row-level security work unchanged (docs/Plan.md 10.16, owner 2026-11-30).
// No Node APIs here: the Node engine (pg.ts) and the background window
// (src/window/db.ts) open PGlite their own way and both finish with this.

/**
 * Postgres settings for the Mac app's PGlite, added to PGlite's own start parameters by pg.ts and
 * src/window/db.ts. PGlite's WebAssembly memory only grows, so Postgres's 128 MB default buffer pool
 * was memory the engine held for good: 32 MB keeps a workspace's hot pages and leaves the rest to
 * the system's file cache (engine at idle about 60 MB smaller, pages no slower; scripts/perf-check.mjs).
 */
export const PG_SETTINGS = ["-c", "shared_buffers=32MB"];

export type Role = "anon" | "authenticated" | "service_role";

export type Claims = { sub?: string; email?: string; role?: Role; [k: string]: unknown };

export type LocalPg = {
  db: PGlite;
  /** Runs fn in a transaction as the given role, with the request's JWT claims set like PostgREST does. */
  as<T>(role: Role, claims: Claims, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** One statement as the given role with the request's claims: on native Postgres a single call (src/window/db-native.ts). */
  queryAs<T = Record<string, unknown>>(role: Role, claims: Claims, sql: string, params?: unknown[]): Promise<Results<T>>;
  applied(): Promise<string[]>;
  close(): Promise<void>;
};

export type Tx = Parameters<Parameters<PGlite["transaction"]>[0]>[0];

export type Migration = { name: string; sql: string };

const TRACK = `
  create schema if not exists climbos_local;
  create table if not exists climbos_local.migrations (name text primary key, applied_at timestamptz not null default now());
`;

/** Names of migrations not yet applied to `db`. */
export async function pendingMigrations(db: PGlite, names: string[]): Promise<string[]> {
  const known = (await db.query<{ n: number }>("select count(*)::int as n from pg_namespace where nspname = 'climbos_local'")).rows[0]!.n > 0;
  if (!known) return [...names].sort();
  const done = new Set((await db.query<{ name: string }>("select name from climbos_local.migrations")).rows.map((r) => r.name));
  return names.filter((n) => !done.has(n)).sort();
}

/**
 * Sets up a freshly opened database: Supabase's pieces on first open, then
 * every migration it hasn't run yet, in name order. `onStep` reports progress
 * for the launch screen. `loadSql` gives a migration's text (read lazily).
 */
export async function prepareLocalPg(
  db: PGlite,
  names: string[],
  loadSql: (name: string) => string | Promise<string>,
  onStep: (done: number, total: number, name: string) => void = () => {},
): Promise<LocalPg> {
  const fresh = (await db.query<{ n: number }>("select count(*)::int as n from pg_namespace where nspname = 'climbos_local'")).rows[0]!.n === 0;
  if (fresh) await db.exec(SUPABASE_SHIM);
  await db.exec(TRACK);

  const todo = await pendingMigrations(db, names);
  let i = 0;
  for (const file of todo) {
    onStep(i, todo.length, file);
    const sql = await loadSql(file);
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query("insert into climbos_local.migrations (name) values ($1)", [file]);
    });
    i += 1;
  }
  if (todo.length) onStep(todo.length, todo.length, "");
  return wrapLocalPg(db);
}

export function wrapLocalPg(db: PGlite): LocalPg {
  const as: LocalPg["as"] = (role, claims, fn) =>
    db.transaction(async (tx) => {
      await tx.exec(`set local role ${role}`);
      await tx.query("select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)", [claims.sub ?? "", JSON.stringify({ ...claims, role })]);
      return fn(tx);
    });
  return {
    db,
    as,
    queryAs: (role, claims, sql, params) => as(role, claims, (tx) => tx.query(sql, params ?? [])),
    applied: async () => (await db.query<{ name: string }>("select name from climbos_local.migrations order by name")).rows.map((r) => r.name),
    close: () => db.close(),
  };
}
