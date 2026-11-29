-- climbOS Directory: a shared, staff-managed database of business people
-- (name, email, company, title, phone, LinkedIn, location) that customers
-- search and copy into their own leads.
--
--  1. Staff upload CSV datasets in the admin console. The browser sends the
--     file straight to the private Storage bucket 'directory-imports' (staff
--     only); a 'directory_import' worker job streams it in chunks through
--     directory_import_rows(), which normalises, de-duplicates by email (fields
--     merge, every dataset a person came from is kept in dataset_ids), skips
--     addresses on the platform suppression list and marks region_blocked.
--  2. Region rule: people in the EU, the EEA, the UK or Switzerland (and their
--     territories) are never shown or revealed. directory_region_blocked()
--     decides from every signal a record has: the country, the phone's
--     dialling code, and the email's and company website's country domains.
--     Any one is enough, and once blocked a person stays blocked when other
--     datasets are merged in. A check constraint makes it impossible to store
--     a person whose own fields say blocked without the flag.
--  3. Customers never read the tables. directory_search(),
--     directory_company_matches() and directory_add_to_leads() are SECURITY
--     DEFINER and leave out blocked people, invalid emails, the platform
--     suppression list and the workspace's own suppression list (including
--     erased people kept as a hash). Members search; owners and editors add.
--     Every person added is a directory_reveals row (the audit trail).
--  4. Platform settings: directory_enabled (default true) hides the customer
--     tab when false; directory_monthly_reveal_cap (default null, unlimited)
--     limits how many people a workspace may add each month.
--  5. Staff tools: erase a person everywhere in the directory (and suppress
--     the address platform-wide), delete a dataset, and 'directory_enrich'
--     worker jobs (email checks, LinkedIn lookups within a budget).
--
-- Jobs are directory_jobs rows, not job_requests: they belong to no workspace
-- and only staff follow them. They run on Graphile Worker's 'directory' queue,
-- one at a time.

-- ---------------------------------------------------------------------------
-- pg_trgm, for "company contains" searches (Supabase keeps extensions in the
-- extensions schema). Without it the search still works, only slower.
-- ---------------------------------------------------------------------------

create schema if not exists extensions;
do $$
begin
  if exists (select 1 from pg_catalog.pg_available_extensions where name = 'pg_trgm') then
    create extension if not exists pg_trgm with schema extensions;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Region rules
-- ---------------------------------------------------------------------------

-- The same lists as packages/leads/src/directory.ts (tests/directory.test.ts checks they agree).
create function public.directory_country_blocked(country text)
returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(upper(btrim(country)) = any (array[
    'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU',
    'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
    'IS', 'LI', 'NO', 'GB', 'CH',
    'AX', 'GF', 'GP', 'MQ', 'RE', 'YT', 'MF', 'GI', 'GG', 'JE', 'IM', 'SJ', 'FO', 'GL',
    'UK', 'EL', 'EU']), false)
$$;

create function public.directory_tld_blocked(domain text)
returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(lower(substring(domain from '\.([a-z0-9-]+)$')) = any (array[
    'at', 'be', 'bg', 'hr', 'cy', 'cz', 'dk', 'ee', 'fi', 'fr', 'de', 'gr', 'hu', 'ie', 'it', 'lv', 'lt', 'lu',
    'mt', 'nl', 'pl', 'pt', 'ro', 'sk', 'si', 'es', 'se', 'is', 'li', 'no', 'gb', 'ch',
    'ax', 'gf', 'gp', 'mq', 're', 'yt', 'mf', 'gi', 'gg', 'je', 'im', 'sj', 'fo', 'gl', 'uk', 'eu',
    'cat', 'scot', 'wales', 'cymru', 'london', 'berlin', 'paris', 'amsterdam', 'bayern', 'hamburg', 'koeln', 'cologne',
    'wien', 'swiss', 'brussels', 'barcelona', 'madrid', 'irish', 'frl', 'gal', 'eus', 'bzh', 'vlaanderen', 'gent',
    'nrw', 'saarland', 'tirol', 'zuerich', 'alsace', 'corsica', 'helsinki', 'stockholm', 'ruhr']), false)
$$;

-- Any one signal is enough: the country, a "+..." phone's dialling code, or the
-- country domain of the email or the company's website.
create function public.directory_region_blocked(country text, phone text, email_domain text, company_domain text)
returns boolean
language sql immutable set search_path = ''
as $$
  select public.directory_country_blocked(country)
    or coalesce(phone ~ '^\+(3[0-469]|4[013-9]|262|29[89]|35[0-46-9]|37[0-2]|38[56]|42[013]|59[046])', false)
    or public.directory_tld_blocked(email_domain)
    or public.directory_tld_blocked(company_domain)
$$;

-- "jane@acme.com" -> "j•••@acme.com".
create function public.directory_mask_email(email text)
returns text
language sql immutable set search_path = ''
as $$
  select case when email is null or position('@' in email) < 2 then null
    else left(email, 1) || '•••@' || split_part(email, '@', 2) end
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.directory_datasets (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 120),
  -- Where the data came from, and the licence or terms it was collected under.
  source text check (char_length(source) <= 2000),
  licence text check (char_length(licence) <= 2000),
  filename text check (char_length(filename) <= 200),
  -- The uploaded file in the 'directory-imports' bucket; null once imported (the worker removes it).
  file_path text unique check (file_path ~ '^datasets/[0-9a-f-]{36}/[A-Za-z0-9][A-Za-z0-9._-]{0,150}$'),
  file_bytes bigint check (file_bytes between 0 and 262144000),
  headers jsonb not null default '[]' check (jsonb_typeof(headers) = 'array' and octet_length(headers::text) <= 20000),
  -- column index -> field (see packages/leads/src/directory.ts); other columns are kept in extra.
  mapping jsonb not null default '{}' check (jsonb_typeof(mapping) = 'object' and octet_length(mapping::text) <= 20000),
  -- false: people in blocked regions are counted but not stored at all.
  keep_blocked boolean not null default true,
  status text not null default 'uploading' check (status in ('uploading', 'importing', 'ready', 'failed')),
  rows_read integer not null default 0 check (rows_read >= 0),
  rows_imported integer not null default 0 check (rows_imported >= 0),
  rows_merged integer not null default 0 check (rows_merged >= 0),
  rows_blocked integer not null default 0 check (rows_blocked >= 0),
  rows_invalid integer not null default 0 check (rows_invalid >= 0),
  rows_suppressed integer not null default 0 check (rows_suppressed >= 0),
  error text check (char_length(error) <= 1000),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  imported_at timestamptz,
  updated_at timestamptz not null default now()
);

create table public.directory_people (
  id bigint generated always as identity primary key,
  email text check (email = lower(email) and position('@' in email) > 1 and char_length(email) <= 254),
  email_domain text check (email_domain = lower(email_domain)),
  full_name text check (char_length(full_name) <= 160),
  first_name text check (char_length(first_name) <= 80),
  last_name text check (char_length(last_name) <= 80),
  title text check (char_length(title) <= 200),
  company_name text check (char_length(company_name) <= 200),
  company_domain text check (company_domain ~ '^[a-z0-9.-]+\.[a-z]{2,}$'),
  website text check (char_length(website) <= 300),
  -- Digits, with a leading + when the country code is known.
  phone text check (phone ~ '^\+?[0-9]{6,15}$'),
  linkedin_url text check (linkedin_url ~ '^https://www\.linkedin\.com/in/[^/?#[:space:]]{2,100}$'),
  city text check (char_length(city) <= 100),
  state text check (char_length(state) <= 100),
  country text check (country ~ '^[A-Z]{2}$'),
  region_blocked boolean not null default false,
  email_status text not null default 'unverified' check (email_status in ('unverified', 'valid', 'risky', 'invalid')),
  enriched_at timestamptz,
  enrichment jsonb not null default '{}' check (jsonb_typeof(enrichment) = 'object' and octet_length(enrichment::text) <= 4000),
  extra jsonb not null default '{}' check (jsonb_typeof(extra) = 'object' and octet_length(extra::text) <= 4000),
  -- Every dataset this person was found in (provenance); the first is where they came from.
  dataset_ids uuid[] not null check (cardinality(dataset_ids) between 1 and 100),
  search tsvector generated always as (
    to_tsvector('simple'::regconfig, coalesce(full_name, '') || ' ' || coalesce(title, '') || ' ' || coalesce(company_name, ''))
  ) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint directory_people_key_check check (email is not null or linkedin_url is not null),
  constraint directory_people_blocked_check
    check (region_blocked or not public.directory_region_blocked(country, phone, email_domain, company_domain))
);
-- One person per email; people without one are told apart by their LinkedIn profile.
create unique index directory_people_email_key on public.directory_people (email) where email is not null;
create unique index directory_people_linkedin_key on public.directory_people (linkedin_url) where email is null and linkedin_url is not null;
create index directory_people_search_idx on public.directory_people using gin (search);
-- Customer lookups only ever see people outside the blocked regions. The company
-- domain falls back to the email's (business addresses), so it is the only domain index.
create index directory_people_company_domain_idx on public.directory_people (company_domain) where not region_blocked;
create index directory_people_country_idx on public.directory_people (country) where not region_blocked;
-- Enrichment works through people not checked yet.
create index directory_people_unenriched_idx on public.directory_people (id) where enriched_at is null and email is not null and not region_blocked;
do $$
begin
  if exists (select 1 from pg_catalog.pg_extension where extname = 'pg_trgm') then
    execute format('create index directory_people_company_trgm_idx on public.directory_people using gin (company_name %I.gin_trgm_ops) where not region_blocked',
      (select n.nspname from pg_catalog.pg_extension e join pg_catalog.pg_namespace n on n.oid = e.extnamespace where e.extname = 'pg_trgm'));
  end if;
end;
$$;

-- Who added which person to which workspace's leads, and when.
create table public.directory_reveals (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  person_id bigint references public.directory_people (id) on delete set null,
  user_id uuid references auth.users (id) on delete set null,
  contact_id uuid references public.contacts (id) on delete set null,
  revealed_at timestamptz not null default now()
);
create index directory_reveals_workspace_idx on public.directory_reveals (workspace_id, revealed_at desc);
create index directory_reveals_person_idx on public.directory_reveals (person_id);
create index directory_reveals_contact_idx on public.directory_reveals (contact_id);
create index directory_reveals_user_idx on public.directory_reveals (user_id);

-- Staff background work. progress is updated as the job goes and copied to result at the end.
--   directory_import: dataset_id; reads the dataset's file and mapping.
--   directory_enrich: payload { max_people, linkedin_budget, recheck }; dataset_id null = the whole directory.
create table public.directory_jobs (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('directory_import', 'directory_enrich')),
  dataset_id uuid references public.directory_datasets (id) on delete cascade,
  payload jsonb not null default '{}' check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 4000),
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  progress jsonb not null default '{}' check (jsonb_typeof(progress) = 'object'),
  result jsonb,
  error text check (char_length(error) <= 1000),
  attempts integer not null default 0,
  requested_by uuid references auth.users (id) on delete set null,
  enqueued_at timestamptz,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint directory_jobs_import_check check (kind <> 'directory_import' or dataset_id is not null)
);
create index directory_jobs_created_idx on public.directory_jobs (created_at desc);
create index directory_jobs_dataset_idx on public.directory_jobs (dataset_id);
create index directory_jobs_requested_by_idx on public.directory_jobs (requested_by);
create index directory_jobs_pending_idx on public.directory_jobs (created_at) where status = 'queued' and enqueued_at is null;
-- One import per dataset and one enrichment at a time.
create unique index directory_jobs_one_import on public.directory_jobs (dataset_id)
  where kind = 'directory_import' and status in ('queued', 'running');
create unique index directory_jobs_one_enrich on public.directory_jobs (kind)
  where kind = 'directory_enrich' and status in ('queued', 'running');
create index directory_datasets_created_by_idx on public.directory_datasets (created_by);

alter table public.directory_datasets enable row level security;
alter table public.directory_people enable row level security;
alter table public.directory_reveals enable row level security;
alter table public.directory_jobs enable row level security;
-- No policies: staff use the admin_directory_* functions, customers the
-- directory_* functions, the worker the service role.

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------

insert into public.platform_settings (key, value) values
  ('directory_enabled', 'true'::jsonb),
  -- People a workspace may add from the directory each calendar month; null = no limit.
  ('directory_monthly_reveal_cap', 'null'::jsonb)
on conflict (key) do nothing;

-- On unless the setting is exactly false. Any signed-in person may ask (the Leads tabs do).
create function public.directory_enabled()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select s.value <> 'false'::jsonb from public.platform_settings s where s.key = 'directory_enabled'), true)
$$;

-- The monthly cap per workspace, or null for none (anything but a whole number from 0 means none).
create function public.directory_monthly_cap()
returns integer
language sql stable security definer set search_path = ''
as $$
  select case when jsonb_typeof(s.value) = 'number' and (s.value #>> '{}')::numeric >= 0
    and (s.value #>> '{}')::numeric <= 100000000 then floor((s.value #>> '{}')::numeric)::integer end
  from public.platform_settings s where s.key = 'directory_monthly_reveal_cap'
$$;

-- ---------------------------------------------------------------------------
-- Storage: the uploads bucket, staff only
-- ---------------------------------------------------------------------------

-- 250 MB per file. The project's global upload limit (Storage settings) must be
-- at least this; on Supabase's Free plan it is capped at 50 MB.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('directory-imports', 'directory-imports', false, 262144000,
  array['text/csv', 'text/plain', 'text/tab-separated-values', 'application/vnd.ms-excel', 'application/csv'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Staff may touch an object only at a dataset's own path; new files only while the dataset waits for its upload.
create function public.directory_file_allowed(object_name text, for_upload boolean default false)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.is_platform_admin() and exists (
    select 1 from public.directory_datasets d
    where d.file_path = object_name and (not for_upload or d.status = 'uploading'))
$$;

create policy directory_imports_select on storage.objects for select to authenticated
  using (bucket_id = 'directory-imports' and public.directory_file_allowed(name));
create policy directory_imports_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'directory-imports' and public.directory_file_allowed(name, true));
create policy directory_imports_update on storage.objects for update to authenticated
  using (bucket_id = 'directory-imports' and public.directory_file_allowed(name, true))
  with check (bucket_id = 'directory-imports' and public.directory_file_allowed(name, true));
create policy directory_imports_delete on storage.objects for delete to authenticated
  using (bucket_id = 'directory-imports' and public.is_platform_admin());

-- ---------------------------------------------------------------------------
-- Import (the worker, as the service role)
-- ---------------------------------------------------------------------------

-- Adds one chunk of normalised rows (packages/leads/src/directory.ts
-- normaliseDirectoryRow) to the directory. Everything is checked again here.
-- People already in the directory (same email; same LinkedIn profile when
-- neither has an email) are merged: what is stored wins, the new row fills the
-- gaps, and the dataset is added to dataset_ids. Returns
-- { inserted, merged, blocked, invalid, suppressed }; blocked rows are also
-- counted as inserted or merged when they are kept.
create function public.directory_import_rows(dataset_in uuid, rows_in jsonb, keep_blocked_in boolean default true)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_total integer;
  v_invalid integer;
  v_suppressed integer;
  v_usable integer;
  v_unique integer;
  v_blocked integer;
  v_inserted integer := 0;
  v_updated integer := 0;
  v_n integer;
  v_keep boolean := coalesce(keep_blocked_in, true);
begin
  if dataset_in is null or not exists (select 1 from public.directory_datasets d where d.id = dataset_in) then
    raise exception 'This dataset was deleted.' using errcode = 'P0002';
  end if;
  if rows_in is null or jsonb_typeof(rows_in) <> 'array' or jsonb_array_length(rows_in) > 5000 then
    raise exception 'Send at most 5,000 rows at a time.' using errcode = '22023';
  end if;

  create temporary table if not exists directory_import_chunk (
    ord bigint, email text, email_domain text, full_name text, first_name text, last_name text, title text,
    company_name text, company_domain text, website text, phone text, linkedin_url text, city text, state text,
    country text, extra jsonb, blocked boolean, invalid boolean, suppressed boolean
  ) on commit drop;
  truncate pg_temp.directory_import_chunk;

  insert into pg_temp.directory_import_chunk
  with raw as (
    select e.ord,
      case when lower(btrim(e.v ->> 'email')) ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]{1,64}@[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.([a-z]{2,24}|xn--[a-z0-9-]+)$'
        and char_length(btrim(e.v ->> 'email')) <= 254 then lower(btrim(e.v ->> 'email')) end as email,
      case when e.v ->> 'linkedin_url' ~ '^https://www\.linkedin\.com/in/[^/?#[:space:]]{2,100}$' then e.v ->> 'linkedin_url' end as linkedin_url,
      left(nullif(btrim(e.v ->> 'full_name'), ''), 160) as full_name,
      left(nullif(btrim(e.v ->> 'first_name'), ''), 80) as first_name,
      left(nullif(btrim(e.v ->> 'last_name'), ''), 80) as last_name,
      left(nullif(btrim(e.v ->> 'title'), ''), 200) as title,
      left(nullif(btrim(e.v ->> 'company_name'), ''), 200) as company_name,
      case when lower(btrim(e.v ->> 'company_domain')) ~ '^[a-z0-9.-]+\.[a-z]{2,}$' then lower(btrim(e.v ->> 'company_domain')) end as company_domain,
      case when e.v ->> 'website' ~* '^https?://[^[:space:]]+$' then left(e.v ->> 'website', 300) end as website,
      case when e.v ->> 'phone' ~ '^\+?[0-9]{6,15}$' then e.v ->> 'phone' end as phone,
      left(nullif(btrim(e.v ->> 'city'), ''), 100) as city,
      left(nullif(btrim(e.v ->> 'state'), ''), 100) as state,
      case when upper(btrim(e.v ->> 'country')) ~ '^[A-Z]{2}$' then upper(btrim(e.v ->> 'country')) end as country,
      case when jsonb_typeof(e.v -> 'extra') = 'object' and octet_length((e.v -> 'extra')::text) <= 4000 then e.v -> 'extra' else '{}'::jsonb end as extra,
      coalesce((e.v -> 'region_blocked') = 'true'::jsonb, false) as said_blocked
    from jsonb_array_elements(rows_in) with ordinality as e(v, ord)
    where jsonb_typeof(e.v) = 'object'
  ),
  shaped as (
    select r.*,
      case when r.email is not null then split_part(r.email, '@', 2) end as email_domain_c,
      coalesce(r.company_domain,
        case when r.email is not null and not public.is_free_mail(r.email) then split_part(r.email, '@', 2) end) as company_domain_c
    from raw r
  )
  select s.ord, s.email, s.email_domain_c, s.full_name, s.first_name, s.last_name, s.title, s.company_name, s.company_domain_c,
    s.website, s.phone, s.linkedin_url, s.city, s.state,
    case when s.country in ('UK') then 'GB' when s.country in ('EL') then 'GR' when s.country = 'EU' then null else s.country end,
    s.extra,
    s.said_blocked or public.directory_region_blocked(s.country, s.phone, s.email_domain_c, s.company_domain_c),
    s.email is null and s.linkedin_url is null,
    s.email is not null and exists (
      select 1 from public.outreach_platform_suppressions x where x.value in (s.email, s.email_domain_c))
  from shaped s;

  select count(*), count(*) filter (where c.invalid), count(*) filter (where not c.invalid and c.suppressed)
  into v_total, v_invalid, v_suppressed
  from pg_temp.directory_import_chunk c;

  -- The same person twice in one chunk: the first row is kept (the worker already merged them).
  delete from pg_temp.directory_import_chunk c where c.invalid or c.suppressed;
  get diagnostics v_usable = row_count;
  v_usable := v_total - v_usable;
  delete from pg_temp.directory_import_chunk c
  using pg_temp.directory_import_chunk d
  where d.ord < c.ord
    and ((c.email is not null and d.email = c.email) or (c.email is null and d.email is null and d.linkedin_url = c.linkedin_url));
  select count(*), count(*) filter (where c.blocked) into v_unique, v_blocked from pg_temp.directory_import_chunk c;

  if not v_keep then
    -- Not stored, but someone already in the directory whom another source places in a blocked region becomes blocked.
    update public.directory_people p set region_blocked = true, updated_at = now()
    from pg_temp.directory_import_chunk c
    where c.blocked and not p.region_blocked
      and ((c.email is not null and p.email = c.email) or (c.email is null and p.email is null and p.linkedin_url = c.linkedin_url));
    delete from pg_temp.directory_import_chunk c where c.blocked;
  end if;

  with up as (
    insert into public.directory_people as p (
      email, email_domain, full_name, first_name, last_name, title, company_name, company_domain, website, phone,
      linkedin_url, city, state, country, region_blocked, extra, dataset_ids)
    select c.email, c.email_domain, c.full_name, c.first_name, c.last_name, c.title, c.company_name, c.company_domain,
      c.website, c.phone, c.linkedin_url, c.city, c.state, c.country, c.blocked, c.extra, array[dataset_in]
    from pg_temp.directory_import_chunk c
    where c.email is not null
    order by c.ord
    on conflict (email) where email is not null do update set
      full_name = coalesce(p.full_name, excluded.full_name),
      first_name = coalesce(p.first_name, excluded.first_name),
      last_name = coalesce(p.last_name, excluded.last_name),
      title = coalesce(p.title, excluded.title),
      company_name = coalesce(p.company_name, excluded.company_name),
      company_domain = coalesce(p.company_domain, excluded.company_domain),
      website = coalesce(p.website, excluded.website),
      phone = coalesce(p.phone, excluded.phone),
      linkedin_url = coalesce(p.linkedin_url, excluded.linkedin_url),
      city = coalesce(p.city, excluded.city),
      state = coalesce(p.state, excluded.state),
      country = coalesce(p.country, excluded.country),
      region_blocked = p.region_blocked or excluded.region_blocked,
      extra = case when octet_length((excluded.extra || p.extra)::text) <= 4000 then excluded.extra || p.extra else p.extra end,
      dataset_ids = case when dataset_in = any (p.dataset_ids) or cardinality(p.dataset_ids) >= 100 then p.dataset_ids
        else p.dataset_ids || dataset_in end,
      updated_at = now()
    returning (p.xmax = 0) as inserted
  )
  select count(*) filter (where up.inserted), count(*) filter (where not up.inserted) into v_inserted, v_updated from up;

  with up as (
    insert into public.directory_people as p (
      email, email_domain, full_name, first_name, last_name, title, company_name, company_domain, website, phone,
      linkedin_url, city, state, country, region_blocked, extra, dataset_ids)
    select null, null, c.full_name, c.first_name, c.last_name, c.title, c.company_name, c.company_domain,
      c.website, c.phone, c.linkedin_url, c.city, c.state, c.country, c.blocked, c.extra, array[dataset_in]
    from pg_temp.directory_import_chunk c
    where c.email is null
    order by c.ord
    on conflict (linkedin_url) where email is null and linkedin_url is not null do update set
      full_name = coalesce(p.full_name, excluded.full_name),
      first_name = coalesce(p.first_name, excluded.first_name),
      last_name = coalesce(p.last_name, excluded.last_name),
      title = coalesce(p.title, excluded.title),
      company_name = coalesce(p.company_name, excluded.company_name),
      company_domain = coalesce(p.company_domain, excluded.company_domain),
      website = coalesce(p.website, excluded.website),
      phone = coalesce(p.phone, excluded.phone),
      city = coalesce(p.city, excluded.city),
      state = coalesce(p.state, excluded.state),
      country = coalesce(p.country, excluded.country),
      region_blocked = p.region_blocked or excluded.region_blocked,
      extra = case when octet_length((excluded.extra || p.extra)::text) <= 4000 then excluded.extra || p.extra else p.extra end,
      dataset_ids = case when dataset_in = any (p.dataset_ids) or cardinality(p.dataset_ids) >= 100 then p.dataset_ids
        else p.dataset_ids || dataset_in end,
      updated_at = now()
    returning (p.xmax = 0) as inserted
  )
  select v_inserted + count(*) filter (where up.inserted), v_updated + count(*) filter (where not up.inserted)
  into v_inserted, v_updated from up;

  truncate pg_temp.directory_import_chunk;

  return jsonb_build_object(
    'inserted', v_inserted,
    -- Matched someone already in the directory, or listed twice in this chunk.
    'merged', v_updated + (v_usable - v_unique),
    'blocked', v_blocked,
    'invalid', v_invalid,
    'suppressed', v_suppressed);
end;
$$;

-- ---------------------------------------------------------------------------
-- Jobs: handing them to Graphile Worker
-- ---------------------------------------------------------------------------

-- Internal: called by the admin functions and by the worker's sweep (as the service role).
create function public.dispatch_directory_job(job_id uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  r public.directory_jobs;
begin
  select * into r from public.directory_jobs where id = job_id for update;
  if r.id is null or r.status <> 'queued' or r.enqueued_at is not null then
    return false;
  end if;
  if not exists (select 1 from pg_catalog.pg_namespace where nspname = 'graphile_worker') then
    return false;
  end if;
  -- One queue: directory jobs run one at a time, whatever the worker's concurrency.
  execute 'select graphile_worker.add_job(identifier => $1, payload => $2, queue_name => $3, max_attempts => $4, job_key => $5)'
    using r.kind, json_build_object('directory_job_id', r.id), 'directory', 3, 'directory_job:' || r.id::text;
  update public.directory_jobs set enqueued_at = now(), updated_at = now() where id = r.id;
  return true;
end;
$$;

create function public.dispatch_pending_directory_jobs(max_count integer default 20)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  jid uuid;
  n integer := 0;
begin
  for jid in
    select id from public.directory_jobs
    where status = 'queued' and enqueued_at is null
    order by created_at
    limit least(greatest(coalesce(max_count, 20), 1), 100)
  loop
    if public.dispatch_directory_job(jid) then
      n := n + 1;
    end if;
  end loop;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- Customers
-- ---------------------------------------------------------------------------

-- Internal: true when the workspace or the platform may not contact this address.
create function public.directory_suppressed(ws uuid, email text, email_domain text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select email is not null and (
    exists (select 1 from public.outreach_platform_suppressions s where s.value in (email, email_domain))
    or exists (select 1 from public.suppressions s
      where s.workspace_id = ws
        and s.value in (email, email_domain, 'sha256:' || encode(sha256(convert_to(email, 'UTF8')), 'hex'))))
$$;

-- Internal: raises unless the caller is a member and the directory is on.
create function public.directory_require_member(ws uuid)
returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = '42501';
  end if;
  if not public.directory_enabled() then
    raise exception 'The climbOS Directory is turned off.' using errcode = 'P0001';
  end if;
end;
$$;

-- For the Directory tab: on or off, the monthly limit and what the workspace used of it.
create function public.directory_status(ws uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'enabled', public.directory_enabled(),
    'monthly_cap', public.directory_monthly_cap(),
    'used_this_month', (select count(*) from public.directory_reveals r
      where r.workspace_id = ws and r.revealed_at >= date_trunc('month', now())));
end;
$$;

-- LIKE pattern for "contains", with the user's own % and _ taken literally.
create function public.directory_contains(s text)
returns text
language sql immutable set search_path = ''
as $$
  select case when nullif(btrim(s), '') is null then null
    else '%' || replace(replace(replace(left(btrim(s), 100), '\', '\\'), '%', '\%'), '_', '\_') || '%' end
$$;

-- Searches the people this workspace may see, in id order. after_id is the
-- last id of the previous page (keyset pagination). Emails are masked.
--   q:          words in the name, title or company (each word's start)
--   company_q:  company name contains, or the company's domain
--   title_q, city_q, state_q: contains;  country_q: ISO code;  domain_q: the company's domain
create function public.directory_search(
  ws uuid,
  q text default null,
  company_q text default null,
  title_q text default null,
  city_q text default null,
  state_q text default null,
  country_q text default null,
  domain_q text default null,
  after_id bigint default null,
  lim integer default 25
)
returns table (
  person_id bigint, full_name text, job_title text, company_name text, company_domain text,
  city text, state text, country text, email_masked text, has_email boolean, has_phone boolean,
  has_linkedin boolean, email_status text, contact_id uuid
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_words text;
  v_tsq tsquery;
  v_company text := public.directory_contains(company_q);
  v_company_domain text := nullif(lower(btrim(company_q)), '');
  v_title text := public.directory_contains(title_q);
  v_city text := public.directory_contains(city_q);
  v_state text := public.directory_contains(state_q);
  v_country text := case when upper(btrim(country_q)) ~ '^[A-Z]{2}$' then upper(btrim(country_q)) end;
  v_domain text := nullif(lower(btrim(regexp_replace(coalesce(domain_q, ''), '^(https?://)?(www\.)?', ''))), '');
  v_lim integer := least(greatest(coalesce(lim, 25), 1), 101);
begin
  perform public.directory_require_member(ws);
  select string_agg(quote_literal(w.w) || ':*', ' & ') into v_words
  from (select x as w from regexp_split_to_table(lower(left(coalesce(q, ''), 200)), '[[:space:][:punct:]]+') x where x <> '' limit 8) w;
  if v_words is not null then
    v_tsq := pg_catalog.to_tsquery('simple'::regconfig, v_words);
  end if;
  return query
  select p.id, p.full_name, p.title, p.company_name, p.company_domain, p.city, p.state, p.country,
    public.directory_mask_email(p.email), p.email is not null, p.phone is not null, p.linkedin_url is not null, p.email_status,
    (select c.id from public.contacts c
      where c.workspace_id = ws and p.email is not null and lower(c.email) = p.email limit 1)
  from public.directory_people p
  where not p.region_blocked
    and p.email_status <> 'invalid'
    and (after_id is null or p.id > after_id)
    and (v_tsq is null or p.search @@ v_tsq)
    and (v_company is null or p.company_name ilike v_company or p.company_domain = v_company_domain)
    and (v_domain is null or p.company_domain = v_domain)
    and (v_title is null or p.title ilike v_title)
    and (v_city is null or p.city ilike v_city)
    and (v_state is null or p.state ilike v_state)
    and (v_country is null or p.country = v_country)
    and not public.directory_suppressed(ws, p.email, p.email_domain)
  order by p.id
  limit v_lim;
end;
$$;

-- For a company page: how many people at this company's domain the
-- workspace may see, and the first few not in its leads yet.
create function public.directory_company_matches(ws uuid, company uuid, lim integer default 10)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_domain text;
  v_total integer;
  v_people jsonb;
begin
  perform public.directory_require_member(ws);
  select c.domain into v_domain from public.companies c where c.id = company and c.workspace_id = ws;
  if v_domain is null then
    return jsonb_build_object('domain', null, 'total', 0, 'people', '[]'::jsonb);
  end if;
  with visible as (
    select p.* from public.directory_people p
    where p.company_domain = v_domain
      and not p.region_blocked and p.email_status <> 'invalid'
      and not public.directory_suppressed(ws, p.email, p.email_domain)
  ),
  shown as (
    select v.* from visible v
    where not exists (select 1 from public.contacts c where c.workspace_id = ws and v.email is not null and lower(c.email) = v.email)
    order by v.id
    limit least(greatest(coalesce(lim, 10), 1), 50)
  )
  select (select count(*) from visible),
    coalesce((select jsonb_agg(jsonb_build_object(
      'person_id', s.id, 'full_name', s.full_name, 'job_title', s.title, 'company_name', s.company_name,
      'city', s.city, 'state', s.state, 'country', s.country, 'email_masked', public.directory_mask_email(s.email),
      'has_email', s.email is not null, 'has_phone', s.phone is not null, 'has_linkedin', s.linkedin_url is not null,
      'email_status', s.email_status) order by s.id) from shown s), '[]'::jsonb)
  into v_total, v_people;
  return jsonb_build_object('domain', v_domain, 'total', v_total, 'people', v_people);
end;
$$;

-- Copies directory people into the workspace's leads (owners and editors, at
-- most 100 at a time): their company (matched by domain, else by name, and
-- created when missing) and the person as a contact with no consent, source
-- { kind: 'directory', dataset, person_id }. People already in the leads (same
-- email, or same LinkedIn profile when there is no email) are not copied
-- again. People the workspace may not see are skipped. Each person copied is a
-- directory_reveals row. With a monthly cap, people past it are skipped.
-- Returns { added, already, skipped, limited, people: [{ person_id, contact_id, added }] }.
create function public.directory_add_to_leads(ws uuid, people bigint[])
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_cap integer := public.directory_monthly_cap();
  v_used integer := 0;
  v_ids bigint[];
  p public.directory_people;
  v_company uuid;
  v_contact uuid;
  v_source jsonb;
  v_now timestamptz := now();
  v_found integer := 0;
  v_added integer := 0;
  v_already integer := 0;
  v_skipped integer := 0;
  v_limited integer := 0;
  v_out jsonb := '[]';
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Viewers can''t add leads. Ask an owner or editor.' using errcode = '42501';
  end if;
  if not public.directory_enabled() then
    raise exception 'The climbOS Directory is turned off.' using errcode = 'P0001';
  end if;
  select array_agg(distinct x order by x) into v_ids from unnest(people) as x where x is not null;
  if v_ids is null then
    raise exception 'Choose who to add.' using errcode = '22023';
  end if;
  if cardinality(v_ids) > 100 then
    raise exception 'Add at most 100 people at a time.' using errcode = '22023';
  end if;
  -- One add at a time per workspace, so the monthly count can't be raced past.
  perform pg_advisory_xact_lock(hashtextextended('directory_reveals:' || ws::text, 0));
  if v_cap is not null then
    select count(*) into v_used from public.directory_reveals r
    where r.workspace_id = ws and r.revealed_at >= date_trunc('month', v_now);
  end if;

  for p in select * from public.directory_people d where d.id = any (v_ids) order by d.id loop
    v_found := v_found + 1;
    if p.region_blocked or p.email_status = 'invalid' or public.directory_suppressed(ws, p.email, p.email_domain) then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    v_contact := null;
    select c.id into v_contact from public.contacts c
    where c.workspace_id = ws
      and ((p.email is not null and lower(c.email) = p.email) or (p.email is null and c.linkedin_url = p.linkedin_url))
    order by c.created_at limit 1;
    if v_contact is not null then
      v_already := v_already + 1;
      v_out := v_out || jsonb_build_object('person_id', p.id, 'contact_id', v_contact, 'added', false);
      continue;
    end if;

    if v_cap is not null and v_used + v_added >= v_cap then
      v_limited := v_limited + 1;
      continue;
    end if;

    v_source := jsonb_build_object('kind', 'directory', 'dataset', p.dataset_ids[1], 'person_id', p.id);
    v_company := null;
    if p.company_domain is not null then
      select c.id into v_company from public.companies c where c.workspace_id = ws and c.domain = p.company_domain;
      if v_company is null then
        insert into public.companies (workspace_id, name, domain, website, country, source, created_by)
        values (ws, left(coalesce(p.company_name, p.company_domain), 200), p.company_domain,
          coalesce(p.website, 'https://' || p.company_domain), p.country, v_source, v_uid)
        on conflict (workspace_id, domain) where domain is not null do nothing
        returning id into v_company;
        if v_company is null then
          select c.id into v_company from public.companies c where c.workspace_id = ws and c.domain = p.company_domain;
        end if;
      end if;
    elsif p.company_name is not null then
      select c.id into v_company from public.companies c
      where c.workspace_id = ws and lower(c.name) = lower(p.company_name) order by c.created_at limit 1;
      if v_company is null then
        insert into public.companies (workspace_id, name, website, country, source, created_by)
        values (ws, p.company_name, p.website, p.country, v_source, v_uid)
        returning id into v_company;
      end if;
    end if;

    insert into public.contacts (
      workspace_id, company_id, full_name, first_name, last_name, email, email_status, phone, role, linkedin_url,
      kind, consent, source, enrichment, created_by
    )
    values (
      ws, v_company, p.full_name, p.first_name, p.last_name, p.email,
      case when p.email is not null then p.email_status end,
      case when p.phone is not null then left(p.phone, 60) end,
      left(p.title, 120), p.linkedin_url,
      case when p.email is not null and public.is_free_mail(p.email) then 'consumer' else 'business' end,
      'none', v_source,
      jsonb_strip_nulls(jsonb_build_object(
        'full_name', case when p.full_name is not null then jsonb_build_object('source', 'directory', 'at', v_now, 'cost_credits', 0) end,
        'email', case when p.email is not null then jsonb_build_object('source', 'directory', 'at', v_now, 'cost_credits', 0) end,
        'phone', case when p.phone is not null then jsonb_build_object('source', 'directory', 'at', v_now, 'cost_credits', 0) end,
        'linkedin_url', case when p.linkedin_url is not null then jsonb_build_object('source', 'directory', 'at', v_now, 'cost_credits', 0) end)),
      v_uid
    )
    on conflict (workspace_id, lower(email)) where email is not null do nothing
    returning id into v_contact;
    if v_contact is null then
      -- Added by someone else a moment ago.
      select c.id into v_contact from public.contacts c where c.workspace_id = ws and lower(c.email) = p.email;
      v_already := v_already + 1;
      v_out := v_out || jsonb_build_object('person_id', p.id, 'contact_id', v_contact, 'added', false);
      continue;
    end if;

    insert into public.directory_reveals (workspace_id, person_id, user_id, contact_id) values (ws, p.id, v_uid, v_contact);
    v_added := v_added + 1;
    v_out := v_out || jsonb_build_object('person_id', p.id, 'contact_id', v_contact, 'added', true);
  end loop;

  -- Ids that aren't in the directory (any more).
  v_skipped := v_skipped + (cardinality(v_ids) - v_found);
  if v_added > 0 then
    perform public.write_audit(ws, 'directory.leads_added', 'directory', null,
      jsonb_build_object('added', v_added, 'already', v_already, 'skipped', v_skipped, 'limited', v_limited));
  end if;
  return jsonb_build_object('added', v_added, 'already', v_already, 'skipped', v_skipped, 'limited', v_limited, 'people', v_out);
end;
$$;

-- ---------------------------------------------------------------------------
-- Staff
-- ---------------------------------------------------------------------------

-- Everything the admin console's Directory page shows.
create function public.admin_directory_overview()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  return jsonb_build_object(
    'datasets', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', d.id, 'name', d.name, 'source', d.source, 'licence', d.licence, 'filename', d.filename,
        'file_bytes', d.file_bytes, 'has_file', d.file_path is not null, 'status', d.status, 'keep_blocked', d.keep_blocked,
        'rows_read', d.rows_read, 'rows_imported', d.rows_imported, 'rows_merged', d.rows_merged,
        'rows_blocked', d.rows_blocked, 'rows_invalid', d.rows_invalid, 'rows_suppressed', d.rows_suppressed,
        'error', d.error, 'created_at', d.created_at, 'imported_at', d.imported_at,
        'created_by_email', (select u.email from auth.users u where u.id = d.created_by)) order by d.created_at desc)
      from public.directory_datasets d), '[]'::jsonb),
    'jobs', coalesce((
      select jsonb_agg(j.x order by j.created_at desc) from (
        select jsonb_build_object(
          'id', j.id, 'kind', j.kind, 'dataset_id', j.dataset_id,
          'dataset_name', (select d.name from public.directory_datasets d where d.id = j.dataset_id),
          'payload', j.payload, 'status', j.status, 'progress', j.progress, 'error', j.error, 'attempts', j.attempts,
          'created_at', j.created_at, 'started_at', j.started_at, 'finished_at', j.finished_at,
          'requested_by_email', (select u.email from auth.users u where u.id = j.requested_by)) as x, j.created_at
        from public.directory_jobs j order by j.created_at desc limit 20) j), '[]'::jsonb),
    'totals', (select jsonb_build_object(
        'people', count(*),
        'available', count(*) filter (where not p.region_blocked and p.email_status <> 'invalid'),
        'blocked', count(*) filter (where p.region_blocked),
        'invalid_email', count(*) filter (where p.email_status = 'invalid'),
        'enriched', count(*) filter (where p.enriched_at is not null),
        'with_phone', count(*) filter (where p.phone is not null),
        'with_linkedin', count(*) filter (where p.linkedin_url is not null))
      from public.directory_people p),
    'reveals', jsonb_build_object(
      'this_month', (select count(*) from public.directory_reveals r where r.revealed_at >= date_trunc('month', now())),
      'workspaces_this_month', (select count(distinct r.workspace_id) from public.directory_reveals r where r.revealed_at >= date_trunc('month', now())),
      'all_time', (select count(*) from public.directory_reveals)),
    'settings', jsonb_build_object('enabled', public.directory_enabled(), 'monthly_cap', public.directory_monthly_cap()),
    'size_bytes', jsonb_build_object(
      'people_table', pg_catalog.pg_table_size('public.directory_people'::regclass),
      'people_indexes', pg_catalog.pg_indexes_size('public.directory_people'::regclass),
      'total', pg_catalog.pg_total_relation_size('public.directory_people'::regclass)
        + pg_catalog.pg_total_relation_size('public.directory_reveals'::regclass)
        + pg_catalog.pg_total_relation_size('public.directory_datasets'::regclass)
        + pg_catalog.pg_total_relation_size('public.directory_jobs'::regclass),
      'database', pg_catalog.pg_database_size(current_database())));
end;
$$;

-- Starts a dataset: the record, and the path its file is uploaded to (the
-- console then asks Storage for a signed upload link to that path).
create function public.admin_directory_create_dataset(
  name_in text, source_in text default null, licence_in text default null, filename_in text default null, bytes_in bigint default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin();
  v_id uuid := gen_random_uuid();
  v_name text := left(nullif(btrim(name_in), ''), 120);
  v_file text := left(regexp_replace(regexp_replace(coalesce(btrim(filename_in), ''), '[^A-Za-z0-9._-]+', '-', 'g'), '^[^A-Za-z0-9]+', ''), 150);
  v_path text;
begin
  if v_name is null then
    raise exception 'Give the dataset a name.' using errcode = '22023';
  end if;
  if v_file !~* '\.(csv|tsv|txt)$' then
    raise exception 'Upload a CSV file (.csv, .tsv or .txt).' using errcode = '22023';
  end if;
  if bytes_in is null or bytes_in <= 0 then
    raise exception 'The file is empty.' using errcode = '22023';
  end if;
  if bytes_in > 262144000 then
    raise exception 'Files can be at most 250 MB. Split it into parts.' using errcode = '22023';
  end if;
  v_path := 'datasets/' || v_id::text || '/' || v_file;
  insert into public.directory_datasets (id, name, source, licence, filename, file_path, file_bytes, created_by)
  values (v_id, v_name, left(nullif(btrim(source_in), ''), 2000), left(nullif(btrim(licence_in), ''), 2000),
    left(btrim(filename_in), 200), v_path, bytes_in, me);
  perform public.write_platform_audit(null, 'admin.directory_dataset_created', 'directory_dataset', v_id::text,
    jsonb_build_object('name', v_name, 'filename', left(btrim(filename_in), 200), 'bytes', bytes_in));
  return jsonb_build_object('id', v_id, 'path', v_path);
end;
$$;

-- After the upload: saves the column mapping and hands the import to the worker.
-- Also restarts a failed import (people already imported are merged, not doubled).
create function public.admin_directory_start_import(
  dataset_in uuid, mapping_in jsonb, headers_in jsonb default '[]', keep_blocked_in boolean default true
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin();
  d public.directory_datasets;
  v_job uuid;
begin
  select * into d from public.directory_datasets where id = dataset_in for update;
  if d.id is null then
    raise exception 'Dataset not found.' using errcode = 'P0002';
  end if;
  if d.status not in ('uploading', 'failed') then
    raise exception 'This dataset is already imported or importing.' using errcode = 'P0001';
  end if;
  if d.file_path is null or not exists (
    select 1 from storage.objects o where o.bucket_id = 'directory-imports' and o.name = d.file_path) then
    raise exception 'The file hasn''t finished uploading. Upload it again.' using errcode = 'P0001';
  end if;
  if mapping_in is null or jsonb_typeof(mapping_in) <> 'object' or octet_length(mapping_in::text) > 20000
     or exists (select 1 from jsonb_each(mapping_in) m
       where m.key !~ '^[0-9]{1,4}$' or jsonb_typeof(m.value) <> 'string' or m.value #>> '{}' not in (
         'full_name', 'first_name', 'last_name', 'email', 'company', 'website', 'domain', 'title', 'phone', 'linkedin',
         'city', 'state', 'country', 'extra', 'ignore')) then
    raise exception 'The column mapping is not valid.' using errcode = '22023';
  end if;
  if not exists (select 1 from jsonb_each_text(mapping_in) m where m.value in ('email', 'linkedin')) then
    raise exception 'Map a column to Email or LinkedIn: people are matched by them.' using errcode = '22023';
  end if;
  if exists (select m.value from jsonb_each_text(mapping_in) m where m.value not in ('extra', 'ignore')
             group by m.value having count(*) > 1) then
    raise exception 'Each field can be used for one column only.' using errcode = '22023';
  end if;

  update public.directory_datasets set
    mapping = mapping_in,
    headers = case when jsonb_typeof(headers_in) = 'array' and octet_length(headers_in::text) <= 20000 then headers_in else '[]' end,
    keep_blocked = coalesce(keep_blocked_in, true),
    status = 'importing', error = null,
    rows_read = 0, rows_imported = 0, rows_merged = 0, rows_blocked = 0, rows_invalid = 0, rows_suppressed = 0,
    updated_at = now()
  where id = d.id;
  insert into public.directory_jobs (kind, dataset_id, requested_by, progress)
  values ('directory_import', d.id, me, jsonb_build_object('bytes_total', d.file_bytes))
  returning id into v_job;
  perform public.write_platform_audit(null, 'admin.directory_import_started', 'directory_dataset', d.id::text,
    jsonb_build_object('job_id', v_job, 'keep_blocked', coalesce(keep_blocked_in, true)));
  perform public.dispatch_directory_job(v_job);
  return v_job;
end;
$$;

-- Checks emails (and finds LinkedIn profiles within a budget) for a dataset, or the whole directory.
create function public.admin_directory_start_enrich(
  dataset_in uuid default null, max_people_in integer default 2000, linkedin_budget_in integer default 0, recheck_in boolean default false
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin();
  v_job uuid;
begin
  if dataset_in is not null and not exists (select 1 from public.directory_datasets d where d.id = dataset_in) then
    raise exception 'Dataset not found.' using errcode = 'P0002';
  end if;
  if max_people_in is null or max_people_in not between 1 and 250000 then
    raise exception 'Check between 1 and 250,000 people at a time.' using errcode = '22023';
  end if;
  if linkedin_budget_in is null or linkedin_budget_in not between 0 and 10000 then
    raise exception 'The LinkedIn search budget is a whole number from 0 to 10,000.' using errcode = '22023';
  end if;
  if exists (select 1 from public.directory_jobs j where j.kind = 'directory_enrich' and j.status in ('queued', 'running')) then
    raise exception 'An enrichment is already running. Wait for it or stop it first.' using errcode = 'P0001';
  end if;
  insert into public.directory_jobs (kind, dataset_id, payload, requested_by)
  values ('directory_enrich', dataset_in,
    jsonb_build_object('max_people', max_people_in, 'linkedin_budget', linkedin_budget_in, 'recheck', coalesce(recheck_in, false)), me)
  returning id into v_job;
  perform public.write_platform_audit(null, 'admin.directory_enrich_started', 'directory_job', v_job::text,
    jsonb_build_object('dataset_id', dataset_in, 'max_people', max_people_in, 'linkedin_budget', linkedin_budget_in));
  perform public.dispatch_directory_job(v_job);
  return v_job;
end;
$$;

-- Stops a queued or running job. The worker notices before its next chunk.
create function public.admin_directory_stop_job(job_in uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin();
  j public.directory_jobs;
begin
  update public.directory_jobs set status = 'failed', error = 'Stopped by staff.', finished_at = now(), updated_at = now()
  where id = job_in and status in ('queued', 'running')
  returning * into j;
  if j.id is null then
    raise exception 'That job has already finished.' using errcode = 'P0002';
  end if;
  if j.kind = 'directory_import' then
    update public.directory_datasets set status = 'failed', error = 'Import stopped by staff.', updated_at = now()
    where id = j.dataset_id and status = 'importing';
  end if;
  perform public.write_platform_audit(null, 'admin.directory_job_stopped', 'directory_job', j.id::text, jsonb_build_object('kind', j.kind));
end;
$$;

-- Deletes a dataset (platform owners): people found only in it go; people also
-- in other datasets stay, without this one in their provenance. Returns the
-- file path to remove from Storage, if the file is still there.
create function public.admin_directory_delete_dataset(dataset_in uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
  d public.directory_datasets;
  v_removed integer;
  v_kept integer;
begin
  select * into d from public.directory_datasets where id = dataset_in for update;
  if d.id is null then
    raise exception 'Dataset not found.' using errcode = 'P0002';
  end if;
  delete from public.directory_people p where p.dataset_ids = array[d.id];
  get diagnostics v_removed = row_count;
  update public.directory_people p set dataset_ids = array_remove(p.dataset_ids, d.id), updated_at = now()
  where d.id = any (p.dataset_ids);
  get diagnostics v_kept = row_count;
  delete from public.directory_datasets where id = d.id;
  perform public.write_platform_audit(null, 'admin.directory_dataset_deleted', 'directory_dataset', d.id::text,
    jsonb_build_object('name', d.name, 'people_removed', v_removed, 'people_kept', v_kept));
  return jsonb_build_object('file_path', d.file_path, 'people_removed', v_removed, 'people_kept', v_kept);
end;
$$;

-- Erases a person from the whole directory by email and adds the address to
-- the platform suppression list, so no import brings them back and no
-- climbOS outreach emails them. People customers already added to their own
-- leads stay there (the suppression still stops outreach to them).
create function public.admin_directory_erase(email_in text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin();
  v text := lower(btrim(coalesce(email_in, '')));
  v_removed integer;
begin
  if v !~ '^[^@[:space:]]+@[^@[:space:]]+\.[a-z]{2,}$' or char_length(v) > 254 then
    raise exception 'Enter the person''s email address.' using errcode = '22023';
  end if;
  delete from public.directory_people p where p.email = v;
  get diagnostics v_removed = row_count;
  insert into public.outreach_platform_suppressions (value, reason, source, created_by)
  values (v, 'Erased from the climbOS Directory', 'admin', me)
  on conflict (value) do nothing;
  -- The audit names the address only by its hash.
  perform public.write_platform_audit(null, 'admin.directory_person_erased', 'directory_person',
    'sha256:' || encode(sha256(convert_to(v, 'UTF8')), 'hex'), jsonb_build_object('removed', v_removed));
  return jsonb_build_object('removed', v_removed, 'suppressed', true);
end;
$$;

-- Platform owners: the directory on or off, and the monthly cap per workspace (null = none).
create function public.admin_directory_save_settings(enabled_in boolean, monthly_cap_in integer default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
  v_old jsonb;
begin
  if enabled_in is null then
    raise exception 'Say whether the directory is on.' using errcode = '22023';
  end if;
  if monthly_cap_in is not null and monthly_cap_in not between 0 and 100000000 then
    raise exception 'The monthly limit is a whole number from 0, or empty for no limit.' using errcode = '22023';
  end if;
  select jsonb_object_agg(s.key, s.value) into v_old from public.platform_settings s
  where s.key in ('directory_enabled', 'directory_monthly_reveal_cap');
  insert into public.platform_settings (key, value, updated_by, updated_at) values
    ('directory_enabled', to_jsonb(enabled_in), me, now()),
    ('directory_monthly_reveal_cap', coalesce(to_jsonb(monthly_cap_in), 'null'::jsonb), me, now())
  on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  perform public.write_platform_audit(null, 'admin.setting_changed', 'platform_setting', 'directory',
    jsonb_build_object('from', v_old, 'to', jsonb_build_object('directory_enabled', enabled_in, 'directory_monthly_reveal_cap', monthly_cap_in)));
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants (default privileges give new functions to the service role only)
-- ---------------------------------------------------------------------------

revoke all on public.directory_datasets, public.directory_people, public.directory_reveals, public.directory_jobs
  from anon, authenticated;
grant all on public.directory_datasets, public.directory_people, public.directory_reveals, public.directory_jobs to service_role;

revoke all on function
  public.directory_country_blocked(text),
  public.directory_tld_blocked(text),
  public.directory_region_blocked(text, text, text, text),
  public.directory_mask_email(text),
  public.directory_enabled(),
  public.directory_monthly_cap(),
  public.directory_file_allowed(text, boolean),
  public.directory_import_rows(uuid, jsonb, boolean),
  public.dispatch_directory_job(uuid),
  public.dispatch_pending_directory_jobs(integer),
  public.directory_suppressed(uuid, text, text),
  public.directory_require_member(uuid),
  public.directory_status(uuid),
  public.directory_contains(text),
  public.directory_search(uuid, text, text, text, text, text, text, text, bigint, integer),
  public.directory_company_matches(uuid, uuid, integer),
  public.directory_add_to_leads(uuid, bigint[]),
  public.admin_directory_overview(),
  public.admin_directory_create_dataset(text, text, text, text, bigint),
  public.admin_directory_start_import(uuid, jsonb, jsonb, boolean),
  public.admin_directory_start_enrich(uuid, integer, integer, boolean),
  public.admin_directory_stop_job(uuid),
  public.admin_directory_delete_dataset(uuid),
  public.admin_directory_erase(text),
  public.admin_directory_save_settings(boolean, integer)
from public, anon, authenticated;

grant execute on function
  public.directory_enabled(),
  public.directory_file_allowed(text, boolean),
  public.directory_status(uuid),
  public.directory_search(uuid, text, text, text, text, text, text, text, bigint, integer),
  public.directory_company_matches(uuid, uuid, integer),
  public.directory_add_to_leads(uuid, bigint[]),
  public.admin_directory_overview(),
  public.admin_directory_create_dataset(text, text, text, text, bigint),
  public.admin_directory_start_import(uuid, jsonb, jsonb, boolean),
  public.admin_directory_start_enrich(uuid, integer, integer, boolean),
  public.admin_directory_stop_job(uuid),
  public.admin_directory_delete_dataset(uuid),
  public.admin_directory_erase(text),
  public.admin_directory_save_settings(boolean, integer)
to authenticated;
