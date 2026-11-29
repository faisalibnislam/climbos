-- Slice 7, "Retain and learn": email journeys and review requests.
--
-- * journeys and their steps are written by owners and editors while the
--   journey is a draft or paused. Going live is an Action: it creates an
--   approval of kind 'journey.activate' that pins a hash of the journey's
--   content; the journey becomes active only when an owner or editor approves
--   that exact content. Changing the journey while the request waits expires it.
-- * enrollments link a contact to a journey; the send runner (service role)
--   claims due ones with claim_due_enrollments() (for update skip locked).
-- * message_receipts are written BEFORE each provider call, with a unique
--   idempotency key, so a retry can't send twice.
-- * email_events record provider webhooks (bounces, complaints, ...).
-- * unsubscribing (the public /u/[token] page) sets contacts.unsubscribed_at,
--   adds a suppression and stops the contact's enrollments.

create type public.journey_status as enum ('draft', 'active', 'paused');

alter table public.contacts add column unsubscribed_at timestamptz;

create table public.journeys (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  kind text not null default 'custom'
    check (kind in ('welcome', 'abandoned_cart', 'replenishment', 'win_back', 'review_request', 'custom')),
  channel text not null default 'email' check (channel in ('email', 'sms', 'whatsapp')),
  status public.journey_status not null default 'draft',
  -- Local hours 0-23 in `timezone`; start > end crosses midnight; both null means none.
  quiet_start smallint check (quiet_start between 0 and 23),
  quiet_end smallint check (quiet_end between 0 and 23),
  timezone text not null default 'Europe/London' check (char_length(timezone) between 1 and 64),
  from_name text check (char_length(from_name) <= 120),
  reply_to text check (reply_to is null or position('@' in reply_to) > 1),
  -- The postal address the law needs in every marketing email footer.
  postal_address text check (char_length(postal_address) <= 500),
  -- The {{link}} placeholder (store, cart or review page).
  link_url text check (link_url is null or link_url ~ '^https?://'),
  activation_approval_id uuid references public.approvals (id) on delete set null,
  paused_reason text,
  activated_at timestamptz,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((quiet_start is null) = (quiet_end is null))
);
create index journeys_workspace_idx on public.journeys (workspace_id, created_at desc);

create table public.journey_steps (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  journey_id uuid not null references public.journeys (id) on delete cascade,
  position integer not null default 0 check (position >= 0),
  wait_hours integer not null default 0 check (wait_hours between 0 and 8760),
  subject text check (char_length(subject) <= 200),
  body text not null default '' check (char_length(body) <= 10000),
  condition text not null default 'always' check (condition in ('always', 'not_purchased', 'not_opened')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index journey_steps_journey_idx on public.journey_steps (journey_id, position);

create table public.journey_enrollments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  journey_id uuid not null references public.journeys (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  state text not null default 'active' check (state in ('active', 'completed', 'stopped', 'unsubscribed', 'failed')),
  state_reason text,
  started_at timestamptz not null default now(),
  next_send_at timestamptz default now(),
  locked_until timestamptz,
  attempts integer not null default 0,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (journey_id, contact_id)
);
create index journey_enrollments_due_idx on public.journey_enrollments (next_send_at) where state = 'active';
create index journey_enrollments_contact_idx on public.journey_enrollments (contact_id);

create table public.message_receipts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  journey_id uuid references public.journeys (id) on delete set null,
  enrollment_id uuid references public.journey_enrollments (id) on delete set null,
  contact_id uuid references public.contacts (id) on delete set null,
  step_id uuid references public.journey_steps (id) on delete set null,
  channel text not null check (channel in ('email', 'sms', 'whatsapp')),
  to_address text not null,
  subject text,
  idempotency_key text not null unique check (idempotency_key ~ '^[0-9a-f]{64}$'),
  status text not null default 'queued'
    check (status in ('queued', 'sent', 'failed', 'bounced', 'complained', 'skipped')),
  reason text,
  provider text,
  provider_message_id text unique,
  opened_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status not in ('skipped', 'failed') or reason is not null)
);
create index message_receipts_workspace_idx on public.message_receipts (workspace_id, created_at desc);
create index message_receipts_enrollment_idx on public.message_receipts (enrollment_id);

create table public.email_events (
  id bigint generated always as identity primary key,
  workspace_id uuid references public.workspaces (id) on delete cascade,
  receipt_id uuid references public.message_receipts (id) on delete set null,
  provider text not null default 'resend',
  provider_event_id text not null,
  type text not null,
  address text,
  payload jsonb not null default '{}',
  created_at timestamptz not null default now(),
  unique (provider, provider_event_id)
);
create index email_events_workspace_idx on public.email_events (workspace_id, created_at desc);

alter table public.journeys enable row level security;
alter table public.journey_steps enable row level security;
alter table public.journey_enrollments enable row level security;
alter table public.message_receipts enable row level security;
alter table public.email_events enable row level security;

-- ---------------------------------------------------------------------------
-- Policies: members read; owners and editors write drafts; the service role
-- (send runner, webhooks) writes receipts and events.
-- ---------------------------------------------------------------------------

create policy journeys_select on public.journeys for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy journeys_insert on public.journeys for insert to authenticated
  with check (public.can_edit_workspace(workspace_id) and status = 'draft' and activation_approval_id is null);
create policy journeys_update on public.journeys for update to authenticated
  using (public.can_edit_workspace(workspace_id) and status <> 'active')
  with check (public.can_edit_workspace(workspace_id));
create policy journeys_delete on public.journeys for delete to authenticated
  using (public.can_edit_workspace(workspace_id) and status <> 'active');

create policy journey_steps_select on public.journey_steps for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy journey_steps_insert on public.journey_steps for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));
create policy journey_steps_update on public.journey_steps for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy journey_steps_delete on public.journey_steps for delete to authenticated
  using (public.can_edit_workspace(workspace_id));

create policy journey_enrollments_select on public.journey_enrollments for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy journey_enrollments_insert on public.journey_enrollments for insert to authenticated
  with check (public.can_edit_workspace(workspace_id) and state = 'active' and created_by = (select auth.uid()));
create policy journey_enrollments_update on public.journey_enrollments for update to authenticated
  using (public.can_edit_workspace(workspace_id))
  with check (public.can_edit_workspace(workspace_id) and state in ('active', 'stopped'));
create policy journey_enrollments_delete on public.journey_enrollments for delete to authenticated
  using (public.can_edit_workspace(workspace_id));

create policy message_receipts_select on public.message_receipts for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy email_events_select on public.email_events for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------------------
-- Integrity triggers
-- ---------------------------------------------------------------------------

-- Steps and enrollments must belong to the journey's workspace (and the contact's).
create function public.journey_links()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  r jsonb := to_jsonb(new);
begin
  if not exists (select 1 from public.journeys j where j.id = new.journey_id and j.workspace_id = new.workspace_id) then
    raise exception 'That journey belongs to another workspace.' using errcode = '23514';
  end if;
  if (r ->> 'contact_id') is not null
     and not exists (select 1 from public.contacts c where c.id = (r ->> 'contact_id')::uuid and c.workspace_id = new.workspace_id) then
    raise exception 'That contact belongs to another workspace.' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' and (new.workspace_id <> old.workspace_id or new.journey_id <> old.journey_id) then
    raise exception 'Rows can''t move between journeys.' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' then new.updated_at := now(); end if;
  return new;
end;
$$;
create trigger journey_steps_links before insert or update on public.journey_steps
  for each row execute function public.journey_links();
create trigger journey_enrollments_links before insert or update on public.journey_enrollments
  for each row execute function public.journey_links();

-- A fingerprint of everything an approver signs off: settings and steps.
create function public.journey_content_hash(j uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'name', jr.name, 'kind', jr.kind, 'channel', jr.channel,
    'quiet', jsonb_build_array(jr.quiet_start, jr.quiet_end, jr.timezone),
    'from', jsonb_build_array(jr.from_name, jr.reply_to, jr.postal_address, jr.link_url),
    'steps', coalesce((
      select jsonb_agg(jsonb_build_array(s.id, s.position, s.wait_hours, s.subject, s.body, s.condition) order by s.position, s.created_at)
      from public.journey_steps s where s.journey_id = jr.id
    ), '[]'::jsonb)
  )::text, 'UTF8')), 'hex')
  from public.journeys jr where jr.id = j
$$;

-- Any change to a journey's content expires a waiting activation request, so
-- what goes live is always exactly what was approved.
create function public.expire_journey_activation(j uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  appr uuid;
begin
  select activation_approval_id into appr from public.journeys where id = j;
  if appr is null then return; end if;
  update public.approvals set status = 'expired', decided_at = now(),
    decision_note = coalesce(decision_note, 'The journey changed after the request.')
  where id = appr and status = 'pending';
end;
$$;

create function public.journey_steps_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  jid uuid := coalesce(new.journey_id, old.journey_id);
begin
  -- pg_trigger_depth() > 1 is a cascade (a journey or workspace being deleted).
  if pg_trigger_depth() = 1 and exists (select 1 from public.journeys j where j.id = jid and j.status = 'active') then
    raise exception 'Pause the journey before changing its steps.' using errcode = '55000';
  end if;
  perform public.expire_journey_activation(jid);
  return coalesce(new, old);
end;
$$;
create trigger journey_steps_changed after insert or update or delete on public.journey_steps
  for each row execute function public.journey_steps_changed();

create function public.journeys_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  new.updated_at := now();
  if (new.name, new.kind, new.channel, new.quiet_start, new.quiet_end, new.timezone,
      new.from_name, new.reply_to, new.postal_address, new.link_url)
     is distinct from
     (old.name, old.kind, old.channel, old.quiet_start, old.quiet_end, old.timezone,
      old.from_name, old.reply_to, old.postal_address, old.link_url) then
    perform public.expire_journey_activation(new.id);
  end if;
  return new;
end;
$$;
create trigger journeys_changed before update on public.journeys
  for each row execute function public.journeys_changed();

-- Only the system clears an unsubscribe: an editor can't re-subscribe someone.
create function public.keep_unsubscribe()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.unsubscribed_at is not null and new.unsubscribed_at is distinct from old.unsubscribed_at
     and current_user in ('authenticated', 'anon') then
    raise exception 'People who unsubscribed can only opt in again themselves.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger contacts_keep_unsubscribe before update on public.contacts
  for each row execute function public.keep_unsubscribe();

-- ---------------------------------------------------------------------------
-- Activation through approvals
-- ---------------------------------------------------------------------------

create function public.request_journey_activation(j uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  jr public.journeys;
  n integer;
  appr uuid;
  h text;
begin
  select * into jr from public.journeys where id = j for update;
  if jr.id is null or not public.is_workspace_member(jr.workspace_id) then
    raise exception 'Journey not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(jr.workspace_id) then
    raise exception 'Only owners and editors can ask to turn a journey on.' using errcode = '42501';
  end if;
  if jr.status = 'active' then
    raise exception 'This journey is already on.' using errcode = 'P0001';
  end if;
  select count(*) into n from public.journey_steps where journey_id = j;
  if n = 0 then
    raise exception 'Add at least one step first.' using errcode = 'P0001';
  end if;
  if jr.channel = 'email' and coalesce(trim(jr.postal_address), '') = '' then
    raise exception 'Add your postal address: every marketing email has to show it.' using errcode = 'P0001';
  end if;
  if jr.channel = 'email' and exists (
    select 1 from public.journey_steps where journey_id = j and coalesce(trim(subject), '') = ''
  ) then
    raise exception 'Every email step needs a subject.' using errcode = 'P0001';
  end if;

  perform public.expire_journey_activation(j);
  h := public.journey_content_hash(j);
  insert into public.approvals (workspace_id, kind, title, summary, payload, payload_hash, requested_by)
  values (jr.workspace_id, 'journey.activate', 'Turn on journey: ' || jr.name,
    n || ' ' || case when n = 1 then 'step' else 'steps' end || ' by ' || jr.channel
      || '. Sends only to eligible, opted-in contacts, with an unsubscribe link in every message.',
    jsonb_build_object('journey_id', j, 'content_hash', h, 'steps', n, 'channel', jr.channel),
    h, (select auth.uid()))
  returning id into appr;
  update public.journeys set activation_approval_id = appr where id = j;
  perform public.write_audit(jr.workspace_id, 'journey.activation_requested', 'journey', j::text,
    jsonb_build_object('approval_id', appr, 'content_hash', h));
  return appr;
end;
$$;

-- Runs when decide_approval() approves: turns the journey on if its content
-- still matches what was approved.
create function public.apply_journey_approval()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  jid uuid;
begin
  if new.kind <> 'journey.activate' or new.status <> 'approved' or old.status <> 'pending' then
    return new;
  end if;
  jid := (new.payload ->> 'journey_id')::uuid;
  update public.journeys
  set status = 'active', activated_at = now(), paused_reason = null
  where id = jid and workspace_id = new.workspace_id and status <> 'active'
    and activation_approval_id = new.id
    and public.journey_content_hash(id) = new.payload_hash;
  if found then
    perform public.write_audit(new.workspace_id, 'journey.activated', 'journey', jid::text,
      jsonb_build_object('approval_id', new.id));
  end if;
  return new;
end;
$$;
create trigger approvals_journey_activate after update of status on public.approvals
  for each row execute function public.apply_journey_approval();

create function public.pause_journey(j uuid, why text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  jr public.journeys;
begin
  select * into jr from public.journeys where id = j for update;
  if jr.id is null or not public.is_workspace_member(jr.workspace_id) then
    raise exception 'Journey not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(jr.workspace_id) then
    raise exception 'Only owners and editors can pause a journey.' using errcode = '42501';
  end if;
  if jr.status <> 'active' then return; end if;
  update public.journeys set status = 'paused', paused_reason = coalesce(nullif(trim(why), ''), 'Paused by a person.'),
    activation_approval_id = null
  where id = j;
  perform public.write_audit(jr.workspace_id, 'journey.paused', 'journey', j::text, jsonb_build_object('reason', why));
end;
$$;

-- ---------------------------------------------------------------------------
-- Send runner (service role only)
-- ---------------------------------------------------------------------------

-- Claims due enrollments of active journeys for a short lease, so two runners
-- never work on the same enrollment at once.
create function public.claim_due_enrollments(max_rows integer default 50, lease_seconds integer default 300)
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
  set locked_until = now() + make_interval(secs => greatest(30, least(coalesce(lease_seconds, 300), 3600))),
      attempts = e.attempts + 1
  from due
  where e.id = due.id
  returning e.*;
end;
$$;

-- A provider webhook: records the event once, updates the receipt and, for
-- bounces and complaints, suppresses the address. Service role only.
create function public.record_email_event(
  evt_provider text, evt_id text, evt_type text, evt_message_id text, evt_address text, evt_payload jsonb default '{}'
)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  rc public.message_receipts;
  addr text := lower(trim(evt_address));
begin
  select * into rc from public.message_receipts where provider_message_id = evt_message_id;
  insert into public.email_events (workspace_id, receipt_id, provider, provider_event_id, type, address, payload)
  values (rc.workspace_id, rc.id, evt_provider, evt_id, evt_type, coalesce(addr, rc.to_address), coalesce(evt_payload, '{}'))
  on conflict (provider, provider_event_id) do nothing;
  if not found then return false; end if;
  if rc.id is null then return true; end if;

  addr := coalesce(nullif(addr, ''), lower(rc.to_address));
  if evt_type in ('bounced', 'complained') then
    update public.message_receipts set status = evt_type, updated_at = now() where id = rc.id;
    if position('@' in addr) > 1 then
      insert into public.suppressions (workspace_id, value, reason)
      values (rc.workspace_id, addr, case when evt_type = 'bounced' then 'bounced' else 'complained' end)
      on conflict (workspace_id, value) do nothing;
    end if;
    if rc.enrollment_id is not null then
      update public.journey_enrollments set state = 'stopped', state_reason = 'The address ' || evt_type || '.', next_send_at = null
      where id = rc.enrollment_id and state = 'active';
    end if;
  elsif evt_type = 'opened' then
    update public.message_receipts set opened_at = coalesce(opened_at, now()), updated_at = now() where id = rc.id;
  end if;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- Public unsubscribe (the /u/[token] route verifies the signed token first)
-- ---------------------------------------------------------------------------

-- Does only one thing: marks the contact unsubscribed, suppresses the address
-- and stops their journeys. Returns the workspace name for the confirmation page.
create function public.unsubscribe_contact(ws uuid, contact uuid)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  c public.contacts;
  ws_name text;
begin
  select * into c from public.contacts where id = contact and workspace_id = ws for update;
  if c.id is null then return null; end if;
  select name into ws_name from public.workspaces where id = ws;
  if c.unsubscribed_at is null then
    update public.contacts set unsubscribed_at = now(), updated_at = now() where id = c.id;
    perform public.write_audit(ws, 'contact.unsubscribed', 'contact', c.id::text, '{}');
  end if;
  if c.email is not null and position('@' in c.email) > 1 then
    insert into public.suppressions (workspace_id, value, reason)
    values (ws, lower(trim(c.email)), 'unsubscribed')
    on conflict (workspace_id, value) do nothing;
  end if;
  update public.journey_enrollments set state = 'unsubscribed', state_reason = 'Unsubscribed.', next_send_at = null
  where contact_id = c.id and state = 'active';
  return coalesce(ws_name, 'this business');
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.journeys, public.journey_steps, public.journey_enrollments, public.message_receipts, public.email_events
  from anon, authenticated;
revoke all on function
  public.journey_links(), public.journey_content_hash(uuid), public.expire_journey_activation(uuid),
  public.journey_steps_changed(), public.journeys_changed(), public.keep_unsubscribe(),
  public.request_journey_activation(uuid), public.apply_journey_approval(), public.pause_journey(uuid, text),
  public.claim_due_enrollments(integer, integer),
  public.record_email_event(text, text, text, text, text, jsonb),
  public.unsubscribe_contact(uuid, uuid)
  from public, anon, authenticated;

grant all on public.journeys, public.journey_steps, public.journey_enrollments, public.message_receipts, public.email_events
  to service_role;
grant usage, select on sequence public.email_events_id_seq to service_role;

grant select, delete on public.journeys to authenticated;
grant insert (workspace_id, name, kind, channel, quiet_start, quiet_end, timezone, from_name, reply_to, postal_address, link_url, created_by)
  on public.journeys to authenticated;
grant update (name, channel, quiet_start, quiet_end, timezone, from_name, reply_to, postal_address, link_url)
  on public.journeys to authenticated;
grant select, insert, update, delete on public.journey_steps to authenticated;
grant select, delete on public.journey_enrollments to authenticated;
grant insert (workspace_id, journey_id, contact_id, next_send_at, created_by) on public.journey_enrollments to authenticated;
grant update (state, state_reason) on public.journey_enrollments to authenticated;
grant select on public.message_receipts, public.email_events to authenticated;

grant execute on function public.request_journey_activation(uuid), public.pause_journey(uuid, text) to authenticated, service_role;
grant execute on function public.journey_content_hash(uuid) to service_role;
grant execute on function public.claim_due_enrollments(integer, integer) to service_role;
grant execute on function public.record_email_event(text, text, text, text, text, jsonb) to service_role;
grant execute on function public.unsubscribe_contact(uuid, uuid) to anon, authenticated, service_role;
-- Trigger functions run as their owner; no one calls them directly.
