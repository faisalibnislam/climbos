-- Google in the Mac app (docs/gaps-2026-12.md G33; owner, 2026-12-07: Search Console and GA4 only, no stores).
--
-- The engine's google_sync (apps/mac/src-tauri/src/tasks/google_sync/) pulls, by date and incrementally:
--   Search Console: clicks, impressions and average position per day, per query and per page;
--   GA4: sessions, users and conversions (key events) per day, per source / medium and per page.
-- Daily totals still go to daily_facts (upsert_facts, as the web app's sync wrote them), so Measure's tiles and
-- Forecast read them as before. The breakdowns go to the two tables below, read through google_report().
--
-- 1. google_search_daily, google_analytics_daily: members read; writes only through upsert_google_rows().
-- 2. upsert_google_rows(conn, part, rows): editors of the connection's workspace (as upsert_facts).
-- 3. reset_google_rows(conn, part): a new website or property starts clean (its old rows and Google totals go).
-- 4. save_google_sync(conn, state): the sync's own state in connections.settings.sync (how far each part has been
--    pulled, for which site and property, the last result or error). set_connection_settings keeps refusing it.
-- 5. google_report(ws, days): the top queries, pages, sources and pages for the last `days` days synced.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table public.google_search_daily (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  date date not null,
  kind text not null check (kind in ('query', 'page')),
  key text not null check (char_length(key) between 1 and 2048),
  clicks numeric not null default 0 check (clicks >= 0),
  impressions numeric not null default 0 check (impressions >= 0),
  -- Google's average position for the day (1 is the top result).
  position numeric,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, kind, date, key)
);
create index google_search_daily_ws_date on public.google_search_daily (workspace_id, date);

create table public.google_analytics_daily (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  date date not null,
  kind text not null check (kind in ('source', 'page')),
  key text not null check (char_length(key) between 1 and 2048),
  sessions numeric not null default 0 check (sessions >= 0),
  users numeric not null default 0 check (users >= 0),
  conversions numeric not null default 0 check (conversions >= 0),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, kind, date, key)
);
create index google_analytics_daily_ws_date on public.google_analytics_daily (workspace_id, date);

alter table public.google_search_daily enable row level security;
alter table public.google_analytics_daily enable row level security;
create policy google_search_daily_select on public.google_search_daily for select to authenticated using (public.is_workspace_member(workspace_id));
create policy google_analytics_daily_select on public.google_analytics_daily for select to authenticated using (public.is_workspace_member(workspace_id));
revoke all on public.google_search_daily, public.google_analytics_daily from anon, authenticated;
grant select on public.google_search_daily, public.google_analytics_daily to authenticated;
grant all on public.google_search_daily, public.google_analytics_daily to service_role;

-- ---------------------------------------------------------------------------
-- 2-4. Writes (editors of the Google connection's workspace)
-- ---------------------------------------------------------------------------

create function public.google_connection_for_edit(conn uuid)
returns public.connections
language plpgsql stable security definer set search_path = ''
as $$
declare
  c public.connections;
begin
  select * into c from public.connections where id = conn;
  if c.id is null or c.provider <> 'google' or not public.can_edit_workspace(c.workspace_id) then
    raise exception 'Connection not found.' using errcode = 'P0002';
  end if;
  return c;
end;
$$;

-- part: 'search' rows are { date, kind: query|page, key, clicks, impressions, position };
--       'analytics' rows are { date, kind: source|page, key, sessions, users, conversions }.
create function public.upsert_google_rows(conn uuid, part text, rows jsonb)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  c public.connections := public.google_connection_for_edit(conn);
  n integer;
begin
  if rows is null or jsonb_typeof(rows) <> 'array' or jsonb_array_length(rows) > 20000 then
    raise exception 'Send at most 20,000 rows at a time.' using errcode = '22023';
  end if;
  if part = 'search' then
    insert into public.google_search_daily (workspace_id, date, kind, key, clicks, impressions, position)
    select c.workspace_id, (r ->> 'date')::date, r ->> 'kind', left(r ->> 'key', 2048),
      greatest(0, coalesce((r ->> 'clicks')::numeric, 0)), greatest(0, coalesce((r ->> 'impressions')::numeric, 0)), (r ->> 'position')::numeric
    from jsonb_array_elements(rows) r
    where coalesce(r ->> 'key', '') <> ''
    on conflict (workspace_id, kind, date, key) do update set
      clicks = excluded.clicks, impressions = excluded.impressions, position = excluded.position, updated_at = now();
  elsif part = 'analytics' then
    insert into public.google_analytics_daily (workspace_id, date, kind, key, sessions, users, conversions)
    select c.workspace_id, (r ->> 'date')::date, r ->> 'kind', left(r ->> 'key', 2048),
      greatest(0, coalesce((r ->> 'sessions')::numeric, 0)), greatest(0, coalesce((r ->> 'users')::numeric, 0)), greatest(0, coalesce((r ->> 'conversions')::numeric, 0))
    from jsonb_array_elements(rows) r
    where coalesce(r ->> 'key', '') <> ''
    on conflict (workspace_id, kind, date, key) do update set
      sessions = excluded.sessions, users = excluded.users, conversions = excluded.conversions, updated_at = now();
  else
    raise exception 'Unknown part.' using errcode = '22023';
  end if;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- The daily totals each part writes to daily_facts (the web app's metric names, plus users).
create function public.google_part_metrics(part text)
returns text[]
language sql immutable set search_path = ''
as $$
  select case part
    when 'search' then array['search_clicks', 'search_impressions', 'search_position']
    when 'analytics' then array['sessions', 'users', 'conversions', 'revenue', 'new_customers']
    else array[]::text[]
  end
$$;

create function public.reset_google_rows(conn uuid, part text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c public.connections := public.google_connection_for_edit(conn);
begin
  if part = 'search' then
    delete from public.google_search_daily where workspace_id = c.workspace_id;
  elsif part = 'analytics' then
    delete from public.google_analytics_daily where workspace_id = c.workspace_id;
  else
    raise exception 'Unknown part.' using errcode = '22023';
  end if;
  delete from public.daily_facts where workspace_id = c.workspace_id and source = 'google' and metric = any (public.google_part_metrics(part));
end;
$$;

create function public.save_google_sync(conn uuid, state jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c public.connections := public.google_connection_for_edit(conn);
begin
  if state is null or jsonb_typeof(state) <> 'object' or octet_length(state::text) > 4000 then
    raise exception 'The sync state is not valid.' using errcode = '22023';
  end if;
  update public.connections set settings = settings || jsonb_build_object('sync', state), updated_at = now() where id = c.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Reading
-- ---------------------------------------------------------------------------

-- The last `days` days each source has synced (Google reports a few days late, so the window ends at the newest day
-- synced, not today): totals per query, search page, source and page, the top 25 of each.
create function public.google_report(ws uuid, days integer default 28)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  n integer := greatest(1, least(coalesce(days, 28), 480));
  s_to date;
  a_to date;
  out jsonb;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  select max(date) into s_to from public.google_search_daily where workspace_id = ws;
  select max(date) into a_to from public.google_analytics_daily where workspace_id = ws;
  with
  s as (select * from public.google_search_daily where workspace_id = ws and s_to is not null and date > s_to - n and date <= s_to),
  a as (select * from public.google_analytics_daily where workspace_id = ws and a_to is not null and date > a_to - n and date <= a_to),
  sk as (
    select kind, key, sum(clicks) as clicks, sum(impressions) as impressions,
      case when sum(impressions) > 0 then round(sum(coalesce(position, 0) * impressions) / sum(impressions), 1) end as position,
      row_number() over (partition by kind order by sum(clicks) desc, sum(impressions) desc, key) as rk
    from s group by kind, key
  ),
  ak as (
    select kind, key, sum(sessions) as sessions, sum(users) as users, sum(conversions) as conversions,
      row_number() over (partition by kind order by sum(sessions) desc, sum(conversions) desc, key) as rk
    from a group by kind, key
  )
  select jsonb_build_object(
    'days', n,
    'search', case when s_to is null then null else jsonb_build_object('from', s_to - n + 1, 'to', s_to) end,
    'analytics', case when a_to is null then null else jsonb_build_object('from', a_to - n + 1, 'to', a_to) end,
    'queries', coalesce((select jsonb_agg(jsonb_build_object('key', key, 'clicks', clicks, 'impressions', impressions, 'position', position) order by rk) from sk where kind = 'query' and rk <= 25), '[]'::jsonb),
    'search_pages', coalesce((select jsonb_agg(jsonb_build_object('key', key, 'clicks', clicks, 'impressions', impressions, 'position', position) order by rk) from sk where kind = 'page' and rk <= 25), '[]'::jsonb),
    'sources', coalesce((select jsonb_agg(jsonb_build_object('key', key, 'sessions', sessions, 'users', users, 'conversions', conversions) order by rk) from ak where kind = 'source' and rk <= 25), '[]'::jsonb),
    'pages', coalesce((select jsonb_agg(jsonb_build_object('key', key, 'sessions', sessions, 'users', users, 'conversions', conversions) order by rk) from ak where kind = 'page' and rk <= 25), '[]'::jsonb),
    'query_count', (select count(*) from sk where kind = 'query'),
    'source_count', (select count(*) from ak where kind = 'source')
  ) into out;
  return out;
end;
$$;

revoke all on function public.google_connection_for_edit(uuid), public.upsert_google_rows(uuid, text, jsonb), public.google_part_metrics(text),
  public.reset_google_rows(uuid, text), public.save_google_sync(uuid, jsonb), public.google_report(uuid, integer) from public, anon;
revoke all on function public.google_connection_for_edit(uuid) from authenticated;
grant execute on function public.upsert_google_rows(uuid, text, jsonb), public.reset_google_rows(uuid, text), public.save_google_sync(uuid, jsonb),
  public.google_report(uuid, integer), public.google_part_metrics(text) to authenticated, service_role;
grant execute on function public.google_connection_for_edit(uuid) to service_role;
