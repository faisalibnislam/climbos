-- Intelligence engine, step 2 (docs/intelligence-plan.md): more buying-signal
-- sources and technology history.
--
-- 1. Signal kinds: tender (a tracked company published a tender), financials
--    (growth or decline in reported accounts), mention (Reddit or LinkedIn
--    posts about the company), compliance (certifications, security.txt,
--    consent tools) and competitor (the workspace's competitors on their site
--    or in their stack). Leadership signals also come from team pages,
--    Companies House resignations and appointment news (kind leadership).
-- 2. Detectors for the weekly intent watch: financials, team_page, social
--    (Serper) and compliance.
-- 3. Technology history: company_tools keeps every technology climbOS
--    detects (new groups cms, payments, cdn, security, consent, support and
--    other), with category, vendor, evidence, evidence URL, confidence, who
--    detected it and its current status.
-- 4. company_financials: figures as reported (SEC EDGAR XBRL, Companies House
--    inline XBRL accounts), never estimates.
-- 5. The SAM.gov key slot (admin only), the "mentions" web-search purpose and
--    each workspace's daily cap for it, intel_source_status (each source's
--    last run, cursor and usage, for Admin › Data sources later), and one
--    platform switch per new source (default on).
--
-- Merging with other branches: every list below (check constraints, the
-- default strengths, the detector kinds, save_intent_settings()'s known
-- kinds) is extended from its current definition in the database, never
-- rewritten from a fixed list, so kinds another migration added survive in
-- either order. A later migration that replaces intent_default_strength(),
-- intent_detector_kinds() or save_intent_settings() with a fixed list must
-- keep these kinds (tests/intel-step2.test.ts checks every kind has a
-- default strength).

-- Helpers for this migration only (pg_temp: gone when the session ends) ------

-- Adds values to a text column's "col = any(...)" / "col in (...)" check, keeping what is there.
create function pg_temp.extend_check(tbl regclass, con text, col text, additions text[], at_least integer)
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
create function pg_temp.add_cases(fn regprocedure, anchor text, cases jsonb)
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

-- Adds items to the array literal that starts with `anchor` ("known text[] := array[") in a function.
create function pg_temp.add_to_array(fn regprocedure, anchor text, items text[])
returns void
language plpgsql
as $$
declare
  def text := pg_catalog.pg_get_functiondef(fn);
  extra text := '';
  i text;
begin
  if position(anchor in def) = 0 then
    raise exception '% has no "%"; update this migration.', fn, anchor;
  end if;
  foreach i in array items loop
    if position(quote_literal(i) in def) = 0 then
      extra := extra || quote_literal(i) || ', ';
    end if;
  end loop;
  if extra <> '' then
    execute replace(def, anchor, anchor || extra);
  end if;
end;
$$;

-- 1. Signal kinds -------------------------------------------------------------

select pg_temp.extend_check('public.company_signals', 'company_signals_kind_check', 'kind',
  array['tender', 'financials', 'mention', 'compliance', 'competitor'], 17);

-- Keep in step with DEFAULT_STRENGTH in packages/leads/src/intent/kinds.ts.
select pg_temp.add_cases('public.intent_default_strength(text)'::regprocedure, 'case kind',
  '{"tender": "0.9", "financials": "0.5", "mention": "0.45", "compliance": "0.35", "competitor": "0.6"}');

select pg_temp.add_to_array('public.save_intent_settings(uuid, jsonb, jsonb, text[], boolean)'::regprocedure, 'known text[] := array[',
  array['tender', 'financials', 'mention', 'compliance', 'competitor']);

-- 2. Detectors ----------------------------------------------------------------

select pg_temp.extend_check('public.company_intent_checks', 'company_intent_checks_detector_check', 'detector',
  array['financials', 'team_page', 'social', 'compliance'], 16);

select pg_temp.add_cases('public.intent_detector_kinds(text)'::regprocedure, 'case detector',
  '{"financials": "array[''financials'']", "team_page": "array[''leadership'']", "social": "array[''mention'', ''hiring'', ''leadership'']", "compliance": "array[''compliance'', ''competitor'']"}');

-- 3. Technology history -------------------------------------------------------

select pg_temp.extend_check('public.company_tools', 'company_tools_grp_check', 'grp',
  array['cms', 'payments', 'cdn', 'security', 'consent', 'support', 'other'], 15);

alter table public.company_tools
  -- The detecting rule's own category ("Cookie consent", "Email hosting") and the company behind the product.
  add column category text check (category is null or char_length(category) <= 60),
  add column vendor text check (vendor is null or char_length(vendor) <= 80),
  -- What the detection rests on (the script URL, markup, header, cookie or DNS record) and the page it was on.
  add column evidence text check (evidence is null or char_length(evidence) <= 300),
  add column evidence_url text check (evidence_url is null or (char_length(evidence_url) <= 2000 and evidence_url ~ '^https?://')),
  add column confidence real check (confidence is null or (confidence >= 0 and confidence <= 1)),
  add column detected_by text not null default 'website' check (detected_by in ('website', 'webappanalyzer', 'dns', 'github')),
  -- active: seen on the last check; unconfirmed: missing from the last check(s) but not yet called gone; removed.
  add column status text generated always as (case when removed_at is not null then 'removed' when missing > 0 then 'unconfirmed' else 'active' end) stored;

-- "Which of our companies use X" (and competitor tools), current ones only.
create index company_tools_name_idx on public.company_tools (workspace_id, lower(name)) where removed_at is null;

-- The tool group of a tech entry: the signal groups, and "other" for every other technology (history only).
create or replace function public.tech_tool_group(name text, category text)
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
    when category in ('CMS', 'Website builder', 'Page builder') then 'cms'
    when category = 'Payments' then 'payments'
    when category = 'CDN' then 'cdn'
    when category = 'Security' then 'security'
    when category = 'Cookie consent' then 'consent'
    when category = 'Helpdesk' then 'support'
    when coalesce(name, '') <> '' then 'other'
    else null end
$$;

-- companies.tech -> company_tools, now with the category and who detected it (DNS records, GitHub, the site).
create or replace function public.sync_company_tools()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if jsonb_typeof(new.tech) <> 'array' then
    return new;
  end if;
  insert into public.company_tools (company_id, workspace_id, name, grp, first_seen, last_seen, missing, removed_at, category, detected_by)
  select distinct on (lower(t.name)) new.id, new.workspace_id, left(t.name, 120), t.grp, now(), now(), 0, null, left(t.category, 60), t.detected_by
  from (
    select e ->> 'name' as name, e ->> 'category' as category, public.tech_tool_group(e ->> 'name', e ->> 'category') as grp,
           case when e ->> 'source' in ('dns', 'github') then e ->> 'source' else 'website' end as detected_by
    from jsonb_array_elements(new.tech) e
    where jsonb_typeof(e) = 'object'
      and (tg_op = 'INSERT' or jsonb_typeof(old.tech) <> 'array' or not exists (
        select 1 from jsonb_array_elements(old.tech) o where lower(o ->> 'name') = lower(e ->> 'name')))
  ) t
  where t.grp is not null and coalesce(t.name, '') <> ''
  on conflict (company_id, name) do update set grp = excluded.grp, last_seen = now(), missing = 0, removed_at = null,
    category = coalesce(excluded.category, company_tools.category);
  return new;
end;
$$;

-- Backfill: the technologies already in companies.tech that weren't in a signal group, and who detected each.
insert into public.company_tools (company_id, workspace_id, name, grp, first_seen, last_seen, missing, removed_at, category, detected_by)
select distinct on (c.id, lower(e ->> 'name')) c.id, c.workspace_id, left(e ->> 'name', 120),
       public.tech_tool_group(e ->> 'name', e ->> 'category'), coalesce(c.enriched_at, c.updated_at, now()), coalesce(c.enriched_at, c.updated_at, now()), 0, null,
       left(e ->> 'category', 60), case when e ->> 'source' in ('dns', 'github') then e ->> 'source' else 'website' end
from public.companies c, jsonb_array_elements(case when jsonb_typeof(c.tech) = 'array' then c.tech else '[]'::jsonb end) e
where jsonb_typeof(e) = 'object' and coalesce(e ->> 'name', '') <> ''
on conflict (company_id, name) do update set category = coalesce(company_tools.category, excluded.category), detected_by = excluded.detected_by;

-- 4. Reported financials --------------------------------------------------------

create table public.company_financials (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  source text not null check (source in ('sec_edgar', 'companies_house')),
  metric text not null check (metric in ('revenue', 'net_income', 'total_assets', 'net_assets', 'total_assets_less_current_liabilities', 'current_assets', 'cash')),
  -- Null for a balance-sheet figure (a point in time).
  period_start date,
  period_end date not null,
  fiscal_year smallint,
  value numeric not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  -- Only figures the company reported. Estimates (DataForSEO, models) never go in this table.
  basis text not null default 'reported' check (basis = 'reported'),
  form text check (form is null or char_length(form) <= 60),
  filed date,
  concept text not null check (char_length(concept) between 1 and 200),
  -- SEC accession number or Companies House transaction id.
  filing_id text check (filing_id is null or char_length(filing_id) <= 100),
  source_url text not null check (char_length(source_url) <= 2000 and source_url ~ '^https?://'),
  observed_at timestamptz not null default now()
);
create unique index company_financials_period_idx on public.company_financials (company_id, source, metric, period_end, coalesce(period_start, '0001-01-01'::date));
create index company_financials_workspace_idx on public.company_financials (workspace_id, company_id);

create trigger company_financials_links before insert or update on public.company_financials
  for each row execute function public.same_workspace_links();

alter table public.company_financials enable row level security;
create policy company_financials_select on public.company_financials for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- 5. Keys, search purpose, caps, source status ----------------------------------

select pg_temp.extend_check('public.platform_secrets', 'platform_secrets_provider_check', 'provider', array['sam_gov'], 11);
select pg_temp.extend_check('public.web_search_usage', 'web_search_usage_purpose_check', 'purpose', array['mentions'], 7);

-- Reddit and LinkedIn searches (purpose "mentions") a workspace may run per day, inside its monthly web-search cap.
alter table public.lead_settings
  add column mention_searches_daily_cap smallint not null default 25 check (mention_searches_daily_cap between 0 and 500);

-- Each intelligence source's last run: when, how it went, where to carry on, and what it used. Worker writes; Owners and Admins read.
create table public.intel_source_status (
  source text primary key check (source ~ '^[a-z0-9_]{1,40}$'),
  last_run_at timestamptz,
  last_ok_at timestamptz,
  last_error text check (last_error is null or char_length(last_error) <= 300),
  -- Where the next run carries on (a timestamp or a token), per source.
  cursor jsonb not null default '{}' check (jsonb_typeof(cursor) = 'object' and octet_length(cursor::text) <= 4000),
  -- The last run's usage: { requests, retries, failures, rate_limited, items, kept }.
  usage jsonb not null default '{}' check (jsonb_typeof(usage) = 'object' and octet_length(usage::text) <= 2000),
  requests_today integer not null default 0 check (requests_today >= 0),
  requests_day date
);
alter table public.intel_source_status enable row level security;
create policy intel_source_status_select on public.intel_source_status for select to authenticated
  using (public.platform_admin_role() in ('owner', 'admin'));

-- One switch per new source (Admin › Settings › Sources), default on. SAM.gov also needs its key.
insert into public.platform_settings (key, value) values
  ('source_tenders_sam_gov', 'true'::jsonb),
  ('source_tenders_ted', 'true'::jsonb),
  ('source_tenders_find_a_tender', 'true'::jsonb),
  ('source_tenders_contracts_finder', 'true'::jsonb),
  ('source_financials', 'true'::jsonb),
  ('source_team_pages', 'true'::jsonb),
  ('source_social_mentions', 'true'::jsonb),
  ('source_compliance', 'true'::jsonb)
on conflict (key) do nothing;

-- Privileges --------------------------------------------------------------------
revoke all on public.company_financials, public.intel_source_status from anon, authenticated;
grant select on public.company_financials, public.intel_source_status to authenticated;
grant all on public.company_financials, public.intel_source_status to service_role;
