-- climbOS outreach engine, part 1: many mailboxes per workspace, every email
-- sent and received, conversation threads, and campaigns (outreach batches
-- with variants, schedules and settings). The worker side is
-- apps/worker/src/outreach/ and the pure logic is packages/outreach.
--
-- Builds on 20261129231000_outreach.sql, 20261129270000_outreach_managed.sql,
-- 20261129300000_worker_safety.sql, 20261130130000_outreach_sequences.sql and
-- 20261130180000_make_it_happen.sql. Every safeguard stays: nothing cold goes
-- out without the owner's approval of the whole campaign (the approval hash
-- now also covers the variants, the settings and the mailboxes), per-person
-- emails stay editable in Approvals, suppressions, the footer and one-click
-- unsubscribe, the EU/UK/Canada/Australia rules of create_outreach_batch, and
-- "never send again an email whose outcome is unknown".
--
-- 1. Mailboxes (outreach_mailboxes). A customer connects as many Gmail /
--    Google Workspace and Microsoft 365 / Outlook mailboxes as they like, in
--    one click (OAuth). The refresh token stays sealed in connections
--    (CONNECTIONS_KEY), as before. source is 'oauth' today; 'provider' is kept
--    for mailboxes bought later through an inbox provider (docs/inbox-providers.md),
--    which also authorise climbOS's OAuth app, so the engine treats both alike.
--    Per mailbox: sender name, signature, a daily cold limit (30 by default,
--    at most outreach_mailbox_daily_max = 50 at launch), a minimum gap plus a
--    random extra gap between sends, sending days and hours, tags, a status
--    and a health score. Managed (climbOS-pool) sending stays off.
-- 2. Messages (outreach_messages): every email a mailbox sent or received for
--    outreach. An outgoing email is claimed by inserting its row with a unique
--    idempotency_key (item, step) before the provider is called, so it goes
--    out at most once.
-- 3. Threads (outreach_threads): the Unibox's conversations.
-- 4. Campaigns: outreach_batches gain engine ('legacy' for batches made before
--    this migration, which finish on the code that started them; 'v2' for new
--    ones), settings, mailbox_ids and paused_at; their steps may carry A/B/n
--    variants. outreach_items gain the mailbox a person is bound to, the
--    variant they got per step and a reply-label subsequence.
-- 5. Job kinds outreach_domain_check, outreach_placement_test and
--    outreach_personalise (safe pattern: both constraint forms are read and no
--    kind is lost; funding_search and playbook_run stay, and so does the sec queue).

-- ---------------------------------------------------------------------------
-- 0. Platform settings
-- ---------------------------------------------------------------------------

insert into public.platform_settings (key, value) values
  ('outreach_mailbox_daily_default', '30'),
  ('outreach_mailbox_daily_max', '50'),
  -- Warm-up stays off until the owner's legal review (staff switch it in the admin console).
  ('outreach_warmup_enabled', 'false')
on conflict (key) do nothing;

-- True when a platform setting is JSON true.
create function public.outreach_platform_flag(k text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select s.value = 'true'::jsonb from public.platform_settings s where s.key = k), false)
$$;

-- ---------------------------------------------------------------------------
-- 1. Mailboxes
-- ---------------------------------------------------------------------------

create table public.outreach_mailboxes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- Where the sealed refresh token lives. Null after the connection is removed.
  connection_id uuid references public.connections (id) on delete set null,
  source text not null default 'oauth' check (source in ('oauth', 'provider')),
  -- The inbox provider's own id for a bought mailbox (future provider path).
  provider_ref text check (provider_ref is null or char_length(provider_ref) <= 200),
  provider text not null check (provider in ('gmail', 'outlook')),
  address text not null check (address = lower(address) and char_length(address) <= 320 and address ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  sender_name text check (sender_name is null or char_length(sender_name) between 1 and 120),
  signature text check (signature is null or char_length(signature) <= 2000),
  -- Cold emails a day. The platform maximum (outreach_mailbox_daily_max) is applied by the setter and the engine.
  daily_limit integer not null default 30 check (daily_limit between 1 and 200),
  min_gap_minutes integer not null default 10 check (min_gap_minutes between 1 and 240),
  random_gap_minutes integer not null default 5 check (random_gap_minutes between 0 and 120),
  -- ISO days (1 = Monday) and minutes after midnight in the mailbox's time zone.
  send_days smallint[] not null default '{1,2,3,4,5}'
    check (cardinality(send_days) between 1 and 7 and send_days <@ '{1,2,3,4,5,6,7}'::smallint[]),
  send_start_minute integer not null default 480 check (send_start_minute between 0 and 1439),
  send_end_minute integer not null default 1080 check (send_end_minute between 1 and 1440),
  time_zone text check (time_zone is null or char_length(time_zone) <= 64),
  tags text[] not null default '{}' check (cardinality(tags) <= 10),
  -- active: sends; paused: by a person or automatically (auto_paused, with status_reason in plain words);
  -- error: needs the owner to sign in again; warming: warm-up only, no campaign email.
  status text not null default 'active' check (status in ('active', 'paused', 'error', 'warming')),
  status_reason text check (status_reason is null or char_length(status_reason) <= 300),
  auto_paused boolean not null default false,
  health_score integer check (health_score is null or health_score between 0 and 100),
  health jsonb not null default '{}' check (jsonb_typeof(health) = 'object'),
  -- What the granted permissions allow: send, read (replies), modify (labels, spam rescue).
  capabilities text[] not null default '{}',
  -- Warm-up (20261130240000_outreach_warmup.sql adds the rest). Opt-in is per mailbox, by its owner.
  warmup_enabled boolean not null default false,
  warmup_opted_in_at timestamptz,
  warmup_opted_in_by uuid references auth.users (id) on delete set null,
  warmup_slow boolean not null default false,
  warmup_target integer not null default 40 check (warmup_target between 5 and 80),
  warmup_started_at timestamptz,
  -- The engine: when this mailbox may send next, and where reply sync got to.
  next_send_at timestamptz,
  last_sent_at timestamptz,
  sync_cursor text check (sync_cursor is null or char_length(sync_cursor) <= 4000),
  last_synced_at timestamptz,
  sync_error text check (sync_error is null or char_length(sync_error) <= 500),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, address),
  check (send_end_minute > send_start_minute)
);
create index outreach_mailboxes_due_idx on public.outreach_mailboxes (next_send_at) where status = 'active';
create index outreach_mailboxes_connection_idx on public.outreach_mailboxes (connection_id);

alter table public.outreach_mailboxes enable row level security;
create policy outreach_mailboxes_select on public.outreach_mailboxes for select to authenticated
  using (public.is_workspace_member(workspace_id));
-- Writes go through the functions below (owners and editors), never straight to the table.

-- Existing own mailboxes (one per workspace until now) become mailboxes. Their
-- old scopes (gmail.send + gmail.metadata, Mail.Send + Mail.ReadBasic) can send
-- and read headers; reading replies for the Unibox needs a new sign-in.
insert into public.outreach_mailboxes (workspace_id, connection_id, provider, address, status, status_reason, capabilities, created_by)
select c.workspace_id, c.id, c.provider, lower(c.external_id),
  case when c.status = 'connected' then 'active' else 'error' end,
  case when c.status = 'connected' then null else 'Sign in again to keep sending from this mailbox.' end,
  array['send'], c.connected_by
from public.connections c
where c.provider in ('gmail', 'outlook') and c.status <> 'revoked' and c.secret_ciphertext is not null
  and c.external_id ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
on conflict (workspace_id, address) do nothing;

-- The platform's cap on one mailbox's cold emails a day.
create function public.outreach_mailbox_daily_max()
returns integer
language sql stable security definer set search_path = ''
as $$
  select greatest(1, least(200, public.outreach_platform_limit('outreach_mailbox_daily_max', 50)))
$$;

-- What a set of granted scopes lets climbOS do.
create function public.outreach_scope_capabilities(provider_in text, scopes_in text[])
returns text[]
language sql immutable set search_path = ''
as $$
  -- No scopes recorded (connections made before scopes were kept): they could send.
  select case when coalesce(cardinality(scopes_in), 0) = 0 then array['send'] else array_remove(array[
    case when provider_in = 'gmail' and scopes_in && array['https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/gmail.modify', 'https://mail.google.com/']
           or provider_in = 'outlook' and exists (select 1 from unnest(scopes_in) s where lower(s) like '%mail.send') then 'send' end,
    case when provider_in = 'gmail' and scopes_in && array['https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/gmail.readonly', 'https://mail.google.com/']
           or provider_in = 'outlook' and exists (select 1 from unnest(scopes_in) s where lower(s) like '%mail.readwrite' or lower(s) like '%mail.read') then 'read' end,
    case when provider_in = 'gmail' and scopes_in && array['https://www.googleapis.com/auth/gmail.modify', 'https://mail.google.com/']
           or provider_in = 'outlook' and exists (select 1 from unnest(scopes_in) s where lower(s) like '%mail.readwrite') then 'modify' end
  ], null) end
$$;

-- Any Gmail or Outlook connection is a mailbox, whichever path made it
-- (save_outreach_mailbox, older code, tests). Removing the connection leaves
-- the mailbox asking for a new sign-in.
create function public.connections_outreach_mailbox()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    update public.outreach_mailboxes set status = 'error', status_reason = 'Sign in to this mailbox again to keep sending.', updated_at = now()
    where connection_id = old.id;
    return null;
  end if;
  if new.provider not in ('gmail', 'outlook') or new.secret_ciphertext is null or new.status = 'revoked'
     or coalesce(new.external_id, '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    return null;
  end if;
  insert into public.outreach_mailboxes (workspace_id, connection_id, provider, address, capabilities, created_by, daily_limit, status, status_reason)
  values (new.workspace_id, new.id, new.provider, lower(new.external_id), public.outreach_scope_capabilities(new.provider, new.scopes),
    new.connected_by, least(public.outreach_platform_limit('outreach_mailbox_daily_default', 30), public.outreach_mailbox_daily_max()),
    case when new.status = 'connected' then 'active' else 'error' end,
    case when new.status = 'connected' then null else 'Sign in to this mailbox again to keep sending.' end)
  on conflict (workspace_id, address) do update set
    connection_id = excluded.connection_id, provider = excluded.provider, capabilities = excluded.capabilities,
    status = case when new.status <> 'connected' then 'error'
                  when outreach_mailboxes.status = 'error' then 'active' else outreach_mailboxes.status end,
    status_reason = case when new.status <> 'connected' then coalesce(outreach_mailboxes.status_reason, 'Sign in to this mailbox again to keep sending.')
                         when outreach_mailboxes.status = 'error' then null else outreach_mailboxes.status_reason end,
    updated_at = now();
  return null;
end;
$$;
create trigger connections_outreach_mailbox after insert or update of status, secret_ciphertext, scopes, external_id on public.connections
  for each row execute function public.connections_outreach_mailbox();
create trigger connections_outreach_mailbox_deleted after delete on public.connections
  for each row when (old.provider in ('gmail', 'outlook')) execute function public.connections_outreach_mailbox();

-- Connects (or reconnects) a mailbox. Owners only; the token was sealed by the
-- app. Same signature as before, but a workspace now keeps every mailbox it
-- connects. Reconnecting clears the error and keeps the mailbox's settings.
create or replace function public.save_outreach_mailbox(ws uuid, provider_in text, address_in text, scopes_in text[], secret text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  addr text := lower(btrim(coalesce(address_in, '')));
  cid uuid;
  caps text[];
  mid uuid;
  b uuid;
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
  if (select count(*) from public.outreach_mailboxes m where m.workspace_id = ws) >= 200
     and not exists (select 1 from public.outreach_mailboxes m where m.workspace_id = ws and m.address = addr) then
    raise exception 'A workspace can connect at most 200 mailboxes.' using errcode = 'P0001';
  end if;
  -- The same address signed in through the other provider replaces its old connection.
  delete from public.connections where workspace_id = ws and provider in ('gmail', 'outlook') and provider <> provider_in and external_id = addr;
  insert into public.connections (workspace_id, provider, external_id, account_label, scopes, secret_ciphertext, settings, connected_by, status)
  values (ws, provider_in, addr, addr, coalesce(scopes_in, '{}'), secret, '{}', (select auth.uid()), 'connected')
  on conflict (workspace_id, provider, external_id) do update set
    secret_ciphertext = excluded.secret_ciphertext, scopes = excluded.scopes, account_label = excluded.account_label,
    connected_by = excluded.connected_by, status = 'connected', last_error = null, updated_at = now()
  returning id into cid;
  caps := public.outreach_scope_capabilities(provider_in, coalesce(scopes_in, '{}'));
  insert into public.outreach_mailboxes (workspace_id, connection_id, provider, address, capabilities, created_by, daily_limit)
  values (ws, cid, provider_in, addr, caps, (select auth.uid()),
    least(public.outreach_platform_limit('outreach_mailbox_daily_default', 30), public.outreach_mailbox_daily_max()))
  on conflict (workspace_id, address) do update set
    connection_id = excluded.connection_id, provider = excluded.provider, capabilities = excluded.capabilities,
    status = case when outreach_mailboxes.status = 'error' then 'active' else outreach_mailboxes.status end,
    status_reason = case when outreach_mailboxes.status = 'error' then null else outreach_mailboxes.status_reason end,
    sync_error = null, updated_at = now()
  returning id into mid;
  -- Legacy batches send from the workspace's one mailbox: a waiting request for one expires.
  -- (v2 campaigns pin their mailboxes at approval, so a new mailbox changes nothing for them.)
  for b in select id from public.outreach_batches where workspace_id = ws and status = 'pending' and engine = 'legacy' loop
    perform public.expire_outreach_approval(b, 'The sending mailbox changed after the request.');
  end loop;
  perform public.write_audit(ws, 'outreach.mailbox_connected', 'outreach_mailbox', mid::text,
    jsonb_build_object('provider', provider_in, 'capabilities', caps));
  return cid;
end;
$$;

-- Disconnects every mailbox (kept for the old Outreach page and runs).
create or replace function public.disconnect_outreach_mailbox(ws uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  if not public.is_workspace_owner(ws) then
    raise exception 'Only the workspace owner can disconnect the outreach mailbox.' using errcode = '42501';
  end if;
  delete from public.outreach_mailboxes where workspace_id = ws;
  delete from public.connections where workspace_id = ws and provider in ('gmail', 'outlook');
  get diagnostics n = row_count;
  if n > 0 then
    perform public.expire_workspace_outreach_approvals(ws, 'The sending mailbox changed after the request.');
    perform public.write_audit(ws, 'outreach.mailbox_disconnected', 'connection', null, '{}');
  end if;
end;
$$;

-- Removes one mailbox. Campaigns waiting for approval with it are sent back
-- to draft; approved ones keep going from their other mailboxes (people bound
-- to the removed one move to another at their next email).
create function public.remove_outreach_mailbox(mailbox uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  m public.outreach_mailboxes;
  b uuid;
begin
  select * into m from public.outreach_mailboxes where id = mailbox for update;
  if m.id is null or not public.is_workspace_member(m.workspace_id) then
    raise exception 'Mailbox not found.' using errcode = 'P0002';
  end if;
  if not public.is_workspace_owner(m.workspace_id) then
    raise exception 'Only the workspace owner can remove a mailbox.' using errcode = '42501';
  end if;
  for b in select id from public.outreach_batches
           where workspace_id = m.workspace_id and status = 'pending' and (m.id = any (mailbox_ids) or sender_address = m.address) loop
    perform public.expire_outreach_approval(b, 'A mailbox it sends from was removed.');
  end loop;
  delete from public.outreach_mailboxes where id = m.id;
  if m.connection_id is not null then
    delete from public.connections where id = m.connection_id and workspace_id = m.workspace_id;
  end if;
  perform public.write_audit(m.workspace_id, 'outreach.mailbox_removed', 'outreach_mailbox', m.id::text,
    jsonb_build_object('provider', m.provider));
end;
$$;

-- Changes a mailbox's settings (owners and editors). Only the keys given change.
-- status may be set to 'active' or 'paused' (resuming clears an automatic pause).
create function public.update_outreach_mailbox(mailbox uuid, patch jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  m public.outreach_mailboxes;
  k text;
  n integer;
  days smallint[];
  tagz text[];
  st text;
  tz text;
begin
  select * into m from public.outreach_mailboxes where id = mailbox for update;
  if m.id is null or not public.is_workspace_member(m.workspace_id) then
    raise exception 'Mailbox not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(m.workspace_id) then
    raise exception 'Only owners and editors can change a mailbox.' using errcode = '42501';
  end if;
  if patch is null or jsonb_typeof(patch) <> 'object' then
    raise exception 'Nothing to change.' using errcode = '22023';
  end if;
  for k in select jsonb_object_keys(patch) loop
    if k not in ('sender_name', 'signature', 'daily_limit', 'min_gap_minutes', 'random_gap_minutes', 'send_days',
                 'send_start_minute', 'send_end_minute', 'time_zone', 'tags', 'status') then
      raise exception 'Unknown mailbox setting: %.', k using errcode = '22023';
    end if;
  end loop;
  if patch ? 'sender_name' then
    m.sender_name := nullif(btrim(regexp_replace(coalesce(patch ->> 'sender_name', ''), '[\r\n]+', ' ', 'g')), '');
    if char_length(m.sender_name) > 120 then raise exception 'Keep the sender name under 120 characters.' using errcode = '22023'; end if;
  end if;
  if patch ? 'signature' then
    m.signature := nullif(btrim(replace(coalesce(patch ->> 'signature', ''), E'\r\n', E'\n')), '');
    if char_length(m.signature) > 2000 then raise exception 'Keep the signature under 2,000 characters.' using errcode = '22023'; end if;
  end if;
  if patch ? 'daily_limit' then
    if jsonb_typeof(patch -> 'daily_limit') <> 'number' then raise exception 'The daily limit is a whole number.' using errcode = '22023'; end if;
    n := (patch ->> 'daily_limit')::numeric::integer;
    if n < 1 or n > public.outreach_mailbox_daily_max() then
      raise exception 'Each mailbox sends 1 to % cold emails a day.', public.outreach_mailbox_daily_max() using errcode = '22023';
    end if;
    m.daily_limit := n;
  end if;
  if patch ? 'min_gap_minutes' then
    if jsonb_typeof(patch -> 'min_gap_minutes') <> 'number' then raise exception 'The gap is a whole number of minutes.' using errcode = '22023'; end if;
    n := (patch ->> 'min_gap_minutes')::numeric::integer;
    if n not between 1 and 240 then raise exception 'Wait 1 to 240 minutes between emails.' using errcode = '22023'; end if;
    m.min_gap_minutes := n;
  end if;
  if patch ? 'random_gap_minutes' then
    if jsonb_typeof(patch -> 'random_gap_minutes') <> 'number' then raise exception 'The extra gap is a whole number of minutes.' using errcode = '22023'; end if;
    n := (patch ->> 'random_gap_minutes')::numeric::integer;
    if n not between 0 and 120 then raise exception 'The random extra wait is 0 to 120 minutes.' using errcode = '22023'; end if;
    m.random_gap_minutes := n;
  end if;
  if patch ? 'send_days' then
    if jsonb_typeof(patch -> 'send_days') <> 'array' then raise exception 'Pick the sending days.' using errcode = '22023'; end if;
    select coalesce(array_agg(distinct (d #>> '{}')::smallint order by (d #>> '{}')::smallint), '{}') into days
    from jsonb_array_elements(patch -> 'send_days') d where jsonb_typeof(d) = 'number' and (d #>> '{}') ~ '^[1-7]$';
    if cardinality(days) = 0 or cardinality(days) <> jsonb_array_length(patch -> 'send_days') then
      raise exception 'Pick at least one sending day.' using errcode = '22023';
    end if;
    m.send_days := days;
  end if;
  if patch ? 'send_start_minute' then
    n := case when jsonb_typeof(patch -> 'send_start_minute') = 'number' then (patch ->> 'send_start_minute')::numeric::integer end;
    if n is null or n not between 0 and 1439 then raise exception 'Pick a start time.' using errcode = '22023'; end if;
    m.send_start_minute := n;
  end if;
  if patch ? 'send_end_minute' then
    n := case when jsonb_typeof(patch -> 'send_end_minute') = 'number' then (patch ->> 'send_end_minute')::numeric::integer end;
    if n is null or n not between 1 and 1440 then raise exception 'Pick an end time.' using errcode = '22023'; end if;
    m.send_end_minute := n;
  end if;
  if m.send_end_minute <= m.send_start_minute then
    raise exception 'Sending has to end after it starts.' using errcode = '22023';
  end if;
  if patch ? 'time_zone' then
    tz := nullif(btrim(coalesce(patch ->> 'time_zone', '')), '');
    if tz is not null and not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = tz) then
      raise exception 'Pick a time zone from the list.' using errcode = '22023';
    end if;
    m.time_zone := tz;
  end if;
  if patch ? 'tags' then
    if jsonb_typeof(patch -> 'tags') <> 'array' then raise exception 'Tags are a list.' using errcode = '22023'; end if;
    select coalesce(array_agg(distinct t), '{}') into tagz
    from (select left(btrim(x #>> '{}'), 30) as t from jsonb_array_elements(patch -> 'tags') x where jsonb_typeof(x) = 'string') y
    where t <> '';
    if cardinality(tagz) > 10 then raise exception 'At most 10 tags.' using errcode = '22023'; end if;
    m.tags := tagz;
  end if;
  if patch ? 'status' then
    st := patch ->> 'status';
    if st not in ('active', 'paused', 'warming') then raise exception 'A mailbox can be sending, paused or warming up only.' using errcode = '22023'; end if;
    if m.status = 'error' then raise exception 'Sign in to this mailbox again first.' using errcode = 'P0001'; end if;
    if st <> m.status then
      m.status := st;
      m.status_reason := case when st = 'paused' then 'Paused by you.' else null end;
      m.auto_paused := false;
    end if;
  end if;
  update public.outreach_mailboxes set
    sender_name = m.sender_name, signature = m.signature, daily_limit = m.daily_limit,
    min_gap_minutes = m.min_gap_minutes, random_gap_minutes = m.random_gap_minutes, send_days = m.send_days,
    send_start_minute = m.send_start_minute, send_end_minute = m.send_end_minute, time_zone = m.time_zone,
    tags = m.tags, status = m.status, status_reason = m.status_reason, auto_paused = m.auto_paused, updated_at = now()
  where id = m.id;
  perform public.write_audit(m.workspace_id, 'outreach.mailbox_changed', 'outreach_mailbox', m.id::text, patch - 'signature');
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Campaigns: engine, settings, mailboxes, variants, pause
-- ---------------------------------------------------------------------------

alter table public.outreach_batches
  add column engine text not null default 'legacy' check (engine in ('legacy', 'v2')),
  -- packages/outreach CampaignSettings; checked by outreach_settings_problem().
  add column settings jsonb not null default '{}' check (jsonb_typeof(settings) = 'object' and octet_length(settings::text) <= 40000),
  -- The mailboxes a v2 campaign sends from. Null while a draft means "every mailbox that can send"; pinned at approval.
  add column mailbox_ids uuid[] check (mailbox_ids is null or cardinality(mailbox_ids) <= 200),
  -- Paused by a person: no new email goes out; not part of what was approved.
  add column paused_at timestamptz,
  -- What each pinned mailbox's emails say about the sender, fixed at approval (part of the hash):
  -- { "<mailbox id>": { "address": ..., "sender_name": ..., "signature": ... } }. Later edits to a
  -- mailbox's signature apply to new campaigns, never to approved ones.
  add column sender_snapshot jsonb check (sender_snapshot is null or jsonb_typeof(sender_snapshot) = 'object'),
  -- The engine's A/B decisions per step after enough sends: { "<step>": { "winner": "B", "at": ... } }.
  add column variant_state jsonb not null default '{}' check (jsonb_typeof(variant_state) = 'object');
-- Existing batches keep the legacy engine; everything new is v2.
alter table public.outreach_batches alter column engine set default 'v2';

alter table public.outreach_items
  -- The mailbox this person's emails go from (sticky after the first email).
  add column mailbox_id uuid references public.outreach_mailboxes (id) on delete set null,
  -- The variant key sent at each step ('A' is the step itself).
  add column variants text[] not null default '{}' check (cardinality(variants) <= 5),
  -- The person's time zone when known (from the company's country and region), for recipient-time sending.
  add column recipient_tz text check (recipient_tz is null or char_length(recipient_tz) <= 64),
  -- A reply-label subsequence ("Interested" leads to a meeting nudge): which, and how far.
  add column sub_label text check (sub_label is null or sub_label ~ '^[a-z0-9_]{1,40}$'),
  add column sub_sent integer not null default 0 check (sub_sent between 0 and 5),
  add column sub_next_at timestamptz,
  add column verified_at timestamptz;
create index outreach_items_v2_due_idx on public.outreach_items (mailbox_id, next_send_at) where status = 'emailed';
create index outreach_items_sub_due_idx on public.outreach_items (sub_next_at) where sub_next_at is not null;

-- What's wrong with a batch's steps, or null (mirrors stepsProblem() in
-- packages/outreach). Same as in 20261130130000_outreach_sequences.sql, plus
-- up to four variants per step (B to E), each with its own body and an
-- optional subject and weight.
create or replace function public.outreach_steps_problem(steps jsonb)
returns text
language plpgsql immutable set search_path = ''
as $$
declare
  n integer := case when jsonb_typeof(steps) = 'array' then jsonb_array_length(steps) else 0 end;
  i integer;
  j integer;
  s jsonb;
  v jsonb;
  keys text[];
begin
  if n = 0 then return 'Write the first email.'; end if;
  if n > 5 then return 'At most one first email and four follow-ups.'; end if;
  for i in 0 .. n - 1 loop
    s := steps -> i;
    if jsonb_typeof(s) <> 'object' then return 'A step is not valid.'; end if;
    if coalesce(trim(s ->> 'body'), '') = '' then return 'Every email needs a message.'; end if;
    if char_length(s ->> 'body') > 5000 then return 'Keep each email under 5,000 characters.'; end if;
    if i = 0 then
      if coalesce(trim(s ->> 'subject'), '') = '' then return 'The first email needs a subject.'; end if;
    end if;
    if s ? 'subject' and jsonb_typeof(s -> 'subject') <> 'null' then
      if jsonb_typeof(s -> 'subject') <> 'string' then return 'A subject is not valid.'; end if;
      if char_length(s ->> 'subject') > 200 then return 'Keep the subject under 200 characters.'; end if;
      if position(E'\n' in s ->> 'subject') > 0 then return 'The subject must be one line.'; end if;
    end if;
    if i > 0 then
      if coalesce(jsonb_typeof(s -> 'delay_days'), '') <> 'number' then
        return 'Follow-ups wait 1 to 30 days.';
      end if;
      if (s ->> 'delay_days')::numeric not between 1 and 30
         or (s ->> 'delay_days')::numeric <> trunc((s ->> 'delay_days')::numeric) then
        return 'Follow-ups wait 1 to 30 days.';
      end if;
      if s ? 'business_days' and jsonb_typeof(s -> 'business_days') not in ('boolean', 'null') then
        return 'A step is not valid.';
      end if;
    end if;
    if s ? 'variants' and jsonb_typeof(s -> 'variants') <> 'null' then
      if jsonb_typeof(s -> 'variants') <> 'array' or jsonb_array_length(s -> 'variants') > 4 then
        return 'At most five versions (A to E) of an email.';
      end if;
      keys := array['A'];
      for j in 0 .. jsonb_array_length(s -> 'variants') - 1 loop
        v := s -> 'variants' -> j;
        if jsonb_typeof(v) <> 'object' or coalesce(v ->> 'key', '') !~ '^[B-E]$' or (v ->> 'key') = any (keys) then
          return 'A version of an email is not valid.';
        end if;
        keys := keys || (v ->> 'key');
        if coalesce(trim(v ->> 'body'), '') = '' then return 'Every version needs a message.'; end if;
        if char_length(v ->> 'body') > 5000 then return 'Keep each email under 5,000 characters.'; end if;
        if v ? 'subject' and jsonb_typeof(v -> 'subject') <> 'null' then
          if jsonb_typeof(v -> 'subject') <> 'string' or char_length(v ->> 'subject') > 200 or position(E'\n' in v ->> 'subject') > 0 then
            return 'A version''s subject must be one line under 200 characters.';
          end if;
        end if;
        if v ? 'weight' and jsonb_typeof(v -> 'weight') <> 'null'
           and (jsonb_typeof(v -> 'weight') <> 'number' or (v ->> 'weight')::numeric not between 0 and 100) then
          return 'A version''s share is 0 to 100.';
        end if;
      end loop;
    end if;
    if s ? 'weight' and jsonb_typeof(s -> 'weight') <> 'null'
       and (jsonb_typeof(s -> 'weight') <> 'number' or (s ->> 'weight')::numeric not between 0 and 100) then
      return 'A version''s share is 0 to 100.';
    end if;
  end loop;
  return null;
end;
$$;

-- What's wrong with a campaign's settings, or null (mirrors settingsProblem() in packages/outreach).
create function public.outreach_settings_problem(s jsonb)
returns text
language plpgsql immutable set search_path = ''
as $$
declare
  k text;
  sched jsonb;
  sub jsonb;
  i integer;
begin
  if s is null or jsonb_typeof(s) <> 'object' then return 'The campaign settings are not valid.'; end if;
  for k in select jsonb_object_keys(s) loop
    if k not in ('schedule', 'daily_limit', 'stop_on_reply', 'stop_on_auto_reply', 'stop_company_on_reply', 'provider_matching',
                 'text_only', 'track_opens', 'track_clicks', 'allow_risky', 'auto_winner', 'subsequences', 'ai_first_line') then
      return 'Unknown campaign setting: ' || k || '.';
    end if;
  end loop;
  foreach k in array array['stop_on_reply', 'stop_on_auto_reply', 'stop_company_on_reply', 'provider_matching', 'text_only',
                           'track_opens', 'track_clicks', 'allow_risky', 'ai_first_line'] loop
    if s ? k and jsonb_typeof(s -> k) <> 'boolean' then return 'A campaign setting is not valid.'; end if;
  end loop;
  if s ? 'daily_limit' and (jsonb_typeof(s -> 'daily_limit') <> 'number' or (s ->> 'daily_limit')::numeric not between 1 and 5000) then
    return 'The campaign''s daily limit is 1 to 5,000.';
  end if;
  if s ? 'schedule' then
    sched := s -> 'schedule';
    if jsonb_typeof(sched) <> 'object' then return 'The schedule is not valid.'; end if;
    if sched ? 'days' and (jsonb_typeof(sched -> 'days') <> 'array' or jsonb_array_length(sched -> 'days') not between 1 and 7
       or exists (select 1 from jsonb_array_elements(sched -> 'days') d where (d #>> '{}') !~ '^[1-7]$')) then
      return 'Pick at least one sending day.';
    end if;
    if (sched ? 'start_minute' and (jsonb_typeof(sched -> 'start_minute') <> 'number' or (sched ->> 'start_minute')::numeric not between 0 and 1439))
       or (sched ? 'end_minute' and (jsonb_typeof(sched -> 'end_minute') <> 'number' or (sched ->> 'end_minute')::numeric not between 1 and 1440)) then
      return 'Pick sending hours.';
    end if;
    if coalesce((sched ->> 'end_minute')::numeric, 1080) <= coalesce((sched ->> 'start_minute')::numeric, 480) then
      return 'Sending has to end after it starts.';
    end if;
    if sched ? 'time_zone' and jsonb_typeof(sched -> 'time_zone') <> 'null'
       and not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = sched ->> 'time_zone') then
      return 'Pick a time zone from the list.';
    end if;
  end if;
  if s ? 'auto_winner' then
    if jsonb_typeof(s -> 'auto_winner') <> 'object' then return 'The winner setting is not valid.'; end if;
    if (s -> 'auto_winner') ? 'min_sample' and (jsonb_typeof(s -> 'auto_winner' -> 'min_sample') <> 'number'
        or (s -> 'auto_winner' ->> 'min_sample')::numeric not between 20 and 10000) then
      return 'Pick a winner after 20 to 10,000 emails per version.';
    end if;
    if (s -> 'auto_winner') ? 'metric' and (s -> 'auto_winner' ->> 'metric') not in ('replies', 'positive') then
      return 'The winner is picked on replies or interested replies.';
    end if;
  end if;
  if s ? 'subsequences' then
    if jsonb_typeof(s -> 'subsequences') <> 'array' or jsonb_array_length(s -> 'subsequences') > 3 then
      return 'At most three follow-on sequences.';
    end if;
    for i in 0 .. jsonb_array_length(s -> 'subsequences') - 1 loop
      sub := s -> 'subsequences' -> i;
      if jsonb_typeof(sub) <> 'object' or coalesce(sub ->> 'label', '') !~ '^[a-z0-9_]{1,40}$' then
        return 'Each follow-on sequence starts from a reply label.';
      end if;
      if jsonb_typeof(sub -> 'steps') <> 'array' or jsonb_array_length(sub -> 'steps') not between 1 and 3
         or exists (select 1 from jsonb_array_elements(sub -> 'steps') x
                    where jsonb_typeof(x) <> 'object' or coalesce(btrim(x ->> 'body'), '') = '' or char_length(x ->> 'body') > 5000
                       or jsonb_typeof(x -> 'delay_days') <> 'number' or (x ->> 'delay_days')::numeric not between 1 and 30) then
        return 'A follow-on sequence has 1 to 3 emails, each with a message and a wait of 1 to 30 days.';
      end if;
    end loop;
  end if;
  return null;
end;
$$;

-- The approval hash. Legacy batches: exactly as in 20261130180000_make_it_happen.sql,
-- so approvals made before this migration keep matching. v2 campaigns also
-- cover the settings and the mailboxes they send from.
create or replace function public.outreach_batch_hash(b uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select encode(sha256(convert_to((
    jsonb_build_object(
      'kind', 'outreach.email',
      'v', 2,
      'batch', ob.id,
      'name', ob.name,
      'steps', ob.steps,
      'channel', ob.channel,
      'sender_address', ob.sender_address,
      'footer', jsonb_build_array(f.sender_name, f.postal_address),
      'items', coalesce((
        select jsonb_agg(
          case when i.message is null and i.send_after is null
            then jsonb_build_array(i.id, i.contact_id, i.email, i.vars)
            else jsonb_build_array(i.id, i.contact_id, i.email, i.vars, i.message, i.send_after) end
          order by i.id)
        from public.outreach_items i where i.batch_id = ob.id
      ), '[]'::jsonb))
    || case when ob.engine = 'v2' then jsonb_build_object(
         'engine', 'v2',
         'settings', ob.settings,
         'mailboxes', coalesce((select jsonb_agg(m order by m) from unnest(ob.mailbox_ids) m), '[]'::jsonb),
         'senders', coalesce(ob.sender_snapshot, '{}'::jsonb))
       else '{}'::jsonb end
  )::text, 'UTF8')), 'hex')
  from public.outreach_batches ob
  cross join lateral public.outreach_sender(ob.workspace_id) f
  where ob.id = b
$$;

-- Same as in 20261129231000_outreach.sql, but settings and mailboxes are
-- content too, and a v2 campaign's settings are checked on every change.
create or replace function public.outreach_batches_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  problem text;
begin
  new.updated_at := now();
  if (new.name, new.steps, new.list_id, new.settings, new.mailbox_ids) is distinct from (old.name, old.steps, old.list_id, old.settings, old.mailbox_ids) then
    if old.status not in ('draft', 'pending') then
      raise exception 'This campaign was approved. Pause it, or cancel it and build a new one to change it.' using errcode = '55000';
    end if;
    if new.settings is distinct from old.settings then
      problem := public.outreach_settings_problem(new.settings);
      if problem is not null then raise exception '%', problem using errcode = '22023'; end if;
    end if;
    if old.status = 'pending' and pg_trigger_depth() = 1 then
      update public.approvals set status = 'expired', decided_at = now(),
        decision_note = coalesce(decision_note, 'The batch changed after the request.')
      where id = old.approval_id and status = 'pending';
      new.status := 'draft';
      new.approval_id := null;
    end if;
  end if;
  return new;
end;
$$;

-- An empty v2 campaign; people are added with add_outreach_people().
create function public.create_outreach_campaign(ws uuid, name_in text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  b uuid;
  nm text := btrim(regexp_replace(coalesce(name_in, ''), '\s+', ' ', 'g'));
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can build campaigns.' using errcode = '42501';
  end if;
  if char_length(nm) not between 1 and 120 then
    raise exception 'Give the campaign a name (under 120 characters).' using errcode = '22023';
  end if;
  insert into public.outreach_batches (workspace_id, name, steps, engine, settings, created_by)
  values (ws, nm, '[]', 'v2', '{}', (select auth.uid()))
  returning id into b;
  perform public.write_audit(ws, 'outreach.batch_created', 'outreach_batch', b::text, jsonb_build_object('engine', 'v2'));
  return b;
end;
$$;

-- Adds people to a draft (or waiting) campaign from a lead list, chosen
-- companies or chosen people, with exactly the rules of create_outreach_batch
-- (business contacts with a work email, never invalid, not unsubscribed or
-- suppressed, not in another campaign in the last 90 days, the
-- Canada/Australia publication rule, the legal notice in the first email).
-- verified_only: only addresses checked as deliverable; otherwise risky and
-- unchecked ones are added too and checked before their first email.
-- Returns { added, skipped }.
create function public.add_outreach_people(b uuid, source_in jsonb, verified_only boolean default true)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  ob public.outreach_batches;
  l public.lead_lists;
  f jsonb;
  q text;
  biz text;
  n integer;
  want integer;
  room integer;
  companies uuid[];
  people uuid[];
begin
  select * into ob from public.outreach_batches where id = b for update;
  if ob.id is null or not public.is_workspace_member(ob.workspace_id) then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ob.workspace_id) then
    raise exception 'Only owners and editors can add people.' using errcode = '42501';
  end if;
  if ob.status not in ('draft', 'pending') then
    raise exception 'This campaign was approved. Start a new campaign for more people.' using errcode = '55000';
  end if;
  if source_in is null or jsonb_typeof(source_in) <> 'object' then
    raise exception 'Pick who to add.' using errcode = '22023';
  end if;
  if source_in ? 'list_id' then
    select * into l from public.lead_lists where id = (source_in ->> 'list_id')::uuid and workspace_id = ob.workspace_id;
    if l.id is null then raise exception 'Pick one of your lead lists.' using errcode = 'P0002'; end if;
    f := l.filters;
    q := nullif(regexp_replace(coalesce(f ->> 'q', ''), '[%_\\]', '', 'g'), '');
  elsif jsonb_typeof(source_in -> 'company_ids') = 'array' then
    select coalesce(array_agg((x #>> '{}')::uuid), '{}') into companies
    from jsonb_array_elements(source_in -> 'company_ids') x where (x #>> '{}') ~* '^[0-9a-f-]{36}$';
  elsif jsonb_typeof(source_in -> 'contact_ids') = 'array' then
    select coalesce(array_agg((x #>> '{}')::uuid), '{}') into people
    from jsonb_array_elements(source_in -> 'contact_ids') x where (x #>> '{}') ~* '^[0-9a-f-]{36}$';
  else
    raise exception 'Pick a list, companies or people.' using errcode = '22023';
  end if;
  if coalesce(cardinality(companies), 0) > 1000 or coalesce(cardinality(people), 0) > 1000 then
    raise exception 'Add at most 1,000 at a time.' using errcode = '22023';
  end if;
  room := 5000 - (select count(*) from public.outreach_items where batch_id = b);
  if room <= 0 then
    raise exception 'A campaign holds at most 5,000 people.' using errcode = 'P0001';
  end if;
  select s.sender_name into biz from public.outreach_sender(ob.workspace_id) s;

  select count(*) into want
  from public.contacts c
  join public.companies co on co.id = c.company_id and co.workspace_id = ob.workspace_id
  where c.workspace_id = ob.workspace_id
    and (l.id is null or (l.kind = 'static' and exists (select 1 from public.lead_list_members m where m.list_id = l.id and m.company_id = co.id))
         or (l.kind = 'filter'
          and (q is null or co.name ilike '%' || q || '%' or co.domain ilike '%' || q || '%')
          and (coalesce(f ->> 'category', '') = '' or co.category ilike '%' || (f ->> 'category') || '%')
          and (coalesce(f ->> 'city', '') = '' or co.city ilike '%' || (f ->> 'city') || '%')
          and (coalesce(f ->> 'min_score', '') !~ '^\d+$' or co.fit_score >= (f ->> 'min_score')::integer)
          and (coalesce(f ->> 'enriched', '') <> 'yes' or co.enriched_at is not null)
          and (coalesce(f ->> 'enriched', '') <> 'no' or co.enriched_at is null)))
    and (companies is null or co.id = any (companies))
    and (people is null or c.id = any (people));

  insert into public.outreach_items (workspace_id, batch_id, contact_id, company_id, email, linkedin_url, vars, legal_basis, email_source_url, recipient_tz)
  select ob.workspace_id, b, x.id, x.company_id, x.email, x.linkedin_url,
    x.vars || jsonb_build_object('notice',
      case when x.found_at is not null
        then 'I found your work address on ' || x.found_at || '. '
        else 'I found your work address through ' || x.found_via || '. ' end
      || coalesce(biz, 'We') || ' keeps it only to contact you about this; reply "stop" and you won''t hear from us again.'),
    x.basis, x.found_at, x.tz
  from (
    select c.id, co.id as company_id, lower(c.email) as email, c.linkedin_url, c.created_at,
      co.fit_score, c.lead_score,
      jsonb_strip_nulls(jsonb_build_object(
        'first_name', nullif(trim(c.first_name), ''),
        'last_name', nullif(trim(c.last_name), ''),
        'full_name', nullif(trim(c.full_name), ''),
        'title', nullif(trim(c.role), ''),
        'company', nullif(trim(co.name), ''),
        'website', nullif(trim(co.website), ''),
        'city', nullif(trim(co.city), ''))) as vars,
      public.email_published_url(c, co.domain) as found_at,
      case coalesce(c.enrichment -> 'email' ->> 'source', c.source ->> 'kind')
        when 'csv' then 'a list you shared with us' when 'website' then 'your company''s website'
        else 'a business directory' end as found_via,
      case when c.consent = 'opted_in' then 'consent'
           when public.consent_only_region(co.country, c.email) is not null then 'conspicuous_publication'
           else 'legitimate_interest' end as basis,
      public.consent_only_region(co.country, c.email) as region,
      public.outreach_country_time_zone(co.country, to_jsonb(co) ->> 'region') as tz
    from public.contacts c
    join public.companies co on co.id = c.company_id and co.workspace_id = ob.workspace_id
    where c.workspace_id = ob.workspace_id
      and c.kind = 'business'
      and c.email is not null
      and c.unsubscribed_at is null
      and not public.is_free_mail(c.email)
      and coalesce(c.email_status, 'unverified') <> 'invalid'
      and (not verified_only or c.email_status = 'valid')
      and not public.address_suppressed(ob.workspace_id, c.email)
      and not public.outreach_platform_suppressed(c.email)
      and not exists (
        select 1 from public.outreach_items oi join public.outreach_batches ob2 on ob2.id = oi.batch_id
        where oi.workspace_id = ob.workspace_id and oi.contact_id = c.id and oi.batch_id <> b
          and ob2.status <> 'cancelled' and oi.status <> 'skipped'
          and oi.created_at > now() - interval '90 days')
      and (l.id is null or (l.kind = 'static' and exists (select 1 from public.lead_list_members m where m.list_id = l.id and m.company_id = co.id))
        or (l.kind = 'filter'
          and (q is null or co.name ilike '%' || q || '%' or co.domain ilike '%' || q || '%')
          and (coalesce(f ->> 'category', '') = '' or co.category ilike '%' || (f ->> 'category') || '%')
          and (coalesce(f ->> 'city', '') = '' or co.city ilike '%' || (f ->> 'city') || '%')
          and (coalesce(f ->> 'min_score', '') !~ '^\d+$' or co.fit_score >= (f ->> 'min_score')::integer)
          and (coalesce(f ->> 'enriched', '') <> 'yes' or co.enriched_at is not null)
          and (coalesce(f ->> 'enriched', '') <> 'no' or co.enriched_at is null)))
      and (companies is null or co.id = any (companies))
      and (people is null or c.id = any (people))
  ) x
  where x.region is null or x.basis = 'consent' or x.found_at is not null
  order by x.fit_score desc nulls last, x.lead_score desc nulls last, x.created_at
  limit room
  on conflict (batch_id, contact_id) do nothing;
  get diagnostics n = row_count;
  perform public.write_audit(ob.workspace_id, 'outreach.people_added', 'outreach_batch', b::text,
    jsonb_build_object('added', n, 'source', case when l.id is not null then 'list' when companies is not null then 'companies' else 'people' end));
  return jsonb_build_object('added', n, 'skipped', greatest(want - n, 0));
end;
$$;

-- A rough time zone from the company's country (and US/CA/AU region), for
-- sending in the recipient's working hours. Null when it can't be told.
create function public.outreach_country_time_zone(country_in text, region_in text)
returns text
language sql immutable set search_path = ''
as $$
  select case upper(coalesce(btrim(country_in), ''))
    when 'GB' then 'Europe/London' when 'UK' then 'Europe/London' when 'UNITED KINGDOM' then 'Europe/London'
    when 'IE' then 'Europe/Dublin' when 'FR' then 'Europe/Paris' when 'DE' then 'Europe/Berlin' when 'ES' then 'Europe/Madrid'
    when 'IT' then 'Europe/Rome' when 'NL' then 'Europe/Amsterdam' when 'BE' then 'Europe/Brussels' when 'SE' then 'Europe/Stockholm'
    when 'NO' then 'Europe/Oslo' when 'DK' then 'Europe/Copenhagen' when 'FI' then 'Europe/Helsinki' when 'PL' then 'Europe/Warsaw'
    when 'PT' then 'Europe/Lisbon' when 'CH' then 'Europe/Zurich' when 'AT' then 'Europe/Vienna' when 'NZ' then 'Pacific/Auckland'
    when 'SG' then 'Asia/Singapore' when 'IN' then 'Asia/Kolkata' when 'JP' then 'Asia/Tokyo' when 'ZA' then 'Africa/Johannesburg'
    when 'AE' then 'Asia/Dubai' when 'IL' then 'Asia/Jerusalem' when 'MX' then 'America/Mexico_City' when 'BR' then 'America/Sao_Paulo'
    when 'US' then case upper(coalesce(btrim(region_in), ''))
      when 'CA' then 'America/Los_Angeles' when 'WA' then 'America/Los_Angeles' when 'OR' then 'America/Los_Angeles' when 'NV' then 'America/Los_Angeles'
      when 'AZ' then 'America/Phoenix' when 'CO' then 'America/Denver' when 'UT' then 'America/Denver' when 'NM' then 'America/Denver'
      when 'MT' then 'America/Denver' when 'ID' then 'America/Denver' when 'WY' then 'America/Denver'
      when 'TX' then 'America/Chicago' when 'IL' then 'America/Chicago' when 'MN' then 'America/Chicago' when 'WI' then 'America/Chicago'
      when 'MO' then 'America/Chicago' when 'IA' then 'America/Chicago' when 'KS' then 'America/Chicago' when 'OK' then 'America/Chicago'
      when 'LA' then 'America/Chicago' when 'AR' then 'America/Chicago' when 'MS' then 'America/Chicago' when 'AL' then 'America/Chicago'
      when 'TN' then 'America/Chicago' when 'NE' then 'America/Chicago' when 'SD' then 'America/Chicago' when 'ND' then 'America/Chicago'
      when 'HI' then 'Pacific/Honolulu' when 'AK' then 'America/Anchorage'
      when '' then null
      else 'America/New_York' end
    when 'CA' then case upper(coalesce(btrim(region_in), ''))
      when 'BC' then 'America/Vancouver' when 'AB' then 'America/Edmonton' when 'SK' then 'America/Regina' when 'MB' then 'America/Winnipeg'
      when 'NS' then 'America/Halifax' when 'NB' then 'America/Moncton' when 'NL' then 'America/St_Johns'
      else 'America/Toronto' end
    when 'AU' then case upper(coalesce(btrim(region_in), ''))
      when 'WA' then 'Australia/Perth' when 'SA' then 'Australia/Adelaide' when 'QLD' then 'Australia/Brisbane'
      when 'NT' then 'Australia/Darwin' when 'VIC' then 'Australia/Melbourne' when 'TAS' then 'Australia/Hobart'
      else 'Australia/Sydney' end
  end
$$;

-- Pause or resume a campaign (owners and editors). Not part of the approval.
create function public.set_outreach_campaign_paused(b uuid, paused boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  ob public.outreach_batches;
begin
  select * into ob from public.outreach_batches where id = b for update;
  if ob.id is null or not public.is_workspace_member(ob.workspace_id) then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ob.workspace_id) then
    raise exception 'Only owners and editors can pause a campaign.' using errcode = '42501';
  end if;
  update public.outreach_batches set paused_at = case when paused then coalesce(paused_at, now()) else null end where id = b;
  perform public.write_audit(ob.workspace_id, case when paused then 'outreach.paused' else 'outreach.resumed' end, 'outreach_batch', b::text, '{}');
end;
$$;

-- Approval (replaces the earlier definition). Legacy batches: unchanged.
-- v2 campaigns pin the mailboxes they send from (every mailbox that can send,
-- unless the campaign picked some) and check the settings.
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
  boxes uuid[];
  addrs text[];
  variants_n integer;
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

  if ob.engine = 'v2' then
    problem := public.outreach_settings_problem(ob.settings);
    if problem is not null then
      raise exception '%', problem using errcode = 'P0001';
    end if;
    select coalesce(array_agg(m.id order by m.address), '{}'), coalesce(array_agg(m.address order by m.address), '{}') into boxes, addrs
    from public.outreach_mailboxes m
    where m.workspace_id = ob.workspace_id and m.status in ('active', 'paused') and 'send' = any (m.capabilities)
      and (ob.mailbox_ids is null or m.id = any (ob.mailbox_ids));
    if cardinality(boxes) = 0 then
      raise exception 'Connect a Gmail or Outlook mailbox to send from first (Outreach › Mailboxes).' using errcode = 'P0001';
    end if;
    ch := null;
    addr := null;
  else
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
      raise exception 'Connect Gmail or Outlook to send.' using errcode = 'P0001';
    end if;
  end if;

  perform public.expire_outreach_approval(b, 'Replaced by a newer request.');

  delete from public.outreach_items i
  where i.batch_id = b and (
    public.address_suppressed(ob.workspace_id, i.email)
    or public.outreach_platform_suppressed(i.email)
    or public.is_free_mail(i.email)
    or exists (select 1 from public.contacts c where c.id = i.contact_id and c.unsubscribed_at is not null));

  select count(*) into n from public.outreach_items where batch_id = b;
  if n = 0 then
    raise exception 'No one is left in this batch.' using errcode = 'P0001';
  end if;
  if ob.engine = 'v2' then
    update public.outreach_batches set mailbox_ids = boxes,
      sender_snapshot = (select jsonb_object_agg(m.id::text, jsonb_build_object(
          'address', m.address, 'provider', m.provider,
          'sender_name', coalesce(m.sender_name, f.sender_name), 'signature', m.signature))
        from public.outreach_mailboxes m where m.id = any (boxes))
    where id = b;
  else
    update public.outreach_batches set channel = ch, sender_address = addr where id = b;
  end if;
  steps_n := jsonb_array_length(ob.steps);
  select coalesce(sum(case when jsonb_typeof(s -> 'variants') = 'array' then jsonb_array_length(s -> 'variants') else 0 end), 0)::integer
    into variants_n from jsonb_array_elements(ob.steps) s;
  if ob.engine = 'v2' then
    lim := coalesce((ob.settings ->> 'daily_limit')::numeric::integer,
      (select coalesce(sum(least(m.daily_limit, public.outreach_mailbox_daily_max())), 0) from public.outreach_mailboxes m where m.id = any (boxes))::integer);
    how := 'from ' || case when cardinality(addrs) = 1 then addrs[1]
                           when cardinality(addrs) <= 3 then array_to_string(addrs, ', ')
                           else cardinality(addrs) || ' mailboxes (' || array_to_string(addrs[1:2], ', ') || ' and others)' end;
  else
    lim := public.outreach_daily_limit(ob.workspace_id);
    how := case ch
      when 'managed' then 'through climbOS managed sending, shown as "' || f.sender_name || ' via climbOS"'
      else 'from ' || addr || ' (' || case ch when 'gmail' then 'Gmail' else 'Outlook' end || ')'
    end;
  end if;
  h := public.outreach_batch_hash(b);
  insert into public.approvals (workspace_id, kind, title, summary, payload, payload_hash, requested_by)
  values (ob.workspace_id, 'outreach.email', 'Send outreach: ' || ob.name,
    'Email ' || n || ' business ' || case when n = 1 then 'contact' else 'contacts' end
      || ' ' || how || ': ' || steps_n || ' '
      || case when steps_n = 1 then 'email' else 'emails' end || ' each at most'
      || case when variants_n > 0 then ' (' || variants_n || ' other ' || case when variants_n = 1 then 'version' else 'versions' end || ' tested)' else '' end
      || ', stopping as soon as someone replies. '
      || 'At most ' || lim || ' new people a day. The first email says where the address was found; every email ends with your postal address and a way to opt out.',
    jsonb_build_object('batch_id', b, 'content_hash', h, 'people', n, 'steps', ob.steps,
      'channel', ch, 'sender_address', addr, 'engine', ob.engine,
      'mailboxes', case when ob.engine = 'v2' then to_jsonb(addrs) end,
      'settings', case when ob.engine = 'v2' then ob.settings end,
      'senders', case when ob.engine = 'v2' then (select x.sender_snapshot from public.outreach_batches x where x.id = b) end,
      'sender_name', f.sender_name, 'postal_address', f.postal_address, 'daily_limit', lim),
    h, (select auth.uid()))
  returning id into appr;
  update public.outreach_batches set status = 'pending', approval_id = appr where id = b;
  perform public.write_audit(ob.workspace_id, 'outreach.approval_requested', 'outreach_batch', b::text,
    jsonb_build_object('approval_id', appr, 'content_hash', h, 'people', n, 'channel', ch, 'engine', ob.engine));
  return appr;
end;
$$;

-- Same as in 20261130130000_outreach_sequences.sql, but v2 campaigns (which
-- have no channel) are stopped too.
create or replace function public.stop_outreach_items(ws uuid, contact_in uuid default null)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  r record;
  n integer := 0;
begin
  for r in
    select i.id, i.contact_id, i.company_id, i.batch_id, i.status, x.reason
    from public.outreach_items i
    join public.outreach_batches b on b.id = i.batch_id
    cross join lateral (select public.outreach_item_stop_reason(i) as reason) x
    where i.workspace_id = ws and (contact_in is null or i.contact_id = contact_in)
      and i.status in ('queued', 'emailed')
      and b.status in ('approved', 'sending') and (b.channel in ('gmail', 'outlook') or b.engine = 'v2')
      and x.reason is not null
  loop
    update public.outreach_items set
      status = case when r.status = 'queued' then 'skipped' else 'stopped' end,
      outcome = r.reason, next_send_at = null, sub_next_at = null, finished_at = coalesce(finished_at, now()), updated_at = now()
    where id = r.id and status = r.status;
    if found then
      n := n + 1;
      if r.status = 'emailed' then
        update public.contacts set outreach_status = 'stopped', outreach_at = now() where id = r.contact_id;
        insert into public.activities (workspace_id, contact_id, company_id, kind, title, details)
        select ws, c.id, r.company_id, 'outreach.stopped', 'Outreach stopped',
          jsonb_build_object('batch_id', r.batch_id, 'item_id', r.id, 'outcome', r.reason)
        from public.contacts c where c.id = r.contact_id;
      end if;
    end if;
  end loop;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Threads and messages
-- ---------------------------------------------------------------------------

create table public.outreach_threads (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  mailbox_id uuid not null references public.outreach_mailboxes (id) on delete cascade,
  -- Erasing a person erases their conversations.
  contact_id uuid references public.contacts (id) on delete cascade,
  batch_id uuid references public.outreach_batches (id) on delete set null,
  item_id uuid references public.outreach_items (id) on delete set null,
  provider_thread_id text check (provider_thread_id is null or char_length(provider_thread_id) <= 500),
  subject text check (subject is null or char_length(subject) <= 400),
  -- The other side of the conversation.
  counterpart text check (counterpart is null or char_length(counterpart) <= 320),
  counterpart_name text check (counterpart_name is null or char_length(counterpart_name) <= 200),
  snippet text check (snippet is null or char_length(snippet) <= 300),
  last_message_at timestamptz,
  last_inbound_at timestamptz,
  message_count integer not null default 0,
  unread boolean not null default false,
  -- Built in (interested, meeting_booked, question, not_now, out_of_office, wrong_person,
  -- not_interested, unsubscribe) or a workspace's own (outreach_labels.key).
  label text check (label is null or label ~ '^[a-z0-9_]{1,40}$'),
  label_source text check (label_source is null or label_source in ('ai', 'rule', 'person')),
  label_at timestamptz,
  snoozed_until timestamptz,
  remind_at timestamptz,
  archived_at timestamptz,
  -- A reply being written: by climbOS (draft_source 'ai') or a person. Never sent without a click.
  draft_body text check (draft_body is null or char_length(draft_body) <= 10000),
  draft_source text check (draft_source is null or draft_source in ('ai', 'person')),
  draft_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (mailbox_id, provider_thread_id)
);
create index outreach_threads_inbox_idx on public.outreach_threads (workspace_id, last_inbound_at desc nulls last) where archived_at is null;
create index outreach_threads_label_idx on public.outreach_threads (workspace_id, label);
create index outreach_threads_remind_idx on public.outreach_threads (remind_at) where remind_at is not null;
create index outreach_threads_item_idx on public.outreach_threads (item_id);

create table public.outreach_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  mailbox_id uuid not null references public.outreach_mailboxes (id) on delete cascade,
  thread_id uuid references public.outreach_threads (id) on delete cascade,
  batch_id uuid references public.outreach_batches (id) on delete set null,
  item_id uuid references public.outreach_items (id) on delete set null,
  contact_id uuid references public.contacts (id) on delete cascade,
  direction text not null check (direction in ('out', 'in')),
  -- out: campaign (a sequence step), subsequence, reply (from the Unibox), placement (a placement test copy).
  -- in: reply, auto_reply (out of office and the like), bounce (a delivery report).
  kind text not null check (kind in ('campaign', 'subsequence', 'reply', 'placement', 'auto_reply', 'bounce')),
  step integer check (step is null or step between 0 and 9),
  variant text check (variant is null or variant ~ '^[A-E]$'),
  -- queued: a reply waiting for the worker; sending: claimed, the provider is being called;
  -- sent; unknown: nobody knows whether it left (never sent again by itself); failed: refused; received.
  status text not null check (status in ('queued', 'sending', 'sent', 'unknown', 'failed', 'received')),
  -- One outgoing email, once: "<item>:<step>" for campaigns, "reply:<request>" for replies.
  idempotency_key text unique check (idempotency_key is null or char_length(idempotency_key) <= 200),
  rfc_message_id text check (rfc_message_id is null or char_length(rfc_message_id) <= 500),
  in_reply_to text check (in_reply_to is null or char_length(in_reply_to) <= 500),
  references_ids text[] not null default '{}' check (cardinality(references_ids) <= 50),
  provider_message_id text check (provider_message_id is null or char_length(provider_message_id) <= 500),
  provider_thread_id text check (provider_thread_id is null or char_length(provider_thread_id) <= 500),
  from_address text check (from_address is null or char_length(from_address) <= 320),
  from_name text check (from_name is null or char_length(from_name) <= 200),
  to_address text check (to_address is null or char_length(to_address) <= 320),
  subject text check (subject is null or char_length(subject) <= 400),
  -- Plain text: the email we sent, or the reply without its quoted history.
  body_text text check (body_text is null or char_length(body_text) <= 20000),
  snippet text check (snippet is null or char_length(snippet) <= 300),
  -- Bounces: { "status": "5.1.1", "hard": true, "recipient": ..., "diagnostic": ... }.
  bounce jsonb check (bounce is null or jsonb_typeof(bounce) = 'object'),
  error text check (error is null or char_length(error) <= 500),
  queued_by uuid references auth.users (id) on delete set null,
  opened_at timestamptz,
  open_count integer not null default 0,
  clicked_at timestamptz,
  click_count integer not null default 0,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  received_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (mailbox_id, provider_message_id)
);
create index outreach_messages_thread_idx on public.outreach_messages (thread_id, created_at);
create index outreach_messages_mailbox_sent_idx on public.outreach_messages (mailbox_id, sent_at) where direction = 'out';
create index outreach_messages_batch_idx on public.outreach_messages (batch_id, kind, step);
create index outreach_messages_rfc_idx on public.outreach_messages (workspace_id, rfc_message_id);
create index outreach_messages_queued_idx on public.outreach_messages (mailbox_id, created_at) where status in ('queued', 'sending');

create table public.outreach_labels (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  key text not null check (key ~ '^[a-z0-9_]{1,40}$'),
  name text not null check (char_length(name) between 1 and 40),
  tone text not null default 'neutral' check (tone in ('good', 'info', 'neutral', 'warn', 'bad')),
  created_at timestamptz not null default now(),
  primary key (workspace_id, key)
);

alter table public.outreach_threads enable row level security;
alter table public.outreach_messages enable row level security;
alter table public.outreach_labels enable row level security;
create policy outreach_threads_select on public.outreach_threads for select to authenticated using (public.is_workspace_member(workspace_id));
create policy outreach_messages_select on public.outreach_messages for select to authenticated using (public.is_workspace_member(workspace_id));
create policy outreach_labels_select on public.outreach_labels for select to authenticated using (public.is_workspace_member(workspace_id));

create trigger outreach_threads_links before insert or update on public.outreach_threads
  for each row execute function public.same_workspace_links();
create trigger outreach_messages_links before insert or update on public.outreach_messages
  for each row execute function public.same_workspace_links();

-- ---------------------------------------------------------------------------
-- 4. Job kinds (safe pattern, as in 20261130160000_funding_search.sql)
-- ---------------------------------------------------------------------------

do $$
declare
  extra text[] := array['outreach_domain_check', 'outreach_placement_test', 'outreach_personalise'];
  kinds text[];
  def text;
  patched text;
  k text;
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def
  from pg_catalog.pg_constraint c
  where c.conname = 'job_requests_kind_check' and c.conrelid = 'public.job_requests'::regclass;
  select array_agg(distinct x.k order by x.k) into kinds
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as k
    union
    select unnest(string_to_array((regexp_match(def, '''\{([a-z_,]*)\}'''))[1], ','))
    union
    select unnest(extra)
  ) x
  where x.k <> '';
  if cardinality(kinds) < 15 or not (kinds @> array['funding_search', 'playbook_run', 'openoutreach_sync']) then
    raise exception 'job_requests_kind_check lists fewer kinds than expected (%); update this migration.', def;
  end if;
  alter table public.job_requests drop constraint job_requests_kind_check;
  execute format('alter table public.job_requests add constraint job_requests_kind_check check (kind = any (%L::text[]))', kinds);

  def := pg_catalog.pg_get_functiondef('public.enqueue_job(uuid, text, jsonb)'::regprocedure);
  foreach k in array extra loop
    if position(quote_literal(k) in def) = 0 then
      patched := regexp_replace(def, '(kind not in \()([^)]*)(\))', '\1\2, ' || quote_literal(k) || '\3');
      if patched = def then
        raise exception 'enqueue_job() no longer lists its kinds as "kind not in (...)"; update this migration.';
      end if;
      def := patched;
    end if;
  end loop;
  execute def;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.outreach_mailboxes, public.outreach_threads, public.outreach_messages, public.outreach_labels from anon, authenticated;
grant select on public.outreach_mailboxes, public.outreach_threads, public.outreach_messages, public.outreach_labels to authenticated;
grant all on public.outreach_mailboxes, public.outreach_threads, public.outreach_messages, public.outreach_labels to service_role;
grant update (settings, mailbox_ids) on public.outreach_batches to authenticated;

revoke all on function
  public.outreach_platform_flag(text), public.outreach_mailbox_daily_max(), public.outreach_scope_capabilities(text, text[]),
  public.remove_outreach_mailbox(uuid), public.update_outreach_mailbox(uuid, jsonb), public.outreach_settings_problem(jsonb),
  public.create_outreach_campaign(uuid, text), public.add_outreach_people(uuid, jsonb, boolean),
  public.outreach_country_time_zone(text, text), public.set_outreach_campaign_paused(uuid, boolean),
  public.connections_outreach_mailbox()
from public, anon, authenticated;

grant execute on function
  public.remove_outreach_mailbox(uuid), public.update_outreach_mailbox(uuid, jsonb), public.outreach_settings_problem(jsonb),
  public.create_outreach_campaign(uuid, text), public.add_outreach_people(uuid, jsonb, boolean),
  public.set_outreach_campaign_paused(uuid, boolean), public.outreach_mailbox_daily_max()
to authenticated;
grant execute on function
  public.outreach_platform_flag(text), public.outreach_mailbox_daily_max(), public.outreach_scope_capabilities(text, text[]),
  public.remove_outreach_mailbox(uuid), public.update_outreach_mailbox(uuid, jsonb), public.outreach_settings_problem(jsonb),
  public.create_outreach_campaign(uuid, text), public.add_outreach_people(uuid, jsonb, boolean),
  public.outreach_country_time_zone(text, text), public.set_outreach_campaign_paused(uuid, boolean)
to service_role;
