-- Business profile v2: every suggestion climbOS makes reads the workspace's own
-- profile (packages/leads/src/business-profile/, docs/intelligence-reference.md
-- section 10).
--
--   1. business_profiles.profile (structured: descriptions, keywords, who buys,
--      pains, buying triggers, competitors, exclusions, markets, languages),
--      profile_edited (fields the person set; AI suggestions never overwrite
--      them unless accepted), profile_changed_at, rerank_hashes;
--      workspace_offers.price_band; companies.profile_excluded.
--   2. The first profile and the lead targets copied into it, nothing lost (the
--      old columns stay as they are): customers and target categories become
--      industries, locations split into countries and regions, the team-size
--      range becomes bands, target tech becomes "they use", intent keywords
--      stay keywords. packages/leads/src/business-profile/types.ts legacyToV2 is the
--      same rule (tests/profile-v2.test.ts compares them).
--   3. business_profile_suggestions: what AI read on the team's site or pasted
--      text, each with its source snippet, pending until accepted, edited or
--      dismissed.
--   4. save_business_profile(): autosave of one or more fields (and decisions
--      on suggestions) in one transaction; it asks for a re-rank.
--   5. Job kinds profile_suggest (Suggest again) and profile_rerank (the
--      debounced background re-rank), added to the kinds as they stand.
--   6. apply_fit_scores() also records the profile exclusion a company falls
--      under (companies.profile_excluded; each score's "excluded", its text or
--      { text }), from its current definition.

-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------

alter table public.business_profiles
  add column if not exists profile jsonb not null default '{}'::jsonb,
  add column if not exists profile_edited text[] not null default '{}',
  add column if not exists profile_changed_at timestamptz,
  add column if not exists rerank_hashes jsonb;

alter table public.business_profiles drop constraint if exists business_profiles_profile_valid;
alter table public.business_profiles add constraint business_profiles_profile_valid
  check (jsonb_typeof(profile) = 'object' and octet_length(profile::text) <= 65536 and cardinality(profile_edited) <= 40);

alter table public.workspace_offers
  add column if not exists price_band text;
alter table public.workspace_offers drop constraint if exists workspace_offers_price_band_len;
alter table public.workspace_offers add constraint workspace_offers_price_band_len check (price_band is null or char_length(price_band) <= 60);

alter table public.companies
  add column if not exists profile_excluded text;
alter table public.companies drop constraint if exists companies_profile_excluded_len;
alter table public.companies add constraint companies_profile_excluded_len check (profile_excluded is null or char_length(profile_excluded) <= 200);

-- ---------------------------------------------------------------------------
-- 2. From the first profile and the lead targets
-- ---------------------------------------------------------------------------

-- Trimmed, at most 120 characters each, de-duplicated ignoring case (first kept), at most `max`.
create or replace function public.profile_clean_list(items text[], max integer default 40)
returns jsonb
language sql immutable set search_path = ''
as $$
  select coalesce(jsonb_agg(v order by n), '[]'::jsonb)
  from (
    select v, n from (
      select left(regexp_replace(btrim(x), '\s+', ' ', 'g'), 120) as v, n,
        row_number() over (partition by lower(left(regexp_replace(btrim(x), '\s+', ' ', 'g'), 120)) order by n) as k
      from unnest(coalesce(items, '{}')) with ordinality as u(x, n)
      where btrim(coalesce(x, '')) <> ''
    ) d
    where k = 1
    order by n
    limit max
  ) kept
$$;

create or replace function public.profile_v2_from_legacy(ws uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  b record;
  l record;
  kw text[];
  customers text[];
  places text[];
  countryish constant text := '^(uk|u\.k\.|united kingdom|great britain|england|scotland|wales|northern ireland|ireland|usa|us|u\.s\.|united states|canada|australia|new zealand|germany|france|spain|italy|netherlands|belgium|sweden|norway|denmark|finland|switzerland|austria|portugal|poland|india|singapore|uae|united arab emirates|south africa|japan|brazil|mexico)(\s*-?\s*wide)?$';
  bands text[];
begin
  select p.customers, p.locations into b from public.business_profiles p where p.workspace_id = ws;
  select s.target_categories, s.target_locations, s.target_tech, s.min_people, s.max_people into l from public.lead_settings s where s.workspace_id = ws;
  select s.keywords into kw from public.intent_settings s where s.workspace_id = ws;

  -- customerWords(): split on , ; new lines, " and ", " or "; 3-40 characters; at most 12.
  select coalesce(array_agg(x order by n), '{}') into customers
  from (
    select btrim(x) as x, n from regexp_split_to_table(coalesce(b.customers, ''), '[,;\n]| and | or ', 'i') with ordinality as t(x, n)
    where char_length(btrim(x)) between 3 and 40
    order by n limit 12
  ) c;

  places := array(select x from jsonb_array_elements_text(public.profile_clean_list(coalesce(b.locations, '{}') || coalesce(l.target_locations, '{}'))) as e(x));

  if l.min_people is not null or l.max_people is not null then
    bands := array(
      select id from (values ('1-10', 1, 10, 1), ('11-50', 11, 50, 2), ('51-200', 51, 200, 3), ('201-500', 201, 500, 4),
        ('501-1000', 501, 1000, 5), ('1001-5000', 1001, 5000, 6), ('5001-10000', 5001, 10000, 7), ('10001+', 10001, null, 8)) as v(id, lo, hi, n)
      where lo <= coalesce(l.max_people, 2147483647) and coalesce(hi, 2147483647) >= coalesce(l.min_people, 0)
      order by n);
  end if;

  return jsonb_build_object(
    'oneLiner', '',
    'description', '',
    'keywords', public.profile_clean_list(kw),
    'icp', jsonb_build_object(
      'industries', public.profile_clean_list(customers || coalesce(l.target_categories, '{}')),
      'sizes', to_jsonb(coalesce(bands, '{}')),
      'revenue', '[]'::jsonb,
      'regions', public.profile_clean_list(array(select x from unnest(places) as x where lower(x) !~ countryish)),
      'countries', public.profile_clean_list(array(select regexp_replace(x, '\s*-?\s*wide$', '', 'i') from unnest(places) as x where lower(x) ~ countryish)),
      'models', '[]'::jsonb,
      'roles', '[]'::jsonb,
      'techUses', public.profile_clean_list(l.target_tech),
      'techLacks', '[]'::jsonb),
    'pains', '[]'::jsonb,
    'triggers', '[]'::jsonb,
    'competitors', '[]'::jsonb,
    'exclusions', jsonb_build_object('industries', '[]'::jsonb, 'companies', '[]'::jsonb, 'regions', '[]'::jsonb, 'sizes', '[]'::jsonb),
    'markets', '[]'::jsonb,
    'languages', '[]'::jsonb
  );
end;
$$;

update public.business_profiles b
set profile = public.profile_v2_from_legacy(b.workspace_id)
where b.profile = '{}'::jsonb;

-- ---------------------------------------------------------------------------
-- 3. Suggestions with their sources
-- ---------------------------------------------------------------------------

create table if not exists public.business_profile_suggestions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  field text not null check (field in ('oneLiner', 'description', 'keywords', 'icp.industries', 'icp.sizes', 'icp.revenue', 'icp.regions',
    'icp.countries', 'icp.models', 'icp.roles', 'icp.techUses', 'icp.techLacks', 'pains', 'triggers', 'competitors',
    'exclusions.industries', 'exclusions.companies', 'exclusions.regions', 'exclusions.sizes', 'markets', 'languages', 'offers')),
  value jsonb not null check (octet_length(value::text) <= 8192),
  source_url text not null check (char_length(source_url) between 1 and 2000),
  source_snippet text not null check (char_length(source_snippet) between 1 and 400),
  method text not null check (method in ('rules', 'gliner', 'e5', 'qwen', 'cloud', 'extractor')),
  confidence real not null default 0.5 check (confidence between 0 and 1),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'edited', 'dismissed', 'superseded')),
  final_value jsonb check (final_value is null or octet_length(final_value::text) <= 8192),
  request_id uuid references public.job_requests (id) on delete set null,
  created_at timestamptz not null default now(),
  decided_by uuid references auth.users (id) on delete set null,
  decided_at timestamptz
);
create index if not exists business_profile_suggestions_ws_idx on public.business_profile_suggestions (workspace_id, status, created_at desc);

alter table public.business_profile_suggestions enable row level security;
drop policy if exists business_profile_suggestions_read on public.business_profile_suggestions;
create policy business_profile_suggestions_read on public.business_profile_suggestions
  for select to authenticated using (public.is_workspace_member(workspace_id));
revoke all on public.business_profile_suggestions from anon, authenticated;
grant select on public.business_profile_suggestions to authenticated;
grant all on public.business_profile_suggestions to service_role;

-- ---------------------------------------------------------------------------
-- 4. Saving (autosave, decisions) and the re-rank request
-- ---------------------------------------------------------------------------

-- Queues the debounced re-rank unless one is already waiting (it reads the profile when it runs).
create or replace function public.request_profile_rerank(ws uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  r uuid;
begin
  select j.id into r from public.job_requests j
  where j.workspace_id = ws and j.kind = 'profile_rerank' and j.status = 'queued'
  order by j.created_at desc limit 1;
  if r is not null then
    return r;
  end if;
  insert into public.job_requests (workspace_id, kind, payload, requested_by)
  values (ws, 'profile_rerank', '{}'::jsonb,
    coalesce((select auth.uid()), (select m.user_id from public.workspace_members m where m.workspace_id = ws order by (m.role = 'owner') desc, m.created_at limit 1)))
  returning id into r;
  perform public.dispatch_job_request(r);
  return r;
end;
$$;

-- One field's value has the right shape: a text for the two descriptions, else a list of at most 40 short items.
create or replace function public.profile_field_valid(field text, v jsonb)
returns boolean
language sql immutable set search_path = ''
as $$
  select case
    when field = 'oneLiner' then jsonb_typeof(v) = 'string' and char_length(v #>> '{}') <= 300
    when field = 'description' then jsonb_typeof(v) = 'string' and char_length(v #>> '{}') <= 4000
    when field = 'requireBuyerFit' then jsonb_typeof(v) = 'boolean'
    when field in ('keywords', 'icp.industries', 'icp.sizes', 'icp.revenue', 'icp.regions', 'icp.countries', 'icp.models', 'icp.roles',
      'icp.techUses', 'icp.techLacks', 'pains', 'triggers', 'competitors', 'exclusions.industries', 'exclusions.companies',
      'exclusions.regions', 'exclusions.sizes', 'markets', 'languages') then
      jsonb_typeof(v) = 'array' and jsonb_array_length(v) <= 40
      and not exists (
        select 1 from jsonb_array_elements(v) e(x)
        where not ((jsonb_typeof(x) = 'string' and char_length(x #>> '{}') between 1 and 120)
          or (field in ('icp.roles', 'triggers') and jsonb_typeof(x) = 'object' and octet_length(x::text) <= 1000)))
    else false
  end
$$;

/**
 * Saves profile fields ({"icp.industries": [...], "oneLiner": "..."}; cleaned by
 * the caller, packages/leads/src/business-profile/types.ts) and, in the same transaction,
 * decisions on suggestions ([{id, status, final_value}]). Fields the person
 * typed or accepted are remembered in profile_edited. Anyone who can edit the
 * workspace. Asks for a re-rank when the profile changed.
 */
create or replace function public.save_business_profile(ws uuid, fields jsonb, edited boolean default true, decisions jsonb default '[]'::jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  k text;
  v jsonb;
  p jsonb;
  before jsonb;
  marked text[] := '{}';
  d jsonb;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only people who can edit this workspace can change its business profile.' using errcode = '42501';
  end if;
  if fields is null or jsonb_typeof(fields) <> 'object' or (select count(*) from jsonb_object_keys(fields)) > 40 then
    raise exception 'The profile fields are not valid.' using errcode = '22023';
  end if;
  if decisions is null or jsonb_typeof(decisions) <> 'array' or jsonb_array_length(decisions) > 200 then
    raise exception 'The decisions are not valid.' using errcode = '22023';
  end if;
  insert into public.business_profiles (workspace_id, updated_by) values (ws, me) on conflict (workspace_id) do nothing;
  select b.profile into before from public.business_profiles b where b.workspace_id = ws for update;
  p := '{"icp": {}, "exclusions": {}}'::jsonb || coalesce(before, '{}'::jsonb);
  for k, v in select * from jsonb_each(fields) loop
    if not public.profile_field_valid(k, v) then
      raise exception 'The field % is not valid.', k using errcode = '22023';
    end if;
    p := jsonb_set(p, string_to_array(k, '.'), v, true);
    marked := marked || k;
  end loop;
  update public.business_profiles b
  set profile = p,
      profile_edited = case when edited then array(select distinct x from unnest(b.profile_edited || marked) as x order by x) else b.profile_edited end,
      profile_changed_at = case when p is distinct from before then now() else b.profile_changed_at end,
      updated_by = me,
      updated_at = now()
  where b.workspace_id = ws;
  for d in select * from jsonb_array_elements(decisions) loop
    update public.business_profile_suggestions s
    set status = d ->> 'status', final_value = d -> 'final_value', decided_by = me, decided_at = now()
    where s.id = (d ->> 'id')::uuid and s.workspace_id = ws and s.status = 'pending'
      and d ->> 'status' in ('accepted', 'edited', 'dismissed');
  end loop;
  if p is distinct from before then
    perform public.request_profile_rerank(ws);
  end if;
  return p;
end;
$$;

revoke all on function public.profile_clean_list(text[], integer), public.profile_v2_from_legacy(uuid), public.request_profile_rerank(uuid),
  public.profile_field_valid(text, jsonb), public.save_business_profile(uuid, jsonb, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.profile_clean_list(text[], integer), public.profile_v2_from_legacy(uuid), public.request_profile_rerank(uuid),
  public.profile_field_valid(text, jsonb) to service_role;
grant execute on function public.save_business_profile(uuid, jsonb, boolean, jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Job kinds profile_suggest and profile_rerank, added to the kinds as they
--    stand (as in 20261205100000_topic_clusters.sql)
-- ---------------------------------------------------------------------------

do $$
declare
  extra text[] := array['profile_suggest', 'profile_rerank'];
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
  if cardinality(kinds) < 19 or not (kinds @> array['funding_search', 'playbook_run', 'rescore_companies', 'topic_rebuild', 'infra_check']) then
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
-- 6. apply_fit_scores() records the profile exclusion (from its current definition)
-- ---------------------------------------------------------------------------

do $$
declare
  def text := pg_catalog.pg_get_functiondef('public.apply_fit_scores(uuid, jsonb)'::regprocedure);
  patched text;
begin
  if position('profile_excluded' in def) > 0 then
    return;
  end if;
  patched := replace(def, 'case when jsonb_typeof(x.reasons) = ''array'' then x.reasons else ''[]'' end as reasons',
    'case when jsonb_typeof(x.reasons) = ''array'' then x.reasons else ''[]'' end as reasons, '
    || 'left(case jsonb_typeof(x.excluded) when ''object'' then x.excluded ->> ''text'' when ''string'' then x.excluded #>> ''{}'' end, 200) as excluded');
  patched := replace(patched, 'x(id uuid, score integer, reasons jsonb)', 'x(id uuid, score integer, reasons jsonb, excluded jsonb)');
  patched := replace(patched, 'set fit_score = s.score, score_reasons = s.reasons, scored_at = now()',
    'set fit_score = s.score, score_reasons = s.reasons, scored_at = now(), profile_excluded = s.excluded');
  if patched = def or position('profile_excluded = s.excluded' in patched) = 0 or position('excluded jsonb)' in patched) = 0 then
    raise exception 'apply_fit_scores() changed shape; update this migration.';
  end if;
  execute patched;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. AI feature profile_suggest (1 credit): the cloud fallback for profile
--    suggestions, only when the local models' answer fails its checks.
--    Extended from what is there (as 20261202100000_intelligence.sql did).
-- ---------------------------------------------------------------------------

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
    select 'profile_suggest'
  ) x
  where f <> '';
  if coalesce(cardinality(features), 0) < 11 or not (features @> array['intent_match', 'opportunity_explain']) then
    raise exception 'ai_runs_feature_check lists fewer features than expected (%); update this migration.', def;
  end if;
  alter table public.ai_runs drop constraint ai_runs_feature_check;
  execute format('alter table public.ai_runs add constraint ai_runs_feature_check check (feature = any (%L::text[]))', features);
end $$;

do $$
declare
  def text := pg_get_functiondef('public.ai_feature_cost(text)'::regprocedure);
  patched text;
begin
  if def ~ 'profile_suggest' then
    return;
  end if;
  patched := replace(def, $q$when 'opportunity_explain' then 1$q$, $q$when 'opportunity_explain' then 1
    when 'profile_suggest' then 1$q$);
  if patched = def then
    raise exception 'ai_feature_cost() no longer lists opportunity_explain as expected; update this migration.';
  end if;
  execute patched;
end $$;

-- ---------------------------------------------------------------------------
-- 8. Other settings profileTargets() reads ask for a re-rank when they change:
--    offers, the intent keywords and Leads › Settings' scoring targets.
-- ---------------------------------------------------------------------------

create or replace function public.profile_inputs_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid := coalesce(new.workspace_id, old.workspace_id);
begin
  -- Nested, so a table's own columns are only read for that table.
  if tg_op = 'UPDATE' and tg_table_name = 'intent_settings' then
    if new.keywords is not distinct from old.keywords then
      return null;
    end if;
  end if;
  if tg_op = 'UPDATE' and tg_table_name = 'lead_settings' then
    if (new.target_categories, new.target_locations, new.target_tech, new.min_people, new.max_people)
       is not distinct from (old.target_categories, old.target_locations, old.target_tech, old.min_people, old.max_people) then
      return null;
    end if;
  end if;
  if not exists (select 1 from public.workspaces w where w.id = ws) then
    return null;
  end if;
  update public.business_profiles set profile_changed_at = now() where workspace_id = ws;
  perform public.request_profile_rerank(ws);
  return null;
end;
$$;
revoke all on function public.profile_inputs_changed() from public, anon, authenticated;

drop trigger if exists workspace_offers_profile_rerank on public.workspace_offers;
create trigger workspace_offers_profile_rerank after insert or update or delete on public.workspace_offers
  for each row execute function public.profile_inputs_changed();
drop trigger if exists intent_settings_profile_rerank on public.intent_settings;
create trigger intent_settings_profile_rerank after insert or update on public.intent_settings
  for each row execute function public.profile_inputs_changed();
drop trigger if exists lead_settings_profile_rerank on public.lead_settings;
create trigger lead_settings_profile_rerank after update on public.lead_settings
  for each row execute function public.profile_inputs_changed();
