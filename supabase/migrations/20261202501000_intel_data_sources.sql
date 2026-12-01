-- Intelligence engine, step 5 (docs/intelligence-plan.md): Admin › Data sources, and the
-- DataForSEO and Hunter adapters.
--
-- 1. Key slots: hunter (Hunter's API key) and sec_user_agent (the SEC's required
--    "app name and contact email" header, entered like a key so it is set from
--    the Mac app instead of the environment). Both extend the provider list from
--    its current definition.
-- 2. intel_source_status counts requests per month too (Admin › Data sources
--    shows this month's use).
-- 3. intel_provider_spend: what the pay-per-use providers cost this month, as
--    they report it (DataForSEO returns each call's cost in dollars; Hunter
--    charges credits). The worker stops calling a provider at its monthly cap
--    (platform settings dataforseo_monthly_cap_usd and hunter_monthly_cap_credits).
-- 4. company_digital_estimates: DataForSEO's traffic, keyword and backlink
--    estimates per company, always labelled estimated (basis = 'estimated').
--    The company page's Digital presence tab reads them.
-- 5. Switches for the two providers (on, but nothing runs until a key is set)
--    and the caps.
-- 6. admin_data_sources(): one read for the page (Owner and Admins), and
--    admin_set_mention_cap(): each workspace's daily Reddit and LinkedIn
--    search cap (lead_settings.mention_searches_daily_cap), set from the page.

-- Adds values to a text column's "col = any(...)" check, keeping what is there (as in 20261202300000).
create function pg_temp.intel5_extend_check(tbl regclass, con text, col text, additions text[], at_least integer)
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

-- 1. Key slots -------------------------------------------------------------------

select pg_temp.intel5_extend_check('public.platform_secrets', 'platform_secrets_provider_check', 'provider', array['hunter', 'sec_user_agent'], 12);

-- 2. Monthly requests per source --------------------------------------------------

alter table public.intel_source_status
  add column requests_month integer not null default 0 check (requests_month >= 0),
  add column requests_month_start date;

-- 3. Spend of the pay-per-use providers ---------------------------------------------

create table public.intel_provider_spend (
  provider text not null check (provider in ('dataforseo', 'hunter')),
  month date not null check (extract(day from month) = 1),
  requests integer not null default 0 check (requests >= 0),
  -- As the provider reports it: DataForSEO's dollars per call.
  cost_usd numeric(12, 4) not null default 0 check (cost_usd >= 0),
  -- Hunter's credits (1 per email found, 0.5 per verification).
  credits numeric(12, 2) not null default 0 check (credits >= 0),
  updated_at timestamptz not null default now(),
  primary key (provider, month)
);
alter table public.intel_provider_spend enable row level security;
create policy intel_provider_spend_select on public.intel_provider_spend for select to authenticated
  using (public.is_team_admin());

-- 4. Digital presence estimates -------------------------------------------------------

create table public.company_digital_estimates (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  source text not null check (source = 'dataforseo'),
  metric text not null check (metric in ('organic_traffic', 'paid_traffic', 'organic_keywords', 'paid_keywords', 'backlinks', 'referring_domains', 'domain_rank', 'top_keywords')),
  -- Monthly visits (estimated traffic value in visits), counts, or the 0-100 rank. Null for top_keywords.
  value numeric,
  -- top_keywords: [{ keyword, volume, position, url }]; others: what the provider reported alongside.
  detail jsonb not null default '{}' check (octet_length(detail::text) <= 8000),
  -- Never a reported figure: provider models only.
  basis text not null default 'estimated' check (basis = 'estimated'),
  location text check (location is null or char_length(location) <= 60),
  observed_at timestamptz not null default now(),
  primary key (company_id, source, metric)
);
create index company_digital_estimates_workspace_idx on public.company_digital_estimates (workspace_id, observed_at desc);

create trigger company_digital_estimates_links before insert or update on public.company_digital_estimates
  for each row execute function public.same_workspace_links();

alter table public.company_digital_estimates enable row level security;
create policy company_digital_estimates_select on public.company_digital_estimates for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- 5. Switches and caps -------------------------------------------------------------------

insert into public.platform_settings (key, value) values
  ('source_dataforseo_estimates', 'true'::jsonb),
  ('source_hunter', 'true'::jsonb),
  ('dataforseo_monthly_cap_usd', '10'::jsonb),
  ('hunter_monthly_cap_credits', '50'::jsonb)
on conflict (key) do nothing;

-- 6. The page's reads and the mention cap ---------------------------------------------------

-- Every source's run record, this month's web searches by provider and purpose, the paid providers'
-- spend this month, and each workspace's mention cap with today's use. Owner and Admins.
create function public.admin_data_sources()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  month0 date := date_trunc('month', now())::date;
begin
  perform public.require_platform_admin();
  return jsonb_build_object(
    'status', coalesce((select jsonb_agg(jsonb_build_object(
        'source', s.source, 'last_run_at', s.last_run_at, 'last_ok_at', s.last_ok_at, 'last_error', s.last_error, 'usage', s.usage,
        'requests_today', case when s.requests_day = current_date then s.requests_today else 0 end,
        'requests_month', case when s.requests_month_start = month0 then s.requests_month else 0 end) order by s.source)
      from public.intel_source_status s), '[]'),
    'searches', coalesce((select jsonb_agg(jsonb_build_object('provider', x.provider, 'purpose', x.purpose, 'n', x.n) order by x.provider, x.purpose)
      from (select u.provider, u.purpose, count(*)::integer as n from public.web_search_usage u where u.created_at >= month0 group by 1, 2) x), '[]'),
    'spend', coalesce((select jsonb_agg(jsonb_build_object('provider', p.provider, 'requests', p.requests, 'cost_usd', p.cost_usd, 'credits', p.credits))
      from public.intel_provider_spend p where p.month = month0), '[]'),
    'mention_caps', coalesce((select jsonb_agg(jsonb_build_object(
        'workspace_id', w.id, 'name', w.name, 'slug', w.slug,
        'cap', coalesce(l.mention_searches_daily_cap, 25),
        'used_today', (select count(*)::integer from public.web_search_usage u where u.workspace_id = w.id and u.purpose = 'mentions' and u.created_at >= date_trunc('day', now())))
        order by w.name)
      from public.workspaces w left join public.lead_settings l on l.workspace_id = w.id where w.suspended_at is null), '[]')
  );
end;
$$;

create function public.admin_set_mention_cap(ws uuid, cap integer)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin();
begin
  if cap is null or cap < 0 or cap > 500 then
    raise exception 'The daily cap is 0 to 500 searches.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.workspaces w where w.id = ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  insert into public.lead_settings (workspace_id, mention_searches_daily_cap, updated_by, updated_at) values (ws, cap, me, now())
  on conflict (workspace_id) do update set mention_searches_daily_cap = excluded.mention_searches_daily_cap, updated_by = me, updated_at = now();
  return cap;
end;
$$;

-- Privileges --------------------------------------------------------------------------------------
revoke all on public.intel_provider_spend, public.company_digital_estimates from anon, authenticated;
grant select on public.intel_provider_spend, public.company_digital_estimates to authenticated;
grant all on public.intel_provider_spend, public.company_digital_estimates to service_role;
revoke all on function public.admin_data_sources(), public.admin_set_mention_cap(uuid, integer) from public, anon, authenticated;
grant execute on function public.admin_data_sources(), public.admin_set_mention_cap(uuid, integer) to authenticated, service_role;
