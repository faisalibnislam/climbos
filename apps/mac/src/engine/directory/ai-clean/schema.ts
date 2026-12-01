// Tables of the Directory's AI clean-up (docs/mac-architecture-plan.md, stage 2, "AI clean-up").
//
// public.directory_clean_values: one row per distinct value the pass worked on
// (title, company name variant, industry text, place text), with the
// suggestion, who made it (cleaned_by: rule, e5, gliner, qwen), how sure, the
// model's pinned version, and what was decided (applied on its own, waiting
// for review, accepted, rejected, undone). Value-level facts with no personal
// data, so the table syncs to the team like any public table and a teammate's
// Mac reuses the work; place texts with a street or house number are never
// written here (they stay out of the cache). The original values are never
// changed: the merged records keep them, and searches read the suggestions
// through a join (overlay.ts), so undo is a status change.
//
// climbos_local.directory_clean_junk: junk and team-inbox patterns (a name, a
// team inbox's local part) with their decision. Person-level, so local to
// this Mac and never synced; the flags themselves are a Parquet file of
// person ids in the Directory folder.

export const AI_CLEAN_SETTING = "directory_ai_clean";

export const AI_CLEAN_SQL = `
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
`;
