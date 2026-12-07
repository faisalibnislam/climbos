-- Per-field merge, conflicts and a pruned change log (G44, G45; 1.5.10). Runs after sync_schema.sql, which stays the
-- same text as the TypeScript's (sync-sql.test.ts). Everything here is additive: a Mac on 1.5.09 or earlier reads the
-- same changes (it ignores `cols` and `prev`) and applies whole rows as before.

-- Which columns an update changed (null: the whole row, as before), and the row's version before it (null: unknown).
alter table climbos_sync.changes add column if not exists cols text[];
alter table climbos_sync.changes add column if not exists prev text;
create index if not exists changes_key on climbos_sync.changes (tbl, pk, hlc);
alter table climbos_sync.state add column if not exists cloud_seq bigint not null default 0;

-- Per-column clocks of a row since its last whole-row write: `base` is that write's HLC, `clocks` maps each column
-- changed on its own since then to the HLC that changed it. No row here: every column's clock is versions.hlc.
create table if not exists climbos_sync.fields (tbl text not null, pk jsonb not null, base text not null, clocks jsonb not null default '{}', primary key (tbl, pk));

-- Edits that lost to a teammate's edit of the same field made at the same time (shown in the sync center, one per
-- field; per Mac, not synced). `lost` is the value that isn't in the record now.
create table if not exists climbos_sync.conflicts (
  id bigserial primary key,
  tbl text not null,
  pk jsonb not null,
  col text not null,
  kept jsonb,
  lost jsonb,
  kept_hlc text not null,
  lost_hlc text not null,
  -- 'theirs': a teammate's edit replaced one made here; 'mine': this Mac's newer value stayed and theirs didn't apply.
  side text not null check (side in ('theirs', 'mine')),
  at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (tbl, pk, col)
);

-- Changes taken out of the log here, to take out of the relay's copy too once the change that replaced them is there.
create table if not exists climbos_sync.pruned (origin text not null, hlc text not null, by_seq bigint not null, at timestamptz not null default now(), primary key (origin, hlc));

-- Records an erasure touched: their old versions are dropped from the log (here and on the relay) at the next prune.
create table if not exists climbos_sync.scrub (tbl text not null, pk jsonb not null, at timestamptz not null default now(), primary key (tbl, pk));

create or replace function climbos_sync.capture() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb;
  o jsonb;
  k jsonb;
  ok jsonb;
  h text;
  pv text;
  ch text[];
  t text := tg_table_schema || '.' || tg_table_name;
begin
  if tg_op = 'DELETE' then r := to_jsonb(old); else r := to_jsonb(new); end if;
  select jsonb_object_agg(c, r -> c) into k from unnest(tg_argv) as c;
  if tg_op = 'UPDATE' then
    o := to_jsonb(old);
    -- A changed primary key is a delete of the old row plus an insert of the new one.
    select jsonb_object_agg(c, o -> c) into ok from unnest(tg_argv) as c;
    if ok is distinct from k then
      h := climbos_sync.next_hlc();
      insert into climbos_sync.changes (hlc, origin, tbl, pk, op) select h, s.device_id, t, ok, 'delete' from climbos_sync.state s;
      insert into climbos_sync.versions values (t, ok, h) on conflict (tbl, pk) do update set hlc = excluded.hlc;
      delete from climbos_sync.fields f where f.tbl = t and f.pk = ok;
      o := null;
    end if;
  end if;
  select v.hlc into pv from climbos_sync.versions v where v.tbl = t and v.pk = k;
  if o is not null then
    select coalesce(array_agg(n.key order by n.key), '{}') into ch from jsonb_each(r) n where n.value is distinct from o -> n.key;
  end if;
  h := climbos_sync.next_hlc();
  insert into climbos_sync.changes (hlc, origin, tbl, pk, op, row, cols, prev)
  select h, s.device_id, t, k, case when tg_op = 'DELETE' then 'delete' else 'upsert' end, case when tg_op = 'DELETE' then null else r end, ch, pv
  from climbos_sync.state s;
  insert into climbos_sync.versions values (t, k, h) on conflict (tbl, pk) do update set hlc = excluded.hlc;
  if ch is null then
    delete from climbos_sync.fields f where f.tbl = t and f.pk = k;
  else
    -- An update that changed nothing still moves the row's version, but no column's clock.
    insert into climbos_sync.fields (tbl, pk, base, clocks)
    values (t, k, coalesce(pv, h), coalesce((select jsonb_object_agg(c, h) from unnest(ch) c), '{}'))
    on conflict (tbl, pk) do update set clocks = climbos_sync.fields.clocks || excluded.clocks;
  end if;
  -- An erasure (erase_contact sets climbos.erasing for its transaction): old versions of this record leave the log.
  if coalesce(current_setting('climbos.erasing', true), '') = 'on' then
    insert into climbos_sync.scrub (tbl, pk) values (t, k) on conflict do nothing;
  end if;
  perform pg_notify('climbos_sync', '');
  return null;
end;
$$;

-- The team's devices (G6, the cloud sending device): what each one is ('mac', or 'cloud' for the headless engine on
-- Fly.io) and since when it holds the sending lease (null: it doesn't), written by the device itself when that changes.
-- Synced like the rest of the row; Macs on 1.5.10 or earlier ignore both columns.
alter table climbos_team.devices add column if not exists kind text not null default 'mac';
alter table climbos_team.devices add column if not exists sending_since timestamptz;
