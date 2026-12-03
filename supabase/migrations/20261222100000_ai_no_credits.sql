-- climbOS for Mac is the team's own app: AI runs no longer charge the SaaS credit ledger (no plans, no top-ups,
-- Polar skipped), which left every workspace at 0 and refused every cloud run ("Not enough credits"). Paid calls stay
-- limited by the team budget (reserved in the relay before each call) and the workspace's daily AI cap; the run's
-- cost is still recorded for that cap.
create or replace function public.start_ai_run(ws uuid, actor uuid, feature_in text, target_in text, provider_in text, model_in text, own_key_in boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  cost integer := public.ai_feature_cost(feature_in);
  run uuid;
begin
  if actor is null or not exists (
    select 1 from public.workspaces w
    where w.id = ws and public.team_role_of(actor) is not null
  ) then
    raise exception 'Only people on the team can use AI.' using errcode = '42501';
  end if;
  if cost is null then
    raise exception 'Unknown AI feature.' using errcode = '22023';
  end if;
  -- A local model's run is free and outside the caps (the Mac's router records it; only the service role calls this).
  if provider_in = 'local' then
    insert into public.ai_runs (workspace_id, feature, target, provider, model, credits, own_key, created_by)
    values (ws, feature_in, target_in, 'local', model_in, 0, false, actor)
    returning id into run;
    return run;
  end if;
  if own_key_in and not exists (
    select 1 from public.connections c
    where c.workspace_id = ws and c.provider in ('ai_anthropic', 'ai_openai', 'ai_google') and c.status = 'connected'
  ) then
    raise exception 'This workspace has no AI key of its own.' using errcode = '22023', hint = 'no_own_key';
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
  return run;
end;
$function$;

-- Make it happen: a run's reservation stays as its own cap on AI use (start_playbook_ai_run refuses past it), but
-- reserving no longer takes from the empty ledger, so starting a playbook no longer fails with "Not enough credits",
-- and settling no longer pays the unused part back into it.
create or replace function public.reserve_playbook_credits(run uuid)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  r public.playbook_runs;
  amount integer;
begin
  select * into r from public.playbook_runs where id = run for update;
  amount := public.playbook_reserve_amount(r);
  update public.playbook_runs set reserved_credits = reserved_credits + amount, reservations = reservations + 1, updated_at = now()
  where id = run;
  return amount;
end;
$$;

create or replace function public.settle_playbook_run(run uuid)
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
    update public.playbook_runs set refunded_credits = refunded_credits + refund, updated_at = now() where id = run;
  end if;
  return refund;
end;
$$;

-- Failed AI runs no longer pay "refunds" into the ledger: nothing was charged (above), so a refund would make credits
-- out of nothing. The run still records refunded_credits, and a playbook run's used_credits still goes back down.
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
    end if;
  end if;
  return refund;
end;
$$;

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
    select 1 from failed f where false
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
