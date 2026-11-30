-- Buying intent, part 5: notifications and "Hot this week".
--
-- 1. A notification category "intent" (each person chooses email and push
--    for it in their notification settings; on by default). Both functions
--    are extended from what is there, so other migrations' categories are kept.
--    Keep in step with NOTIFICATION_CATEGORIES in apps/web/src/lib/user-settings.ts.
-- 2. intent.signal: "Acme just raised money" (or is hiring, started
--    advertising, has new leadership, is expanding) when a company on an open
--    deal or in a list gets such a signal; at most one per company in three
--    days. Members get it.
-- 3. intent.digest: "3 companies became hot this week" (intent_weekly_digest(),
--    run by the worker's daily pass; at most once in six days per workspace).
-- 4. intent_hot_this_week(): the companies whose intent jumped in the last
--    week, for Overview's card (members, through RLS).

do $$
declare
  def text;
  patched text;
begin
  def := pg_catalog.pg_get_functiondef('public.notification_defaults()'::regprocedure);
  if position('"intent"' in def) = 0 then
    patched := replace(def, $q$"weekly":     {"email": true,  "push": false}$q$, $q$"weekly":     {"email": true,  "push": false},
    "intent":     {"email": true,  "push": true}$q$);
    if patched = def then
      raise exception 'notification_defaults() no longer lists "weekly" as expected; update this migration.';
    end if;
    execute patched;
  end if;

  def := pg_catalog.pg_get_functiondef('public.notification_category(text)'::regprocedure);
  if position('intent.%' in def) = 0 then
    patched := replace(def, $q$when kind like 'weekly.%' then 'weekly'$q$, $q$when kind like 'weekly.%' then 'weekly'
    when kind like 'intent.%' then 'intent'$q$);
    if patched = def then
      raise exception 'notification_category() no longer maps weekly.%% as expected; update this migration.';
    end if;
    execute patched;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. A watched company just did something
-- ---------------------------------------------------------------------------

create function public.company_signals_notify()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  c public.companies;
  what text;
begin
  if new.company_id is null or new.kind not in ('funding', 'hiring', 'advertising', 'leadership', 'expansion')
     or coalesce(new.strength, public.intent_default_strength(new.kind)) < 0.6
     or coalesce(new.event_at, new.detected_at) < now() - interval '30 days' then
    return null;
  end if;
  -- The workspace turned this kind off.
  if exists (select 1 from public.intent_settings s where s.workspace_id = new.workspace_id and (s.watch ->> new.kind) = 'false') then
    return null;
  end if;
  select * into c from public.companies where id = new.company_id and workspace_id = new.workspace_id;
  if c.id is null or not (
    exists (select 1 from public.deals d where d.company_id = c.id and d.workspace_id = c.workspace_id and d.stage in ('lead', 'qualified', 'booked'))
    or exists (select 1 from public.lead_list_members m where m.company_id = c.id and m.workspace_id = c.workspace_id)
  ) then
    return null;
  end if;
  if exists (
    select 1 from public.notifications n
    where n.workspace_id = c.workspace_id and n.kind = 'intent.signal' and n.created_at > now() - interval '3 days'
      and n.link = public.workspace_path(c.workspace_id, 'leads/companies/' || c.id::text)
  ) then
    return null;
  end if;
  what := case new.kind
    when 'funding' then ' just raised money'
    when 'hiring' then ' is hiring'
    when 'advertising' then ' started advertising'
    when 'leadership' then ' has new leadership'
    when 'expansion' then ' is expanding'
  end;
  perform public.notify(c.workspace_id, 'intent.signal', left(c.name || what, 200), left(coalesce(new.reason, new.title), 300),
    public.workspace_path(c.workspace_id, 'leads/companies/' || c.id::text), 'members');
  return null;
end;
$$;
create trigger company_signals_notify after insert on public.company_signals
  for each row execute function public.company_signals_notify();

-- ---------------------------------------------------------------------------
-- 3 and 4. The week's hot companies
-- ---------------------------------------------------------------------------

-- Hot now (60 or more) and up by at least 15 on a week ago (or new), biggest jump first.
create function public.intent_hot_this_week(ws uuid, max_count integer default 5)
returns table (company_id uuid, name text, score smallint, previous smallint, reasons jsonb, need jsonb)
language sql stable security invoker set search_path = ''
as $$
  select c.id, c.name, c.intent_score,
    (select h.score from public.company_intent_history h
     where h.company_id = c.id and h.day <= (now() at time zone 'utc')::date - 7 order by h.day desc limit 1) as previous,
    c.intent_reasons, c.intent_need
  from public.companies c
  where c.workspace_id = ws and c.intent_score >= 60
    and public.is_workspace_member(ws)
  order by c.intent_score - coalesce((select h.score from public.company_intent_history h
     where h.company_id = c.id and h.day <= (now() at time zone 'utc')::date - 7 order by h.day desc limit 1), 0) desc, c.intent_score desc, c.id
  limit least(greatest(coalesce(max_count, 5), 1), 20)
$$;

-- "N companies became hot this week": hot now, not hot a week ago. Once in six days at most.
create function public.intent_weekly_digest(ws uuid)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
  names text;
begin
  if exists (select 1 from public.notifications x where x.workspace_id = ws and x.kind = 'intent.digest' and x.created_at > now() - interval '6 days') then
    return 0;
  end if;
  with became as (
    select c.name, c.intent_score from public.companies c
    where c.workspace_id = ws and c.intent_score >= 60
      and coalesce((select h.score from public.company_intent_history h
                    where h.company_id = c.id and h.day <= (now() at time zone 'utc')::date - 7 order by h.day desc limit 1), 0) < 60
  )
  select count(*), string_agg(b.name, ', ' order by b.intent_score desc) filter (where b.rn <= 3)
  into n, names
  from (select became.*, row_number() over (order by became.intent_score desc) as rn from became) b;
  if coalesce(n, 0) = 0 then
    return 0;
  end if;
  perform public.notify(ws, 'intent.digest',
    case when n = 1 then '1 company became hot this week' else n || ' companies became hot this week' end,
    left(names || case when n > 3 then ' and ' || (n - 3) || ' more' else '' end, 300),
    public.workspace_path(ws, 'leads/companies?intent=hot'), 'members');
  return n;
end;
$$;

revoke all on function public.company_signals_notify(), public.intent_hot_this_week(uuid, integer), public.intent_weekly_digest(uuid) from public, anon, authenticated;
grant execute on function public.intent_hot_this_week(uuid, integer) to authenticated, service_role;
grant execute on function public.intent_weekly_digest(uuid) to service_role;
