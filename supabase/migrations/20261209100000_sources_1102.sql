-- 1.1.02: new free and cheap data sources (docs/intelligence-plan.md, "Data sources").
--
-- 1. National registers (Norway's Brønnøysund, France's Recherche d'entreprises,
--    Finland's PRH, Australia's ABN Lookup): company facts during enrichment, and
--    the weekly "registers" detector in intent_watch (status, address, officer
--    roles -> registry and leadership signals). Signals from a register are
--    verified, like Companies House.
-- 2. Key slots: abr_guid (ABN Lookup), tomba (key:secret), snov
--    (client_id:client_secret), pdl (People Data Labs), usajobs (email:key).
-- 3. Monthly spend for Tomba, Snov.io and People Data Labs, with caps.
-- 4. Switches (default on; nothing that needs a key runs without it).
-- 5. Run now for the new sources (admin_run_source).
--
-- Every list is extended from its current definition in the database (constraint
-- or function), never rewritten from a fixed list, so values another branch
-- added survive in either order.

-- Helpers for this migration only (pg_temp: gone when the session ends) -----------

-- Adds values to a text column's "col = any(...)" / "col in (...)" check, keeping what is there.
create function pg_temp.s1102_extend_check(tbl regclass, con text, col text, additions text[], at_least integer)
returns void
language plpgsql
as $$
declare
  def text;
  vals text[];
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def from pg_catalog.pg_constraint c where c.conname = con and c.conrelid = tbl;
  select array_agg(distinct v order by v) into vals
  from (
    select (regexp_matches(coalesce(def, ''), '''([a-z0-9_]+)''', 'g'))[1] as v
    union select unnest(string_to_array((regexp_match(coalesce(def, ''), '''\{([a-z0-9_,]*)\}'''))[1], ','))
    union select unnest(additions)
  ) x
  where v <> '';
  if coalesce(cardinality(vals), 0) < at_least then
    raise exception '% lists fewer values than expected (%); update this migration.', con, def;
  end if;
  execute format('alter table %s drop constraint if exists %I', tbl, con);
  execute format('alter table %s add constraint %I check (%I = any (%L::text[]))', tbl, con, col, vals);
end;
$$;

-- Adds "when 'key' then value" branches right after `anchor` in a CASE function, for keys it doesn't have yet.
create function pg_temp.s1102_add_cases(fn regprocedure, anchor text, cases jsonb)
returns void
language plpgsql
as $$
declare
  def text := pg_catalog.pg_get_functiondef(fn);
  extra text := '';
  k text;
  v text;
begin
  if position(anchor in def) = 0 then
    raise exception '% has no "%"; update this migration.', fn, anchor;
  end if;
  for k, v in select * from jsonb_each_text(cases) loop
    if position(format('when %L then', k) in def) = 0 then
      extra := extra || format(E'\n    when %L then %s', k, v);
    end if;
  end loop;
  if extra <> '' then
    execute replace(def, anchor, anchor || extra);
  end if;
end;
$$;

-- 1. National registers ------------------------------------------------------------

select pg_temp.s1102_extend_check('public.company_intent_checks', 'company_intent_checks_detector_check', 'detector', array['registers'], 17);

select pg_temp.s1102_add_cases('public.intent_detector_kinds(text)'::regprocedure, 'case detector',
  '{"registers": "array[''registry'', ''leadership'']"}');

-- Register (and USAJOBS, the US government's own board) signals are verified: added to the
-- verified source list of signal_verification() as it stands.
do $$
declare
  def text := pg_catalog.pg_get_functiondef('public.signal_verification(text, text, jsonb, text)'::regprocedure);
  head text;
  extra text := '';
  s text;
begin
  head := (regexp_match(def, 'when source in \(([^)]*)\) then ''verified'''))[1];
  if head is null then
    raise exception 'signal_verification() has no verified source list; update this migration.';
  end if;
  foreach s in array array['brreg', 'recherche_entreprises', 'prh', 'abr', 'usajobs'] loop
    if position(quote_literal(s) in head) = 0 then
      extra := extra || ', ' || quote_literal(s);
    end if;
  end loop;
  if extra <> '' then
    execute replace(def, head || ') then ''verified''', head || extra || ') then ''verified''');
  end if;
end;
$$;

-- 2. Key slots ------------------------------------------------------------------------

select pg_temp.s1102_extend_check('public.platform_secrets', 'platform_secrets_provider_check', 'provider', array['abr_guid', 'tomba', 'snov', 'pdl', 'usajobs'], 17);

-- 3. Spend of the new pay-per-use providers ----------------------------------------------

select pg_temp.s1102_extend_check('public.intel_provider_spend', 'intel_provider_spend_provider_check', 'provider', array['tomba', 'snov', 'pdl'], 5);

-- 4. Switches and caps -------------------------------------------------------------------------

insert into public.platform_settings (key, value) values
  ('source_registry_no', 'true'::jsonb),
  ('source_registry_fr', 'true'::jsonb),
  ('source_registry_fi', 'true'::jsonb),
  ('source_registry_au', 'true'::jsonb),
  ('source_tomba', 'true'::jsonb),
  ('source_snov', 'true'::jsonb),
  ('source_pdl', 'true'::jsonb),
  -- Credits a month: Tomba's free plan has 25 searches, Snov.io's paid plans start at 1,000 credits,
  -- People Data Labs' free plan 100 person and 100 company matches.
  ('tomba_monthly_cap_credits', '25'::jsonb),
  ('snov_monthly_cap_credits', '50'::jsonb),
  ('pdl_monthly_cap_credits', '100'::jsonb)
on conflict (key) do nothing;

-- 5. Run now ------------------------------------------------------------------------------------

select pg_temp.s1102_add_cases('public.admin_run_source(text)'::regprocedure, 'case src',
  '{"brreg": "run_task := ''intent_watch''; run_queue := ''signals''; switch_key := ''source_registry_no''; payload := ''{\"only\": [\"registers\"]}'';",
    "recherche_entreprises": "run_task := ''intent_watch''; run_queue := ''signals''; switch_key := ''source_registry_fr''; payload := ''{\"only\": [\"registers\"]}'';",
    "prh": "run_task := ''intent_watch''; run_queue := ''signals''; switch_key := ''source_registry_fi''; payload := ''{\"only\": [\"registers\"]}'';",
    "abr": "run_task := ''intent_watch''; run_queue := ''signals''; switch_key := ''source_registry_au''; key_provider := ''abr_guid''; payload := ''{\"only\": [\"registers\"]}'';"}');

-- 6. News: GDELT for watched companies and monitored topics, and Google Alerts feeds -----------
--
-- The daily news_watch task (queue "news"): the "gdelt" detector in company_intent_checks
-- (watched companies, by the monitoring rules), each workspace's monitored topics, and the
-- Google Alerts RSS feeds the team pasted (intent_settings.alert_feeds; Owner and Admins,
-- like the monitoring rules; only https://www.google.com/alerts/feeds/<n>/<n> links).

select pg_temp.s1102_extend_check('public.company_intent_checks', 'company_intent_checks_detector_check', 'detector', array['gdelt'], 18);

select pg_temp.s1102_add_cases('public.intent_detector_kinds(text)'::regprocedure, 'case detector',
  '{"gdelt": "array[''news'', ''funding'', ''expansion'', ''leadership'', ''launch'']"}');

-- Every link is a Google Alerts feed (the worker fetches nothing else from these).
create function public.alert_feeds_valid(feeds text[])
returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(cardinality(feeds), 0) <= 20
     and not exists (select 1 from unnest(feeds) f where f !~ '^https://www\.google\.com/alerts/feeds/[0-9]{5,30}/[0-9]{5,30}$')
$$;

alter table public.intent_settings
  add column alert_feeds text[] not null default '{}' check (public.alert_feeds_valid(alert_feeds));

-- Members can't change them directly (the same rule as the monitoring rules).
create function public.intent_settings_feeds_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if (select auth.uid()) is null or public.is_team_admin() then
    return new;
  end if;
  if (tg_op = 'INSERT' and new.alert_feeds <> '{}') or (tg_op = 'UPDATE' and new.alert_feeds is distinct from old.alert_feeds) then
    raise exception 'Only the Owner and Admins can change the Google Alerts feeds.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger intent_settings_feeds_guard before insert or update on public.intent_settings
  for each row execute function public.intent_settings_feeds_guard();

-- Saves the workspace's Google Alerts feeds (Owner and Admins). Links are tidied by the app
-- (cleanAlertFeeds); anything that isn't a Google Alerts feed is refused here too.
create function public.save_alert_feeds(ws uuid, feeds_in text[])
returns text[]
language plpgsql security definer set search_path = ''
as $$
declare
  feeds text[];
begin
  if not public.is_workspace_member(ws) or not public.is_team_admin() then
    raise exception 'Only the Owner and Admins can change the Google Alerts feeds.' using errcode = '42501';
  end if;
  select coalesce(array_agg(distinct btrim(f)), '{}') into feeds from unnest(coalesce(feeds_in, '{}')) f where btrim(f) <> '';
  if not public.alert_feeds_valid(feeds) then
    raise exception 'Paste Google Alerts RSS feed links only (https://www.google.com/alerts/feeds/…), at most 20.' using errcode = '22023';
  end if;
  insert into public.intent_settings (workspace_id, alert_feeds, updated_by, updated_at)
  values (ws, feeds, (select auth.uid()), now())
  on conflict (workspace_id) do update set alert_feeds = excluded.alert_feeds, updated_by = excluded.updated_by, updated_at = now();
  return feeds;
end;
$$;

revoke all on function public.intent_settings_feeds_guard(), public.save_alert_feeds(uuid, text[]) from public, anon, authenticated;
grant execute on function public.save_alert_feeds(uuid, text[]) to authenticated, service_role;
grant execute on function public.alert_feeds_valid(text[]) to authenticated, service_role;

insert into public.platform_settings (key, value) values
  ('source_gdelt', 'true'::jsonb),
  ('source_google_alerts', 'true'::jsonb)
on conflict (key) do nothing;

-- Run now: the new daily tasks (news_watch here; job_board_watch below) are runs Data sources records.
select pg_temp.s1102_extend_check('public.intel_source_runs', 'intel_source_runs_task_check', 'task', array['news_watch', 'job_board_watch'], 6);

select pg_temp.s1102_add_cases('public.admin_run_source(text)'::regprocedure, 'case src',
  '{"gdelt": "run_task := ''news_watch''; run_queue := ''news''; switch_key := ''source_gdelt''; payload := ''{\"only\": [\"gdelt\"]}'';",
    "google_alerts": "run_task := ''news_watch''; run_queue := ''news''; switch_key := ''source_google_alerts''; payload := ''{\"only\": [\"google_alerts\"]}'';"}');

-- 7. Public job boards: the daily job_board_watch task (queue "jobs") --------------------------
--
-- Remote OK (no key) and USAJOBS (key slot usajobs). USAJOBS is asked per government agency
-- (a .gov or .mil website), at most weekly each: the "usajobs" detector in company_intent_checks.

select pg_temp.s1102_extend_check('public.company_intent_checks', 'company_intent_checks_detector_check', 'detector', array['usajobs'], 19);

select pg_temp.s1102_add_cases('public.intent_detector_kinds(text)'::regprocedure, 'case detector',
  '{"usajobs": "array[''hiring'']"}');

insert into public.platform_settings (key, value) values
  ('source_remoteok', 'true'::jsonb),
  ('source_usajobs', 'true'::jsonb)
on conflict (key) do nothing;

select pg_temp.s1102_add_cases('public.admin_run_source(text)'::regprocedure, 'case src',
  '{"remoteok": "run_task := ''job_board_watch''; run_queue := ''jobs''; switch_key := ''source_remoteok''; payload := ''{\"only\": [\"remoteok\"]}'';",
    "usajobs": "run_task := ''job_board_watch''; run_queue := ''jobs''; switch_key := ''source_usajobs''; key_provider := ''usajobs''; payload := ''{\"only\": [\"usajobs\"]}'';"}');
