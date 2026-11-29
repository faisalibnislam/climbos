-- Worker safety: no double sends, no double launches, no overspend.
--
-- A review of the worker found that several tasks could run twice at once
-- (the crontab's ?max=1 is graphile-worker's maxAttempts, not a lock) and
-- that a crash part-way through a send left nothing to stop a second send.
-- This migration adds the database side of the fixes. It only adds columns,
-- tables and functions, and replaces functions with the same signatures, so
-- it is safe on a database that has every earlier migration.
--
-- 1. Queues. Every graphile_worker.add_job call names a queue, matching
--    apps/worker/src/crontab.ts (QUEUES): jobs on one queue run one at a time.
-- 2. Ads launch claim. ads_claim_launch() takes a campaign with a token under
--    FOR UPDATE SKIP LOCKED before anything reaches the platform. A launch
--    that stopped part-way (a stale claim, or platform ids already recorded)
--    is never launched again by itself: the worker pauses what it recorded
--    and puts the campaign on hold (launch_hold) until an owner clears it.
-- 3. Ad spend per account. ads_sync stores each account's daily spend in its
--    own currency (ad_account_daily_spend) and whether its last sync worked,
--    so the guard sums per currency and knows when spend is unknown.
-- 4. Social posting, one post and one channel at a time. claim_due_post()
--    claims one post with a token; begin_post_channel() writes a
--    'publishing' row for the channel (renewing the lease) before the
--    network is called; record_post_channel() records the result at once,
--    whatever the post's status. A channel left 'publishing' by a runner
--    that stopped is never retried: it becomes "check manually".
-- 5. Own-mailbox outreach. Each send is claimed on the item (send_token)
--    under FOR UPDATE SKIP LOCKED; an item left mid-send is never sent again
--    by itself (resolve_outreach_send() lets a person settle it).
--    outreach_bridge_holds records which workspaces the managed bridge holds.
-- 6. Journeys. Claiming no longer counts as an attempt; the runner counts
--    real failures only.
-- 7. Paid enrichment. reserve_paid_enrichment() reserves credits under a
--    lock on the workspace's lead settings before a paid lookup.

-- ---------------------------------------------------------------------------
-- 1. Queues
-- ---------------------------------------------------------------------------

-- Same as in 20261129090000_worker.sql, plus a queue per kind and workspace
-- (enrichment shares one per workspace, outreach checks use the outreach queue).
create or replace function public.dispatch_job_request(request_id uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  r public.job_requests;
  cached jsonb;
  max_tries integer;
  queue text;
begin
  select * into r from public.job_requests where id = request_id for update;
  if r.id is null or r.status <> 'queued' or r.enqueued_at is not null then
    return false;
  end if;

  if r.kind = 'lead_search' then
    select c.value into cached from public.worker_cache c
    where c.key = public.lead_search_cache_key(r.payload ->> 'category', r.payload ->> 'place')
      and c.expires_at > now();
    if cached is not null then
      update public.job_requests set
        status = 'done', result = cached || '{"cached": true}', enqueued_at = now(),
        started_at = now(), finished_at = now(), updated_at = now()
      where id = r.id;
      return true;
    end if;
  end if;

  if not exists (select 1 from pg_catalog.pg_namespace where nspname = 'graphile_worker') then
    return false;
  end if;

  -- A site audit row can only be finished once, so it isn't retried.
  max_tries := case r.kind when 'site_audit' then 1 else 3 end;
  queue := case
    when r.kind in ('enrich_company', 'bulk_enrich') then 'enrich:' || r.workspace_id::text
    when r.kind = 'openoutreach_sync' then 'outreach'
    else r.kind || ':' || r.workspace_id::text
  end;
  -- Dynamic SQL so this function compiles (and tests run) without the schema.
  execute 'select graphile_worker.add_job(identifier => $1, payload => $2, queue_name => $3, max_attempts => $4, job_key => $5)'
    using r.kind,
      json_build_object('request_id', r.id, 'workspace_id', r.workspace_id),
      queue,
      max_tries,
      'job_request:' || r.id::text;
  update public.job_requests set enqueued_at = now(), updated_at = now() where id = r.id;
  return true;
end;
$$;

-- Same as in 20261129150000_ads.sql, on the ads queues.
create or replace function public.enqueue_ads_job(task text, campaign uuid, ws uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if task not in ('ads_launch', 'ads_guard') then
    raise exception 'Unknown ads task.' using errcode = '22023';
  end if;
  if exists (select 1 from pg_catalog.pg_namespace where nspname = 'graphile_worker') then
    execute 'select graphile_worker.add_job(identifier => $1, payload => $2, queue_name => $3, max_attempts => 5, job_key => $4)'
      using task, json_build_object('campaign_id', campaign, 'workspace_id', ws),
        case task when 'ads_guard' then 'ads_guard' else 'ads' end,
        task || ':' || campaign::text;
  end if;
end;
$$;

-- Same as in 20261129270000_outreach_managed.sql, on the outreach queue.
create or replace function public.admin_outreach_check_now()
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  if not exists (select 1 from pg_catalog.pg_namespace where nspname = 'graphile_worker') then
    return false;
  end if;
  execute 'select graphile_worker.add_job(identifier => $1, payload => $2, queue_name => $3, max_attempts => 1, job_key => $4)'
    using 'openoutreach_sync', json_build_object('managed_check', true), 'outreach', 'outreach_managed_check';
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Ads launch claim and hold
-- ---------------------------------------------------------------------------

alter table public.ad_campaign_drafts
  -- Set while one worker run is launching (or resuming) the campaign.
  add column if not exists launch_token uuid,
  add column if not exists launch_claimed_at timestamptz,
  -- Set when a launch stopped part-way: the worker won't launch it again
  -- until an owner has checked the ad account (clear_ad_launch_hold).
  add column if not exists launch_hold text check (char_length(launch_hold) <= 1000);

-- Takes the campaign for one launch run. False when another run has it, it
-- is on hold, it isn't waiting to launch or resume, or its approval no
-- longer matches.
create function public.ads_claim_launch(campaign uuid, token uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  d public.ad_campaign_drafts;
begin
  if token is null then
    raise exception 'A claim token is required.' using errcode = '22023';
  end if;
  select * into d from public.ad_campaign_drafts where id = campaign for update skip locked;
  if d.id is null or d.launch_token is not null or d.launch_hold is not null then
    return false;
  end if;
  if not ((d.status = 'approved' and d.pause_requested_at is null)
          or (d.status = 'paused' and d.resume_requested_at is not null)) then
    return false;
  end if;
  if not public.ad_approval_matches(d) then
    return false;
  end if;
  update public.ad_campaign_drafts set launch_token = token, launch_claimed_at = now() where id = campaign;
  return true;
end;
$$;

-- True while this run still holds the claim, nobody asked to pause, and the
-- approval still covers the campaign (checked right before switching on).
create function public.ads_launch_still_ok(campaign uuid, token uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.ad_campaign_drafts d
    where d.id = campaign and d.launch_token = token and d.pause_requested_at is null
      and d.status in ('approved', 'paused') and public.ad_approval_matches(d)
  )
$$;

-- Gives the claim back (the launch failed before anything was made, or a
-- dry run). Records the error when there is one.
create function public.ads_release_launch(campaign uuid, token uuid, error_text text default null)
returns void
language sql security definer set search_path = ''
as $$
  update public.ad_campaign_drafts set
    launch_token = null, launch_claimed_at = null,
    last_error = case when error_text is null then last_error else left(error_text, 1000) end
  where id = campaign and launch_token = token
$$;

-- Puts the campaign on hold for a person to check the ad account, and tells
-- owners and editors once. token null takes over any claim (a stale one).
create function public.ads_hold_launch(campaign uuid, token uuid, reason text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  d public.ad_campaign_drafts;
  why text := left(coalesce(nullif(btrim(reason), ''), 'The launch stopped part-way.'), 1000);
begin
  select * into d from public.ad_campaign_drafts where id = campaign for update;
  if d.id is null then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  if token is not null and d.launch_token is distinct from token then
    return;
  end if;
  update public.ad_campaign_drafts set
    launch_hold = why, last_error = why, launch_token = null, launch_claimed_at = null
  where id = campaign;
  if d.launch_hold is distinct from why then
    perform public.write_audit(d.workspace_id, 'ads.launch_held', 'ad_campaign', campaign::text, jsonb_build_object('reason', why));
    perform public.notify(d.workspace_id, 'ads.launch_held', 'Check your ad account: ' || d.name, why,
      public.workspace_path(d.workspace_id, 'ads'), 'editors');
  end if;
end;
$$;

-- An owner says they have checked the ad account. With forget_platform =
-- true (only before the campaign went live) climbOS forgets the platform
-- objects it made, so the next launch starts clean; the owner should delete
-- those on the platform first.
create function public.clear_ad_launch_hold(campaign uuid, forget_platform boolean default false)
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
  if not public.is_workspace_owner(d.workspace_id) then
    raise exception 'Only owners can clear a launch hold.' using errcode = '42501';
  end if;
  if forget_platform and d.status not in ('draft', 'pending', 'approved') then
    raise exception 'This campaign has run; its platform campaign stays linked.' using errcode = 'P0001';
  end if;
  update public.ad_campaign_drafts set
    launch_hold = null, launch_token = null, launch_claimed_at = null, last_error = null,
    platform_campaign_id = case when forget_platform then null else platform_campaign_id end,
    platform_ids = case when forget_platform then '{}'::jsonb else platform_ids end
  where id = campaign;
  perform public.write_audit(d.workspace_id, 'ads.launch_hold_cleared', 'ad_campaign', campaign::text,
    jsonb_build_object('forget_platform', forget_platform));
  if d.status = 'approved' then
    perform public.enqueue_ads_job('ads_launch', campaign, d.workspace_id);
  end if;
end;
$$;

-- Back to draft (edited, or pulled before launch): the claim and hold go.
-- A new approval is a new decision.
create function public.ad_campaigns_launch_reset()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'draft' and old.status <> 'draft' then
    new.launch_token := null;
    new.launch_claimed_at := null;
    new.launch_hold := null;
  end if;
  return new;
end;
$$;
drop trigger if exists ad_campaigns_e_launch_reset on public.ad_campaign_drafts;
create trigger ad_campaigns_e_launch_reset before update on public.ad_campaign_drafts
  for each row execute function public.ad_campaigns_launch_reset();

-- Same as in 20261129150000_ads.sql, and also lets go of the claim and hold.
create or replace function public.ads_record_launch(campaign uuid, platform_campaign text, ids jsonb, budget_minor bigint)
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
    last_error = null, last_dry_run = null,
    launch_token = null, launch_claimed_at = null, launch_hold = null
  where id = campaign;
  perform public.write_audit(d.workspace_id, 'ads.live', 'ad_campaign', campaign::text,
    jsonb_build_object('platform_campaign_id', platform_campaign, 'approval_id', d.approval_id));
  perform public.notify(d.workspace_id, 'ads.live', 'Ad campaign live: ' || d.name,
    'Spending up to ' || public.ad_money(d.daily_budget_minor, d.currency) || ' a day, capped at '
      || public.ad_money(d.lifetime_cap_minor, d.currency) || '.',
    public.workspace_path(d.workspace_id, 'ads'), 'editors');
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Ad spend per account
-- ---------------------------------------------------------------------------

alter table public.ad_accounts
  -- When ads_sync last read this account's spend, and why it couldn't if it failed.
  add column if not exists spend_synced_at timestamptz,
  add column if not exists spend_sync_error text check (char_length(spend_sync_error) <= 1000);

alter table public.ad_spend_caps
  -- Set while some account's spend couldn't be read: new launches wait.
  add column if not exists spend_unknown_reason text check (char_length(spend_unknown_reason) <= 1000);

-- Each account's whole spend per day (every campaign in it, not only
-- climbOS's), in the account's own currency.
create table if not exists public.ad_account_daily_spend (
  ad_account_id uuid not null references public.ad_accounts (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  date date not null,
  currency text not null check (public.ad_currency_ok(currency)),
  spend_minor bigint not null check (spend_minor >= 0),
  synced_at timestamptz not null default now(),
  primary key (ad_account_id, date)
);
create index if not exists ad_account_daily_spend_ws_idx on public.ad_account_daily_spend (workspace_id, date);
alter table public.ad_account_daily_spend enable row level security;
drop policy if exists ad_account_daily_spend_select on public.ad_account_daily_spend;
create policy ad_account_daily_spend_select on public.ad_account_daily_spend for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- Records whether spend is known for the workspace and tells owners and
-- editors once when it stops being known. reason null: known again.
create function public.ads_record_spend_status(ws uuid, reason text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  cap public.ad_spend_caps;
  why text := left(nullif(btrim(reason), ''), 1000);
begin
  select * into cap from public.ad_spend_caps where workspace_id = ws for update;
  if cap.workspace_id is null or cap.spend_unknown_reason is not distinct from why then
    return;
  end if;
  update public.ad_spend_caps set spend_unknown_reason = why where workspace_id = ws;
  if why is not null then
    perform public.notify(ws, 'ads.spend_unknown', 'Ad spend couldn''t be checked',
      left('climbOS couldn''t read this month''s ad spend, so new campaigns wait until it can. ' || why, 1000),
      public.workspace_path(ws, 'ads'), 'editors');
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Social posting, one channel at a time
-- ---------------------------------------------------------------------------

alter table public.content_items
  -- The posting run that holds the lease (claim_due_post).
  add column if not exists publish_claim_token uuid;

-- A channel being posted right now ('publishing'), or one a runner left
-- mid-post that a person has to check ('check'). Service role only.
create table if not exists public.post_channel_claims (
  content_id uuid not null references public.content_items (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  network text not null check (network in ('linkedin', 'x', 'facebook', 'instagram', 'threads', 'bluesky')),
  claim_token uuid not null,
  state text not null default 'publishing' check (state in ('publishing', 'check')),
  claimed_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (content_id, network)
);
alter table public.post_channel_claims enable row level security;

create function public.network_label(net text)
returns text
language sql immutable set search_path = ''
as $$
  select case net when 'x' then 'X' when 'linkedin' then 'LinkedIn' when 'facebook' then 'Facebook'
    when 'instagram' then 'Instagram' when 'threads' then 'Threads' when 'bluesky' then 'Bluesky' else net end
$$;

-- Claims the next due post for one posting run. Same conditions as
-- claim_due_posts(), one post at a time, with the run's token.
create function public.claim_due_post(lease interval default interval '10 minutes')
returns table (
  content_id uuid,
  workspace_id uuid,
  title text,
  channels text[],
  texts jsonb,
  media_urls text[],
  media_alt text[],
  done_networks text[],
  claim_token uuid
)
language plpgsql security definer set search_path = ''
as $$
declare
  cid uuid;
  tok uuid := gen_random_uuid();
begin
  if lease is null or lease < interval '30 seconds' or lease > interval '1 hour' then
    raise exception 'The lease must be from 30 seconds to an hour.' using errcode = '22023';
  end if;
  select ci.id into cid
  from public.content_items ci
  join public.approvals a on a.id = ci.approval_id and a.workspace_id = ci.workspace_id
  where ci.status = 'scheduled'
    and ci.scheduled_at <= now()
    and public.content_goes_out(ci.kind, ci.channels)
    and cardinality(ci.channels) > 0
    and (ci.publish_state is null or ci.publish_state = 'retrying')
    and (ci.publish_lease_until is null or ci.publish_lease_until <= now())
    and a.kind = 'content.publish'
    and a.status = 'approved'
    and a.payload_hash = public.content_publish_hash(ci)
  order by ci.scheduled_at
  limit 1
  for update of ci skip locked;
  if cid is null then
    return;
  end if;
  update public.content_items ci set publish_lease_until = now() + lease, publish_claim_token = tok where ci.id = cid;
  return query
  select ci.id, ci.workspace_id, ci.title, ci.channels,
    coalesce((select jsonb_object_agg(c, public.content_text_for(ci, c)) from unnest(ci.channels) as c), '{}'::jsonb),
    ci.media_urls, ci.media_alt,
    coalesce((select array_agg(pa.network order by pa.network) from public.post_attempts pa
              where pa.content_id = ci.id and pa.status = 'published'), '{}'),
    tok
  from public.content_items ci
  where ci.id = cid;
end;
$$;

-- Before a network is called: is this run still the one posting the item
-- (and is it still approved and scheduled), and may this channel go now?
--   'go'    a 'publishing' row was written and the lease renewed: post it.
--   'done'  already published.
--   'skip'  failed too often, or no longer on the post.
--   'check' an earlier run stopped while posting it: it may be live, so a
--           person has to check (recorded as failed, never retried).
--   'lost'  this run no longer holds the post: stop.
create function public.begin_post_channel(item uuid, token uuid, net text, lease interval default interval '10 minutes')
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  max_attempts constant integer := 5;
  ci public.content_items;
  pa public.post_attempts;
  cl public.post_channel_claims;
begin
  if lease is null or lease < interval '30 seconds' or lease > interval '1 hour' then
    raise exception 'The lease must be from 30 seconds to an hour.' using errcode = '22023';
  end if;
  select * into ci from public.content_items where id = item for update;
  if ci.id is null or ci.publish_claim_token is distinct from token or ci.status <> 'scheduled' then
    return 'lost';
  end if;
  if not exists (
    select 1 from public.approvals a
    where a.id = ci.approval_id and a.workspace_id = ci.workspace_id and a.kind = 'content.publish'
      and a.status = 'approved' and a.payload_hash = public.content_publish_hash(ci)
  ) then
    return 'lost';
  end if;
  if net is null or not (net = any (ci.channels)) then
    return 'skip';
  end if;
  select * into pa from public.post_attempts p where p.content_id = item and p.network = net;
  if pa.status = 'published' then
    return 'done';
  end if;
  select * into cl from public.post_channel_claims c where c.content_id = item and c.network = net for update;
  if cl.content_id is not null then
    if cl.state = 'publishing' then
      update public.post_channel_claims c set state = 'check', updated_at = now()
      where c.content_id = item and c.network = net;
      insert into public.post_attempts as p (workspace_id, content_id, network, status, error, attempt_count, attempted_at)
      values (ci.workspace_id, ci.id, net, 'failed',
        left('climbOS stopped while posting this to ' || public.network_label(net) || ', so it may already be live. Check '
          || public.network_label(net) || ', and post it by hand or schedule it again if it isn''t there.', 1000),
        max_attempts, now())
      on conflict (content_id, network) do update set
        status = 'failed', error = excluded.error, attempt_count = greatest(p.attempt_count, max_attempts),
        attempted_at = now(), updated_at = now()
      where p.status <> 'published';
    end if;
    return 'check';
  end if;
  if pa.status = 'failed' and pa.attempt_count >= max_attempts then
    return 'skip';
  end if;
  insert into public.post_channel_claims (content_id, workspace_id, network, claim_token)
  values (ci.id, ci.workspace_id, net, token);
  update public.content_items set publish_lease_until = now() + lease where id = item;
  return 'go';
end;
$$;

-- Records one channel's result as soon as the network answered, whatever
-- the post's status now (a channel that went out is always recorded).
-- result is {network, status: published|failed|skipped, post_id?, url?, error?, connection_id?}.
create function public.record_post_channel(item uuid, result jsonb)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  ci public.content_items;
  ch text := result ->> 'network';
  st text := result ->> 'status';
  conn uuid;
begin
  select * into ci from public.content_items where id = item;
  if ci.id is null then
    raise exception 'Post not found.' using errcode = 'P0002';
  end if;
  if jsonb_typeof(result) is distinct from 'object' then
    raise exception 'A result must be an object.' using errcode = '22023';
  end if;
  if st is null or st not in ('published', 'failed', 'skipped') then
    raise exception 'Unknown result status.' using errcode = '22023';
  end if;
  if ch is null or (not (ch = any (ci.channels)) and st <> 'published')
     or ch not in ('linkedin', 'x', 'facebook', 'instagram', 'threads', 'bluesky') then
    raise exception 'That channel isn''t on this post.' using errcode = '22023';
  end if;
  if st = 'published' and nullif(btrim(result ->> 'post_id'), '') is null then
    raise exception 'A published result needs the network''s post id.' using errcode = '22023';
  end if;
  if result ? 'connection_id' and result ->> 'connection_id' ~* '^[0-9a-f-]{36}$' then
    select c.id into conn from public.connections c
    where c.id = (result ->> 'connection_id')::uuid and c.workspace_id = ci.workspace_id;
  end if;

  insert into public.post_attempts as pa (workspace_id, content_id, network, status, connection_id,
    platform_post_id, platform_url, error, attempt_count, attempted_at, published_at)
  values (ci.workspace_id, ci.id, ch, st::public.post_attempt_status, conn,
    case when st = 'published' then left(result ->> 'post_id', 500) end,
    case when st = 'published' and result ->> 'url' ~ '^https://' then left(result ->> 'url', 2000) end,
    case when st <> 'published' then left(coalesce(nullif(result ->> 'error', ''), 'Unknown error'), 1000)
         else left(nullif(result ->> 'error', ''), 1000) end,
    case when st = 'skipped' then 0 else 1 end,
    now(),
    case when st = 'published' then now() end)
  on conflict (content_id, network) do update set
    status = excluded.status,
    connection_id = coalesce(excluded.connection_id, pa.connection_id),
    platform_post_id = excluded.platform_post_id,
    platform_url = excluded.platform_url,
    error = excluded.error,
    attempt_count = pa.attempt_count + excluded.attempt_count,
    attempted_at = now(),
    published_at = excluded.published_at,
    updated_at = now()
  -- A channel that already went out is never overwritten.
  where pa.status <> 'published';

  -- The channel isn't in flight any more (a 'check' row stays unless it went out).
  delete from public.post_channel_claims c
  where c.content_id = item and c.network = ch and (c.state = 'publishing' or st = 'published');
  return st;
end;
$$;

-- What the post's channels add up to, for a scheduled post; same rules as
-- mark_post_result() in 20261129160000_social_posting.sql.
create function public.settle_post(item uuid)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  max_attempts constant integer := 5;
  ci public.content_items;
  n_channels integer;
  n_published integer;
  n_retry integer;
  n_failed integer;
  most integer;
  outcome text;
begin
  select * into ci from public.content_items where id = item for update;
  if ci.id is null then
    raise exception 'Post not found.' using errcode = 'P0002';
  end if;
  if ci.status <> 'scheduled' then
    update public.content_items set publish_lease_until = null, publish_claim_token = null where id = ci.id;
    return 'unscheduled';
  end if;

  select count(*),
    count(*) filter (where pa.status = 'published'),
    count(*) filter (where pa.status is null or (pa.status = 'failed' and pa.attempt_count < max_attempts)),
    count(*) filter (where pa.status = 'failed'),
    coalesce(max(pa.attempt_count) filter (where pa.attempt_count < max_attempts), 0)
  into n_channels, n_published, n_retry, n_failed, most
  from unnest(ci.channels) as c
  left join public.post_attempts pa on pa.content_id = ci.id and pa.network = c;

  if n_published = n_channels then
    outcome := 'done';
    update public.content_items set status = 'published', published_at = now(), publish_state = 'done',
      publish_lease_until = null, publish_claim_token = null
    where id = ci.id;
    perform public.write_audit(ci.workspace_id, 'content.published', 'content_item', ci.id::text,
      jsonb_build_object('channels', to_jsonb(ci.channels)));
  elsif n_retry > 0 then
    outcome := 'retrying';
    -- 2, 4, 8, 16 minutes between tries.
    update public.content_items set publish_state = 'retrying', publish_claim_token = null,
      publish_lease_until = now() + least(interval '1 hour', interval '1 minute' * power(2, greatest(most, 1)))
    where id = ci.id;
  else
    outcome := case when n_published > 0 then 'partial' when n_failed > 0 then 'failed' else 'dry_run' end;
    update public.content_items set publish_state = outcome, publish_lease_until = null, publish_claim_token = null where id = ci.id;
    perform public.write_audit(ci.workspace_id, 'content.publish_' || outcome, 'content_item', ci.id::text,
      jsonb_build_object('published', n_published, 'channels', n_channels));
    if outcome in ('partial', 'failed') then
      perform public.notify(ci.workspace_id, 'content.publish_' || outcome,
        case when outcome = 'partial' then 'Posted to some channels only: ' else 'Couldn''t post: ' end || ci.title,
        'Open the post to see what each network said.', public.workspace_path(ci.workspace_id, 'calendar/' || ci.id::text), 'editors');
    end if;
  end if;
  return outcome;
end;
$$;

-- The end of one posting run's work on a post it holds. 'lost' when another
-- run took it over (that run settles it).
create function public.finish_post(item uuid, token uuid)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  ci public.content_items;
begin
  select * into ci from public.content_items where id = item for update;
  if ci.id is null then
    return 'missing';
  end if;
  if ci.publish_claim_token is distinct from token then
    return 'lost';
  end if;
  return public.settle_post(item);
end;
$$;

-- Same contract as in 20261129160000_social_posting.sql, except that results
-- are recorded whatever the post's status (published channels must never be
-- lost); for a post that isn't scheduled any more it returns 'unscheduled'.
create or replace function public.mark_post_result(item uuid, results jsonb)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  ci public.content_items;
  r jsonb;
begin
  select * into ci from public.content_items where id = item for update;
  if ci.id is null then
    raise exception 'Post not found.' using errcode = 'P0002';
  end if;
  if jsonb_typeof(results) is distinct from 'array' then
    raise exception 'Results must be a list.' using errcode = '22023';
  end if;
  for r in select value from jsonb_array_elements(results) loop
    if r ->> 'network' is null or not ((r ->> 'network') = any (ci.channels)) then
      raise exception 'That channel isn''t on this post.' using errcode = '22023';
    end if;
    if ci.status = 'scheduled' or r ->> 'status' = 'published' then
      perform public.record_post_channel(item, r);
    end if;
  end loop;
  return public.settle_post(item);
end;
$$;

-- Same as in 20261129160000_social_posting.sql, and a person taking the post
-- back also settles channels left for a manual check: scheduling it again is
-- their decision to try those channels afresh. Channels in flight stay.
create or replace function public.content_items_publish_reset()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.status = 'scheduled' and new.status in ('idea', 'draft', 'cancelled') then
    new.publish_state := null;
    new.publish_lease_until := null;
    new.publish_claim_token := null;
    delete from public.post_channel_claims c where c.content_id = old.id and c.state = 'check';
    update public.post_attempts p set attempt_count = 0, updated_at = now()
    where p.content_id = old.id and p.status = 'failed';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Outreach
-- ---------------------------------------------------------------------------

alter table public.outreach_items
  -- Set while the worker sends one email from the workspace's own mailbox.
  -- If it stays set, nobody knows whether that email went out: it is never
  -- sent again by itself (resolve_outreach_send).
  add column if not exists send_token uuid,
  add column if not exists send_started_at timestamptz,
  add column if not exists send_step integer check (send_step is null or send_step >= 0);
create index if not exists outreach_items_sending_idx on public.outreach_items (workspace_id, send_started_at)
  where send_token is not null;

-- Workspaces whose managed outreach the bridge holds (paused workspace).
create table if not exists public.outreach_bridge_holds (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  reason text check (char_length(reason) <= 200),
  held_at timestamptz not null default now()
);
alter table public.outreach_bridge_holds enable row level security;

-- A person settles an email climbOS couldn't confirm: was_sent says whether
-- it is in the mailbox's Sent folder. Sent: the step counts and the next one
-- is scheduled. Not sent: the worker may send it again.
create function public.resolve_outreach_send(item uuid, was_sent boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  it public.outreach_items;
  steps jsonb;
  delay integer;
begin
  select * into it from public.outreach_items where id = item for update;
  if it.id is null or not public.is_workspace_member(it.workspace_id) then
    raise exception 'Not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(it.workspace_id) then
    raise exception 'Only owners and editors can do this.' using errcode = '42501';
  end if;
  if it.send_token is null then
    return;
  end if;
  if was_sent is null then
    raise exception 'Say whether the email was sent.' using errcode = '22023';
  end if;
  if was_sent then
    select b.steps into steps from public.outreach_batches b where b.id = it.batch_id;
    delay := coalesce(nullif((steps -> (coalesce(it.send_step, it.steps_sent) + 1)) ->> 'delay_days', '')::integer, 5);
    update public.outreach_items set
      status = case when status = 'queued' then 'emailed' else status end,
      steps_sent = greatest(steps_sent, coalesce(send_step, steps_sent) + 1),
      pushed_at = coalesce(pushed_at, send_started_at), emailed_at = coalesce(emailed_at, send_started_at),
      next_send_at = case when status in ('queued', 'emailed') then send_started_at + make_interval(days => delay) else next_send_at end,
      send_token = null, send_started_at = null, send_step = null,
      outcome = case when outcome = 'check_sent_folder' then null else outcome end, updated_at = now()
    where id = item;
  else
    update public.outreach_items set send_token = null, send_started_at = null, send_step = null,
      outcome = case when outcome = 'check_sent_folder' then null else outcome end, updated_at = now()
    where id = item;
  end if;
  -- The batch's "couldn't confirm" notice goes once nothing in it waits for a check.
  if not exists (select 1 from public.outreach_items u where u.batch_id = it.batch_id and u.send_token is not null) then
    update public.outreach_batches set last_error = null
    where id = it.batch_id and last_error like 'climbOS couldn''t confirm whether its email%';
  end if;
  perform public.write_audit(it.workspace_id, 'outreach.send_resolved', 'outreach_item', item::text,
    jsonb_build_object('was_sent', was_sent));
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Journeys: claiming is not an attempt
-- ---------------------------------------------------------------------------

-- Same as in 20261129060000_journeys.sql without "attempts = attempts + 1":
-- the runner counts failures itself and resets the count when a step goes
-- out or the enrollment just waits.
create or replace function public.claim_due_enrollments(max_rows integer default 50, lease_seconds integer default 300)
returns setof public.journey_enrollments
language plpgsql security definer set search_path = ''
as $$
begin
  return query
  with due as (
    select e.id
    from public.journey_enrollments e
    join public.journeys j on j.id = e.journey_id
    where e.state = 'active' and j.status = 'active'
      and e.next_send_at is not null and e.next_send_at <= now()
      and (e.locked_until is null or e.locked_until < now())
    order by e.next_send_at
    limit greatest(1, least(coalesce(max_rows, 50), 500))
    for update of e skip locked
  )
  update public.journey_enrollments e
  set locked_until = now() + make_interval(secs => greatest(30, least(coalesce(lease_seconds, 300), 3600)))
  from due
  where e.id = due.id
  returning e.*;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Paid enrichment reservations
-- ---------------------------------------------------------------------------

create table if not exists public.enrichment_reservations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  credits integer not null check (credits > 0),
  created_at timestamptz not null default now(),
  -- A worker that died keeps its credits held until then.
  expires_at timestamptz not null default now() + interval '1 hour'
);
create index if not exists enrichment_reservations_ws_idx on public.enrichment_reservations (workspace_id, expires_at);
alter table public.enrichment_reservations enable row level security;

-- Reserves up to `wanted` paid credits for one lookup, under a lock on the
-- workspace's lead settings, so concurrent jobs can't pass the monthly cap.
-- No row: paid lookups are off or the cap is used up.
create function public.reserve_paid_enrichment(ws uuid, wanted integer)
returns table (reservation_id uuid, credits integer)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  s public.lead_settings;
  spent integer;
  held integer;
  granted integer;
  rid uuid;
begin
  if wanted is null or wanted <= 0 then
    return;
  end if;
  select * into s from public.lead_settings where workspace_id = ws for update;
  if s.workspace_id is null or not s.allow_paid_lookups then
    return;
  end if;
  delete from public.enrichment_reservations r where r.workspace_id = ws and r.expires_at <= now();
  spent := public.enrichment_paid_this_month(ws);
  select coalesce(sum(r.credits), 0) into held from public.enrichment_reservations r where r.workspace_id = ws;
  granted := least(wanted, greatest(0, s.monthly_paid_cap_credits - spent - held));
  if granted <= 0 then
    return;
  end if;
  insert into public.enrichment_reservations (workspace_id, credits) values (ws, granted) returning id into rid;
  return query select rid, granted;
end;
$$;

create function public.release_paid_enrichment(reservation uuid)
returns void
language sql security definer set search_path = ''
as $$
  delete from public.enrichment_reservations where id = reservation
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.ad_account_daily_spend, public.post_channel_claims, public.outreach_bridge_holds,
  public.enrichment_reservations from anon, authenticated;
grant all on public.ad_account_daily_spend, public.post_channel_claims, public.outreach_bridge_holds,
  public.enrichment_reservations to service_role;
grant select on public.ad_account_daily_spend to authenticated;

revoke all on function
  public.ads_claim_launch(uuid, uuid), public.ads_launch_still_ok(uuid, uuid),
  public.ads_release_launch(uuid, uuid, text), public.ads_hold_launch(uuid, uuid, text),
  public.clear_ad_launch_hold(uuid, boolean), public.ad_campaigns_launch_reset(),
  public.ads_record_spend_status(uuid, text),
  public.network_label(text), public.claim_due_post(interval), public.begin_post_channel(uuid, uuid, text, interval),
  public.record_post_channel(uuid, jsonb), public.settle_post(uuid), public.finish_post(uuid, uuid),
  public.resolve_outreach_send(uuid, boolean),
  public.reserve_paid_enrichment(uuid, integer), public.release_paid_enrichment(uuid)
  from public, anon, authenticated;

grant execute on function
  public.ads_claim_launch(uuid, uuid), public.ads_launch_still_ok(uuid, uuid),
  public.ads_release_launch(uuid, uuid, text), public.ads_hold_launch(uuid, uuid, text),
  public.ads_record_spend_status(uuid, text),
  public.network_label(text), public.claim_due_post(interval), public.begin_post_channel(uuid, uuid, text, interval),
  public.record_post_channel(uuid, jsonb), public.settle_post(uuid), public.finish_post(uuid, uuid),
  public.reserve_paid_enrichment(uuid, integer), public.release_paid_enrichment(uuid)
  to service_role;
grant execute on function public.clear_ad_launch_hold(uuid, boolean), public.resolve_outreach_send(uuid, boolean)
  to authenticated, service_role;
