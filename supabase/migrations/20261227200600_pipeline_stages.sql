-- Pipeline basics (docs/gaps-2026-12.md G13): editable stages with a win probability, a lost reason, and reports.
--
-- pipeline_stages: each workspace's stages, in order. deals.stage (was the enum public.deal_stage) is now the
-- stage's key. Lead, Won and Lost always exist (they can be renamed, not deleted): climbOS puts new deals in Lead,
-- and Won and Lost close a deal, as before. Owners and Admins add, rename, reorder and delete the open stages and set
-- each stage's probability; deleting a stage moves its deals to another one.
--
-- deals.lost_reason (a set list) and deals.lost_note are asked for when a deal is lost; deals.probability overrides
-- its stage's probability for the weighted forecast. pipeline_report reads the numbers for Pipeline › Reports.

-- ---------------------------------------------------------------------------
-- 1. Stages
-- ---------------------------------------------------------------------------

create table public.pipeline_stages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  name text not null check (char_length(btrim(name)) between 1 and 40),
  position integer not null default 0,
  probability integer not null default 0 check (probability between 0 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, key)
);
create index pipeline_stages_ws_idx on public.pipeline_stages (workspace_id, position);

alter table public.pipeline_stages enable row level security;
create policy pipeline_stages_select on public.pipeline_stages for select to authenticated
  using (public.is_workspace_member(workspace_id));
-- Changes go through save_pipeline_stages and delete_pipeline_stage (Owner and Admin).
grant select on public.pipeline_stages to authenticated;
grant all on public.pipeline_stages to service_role;

-- Whether a stage closes a deal: won, lost, or still open.
create function public.pipeline_stage_outcome(key text)
returns text
language sql immutable set search_path = ''
as $$
  select case key when 'won' then 'won' when 'lost' then 'lost' else 'open' end
$$;

create function public.seed_pipeline_stages(ws uuid)
returns void
language sql security definer set search_path = ''
as $$
  insert into public.pipeline_stages (workspace_id, key, name, position, probability)
  values (ws, 'lead', 'Lead', 0, 10), (ws, 'qualified', 'Qualified', 1, 30), (ws, 'booked', 'Booked or quoted', 2, 60),
    (ws, 'won', 'Won', 100, 100), (ws, 'lost', 'Lost', 101, 0)
  on conflict (workspace_id, key) do nothing
$$;

select public.seed_pipeline_stages(id) from public.workspaces;

create function public.workspaces_seed_pipeline()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.seed_pipeline_stages(new.id);
  return null;
end;
$$;
create trigger workspaces_seed_pipeline after insert on public.workspaces
  for each row execute function public.workspaces_seed_pipeline();

-- ---------------------------------------------------------------------------
-- 2. Deals: the stage is a key; lost reason, probability
-- ---------------------------------------------------------------------------

-- Triggers fired by a stage change ("update of stage") block the type change: drop them and put them back as they were.
create temporary table deal_stage_triggers on commit drop as
  select t.tgname, pg_get_triggerdef(t.oid) as def
  from pg_trigger t
  where t.tgrelid = 'public.deals'::regclass and not t.tgisinternal
    and (select attnum from pg_attribute where attrelid = 'public.deals'::regclass and attname = 'stage') = any (t.tgattr::smallint[]);
do $$
declare r record;
begin
  for r in select * from deal_stage_triggers loop
    execute format('drop trigger %I on public.deals', r.tgname);
  end loop;
end;
$$;
alter table public.deals alter column stage drop default;
alter table public.deals alter column stage type text using stage::text;
alter table public.deals alter column stage set default 'lead';
do $$
declare r record;
begin
  for r in select * from deal_stage_triggers loop
    execute r.def;
  end loop;
end;
$$;

alter table public.deals
  add column lost_reason text check (lost_reason is null or lost_reason in ('price', 'timing', 'competitor', 'no_budget', 'no_response', 'not_a_fit', 'other')),
  add column lost_note text check (lost_note is null or char_length(lost_note) <= 500),
  add column probability integer check (probability is null or probability between 0 and 100);
-- deals has no column grants: the team's update rights cover the new columns as they cover the rest.

-- Functions that still name the old enum (casts and variables) now use text, so custom stages work everywhere.
do $$
declare
  f record;
  def text;
begin
  for f in
    select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosrc ~ 'public\.deal_stage(?![_a-z])'
  loop
    def := pg_get_functiondef(f.oid);
    execute regexp_replace(def, 'public\.deal_stage(?![_a-z])', 'text', 'g');
  end loop;
end;
$$;

-- A deal's stage must be one of its workspace's stages.
create function public.deals_stage_exists()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.pipeline_stages s where s.workspace_id = new.workspace_id and s.key = new.stage) then
    raise exception 'That stage doesn''t exist in this pipeline.' using errcode = '23503';
  end if;
  return new;
end;
$$;
create trigger deals_stage_exists before insert or update of stage, workspace_id on public.deals
  for each row execute function public.deals_stage_exists();

-- Moving a deal: as before (closed_at, a timeline line), the line names the stage as the team calls it, and leaving
-- Lost clears the lost reason.
do $$
declare
  def text := pg_get_functiondef('public.deal_stage_changed()'::regprocedure);
  anchor text := $a$'Moved to ' || new.stage::text$a$;
  begin_anchor text := $a$  new.updated_at := now();
$a$;
begin
  if position(anchor in def) = 0 or position(begin_anchor in def) = 0 then raise exception 'deal_stage_changed changed: anchor not found'; end if;
  def := replace(def, anchor, $b$'Moved to ' || coalesce((select ps.name from public.pipeline_stages ps where ps.workspace_id = new.workspace_id and ps.key = new.stage), new.stage::text)$b$);
  def := replace(def, begin_anchor, begin_anchor || $b$  if new.stage <> 'lost' then new.lost_reason := null; new.lost_note := null; end if;
$b$);
  execute def;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Editing stages (Owner and Admin)
-- ---------------------------------------------------------------------------

-- stages: every stage in board order, [{ "key": "qualified" | null (new), "name": "…", "probability": 30 }, …].
-- Lead, Won and Lost must be there; Won and Lost always sort last. Stages left out aren't deleted (see
-- delete_pipeline_stage). Returns the stages as saved.
create function public.save_pipeline_stages(ws uuid, stages jsonb)
returns setof public.pipeline_stages
language plpgsql security definer set search_path = ''
as $$
declare
  s jsonb;
  i integer := 0;
  k text;
  nm text;
  pr integer;
  keys text[] := '{}';
begin
  if ws is null or not public.is_workspace_owner(ws) then
    raise exception 'Only Owners and Admins can change the pipeline''s stages.' using errcode = '42501';
  end if;
  if jsonb_typeof(stages) <> 'array' or jsonb_array_length(stages) not between 3 and 15 then
    raise exception 'A pipeline has 3 to 15 stages.' using errcode = 'P0001';
  end if;
  for s in select value from jsonb_array_elements(stages) loop
    if jsonb_typeof(s) <> 'object' then raise exception 'A stage is not valid.' using errcode = 'P0001'; end if;
    k := nullif(s ->> 'key', '');
    nm := btrim(regexp_replace(coalesce(s ->> 'name', ''), '\s+', ' ', 'g'));
    if char_length(nm) not between 1 and 40 then raise exception 'Give each stage a name under 40 characters.' using errcode = 'P0001'; end if;
    if jsonb_typeof(s -> 'probability') <> 'number' or (s ->> 'probability')::numeric not between 0 and 100 then
      raise exception 'A stage''s probability is 0 to 100%%.' using errcode = 'P0001';
    end if;
    pr := round((s ->> 'probability')::numeric)::integer;
    if k is null then
      k := 's' || substr(md5(gen_random_uuid()::text), 1, 10);
    elsif not exists (select 1 from public.pipeline_stages x where x.workspace_id = ws and x.key = k) then
      raise exception 'A stage is not valid.' using errcode = 'P0001';
    end if;
    if k = any (keys) then raise exception 'A stage is listed twice.' using errcode = 'P0001'; end if;
    keys := keys || k;
    insert into public.pipeline_stages (workspace_id, key, name, position, probability)
    values (ws, k, nm, case k when 'won' then 100 when 'lost' then 101 else i end, pr)
    on conflict (workspace_id, key) do update set name = excluded.name, position = excluded.position,
      probability = excluded.probability, updated_at = now();
    i := i + 1;
  end loop;
  if not (keys @> array['lead', 'won', 'lost']) then
    raise exception 'Lead, Won and Lost always stay (rename them if you like).' using errcode = 'P0001';
  end if;
  if (select count(*) from public.pipeline_stages x where x.workspace_id = ws and x.name in
      (select x2.name from public.pipeline_stages x2 where x2.workspace_id = ws group by x2.name having count(*) > 1)) > 0 then
    raise exception 'Two stages have the same name.' using errcode = 'P0001';
  end if;
  return query select * from public.pipeline_stages x where x.workspace_id = ws order by x.position, x.created_at;
end;
$$;

-- Deletes an open stage, moving its deals to move_to first. Returns how many deals moved.
create function public.delete_pipeline_stage(ws uuid, stage_key text, move_to text)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  if ws is null or not public.is_workspace_owner(ws) then
    raise exception 'Only Owners and Admins can change the pipeline''s stages.' using errcode = '42501';
  end if;
  if stage_key in ('lead', 'won', 'lost') then
    raise exception 'Lead, Won and Lost always stay (rename them if you like).' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.pipeline_stages s where s.workspace_id = ws and s.key = stage_key) then
    raise exception 'Stage not found.' using errcode = 'P0002';
  end if;
  if move_to is null or move_to = stage_key or not exists (select 1 from public.pipeline_stages s where s.workspace_id = ws and s.key = move_to) then
    raise exception 'Choose a stage for its deals.' using errcode = 'P0001';
  end if;
  update public.deals set stage = move_to where workspace_id = ws and stage = stage_key;
  get diagnostics n = row_count;
  delete from public.pipeline_stages where workspace_id = ws and key = stage_key;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Reports
-- ---------------------------------------------------------------------------

-- Pipeline › Reports for the last `days` days (deals created or closed in that time; money by currency):
--   win_rate        won and lost deals closed in the period
--   stages          per stage: deals that were ever in it (of those created in the period), average days in it
--   won_by_month    won value per month (last 12 months)
--   won_by_source   won value per source (outreach, import, by hand…)
--   by_campaign     deals and won value per outreach campaign (the person's latest campaign before the deal)
--   forecast        open value, and weighted by probability (the deal's own, else its stage's)
--   lost_reasons    why deals were lost in the period
create function public.pipeline_report(ws uuid, days integer default 365)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(days, 365), 3650)));
  out jsonb;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  with
  d as (select * from public.deals where workspace_id = ws),
  moves as (
    select a.deal_id, a.created_at as at, a.details ->> 'from' as from_key, a.details ->> 'to' as to_key
    from public.activities a where a.workspace_id = ws and a.kind = 'deal.stage' and a.deal_id is not null
  ),
  -- Each deal's stays: from creation in its first stage, then one per move.
  stays as (
    select x.deal_id, x.stage, x.at, coalesce(lead(x.at) over (partition by x.deal_id order by x.at, x.n), now()) as until
    from (
      select d.id as deal_id, coalesce((select m.from_key from moves m where m.deal_id = d.id order by m.at limit 1), d.stage) as stage, d.created_at as at, 0 as n from d
      union all
      select m.deal_id, m.to_key, m.at, 1 from moves m
    ) x
  ),
  visited as (select distinct s.deal_id, s.stage from stays s join d on d.id = s.deal_id where d.created_at >= since)
  select jsonb_build_object(
    'since', since,
    'win_rate', (select jsonb_build_object('won', count(*) filter (where stage = 'won'), 'lost', count(*) filter (where stage = 'lost'))
                 from d where stage in ('won', 'lost') and closed_at >= since),
    'created', (select count(*) from d where created_at >= since),
    'stages', coalesce((
      select jsonb_agg(jsonb_build_object('key', ps.key, 'name', ps.name, 'probability', ps.probability,
        'now', (select count(*) from d where d.stage = ps.key),
        'reached', (select count(*) from visited v where v.stage = ps.key),
        'avg_days', (select round(avg(extract(epoch from (s.until - s.at)) / 86400)::numeric, 1) from stays s
                     where s.stage = ps.key and s.until >= since and ps.key not in ('won', 'lost')))
        order by ps.position, ps.created_at)
      from public.pipeline_stages ps where ps.workspace_id = ws), '[]'::jsonb),
    'won_by_month', coalesce((
      select jsonb_agg(jsonb_build_object('month', m.month, 'currency', m.currency, 'deals', m.n, 'value_cents', m.v) order by m.month, m.currency)
      from (select to_char(date_trunc('month', closed_at), 'YYYY-MM') as month, currency, count(*) as n, sum(value_cents) as v
            from d where stage = 'won' and closed_at >= date_trunc('month', now()) - interval '11 months' group by 1, 2) m), '[]'::jsonb),
    'won_by_source', coalesce((
      select jsonb_agg(jsonb_build_object('source', m.source, 'currency', m.currency, 'deals', m.n, 'value_cents', m.v) order by m.v desc)
      from (select coalesce(nullif(source, ''), 'manual') as source, currency, count(*) as n, sum(value_cents) as v
            from d where stage = 'won' and closed_at >= since group by 1, 2) m), '[]'::jsonb),
    'by_campaign', coalesce((
      select jsonb_agg(jsonb_build_object('campaign_id', m.batch_id, 'name', m.name, 'currency', m.currency, 'deals', m.n, 'won', m.won, 'value_cents', m.v) order by m.v desc, m.n desc)
      from (
        select c.batch_id, b.name, d.currency, count(*) as n, count(*) filter (where d.stage = 'won') as won,
          coalesce(sum(d.value_cents) filter (where d.stage = 'won'), 0) as v
        from d
        cross join lateral (
          select i.batch_id from public.outreach_items i
          where i.workspace_id = ws and i.contact_id = d.contact_id and i.created_at <= d.created_at + interval '1 day'
          order by i.created_at desc limit 1
        ) c
        join public.outreach_batches b on b.id = c.batch_id
        where d.contact_id is not null and d.created_at >= since
        group by c.batch_id, b.name, d.currency
      ) m), '[]'::jsonb),
    'forecast', coalesce((
      select jsonb_agg(jsonb_build_object('currency', m.currency, 'deals', m.n, 'value_cents', m.v, 'weighted_cents', m.w) order by m.currency)
      from (
        select d.currency, count(*) as n, sum(d.value_cents) as v,
          round(sum(d.value_cents * coalesce(d.probability, ps.probability, 0) / 100.0)) as w
        from d left join public.pipeline_stages ps on ps.workspace_id = ws and ps.key = d.stage
        where d.stage not in ('won', 'lost') group by d.currency
      ) m), '[]'::jsonb),
    'lost_reasons', coalesce((
      select jsonb_agg(jsonb_build_object('reason', m.reason, 'deals', m.n) order by m.n desc)
      from (select coalesce(lost_reason, 'unknown') as reason, count(*) as n from d where stage = 'lost' and closed_at >= since group by 1) m), '[]'::jsonb)
  ) into out;
  return out;
end;
$$;

revoke all on function public.pipeline_stage_outcome(text), public.seed_pipeline_stages(uuid), public.workspaces_seed_pipeline(),
  public.deals_stage_exists(), public.save_pipeline_stages(uuid, jsonb), public.delete_pipeline_stage(uuid, text, text),
  public.pipeline_report(uuid, integer) from public, anon;
revoke all on function public.seed_pipeline_stages(uuid), public.workspaces_seed_pipeline(), public.deals_stage_exists() from authenticated;
grant execute on function public.save_pipeline_stages(uuid, jsonb), public.delete_pipeline_stage(uuid, text, text),
  public.pipeline_report(uuid, integer), public.pipeline_stage_outcome(text) to authenticated, service_role;
