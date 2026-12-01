-- climbOS managed sending, finished and switched on (owner, 2026-12-01: the
-- legal review is done and approved). docs/outreach.md "Managed sending".
--
-- Managed sending used to mean the OpenOutreach bridge (a Python service on
-- Fly) in front of a pool of mailboxes. climbOS is now a local, team-only Mac
-- app, so the pool goes through the same outreach engine as the mailboxes a
-- team connects itself (apps/worker/src/outreach/): every safeguard of that
-- engine applies unchanged (approval of the whole campaign, exactly-once
-- sending, the footer with the postal address, one-click unsubscribe,
-- suppression lists, per-mailbox limits and warm-up, health pauses).
--
-- 1. Pool mailboxes (outreach_pool_mailboxes, staff only, app passwords sealed
--    with CONNECTIONS_KEY as before) gain the host they live on (Google
--    Workspace or Microsoft 365, read from the SMTP host). An Owner lends free
--    pool mailboxes to their workspace (use_managed_mailboxes): each becomes an
--    outreach_mailboxes row with source 'managed' and pool_mailbox_id. The
--    engine sends over SMTP and reads replies, bounces and complaints over IMAP.
--    A pool mailbox serves one workspace at a time; removing the workspace's
--    mailbox returns it to the pool. Staff pausing or retiring a pool mailbox
--    pauses the workspace's mailbox; a new cap or warm-up stage lowers its limit.
-- 2. Limits: a managed mailbox never sends more than its pool cap (the smaller
--    of the staff cap and the warm-up stage's: 5, 10, 20, 30, 40 a day), and no
--    sending domain sends more than outreach_domain_daily_max cold emails a day
--    across all its mailboxes (150 by default; free-mail domains excluded).
-- 3. Complaints: outreach_messages kind 'complaint' (a feedback-loop report
--    about an email climbOS sent). A complaint, opt-out or hard bounce on a
--    managed mailbox also goes on the platform-wide suppression list.
-- 4. Every email that leaves (or might have) is written to the audit log with
--    its mailbox and channel, next to the approvals already there.
-- 5. outreach_managed_enabled is true, stored and by default. No bridge is
--    needed any more: managed sending is available when it is on and a pool
--    mailbox has its password.
-- 6. Staff: admin_managed_sending() (the checklist, the pool and who uses it)
--    and admin_outreach_check_now() queues the engine's own check
--    (outreach_managed_check: SMTP and IMAP sign-in and DNS, nothing sent).
--
-- No new job kinds: outreach_managed_check is a worker task queued directly,
-- like the old managed check.

-- ---------------------------------------------------------------------------
-- 0. Helper: add values to a "col in (...)" / "col = any (array[...])" check,
--    keeping every value the current definition lists.
-- ---------------------------------------------------------------------------

create function public.climbos_extend_check(tbl regclass, cname text, col text, extra text[])
returns void
language plpgsql set search_path = ''
as $$
declare
  def text;
  vals text[];
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def
  from pg_catalog.pg_constraint c where c.conname = cname and c.conrelid = tbl;
  if def is null then
    raise exception 'Check % on % not found; update this migration.', cname, tbl;
  end if;
  select array_agg(distinct x.v order by x.v) into vals
  from (select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as v union select unnest(extra)) x
  where x.v <> '';
  if cardinality(vals) <= cardinality(extra) then
    raise exception 'Check % lists no values (%); update this migration.', cname, def;
  end if;
  execute format('alter table %s drop constraint %I', tbl, cname);
  execute format('alter table %s add constraint %I check (%I = any (%L::text[]))', tbl, cname, col, vals);
end;
$$;

select public.climbos_extend_check('public.outreach_mailboxes'::regclass, 'outreach_mailboxes_source_check', 'source', array['managed']);
select public.climbos_extend_check('public.outreach_messages'::regclass, 'outreach_messages_kind_check', 'kind', array['complaint']);
drop function public.climbos_extend_check(regclass, text, text, text[]);

-- ---------------------------------------------------------------------------
-- 1. Pool mailboxes and the workspace mailboxes they back
-- ---------------------------------------------------------------------------

alter table public.outreach_pool_mailboxes
  add column provider text not null default 'gmail' check (provider in ('gmail', 'outlook'));

-- Google Workspace unless the SMTP host is Microsoft's.
create function public.outreach_pool_mailbox_provider()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.provider := case when coalesce(new.smtp_host, '') ~* '(office365|outlook)\.com$' then 'outlook' else 'gmail' end;
  return new;
end;
$$;
create trigger outreach_pool_mailboxes_provider before insert or update of smtp_host on public.outreach_pool_mailboxes
  for each row execute function public.outreach_pool_mailbox_provider();
update public.outreach_pool_mailboxes set smtp_host = smtp_host;

alter table public.outreach_mailboxes
  add column pool_mailbox_id uuid references public.outreach_pool_mailboxes (id) on delete set null;
create unique index outreach_mailboxes_pool_idx on public.outreach_mailboxes (pool_mailbox_id) where pool_mailbox_id is not null;

-- A pool mailbox's cap: 0 unless active, else the smaller of the staff cap and
-- its warm-up stage's (mirrors poolMailboxCap() in packages/leads/src/outreach.ts).
create function public.outreach_pool_cap(p public.outreach_pool_mailboxes)
returns integer
language sql immutable set search_path = ''
as $$
  select case when p.status <> 'active' then 0
    else greatest(0, least(p.daily_cap, (array[5, 10, 20, 30, 40])[greatest(1, least(5, p.warmup_stage))])) end
$$;

-- Staff changes reach the workspace's mailbox: a pause or retirement pauses it
-- (resuming the pool mailbox resumes it, unless a person paused it), and its
-- daily limit follows the pool cap. Losing the password stops it too.
create function public.outreach_pool_mailbox_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  why text;
begin
  if new.status <> 'active' or new.password_ciphertext is null then
    why := case
      when new.status = 'retired' then 'climbOS retired this sending mailbox. Remove it, or use another climbOS mailbox.'
      when new.password_ciphertext is null then 'climbOS is reconnecting this sending mailbox.'
      else 'climbOS paused this sending mailbox' || coalesce(': ' || new.status_reason, '.') end;
    update public.outreach_mailboxes set status = 'paused', auto_paused = true, status_reason = left(why, 300), updated_at = now()
    where pool_mailbox_id = new.id and (status = 'active' or (auto_paused and status_reason is distinct from left(why, 300)));
  elsif old.status <> 'active' or old.password_ciphertext is null then
    update public.outreach_mailboxes set status = 'active', auto_paused = false, status_reason = null, updated_at = now()
    where pool_mailbox_id = new.id and status = 'paused' and auto_paused and status_reason like 'climbOS %';
  end if;
  update public.outreach_mailboxes set daily_limit = greatest(1, public.outreach_pool_cap(new)), updated_at = now()
  where pool_mailbox_id = new.id and public.outreach_pool_cap(new) > 0 and daily_limit > public.outreach_pool_cap(new);
  return null;
end;
$$;
create trigger outreach_pool_mailboxes_changed after update of status, password_ciphertext, daily_cap, warmup_stage
  on public.outreach_pool_mailboxes for each row execute function public.outreach_pool_mailbox_changed();

-- True when a mailbox is free to lend: active, with its password, nobody using it.
create function public.outreach_pool_free(p public.outreach_pool_mailboxes)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select p.status = 'active' and p.password_ciphertext is not null
    and not exists (select 1 from public.outreach_mailboxes m where m.pool_mailbox_id = p.id)
$$;

-- ---------------------------------------------------------------------------
-- 2. The switch, limits and availability
-- ---------------------------------------------------------------------------

insert into public.platform_settings (key, value) values
  ('outreach_managed_enabled', 'true'),
  ('outreach_domain_daily_max', '150')
on conflict (key) do nothing;
update public.platform_settings set value = 'true', updated_at = now() where key = 'outreach_managed_enabled' and value is distinct from 'true'::jsonb;

-- On unless staff switch it off.
create or replace function public.outreach_managed_enabled()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select s.value = 'true'::jsonb from public.platform_settings s where s.key = 'outreach_managed_enabled'), true)
$$;

-- Managed sending can take new mailboxes: switched on, and a pool mailbox with its password is active.
create or replace function public.outreach_managed_available()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.outreach_managed_enabled()
    and exists (select 1 from public.outreach_pool_mailboxes m where m.status = 'active' and m.password_ciphertext is not null)
$$;

-- Cold emails one sending domain may send a day, across all its mailboxes and workspaces.
create function public.outreach_domain_daily_max()
returns integer
language sql stable security definer set search_path = ''
as $$
  select greatest(1, public.outreach_platform_limit('outreach_domain_daily_max', 150))
$$;

-- ---------------------------------------------------------------------------
-- 3. Workspaces: managed sending beside their own mailboxes
-- ---------------------------------------------------------------------------

-- What the Mailboxes page offers: whether managed sending is on, how many pool
-- mailboxes are free, and how many this workspace uses. Nothing technical.
create function public.outreach_managed_options(ws uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'enabled', public.outreach_managed_enabled(),
    'free', (select count(*) from public.outreach_pool_mailboxes p where public.outreach_pool_free(p)),
    'free_per_day', coalesce((select sum(public.outreach_pool_cap(p)) from public.outreach_pool_mailboxes p where public.outreach_pool_free(p)), 0),
    'in_use', (select count(*) from public.outreach_mailboxes m where m.workspace_id = ws and m.source = 'managed'),
    'can_use', public.is_workspace_owner(ws));
end;
$$;

-- Lends up to how_many free pool mailboxes to a workspace (Owners). Returns
-- how many were added. They send only for campaigns a person approves, like
-- every other mailbox.
create function public.use_managed_mailboxes(ws uuid, how_many integer default 1)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  p public.outreach_pool_mailboxes;
  n integer := 0;
  mid uuid;
begin
  if not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.is_workspace_owner(ws) then
    raise exception 'Only the workspace owner can add sending mailboxes.' using errcode = '42501';
  end if;
  if not public.outreach_managed_enabled() then
    raise exception 'climbOS managed sending is switched off.' using errcode = 'P0001';
  end if;
  if how_many is null or how_many not between 1 and 20 then
    raise exception 'Choose 1 to 20 mailboxes.' using errcode = '22023';
  end if;
  for p in
    select * from public.outreach_pool_mailboxes x
    where public.outreach_pool_free(x)
      and not exists (select 1 from public.outreach_mailboxes m where m.workspace_id = ws and m.address = x.address)
    order by x.warmup_stage desc, x.created_at, x.id
    limit how_many
    for update skip locked
  loop
    insert into public.outreach_mailboxes (workspace_id, source, provider, address, pool_mailbox_id, daily_limit, status, capabilities, provider_ref)
    values (ws, 'managed', p.provider, p.address, p.id, greatest(1, least(public.outreach_pool_cap(p), public.outreach_mailbox_daily_max())),
      'active', array['send', 'read', 'modify'], null)
    returning id into mid;
    perform public.write_audit(ws, 'outreach.managed_mailbox_added', 'outreach_mailbox', mid::text,
      jsonb_build_object('pool_mailbox_id', p.id, 'address', p.address));
    n := n + 1;
  end loop;
  if n = 0 then
    raise exception 'No climbOS sending mailbox is free right now. Ask an Admin to add one in Admin › Managed sending.' using errcode = 'P0001';
  end if;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Suppression across workspaces, and the audit log of sends
-- ---------------------------------------------------------------------------

-- A managed mailbox's opt-outs (a "stop" reply, the unsubscribe link), hard
-- bounces and complaints stop all managed email to that address, in every
-- workspace (as with the old bridge). A workspace's own do-not-contact list
-- stays its own.
create function public.outreach_managed_item_stopped()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if (new.status in ('opted_out', 'bounced') or (new.status = 'stopped' and new.outcome = 'unsubscribed'))
     and old.status is distinct from new.status and new.mailbox_id is not null
     and exists (select 1 from public.outreach_mailboxes m where m.id = new.mailbox_id and m.source = 'managed') then
    insert into public.outreach_platform_suppressions (value, reason, source, workspace_id)
    values (lower(btrim(new.email)), left(coalesce(new.outcome, new.status), 200), case when new.status = 'bounced' then 'bounce' else 'opt_out' end, new.workspace_id)
    on conflict (value) do nothing;
  end if;
  return null;
end;
$$;
create trigger outreach_items_managed_stopped after update of status on public.outreach_items
  for each row execute function public.outreach_managed_item_stopped();

-- One audit row per email that left (or may have left: 'unknown').
create function public.outreach_message_audit()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  m record;
begin
  if new.direction = 'out' and new.kind in ('campaign', 'subsequence', 'reply') and new.status in ('sent', 'unknown')
     and (tg_op = 'INSERT' or old.status not in ('sent', 'unknown')) then
    select x.source, x.provider into m from public.outreach_mailboxes x where x.id = new.mailbox_id;
    perform public.write_audit(new.workspace_id, case when new.status = 'sent' then 'outreach.email_sent' else 'outreach.email_unconfirmed' end,
      'outreach_message', new.id::text,
      jsonb_build_object('mailbox_id', new.mailbox_id, 'from', new.from_address, 'channel', case when m.source = 'managed' then 'managed' else m.provider end,
        'campaign_id', new.batch_id, 'approval_id', (select b.approval_id from public.outreach_batches b where b.id = new.batch_id),
        'kind', new.kind, 'step', new.step, 'queued_by', new.queued_by));
  end if;
  return null;
end;
$$;
create trigger outreach_messages_audit after insert or update of status on public.outreach_messages
  for each row execute function public.outreach_message_audit();

-- ---------------------------------------------------------------------------
-- 5. Staff: the checklist, the pool and who uses it
-- ---------------------------------------------------------------------------

create function public.admin_managed_sending()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  s public.outreach_managed_service;
begin
  perform public.require_platform_admin();
  select * into s from public.outreach_managed_service where id;
  return jsonb_build_object(
    'enabled', public.outreach_managed_enabled(),
    'available', public.outreach_managed_available(),
    'domain_daily_max', public.outreach_domain_daily_max(),
    'mailbox_daily_max', public.outreach_mailbox_daily_max(),
    -- What the worker last saw (links, sign-ins, DNS): written by outreach_health and outreach_managed_check.
    'engine', coalesce(s.health, '{}'::jsonb),
    'engine_checked_at', s.last_checked_at,
    'reacher', exists (select 1 from public.platform_secrets k where k.provider = 'reacher' and k.active),
    'seeds', (select count(*) from public.outreach_seed_mailboxes x where x.status = 'active' and 'placement' = any (x.purposes)),
    'warmup_enabled', public.outreach_platform_flag('outreach_warmup_enabled'),
    'mailboxes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'address', p.address, 'domain', split_part(p.address, '@', 2), 'provider', p.provider, 'display_name', p.display_name,
        'has_password', p.password_ciphertext is not null,
        'smtp_host', p.smtp_host, 'smtp_port', p.smtp_port, 'imap_host', p.imap_host, 'imap_port', p.imap_port,
        'daily_cap', p.daily_cap, 'warmup_stage', p.warmup_stage, 'stage_changed_at', p.stage_changed_at, 'cap', public.outreach_pool_cap(p),
        'status', p.status, 'status_reason', p.status_reason, 'health', p.health, 'last_synced_at', p.last_synced_at, 'last_error', p.last_error,
        'workspace', (select jsonb_build_object('id', w.id, 'name', w.name, 'slug', w.slug, 'mailbox_status', m.status,
                        'has_postal_address', (select f.postal_address is not null from public.outreach_sender(w.id) f))
                      from public.outreach_mailboxes m join public.workspaces w on w.id = m.workspace_id where m.pool_mailbox_id = p.id),
        'sent_today', (select count(*) from public.outreach_messages x join public.outreach_mailboxes m on m.id = x.mailbox_id
                       where m.pool_mailbox_id = p.id and x.direction = 'out' and x.kind in ('campaign', 'subsequence')
                         and x.status in ('sending', 'sent', 'unknown') and x.created_at >= date_trunc('day', now())),
        'sent_7d', (select count(*) from public.outreach_messages x join public.outreach_mailboxes m on m.id = x.mailbox_id
                    where m.pool_mailbox_id = p.id and x.direction = 'out' and x.kind in ('campaign', 'subsequence') and x.status = 'sent'
                      and x.sent_at > now() - interval '7 days'),
        'bounced_7d', (select count(*) from public.outreach_messages x join public.outreach_mailboxes m on m.id = x.mailbox_id
                       where m.pool_mailbox_id = p.id and x.kind = 'bounce' and x.received_at > now() - interval '7 days'),
        'complaints_7d', (select count(*) from public.outreach_messages x join public.outreach_mailboxes m on m.id = x.mailbox_id
                          where m.pool_mailbox_id = p.id and x.kind = 'complaint' and x.received_at > now() - interval '7 days'))
        order by p.status, p.address)
      from public.outreach_pool_mailboxes p
    ), '[]'::jsonb),
    'suppressions', (select count(*) from public.outreach_platform_suppressions));
end;
$$;

-- Asks the worker to check the pool now (sign-ins and DNS; nothing is sent).
create or replace function public.admin_outreach_check_now()
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  if not exists (select 1 from pg_catalog.pg_namespace where nspname = 'graphile_worker') then
    return false;
  end if;
  execute 'select graphile_worker.add_job(identifier => $1, payload => $2, max_attempts => 1, job_key => $3)'
    using 'outreach_managed_check', json_build_object('requested_by', (select auth.uid())), 'outreach_managed_check';
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function
  public.outreach_pool_mailbox_provider(), public.outreach_pool_cap(public.outreach_pool_mailboxes),
  public.outreach_pool_mailbox_changed(), public.outreach_pool_free(public.outreach_pool_mailboxes),
  public.outreach_domain_daily_max(), public.outreach_managed_options(uuid), public.use_managed_mailboxes(uuid, integer),
  public.outreach_managed_item_stopped(), public.outreach_message_audit(), public.admin_managed_sending()
  from public, anon;
grant execute on function public.outreach_managed_options(uuid), public.use_managed_mailboxes(uuid, integer), public.admin_managed_sending()
  to authenticated;
grant execute on function public.outreach_pool_cap(public.outreach_pool_mailboxes), public.outreach_pool_free(public.outreach_pool_mailboxes),
  public.outreach_domain_daily_max()
  to service_role;
