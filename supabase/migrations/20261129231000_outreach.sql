-- Outbound outreach through OpenOutreach (slice 2, module 1).
--
-- OpenOutreach (https://github.com/eracle/OpenOutreach, Apache-2.0) runs as a
-- private copy per workspace (infra/openoutreach/). Its sending half,
-- OpenOutSend, mails from the owner's own mailbox over SMTP and reads the
-- replies over IMAP. Upstream stopped touching LinkedIn in July 2026, so this
-- is email from the owner's mailbox, never LinkedIn automation.
--
-- * outreach_settings: the owner's daily limit, a pause switch, and the sender
--   name and postal address every message ends with. Owners only.
-- * outreach_batches: a named batch built from a lead list, with up to three
--   email steps (an opener and two follow-ups). Content can change only while
--   the batch is a draft; changing it while an approval waits expires it.
-- * outreach_items: one row per person, snapshotted when the batch is built
--   (email, LinkedIn URL, template variables). Only business contacts with an
--   email, not unsubscribed, not on the do-not-contact list, and not in
--   another batch in the last 90 days.
-- * Sending is an Action: request_outreach_approval() creates an approval of
--   kind 'outreach.email' whose payload_hash covers the list, the templates
--   and the footer. Only the workspace owner can approve it (their mailbox,
--   their legal duty). The worker re-checks outreach_approval_matches() before
--   every push, so what reaches OpenOutreach is exactly what was approved.
-- * The bridge connection is a row in connections (provider 'openoutreach')
--   with the URL and token sealed; the worker writes its health there.

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------

create table public.outreach_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  -- New people per day (UTC). OpenOutSend's own warm-up cap (starting at 5) also applies.
  daily_limit integer not null default 10 check (daily_limit between 1 and 100),
  paused boolean not null default false,
  sender_name text check (sender_name is null or char_length(sender_name) between 1 and 120),
  -- CAN-SPAM needs a postal address in every commercial email; climbOS adds it to every one.
  postal_address text check (postal_address is null or char_length(postal_address) between 5 and 500),
  updated_by uuid references auth.users (id) on delete set null default auth.uid(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Batches and their people
-- ---------------------------------------------------------------------------

create type public.outreach_batch_status as enum ('draft', 'pending', 'approved', 'sending', 'done', 'cancelled');

create table public.outreach_batches (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  list_id uuid references public.lead_lists (id) on delete set null,
  status public.outreach_batch_status not null default 'draft',
  -- [{ "subject": text (step 1 only), "body": text, "delay_days": int }], 1 to 3 steps.
  steps jsonb not null default '[]'
    check (jsonb_typeof(steps) = 'array' and jsonb_array_length(steps) <= 3 and octet_length(steps::text) <= 40000),
  approval_id uuid references public.approvals (id) on delete set null,
  approved_hash text,
  approved_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  cancelled_at timestamptz,
  last_error text,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index outreach_batches_workspace_idx on public.outreach_batches (workspace_id, created_at desc);
create index outreach_batches_active_idx on public.outreach_batches (workspace_id, approved_at) where status in ('approved', 'sending');

create table public.outreach_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  batch_id uuid not null references public.outreach_batches (id) on delete cascade,
  -- Deleting a person (an erasure request) removes them from every batch.
  contact_id uuid not null references public.contacts (id) on delete cascade,
  company_id uuid references public.companies (id) on delete set null,
  email text not null check (email = lower(email) and position('@' in email) > 1),
  linkedin_url text,
  -- Template variables, snapshotted: first_name, last_name, full_name, company, title, website, city.
  vars jsonb not null default '{}' check (jsonb_typeof(vars) = 'object'),
  status text not null default 'queued'
    check (status in ('queued', 'pushed', 'emailed', 'replied', 'opted_out', 'bounced', 'finished', 'stopped', 'skipped')),
  outcome text check (outcome is null or char_length(outcome) <= 60),
  reply_excerpt text check (reply_excerpt is null or char_length(reply_excerpt) <= 600),
  created_at timestamptz not null default now(),
  pushed_at timestamptz,
  emailed_at timestamptz,
  replied_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (batch_id, contact_id)
);
create index outreach_items_batch_idx on public.outreach_items (batch_id, status);
create index outreach_items_contact_idx on public.outreach_items (contact_id, created_at desc);
create index outreach_items_pushed_idx on public.outreach_items (workspace_id, pushed_at) where pushed_at is not null;

-- What the last outreach did with this person, for the People table.
alter table public.contacts
  add column outreach_status text check (outreach_status is null or outreach_status in ('queued', 'pushed', 'emailed', 'replied', 'opted_out', 'bounced', 'finished', 'stopped', 'skipped')),
  add column outreach_at timestamptz;

alter table public.outreach_settings enable row level security;
alter table public.outreach_batches enable row level security;
alter table public.outreach_items enable row level security;

-- ---------------------------------------------------------------------------
-- Policies: members read; owners change settings; owners and editors change
-- draft batches; batches are created, approved and moved on only by functions.
-- ---------------------------------------------------------------------------

create policy outreach_settings_select on public.outreach_settings for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy outreach_settings_insert on public.outreach_settings for insert to authenticated
  with check (public.is_workspace_owner(workspace_id));
create policy outreach_settings_update on public.outreach_settings for update to authenticated
  using (public.is_workspace_owner(workspace_id)) with check (public.is_workspace_owner(workspace_id));

create policy outreach_batches_select on public.outreach_batches for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy outreach_batches_update on public.outreach_batches for update to authenticated
  using (public.can_edit_workspace(workspace_id) and status in ('draft', 'pending'))
  with check (public.can_edit_workspace(workspace_id));
create policy outreach_batches_delete on public.outreach_batches for delete to authenticated
  using (public.can_edit_workspace(workspace_id) and status in ('draft', 'pending', 'done', 'cancelled'));

create policy outreach_items_select on public.outreach_items for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy outreach_items_delete on public.outreach_items for delete to authenticated
  using (public.can_edit_workspace(workspace_id) and exists (
    select 1 from public.outreach_batches b where b.id = batch_id and b.status in ('draft', 'pending')));

create trigger outreach_items_links before insert or update on public.outreach_items
  for each row execute function public.same_workspace_links();

-- ---------------------------------------------------------------------------
-- Hash and approval helpers
-- ---------------------------------------------------------------------------

-- Exactly what an approval covers: the batch, its steps, the footer and every
-- person with the variables their messages are written from.
create function public.outreach_batch_hash(b uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'kind', 'outreach.email',
    'batch', ob.id,
    'name', ob.name,
    'steps', ob.steps,
    'footer', jsonb_build_array(s.sender_name, s.postal_address),
    'items', coalesce((
      select jsonb_agg(jsonb_build_array(i.id, i.contact_id, i.email, i.vars) order by i.id)
      from public.outreach_items i where i.batch_id = ob.id
    ), '[]'::jsonb)
  )::text, 'UTF8')), 'hex')
  from public.outreach_batches ob
  left join public.outreach_settings s on s.workspace_id = ob.workspace_id
  where ob.id = b
$$;

-- What's wrong with a batch's steps, or null when they can be sent.
create function public.outreach_steps_problem(steps jsonb)
returns text
language plpgsql immutable set search_path = ''
as $$
declare
  n integer := coalesce(jsonb_array_length(steps), 0);
  i integer;
  s jsonb;
begin
  if jsonb_typeof(steps) <> 'array' or n = 0 then return 'Write the first email.'; end if;
  if n > 3 then return 'At most one opener and two follow-ups.'; end if;
  for i in 0 .. n - 1 loop
    s := steps -> i;
    if jsonb_typeof(s) <> 'object' then return 'A step is not valid.'; end if;
    if coalesce(trim(s ->> 'body'), '') = '' then return 'Every email needs a message.'; end if;
    if char_length(s ->> 'body') > 5000 then return 'Keep each email under 5,000 characters.'; end if;
    if i = 0 then
      if coalesce(trim(s ->> 'subject'), '') = '' then return 'The first email needs a subject.'; end if;
      if char_length(s ->> 'subject') > 200 then return 'Keep the subject under 200 characters.'; end if;
      if position(E'\n' in s ->> 'subject') > 0 then return 'The subject must be one line.'; end if;
    else
      -- Nested so the cast only runs on a number.
      if coalesce(jsonb_typeof(s -> 'delay_days'), '') <> 'number' then
        return 'Follow-ups wait 1 to 30 working days.';
      end if;
      if (s ->> 'delay_days')::numeric not between 1 and 30
         or (s ->> 'delay_days')::numeric <> trunc((s ->> 'delay_days')::numeric) then
        return 'Follow-ups wait 1 to 30 working days.';
      end if;
    end if;
  end loop;
  return null;
end;
$$;

-- Expires a waiting approval and puts the batch back to draft.
create function public.expire_outreach_approval(b uuid, why text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  appr uuid;
begin
  select approval_id into appr from public.outreach_batches where id = b;
  if appr is null then return; end if;
  update public.approvals set status = 'expired', decided_at = now(),
    decision_note = coalesce(decision_note, why)
  where id = appr and status = 'pending';
  update public.outreach_batches set status = 'draft', approval_id = null
  where id = b and status = 'pending';
end;
$$;

-- True when the batch was approved by the owner for exactly its current content.
create function public.outreach_approval_matches(b uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select ob.status in ('approved', 'sending')
       and a.status = 'approved'
       and a.kind = 'outreach.email'
       and a.workspace_id = ob.workspace_id
       and a.payload_hash = ob.approved_hash
       and ob.approved_hash = public.outreach_batch_hash(ob.id)
    from public.outreach_batches ob
    join public.approvals a on a.id = ob.approval_id
    where ob.id = b
  ), false)
$$;

-- ---------------------------------------------------------------------------
-- Change guards
-- ---------------------------------------------------------------------------

create function public.outreach_batches_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  new.updated_at := now();
  if (new.name, new.steps, new.list_id) is distinct from (old.name, old.steps, old.list_id) then
    if old.status not in ('draft', 'pending') then
      raise exception 'This batch was approved. Cancel it and build a new one to change it.' using errcode = '55000';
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
create trigger outreach_batches_changed before update on public.outreach_batches
  for each row execute function public.outreach_batches_changed();

-- Adding or removing people: only while a draft (or waiting, which expires the request).
create function public.outreach_items_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  bid uuid := coalesce(new.batch_id, old.batch_id);
  st public.outreach_batch_status;
begin
  -- pg_trigger_depth() > 1 is a cascade (a batch, contact or workspace being deleted).
  if pg_trigger_depth() > 1 then return coalesce(new, old); end if;
  select status into st from public.outreach_batches where id = bid;
  if st is null then return coalesce(new, old); end if;
  if st not in ('draft', 'pending') then
    raise exception 'People can''t be added to or removed from an approved batch.' using errcode = '55000';
  end if;
  if st = 'pending' then
    perform public.expire_outreach_approval(bid, 'The people in the batch changed after the request.');
  end if;
  return coalesce(new, old);
end;
$$;
create trigger outreach_items_changed after insert or delete on public.outreach_items
  for each row execute function public.outreach_items_changed();

-- The footer is part of every message, so changing it expires waiting requests.
-- Approved batches keep their hash, so they stop matching and the worker holds them.
create function public.outreach_settings_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  b uuid;
begin
  new.updated_at := now();
  new.updated_by := coalesce((select auth.uid()), new.updated_by);
  if tg_op = 'UPDATE' and (new.sender_name, new.postal_address) is distinct from (old.sender_name, old.postal_address) then
    for b in select id from public.outreach_batches where workspace_id = new.workspace_id and status = 'pending' loop
      perform public.expire_outreach_approval(b, 'The sender details changed after the request.');
    end loop;
  end if;
  return new;
end;
$$;
create trigger outreach_settings_changed before insert or update on public.outreach_settings
  for each row execute function public.outreach_settings_changed();

-- ---------------------------------------------------------------------------
-- Building a batch from a lead list
-- ---------------------------------------------------------------------------

create function public.create_outreach_batch(ws uuid, name_in text, list_in uuid, verified_only boolean default true)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  l public.lead_lists;
  b uuid;
  n integer;
  f jsonb;
  q text;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can build outreach batches.' using errcode = '42501';
  end if;
  select * into l from public.lead_lists where id = list_in and workspace_id = ws;
  if l.id is null then
    raise exception 'Pick one of your lead lists.' using errcode = 'P0002';
  end if;
  f := l.filters;
  q := nullif(regexp_replace(coalesce(f ->> 'q', ''), '[%_\\]', '', 'g'), '');

  insert into public.outreach_batches (workspace_id, name, list_id, steps, created_by)
  values (ws, coalesce(nullif(trim(name_in), ''), l.name), l.id, '[]', (select auth.uid()))
  returning id into b;

  insert into public.outreach_items (workspace_id, batch_id, contact_id, company_id, email, linkedin_url, vars)
  select ws, b, c.id, co.id, lower(c.email), c.linkedin_url,
    jsonb_strip_nulls(jsonb_build_object(
      'first_name', nullif(trim(c.first_name), ''),
      'last_name', nullif(trim(c.last_name), ''),
      'full_name', nullif(trim(c.full_name), ''),
      'title', nullif(trim(c.role), ''),
      'company', nullif(trim(co.name), ''),
      'website', nullif(trim(co.website), ''),
      'city', nullif(trim(co.city), '')))
  from public.contacts c
  join public.companies co on co.id = c.company_id and co.workspace_id = ws
  where c.workspace_id = ws
    and c.kind = 'business'
    and c.email is not null
    and c.unsubscribed_at is null
    and coalesce(c.email_status, 'unverified') <> 'invalid'
    and (not verified_only or c.email_status = 'valid')
    and not exists (
      select 1 from public.suppressions s
      where s.workspace_id = ws and (s.value = lower(c.email) or s.value = lower(split_part(c.email, '@', 2))))
    and not exists (
      select 1 from public.outreach_items oi join public.outreach_batches ob on ob.id = oi.batch_id
      where oi.workspace_id = ws and oi.contact_id = c.id and oi.batch_id <> b
        and ob.status <> 'cancelled' and oi.status <> 'skipped'
        and oi.created_at > now() - interval '90 days')
    and (
      (l.kind = 'static' and exists (select 1 from public.lead_list_members m where m.list_id = l.id and m.company_id = co.id))
      or (l.kind = 'filter'
        and (q is null or co.name ilike '%' || q || '%' or co.domain ilike '%' || q || '%')
        and (coalesce(f ->> 'category', '') = '' or co.category ilike '%' || (f ->> 'category') || '%')
        and (coalesce(f ->> 'city', '') = '' or co.city ilike '%' || (f ->> 'city') || '%')
        and (coalesce(f ->> 'min_score', '') !~ '^\d+$' or co.fit_score >= (f ->> 'min_score')::integer)
        and (coalesce(f ->> 'enriched', '') <> 'yes' or co.enriched_at is not null)
        and (coalesce(f ->> 'enriched', '') <> 'no' or co.enriched_at is null))
    )
  order by co.fit_score desc nulls last, c.lead_score desc nulls last, c.created_at
  limit 500
  on conflict (batch_id, contact_id) do nothing;
  get diagnostics n = row_count;

  if n = 0 then
    raise exception 'No one on this list can be contacted: people need a % work email, must be business contacts, and can''t be on your do-not-contact list or in another batch from the last 90 days.',
      case when verified_only then 'verified' else 'usable' end using errcode = 'P0001';
  end if;
  perform public.write_audit(ws, 'outreach.batch_created', 'outreach_batch', b::text,
    jsonb_build_object('list_id', l.id, 'people', n));
  return b;
end;
$$;

-- ---------------------------------------------------------------------------
-- Approval
-- ---------------------------------------------------------------------------

create function public.request_outreach_approval(b uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  ob public.outreach_batches;
  s public.outreach_settings;
  problem text;
  n integer;
  steps_n integer;
  appr uuid;
  h text;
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
  select * into s from public.outreach_settings where workspace_id = ob.workspace_id;
  if s.workspace_id is null or coalesce(trim(s.sender_name), '') = '' or coalesce(trim(s.postal_address), '') = '' then
    raise exception 'Add your sender name and postal address in outreach settings first.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.connections c where c.workspace_id = ob.workspace_id
                 and c.provider = 'openoutreach' and c.status <> 'revoked' and c.secret_ciphertext is not null) then
    raise exception 'Connect your OpenOutreach copy first.' using errcode = 'P0001';
  end if;

  perform public.expire_outreach_approval(b, 'Replaced by a newer request.');

  -- People added to the do-not-contact list since the batch was built leave it now.
  delete from public.outreach_items i
  where i.batch_id = b and exists (
    select 1 from public.suppressions x
    where x.workspace_id = ob.workspace_id and (x.value = i.email or x.value = split_part(i.email, '@', 2)));

  select count(*) into n from public.outreach_items where batch_id = b;
  if n = 0 then
    raise exception 'No one is left in this batch.' using errcode = 'P0001';
  end if;
  steps_n := jsonb_array_length(ob.steps);
  h := public.outreach_batch_hash(b);
  insert into public.approvals (workspace_id, kind, title, summary, payload, payload_hash, requested_by)
  values (ob.workspace_id, 'outreach.email', 'Send outreach: ' || ob.name,
    'Email ' || n || ' business ' || case when n = 1 then 'contact' else 'contacts' end
      || ' from your own mailbox through OpenOutreach: ' || steps_n || ' '
      || case when steps_n = 1 then 'email' else 'emails' end || ' each at most, stopping as soon as someone replies. '
      || 'At most ' || s.daily_limit || ' new people a day. Every email ends with your postal address and a way to opt out.',
    jsonb_build_object('batch_id', b, 'content_hash', h, 'people', n, 'steps', ob.steps,
      'sender_name', s.sender_name, 'postal_address', s.postal_address, 'daily_limit', s.daily_limit),
    h, (select auth.uid()))
  returning id into appr;
  update public.outreach_batches set status = 'pending', approval_id = appr where id = b;
  perform public.write_audit(ob.workspace_id, 'outreach.approval_requested', 'outreach_batch', b::text,
    jsonb_build_object('approval_id', appr, 'content_hash', h, 'people', n));
  return appr;
end;
$$;

-- Outreach from the owner's mailbox is approved by the workspace owner only.
create function public.approvals_outreach_owner_only()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.kind = 'outreach.email' and new.status = 'approved' and old.status = 'pending'
     and not public.is_workspace_owner(new.workspace_id) then
    raise exception 'Only the workspace owner can approve outreach from their mailbox.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger approvals_outreach_owner_only before update of status on public.approvals
  for each row execute function public.approvals_outreach_owner_only();

-- Runs when decide_approval() decides: approves the batch only if its content
-- still matches; a rejection puts it back to draft.
create function public.apply_outreach_approval()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  bid uuid;
begin
  if new.kind <> 'outreach.email' or old.status <> 'pending' or new.status = 'pending' then
    return new;
  end if;
  bid := (new.payload ->> 'batch_id')::uuid;
  if new.status = 'approved' then
    update public.outreach_batches
    set status = 'approved', approved_hash = new.payload_hash, approved_at = now(), last_error = null
    where id = bid and workspace_id = new.workspace_id and status = 'pending'
      and approval_id = new.id and public.outreach_batch_hash(id) = new.payload_hash;
    if found then
      perform public.write_audit(new.workspace_id, 'outreach.approved', 'outreach_batch', bid::text,
        jsonb_build_object('approval_id', new.id, 'content_hash', new.payload_hash));
    end if;
  elsif new.status = 'rejected' then
    update public.outreach_batches set status = 'draft', approval_id = null
    where id = bid and workspace_id = new.workspace_id and status = 'pending' and approval_id = new.id;
  end if;
  return new;
end;
$$;
create trigger approvals_outreach_apply after update of status on public.approvals
  for each row execute function public.apply_outreach_approval();

-- Stops a batch. People already emailed get nothing more; the worker tells OpenOutreach.
create function public.cancel_outreach_batch(b uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  ob public.outreach_batches;
begin
  select * into ob from public.outreach_batches where id = b for update;
  if ob.id is null or not public.is_workspace_member(ob.workspace_id) then
    raise exception 'Batch not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ob.workspace_id) then
    raise exception 'Only owners and editors can stop outreach.' using errcode = '42501';
  end if;
  if ob.status in ('done', 'cancelled') then return; end if;
  if ob.status = 'pending' then
    perform public.expire_outreach_approval(b, 'The batch was cancelled.');
  end if;
  update public.outreach_batches set status = 'cancelled', cancelled_at = now() where id = b;
  update public.outreach_items set status = 'skipped', outcome = 'cancelled', updated_at = now()
  where batch_id = b and status = 'queued';
  perform public.write_audit(ob.workspace_id, 'outreach.cancelled', 'outreach_batch', b::text, '{}');
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.outreach_settings, public.outreach_batches, public.outreach_items from anon, authenticated;
revoke all on function public.outreach_batch_hash(uuid), public.outreach_steps_problem(jsonb),
  public.expire_outreach_approval(uuid, text), public.outreach_approval_matches(uuid),
  public.outreach_batches_changed(), public.outreach_items_changed(), public.outreach_settings_changed(),
  public.create_outreach_batch(uuid, text, uuid, boolean), public.request_outreach_approval(uuid),
  public.approvals_outreach_owner_only(), public.apply_outreach_approval(), public.cancel_outreach_batch(uuid)
  from public, anon;
grant all on public.outreach_settings, public.outreach_batches, public.outreach_items to service_role;
grant select, insert on public.outreach_settings to authenticated;
grant update (daily_limit, paused, sender_name, postal_address, updated_by) on public.outreach_settings to authenticated;
grant select, delete on public.outreach_batches to authenticated;
grant update (name, steps) on public.outreach_batches to authenticated;
grant select, delete on public.outreach_items to authenticated;
grant execute on function public.outreach_steps_problem(jsonb), public.create_outreach_batch(uuid, text, uuid, boolean),
  public.request_outreach_approval(uuid), public.cancel_outreach_batch(uuid) to authenticated, service_role;
grant execute on function public.outreach_batch_hash(uuid), public.outreach_approval_matches(uuid),
  public.expire_outreach_approval(uuid, text) to service_role;
