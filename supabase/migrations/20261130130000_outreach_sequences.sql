-- Outreach sequences: a batch's emails become an ordered sequence of up to
-- five steps (the first email and up to four follow-ups), sent from the
-- workspace's own Gmail or Outlook mailbox. Builds on what was already there
-- (20261129231000_outreach.sql, 20261129270000_outreach_managed.sql,
-- 20261129300000_worker_safety.sql, 20261129320000_security_hardening.sql):
-- batches already carried steps, the owner already approved the whole batch
-- once (the approval hash covers every step), the worker already sent
-- follow-ups in the opener's thread and read only headers for replies and
-- bounces. This migration adds:
--
-- * Up to five steps. Each follow-up waits delay_days (1 to 30) after the
--   previous email, in working days (Monday to Friday, the default) or, with
--   "business_days": false, calendar days. Sends still only happen inside the
--   sending window (weekdays, 08:00 to 18:00 where the business is).
-- * A follow-up may have its own subject. Without one it is
--   "Re: <first subject>" and goes in the same thread; with a different one it
--   starts a new thread from the same mailbox (Gmail threads only on a
--   matching subject). outreach_items.extra_threads keeps those threads so
--   replies to them stop the sequence too.
-- * outreach_next_send_at(): the schedule, in one place (the worker and
--   resolve_outreach_send() both use it).
-- * Automatic stops the moment something changes, not only at the next worker
--   run: outreach_item_stop_reason() says why someone may no longer be emailed
--   (unsubscribed, on a do-not-contact list, address marked invalid, no longer
--   a business contact, address changed, or email marketing consent withdrawn),
--   and triggers on contacts, suppressions, platform suppressions and consent
--   records stop own-mailbox people at once. Managed sending is untouched: its
--   people are stopped by the worker, which also tells the bridge.
-- * stop_outreach_item(): an owner or editor stops one person by hand.
-- * outreach_step_stats(): sent, waiting, replied, bounced, opted out and
--   stopped per step, for the batch page.
--
-- Nothing here sends anything, and every safeguard stays: the owner's
-- approval (its hash covers each step's subject, wait and body), daily limits,
-- the sending window, the pause switch, suppressions, the footer and
-- unsubscribe link, and "never send again an email whose outcome is unknown".

-- ---------------------------------------------------------------------------
-- 1. Up to five steps
-- ---------------------------------------------------------------------------

alter table public.outreach_batches drop constraint if exists outreach_batches_steps_check;
alter table public.outreach_batches add constraint outreach_batches_steps_check
  check (jsonb_typeof(steps) = 'array' and jsonb_array_length(steps) <= 5 and octet_length(steps::text) <= 60000);

alter table public.outreach_items drop constraint if exists outreach_items_steps_sent_check;
alter table public.outreach_items add constraint outreach_items_steps_sent_check check (steps_sent between 0 and 5);
alter table public.outreach_items drop constraint if exists outreach_items_message_ids_check;
alter table public.outreach_items add constraint outreach_items_message_ids_check check (cardinality(message_ids) <= 5);

-- Follow-ups sent with their own subject start their own thread:
-- [{ "message_id": text, "thread_ref": text | null }] (Gmail threadId, Graph conversationId).
alter table public.outreach_items
  add column if not exists extra_threads jsonb not null default '[]'
    check (jsonb_typeof(extra_threads) = 'array' and jsonb_array_length(extra_threads) <= 4 and octet_length(extra_threads::text) <= 8000);

-- What's wrong with a batch's steps, or null when they can be sent
-- (mirrors stepsProblem() in packages/leads/src/outreach.ts).
create or replace function public.outreach_steps_problem(steps jsonb)
returns text
language plpgsql immutable set search_path = ''
as $$
declare
  n integer := case when jsonb_typeof(steps) = 'array' then jsonb_array_length(steps) else 0 end;
  i integer;
  s jsonb;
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
      -- Nested so the cast only runs on a number.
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
  end loop;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. The schedule
-- ---------------------------------------------------------------------------

-- When the next email is due for someone who has had `sent` emails, the last
-- at from_ts: the next step's wait, in working days (Monday to Friday, UTC,
-- same time of day) unless the step says "business_days": false. After the
-- last step: five working days, after which a person with no reply counts as
-- finished. The worker still sends only inside the sending window.
create or replace function public.outreach_next_send_at(from_ts timestamptz, steps jsonb, sent integer)
returns timestamptz
language plpgsql immutable set search_path = ''
as $$
declare
  s jsonb := case when jsonb_typeof(steps) = 'array' and sent >= 0 then steps -> sent end;
  n integer := 5;
  business boolean := true;
  d timestamptz := from_ts;
begin
  if from_ts is null then return null; end if;
  if jsonb_typeof(s) = 'object' then
    if jsonb_typeof(s -> 'delay_days') = 'number' then
      n := greatest(0, least(30, trunc((s ->> 'delay_days')::numeric)::integer));
    else
      n := 3;
    end if;
    if jsonb_typeof(s -> 'business_days') = 'boolean' then
      business := (s ->> 'business_days')::boolean;
    end if;
  end if;
  if not business then
    return from_ts + make_interval(hours => 24 * n);
  end if;
  while n > 0 loop
    d := d + interval '24 hours';
    if extract(isodow from (d at time zone 'UTC')) < 6 then
      n := n - 1;
    end if;
  end loop;
  return d;
end;
$$;

-- Same as in 20261129300000_worker_safety.sql, but the next email follows the
-- step's own wait (working or calendar days) instead of calendar days.
create or replace function public.resolve_outreach_send(item uuid, was_sent boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  it public.outreach_items;
  steps jsonb;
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
    update public.outreach_items set
      status = case when status = 'queued' then 'emailed' else status end,
      steps_sent = greatest(steps_sent, coalesce(send_step, steps_sent) + 1),
      pushed_at = coalesce(pushed_at, send_started_at), emailed_at = coalesce(emailed_at, send_started_at),
      next_send_at = case when status in ('queued', 'emailed')
        then public.outreach_next_send_at(send_started_at, steps, coalesce(send_step, steps_sent) + 1) else next_send_at end,
      send_token = null, send_started_at = null, send_step = null,
      outcome = case when outcome = 'check_sent_folder' then null else outcome end, updated_at = now()
    where id = item;
  else
    update public.outreach_items set send_token = null, send_started_at = null, send_step = null,
      outcome = case when outcome = 'check_sent_folder' then null else outcome end, updated_at = now()
    where id = item;
  end if;
  if not exists (select 1 from public.outreach_items u where u.batch_id = it.batch_id and u.send_token is not null) then
    update public.outreach_batches set last_error = null
    where id = it.batch_id and last_error like 'climbOS couldn''t confirm whether its email%';
  end if;
  perform public.write_audit(it.workspace_id, 'outreach.send_resolved', 'outreach_item', item::text,
    jsonb_build_object('was_sent', was_sent));
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Automatic stops
-- ---------------------------------------------------------------------------

-- Why this person may no longer get outreach email, or null when they may.
-- Replies, bounces and opt-outs are statuses of their own (set by the worker);
-- this covers what changes on the contact or the do-not-contact lists.
create or replace function public.outreach_item_stop_reason(i public.outreach_items)
returns text
language sql stable security definer set search_path = ''
as $$
  select case
    when c.id is null then 'erased'
    when c.unsubscribed_at is not null then 'unsubscribed'
    when public.address_suppressed(i.workspace_id, i.email) or public.outreach_platform_suppressed(i.email) then 'suppressed'
    when c.email_status = 'invalid' then 'email_invalid'
    when c.kind is distinct from 'business' then 'not_business'
    when lower(btrim(coalesce(c.email, ''))) <> i.email then 'email_changed'
    -- Their latest email-marketing record is a withdrawal (an objection counts whatever the basis was).
    when coalesce((
      select not k.granted from public.contact_consents k
      where k.contact_id = c.id and k.channel = 'email' and k.purpose = 'marketing'
      order by k.created_at desc, k.id desc limit 1), false) then 'consent_withdrawn'
    when i.legal_basis = 'consent' and not public.contact_marketing_ok(c.id, 'email') then 'consent_withdrawn'
  end
  from (select 1) one
  left join public.contacts c on c.id = i.contact_id
$$;

-- Stops a workspace's own-mailbox people (one contact's, or everyone's) whom
-- outreach_item_stop_reason() rules out: people not emailed yet are skipped,
-- people part-way through stop. Returns how many changed.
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
      and b.status in ('approved', 'sending') and b.channel in ('gmail', 'outlook')
      and x.reason is not null
  loop
    update public.outreach_items set
      status = case when r.status = 'queued' then 'skipped' else 'stopped' end,
      outcome = r.reason, next_send_at = null, finished_at = coalesce(finished_at, now()), updated_at = now()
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

create or replace function public.outreach_contact_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.stop_outreach_items(new.workspace_id, new.id);
  return null;
end;
$$;
drop trigger if exists contacts_outreach_stop on public.contacts;
create trigger contacts_outreach_stop
  after update of unsubscribed_at, consent, marketing_channels, kind, email_status, email on public.contacts
  for each row
  when ((new.unsubscribed_at, new.consent, new.marketing_channels, new.kind, new.email_status, new.email)
        is distinct from (old.unsubscribed_at, old.consent, old.marketing_channels, old.kind, old.email_status, old.email))
  execute function public.outreach_contact_changed();

create or replace function public.outreach_consent_withdrawn()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.stop_outreach_items(new.workspace_id, new.contact_id);
  return null;
end;
$$;
drop trigger if exists contact_consents_outreach_stop on public.contact_consents;
create trigger contact_consents_outreach_stop after insert on public.contact_consents
  for each row when (new.channel = 'email' and new.purpose = 'marketing' and not new.granted)
  execute function public.outreach_consent_withdrawn();

create or replace function public.outreach_suppression_added()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.stop_outreach_items(new.workspace_id, null);
  return null;
end;
$$;
drop trigger if exists suppressions_outreach_stop on public.suppressions;
create trigger suppressions_outreach_stop after insert on public.suppressions
  for each row execute function public.outreach_suppression_added();

create or replace function public.outreach_platform_suppression_added()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  w uuid;
begin
  for w in
    select distinct i.workspace_id from public.outreach_items i
    where i.status in ('queued', 'emailed') and (i.email = new.value or split_part(i.email, '@', 2) = new.value)
  loop
    perform public.stop_outreach_items(w, null);
  end loop;
  return null;
end;
$$;
drop trigger if exists outreach_platform_suppressions_stop on public.outreach_platform_suppressions;
create trigger outreach_platform_suppressions_stop after insert on public.outreach_platform_suppressions
  for each row execute function public.outreach_platform_suppression_added();

-- ---------------------------------------------------------------------------
-- 4. Stopping one person by hand
-- ---------------------------------------------------------------------------

create or replace function public.stop_outreach_item(item uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  it public.outreach_items;
  ob public.outreach_batches;
begin
  select * into it from public.outreach_items where id = item for update;
  if it.id is null or not public.is_workspace_member(it.workspace_id) then
    raise exception 'Not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(it.workspace_id) then
    raise exception 'Only owners and editors can stop outreach.' using errcode = '42501';
  end if;
  if it.status not in ('queued', 'pushed', 'emailed') then
    return;
  end if;
  select * into ob from public.outreach_batches where id = it.batch_id;
  if ob.status in ('draft', 'pending') then
    raise exception 'This batch isn''t approved yet: remove the person from it instead.' using errcode = 'P0001';
  end if;
  if ob.channel = 'managed' and it.status <> 'queued' then
    raise exception 'This person is with managed sending. Cancel the batch to stop them.' using errcode = 'P0001';
  end if;
  update public.outreach_items set status = 'stopped', outcome = 'stopped_manually', next_send_at = null,
    finished_at = coalesce(finished_at, now()), updated_at = now()
  where id = item;
  if it.status = 'emailed' then
    update public.contacts set outreach_status = 'stopped', outreach_at = now() where id = it.contact_id;
    insert into public.activities (workspace_id, contact_id, company_id, kind, title, details, actor_id)
    values (it.workspace_id, it.contact_id, it.company_id, 'outreach.stopped', 'Outreach stopped',
      jsonb_build_object('batch_id', it.batch_id, 'item_id', it.id, 'outcome', 'stopped_manually'), (select auth.uid()));
  end if;
  perform public.write_audit(it.workspace_id, 'outreach.person_stopped', 'outreach_item', item::text,
    jsonb_build_object('batch_id', it.batch_id, 'steps_sent', it.steps_sent));
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Results per step
-- ---------------------------------------------------------------------------

-- For each step: how many people have had it, how many wait for it, and how
-- many replied, bounced, opted out, stopped or finished right after it.
-- Security invoker: row-level security keeps it to the workspace's members.
create or replace function public.outreach_step_stats(b uuid)
returns jsonb
language sql stable set search_path = ''
as $$
  select coalesce(jsonb_agg(to_jsonb(t) order by t.step), '[]'::jsonb)
  from (
    select s.n as step,
      count(i.id) filter (where i.steps_sent >= s.n) as sent,
      count(i.id) filter (where (s.n = 1 and i.status = 'queued') or (s.n > 1 and i.status = 'emailed' and i.steps_sent = s.n - 1)) as waiting,
      count(i.id) filter (where i.status = 'replied' and i.steps_sent = s.n) as replied,
      count(i.id) filter (where i.status = 'bounced' and i.steps_sent = s.n) as bounced,
      count(i.id) filter (where i.status = 'opted_out' and i.steps_sent = s.n) as opted_out,
      count(i.id) filter (where i.status in ('stopped', 'skipped') and i.steps_sent = s.n - 1) as stopped,
      count(i.id) filter (where i.status = 'finished' and i.steps_sent = s.n) as finished
    from public.outreach_batches ob
    cross join lateral generate_series(1, greatest(jsonb_array_length(ob.steps), 1)) s(n)
    left join public.outreach_items i on i.batch_id = ob.id
    where ob.id = b
    group by s.n
  ) t
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function
  public.outreach_next_send_at(timestamptz, jsonb, integer),
  public.outreach_item_stop_reason(public.outreach_items),
  public.stop_outreach_items(uuid, uuid),
  public.outreach_contact_changed(), public.outreach_consent_withdrawn(),
  public.outreach_suppression_added(), public.outreach_platform_suppression_added(),
  public.stop_outreach_item(uuid), public.outreach_step_stats(uuid)
  from public, anon, authenticated;
grant execute on function public.stop_outreach_item(uuid), public.outreach_step_stats(uuid) to authenticated, service_role;
grant execute on function
  public.outreach_next_send_at(timestamptz, jsonb, integer),
  public.outreach_item_stop_reason(public.outreach_items),
  public.stop_outreach_items(uuid, uuid)
  to service_role;
