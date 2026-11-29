-- Outreach sending without infrastructure for customers: climbOS managed
-- sending by default, or the workspace's own Gmail or Outlook mailbox.
--
-- Customers never see bridge URLs, tokens or app passwords. Two ways to send:
--
-- 1. Managed sending (default). The platform admin configures, once, the
--    shared OpenOutreach bridge (infra/openoutreach/; URL and token sealed with
--    CONNECTIONS_KEY in outreach_managed_service) and a pool of sending
--    mailboxes (outreach_pool_mailboxes, app passwords sealed the same way).
--    Every workspace's approved batches go through it. Messages show
--    "<sender name> via climbOS" and end with the workspace's own postal
--    address. The bridge namespaces every batch by workspace, and an opt-out
--    or bounce on managed mail goes on the platform-wide suppression list
--    (outreach_platform_suppressions), which every channel checks.
-- 2. Own mailbox (optional). An owner connects Gmail or Outlook with one click
--    (OAuth; the refresh token is sealed in connections, providers 'gmail' and
--    'outlook'). The worker then sends that workspace's batches through the
--    Gmail API or Microsoft Graph, with the same limits, footer and stops.
--
-- The sender name, postal address and time zone come from the business profile
-- (business_profiles.sender_name, postal_address, time_zone, added by the
-- admin scope migration). They are read with to_jsonb() so this migration and
-- its functions work before or after those columns exist; until there is a
-- postal address, approval asks for one. The sender name falls back to the
-- workspace name.
--
-- An approval now also pins the channel and the sending address, so a batch
-- approved for managed sending never goes out from someone's Gmail, or the
-- other way round. The per-workspace OpenOutreach connection is removed.

-- ---------------------------------------------------------------------------
-- Platform: the managed service, its mailbox pool, platform-wide suppressions
-- ---------------------------------------------------------------------------

create table public.outreach_managed_service (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  -- {"url": ..., "token": ...}, sealed by the admin console with CONNECTIONS_KEY.
  bridge_ciphertext text,
  -- The bridge's host name, for the console. Never the token.
  bridge_label text check (bridge_label is null or char_length(bridge_label) <= 200),
  -- What the bridge last said (no addresses beyond the pool's, no secrets).
  health jsonb not null default '{}' check (jsonb_typeof(health) = 'object'),
  last_checked_at timestamptz,
  last_error text check (last_error is null or char_length(last_error) <= 1000),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.outreach_managed_service (id) values (true) on conflict (id) do nothing;

create table public.outreach_pool_mailboxes (
  id uuid primary key default gen_random_uuid(),
  address text not null unique
    check (address = lower(address) and char_length(address) <= 320 and address ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  -- Shown when a message has no workspace name (it always should).
  display_name text check (display_name is null or char_length(display_name) between 1 and 120),
  -- The mailbox's app password, sealed with CONNECTIONS_KEY. The worker opens it
  -- only to hand it to the bridge when credentials_version moves past bridge_version.
  password_ciphertext text,
  credentials_version integer not null default 1 check (credentials_version >= 1),
  bridge_version integer not null default 0 check (bridge_version >= 0),
  -- Defaults are Google Workspace's (what OpenOutSend assumes).
  smtp_host text check (smtp_host is null or smtp_host ~ '^[A-Za-z0-9.-]{1,253}$'),
  smtp_port integer check (smtp_port is null or smtp_port between 1 and 65535),
  imap_host text check (imap_host is null or imap_host ~ '^[A-Za-z0-9.-]{1,253}$'),
  imap_port integer check (imap_port is null or imap_port between 1 and 65535),
  -- First contacts a day at most; the warm-up stage and OpenOutSend's own
  -- measured ramp can only lower it (packages/leads/src/outreach.ts).
  daily_cap integer not null default 30 check (daily_cap between 1 and 200),
  warmup_stage integer not null default 1 check (warmup_stage between 1 and 5),
  stage_changed_at timestamptz not null default now(),
  status text not null default 'active' check (status in ('active', 'paused', 'retired')),
  status_reason text check (status_reason is null or char_length(status_reason) <= 300),
  health jsonb not null default '{}' check (jsonb_typeof(health) = 'object'),
  last_synced_at timestamptz,
  last_error text check (last_error is null or char_length(last_error) <= 1000),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Addresses or domains no climbOS outreach may email, in any workspace or channel.
create table public.outreach_platform_suppressions (
  value text primary key check (value = lower(value) and char_length(value) between 3 and 320 and value !~ '\s'),
  reason text check (reason is null or char_length(reason) <= 200),
  source text not null default 'admin' check (source in ('admin', 'opt_out', 'bounce')),
  -- Where it came from, for staff only.
  workspace_id uuid references public.workspaces (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.outreach_managed_service enable row level security;
alter table public.outreach_pool_mailboxes enable row level security;
alter table public.outreach_platform_suppressions enable row level security;
-- No policies: staff use the admin_* functions below, the worker the service role.

-- Platform limits. outreach_daily_max is shared with the admin scope migration
-- (same key and default); outreach_daily_default is what a workspace gets until
-- its owner picks a number.
insert into public.platform_settings (key, value) values
  ('outreach_daily_default', '10'),
  ('outreach_daily_max', '100')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Batches and people: the channel, and what own-mailbox sending tracks
-- ---------------------------------------------------------------------------

alter table public.outreach_batches
  add column channel text check (channel is null or channel in ('managed', 'gmail', 'outlook')),
  -- The connected mailbox for gmail/outlook; null for managed sending.
  add column sender_address text check (sender_address is null or char_length(sender_address) <= 320);

alter table public.outreach_items
  -- The mailbox the thread went out from (a pool box, or the workspace's own).
  add column sent_from text check (sent_from is null or char_length(sent_from) <= 320),
  -- Own mailbox: how many of the batch's emails this person has had, when the
  -- next is due, the provider's thread (Gmail threadId, Graph conversationId)
  -- and the Message-IDs sent, for In-Reply-To and References.
  add column steps_sent integer not null default 0 check (steps_sent between 0 and 3),
  add column next_send_at timestamptz,
  add column thread_ref text check (thread_ref is null or char_length(thread_ref) <= 500),
  add column message_ids text[] not null default '{}' check (cardinality(message_ids) <= 3),
  add column checked_at timestamptz;
create index outreach_items_due_idx on public.outreach_items (workspace_id, next_send_at)
  where status = 'emailed' and next_send_at is not null;
create index outreach_items_sent_from_idx on public.outreach_items (sent_from, emailed_at)
  where sent_from is not null;
create index outreach_items_email_pushed_idx on public.outreach_items (email, pushed_at)
  where pushed_at is not null;

-- The per-workspace OpenOutreach copy is gone: customers no longer run
-- infrastructure. Its sealed URL and token go with it.
delete from public.connections where provider = 'openoutreach';

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create function public.outreach_platform_limit(k text, fallback integer)
returns integer
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select case when jsonb_typeof(s.value) = 'number' then trunc((s.value #>> '{}')::numeric)::integer end
    from public.platform_settings s where s.key = k
  ), fallback)
$$;

-- The new people a day a workspace may contact: its owner's choice (or the
-- platform default), never above the platform maximum.
create function public.outreach_daily_limit(ws uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select greatest(1, least(
    coalesce((select s.daily_limit from public.outreach_settings s where s.workspace_id = ws),
             public.outreach_platform_limit('outreach_daily_default', 10)),
    public.outreach_platform_limit('outreach_daily_max', 100)))
$$;

-- Who a workspace's outreach is from: the business profile's sender name (or
-- the workspace name), its postal address (or null) and its time zone (or null).
create function public.outreach_sender(ws uuid)
returns table (sender_name text, postal_address text, time_zone text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  bp jsonb;
  ws_name text;
begin
  select to_jsonb(b) into bp from public.business_profiles b where b.workspace_id = ws;
  select w.name into ws_name from public.workspaces w where w.id = ws;
  sender_name := coalesce(nullif(btrim(bp ->> 'sender_name'), ''), ws_name);
  postal_address := nullif(btrim(bp ->> 'postal_address'), '');
  time_zone := nullif(btrim(bp ->> 'time_zone'), '');
  return next;
end;
$$;

-- The workspace's connected own mailbox (Gmail or Outlook), if any.
create function public.outreach_own_mailbox(ws uuid)
returns table (connection_id uuid, provider text, address text, status public.connection_status, last_error text)
language sql stable security definer set search_path = ''
as $$
  select c.id, c.provider, c.external_id, c.status, c.last_error
  from public.connections c
  where c.workspace_id = ws and c.provider in ('gmail', 'outlook')
    and c.status <> 'revoked' and c.secret_ciphertext is not null
  order by c.updated_at desc
  limit 1
$$;

-- True when managed sending can take new batches: switched on, a bridge, and an active mailbox.
create function public.outreach_managed_available()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select s.enabled and s.bridge_ciphertext is not null
      and exists (select 1 from public.outreach_pool_mailboxes m where m.status = 'active' and m.password_ciphertext is not null)
    from public.outreach_managed_service s where s.id
  ), false)
$$;

create function public.outreach_platform_suppressed(email text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.outreach_platform_suppressions p
    where p.value = lower(btrim(email)) or p.value = lower(split_part(btrim(email), '@', 2)))
$$;

-- What the customer's Outreach page shows: how mail goes out and the limits.
-- Nothing technical: no bridge, no pool, no health beyond "reconnect".
create function public.outreach_sending(ws uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  own record;
  f record;
begin
  if not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  select * into own from public.outreach_own_mailbox(ws);
  select * into f from public.outreach_sender(ws);
  return jsonb_build_object(
    'mode', case when own.provider is not null then 'own' when public.outreach_managed_available() then 'managed' else 'unavailable' end,
    'provider', own.provider,
    'address', own.address,
    'needs_reconnect', own.provider is not null and own.status <> 'connected',
    'managed_available', public.outreach_managed_available(),
    'daily_limit', public.outreach_daily_limit(ws),
    'daily_default', public.outreach_platform_limit('outreach_daily_default', 10),
    'daily_max', public.outreach_platform_limit('outreach_daily_max', 100),
    'sender_name', f.sender_name,
    'postal_address', f.postal_address,
    'has_postal_address', f.postal_address is not null);
end;
$$;

-- ---------------------------------------------------------------------------
-- The approval hash now covers the channel, the sending address and the
-- business-profile footer (replaces the earlier definition)
-- ---------------------------------------------------------------------------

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
      select jsonb_agg(jsonb_build_array(i.id, i.contact_id, i.email, i.vars) order by i.id)
      from public.outreach_items i where i.batch_id = ob.id
    ), '[]'::jsonb)
  )::text, 'UTF8')), 'hex')
  from public.outreach_batches ob
  cross join lateral public.outreach_sender(ob.workspace_id) f
  where ob.id = b
$$;

-- Expires every waiting outreach request in a workspace (the sender or the way it sends changed).
create function public.expire_workspace_outreach_approvals(ws uuid, why text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  b uuid;
begin
  for b in select id from public.outreach_batches where workspace_id = ws and status = 'pending' loop
    perform public.expire_outreach_approval(b, why);
  end loop;
end;
$$;

-- The footer is part of every message: a new sender name, address (or, with no
-- sender name, a renamed workspace) expires waiting requests. Approved batches
-- keep their hash, stop matching, and the worker holds them.
create function public.outreach_profile_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if (to_jsonb(new) ->> 'sender_name', to_jsonb(new) ->> 'postal_address')
     is distinct from (to_jsonb(old) ->> 'sender_name', to_jsonb(old) ->> 'postal_address') then
    perform public.expire_workspace_outreach_approvals(new.workspace_id, 'The sender details changed after the request.');
  end if;
  return new;
end;
$$;
create trigger business_profiles_outreach_changed after update on public.business_profiles
  for each row execute function public.outreach_profile_changed();

create function public.outreach_workspace_renamed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.name is distinct from old.name and not exists (
    select 1 from public.business_profiles b
    where b.workspace_id = new.id and nullif(btrim(to_jsonb(b) ->> 'sender_name'), '') is not null) then
    perform public.expire_workspace_outreach_approvals(new.id, 'The sender name changed after the request.');
  end if;
  return new;
end;
$$;
create trigger workspaces_outreach_renamed after update of name on public.workspaces
  for each row execute function public.outreach_workspace_renamed();

-- ---------------------------------------------------------------------------
-- Approval (replaces the earlier definition)
-- ---------------------------------------------------------------------------

create or replace function public.request_outreach_approval(b uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  ob public.outreach_batches;
  f record;
  own record;
  problem text;
  n integer;
  steps_n integer;
  lim integer;
  ch text;
  addr text;
  how text;
  appr uuid;
  h text;
begin
  select * into ob from public.outreach_batches where id = b for update;
  if ob.id is null or not public.is_workspace_member(ob.workspace_id) then
    raise exception 'Batch not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ob.workspace_id) then
    raise exception 'Only owners and editors can ask to send outreach.' using errcode = '42501';
  end if;
  if ob.status not in ('draft', 'pending') then
    raise exception 'This batch was already decided.' using errcode = 'P0001';
  end if;
  problem := public.outreach_steps_problem(ob.steps);
  if problem is not null then
    raise exception '%', problem using errcode = 'P0001';
  end if;
  select * into f from public.outreach_sender(ob.workspace_id);
  if f.postal_address is null then
    raise exception 'Add your business''s postal address in Business profile first. The law needs it in every outreach email.' using errcode = 'P0001';
  end if;

  select * into own from public.outreach_own_mailbox(ob.workspace_id);
  if own.provider is not null then
    if own.status <> 'connected' then
      raise exception 'Reconnect your % mailbox first.', case own.provider when 'gmail' then 'Gmail' else 'Outlook' end using errcode = 'P0001';
    end if;
    ch := own.provider;
    addr := own.address;
  elsif public.outreach_managed_available() then
    ch := 'managed';
    addr := null;
  else
    raise exception 'Outreach sending isn''t available yet. Connect your Gmail or Outlook mailbox, or try again later.' using errcode = 'P0001';
  end if;

  perform public.expire_outreach_approval(b, 'Replaced by a newer request.');

  -- People put on the do-not-contact list (this workspace's, or climbOS's) since the batch was built leave it now.
  delete from public.outreach_items i
  where i.batch_id = b and (
    exists (select 1 from public.suppressions x
            where x.workspace_id = ob.workspace_id and (x.value = i.email or x.value = split_part(i.email, '@', 2)))
    or public.outreach_platform_suppressed(i.email));

  select count(*) into n from public.outreach_items where batch_id = b;
  if n = 0 then
    raise exception 'No one is left in this batch.' using errcode = 'P0001';
  end if;
  update public.outreach_batches set channel = ch, sender_address = addr where id = b;
  steps_n := jsonb_array_length(ob.steps);
  lim := public.outreach_daily_limit(ob.workspace_id);
  how := case ch
    when 'managed' then 'through climbOS managed sending, shown as "' || f.sender_name || ' via climbOS"'
    else 'from ' || addr || ' (' || case ch when 'gmail' then 'Gmail' else 'Outlook' end || ')'
  end;
  h := public.outreach_batch_hash(b);
  insert into public.approvals (workspace_id, kind, title, summary, payload, payload_hash, requested_by)
  values (ob.workspace_id, 'outreach.email', 'Send outreach: ' || ob.name,
    'Email ' || n || ' business ' || case when n = 1 then 'contact' else 'contacts' end
      || ' ' || how || ': ' || steps_n || ' '
      || case when steps_n = 1 then 'email' else 'emails' end || ' each at most, stopping as soon as someone replies. '
      || 'At most ' || lim || ' new people a day. Every email ends with your postal address and a way to opt out.',
    jsonb_build_object('batch_id', b, 'content_hash', h, 'people', n, 'steps', ob.steps,
      'channel', ch, 'sender_address', addr,
      'sender_name', f.sender_name, 'postal_address', f.postal_address, 'daily_limit', lim),
    h, (select auth.uid()))
  returning id into appr;
  update public.outreach_batches set status = 'pending', approval_id = appr where id = b;
  perform public.write_audit(ob.workspace_id, 'outreach.approval_requested', 'outreach_batch', b::text,
    jsonb_build_object('approval_id', appr, 'content_hash', h, 'people', n, 'channel', ch));
  return appr;
end;
$$;

-- ---------------------------------------------------------------------------
-- Own mailbox: connect and disconnect (owners only; the token is sealed by the app)
-- ---------------------------------------------------------------------------

create function public.save_outreach_mailbox(ws uuid, provider_in text, address_in text, scopes_in text[], secret text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  addr text := lower(btrim(coalesce(address_in, '')));
  cid uuid;
begin
  if not public.is_workspace_owner(ws) then
    raise exception 'Only the workspace owner can connect a mailbox for outreach.' using errcode = '42501';
  end if;
  if provider_in is null or provider_in not in ('gmail', 'outlook') then
    raise exception 'Unknown mailbox provider.' using errcode = '22023';
  end if;
  if addr !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(addr) > 320 then
    raise exception 'The mailbox didn''t give an email address.' using errcode = '22023';
  end if;
  if coalesce(secret, '') = '' then
    raise exception 'The mailbox didn''t give a token.' using errcode = '22023';
  end if;
  -- One own mailbox per workspace.
  delete from public.connections
  where workspace_id = ws and provider in ('gmail', 'outlook')
    and not (provider = provider_in and external_id = addr);
  insert into public.connections (workspace_id, provider, external_id, account_label, scopes, secret_ciphertext, settings, connected_by, status)
  values (ws, provider_in, addr, addr, coalesce(scopes_in, '{}'), secret, '{}', (select auth.uid()), 'connected')
  on conflict (workspace_id, provider, external_id) do update set
    secret_ciphertext = excluded.secret_ciphertext, scopes = excluded.scopes, account_label = excluded.account_label,
    connected_by = excluded.connected_by, status = 'connected', last_error = null, updated_at = now()
  returning id into cid;
  perform public.expire_workspace_outreach_approvals(ws, 'The sending mailbox changed after the request.');
  perform public.write_audit(ws, 'outreach.mailbox_connected', 'connection', cid::text,
    jsonb_build_object('provider', provider_in));
  return cid;
end;
$$;

create function public.disconnect_outreach_mailbox(ws uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  if not public.is_workspace_owner(ws) then
    raise exception 'Only the workspace owner can disconnect the outreach mailbox.' using errcode = '42501';
  end if;
  delete from public.connections where workspace_id = ws and provider in ('gmail', 'outlook');
  get diagnostics n = row_count;
  if n > 0 then
    perform public.expire_workspace_outreach_approvals(ws, 'The sending mailbox changed after the request.');
    perform public.write_audit(ws, 'outreach.mailbox_disconnected', 'connection', null, '{}');
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Admin console: the managed service, the pool, limits, platform suppressions
-- ---------------------------------------------------------------------------

create function public.admin_outreach_overview()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  s public.outreach_managed_service;
begin
  perform public.require_platform_admin();
  select * into s from public.outreach_managed_service where id;
  return jsonb_build_object(
    'service', jsonb_build_object(
      'enabled', coalesce(s.enabled, false),
      'configured', s.bridge_ciphertext is not null,
      'bridge_label', s.bridge_label,
      'health', coalesce(s.health, '{}'::jsonb),
      'last_checked_at', s.last_checked_at,
      'last_error', s.last_error,
      'updated_at', s.updated_at,
      'available', public.outreach_managed_available()),
    'limits', jsonb_build_object(
      'default', public.outreach_platform_limit('outreach_daily_default', 10),
      'max', public.outreach_platform_limit('outreach_daily_max', 100)),
    'mailboxes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id, 'address', m.address, 'display_name', m.display_name,
        'has_password', m.password_ciphertext is not null,
        'connected', m.bridge_version >= m.credentials_version,
        'smtp_host', m.smtp_host, 'smtp_port', m.smtp_port, 'imap_host', m.imap_host, 'imap_port', m.imap_port,
        'daily_cap', m.daily_cap, 'warmup_stage', m.warmup_stage, 'stage_changed_at', m.stage_changed_at,
        'status', m.status, 'status_reason', m.status_reason, 'health', m.health,
        'last_synced_at', m.last_synced_at, 'last_error', m.last_error,
        'sent_today', (select count(*) from public.outreach_items i where i.sent_from = m.address
                       and i.emailed_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'),
        'sent_7d', (select count(*) from public.outreach_items i where i.sent_from = m.address and i.emailed_at > now() - interval '7 days'),
        'bounced_7d', (select count(*) from public.outreach_items i where i.sent_from = m.address and i.status = 'bounced' and i.updated_at > now() - interval '7 days'),
        'replied_7d', (select count(*) from public.outreach_items i where i.sent_from = m.address and i.status = 'replied' and i.updated_at > now() - interval '7 days'),
        'opted_out_7d', (select count(*) from public.outreach_items i where i.sent_from = m.address and i.status = 'opted_out' and i.updated_at > now() - interval '7 days'))
        order by m.status, m.address)
      from public.outreach_pool_mailboxes m
    ), '[]'::jsonb),
    'usage', jsonb_build_object(
      'workspaces_managed', (select count(distinct b.workspace_id) from public.outreach_batches b
                             where b.channel = 'managed' and b.status in ('approved', 'sending')),
      'workspaces_own', (select count(distinct c.workspace_id) from public.connections c where c.provider in ('gmail', 'outlook')),
      'own_needing_reconnect', (select count(*) from public.connections c where c.provider in ('gmail', 'outlook') and c.status = 'error'),
      'managed_waiting', (select count(*) from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id
                          where b.channel = 'managed' and i.status = 'pushed'),
      'managed_sent_today', (select count(*) from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id
                             where b.channel = 'managed' and i.emailed_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'),
      'platform_suppressions', (select count(*) from public.outreach_platform_suppressions)),
    'suppressions', coalesce((
      select jsonb_agg(jsonb_build_object('value', p.value, 'reason', p.reason, 'source', p.source, 'created_at', p.created_at)
        order by p.created_at desc)
      from (select * from public.outreach_platform_suppressions order by created_at desc limit 100) p
    ), '[]'::jsonb));
end;
$$;

-- bridge_ciphertext_in: null keeps the saved bridge; clear_bridge removes it.
create function public.admin_set_outreach_service(enabled_in boolean, bridge_ciphertext_in text default null,
  bridge_label_in text default null, clear_bridge boolean default false)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
  s public.outreach_managed_service;
begin
  if bridge_label_in is not null and char_length(bridge_label_in) > 200 then
    raise exception 'The bridge label is too long.' using errcode = '22023';
  end if;
  update public.outreach_managed_service set
    bridge_ciphertext = case when clear_bridge then null else coalesce(nullif(bridge_ciphertext_in, ''), bridge_ciphertext) end,
    bridge_label = case when clear_bridge then null when nullif(bridge_ciphertext_in, '') is not null then bridge_label_in else bridge_label end,
    health = case when clear_bridge or nullif(bridge_ciphertext_in, '') is not null then '{}'::jsonb else health end,
    last_error = case when clear_bridge or nullif(bridge_ciphertext_in, '') is not null then null else last_error end,
    updated_by = me, updated_at = now()
  where id
  returning * into s;
  update public.outreach_managed_service set enabled = coalesce(enabled_in, false) and s.bridge_ciphertext is not null where id;
  perform public.write_platform_audit(null, 'admin.outreach_service_changed', 'outreach_service', null,
    jsonb_build_object('enabled', coalesce(enabled_in, false) and s.bridge_ciphertext is not null,
      'bridge_changed', clear_bridge or nullif(bridge_ciphertext_in, '') is not null));
end;
$$;

create function public.admin_set_outreach_limits(default_in integer, max_in integer)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
begin
  if default_in is null or max_in is null or default_in not between 1 and 100 or max_in not between 1 and 100 then
    raise exception 'Daily limits are whole numbers from 1 to 100.' using errcode = '22023';
  end if;
  if default_in > max_in then
    raise exception 'The default can''t be above the maximum.' using errcode = '22023';
  end if;
  insert into public.platform_settings (key, value, updated_by, updated_at) values
    ('outreach_daily_default', to_jsonb(default_in), me, now()),
    ('outreach_daily_max', to_jsonb(max_in), me, now())
  on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  perform public.write_platform_audit(null, 'admin.outreach_limits_changed', 'platform_setting', 'outreach_daily_max',
    jsonb_build_object('default', default_in, 'max', max_in));
end;
$$;

-- Adds a pool mailbox (id_in null) or changes one. password_ciphertext_in null
-- keeps the saved password; a new one moves credentials_version so the worker
-- hands it to the bridge, which checks it with an SMTP login.
create function public.admin_save_pool_mailbox(
  id_in uuid, address_in text, display_in text, password_ciphertext_in text,
  smtp_host_in text, smtp_port_in integer, imap_host_in text, imap_port_in integer,
  daily_cap_in integer, warmup_stage_in integer, status_in text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
  m public.outreach_pool_mailboxes;
  addr text := lower(btrim(coalesce(address_in, '')));
  mid uuid;
begin
  if status_in is null or status_in not in ('active', 'paused', 'retired') then
    raise exception 'Pick a status.' using errcode = '22023';
  end if;
  if daily_cap_in is null or daily_cap_in not between 1 and 200 then
    raise exception 'The daily cap is a whole number from 1 to 200.' using errcode = '22023';
  end if;
  if warmup_stage_in is null or warmup_stage_in not between 1 and 5 then
    raise exception 'The warm-up stage is 1 to 5.' using errcode = '22023';
  end if;
  if id_in is null then
    if addr !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(addr) > 320 then
      raise exception 'Enter the mailbox''s email address.' using errcode = '22023';
    end if;
    if nullif(password_ciphertext_in, '') is null then
      raise exception 'Enter the mailbox''s app password.' using errcode = '22023';
    end if;
    if exists (select 1 from public.outreach_pool_mailboxes where address = addr) then
      raise exception 'That mailbox is already in the pool.' using errcode = '23505';
    end if;
    insert into public.outreach_pool_mailboxes (address, display_name, password_ciphertext, smtp_host, smtp_port,
      imap_host, imap_port, daily_cap, warmup_stage, status, created_by)
    values (addr, nullif(btrim(display_in), ''), password_ciphertext_in, nullif(btrim(smtp_host_in), ''), smtp_port_in,
      nullif(btrim(imap_host_in), ''), imap_port_in, daily_cap_in, warmup_stage_in, status_in, me)
    returning id into mid;
    perform public.write_platform_audit(null, 'admin.pool_mailbox_added', 'outreach_pool_mailbox', mid::text,
      jsonb_build_object('address', addr, 'daily_cap', daily_cap_in, 'warmup_stage', warmup_stage_in));
    return mid;
  end if;

  select * into m from public.outreach_pool_mailboxes where id = id_in for update;
  if m.id is null then
    raise exception 'Mailbox not found.' using errcode = 'P0002';
  end if;
  update public.outreach_pool_mailboxes set
    display_name = nullif(btrim(display_in), ''),
    password_ciphertext = coalesce(nullif(password_ciphertext_in, ''), password_ciphertext),
    credentials_version = credentials_version + case
      when nullif(password_ciphertext_in, '') is not null
        or (nullif(btrim(smtp_host_in), ''), smtp_port_in, nullif(btrim(imap_host_in), ''), imap_port_in)
           is distinct from (smtp_host, smtp_port, imap_host, imap_port) then 1 else 0 end,
    smtp_host = nullif(btrim(smtp_host_in), ''), smtp_port = smtp_port_in,
    imap_host = nullif(btrim(imap_host_in), ''), imap_port = imap_port_in,
    daily_cap = daily_cap_in,
    warmup_stage = warmup_stage_in,
    stage_changed_at = case when warmup_stage_in <> warmup_stage then now() else stage_changed_at end,
    status = status_in,
    status_reason = case when status_in <> status then 'Changed by staff.' else status_reason end,
    updated_at = now()
  where id = id_in;
  perform public.write_platform_audit(null, 'admin.pool_mailbox_changed', 'outreach_pool_mailbox', id_in::text,
    jsonb_build_object('address', m.address, 'daily_cap', daily_cap_in, 'warmup_stage', warmup_stage_in, 'status', status_in,
      'password_changed', nullif(password_ciphertext_in, '') is not null));
  return id_in;
end;
$$;

create function public.admin_add_platform_suppression(value_in text, reason_in text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin();
  v text := lower(btrim(coalesce(value_in, '')));
begin
  if char_length(v) not between 3 and 320 or v ~ '\s' or (position('@' in v) = 0 and position('.' in v) = 0) then
    raise exception 'Enter an email address or a domain.' using errcode = '22023';
  end if;
  insert into public.outreach_platform_suppressions (value, reason, source, created_by)
  values (v, left(nullif(btrim(reason_in), ''), 200), 'admin', me)
  on conflict (value) do update set reason = coalesce(excluded.reason, outreach_platform_suppressions.reason);
  perform public.write_platform_audit(null, 'admin.platform_suppression_added', 'outreach_platform_suppression', v, '{}');
end;
$$;

create function public.admin_remove_platform_suppression(value_in text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
begin
  delete from public.outreach_platform_suppressions where value = lower(btrim(coalesce(value_in, '')));
  perform public.write_platform_audit(null, 'admin.platform_suppression_removed', 'outreach_platform_suppression',
    lower(btrim(coalesce(value_in, ''))), '{}');
end;
$$;

-- Asks the worker for a health check of the managed service now (it also runs every 10 minutes).
create function public.admin_outreach_check_now()
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  if not exists (select 1 from pg_catalog.pg_namespace where nspname = 'graphile_worker') then
    return false;
  end if;
  -- Dynamic SQL so this compiles (and tests run) without Graphile's schema.
  execute 'select graphile_worker.add_job(identifier => $1, payload => $2, max_attempts => 1, job_key => $3)'
    using 'openoutreach_sync', json_build_object('managed_check', true), 'outreach_managed_check';
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.outreach_managed_service, public.outreach_pool_mailboxes, public.outreach_platform_suppressions
  from anon, authenticated;
grant all on public.outreach_managed_service, public.outreach_pool_mailboxes, public.outreach_platform_suppressions
  to service_role;

revoke all on function
  public.outreach_platform_limit(text, integer), public.outreach_daily_limit(uuid), public.outreach_sender(uuid),
  public.outreach_own_mailbox(uuid), public.outreach_managed_available(), public.outreach_platform_suppressed(text),
  public.outreach_sending(uuid), public.expire_workspace_outreach_approvals(uuid, text),
  public.outreach_profile_changed(), public.outreach_workspace_renamed(),
  public.save_outreach_mailbox(uuid, text, text, text[], text), public.disconnect_outreach_mailbox(uuid),
  public.admin_outreach_overview(), public.admin_set_outreach_service(boolean, text, text, boolean),
  public.admin_set_outreach_limits(integer, integer),
  public.admin_save_pool_mailbox(uuid, text, text, text, text, integer, text, integer, integer, integer, text),
  public.admin_add_platform_suppression(text, text), public.admin_remove_platform_suppression(text),
  public.admin_outreach_check_now()
  from public, anon;

grant execute on function
  public.outreach_sending(uuid), public.save_outreach_mailbox(uuid, text, text, text[], text),
  public.disconnect_outreach_mailbox(uuid),
  public.admin_outreach_overview(), public.admin_set_outreach_service(boolean, text, text, boolean),
  public.admin_set_outreach_limits(integer, integer),
  public.admin_save_pool_mailbox(uuid, text, text, text, text, integer, text, integer, integer, integer, text),
  public.admin_add_platform_suppression(text, text), public.admin_remove_platform_suppression(text),
  public.admin_outreach_check_now()
  to authenticated;
grant execute on function
  public.outreach_platform_limit(text, integer), public.outreach_daily_limit(uuid), public.outreach_sender(uuid),
  public.outreach_own_mailbox(uuid), public.outreach_managed_available(), public.outreach_platform_suppressed(text),
  public.outreach_sending(uuid), public.expire_workspace_outreach_approvals(uuid, text)
  to service_role;
