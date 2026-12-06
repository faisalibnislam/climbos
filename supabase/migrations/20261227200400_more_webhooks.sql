-- Outgoing webhooks for more events (docs/gaps-2026-12.md G28).
--
-- Before: contact.created, deal.stage_changed and the outreach events email_sent, reply_received, lead_interested,
-- bounced and unsubscribed. New:
--   outreach.person_added       someone was added to a campaign (waiting_for_approval when it's running, G7)
--   outreach.reply_labelled     a reply got a label (any label; lead_interested still fires for Interested)
--   outreach.meeting_booked     a reply was marked Meeting booked
--   outreach.campaign_started   a campaign was approved and starts sending
--   outreach.campaign_finished  everyone in a campaign is done (replied, finished, stopped, bounced, opted out)
--   task.completed              a task was marked done
--   lead.status_changed         a person's or company's lead status changed (by hand or by climbOS)
-- Keep in sync with WEBHOOK_EVENTS in apps/web/src/lib/api/spec.ts.

create or replace function public.valid_webhook_events(e text[])
returns boolean
language sql immutable set search_path = ''
as $$
  select e is not null and cardinality(e) between 1 and 20
    and e <@ array['*', 'contact.created', 'deal.stage_changed',
      'outreach.email_sent', 'outreach.reply_received', 'outreach.lead_interested', 'outreach.bounced', 'outreach.unsubscribed',
      'outreach.person_added', 'outreach.reply_labelled', 'outreach.meeting_booked', 'outreach.campaign_started',
      'outreach.campaign_finished', 'task.completed', 'lead.status_changed']::text[]
$$;

-- Someone added to a campaign.
create function public.webhook_outreach_item_added()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.emit_webhook_event(new.workspace_id, 'outreach.person_added', jsonb_build_object(
    'campaign_id', new.batch_id, 'contact_id', new.contact_id, 'email', new.email,
    'waiting_for_approval', new.pending_approval));
  return null;
end;
$$;
create trigger outreach_items_added_webhook after insert on public.outreach_items
  for each row execute function public.webhook_outreach_item_added();

-- As in 20261130270000, plus campaign_finished once no one in the campaign is still waiting for an email.
create or replace function public.webhook_outreach_item()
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
  if old.status in ('queued', 'pushed', 'emailed') and new.status not in ('queued', 'pushed', 'emailed')
     and exists (select 1 from public.outreach_batches b where b.id = new.batch_id and b.status in ('approved', 'sending', 'done'))
     and not exists (select 1 from public.outreach_items i where i.batch_id = new.batch_id and i.id <> new.id
                     and (i.status in ('queued', 'pushed', 'emailed') or i.pending_approval)) then
    perform public.emit_webhook_event(new.workspace_id, 'outreach.campaign_finished', (
      select jsonb_build_object('campaign_id', b.id, 'name', b.name,
        'people', (select count(*) from public.outreach_items i where i.batch_id = b.id),
        'replied', (select count(*) from public.outreach_items i where i.batch_id = b.id and i.status = 'replied'))
      from public.outreach_batches b where b.id = new.batch_id));
  end if;
  return null;
end;
$$;

-- As in 20261130270000, plus reply_labelled for any label and meeting_booked.
create or replace function public.webhook_outreach_thread()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  data jsonb := jsonb_build_object('thread_id', new.id, 'campaign_id', new.batch_id, 'contact_id', new.contact_id, 'email', new.counterpart,
    'labelled_by', case when new.label_source = 'person' then 'person' else 'climbos' end);
begin
  if new.label is not distinct from old.label or new.label is null then return null; end if;
  perform public.emit_webhook_event(new.workspace_id, 'outreach.reply_labelled', data || jsonb_build_object('label', new.label, 'previous_label', old.label));
  if new.label = 'interested' then
    perform public.emit_webhook_event(new.workspace_id, 'outreach.lead_interested', data);
  elsif new.label = 'meeting_booked' then
    perform public.emit_webhook_event(new.workspace_id, 'outreach.meeting_booked', data);
  end if;
  return null;
end;
$$;

-- A campaign approved: it starts sending. (A later approval of changes, G7, isn't a start.)
create function public.webhook_outreach_batch()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'approved' and old.status = 'pending' then
    perform public.emit_webhook_event(new.workspace_id, 'outreach.campaign_started', jsonb_build_object(
      'campaign_id', new.id, 'name', new.name, 'people', (select count(*) from public.outreach_items i where i.batch_id = new.id),
      'approved_at', new.approved_at));
  end if;
  return null;
end;
$$;
create trigger outreach_batches_webhook after update of status on public.outreach_batches
  for each row execute function public.webhook_outreach_batch();

create function public.webhook_task_completed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'done' and old.status is distinct from 'done' then
    perform public.emit_webhook_event(new.workspace_id, 'task.completed', jsonb_build_object(
      'task_id', new.id, 'title', new.title, 'contact_id', new.contact_id, 'company_id', new.company_id, 'deal_id', new.deal_id,
      'assignee', new.assignee, 'done_by', new.done_by, 'done_at', coalesce(new.done_at, now()), 'source', new.source));
  end if;
  return null;
end;
$$;
create trigger tasks_completed_webhook after update of status on public.tasks
  for each row execute function public.webhook_task_completed();

create function public.webhook_lead_status()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.lead_status is not distinct from old.lead_status then return null; end if;
  perform public.emit_webhook_event(new.workspace_id, 'lead.status_changed', jsonb_build_object(
    'kind', case when tg_table_name = 'contacts' then 'person' else 'company' end,
    case when tg_table_name = 'contacts' then 'contact_id' else 'company_id' end, new.id,
    'status', new.lead_status, 'previous_status', old.lead_status));
  return null;
end;
$$;
create trigger contacts_lead_status_webhook after update of lead_status on public.contacts
  for each row execute function public.webhook_lead_status();
create trigger companies_lead_status_webhook after update of lead_status on public.companies
  for each row execute function public.webhook_lead_status();

revoke all on function public.webhook_outreach_item_added(), public.webhook_outreach_batch(), public.webhook_task_completed(),
  public.webhook_lead_status() from public, anon, authenticated;
