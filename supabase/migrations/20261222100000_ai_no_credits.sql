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
