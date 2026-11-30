-- Buying intent, part 4: AI's "Likely need" for the hottest companies.
--
-- 1. AI feature intent_match: one run per company, 1 credit (free on the
--    workspace's own key), started by the worker with start_ai_run() against
--    an owner or editor (apps/worker/src/tasks/intent-match.ts). The feature
--    check and ai_feature_cost() are extended from what is there, as in
--    20261130233000_pb_site.sql, so other migrations' features are kept.
-- 2. Platform setting intent_match_weekly_cap (default 10): the most
--    intent_match runs per workspace in any 7 days. Staff change it in the
--    admin console (admin_set_setting). Workspaces turn the feature off in
--    their settings (intent_settings.ai_match).
-- 3. intent_match_candidates(): hot companies (score 60 or more) with a fresh
--    (30 days), strong signal that have no answer yet, or none since their
--    newest signal. Service role only.

do $$
declare
  def text;
  features text[];
begin
  select pg_get_constraintdef(c.oid) into def from pg_constraint c
  where c.conname = 'ai_runs_feature_check' and c.conrelid = 'public.ai_runs'::regclass;
  select array_agg(distinct f order by f) into features
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as f
    union
    select unnest(string_to_array((regexp_match(def, '''\{([a-z_,]*)\}'''))[1], ','))
    union
    select 'intent_match'
  ) x
  where f <> '';
  if coalesce(cardinality(features), 0) < 10 then
    raise exception 'ai_runs_feature_check lists fewer features than expected (%); update this migration.', def;
  end if;
  alter table public.ai_runs drop constraint ai_runs_feature_check;
  execute format('alter table public.ai_runs add constraint ai_runs_feature_check check (feature = any (%L::text[]))', features);
end $$;

-- ai_feature_cost() plus intent_match (1), keeping every feature already listed.
do $$
declare
  def text := pg_get_functiondef('public.ai_feature_cost(text)'::regprocedure);
  patched text;
begin
  if def ~ 'intent_match' then
    return;
  end if;
  patched := replace(def, $q$when 'playbook_draft' then 1$q$, $q$when 'playbook_draft' then 1
    when 'intent_match' then 1$q$);
  if patched = def then
    raise exception 'ai_feature_cost() no longer lists playbook_draft as expected; update this migration.';
  end if;
  execute patched;
end $$;

insert into public.platform_settings (key, value) values ('intent_match_weekly_cap', '10'::jsonb)
on conflict (key) do nothing;

create function public.intent_match_candidates(ws uuid, max_count integer)
returns table (company_id uuid, name text, category text, city text, intent_score smallint)
language sql stable security definer set search_path = ''
as $$
  select c.id, c.name, c.category, c.city, c.intent_score
  from public.companies c
  where c.workspace_id = ws and c.intent_score >= 60
    and exists (
      select 1 from public.company_signals s
      where s.company_id = c.id and s.workspace_id = ws
        and coalesce(s.event_at, s.detected_at) > now() - interval '30 days'
        and coalesce(s.strength, public.intent_default_strength(s.kind)) >= 0.5
    )
    and (c.intent_need is null
      or not (c.intent_need ? 'at')
      or (c.intent_need ->> 'at')::timestamptz < (select max(s.detected_at) from public.company_signals s where s.company_id = c.id and s.workspace_id = ws))
  order by c.intent_score desc, c.id
  limit greatest(least(max_count, 50), 0)
$$;

revoke all on function public.intent_match_candidates(uuid, integer) from public, anon, authenticated;
grant execute on function public.intent_match_candidates(uuid, integer) to service_role;
