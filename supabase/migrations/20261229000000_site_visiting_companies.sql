-- Companies visiting your website (owner decision 2026-12-07, docs/gaps-2026-12.md answer 15 and
-- docs/site-intent.md "Companies visiting your site"): company level only, with consent.
--
-- The relay (apps/relay/src/reveal.ts) turns a consenting visitor's network into the company behind
-- it while the request is in flight, drops ISPs, carriers, hosts and VPNs, and puts only the
-- company's domain, name and kind on the visitor's events; it never stores the address. Here the
-- sending Mac folds those events into:
--
--   site_companies       one row per workspace and company domain: name, kind, first and last visit,
--                        the lead company once someone adds it, and a dismissal.
--   site_company_pages   the visit summary: page views and visible seconds per site, company, day
--                        and page. No visitor id, no person, no address.
--
-- Webmail and internet providers are never a company (the Directory's duplicate rules): ingestion
-- drops them (site_events.rs), and add_site_company_to_leads refuses them too.
--
-- Per site, off by default: reveal_companies (an Owner or Admin turns it on), reveal_daily_max (free
-- lookups a day, the provider's free allowance) and reveal_paid (paid lookups past the free ones,
-- each held on the team's monthly cap ip_reveal_monthly_cap_usd in the team budget ledger).

alter table public.workspace_sites
  add column reveal_companies boolean not null default false,
  add column reveal_daily_max integer not null default 500 check (reveal_daily_max between 1 and 10000),
  add column reveal_paid boolean not null default false;

comment on column public.workspace_sites.reveal_companies is 'Show the companies of consenting visitors (company level only); 20261229000000.';
comment on column public.workspace_sites.reveal_daily_max is 'Free company lookups a day for the site (UTC).';
comment on column public.workspace_sites.reveal_paid is 'Paid lookups past the free ones, within the team''s monthly cap ip_reveal_monthly_cap_usd.';

create table public.site_companies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  domain text not null check (domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' and char_length(domain) <= 253),
  name text not null check (char_length(name) between 1 and 200),
  kind text not null default 'business' check (kind in ('business', 'education', 'government', 'banking')),
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null,
  company_id uuid references public.companies (id) on delete set null,
  added_by uuid references auth.users (id) on delete set null,
  added_at timestamptz,
  dismissed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, domain)
);
create index site_companies_recent_idx on public.site_companies (workspace_id, last_seen_at desc);
alter table public.site_companies enable row level security;
create policy site_companies_select on public.site_companies for select to authenticated using (public.is_workspace_member(workspace_id));

create table public.site_company_pages (
  site_id uuid not null references public.workspace_sites (id) on delete cascade,
  domain text not null,
  day date not null,
  path text not null check (char_length(path) between 1 and 500),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  page_kind text not null,
  views integer not null default 0 check (views >= 0),
  seconds integer not null default 0 check (seconds >= 0),
  primary key (site_id, domain, day, path)
);
create index site_company_pages_ws_idx on public.site_company_pages (workspace_id, domain, day);
alter table public.site_company_pages enable row level security;
create policy site_company_pages_select on public.site_company_pages for select to authenticated using (public.is_workspace_member(workspace_id));

-- The team's monthly cap for paid lookups, in dollars (Admin › Data sources, Monthly caps).
insert into public.platform_settings (key, value) values ('ip_reveal_monthly_cap_usd', '5'::jsonb)
on conflict (key) do nothing;

-- Turns company reveal on or off for a site, with its free lookups a day and paid lookups. Owner and
-- Admins, as set_site_form_cap; audited. Moving updated_at makes the engine register the site again.
create function public.set_site_reveal(site uuid, on_in boolean, daily_max integer, paid_in boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  s public.workspace_sites;
begin
  select * into s from public.workspace_sites w where w.id = site and w.removed_at is null for update;
  if s.id is null or not public.is_workspace_member(s.workspace_id) then
    raise exception 'Website not found.' using errcode = 'P0002';
  end if;
  if not public.is_team_admin() then
    raise exception 'Only the Owner and Admins can set up websites.' using errcode = '42501';
  end if;
  if daily_max is null or daily_max < 1 or daily_max > 10000 then
    raise exception 'Up to 10,000 free lookups a day, at least 1.' using errcode = '22023';
  end if;
  if s.reveal_companies = coalesce(on_in, false) and s.reveal_daily_max = daily_max and s.reveal_paid = (coalesce(on_in, false) and coalesce(paid_in, false)) then
    return;
  end if;
  update public.workspace_sites set
    reveal_companies = coalesce(on_in, false),
    reveal_daily_max = daily_max,
    reveal_paid = coalesce(on_in, false) and coalesce(paid_in, false),
    updated_at = now()
  where id = site;
  perform public.write_audit(s.workspace_id, 'site.reveal_changed', 'site', site::text,
    jsonb_build_object('on', coalesce(on_in, false), 'daily_max', daily_max, 'paid', coalesce(on_in, false) and coalesce(paid_in, false),
      'was', jsonb_build_object('on', s.reveal_companies, 'daily_max', s.reveal_daily_max, 'paid', s.reveal_paid)));
end;
$$;

-- How strongly a page kind says "buying" (for ordering the list; the same order as the website signals' bands).
create function public.site_page_kind_weight(kind text)
returns integer
language sql immutable set search_path = ''
as $$
  select case kind
    when 'demo' then 5 when 'contact' then 5 when 'pricing' then 4 when 'comparison' then 4 when 'integrations' then 4
    when 'case_study' then 3 when 'security' then 3 when 'docs' then 3 when 'webinar' then 3
    when 'product' then 2 when 'careers' then 0 else 1 end
$$;

-- The companies visiting a workspace's sites in the last `days` days, strongest first: name, domain,
-- kind, page views, visible time, days with a visit, the pages (at most 5, strongest kind first),
-- the page kinds seen, and the lead company when it was added. Dismissed companies are left out.
-- Members of the workspace.
create function public.site_visiting_companies(ws uuid, days integer default 30, max_rows integer default 50)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_since date := (now() - make_interval(days => greatest(1, least(coalesce(days, 30), 400))))::date;
  v_out jsonb;
  v_on boolean;
begin
  if not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  select coalesce(bool_or(s.reveal_companies), false) into v_on from public.workspace_sites s where s.workspace_id = ws and s.removed_at is null;
  with per as (
    select p.domain, sum(p.views)::integer as views, sum(p.seconds)::integer as seconds, count(distinct p.day)::integer as days,
      max(p.day) as last_day, max(public.site_page_kind_weight(p.page_kind)) as strength,
      array_agg(distinct p.page_kind) as kinds
    from public.site_company_pages p
    where p.workspace_id = ws and p.day >= v_since
    group by p.domain
  ), pages as (
    select x.domain, jsonb_agg(jsonb_build_object('path', x.path, 'page_kind', x.page_kind, 'views', x.views, 'days', x.days) order by x.w desc, x.views desc) as pages
    from (
      select p.domain, p.path, max(p.page_kind) as page_kind, sum(p.views)::integer as views, count(distinct p.day)::integer as days,
        max(public.site_page_kind_weight(p.page_kind)) as w,
        row_number() over (partition by p.domain order by max(public.site_page_kind_weight(p.page_kind)) desc, sum(p.views) desc) as rn
      from public.site_company_pages p
      where p.workspace_id = ws and p.day >= v_since
      group by p.domain, p.path
    ) x
    where x.rn <= 5
    group by x.domain
  ), picked as (
    select jsonb_build_object(
      'id', c.id, 'domain', c.domain, 'name', c.name, 'kind', c.kind,
      'first_seen_at', c.first_seen_at, 'last_seen_at', c.last_seen_at,
      'views', per.views, 'seconds', per.seconds, 'days', per.days, 'kinds', to_jsonb(per.kinds),
      'pages', coalesce(pages.pages, '[]'::jsonb),
      'company_id', co.id, 'company_name', co.name) as r,
      per.strength, per.days as d, per.views as v, c.last_seen_at as l
    from public.site_companies c
    join per on per.domain = c.domain
    left join pages on pages.domain = c.domain
    left join public.companies co on co.id = c.company_id
    where c.workspace_id = ws and c.dismissed_at is null
    order by per.strength desc, per.days desc, per.views desc, c.last_seen_at desc
    limit greatest(1, least(coalesce(max_rows, 50), 200))
  )
  select jsonb_build_object(
    'on', v_on,
    'companies', coalesce((select jsonb_agg(r order by strength desc, d desc, v desc, l desc) from picked), '[]'::jsonb),
    'total', (select count(*) from per join public.site_companies c on c.workspace_id = ws and c.domain = per.domain and c.dismissed_at is null)
  ) into v_out;
  return v_out;
end;
$$;

-- "Add company to leads": the visiting company as a lead company (source website_visit), or the one
-- already in Leads with that domain. People on the team who can edit the workspace. Never a webmail
-- or internet provider's domain.
create function public.add_site_company_to_leads(row_id uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  c public.site_companies;
  v_company uuid;
  v_uid uuid := (select auth.uid());
begin
  select * into c from public.site_companies s where s.id = row_id for update;
  if c.id is null or not public.is_workspace_member(c.workspace_id) then
    raise exception 'Company not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(c.workspace_id) then
    raise exception 'Only people on the team can add leads.' using errcode = '42501';
  end if;
  if public.is_free_mail('x@' || c.domain) then
    raise exception 'That domain belongs to a mail or internet provider, not a company.' using errcode = '22023';
  end if;
  select co.id into v_company from public.companies co where co.workspace_id = c.workspace_id and co.domain = c.domain;
  if v_company is null then
    insert into public.companies (workspace_id, name, domain, website, source, created_by)
    values (c.workspace_id, c.name, c.domain, 'https://' || c.domain,
      jsonb_build_object('kind', 'website_visit', 'site_company_id', c.id), v_uid)
    on conflict (workspace_id, domain) where domain is not null do nothing
    returning id into v_company;
    if v_company is null then
      select co.id into v_company from public.companies co where co.workspace_id = c.workspace_id and co.domain = c.domain;
    end if;
  end if;
  update public.site_companies set company_id = v_company, added_by = v_uid, added_at = now(), dismissed_at = null, updated_at = now() where id = c.id;
  perform public.write_audit(c.workspace_id, 'site.company_added', 'company', v_company::text, jsonb_build_object('domain', c.domain));
  return v_company;
end;
$$;

-- Hides a visiting company from the list (it comes back only if someone adds it). Editors.
create function public.dismiss_site_company(row_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c public.site_companies;
begin
  select * into c from public.site_companies s where s.id = row_id;
  if c.id is null or not public.is_workspace_member(c.workspace_id) then
    raise exception 'Company not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(c.workspace_id) then
    raise exception 'Only people on the team can change leads.' using errcode = '42501';
  end if;
  update public.site_companies set dismissed_at = now(), updated_at = now() where id = c.id and dismissed_at is null;
end;
$$;

-- Daily pruning (housekeeping): as before, plus the company visit summary past each site's retention
-- and visiting companies with no visit left that nobody added.
create or replace function public.prune_site_data()
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  n_views integer;
  n_actions integer;
  n_visitors integer;
  n_stats integer;
  n_removed integer;
  n_company_pages integer;
  n_companies integer;
begin
  delete from public.site_page_views p using public.workspace_sites s
  where s.id = p.site_id and p.day < (now() - make_interval(days => s.retention_days))::date;
  get diagnostics n_views = row_count;
  delete from public.site_actions a using public.workspace_sites s
  where s.id = a.site_id and a.occurred_at < now() - make_interval(days => s.retention_days);
  get diagnostics n_actions = row_count;
  delete from public.site_visitors v using public.workspace_sites s
  where s.id = v.site_id and v.contact_id is null and v.last_seen_at < now() - make_interval(days => s.retention_days);
  get diagnostics n_visitors = row_count;
  delete from public.site_daily_stats where day < (now() - interval '400 days')::date;
  get diagnostics n_stats = row_count;
  delete from public.site_company_pages p using public.workspace_sites s
  where s.id = p.site_id and p.day < (now() - make_interval(days => s.retention_days))::date;
  get diagnostics n_company_pages = row_count;
  delete from public.site_companies c
  where c.company_id is null
    and not exists (select 1 from public.site_company_pages p where p.workspace_id = c.workspace_id and p.domain = c.domain);
  get diagnostics n_companies = row_count;
  -- Removed sites whose relay queue is gone (relay_synced_at cleared by the engine after removal), or a month after removal.
  delete from public.workspace_sites where removed_at is not null and (relay_synced_at is null or removed_at < now() - interval '30 days');
  get diagnostics n_removed = row_count;
  return jsonb_build_object('page_views', n_views, 'actions', n_actions, 'visitors', n_visitors, 'stats', n_stats, 'sites', n_removed,
    'company_pages', n_company_pages, 'companies', n_companies);
end;
$$;

revoke all on function public.set_site_reveal(uuid, boolean, integer, boolean), public.site_visiting_companies(uuid, integer, integer),
  public.add_site_company_to_leads(uuid), public.dismiss_site_company(uuid) from public, anon;
grant execute on function public.set_site_reveal(uuid, boolean, integer, boolean), public.site_visiting_companies(uuid, integer, integer),
  public.add_site_company_to_leads(uuid), public.dismiss_site_company(uuid) to authenticated;
revoke execute on function public.prune_site_data() from public, anon, authenticated;
