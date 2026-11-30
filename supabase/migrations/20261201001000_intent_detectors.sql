-- Buying intent, part 2: what the detectors keep between runs.
--
-- 1. company_tools: the tools each company's site shows (CRM, e-commerce,
--    booking, analytics, ads, email, chat, hosting), over time: when first and
--    last seen, how many checks in a row it was missing, and when it was
--    taken off. Members read it (the company page); the worker writes it.
-- 2. company_intent_checks: when each detector last looked at a company
--    (sec, companies_house, npi, news, tools), so the weekly run is resumable
--    and each company is looked at once a week per detector. Worker only.
-- 3. intent_watch_targets(): the companies a detector should look at now: on
--    an open deal or in a list, or already warm, in active workspaces that
--    haven't turned that kind off, not checked by that detector since
--    `stale`; at most `per_workspace` per workspace, the least recently
--    checked first. Service role only.

create table public.company_tools (
  company_id uuid not null references public.companies (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  grp text not null check (grp in ('crm', 'ecommerce', 'booking', 'analytics', 'ads', 'email', 'chat', 'hosting')),
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  missing smallint not null default 0 check (missing >= 0),
  removed_at timestamptz,
  primary key (company_id, name)
);
create index company_tools_workspace_idx on public.company_tools (workspace_id);
alter table public.company_tools enable row level security;
create policy company_tools_select on public.company_tools for select to authenticated
  using (public.is_workspace_member(workspace_id));

create table public.company_intent_checks (
  company_id uuid not null references public.companies (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  detector text not null check (detector in ('sec', 'companies_house', 'npi', 'news', 'tools')),
  checked_at timestamptz not null default now(),
  -- What the detector found out about the company for next time (e.g. { cik }).
  state jsonb not null default '{}' check (jsonb_typeof(state) = 'object' and octet_length(state::text) <= 2000),
  error text check (error is null or char_length(error) <= 300),
  primary key (company_id, detector)
);
create index company_intent_checks_workspace_idx on public.company_intent_checks (workspace_id, detector, checked_at);
alter table public.company_intent_checks enable row level security;
-- No policies: only the service role reads and writes checks.

-- Which signal kind each detector produces, for a workspace's "watch" switches.
create function public.intent_detector_kinds(detector text)
returns text[]
language sql immutable set search_path = ''
as $$
  select case detector
    when 'sec' then array['funding', 'leadership']
    when 'companies_house' then array['leadership']
    when 'npi' then array['expansion']
    when 'news' then array['news', 'funding', 'expansion', 'leadership']
    when 'tools' then array['tool_change', 'advertising']
  end
$$;

create function public.intent_watch_targets(detector text, per_workspace integer, total integer, stale interval)
returns table (
  workspace_id uuid, company_id uuid, name text, domain text, website text, city text, address text, postcode text,
  country text, category text, facts jsonb, hiring jsonb, state jsonb, known_cities text[]
)
language sql stable security definer set search_path = ''
as $$
  with watched as (
    select c.*, k.checked_at as last_checked, coalesce(k.state, '{}'::jsonb) as check_state
    from public.companies c
    join public.workspaces w on w.id = c.workspace_id and w.suspended_at is null
    left join public.intent_settings s on s.workspace_id = c.workspace_id
    left join public.company_intent_checks k on k.company_id = c.id and k.detector = intent_watch_targets.detector
    where (k.checked_at is null or k.checked_at < now() - stale)
      -- A detector runs unless the workspace turned off every kind it finds.
      and exists (
        select 1 from unnest(public.intent_detector_kinds(intent_watch_targets.detector)) dk(kind)
        where coalesce((s.watch ->> dk.kind)::boolean, true)
      )
      and (exists (select 1 from public.deals d where d.company_id = c.id and d.workspace_id = c.workspace_id and d.stage in ('lead', 'qualified', 'booked'))
           or exists (select 1 from public.lead_list_members m where m.company_id = c.id and m.workspace_id = c.workspace_id)
           or c.intent_score >= 30)
  ), ranked as (
    select watched.*, row_number() over (partition by watched.workspace_id order by watched.last_checked nulls first, watched.id) as rn
    from watched
  )
  select r.workspace_id, r.id, r.name, r.domain, r.website, r.city, r.address, r.postcode, r.country, r.category, r.facts, r.hiring, r.check_state,
    coalesce((select array_agg(distinct lower(o.city)) from public.companies o
              where o.workspace_id = r.workspace_id and o.domain is not null and o.domain = r.domain and o.city is not null), '{}')
  from ranked r
  where r.rn <= greatest(per_workspace, 0)
  order by r.last_checked nulls first, r.rn, r.id
  limit greatest(total, 0)
$$;

revoke all on public.company_tools, public.company_intent_checks from anon, authenticated;
grant all on public.company_tools, public.company_intent_checks to service_role;
grant select on public.company_tools to authenticated;

revoke all on function public.intent_detector_kinds(text), public.intent_watch_targets(text, integer, integer, interval) from public, anon, authenticated;
grant execute on function public.intent_detector_kinds(text), public.intent_watch_targets(text, integer, integer, interval) to service_role;
