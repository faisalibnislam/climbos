-- Manual runs: "Enrich / Re-enrich" and "Check buying intent" on chosen
-- companies and people (docs/intelligence-reference.md, "Manual runs").
--
-- 1. Job kinds enrich_now and intent_check_now (one manual-run job per kind;
--    the payload carries the targets, the options and dry_run for an estimate).
-- 2. Cancelling: job_requests.cancel_requested_at and cancel_job_request().
-- 3. start_manual_run(): the permission rules, then enqueue_job().
--    Everyone on the team (Owner, Admin, Member) may run free sources; only an
--    Owner or Admin may include paid lookups, as only they may turn paid
--    lookups on in Leads › Settings (lead_settings_guard).
-- 4. "Enriched <date> · Intent checked <date>": contacts.enriched_at and
--    companies.intent_checked_at (companies.enriched_at already exists).
-- 5. intent_check_targets(): the weekly watch's targets, for chosen companies.

-- ---------------------------------------------------------------------------
-- 1. Job kinds, added to the kinds as they stand (as in 20261208100000_tech_filters.sql)
-- ---------------------------------------------------------------------------

do $$
declare
  extra text[] := array['enrich_now', 'intent_check_now'];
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

-- Queues: requests of one kind run one at a time per workspace. An estimate (dry_run) and a run
-- on a few records (a page's button) get their own queues, so they never wait behind a bulk run.
do $$
declare
  def text;
  patched text;
begin
  def := pg_catalog.pg_get_functiondef('public.dispatch_job_request(uuid)'::regprocedure);
  if position('manual_estimate' in def) > 0 then
    return;
  end if;
  patched := regexp_replace(def, '(queue := case\s*\n)',
    E'\\1    when r.kind in (''enrich_now'', ''intent_check_now'') and coalesce(r.payload ->> ''dry_run'', '''') = ''true'' then ''manual_estimate:'' || r.workspace_id::text\n'
    || E'    when r.kind in (''enrich_now'', ''intent_check_now'') and coalesce(jsonb_array_length(case when jsonb_typeof(r.payload -> ''company_ids'') = ''array'' then r.payload -> ''company_ids'' end), 0)\n'
    || E'      + coalesce(jsonb_array_length(case when jsonb_typeof(r.payload -> ''contact_ids'') = ''array'' then r.payload -> ''contact_ids'' end), 0) between 1 and 10 then r.kind || ''_few:'' || r.workspace_id::text\n');
  if patched = def then
    raise exception 'dispatch_job_request() no longer picks its queue with "queue := case"; update this migration.';
  end if;
  execute patched;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Cancelling a run
-- ---------------------------------------------------------------------------

-- Set when someone presses Cancel on a running job; the task stops before its next target.
alter table public.job_requests add column if not exists cancel_requested_at timestamptz;

-- The person who started a manual run, or an Owner or Admin, may cancel it. A queued run ends
-- at once (done, marked cancelled); a running one stops before its next target and keeps what
-- it finished. Answers the status after the call.
create function public.cancel_job_request(request uuid)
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
  -- directory_enrich_now: Enrich on Directory people in the Mac app (apps/mac/src/engine/directory/enrich-now.ts).
  if r.kind not in ('enrich_now', 'intent_check_now', 'directory_enrich_now') then
    raise exception 'Only manual runs can be cancelled here.' using errcode = '22023';
  end if;
  if r.requested_by is distinct from (select auth.uid()) and not public.is_team_admin() then
    raise exception 'Only the person who started it, or an Owner or Admin, can cancel it.' using errcode = '42501';
  end if;
  if r.status = 'queued' then
    update public.job_requests
    set status = 'done', cancel_requested_at = now(), finished_at = now(), updated_at = now(),
        result = jsonb_build_object('cancelled', true, 'message', 'Cancelled before it started.', 'items', '[]'::jsonb)
    where id = request;
    return 'done';
  end if;
  if r.status = 'running' then
    update public.job_requests set cancel_requested_at = coalesce(cancel_requested_at, now()), updated_at = now() where id = request;
  end if;
  return r.status;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Starting a run
-- ---------------------------------------------------------------------------

-- kind: 'enrich_now' or 'intent_check_now'. payload: the targets (company_ids or contact_ids,
-- at most 150 ids; or filter, the Companies page's filters; or opportunity_filter, the Opportunities page's; or list_id), include_paid, force,
-- dry_run (an estimate only: nothing is read from the web or paid for).
create function public.start_manual_run(ws uuid, kind text, payload jsonb)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  ids integer;
begin
  if ws is null or not public.can_edit_workspace(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if kind is null or kind not in ('enrich_now', 'intent_check_now') then
    raise exception 'Unknown kind of run.' using errcode = '22023';
  end if;
  payload := coalesce(payload, '{}');
  if jsonb_typeof(payload) <> 'object' then
    raise exception 'The run details are not valid.' using errcode = '22023';
  end if;
  if coalesce((payload ->> 'include_paid')::boolean, false) and not public.is_team_admin() then
    raise exception 'Only an Owner or Admin can include paid lookups. Run it with free sources, or ask one of them.' using errcode = '42501';
  end if;
  ids := coalesce(jsonb_array_length(case when jsonb_typeof(payload -> 'company_ids') = 'array' then payload -> 'company_ids' end), 0)
       + coalesce(jsonb_array_length(case when jsonb_typeof(payload -> 'contact_ids') = 'array' then payload -> 'contact_ids' end), 0);
  if ids > 150 then
    raise exception 'Pick at most 150 at a time, or use "all matching".' using errcode = '22023';
  end if;
  if ids = 0 and not (payload ? 'filter' or payload ? 'list_id' or payload ? 'opportunity_filter') then
    raise exception 'Pick at least one company or person.' using errcode = '22023';
  end if;
  return public.enqueue_job(ws, kind, payload);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. When each record was last enriched and checked for intent
-- ---------------------------------------------------------------------------

alter table public.contacts add column if not exists enriched_at timestamptz;
alter table public.companies add column if not exists intent_checked_at timestamptz;

-- ---------------------------------------------------------------------------
-- 5. The intent watch's targets for chosen companies (whatever their last check)
-- ---------------------------------------------------------------------------

create function public.intent_check_targets(detector text, ws uuid, ids uuid[])
returns table (
  workspace_id uuid, company_id uuid, name text, domain text, website text, city text, address text, postcode text,
  country text, category text, facts jsonb, hiring jsonb, state jsonb, known_cities text[], last_checked timestamptz
)
language sql stable security definer set search_path = ''
as $$
  select c.workspace_id, c.id, c.name, c.domain, c.website, c.city, c.address, c.postcode, c.country, c.category, c.facts, c.hiring,
    coalesce(k.state, '{}'::jsonb),
    coalesce((select array_agg(distinct lower(o.city)) from public.companies o
              where o.workspace_id = c.workspace_id and o.domain is not null and o.domain = c.domain and o.city is not null), '{}'),
    k.checked_at
  from public.companies c
  join public.workspaces w on w.id = c.workspace_id and w.suspended_at is null
  left join public.company_intent_checks k on k.company_id = c.id and k.detector = intent_check_targets.detector
  where c.workspace_id = ws and c.id = any(ids)
  order by c.id
$$;

revoke all on function public.cancel_job_request(uuid), public.start_manual_run(uuid, text, jsonb),
  public.intent_check_targets(text, uuid, uuid[]) from public, anon;
grant execute on function public.cancel_job_request(uuid), public.start_manual_run(uuid, text, jsonb) to authenticated, service_role;
revoke all on function public.intent_check_targets(text, uuid, uuid[]) from authenticated;
grant execute on function public.intent_check_targets(text, uuid, uuid[]) to service_role;
