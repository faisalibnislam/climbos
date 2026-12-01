-- Technology filters, versions and gaps (1.1.02; docs/intelligence-reference.md "Technology").
--
--  1. company_tools gains every group a technology belongs to (grps: HubSpot is
--     CRM as well as marketing automation) and the version the page showed,
--     with its evidence, confidence and lifecycle status (current, outdated,
--     eol: packages/leads/src/tech-lifecycle.ts).
--  2. companies gains when climbOS last read the site for technology and how
--     many pages (tech_read_at, tech_pages; "unread is not missing"), and two
--     summaries kept by a trigger on company_tools: tech_groups (the groups of
--     the tools in use) and tech_outdated (the worst sure version status), so
--     the filters below need no join at 50k+ companies.
--  3. The Companies filter (companies_matching(), patched as it stands now):
--     tech_any, tech_all, tech_none (comma-separated names), tech_missing
--     (comma-separated gap keys) and tech_outdated (any | eol). A company whose
--     site wasn't read never counts as missing a category or not using a tool.
--     Saved searches store the same keys, so they work there too.
--  4. Monitoring rules: technologies_all, technologies_none, tech_missing and
--     tech_outdated beside the existing technologies (monitor_clean() and
--     monitor_allows(), patched as they stand now).
--  5. tech_names(ws): known technologies with company counts, for the filters'
--     autocomplete.
--  6. company_infra: the Infrastructure tab (TLS certificate, server, CDN,
--     redirects, HTTP to HTTPS, HSTS, subdomains), written by the weekly watch
--     and the infra_check job.
--  7. companies.tech -> company_tools carries versions.
--  8. Job kind infra_check (Check now on the Infrastructure tab).

-- ---------------------------------------------------------------------------
-- 1. Versions and groups on company_tools
-- ---------------------------------------------------------------------------

alter table public.company_tools
  add column grps text[] check (grps is null or cardinality(grps) <= 15),
  add column version text check (version is null or (char_length(version) between 1 and 40)),
  add column version_status text check (version_status is null or version_status in ('current', 'outdated', 'eol')),
  add column version_evidence text check (version_evidence is null or char_length(version_evidence) <= 300),
  add column version_confidence real check (version_confidence is null or (version_confidence >= 0 and version_confidence <= 1)),
  add column version_seen_at timestamptz;

-- The gap keys the filters, monitoring rules and gap opportunities use, and the tool group each one means.
-- Keep in step with TECH_GAP_GROUP in packages/leads/src/intel/gaps.ts (tests/tech-filters.test.ts checks).
create function public.tech_gap_group(gap text)
returns text
language sql immutable set search_path = ''
as $$
  select case gap
    when 'analytics' then 'analytics'
    when 'crm' then 'crm'
    when 'marketing_automation' then 'email'
    when 'live_chat' then 'chat'
    when 'consent' then 'consent'
    when 'booking' then 'booking'
    when 'helpdesk' then 'support'
    when 'advertising' then 'ads'
    when 'ecommerce' then 'ecommerce'
    when 'payments' then 'payments'
    when 'cdn' then 'cdn'
    else null end
$$;

-- A comma-separated filter value as a list: trimmed, lower-cased, without repeats, at most 20.
create function public.tech_filter_list(v text)
returns text[]
language sql immutable set search_path = ''
as $$
  select coalesce(array(
    select distinct lower(btrim(x)) from unnest(string_to_array(left(coalesce(v, ''), 2000), ',')) x
    where btrim(x) <> '' and char_length(btrim(x)) <= 120
    limit 20), '{}')
$$;

-- The groups a comma-separated list of gap keys means; null when any key is unknown (then nothing matches).
create function public.tech_gap_groups(v text)
returns text[]
language sql immutable set search_path = ''
as $$
  select case when bool_and(public.tech_gap_group(g) is not null) then array_agg(public.tech_gap_group(g)) end
  from unnest(public.tech_filter_list(v)) g
$$;

-- ---------------------------------------------------------------------------
-- 2. When the site was read, and the summaries
-- ---------------------------------------------------------------------------

alter table public.companies
  add column tech_read_at timestamptz,
  add column tech_pages smallint check (tech_pages is null or tech_pages between 0 and 100),
  add column tech_groups text[] not null default '{}',
  add column tech_outdated text check (tech_outdated is null or tech_outdated in ('outdated', 'eol'));

create index companies_workspace_tech_outdated_idx on public.companies (workspace_id, tech_outdated) where tech_outdated is not null;

-- The summaries for one company, from its tools in use. A version counts only when read with
-- confidence 0.6 or more (a guess never makes a company "outdated").
create function public.company_tech_summary(company uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  g text[];
  o text;
begin
  select coalesce(array(
           select distinct x from public.company_tools t, unnest(array[t.grp] || coalesce(t.grps, '{}')) x
           where t.company_id = company and t.removed_at is null and x <> 'other' order by x), '{}'),
         (select case when bool_or(t.version_status = 'eol') then 'eol' when bool_or(t.version_status = 'outdated') then 'outdated' end
          from public.company_tools t
          where t.company_id = company and t.removed_at is null and coalesce(t.version_confidence, 0) >= 0.6)
    into g, o;
  update public.companies c set tech_groups = g, tech_outdated = o
  where c.id = company and (c.tech_groups is distinct from g or c.tech_outdated is distinct from o);
end;
$$;
revoke all on function public.company_tech_summary(uuid) from public, anon, authenticated;

create function public.company_tools_summary()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    perform public.company_tech_summary(old.company_id);
    return old;
  end if;
  if tg_op = 'INSERT' or new.grp is distinct from old.grp or new.grps is distinct from old.grps or new.removed_at is distinct from old.removed_at
     or new.version_status is distinct from old.version_status or new.version_confidence is distinct from old.version_confidence then
    perform public.company_tech_summary(new.company_id);
  end if;
  return new;
end;
$$;
create trigger company_tools_summary after insert or update or delete on public.company_tools
  for each row execute function public.company_tools_summary();
revoke all on function public.company_tools_summary() from public, anon, authenticated;

-- Members edit companies, but the summaries are the database's: keep them as they were.
create function public.companies_tech_guard()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.tech_groups := '{}';
    new.tech_outdated := null;
  else
    new.tech_groups := old.tech_groups;
    new.tech_outdated := old.tech_outdated;
  end if;
  return new;
end;
$$;
create trigger companies_tech_guard before insert or update on public.companies
  for each row execute function public.companies_tech_guard();

-- Backfill: the site was read when the weekly watch checked its tools, or enrichment stored tools it
-- found on the site (the page count isn't known for those). A company whose tech is empty stays unread.
update public.companies c set tech_read_at = k.checked_at, tech_pages = 1
from public.company_intent_checks k
where k.company_id = c.id and k.detector = 'tools' and k.error is null and c.tech_read_at is null;
update public.companies c set tech_read_at = coalesce(c.enriched_at, c.updated_at)
where c.tech_read_at is null and c.enriched_at is not null and jsonb_typeof(c.tech) = 'array'
  and exists (select 1 from jsonb_array_elements(c.tech) e where jsonb_typeof(e) = 'object' and coalesce(e ->> 'source', 'website') not in ('dns', 'github'));
update public.companies c set tech_groups = s.g
from (
  select t.company_id, array_agg(distinct x order by x) as g
  from public.company_tools t, unnest(array[t.grp] || coalesce(t.grps, '{}')) x
  where t.removed_at is null and x <> 'other'
  group by t.company_id
) s
where s.company_id = c.id;

-- ---------------------------------------------------------------------------
-- 3. The Companies filter, added to companies_matching() as it stands now
-- ---------------------------------------------------------------------------

do $$
declare
  def text;
  patched text;
  anchor constant text := E'where c.workspace_id = ws\n';
  clause constant text := E'where c.workspace_id = ws\n'
    -- Uses any of: an index scan on company_tools_name_idx, hashed.
    || E'      and (coalesce(v_f ->> ''tech_any'', '''') = '''' or c.id in (\n'
    || E'        select t.company_id from public.company_tools t\n'
    || E'        where t.workspace_id = ws and t.removed_at is null and lower(t.name) = any (public.tech_filter_list(v_f ->> ''tech_any''))))\n'
    -- Uses all of.
    || E'      and (coalesce(v_f ->> ''tech_all'', '''') = '''' or c.id in (\n'
    || E'        select t.company_id from public.company_tools t\n'
    || E'        where t.workspace_id = ws and t.removed_at is null and lower(t.name) = any (public.tech_filter_list(v_f ->> ''tech_all''))\n'
    || E'        group by t.company_id having count(distinct lower(t.name)) = cardinality(public.tech_filter_list(v_f ->> ''tech_all''))))\n'
    -- Doesn''t use: only companies whose site was read.
    || E'      and (coalesce(v_f ->> ''tech_none'', '''') = '''' or (c.tech_read_at is not null and c.id not in (\n'
    || E'        select t.company_id from public.company_tools t\n'
    || E'        where t.workspace_id = ws and t.removed_at is null and lower(t.name) = any (public.tech_filter_list(v_f ->> ''tech_none'')))))\n'
    -- Missing every chosen category: only companies whose site was read (unread is not missing).
    || E'      and (coalesce(v_f ->> ''tech_missing'', '''') = '''' or (c.tech_read_at is not null\n'
    || E'        and public.tech_gap_groups(v_f ->> ''tech_missing'') is not null and not (c.tech_groups && public.tech_gap_groups(v_f ->> ''tech_missing''))))\n'
    -- A version outdated (or past its end of life).
    || E'      and (coalesce(v_f ->> ''tech_outdated'', '''') not in (''any'', ''eol'') or (c.tech_outdated is not null\n'
    || E'        and (v_f ->> ''tech_outdated'' = ''any'' or c.tech_outdated = ''eol'')))\n';
begin
  def := pg_catalog.pg_get_functiondef('public.companies_matching(uuid, jsonb)'::regprocedure);
  if position('tech_filter_list' in def) > 0 then
    return;
  end if;
  if position(anchor in def) = 0 or position('v_f' in def) = 0 then
    raise exception 'companies_matching() no longer reads as expected; update this migration.';
  end if;
  patched := overlay(def placing clause from position(anchor in def) for char_length(anchor));
  execute patched;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Monitoring rules
-- ---------------------------------------------------------------------------

do $$
declare
  def text;
  patched text;
  list_from constant text := $q$elsif k in ('lists', 'companies', 'topics', 'industries', 'locations', 'technologies', 'categories', 'competitors') then$q$;
  list_to constant text := $q$elsif k in ('lists', 'companies', 'topics', 'industries', 'locations', 'technologies', 'categories', 'competitors', 'technologies_all', 'technologies_none', 'tech_missing') then$q$;
  check_from constant text := $q$        if k = 'categories' and item !~ '^[a-z_]{1,30}$' then$q$;
  check_to constant text := $q$        if k = 'tech_missing' and public.tech_gap_group(item) is null then
          raise exception 'Unknown technology category.' using errcode = '22023';
        end if;
        if k = 'categories' and item !~ '^[a-z_]{1,30}$' then$q$;
  else_from constant text := $q$    else
      raise exception 'Unknown monitoring rule "%".', k using errcode = '22023';$q$;
  else_to constant text := $q$    elsif k = 'tech_outdated' then
      if v #>> '{}' not in ('any', 'eol') then
        raise exception 'Outdated versions are any or eol.' using errcode = '22023';
      end if;
      out := out || jsonb_build_object(k, v);
    else
      raise exception 'Unknown monitoring rule "%".', k using errcode = '22023';$q$;
begin
  def := pg_catalog.pg_get_functiondef('public.monitor_clean(jsonb)'::regprocedure);
  if position('tech_missing' in def) = 0 then
    if position(list_from in def) = 0 or position(check_from in def) = 0 or position(else_from in def) = 0 then
      raise exception 'monitor_clean() no longer reads as expected; update this migration.';
    end if;
    patched := replace(replace(replace(def, list_from, list_to), check_from, check_to), else_from, else_to);
    execute patched;
  end if;
end;
$$;

do $$
declare
  def text;
  anchor constant text := $q$  if jsonb_array_length(coalesce(m -> 'topics', '[]')) > 0 and not exists ($q$;
  clause constant text := $q$  if jsonb_array_length(coalesce(m -> 'technologies_all', '[]')) > 0 and (
       select count(distinct lower(t.name)) from public.company_tools t
       where t.company_id = c.id and t.removed_at is null
         and lower(t.name) in (select lower(x) from jsonb_array_elements_text(m -> 'technologies_all') x))
     < (select count(distinct lower(x)) from jsonb_array_elements_text(m -> 'technologies_all') x) then
    return false;
  end if;
  -- Doesn't use, missing categories: only companies whose site was read (unread is not missing).
  if jsonb_array_length(coalesce(m -> 'technologies_none', '[]')) > 0 and (c.tech_read_at is null or exists (
       select 1 from public.company_tools t
       where t.company_id = c.id and t.removed_at is null
         and lower(t.name) in (select lower(x) from jsonb_array_elements_text(m -> 'technologies_none') x))) then
    return false;
  end if;
  if jsonb_array_length(coalesce(m -> 'tech_missing', '[]')) > 0 and (c.tech_read_at is null or exists (
       select 1 from jsonb_array_elements_text(m -> 'tech_missing') gap
       where public.tech_gap_group(gap) is null or public.tech_gap_group(gap) = any (c.tech_groups))) then
    return false;
  end if;
  if coalesce(m ->> 'tech_outdated', '') in ('any', 'eol') and (c.tech_outdated is null or (m ->> 'tech_outdated' = 'eol' and c.tech_outdated <> 'eol')) then
    return false;
  end if;
$q$;
begin
  def := pg_catalog.pg_get_functiondef('public.monitor_allows(uuid, uuid, boolean)'::regprocedure);
  if position('tech_missing' in def) > 0 then
    return;
  end if;
  if position(anchor in def) = 0 then
    raise exception 'monitor_allows() no longer reads as expected; update this migration.';
  end if;
  execute overlay(def placing clause || anchor from position(anchor in def) for char_length(anchor));
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Known technologies, for the autocomplete
-- ---------------------------------------------------------------------------

create function public.tech_names(ws uuid, lim integer default 1000)
returns table (name text, companies bigint)
language sql stable security definer set search_path = ''
as $$
  select min(t.name), count(distinct t.company_id)
  from public.company_tools t
  where t.workspace_id = ws and t.removed_at is null and public.is_workspace_member(ws)
  group by lower(t.name)
  order by 2 desc, 1
  limit least(greatest(coalesce(lim, 1000), 1), 2000)
$$;
revoke all on function public.tech_names(uuid, integer) from public, anon;
grant execute on function public.tech_names(uuid, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Infrastructure
-- ---------------------------------------------------------------------------

create table public.company_infra (
  company_id uuid primary key references public.companies (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  checked_at timestamptz not null default now(),
  -- The home page's address after redirects.
  url text check (url is null or (char_length(url) <= 2000 and url ~ '^https?://')),
  -- Served over HTTPS with a certificate the TLS check accepted.
  https boolean,
  -- http:// answered with a redirect to https:// (null: not checked or no answer).
  http_redirects boolean,
  -- Strict-Transport-Security: { max_age, include_subdomains, preload } or null when not sent.
  hsts jsonb check (hsts is null or (jsonb_typeof(hsts) = 'object' and octet_length(hsts::text) <= 300)),
  server text check (server is null or char_length(server) <= 120),
  cdn text check (cdn is null or char_length(cdn) <= 60),
  previous_cdn text check (previous_cdn is null or char_length(previous_cdn) <= 60),
  cdn_changed_at timestamptz,
  -- [{ url, status }] from the first address to the home page.
  redirects jsonb not null default '[]' check (jsonb_typeof(redirects) = 'array' and jsonb_array_length(redirects) <= 10),
  -- { issuer, subject, valid_from, valid_to, sans, authorized, error, protocol } or null when no TLS answer.
  tls jsonb check (tls is null or (jsonb_typeof(tls) = 'object' and octet_length(tls::text) <= 12000)),
  -- [{ name, sources: [crtsh|dns|wayback|certificate] }]
  subdomains jsonb not null default '[]' check (jsonb_typeof(subdomains) = 'array' and jsonb_array_length(subdomains) <= 200),
  error text check (error is null or char_length(error) <= 300)
);
create index company_infra_workspace_idx on public.company_infra (workspace_id, checked_at);
alter table public.company_infra enable row level security;
create policy company_infra_select on public.company_infra for select to authenticated
  using (public.is_workspace_member(workspace_id));
revoke all on public.company_infra from anon, authenticated;
grant select on public.company_infra to authenticated;
grant all on public.company_infra to service_role;

-- ---------------------------------------------------------------------------
-- 7. companies.tech -> company_tools with versions
-- ---------------------------------------------------------------------------

do $$
declare
  def text;
  patched text;
  pairs text[][] := array[
    array['insert into public.company_tools (company_id, workspace_id, name, grp, first_seen, last_seen, missing, removed_at, category, detected_by)
  select distinct on (lower(t.name)) new.id, new.workspace_id, left(t.name, 120), t.grp, now(), now(), 0, null, left(t.category, 60), t.detected_by',
          'insert into public.company_tools (company_id, workspace_id, name, grp, first_seen, last_seen, missing, removed_at, category, detected_by,
    version, version_status, version_confidence, version_seen_at)
  select distinct on (lower(t.name)) new.id, new.workspace_id, left(t.name, 120), t.grp, now(), now(), 0, null, left(t.category, 60), t.detected_by,
    t.version, t.version_status, t.version_confidence, case when t.version is not null then now() end'],
    array['           case when e ->> ''source'' in (''dns'', ''github'') then e ->> ''source'' else ''website'' end as detected_by',
          '           case when e ->> ''source'' in (''dns'', ''github'') then e ->> ''source'' else ''website'' end as detected_by,
           case when e ->> ''version'' ~ ''^[0-9][0-9A-Za-z.-]{0,39}$'' then e ->> ''version'' end as version,
           case when e ->> ''versionStatus'' in (''current'', ''outdated'', ''eol'') and e ->> ''version'' ~ ''^[0-9]'' then e ->> ''versionStatus'' end as version_status,
           case when e ->> ''version'' ~ ''^[0-9]'' and jsonb_typeof(e -> ''versionConfidence'') = ''number'' then least(1, greatest(0, (e ->> ''versionConfidence'')::real)) end as version_confidence'],
    array['select 1 from jsonb_array_elements(old.tech) o where lower(o ->> ''name'') = lower(e ->> ''name'')))',
          'select 1 from jsonb_array_elements(old.tech) o where lower(o ->> ''name'') = lower(e ->> ''name'')
          and o ->> ''version'' is not distinct from e ->> ''version'' and o ->> ''versionStatus'' is not distinct from e ->> ''versionStatus''))'],
    array['    category = coalesce(excluded.category, company_tools.category);',
          '    category = coalesce(excluded.category, company_tools.category),
    version = coalesce(excluded.version, company_tools.version),
    version_status = case when excluded.version is not null then excluded.version_status else company_tools.version_status end,
    version_confidence = case when excluded.version is not null then excluded.version_confidence else company_tools.version_confidence end,
    version_seen_at = case when excluded.version is not null then now() else company_tools.version_seen_at end;']
  ];
  p text[];
begin
  def := pg_catalog.pg_get_functiondef('public.sync_company_tools()'::regprocedure);
  if position('version_status' in def) > 0 then
    return;
  end if;
  patched := def;
  foreach p slice 1 in array pairs loop
    if position(p[1] in patched) = 0 then
      raise exception 'sync_company_tools() no longer reads as expected (%); update this migration.', left(p[1], 60);
    end if;
    patched := replace(patched, p[1], p[2]);
  end loop;
  execute patched;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Job kind "infra_check", added to the kinds as they stand (as in 20261205100000_topic_clusters.sql)
-- ---------------------------------------------------------------------------

do $$
declare
  extra text[] := array['infra_check'];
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
  if cardinality(kinds) < 17 or not (kinds @> array['funding_search', 'playbook_run', 'rescore_companies', 'topic_rebuild']) then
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
