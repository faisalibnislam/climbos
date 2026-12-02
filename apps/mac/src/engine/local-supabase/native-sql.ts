// SQL the native PostgreSQL setup runs as the cluster owner, shared by the test cluster (tests/pg-cluster.ts) and,
// as copies under src-tauri/src/sql/, by the Rust supervisor (src-tauri/src/postgres.rs); native-sql.test.ts keeps
// the copies the same. No Node APIs.

/**
 * The roles of plan section 2 beyond Supabase's three: the cluster owner (the bootstrap superuser, owns every object, runs
 * migrations) is made by initdb; climbos_app is what the app logs in as. It isn't a superuser and has no bypassrls; it
 * can become anon, authenticated or service_role (`set local role`, as PostgREST does), and it holds the owner's
 * privileges on the owner's objects without being able to become the owner (inherit true, set false), so the engine's
 * own queries reach every table as they did on PGlite while superuser powers (files, programs, ALTER SYSTEM) stay out of
 * reach. src-tauri/src/sql/app_role.sql is the same text (native-sql.test.ts compares them).
 */
export const APP_ROLE_SQL = `
  do $app$ begin
    if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin noinherit; end if;
    if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin noinherit; end if;
    if not exists (select from pg_roles where rolname = 'service_role') then create role service_role nologin noinherit bypassrls; end if;
    if not exists (select from pg_roles where rolname = 'climbos_app') then
      create role climbos_app login nosuperuser nocreatedb nocreaterole nobypassrls inherit;
    end if;
  end $app$;
  grant anon, authenticated, service_role to climbos_app with inherit false, set true;
  grant climbos_owner to climbos_app with inherit true, set false;
  -- Team sync applies teammates' changes with triggers and foreign key checks off (session_replication_role = replica,
  -- sync/store.ts and src-tauri/src/sync/store.rs); a superuser-only setting unless granted.
  grant set on parameter session_replication_role to climbos_app;
`;

/** climbOS's own local tables beside the migrations (the background window made them; src/window/db.ts). */
export const LOCAL_TABLES_SQL = `
  create schema if not exists climbos_local;
  create table if not exists climbos_local.migrations (name text primary key, applied_at timestamptz not null default now());
  create table if not exists climbos_local.settings (key text primary key, value text not null);
  create table if not exists climbos_local.outbox (
    id bigserial primary key, idempotency_key text not null unique, kind text not null, payload jsonb not null,
    created_at timestamptz not null default now(), attempts int not null default 0, rejected_reason text
  );
`;
