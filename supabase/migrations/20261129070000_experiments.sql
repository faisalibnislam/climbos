-- Module 11, "Growth experimentation": the learning ledger. Each experiment records
-- its hypothesis, metric, variations and decision rule before launch; starting it
-- needs an approval; daily counts per variation feed the statistics in
-- @climbos/experiments; stopping it records the decision and the reasoning.
-- Experiments that have run are kept (failures are lessons), so only drafts can be deleted.

create type public.experiment_status as enum ('draft', 'running', 'stopped');

-- Variations look like [{ "key": "control", "name": "Current page", "weight": 0.5 }, ...]:
-- 2 to 6 of them, unique keys, positive weights adding up to 1. The first is the control.
create function public.valid_experiment_variations(v jsonb)
returns boolean
language sql immutable set search_path = ''
as $$
  select jsonb_typeof(v) = 'array'
    and jsonb_array_length(v) between 2 and 6
    and not exists (
      select 1 from jsonb_array_elements(v) e
      where jsonb_typeof(e) <> 'object'
        or coalesce(e ->> 'key', '') !~ '^[a-z0-9_-]{1,32}$'
        or char_length(coalesce(e ->> 'name', '')) not between 1 and 120
        or jsonb_typeof(e -> 'weight') <> 'number'
        or (e ->> 'weight')::numeric <= 0
    )
    and (select count(distinct e ->> 'key') from jsonb_array_elements(v) e) = jsonb_array_length(v)
    and (select sum((e ->> 'weight')::numeric) from jsonb_array_elements(v) e) between 0.99 and 1.01
$$;

create table public.experiments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  plan_item_id uuid references public.plan_items (id) on delete set null,
  name text not null check (char_length(name) between 1 and 200),
  hypothesis text not null check (char_length(hypothesis) between 10 and 2000),
  channel text not null default 'website' check (channel in ('website', 'email', 'ad', 'social', 'offline', 'other')),
  metric_name text not null check (char_length(metric_name) between 1 and 120),
  metric_kind text not null default 'proportion' check (metric_kind in ('proportion', 'mean')),
  metric_direction text not null default 'increase' check (metric_direction in ('increase', 'decrease')),
  unit_name text not null default 'visitors' check (char_length(unit_name) between 1 and 40),
  variations jsonb not null check (public.valid_experiment_variations(variations)),
  -- Seed for deterministic bucketing (GrowthBook-compatible hashing) in an on-site script later.
  hash_seed text not null default gen_random_uuid()::text,
  -- The plan, fixed before launch.
  baseline_value numeric check (baseline_value is null or baseline_value >= 0),
  mde numeric check (mde is null or mde > 0),
  alpha numeric not null default 0.05 check (alpha > 0 and alpha < 0.5),
  power numeric not null default 0.8 check (power > 0.5 and power < 1),
  daily_units integer check (daily_units is null or daily_units > 0),
  planned_units_per_variation integer check (planned_units_per_variation is null or planned_units_per_variation > 0),
  planned_days integer check (planned_days is null or planned_days > 0),
  decision_rule text check (decision_rule is null or char_length(decision_rule) <= 2000),
  -- Lifecycle, changed only through the functions below.
  status public.experiment_status not null default 'draft',
  start_approval_id uuid references public.approvals (id) on delete set null,
  started_at timestamptz,
  ended_at timestamptz,
  decision text check (decision in ('ship', 'keep_control', 'iterate', 'inconclusive')),
  decision_reasoning text check (decision_reasoning is null or char_length(decision_reasoning) between 10 and 4000),
  decided_by uuid references auth.users (id),
  decided_at timestamptz,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'draft') = (started_at is null)),
  check ((status = 'stopped') = (ended_at is not null)),
  check (status <> 'stopped' or (decision is not null and decision_reasoning is not null))
);
create index experiments_workspace_idx on public.experiments (workspace_id, status, created_at desc);

-- Daily counts per variation. For a yes/no metric, conversions counts units that converted;
-- for an average metric, sum and sum_squares are over the per-unit values.
-- Units should be new units that day, so days can be added up.
create table public.experiment_results (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  experiment_id uuid not null references public.experiments (id) on delete cascade,
  day date not null,
  variation_key text not null,
  units integer not null check (units >= 0),
  conversions numeric not null default 0 check (conversions >= 0 and conversions <= units),
  sum numeric not null default 0,
  sum_squares numeric not null default 0 check (sum_squares >= 0),
  source text not null default 'manual' check (source in ('manual', 'csv', 'tracker')),
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (experiment_id, day, variation_key)
);
create index experiment_results_experiment_idx on public.experiment_results (experiment_id, day);

alter table public.experiments enable row level security;
alter table public.experiment_results enable row level security;

create policy experiments_select on public.experiments for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy experiments_insert on public.experiments for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));
create policy experiments_update on public.experiments for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy experiments_delete on public.experiments for delete to authenticated
  using (public.can_edit_workspace(workspace_id) and status = 'draft');

create policy experiment_results_select on public.experiment_results for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy experiment_results_insert on public.experiment_results for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));
create policy experiment_results_update on public.experiment_results for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy experiment_results_delete on public.experiment_results for delete to authenticated
  using (public.can_edit_workspace(workspace_id));

-- Hash of everything an approver signs off on. Changing any of it after the
-- request makes the approval stale.
create function public.experiment_config_hash(e public.experiments)
returns text
language sql stable set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'id', e.id, 'name', e.name, 'hypothesis', e.hypothesis, 'channel', e.channel,
    'metric_name', e.metric_name, 'metric_kind', e.metric_kind, 'metric_direction', e.metric_direction,
    'unit_name', e.unit_name, 'variations', e.variations, 'hash_seed', e.hash_seed,
    'baseline_value', e.baseline_value, 'mde', e.mde, 'alpha', e.alpha, 'power', e.power,
    'daily_units', e.daily_units, 'planned_units_per_variation', e.planned_units_per_variation,
    'planned_days', e.planned_days, 'decision_rule', e.decision_rule
  )::text, 'UTF8')), 'hex')
$$;

-- Guards the lifecycle and the setup.
create function public.experiments_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  a public.approvals;
begin
  if new.plan_item_id is not null
     and not exists (select 1 from public.plan_items p where p.id = new.plan_item_id and p.workspace_id = new.workspace_id) then
    raise exception 'That plan item belongs to another workspace.' using errcode = '23514';
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'draft' or new.start_approval_id is not null or new.decision is not null then
      raise exception 'New experiments start as drafts.' using errcode = '23514';
    end if;
    return new;
  end if;

  if new.workspace_id <> old.workspace_id or new.id <> old.id or new.created_by is distinct from old.created_by then
    raise exception 'An experiment can''t move between workspaces.' using errcode = '23514';
  end if;

  if public.experiment_config_hash(new) <> public.experiment_config_hash(old) then
    if old.status <> 'draft' then
      raise exception 'The setup is locked once an experiment has started. Stop it and start a new one instead.' using errcode = '23514';
    end if;
    -- A pending start request no longer matches what would run.
    if old.start_approval_id is not null then
      update public.approvals
      set status = 'expired', decided_at = now(), decision_note = 'The experiment changed after the request.'
      where id = old.start_approval_id and status = 'pending';
      new.start_approval_id := null;
    end if;
  end if;

  if new.status = 'running' and old.status = 'draft' then
    select * into a from public.approvals where id = new.start_approval_id;
    if a.id is null or a.status <> 'approved' or a.payload_hash <> public.experiment_config_hash(new) then
      raise exception 'Starting an experiment needs an approved request for exactly this setup.' using errcode = '42501';
    end if;
  elsif new.status is distinct from old.status
        and not (old.status = 'running' and new.status = 'stopped') then
    raise exception 'Experiments go from draft to running to stopped.' using errcode = '23514';
  end if;

  new.updated_at := now();
  return new;
end;
$$;
create trigger experiments_guard before insert or update on public.experiments
  for each row execute function public.experiments_guard();

-- Results must name a variation of an experiment in the same workspace that has started.
create function public.experiment_results_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  e public.experiments;
begin
  select * into e from public.experiments where id = new.experiment_id;
  if e.id is null or e.workspace_id <> new.workspace_id then
    raise exception 'That experiment belongs to another workspace.' using errcode = '23514';
  end if;
  if e.status = 'draft' then
    raise exception 'Start the experiment before recording results.' using errcode = '23514';
  end if;
  if not exists (select 1 from jsonb_array_elements(e.variations) v where v ->> 'key' = new.variation_key) then
    raise exception 'This experiment has no variation "%".', new.variation_key using errcode = '23514';
  end if;
  if new.day < (e.started_at at time zone 'UTC')::date - 1 or new.day > (now() at time zone 'UTC')::date + 1 then
    raise exception 'Results must fall between the start of the experiment and today.' using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger experiment_results_guard before insert or update on public.experiment_results
  for each row execute function public.experiment_results_guard();

-- Asks for approval to start a draft. Returns the approval id (an existing pending one if unchanged).
create function public.request_experiment_start(exp uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  e public.experiments;
  h text;
  aid uuid;
begin
  select * into e from public.experiments where id = exp for update;
  if e.id is null or not public.is_workspace_member(e.workspace_id) then
    raise exception 'Experiment not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(e.workspace_id) then
    raise exception 'Only owners and editors can start experiments.' using errcode = '42501';
  end if;
  if e.status <> 'draft' then
    raise exception 'This experiment has already started.' using errcode = 'P0001';
  end if;
  h := public.experiment_config_hash(e);
  select id into aid from public.approvals where id = e.start_approval_id and status in ('pending', 'approved') and payload_hash = h;
  if aid is not null then
    return aid;
  end if;
  insert into public.approvals (workspace_id, kind, title, summary, payload, payload_hash, requested_by)
  values (
    e.workspace_id, 'experiment.start', 'Start experiment: ' || e.name, left(e.hypothesis, 300),
    jsonb_build_object(
      'experiment_id', e.id, 'metric', e.metric_name, 'metric_kind', e.metric_kind, 'direction', e.metric_direction,
      'variations', e.variations, 'planned_units_per_variation', e.planned_units_per_variation,
      'planned_days', e.planned_days, 'decision_rule', e.decision_rule
    ),
    h, me
  )
  returning id into aid;
  update public.experiments set start_approval_id = aid where id = e.id;
  perform public.write_audit(e.workspace_id, 'experiment.start_requested', 'experiment', e.id::text, jsonb_build_object('approval_id', aid));
  return aid;
end;
$$;

-- Starts an experiment whose request was approved (also run automatically on approval).
create function public.start_experiment(exp uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  e public.experiments;
begin
  select * into e from public.experiments where id = exp for update;
  if e.id is null or not public.is_workspace_member(e.workspace_id) then
    raise exception 'Experiment not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(e.workspace_id) then
    raise exception 'Only owners and editors can start experiments.' using errcode = '42501';
  end if;
  if e.status <> 'draft' then
    raise exception 'This experiment has already started.' using errcode = 'P0001';
  end if;
  update public.experiments set status = 'running', started_at = now() where id = e.id;
  perform public.write_audit(e.workspace_id, 'experiment.started', 'experiment', e.id::text, jsonb_build_object('approval_id', e.start_approval_id));
end;
$$;

-- Approving the request in the approvals inbox starts the experiment.
create function public.start_experiment_on_approval()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  e public.experiments;
begin
  if new.kind = 'experiment.start' and new.status = 'approved' and old.status = 'pending' then
    select * into e from public.experiments
    where start_approval_id = new.id and workspace_id = new.workspace_id and status = 'draft' for update;
    if e.id is not null and public.experiment_config_hash(e) = new.payload_hash then
      update public.experiments set status = 'running', started_at = now() where id = e.id;
      perform public.write_audit(e.workspace_id, 'experiment.started', 'experiment', e.id::text, jsonb_build_object('approval_id', new.id));
    end if;
  end if;
  return new;
end;
$$;
create trigger approvals_start_experiment after update of status on public.approvals
  for each row execute function public.start_experiment_on_approval();

-- Stops a running experiment with its decision, or revises the decision on a stopped one.
create function public.stop_experiment(exp uuid, decision_in text, reasoning text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  e public.experiments;
begin
  select * into e from public.experiments where id = exp for update;
  if e.id is null or not public.is_workspace_member(e.workspace_id) then
    raise exception 'Experiment not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(e.workspace_id) then
    raise exception 'Only owners and editors can stop experiments.' using errcode = '42501';
  end if;
  if e.status = 'draft' then
    raise exception 'This experiment hasn''t started.' using errcode = 'P0001';
  end if;
  if decision_in is null or decision_in not in ('ship', 'keep_control', 'iterate', 'inconclusive') then
    raise exception 'Choose a decision.' using errcode = '22023';
  end if;
  if char_length(coalesce(trim(reasoning), '')) < 10 then
    raise exception 'Write down why, in a sentence or two.' using errcode = '22023';
  end if;
  update public.experiments
  set status = 'stopped', ended_at = coalesce(e.ended_at, now()), decision = decision_in,
      decision_reasoning = trim(reasoning), decided_by = me, decided_at = now()
  where id = e.id;
  perform public.write_audit(e.workspace_id, case when e.status = 'running' then 'experiment.stopped' else 'experiment.decision_revised' end,
    'experiment', e.id::text, jsonb_build_object('decision', decision_in));
end;
$$;

revoke all on public.experiments, public.experiment_results from anon, authenticated;
revoke all on function public.valid_experiment_variations(jsonb), public.experiment_config_hash(public.experiments),
  public.experiments_guard(), public.experiment_results_guard(), public.request_experiment_start(uuid),
  public.start_experiment(uuid), public.start_experiment_on_approval(), public.stop_experiment(uuid, text, text) from public;
grant all on public.experiments, public.experiment_results to service_role;
grant all on all sequences in schema public to service_role;
grant execute on function public.valid_experiment_variations(jsonb), public.experiment_config_hash(public.experiments),
  public.request_experiment_start(uuid), public.start_experiment(uuid), public.stop_experiment(uuid, text, text) to service_role;

-- Members read; editors write the setup columns. Status, approval and decision change only through the functions.
grant select, delete on public.experiments to authenticated;
grant insert (workspace_id, plan_item_id, name, hypothesis, channel, metric_name, metric_kind, metric_direction, unit_name,
  variations, baseline_value, mde, alpha, power, daily_units, planned_units_per_variation, planned_days, decision_rule, created_by)
  on public.experiments to authenticated;
grant update (plan_item_id, name, hypothesis, channel, metric_name, metric_kind, metric_direction, unit_name,
  variations, baseline_value, mde, alpha, power, daily_units, planned_units_per_variation, planned_days, decision_rule)
  on public.experiments to authenticated;
grant select, delete on public.experiment_results to authenticated;
grant insert (workspace_id, experiment_id, day, variation_key, units, conversions, sum, sum_squares, source, created_by)
  on public.experiment_results to authenticated;
-- Upserts rewrite the whole row, so the key columns are updatable too; the guard re-checks them.
grant update (workspace_id, experiment_id, day, variation_key, units, conversions, sum, sum_squares, source, created_by)
  on public.experiment_results to authenticated;
grant execute on function public.valid_experiment_variations(jsonb), public.request_experiment_start(uuid),
  public.start_experiment(uuid), public.stop_experiment(uuid, text, text) to authenticated;
