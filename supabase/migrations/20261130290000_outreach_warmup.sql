-- climbOS outreach engine, part 4: warm-up, behind the staff-only platform
-- switch outreach_warmup_enabled (default false, like outreach_managed_enabled;
-- off until the owner's legal review).
--
-- The warm-up network is the mailboxes of climbOS workspaces whose owners
-- opted in (each mailbox on its own, with the wording they agreed to kept),
-- plus seed mailboxes staff connect (outreach_seed_mailboxes). Mailboxes send
-- each other short, ordinary emails (no links, nothing about anyone's
-- business), and the receiving mailbox opens them, marks some important,
-- moves any out of spam and replies to some. Pairing spreads across
-- workspaces and providers, never pairs two mailboxes on the same domain, and
-- keeps each mailbox's daily caps (apps/worker/src/outreach/warmup.ts,
-- packages/outreach/src/warmup.ts). Warm-up mail never reaches the Unibox.
--
-- Nothing here runs while the switch is off: the worker checks it first, and
-- set_outreach_warmup() refuses to switch a mailbox on.

-- ---------------------------------------------------------------------------
-- 1. Seed mailboxes (platform, staff only)
-- ---------------------------------------------------------------------------

create table public.outreach_seed_mailboxes (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('gmail', 'outlook', 'yahoo')),
  address text not null unique check (address = lower(address) and char_length(address) <= 320 and address ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  -- warmup: part of the warm-up network; placement: receives inbox placement tests; dmarc: receives DMARC aggregate reports.
  purposes text[] not null default '{placement}' check (purposes <@ array['warmup', 'placement', 'dmarc'] and cardinality(purposes) >= 1),
  -- oauth: a Google or Microsoft sign-in (refresh token); imap: an app password for IMAP/SMTP (Yahoo). Staff only.
  auth text not null check (auth in ('oauth', 'imap')),
  -- Sealed with CONNECTIONS_KEY by the admin console: the refresh token, or {"password", "imap_host", "smtp_host"}.
  secret_ciphertext text not null,
  scopes text[] not null default '{}',
  status text not null default 'active' check (status in ('active', 'paused', 'error')),
  status_reason text check (status_reason is null or char_length(status_reason) <= 300),
  daily_cap integer not null default 40 check (daily_cap between 1 and 200),
  sync_cursor text check (sync_cursor is null or char_length(sync_cursor) <= 4000),
  last_checked_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.outreach_seed_mailboxes enable row level security;
-- No policies: staff use the admin functions, the worker the service role.

-- ---------------------------------------------------------------------------
-- 2. Warm-up emails
-- ---------------------------------------------------------------------------

create table public.outreach_warmup_sends (
  id uuid primary key default gen_random_uuid(),
  -- Exactly one sender and one recipient: a workspace mailbox or a seed.
  sender_id uuid references public.outreach_mailboxes (id) on delete cascade,
  sender_seed_id uuid references public.outreach_seed_mailboxes (id) on delete cascade,
  recipient_id uuid references public.outreach_mailboxes (id) on delete cascade,
  recipient_seed_id uuid references public.outreach_seed_mailboxes (id) on delete cascade,
  sender_workspace_id uuid references public.workspaces (id) on delete cascade,
  recipient_workspace_id uuid references public.workspaces (id) on delete cascade,
  -- One conversation (a first email and its replies).
  conversation uuid not null default gen_random_uuid(),
  parent_id uuid references public.outreach_warmup_sends (id) on delete cascade,
  -- How warm-up mail is recognised: the Message-ID climbOS minted. No marker header or code.
  rfc_message_id text not null unique check (char_length(rfc_message_id) <= 500),
  subject text not null check (char_length(subject) <= 200),
  status text not null default 'sending' check (status in ('sending', 'sent', 'failed', 'unknown')),
  provider_message_id text check (provider_message_id is null or char_length(provider_message_id) <= 500),
  provider_thread_id text check (provider_thread_id is null or char_length(provider_thread_id) <= 500),
  -- Where it landed in the recipient's mailbox, and what the recipient did.
  placement text check (placement is null or placement in ('inbox', 'spam', 'promotions', 'other', 'missing')),
  -- The copy in the recipient's mailbox (for engaging with it and replying in its thread).
  recipient_message_id text check (recipient_message_id is null or char_length(recipient_message_id) <= 500),
  recipient_thread_id text check (recipient_thread_id is null or char_length(recipient_thread_id) <= 500),
  rescued boolean not null default false,
  opened boolean not null default false,
  important boolean not null default false,
  reply_due_at timestamptz,
  replied_at timestamptz,
  checked_at timestamptz,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  check (num_nonnulls(sender_id, sender_seed_id) = 1 and num_nonnulls(recipient_id, recipient_seed_id) = 1)
);
create index outreach_warmup_sends_sender_idx on public.outreach_warmup_sends (sender_id, created_at desc);
create index outreach_warmup_sends_recipient_idx on public.outreach_warmup_sends (recipient_id, created_at desc);
create index outreach_warmup_sends_check_idx on public.outreach_warmup_sends (created_at) where placement is null and status = 'sent';
create index outreach_warmup_sends_reply_idx on public.outreach_warmup_sends (reply_due_at) where reply_due_at is not null and replied_at is null;

alter table public.outreach_warmup_sends enable row level security;
-- No policies: a workspace sees only its own mailboxes' numbers, through outreach_warmup_stats().

-- What an owner agreed to, word for word (shown on the opt-in dialog, packages/outreach WARMUP_CONSENT).
alter table public.outreach_mailboxes
  add column warmup_consent text check (warmup_consent is null or char_length(warmup_consent) <= 2000),
  -- When this mailbox's next warm-up email is due (the worker spreads them over the day).
  add column warmup_next_at timestamptz;
alter table public.outreach_seed_mailboxes add column warmup_next_at timestamptz;

-- ---------------------------------------------------------------------------
-- 3. Opting in
-- ---------------------------------------------------------------------------

-- Owners switch warm-up on or off for one mailbox. Switching on needs the
-- wording they agreed to; it's kept with who and when. While the platform
-- switch is off, nothing can be switched on.
create function public.set_outreach_warmup(mailbox uuid, enabled_in boolean, consent_in text default null, slow_in boolean default null, target_in integer default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  m public.outreach_mailboxes;
begin
  select * into m from public.outreach_mailboxes where id = mailbox for update;
  if m.id is null or not public.is_workspace_member(m.workspace_id) then raise exception 'Mailbox not found.' using errcode = 'P0002'; end if;
  if not public.is_workspace_owner(m.workspace_id) then raise exception 'Only the workspace owner can change warm-up.' using errcode = '42501'; end if;
  if enabled_in and not public.outreach_platform_flag('outreach_warmup_enabled') then
    raise exception 'Warm-up isn''t available yet.' using errcode = 'P0001';
  end if;
  if enabled_in and not m.warmup_enabled and char_length(btrim(coalesce(consent_in, ''))) < 40 then
    raise exception 'Read and agree to how warm-up works first.' using errcode = '22023';
  end if;
  if enabled_in and not ('modify' = any (m.capabilities)) then
    raise exception 'Sign in to this mailbox again so climbOS can move warm-up emails out of spam.' using errcode = 'P0001';
  end if;
  if target_in is not null and target_in not between 5 and 80 then raise exception 'The warm-up target is 5 to 80 emails a day.' using errcode = '22023'; end if;
  update public.outreach_mailboxes set
    warmup_enabled = coalesce(enabled_in, false),
    warmup_opted_in_at = case when enabled_in and not m.warmup_enabled then now() else warmup_opted_in_at end,
    warmup_opted_in_by = case when enabled_in and not m.warmup_enabled then (select auth.uid()) else warmup_opted_in_by end,
    warmup_consent = case when enabled_in and not m.warmup_enabled then left(btrim(consent_in), 2000) else warmup_consent end,
    warmup_started_at = case when enabled_in then coalesce(warmup_started_at, now()) else warmup_started_at end,
    warmup_slow = coalesce(slow_in, warmup_slow),
    warmup_target = coalesce(target_in, warmup_target),
    updated_at = now()
  where id = m.id;
  perform public.write_audit(m.workspace_id, case when enabled_in then 'outreach.warmup_on' else 'outreach.warmup_off' end, 'outreach_mailbox', m.id::text,
    jsonb_build_object('slow', coalesce(slow_in, m.warmup_slow), 'target', coalesce(target_in, m.warmup_target)));
end;
$$;

-- One mailbox's warm-up numbers (members): sent, where they landed, saved from spam, replies, per day for 30 days.
create function public.outreach_warmup_stats(mailbox uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  m public.outreach_mailboxes;
begin
  select * into m from public.outreach_mailboxes where id = mailbox;
  if m.id is null or not public.is_workspace_member(m.workspace_id) then raise exception 'Mailbox not found.' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'available', public.outreach_platform_flag('outreach_warmup_enabled'),
    'enabled', m.warmup_enabled,
    'started_at', m.warmup_started_at,
    'slow', m.warmup_slow,
    'target', m.warmup_target,
    'sent_14d', (select count(*) from public.outreach_warmup_sends w where w.sender_id = m.id and w.status = 'sent' and w.created_at > now() - interval '14 days'),
    'inbox_14d', (select count(*) from public.outreach_warmup_sends w where w.sender_id = m.id and w.placement in ('inbox', 'promotions') and w.created_at > now() - interval '14 days'),
    'spam_14d', (select count(*) from public.outreach_warmup_sends w where w.sender_id = m.id and w.placement = 'spam' and w.created_at > now() - interval '14 days'),
    'saved_14d', (select count(*) from public.outreach_warmup_sends w where w.sender_id = m.id and w.rescued and w.created_at > now() - interval '14 days'),
    'replies_14d', (select count(*) from public.outreach_warmup_sends w where w.parent_id is not null and w.recipient_id = m.id and w.status = 'sent' and w.created_at > now() - interval '14 days'),
    'received_14d', (select count(*) from public.outreach_warmup_sends w where w.recipient_id = m.id and w.status = 'sent' and w.created_at > now() - interval '14 days'),
    'daily', coalesce((
      select jsonb_agg(jsonb_build_object('day', d.day, 'sent', d.sent, 'inbox', d.inbox, 'spam', d.spam) order by d.day)
      from (
        select (w.created_at at time zone 'utc')::date as day, count(*) filter (where w.status = 'sent') as sent,
          count(*) filter (where w.placement in ('inbox', 'promotions')) as inbox, count(*) filter (where w.placement = 'spam') as spam
        from public.outreach_warmup_sends w where w.sender_id = m.id and w.created_at > now() - interval '30 days'
        group by 1
      ) d), '[]'::jsonb));
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Admin console
-- ---------------------------------------------------------------------------

create function public.admin_set_outreach_warmup(enabled_in boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
begin
  insert into public.platform_settings (key, value, updated_by, updated_at)
  values ('outreach_warmup_enabled', to_jsonb(coalesce(enabled_in, false)), me, now())
  on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  perform public.write_platform_audit(null, 'admin.outreach_warmup_changed', 'platform_setting', 'outreach_warmup_enabled',
    jsonb_build_object('enabled', coalesce(enabled_in, false)));
end;
$$;

-- Adds or reconnects a seed mailbox. The secret was sealed by the admin console.
create function public.admin_save_seed_mailbox(provider_in text, address_in text, purposes_in text[], auth_in text, secret_in text, scopes_in text[] default '{}')
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
  addr text := lower(btrim(coalesce(address_in, '')));
  sid uuid;
begin
  if provider_in not in ('gmail', 'outlook', 'yahoo') then raise exception 'Pick Gmail, Outlook or Yahoo.' using errcode = '22023'; end if;
  if auth_in not in ('oauth', 'imap') or (provider_in = 'yahoo' and auth_in <> 'imap') then raise exception 'Pick how climbOS signs in to it.' using errcode = '22023'; end if;
  if addr !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter the mailbox''s address.' using errcode = '22023'; end if;
  if coalesce(secret_in, '') = '' then raise exception 'The mailbox didn''t give a sign-in.' using errcode = '22023'; end if;
  if purposes_in is null or cardinality(purposes_in) = 0 or not purposes_in <@ array['warmup', 'placement', 'dmarc'] then
    raise exception 'Pick what the mailbox is for.' using errcode = '22023';
  end if;
  insert into public.outreach_seed_mailboxes (provider, address, purposes, auth, secret_ciphertext, scopes, created_by)
  values (provider_in, addr, purposes_in, auth_in, secret_in, coalesce(scopes_in, '{}'), me)
  on conflict (address) do update set provider = excluded.provider, purposes = excluded.purposes, auth = excluded.auth,
    secret_ciphertext = excluded.secret_ciphertext, scopes = excluded.scopes, status = 'active', status_reason = null, updated_at = now()
  returning id into sid;
  perform public.write_platform_audit(null, 'admin.seed_mailbox_saved', 'outreach_seed_mailbox', sid::text,
    jsonb_build_object('provider', provider_in, 'purposes', purposes_in));
  return sid;
end;
$$;

create function public.admin_set_seed_mailbox(seed uuid, status_in text, purposes_in text[], daily_cap_in integer)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
begin
  if status_in not in ('active', 'paused') then raise exception 'A seed mailbox is active or paused.' using errcode = '22023'; end if;
  if purposes_in is null or cardinality(purposes_in) = 0 or not purposes_in <@ array['warmup', 'placement', 'dmarc'] then
    raise exception 'Pick what the mailbox is for.' using errcode = '22023';
  end if;
  if daily_cap_in is null or daily_cap_in not between 1 and 200 then raise exception 'The daily cap is 1 to 200.' using errcode = '22023'; end if;
  update public.outreach_seed_mailboxes set status = status_in, purposes = purposes_in, daily_cap = daily_cap_in,
    status_reason = case when status_in = 'paused' then 'Paused by staff.' else null end, updated_at = now()
  where id = seed;
  if not found then raise exception 'Seed mailbox not found.' using errcode = 'P0002'; end if;
  perform public.write_platform_audit(null, 'admin.seed_mailbox_changed', 'outreach_seed_mailbox', seed::text,
    jsonb_build_object('status', status_in, 'purposes', purposes_in, 'daily_cap', daily_cap_in));
end;
$$;

create function public.admin_remove_seed_mailbox(seed uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
begin
  delete from public.outreach_seed_mailboxes where id = seed;
  perform public.write_platform_audit(null, 'admin.seed_mailbox_removed', 'outreach_seed_mailbox', seed::text, '{}');
end;
$$;

-- The admin console's view of the engine: switches, seeds (no secrets), the network, the blocklists.
create function public.admin_outreach_engine_overview()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  return jsonb_build_object(
    'warmup_enabled', public.outreach_platform_flag('outreach_warmup_enabled'),
    'managed_enabled', public.outreach_platform_flag('outreach_managed_enabled'),
    'mailbox_daily_max', public.outreach_mailbox_daily_max(),
    'mailboxes', (select count(*) from public.outreach_mailboxes),
    'mailboxes_error', (select count(*) from public.outreach_mailboxes where status = 'error'),
    'mailboxes_auto_paused', (select count(*) from public.outreach_mailboxes where auto_paused and status = 'paused'),
    'warmup_mailboxes', (select count(*) from public.outreach_mailboxes where warmup_enabled),
    'warmup_sent_today', (select count(*) from public.outreach_warmup_sends where created_at >= date_trunc('day', now())),
    'sent_today', (select count(*) from public.outreach_messages where direction = 'out' and status = 'sent' and sent_at >= date_trunc('day', now())),
    'blocklists', coalesce((select s.value from public.platform_settings s where s.key = 'outreach_dnsbl_lists'), '[]'::jsonb),
    'seeds', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'provider', s.provider, 'address', s.address, 'purposes', s.purposes, 'auth', s.auth,
        'status', s.status, 'status_reason', s.status_reason, 'daily_cap', s.daily_cap, 'last_checked_at', s.last_checked_at,
        'received_today', (select count(*) from public.outreach_warmup_sends w where w.recipient_seed_id = s.id and w.created_at >= date_trunc('day', now())))
        order by s.provider, s.address)
      from public.outreach_seed_mailboxes s), '[]'::jsonb));
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.outreach_seed_mailboxes, public.outreach_warmup_sends from anon, authenticated;
grant all on public.outreach_seed_mailboxes, public.outreach_warmup_sends to service_role;

revoke all on function
  public.set_outreach_warmup(uuid, boolean, text, boolean, integer), public.outreach_warmup_stats(uuid),
  public.admin_set_outreach_warmup(boolean), public.admin_save_seed_mailbox(text, text, text[], text, text, text[]),
  public.admin_set_seed_mailbox(uuid, text, text[], integer), public.admin_remove_seed_mailbox(uuid), public.admin_outreach_engine_overview()
from public, anon, authenticated;
grant execute on function
  public.set_outreach_warmup(uuid, boolean, text, boolean, integer), public.outreach_warmup_stats(uuid),
  public.admin_set_outreach_warmup(boolean), public.admin_save_seed_mailbox(text, text, text[], text, text, text[]),
  public.admin_set_seed_mailbox(uuid, text, text[], integer), public.admin_remove_seed_mailbox(uuid), public.admin_outreach_engine_overview()
to authenticated, service_role;
