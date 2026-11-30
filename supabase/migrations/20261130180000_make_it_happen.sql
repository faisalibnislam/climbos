-- "Make it happen": climbOS does the work a playbook describes
-- (packages/runs, apps/worker/src/tasks/playbook-run.ts, the run screen at
-- /app/<slug>/runs/<id>).
--
--  1. Tables: playbook_runs (plan, params, state, estimate, credits, result),
--     playbook_run_items (everything a run made, recorded as it is made, for
--     the result page and "Undo this run") and playbook_schedules ("Do this
--     every week"). Members read; writes only through the functions below.
--  2. Credits: Start reserves the estimate (charge_credits, reference
--     playbook_run:<id>:<n>). AI calls inside a run are recorded in ai_runs
--     with playbook_run_id and paid from the reservation, not the ledger;
--     their refunds go back to the reservation. When the run ends, whatever
--     was reserved and not used goes back to the ledger (settle_playbook_run).
--     The daily AI cap and the failed-run cap apply exactly as for other AI.
--  3. Job kind playbook_run ({ run_id }), one at a time per workspace, not
--     retried by the queue (the owner retries from the failed step).
--  4. Weekly repeats: start_scheduled_playbook_runs(), from the worker's cron.
--  5. Outreach: a person in a batch can have their own first email
--     (outreach_items.message) and a date before which nothing is sent
--     (send_after). The approval hash covers both, but only when set, so
--     batches approved before this migration keep matching. Owners and
--     editors edit or remove one person's email from Approvals; a waiting
--     request is renewed at once.
--  6. Growth plan: one plan item per playbook. Planning a recommendation puts
--     older planned ones with the same playbook back to "new", marked
--     replaced_by, and moves their runs to it. Existing duplicates are fixed.
--
-- Managed (climbOS-pool) sending stays off: nothing here changes how mail goes out.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table public.playbook_schedules (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  recommendation_id uuid references public.advisor_recommendations (id) on delete set null,
  playbook_key text not null check (playbook_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(playbook_key) <= 80),
  title text not null check (char_length(title) between 3 and 120),
  params jsonb not null check (jsonb_typeof(params) = 'object' and octet_length(params::text) <= 400000),
  estimate jsonb not null default '{}' check (jsonb_typeof(estimate) = 'object' and octet_length(estimate::text) <= 20000),
  status text not null default 'active' check (status in ('active', 'paused', 'stopped')),
  every_days integer not null default 7 check (every_days between 1 and 31),
  next_run_at timestamptz not null,
  source_run_id uuid,
  last_run_id uuid,
  last_error text check (last_error is null or char_length(last_error) <= 500),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index playbook_schedules_due_idx on public.playbook_schedules (next_run_at) where status = 'active';
create index playbook_schedules_workspace_idx on public.playbook_schedules (workspace_id, created_at desc);

create table public.playbook_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  recommendation_id uuid references public.advisor_recommendations (id) on delete set null,
  schedule_id uuid references public.playbook_schedules (id) on delete set null,
  playbook_key text not null check (playbook_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(playbook_key) <= 80),
  title text not null check (char_length(title) between 3 and 120),
  status text not null default 'draft'
    check (status in ('draft', 'queued', 'running', 'needs_input', 'done', 'failed', 'cancelled', 'undone')),
  -- A guided checklist the owner ticks (playbooks without a recipe yet): never on the worker.
  checklist boolean not null default false,
  params jsonb not null default '{}' check (jsonb_typeof(params) = 'object' and octet_length(params::text) <= 400000),
  -- Params keys the planner guessed and the owner hasn't confirmed.
  guessed jsonb not null default '[]' check (jsonb_typeof(guessed) = 'array' and jsonb_array_length(guessed) <= 40),
  -- { credits, ai_credits, seconds, approval, steps: [{ id, action, text, credits, seconds }] }
  estimate jsonb not null default '{}' check (jsonb_typeof(estimate) = 'object' and octet_length(estimate::text) <= 20000),
  -- packages/runs/src/state.ts RunState: cursor, steps, outputs, answers, waiting, briefs, checked.
  state jsonb not null default '{}' check (jsonb_typeof(state) = 'object' and octet_length(state::text) <= 600000),
  reserved_credits integer not null default 0 check (reserved_credits between 0 and 100000),
  used_credits integer not null default 0 check (used_credits >= 0),
  refunded_credits integer not null default 0 check (refunded_credits >= 0),
  -- Reservations made (Start, then each retry); names the ledger references.
  reservations integer not null default 0 check (reservations between 0 and 50),
  job_request_id uuid references public.job_requests (id) on delete set null,
  error text check (error is null or char_length(error) <= 500),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  started_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  undone_at timestamptz
);
create index playbook_runs_workspace_idx on public.playbook_runs (workspace_id, created_at desc);
create index playbook_runs_recommendation_idx on public.playbook_runs (recommendation_id, created_at desc);
create index playbook_runs_schedule_idx on public.playbook_runs (schedule_id);

alter table public.playbook_schedules
  add constraint playbook_schedules_source_run_fkey foreign key (source_run_id) references public.playbook_runs (id) on delete set null,
  add constraint playbook_schedules_last_run_fkey foreign key (last_run_id) references public.playbook_runs (id) on delete set null;

create table public.playbook_run_items (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  run_id uuid not null references public.playbook_runs (id) on delete cascade,
  kind text not null check (kind in ('list', 'list_member', 'company', 'contact', 'deal', 'deal_stage', 'outreach_batch', 'partner', 'referral_link', 'merge', 'fix_brief', 'note')),
  ref text not null check (char_length(ref) between 1 and 100),
  label text not null check (char_length(label) between 1 and 300),
  -- A path under /app/<slug>.
  link text check (link is null or (char_length(link) <= 300 and link ~ '^[a-z0-9][a-zA-Z0-9/_?=&.%-]*$')),
  undo jsonb not null default '{}' check (jsonb_typeof(undo) = 'object' and octet_length(undo::text) <= 2000),
  reversible boolean not null default true,
  -- made; undone; kept (couldn't be undone: already sent, merged, used elsewhere).
  state text not null default 'made' check (state in ('made', 'undone', 'kept')),
  note text check (note is null or char_length(note) <= 300),
  created_at timestamptz not null default now()
);
create index playbook_run_items_run_idx on public.playbook_run_items (run_id, id);

-- AI runs paid from a playbook run's reservation.
alter table public.ai_runs add column playbook_run_id uuid references public.playbook_runs (id) on delete set null;
create index ai_runs_playbook_run_idx on public.ai_runs (playbook_run_id) where playbook_run_id is not null;

alter table public.playbook_schedules enable row level security;
alter table public.playbook_runs enable row level security;
alter table public.playbook_run_items enable row level security;

create policy playbook_schedules_read on public.playbook_schedules for select to authenticated using (public.is_workspace_member(workspace_id));
create policy playbook_runs_read on public.playbook_runs for select to authenticated using (public.is_workspace_member(workspace_id));
create policy playbook_run_items_read on public.playbook_run_items for select to authenticated using (public.is_workspace_member(workspace_id));

revoke all on table public.playbook_schedules, public.playbook_runs, public.playbook_run_items from anon, authenticated;
grant select on table public.playbook_schedules, public.playbook_runs, public.playbook_run_items to authenticated;
grant all on table public.playbook_schedules, public.playbook_runs, public.playbook_run_items to service_role;

-- ---------------------------------------------------------------------------
-- 2. AI features
-- ---------------------------------------------------------------------------

alter table public.ai_runs drop constraint ai_runs_feature_check;
alter table public.ai_runs add constraint ai_runs_feature_check
  check (feature in ('plan_explain', 'plan_howto', 'insights_themes', 'strategist_brief', 'advisor_ask', 'advisor_refine', 'playbook_plan', 'playbook_draft'));

-- Same as in 20261129370000_ask_climbos.sql, plus planning a run (1) and one drafted email (1).
create or replace function public.ai_feature_cost(feature text)
returns integer
language sql immutable set search_path = ''
as $$
  select case feature
    when 'plan_explain' then 2
    when 'plan_howto' then 2
    when 'insights_themes' then 1
    when 'strategist_brief' then 3
    when 'advisor_ask' then 5
    when 'advisor_refine' then 1
    when 'playbook_plan' then 1
    when 'playbook_draft' then 1
  end
$$;

-- ---------------------------------------------------------------------------
-- 3. Job kind playbook_run
-- ---------------------------------------------------------------------------
-- Extended in place like 20261130160000_funding_search.sql (both forms of the
-- constraint are read, so no existing kind is lost).

do $$
declare
  extra text[] := array['playbook_run'];
  kinds text[];
  def text;
  patched text;
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def
  from pg_catalog.pg_constraint c
  where c.conname = 'job_requests_kind_check' and c.conrelid = 'public.job_requests'::regclass;
  select array_agg(distinct k order by k) into kinds
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as k
    union
    select unnest(string_to_array((regexp_match(def, '''\{([a-z_,]*)\}'''))[1], ','))
    union
    select unnest(extra)
  ) x
  where k <> '';
  if cardinality(kinds) < 12 then
    raise exception 'job_requests_kind_check lists fewer kinds than expected (%); update this migration.', def;
  end if;
  alter table public.job_requests drop constraint job_requests_kind_check;
  execute format('alter table public.job_requests add constraint job_requests_kind_check check (kind = any (%L::text[]))', kinds);

  -- A run is resumable but its steps have side effects: the queue never retries it on its own.
  def := pg_catalog.pg_get_functiondef('public.dispatch_job_request(uuid)'::regprocedure);
  if position('''playbook_run''' in def) = 0 then
    patched := replace(def, $q$max_tries := case r.kind when 'site_audit' then 1 else 3 end;$q$,
      $q$max_tries := case when r.kind in ('site_audit', 'playbook_run') then 1 else 3 end;$q$);
    if patched = def then
      raise exception 'dispatch_job_request() no longer sets max_tries as expected; update this migration.';
    end if;
    execute patched;
  end if;

  -- Runs send their own notifications (finish_playbook_run).
  def := pg_catalog.pg_get_functiondef('public.notify_job_request_finished()'::regprocedure);
  if position('''playbook_run''' in def) = 0 then
    patched := replace(def, $q$if new.kind in ('site_audit', 'rescore_companies')$q$, $q$if new.kind in ('site_audit', 'rescore_companies', 'playbook_run')$q$);
    if patched = def then
      raise exception 'notify_job_request_finished() no longer skips kinds as expected; update this migration.';
    end if;
    execute patched;
  end if;
end;
$$;

-- Internal: hands a run to the worker as a job request (as the person who started it).
create function public.enqueue_playbook_job(run uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  r public.playbook_runs;
  j uuid;
begin
  select * into r from public.playbook_runs where id = run;
  insert into public.job_requests (workspace_id, kind, payload, requested_by)
  values (r.workspace_id, 'playbook_run', jsonb_build_object('run_id', r.id), r.started_by)
  returning id into j;
  update public.playbook_runs set job_request_id = j, updated_at = now() where id = run;
  perform public.dispatch_job_request(j);
  return j;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Credits
-- ---------------------------------------------------------------------------

-- Internal: credits a run would reserve from its estimate. AI credits are free on the workspace's own key.
create function public.playbook_reserve_amount(r public.playbook_runs)
returns integer
language sql stable security definer set search_path = ''
as $$
  select least(100000, greatest(0,
    coalesce((r.estimate ->> 'credits')::integer, 0)
    - case when exists (
        select 1 from public.connections c
        where c.workspace_id = r.workspace_id and c.provider in ('ai_anthropic', 'ai_openai') and c.status = 'connected')
      then coalesce((r.estimate ->> 'ai_credits')::integer, 0) else 0 end
    - r.used_credits))
$$;

-- Internal: reserves credits for a run (charge_credits, idempotent by reference). Raises when the balance is too low.
create function public.reserve_playbook_credits(run uuid)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  r public.playbook_runs;
  amount integer;
begin
  select * into r from public.playbook_runs where id = run for update;
  amount := public.playbook_reserve_amount(r);
  if amount > 0 then
    perform public.charge_credits(r.workspace_id, amount, left('Make it happen: ' || r.title, 200),
      'playbook_run:' || r.id::text || ':' || (r.reservations + 1)::text);
  end if;
  update public.playbook_runs set reserved_credits = reserved_credits + amount, reservations = reservations + 1, updated_at = now()
  where id = run;
  return amount;
end;
$$;

-- Gives back what a run reserved and didn't use. Safe to call more than once. Returns the credits given back.
create function public.settle_playbook_run(run uuid)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  r public.playbook_runs;
  refund integer;
begin
  select * into r from public.playbook_runs where id = run for update;
  if r.id is null then return 0; end if;
  refund := greatest(0, r.reserved_credits - r.used_credits - r.refunded_credits);
  if refund > 0 then
    insert into public.credit_ledger (workspace_id, delta, reason, reference)
    values (r.workspace_id, refund, left('Make it happen refund: ' || r.title, 200), 'playbook_refund:' || r.id::text || ':' || r.reservations::text)
    on conflict (workspace_id, reference) do nothing;
    update public.playbook_runs set refunded_credits = refunded_credits + refund, updated_at = now() where id = run;
  end if;
  return refund;
end;
$$;

-- An AI call inside a run (worker, service role). Like start_ai_run, but paid
-- from the run's reservation: refuses once the reservation is used up.
create function public.start_playbook_ai_run(run uuid, feature_in text, target_in text, provider_in text, model_in text, own_key_in boolean)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  r public.playbook_runs;
  cost integer := public.ai_feature_cost(feature_in);
  ai uuid;
begin
  select * into r from public.playbook_runs where id = run for update;
  if r.id is null or r.status <> 'running' then
    raise exception 'That run isn''t running.' using errcode = 'P0002';
  end if;
  if r.started_by is null or not exists (
    select 1 from public.workspace_members m
    where m.workspace_id = r.workspace_id and m.user_id = r.started_by and m.role in ('owner', 'editor')
  ) then
    raise exception 'Only owners and editors can use AI.' using errcode = '42501';
  end if;
  if cost is null or feature_in not like 'playbook_%' then
    raise exception 'Unknown AI feature.' using errcode = '22023';
  end if;
  if own_key_in and not exists (
    select 1 from public.connections c
    where c.workspace_id = r.workspace_id and c.provider in ('ai_anthropic', 'ai_openai') and c.status = 'connected'
  ) then
    raise exception 'This workspace has no AI key of its own.' using errcode = '22023';
  end if;
  perform 1 from public.workspaces where id = r.workspace_id for update;
  if public.ai_failed_today_internal(r.workspace_id) >= public.ai_failed_run_cap() then
    raise exception 'Too many AI runs failed in this workspace today. AI is paused until midnight UTC.' using errcode = 'P0001', hint = 'failed_cap';
  end if;
  if public.ai_used_today_internal(r.workspace_id) + cost > public.ai_daily_cap_internal(r.workspace_id) then
    raise exception 'The daily AI limit for this workspace is reached. It resets at midnight UTC, or an owner can raise it.' using errcode = 'P0001', hint = 'daily_cap';
  end if;
  if not coalesce(own_key_in, false) and r.used_credits + cost > r.reserved_credits then
    raise exception 'The credits reserved for this run are used up.' using errcode = 'P0001', hint = 'insufficient_credits';
  end if;
  insert into public.ai_runs (workspace_id, feature, target, provider, model, credits, own_key, created_by, playbook_run_id)
  values (r.workspace_id, feature_in, target_in, provider_in, model_in, cost, coalesce(own_key_in, false), r.started_by, r.id)
  returning id into ai;
  if not coalesce(own_key_in, false) then
    update public.playbook_runs set used_credits = used_credits + cost, updated_at = now() where id = run;
  end if;
  return ai;
end;
$$;

-- Same as in 20261129310000_ai_safety.sql, except that a refund for a run
-- paid from a playbook run's reservation goes back to the reservation.
create or replace function public.finish_ai_run(run uuid, ok boolean, input_tokens_in integer, output_tokens_in integer, output_in jsonb, error_in text default null, failure_in text default null)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  r public.ai_runs;
  why text;
  refund integer := 0;
  tokens integer := greatest(coalesce(input_tokens_in, 0), 0) + greatest(coalesce(output_tokens_in, 0), 0);
begin
  select * into r from public.ai_runs where id = run for update;
  if r.id is null then
    raise exception 'AI run not found.' using errcode = 'P0002';
  end if;
  if r.status <> 'running' then
    raise exception 'This AI run has already finished.' using errcode = '22023';
  end if;
  if ok is null then
    raise exception 'Say whether the run succeeded.' using errcode = '22023';
  end if;
  if not ok then
    why := coalesce(failure_in, 'rejected');
    if why not in ('provider_error', 'rejected') then
      raise exception 'Unknown failure kind.' using errcode = '22023';
    end if;
    refund := case
      when why = 'provider_error' and tokens = 0 then r.credits
      else r.credits - least(public.ai_rejected_charge(r.credits), r.credits)
    end;
  end if;
  update public.ai_runs set
    status = case when ok then 'succeeded' else 'failed' end,
    input_tokens = greatest(coalesce(input_tokens_in, 0), 0),
    output_tokens = greatest(coalesce(output_tokens_in, 0), 0),
    output = case when ok then output_in else null end,
    error = case when ok then null else left(coalesce(error_in, 'failed'), 500) end,
    failure = why,
    refunded_credits = refund,
    finished_at = now()
  where id = run;
  if refund > 0 and not r.own_key then
    if r.playbook_run_id is not null then
      update public.playbook_runs set used_credits = greatest(0, used_credits - refund), updated_at = now() where id = r.playbook_run_id;
    else
      insert into public.credit_ledger (workspace_id, delta, reason, reference)
      values (r.workspace_id, refund, 'AI refund: ' || r.feature, 'ai_refund:' || r.id::text)
      on conflict (workspace_id, reference) do nothing;
    end if;
  end if;
  return refund;
end;
$$;

-- Same as in 20261129310000_ai_safety.sql, with the same rule for runs paid from a reservation.
create or replace function public.expire_stuck_ai_runs(older_than interval default interval '15 minutes', max_count integer default 500)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  if older_than is null or older_than < interval '5 minutes' then
    raise exception 'AI runs can only be expired after at least 5 minutes.' using errcode = '22023';
  end if;
  with stuck as (
    select r.id from public.ai_runs r
    where r.status = 'running' and r.created_at < now() - older_than
    order by r.created_at
    limit least(greatest(coalesce(max_count, 500), 1), 5000)
    for update skip locked
  ), failed as (
    update public.ai_runs r set
      status = 'failed',
      failure = 'provider_error',
      refunded_credits = r.credits,
      error = 'Timed out: the AI run did not finish.',
      output = null,
      finished_at = now()
    from stuck where r.id = stuck.id
    returning r.id, r.workspace_id, r.feature, r.credits, r.own_key, r.playbook_run_id
  ), refunds as (
    insert into public.credit_ledger (workspace_id, delta, reason, reference)
    select f.workspace_id, f.credits, 'AI refund: ' || f.feature, 'ai_refund:' || f.id::text
    from failed f where not f.own_key and f.credits > 0 and f.playbook_run_id is null
    on conflict (workspace_id, reference) do nothing
    returning 1
  ), reserved as (
    update public.playbook_runs p set used_credits = greatest(0, p.used_credits - x.credits), updated_at = now()
    from (select playbook_run_id, sum(credits)::integer as credits from failed
          where not own_key and credits > 0 and playbook_run_id is not null group by playbook_run_id) x
    where p.id = x.playbook_run_id
    returning 1
  )
  select count(*)::integer into n from failed;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Growth plan: one item per playbook
-- ---------------------------------------------------------------------------

alter table public.advisor_recommendations add column replaced_by uuid references public.advisor_recommendations (id) on delete set null;

-- Internal: puts a recommendation in the plan. Older planned ones for the
-- same playbook go back to "new" (replaced_by this one) and their runs and
-- schedules move here, so the plan shows one item per playbook.
create function public.plan_advisor_recommendation(rec uuid, actor uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r public.advisor_recommendations;
begin
  select * into r from public.advisor_recommendations where id = rec for update;
  if r.id is null then return; end if;
  update public.advisor_recommendations
  set status = 'planned', status_changed_at = now(), status_changed_by = actor, replaced_by = null
  where id = rec;
  if r.playbook_key is null then return; end if;
  with older as (
    update public.advisor_recommendations o
    set status = 'new', replaced_by = rec, status_changed_at = now(), status_changed_by = actor
    where o.workspace_id = r.workspace_id and o.playbook_key = r.playbook_key and o.id <> rec and o.status = 'planned'
    returning o.id
  ), runs as (
    update public.playbook_runs p set recommendation_id = rec, updated_at = now()
    from older where p.recommendation_id = older.id
    returning 1
  )
  update public.playbook_schedules s set recommendation_id = rec, updated_at = now()
  from older where s.recommendation_id = older.id;
end;
$$;

-- Same as in 20261129370000_ask_climbos.sql, but planning de-duplicates by playbook.
create or replace function public.set_advisor_status(rec uuid, new_status text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  ws uuid;
begin
  if new_status not in ('new', 'planned', 'done', 'dismissed') then
    raise exception 'Choose new, planned, done or dismissed.' using errcode = '22023';
  end if;
  select workspace_id into ws from public.advisor_recommendations where id = rec;
  if ws is null or not public.can_edit_workspace(ws) then
    raise exception 'Recommendation not found.' using errcode = 'P0002';
  end if;
  if new_status = 'planned' then
    perform public.plan_advisor_recommendation(rec, (select auth.uid()));
    return;
  end if;
  update public.advisor_recommendations
  set status = new_status, status_changed_at = now(), status_changed_by = (select auth.uid())
  where id = rec;
end;
$$;

-- Existing duplicates: keep the newest planned item per workspace and playbook.
with ranked as (
  select r.id, r.workspace_id, r.playbook_key,
    first_value(r.id) over (partition by r.workspace_id, r.playbook_key order by q.created_at desc, r.status_changed_at desc nulls last, r.position) as keep,
    row_number() over (partition by r.workspace_id, r.playbook_key order by q.created_at desc, r.status_changed_at desc nulls last, r.position) as n
  from public.advisor_recommendations r
  join public.advisor_questions q on q.id = r.question_id
  where r.status = 'planned' and r.playbook_key is not null
)
update public.advisor_recommendations a
set status = 'new', replaced_by = ranked.keep, status_changed_at = now()
from ranked
where a.id = ranked.id and ranked.n > 1;

-- ---------------------------------------------------------------------------
-- 6. Runs: what the web app calls (owners and editors)
-- ---------------------------------------------------------------------------

-- Internal: the run, locked, for an owner or editor of its workspace.
create function public.editable_playbook_run(run uuid)
returns public.playbook_runs
language plpgsql security definer set search_path = ''
as $$
declare
  r public.playbook_runs;
begin
  select * into r from public.playbook_runs where id = run for update;
  if r.id is null or not public.is_workspace_member(r.workspace_id) then
    raise exception 'Run not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(r.workspace_id) then
    raise exception 'Only owners and editors can run playbooks.' using errcode = '42501';
  end if;
  return r;
end;
$$;

-- Plans a run (draft). The params and estimate come from the app's planner;
-- the worker validates and clamps the params again before anything runs, and
-- AI inside a run can never spend more than Start reserved. A recommendation
-- that already has an open run gets that run back instead of a second one.
create function public.create_playbook_run(ws uuid, rec uuid, key_in text, title_in text, params_in jsonb, guessed_in jsonb, estimate_in jsonb, checklist_in boolean default false)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  r uuid;
  a public.advisor_recommendations;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can run playbooks.' using errcode = '42501';
  end if;
  if rec is not null then
    select * into a from public.advisor_recommendations where id = rec and workspace_id = ws;
    if a.id is null then
      raise exception 'Recommendation not found.' using errcode = 'P0002';
    end if;
    select p.id into r from public.playbook_runs p
    where p.recommendation_id = rec and p.status in ('draft', 'queued', 'running', 'needs_input')
    order by p.created_at desc limit 1;
    if r is not null then return r; end if;
    if a.status in ('new', 'dismissed') then
      perform public.plan_advisor_recommendation(rec, (select auth.uid()));
    end if;
  end if;
  if (select count(*) from public.playbook_runs p where p.workspace_id = ws and p.created_at > now() - interval '1 hour') >= 60 then
    raise exception 'Too many plans this hour. Try again later.' using errcode = 'P0001';
  end if;
  insert into public.playbook_runs (workspace_id, recommendation_id, playbook_key, title, params, guessed, estimate, checklist, created_by)
  values (ws, rec, key_in, left(btrim(title_in), 120), coalesce(params_in, '{}'), coalesce(guessed_in, '[]'), coalesce(estimate_in, '{}'),
    coalesce(checklist_in, false), (select auth.uid()))
  returning id into r;
  return r;
end;
$$;

-- The owner changed the plan (draft only).
create function public.update_playbook_run(run uuid, params_in jsonb, guessed_in jsonb, estimate_in jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r public.playbook_runs := public.editable_playbook_run(run);
begin
  if r.status <> 'draft' then
    raise exception 'This run has started; its plan can''t change.' using errcode = 'P0001';
  end if;
  update public.playbook_runs set params = coalesce(params_in, params), guessed = coalesce(guessed_in, guessed),
    estimate = coalesce(estimate_in, estimate), updated_at = now()
  where id = run;
end;
$$;

-- Start: reserves the estimated credits and hands the run to the worker.
-- A checklist run just opens (no credits, no worker). Also "Try again" on a
-- failed run, which carries on from the step that failed.
create function public.start_playbook_run(run uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  r public.playbook_runs := public.editable_playbook_run(run);
begin
  if r.status not in ('draft', 'failed') then
    raise exception 'This run has already started.' using errcode = 'P0001';
  end if;
  if r.checklist then
    if r.status <> 'draft' then
      raise exception 'This run has already started.' using errcode = 'P0001';
    end if;
    update public.playbook_runs set status = 'running', started_by = (select auth.uid()), started_at = now(), updated_at = now() where id = run;
    return null;
  end if;
  update public.playbook_runs set status = 'queued', error = null, started_by = (select auth.uid()),
    started_at = coalesce(started_at, now()), finished_at = null, updated_at = now()
  where id = run;
  perform public.reserve_playbook_credits(run);
  perform public.write_audit(r.workspace_id, 'playbook.started', 'playbook_run', run::text,
    jsonb_build_object('playbook', r.playbook_key, 'estimate', r.estimate -> 'credits'));
  return public.enqueue_playbook_job(run);
end;
$$;

-- The owner answered the question a run paused on; it carries on.
create function public.answer_playbook_run(run uuid, key_in text, value_in jsonb)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  r public.playbook_runs := public.editable_playbook_run(run);
begin
  if r.status <> 'needs_input' then
    raise exception 'This run isn''t waiting for an answer.' using errcode = 'P0001';
  end if;
  if key_in is null or key_in !~ '^[a-zA-Z_]{1,40}$' or coalesce(r.state -> 'waiting' ->> 'key', '') <> key_in then
    raise exception 'That isn''t the question this run asked.' using errcode = '22023';
  end if;
  if value_in is null or octet_length(value_in::text) > 20000 then
    raise exception 'That answer is too long.' using errcode = '22023';
  end if;
  update public.playbook_runs set
    state = jsonb_set(jsonb_set(state, '{answers}', coalesce(state -> 'answers', '{}') || jsonb_build_object(key_in, value_in)), '{waiting}', 'null'),
    status = 'queued', updated_at = now()
  where id = run;
  return public.enqueue_playbook_job(run);
end;
$$;

-- Cancels a run that hasn't finished. What it already made stays (Undo removes it); unused credits come back.
create function public.cancel_playbook_run(run uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r public.playbook_runs := public.editable_playbook_run(run);
begin
  if r.status not in ('draft', 'queued', 'needs_input', 'running') then
    raise exception 'This run has already finished.' using errcode = 'P0001';
  end if;
  update public.playbook_runs set status = 'cancelled', finished_at = now(), updated_at = now() where id = run;
  perform public.settle_playbook_run(run);
end;
$$;

-- Checklist runs: the owner ticks a step. When every step is ticked, the run and its recommendation are done.
create function public.tick_playbook_step(run uuid, step integer, checked boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r public.playbook_runs := public.editable_playbook_run(run);
  n integer := coalesce(jsonb_array_length(r.params -> 'steps'), 0);
  marks jsonb;
begin
  if not r.checklist or r.status not in ('draft', 'running', 'done') then
    raise exception 'This run isn''t a checklist.' using errcode = 'P0001';
  end if;
  if step is null or step < 0 or step >= n then
    raise exception 'No such step.' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(case when i = step then to_jsonb(coalesce(checked, false))
      else coalesce(r.state -> 'checked' -> i, 'false'::jsonb) end order by i), '[]')
  into marks from generate_series(0, n - 1) i;
  update public.playbook_runs set
    state = jsonb_set(state, '{checked}', marks),
    status = case when not (marks @> '[false]'::jsonb) then 'done' else 'running' end,
    started_by = coalesce(started_by, (select auth.uid())),
    started_at = coalesce(started_at, now()),
    finished_at = case when not (marks @> '[false]'::jsonb) then now() else null end,
    updated_at = now()
  where id = run;
  if not (marks @> '[false]'::jsonb) and r.recommendation_id is not null then
    update public.advisor_recommendations set status = 'done', status_changed_at = now(), status_changed_by = (select auth.uid())
    where id = r.recommendation_id and status in ('new', 'planned');
  elsif r.status = 'done' and r.recommendation_id is not null then
    update public.advisor_recommendations set status = 'planned', status_changed_at = now(), status_changed_by = (select auth.uid())
    where id = r.recommendation_id and status = 'done';
  end if;
end;
$$;

-- "Undo this run": removes what the run made, newest first. Anything already
-- sent, approved or merged stays and is marked kept, with why.
create function public.undo_playbook_run(run uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  r public.playbook_runs := public.editable_playbook_run(run);
  ws uuid := r.workspace_id;
  i public.playbook_run_items;
  b public.outreach_batches;
  d public.deals;
  ok boolean;
  why text;
  undone integer := 0;
  kept integer := 0;
begin
  if r.status not in ('done', 'failed', 'cancelled') then
    raise exception 'Only a finished run can be undone.' using errcode = 'P0001';
  end if;
  for i in select * from public.playbook_run_items where run_id = run and state = 'made' order by id desc loop
    ok := true;
    why := null;
    if not i.reversible then
      ok := false;
      why := case i.kind when 'merge' then 'Merges can''t be undone.' else 'This can''t be undone.' end;
    elsif i.kind = 'outreach_batch' then
      select * into b from public.outreach_batches where id = i.ref::uuid and workspace_id = ws;
      if b.id is null then
        null;
      elsif b.status in ('draft', 'pending', 'cancelled') then
        if b.status = 'pending' then perform public.expire_outreach_approval(b.id, 'The run that made it was undone.'); end if;
        delete from public.outreach_batches where id = b.id and workspace_id = ws;
      elsif b.status in ('approved', 'sending') then
        perform public.cancel_outreach_batch(b.id);
        ok := false;
        why := 'Stopped sending. Emails already sent can''t be unsent.';
      else
        ok := false;
        why := 'Already sent.';
      end if;
    elsif i.kind = 'deal' then
      delete from public.deals where id = i.ref::uuid and workspace_id = ws;
    elsif i.kind = 'deal_stage' then
      select * into d from public.deals where id = i.ref::uuid and workspace_id = ws for update;
      if d.id is not null then
        if d.stage::text = coalesce(i.undo ->> 'to', '') then
          update public.deals set stage = (i.undo ->> 'previous')::public.deal_stage where id = d.id;
        else
          ok := false;
          why := 'The deal moved again since.';
        end if;
      end if;
    elsif i.kind = 'list' then
      delete from public.lead_lists where id = i.ref::uuid and workspace_id = ws;
    elsif i.kind = 'list_member' then
      delete from public.lead_list_members
      where workspace_id = ws and list_id = split_part(i.ref, ':', 1)::uuid and company_id = split_part(i.ref, ':', 2)::uuid;
    elsif i.kind = 'company' then
      if exists (select 1 from public.deals x where x.company_id = i.ref::uuid and x.workspace_id = ws)
         or exists (select 1 from public.outreach_items x join public.outreach_batches y on y.id = x.batch_id
                    where x.company_id = i.ref::uuid and x.workspace_id = ws and y.status not in ('draft', 'pending', 'cancelled')) then
        ok := false;
        why := 'Kept: it''s in use on your pipeline or in outreach.';
      else
        delete from public.companies where id = i.ref::uuid and workspace_id = ws;
      end if;
    elsif i.kind = 'contact' then
      if exists (select 1 from public.outreach_items x join public.outreach_batches y on y.id = x.batch_id
                 where x.contact_id = i.ref::uuid and x.workspace_id = ws and y.status not in ('draft', 'pending', 'cancelled')) then
        ok := false;
        why := 'Kept: they''re in an approved outreach batch.';
      else
        delete from public.contacts where id = i.ref::uuid and workspace_id = ws;
      end if;
    elsif i.kind = 'partner' then
      delete from public.partners where id = i.ref::uuid and workspace_id = ws;
    elsif i.kind = 'referral_link' then
      if exists (select 1 from public.tracked_links t where t.id = i.ref::uuid and t.workspace_id = ws and t.clicks > 0) then
        ok := false;
        why := 'Kept: someone already used this referral link.';
      else
        delete from public.tracked_links where id = i.ref::uuid and workspace_id = ws;
      end if;
    end if;
    update public.playbook_run_items set state = case when ok then 'undone' else 'kept' end, note = why where id = i.id;
    if ok then undone := undone + 1; else kept := kept + 1; end if;
  end loop;

  update public.playbook_runs set status = 'undone', undone_at = now(), updated_at = now() where id = run;
  perform public.settle_playbook_run(run);
  if r.recommendation_id is not null then
    update public.advisor_recommendations set status = 'planned', status_changed_at = now(), status_changed_by = (select auth.uid())
    where id = r.recommendation_id and status = 'done';
  end if;
  update public.playbook_schedules set status = 'stopped', updated_at = now() where source_run_id = run and status <> 'stopped';
  perform public.write_audit(ws, 'playbook.undone', 'playbook_run', run::text, jsonb_build_object('undone', undone, 'kept', kept));
  return jsonb_build_object('undone', undone, 'kept', kept);
end;
$$;

-- "Do this every week": repeats a finished run's plan with the given params
-- (the app's recipe says which runs may repeat and with what changes).
create function public.schedule_playbook_run(run uuid, params_in jsonb, every_days_in integer default 7)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  r public.playbook_runs := public.editable_playbook_run(run);
  s uuid;
begin
  if r.status <> 'done' or r.checklist then
    raise exception 'Only a finished run can repeat.' using errcode = 'P0001';
  end if;
  if params_in is null or jsonb_typeof(params_in) <> 'object' then
    raise exception 'The repeat needs its settings.' using errcode = '22023';
  end if;
  select id into s from public.playbook_schedules
  where workspace_id = r.workspace_id and playbook_key = r.playbook_key and status <> 'stopped'
    and recommendation_id is not distinct from r.recommendation_id
  limit 1;
  if s is not null then
    update public.playbook_schedules set params = params_in, estimate = r.estimate, status = 'active', source_run_id = run,
      every_days = least(31, greatest(1, coalesce(every_days_in, 7))), updated_at = now()
    where id = s;
    return s;
  end if;
  insert into public.playbook_schedules (workspace_id, recommendation_id, playbook_key, title, params, estimate, every_days, next_run_at, source_run_id, created_by)
  values (r.workspace_id, r.recommendation_id, r.playbook_key, r.title, params_in, r.estimate,
    least(31, greatest(1, coalesce(every_days_in, 7))), now() + make_interval(days => least(31, greatest(1, coalesce(every_days_in, 7)))), run, (select auth.uid()))
  returning id into s;
  update public.playbook_runs set schedule_id = s, updated_at = now() where id = run;
  return s;
end;
$$;

-- Pause, resume or stop a weekly repeat. Stopping is final.
create function public.set_playbook_schedule(schedule uuid, status_in text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  s public.playbook_schedules;
begin
  select * into s from public.playbook_schedules where id = schedule for update;
  if s.id is null or not public.is_workspace_member(s.workspace_id) then
    raise exception 'Schedule not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(s.workspace_id) then
    raise exception 'Only owners and editors can change repeats.' using errcode = '42501';
  end if;
  if status_in not in ('active', 'paused', 'stopped') then
    raise exception 'Choose active, paused or stopped.' using errcode = '22023';
  end if;
  if s.status = 'stopped' then
    raise exception 'This repeat was stopped.' using errcode = 'P0001';
  end if;
  update public.playbook_schedules set status = status_in, updated_at = now(),
    next_run_at = case when status_in = 'active' and s.next_run_at < now() then now() + make_interval(days => s.every_days) else s.next_run_at end
  where id = schedule;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Runs: what the worker calls (service role)
-- ---------------------------------------------------------------------------

-- Ends a step of the worker's work: paused for the owner, finished or failed.
-- Finished and failed runs are settled; a finished run's recommendation is
-- done; the person who started it is told.
create function public.finish_playbook_run(run uuid, status_in text, state_in jsonb, error_in text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r public.playbook_runs;
begin
  select * into r from public.playbook_runs where id = run for update;
  if r.id is null then
    raise exception 'Run not found.' using errcode = 'P0002';
  end if;
  if status_in not in ('needs_input', 'done', 'failed') then
    raise exception 'A run ends as needs_input, done or failed.' using errcode = '22023';
  end if;
  if r.status <> 'running' then
    -- Cancelled meanwhile: keep the state, nothing else.
    update public.playbook_runs set state = coalesce(state_in, state), updated_at = now() where id = run;
    return;
  end if;
  update public.playbook_runs set status = status_in, state = coalesce(state_in, state), error = left(error_in, 500),
    finished_at = case when status_in = 'needs_input' then null else now() end, updated_at = now()
  where id = run;
  if status_in = 'needs_input' then
    perform public.notify(r.workspace_id, 'playbook.needs_input', left('climbOS needs your answer: ' || r.title, 200), state_in -> 'waiting' ->> 'label',
      public.workspace_path(r.workspace_id, 'runs/' || run::text), 'user', r.started_by, null);
    return;
  end if;
  perform public.settle_playbook_run(run);
  if status_in = 'done' and r.recommendation_id is not null then
    update public.advisor_recommendations set status = 'done', status_changed_at = now(), status_changed_by = r.started_by
    where id = r.recommendation_id and status in ('new', 'planned');
  end if;
  perform public.notify(r.workspace_id, 'playbook.' || status_in,
    left(case when status_in = 'done' then 'Done: ' else 'Didn''t finish: ' end || r.title, 200),
    case when status_in = 'failed' then left(error_in, 500) end,
    public.workspace_path(r.workspace_id, 'runs/' || run::text), 'user', r.started_by, null);
end;
$$;

-- Weekly repeats that are due: a new run with the same plan (only new
-- companies), credits reserved as at Start, handed to the worker. A repeat
-- whose creator can no longer edit, or that can't reserve its credits, waits
-- a week and says why. Returns how many runs started.
create function public.start_scheduled_playbook_runs(max_count integer default 20)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  s public.playbook_schedules;
  run uuid;
  n integer := 0;
begin
  for s in
    select * from public.playbook_schedules
    where status = 'active' and next_run_at <= now()
    order by next_run_at
    limit least(greatest(coalesce(max_count, 20), 1), 200)
    for update skip locked
  loop
    update public.playbook_schedules set next_run_at = greatest(s.next_run_at, now()) + make_interval(days => s.every_days), updated_at = now()
    where id = s.id;
    if s.created_by is null or not exists (
      select 1 from public.workspace_members m where m.workspace_id = s.workspace_id and m.user_id = s.created_by and m.role in ('owner', 'editor')) then
      update public.playbook_schedules set status = 'paused', last_error = 'Paused: the person who set it up can no longer edit this workspace.' where id = s.id;
      continue;
    end if;
    if exists (select 1 from public.playbook_runs p where p.schedule_id = s.id and p.status in ('queued', 'running', 'needs_input')) then
      continue;
    end if;
    begin
      insert into public.playbook_runs (workspace_id, recommendation_id, schedule_id, playbook_key, title, status, params, estimate, created_by, started_by, started_at)
      values (s.workspace_id, s.recommendation_id, s.id, s.playbook_key, s.title, 'queued', s.params, s.estimate, s.created_by, s.created_by, now())
      returning id into run;
      perform public.reserve_playbook_credits(run);
      perform public.enqueue_playbook_job(run);
      update public.playbook_schedules set last_run_id = run, last_error = null where id = s.id;
      n := n + 1;
    exception when others then
      update public.playbook_schedules set last_error = left('Skipped this week: ' || sqlerrm, 500) where id = s.id;
      perform public.notify(s.workspace_id, 'playbook.skipped', left('Weekly repeat skipped: ' || s.title, 200), left(sqlerrm, 500),
        public.workspace_path(s.workspace_id, 'plan'), 'user', s.created_by, null);
    end;
  end loop;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Outreach: one person's own email, and when it may go
-- ---------------------------------------------------------------------------

alter table public.outreach_items
  add column message jsonb check (message is null or (
    jsonb_typeof(message) = 'object'
    and char_length(coalesce(message ->> 'subject', '')) between 1 and 200
    and position(E'\n' in message ->> 'subject') = 0
    and char_length(coalesce(message ->> 'body', '')) between 1 and 5000)),
  add column send_after timestamptz;

-- Same as in 20261129270000_outreach_managed.sql, plus each person's own
-- email and send date, only when set, so existing approvals keep matching.
create or replace function public.outreach_batch_hash(b uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'kind', 'outreach.email',
    'v', 2,
    'batch', ob.id,
    'name', ob.name,
    'steps', ob.steps,
    'channel', ob.channel,
    'sender_address', ob.sender_address,
    'footer', jsonb_build_array(f.sender_name, f.postal_address),
    'items', coalesce((
      select jsonb_agg(
        case when i.message is null and i.send_after is null
          then jsonb_build_array(i.id, i.contact_id, i.email, i.vars)
          else jsonb_build_array(i.id, i.contact_id, i.email, i.vars, i.message, i.send_after) end
        order by i.id)
      from public.outreach_items i where i.batch_id = ob.id
    ), '[]'::jsonb)
  )::text, 'UTF8')), 'hex')
  from public.outreach_batches ob
  cross join lateral public.outreach_sender(ob.workspace_id) f
  where ob.id = b
$$;

-- Changing a person's email while the batch waits for approval renews the request.
create function public.outreach_item_message_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  st public.outreach_batch_status;
begin
  if (new.message, new.send_after) is not distinct from (old.message, old.send_after) then return new; end if;
  select status into st from public.outreach_batches where id = new.batch_id;
  if st not in ('draft', 'pending') then
    raise exception 'This batch was approved. Its emails can''t change.' using errcode = '55000';
  end if;
  return new;
end;
$$;
create trigger outreach_items_message_changed before update of message, send_after on public.outreach_items
  for each row execute function public.outreach_item_message_changed();

-- Sets one person's own first email (and, optionally, the day it may go).
-- Owners and editors, while the batch is a draft or waiting for approval; a
-- waiting request is replaced by a new one for the changed batch.
create function public.set_outreach_item_message(item uuid, subject_in text, body_in text, send_after_in timestamptz default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  i public.outreach_items;
  ob public.outreach_batches;
  subj text := btrim(regexp_replace(coalesce(subject_in, ''), '\s+', ' ', 'g'));
  body text := btrim(replace(coalesce(body_in, ''), E'\r\n', E'\n'));
begin
  select * into i from public.outreach_items where id = item for update;
  if i.id is null or not public.is_workspace_member(i.workspace_id) then
    raise exception 'Email not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(i.workspace_id) then
    raise exception 'Only owners and editors can change outreach.' using errcode = '42501';
  end if;
  select * into ob from public.outreach_batches where id = i.batch_id for update;
  if ob.status not in ('draft', 'pending') then
    raise exception 'This batch was approved. Its emails can''t change.' using errcode = '55000';
  end if;
  if char_length(subj) not between 1 and 200 then
    raise exception 'Write a subject (under 200 characters).' using errcode = '22023';
  end if;
  if char_length(body) not between 1 and 5000 then
    raise exception 'Write the email (under 5,000 characters).' using errcode = '22023';
  end if;
  if send_after_in is not null and send_after_in > now() + interval '400 days' then
    raise exception 'Pick a date within the next year.' using errcode = '22023';
  end if;
  update public.outreach_items set message = jsonb_build_object('subject', subj, 'body', body),
    send_after = coalesce(send_after_in, send_after), updated_at = now()
  where id = item;
  if ob.status = 'pending' then
    perform public.request_outreach_approval(ob.id);
  end if;
end;
$$;

-- Takes one person out of a batch from Approvals; a waiting request is renewed
-- for the people left (or ends when nobody is left).
create function public.remove_outreach_item(item uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  i public.outreach_items;
  ob public.outreach_batches;
begin
  select * into i from public.outreach_items where id = item;
  if i.id is null or not public.is_workspace_member(i.workspace_id) then
    raise exception 'Email not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(i.workspace_id) then
    raise exception 'Only owners and editors can change outreach.' using errcode = '42501';
  end if;
  select * into ob from public.outreach_batches where id = i.batch_id for update;
  if ob.status not in ('draft', 'pending') then
    raise exception 'People can''t be removed from an approved batch.' using errcode = '55000';
  end if;
  delete from public.outreach_items where id = item;
  if ob.status = 'pending' and exists (select 1 from public.outreach_items where batch_id = ob.id) then
    perform public.request_outreach_approval(ob.id);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function
  public.enqueue_playbook_job(uuid),
  public.playbook_reserve_amount(public.playbook_runs),
  public.reserve_playbook_credits(uuid),
  public.settle_playbook_run(uuid),
  public.start_playbook_ai_run(uuid, text, text, text, text, boolean),
  public.plan_advisor_recommendation(uuid, uuid),
  public.editable_playbook_run(uuid),
  public.finish_playbook_run(uuid, text, jsonb, text),
  public.start_scheduled_playbook_runs(integer),
  public.outreach_item_message_changed(),
  public.create_playbook_run(uuid, uuid, text, text, jsonb, jsonb, jsonb, boolean),
  public.update_playbook_run(uuid, jsonb, jsonb, jsonb),
  public.start_playbook_run(uuid),
  public.answer_playbook_run(uuid, text, jsonb),
  public.cancel_playbook_run(uuid),
  public.tick_playbook_step(uuid, integer, boolean),
  public.undo_playbook_run(uuid),
  public.schedule_playbook_run(uuid, jsonb, integer),
  public.set_playbook_schedule(uuid, text),
  public.set_outreach_item_message(uuid, text, text, timestamptz),
  public.remove_outreach_item(uuid)
from public, anon, authenticated;

grant execute on function
  public.create_playbook_run(uuid, uuid, text, text, jsonb, jsonb, jsonb, boolean),
  public.update_playbook_run(uuid, jsonb, jsonb, jsonb),
  public.start_playbook_run(uuid),
  public.answer_playbook_run(uuid, text, jsonb),
  public.cancel_playbook_run(uuid),
  public.tick_playbook_step(uuid, integer, boolean),
  public.undo_playbook_run(uuid),
  public.schedule_playbook_run(uuid, jsonb, integer),
  public.set_playbook_schedule(uuid, text),
  public.set_outreach_item_message(uuid, text, text, timestamptz),
  public.remove_outreach_item(uuid)
to authenticated;

grant execute on function
  public.enqueue_playbook_job(uuid),
  public.playbook_reserve_amount(public.playbook_runs),
  public.reserve_playbook_credits(uuid),
  public.settle_playbook_run(uuid),
  public.start_playbook_ai_run(uuid, text, text, text, text, boolean),
  public.plan_advisor_recommendation(uuid, uuid),
  public.editable_playbook_run(uuid),
  public.finish_playbook_run(uuid, text, jsonb, text),
  public.start_scheduled_playbook_runs(integer),
  public.create_playbook_run(uuid, uuid, text, text, jsonb, jsonb, jsonb, boolean),
  public.update_playbook_run(uuid, jsonb, jsonb, jsonb),
  public.start_playbook_run(uuid),
  public.answer_playbook_run(uuid, text, jsonb),
  public.cancel_playbook_run(uuid),
  public.tick_playbook_step(uuid, integer, boolean),
  public.undo_playbook_run(uuid),
  public.schedule_playbook_run(uuid, jsonb, integer),
  public.set_playbook_schedule(uuid, text),
  public.set_outreach_item_message(uuid, text, text, timestamptz),
  public.remove_outreach_item(uuid)
to service_role;
