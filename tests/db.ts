// A throwaway Postgres (PGlite, in memory) with the pieces of Supabase our
// migrations rely on: the anon, authenticated and service_role roles, the
// auth.users table and auth.uid(). Lets the row-level security tests run
// without Docker or a network.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

const SUPABASE_SHIM = `
  create role anon nologin noinherit;
  create role authenticated nologin noinherit;
  create role service_role nologin noinherit bypassrls;
  create schema auth;
  -- Supabase keeps extensions (pg_trgm) here.
  create schema extensions;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text,
    email_confirmed_at timestamptz default now(),
    raw_user_meta_data jsonb not null default '{}'
  );
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  -- The parts of Supabase Storage the migrations touch: buckets, and objects with RLS on.
  create schema storage;
  create table storage.buckets (
    id text primary key,
    name text not null,
    public boolean default false,
    file_size_limit bigint,
    allowed_mime_types text[]
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text references storage.buckets (id),
    name text not null,
    owner uuid,
    metadata jsonb,
    unique (bucket_id, name)
  );
  alter table storage.objects enable row level security;
  grant usage on schema storage to anon, authenticated, service_role;
  grant all on storage.objects, storage.buckets to anon, authenticated, service_role;
  -- Supabase's default privileges: everything new in public is granted to anon,
  -- authenticated and service_role unless a migration revokes it.
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`;

const MIGRATIONS = join(__dirname, "..", "supabase", "migrations");

export async function freshDatabase(): Promise<PGlite> {
  // pg_trgm is available on Supabase (in the extensions schema); the duplicate finder uses it.
  const db = new PGlite({ extensions: { pg_trgm } });
  await db.exec(SUPABASE_SHIM);
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  }
  return db;
}

export async function createUser(db: PGlite, email: string, name = email.split("@")[0]): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id",
    [email, JSON.stringify({ full_name: name })],
  );
  return rows[0].id;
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
