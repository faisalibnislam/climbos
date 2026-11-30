-- Buying intent, part 1: the signal model and the intent score.
--
-- 1. company_signals grows into an evidence store: new kinds (funding,
--    leadership, expansion, news, tool_change, advertising, engagement), and
--    for each signal its strength (0..1, null = the kind's default), when the
--    event happened (event_at), its source (source, source_url), a plain
--    one-line reason, and a dedupe_key so the same event is recorded once per
--    company (or, for engagement, per person). Engagement signals name the
--    person (contact_id); a person without a company has a signal with no
--    company.
-- 2. intent_settings: per workspace, its own weights per kind, the kinds it
--    watches, keywords for its offer, whether AI may suggest a likely need,
--    and weights learned from its deals (written by the worker).
-- 3. The intent score on companies and contacts, kept by the database:
--    intent_signal (0..1) = clamp(best + 0.35 second + 0.12 third), each term
--    strength x weight x recency (step decay: <=7 days 1, <=30 0.85, <=90
--    0.55, <=180 0.3, older 0.15); intent_score = 100 x that; intent_priority
--    = 100 x (0.55 intent_signal + 0.45 fit) with a missing fit counted as
--    0.5. Mirrors packages/leads/src/intent/score.ts (adapted from Signal
--    Prospector, MIT); tests/intent.test.ts checks they agree. Recomputed by
--    a trigger whenever a company's signals change, and daily for decay
--    (intent_daily(), run by the worker). Members can't write these columns.
-- 4. company_intent_history: one score per company per day, for "Hot this
--    week" and the weekly digest.

-- ---------------------------------------------------------------------------
-- 1. Signals
-- ---------------------------------------------------------------------------

-- The kinds are extended from what is there, so another migration's additions are kept.
do $$
declare
  def text;
  kinds text[];
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def from pg_catalog.pg_constraint c
  where c.conname = 'company_signals_kind_check' and c.conrelid = 'public.company_signals'::regclass;
  select array_agg(distinct k order by k) into kinds
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as k
    union
    select unnest(string_to_array((regexp_match(def, '''\{([a-z_,]*)\}'''))[1], ','))
    union
    select unnest(array['funding', 'leadership', 'expansion', 'news', 'tool_change', 'advertising', 'engagement'])
  ) x
  where k <> '';
  if coalesce(cardinality(kinds), 0) < 10 then
    raise exception 'company_signals_kind_check lists fewer kinds than expected (%); update this migration.', def;
  end if;
  alter table public.company_signals drop constraint company_signals_kind_check;
  execute format('alter table public.company_signals add constraint company_signals_kind_check check (kind = any (%L::text[]))', kinds);
end $$;

alter table public.company_signals
  alter column company_id drop not null,
  add column contact_id uuid references public.contacts (id) on delete cascade,
  add column strength real check (strength is null or (strength >= 0 and strength <= 1)),
  add column event_at timestamptz,
  add column source text check (source is null or source ~ '^[a-z0-9_]{1,40}$'),
  add column source_url text check (source_url is null or (char_length(source_url) <= 2000 and source_url ~ '^https?://')),
  add column reason text check (reason is null or char_length(reason) between 1 and 200),
  add column dedupe_key text check (dedupe_key is null or char_length(dedupe_key) between 1 and 300),
  add constraint company_signals_subject check (company_id is not null or contact_id is not null);

-- One row per event: per company for company signals, per person for engagement.
create unique index company_signals_dedupe_idx on public.company_signals (workspace_id, kind, dedupe_key, coalesce(contact_id, company_id))
  where dedupe_key is not null;
create index company_signals_contact_idx on public.company_signals (contact_id, detected_at desc) where contact_id is not null;
create index company_signals_workspace_kind_idx on public.company_signals (workspace_id, kind, detected_at desc);

-- ---------------------------------------------------------------------------
-- 2. Settings
-- ---------------------------------------------------------------------------

-- Keep in step with DEFAULT_STRENGTH in packages/leads/src/intent/kinds.ts.
create function public.intent_default_strength(kind text)
returns double precision
language sql immutable set search_path = ''
as $$
  select case kind
    when 'funding' then 0.95
    when 'leadership' then 0.85
    when 'expansion' then 0.8
    when 'hiring' then 0.7
    when 'advertising' then 0.7
    when 'tool_change' then 0.65
    when 'engagement' then 0.6
    when 'news' then 0.45
    when 'website_change' then 0.4
    when 'registry' then 0.3
  end::double precision
$$;

create table public.intent_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  -- { kind: 0..1 }: the workspace's own weight for a kind (missing: learned, else default).
  weights jsonb not null default '{}' check (jsonb_typeof(weights) = 'object' and octet_length(weights::text) <= 2000),
  -- { kind: false } turns a detector off (missing: on).
  watch jsonb not null default '{}' check (jsonb_typeof(watch) = 'object' and octet_length(watch::text) <= 2000),
  -- Words for the problem the workspace solves, matched against job posts and headlines (with its offerings).
  keywords text[] not null default '{}' check (cardinality(keywords) <= 30),
  -- Whether AI may suggest a likely need for the hottest companies (intent_match, 1 credit each).
  ai_match boolean not null default true,
  -- Written by the worker: { weights, deals, won, lost, kinds, at } (packages/leads/src/intent/learn.ts).
  learned jsonb check (learned is null or (jsonb_typeof(learned) = 'object' and octet_length(learned::text) <= 8000)),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.intent_settings enable row level security;
create policy intent_settings_select on public.intent_settings for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- The weight in force for a kind: the workspace's own, then learned, then the default.
create function public.intent_weight(ws uuid, kind text)
returns double precision
language sql stable security definer set search_path = ''
as $$
  select least(1, greatest(0, coalesce(
    case when jsonb_typeof(s.weights -> kind) = 'number' then (s.weights ->> kind)::double precision end,
    case when jsonb_typeof(s.learned -> 'weights' -> kind) = 'number' then (s.learned -> 'weights' ->> kind)::double precision end,
    public.intent_default_strength(kind)
  )))
  from (select 1) one
  left join public.intent_settings s on s.workspace_id = ws
$$;

-- Step recency decay (score.ts recencyFactor): more than a day ahead counts as stale.
create function public.intent_recency(at timestamptz, now_at timestamptz)
returns double precision
language sql immutable set search_path = ''
as $$
  select case
    when at is null then 0.5
    when extract(epoch from (now_at - at)) / 86400 < -1 then 0.15
    when extract(epoch from (now_at - at)) / 86400 <= 7 then 1
    when extract(epoch from (now_at - at)) / 86400 <= 30 then 0.85
    when extract(epoch from (now_at - at)) / 86400 <= 90 then 0.55
    when extract(epoch from (now_at - at)) / 86400 <= 180 then 0.3
    else 0.15
  end::double precision
$$;

-- ---------------------------------------------------------------------------
-- 3. Scores on companies and contacts
-- ---------------------------------------------------------------------------

alter table public.companies
  add column intent_signal real check (intent_signal is null or (intent_signal >= 0 and intent_signal <= 1)),
  add column intent_score smallint check (intent_score is null or (intent_score between 0 and 100)),
  -- [{ signal_id, kind, text, count, at }], strongest first, at most 3.
  add column intent_reasons jsonb not null default '[]' check (jsonb_typeof(intent_reasons) = 'array' and jsonb_array_length(intent_reasons) <= 3),
  -- The kinds behind the score, for filters.
  add column intent_kinds text[] not null default '{}',
  add column intent_scored_at timestamptz,
  -- AI's "Likely need" (part 4): { offering, because, signal_ids, at }.
  add column intent_need jsonb check (intent_need is null or (jsonb_typeof(intent_need) = 'object' and octet_length(intent_need::text) <= 4000)),
  -- Fit x intent, for ranking (score.ts priorityScore).
  add column intent_priority smallint generated always as (
    round(100 * (0.55 * coalesce(intent_signal, 0)::numeric + 0.45 * coalesce(fit_score / 100.0, 0.5)))::smallint
  ) stored;
create index companies_workspace_intent_idx on public.companies (workspace_id, intent_score desc nulls last);
create index companies_workspace_priority_idx on public.companies (workspace_id, intent_priority desc);
create index companies_intent_kinds_idx on public.companies using gin (intent_kinds);

alter table public.contacts
  add column intent_signal real check (intent_signal is null or (intent_signal >= 0 and intent_signal <= 1)),
  add column intent_score smallint check (intent_score is null or (intent_score between 0 and 100)),
  add column intent_reasons jsonb not null default '[]' check (jsonb_typeof(intent_reasons) = 'array' and jsonb_array_length(intent_reasons) <= 3),
  add column intent_scored_at timestamptz;
create index contacts_workspace_intent_idx on public.contacts (workspace_id, intent_score desc nulls last);
-- contacts has column-level update grants (20261129320000): the new columns aren't granted, so members can't write them.

-- Members can edit companies, but not their intent: only the database's own functions write it.
create function public.companies_intent_guard()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.intent_signal := null;
    new.intent_score := null;
    new.intent_reasons := '[]';
    new.intent_kinds := '{}';
    new.intent_scored_at := null;
    new.intent_need := null;
  else
    new.intent_signal := old.intent_signal;
    new.intent_score := old.intent_score;
    new.intent_reasons := old.intent_reasons;
    new.intent_kinds := old.intent_kinds;
    new.intent_scored_at := old.intent_scored_at;
    new.intent_need := old.intent_need;
  end if;
  return new;
end;
$$;
create trigger companies_intent_guard before insert or update on public.companies
  for each row execute function public.companies_intent_guard();

-- Scores for a workspace's companies (all, or only those listed), as of at_time.
-- Same maths as score.ts scoreIntent: values rounded to 3 places, ties by date then id.
create function public.intent_company_scores(ws uuid, only_companies uuid[] default null, at_time timestamptz default now())
returns table (company_id uuid, signal_score double precision, score integer, reasons jsonb, kinds text[])
language sql stable security definer set search_path = ''
as $$
  with s as (
    select cs.id, cs.company_id, cs.kind, coalesce(nullif(btrim(cs.reason), ''), cs.title) as text,
      coalesce(cs.event_at, cs.detected_at) as at,
      round((least(1, greatest(0,
        least(1, greatest(0, coalesce(cs.strength, public.intent_default_strength(cs.kind))))
        * public.intent_weight(ws, cs.kind) / public.intent_default_strength(cs.kind)))
        * public.intent_recency(coalesce(cs.event_at, cs.detected_at), at_time))::numeric, 3) as value
    from public.company_signals cs
    where cs.workspace_id = ws and cs.company_id is not null
      and (only_companies is null or cs.company_id = any (only_companies))
  ), v as (
    select s.*, row_number() over (partition by s.company_id order by s.value desc, s.at desc, s.id::text) as rn
    from s where s.value > 0
  ), total as (
    select v.company_id,
      round(least(1, sum(case v.rn when 1 then v.value when 2 then v.value * 0.35 when 3 then v.value * 0.12 else 0 end))::numeric, 3)::double precision as ss,
      array_agg(distinct v.kind order by v.kind) as kinds
    from v group by v.company_id
  ), g as (
    select v.company_id, v.kind, lower(v.text) as k,
      (array_agg(v.text order by v.value desc, v.at desc, v.id::text))[1] as text,
      (array_agg(v.id order by v.value desc, v.at desc, v.id::text))[1] as signal_id,
      count(*)::integer as n, max(v.at) as at, max(v.value) as value
    from v group by v.company_id, v.kind, lower(v.text)
  ), gr as (
    select g.*, row_number() over (partition by g.company_id order by g.value desc, g.at desc) as gn from g
  )
  select t.company_id, t.ss, round((t.ss * 100)::numeric)::integer,
    coalesce((select jsonb_agg(jsonb_build_object('signal_id', gr.signal_id, 'kind', gr.kind, 'text', left(gr.text, 200), 'count', gr.n, 'at', gr.at) order by gr.gn)
      from gr where gr.company_id = t.company_id and gr.gn <= 3), '[]'::jsonb),
    t.kinds
  from total t
$$;

-- The same for people: the signals that name them (their own engagement).
create function public.intent_contact_scores(ws uuid, only_contacts uuid[] default null, at_time timestamptz default now())
returns table (contact_id uuid, signal_score double precision, score integer, reasons jsonb)
language sql stable security definer set search_path = ''
as $$
  with s as (
    select cs.id, cs.contact_id, cs.kind, coalesce(nullif(btrim(cs.reason), ''), cs.title) as text,
      coalesce(cs.event_at, cs.detected_at) as at,
      round((least(1, greatest(0,
        least(1, greatest(0, coalesce(cs.strength, public.intent_default_strength(cs.kind))))
        * public.intent_weight(ws, cs.kind) / public.intent_default_strength(cs.kind)))
        * public.intent_recency(coalesce(cs.event_at, cs.detected_at), at_time))::numeric, 3) as value
    from public.company_signals cs
    where cs.workspace_id = ws and cs.contact_id is not null
      and (only_contacts is null or cs.contact_id = any (only_contacts))
  ), v as (
    select s.*, row_number() over (partition by s.contact_id order by s.value desc, s.at desc, s.id::text) as rn
    from s where s.value > 0
  ), total as (
    select v.contact_id,
      round(least(1, sum(case v.rn when 1 then v.value when 2 then v.value * 0.35 when 3 then v.value * 0.12 else 0 end))::numeric, 3)::double precision as ss
    from v group by v.contact_id
  ), g as (
    select v.contact_id, v.kind, lower(v.text) as k,
      (array_agg(v.text order by v.value desc, v.at desc, v.id::text))[1] as text,
      (array_agg(v.id order by v.value desc, v.at desc, v.id::text))[1] as signal_id,
      count(*)::integer as n, max(v.at) as at, max(v.value) as value
    from v group by v.contact_id, v.kind, lower(v.text)
  ), gr as (
    select g.*, row_number() over (partition by g.contact_id order by g.value desc, g.at desc) as gn from g
  )
  select t.contact_id, t.ss, round((t.ss * 100)::numeric)::integer,
    coalesce((select jsonb_agg(jsonb_build_object('signal_id', gr.signal_id, 'kind', gr.kind, 'text', left(gr.text, 200), 'count', gr.n, 'at', gr.at) order by gr.gn)
      from gr where gr.contact_id = t.contact_id and gr.gn <= 3), '[]'::jsonb)
  from total t
$$;

-- Writes the scores of some (or all) of a workspace's companies and people,
-- clearing the score of any that no longer have a signal. Returns how many
-- companies now have a score.
create function public.intent_recompute(ws uuid, only_companies uuid[] default null, only_contacts uuid[] default null)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer := 0;
begin
  if ws is null then
    return 0;
  end if;
  if only_contacts is null or only_companies is not null then
    with sc as (select * from public.intent_company_scores(ws, only_companies))
    update public.companies c set
      intent_signal = sc.signal_score, intent_score = sc.score, intent_reasons = sc.reasons,
      intent_kinds = sc.kinds, intent_scored_at = now()
    from sc where c.id = sc.company_id and c.workspace_id = ws;
    get diagnostics n = row_count;
    update public.companies c set intent_signal = null, intent_score = null, intent_reasons = '[]', intent_kinds = '{}', intent_scored_at = now()
    where c.workspace_id = ws and c.intent_scored_at is not null and c.intent_score is not null
      and (only_companies is null or c.id = any (only_companies))
      and not exists (select 1 from public.intent_company_scores(ws, array[c.id]) x);
  end if;
  if only_companies is null or only_contacts is not null then
    with sc as (select * from public.intent_contact_scores(ws, only_contacts))
    update public.contacts c set intent_signal = sc.signal_score, intent_score = sc.score, intent_reasons = sc.reasons, intent_scored_at = now()
    from sc where c.id = sc.contact_id and c.workspace_id = ws;
    update public.contacts c set intent_signal = null, intent_score = null, intent_reasons = '[]', intent_scored_at = now()
    where c.workspace_id = ws and c.intent_score is not null
      and (only_contacts is null or c.id = any (only_contacts))
      and not exists (select 1 from public.intent_contact_scores(ws, array[c.id]) x);
  end if;
  return n;
end;
$$;

-- When a signal is added, changed or removed, its company and person are rescored at once.
create function public.company_signals_rescore()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  r public.company_signals := case when tg_op = 'DELETE' then old else new end;
begin
  if r.company_id is not null then
    perform public.intent_recompute(r.workspace_id, array[r.company_id], null);
  end if;
  if r.contact_id is not null then
    perform public.intent_recompute(r.workspace_id, null, array[r.contact_id]);
  end if;
  if tg_op = 'UPDATE' and old.company_id is distinct from new.company_id and old.company_id is not null then
    perform public.intent_recompute(old.workspace_id, array[old.company_id], null);
  end if;
  return null;
end;
$$;
create trigger company_signals_rescore after insert or update or delete on public.company_signals
  for each row execute function public.company_signals_rescore();

-- ---------------------------------------------------------------------------
-- 4. History and the daily pass
-- ---------------------------------------------------------------------------

create table public.company_intent_history (
  company_id uuid not null references public.companies (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  day date not null,
  score smallint not null check (score between 0 and 100),
  primary key (company_id, day)
);
create index company_intent_history_workspace_idx on public.company_intent_history (workspace_id, day desc);
alter table public.company_intent_history enable row level security;
create policy company_intent_history_select on public.company_intent_history for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- The worker's daily pass for one workspace: rescore everything (decay moves
-- with the date), keep today's scores, forget history older than 120 days.
create function public.intent_daily(ws uuid)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  n := public.intent_recompute(ws, null, null);
  insert into public.company_intent_history (company_id, workspace_id, day, score)
  select c.id, c.workspace_id, (now() at time zone 'utc')::date, c.intent_score
  from public.companies c where c.workspace_id = ws and c.intent_score is not null
  on conflict (company_id, day) do update set score = excluded.score;
  delete from public.company_intent_history where workspace_id = ws and day < (now() at time zone 'utc')::date - 120;
  return n;
end;
$$;

-- Workspaces with anything to score (signals, or scores to clear), for the daily pass.
create function public.intent_workspaces()
returns table (workspace_id uuid)
language sql stable security definer set search_path = ''
as $$
  select w.id from public.workspaces w
  where w.suspended_at is null
    and (exists (select 1 from public.company_signals s where s.workspace_id = w.id)
         or exists (select 1 from public.companies c where c.workspace_id = w.id and c.intent_score is not null))
  order by w.id
$$;

-- ---------------------------------------------------------------------------
-- Saving settings (owners and editors)
-- ---------------------------------------------------------------------------

create function public.save_intent_settings(ws uuid, weights_in jsonb, watch_in jsonb, keywords_in text[], ai_match_in boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  known text[] := array['funding', 'leadership', 'expansion', 'hiring', 'advertising', 'tool_change', 'engagement', 'news', 'website_change', 'registry'];
  w jsonb := '{}';
  wt jsonb := '{}';
  kw text[];
  k text;
  v jsonb;
  saved public.intent_settings;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can change buying signal settings.' using errcode = '42501';
  end if;
  for k, v in select * from jsonb_each(coalesce(weights_in, '{}')) loop
    if not (k = any (known)) or jsonb_typeof(v) <> 'number' then
      raise exception 'Unknown signal weight.' using errcode = '22023';
    end if;
    w := w || jsonb_build_object(k, round(least(1, greatest(0, (v #>> '{}')::numeric)), 2));
  end loop;
  for k, v in select * from jsonb_each(coalesce(watch_in, '{}')) loop
    if not (k = any (known)) or jsonb_typeof(v) <> 'boolean' then
      raise exception 'Unknown signal setting.' using errcode = '22023';
    end if;
    if not (v #>> '{}')::boolean then
      wt := wt || jsonb_build_object(k, false);
    end if;
  end loop;
  select coalesce(array_agg(distinct x order by x), '{}') into kw
  from (select left(btrim(regexp_replace(t, '\s+', ' ', 'g')), 60) as x from unnest(coalesce(keywords_in, '{}')) t) y
  where char_length(x) >= 2;
  if cardinality(kw) > 30 then
    raise exception 'At most 30 keywords.' using errcode = '22023';
  end if;
  insert into public.intent_settings (workspace_id, weights, watch, keywords, ai_match, updated_by, updated_at)
  values (ws, w, wt, kw, coalesce(ai_match_in, true), (select auth.uid()), now())
  on conflict (workspace_id) do update set weights = excluded.weights, watch = excluded.watch, keywords = excluded.keywords,
    ai_match = excluded.ai_match, updated_by = excluded.updated_by, updated_at = now()
  returning * into saved;
  perform public.intent_recompute(ws, null, null);
  return to_jsonb(saved) - 'updated_by';
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.intent_settings, public.company_intent_history from anon, authenticated;
grant all on public.intent_settings, public.company_intent_history to service_role;
grant select on public.intent_settings, public.company_intent_history to authenticated;

revoke all on function public.intent_default_strength(text), public.intent_weight(uuid, text), public.intent_recency(timestamptz, timestamptz),
  public.companies_intent_guard(), public.intent_company_scores(uuid, uuid[], timestamptz), public.intent_contact_scores(uuid, uuid[], timestamptz),
  public.intent_recompute(uuid, uuid[], uuid[]), public.company_signals_rescore(), public.intent_daily(uuid), public.intent_workspaces(),
  public.save_intent_settings(uuid, jsonb, jsonb, text[], boolean)
  from public, anon, authenticated;
grant execute on function public.intent_default_strength(text), public.intent_weight(uuid, text), public.intent_recency(timestamptz, timestamptz),
  public.intent_company_scores(uuid, uuid[], timestamptz), public.intent_contact_scores(uuid, uuid[], timestamptz),
  public.intent_recompute(uuid, uuid[], uuid[]), public.intent_daily(uuid), public.intent_workspaces(),
  public.save_intent_settings(uuid, jsonb, jsonb, text[], boolean)
  to service_role;
grant execute on function public.save_intent_settings(uuid, jsonb, jsonb, text[], boolean) to authenticated;
