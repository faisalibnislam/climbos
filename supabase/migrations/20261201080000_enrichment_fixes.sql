-- Enrichment fixes (2026-11-30):
--
-- 1. A "reacher" platform key: Reacher's public address and header secret,
--    so the Mac app (and any worker) reaches the one Reacher on Fly without
--    REACHER_URL in its environment. DataForSEO's slot already exists.
-- 2. One web-search service (packages/leads/src/web-search.ts):
--    web_search_cache keeps every answer by a hash of the query, shared by all
--    workspaces (results are public), so nobody pays twice; web_search_usage
--    is the one meter: each paid search, per workspace and purpose, counted
--    against web_search_monthly_cap. This month's enrichment-log searches are
--    copied in so the cap carries on where it was.
-- 3. BetterContact: paid_lookup_cache keeps each paid answer (and a lookup
--    still running at BetterContact) per workspace, so a lookup is never paid
--    twice; lead_settings.enrich_phone turns on phone lookups (owners only,
--    like paid lookups), priced by the platform setting
--    bettercontact_phone_cost_credits.
-- 4. One tech detector: companies.tech and company_tools agree. Whenever a
--    company's tech changes, the tools in the signal groups are upserted into
--    company_tools; existing companies are backfilled the same way.

-- 1. Reacher's key -----------------------------------------------------------
do $$
declare
  def text;
  providers text[];
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def from pg_catalog.pg_constraint c
  where c.conname = 'platform_secrets_provider_check' and c.conrelid = 'public.platform_secrets'::regclass;
  select array_agg(distinct x.k order by x.k) into providers
  -- The check is either provider in ('a', 'b') or provider = any ('{a,b}'::text[]) (20261130300000).
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as k
    union select unnest(string_to_array((regexp_match(def, '\{([a-z_,]+)\}'))[1], ','))
    union select 'reacher' union select 'dataforseo'
  ) x where x.k is not null and x.k <> '';
  if cardinality(providers) < 9 or not (providers @> array['anthropic', 'companies_house', 'spamhaus_dqs']) then
    raise exception 'platform_secrets_provider_check lists fewer providers than expected (%); update this migration.', def;
  end if;
  alter table public.platform_secrets drop constraint platform_secrets_provider_check;
  execute format('alter table public.platform_secrets add constraint platform_secrets_provider_check check (provider = any (%L::text[]))', providers);
end;
$$;

-- 2. Web search: cache and meter ---------------------------------------------
create table public.web_search_cache (
  key text primary key check (key ~ '^[0-9a-f]{64}$'),
  kind text not null check (kind in ('web', 'news')),
  query text not null check (char_length(query) <= 1000),
  provider text not null check (provider in ('serper', 'brave', 'dataforseo')),
  -- {"results": [...]} for an answer, {"pending": "<DataForSEO task id>"} for a queued search.
  value jsonb not null check (jsonb_typeof(value) = 'object' and octet_length(value::text) <= 400000),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index web_search_cache_expires_idx on public.web_search_cache (expires_at);
alter table public.web_search_cache enable row level security;

create table public.web_search_usage (
  id bigint generated always as identity primary key,
  -- Null for platform work (the Directory's LinkedIn lookups).
  workspace_id uuid references public.workspaces (id) on delete cascade,
  purpose text not null check (purpose in ('website', 'profile', 'company_page', 'news', 'discovery', 'directory')),
  provider text not null check (provider in ('serper', 'brave', 'dataforseo')),
  kind text not null default 'web' check (kind in ('web', 'news')),
  mode text not null default 'live' check (mode in ('live', 'queued')),
  created_at timestamptz not null default now()
);
create index web_search_usage_ws_idx on public.web_search_usage (workspace_id, created_at);
alter table public.web_search_usage enable row level security;
create policy web_search_usage_select on public.web_search_usage for select to authenticated
  using (workspace_id is not null and public.is_workspace_member(workspace_id));

-- What the meter counted so far this month (enrichment's searches), so the cap carries on.
insert into public.web_search_usage (workspace_id, purpose, provider, kind, mode, created_at)
select l.workspace_id,
       case when 'website' = any (l.fields) or l.contact_id is null and l.note ilike '%website%' then 'website'
            when 'socials' = any (l.fields) or l.note ilike '%company page%' then 'company_page'
            else 'profile' end,
       'serper', 'web', 'live', l.created_at
from public.enrichment_log l
where l.source = 'web_search' and l.created_at >= date_trunc('month', now());

-- This month's paid searches for a workspace, by purpose, with the cap, and what a
-- phone lookup costs (for the lead settings page). Members only.
create function public.web_search_usage_month(ws uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select case when public.is_workspace_member(ws) or (select auth.uid()) is null then
    jsonb_build_object(
      'cap', coalesce((select (s.value #>> '{}')::integer from public.platform_settings s
                       where s.key = 'web_search_monthly_cap' and jsonb_typeof(s.value) = 'number'), 300),
      'used', (select count(*) from public.web_search_usage u where u.workspace_id = ws and u.created_at >= date_trunc('month', now())),
      'by_purpose', coalesce((select jsonb_object_agg(p.purpose, p.n) from (
          select u.purpose, count(*) as n from public.web_search_usage u
          where u.workspace_id = ws and u.created_at >= date_trunc('month', now()) group by u.purpose) p), '{}'::jsonb),
      'phone_cost_credits', coalesce((select (s.value #>> '{}')::integer from public.platform_settings s
                                      where s.key = 'bettercontact_phone_cost_credits' and jsonb_typeof(s.value) = 'number'), 10))
  else null end
$$;

-- 3. BetterContact ----------------------------------------------------------
create table public.paid_lookup_cache (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  key text not null check (char_length(key) <= 600),
  value jsonb not null check (jsonb_typeof(value) = 'object' and octet_length(value::text) <= 20000),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (workspace_id, key)
);
create index paid_lookup_cache_expires_idx on public.paid_lookup_cache (expires_at);
alter table public.paid_lookup_cache enable row level security;

alter table public.lead_settings add column enrich_phone boolean not null default false;

create or replace function public.lead_settings_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  -- The service role (worker, admin) has no auth.uid() and isn't limited here.
  if (select auth.uid()) is not null and not public.is_workspace_owner(new.workspace_id) then
    if tg_op = 'INSERT' and (new.allow_paid_lookups or new.monthly_paid_cap_credits <> 0 or new.enrich_phone) then
      raise exception 'Only owners can turn on paid lookups.' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and (new.allow_paid_lookups is distinct from old.allow_paid_lookups
        or new.monthly_paid_cap_credits is distinct from old.monthly_paid_cap_credits
        or new.enrich_phone is distinct from old.enrich_phone) then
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

-- Credits one phone number found costs (BetterContact reserves 10 per lead for a phone).
insert into public.platform_settings (key, value) values ('bettercontact_phone_cost_credits', '10'::jsonb) on conflict (key) do nothing;

-- 4. companies.tech and company_tools agree ----------------------------------
-- The signal group of a tech entry, in the words tools.ts uses (detectStack).
create function public.tech_tool_group(name text, category text)
returns text
language sql immutable set search_path = ''
as $$
  select case
    when lower(name) in ('google ads', 'meta pixel', 'linkedin insight tag', 'tiktok pixel', 'google adsense') then 'ads'
    when category = 'CRM' then 'crm'
    when category = 'Ecommerce' then 'ecommerce'
    when category in ('Scheduling', 'Reservations') then 'booking'
    when category = 'Analytics' then 'analytics'
    when category = 'Advertising' then 'ads'
    when category in ('Email marketing', 'Marketing automation') then 'email'
    when category = 'Live chat' then 'chat'
    when category = 'Hosting' then 'hosting'
    else null end
$$;

-- Tools newly in a company's tech are in company_tools too (seen now). Entries that
-- were already there are left alone, and removals stay with the weekly watch,
-- which counts misses before calling a tool gone.
create function public.sync_company_tools()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if jsonb_typeof(new.tech) <> 'array' then
    return new;
  end if;
  insert into public.company_tools (company_id, workspace_id, name, grp, first_seen, last_seen, missing, removed_at)
  select distinct on (lower(t.name)) new.id, new.workspace_id, left(t.name, 120), t.grp, now(), now(), 0, null
  from (
    select e ->> 'name' as name, public.tech_tool_group(e ->> 'name', e ->> 'category') as grp
    from jsonb_array_elements(new.tech) e
    where jsonb_typeof(e) = 'object'
      and (tg_op = 'INSERT' or jsonb_typeof(old.tech) <> 'array' or not exists (
        select 1 from jsonb_array_elements(old.tech) o where lower(o ->> 'name') = lower(e ->> 'name')))
  ) t
  where t.grp is not null and coalesce(t.name, '') <> ''
  on conflict (company_id, name) do update set grp = excluded.grp, last_seen = now(), missing = 0, removed_at = null;
  return new;
end;
$$;
create trigger companies_sync_tools after insert or update of tech on public.companies
  for each row when (jsonb_typeof(new.tech) = 'array' and jsonb_array_length(new.tech) > 0)
  execute function public.sync_company_tools();

-- Backfill: every company's stored tech, as tools.
insert into public.company_tools (company_id, workspace_id, name, grp, first_seen, last_seen, missing, removed_at)
select distinct on (c.id, lower(e ->> 'name')) c.id, c.workspace_id, left(e ->> 'name', 120),
       public.tech_tool_group(e ->> 'name', e ->> 'category'), coalesce(c.enriched_at, c.updated_at, now()), coalesce(c.enriched_at, c.updated_at, now()), 0, null
from public.companies c, jsonb_array_elements(case when jsonb_typeof(c.tech) = 'array' then c.tech else '[]'::jsonb end) e
where jsonb_typeof(e) = 'object' and coalesce(e ->> 'name', '') <> '' and public.tech_tool_group(e ->> 'name', e ->> 'category') is not null
on conflict (company_id, name) do nothing;

-- And the other way: tools the watch saw that companies.tech doesn't list yet.
update public.companies c set tech = c.tech || t.missing_tools
from (
  select ct.company_id, jsonb_agg(jsonb_build_object('name', ct.name, 'category',
           case ct.grp when 'crm' then 'CRM' when 'ecommerce' then 'Ecommerce' when 'booking' then 'Scheduling' when 'analytics' then 'Analytics'
                       when 'ads' then 'Advertising' when 'email' then 'Email marketing' when 'chat' then 'Live chat' else 'Hosting' end)) as missing_tools
  from public.company_tools ct
  join public.companies c2 on c2.id = ct.company_id
  where ct.removed_at is null
    and not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(c2.tech) = 'array' then c2.tech else '[]'::jsonb end) e where lower(e ->> 'name') = lower(ct.name))
  group by ct.company_id
) t
where c.id = t.company_id and jsonb_typeof(c.tech) = 'array';

-- Privileges -----------------------------------------------------------------
revoke all on public.web_search_cache, public.web_search_usage, public.paid_lookup_cache from anon, authenticated;
grant all on public.web_search_cache, public.web_search_usage, public.paid_lookup_cache to service_role;
grant select on public.web_search_usage to authenticated;
revoke all on function public.web_search_usage_month(uuid), public.tech_tool_group(text, text), public.sync_company_tools() from public, anon, authenticated;
grant execute on function public.web_search_usage_month(uuid) to authenticated, service_role;
grant execute on function public.tech_tool_group(text, text), public.sync_company_tools() to service_role;
