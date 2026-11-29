-- AI safety: runs are recorded by the server only, failed runs are capped and
-- no longer free, and feature costs follow model cost.
--
-- * start_ai_run and finish_ai_run are callable by the service role only. The
--   app checks the signed-in member can edit the workspace, then calls them
--   with the service-role client and names the member as `actor`. Before this,
--   an editor could call finish_ai_run through the API to store any output as
--   a "checked" answer, or to have a run's credits refunded.
-- * A workspace may have at most 20 failed runs per UTC day.
-- * Credits come back in full only when the provider failed with no tokens
--   used. When the model answered but the answer failed climbOS's checks, the
--   run keeps half its cost, rounded up (the call still cost us, and a free
--   retry would let anyone run the model for nothing). The app mirrors this in
--   apps/web/src/lib/ai-features.ts (rejectedCharge).
-- * The daily cap now counts what each run kept: credits minus any refund.
-- * plan_howto runs on the analysis tier, so it now costs 2 credits.
--
-- Safe on a database with every earlier migration: it adds columns, backfills
-- them for existing runs and replaces functions.

-- ---------------------------------------------------------------------------
-- ai_runs: refunds and why a run failed
-- ---------------------------------------------------------------------------

alter table public.ai_runs add column if not exists refunded_credits integer not null default 0;
alter table public.ai_runs add column if not exists failure text;

-- Runs that failed before this migration were refunded in full (or, on an own
-- key, never counted), so they keep counting as nothing.
update public.ai_runs set refunded_credits = credits where status = 'failed' and refunded_credits = 0;
update public.ai_runs set failure = 'provider_error' where status = 'failed' and failure is null;

alter table public.ai_runs drop constraint if exists ai_runs_refund_check;
alter table public.ai_runs add constraint ai_runs_refund_check check (refunded_credits between 0 and credits);
alter table public.ai_runs drop constraint if exists ai_runs_failure_check;
alter table public.ai_runs add constraint ai_runs_failure_check check (
  (status = 'failed' and failure in ('provider_error', 'rejected')) or (status <> 'failed' and failure is null)
);

create index if not exists ai_runs_failed_idx on public.ai_runs (workspace_id, created_at desc) where status = 'failed';

-- ---------------------------------------------------------------------------
-- Costs and limits
-- ---------------------------------------------------------------------------

-- Credits per run of each feature. Keep in step with apps/web/src/lib/ai-features.ts.
create or replace function public.ai_feature_cost(feature text)
returns integer
language sql immutable set search_path = ''
as $$
  select case feature
    when 'plan_explain' then 2
    when 'plan_howto' then 2
    when 'insights_themes' then 1
    when 'strategist_brief' then 3
  end
$$;

-- Failed runs a workspace may have per UTC day. Keep in step with DAILY_FAILED_RUN_CAP.
create or replace function public.ai_failed_run_cap()
returns integer
language sql immutable set search_path = ''
as $$ select 20 $$;

-- Credits kept by a run whose answer failed our checks: half its cost, rounded up.
create or replace function public.ai_rejected_charge(cost integer)
returns integer
language sql immutable set search_path = ''
as $$ select ceil(greatest(coalesce(cost, 0), 0) / 2.0)::integer $$;

-- Internal: today's (UTC) start.
create or replace function public.ai_today_start()
returns timestamptz
language sql stable set search_path = ''
as $$ select date_trunc('day', now() at time zone 'utc') at time zone 'utc' $$;

-- Internal (no membership check; used by the functions below): credits kept by
-- today's runs, own-key runs included.
create or replace function public.ai_used_today_internal(ws uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select coalesce(sum(r.credits - r.refunded_credits), 0)::integer from public.ai_runs r
  where r.workspace_id = ws and r.created_at >= public.ai_today_start()
$$;

-- Internal: the workspace's daily cap in credits (default 100).
create or replace function public.ai_daily_cap_internal(ws uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select coalesce((select s.daily_credit_cap from public.workspace_ai_settings s where s.workspace_id = ws), 100)
$$;

-- Internal: today's failed runs.
create or replace function public.ai_failed_today_internal(ws uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select count(*)::integer from public.ai_runs r
  where r.workspace_id = ws and r.status = 'failed' and r.created_at >= public.ai_today_start()
$$;

-- The workspace's daily cap, in credits (default 100). Members only.
create or replace function public.ai_daily_cap(ws uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select case when public.is_workspace_member(ws) then public.ai_daily_cap_internal(ws) else null end
$$;

-- Credits' worth of AI used today (UTC), own-key runs included. A failed run
-- counts what it kept: nothing after a full refund, the reduced charge after
-- a rejected answer. Members only.
create or replace function public.ai_used_today(ws uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select case when public.is_workspace_member(ws) then public.ai_used_today_internal(ws) else null end
$$;

-- ---------------------------------------------------------------------------
-- Runs: service role only
-- ---------------------------------------------------------------------------

drop function if exists public.start_ai_run(uuid, text, text, text, text, boolean);
drop function if exists public.finish_ai_run(uuid, boolean, integer, integer, jsonb, text);

-- Starts a run for `actor`, who must be an owner or editor of the workspace
-- (the app has checked this with the member's own session too). Checks the
-- daily cap and the failed-run cap and, unless the workspace's own key is
-- used, charges the feature's credits. Returns the run id.
create function public.start_ai_run(ws uuid, actor uuid, feature_in text, target_in text, provider_in text, model_in text, own_key_in boolean)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  cost integer := public.ai_feature_cost(feature_in);
  run uuid;
begin
  if actor is null or not exists (
    select 1 from public.workspace_members m
    where m.workspace_id = ws and m.user_id = actor and m.role in ('owner', 'editor')
  ) then
    raise exception 'Only owners and editors can use AI.' using errcode = '42501';
  end if;
  if cost is null then
    raise exception 'Unknown AI feature.' using errcode = '22023';
  end if;
  if own_key_in and not exists (
    select 1 from public.connections c
    where c.workspace_id = ws and c.provider in ('ai_anthropic', 'ai_openai') and c.status = 'connected'
  ) then
    raise exception 'This workspace has no AI key of its own.' using errcode = '22023';
  end if;
  perform 1 from public.workspaces where id = ws for update;
  if public.ai_failed_today_internal(ws) >= public.ai_failed_run_cap() then
    raise exception 'Too many AI runs failed in this workspace today. AI is paused until midnight UTC.' using errcode = 'P0001', hint = 'failed_cap';
  end if;
  if public.ai_used_today_internal(ws) + cost > public.ai_daily_cap_internal(ws) then
    raise exception 'The daily AI limit for this workspace is reached. It resets at midnight UTC, or an owner can raise it.' using errcode = 'P0001', hint = 'daily_cap';
  end if;
  insert into public.ai_runs (workspace_id, feature, target, provider, model, credits, own_key, created_by)
  values (ws, feature_in, target_in, provider_in, model_in, cost, coalesce(own_key_in, false), actor)
  returning id into run;
  if not coalesce(own_key_in, false) then
    perform public.charge_credits(ws, cost, 'AI: ' || feature_in, 'ai_run:' || run::text);
  end if;
  return run;
end;
$$;

-- Finishes a run and returns the credits given back. A failed run is
-- refunded in full only for a provider error with no tokens used; otherwise
-- it keeps ai_rejected_charge(credits). On an own key nothing was charged, so
-- the refund only lowers what the run counts against the daily cap.
create function public.finish_ai_run(run uuid, ok boolean, input_tokens_in integer, output_tokens_in integer, output_in jsonb, error_in text default null, failure_in text default null)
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
    insert into public.credit_ledger (workspace_id, delta, reason, reference)
    values (r.workspace_id, refund, 'AI refund: ' || r.feature, 'ai_refund:' || r.id::text)
    on conflict (workspace_id, reference) do nothing;
  end if;
  return refund;
end;
$$;

-- Stuck runs (the server died between start and finish) never got an answer
-- to check, so they are treated as provider errors: failed with a full
-- refund. Same signature and behaviour as before, plus the new columns the
-- ai_runs checks now require.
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
    returning r.id, r.workspace_id, r.feature, r.credits, r.own_key
  ), refunds as (
    insert into public.credit_ledger (workspace_id, delta, reason, reference)
    select f.workspace_id, f.credits, 'AI refund: ' || f.feature, 'ai_refund:' || f.id::text
    from failed f where not f.own_key and f.credits > 0
    on conflict (workspace_id, reference) do nothing
  )
  select count(*) into n from failed;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function
  public.start_ai_run(uuid, uuid, text, text, text, text, boolean),
  public.finish_ai_run(uuid, boolean, integer, integer, jsonb, text, text),
  public.ai_used_today_internal(uuid),
  public.ai_daily_cap_internal(uuid),
  public.ai_failed_today_internal(uuid),
  public.ai_today_start()
from public, anon, authenticated;
grant execute on function
  public.start_ai_run(uuid, uuid, text, text, text, text, boolean),
  public.finish_ai_run(uuid, boolean, integer, integer, jsonb, text, text)
to service_role;

revoke all on function public.ai_failed_run_cap(), public.ai_rejected_charge(integer) from public, anon;
grant execute on function public.ai_failed_run_cap(), public.ai_rejected_charge(integer) to authenticated, service_role;
