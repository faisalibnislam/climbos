-- More free public sources (plan stage 2c, items 5, 9 and 10): government
-- contracts and grants (USAspending.gov, UK Contracts Finder), a company's
-- public GitHub, and Hacker News.
--
-- 1. company_intent_checks takes three more detectors: gov_contracts, github
--    and hackernews. Enrichment and the weekly intent watch both keep each
--    one's last reading there (award ids, repositories, items seen), so a
--    change is a signal once.
-- 2. Two new signal kinds: budget (a government contract or grant won, with
--    its amount and agency; default strength 0.8) and launch (a Show HN or
--    Launch HN post, a new public GitHub repository; 0.55). The kind check,
--    intent_default_strength() (kept in step with packages/leads/src/intent/
--    kinds.ts DEFAULT_STRENGTH), save_intent_settings()'s list of kinds and
--    the "watched company did something" notification learn them.
-- 3. intent_detector_kinds() maps the new detectors to the kinds they write.
-- 4. Platform settings, one switch per source, default on:
--    source_government_contracts, source_github and source_hacker_news.

-- 1. Detectors, extended from what is there so another migration's additions are kept.
do $$
declare
  def text;
  detectors text[];
begin
  select pg_get_constraintdef(c.oid) into def from pg_constraint c
  where c.conname = 'company_intent_checks_detector_check' and c.conrelid = 'public.company_intent_checks'::regclass;
  select array_agg(distinct d order by d) into detectors
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as d
    -- The previous migration wrote the list as an array literal: '{a,b,c}'::text[].
    union select unnest(string_to_array((regexp_match(def, '''\{([a-z_,]*)\}'''))[1], ','))
    union select 'gov_contracts' union select 'github' union select 'hackernews'
  ) x
  where d <> '';
  if coalesce(cardinality(detectors), 0) < 12 then
    raise exception 'company_intent_checks_detector_check lists fewer detectors than expected (%); update this migration.', def;
  end if;
  alter table public.company_intent_checks drop constraint company_intent_checks_detector_check;
  execute format('alter table public.company_intent_checks add constraint company_intent_checks_detector_check check (detector = any (%L::text[]))', detectors);
end $$;

-- 2. Signal kinds, extended the same way.
do $$
declare
  def text;
  kinds text[];
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def from pg_catalog.pg_constraint c
  where c.conname = 'company_signals_kind_check' and c.conrelid = 'public.company_signals'::regclass;
  select array_agg(distinct k order by k) into kinds
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as k
    union
    select unnest(string_to_array((regexp_match(def, '''\{([a-z_,]*)\}'''))[1], ','))
    union
    select unnest(array['budget', 'launch'])
  ) x
  where k <> '';
  if coalesce(cardinality(kinds), 0) < 12 then
    raise exception 'company_signals_kind_check lists fewer kinds than expected (%); update this migration.', def;
  end if;
  alter table public.company_signals drop constraint company_signals_kind_check;
  execute format('alter table public.company_signals add constraint company_signals_kind_check check (kind = any (%L::text[]))', kinds);
end $$;

create or replace function public.intent_default_strength(kind text)
returns double precision
language sql immutable set search_path = ''
as $$
  select case kind
    when 'funding' then 0.95
    when 'leadership' then 0.85
    when 'expansion' then 0.8
    when 'budget' then 0.8
    when 'hiring' then 0.7
    when 'advertising' then 0.7
    when 'tool_change' then 0.65
    when 'engagement' then 0.6
    when 'launch' then 0.55
    when 'news' then 0.45
    when 'website_change' then 0.4
    when 'registry' then 0.3
  end::double precision
$$;

create or replace function public.save_intent_settings(ws uuid, weights_in jsonb, watch_in jsonb, keywords_in text[], ai_match_in boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  known text[] := array['funding', 'leadership', 'expansion', 'budget', 'hiring', 'launch', 'advertising', 'tool_change', 'engagement', 'news', 'website_change', 'registry'];
  w jsonb := '{}';
  wt jsonb := '{}';
  kw text[];
  k text;
  v jsonb;
  saved public.intent_settings;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can change buying signal settings.' using errcode = '42501';
  end if;
  for k, v in select * from jsonb_each(coalesce(weights_in, '{}')) loop
    if not (k = any (known)) or jsonb_typeof(v) <> 'number' then
      raise exception 'Unknown signal weight.' using errcode = '22023';
    end if;
    w := w || jsonb_build_object(k, round(least(1, greatest(0, (v #>> '{}')::numeric)), 2));
  end loop;
  for k, v in select * from jsonb_each(coalesce(watch_in, '{}')) loop
    if not (k = any (known)) or jsonb_typeof(v) <> 'boolean' then
      raise exception 'Unknown signal setting.' using errcode = '22023';
    end if;
    if not (v #>> '{}')::boolean then
      wt := wt || jsonb_build_object(k, false);
    end if;
  end loop;
  select coalesce(array_agg(distinct x order by x), '{}') into kw
  from (select left(btrim(regexp_replace(t, '\s+', ' ', 'g')), 60) as x from unnest(coalesce(keywords_in, '{}')) t) y
  where char_length(x) >= 2;
  if cardinality(kw) > 30 then
    raise exception 'At most 30 keywords.' using errcode = '22023';
  end if;
  insert into public.intent_settings (workspace_id, weights, watch, keywords, ai_match, updated_by, updated_at)
  values (ws, w, wt, kw, coalesce(ai_match_in, true), (select auth.uid()), now())
  on conflict (workspace_id) do update set weights = excluded.weights, watch = excluded.watch, keywords = excluded.keywords,
    ai_match = excluded.ai_match, updated_by = excluded.updated_by, updated_at = now()
  returning * into saved;
  perform public.intent_recompute(ws, null, null);
  return to_jsonb(saved) - 'updated_by';
end;
$$;

-- A watched company winning a government contract or grant is worth a notification, like raising money.
create or replace function public.company_signals_notify()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  c public.companies;
  what text;
begin
  if new.company_id is null or new.kind not in ('funding', 'hiring', 'advertising', 'leadership', 'expansion', 'budget')
     or coalesce(new.strength, public.intent_default_strength(new.kind)) < 0.6
     or coalesce(new.event_at, new.detected_at) < now() - interval '30 days' then
    return null;
  end if;
  -- The workspace turned this kind off.
  if exists (select 1 from public.intent_settings s where s.workspace_id = new.workspace_id and (s.watch ->> new.kind) = 'false') then
    return null;
  end if;
  select * into c from public.companies where id = new.company_id and workspace_id = new.workspace_id;
  if c.id is null or not (
    exists (select 1 from public.deals d where d.company_id = c.id and d.workspace_id = c.workspace_id and d.stage in ('lead', 'qualified', 'booked'))
    or exists (select 1 from public.lead_list_members m where m.company_id = c.id and m.workspace_id = c.workspace_id)
  ) then
    return null;
  end if;
  if exists (
    select 1 from public.notifications n
    where n.workspace_id = c.workspace_id and n.kind = 'intent.signal' and n.created_at > now() - interval '3 days'
      and n.link = public.workspace_path(c.workspace_id, 'leads/companies/' || c.id::text)
  ) then
    return null;
  end if;
  what := case new.kind
    when 'funding' then ' just raised money'
    when 'hiring' then ' is hiring'
    when 'advertising' then ' started advertising'
    when 'leadership' then ' has new leadership'
    when 'expansion' then ' is expanding'
    when 'budget' then ' won a government contract'
  end;
  perform public.notify(c.workspace_id, 'intent.signal', left(c.name || what, 200), left(coalesce(new.reason, new.title), 300),
    public.workspace_path(c.workspace_id, 'leads/companies/' || c.id::text), 'members');
  return null;
end;
$$;

-- 3. What each detector writes.
create or replace function public.intent_detector_kinds(detector text)
returns text[]
language sql immutable set search_path = ''
as $$
  select case detector
    when 'sec' then array['funding', 'leadership']
    when 'companies_house' then array['leadership']
    when 'npi' then array['expansion']
    when 'news' then array['news', 'funding', 'expansion', 'leadership']
    when 'tools' then array['tool_change', 'advertising']
    when 'dns' then array['tool_change']
    when 'feeds' then array['news', 'funding', 'expansion', 'leadership']
    when 'wayback' then array['website_change', 'hiring']
    when 'crtsh' then array['expansion', 'hiring', 'news', 'website_change']
    when 'gov_contracts' then array['budget']
    when 'github' then array['launch', 'expansion']
    when 'hackernews' then array['launch', 'hiring', 'news']
  end
$$;

revoke all on function public.intent_detector_kinds(text) from public, anon, authenticated;
grant execute on function public.intent_detector_kinds(text) to service_role;

-- 4. The switches.
insert into public.platform_settings (key, value) values
  ('source_government_contracts', 'true'::jsonb),
  ('source_github', 'true'::jsonb),
  ('source_hacker_news', 'true'::jsonb)
on conflict (key) do nothing;
