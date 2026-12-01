-- Intelligence engine, step 4 (docs/intelligence-plan.md): monitoring rules and alerts.
--
-- 1. Monitoring rules live on intent_settings, next to what already decides
--    what is watched there (watch: kinds on or off; keywords: the words job
--    posts and headlines are matched against). New: monitor (which companies,
--    by scope, lists, chosen companies, industries, locations, technologies
--    and topics; signal categories; competitors; how often the scheduled
--    checks run) and alert_rules (per alert type on/off and a minimum
--    strength, and the opportunity-score jump that counts as sharp). Owner and
--    Admins change them (save_monitoring_rules and a guard trigger); members
--    read them like the rest of intent_settings.
-- 2. The scheduled checks follow the rules: signal_watch_targets() and
--    intent_watch_targets() (the weekly site watch, the register and news
--    detectors, the Reddit and LinkedIn mention watch) keep only companies the
--    rules monitor, run only detectors whose kinds are in the watched signal
--    categories, and use the rules' frequency. Both functions are patched from
--    their current definitions; with no rules set they behave exactly as before.
-- 3. intel_alerts: one row per event (unique per workspace and event key, so
--    a rerun never alerts twice), written by the worker's intel_alerts task
--    from evidence, scores and score history, tender matches and website visits
--    (step 3's engagement signals with source 'site' in the High or Very High
--    band: a demo, quote or contact request, pricing visits), with a
--    strength (0..1) and its level. record_intel_alerts() inserts them and
--    adds a bell notification (kind alert.<type>) for each member who keeps
--    in-app alerts on.
-- 4. Per-person alert channels on user_settings.alert_prefs: in-app (the
--    bell), macOS notifications (High and above, on the Mac app), the daily
--    email digest and its hour, and a mute. set_my_alert_prefs() changes them.
-- 5. The daily digest: alert_digests records each person's digest per day
--    (so it is sent once), alert_digest_due() lists who is due at an hour,
--    claim_alert_digest() takes the day's slot, alert_digest_items() lists
--    what goes in it.
--
-- Alert notifications (kind alert.%) have no notification category, so the
-- per-notification email sender never emails them one by one: the digest does.

-- ---------------------------------------------------------------------------
-- 1. Monitoring rules and alert rules
-- ---------------------------------------------------------------------------

alter table public.intent_settings
  -- { scope, lists, companies, industries, locations, technologies, topics, categories, competitors, frequency }
  -- (packages/leads/src/intel/monitor.ts). Empty: tracked companies, every category, weekly.
  add column monitor jsonb not null default '{}' check (jsonb_typeof(monitor) = 'object' and octet_length(monitor::text) <= 20000),
  -- { types: { <type>: { on, min } }, score_jump } (packages/leads/src/intel/alerts.ts). Empty: the defaults.
  add column alert_rules jsonb not null default '{}' check (jsonb_typeof(alert_rules) = 'object' and octet_length(alert_rules::text) <= 4000),
  -- The intel_alerts task's cursor: evidence and scores after this are looked at next.
  add column alerts_checked_at timestamptz;

-- Only the Owner and Admins change monitoring and alert rules, whichever function writes them.
create function public.intent_settings_monitor_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if (select auth.uid()) is null or public.is_team_admin() then
    return new;
  end if;
  if (tg_op = 'INSERT' and (new.monitor <> '{}'::jsonb or new.alert_rules <> '{}'::jsonb))
     or (tg_op = 'UPDATE' and (new.monitor is distinct from old.monitor or new.alert_rules is distinct from old.alert_rules)) then
    raise exception 'Only the Owner and Admins can change monitoring rules.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger intent_settings_monitor_guard before insert or update on public.intent_settings
  for each row execute function public.intent_settings_monitor_guard();

-- Checks and tidies monitoring rules (raises on anything unknown). Keep in step with cleanMonitor() in monitor.ts.
create function public.monitor_clean(m jsonb)
returns jsonb
language plpgsql immutable set search_path = ''
as $$
declare
  k text;
  v jsonb;
  out jsonb := '{}';
  item text;
  items jsonb;
begin
  if m is null or jsonb_typeof(m) <> 'object' then
    raise exception 'Monitoring rules must be an object.' using errcode = '22023';
  end if;
  for k, v in select * from jsonb_each(m) loop
    if k = 'scope' then
      if v #>> '{}' not in ('tracked', 'lists', 'all') then
        raise exception 'Scope is tracked, lists or all.' using errcode = '22023';
      end if;
      out := out || jsonb_build_object(k, v);
    elsif k = 'frequency' then
      if v #>> '{}' not in ('daily', 'weekly', 'monthly') then
        raise exception 'Frequency is daily, weekly or monthly.' using errcode = '22023';
      end if;
      out := out || jsonb_build_object(k, v);
    elsif k in ('lists', 'companies', 'topics', 'industries', 'locations', 'technologies', 'categories', 'competitors') then
      if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) > 100 then
        raise exception 'Each rule is a list of at most 100 items.' using errcode = '22023';
      end if;
      items := '[]';
      for item in select distinct on (lower(btrim(e))) btrim(e) from jsonb_array_elements_text(v) e where btrim(e) <> '' loop
        if k in ('lists', 'companies', 'topics') and item !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          raise exception 'Unknown id in %.', k using errcode = '22023';
        end if;
        if k = 'categories' and item !~ '^[a-z_]{1,30}$' then
          raise exception 'Unknown signal category.' using errcode = '22023';
        end if;
        if char_length(item) > 100 then
          raise exception 'Keep each rule under 100 characters.' using errcode = '22023';
        end if;
        items := items || to_jsonb(case when k = 'competitors' then lower(item) else item end);
      end loop;
      out := out || jsonb_build_object(k, items);
    else
      raise exception 'Unknown monitoring rule "%".', k using errcode = '22023';
    end if;
  end loop;
  return out;
end;
$$;

-- Checks alert rules. Keep in step with cleanAlertRules() in alerts.ts.
create function public.alert_rules_clean(r jsonb)
returns jsonb
language plpgsql immutable set search_path = ''
as $$
declare
  t text;
  v jsonb;
  types jsonb := '{}';
  out jsonb := '{}';
  jump numeric;
begin
  if r is null or jsonb_typeof(r) <> 'object' then
    raise exception 'Alert rules must be an object.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_object_keys(r) x where x not in ('types', 'score_jump')) then
    raise exception 'Unknown alert rule.' using errcode = '22023';
  end if;
  if r ? 'types' then
    if jsonb_typeof(r -> 'types') <> 'object' then
      raise exception 'Alert types must be an object.' using errcode = '22023';
    end if;
    for t, v in select * from jsonb_each(r -> 'types') loop
      if t not in ('high_value_signal', 'intent_band', 'tender', 'funding', 'leadership', 'job_post', 'tech_replacement', 'expansion', 'score_jump', 'website_intent') then
        raise exception 'Unknown alert type "%".', t using errcode = '22023';
      end if;
      if jsonb_typeof(v) <> 'object'
         or exists (select 1 from jsonb_object_keys(v) x where x not in ('on', 'min'))
         or (v ? 'on' and jsonb_typeof(v -> 'on') <> 'boolean')
         or (v ? 'min' and coalesce(v ->> 'min', '') not in ('low', 'medium', 'high', 'very_high')) then
        raise exception 'Each alert type has on (true or false) and min (low, medium, high or very_high).' using errcode = '22023';
      end if;
      types := types || jsonb_build_object(t, v);
    end loop;
    out := out || jsonb_build_object('types', types);
  end if;
  if r ? 'score_jump' then
    if jsonb_typeof(r -> 'score_jump') <> 'number' then
      raise exception 'The score jump is a number of points.' using errcode = '22023';
    end if;
    jump := round((r ->> 'score_jump')::numeric);
    if jump < 5 or jump > 60 then
      raise exception 'The score jump is 5 to 60 points.' using errcode = '22023';
    end if;
    out := out || jsonb_build_object('score_jump', jump);
  end if;
  return out;
end;
$$;

-- Saves the monitoring rules, the alert rules and the keywords. Owner and Admins.
create function public.save_monitoring_rules(ws uuid, monitor_in jsonb, alert_rules_in jsonb, keywords_in text[] default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  m jsonb := public.monitor_clean(coalesce(monitor_in, '{}'));
  a jsonb := public.alert_rules_clean(coalesce(alert_rules_in, '{}'));
  kw text[];
  saved public.intent_settings;
begin
  if not public.is_workspace_member(ws) or not public.is_team_admin() then
    raise exception 'Only the Owner and Admins can change monitoring rules.' using errcode = '42501';
  end if;
  -- Ids must belong to this workspace (or be built-in topics).
  if exists (select 1 from jsonb_array_elements_text(coalesce(m -> 'lists', '[]')) x
             where not exists (select 1 from public.lead_lists l where l.id = x::uuid and l.workspace_id = ws))
     or exists (select 1 from jsonb_array_elements_text(coalesce(m -> 'companies', '[]')) x
                where not exists (select 1 from public.companies c where c.id = x::uuid and c.workspace_id = ws))
     or exists (select 1 from jsonb_array_elements_text(coalesce(m -> 'topics', '[]')) x
                where not exists (select 1 from public.intent_topics t where t.id = x::uuid and (t.workspace_id is null or t.workspace_id = ws))) then
    raise exception 'A list, company or topic in the rules isn''t in this workspace.' using errcode = '22023';
  end if;
  if keywords_in is not null then
    select coalesce(array_agg(distinct left(btrim(k), 60)), '{}') into kw from unnest(keywords_in) k where btrim(k) <> '';
    if cardinality(kw) > 30 then
      raise exception 'Use at most 30 keywords.' using errcode = '22023';
    end if;
  end if;
  insert into public.intent_settings (workspace_id, monitor, alert_rules, keywords, updated_by, updated_at)
  values (ws, m, a, coalesce(kw, '{}'), (select auth.uid()), now())
  on conflict (workspace_id) do update set monitor = excluded.monitor, alert_rules = excluded.alert_rules,
    keywords = case when keywords_in is null then intent_settings.keywords else excluded.keywords end,
    updated_by = excluded.updated_by, updated_at = now()
  returning * into saved;
  return jsonb_build_object('monitor', saved.monitor, 'alert_rules', saved.alert_rules, 'keywords', to_jsonb(saved.keywords));
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. What the scheduled checks look at
-- ---------------------------------------------------------------------------

-- Whether the rules monitor a company. `tracked` is the caller's own idea of a watched company
-- (open deal, on a list, already showing intent); with no rules this returns exactly that.
create function public.monitor_allows(ws uuid, company uuid, tracked boolean)
returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  m jsonb;
  base boolean;
  c public.companies;
begin
  select s.monitor into m from public.intent_settings s where s.workspace_id = ws;
  if m is null or m = '{}'::jsonb or m - 'frequency' - 'categories' - 'competitors' = '{}'::jsonb then
    return coalesce(tracked, false);
  end if;
  if company::text in (select jsonb_array_elements_text(coalesce(m -> 'companies', '[]'))) then
    return true;
  end if;
  base := case coalesce(m ->> 'scope', 'tracked')
    when 'all' then true
    when 'lists' then exists (select 1 from public.lead_list_members lm
                              where lm.company_id = company and lm.workspace_id = ws
                                and lm.list_id::text in (select jsonb_array_elements_text(coalesce(m -> 'lists', '[]'))))
    else coalesce(tracked, false)
  end;
  if not base then
    return false;
  end if;
  select * into c from public.companies x where x.id = company and x.workspace_id = ws;
  if c.id is null then
    return false;
  end if;
  if jsonb_array_length(coalesce(m -> 'industries', '[]')) > 0 and not exists (
       select 1 from jsonb_array_elements_text(m -> 'industries') i
       where position(lower(i) in lower(coalesce(c.category, '') || ' ' || coalesce(c.facts -> 'industry' ->> 'value', ''))) > 0) then
    return false;
  end if;
  if jsonb_array_length(coalesce(m -> 'locations', '[]')) > 0 and not exists (
       select 1 from jsonb_array_elements_text(m -> 'locations') l
       where upper(l) = upper(coalesce(c.country, '')) or lower(l) = lower(coalesce(c.city, ''))) then
    return false;
  end if;
  if jsonb_array_length(coalesce(m -> 'technologies', '[]')) > 0 and not exists (
       select 1 from public.company_tools t
       where t.company_id = c.id and t.removed_at is null
         and lower(t.name) in (select lower(x) from jsonb_array_elements_text(m -> 'technologies') x)) then
    return false;
  end if;
  if jsonb_array_length(coalesce(m -> 'topics', '[]')) > 0 and not exists (
       select 1 from public.company_scores cs
       where cs.company_id = c.id
         and cs.topic_ids && array(select x::uuid from jsonb_array_elements_text(m -> 'topics') x)) then
    return false;
  end if;
  return true;
end;
$$;

-- How long a checked company rests before the scheduled checks look again.
create function public.monitor_interval(ws uuid, fallback interval)
returns interval
language sql stable security definer set search_path = ''
as $$
  select case (select s.monitor ->> 'frequency' from public.intent_settings s where s.workspace_id = ws)
    when 'daily' then interval '20 hours'
    when 'monthly' then interval '27 days'
    else fallback
  end
$$;

-- Whether a kind's signal category is watched (no categories chosen: all are).
create function public.monitor_category_on(ws uuid, kind text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select jsonb_array_length(coalesce(s.monitor -> 'categories', '[]')) = 0
        or public.signal_category(kind) in (select jsonb_array_elements_text(s.monitor -> 'categories'))
    from public.intent_settings s where s.workspace_id = ws), true)
$$;

-- Patches a function's definition: each [from, to] pair must be found exactly once.
create function pg_temp.intel4_patch_function(fn regprocedure, pairs text[][])
returns void
language plpgsql
as $$
declare
  def text := pg_catalog.pg_get_functiondef(fn);
  i integer;
begin
  for i in 1 .. array_length(pairs, 1) loop
    if position(pairs[i][2] in def) > 0 then
      continue; -- already patched
    end if;
    if position(pairs[i][1] in def) = 0 then
      raise exception '% no longer has "%"; update this migration.', fn, left(pairs[i][1], 80);
    end if;
    def := replace(def, pairs[i][1], pairs[i][2]);
  end loop;
  execute def;
end;
$$;

select pg_temp.intel4_patch_function('public.signal_watch_targets(integer, integer, interval)'::regprocedure, array[
  array['and (c.signals_checked_at is null or c.signals_checked_at < now() - stale)',
        'and (c.signals_checked_at is null or c.signals_checked_at < now() - public.monitor_interval(c.workspace_id, stale))'],
  array[$q$and (exists (select 1 from public.deals d where d.company_id = c.id and d.workspace_id = c.workspace_id and d.stage in ('lead', 'qualified', 'booked'))
           or exists (select 1 from public.lead_list_members m where m.company_id = c.id and m.workspace_id = c.workspace_id))$q$,
        $q$and public.monitor_allows(c.workspace_id, c.id, (exists (select 1 from public.deals d where d.company_id = c.id and d.workspace_id = c.workspace_id and d.stage in ('lead', 'qualified', 'booked'))
           or exists (select 1 from public.lead_list_members m where m.company_id = c.id and m.workspace_id = c.workspace_id)))$q$]
]);

select pg_temp.intel4_patch_function('public.intent_watch_targets(text, integer, integer, interval)'::regprocedure, array[
  array['where (k.checked_at is null or k.checked_at < now() - stale)',
        'where (k.checked_at is null or k.checked_at < now() - public.monitor_interval(c.workspace_id, stale))'],
  array['where coalesce((s.watch ->> dk.kind)::boolean, true)',
        'where coalesce((s.watch ->> dk.kind)::boolean, true) and public.monitor_category_on(c.workspace_id, dk.kind)'],
  array[$q$and (exists (select 1 from public.deals d where d.company_id = c.id and d.workspace_id = c.workspace_id and d.stage in ('lead', 'qualified', 'booked'))
           or exists (select 1 from public.lead_list_members m where m.company_id = c.id and m.workspace_id = c.workspace_id)
           or c.intent_score >= 30)$q$,
        $q$and public.monitor_allows(c.workspace_id, c.id, (exists (select 1 from public.deals d where d.company_id = c.id and d.workspace_id = c.workspace_id and d.stage in ('lead', 'qualified', 'booked'))
           or exists (select 1 from public.lead_list_members m where m.company_id = c.id and m.workspace_id = c.workspace_id)
           or c.intent_score >= 30))$q$]
]);

-- ---------------------------------------------------------------------------
-- 3. Alerts
-- ---------------------------------------------------------------------------

create table public.intel_alerts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  type text not null check (type in ('high_value_signal', 'intent_band', 'tender', 'funding', 'leadership', 'job_post', 'tech_replacement', 'expansion', 'score_jump', 'website_intent')),
  -- One event, one alert: signal:<id>, tender:<id>, intent:<company>:<day the streak began>, jump:<company>:<day>.
  event_key text not null check (char_length(event_key) between 1 and 200),
  strength real not null check (strength >= 0 and strength <= 1),
  level text not null check (level in ('low', 'medium', 'high', 'very_high')),
  company_id uuid references public.companies (id) on delete cascade,
  signal_id uuid references public.company_signals (id) on delete set null,
  tender_id uuid references public.tenders (id) on delete set null,
  title text not null check (char_length(title) between 1 and 200),
  body text check (body is null or char_length(body) <= 500),
  -- A page in the workspace (leads/companies/<id>, leads/tenders, ...), without /app/<slug>.
  page text not null check (char_length(page) <= 300 and page !~ '^/' and page !~ '//'),
  -- What the alert rests on: evidence ids, the scores before and after, the tender's terms.
  evidence jsonb not null default '{}' check (jsonb_typeof(evidence) = 'object' and octet_length(evidence::text) <= 4000),
  created_at timestamptz not null default now(),
  unique (workspace_id, event_key)
);
create index intel_alerts_list_idx on public.intel_alerts (workspace_id, created_at desc);
create index intel_alerts_recent_idx on public.intel_alerts (created_at, level);
create index intel_alerts_company_idx on public.intel_alerts (company_id) where company_id is not null;

create trigger intel_alerts_links before insert or update on public.intel_alerts
  for each row execute function public.same_workspace_links();

alter table public.intel_alerts enable row level security;
create policy intel_alerts_select on public.intel_alerts for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------------------
-- 4. Per-person alert channels
-- ---------------------------------------------------------------------------

alter table public.user_settings
  -- { in_app, mac, digest, digest_hour, mute_until } (apps/web/src/lib/user-settings.ts ALERT_DEFAULTS).
  add column alert_prefs jsonb not null default '{}' check (jsonb_typeof(alert_prefs) = 'object' and octet_length(alert_prefs::text) <= 500);

-- Whether a person gets alerts on a channel now (in_app, mac or digest). Mute holds back mac and digest.
create function public.alert_channel_on(uid uuid, channel text, at_time timestamptz default now())
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select coalesce((s.alert_prefs ->> channel)::boolean, true)
       and (channel = 'in_app' or s.alert_prefs ->> 'mute_until' is null or (s.alert_prefs ->> 'mute_until')::timestamptz <= at_time)
    from public.user_settings s where s.user_id = uid), true)
$$;

-- Changes the caller's alert channels: a patch of in_app, mac, digest (booleans), digest_hour (0-23)
-- and mute_until (a time, or null to unmute).
create function public.set_my_alert_prefs(patch jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  k text;
  v jsonb;
  prefs jsonb;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if patch is null or jsonb_typeof(patch) <> 'object' then
    raise exception 'Unknown alert setting.' using errcode = '22023';
  end if;
  for k, v in select * from jsonb_each(patch) loop
    if k in ('in_app', 'mac', 'digest') then
      if jsonb_typeof(v) <> 'boolean' then
        raise exception 'Unknown alert setting.' using errcode = '22023';
      end if;
    elsif k = 'digest_hour' then
      if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric not between 0 and 23 or (v #>> '{}')::numeric <> trunc((v #>> '{}')::numeric) then
        raise exception 'Choose an hour from 0 to 23.' using errcode = '22023';
      end if;
    elsif k = 'mute_until' then
      if jsonb_typeof(v) <> 'null' and (jsonb_typeof(v) <> 'string' or (v #>> '{}') !~ '^\d{4}-\d{2}-\d{2}T') then
        raise exception 'Mute until a time, or unmute.' using errcode = '22023';
      end if;
      if jsonb_typeof(v) = 'string' then
        perform (v #>> '{}')::timestamptz;
      end if;
    else
      raise exception 'Unknown alert setting.' using errcode = '22023';
    end if;
  end loop;
  insert into public.user_settings (user_id) values (me) on conflict (user_id) do nothing;
  update public.user_settings s
  set alert_prefs = jsonb_strip_nulls(s.alert_prefs || patch)
  where s.user_id = me
  returning s.alert_prefs into prefs;
  return prefs;
end;
$$;

-- Writes alerts for a workspace (service role, the worker): [{ type, event_key, strength, level, company_id,
-- signal_id, tender_id, title, body, page, evidence }]. An event already alerted is skipped. Each new alert
-- reaches the bell of every member who keeps in-app alerts on. Returns how many were new.
create function public.record_intel_alerts(ws uuid, alerts jsonb)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  if alerts is null or jsonb_typeof(alerts) <> 'array' or jsonb_array_length(alerts) > 500 then
    raise exception 'Send at most 500 alerts at a time.' using errcode = '22023';
  end if;
  with a as (
    select x.* from jsonb_to_recordset(alerts) as x(type text, event_key text, strength real, level text, company_id uuid,
      signal_id uuid, tender_id uuid, title text, body text, page text, evidence jsonb)
  ), ins as (
    insert into public.intel_alerts (workspace_id, type, event_key, strength, level, company_id, signal_id, tender_id, title, body, page, evidence)
    select ws, a.type, left(a.event_key, 200), least(1, greatest(0, a.strength)), a.level, a.company_id, a.signal_id, a.tender_id,
      left(a.title, 200), left(a.body, 500), left(a.page, 300), coalesce(a.evidence, '{}')
    from a
    on conflict (workspace_id, event_key) do nothing
    returning id, type, title, body, page, created_at
  ), bell as (
    insert into public.notifications (workspace_id, user_id, kind, title, body, link, created_at)
    select ws, m.user_id, 'alert.' || ins.type, ins.title, ins.body, public.workspace_path(ws, ins.page), ins.created_at
    from ins
    join public.workspace_members m on m.workspace_id = ws
    where public.alert_channel_on(m.user_id, 'in_app')
    returning 1
  )
  select count(*) into n from ins;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. The daily digest
-- ---------------------------------------------------------------------------

create table public.alert_digests (
  user_id uuid not null references auth.users (id) on delete cascade,
  -- The day in the person's time zone.
  day date not null,
  since_at timestamptz not null,
  until_at timestamptz not null,
  alert_count integer,
  sent_at timestamptz,
  primary key (user_id, day)
);
create index alert_digests_user_idx on public.alert_digests (user_id, until_at desc);
alter table public.alert_digests enable row level security;
create policy alert_digests_select on public.alert_digests for select to authenticated using (user_id = (select auth.uid()));

-- People whose digest is due at this time: digest on, not muted, in a workspace, at their hour in their time zone,
-- and none yet today. `since` is where their last digest ended (else a day ago).
create function public.alert_digest_due(at_time timestamptz default now())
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
    and extract(hour from at_time at time zone z.tz) = coalesce((s.alert_prefs ->> 'digest_hour')::integer, 8)
    and not exists (select 1 from public.alert_digests d where d.user_id = p.id and d.day = (at_time at time zone z.tz)::date)
$$;

-- Takes a person's digest slot for the day (true once; false when another run already took it).
create function public.claim_alert_digest(uid uuid, day_in date, since_in timestamptz, until_in timestamptz)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.alert_digests (user_id, day, since_at, until_at) values (uid, day_in, since_in, until_in)
  on conflict (user_id, day) do nothing;
  return found;
end;
$$;

-- What goes in a person's digest: alerts in their workspaces between since and until, strongest first.
create function public.alert_digest_items(uid uuid, since_in timestamptz, until_in timestamptz, max_count integer default 40)
returns table (workspace_slug text, workspace_name text, type text, level text, strength real, title text, body text, link text, created_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select w.slug, w.name, a.type, a.level, a.strength, a.title, a.body, public.workspace_path(a.workspace_id, a.page), a.created_at
  from public.intel_alerts a
  join public.workspace_members m on m.workspace_id = a.workspace_id and m.user_id = uid
  join public.workspaces w on w.id = a.workspace_id and w.suspended_at is null
  where a.created_at > since_in and a.created_at <= until_in
  order by a.strength desc, a.created_at desc
  limit least(greatest(coalesce(max_count, 40), 1), 200)
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------

revoke all on public.intel_alerts, public.alert_digests from anon, authenticated;
grant select on public.intel_alerts, public.alert_digests to authenticated;
grant all on public.intel_alerts, public.alert_digests to service_role;

revoke all on function public.intent_settings_monitor_guard(), public.monitor_clean(jsonb), public.alert_rules_clean(jsonb),
  public.save_monitoring_rules(uuid, jsonb, jsonb, text[]), public.monitor_allows(uuid, uuid, boolean), public.monitor_interval(uuid, interval),
  public.monitor_category_on(uuid, text), public.alert_channel_on(uuid, text, timestamptz), public.set_my_alert_prefs(jsonb),
  public.record_intel_alerts(uuid, jsonb), public.alert_digest_due(timestamptz), public.claim_alert_digest(uuid, date, timestamptz, timestamptz),
  public.alert_digest_items(uuid, timestamptz, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.save_monitoring_rules(uuid, jsonb, jsonb, text[]), public.set_my_alert_prefs(jsonb) to authenticated, service_role;
grant execute on function public.monitor_clean(jsonb), public.alert_rules_clean(jsonb), public.monitor_allows(uuid, uuid, boolean),
  public.monitor_interval(uuid, interval), public.monitor_category_on(uuid, text), public.alert_channel_on(uuid, text, timestamptz),
  public.record_intel_alerts(uuid, jsonb), public.alert_digest_due(timestamptz), public.claim_alert_digest(uuid, date, timestamptz, timestamptz),
  public.alert_digest_items(uuid, timestamptz, timestamptz, integer) to service_role;
