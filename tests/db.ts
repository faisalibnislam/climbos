// A throwaway Postgres with the pieces of Supabase our migrations rely on: the anon, authenticated and service_role
// roles, the auth.users table and auth.uid(). Lets the row-level security tests run without Docker or a network.
//
// By default each database is a fresh clone of the template on the run's native PostgreSQL cluster (pg-cluster.ts,
// started by pg-global-setup.ts), reached through PGlite's interface (pg-native.ts) on one connection, so tests read
// exactly as they did on PGlite. CLIMBOS_TEST_PG=pglite runs them on PGlite in memory instead (the fallback path).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { connectNative, type NativeDb } from "../apps/mac/src/engine/local-supabase/pg-native";
import { SUPABASE_SHIM } from "./db-shim";
import { adminClient, OWNER, TEMPLATE_DB } from "./pg-cluster";

export { SUPABASE_SHIM };

/** Which database the tests run on this time. */
export const TEST_PG: "native" | "pglite" = process.env.CLIMBOS_TEST_PG === "pglite" ? "pglite" : "native";

let dbCount = 0;

function testCluster() {
  const socketDir = process.env.CLIMBOS_TEST_PG_SOCKET;
  if (!socketDir) throw new Error("No test cluster: vitest's globalSetup (tests/pg-global-setup.ts) starts it. Or run with CLIMBOS_TEST_PG=pglite.");
  return { socketDir, port: Number(process.env.CLIMBOS_TEST_PG_PORT ?? 5432) };
}

/**
 * A new, empty-of-data database on the test cluster: a clone of the template (every migration), or with `from`
 * "empty", a bare database. Closing it drops it.
 */
export async function nativeDatabase(opts: { from?: "template" | "empty"; mode?: "single" | "pool"; user?: string } = {}): Promise<NativeDb> {
  const c = testCluster();
  const name = `t_${process.pid}_${++dbCount}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = await adminClient(c);
  try {
    await admin.query(`create database ${name} template ${opts.from === "empty" ? "template0" : TEMPLATE_DB} strategy file_copy`);
  } finally {
    await admin.end();
  }
  const db = await connectNative({ ...c, database: name, user: opts.user ?? OWNER, mode: opts.mode ?? "single", applicationName: "climbos-test" });
  const close = db.close.bind(db);
  Object.assign(db, {
    close: async () => {
      await close();
      const a = await adminClient(c).catch(() => null);
      if (a) await a.query(`drop database if exists ${name} with (force)`).catch(() => {}).finally(() => a.end());
    },
  });
  return db;
}

const MIGRATIONS = join(__dirname, "..", "supabase", "migrations");

const migrationFiles = () => readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();

/** An empty database (no shim, no migrations): native by default, PGlite with CLIMBOS_TEST_PG=pglite. */
export async function emptyDatabase(opts: { mode?: "single" | "pool" } = {}): Promise<PGlite> {
  return TEST_PG === "native" ? nativeDatabase({ from: "empty", mode: opts.mode }) : PGlite.create();
}

/** A database with every migration, or (`before`) only those that sort before that file name, for data-migration tests. */
export async function freshDatabase(opts: { before?: string } = {}): Promise<PGlite> {
  if (TEST_PG === "native" && !opts.before) return nativeDatabase();
  // pg_trgm is available on Supabase (in the extensions schema); the duplicate finder uses it.
  const db = TEST_PG === "native" ? await nativeDatabase({ from: "empty" }) : new PGlite({ extensions: { pg_trgm } });
  await db.exec(SUPABASE_SHIM);
  for (const file of migrationFiles().filter((f) => !opts.before || f < opts.before)) {
    await db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  }
  return db;
}

/** Applies the migrations from `from` (a file name) onwards: the rest of a `freshDatabase({ before })`. */
export async function applyMigrations(db: PGlite, from: string): Promise<void> {
  for (const file of migrationFiles().filter((f) => f >= from)) {
    await db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  }
}

export async function createUser(db: PGlite, email: string, name = email.split("@")[0]): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id",
    [email, JSON.stringify({ full_name: name })],
  );
  return rows[0]!.id;
}

type Role = "authenticated" | "anon" | "service_role";

/** Runs fn inside a transaction as a signed-in user (or anon / service role). */
export async function as<T>(
  db: PGlite,
  who: { userId?: string; role?: Role },
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${who.role ?? "authenticated"}`);
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [who.userId ?? ""]);
    return fn(tx);
  });
}

export type TeamRole = "owner" | "admin" | "member";

/**
 * Puts someone on the team with a team-wide role (20261201060000_team_roles):
 * everyone on the team sees every workspace; Owners and Admins approve and
 * manage, Members prepare and ask. Written as the database owner, so it skips
 * the "only the Owner hands over ownership" rule; the team still needs
 * exactly one Owner. The first person to create a workspace on an empty team
 * becomes Owner by themselves.
 */
export async function joinTeam(db: PGlite, userId: string, role: TeamRole = "member"): Promise<void> {
  await db.query(
    "insert into public.team_members (user_id, role) values ($1, $2) on conflict (user_id) do update set role = excluded.role",
    [userId, role],
  );
}
