-- The same as apps/mac/src/engine/local-supabase/native-sql.ts LOCAL_TABLES_SQL (native-sql.test.ts compares them).
create schema if not exists climbos_local;
  create table if not exists climbos_local.migrations (name text primary key, applied_at timestamptz not null default now());
  create table if not exists climbos_local.settings (key text primary key, value text not null);
  create table if not exists climbos_local.outbox (
    id bigserial primary key, idempotency_key text not null unique, kind text not null, payload jsonb not null,
    created_at timestamptz not null default now(), attempts int not null default 0, rejected_reason text
  );
