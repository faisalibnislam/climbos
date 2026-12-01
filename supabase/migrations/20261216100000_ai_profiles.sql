-- Company profiles from websites and needs from job posts (branch feat/ai-profiles;
-- docs/intelligence-reference.md section 10).
--
-- 1. companies.profile and companies.profile_at: the profile shown on the company
--    page (only the fields that passed the quality gate), with its sources.
-- 2. Public fact kinds site_profile (30 days) and job_needs (7 days): the same
--    profile and each job post's needs, company-level and shareable, no personal data.
-- 3. Job kind company_profile, added to the kinds as they stand (as in
--    20261208100000_tech_filters.sql).
-- 4. Cancelling a profile run: job_requests.cancel_requested_at (shared with the
--    manual runs, branch feat/manual-actions: "add column if not exists" on both
--    sides) and cancel_profile_request().

-- ---------------------------------------------------------------------------
-- 1. On the company record
-- ---------------------------------------------------------------------------

alter table public.companies
  add column if not exists profile jsonb check (profile is null or (jsonb_typeof(profile) = 'object' and octet_length(profile::text) <= 64000)),
  add column if not exists profile_at timestamptz;

comment on column public.companies.profile is
  'Company profile from its website (packages/leads/src/profile): fields with value, evidence URL, quote, confidence, method and model. Only fields that passed the quality gate.';

-- ---------------------------------------------------------------------------
-- 2. Public facts
-- ---------------------------------------------------------------------------

insert into public.public_fact_kinds (kind, label, max_age, paid, on_demand_only) values
  ('site_profile', 'Company profile from its website', interval '30 days', false, false),
  ('job_needs', 'Needs read from job posts', interval '7 days', false, false)
on conflict (kind) do nothing;

-- ---------------------------------------------------------------------------
-- 3. Job kind company_profile
-- ---------------------------------------------------------------------------

do $$
declare
  extra text[] := array['company_profile'];
  kinds text[];
  def text;
  patched text;
  k text;
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def
  from pg_catalog.pg_constraint c
  where c.conname = 'job_requests_kind_check' and c.conrelid = 'public.job_requests'::regclass;
  select array_agg(distinct x.k order by x.k) into kinds
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as k
    union
    select unnest(string_to_array((regexp_match(def, '''\{([a-z_,]*)\}'''))[1], ','))
    union
    select unnest(extra)
  ) x
  where x.k <> '';
  if cardinality(kinds) < 18 or not (kinds @> array['funding_search', 'playbook_run', 'rescore_companies', 'topic_rebuild', 'infra_check']) then
    raise exception 'job_requests_kind_check lists fewer kinds than expected (%); update this migration.', def;
  end if;
  alter table public.job_requests drop constraint job_requests_kind_check;
  execute format('alter table public.job_requests add constraint job_requests_kind_check check (kind = any (%L::text[]))', kinds);

  def := pg_catalog.pg_get_functiondef('public.enqueue_job(uuid, text, jsonb)'::regprocedure);
  foreach k in array extra loop
    if position(quote_literal(k) in def) = 0 then
      patched := regexp_replace(def, '(kind not in \()([^)]*)(\))', '\1\2, ' || quote_literal(k) || '\3');
      if patched = def then
        raise exception 'enqueue_job() no longer lists its kinds as "kind not in (...)"; update this migration.';
      end if;
      def := patched;
    end if;
  end loop;
  execute def;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Cancelling
-- ---------------------------------------------------------------------------

-- Set when someone presses Cancel on a running job; the task stops before its next step.
alter table public.job_requests add column if not exists cancel_requested_at timestamptz;

-- Anyone in the workspace may cancel a profile run (it spends nothing). A queued run ends at
-- once; a running one stops before its next step and keeps nothing half-written. Answers the
-- status after the call.
create or replace function public.cancel_profile_request(request uuid)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  r public.job_requests;
begin
  select * into r from public.job_requests where id = request for update;
  if r.id is null or not public.is_workspace_member(r.workspace_id) then
    raise exception 'That run wasn''t found.' using errcode = 'P0002';
  end if;
  if r.kind <> 'company_profile' then
    raise exception 'Only profile runs can be cancelled here.' using errcode = '22023';
  end if;
  if r.status = 'queued' then
    update public.job_requests
    set status = 'done', cancel_requested_at = now(), finished_at = now(), updated_at = now(),
        result = jsonb_build_object('cancelled', true, 'message', 'Cancelled before it started.')
    where id = request;
    return 'done';
  end if;
  if r.status = 'running' then
    update public.job_requests set cancel_requested_at = coalesce(cancel_requested_at, now()), updated_at = now() where id = request;
  end if;
  return r.status;
end;
$$;

revoke all on function public.cancel_profile_request(uuid) from public, anon;
grant execute on function public.cancel_profile_request(uuid) to authenticated, service_role;
