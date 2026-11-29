-- Deeper lead finding and enrichment: a log of every enrichment run and each
-- source it asked (fields, confidence, cost), lead scores with reasons,
-- saved lists of companies, lead settings (score targets, paid lookups and
-- their monthly cap), CSV import records, and the background job kinds for
-- enrichment. Members read; owners and editors write.

-- ---------------------------------------------------------------------------
-- Scores and verification details on companies and contacts
-- ---------------------------------------------------------------------------

-- companies.fit_score (0-100) already exists; these explain it.
alter table public.companies
  add column score_reasons jsonb not null default '[]' check (jsonb_typeof(score_reasons) = 'array'),
  add column scored_at timestamptz,
  -- The company's email pattern, if one was seen: { pattern, confidence, examples }.
  add column email_pattern jsonb;
create index companies_workspace_score_idx on public.companies (workspace_id, fit_score desc nulls last);

alter table public.contacts
  add column first_name text,
  add column last_name text,
  add column seniority text check (seniority in ('owner', 'director', 'manager', 'staff')),
  add column linkedin_url text check (linkedin_url is null or linkedin_url ~ '^https://www\.linkedin\.com/in/'),
  -- What the last check said: { source, confidence, checks, catch_all, at }.
  add column email_check jsonb,
  add column email_checked_at timestamptz,
  add column score_reasons jsonb not null default '[]' check (jsonb_typeof(score_reasons) = 'array');

-- ---------------------------------------------------------------------------
-- Enrichment runs and their per-source log
-- ---------------------------------------------------------------------------

create table public.enrichment_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  company_id uuid references public.companies (id) on delete cascade,
  contact_id uuid references public.contacts (id) on delete cascade,
  trigger text not null default 'manual' check (trigger in ('manual', 'bulk', 'import', 'auto')),
  status text not null default 'running' check (status in ('running', 'done', 'failed')),
  -- Paid credits spent by this run (free sources cost 0).
  cost_credits integer not null default 0 check (cost_credits >= 0),
  -- { people_found, emails_found, verified, pattern, score }
  summary jsonb not null default '{}' check (jsonb_typeof(summary) = 'object'),
  error text check (length(error) <= 1000),
  job_request_id uuid references public.job_requests (id) on delete set null,
  requested_by uuid references auth.users (id) on delete set null default auth.uid(),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  check (company_id is not null or contact_id is not null)
);
create index enrichment_runs_company_idx on public.enrichment_runs (company_id, started_at desc);
create index enrichment_runs_contact_idx on public.enrichment_runs (contact_id, started_at desc);
create index enrichment_runs_workspace_idx on public.enrichment_runs (workspace_id, started_at desc);

-- One row per source asked: website, pattern, checks, reacher, bettercontact, csv, ...
create table public.enrichment_log (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  run_id uuid not null references public.enrichment_runs (id) on delete cascade,
  company_id uuid references public.companies (id) on delete cascade,
  contact_id uuid references public.contacts (id) on delete cascade,
  source text not null check (source ~ '^[a-z][a-z0-9_-]{0,39}$'),
  ok boolean not null,
  fields text[] not null default '{}',
  confidence numeric(3, 2) check (confidence between 0 and 1),
  cost_credits integer not null default 0 check (cost_credits >= 0),
  paid boolean not null default false,
  ms integer check (ms >= 0),
  note text check (length(note) <= 1000),
  error text check (length(error) <= 1000),
  created_at timestamptz not null default now()
);
create index enrichment_log_run_idx on public.enrichment_log (run_id, id);
create index enrichment_log_company_idx on public.enrichment_log (company_id, created_at desc);
create index enrichment_log_paid_idx on public.enrichment_log (workspace_id, created_at) where paid;

-- ---------------------------------------------------------------------------
-- Lead settings: what a good lead looks like, and whether paid lookups may run
-- ---------------------------------------------------------------------------

create table public.lead_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  target_categories text[] not null default '{}' check (cardinality(target_categories) <= 30),
  target_locations text[] not null default '{}' check (cardinality(target_locations) <= 30),
  target_tech text[] not null default '{}' check (cardinality(target_tech) <= 30),
  min_people integer check (min_people >= 0),
  max_people integer check (max_people >= 0),
  -- Paid lookups (BetterContact) are off until an owner turns them on and sets a cap.
  allow_paid_lookups boolean not null default false,
  monthly_paid_cap_credits integer not null default 0 check (monthly_paid_cap_credits between 0 and 100000),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  check (min_people is null or max_people is null or min_people <= max_people)
);

-- ---------------------------------------------------------------------------
-- Lists: saved filters (segments) or hand-picked companies
-- ---------------------------------------------------------------------------

create table public.lead_lists (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  kind text not null default 'filter' check (kind in ('filter', 'static')),
  -- For 'filter' lists: { q, category, city, min_score, has_email, enriched }.
  filters jsonb not null default '{}' check (jsonb_typeof(filters) = 'object' and octet_length(filters::text) <= 2000),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, name)
);

create table public.lead_list_members (
  list_id uuid not null references public.lead_lists (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (list_id, company_id)
);
create index lead_list_members_company_idx on public.lead_list_members (company_id);

-- ---------------------------------------------------------------------------
-- CSV imports: what came in, how columns were mapped, what was skipped
-- ---------------------------------------------------------------------------

create table public.lead_imports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('companies', 'people')),
  filename text check (length(filename) <= 200),
  mapping jsonb not null default '{}',
  rows_total integer not null default 0 check (rows_total >= 0),
  rows_added integer not null default 0 check (rows_added >= 0),
  rows_skipped integer not null default 0 check (rows_skipped >= 0),
  -- People whose consent came from the file (all others are 'none').
  rows_with_consent integer not null default 0 check (rows_with_consent >= 0),
  skipped jsonb not null default '[]' check (jsonb_typeof(skipped) = 'array' and octet_length(skipped::text) <= 20000),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
create index lead_imports_workspace_idx on public.lead_imports (workspace_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table public.enrichment_runs enable row level security;
alter table public.enrichment_log enable row level security;
alter table public.lead_settings enable row level security;
alter table public.lead_lists enable row level security;
alter table public.lead_list_members enable row level security;
alter table public.lead_imports enable row level security;

do $$
declare t text;
begin
  foreach t in array array['enrichment_runs', 'enrichment_log', 'lead_settings', 'lead_lists', 'lead_list_members', 'lead_imports'] loop
    execute format('create policy %I on public.%I for select to authenticated using (public.is_workspace_member(workspace_id))', t || '_select', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.can_edit_workspace(workspace_id))', t || '_insert', t);
  end loop;
  foreach t in array array['enrichment_runs', 'lead_lists'] loop
    execute format('create policy %I on public.%I for update to authenticated using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id))', t || '_update', t);
  end loop;
  foreach t in array array['lead_lists', 'lead_list_members'] loop
    execute format('create policy %I on public.%I for delete to authenticated using (public.can_edit_workspace(workspace_id))', t || '_delete', t);
  end loop;
end $$;

-- Only owners change paid lookups and their cap; editors may change score targets.
create policy lead_settings_update on public.lead_settings for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

create function public.lead_settings_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  -- The service role (worker, admin) has no auth.uid() and isn't limited here.
  if (select auth.uid()) is not null and not public.is_workspace_owner(new.workspace_id) then
    if tg_op = 'INSERT' and (new.allow_paid_lookups or new.monthly_paid_cap_credits <> 0) then
      raise exception 'Only owners can turn on paid lookups.' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and (new.allow_paid_lookups is distinct from old.allow_paid_lookups
        or new.monthly_paid_cap_credits is distinct from old.monthly_paid_cap_credits) then
      raise exception 'Only owners can turn on paid lookups.' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'UPDATE' and new.workspace_id <> old.workspace_id then
    raise exception 'Rows can''t move between workspaces.' using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger lead_settings_guard before insert or update on public.lead_settings
  for each row execute function public.lead_settings_guard();

-- Links must stay inside one workspace (same check as the CRM tables).
create trigger enrichment_runs_links before insert or update on public.enrichment_runs
  for each row execute function public.same_workspace_links();
create trigger enrichment_log_links before insert on public.enrichment_log
  for each row execute function public.same_workspace_links();
create trigger lead_list_members_links before insert on public.lead_list_members
  for each row execute function public.same_workspace_links();

-- A log row must belong to a run in its own workspace; a list member to a list in its own workspace.
create function public.leads_depth_parent_check()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  r jsonb := to_jsonb(new);
begin
  -- Read the parent column through jsonb so one function serves both tables.
  if tg_table_name = 'enrichment_log'
     and not exists (select 1 from public.enrichment_runs x where x.id = (r ->> 'run_id')::uuid and x.workspace_id = new.workspace_id) then
    raise exception 'That run belongs to another workspace.' using errcode = '23514';
  end if;
  if tg_table_name = 'lead_list_members'
     and not exists (select 1 from public.lead_lists l where l.id = (r ->> 'list_id')::uuid and l.workspace_id = new.workspace_id and l.kind = 'static') then
    raise exception 'Companies can only be added to your own hand-picked lists.' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger enrichment_log_parent before insert on public.enrichment_log
  for each row execute function public.leads_depth_parent_check();
create trigger lead_list_members_parent before insert on public.lead_list_members
  for each row execute function public.leads_depth_parent_check();

-- Paid credits spent on lookups this calendar month (UTC), for the cap.
create function public.enrichment_paid_this_month(ws uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select case when public.is_workspace_member(ws) or (select auth.uid()) is null
    then coalesce((select sum(l.cost_credits) from public.enrichment_log l
      where l.workspace_id = ws and l.paid and l.created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'), 0)::integer
    else 0 end
$$;

-- People safe to export or contact: not on the do-not-contact list by
-- address or domain. Members only (row-level security on contacts applies).
create function public.contacts_not_suppressed(ws uuid)
returns setof public.contacts
language sql stable security invoker set search_path = ''
as $$
  select c.* from public.contacts c
  where c.workspace_id = ws
    and not exists (
      select 1 from public.suppressions s
      where s.workspace_id = ws
        and c.email is not null
        and (s.value = lower(c.email) or s.value = lower(split_part(c.email, '@', 2)))
    )
$$;

-- ---------------------------------------------------------------------------
-- Background jobs: enrichment kinds (keeps the existing ones)
-- ---------------------------------------------------------------------------

alter table public.job_requests drop constraint job_requests_kind_check;
alter table public.job_requests add constraint job_requests_kind_check
  check (kind in ('lead_search', 'site_audit', 'google_sync', 'enrich_company', 'bulk_enrich', 'openoutreach_sync'));

-- Same as 20261129090000_worker.sql, plus:
--   enrich_company:    { company_id, trigger? }
--   bulk_enrich:       { company_ids: uuid[] (at most 150) } or { list_id }
--   openoutreach_sync: { }   (stub until OpenOutreach runs on the worker)
create or replace function public.enqueue_job(ws uuid, kind text, payload jsonb default '{}')
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  r uuid;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can start background work.' using errcode = '42501';
  end if;
  if kind is null or kind not in ('lead_search', 'site_audit', 'google_sync', 'enrich_company', 'bulk_enrich', 'openoutreach_sync') then
    raise exception 'Unknown kind of job.' using errcode = '22023';
  end if;
  payload := coalesce(payload, '{}');
  if jsonb_typeof(payload) <> 'object' or octet_length(payload::text) > 8192 then
    raise exception 'The job details are not valid.' using errcode = '22023';
  end if;
  if kind = 'bulk_enrich' and jsonb_typeof(payload -> 'company_ids') = 'array'
     and jsonb_array_length(payload -> 'company_ids') > 150 then
    raise exception 'Enrich at most 150 companies at a time.' using errcode = '22023';
  end if;
  if (select count(*) from public.job_requests j
      where j.workspace_id = ws and j.created_at > now() - interval '1 hour') >= 200 then
    raise exception 'Too many background jobs this hour. Try again later.' using errcode = 'P0001';
  end if;

  insert into public.job_requests (workspace_id, kind, payload, requested_by)
  values (ws, kind, payload, (select auth.uid()))
  returning id into r;
  perform public.dispatch_job_request(r);
  return r;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.enrichment_runs, public.enrichment_log, public.lead_settings, public.lead_lists,
  public.lead_list_members, public.lead_imports from anon, authenticated;
revoke all on function public.lead_settings_guard(), public.leads_depth_parent_check(),
  public.enrichment_paid_this_month(uuid), public.contacts_not_suppressed(uuid) from public, anon;
grant all on public.enrichment_runs, public.enrichment_log, public.lead_settings, public.lead_lists,
  public.lead_list_members, public.lead_imports to service_role;
grant select, insert, update on public.enrichment_runs, public.lead_settings, public.lead_lists to authenticated;
grant delete on public.lead_lists to authenticated;
grant select, insert on public.enrichment_log, public.lead_imports to authenticated;
grant select, insert, delete on public.lead_list_members to authenticated;
grant execute on function public.enrichment_paid_this_month(uuid), public.contacts_not_suppressed(uuid) to authenticated, service_role;
