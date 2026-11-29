-- Buying signals and company facts from open registries.
--
-- Signals (company_signals): things worth acting on that climbOS noticed about
-- a company: it is hiring (its public job board), a page on its website
-- changed (pricing, careers, home), or its public registry record changed (a
-- new director, a status change). Members read them; the worker writes them,
-- and inline enrichment in the web app adds hiring and registry signals
-- through record_company_signals().
--
-- Company facts (companies.facts): employees, founded, industry, HQ, status
-- and registry ids from Wikidata (CC0), UK Companies House and SEC EDGAR,
-- each field with where it came from: { value, source, at, url?, confidence? }.
--
-- Hiring (companies.hiring): the latest job-board summary, or null when no
-- board was found: { provider, board_url, open_roles, departments, titles,
-- locations, checked_at }.
--
-- Website change detection keeps one normalised-text snapshot per watched
-- page (company_page_snapshots, worker only).

-- ---------------------------------------------------------------------------
-- Columns on companies
-- ---------------------------------------------------------------------------

alter table public.companies
  add column facts jsonb not null default '{}' check (jsonb_typeof(facts) = 'object'),
  add column hiring jsonb check (hiring is null or jsonb_typeof(hiring) = 'object'),
  -- When the weekly signal watch last looked at this company.
  add column signals_checked_at timestamptz;

-- ---------------------------------------------------------------------------
-- Signals
-- ---------------------------------------------------------------------------

create table public.company_signals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  kind text not null check (kind in ('hiring', 'website_change', 'registry')),
  title text not null check (char_length(title) between 1 and 300),
  detail jsonb not null default '{}' check (jsonb_typeof(detail) = 'object' and length(detail::text) <= 8000),
  detected_at timestamptz not null default now(),
  seen_at timestamptz
);
create index company_signals_company_idx on public.company_signals (company_id, detected_at desc);
create index company_signals_unseen_idx on public.company_signals (workspace_id, detected_at desc) where seen_at is null;

create trigger company_signals_links before insert or update on public.company_signals
  for each row execute function public.same_workspace_links();

alter table public.company_signals enable row level security;
create policy company_signals_select on public.company_signals for select to authenticated
  using (public.is_workspace_member(workspace_id));
-- No insert, update or delete policies: writes go through the service role
-- (worker) or the functions below.

-- ---------------------------------------------------------------------------
-- Page snapshots for website change detection (worker only)
-- ---------------------------------------------------------------------------

create table public.company_page_snapshots (
  company_id uuid not null references public.companies (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('home', 'pricing', 'careers')),
  url text not null check (char_length(url) <= 2000),
  hash text not null check (hash ~ '^[0-9a-f]{64}$'),
  -- The normalised text (capped), so the next change can show before and after.
  content text not null default '' check (char_length(content) <= 20000),
  checked_at timestamptz not null default now(),
  changed_at timestamptz,
  primary key (company_id, kind)
);
create index company_page_snapshots_workspace_idx on public.company_page_snapshots (workspace_id);
alter table public.company_page_snapshots enable row level security;
-- No policies: only the service role reads and writes snapshots.

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

-- Adds hiring and registry signals found by inline enrichment (the web app,
-- as the signed-in editor). At most 5 per call. Returns how many were added.
create function public.record_company_signals(company uuid, signals jsonb)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid;
  s jsonb;
  n integer := 0;
begin
  select c.workspace_id into ws from public.companies c where c.id = company;
  if ws is null or not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can add signals.' using errcode = '42501';
  end if;
  if jsonb_typeof(signals) <> 'array' then
    raise exception 'Signals must be a list.' using errcode = '22023';
  end if;
  if jsonb_array_length(signals) > 5 then
    raise exception 'At most 5 signals at once.' using errcode = '22023';
  end if;
  for s in select * from jsonb_array_elements(signals) loop
    if coalesce(s ->> 'kind', '') not in ('hiring', 'registry') then
      raise exception 'Only hiring and registry signals can be added here.' using errcode = '22023';
    end if;
    insert into public.company_signals (workspace_id, company_id, kind, title, detail)
    values (ws, company, s ->> 'kind', s ->> 'title',
            case when jsonb_typeof(s -> 'detail') = 'object' then s -> 'detail' else '{}'::jsonb end);
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- Marks a company's signals as seen (for the whole workspace). Editors only.
create function public.mark_company_signals_seen(company uuid)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid;
  n integer;
begin
  select c.workspace_id into ws from public.companies c where c.id = company;
  if ws is null or not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can mark signals seen.' using errcode = '42501';
  end if;
  update public.company_signals set seen_at = now() where company_id = company and workspace_id = ws and seen_at is null;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- The companies the signal watch should look at now: ones with a website that
-- are on an open deal or in a list, in active workspaces, not checked in the
-- last `stale`. At most `per_workspace` per workspace (the least recently
-- checked first) and `total` in all, with the last job-board summary.
-- Service role only.
create function public.signal_watch_targets(per_workspace integer, total integer, stale interval)
returns table (workspace_id uuid, company_id uuid, website text, domain text, hiring jsonb)
language sql stable security definer set search_path = ''
as $$
  with watched as (
    select c.workspace_id, c.id, c.website, c.domain, c.hiring, c.signals_checked_at
    from public.companies c
    join public.workspaces w on w.id = c.workspace_id and w.suspended_at is null
    where c.website is not null
      and (c.signals_checked_at is null or c.signals_checked_at < now() - stale)
      and (exists (select 1 from public.deals d where d.company_id = c.id and d.workspace_id = c.workspace_id and d.stage in ('lead', 'qualified', 'booked'))
           or exists (select 1 from public.lead_list_members m where m.company_id = c.id and m.workspace_id = c.workspace_id))
  ), ranked as (
    select *, row_number() over (partition by watched.workspace_id order by watched.signals_checked_at nulls first, watched.id) as rn
    from watched
  )
  select r.workspace_id, r.id, r.website, r.domain, r.hiring
  from ranked r
  where r.rn <= greatest(per_workspace, 0)
  order by r.signals_checked_at nulls first, r.rn, r.id
  limit greatest(total, 0)
$$;

-- ---------------------------------------------------------------------------
-- Companies House key in the admin console
-- ---------------------------------------------------------------------------

alter table public.platform_secrets drop constraint platform_secrets_provider_check;
alter table public.platform_secrets add constraint platform_secrets_provider_check check (provider in (
  'anthropic', 'openai', 'google_ai', 'dataforseo', 'bettercontact', 'resend', 'pagespeed', 'serper', 'brave_search',
  'companies_house'
));

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.company_signals, public.company_page_snapshots from anon, authenticated;
grant all on public.company_signals, public.company_page_snapshots to service_role;
grant select on public.company_signals to authenticated;

revoke all on function public.record_company_signals(uuid, jsonb), public.mark_company_signals_seen(uuid),
  public.signal_watch_targets(integer, integer, interval) from public, anon, authenticated;
grant execute on function public.record_company_signals(uuid, jsonb), public.mark_company_signals_seen(uuid) to authenticated, service_role;
grant execute on function public.signal_watch_targets(integer, integer, interval) to service_role;
