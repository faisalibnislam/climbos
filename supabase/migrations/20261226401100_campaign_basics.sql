-- Campaign basics (docs/audit-basics-2026-12.md item 12): duplicate, delete a draft, archive and unarchive.
-- Search by name and paging are the list page's (it reads outreach_batches under row-level security).
--
-- 1. outreach_batches.archived_at: archived campaigns are hidden from the list by default and never send (archiving
--    a live campaign pauses it; set_outreach_campaign_archived says so, so Undo can resume it).
-- 2. duplicate_outreach_campaign(b): a new draft named "<name> copy" with the sequence, settings and mailboxes; never
--    the people, sends, approval or results.
-- 3. delete_outreach_campaign_draft(b): a draft that never went out. Anything approved or sent is archived instead.

alter table public.outreach_batches add column archived_at timestamptz;
create index outreach_batches_listed_idx on public.outreach_batches (workspace_id, created_at desc) where archived_at is null;

create function public.duplicate_outreach_campaign(b uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  ob public.outreach_batches;
  nm text;
  id_ uuid;
begin
  select * into ob from public.outreach_batches where id = b;
  if ob.id is null or not public.is_workspace_member(ob.workspace_id) then raise exception 'Campaign not found.' using errcode = 'P0002'; end if;
  if not public.can_edit_workspace(ob.workspace_id) then raise exception 'Only people on the team can build campaigns.' using errcode = '42501'; end if;
  nm := left(ob.name, 115) || ' copy';
  insert into public.outreach_batches (workspace_id, name, steps, engine, settings, mailbox_ids, channel, sender_address, created_by)
  values (ob.workspace_id, nm, ob.steps, ob.engine, ob.settings, ob.mailbox_ids, ob.channel, ob.sender_address, (select auth.uid()))
  returning id into id_;
  perform public.write_audit(ob.workspace_id, 'outreach.batch_duplicated', 'outreach_batch', id_::text, jsonb_build_object('from', ob.id));
  return id_;
end;
$$;

create function public.delete_outreach_campaign_draft(b uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  ob public.outreach_batches;
begin
  select * into ob from public.outreach_batches where id = b for update;
  if ob.id is null or not public.is_workspace_member(ob.workspace_id) then raise exception 'Campaign not found.' using errcode = 'P0002'; end if;
  if not public.can_edit_workspace(ob.workspace_id) then raise exception 'Only people on the team can delete campaigns.' using errcode = '42501'; end if;
  if ob.status <> 'draft' or ob.approved_at is not null or ob.started_at is not null
     or exists (select 1 from public.outreach_messages m where m.batch_id = ob.id)
     or exists (select 1 from public.outreach_items i where i.batch_id = ob.id and i.status not in ('queued', 'skipped')) then
    raise exception 'Only a draft that never sent can be deleted. Archive this campaign instead.' using errcode = 'P0001';
  end if;
  delete from public.outreach_batches where id = ob.id;
  perform public.write_audit(ob.workspace_id, 'outreach.batch_deleted', 'outreach_batch', ob.id::text, jsonb_build_object('name', ob.name));
end;
$$;

-- Archives or brings back a campaign. Returns { "paused": true } when archiving paused a live campaign.
create function public.set_outreach_campaign_archived(b uuid, archived boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  ob public.outreach_batches;
  paused boolean := false;
begin
  select * into ob from public.outreach_batches where id = b for update;
  if ob.id is null or not public.is_workspace_member(ob.workspace_id) then raise exception 'Campaign not found.' using errcode = 'P0002'; end if;
  if not public.can_edit_workspace(ob.workspace_id) then raise exception 'Only people on the team can archive campaigns.' using errcode = '42501'; end if;
  if archived then
    paused := ob.status in ('approved', 'sending') and ob.paused_at is null;
    update public.outreach_batches set archived_at = coalesce(archived_at, now()), paused_at = case when paused then now() else paused_at end, updated_at = now() where id = ob.id;
  else
    update public.outreach_batches set archived_at = null, updated_at = now() where id = ob.id;
  end if;
  perform public.write_audit(ob.workspace_id, case when archived then 'outreach.batch_archived' else 'outreach.batch_unarchived' end, 'outreach_batch', ob.id::text, jsonb_build_object('paused', paused));
  return jsonb_build_object('paused', paused);
end;
$$;

-- An archived campaign never sends: resuming it waits until it's brought back.
create function public.outreach_batches_archived_stays_paused()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.archived_at is not null and new.paused_at is null and new.status in ('approved', 'sending') then
    raise exception 'Bring the campaign back from the archive before resuming it.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger outreach_batches_archived_stays_paused before update of paused_at, archived_at on public.outreach_batches
  for each row execute function public.outreach_batches_archived_stays_paused();

revoke all on function public.duplicate_outreach_campaign(uuid), public.delete_outreach_campaign_draft(uuid), public.set_outreach_campaign_archived(uuid, boolean),
  public.outreach_batches_archived_stays_paused()
from public, anon, authenticated;
grant execute on function public.duplicate_outreach_campaign(uuid), public.delete_outreach_campaign_draft(uuid), public.set_outreach_campaign_archived(uuid, boolean) to authenticated, service_role;
