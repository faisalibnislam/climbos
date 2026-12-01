-- Admin › Data sources "Run now" (docs/intelligence-plan.md, leftovers).
--
-- 1. intel_source_runs: one row per run of a source's scheduled task, whether
--    the schedule started it or an Owner/Admin pressed Run now. The worker
--    writes what it's doing (stage, detail, percent) so the page can show a
--    progress bar and say what is slow. Nobody reads the table directly; the
--    admin functions below do (Owner and Admins only).
-- 2. admin_run_source(source): queues that source's task once, on the task's
--    own queue (so it never overlaps the scheduled run), with max one attempt.
--    Refuses while a run of the same task is queued or going, when the source's
--    switch is off, or when the key it needs isn't set.
-- 3. admin_source_runs(): the latest run of each task in the last week.
--
-- No new job_requests kind: the tasks are the scheduled ones (cron), queued
-- straight onto Graphile Worker (the Mac app's local add_job has the same
-- signature). Queue names match QUEUES in apps/worker/src/crontab.ts.

create table public.intel_source_runs (
  id uuid primary key default gen_random_uuid(),
  task text not null check (task in ('tender_watch', 'mention_watch', 'digital_estimates', 'intent_watch')),
  -- The Data sources id a person ran (null for scheduled runs).
  source text check (source is null or source ~ '^[a-z_]{1,40}$'),
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  stage text check (char_length(stage) <= 160),
  detail text check (char_length(detail) <= 200),
  percent integer check (percent between 0 and 100),
  error text check (char_length(error) <= 300),
  requested_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now()
);
create index intel_source_runs_task_idx on public.intel_source_runs (task, created_at desc);

alter table public.intel_source_runs enable row level security;
revoke all on public.intel_source_runs from anon, authenticated;
grant all on public.intel_source_runs to service_role;

-- A run counts as going while it is queued (up to 6 hours: it may wait behind
-- the queue's other jobs) or running and still reporting (within an hour).
create function public.intel_source_run_live(r public.intel_source_runs)
returns boolean
language sql stable set search_path = ''
as $$
  select (r.status = 'queued' and r.created_at > now() - interval '6 hours')
      or (r.status = 'running' and r.updated_at > now() - interval '1 hour')
$$;

create function public.admin_run_source(src text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin();
  run_task text;
  run_queue text;
  payload jsonb := '{}';
  switch_key text;
  key_provider text;
  live public.intel_source_runs;
  run_id uuid;
begin
  -- Data sources id -> the scheduled task that reads it, and what it needs.
  case src
    when 'dataforseo' then run_task := 'digital_estimates'; run_queue := 'signals'; switch_key := 'source_dataforseo_estimates'; key_provider := 'dataforseo';
    when 'serper' then run_task := 'mention_watch'; run_queue := 'mentions'; switch_key := 'source_social_mentions'; key_provider := 'serper';
    when 'sam_gov' then run_task := 'tender_watch'; run_queue := 'tenders'; switch_key := 'source_tenders_sam_gov'; key_provider := 'sam_gov'; payload := '{"only": "sam_gov"}';
    when 'ted' then run_task := 'tender_watch'; run_queue := 'tenders'; switch_key := 'source_tenders_ted'; payload := '{"only": "ted"}';
    when 'find_a_tender' then run_task := 'tender_watch'; run_queue := 'tenders'; switch_key := 'source_tenders_find_a_tender'; payload := '{"only": "find_a_tender"}';
    when 'contracts_finder' then run_task := 'tender_watch'; run_queue := 'tenders'; switch_key := 'source_tenders_contracts_finder'; payload := '{"only": "contracts_finder"}';
    when 'sec_edgar' then run_task := 'intent_watch'; run_queue := 'signals'; switch_key := 'source_financials'; key_provider := 'sec_user_agent'; payload := '{"only": ["sec", "financials"]}';
    when 'companies_house' then run_task := 'intent_watch'; run_queue := 'signals'; key_provider := 'companies_house'; payload := '{"only": ["companies_house"]}';
    when 'team_pages' then run_task := 'intent_watch'; run_queue := 'signals'; switch_key := 'source_team_pages'; payload := '{"only": ["team_page"]}';
    when 'compliance' then run_task := 'intent_watch'; run_queue := 'signals'; switch_key := 'source_compliance'; payload := '{"only": ["compliance"]}';
    when 'dns' then run_task := 'intent_watch'; run_queue := 'signals'; switch_key := 'source_dns_records'; payload := '{"only": ["dns"]}';
    when 'rss' then run_task := 'intent_watch'; run_queue := 'signals'; switch_key := 'source_rss_feeds'; payload := '{"only": ["feeds"]}';
    when 'wayback' then run_task := 'intent_watch'; run_queue := 'signals'; switch_key := 'source_wayback_machine'; payload := '{"only": ["wayback"]}';
    when 'crtsh' then run_task := 'intent_watch'; run_queue := 'signals'; switch_key := 'source_certificate_logs'; payload := '{"only": ["crtsh"]}';
    when 'gov_contracts' then run_task := 'intent_watch'; run_queue := 'signals'; switch_key := 'source_government_contracts'; payload := '{"only": ["gov_contracts"]}';
    when 'github' then run_task := 'intent_watch'; run_queue := 'signals'; switch_key := 'source_github'; payload := '{"only": ["github"]}';
    when 'hacker_news' then run_task := 'intent_watch'; run_queue := 'signals'; switch_key := 'source_hacker_news'; payload := '{"only": ["hackernews"]}';
    else
      raise exception 'This source has no run of its own: it runs as part of enrichment.' using errcode = '22023';
  end case;

  if switch_key is not null and exists (select 1 from public.platform_settings s where s.key = switch_key and s.value = 'false'::jsonb) then
    raise exception 'This source is switched off. Turn it on first.' using errcode = 'P0001';
  end if;
  if key_provider is not null and not exists (select 1 from public.platform_secrets k where k.provider = key_provider and k.active) then
    raise exception 'This source needs its key. Add it first.' using errcode = 'P0001';
  end if;

  -- One at a time per task: a second press, or a press during the scheduled run, is refused.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('intel_source_run:' || run_task));
  select * into live from public.intel_source_runs r
  where r.task = run_task and public.intel_source_run_live(r)
  order by r.created_at desc limit 1;
  if live.id is not null then
    raise exception 'A run is already going (%). Try again when it finishes.',
      case when live.status = 'queued' then 'waiting to start' else 'started ' || to_char(coalesce(live.started_at, live.created_at), 'HH24:MI') || ' UTC' end
      using errcode = 'P0001';
  end if;

  if not exists (select 1 from pg_catalog.pg_namespace where nspname = 'graphile_worker') then
    raise exception 'Background jobs aren''t running here, so nothing can run now.' using errcode = 'P0001';
  end if;

  insert into public.intel_source_runs (task, source, requested_by) values (run_task, src, me) returning id into run_id;
  -- Dynamic SQL so this compiles without the worker's schema (as dispatch_job_request does).
  execute 'select graphile_worker.add_job(identifier => $1, payload => $2, queue_name => $3, max_attempts => 1, job_key => $4)'
    using run_task, (payload || jsonb_build_object('run_id', run_id, 'source', src))::json, run_queue, 'source_run:' || run_id::text;

  -- Keep the table small: a month of runs.
  delete from public.intel_source_runs r where r.created_at < now() - interval '30 days';
  return jsonb_build_object('id', run_id, 'task', run_task, 'source', src, 'status', 'queued');
end;
$$;

-- The latest run of each task in the last week (scheduled or by hand), newest first.
create function public.admin_source_runs()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id, 'task', r.task, 'source', r.source,
      -- A run that stopped reporting is shown as failed, so the page never waits on it forever.
      'status', case when r.status in ('queued', 'running') and not public.intel_source_run_live(r) then 'failed' else r.status end,
      'stage', r.stage, 'detail', r.detail, 'percent', r.percent,
      'error', case when r.status in ('queued', 'running') and not public.intel_source_run_live(r) then 'It stopped reporting before it finished.' else r.error end,
      'created_at', r.created_at, 'started_at', r.started_at, 'finished_at', r.finished_at, 'updated_at', r.updated_at)
      order by r.created_at desc)
    from (
      select distinct on (x.task) x.* from public.intel_source_runs x
      where x.created_at > now() - interval '7 days'
      order by x.task, x.created_at desc
    ) r), '[]'::jsonb);
end;
$$;

revoke all on function public.intel_source_run_live(public.intel_source_runs) from public, anon, authenticated;
revoke all on function public.admin_run_source(text), public.admin_source_runs() from public, anon, authenticated;
grant execute on function public.admin_run_source(text), public.admin_source_runs() to authenticated, service_role;
grant execute on function public.intel_source_run_live(public.intel_source_runs) to service_role;
