-- Slice 8, "Ads": Meta and Google campaigns with owner-approved spend.
--
-- * ad_accounts: a workspace's Meta or Google ad account (optionally linked
--   to a connections row that holds the sealed tokens), with its currency.
-- * ad_spend_caps: one monthly hard cap per workspace. Owners set it; editors
--   may only lower it. Nothing can go live without one.
-- * ad_campaign_drafts: objective, audience, creatives, daily budget,
--   lifetime cap, start and end. Status: draft -> pending (waiting for
--   approval) -> approved -> live <-> paused -> ended.
--
-- Spend rules, enforced here whatever the app does:
-- * request_ad_campaign_launch() pins a hash of the budget, cap, currency,
--   dates, creatives, audience, landing page and account in an approval of
--   kind 'ads.launch'. Only the workspace OWNER can approve ad spend.
-- * Any change to those while the request waits expires it; a change after
--   approval (before launch) puts the campaign back to draft.
-- * A trigger refuses status 'approved' or 'live' unless the governing
--   approval is approved and its hash matches the campaign as it is now
--   (budgets may be at or below the approved amounts, never above).
-- * Once launched, the campaign is frozen: only lowering the budget or cap
--   is allowed directly. Raising either needs a new approval of kind
--   'ads.budget' (request_ad_budget_change()).
-- * Only the worker (service role) records platform ids, marks campaigns
--   live, paused or ended, and records spend (ads_record_* functions).
-- * Pausing never needs an approval: request_ad_pause() asks the worker to
--   pause on the platform straight away.
-- climbOS never pays for ads: spend goes on the customer's own ad account.

create type public.ad_platform as enum ('meta', 'google');
create type public.ad_campaign_status as enum ('draft', 'pending', 'approved', 'live', 'paused', 'ended');

-- Keep in step with AD_CURRENCIES in @climbos/ads (all have 2 decimal places).
create function public.ad_currency_ok(c text)
returns boolean
language sql immutable set search_path = ''
as $$
  select c in ('USD', 'GBP', 'EUR', 'CAD', 'AUD', 'NZD')
$$;

create table public.ad_accounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  platform public.ad_platform not null,
  -- The connection holding this account's tokens (provider meta_ads or google_ads).
  connection_id uuid references public.connections (id) on delete set null,
  -- Meta: the number after act_. Google: the 10-digit customer id without dashes.
  external_account_id text not null check (external_account_id ~ '^[0-9]{5,20}$'),
  name text not null check (char_length(name) between 1 and 120),
  currency text not null check (public.ad_currency_ok(currency)),
  time_zone text not null default 'UTC' check (char_length(time_zone) <= 60),
  -- Meta: page_id, instagram_user_id, pixel_id. Google: login_customer_id.
  settings jsonb not null default '{}' check (jsonb_typeof(settings) = 'object' and octet_length(settings::text) <= 4096),
  status text not null default 'active' check (status in ('active', 'disabled')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, platform, external_account_id),
  check (platform <> 'google' or external_account_id ~ '^[0-9]{10}$')
);
create index ad_accounts_workspace_idx on public.ad_accounts (workspace_id);

create table public.ad_spend_caps (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  monthly_cap_minor bigint not null check (monthly_cap_minor > 0 and monthly_cap_minor <= 2000000000),
  currency text not null check (public.ad_currency_ok(currency)),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);

create table public.ad_campaign_drafts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  ad_account_id uuid not null references public.ad_accounts (id) on delete restrict,
  name text not null check (char_length(name) between 1 and 120),
  objective text not null default 'traffic' check (objective in ('traffic', 'leads', 'sales', 'awareness')),
  -- {countries: ["GB"], ageMin, ageMax, genders, interests, keywords}; see Audience in @climbos/ads.
  audience jsonb not null default '{"countries": []}'
    check (jsonb_typeof(audience) = 'object' and octet_length(audience::text) <= 16384),
  -- [{headlines, descriptions, primaryTexts, paths, imageUrl, imageHash, callToAction}]; see Creative.
  creatives jsonb not null default '[]'
    check (jsonb_typeof(creatives) = 'array' and jsonb_array_length(creatives) <= 10 and octet_length(creatives::text) <= 65536),
  landing_url text check (landing_url ~ '^https://\S+$' and char_length(landing_url) <= 2000),
  -- UTM query string added to the landing page, without "?".
  url_tags text check (char_length(url_tags) <= 500),
  -- Whole minor units (cents, pence) of currency, which must be the ad account's.
  currency text not null check (public.ad_currency_ok(currency)),
  daily_budget_minor bigint not null check (daily_budget_minor > 0 and daily_budget_minor <= 2000000000),
  lifetime_cap_minor bigint not null check (lifetime_cap_minor > 0 and lifetime_cap_minor <= 2000000000),
  start_at timestamptz not null,
  end_at timestamptz not null,
  status public.ad_campaign_status not null default 'draft',
  -- The approval that governs spend now ('ads.launch', or a later 'ads.budget').
  approval_id uuid references public.approvals (id) on delete set null,
  -- A waiting request to raise the budget.
  budget_approval_id uuid references public.approvals (id) on delete set null,
  -- Set by the platform (worker only).
  platform_campaign_id text check (char_length(platform_campaign_id) <= 200),
  platform_ids jsonb not null default '{}' check (jsonb_typeof(platform_ids) = 'object'),
  -- The daily budget the platform has now; differs from daily_budget_minor until the worker pushes a change.
  platform_budget_minor bigint,
  spent_minor bigint not null default 0 check (spent_minor >= 0),
  spend_synced_at timestamptz,
  pause_requested_at timestamptz,
  resume_requested_at timestamptz,
  launched_at timestamptz,
  paused_at timestamptz,
  pause_reason text check (char_length(pause_reason) <= 500),
  ended_at timestamptz,
  last_error text check (char_length(last_error) <= 1000),
  -- What a dry run (no platform credentials) would have sent.
  last_dry_run jsonb,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (daily_budget_minor <= lifetime_cap_minor),
  check (end_at > start_at)
);
create index ad_campaign_drafts_workspace_idx on public.ad_campaign_drafts (workspace_id, created_at desc);
create index ad_campaign_drafts_status_idx on public.ad_campaign_drafts (status) where status in ('approved', 'live', 'paused');

alter table public.ad_accounts enable row level security;
alter table public.ad_spend_caps enable row level security;
alter table public.ad_campaign_drafts enable row level security;

create policy ad_accounts_select on public.ad_accounts for select to authenticated using (public.is_workspace_member(workspace_id));
create policy ad_accounts_insert on public.ad_accounts for insert to authenticated with check (public.can_edit_workspace(workspace_id));
create policy ad_accounts_update on public.ad_accounts for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy ad_accounts_delete on public.ad_accounts for delete to authenticated using (public.can_edit_workspace(workspace_id));

create policy ad_spend_caps_select on public.ad_spend_caps for select to authenticated using (public.is_workspace_member(workspace_id));

create policy ad_campaigns_select on public.ad_campaign_drafts for select to authenticated using (public.is_workspace_member(workspace_id));
create policy ad_campaigns_insert on public.ad_campaign_drafts for insert to authenticated with check (public.can_edit_workspace(workspace_id));
create policy ad_campaigns_update on public.ad_campaign_drafts for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy ad_campaigns_delete on public.ad_campaign_drafts for delete to authenticated using (public.can_edit_workspace(workspace_id));

-- ---------------------------------------------------------------------------
-- Hashes and approval matching
-- ---------------------------------------------------------------------------

-- A fingerprint of exactly what an owner approves, with the budget and cap
-- given separately (so "the same campaign at the approved budget" can be checked).
create function public.ad_campaign_hash_at(d public.ad_campaign_drafts, daily bigint, cap bigint)
returns text
language sql immutable set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'account', d.ad_account_id,
    'objective', d.objective,
    'audience', d.audience,
    'creatives', d.creatives,
    'landing_url', d.landing_url,
    'url_tags', d.url_tags,
    'currency', d.currency,
    'daily_budget_minor', daily,
    'lifetime_cap_minor', cap,
    'start', extract(epoch from d.start_at),
    'end', extract(epoch from d.end_at)
  )::text, 'UTF8')), 'hex')
$$;

create function public.ad_campaign_hash(d public.ad_campaign_drafts)
returns text
language sql immutable set search_path = ''
as $$
  select public.ad_campaign_hash_at(d, d.daily_budget_minor, d.lifetime_cap_minor)
$$;

-- True when the campaign's governing approval is approved and covers it as it
-- is now: same everything, budget and cap at or below the approved amounts.
create function public.ad_approval_matches(d public.ad_campaign_drafts)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.approvals a
    where a.id = d.approval_id
      and a.workspace_id = d.workspace_id
      and a.kind in ('ads.launch', 'ads.budget')
      and a.status = 'approved'
      and (a.payload ->> 'campaign_id') = d.id::text
      and d.daily_budget_minor <= (a.payload ->> 'daily_budget_minor')::bigint
      and d.lifetime_cap_minor <= (a.payload ->> 'lifetime_cap_minor')::bigint
      and a.payload_hash = public.ad_campaign_hash_at(d, (a.payload ->> 'daily_budget_minor')::bigint, (a.payload ->> 'lifetime_cap_minor')::bigint)
  )
$$;

create function public.expire_ad_request(appr uuid, why text)
returns void
language sql security definer set search_path = ''
as $$
  update public.approvals set status = 'expired', decided_at = now(),
    decision_note = coalesce(decision_note, why)
  where id = appr and status = 'pending' and kind in ('ads.launch', 'ads.budget')
$$;

-- Hands a job to Graphile Worker when its schema exists (dynamic SQL so tests run without it).
create function public.enqueue_ads_job(task text, campaign uuid, ws uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if task not in ('ads_launch', 'ads_guard') then
    raise exception 'Unknown ads task.' using errcode = '22023';
  end if;
  if exists (select 1 from pg_catalog.pg_namespace where nspname = 'graphile_worker') then
    execute 'select graphile_worker.add_job(identifier => $1, payload => $2, max_attempts => 5, job_key => $3)'
      using task, json_build_object('campaign_id', campaign, 'workspace_id', ws), task || ':' || campaign::text;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Ad account integrity
-- ---------------------------------------------------------------------------

create function public.ad_accounts_links()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.workspace_id <> old.workspace_id or new.platform <> old.platform
       or new.external_account_id <> old.external_account_id or new.currency <> old.currency then
      raise exception 'An ad account''s platform, id and currency can''t change. Add it again instead.' using errcode = '23514';
    end if;
    new.updated_at := now();
  end if;
  if new.connection_id is not null and not exists (
    select 1 from public.connections c
    where c.id = new.connection_id and c.workspace_id = new.workspace_id
      and c.provider = case new.platform when 'meta' then 'meta_ads' else 'google_ads' end
  ) then
    raise exception 'That connection belongs to another workspace or platform.' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger ad_accounts_a_links before insert or update on public.ad_accounts
  for each row execute function public.ad_accounts_links();

-- ---------------------------------------------------------------------------
-- Campaign triggers (before triggers run in name order: a, b, c, d)
-- ---------------------------------------------------------------------------

-- The account is in this workspace and its currency is the campaign's.
create function public.ad_campaigns_links()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  acc public.ad_accounts;
begin
  if tg_op = 'UPDATE' and new.workspace_id <> old.workspace_id then
    raise exception 'Campaigns can''t move between workspaces.' using errcode = '23514';
  end if;
  select * into acc from public.ad_accounts where id = new.ad_account_id;
  if acc.id is null or acc.workspace_id <> new.workspace_id then
    raise exception 'That ad account belongs to another workspace.' using errcode = '23514';
  end if;
  if new.currency <> acc.currency then
    raise exception 'This ad account bills in %, not %.', acc.currency, new.currency using errcode = '23514';
  end if;
  if jsonb_typeof(new.audience -> 'countries') is distinct from 'array' then
    raise exception 'The audience needs a list of countries.' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' then new.updated_at := now(); end if;
  return new;
end;
$$;
create trigger ad_campaigns_a_links before insert or update on public.ad_campaign_drafts
  for each row execute function public.ad_campaigns_links();

-- Changing what was (or is waiting to be) approved before launch: a waiting
-- request expires and the campaign goes back to draft.
create function public.ad_campaigns_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if public.ad_campaign_hash(new) is distinct from public.ad_campaign_hash(old)
     and old.status in ('pending', 'approved') and new.status = old.status then
    if old.status = 'pending' and old.approval_id is not null then
      perform public.expire_ad_request(old.approval_id, 'The campaign changed after the request.');
    end if;
    new.status := 'draft';
  end if;
  return new;
end;
$$;
create trigger ad_campaigns_b_changed before update on public.ad_campaign_drafts
  for each row execute function public.ad_campaigns_changed();

-- What people (authenticated, anon) may do directly. Not security definer on
-- purpose: current_user is the caller here, and the approval and worker
-- functions run as the function owner.
create function public.ad_campaigns_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  by_person boolean := current_user in ('authenticated', 'anon');
begin
  if not by_person then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'New campaigns start as drafts. Ask for approval to launch.' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.status is distinct from old.status
     and not (new.status = 'draft' and old.status in ('draft', 'pending', 'approved')) then
    raise exception 'Campaigns go live only through an approval, and the worker pauses them. Use the buttons instead.' using errcode = '42501';
  end if;
  if old.status in ('live', 'paused', 'ended') then
    if public.ad_campaign_hash_at(new, 0, 0) is distinct from public.ad_campaign_hash_at(old, 0, 0) then
      raise exception 'A launched campaign can''t be changed. Pause it and make a copy instead.' using errcode = '42501';
    end if;
    if old.status = 'ended' and (new.daily_budget_minor <> old.daily_budget_minor or new.lifetime_cap_minor <> old.lifetime_cap_minor) then
      raise exception 'This campaign has ended.' using errcode = '42501';
    end if;
    if new.daily_budget_minor > old.daily_budget_minor or new.lifetime_cap_minor > old.lifetime_cap_minor then
      raise exception 'Raising the budget or cap needs a new approval. Ask to raise it instead.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
create trigger ad_campaigns_c_guard before insert or update on public.ad_campaign_drafts
  for each row execute function public.ad_campaigns_guard();

-- Nothing is approved or live without a matching approval, for anyone,
-- including the worker. Going live also needs the end in the future, spend
-- under the cap and a monthly cap in the same currency.
create function public.ad_campaigns_live_check()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  cap public.ad_spend_caps;
begin
  if new.status in ('approved', 'live') and not public.ad_approval_matches(new) then
    raise exception 'This campaign has no approval that matches its budget, cap, dates, creatives and audience.' using errcode = '42501';
  end if;
  if new.status = 'live' and (tg_op = 'INSERT' or old.status <> 'live') then
    if new.end_at <= now() then
      raise exception 'The campaign''s end date has passed.' using errcode = '42501';
    end if;
    if new.spent_minor >= new.lifetime_cap_minor then
      raise exception 'The campaign has reached its approved cap.' using errcode = '42501';
    end if;
    select * into cap from public.ad_spend_caps where workspace_id = new.workspace_id;
    if cap.workspace_id is null or cap.currency <> new.currency then
      raise exception 'The workspace needs a monthly ad cap in % first.', new.currency using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
create trigger ad_campaigns_d_live_check before insert or update on public.ad_campaign_drafts
  for each row execute function public.ad_campaigns_live_check();

create function public.ad_campaigns_before_delete()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.status in ('approved', 'live', 'paused') then
    raise exception 'Launched campaigns can''t be deleted. Pause it; it stays in the list for its results.' using errcode = '42501';
  end if;
  return old;
end;
$$;
create trigger ad_campaigns_before_delete before delete on public.ad_campaign_drafts
  for each row execute function public.ad_campaigns_before_delete();

create function public.ad_campaigns_deleted()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.approval_id is not null then
    perform public.expire_ad_request(old.approval_id, 'The campaign was deleted.');
  end if;
  if old.budget_approval_id is not null then
    perform public.expire_ad_request(old.budget_approval_id, 'The campaign was deleted.');
  end if;
  return old;
end;
$$;
create trigger ad_campaigns_deleted after delete on public.ad_campaign_drafts
  for each row execute function public.ad_campaigns_deleted();

-- ---------------------------------------------------------------------------
-- Monthly cap
-- ---------------------------------------------------------------------------

-- Owners set or change the cap; editors may only lower it.
create function public.set_ad_spend_cap(ws uuid, cap_minor bigint, currency_in text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  cur public.ad_spend_caps;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can change the ad cap.' using errcode = '42501';
  end if;
  if cap_minor is null or cap_minor <= 0 or cap_minor > 2000000000 then
    raise exception 'Enter a monthly cap above zero.' using errcode = '22023';
  end if;
  if not public.ad_currency_ok(currency_in) then
    raise exception 'climbOS can''t run ads in that currency yet.' using errcode = '22023';
  end if;
  select * into cur from public.ad_spend_caps where workspace_id = ws for update;
  if not public.is_workspace_owner(ws)
     and (cur.workspace_id is null or currency_in <> cur.currency or cap_minor > cur.monthly_cap_minor) then
    raise exception 'Only the workspace owner can set or raise the monthly ad cap.' using errcode = '42501';
  end if;
  if cur.workspace_id is not null and currency_in <> cur.currency and exists (
    select 1 from public.ad_campaign_drafts d where d.workspace_id = ws and d.status in ('pending', 'approved', 'live', 'paused')
  ) then
    raise exception 'Pause or end your campaigns before changing the cap''s currency.' using errcode = 'P0001';
  end if;
  insert into public.ad_spend_caps (workspace_id, monthly_cap_minor, currency, updated_by, updated_at)
  values (ws, cap_minor, currency_in, (select auth.uid()), now())
  on conflict (workspace_id) do update set monthly_cap_minor = excluded.monthly_cap_minor,
    currency = excluded.currency, updated_by = excluded.updated_by, updated_at = now();
  perform public.write_audit(ws, 'ads.cap_set', 'workspace', ws::text,
    jsonb_build_object('monthly_cap_minor', cap_minor, 'currency', currency_in, 'previous', cur.monthly_cap_minor));
end;
$$;

-- ---------------------------------------------------------------------------
-- Approvals
-- ---------------------------------------------------------------------------

-- Checks shared by launch and budget requests. Raises with a message for people.
create function public.ad_request_checks(d public.ad_campaign_drafts, daily bigint, cap bigint)
returns void
language plpgsql stable security definer set search_path = ''
as $$
declare
  acc public.ad_accounts;
  mcap public.ad_spend_caps;
begin
  select * into acc from public.ad_accounts where id = d.ad_account_id;
  if acc.status <> 'active' then
    raise exception 'That ad account is switched off.' using errcode = 'P0001';
  end if;
  if acc.currency <> d.currency then
    raise exception 'This ad account bills in %, not %.', acc.currency, d.currency using errcode = 'P0001';
  end if;
  select * into mcap from public.ad_spend_caps where workspace_id = d.workspace_id;
  if mcap.workspace_id is null then
    raise exception 'Set a monthly ad spend cap for the workspace first.' using errcode = 'P0001';
  end if;
  if mcap.currency <> d.currency then
    raise exception 'Your monthly ad cap is in %; this campaign is in %.', mcap.currency, d.currency using errcode = 'P0001';
  end if;
  if daily is null or cap is null or daily <= 0 or cap <= 0 or daily > cap then
    raise exception 'The total cap must be at least the daily budget.' using errcode = 'P0001';
  end if;
  if daily > mcap.monthly_cap_minor then
    raise exception 'The daily budget is more than the monthly cap.' using errcode = 'P0001';
  end if;
  if d.end_at <= now() then
    raise exception 'Pick an end date in the future.' using errcode = 'P0001';
  end if;
end;
$$;

create function public.ad_money(minor bigint, cur text)
returns text
language sql immutable set search_path = ''
as $$
  select cur || ' ' || to_char(minor / 100.0, 'FM999,999,990.00')
$$;

create function public.request_ad_campaign_launch(campaign uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  d public.ad_campaign_drafts;
  acc public.ad_accounts;
  appr uuid;
  h text;
begin
  select * into d from public.ad_campaign_drafts where id = campaign for update;
  if d.id is null or not public.is_workspace_member(d.workspace_id) then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(d.workspace_id) then
    raise exception 'Only owners and editors can ask to launch a campaign.' using errcode = '42501';
  end if;
  if d.status <> 'draft' then
    raise exception 'Only drafts can be sent for approval.' using errcode = 'P0001';
  end if;
  if jsonb_array_length(d.creatives) = 0 then
    raise exception 'Add at least one ad first.' using errcode = 'P0001';
  end if;
  if jsonb_array_length(d.audience -> 'countries') = 0 then
    raise exception 'Pick at least one country first.' using errcode = 'P0001';
  end if;
  if d.landing_url is null then
    raise exception 'Add the landing page first.' using errcode = 'P0001';
  end if;
  perform public.ad_request_checks(d, d.daily_budget_minor, d.lifetime_cap_minor);
  select * into acc from public.ad_accounts where id = d.ad_account_id;

  if d.approval_id is not null then
    perform public.expire_ad_request(d.approval_id, 'Replaced by a newer request.');
  end if;
  h := public.ad_campaign_hash(d);
  insert into public.approvals (workspace_id, kind, title, summary, payload, payload_hash, estimated_cost_cents, requested_by)
  values (d.workspace_id, 'ads.launch', 'Launch ad campaign: ' || d.name,
    'Up to ' || public.ad_money(d.daily_budget_minor, d.currency) || ' a day, never more than '
      || public.ad_money(d.lifetime_cap_minor, d.currency) || ' in total, on '
      || case acc.platform when 'meta' then 'Meta' else 'Google' end || ' ad account ' || acc.name
      || ', ' || to_char(d.start_at at time zone 'UTC', 'YYYY-MM-DD') || ' to '
      || to_char(d.end_at at time zone 'UTC', 'YYYY-MM-DD') || ' (UTC). Spend goes on your own ad account.',
    jsonb_build_object(
      'campaign_id', d.id,
      'platform', acc.platform,
      'ad_account', acc.external_account_id,
      'objective', d.objective,
      'audience', d.audience,
      'creatives', d.creatives,
      'landing_url', d.landing_url,
      'currency', d.currency,
      'daily_budget_minor', d.daily_budget_minor,
      'lifetime_cap_minor', d.lifetime_cap_minor,
      'start_at', d.start_at,
      'end_at', d.end_at,
      'campaign_hash', h),
    h, least(d.lifetime_cap_minor, 2147483647)::integer, (select auth.uid()))
  returning id into appr;
  update public.ad_campaign_drafts set approval_id = appr, status = 'pending', last_error = null where id = campaign;
  perform public.write_audit(d.workspace_id, 'ads.launch_requested', 'ad_campaign', campaign::text,
    jsonb_build_object('approval_id', appr, 'campaign_hash', h));
  return appr;
end;
$$;

-- Lowering the budget or cap of a launched campaign applies at once (the
-- worker pushes it to the platform). Raising either asks the owner and
-- returns the approval id.
create function public.request_ad_budget_change(campaign uuid, daily bigint, cap bigint)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  d public.ad_campaign_drafts;
  appr uuid;
  h text;
begin
  select * into d from public.ad_campaign_drafts where id = campaign for update;
  if d.id is null or not public.is_workspace_member(d.workspace_id) then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(d.workspace_id) then
    raise exception 'Only owners and editors can change budgets.' using errcode = '42501';
  end if;
  if d.status not in ('live', 'paused') then
    raise exception 'Only launched campaigns change budget this way; edit the draft instead.' using errcode = 'P0001';
  end if;
  perform public.ad_request_checks(d, daily, cap);
  if daily <= d.daily_budget_minor and cap <= d.lifetime_cap_minor then
    update public.ad_campaign_drafts set daily_budget_minor = daily, lifetime_cap_minor = cap where id = campaign;
    perform public.write_audit(d.workspace_id, 'ads.budget_lowered', 'ad_campaign', campaign::text,
      jsonb_build_object('daily_budget_minor', daily, 'lifetime_cap_minor', cap));
    return null;
  end if;
  if d.budget_approval_id is not null then
    perform public.expire_ad_request(d.budget_approval_id, 'Replaced by a newer request.');
  end if;
  h := public.ad_campaign_hash_at(d, daily, cap);
  insert into public.approvals (workspace_id, kind, title, summary, payload, payload_hash, estimated_cost_cents, requested_by)
  values (d.workspace_id, 'ads.budget', 'Raise ad budget: ' || d.name,
    'From ' || public.ad_money(d.daily_budget_minor, d.currency) || ' to ' || public.ad_money(daily, d.currency)
      || ' a day, and the total cap from ' || public.ad_money(d.lifetime_cap_minor, d.currency) || ' to '
      || public.ad_money(cap, d.currency) || '.',
    jsonb_build_object(
      'campaign_id', d.id,
      'currency', d.currency,
      'daily_budget_minor', daily,
      'lifetime_cap_minor', cap,
      'previous_daily_budget_minor', d.daily_budget_minor,
      'previous_lifetime_cap_minor', d.lifetime_cap_minor,
      'campaign_hash', h),
    h, least(greatest(cap - d.lifetime_cap_minor, 0), 2147483647)::integer, (select auth.uid()))
  returning id into appr;
  update public.ad_campaign_drafts set budget_approval_id = appr where id = campaign;
  perform public.write_audit(d.workspace_id, 'ads.budget_requested', 'ad_campaign', campaign::text,
    jsonb_build_object('approval_id', appr, 'campaign_hash', h));
  return appr;
end;
$$;

-- Ad spend is approved by the workspace owner only (not editors).
create function public.approvals_ads_owner_only()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.kind in ('ads.launch', 'ads.budget') and new.status = 'approved' and old.status = 'pending'
     and not public.is_workspace_owner(new.workspace_id) then
    raise exception 'Only the workspace owner can approve ad spend.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger approvals_ads_owner_only before update of status on public.approvals
  for each row execute function public.approvals_ads_owner_only();

-- Runs when decide_approval() decides: approves the campaign (if it still
-- matches) and hands it to the worker, applies a raised budget, or puts a
-- rejected campaign back to draft.
create function public.apply_ad_approval()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  cid uuid;
  ws uuid := new.workspace_id;
begin
  if new.kind not in ('ads.launch', 'ads.budget') or old.status <> 'pending' or new.status = 'pending' then
    return new;
  end if;
  cid := (new.payload ->> 'campaign_id')::uuid;
  if new.kind = 'ads.launch' then
    if new.status = 'approved' then
      update public.ad_campaign_drafts d set status = 'approved'
      where d.id = cid and d.workspace_id = ws and d.status = 'pending' and d.approval_id = new.id
        and public.ad_campaign_hash(d) = new.payload_hash and d.end_at > now();
      if found then
        perform public.write_audit(ws, 'ads.approved', 'ad_campaign', cid::text, jsonb_build_object('approval_id', new.id));
        perform public.enqueue_ads_job('ads_launch', cid, ws);
      end if;
    elsif new.status = 'rejected' then
      update public.ad_campaign_drafts d set status = 'draft'
      where d.id = cid and d.workspace_id = ws and d.status = 'pending' and d.approval_id = new.id;
    end if;
  elsif new.kind = 'ads.budget' then
    if new.status = 'approved' then
      update public.ad_campaign_drafts d set
        daily_budget_minor = (new.payload ->> 'daily_budget_minor')::bigint,
        lifetime_cap_minor = (new.payload ->> 'lifetime_cap_minor')::bigint,
        approval_id = new.id, budget_approval_id = null
      where d.id = cid and d.workspace_id = ws and d.status in ('live', 'paused') and d.budget_approval_id = new.id
        and public.ad_campaign_hash_at(d, (new.payload ->> 'daily_budget_minor')::bigint, (new.payload ->> 'lifetime_cap_minor')::bigint) = new.payload_hash;
      if found then
        perform public.write_audit(ws, 'ads.budget_raised', 'ad_campaign', cid::text, jsonb_build_object('approval_id', new.id));
      end if;
    elsif new.status = 'rejected' then
      update public.ad_campaign_drafts d set budget_approval_id = null
      where d.id = cid and d.workspace_id = ws and d.budget_approval_id = new.id;
    end if;
  end if;
  return new;
end;
$$;
create trigger approvals_ads_apply after update of status on public.approvals
  for each row execute function public.apply_ad_approval();

-- ---------------------------------------------------------------------------
-- Pause and resume (people ask; the worker does it on the platform)
-- ---------------------------------------------------------------------------

-- Pausing never needs an approval. A launched campaign is paused by the
-- worker within minutes; one not launched yet goes straight back to draft.
create function public.request_ad_pause(campaign uuid)
returns public.ad_campaign_status
language plpgsql security definer set search_path = ''
as $$
declare
  d public.ad_campaign_drafts;
begin
  select * into d from public.ad_campaign_drafts where id = campaign for update;
  if d.id is null or not public.is_workspace_member(d.workspace_id) then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(d.workspace_id) then
    raise exception 'Only owners and editors can pause campaigns.' using errcode = '42501';
  end if;
  if d.status = 'pending' then
    perform public.expire_ad_request(d.approval_id, 'The campaign was stopped before approval.');
    update public.ad_campaign_drafts set status = 'draft' where id = campaign;
    return 'draft';
  elsif d.status = 'approved' and d.platform_campaign_id is null then
    update public.ad_campaign_drafts set status = 'draft' where id = campaign;
    return 'draft';
  elsif d.status in ('approved', 'live') then
    update public.ad_campaign_drafts set pause_requested_at = now(), resume_requested_at = null where id = campaign;
    perform public.enqueue_ads_job('ads_guard', campaign, d.workspace_id);
    perform public.write_audit(d.workspace_id, 'ads.pause_requested', 'ad_campaign', campaign::text, '{}');
    return d.status;
  end if;
  return d.status;
end;
$$;

-- Resuming needs the approval to still cover the campaign and spend under the cap.
create function public.request_ad_resume(campaign uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  d public.ad_campaign_drafts;
begin
  select * into d from public.ad_campaign_drafts where id = campaign for update;
  if d.id is null or not public.is_workspace_member(d.workspace_id) then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(d.workspace_id) then
    raise exception 'Only owners and editors can resume campaigns.' using errcode = '42501';
  end if;
  if d.status <> 'paused' then
    raise exception 'Only paused campaigns can be resumed.' using errcode = 'P0001';
  end if;
  if not public.ad_approval_matches(d) then
    raise exception 'The approval no longer covers this campaign. Ask for approval again.' using errcode = 'P0001';
  end if;
  if d.spent_minor >= d.lifetime_cap_minor then
    raise exception 'It has reached its approved cap. Ask to raise the cap first.' using errcode = 'P0001';
  end if;
  if d.end_at <= now() then
    raise exception 'Its end date has passed.' using errcode = 'P0001';
  end if;
  perform public.ad_request_checks(d, d.daily_budget_minor, d.lifetime_cap_minor);
  update public.ad_campaign_drafts set resume_requested_at = now(), pause_requested_at = null where id = campaign;
  perform public.enqueue_ads_job('ads_launch', campaign, d.workspace_id);
  perform public.write_audit(d.workspace_id, 'ads.resume_requested', 'ad_campaign', campaign::text, '{}');
end;
$$;

-- ---------------------------------------------------------------------------
-- Worker only (service role)
-- ---------------------------------------------------------------------------

-- Records what the platform created and marks the campaign live. The live
-- check trigger still refuses if the approval doesn't match.
create function public.ads_record_launch(campaign uuid, platform_campaign text, ids jsonb, budget_minor bigint)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  d public.ad_campaign_drafts;
begin
  select * into d from public.ad_campaign_drafts where id = campaign for update;
  if d.id is null then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  if d.status not in ('approved', 'paused') then
    raise exception 'Only approved or paused campaigns can go live.' using errcode = 'P0001';
  end if;
  update public.ad_campaign_drafts set
    status = 'live',
    platform_campaign_id = coalesce(platform_campaign, platform_campaign_id),
    platform_ids = platform_ids || coalesce(ids, '{}'),
    platform_budget_minor = budget_minor,
    launched_at = coalesce(launched_at, now()),
    resume_requested_at = null, pause_requested_at = null, paused_at = null, pause_reason = null,
    last_error = null, last_dry_run = null
  where id = campaign;
  perform public.write_audit(d.workspace_id, 'ads.live', 'ad_campaign', campaign::text,
    jsonb_build_object('platform_campaign_id', platform_campaign, 'approval_id', d.approval_id));
  perform public.notify(d.workspace_id, 'ads.live', 'Ad campaign live: ' || d.name,
    'Spending up to ' || public.ad_money(d.daily_budget_minor, d.currency) || ' a day, capped at '
      || public.ad_money(d.lifetime_cap_minor, d.currency) || '.',
    public.workspace_path(d.workspace_id, 'ads'), 'editors');
end;
$$;

-- Records ids made before a failure (so they can be found and paused) without going live.
create function public.ads_record_ids(campaign uuid, platform_campaign text, ids jsonb)
returns void
language sql security definer set search_path = ''
as $$
  update public.ad_campaign_drafts set
    platform_campaign_id = coalesce(platform_campaign, platform_campaign_id),
    platform_ids = platform_ids || coalesce(ids, '{}')
  where id = campaign
$$;

-- Marks a campaign paused (or ended) after the worker paused it on the
-- platform, and tells owners and editors why. paused_on_platform = false
-- means the worker could not reach the platform: the campaign stays as it
-- is and owners get an urgent notice instead.
create function public.ads_record_pause(campaign uuid, reason text, ended boolean default false, paused_on_platform boolean default true)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  d public.ad_campaign_drafts;
begin
  select * into d from public.ad_campaign_drafts where id = campaign for update;
  if d.id is null then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  if not paused_on_platform then
    -- Tell people once per distinct problem, not on every guard run.
    if d.last_error is not distinct from left(reason, 1000) then
      return;
    end if;
    update public.ad_campaign_drafts set last_error = left(reason, 1000) where id = campaign;
    perform public.notify(d.workspace_id, 'ads.pause_failed', 'Pause your campaign by hand: ' || d.name,
      left('climbOS could not pause it on the platform. ' || coalesce(reason, ''), 1000),
      public.workspace_path(d.workspace_id, 'ads'), 'editors');
    return;
  end if;
  if d.status not in ('approved', 'live', 'paused') then
    return;
  end if;
  update public.ad_campaign_drafts set
    status = case when ended then 'ended'::public.ad_campaign_status else 'paused'::public.ad_campaign_status end,
    paused_at = now(), ended_at = case when ended then now() else ended_at end,
    pause_reason = left(reason, 500), pause_requested_at = null, resume_requested_at = null
  where id = campaign;
  perform public.write_audit(d.workspace_id, case when ended then 'ads.ended' else 'ads.paused' end, 'ad_campaign', campaign::text,
    jsonb_build_object('reason', left(reason, 500)));
  perform public.notify(d.workspace_id, case when ended then 'ads.ended' else 'ads.paused' end,
    case when ended then 'Ad campaign ended: ' else 'Ad campaign paused: ' end || d.name,
    left(reason, 1000), public.workspace_path(d.workspace_id, 'ads'), 'editors');
end;
$$;

-- Records lifetime spend from the latest sync, and an error if there was one.
create function public.ads_record_sync(campaign uuid, spent bigint, budget_minor bigint default null, error_text text default null)
returns void
language sql security definer set search_path = ''
as $$
  update public.ad_campaign_drafts set
    spent_minor = greatest(coalesce(spent, spent_minor), 0),
    spend_synced_at = case when spent is null then spend_synced_at else now() end,
    platform_budget_minor = coalesce(budget_minor, platform_budget_minor),
    last_error = left(error_text, 1000)
  where id = campaign
$$;

-- What a dry run would have sent (no platform credentials).
create function public.ads_record_dry_run(campaign uuid, plan jsonb, note text)
returns void
language sql security definer set search_path = ''
as $$
  update public.ad_campaign_drafts set
    last_dry_run = jsonb_build_object('at', now(), 'note', left(note, 500), 'calls', coalesce(plan, '[]')),
    resume_requested_at = null
  where id = campaign
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.ad_accounts, public.ad_spend_caps, public.ad_campaign_drafts from anon, authenticated;
revoke all on function
  public.ad_currency_ok(text),
  public.ad_campaign_hash_at(public.ad_campaign_drafts, bigint, bigint),
  public.ad_campaign_hash(public.ad_campaign_drafts),
  public.ad_approval_matches(public.ad_campaign_drafts),
  public.expire_ad_request(uuid, text),
  public.enqueue_ads_job(text, uuid, uuid),
  public.ad_accounts_links(), public.ad_campaigns_links(), public.ad_campaigns_changed(),
  public.ad_campaigns_guard(), public.ad_campaigns_live_check(),
  public.ad_campaigns_before_delete(), public.ad_campaigns_deleted(),
  public.set_ad_spend_cap(uuid, bigint, text),
  public.ad_request_checks(public.ad_campaign_drafts, bigint, bigint),
  public.ad_money(bigint, text),
  public.request_ad_campaign_launch(uuid),
  public.request_ad_budget_change(uuid, bigint, bigint),
  public.approvals_ads_owner_only(), public.apply_ad_approval(),
  public.request_ad_pause(uuid), public.request_ad_resume(uuid),
  public.ads_record_launch(uuid, text, jsonb, bigint),
  public.ads_record_ids(uuid, text, jsonb),
  public.ads_record_pause(uuid, text, boolean, boolean),
  public.ads_record_sync(uuid, bigint, bigint, text),
  public.ads_record_dry_run(uuid, jsonb, text)
  from public, anon, authenticated;

grant all on public.ad_accounts, public.ad_spend_caps, public.ad_campaign_drafts to service_role;

grant select, delete on public.ad_accounts to authenticated;
grant insert (workspace_id, platform, connection_id, external_account_id, name, currency, time_zone, settings, created_by)
  on public.ad_accounts to authenticated;
grant update (name, connection_id, time_zone, settings, status) on public.ad_accounts to authenticated;

grant select on public.ad_spend_caps to authenticated;

grant select, delete on public.ad_campaign_drafts to authenticated;
grant insert (workspace_id, ad_account_id, name, objective, audience, creatives, landing_url, url_tags, currency,
  daily_budget_minor, lifetime_cap_minor, start_at, end_at, status, created_by)
  on public.ad_campaign_drafts to authenticated;
grant update (ad_account_id, name, objective, audience, creatives, landing_url, url_tags, currency,
  daily_budget_minor, lifetime_cap_minor, start_at, end_at, status)
  on public.ad_campaign_drafts to authenticated;

-- Check constraints and the guard (which runs as the caller) use these.
grant execute on function public.ad_currency_ok(text) to authenticated, service_role;
grant execute on function public.ad_campaign_hash_at(public.ad_campaign_drafts, bigint, bigint),
  public.ad_campaign_hash(public.ad_campaign_drafts) to authenticated, service_role;

grant execute on function public.set_ad_spend_cap(uuid, bigint, text),
  public.request_ad_campaign_launch(uuid),
  public.request_ad_budget_change(uuid, bigint, bigint),
  public.request_ad_pause(uuid), public.request_ad_resume(uuid)
  to authenticated, service_role;

grant execute on function public.ad_approval_matches(public.ad_campaign_drafts),
  public.enqueue_ads_job(text, uuid, uuid),
  public.ads_record_launch(uuid, text, jsonb, bigint),
  public.ads_record_ids(uuid, text, jsonb),
  public.ads_record_pause(uuid, text, boolean, boolean),
  public.ads_record_sync(uuid, bigint, bigint, text),
  public.ads_record_dry_run(uuid, jsonb, text)
  to service_role;
-- Trigger functions run as their owner (or, for the guard, as the caller); no one calls them directly.
