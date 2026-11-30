-- climbOS outreach engine, part 2: sending. The worker's engine
-- (apps/worker/src/outreach/engine.ts) sends v2 campaigns one email per
-- mailbox per job, on a queue per mailbox (outreach_mb:<mailbox id>), claimed
-- by inserting the outgoing outreach_messages row with a unique
-- idempotency_key before the provider is called.
--
-- 1. resolve_outreach_send() also settles the engine's message row: a person
--    who checked the Sent folder says whether the email left; "no" frees it
--    to be sent again, "yes" records it as sent. Nothing else ever resends.
-- 2. Webhook events: outreach.email_sent, outreach.reply_received,
--    outreach.lead_interested, outreach.bounced, outreach.unsubscribed
--    (business contact details only: the contact id, the address, the campaign).
-- 3. Reply notifications link to the conversation in the Unibox.

-- ---------------------------------------------------------------------------
-- 1. Unconfirmed sends
-- ---------------------------------------------------------------------------

-- Same as in 20261130130000_outreach_sequences.sql, plus the engine's message row.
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
    update public.outreach_messages set status = 'sent', sent_at = coalesce(sent_at, created_at), updated_at = now()
    where item_id = item and status in ('sending', 'unknown');
  else
    update public.outreach_items set send_token = null, send_started_at = null, send_step = null,
      outcome = case when outcome = 'check_sent_folder' then null else outcome end, updated_at = now()
    where id = item;
    delete from public.outreach_messages where item_id = item and status in ('sending', 'unknown');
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
-- 2. Webhook events
-- ---------------------------------------------------------------------------

-- Keep in sync with WEBHOOK_EVENTS in apps/web/src/lib/api/spec.ts.
create or replace function public.valid_webhook_events(e text[])
returns boolean
language sql immutable set search_path = ''
as $$
  select e is not null and cardinality(e) between 1 and 20
    and e <@ array['*', 'contact.created', 'deal.stage_changed',
      'outreach.email_sent', 'outreach.reply_received', 'outreach.lead_interested', 'outreach.bounced', 'outreach.unsubscribed']::text[]
$$;

create function public.webhook_outreach_message()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.direction = 'out' and new.status = 'sent' and (tg_op = 'INSERT' or old.status is distinct from 'sent')
     and new.kind in ('campaign', 'subsequence', 'reply') then
    perform public.emit_webhook_event(new.workspace_id, 'outreach.email_sent', jsonb_build_object(
      'message_id', new.id, 'campaign_id', new.batch_id, 'contact_id', new.contact_id, 'to', new.to_address,
      'from', new.from_address, 'kind', new.kind, 'step', new.step, 'variant', new.variant, 'sent_at', new.sent_at));
  elsif tg_op = 'INSERT' and new.direction = 'in' and new.kind = 'reply' then
    perform public.emit_webhook_event(new.workspace_id, 'outreach.reply_received', jsonb_build_object(
      'message_id', new.id, 'thread_id', new.thread_id, 'campaign_id', new.batch_id, 'contact_id', new.contact_id,
      'from', new.from_address, 'subject', new.subject, 'received_at', new.received_at));
  end if;
  return null;
end;
$$;
create trigger outreach_messages_webhook after insert or update of status on public.outreach_messages
  for each row execute function public.webhook_outreach_message();

create function public.webhook_outreach_item()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = old.status then return null; end if;
  if new.status = 'bounced' then
    perform public.emit_webhook_event(new.workspace_id, 'outreach.bounced', jsonb_build_object(
      'campaign_id', new.batch_id, 'contact_id', new.contact_id, 'email', new.email, 'outcome', new.outcome));
  elsif new.status = 'opted_out' then
    perform public.emit_webhook_event(new.workspace_id, 'outreach.unsubscribed', jsonb_build_object(
      'campaign_id', new.batch_id, 'contact_id', new.contact_id, 'email', new.email));
  end if;
  return null;
end;
$$;
create trigger outreach_items_webhook after update of status on public.outreach_items
  for each row execute function public.webhook_outreach_item();

create function public.webhook_outreach_thread()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.label = 'interested' and old.label is distinct from 'interested' then
    perform public.emit_webhook_event(new.workspace_id, 'outreach.lead_interested', jsonb_build_object(
      'thread_id', new.id, 'campaign_id', new.batch_id, 'contact_id', new.contact_id, 'email', new.counterpart,
      'labelled_by', case when new.label_source = 'person' then 'person' else 'climbos' end));
  end if;
  return null;
end;
$$;
create trigger outreach_threads_webhook after update of label on public.outreach_threads
  for each row execute function public.webhook_outreach_thread();

-- ---------------------------------------------------------------------------
-- 3. Reply notifications point at the conversation
-- ---------------------------------------------------------------------------

-- Same as in 20261130190000_user_settings.sql, but the link opens the Unibox
-- thread when there is one, and the campaign otherwise.
create or replace function public.notify_outreach_reply()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  creator uuid;
  who text := coalesce(nullif(btrim(new.vars ->> 'full_name'), ''), new.email);
  title text := left('Reply from ' || who, 200);
  thread uuid;
  link text;
  n integer := 0;
begin
  if new.status <> 'replied' or old.status = 'replied' then
    return null;
  end if;
  select t.id into thread from public.outreach_threads t where t.item_id = new.id order by t.last_inbound_at desc nulls last limit 1;
  link := public.workspace_path(new.workspace_id, case when thread is not null then 'outreach/unibox?thread=' || thread::text
                                                       else 'outreach/campaigns/' || new.batch_id::text end);
  select b.created_by into creator from public.outreach_batches b where b.id = new.batch_id;
  if creator is not null then
    n := public.notify(new.workspace_id, 'outreach.reply', title, left(new.reply_excerpt, 300), link, 'user', creator);
  end if;
  if n = 0 then
    perform public.notify(new.workspace_id, 'outreach.reply', title, left(new.reply_excerpt, 300), link, 'editors');
  end if;
  return null;
end;
$$;

revoke all on function public.webhook_outreach_message(), public.webhook_outreach_item(), public.webhook_outreach_thread()
from public, anon, authenticated;
grant execute on function public.webhook_outreach_message(), public.webhook_outreach_item(), public.webhook_outreach_thread() to service_role;
