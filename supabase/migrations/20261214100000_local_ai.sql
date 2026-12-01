-- Local AI for every feature (docs/mac-architecture-plan.md stage 2b, "Local AI for every feature"):
-- 1. Runs on a Mac's local model are recorded with provider 'local': free (no credits charged, nothing reserved
--    from a playbook run) and outside the daily credit cap and the failed-run cap.
-- 2. Google Gemini as a workspace's own key (ai_google), beside Anthropic and OpenAI. The platform key slot for
--    Gemini is the existing google_ai.
-- 3. The AI route log: local runs, fallbacks to the cloud with their reason, and every cloud attempt (provider,
--    model, outcome, latency, tokens, cost), for Admin › Local AI models.
-- 4. The cloud AI spending limit's default: $10 a month for the whole team.
-- Functions are extended from their current definitions (start_ai_run and start_playbook_ai_run from
-- 20261201060000_team_roles.sql, ai_failed_today_internal from 20261129310000_ai_safety.sql, the own-key
-- functions from 20261129180000_ai.sql and 20261129290000_admin_scope.sql).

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
$function$;

create or replace function public.start_playbook_ai_run(run uuid, feature_in text, target_in text, provider_in text, model_in text, own_key_in boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    select 1 from public.workspaces w
    where w.id = r.workspace_id and public.team_role_of(r.started_by) is not null
  ) then
    raise exception 'Only people on the team can use AI.' using errcode = '42501';
  end if;
  if cost is null or feature_in not like 'playbook_%' then
    raise exception 'Unknown AI feature.' using errcode = '22023';
  end if;
  if provider_in = 'local' then
    insert into public.ai_runs (workspace_id, feature, target, provider, model, credits, own_key, created_by, playbook_run_id)
    values (r.workspace_id, feature_in, target_in, 'local', model_in, 0, false, r.started_by, r.id)
    returning id into ai;
    return ai;
  end if;
  if own_key_in and not exists (
    select 1 from public.connections c
    where c.workspace_id = r.workspace_id and c.provider in ('ai_anthropic', 'ai_openai', 'ai_google') and c.status = 'connected'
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
$function$;

create or replace function public.ai_failed_today_internal(ws uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select count(*)::integer from public.ai_runs r
  where r.workspace_id = ws and r.status = 'failed' and r.provider <> 'local' and r.created_at >= public.ai_today_start()
$$;

create or replace function public.save_ai_key(ws uuid, provider_in text, label text, secret text, last4 text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  cid uuid;
begin
  if not public.is_workspace_owner(ws) then
    raise exception 'Only owners can add an AI key.' using errcode = '42501';
  end if;
  if provider_in not in ('ai_anthropic', 'ai_openai', 'ai_google') then
    raise exception 'Unsupported AI provider.' using errcode = '22023';
  end if;
  if secret is null or char_length(secret) < 10 or last4 is null or char_length(last4) > 4 then
    raise exception 'Invalid key.' using errcode = '22023';
  end if;
  delete from public.connections where workspace_id = ws and provider in ('ai_anthropic', 'ai_openai', 'ai_google') and provider <> provider_in;
  insert into public.connections (workspace_id, provider, external_id, account_label, scopes, secret_ciphertext, settings, connected_by, status)
  values (ws, provider_in, 'own_key', left(coalesce(label, 'Own key'), 80), '{}', secret, jsonb_build_object('last4', last4), (select auth.uid()), 'connected')
  on conflict (workspace_id, provider, external_id) do update set
    account_label = excluded.account_label, secret_ciphertext = excluded.secret_ciphertext,
    settings = public.connections.settings || excluded.settings, status = 'connected', last_error = null,
    connected_by = excluded.connected_by, updated_at = now()
  returning id into cid;
  perform public.write_audit(ws, 'ai.key_saved', 'connection', cid::text, jsonb_build_object('provider', provider_in, 'last4', last4));
  return cid;
end;
$$;

create or replace function public.remove_ai_key(ws uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_workspace_owner(ws) then
    raise exception 'Only owners can remove the AI key.' using errcode = '42501';
  end if;
  delete from public.connections where workspace_id = ws and provider in ('ai_anthropic', 'ai_openai', 'ai_google');
  perform public.write_audit(ws, 'ai.key_removed', 'workspace', ws::text, '{}');
end;
$$;

create or replace function public.admin_save_ai_key(ws uuid, provider_in text, label text, secret text, last4 text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
  cid uuid;
begin
  perform public.admin_require_workspace(ws);
  if provider_in not in ('ai_anthropic', 'ai_openai', 'ai_google') then
    raise exception 'Unsupported AI provider.' using errcode = '22023';
  end if;
  if secret is null or char_length(secret) < 10 or last4 is null or char_length(last4) > 4 then
    raise exception 'Invalid key.' using errcode = '22023';
  end if;
  delete from public.connections where workspace_id = ws and provider in ('ai_anthropic', 'ai_openai', 'ai_google') and provider <> provider_in;
  insert into public.connections (workspace_id, provider, external_id, account_label, scopes, secret_ciphertext, settings, connected_by, status)
  values (ws, provider_in, 'own_key', left(coalesce(label, 'Own key'), 80), '{}', secret, jsonb_build_object('last4', last4), me, 'connected')
  on conflict (workspace_id, provider, external_id) do update set
    account_label = excluded.account_label, secret_ciphertext = excluded.secret_ciphertext,
    settings = public.connections.settings || excluded.settings, status = 'connected', last_error = null,
    connected_by = excluded.connected_by, updated_at = now()
  returning id into cid;
  perform public.write_platform_audit(ws, 'admin.ai_key_saved', 'connection', cid::text, jsonb_build_object('provider', provider_in, 'last4', last4));
  return cid;
end;
$$;

create or replace function public.admin_remove_ai_key(ws uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  perform public.admin_require_workspace(ws);
  delete from public.connections where workspace_id = ws and provider in ('ai_anthropic', 'ai_openai', 'ai_google');
  perform public.write_platform_audit(ws, 'admin.ai_key_removed', 'workspace', ws::text, '{}');
end;
$$;

create or replace function public.admin_workspace_setup(ws uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  own public.connections;
  cap integer;
begin
  perform public.require_platform_admin();
  perform public.admin_require_workspace(ws);
  select * into own from public.connections c
   where c.workspace_id = ws and c.provider in ('ai_anthropic', 'ai_openai', 'ai_google')
   order by c.updated_at desc limit 1;
  select s.daily_credit_cap into cap from public.workspace_ai_settings s where s.workspace_id = ws;
  return jsonb_build_object(
    'api_keys', coalesce((
      select jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name, 'prefix', k.prefix, 'scopes', k.scopes,
        'created_at', k.created_at, 'last_used_at', k.last_used_at, 'expires_at', k.expires_at,
        'revoked_at', k.revoked_at, 'created_by_email', p.email) order by k.created_at desc)
      from public.api_keys k left join public.profiles p on p.id = k.created_by
      where k.workspace_id = ws), '[]'::jsonb),
    'webhook_endpoints', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.id, 'url', e.url, 'description', e.description, 'events', e.events,
        'enabled', e.enabled, 'created_at', e.created_at) order by e.created_at)
      from public.webhook_endpoints e where e.workspace_id = ws), '[]'::jsonb),
    'webhook_deliveries', coalesce((
      select jsonb_agg(jsonb_build_object('id', d.id, 'endpoint_id', d.endpoint_id, 'event_type', d.event_type,
        'status', d.status, 'attempts', d.attempts, 'last_status_code', d.last_status_code, 'last_error', d.last_error,
        'created_at', d.created_at) order by d.created_at desc)
      from (select * from public.webhook_deliveries x where x.workspace_id = ws order by x.created_at desc limit 15) d), '[]'::jsonb),
    'ai', jsonb_build_object(
      'daily_credit_cap', cap,
      'cap', coalesce(cap, 100),
      'used_today', coalesce((
        select sum(r.credits)::integer from public.ai_runs r
        where r.workspace_id = ws and r.status <> 'failed'
          and r.created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'), 0),
      'own_key', case when own.id is null then null else jsonb_build_object(
        'provider', own.provider, 'last4', own.settings ->> 'last4', 'status', own.status, 'updated_at', own.updated_at) end
    ),
    'sending_domains', coalesce((
      select jsonb_agg(jsonb_build_object('id', d.id, 'domain', d.domain, 'from_local', d.from_local, 'status', d.status,
        'provider_id', d.provider_id, 'records', d.records, 'last_checked_at', d.last_checked_at,
        'verified_at', d.verified_at, 'created_at', d.created_at) order by d.created_at)
      from public.sending_domains d where d.workspace_id = ws), '[]'::jsonb),
    'connections', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'provider', c.provider, 'account_label', c.account_label,
        'status', c.status, 'last_synced_at', c.last_synced_at, 'last_error', c.last_error,
        'updated_at', c.updated_at, 'connected_by_email', p.email) order by c.provider)
      from public.connections c left join public.profiles p on p.id = c.connected_by
      where c.workspace_id = ws), '[]'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- The AI route log. Written by the router with the service role (no policies: nobody reads it with their own
-- session); Admin › Local AI models reads it through the engine. Kept 90 days (prune_old_rows' own rule below).
-- ---------------------------------------------------------------------------

create table if not exists public.ai_route_events (
  id bigserial primary key,
  workspace_id uuid references public.workspaces (id) on delete cascade,
  feature text not null check (char_length(feature) between 1 and 60),
  kind text not null check (kind in ('local', 'fallback', 'cloud_attempt')),
  reason text check (reason is null or char_length(reason) <= 300),
  detail text check (detail is null or char_length(detail) <= 500),
  provider text check (provider is null or provider ~ '^[a-z_]{2,20}$'),
  model text check (model is null or char_length(model) <= 120),
  tier text check (tier is null or tier ~ '^[0-9]{1,2}gb$'),
  outcome text check (outcome is null or outcome in ('succeeded', 'failed', 'skipped')),
  ms integer check (ms is null or ms >= 0),
  input_tokens integer check (input_tokens is null or input_tokens >= 0),
  output_tokens integer check (output_tokens is null or output_tokens >= 0),
  cost_usd numeric(12, 6) check (cost_usd is null or cost_usd >= 0),
  run_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists ai_route_events_time_idx on public.ai_route_events (created_at desc);
create index if not exists ai_route_events_kind_idx on public.ai_route_events (kind, created_at desc);
alter table public.ai_route_events enable row level security;
revoke all on public.ai_route_events from anon, authenticated;

-- Records one line (service role only).
create or replace function public.record_ai_route_event(e jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.ai_route_events (workspace_id, feature, kind, reason, detail, provider, model, tier, outcome, ms, input_tokens, output_tokens, cost_usd, run_id)
  values (
    nullif(e->>'workspaceId', '')::uuid, left(e->>'feature', 60), e->>'kind', left(e->>'reason', 300), left(e->>'detail', 500),
    e->>'provider', left(e->>'model', 120), e->>'tier', e->>'outcome', (e->>'ms')::numeric::integer,
    (e->>'inputTokens')::numeric::integer, (e->>'outputTokens')::numeric::integer, (e->>'costUsd')::numeric, nullif(e->>'runId', '')::uuid
  );
  delete from public.ai_route_events where created_at < now() - interval '90 days' and id in (
    select id from public.ai_route_events where created_at < now() - interval '90 days' order by id limit 100);
end;
$$;
revoke all on function public.record_ai_route_event(jsonb) from public, anon, authenticated;

-- The team's cloud AI spending limit: $10 a month until an Owner or Admin changes it. Per-provider and daily
-- limits have no row until set (no limit).
insert into public.platform_settings (key, value) values ('ai_cloud_monthly_cap_usd', '10'::jsonb)
on conflict (key) do nothing;
