-- Intelligence quality pass (step 6, docs/intelligence-plan.md).
--
-- 1. The daily alert digest catches up. alert_digest_due() asked for the
--    person's hour exactly, and the hourly alert_digest task runs on the Mac
--    holding the sending lease: a Mac asleep or closed at 8:05 sent nobody a
--    digest that day. Now a digest is due from the person's hour until the end
--    of their day, once (claim_alert_digest still takes the day's slot).

create or replace function public.alert_digest_due(at_time timestamptz default now())
returns table (user_id uuid, email text, name text, time_zone text, day date, since timestamptz)
language sql stable security definer set search_path = ''
as $$
  select p.id, p.email, p.full_name, z.tz, (at_time at time zone z.tz)::date,
    greatest(coalesce((select max(d.until_at) from public.alert_digests d where d.user_id = p.id), at_time - interval '24 hours'), at_time - interval '48 hours')
  from public.profiles p
  left join public.user_settings s on s.user_id = p.id
  cross join lateral (select coalesce(s.time_zone, 'UTC') as tz) z
  where p.email is not null
    and not public.is_user_suspended(p.id)
    and exists (select 1 from public.workspace_members m where m.user_id = p.id)
    and public.alert_channel_on(p.id, 'digest', at_time)
    and extract(hour from at_time at time zone z.tz) >= coalesce((s.alert_prefs ->> 'digest_hour')::integer, 8)
    and not exists (select 1 from public.alert_digests d where d.user_id = p.id and d.day = (at_time at time zone z.tz)::date)
$$;
revoke all on function public.alert_digest_due(timestamptz) from public, anon, authenticated;
grant execute on function public.alert_digest_due(timestamptz) to service_role;

-- 2. The intelligence screens' reads check membership once, not per row. As security invoker, row-level
--    security called is_workspace_member() for every signal, score and opportunity row they read: with
--    20,000 signals intel_overview() took 1.8 s and signal_search() 0.5 s, holding up the Mac engine's only
--    thread. They now run as security definer with one membership check (a constant, evaluated once);
--    every table they read is filtered to the workspace given. Someone outside it still gets nothing (no
--    rows; the overview is null), as before. Bodies otherwise unchanged from 20261202100000_intelligence.sql.

create or replace function public.signal_search(ws uuid, f jsonb default '{}', sort text default 'newest', lim integer default 50, off integer default 0)
returns table (id uuid, company_id uuid, company_name text, contact_id uuid, kind text, category text, title text, reason text,
  strength real, confidence real, relevance real, verification text, status text, source text, source_url text, topic_id uuid, topic_name text,
  event_at timestamptz, detected_at timestamptz, first_seen_at timestamptz, last_seen_at timestamptz, total bigint)
language sql stable security definer set search_path = ''
as $$
  with m as (
    select s.*, c.name as company_name, t.name as topic_name
    from public.company_signals s
    left join public.companies c on c.id = s.company_id
    left join public.intent_topics t on t.id = s.topic_id
    where s.workspace_id = ws and public.is_workspace_member(ws)
      and s.status = coalesce(nullif(f ->> 'status', ''), 'active')
      and (nullif(f ->> 'kind', '') is null or s.kind = f ->> 'kind')
      and (nullif(f ->> 'category', '') is null or s.category = f ->> 'category')
      and (nullif(f ->> 'verification', '') is null or s.verification = f ->> 'verification')
      and (nullif(f ->> 'topic', '') is null or s.topic_id = (f ->> 'topic')::uuid
           or s.topic_id in (select x.id from public.intent_topics x where x.parent_id = (f ->> 'topic')::uuid))
      and (nullif(f ->> 'company', '') is null or s.company_id = (f ->> 'company')::uuid)
      and (nullif(f ->> 'since_days', '') is null or coalesce(s.event_at, s.detected_at) > now() - make_interval(days => least(3650, (f ->> 'since_days')::integer)))
      and (nullif(f ->> 'min_strength', '') is null or coalesce(s.strength, public.intent_default_strength(s.kind), 0) >= (f ->> 'min_strength')::real)
      and (nullif(f ->> 'q', '') is null or c.name ilike '%' || replace(replace(f ->> 'q', '%', ''), '_', '') || '%' or s.title ilike '%' || replace(replace(f ->> 'q', '%', ''), '_', '') || '%')
  )
  select m.id, m.company_id, m.company_name, m.contact_id, m.kind, m.category, m.title, m.reason, m.strength, m.confidence, m.relevance,
    m.verification, m.status, m.source, m.source_url, m.topic_id, m.topic_name, m.event_at, m.detected_at, m.first_seen_at, m.last_seen_at,
    count(*) over () as total
  from m
  order by
    case when sort = 'strongest' then coalesce(m.strength, public.intent_default_strength(m.kind), 0) end desc nulls last,
    case when sort = 'oldest' then coalesce(m.event_at, m.detected_at) end asc,
    coalesce(m.event_at, m.detected_at) desc, m.id
  limit greatest(least(lim, 200), 1) offset greatest(least(off, 10000), 0)
$$;

create or replace function public.intent_search(ws uuid, f jsonb default '{}', sort text default 'intent', lim integer default 50, off integer default 0)
returns table (company_id uuid, name text, category text, city text, fit smallint, intent smallint, signal smallint, timing smallint, opportunity smallint,
  band text, trend text, confidence real, topic_ids uuid[], evidence_at timestamptz, computed_at timestamptz, open_opportunities bigint, total bigint)
language sql stable security definer set search_path = ''
as $$
  with m as (
    select cs.*, c.name, c.category, c.city
    from public.company_scores cs
    join public.companies c on c.id = cs.company_id
    where cs.workspace_id = ws and public.is_workspace_member(ws) and (cs.intent is not null or cs.signal is not null)
      and (nullif(f ->> 'band', '') is null or cs.band = f ->> 'band')
      and (nullif(f ->> 'trend', '') is null or cs.trend = f ->> 'trend')
      and (nullif(f ->> 'topic', '') is null or (f ->> 'topic')::uuid = any (cs.topic_ids))
      and (nullif(f ->> 'min_intent', '') is null or cs.intent >= (f ->> 'min_intent')::integer)
      and (nullif(f ->> 'q', '') is null or c.name ilike '%' || replace(replace(f ->> 'q', '%', ''), '_', '') || '%')
  )
  select m.company_id, m.name, m.category, m.city, m.fit, m.intent, m.signal, m.timing, m.opportunity, m.band, m.trend, m.confidence, m.topic_ids,
    m.evidence_at, m.computed_at,
    (select count(*) from public.opportunities o where o.company_id = m.company_id and o.status in ('new', 'saved', 'reviewed')),
    count(*) over ()
  from m
  order by
    case sort when 'opportunity' then m.opportunity when 'signal' then m.signal when 'newest' then null else m.intent end desc nulls last,
    case when sort = 'newest' then m.evidence_at end desc nulls last,
    m.intent desc nulls last, m.company_id
  limit greatest(least(lim, 200), 1) offset greatest(least(off, 10000), 0)
$$;

create or replace function public.opportunity_search(ws uuid, f jsonb default '{}', sort text default 'score', lim integer default 50, off integer default 0)
returns table (id uuid, company_id uuid, company_name text, offer_id uuid, offer_name text, contact_id uuid, contact_name text, contact_role text,
  problem text, score smallint, confidence real, status text, assignee uuid, generated_by text, evidence_count integer,
  first_detected_at timestamptz, last_updated_at timestamptz, explained_at timestamptz, total bigint)
language sql stable security definer set search_path = ''
as $$
  with m as (
    select o.*, c.name as company_name, w.name as offer_name, p.full_name as contact_name, p.role as contact_role
    from public.opportunities o
    join public.companies c on c.id = o.company_id
    left join public.workspace_offers w on w.id = o.offer_id
    left join public.contacts p on p.id = o.contact_id
    where o.workspace_id = ws and public.is_workspace_member(ws)
      and (case coalesce(nullif(f ->> 'status', ''), 'open')
             when 'open' then o.status in ('new', 'saved', 'reviewed')
             when 'all' then true
             else o.status = f ->> 'status' end)
      and (nullif(f ->> 'offer', '') is null or o.offer_id = (f ->> 'offer')::uuid)
      and (nullif(f ->> 'assignee', '') is null
           or (f ->> 'assignee' = 'me' and o.assignee = (select auth.uid()))
           or (f ->> 'assignee' = 'none' and o.assignee is null)
           or (f ->> 'assignee' ~ '^[0-9a-f-]{36}$' and o.assignee = (f ->> 'assignee')::uuid))
      and (nullif(f ->> 'min_score', '') is null or o.score >= (f ->> 'min_score')::integer)
      and (nullif(f ->> 'company', '') is null or o.company_id = (f ->> 'company')::uuid)
      and (nullif(f ->> 'explained', '') is null or (f ->> 'explained' = 'yes') = (o.explained_at is not null))
      and (nullif(f ->> 'q', '') is null or c.name ilike '%' || replace(replace(f ->> 'q', '%', ''), '_', '') || '%' or o.problem ilike '%' || replace(replace(f ->> 'q', '%', ''), '_', '') || '%')
  )
  select m.id, m.company_id, m.company_name, m.offer_id, m.offer_name, m.contact_id, m.contact_name, m.contact_role, m.problem, m.score, m.confidence,
    m.status, m.assignee, m.generated_by, cardinality(m.evidence_ids), m.first_detected_at, m.last_updated_at, m.explained_at, count(*) over ()
  from m
  order by
    case when sort = 'newest' then m.first_detected_at end desc nulls last,
    case when sort = 'updated' then m.last_updated_at end desc nulls last,
    m.score desc nulls last, m.last_updated_at desc, m.id
  limit greatest(least(lim, 200), 1) offset greatest(least(off, 10000), 0)
$$;

create or replace function public.intel_overview(ws uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select case when public.is_workspace_member(ws) then jsonb_build_object(
    'signals_week', (select count(*) from public.company_signals s where s.workspace_id = ws and s.status = 'active' and s.detected_at > now() - interval '7 days'),
    'signals_total', (select count(*) from public.company_signals s where s.workspace_id = ws and s.status = 'active'),
    'scored', (select count(*) from public.company_scores cs where cs.workspace_id = ws and cs.intent is not null),
    'open_opportunities', (select count(*) from public.opportunities o where o.workspace_id = ws and o.status in ('new', 'saved', 'reviewed')),
    'new_opportunities', (select count(*) from public.opportunities o where o.workspace_id = ws and o.status = 'new'),
    'weeks', coalesce((
      select jsonb_agg(jsonb_build_object('week', w.week, 'category', w.category, 'n', w.n) order by w.week, w.category)
      from (
        select to_char(date_trunc('week', s.detected_at), 'YYYY-MM-DD') as week, s.category, count(*) as n
        from public.company_signals s
        where s.workspace_id = ws and s.status = 'active' and s.detected_at > date_trunc('week', now()) - interval '11 weeks'
        group by 1, 2
      ) w), '[]'::jsonb),
    'bands', coalesce((
      select jsonb_object_agg(b.band, b.n) from (
        select cs.band, count(*) as n from public.company_scores cs where cs.workspace_id = ws and cs.band is not null group by cs.band
      ) b), '{}'::jsonb),
    'statuses', coalesce((
      select jsonb_object_agg(x.status, x.n) from (
        select o.status, count(*) as n from public.opportunities o where o.workspace_id = ws group by o.status
      ) x), '{}'::jsonb),
    'top', coalesce((
      select jsonb_agg(t) from (
        select o.id, o.company_id, c.name as company_name, o.problem, o.score, o.status
        from public.opportunities o join public.companies c on c.id = o.company_id
        where o.workspace_id = ws and o.status in ('new', 'saved', 'reviewed')
        order by o.score desc nulls last, o.last_updated_at desc
        limit 5
      ) t), '[]'::jsonb)
  ) end
$$;

revoke all on function public.signal_search(uuid, jsonb, text, integer, integer), public.intent_search(uuid, jsonb, text, integer, integer),
  public.opportunity_search(uuid, jsonb, text, integer, integer), public.intel_overview(uuid) from public, anon;
grant execute on function public.signal_search(uuid, jsonb, text, integer, integer), public.intent_search(uuid, jsonb, text, integer, integer),
  public.opportunity_search(uuid, jsonb, text, integer, integer), public.intel_overview(uuid) to authenticated, service_role;
