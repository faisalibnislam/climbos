-- AI growth strategist (module 10): credit charging, a record of every AI
-- run, a per-workspace daily cap, and bring-your-own-key.
--
-- * AI is included and paid with credits. charge_credits() is the one way
--   credits are spent; it refuses when the balance is too low and is
--   idempotent by reference.
-- * Runs on the workspace's own AI key cost no credits but are still
--   recorded (tokens, model) and still count towards the daily cap.
-- * Credit costs per feature live in ai_feature_cost(); the app mirrors them
--   in apps/web/src/lib/ai-features.ts (a test keeps the two in step).
-- * Own keys are stored sealed (AES-256-GCM, by the app) in connections with
--   provider ai_anthropic or ai_openai. Only owners add or remove them.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.workspace_ai_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  -- Credits' worth of AI the workspace may use per UTC day; null means the default.
  daily_credit_cap integer check (daily_credit_cap is null or daily_credit_cap between 0 and 100000),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);

create table public.ai_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  feature text not null check (feature in ('plan_explain', 'plan_howto', 'insights_themes', 'strategist_brief')),
  -- What the run was about: an audit id, a plan item id, a week, a data hash.
  target text check (target is null or char_length(target) <= 200),
  provider text not null check (provider ~ '^[a-z_]{2,20}$'),
  model text not null check (char_length(model) between 1 and 120),
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  credits integer not null check (credits >= 0),
  own_key boolean not null default false,
  status text not null default 'running' check (status in ('running', 'succeeded', 'failed')),
  output jsonb,
  error text check (error is null or char_length(error) <= 500),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  check ((status = 'running') = (finished_at is null))
);
create index ai_runs_workspace_idx on public.ai_runs (workspace_id, created_at desc);
create index ai_runs_lookup_idx on public.ai_runs (workspace_id, feature, target, created_at desc);

alter table public.workspace_ai_settings enable row level security;
alter table public.ai_runs enable row level security;

create policy workspace_ai_settings_select on public.workspace_ai_settings for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy ai_runs_select on public.ai_runs for select to authenticated
  using (public.is_workspace_member(workspace_id));
-- Writes only through the functions below.

-- ---------------------------------------------------------------------------
-- Credits
-- ---------------------------------------------------------------------------

-- Spends credits. Owners and editors (or the server's service role) only. Raises when the balance is too
-- low. Calling again with the same reference charges nothing and returns the
-- current balance, so retries are safe.
create function public.charge_credits(ws uuid, amount integer, reason text, ref text)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  bal bigint;
begin
  if not (public.can_edit_workspace(ws) or current_setting('role', true) = 'service_role') then
    raise exception 'Only owners and editors can spend credits.' using errcode = '42501';
  end if;
  if amount is null or amount < 1 or amount > 100000 then
    raise exception 'Credit amount must be between 1 and 100000.' using errcode = '22023';
  end if;
  if reason is null or char_length(trim(reason)) not between 1 and 200 then
    raise exception 'A reason is required.' using errcode = '22023';
  end if;
  if ref is null or char_length(trim(ref)) not between 1 and 200 then
    raise exception 'A reference is required.' using errcode = '22023';
  end if;
  -- One charge at a time per workspace, so two requests can't both pass the balance check.
  perform 1 from public.workspaces where id = ws for update;
  if exists (select 1 from public.credit_ledger where workspace_id = ws and reference = ref) then
    return (select coalesce(sum(delta), 0) from public.credit_ledger where workspace_id = ws);
  end if;
  bal := (select coalesce(sum(delta), 0) from public.credit_ledger where workspace_id = ws);
  if bal < amount then
    raise exception 'Not enough credits: this needs %, and % are left.', amount, bal using errcode = 'P0001', hint = 'insufficient_credits';
  end if;
  insert into public.credit_ledger (workspace_id, delta, reason, reference) values (ws, -amount, trim(reason), ref);
  return bal - amount;
end;
$$;

-- ---------------------------------------------------------------------------
-- AI runs
-- ---------------------------------------------------------------------------

-- Credits per run of each feature. Keep in step with apps/web/src/lib/ai-features.ts.
create function public.ai_feature_cost(feature text)
returns integer
language sql immutable set search_path = ''
as $$
  select case feature
    when 'plan_explain' then 2
    when 'plan_howto' then 1
    when 'insights_themes' then 1
    when 'strategist_brief' then 3
  end
$$;

-- The workspace's daily cap, in credits (default 100).
create function public.ai_daily_cap(ws uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select case when public.is_workspace_member(ws)
    then coalesce((select s.daily_credit_cap from public.workspace_ai_settings s where s.workspace_id = ws), 100)
    else null end
$$;

-- Credits' worth of AI used today (UTC), own-key runs included; failed runs don't count.
create function public.ai_used_today(ws uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select case when public.is_workspace_member(ws)
    then coalesce((
      select sum(r.credits)::integer from public.ai_runs r
      where r.workspace_id = ws and r.status <> 'failed'
        and r.created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'
    ), 0)
    else null end
$$;

-- Starts a run: checks the caller can edit, the daily cap and (unless the
-- workspace's own key is used) charges the feature's credits. Returns the run id.
create function public.start_ai_run(ws uuid, feature_in text, target_in text, provider_in text, model_in text, own_key_in boolean)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  cost integer := public.ai_feature_cost(feature_in);
  run uuid;
begin
  if not public.can_edit_workspace(ws) then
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
  if public.ai_used_today(ws) + cost > public.ai_daily_cap(ws) then
    raise exception 'The daily AI limit for this workspace is reached. It resets at midnight UTC, or an owner can raise it.' using errcode = 'P0001', hint = 'daily_cap';
  end if;
  insert into public.ai_runs (workspace_id, feature, target, provider, model, credits, own_key, created_by)
  values (ws, feature_in, target_in, provider_in, model_in, cost, coalesce(own_key_in, false), (select auth.uid()))
  returning id into run;
  if not coalesce(own_key_in, false) then
    perform public.charge_credits(ws, cost, 'AI: ' || feature_in, 'ai_run:' || run::text);
  end if;
  return run;
end;
$$;

-- Finishes a run. A failed run gives its credits back.
create function public.finish_ai_run(run uuid, ok boolean, input_tokens_in integer, output_tokens_in integer, output_in jsonb, error_in text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r public.ai_runs;
begin
  select * into r from public.ai_runs where id = run for update;
  if r.id is null or not public.can_edit_workspace(r.workspace_id) then
    raise exception 'AI run not found.' using errcode = 'P0002';
  end if;
  if r.status <> 'running' then
    raise exception 'This AI run has already finished.' using errcode = '22023';
  end if;
  update public.ai_runs set
    status = case when ok then 'succeeded' else 'failed' end,
    input_tokens = greatest(coalesce(input_tokens_in, 0), 0),
    output_tokens = greatest(coalesce(output_tokens_in, 0), 0),
    output = case when ok then output_in else null end,
    error = case when ok then null else left(coalesce(error_in, 'failed'), 500) end,
    finished_at = now()
  where id = run;
  if not ok and not r.own_key and r.credits > 0 then
    insert into public.credit_ledger (workspace_id, delta, reason, reference)
    values (r.workspace_id, r.credits, 'AI refund: ' || r.feature, 'ai_refund:' || r.id::text)
    on conflict (workspace_id, reference) do nothing;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Settings: daily cap and own key (owners only)
-- ---------------------------------------------------------------------------

create function public.set_ai_daily_cap(ws uuid, cap integer)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_workspace_owner(ws) then
    raise exception 'Only owners can change AI settings.' using errcode = '42501';
  end if;
  if cap is not null and (cap < 0 or cap > 100000) then
    raise exception 'The daily limit must be between 0 and 100000 credits.' using errcode = '22023';
  end if;
  insert into public.workspace_ai_settings (workspace_id, daily_credit_cap, updated_by, updated_at)
  values (ws, cap, (select auth.uid()), now())
  on conflict (workspace_id) do update set daily_credit_cap = excluded.daily_credit_cap, updated_by = excluded.updated_by, updated_at = now();
  perform public.write_audit(ws, 'ai.cap_set', 'workspace', ws::text, jsonb_build_object('daily_credit_cap', cap));
end;
$$;

-- Saves the workspace's own AI key (already sealed by the app). A workspace has
-- at most one: saving replaces any other provider's key.
create function public.save_ai_key(ws uuid, provider_in text, label text, secret text, last4 text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  cid uuid;
begin
  if not public.is_workspace_owner(ws) then
    raise exception 'Only owners can add an AI key.' using errcode = '42501';
  end if;
  if provider_in not in ('ai_anthropic', 'ai_openai') then
    raise exception 'Unsupported AI provider.' using errcode = '22023';
  end if;
  if secret is null or char_length(secret) < 10 or last4 is null or char_length(last4) > 4 then
    raise exception 'Invalid key.' using errcode = '22023';
  end if;
  delete from public.connections where workspace_id = ws and provider in ('ai_anthropic', 'ai_openai') and provider <> provider_in;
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

create function public.remove_ai_key(ws uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_workspace_owner(ws) then
    raise exception 'Only owners can remove the AI key.' using errcode = '42501';
  end if;
  delete from public.connections where workspace_id = ws and provider in ('ai_anthropic', 'ai_openai');
  perform public.write_audit(ws, 'ai.key_removed', 'workspace', ws::text, '{}');
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.workspace_ai_settings, public.ai_runs from anon, authenticated;
grant all on public.workspace_ai_settings, public.ai_runs to service_role;
grant select on public.workspace_ai_settings, public.ai_runs to authenticated;

revoke all on function
  public.charge_credits(uuid, integer, text, text),
  public.ai_feature_cost(text),
  public.ai_daily_cap(uuid),
  public.ai_used_today(uuid),
  public.start_ai_run(uuid, text, text, text, text, boolean),
  public.finish_ai_run(uuid, boolean, integer, integer, jsonb, text),
  public.set_ai_daily_cap(uuid, integer),
  public.save_ai_key(uuid, text, text, text, text),
  public.remove_ai_key(uuid)
from public, anon;
grant execute on function
  public.charge_credits(uuid, integer, text, text),
  public.ai_feature_cost(text),
  public.ai_daily_cap(uuid),
  public.ai_used_today(uuid),
  public.start_ai_run(uuid, text, text, text, text, boolean),
  public.finish_ai_run(uuid, boolean, integer, integer, jsonb, text),
  public.set_ai_daily_cap(uuid, integer),
  public.save_ai_key(uuid, text, text, text, text),
  public.remove_ai_key(uuid)
to authenticated, service_role;
