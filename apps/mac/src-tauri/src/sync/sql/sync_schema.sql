-- The same as apps/mac/src/engine/sync/store.ts SYNC_SCHEMA (sync-sql.test.ts compares them).
  create schema if not exists climbos_sync;
  create table if not exists climbos_sync.state (
    id int primary key default 1 check (id = 1),
    device_id text not null,
    hlc_ms bigint not null default 0,
    hlc_counter int not null default 0,
    baseline_done boolean not null default false
  );
  create table if not exists climbos_sync.changes (
    seq bigserial primary key,
    hlc text not null,
    origin text not null,
    tbl text not null,
    pk jsonb not null,
    op text not null check (op in ('upsert', 'delete')),
    row jsonb,
    unique (origin, hlc)
  );
  create index if not exists changes_hlc on climbos_sync.changes (hlc);
  create table if not exists climbos_sync.versions (tbl text not null, pk jsonb not null, hlc text not null, primary key (tbl, pk));
  -- Highest HLC received from each origin: what to ask peers for next.
  create table if not exists climbos_sync.received (origin text primary key, hlc text not null);
  -- When each teammate's Mac last pulled from this one (per computer, not synced).
  create table if not exists climbos_sync.seen (device_id text primary key, at timestamptz not null default now());
  -- Changes from teammates that couldn't be applied here (shown as "Needs attention").
  create table if not exists climbos_sync.failed (origin text not null, hlc text not null, tbl text not null, pk jsonb not null, error text not null, at timestamptz not null default now(), primary key (origin, hlc));
  -- Highest HLC of this computer's own changes each peer has confirmed.
  create table if not exists climbos_sync.acks (peer text primary key, hlc text not null, at timestamptz not null default now());

  -- Synced team settings: the Macs in the team and which one sends.
  create schema if not exists climbos_team;
  create table if not exists climbos_team.devices (
    device_id text primary key,
    name text not null,
    is_sender boolean not null default false,
    added_at timestamptz not null default now()
  );
  -- Local compute (compute/controls.ts): each Mac's pause and caps, and what it can do.
  
  create table if not exists climbos_team.device_controls (
    -- A Mac's device id, or '*' for the team's defaults.
    device_id text primary key,
    paused boolean not null default false,
    -- Null: the team's default.
    cpu_share integer check (cpu_share between 5 and 100),
    hours_per_day numeric(4, 1) check (hours_per_day between 0 and 24),
    bandwidth_mb_per_day integer check (bandwidth_mb_per_day between 0 and 1000000),
    updated_by text,
    updated_at timestamptz not null default now()
  );
  -- What each Mac can do, as it last reported (only slow-changing facts; live idle state stays on the Mac).
  create table if not exists climbos_team.device_capabilities (
    device_id text primary key,
    report jsonb not null,
    report_hash text not null,
    updated_at timestamptz not null default now()
  );

  -- The model manager (models/manager.ts): each Mac's model versions and features, for Admins.
  
  create table if not exists climbos_team.device_models (
    device_id text primary key,
    report jsonb not null,
    report_hash text not null,
    updated_at timestamptz not null default now()
  );


  -- The counter part of the clock: a sequence, so stamping a change takes no row lock. (Until 1.5.00 every captured
  -- write locked the state row until its transaction ended: harmless on PGlite, which ran one statement at a time, but on
  -- native PostgreSQL a long job's transaction would hold back every other synced write, and two such transactions
  -- could deadlock.) The state row now only keeps the latest clock seen from other computers (observe_hlc).
  create sequence if not exists climbos_sync.hlc_seq;
  create or replace function climbos_sync.next_hlc() returns text
  language plpgsql as $$
  declare
    s climbos_sync.state;
    now_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
    n bigint := nextval('climbos_sync.hlc_seq');
  begin
    select * into s from climbos_sync.state where id = 1;
    return lpad(greatest(now_ms, s.hlc_ms)::text, 15, '0') || '-' || lpad((n % 1000000)::text, 6, '0') || '-' || s.device_id;
  end;
  $$;

  -- Keeps this computer's clock ahead of any change it has seen.
  create or replace function climbos_sync.observe_hlc(h text) returns void
  language sql as $$
    update climbos_sync.state set hlc_ms = greatest(hlc_ms, split_part(h, '-', 1)::bigint) where id = 1;
  $$;

  create or replace function climbos_sync.capture() returns trigger
  language plpgsql security definer set search_path = '' as $$
  declare
    r jsonb;
    k jsonb;
    h text;
    t text := tg_table_schema || '.' || tg_table_name;
  begin
    if tg_op = 'DELETE' then r := to_jsonb(old); else r := to_jsonb(new); end if;
    select jsonb_object_agg(c, r -> c) into k from unnest(tg_argv) as c;
    -- A changed primary key is a delete of the old row plus an insert of the new one.
    if tg_op = 'UPDATE' then
      declare ok jsonb;
      begin
        select jsonb_object_agg(c, to_jsonb(old) -> c) into ok from unnest(tg_argv) as c;
        if ok is distinct from k then
          h := climbos_sync.next_hlc();
          insert into climbos_sync.changes (hlc, origin, tbl, pk, op) select h, s.device_id, t, ok, 'delete' from climbos_sync.state s;
          insert into climbos_sync.versions values (t, ok, h) on conflict (tbl, pk) do update set hlc = excluded.hlc;
        end if;
      end;
    end if;
    h := climbos_sync.next_hlc();
    insert into climbos_sync.changes (hlc, origin, tbl, pk, op, row)
    select h, s.device_id, t, k, case when tg_op = 'DELETE' then 'delete' else 'upsert' end, case when tg_op = 'DELETE' then null else r end
    from climbos_sync.state s;
    insert into climbos_sync.versions values (t, k, h) on conflict (tbl, pk) do update set hlc = excluded.hlc;
    perform pg_notify('climbos_sync', '');
    return null;
  end;
  $$;
