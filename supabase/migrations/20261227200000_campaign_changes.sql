-- An approved campaign takes changes and new people (docs/gaps-2026-12.md G7).
--
-- Before this, an approved campaign was frozen: add_outreach_people() raised "This campaign was approved. Start a
-- new campaign for more people.", and the steps, name and settings were locked. Every send still needs an Owner or
-- Admin's approval, so nothing below lets a change go out unapproved:
--
-- 1. Changes to the name, the emails (steps) or the settings of an approved campaign are saved as a pending
--    revision (outreach_batches.revision) by save_outreach_revision(). The approved version keeps sending as it was.
-- 2. People added to an approved campaign wait (outreach_items.pending_approval, forced by a before-insert trigger
--    whatever path inserts them). The sender never picks them, and they're left out of the approval hash, so the
--    approved campaign keeps matching.
-- 3. request_outreach_revision() asks for one approval (kind outreach.email, payload.revision = true) covering the
--    pending changes and people. Any change to either while it waits expires the request.
-- 4. When an Owner or Admin approves it, apply_outreach_revision() applies the changes, releases the people, and
--    records the campaign's new hash against that approval (outreach_approved_hashes). outreach_approval_matches()
--    accepts a hash recorded there for the campaign's current approval, so the sender goes on with the new version.
--    A rejection keeps the pending changes so they can be fixed and asked again.
-- 5. discard_outreach_revision() drops the pending changes and the waiting people.
--
-- Mailboxes stay locked after approval (unchanged). Legacy (non-v2) batches are unchanged.

alter table public.outreach_batches
  add column revision jsonb,
  add column revision_approval_id uuid references public.approvals (id) on delete set null;
alter table public.outreach_items add column pending_approval boolean not null default false;
create index outreach_items_pending_idx on public.outreach_items (batch_id) where pending_approval;

-- Every campaign hash an Owner or Admin approval produced by approving changes. Written only by
-- apply_outreach_revision(); nobody else can write or read it directly.
create table public.outreach_approved_hashes (
  batch_id uuid not null references public.outreach_batches (id) on delete cascade,
  approval_id uuid not null references public.approvals (id) on delete cascade,
  hash text not null,
  created_at timestamptz not null default now(),
  primary key (batch_id, approval_id)
);
alter table public.outreach_approved_hashes enable row level security;
revoke all on public.outreach_approved_hashes from anon, authenticated;
grant all on public.outreach_approved_hashes to service_role;

-- The approval hash, as in 20261130260000_outreach_engine.sql, but people waiting for approval are left out (none
-- were before this migration, so every existing approval keeps matching).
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
        from public.outreach_items i where i.batch_id = ob.id and not i.pending_approval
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

-- True when an Owner or Admin approved exactly the campaign's current content: either the approval's own hash, or a
-- hash recorded when that approval applied changes.
create or replace function public.outreach_approval_matches(b uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select ob.status in ('approved', 'sending')
       and a.status = 'approved'
       and a.kind = 'outreach.email'
       and a.workspace_id = ob.workspace_id
       and (a.payload_hash = ob.approved_hash
            or exists (select 1 from public.outreach_approved_hashes h
                       where h.batch_id = ob.id and h.approval_id = a.id and h.hash = ob.approved_hash))
       and ob.approved_hash = public.outreach_batch_hash(ob.id)
    from public.outreach_batches ob
    join public.approvals a on a.id = ob.approval_id
    where ob.id = b
  ), false)
$$;

-- What a request for changes covers: the approved version it starts from, the pending changes and the waiting people.
create function public.outreach_revision_hash(b uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
      'kind', 'outreach.revision',
      'batch', ob.id,
      'base', ob.approved_hash,
      'revision', coalesce(ob.revision, '{}'::jsonb),
      'people', coalesce((
        select jsonb_agg(jsonb_build_array(i.id, i.contact_id, i.email, i.vars, i.message, i.send_after) order by i.id)
        from public.outreach_items i where i.batch_id = ob.id and i.pending_approval
      ), '[]'::jsonb)
    )::text, 'UTF8')), 'hex')
  from public.outreach_batches ob
  where ob.id = b
$$;

-- Expires a waiting request for changes (the pending changes and people stay).
create function public.expire_outreach_revision(b uuid, why text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  appr uuid;
begin
  select revision_approval_id into appr from public.outreach_batches where id = b;
  if appr is null then return; end if;
  update public.approvals set status = 'expired', decided_at = now(), decision_note = coalesce(decision_note, why)
  where id = appr and status = 'pending';
  update public.outreach_batches set revision_approval_id = null where id = b;
end;
$$;

-- As in 20261130260000, but apply_outreach_revision() may change an approved campaign (it sets
-- climbos.outreach_revision to the campaign's id for its own update).
create or replace function public.outreach_batches_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  problem text;
begin
  new.updated_at := now();
  if (new.name, new.steps, new.list_id, new.settings, new.mailbox_ids) is distinct from (old.name, old.steps, old.list_id, old.settings, old.mailbox_ids) then
    if old.status not in ('draft', 'pending')
       and not (coalesce(current_setting('climbos.outreach_revision', true), '') = old.id::text
                and (new.list_id, new.mailbox_ids) is not distinct from (old.list_id, old.mailbox_ids)) then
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

-- People added to an approved campaign wait for approval, whatever adds them.
create function public.outreach_items_wait_for_approval()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not new.pending_approval
     and exists (select 1 from public.outreach_batches b where b.id = new.batch_id and b.status not in ('draft', 'pending')) then
    new.pending_approval := true;
  end if;
  return new;
end;
$$;
create trigger outreach_items_wait_for_approval before insert on public.outreach_items
  for each row execute function public.outreach_items_wait_for_approval();

-- As in 20261129231000, but people waiting for approval may be added to or taken out of an approved v2 campaign
-- (which expires a waiting request for changes).
create or replace function public.outreach_items_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  bid uuid := coalesce(new.batch_id, old.batch_id);
  st public.outreach_batch_status;
  eng text;
  waiting boolean := case when tg_op = 'INSERT' then new.pending_approval else old.pending_approval end;
begin
  -- pg_trigger_depth() > 1 is a cascade (a batch, contact or workspace being deleted).
  if pg_trigger_depth() > 1 then return coalesce(new, old); end if;
  select status, engine into st, eng from public.outreach_batches where id = bid;
  if st is null then return coalesce(new, old); end if;
  if st not in ('draft', 'pending') then
    if waiting and eng = 'v2' and st in ('approved', 'sending') then
      perform public.expire_outreach_revision(bid, 'The people waiting changed after the request.');
      return coalesce(new, old);
    end if;
    raise exception 'People can''t be added to or removed from an approved batch.' using errcode = '55000';
  end if;
  if st = 'pending' then
    perform public.expire_outreach_approval(bid, 'The people in the batch changed after the request.');
  end if;
  return coalesce(new, old);
end;
$$;

-- add_outreach_people() (patched as it stands) adds to an approved v2 campaign too; the trigger above makes them wait.
do $$
declare
  def text;
  from_text constant text := E'  if ob.status not in (''draft'', ''pending'') then\n    raise exception ''This campaign was approved. Start a new campaign for more people.'' using errcode = ''55000'';\n  end if;';
  to_text constant text := E'  if ob.status not in (''draft'', ''pending'') and (ob.engine <> ''v2'' or ob.status not in (''approved'', ''sending'')) then\n    raise exception ''This campaign has ended. Start a new campaign for more people.'' using errcode = ''55000'';\n  end if;';
begin
  def := pg_catalog.pg_get_functiondef('public.add_outreach_people(uuid, jsonb, boolean)'::regprocedure);
  if position(from_text in def) = 0 then
    raise exception 'add_outreach_people() no longer reads as expected; update this migration.';
  end if;
  execute replace(def, from_text, to_text);
end;
$$;

-- remove_outreach_item() (patched as it stands) takes a waiting person out of an approved campaign too, and renews a
-- waiting request for changes for what's left.
do $$
declare
  def text;
  from_text constant text := E'  if ob.status not in (''draft'', ''pending'') then\n    raise exception ''People can''''t be removed from an approved batch.'' using errcode = ''55000'';\n  end if;\n  delete from public.outreach_items where id = item;';
  to_text constant text := E'  if ob.status not in (''draft'', ''pending'') and not i.pending_approval then\n    raise exception ''People can''''t be removed from an approved batch.'' using errcode = ''55000'';\n  end if;\n  delete from public.outreach_items where id = item;\n  if i.pending_approval and ob.revision_approval_id is not null\n     and (ob.revision is not null or exists (select 1 from public.outreach_items where batch_id = ob.id and pending_approval)) then\n    perform public.request_outreach_revision(ob.id);\n  end if;';
begin
  def := pg_catalog.pg_get_functiondef('public.remove_outreach_item(uuid)'::regprocedure);
  if position(from_text in def) = 0 then
    raise exception 'remove_outreach_item() no longer reads as expected; update this migration.';
  end if;
  -- request_outreach_revision() is created below; plpgsql resolves it at run time.
  execute replace(def, from_text, to_text);
end;
$$;

-- Saves a change to an approved campaign as part of its pending revision. changes: any of name, steps, settings
-- (settings as the whole new object). A change back to the approved value drops it from the revision.
create function public.save_outreach_revision(b uuid, changes jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  ob public.outreach_batches;
  rev jsonb;
  k text;
  v jsonb;
  problem text;
  nm text;
begin
  select * into ob from public.outreach_batches where id = b for update;
  if ob.id is null or not public.is_workspace_member(ob.workspace_id) then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ob.workspace_id) then
    raise exception 'Only owners and editors can change campaigns.' using errcode = '42501';
  end if;
  if ob.engine <> 'v2' or ob.status not in ('approved', 'sending') then
    raise exception 'Only a running campaign takes changes for approval.' using errcode = '55000';
  end if;
  if changes is null or jsonb_typeof(changes) <> 'object' then
    raise exception 'Nothing to save.' using errcode = '22023';
  end if;
  rev := coalesce(ob.revision, '{}'::jsonb);
  for k, v in select key, value from jsonb_each(changes) loop
    if k = 'name' then
      nm := btrim(regexp_replace(coalesce(v #>> '{}', ''), '\s+', ' ', 'g'));
      if char_length(nm) not between 1 and 120 then
        raise exception 'Give the campaign a name (under 120 characters).' using errcode = '22023';
      end if;
      rev := case when nm = ob.name then rev - 'name' else rev || jsonb_build_object('name', nm) end;
    elsif k = 'steps' then
      problem := public.outreach_steps_problem(v);
      if problem is not null then raise exception '%', problem using errcode = '22023'; end if;
      rev := case when v = ob.steps then rev - 'steps' else rev || jsonb_build_object('steps', v) end;
    elsif k = 'settings' then
      problem := public.outreach_settings_problem(v);
      if problem is not null then raise exception '%', problem using errcode = '22023'; end if;
      rev := case when v = ob.settings then rev - 'settings' else rev || jsonb_build_object('settings', v) end;
    else
      raise exception 'Only the name, the emails and the settings can change after approval.' using errcode = '22023';
    end if;
  end loop;
  if rev = '{}'::jsonb then rev := null; end if;
  if rev is distinct from ob.revision then
    perform public.expire_outreach_revision(b, 'The changes were edited after the request.');
    update public.outreach_batches set revision = rev where id = b;
  end if;
  return coalesce(rev, '{}'::jsonb);
end;
$$;

-- Asks an Owner or Admin to approve the pending changes and the people waiting. The approved version keeps sending
-- meanwhile. People who can no longer be emailed are taken out first (as request_outreach_approval does).
create function public.request_outreach_revision(b uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  ob public.outreach_batches;
  f record;
  problem text;
  n integer;
  steps jsonb;
  what text[] := '{}';
  appr uuid;
  h text;
begin
  select * into ob from public.outreach_batches where id = b for update;
  if ob.id is null or not public.is_workspace_member(ob.workspace_id) then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ob.workspace_id) then
    raise exception 'Only owners and editors can ask for approval.' using errcode = '42501';
  end if;
  if ob.engine <> 'v2' or ob.status not in ('approved', 'sending') then
    raise exception 'Only a running campaign takes changes for approval.' using errcode = '55000';
  end if;
  if not public.outreach_approval_matches(b) then
    raise exception 'The approval no longer matches this campaign (did the sender details change?). Cancel it and build a new one.' using errcode = 'P0001';
  end if;
  steps := coalesce(ob.revision -> 'steps', ob.steps);
  problem := coalesce(public.outreach_steps_problem(steps), public.outreach_settings_problem(coalesce(ob.revision -> 'settings', ob.settings)));
  if problem is not null then
    raise exception '%', problem using errcode = 'P0001';
  end if;
  select * into f from public.outreach_sender(ob.workspace_id);

  delete from public.outreach_items i
  where i.batch_id = b and i.pending_approval and (
    public.address_suppressed(ob.workspace_id, i.email)
    or public.outreach_platform_suppressed(i.email)
    or not public.outreach_personal_allowed(
      (select co.country from public.contacts c join public.companies co on co.id = c.company_id where c.id = i.contact_id),
      i.email,
      (select c.consent::text from public.contacts c where c.id = i.contact_id),
      (select co.domain from public.contacts c join public.companies co on co.id = c.company_id where c.id = i.contact_id))
    or exists (select 1 from public.contacts c where c.id = i.contact_id and c.unsubscribed_at is not null));
  select count(*) into n from public.outreach_items where batch_id = b and pending_approval;
  -- (the delete above may have expired an older request, which re-reads the row)
  select * into ob from public.outreach_batches where id = b;
  if ob.revision is null and n = 0 then
    raise exception 'Nothing has changed since the approval.' using errcode = 'P0001';
  end if;
  if ob.revision ? 'steps' then what := what || 'the emails'::text; end if;
  if ob.revision ? 'settings' then what := what || 'the settings'::text; end if;
  if ob.revision ? 'name' then what := what || ('the name (now ' || (ob.revision ->> 'name') || ')'); end if;
  if n > 0 then what := what || (n || ' new ' || case when n = 1 then 'person' else 'people' end); end if;

  perform public.expire_outreach_revision(b, 'Replaced by a newer request.');
  h := public.outreach_revision_hash(b);
  insert into public.approvals (workspace_id, kind, title, summary, payload, payload_hash, requested_by)
  values (ob.workspace_id, 'outreach.email', 'Change outreach: ' || coalesce(ob.revision ->> 'name', ob.name),
    'Changes to a running campaign: ' || array_to_string(what, ', ') || '. The approved version keeps sending until you approve. '
      || 'New people get the first email; people already emailed get the new follow-ups.',
    jsonb_build_object('batch_id', b, 'revision', true, 'content_hash', h, 'base_hash', ob.approved_hash,
      'people', n, 'changes', to_jsonb(what), 'steps', steps, 'engine', ob.engine,
      'steps_changed', ob.revision ? 'steps', 'settings', coalesce(ob.revision -> 'settings', ob.settings),
      'mailboxes', (select coalesce(jsonb_agg(s.value ->> 'address' order by s.value ->> 'address'), '[]'::jsonb) from jsonb_each(coalesce(ob.sender_snapshot, '{}'::jsonb)) s),
      'sender_name', f.sender_name, 'postal_address', f.postal_address),
    h, (select auth.uid()))
  returning id into appr;
  update public.outreach_batches set revision_approval_id = appr where id = b;
  perform public.write_audit(ob.workspace_id, 'outreach.revision_requested', 'outreach_batch', b::text,
    jsonb_build_object('approval_id', appr, 'content_hash', h, 'people', n, 'changes', to_jsonb(what)));
  return appr;
end;
$$;

-- Drops the pending changes and the people waiting.
create function public.discard_outreach_revision(b uuid)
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
    raise exception 'Only owners and editors can change campaigns.' using errcode = '42501';
  end if;
  perform public.expire_outreach_revision(b, 'The changes were discarded.');
  delete from public.outreach_items where batch_id = b and pending_approval;
  update public.outreach_batches set revision = null where id = b and revision is not null;
  perform public.write_audit(ob.workspace_id, 'outreach.revision_discarded', 'outreach_batch', b::text, '{}');
end;
$$;

-- Runs when decide_approval() decides a request for changes. Approved: applies the changes and releases the people,
-- but only if neither the approved campaign nor the request changed since it was asked. Rejected: the pending
-- changes stay for the team to fix.
create function public.apply_outreach_revision()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  bid uuid;
  ob public.outreach_batches;
  h text;
begin
  if new.kind <> 'outreach.email' or not coalesce((new.payload ->> 'revision')::boolean, false)
     or old.status <> 'pending' or new.status = 'pending' then
    return new;
  end if;
  bid := (new.payload ->> 'batch_id')::uuid;
  select * into ob from public.outreach_batches where id = bid and workspace_id = new.workspace_id for update;
  if ob.id is null or ob.revision_approval_id is distinct from new.id then
    return new;
  end if;
  if new.status = 'approved' then
    if public.outreach_revision_hash(bid) <> new.payload_hash or ob.approved_hash is distinct from new.payload ->> 'base_hash'
       or not public.outreach_approval_matches(bid) then
      raise exception 'This campaign changed after the request. Ask for approval again.' using errcode = 'P0001';
    end if;
    perform set_config('climbos.outreach_revision', bid::text, true);
    update public.outreach_batches
    set name = coalesce(ob.revision ->> 'name', name),
        steps = coalesce(ob.revision -> 'steps', steps),
        settings = coalesce(ob.revision -> 'settings', settings)
    where id = bid;
    perform set_config('climbos.outreach_revision', '', true);
    update public.outreach_items set pending_approval = false, updated_at = now() where batch_id = bid and pending_approval;
    h := public.outreach_batch_hash(bid);
    insert into public.outreach_approved_hashes (batch_id, approval_id, hash) values (bid, new.id, h)
    on conflict (batch_id, approval_id) do update set hash = excluded.hash;
    update public.outreach_batches
    set approved_hash = h, approval_id = new.id, approved_at = now(), revision = null, revision_approval_id = null, last_error = null
    where id = bid;
    perform public.write_audit(new.workspace_id, 'outreach.revision_approved', 'outreach_batch', bid::text,
      jsonb_build_object('approval_id', new.id, 'content_hash', h, 'changes', new.payload -> 'changes'));
  else
    update public.outreach_batches set revision_approval_id = null where id = bid;
  end if;
  return new;
end;
$$;
create trigger approvals_outreach_revision after update of status on public.approvals
  for each row execute function public.apply_outreach_revision();

revoke all on function public.outreach_revision_hash(uuid), public.expire_outreach_revision(uuid, text),
  public.outreach_items_wait_for_approval(), public.apply_outreach_revision(),
  public.save_outreach_revision(uuid, jsonb), public.request_outreach_revision(uuid), public.discard_outreach_revision(uuid)
  from public, anon, authenticated;
grant execute on function public.save_outreach_revision(uuid, jsonb), public.request_outreach_revision(uuid),
  public.discard_outreach_revision(uuid) to authenticated;
grant execute on function public.outreach_revision_hash(uuid), public.expire_outreach_revision(uuid, text),
  public.save_outreach_revision(uuid, jsonb), public.request_outreach_revision(uuid), public.discard_outreach_revision(uuid)
  to service_role;
