-- Admin › Data (docs/Plan.md 10.20): the team-wide records behind data
-- management in the Mac app. The files themselves (each dataset's source
-- rows, the trash, backups and exports) stay on the Mac that holds the
-- directory; these tables sync to every teammate like any other table.
--
-- No policies and no functions for signed-in people: the Mac app's engine
-- reads and writes them with the service role after its own permission check
-- (apps/mac/src/engine/data/permissions.ts), and audits each action with
-- public.write_platform_audit().

-- One row per import of a dataset: the first import, each re-import (a new
-- version of the same dataset), re-cleaning and restores.
create table public.data_import_runs (
  id uuid primary key default gen_random_uuid(),
  -- No foreign key: the history outlives a deleted dataset (and a restore brings it back with the same id).
  dataset_id uuid not null,
  version integer not null default 1 check (version >= 1),
  kind text not null default 'import' check (kind in ('import', 'reimport', 'reclean', 'restore', 'refresh')),
  job_id uuid,
  format text check (char_length(format) <= 40),
  file_name text check (char_length(file_name) <= 300),
  file_path text check (char_length(file_path) <= 4096),
  file_bytes bigint check (file_bytes >= 0),
  file_mtime timestamptz,
  -- sha256 of size + modified time + the first and last 1 MB (a database: of its rows).
  fingerprint text check (char_length(fingerprint) <= 100),
  rows_total bigint not null default 0 check (rows_total >= 0),
  -- read, added, updated, duplicate, rejected, blocked, suppressed, removed, unchanged
  counts jsonb not null default '{}' check (jsonb_typeof(counts) = 'object' and octet_length(counts::text) <= 4000),
  -- Clean-up rule counts, once the clean-up rules exist (Plan 10.20 step 4).
  cleanup jsonb not null default '{}' check (jsonb_typeof(cleanup) = 'object' and octet_length(cleanup::text) <= 8000),
  status text not null default 'done' check (status in ('running', 'done', 'failed', 'unchanged')),
  error text check (char_length(error) <= 1000),
  imported_by uuid references auth.users (id) on delete set null,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now()
);
create index data_import_runs_dataset_idx on public.data_import_runs (dataset_id, version desc);
create index data_import_runs_imported_by_idx on public.data_import_runs (imported_by);

-- Notes and the refresh schedule of a dataset (a database connection's refresh runs on the sending Mac).
create table public.data_dataset_meta (
  dataset_id uuid primary key references public.directory_datasets (id) on delete cascade,
  notes text check (char_length(notes) <= 4000),
  refresh_schedule text check (refresh_schedule in ('daily', 'weekly', 'monthly')),
  refresh_last_at timestamptz,
  refresh_last_ok boolean,
  refresh_last_result text check (char_length(refresh_last_result) <= 1000),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
create index data_dataset_meta_updated_by_idx on public.data_dataset_meta (updated_by);

-- The licence each source's data is held under (directory_datasets.source),
-- with an end date: a reminder 14 days before, and optionally removal of
-- every dataset from that source when it ends.
create table public.data_licences (
  source text primary key check (char_length(source) between 1 and 2000),
  licence text check (char_length(licence) <= 2000),
  ends_on date,
  remove_on_expiry boolean not null default false,
  reminded_at timestamptz,
  expired_at timestamptz,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
create index data_licences_updated_by_idx on public.data_licences (updated_by);

-- Erasure requests and the proof of what was removed from each layer
-- (directory files, database copies, source rows, trash, backups, rejects).
-- The address is kept only as its hash and a masked form.
create table public.data_erasure_requests (
  id uuid primary key default gen_random_uuid(),
  email_hash text not null check (email_hash ~ '^sha256:[0-9a-f]{64}$'),
  email_masked text check (char_length(email_masked) <= 320),
  requested_by text check (char_length(requested_by) <= 300),
  requested_at timestamptz,
  note text check (char_length(note) <= 2000),
  removed jsonb not null default '{}' check (jsonb_typeof(removed) = 'object' and octet_length(removed::text) <= 4000),
  handled_by uuid references auth.users (id) on delete set null,
  handled_at timestamptz not null default now()
);
create index data_erasure_requests_handled_idx on public.data_erasure_requests (handled_at desc);
create index data_erasure_requests_handled_by_idx on public.data_erasure_requests (handled_by);

alter table public.data_import_runs enable row level security;
alter table public.data_dataset_meta enable row level security;
alter table public.data_licences enable row level security;
alter table public.data_erasure_requests enable row level security;

revoke all on public.data_import_runs, public.data_dataset_meta, public.data_licences, public.data_erasure_requests from anon, authenticated;
grant all on public.data_import_runs, public.data_dataset_meta, public.data_licences, public.data_erasure_requests to service_role;

-- Retention and backup settings (Admin › Data › Privacy and Backups).
insert into public.platform_settings (key, value) values
  ('data_rejects_keep_days', '90'),
  ('data_job_logs_keep_days', '90'),
  ('data_backups_keep', '7'),
  ('data_backups_nightly', 'true')
on conflict (key) do nothing;
