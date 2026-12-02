//! Tables of the Directory's AI clean-up (ai-clean/schema.ts).
//!
//! What the machine works out for each distinct value is kept in Parquet files in the Directory folder (the crate's
//! aiclean::cache), not here. Postgres keeps only what people decide, which syncs to the team:
//!
//! public.directory_clean_values: one row per value someone decided on (accepted, rejected, undone), with the
//! suggestion they decided on, who and when. Same columns as before, so a teammate's Mac on an older climbOS still
//! syncs with this one; rows with a machine status that arrive from such a Mac (or were left by an older install) are
//! moved into the cache by the next clean-up job (moves.rs).
//!
//! public.directory_clean_scopes: one row per bulk decision (undo a field, a dataset's or a run's fixes; accept or
//! reject everything waiting above a confidence).
//!
//! climbos_local.directory_clean_junk: junk and team-inbox patterns with their decision. Person-level, so local to
//! this Mac and never synced; the flags themselves are a Parquet file of person ids in the Directory folder.

/// The platform setting holding the switches.
pub const AI_CLEAN_SETTING: &str = "directory_ai_clean";

/// The tables, run as the cluster owner every time the Directory opens.
pub const AI_CLEAN_SQL: &str = r#"
create schema if not exists climbos_local;

create table if not exists public.directory_clean_values (
  field text not null check (field in ('title', 'company', 'industry', 'place')),
  value_key text not null check (char_length(value_key) between 1 and 700),
  value text not null check (char_length(value) <= 700),
  suggestion jsonb check (suggestion is null or (jsonb_typeof(suggestion) = 'object' and octet_length(suggestion::text) <= 2000)),
  -- What the rules or a model needs besides the value: a place's three parts, a company name's group and the name it may be a
  -- variant of, two example company names. Never a person's name.
  context jsonb not null default '{}' check (jsonb_typeof(context) = 'object' and octet_length(context::text) <= 4000),
  cleaned_by text not null default 'none' check (cleaned_by in ('rule', 'e5', 'gliner', 'qwen', 'none')),
  confidence real not null default 0 check (confidence between 0 and 1),
  model text not null default '' check (char_length(model) <= 120),
  -- The rules' version and the models that were installed when it was worked out ("r1|e5:614241f|gl:6ddaeb9|qw:-").
  pipeline text not null default '' check (char_length(pipeline) <= 300),
  -- 1 rules done, 2 models done, 3 finished.
  stage smallint not null default 1 check (stage between 1 and 3),
  status text not null default 'none' check (status in ('auto', 'review', 'accepted', 'rejected', 'undone', 'none')),
  reason text check (char_length(reason) <= 300),
  rows_seen integer not null default 0,
  first_dataset uuid,
  run_id uuid,
  batch smallint not null default 0,
  decided_by uuid,
  decided_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (field, value_key)
);
create index if not exists directory_clean_values_review_idx on public.directory_clean_values (field, status, confidence desc);
create index if not exists directory_clean_values_stage_idx on public.directory_clean_values (field, stage, rows_seen desc) where stage < 3;
create index if not exists directory_clean_values_dataset_idx on public.directory_clean_values (first_dataset);
create index if not exists directory_clean_values_run_idx on public.directory_clean_values (run_id, batch);
alter table public.directory_clean_values enable row level security;

create table if not exists climbos_local.directory_clean_junk (
  reason text not null check (char_length(reason) <= 20),
  value_key text not null check (char_length(value_key) <= 400),
  rows_seen integer not null default 0,
  confidence real not null default 0,
  cleaned_by text not null default 'rule',
  status text not null default 'review' check (status in ('auto', 'review', 'accepted', 'rejected', 'undone', 'none')),
  -- GLiNER read the name as a person's (let go).
  person_score real,
  first_dataset uuid,
  run_id uuid,
  decided_by uuid,
  decided_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (reason, value_key)
);
create index if not exists directory_clean_junk_status_idx on climbos_local.directory_clean_junk (status, rows_seen desc);

create table if not exists public.directory_clean_scopes (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('undo', 'accept', 'reject')),
  field text check (field is null or field in ('title', 'company', 'industry', 'place')),
  dataset_id uuid,
  run_id uuid,
  batch smallint check (batch is null or batch between 1 and 3),
  min_confidence double precision check (min_confidence is null or min_confidence between 0 and 1),
  -- How many values it covered on the Mac where it was made (for the page; each Mac works out its own).
  matched integer not null default 0,
  decided_by uuid,
  decided_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.directory_clean_scopes enable row level security;
-- Team sync captures changes with a trigger it adds to every public table when climbOS starts; a table made after
-- that gets it here, so the first bulk decision syncs too.
do $$ begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'climbos_sync' and p.proname = 'capture')
     and not exists (select 1 from pg_trigger where tgname = 'climbos_sync_capture' and tgrelid = 'public.directory_clean_scopes'::regclass) then
    create trigger climbos_sync_capture after insert or update or delete on public.directory_clean_scopes for each row execute function climbos_sync.capture('id');
  end if;
end $$;
"#;

/// The engine's queries run as service_role here (pg.rs); in the TypeScript engine they ran as PGlite's superuser.
pub const AI_CLEAN_GRANTS_SQL: &str = "
grant usage on schema climbos_local to service_role;
grant select, insert, update, delete on climbos_local.directory_clean_junk to service_role;
grant select, insert, update, delete on public.directory_clean_values, public.directory_clean_scopes to service_role;
";
