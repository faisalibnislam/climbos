-- Billing through Polar (polar.sh, the merchant of record).
--
-- Polar sends webhooks to /api/webhooks/polar. The route verifies the
-- signature and calls the service-role functions below; nothing else writes
-- these tables. Members read their own workspace's billing.
--
--   billing_customers  workspace <-> Polar customer
--   subscriptions      one row per Polar subscription, last state seen
--   billing_events     every webhook delivery, once (by webhook id)
--
--   apply_subscription()     upserts a subscription, sets workspaces.plan and
--                            grants the period's plan credits when active
--   grant_plan_credits()     adds the plan's monthly credits once per period
--   add_topup_credits()      adds a paid top-up pack once per order
--   refresh_plan_credits()   daily cron: grants credits for any period that
--                            has started without a webhook (and for plans set
--                            by staff without a subscription)
--
-- Spending credits is not here: charge_credits() belongs to the AI layer.
-- Plan credits roll over (the ledger is append-only and nothing expires yet).

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.billing_customers (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  polar_customer_id text not null unique check (char_length(polar_customer_id) between 1 and 100),
  email text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.subscriptions (
  id text primary key check (char_length(id) between 1 and 100),          -- Polar subscription id
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  polar_customer_id text,
  product_id text,
  plan text not null check (plan in ('starter', 'growth', 'pro', 'agency')),
  status text not null check (status in (
    'incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid'
  )),
  recurring_interval text,
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  cancel_at timestamptz,          -- when a cancelled subscription stops (Polar's ends_at)
  canceled_at timestamptz,
  ended_at timestamptz,
  polar_modified_at timestamptz,  -- orders out-of-order deliveries
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index subscriptions_workspace_idx on public.subscriptions (workspace_id, current_period_start desc);

create table public.billing_events (
  id text primary key check (char_length(id) between 1 and 200),          -- webhook-id header
  type text not null,
  workspace_id uuid references public.workspaces (id) on delete set null,
  payload jsonb not null default '{}',   -- a trimmed summary, never card or address details
  received_at timestamptz not null default now(),
  processed_at timestamptz
);
create index billing_events_workspace_idx on public.billing_events (workspace_id, received_at desc);

alter table public.billing_customers enable row level security;
alter table public.subscriptions enable row level security;
alter table public.billing_events enable row level security;

create policy billing_customers_select on public.billing_customers for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy subscriptions_select on public.subscriptions for select to authenticated
  using (public.is_workspace_member(workspace_id));
-- billing_events: no policies; service role only.

-- Placeholder allowances, the same numbers as apps/web/src/lib/plans.ts.
-- Only replaces the untouched default, so a value staff already set stays.
update public.platform_settings
set value = '{"free": 0, "starter": 1000, "growth": 3000, "pro": 10000, "agency": 30000}'::jsonb, updated_at = now()
where key = 'monthly_credits'
  and value = '{"free": 0, "starter": 0, "growth": 0, "pro": 0, "agency": 0}'::jsonb;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create function public.plan_monthly_credits(plan_in text)
returns integer
language sql stable security definer set search_path = ''
as $$
  select greatest(coalesce((
    select (s.value ->> plan_in)::integer from public.platform_settings s where s.key = 'monthly_credits'
  ), 0), 0)
$$;

-- The start of the current monthly credit period of a subscription that
-- began its billing period at period_start (yearly plans get credits monthly).
create function public.plan_period_key(period_start timestamptz, at_time timestamptz default now())
returns text
language plpgsql stable set search_path = ''
as $$
declare
  months integer;
begin
  if period_start is null then
    return to_char(at_time at time zone 'utc', 'YYYY-MM');
  end if;
  months := greatest(0, (extract(year from age(at_time, period_start)) * 12
                        + extract(month from age(at_time, period_start)))::integer);
  return to_char((period_start + make_interval(months => months)) at time zone 'utc', 'YYYY-MM-DD');
end;
$$;

-- The plan a workspace should be on: its newest live subscription, else free
-- (or the plan staff set, while plan_free_until hasn't passed).
create function public.sync_workspace_plan(ws uuid)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  live_plan text;
  w record;
begin
  select id, plan, plan_free_until into w from public.workspaces where id = ws for update;
  if not found then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  select s.plan into live_plan from public.subscriptions s
  where s.workspace_id = ws and s.status in ('active', 'trialing', 'past_due') and s.ended_at is null
  order by s.current_period_start desc nulls last, s.updated_at desc
  limit 1;
  if live_plan is null then
    live_plan := case when w.plan_free_until is not null and w.plan_free_until > now() then w.plan else 'free' end;
  end if;
  if live_plan is distinct from w.plan then
    update public.workspaces set plan = live_plan where id = ws;
    perform public.write_audit(ws, 'billing.plan_changed', 'workspace', ws::text,
      jsonb_build_object('from', w.plan, 'to', live_plan));
  end if;
  return live_plan;
end;
$$;

-- ---------------------------------------------------------------------------
-- Service-role functions
-- ---------------------------------------------------------------------------

-- Records a webhook delivery. Returns false when it was already processed
-- (a retry), true when it should be handled now.
create function public.record_billing_event(evt_id text, evt_type text, ws uuid default null, evt_payload jsonb default '{}')
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  done timestamptz;
begin
  if evt_id is null or char_length(evt_id) = 0 then
    raise exception 'Missing event id.' using errcode = '22023';
  end if;
  insert into public.billing_events (id, type, workspace_id, payload)
  values (evt_id, evt_type, case when exists (select 1 from public.workspaces where id = ws) then ws end,
          coalesce(evt_payload, '{}'))
  on conflict (id) do nothing;
  select processed_at into done from public.billing_events where id = evt_id;
  return done is null;
end;
$$;

create function public.finish_billing_event(evt_id text)
returns void
language sql security definer set search_path = ''
as $$
  update public.billing_events set processed_at = coalesce(processed_at, now()) where id = evt_id
$$;

create function public.link_billing_customer(ws uuid, customer_id text, customer_email text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if customer_id is null or char_length(customer_id) = 0 then return; end if;
  insert into public.billing_customers (workspace_id, polar_customer_id, email)
  values (ws, customer_id, customer_email)
  on conflict (workspace_id) do update
    set polar_customer_id = excluded.polar_customer_id,
        email = coalesce(excluded.email, public.billing_customers.email),
        updated_at = now();
exception when unique_violation then
  -- The Polar customer is already linked to another workspace (Polar can reuse
  -- a customer by email). Keep the first link; the webhook still applies.
  null;
end;
$$;

-- Adds the workspace's plan credits for one period, once. Upgrading within a
-- period adds the difference. Returns the credits added (0 when already done).
create function public.grant_plan_credits(ws uuid, period text)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  ws_plan text;
  allowance integer;
  already bigint;
  add_now integer;
begin
  if period is null or period !~ '^[0-9]{4}-[0-9]{2}(-[0-9]{2})?$' then
    raise exception 'Period must look like 2026-11 or 2026-11-29.' using errcode = '22023';
  end if;
  select plan into ws_plan from public.workspaces where id = ws and suspended_at is null for update;
  if ws_plan is null then return 0; end if;
  allowance := public.plan_monthly_credits(ws_plan);
  select coalesce(sum(delta), 0) into already from public.credit_ledger
  where workspace_id = ws and reason = 'plan.monthly' and reference like 'plan:' || period || ':%';
  add_now := allowance - already;
  if add_now <= 0 then return 0; end if;
  insert into public.credit_ledger (workspace_id, delta, reason, reference)
  values (ws, add_now, 'plan.monthly', 'plan:' || period || ':' || ws_plan)
  on conflict (workspace_id, reference) do nothing;
  return case when found then add_now else 0 end;
end;
$$;

-- Saves a subscription's latest state, moves the workspace to the right plan
-- and grants the current period's credits when the subscription is active.
-- Older deliveries (polar_modified_at earlier than stored) don't overwrite.
create function public.apply_subscription(
  ws uuid,
  sub_id text,
  plan_in text,
  status_in text,
  customer_id text default null,
  product_id_in text default null,
  interval_in text default null,
  period_start timestamptz default null,
  period_end timestamptz default null,
  cancel_at_period_end_in boolean default false,
  cancel_at_in timestamptz default null,
  canceled_at_in timestamptz default null,
  ended_at_in timestamptz default null,
  modified_at_in timestamptz default null
)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  existing record;
  new_plan text;
begin
  perform 1 from public.workspaces where id = ws;
  if not found then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  select workspace_id, polar_modified_at into existing from public.subscriptions where id = sub_id for update;
  if found and existing.workspace_id <> ws then
    raise exception 'That subscription belongs to another workspace.' using errcode = '42501';
  end if;
  if not found or existing.polar_modified_at is null or modified_at_in is null
     or modified_at_in >= existing.polar_modified_at then
    insert into public.subscriptions as s (
      id, workspace_id, polar_customer_id, product_id, plan, status, recurring_interval,
      current_period_start, current_period_end, cancel_at_period_end, cancel_at, canceled_at, ended_at,
      polar_modified_at
    ) values (
      sub_id, ws, customer_id, product_id_in, plan_in, status_in, interval_in,
      period_start, period_end, coalesce(cancel_at_period_end_in, false), cancel_at_in, canceled_at_in, ended_at_in,
      modified_at_in
    )
    on conflict (id) do update set
      polar_customer_id = coalesce(excluded.polar_customer_id, s.polar_customer_id),
      product_id = excluded.product_id, plan = excluded.plan, status = excluded.status,
      recurring_interval = excluded.recurring_interval,
      current_period_start = excluded.current_period_start, current_period_end = excluded.current_period_end,
      cancel_at_period_end = excluded.cancel_at_period_end, cancel_at = excluded.cancel_at,
      canceled_at = excluded.canceled_at, ended_at = excluded.ended_at,
      polar_modified_at = excluded.polar_modified_at, updated_at = now();
  end if;
  perform public.link_billing_customer(ws, customer_id);
  new_plan := public.sync_workspace_plan(ws);
  if status_in = 'active' and ended_at_in is null and new_plan = plan_in then
    perform public.grant_plan_credits(ws, public.plan_period_key(period_start));
  end if;
  return new_plan;
end;
$$;

-- Adds a paid top-up pack's credits once per Polar order. Returns the credits
-- added (0 when the order was already counted).
create function public.add_topup_credits(ws uuid, order_id text, credits integer)
returns integer
language plpgsql security definer set search_path = ''
as $$
begin
  if order_id is null or char_length(order_id) = 0 then
    raise exception 'Missing order id.' using errcode = '22023';
  end if;
  if credits is null or credits <= 0 or credits > 10000000 then
    raise exception 'Top-up credits must be a positive whole number.' using errcode = '22023';
  end if;
  perform 1 from public.workspaces where id = ws;
  if not found then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  insert into public.credit_ledger (workspace_id, delta, reason, reference)
  values (ws, credits, 'topup', 'topup:' || order_id)
  on conflict (workspace_id, reference) do nothing;
  if not found then return 0; end if;
  perform public.write_audit(ws, 'billing.topup', 'order', order_id, jsonb_build_object('credits', credits));
  return credits;
end;
$$;

-- Daily from the worker. Grants each workspace's credits for the period it is
-- in, if no webhook did already. Workspaces on an active subscription use its
-- billing period; workspaces with no live subscription (free, or a plan staff
-- set) use the calendar month. Returns how many workspaces got credits.
create function public.refresh_plan_credits()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  sub record;
  n integer := 0;
begin
  for w in
    select ws.id, ws.plan, ws.plan_free_until from public.workspaces ws
    where ws.suspended_at is null and public.plan_monthly_credits(ws.plan) > 0
  loop
    select s.status, s.current_period_start into sub from public.subscriptions s
    where s.workspace_id = w.id and s.plan = w.plan and s.ended_at is null
      and s.status not in ('canceled', 'incomplete_expired')
    order by s.current_period_start desc nulls last
    limit 1;
    if found then
      if sub.status = 'active' and public.grant_plan_credits(w.id, public.plan_period_key(sub.current_period_start)) > 0 then
        n := n + 1;
      end if;
    elsif w.plan = 'free' or w.plan_free_until is null or w.plan_free_until > now() then
      if public.grant_plan_credits(w.id, public.plan_period_key(null)) > 0 then
        n := n + 1;
      end if;
    end if;
  end loop;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.billing_customers, public.subscriptions, public.billing_events from anon, authenticated;
grant all on public.billing_customers, public.subscriptions, public.billing_events to service_role;
grant select on public.billing_customers, public.subscriptions to authenticated;

revoke all on function
  public.plan_monthly_credits(text),
  public.plan_period_key(timestamptz, timestamptz),
  public.sync_workspace_plan(uuid),
  public.record_billing_event(text, text, uuid, jsonb),
  public.finish_billing_event(text),
  public.link_billing_customer(uuid, text, text),
  public.grant_plan_credits(uuid, text),
  public.apply_subscription(uuid, text, text, text, text, text, text, timestamptz, timestamptz, boolean,
    timestamptz, timestamptz, timestamptz, timestamptz),
  public.add_topup_credits(uuid, text, integer),
  public.refresh_plan_credits()
from public, anon, authenticated;

grant execute on function
  public.plan_monthly_credits(text),
  public.plan_period_key(timestamptz, timestamptz),
  public.sync_workspace_plan(uuid),
  public.record_billing_event(text, text, uuid, jsonb),
  public.finish_billing_event(text),
  public.link_billing_customer(uuid, text, text),
  public.grant_plan_credits(uuid, text),
  public.apply_subscription(uuid, text, text, text, text, text, text, timestamptz, timestamptz, boolean,
    timestamptz, timestamptz, timestamptz, timestamptz),
  public.add_topup_credits(uuid, text, integer),
  public.refresh_plan_credits()
to service_role;
