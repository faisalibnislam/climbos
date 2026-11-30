-- undo_playbook_run() counted an item as undone whenever its own branch said
-- so, but the BEFORE UPDATE triggers that undo journeys, content, landing page
-- drafts and page edits (20261130230000, 20261130231000, 20261130232000,
-- 20261130233000) can flip that update to 'kept' (already sent, already live,
-- edited since). The run's undone and kept totals, returned and written to the
-- audit log, are now counted from the items' states after the loop, over the
-- items this call handled. Same function as 20261130240000 otherwise (a contact
-- a journey has emailed is kept); grants are kept by create or replace.

create or replace function public.undo_playbook_run(run uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  r public.playbook_runs := public.editable_playbook_run(run);
  ws uuid := r.workspace_id;
  i public.playbook_run_items;
  b public.outreach_batches;
  d public.deals;
  ok boolean;
  why text;
  undone integer := 0;
  kept integer := 0;
  handled bigint[];
begin
  if r.status not in ('done', 'failed', 'cancelled') then
    raise exception 'Only a finished run can be undone.' using errcode = 'P0001';
  end if;
  handled := array(select x.id from public.playbook_run_items x where x.run_id = run and x.state = 'made');
  for i in select * from public.playbook_run_items where run_id = run and id = any (handled) order by id desc loop
    ok := true;
    why := null;
    if not i.reversible then
      ok := false;
      why := case i.kind when 'merge' then 'Merges can''t be undone.' else 'This can''t be undone.' end;
    elsif i.kind = 'outreach_batch' then
      select * into b from public.outreach_batches where id = i.ref::uuid and workspace_id = ws;
      if b.id is null then
        null;
      elsif b.status in ('draft', 'pending', 'cancelled') then
        if b.status = 'pending' then perform public.expire_outreach_approval(b.id, 'The run that made it was undone.'); end if;
        delete from public.outreach_batches where id = b.id and workspace_id = ws;
      elsif b.status in ('approved', 'sending') then
        perform public.cancel_outreach_batch(b.id);
        ok := false;
        why := 'Stopped sending. Emails already sent can''t be unsent.';
      else
        ok := false;
        why := 'Already sent.';
      end if;
    elsif i.kind = 'deal' then
      delete from public.deals where id = i.ref::uuid and workspace_id = ws;
    elsif i.kind = 'deal_stage' then
      select * into d from public.deals where id = i.ref::uuid and workspace_id = ws for update;
      if d.id is not null then
        if d.stage::text = coalesce(i.undo ->> 'to', '') then
          update public.deals set stage = (i.undo ->> 'previous')::public.deal_stage where id = d.id;
        else
          ok := false;
          why := 'The deal moved again since.';
        end if;
      end if;
    elsif i.kind = 'list' then
      delete from public.lead_lists where id = i.ref::uuid and workspace_id = ws;
    elsif i.kind = 'list_member' then
      delete from public.lead_list_members
      where workspace_id = ws and list_id = split_part(i.ref, ':', 1)::uuid and company_id = split_part(i.ref, ':', 2)::uuid;
    elsif i.kind = 'company' then
      if exists (select 1 from public.deals x where x.company_id = i.ref::uuid and x.workspace_id = ws)
         or exists (select 1 from public.outreach_items x join public.outreach_batches y on y.id = x.batch_id
                    where x.company_id = i.ref::uuid and x.workspace_id = ws and y.status not in ('draft', 'pending', 'cancelled')) then
        ok := false;
        why := 'Kept: it''s in use on your pipeline or in outreach.';
      else
        delete from public.companies where id = i.ref::uuid and workspace_id = ws;
      end if;
    elsif i.kind = 'contact' then
      if exists (select 1 from public.outreach_items x join public.outreach_batches y on y.id = x.batch_id
                 where x.contact_id = i.ref::uuid and x.workspace_id = ws and y.status not in ('draft', 'pending', 'cancelled')) then
        ok := false;
        why := 'Kept: they''re in an approved outreach batch.';
      elsif exists (select 1 from public.message_receipts m
                    where m.contact_id = i.ref::uuid and m.workspace_id = ws and m.status <> 'skipped') then
        ok := false;
        why := 'Kept: a journey has already emailed them.';
      else
        delete from public.contacts where id = i.ref::uuid and workspace_id = ws;
      end if;
    elsif i.kind = 'partner' then
      delete from public.partners where id = i.ref::uuid and workspace_id = ws;
    elsif i.kind = 'referral_link' then
      if exists (select 1 from public.tracked_links t where t.id = i.ref::uuid and t.workspace_id = ws and t.clicks > 0) then
        ok := false;
        why := 'Kept: someone already used this referral link.';
      else
        delete from public.tracked_links where id = i.ref::uuid and workspace_id = ws;
      end if;
    end if;
    -- A kind's own trigger may still keep it (and say why) instead.
    update public.playbook_run_items set state = case when ok then 'undone' else 'kept' end, note = why where id = i.id;
  end loop;

  select count(*) filter (where x.state = 'undone'), count(*) filter (where x.state = 'kept')
    into undone, kept
  from public.playbook_run_items x where x.run_id = run and x.id = any (handled);

  update public.playbook_runs set status = 'undone', undone_at = now(), updated_at = now() where id = run;
  perform public.settle_playbook_run(run);
  if r.recommendation_id is not null then
    update public.advisor_recommendations set status = 'planned', status_changed_at = now(), status_changed_by = (select auth.uid())
    where id = r.recommendation_id and status = 'done';
  end if;
  update public.playbook_schedules set status = 'stopped', updated_at = now() where source_run_id = run and status <> 'stopped';
  perform public.write_audit(ws, 'playbook.undone', 'playbook_run', run::text, jsonb_build_object('undone', undone, 'kept', kept));
  return jsonb_build_object('undone', undone, 'kept', kept);
end;
$$;
